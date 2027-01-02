import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { createApiRouter } from "../src/api.js";
import { createMcpEndpoint } from "../src/mcp/server.js";
import { watchRun } from "../src/mcp/watch.js";
import { createRunService } from "../src/runs.js";
import { fakeTemporal, reviewId } from "./fake-temporal.js";

async function serve(t: TestContext) {
  const temporal = fakeTemporal();
  const service = createRunService({ getClient: async () => temporal.client, appUrl: "http://app", timelineUrl: () => "" });
  const mcp = createMcpEndpoint(service, { watchCommand: (id) => `watch ${id}` });
  const app = express();
  app.use(express.json());
  app.all("/mcp", mcp.handler);
  app.use("/api/test-factory/v1", createApiRouter(service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(() => {
    mcp.close();
    server.closeAllConnections();
    server.close();
  });
  return { ...temporal, baseUrl };
}

async function approve(t: TestContext, baseUrl: string, answer?: ElicitResult) {
  const client = new Client({ name: "test", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  const asked: string[] = [];
  if (answer) {
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      asked.push(request.params.message);
      return answer;
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)));
  t.after(() => client.close());
  const result = await client.callTool({ name: "submit_decision", arguments: { runId: reviewId, round: 2, action: "approve" } });
  return { asked, result: JSON.parse((result.content as { text: string }[])[0].text) };
}

test("MCP submits a decision only after the user confirms it", async (t) => {
  const app = await serve(t);
  for (const answer of [
    undefined,
    { action: "decline" },
    { action: "cancel" },
    { action: "accept", content: { confirm: false } },
  ] as (ElicitResult | undefined)[]) {
    const { result } = await approve(t, app.baseUrl, answer);
    assert.equal(result.submitted, false);
    assert.equal(result.decideInUi, `http://app/session/${reviewId.replace("copilot-v4-", "")}`);
  }
  assert.deepEqual(app.decisions, []);

  const { asked, result } = await approve(t, app.baseUrl, { action: "accept", content: { confirm: true } });
  assert.match(asked[0], /round 2 of "Why is the sky blue\?"/);
  assert.equal(result.submitted, true);
  assert.deepEqual(app.decisions, [{ round: 2, action: "approve" }]);
});

test("MCP rejects unknown sessions so clients reinitialize", async (t) => {
  const { baseUrl } = await serve(t);
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Mcp-Session-Id": "gone" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(response.status, 404);
});

test("MCP starts independent runs without waiting for them", async (t) => {
  const app = await serve(t);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.baseUrl}/mcp`)));
  t.after(() => client.close());

  const results = await Promise.all(["Paris", "London"].map((question) =>
    client.callTool({ name: "start_run", arguments: { question, workflow: "reviewed-research" } })));
  const runs = results.map((result) => JSON.parse((result.content as { text: string }[])[0].text));
  assert.notEqual(runs[0].id, runs[1].id);
  for (const run of runs) {
    assert.equal(run.watchCommand, `watch ${run.id}`);
    assert.equal(run.links.ui, `http://app/session/${run.id.replace("copilot-v4-", "")}`);
  }
  assert.deepEqual(app.started.map(({ args }) => args[0]).sort(), ["London", "Paris"]);
});

test("watchers for separate runs finish independently", async (t) => {
  const app = await serve(t);
  const first = app.runs.get(reviewId)!;
  const secondId = "copilot-v4-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const second = app.runs.get(secondId)!;
  first.flow.steps[3].status = "completed";
  second.status = "RUNNING";
  const watchingFirst = watchRun(reviewId, { baseUrl: app.baseUrl, intervalMs: 5 });
  const watchingSecond = watchRun(secondId, { baseUrl: app.baseUrl, intervalMs: 5 });

  second.status = "COMPLETED";
  assert.equal((await watchingSecond).event, "completed");
  first.flow.steps[3].status = "waiting";
  assert.equal((await watchingFirst).event, "needs_review");
});

test("watcher exits when a run needs review, ends, disappears or cannot be reached", async (t) => {
  const app = await serve(t);
  const run = app.runs.get(reviewId)!;
  const watch = () => watchRun(reviewId, { baseUrl: app.baseUrl, intervalMs: 5 });

  assert.equal((await watch()).event, "needs_review");
  run.flow.steps[3].status = "completed";
  setTimeout(() => { run.status = "COMPLETED"; }, 30);
  assert.equal((await watch()).event, "completed");
  run.status = "FAILED";
  assert.equal((await watch()).failure, "Wikipedia is unavailable");
  run.status = "TERMINATED";
  assert.equal((await watch()).event, "cancelled");
  app.runs.delete(reviewId);
  assert.equal((await watch()).event, "not_found");
  assert.equal((await watchRun(reviewId, { baseUrl: "http://127.0.0.1:1", intervalMs: 5, maxFailures: 2 })).event,
    "unreachable");
});

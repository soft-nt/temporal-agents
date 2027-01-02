import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createApiRouter } from "../src/api.js";
import { createRunService } from "../src/runs.js";
import { findWorkflow } from "../src/workflows/registry.js";
import { failedId, fakeTemporal, reviewId } from "./fake-temporal.js";

async function serve() {
  const temporal = fakeTemporal();
  const service = createRunService({
    getClient: async () => temporal.client,
    appUrl: "http://app",
    timelineUrl: (id) => `http://temporal/${id}`,
  });
  const app = express();
  app.use(express.json());
  app.use(createApiRouter(service));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, body === undefined ? undefined : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  return { ...temporal, call, close: () => server.close() };
}

test("API reports running and failed runs without exposing agent prompts", async (t) => {
  const api = await serve();
  t.after(api.close);

  const review = (await api.call(`/runs/${reviewId}`)).body;
  assert.equal(review.needsReview, true);
  assert.equal(review.question, "Why is the sky blue?");
  assert.deepEqual(review.feedbackHistory, [{ round: 2, feedback: "Shorter" }]);
  assert.deepEqual(review.availableContent, ["draft", "quality", "sources"]);
  assert.equal(review.links.ui, `http://app/session/${reviewId.replace("copilot-v4-", "")}`);
  assert.doesNotMatch(JSON.stringify(review), /SECRET/);

  assert.equal((await api.call(`/runs/${reviewId}/content?part=sources`)).body.content, "Source notes");
  assert.equal((await api.call(`/runs/${reviewId}/content?part=answer`)).body.available, false);

  const failed = (await api.call(`/runs/${failedId}`)).body;
  assert.equal(failed.failure, "Wikipedia is unavailable");
  const missing = (await api.call(`/runs/${failedId}/content?part=draft`)).body;
  assert.equal(missing.available, false);
  assert.equal(missing.content, undefined);
  assert.match((await api.call(`/runs/${failedId}/content?part=sources`)).body.reason, /no sources step/);

  assert.equal((await api.call("/runs/copilot-v4-cccccccc-cccc-4ccc-8ccc-cccccccccccc")).status, 404);
  assert.equal((await api.call("/runs/other")).status, 404);
  assert.equal((await api.call(`/runs/${reviewId}/content?part=prompts`)).status, 400);
});

test("API validates starts and history filters", async (t) => {
  const api = await serve();
  t.after(api.close);

  assert.equal((await api.call("/runs", { question: " ", workflow: "simple" })).status, 400);
  assert.equal((await api.call("/runs", { question: "Q", workflow: "other" })).status, 400);
  assert.equal(api.started.length, 0);
  assert.equal((await api.call("/runs", { question: "Q", workflow: "research" })).status, 400);
  assert.equal((await api.call("/runs", { question: " Q ", workflow: "test-plan" })).status, 202);
  assert.deepEqual(api.started[0], {
    type: "factoryWorkflow",
    args: ["Q", false, { workflow: "test-plan", stages: findWorkflow("test-plan")!.stages }],
  });
  const start = (await api.call("/runs", { question: "Clean URL", workflow: "quick-research" })).body;
  assert.match(start.id, /^[0-9a-f-]{36}$/);
  assert.equal(start.links.ui, `http://app/session/${start.id}`);
  assert.doesNotMatch(start.links.ui, /copilot/i);

  const list = (await api.call("/runs?status=FAILED&startedAfter=2027-01-01")).body;
  assert.match(api.queries.at(-1)!, /ExecutionStatus = 'Failed' AND StartTime >= '2027-01-01T00:00:00.000Z'/);
  assert.equal(list.runs.find((run: any) => run.id === reviewId).needsReview, true);
  for (const query of ["limit=0", "status=NOPE", "cursor=%27", "startedAfter=2027-01-01%27+OR+1", "search=a&search=b"]) {
    assert.equal((await api.call(`/runs?${query}`)).status, 400, query);
  }
});

test("API suggests only registered workflows and never starts a run", async (t) => {
  const api = await serve();
  t.after(api.close);
  const suggest = () => api.call("/suggestions", { request: "Test the login page" });

  api.routes.push(JSON.stringify({ workflow: "test-plan", prompt: "Plan login tests", reason: "Testing" }));
  assert.deepEqual((await suggest()).body.suggestion, {
    workflow: "test-plan", prompt: "Plan login tests", reason: "Testing", title: "Test planning", group: "Testing",
  });
  api.routes.push(JSON.stringify({ workflow: "deploy", prompt: "Ship it", reason: "" }));
  assert.equal((await suggest()).body.suggestion, null);
  api.routes.push("not json");
  assert.equal((await suggest()).body.suggestion, null);
  assert.equal((await api.call("/suggestions", { request: " " })).status, 400);
  assert.equal(api.started.length, 0);
});

test("API rejects stale and duplicate decisions", async (t) => {
  const api = await serve();
  t.after(api.close);
  const path = `/runs/${reviewId}/decision`;

  assert.equal((await api.call(path, { round: 1, action: "approve" })).status, 409);
  assert.equal((await api.call(path, { round: 2, action: "revise" })).status, 400);
  assert.equal((await api.call(path, { round: 2, action: "approve" })).status, 200);
  assert.equal((await api.call(path, { round: 2, action: "approve" })).status, 409);
  assert.equal((await api.call(`/runs/${failedId}/decision`, { round: 1, action: "approve" })).status, 409);
  assert.deepEqual(api.decisions, [{ round: 2, action: "approve" }]);
});

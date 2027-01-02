import assert from "node:assert/strict";
import test from "node:test";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import type { Client } from "@temporalio/client";
import { MockActivityEnvironment } from "@temporalio/testing";
import { createActivities } from "../src/temporal/activities.js";
import { CopilotHarness } from "../src/temporal/copilot-harness.js";
import { createHarness } from "../src/temporal/harness-registry.js";
import { executeAgent, type AgentHarness, type HarnessEvent, type HarnessRequest } from "../src/temporal/harness.js";
import { createWikipediaTools } from "../src/temporal/wikipedia.js";

function request(overrides: Partial<HarnessRequest> = {}): HarnessRequest {
  return {
    instructions: "instructions", prompt: "prompt", tools: [], availableTools: [],
    legacy: { kind: "none" }, timeoutMs: 42, onEvent: () => {}, ...overrides,
  };
}

function mockClient(fail = false) {
  let config: any;
  let listener: (event: any) => void = () => {};
  let disconnected = false;
  const client = {
    start: async () => {},
    stop: async () => {},
    createSession: async (value: any) => {
      config = value;
      return {
        on: (callback: typeof listener) => { listener = callback; },
        sendAndWait: async (input: unknown, timeout: number) => {
          assert.deepEqual(input, { prompt: "prompt" });
          assert.equal(timeout, 42);
          listener({ type: "tool.execution_start", data: { toolCallId: "id", toolName: "wikipedia_search", arguments: { query: "x" } } });
          listener({ type: "tool.execution_complete", data: { toolCallId: "id", success: true } });
          if (fail) throw new Error("failed");
          return { data: { content: "answer" } };
        },
        disconnect: async () => { disconnected = true; },
      };
    },
  } as unknown as CopilotClient;
  return { client, config: () => config, disconnected: () => disconnected };
}

test("Copilot adapter maps tools, events, prompt and cleans up", async () => {
  const mock = mockClient();
  const harness = new CopilotHarness(mock.client);
  const events: HarnessEvent[] = [];
  let received: unknown;
  const tool = {
    name: "test_tool", description: "Test", parameters: {
      type: "object" as const, properties: { query: { type: "string" as const, description: "Query" } },
      required: ["query"], additionalProperties: false as const,
    },
    handler: async (args: unknown, invocation: unknown) => { received = { args, invocation }; return "result"; },
  };
  assert.equal(await harness.execute(request({ tools: [tool], availableTools: ["custom:test_tool"], onEvent: (e) => events.push(e) })), "answer");
  assert.deepEqual(events, [
    { type: "tool-start", callId: "id", name: "wikipedia_search", arguments: { query: "x" } },
    { type: "tool-complete", callId: "id", success: true },
  ]);
  const config = mock.config();
  assert.equal(config.model, "auto");
  assert.deepEqual(config.systemMessage, { mode: "replace", content: "instructions" });
  assert.deepEqual(config.tools.availableTools, ["custom:test_tool"]);
  const definition = config.tools.definitions[0];
  assert.equal(definition.name, "test_tool");
  assert.equal(await definition.handler({ query: "hello" }, { toolCallId: "abc" }), "result");
  assert.deepEqual(received, { args: { query: "hello" }, invocation: { toolCallId: "abc" } });
  assert.ok(mock.disconnected());
});

test("Copilot adapter disconnects on execution failure", async () => {
  const mock = mockClient(true);
  await assert.rejects(new CopilotHarness(mock.client).execute(request()), /failed/);
  assert.ok(mock.disconnected());
});

test("legacy Copilot permissions remain restricted", async () => {
  const mock = mockClient();
  const harness = new CopilotHarness(mock.client);
  await harness.execute(request({ legacy: { kind: "restricted-url-fetch", urls: ["https://example.com/a"] } }));
  const { hooks, permissions } = mock.config();
  assert.deepEqual(hooks.handlers.onPreToolUse({ toolName: "web_fetch", toolArgs: { url: "https://example.com/a" } }), {});
  assert.equal(hooks.handlers.onPreToolUse({ toolName: "web_fetch", toolArgs: { url: "https://example.com/b" } }).permissionDecision, "deny");
  const check = (permission: object, allowed = true) => permissions.onRequest(permission, { hostAutoApprovalAllowed: allowed }).kind;
  assert.equal(check({ kind: "url", url: "https://example.com/a" }), "approve-once");
  assert.equal(check({ kind: "url", url: "https://example.com/b" }), "reject");
  assert.equal(check({ kind: "url", url: "https://example.com/a", redirectedFrom: "https://other.example" }), "reject");
  assert.equal(check({ kind: "url", url: "https://example.com/a", requestSandboxBypass: true }), "reject");
  assert.equal(check({ kind: "url", url: "https://example.com/a" }, false), "reject");
  await harness.execute(request({ legacy: { kind: "youcom" } }));
  const you = mock.config();
  assert.equal(you.mcp.servers.web.url, "https://api.you.com/mcp/free");
  assert.equal(you.permissions.onRequest({ kind: "mcp", serverName: "web", toolName: "web-you-search" }, { hostAutoApprovalAllowed: true }).kind, "approve-once");
  assert.equal(you.permissions.onRequest({ kind: "mcp", serverName: "web", toolName: "other" }, { hostAutoApprovalAllowed: true }).kind, "reject");
});

test("registry defaults to Copilot and rejects unknown names; capabilities fail closed", async () => {
  assert.ok(createHarness("copilot") instanceof CopilotHarness);
  assert.throws(() => createHarness("missing"), /Unknown AGENT_HARNESS/);
  assert.throws(() => createHarness("toString"), /Unknown AGENT_HARNESS/);
  const harness: AgentHarness = { capabilities: [], start: async () => {}, stop: async () => {}, execute: async () => { throw new Error("must not execute"); } };
  assert.throws(() => executeAgent(harness, request({ legacy: { kind: "youcom" } })), /required capability: youcom/);
  assert.throws(() => executeAgent(harness, request({ legacy: { kind: "restricted-url-fetch", urls: [] } })), /required capability: restricted-url-fetch/);
});

test("Copilot adapter reports cost in AI credits and omits it when unavailable", async () => {
  const usage = [
    { model: "m", inputTokens: 41, outputTokens: 5, copilotUsage: { totalNanoAiu: 330_000 } },
    { model: "m", inputTokens: 1, aiCreditsStatus: "unavailable", copilotUsage: { totalNanoAiu: 0 } },
  ];
  let listener: (event: any) => void = () => {};
  const client = { createSession: async () => ({
    on: (callback: typeof listener) => { listener = callback; },
    sendAndWait: async () => { for (const data of usage) listener({ type: "assistant.usage", data }); },
    disconnect: async () => {},
  }) } as unknown as CopilotClient;
  const events: HarnessEvent[] = [];
  await new CopilotHarness(client).execute(request({ onEvent: (event) => events.push(event) }));
  assert.deepEqual(events, [
    { type: "usage", inputTokens: 41, outputTokens: 5, cost: { amount: 0.00033, unit: "AI credits" } },
    { type: "usage", inputTokens: 1, outputTokens: undefined },
  ]);
});

test("step usage survives failed attempts and never treats unknown cost as free", async () => {
  let mode: "priced" | "silent" | "fail" = "priced";
  const harness: AgentHarness = {
    capabilities: [], start: async () => {}, stop: async () => {},
    execute: async (input) => {
      if (mode !== "silent") input.onEvent({ type: "usage", inputTokens: 10, outputTokens: 2, cost: { amount: 0.5, unit: "USD" } });
      if (mode === "fail") throw new Error("backend failed");
      return "answer";
    },
  };
  const { agentStep } = createActivities(harness, {} as Client);
  const input = {
    step: { id: "draft", kind: "agent", label: "Draft", outputLabel: "Draft", instructions: "x", inputs: [], tools: "none" },
    request: "test", round: 1, inputs: [],
  } as unknown as Parameters<typeof agentStep>[0];
  const env = new MockActivityEnvironment({
    attempt: 2, heartbeatDetails: { calls: 1, inputTokens: 5, outputTokens: 1, costs: { USD: 0.25 }, unpriced: 0 },
  });
  assert.deepEqual((await env.run(agentStep, input)).usage,
    { calls: 2, inputTokens: 15, outputTokens: 3, costs: { USD: 0.75 }, unpriced: 0 });

  mode = "silent";
  assert.deepEqual((await new MockActivityEnvironment().run(agentStep, input)).usage,
    { calls: 0, inputTokens: 0, outputTokens: 0, costs: {}, unpriced: 1 });

  mode = "fail";
  await assert.rejects(new MockActivityEnvironment().run(agentStep, input), (error: any) => {
    assert.equal(error.message, "backend failed");
    assert.deepEqual(error.details, [{ calls: 1, inputTokens: 10, outputTokens: 2, costs: { USD: 0.5 }, unpriced: 0 }]);
    return true;
  });
});

test("legacy research activities request You.com and require a successful search", async () => {
  let successful = true;
  const harness: AgentHarness = {
    capabilities: ["youcom"],
    start: async () => {},
    stop: async () => {},
    execute: async (input) => {
      assert.equal(input.legacy.kind, "youcom");
      assert.deepEqual(input.availableTools, ["mcp:web-you-search", "mcp:web-you-extract"]);
      input.onEvent({ type: "tool-start", callId: "search", name: "web-you-search", arguments: { query: "test" } });
      input.onEvent({ type: "tool-complete", callId: "search", success: successful });
      return "answer";
    },
  };
  const activity = createActivities(harness, {} as Client).runAgent;
  const env = new MockActivityEnvironment();
  const result = await env.run(activity, { role: "Draft", request: "test", research: true });
  assert.match(result.content, /No source page was successfully extracted/);
  successful = false;
  await assert.rejects(env.run(activity, { role: "Draft", request: "test", research: true }), /Web search failed or was not used/);
});

test("Wikipedia neutral tools preserve search limits, read cache, and request serialization", async () => {
  const original = globalThis.fetch;
  let active = 0;
  let maxActive = 0;
  let requests = 0;
  globalThis.fetch = async (input) => {
    active++;
    maxActive = Math.max(active, maxActive);
    requests++;
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    const url = new URL(String(input));
    const data = url.searchParams.has("list")
      ? { query: { search: [{ title: "One" }, { title: "Two" }] } }
      : { query: { pages: [{ title: url.searchParams.get("titles"), fullurl: "https://en.wikipedia.org/wiki/One", extract: "Text" }] } };
    return new Response(JSON.stringify(data), { status: 200 });
  };
  try {
    const [search, read] = createWikipediaTools()();
    const invocation = { toolCallId: "id" };
    await search.handler({ query: "test" }, invocation);
    await assert.rejects(search.handler({ query: "again" }, invocation), /limit reached/);
    const [first, cached] = await Promise.all([read.handler({ title: "One" }, invocation), read.handler({ title: "One" }, invocation)]);
    assert.equal(first, cached);
    await read.handler({ title: "Two" }, invocation);
    await assert.rejects(read.handler({ title: "Three" }, invocation), /limit reached/);
    assert.equal(requests, 3);
    assert.equal(maxActive, 1);
  } finally {
    globalThis.fetch = original;
  }
});

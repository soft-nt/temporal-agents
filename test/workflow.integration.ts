import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createActivities } from "../src/temporal/activities.js";
import { toolTaskQueue } from "../src/temporal/config.js";
import type { AgentHarness, HarnessRequest } from "../src/temporal/harness.js";
import type { FlowState } from "../src/temporal/types.js";
import type { agentFlowWorkflow } from "../src/temporal/workflows.js";

test("isolated Temporal runs preserve research, retries, human decisions and legacy tools", { timeout: 90000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal();
  const queue = `harness-test-${randomUUID()}`;
  const workflowsPath = fileURLToPath(new URL("../src/temporal/workflows.ts", import.meta.url));
  const calls: HarnessRequest[] = [];
  const harness: AgentHarness = {
    capabilities: ["youcom", "restricted-url-fetch"],
    start: async () => {},
    stop: async () => {},
    async execute(input) {
      calls.push(input);
      for (const tool of input.tools.filter((item) => item.name.startsWith("fake_"))) {
        await tool.handler({ query: "test" }, { toolCallId: `call-${tool.name}` });
      }
      if (input.availableTools.includes("custom:wikipedia_search")) {
        const success = !input.prompt.includes("fail-search");
        input.onEvent({ type: "tool-start", callId: "search", name: "wikipedia_search", arguments: { query: "topic" } });
        input.onEvent({ type: "tool-complete", callId: "search", success });
        input.onEvent({ type: "tool-start", callId: "read", name: "wikipedia_read", arguments: { title: "Article" } });
        input.onEvent({ type: "tool-complete", callId: "read", success: true });
      }
      return "agent output";
    },
  };
  const worker = await Worker.create({
    connection: env.nativeConnection, taskQueue: queue, workflowsPath,
    activities: createActivities(harness, env.client),
  });
  const toolWorker = await Worker.create({
    connection: env.nativeConnection, taskQueue: toolTaskQueue,
    activities: {
      fake_outline_lookup: async () => ({ outline: ["test"] }),
      fake_quality_checklist: async () => ({ checklist: ["test"] }),
    },
  });
  const toolRun = toolWorker.run();
  async function waitForReview(handle: any, round: number): Promise<FlowState> {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const state = await handle.query("flowState") as FlowState;
      if (state.round === round && state.steps[3].status === "waiting") return state;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for review round ${round}`);
  }
  try {
    await worker.runUntil(async () => {
      const research = await env.client.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue: queue, workflowId: randomUUID(), args: ["topic", true, [], true],
      });
      const initial = await waitForReview(research, 1);
      assert.equal(initial.steps[1].attempt, 2);
      assert.equal(initial.steps[0].tools?.find((item) => item.name === "wikipedia_search")?.status, "completed");
      assert.ok(initial.prompts?.some((item) => item.step === 0 && item.tools.includes("custom:wikipedia_search")));
      assert.equal(await research.executeUpdate("humanDecision", { args: [{ round: 1, action: "revise", feedback: "More detail" }] }), true);
      const revised = await waitForReview(research, 2);
      assert.equal(revised.rounds?.[1].text, "More detail");
      assert.equal(await research.executeUpdate("humanDecision", { args: [{ round: 2, action: "approve" }] }), true);
      const result = await research.result();
      assert.match(result.steps[4].output!, /not been independently verified/);
      assert.ok(calls.some((input) => input.prompt.includes("Human feedback:\nMore detail")));
      await Worker.runReplayHistory({ workflowsPath }, await research.fetchHistory(), research.workflowId);

      const legacy = await env.client.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue: queue, workflowId: randomUUID(), args: ["legacy", false, ["https://example.com/"], false],
      });
      const oldState = await waitForReview(legacy, 1);
      assert.equal(oldState.steps[0].tools?.[0].status, "completed");
      assert.equal(oldState.steps[1].tools?.[0].status, "completed");
      assert.ok(calls.some((input) => input.legacy.kind === "restricted-url-fetch"));
      assert.equal(await legacy.executeUpdate("humanDecision", { args: [{ round: 1, action: "approve" }] }), true);
      await legacy.result();

      const failed = await env.client.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue: queue, workflowId: randomUUID(), args: ["fail-search", false, [], true],
      });
      await assert.rejects(failed.result(), /Workflow execution failed/);
    });
  } finally {
    toolWorker.shutdown();
    await toolRun;
    await env.teardown();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createActivities } from "../src/temporal/activities.js";
import { taskQueue, toolTaskQueue } from "../src/temporal/config.js";
import type { AgentHarness, HarnessRequest } from "../src/temporal/harness.js";
import type { FlowState } from "../src/temporal/types.js";
import type { agentFlowWorkflow } from "../src/temporal/workflows.js";
import { listRuns, readRunMetadata } from "../src/history.js";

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
      input.onEvent({ type: "usage", inputTokens: 10, outputTokens: 2, cost: { amount: 0.5, unit: "test units" } });
      if (input.prompt.startsWith("Available workflows:")) {
        return JSON.stringify({ workflow: "test-plan", prompt: "Plan login tests", reason: "Testing" });
      }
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
  const webWorker = await Worker.create({
    connection: env.nativeConnection, taskQueue, workflowsPath,
    activities: createActivities(harness, env.client),
  });
  const toolRun = toolWorker.run();
  const webRun = webWorker.run();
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
        taskQueue: queue, workflowId: `copilot-v4-${randomUUID()}`, args: ["fail-search", false, [], true],
      });
      await assert.rejects(failed.result(), /Workflow execution failed/);

      const first = await env.client.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue: queue, workflowId: `copilot-v4-${randomUUID()}`, args: ["first research", false, [], true],
      });
      await waitForReview(first, 1);
      const second = await env.client.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue: queue, workflowId: `copilot-v4-${randomUUID()}`, args: ["second research", false, [], true],
      });
      await waitForReview(second, 1);
      const request = {
        namespace: env.client.workflow.options.namespace,
        execution: { workflowId: second.workflowId },
        waitNewEvent: true,
        maximumPageSize: 100,
      };
      const initialHistory = await env.client.connection.withDeadline(Date.now() + 5000, () =>
        env.client.workflowService.getWorkflowExecutionHistory(request));
      assert.ok(initialHistory.history?.events?.length);
      assert.ok(initialHistory.nextPageToken?.length, "long polling should provide a continuation cursor");
      const nextHistory = env.client.connection.withDeadline(Date.now() + 5000, () =>
        env.client.workflowService.getWorkflowExecutionHistory({ ...request, nextPageToken: initialHistory.nextPageToken }));
      await second.signal("researchProgress", { round: 0 });
      const observed = await nextHistory;
      assert.ok(observed.history?.events?.length, "long poll should observe a later signal");
      assert.equal(await first.executeUpdate("humanDecision", { args: [{ round: 1, action: "approve" }] }), true);
      await first.result();

      const found = [];
      let token: string | undefined;
      do {
        const page = await listRuns(env.client, 1, token ? Buffer.from(token, "base64url") : undefined);
        found.push(...page.entries);
        token = page.nextPageToken;
      } while (token);
      assert.deepEqual(found.map((run) => run.id), [second.workflowId, first.workflowId, failed.workflowId, legacy.workflowId, research.workflowId]);
      assert.deepEqual(found.map((run) => run.prompt), ["second research", "first research", "fail-search", "legacy", "topic"]);
      assert.deepEqual(found.map((run) => run.status), ["RUNNING", "COMPLETED", "FAILED", "COMPLETED", "COMPLETED"]);
      assert.equal((await readRunMetadata(env.client, first.workflowId)).prompt, "first research");
      assert.deepEqual(await readRunMetadata(env.client, `copilot-v4-${randomUUID()}`), {});
      assert.equal((await second.query<FlowState>("flowState")).steps[3].status, "waiting");
      assert.equal((await first.result()).steps[4].status, "completed");

      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
      const port = (probe.address() as { port: number }).port;
      await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
      const server = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        env: { ...process.env, PORT: String(port), TEMPORAL_PORT: env.address.split(":").at(-1)!, DEV_RELOAD: "0" },
        stdio: "ignore",
      });
      const base = `http://127.0.0.1:${port}`;
      try {
        let response: Response | undefined;
        for (let attempt = 0; attempt < 100; attempt++) {
          try { response = await fetch(`${base}/api/agents?limit=1`); break; } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
        }
        assert.ok(response, "web server did not start");
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const page = await response.json() as { entries: { id: string }[]; nextPageToken: string };
        assert.equal(page.entries[0].id, second.workflowId);
        const next = await (await fetch(`${base}/api/agents?limit=1&token=${encodeURIComponent(page.nextPageToken)}`)).json() as { entries: { id: string }[] };
        assert.equal(next.entries[0].id, first.workflowId);
        const active = await (await fetch(`${base}/api/agents?section=active`)).json() as { entries: { id: string }[] };
        assert.deepEqual(active.entries.map((entry) => entry.id), [second.workflowId]);
        const history = await (await fetch(`${base}/api/agents?section=history`)).json() as { entries: { id: string }[] };
        assert.deepEqual(history.entries.map((entry) => entry.id), [first.workflowId, failed.workflowId, legacy.workflowId, research.workflowId]);
        const search = await (await fetch(`${base}/api/agents?section=history&limit=1&q=FAIL`)).json() as { entries: { id: string }[] };
        assert.deepEqual(search.entries.map((entry) => entry.id), [failed.workflowId]);
        const filtered = await (await fetch(`${base}/api/agents?section=history&status=COMPLETED&q=research`)).json() as { entries: { id: string }[] };
        assert.deepEqual(filtered.entries.map((entry) => entry.id), [first.workflowId]);
        const failures = await (await fetch(`${base}/api/agents?section=history&status=FAILED`)).json() as { entries: { id: string }[] };
        assert.deepEqual(failures.entries.map((entry) => entry.id), [failed.workflowId]);
        const dashboardResponse = await fetch(`${base}/api/dashboard`);
        assert.equal(dashboardResponse.status, 200);
        assert.equal(dashboardResponse.headers.get("cache-control"), "no-store");
        const dashboard = await dashboardResponse.json() as { total: number; running: number; completed: number; unsuccessful: number; durationSample: number; partial: boolean };
        assert.deepEqual([dashboard.total, dashboard.running, dashboard.completed, dashboard.unsuccessful], [5, 1, 3, 1]);
        assert.equal(dashboard.durationSample, 4);
        assert.equal(dashboard.partial, false);
        assert.equal((await fetch(`${base}/api/agents?section=history&status=Running`)).status, 400);
        assert.equal((await fetch(`${base}/api/agents?section=active&q=research`)).status, 400);
        assert.equal((await fetch(`${base}/api/agents?limit=0`)).status, 400);
        assert.equal((await fetch(`${base}/api/agents?token=bad!`)).status, 400);
        const detail = await (await fetch(`${base}/api/agents/${second.workflowId}?metadata=1`)).json() as { prompt: string; flow: FlowState };
        assert.equal(detail.prompt, "second research");
        assert.equal(detail.flow.steps[3].status, "waiting");
        const completed = await (await fetch(`${base}/api/agents/${first.workflowId}?metadata=1`)).json() as { prompt: string; flow: FlowState };
        assert.equal(completed.prompt, "first research");
        assert.equal(completed.flow.steps[4].status, "completed");
        const pdf = await fetch(`${base}/api/agents/${first.workflowId}/pdf`);
        assert.equal(pdf.status, 200);
        assert.equal(pdf.headers.get("content-type"), "application/pdf");
        assert.equal((await fetch(`${base}/api/agents/copilot-v4-${randomUUID()}`)).status, 404);
        const abortEvents = new AbortController();
        const events = await fetch(`${base}/api/agents/events?ids=${second.workflowId}`, { signal: abortEvents.signal });
        assert.equal(events.status, 200);
        const reader = events.body!.getReader();
        const decoder = new TextDecoder();
        let eventBuffer = "";
        const waitForSummary = async (predicate: (summary: any) => boolean) => {
          const deadline = Date.now() + 15000;
          while (Date.now() < deadline) {
            const chunk = await reader.read();
            if (chunk.done) throw new Error("Event stream ended");
            eventBuffer += decoder.decode(chunk.value, { stream: true });
            let end: number;
            while ((end = eventBuffer.indexOf("\n\n")) >= 0) {
              const event = eventBuffer.slice(0, end);
              eventBuffer = eventBuffer.slice(end + 2);
              const data = event.split("\n").find((line) => line.startsWith("data: "));
              if (data && predicate(JSON.parse(data.slice(6)))) return;
            }
          }
          throw new Error("Timed out waiting for live summary");
        };
        await waitForSummary((summary) => summary.id === second.workflowId && summary.attention === "review");
        const revise = await fetch(`${base}/api/agents/${second.workflowId}/decision`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ action: "revise", round: 1, feedback: "Revise this" }),
        });
        assert.equal(revise.status, 200);
        await waitForReview(second, 2);
        const approve = await fetch(`${base}/api/agents/${second.workflowId}/decision`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: base },
          body: JSON.stringify({ action: "approve", round: 2 }),
        });
        assert.equal(approve.status, 200);
        await second.result();
        await waitForSummary((summary) => summary.status === "COMPLETED");
        abortEvents.abort();

        const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
          method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify(body),
        });
        const start = async (message: string, workflow: string, simulateFailure = false) => {
          const response = await post("/api/agents", { message, workflow, simulateFailure });
          assert.equal(response.status, 202);
          return env.client.workflow.getHandle((await response.json() as { workflowId: string }).workflowId);
        };
        const detailOf = async (id: string) =>
          await (await fetch(`${base}/api/agents/${id}?metadata=1`)).json() as { workflow: string; flow: FlowState };
        const statuses = (flow: FlowState) => flow.steps.map((step) => `${step.id}:${step.status}`);

        // Without a gate, with a retried review.
        const quick = await start("quick topic", "quick-research", true);
        const quickState = await quick.result() as FlowState;
        assert.deepEqual(statuses(quickState), ["draft:completed", "quality:completed", "answer:completed"]);
        assert.ok(quickState.steps.every((step) =>
          typeof step.startedAt === "number" && typeof step.completedAt === "number" && step.completedAt >= step.startedAt));
        assert.equal(quickState.steps[1].attempt, 2);
        assert.match(quickState.steps[2].output!, /no separate factual review/);
        assert.ok(quickState.steps[0].tools?.some((tool) => tool.name === "wikipedia_search"));
        assert.equal(quickState.prompts, undefined);
        await Worker.runReplayHistory({ workflowsPath }, await quick.fetchHistory(), quick.workflowId);
        assert.equal((await detailOf(quick.workflowId)).workflow, "quick-research");
        const dashboardWithFactory = await (await fetch(`${base}/api/dashboard`)).json() as { total: number; workflows: { id: string; count: number }[] };
        assert.equal(dashboardWithFactory.total, 6);
        assert.equal(dashboardWithFactory.workflows.find((entry) => entry.id === "quick-research")?.count, 1);
        assert.equal((await fetch(`${base}/api/agents/${quick.workflowId}/pdf`)).status, 200);
        assert.equal((await post(`/api/agents/${quick.workflowId}/decision`, { action: "approve", round: 1 })).status, 409);

        // Parallel reviews, a gate and a revision, without tools.
        const plan = await start("login feature", "test-plan");
        const waitingPlan = await waitForReview(plan, 1);
        assert.deepEqual(statuses(waitingPlan),
          ["draft:completed", "coverage:completed", "risk:completed", "review:waiting", "answer:pending"]);
        assert.ok(typeof waitingPlan.steps[3].startedAt === "number");
        assert.equal(waitingPlan.steps[3].completedAt, undefined);
        assert.equal((await post(`/api/agents/${plan.workflowId}/decision`, { action: "revise", round: 1, feedback: "Add lockout" })).status, 200);
        await waitForReview(plan, 2);
        assert.equal((await post(`/api/agents/${plan.workflowId}/decision`, { action: "approve", round: 2 })).status, 200);
        await plan.result();
        const planCalls = calls.filter((call) => call.prompt.startsWith("User request:\nlogin feature"));
        assert.equal(planCalls.length, 7);
        assert.ok(planCalls.every((call) => call.availableTools.length === 0));
        assert.ok(planCalls[3].prompt.includes("Risk review:") && planCalls[3].prompt.includes("Human feedback:\nAdd lockout"));
        const planResult = await plan.result() as FlowState;
        assert.ok(typeof planResult.steps[3].startedAt === "number");
        assert.ok(typeof planResult.steps[3].completedAt === "number");
        assert.ok(planResult.steps[3].completedAt! >= planResult.steps[3].startedAt!);
        await Worker.runReplayHistory({ workflowsPath }, await plan.fetchHistory(), plan.workflowId);

        const failedSearch = await start("fail-search", "quick-research");
        await assert.rejects(failedSearch.result(), /Workflow execution failed/);

        // Totals cover every round, and failed runs keep what they spent.
        const cost = (amount: number) => ({ "test units": amount });
        assert.deepEqual(planResult.usage?.costs, cost(3.5));
        assert.equal(planResult.usage?.calls, 7);
        assert.deepEqual(planResult.steps[0].usage?.costs, cost(0.5));
        assert.deepEqual(quickState.usage, { calls: 3, inputTokens: 30, outputTokens: 6, costs: cost(1.5), unpriced: 0 });
        assert.deepEqual((await detailOf(failedSearch.workflowId)).flow.usage?.costs, cost(0.5));
        const { cost: totals } = await (await fetch(`${base}/api/dashboard`)).json() as {
          cost: { measuredRuns: number; incompleteRuns: number; totals: { amount: number; average: number }[] };
        };
        assert.deepEqual([totals.measuredRuns, totals.incompleteRuns, totals.totals[0].amount], [3, 0, 5.5]);
        assert.equal(totals.totals[0].average, 2.5);

        const routed = await post("/api/test-factory/v1/suggestions", { request: "can you test login?" });
        assert.equal((await routed.json() as { suggestion: { workflow: string } }).suggestion.workflow, "test-plan");

        const historyEntries = await (await fetch(`${base}/api/agents?section=history&limit=50`)).json() as { entries: { id: string; type: string }[] };
        assert.equal(historyEntries.entries.find((entry) => entry.id === plan.workflowId)?.type, "test-plan");
        assert.ok(!historyEntries.entries.some((entry) => entry.id.startsWith("route-")));
        assert.equal((await post("/api/agents", { message: "topic", workflow: "unknown" })).status, 400);

        // Frozen workflows stay readable under their registry ids.
        const simple = await env.client.workflow.start("simpleAgentFlowWorkflow", {
          taskQueue: queue, workflowId: `copilot-v4-${randomUUID()}`, args: ["simple topic", false],
        });
        await simple.result();
        await Worker.runReplayHistory({ workflowsPath }, await simple.fetchHistory(), simple.workflowId);
        const simpleDetail = await detailOf(simple.workflowId);
        assert.equal(simpleDetail.workflow, "quick-research");
        assert.deepEqual(statuses(simpleDetail.flow), ["draft:completed", "quality:completed", "answer:completed"]);
        assert.deepEqual(simpleDetail.flow.prompts?.map((prompt) => prompt.step).sort(), ["answer", "draft", "quality"]);
        assert.equal((await fetch(`${base}/api/agents/${simple.workflowId}/pdf`)).status, 200);
      } finally {
        server.kill("SIGTERM");
        await once(server, "exit");
      }
    });
  } finally {
    toolWorker.shutdown();
    webWorker.shutdown();
    await toolRun;
    await webRun;
    await env.teardown();
  }
});

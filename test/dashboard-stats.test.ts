import assert from "node:assert/strict";
import test from "node:test";
import { defaultPayloadConverter } from "@temporalio/common";
import type { Client } from "@temporalio/client";
import { aggregateDashboard, collectDashboard } from "../src/dashboard-stats.js";

const id = (number: number) => `0000000${number}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const time = (seconds: number) => ({ seconds, nanos: 0 });

test("aggregates every visibility page without exposing workflow input", async () => {
  const queries: string[] = [];
  const client = {
    connection: { withDeadline: (_deadline: number, call: () => unknown) => call() },
    workflow: { options: { namespace: "dashboard-test" } },
    workflowService: {
      listWorkflowExecutions: async ({ nextPageToken, query }: { nextPageToken?: Uint8Array; query: string }) => {
        queries.push(query);
        if (!nextPageToken) return { executions: [
          { execution: { workflowId: id(1), runId: "1" }, type: { name: "factoryWorkflow" }, status: 2, startTime: time(100), closeTime: time(120) },
          { execution: { workflowId: id(2), runId: "2" }, type: { name: "agentFlowWorkflow" }, status: 3, startTime: time(100), closeTime: time(140) },
          { execution: { workflowId: "route-ignored" }, type: { name: "routeRequestWorkflow" }, status: 2 },
        ], nextPageToken: Buffer.from("next") };
        return { executions: [
          { execution: { workflowId: id(3), runId: "3" }, type: { name: "simpleAgentFlowWorkflow" }, status: 1, startTime: time(200) },
          { execution: { workflowId: id(4), runId: "4" }, type: { name: "factoryWorkflow" }, status: 4, startTime: time(300) },
          { execution: { workflowId: id(1), runId: "1" }, type: { name: "factoryWorkflow" }, status: 2 },
        ] };
      },
      getWorkflowExecutionHistory: async ({ execution }: { execution: { workflowId: string } }) => {
        if (execution.workflowId === id(4)) throw new Error("unavailable");
        return { history: { events: [{ workflowExecutionStartedEventAttributes: { input: { payloads: [
          defaultPayloadConverter.toPayload("PRIVATE QUESTION"),
          defaultPayloadConverter.toPayload(false),
          defaultPayloadConverter.toPayload({ workflow: "test-plan" }),
        ] } } }] } };
      },
    },
  } as unknown as Client;

  const stats = await collectDashboard(client);
  assert.equal(queries.length, 2);
  assert.match(queries[0], /factoryWorkflow/);
  assert.equal(stats.total, 4);
  assert.equal(stats.running, 1);
  assert.equal(stats.completed, 1);
  assert.equal(stats.unsuccessful, 2);
  assert.equal(stats.medianMs, 30000);
  assert.equal(stats.durationSample, 2);
  assert.equal(stats.excludedDurations, 1);
  assert.equal(stats.partial, true);
  assert.equal(stats.unknownWorkflows, 1);
  assert.deepEqual(stats.workflows.map(({ id }) => id).sort(), ["quick-research", "reviewed-research", "test-plan", "unknown"]);
  assert.ok(!JSON.stringify(stats).includes("PRIVATE QUESTION"));
});

test("reports a partial scan if a later page is unavailable", async () => {
  const client = {
    connection: { withDeadline: (_deadline: number, call: () => unknown) => call() },
    workflow: { options: { namespace: "partial-test" } },
    workflowService: {
      listWorkflowExecutions: async ({ nextPageToken }: { nextPageToken?: Uint8Array }) => {
        if (nextPageToken) throw new Error("unavailable");
        return { executions: [{ execution: { workflowId: id(5) }, type: { name: "simpleAgentFlowWorkflow" }, status: 2 }], nextPageToken: Buffer.from("next") };
      },
    },
  } as unknown as Client;
  const stats = await collectDashboard(client);
  assert.equal(stats.partial, true);
  assert.equal(stats.total, 1);
  assert.equal(stats.missingStarts, 1);
  assert.equal(stats.medianMs, null);
});

test("totals cost per unit and workflow, flagging runs whose cost is incomplete", async () => {
  const usage = (costs: Record<string, number>, unpriced = 0) => ({ calls: 1, inputTokens: 10, outputTokens: 1, costs, unpriced });
  const { cost } = aggregateDashboard([
    { status: "COMPLETED", workflow: "test-plan", usage: usage({ "AI credits": 2 }) },
    { status: "COMPLETED", workflow: "test-plan", usage: usage({ "AI credits": 4 }) },
    { status: "FAILED", workflow: "quick-research", usage: usage({ "AI credits": 1 }, 1) },
    { status: "COMPLETED", workflow: "quick-research", usage: usage({ USD: 0.5 }) },
    { status: "COMPLETED", workflow: "test-plan" },
  ], false, 0);
  assert.deepEqual([cost.measuredRuns, cost.incompleteRuns, cost.unmeasuredRuns, cost.inputTokens], [4, 1, 1, 40]);
  assert.deepEqual(cost.totals, [
    { unit: "AI credits", amount: 7, average: 3, averageSample: 2 },
    { unit: "USD", amount: 0.5, average: 0.5, averageSample: 1 },
  ]);
  assert.deepEqual(cost.workflows.map(({ id, unit, amount }) => [id, unit, amount]),
    [["test-plan", "AI credits", 6], ["quick-research", "AI credits", 1], ["quick-research", "USD", 0.5]]);

  // A run that ended while an agent was working is missing that agent's cost.
  const client = {
    connection: { withDeadline: (_deadline: number, call: () => unknown) => call() },
    workflow: { options: { namespace: "memo-test" } },
    workflowService: {
      listWorkflowExecutions: async () => ({ executions: [{
        execution: { workflowId: id(6) }, type: { name: "agentFlowWorkflow" }, status: 5,
        memo: { fields: { runUsage: defaultPayloadConverter.toPayload({ usage: usage({ USD: 1 }), inFlight: 2 }) } },
      }] }),
    },
  } as unknown as Client;
  assert.equal((await collectDashboard(client)).cost.incompleteRuns, 1);
});

test("includes terminal statuses, excludes invalid durations and buckets long histories", () => {
  const stats = aggregateDashboard([
    { status: "COMPLETED", workflow: "test-plan", start: 0, close: 1000 },
    { status: "TIMED_OUT", workflow: "test-plan", start: 1000, close: 5000 },
    { status: "TERMINATED", workflow: "test-plan", start: 2000, close: 9000 },
    { status: "FAILED", workflow: "test-plan", start: 5000, close: 1000 },
    { status: "OTHER", workflow: "unknown", start: 50 * 86400000 },
  ], false, 1);
  assert.equal(stats.medianMs, 4000);
  assert.equal(stats.durationSample, 3);
  assert.equal(stats.excludedDurations, 1);
  assert.equal(stats.unsuccessful, 3);
  assert.equal(stats.timelineUnit, "week");
  assert.equal(stats.statuses.find((item) => item.status === "OTHER")?.count, 1);
});

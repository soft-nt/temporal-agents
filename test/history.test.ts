import assert from "node:assert/strict";
import test from "node:test";
import type { Client } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { listRuns } from "../src/history.js";

test("history search resumes bounded scans without skipping matches and reports missing metadata", async () => {
  const prompts = ["one", "unavailable", "three", "four", "Match five", "match six", "seven"];
  const ids = prompts.map((_, index) =>
    `copilot-v4-${String(index).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`);
  const client = {
    connection: { withDeadline: (_deadline: number, call: () => unknown) => call() },
    workflow: { options: { namespace: "test" } },
    workflowService: {
      listWorkflowExecutions: async ({ pageSize, nextPageToken }: { pageSize: number; nextPageToken?: Uint8Array }) => {
        const start = nextPageToken ? Number(Buffer.from(nextPageToken).toString()) : 0;
        const end = Math.min(start + pageSize, prompts.length);
        return {
          executions: ids.slice(start, end).map((id) => ({
            execution: { workflowId: id }, type: { name: "agentFlowWorkflow" }, status: 2,
          })),
          nextPageToken: end < prompts.length ? Buffer.from(String(end)) : undefined,
        };
      },
      getWorkflowExecutionHistory: async ({ execution }: { execution: { workflowId: string } }) => {
        const index = ids.indexOf(execution.workflowId);
        if (index === 1) throw new Error("metadata unavailable");
        return { history: { events: [{ workflowExecutionStartedEventAttributes: {
          input: { payloads: [defaultPayloadConverter.toPayload(prompts[index])] },
        } }] } };
      },
    },
  } as unknown as Client;

  const first = await listRuns(client, 1, undefined, "history", "MATCH");
  assert.deepEqual(first.entries, []);
  assert.equal(first.metadataUnavailable, 1);
  assert.ok(first.nextPageToken);
  const second = await listRuns(client, 1, Buffer.from(first.nextPageToken, "base64url"), "history", "MATCH");
  assert.deepEqual(second.entries.map((entry) => entry.prompt), ["Match five"]);
  assert.ok(second.nextPageToken);
  const third = await listRuns(client, 1, Buffer.from(second.nextPageToken, "base64url"), "history", "MATCH");
  assert.deepEqual(third.entries.map((entry) => entry.prompt), ["match six"]);
});

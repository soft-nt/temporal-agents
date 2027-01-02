import { defaultPayloadConverter, fromPayloadsAtIndex } from "@temporalio/common";
import type { Client } from "@temporalio/client";
import { supportedWorkflowQuery, workflowAdapter } from "./workflow-adapters.js";

export type RunMetadata = { prompt?: string; simulateFailure?: boolean };
export type HistoryEntry = RunMetadata & {
  id: string;
  type: string;
  status: string;
  startedAt?: string;
};

const statuses = ["UNSPECIFIED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "CONTINUED_AS_NEW", "TIMED_OUT", "PAUSED"];
export const historyStatuses = ["COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"] as const;
export type HistoryStatus = typeof historyStatuses[number];
const temporalStatus: Record<HistoryStatus, string> = {
  COMPLETED: "Completed", FAILED: "Failed", CANCELLED: "Canceled", TERMINATED: "Terminated", TIMED_OUT: "TimedOut",
};

export async function readRunMetadata(client: Client, id: string, runId?: string): Promise<RunMetadata> {
  try {
    const response = await client.connection.withDeadline(Date.now() + 3000, () =>
      client.workflowService.getWorkflowExecutionHistory({
        namespace: client.workflow.options.namespace,
        execution: { workflowId: id, runId },
        maximumPageSize: 1,
      }),
    );
    const payloads = response.history?.events?.[0]?.workflowExecutionStartedEventAttributes?.input?.payloads;
    const prompt = fromPayloadsAtIndex<unknown>(defaultPayloadConverter, 0, payloads);
    const simulateFailure = fromPayloadsAtIndex<unknown>(defaultPayloadConverter, 1, payloads);
    return {
      ...(typeof prompt === "string" ? { prompt } : {}),
      ...(typeof simulateFailure === "boolean" ? { simulateFailure } : {}),
    };
  } catch {
    return {};
  }
}

export async function listRuns(
  client: Client, pageSize: number, token?: Uint8Array, section?: "active" | "history",
  search = "", status?: HistoryStatus,
  range: { startedAfter?: string; startedBefore?: string } = {},
) {
  const entries: HistoryEntry[] = [];
  let nextPageToken = token;
  let pages = 0;
  let metadataUnavailable = 0;
  const term = search.trim().toLocaleLowerCase();
  do {
    const response = await client.connection.withDeadline(Date.now() + 5000, () =>
      client.workflowService.listWorkflowExecutions({
        namespace: client.workflow.options.namespace,
        query: supportedWorkflowQuery() +
          (status ? ` AND ExecutionStatus = '${temporalStatus[status]}'` :
            section === "active" ? " AND ExecutionStatus = 'Running'" :
              section === "history" ? " AND ExecutionStatus != 'Running'" : "") +
          (range.startedAfter ? ` AND StartTime >= '${range.startedAfter}'` : "") +
          (range.startedBefore ? ` AND StartTime <= '${range.startedBefore}'` : ""),
        pageSize: pageSize - entries.length,
        nextPageToken,
      }),
    );
    nextPageToken = response.nextPageToken?.length ? response.nextPageToken : undefined;
    const candidates: HistoryEntry[] = [];
    for (const execution of response.executions ?? []) {
      const id = execution.execution?.workflowId;
      const adapter = id && workflowAdapter(execution.type?.name ?? "", id);
      if (!id || !adapter) continue;
      const seconds = Number(execution.startTime?.seconds);
      candidates.push({
        id,
        type: adapter.type,
        status: statuses[execution.status ?? 0] ?? "UNKNOWN",
        ...(Number.isFinite(seconds) ? { startedAt: new Date(seconds * 1000).toISOString() } : {}),
      });
    }
    for (let i = 0; i < candidates.length; i += 5) {
      await Promise.all(candidates.slice(i, i + 5).map(async (entry) => {
        Object.assign(entry, await readRunMetadata(client, entry.id));
      }));
    }
    for (const entry of candidates) {
      if (term && !entry.prompt) metadataUnavailable++;
      if (!term || entry.prompt?.toLocaleLowerCase().includes(term)) entries.push(entry);
    }
    pages++;
  } while (nextPageToken && entries.length < pageSize && pages < (term ? 3 : 10));

  return { entries, nextPageToken: nextPageToken ? Buffer.from(nextPageToken).toString("base64url") : undefined, metadataUnavailable };
}

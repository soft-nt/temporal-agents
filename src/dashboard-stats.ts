import type { Client } from "@temporalio/client";
import { readRunMetadata } from "./history.js";
import { supportedWorkflowQuery, workflowAdapter } from "./workflow-adapters.js";
import { findWorkflow } from "./workflows/registry.js";

const statuses = ["OTHER", "RUNNING", "COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "OTHER", "TIMED_OUT", "OTHER"];
const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"]);
const unsuccessful = new Set(["FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"]);

type Timestamp = { seconds?: number | string | { toString(): string } | null; nanos?: number | null } | null | undefined;

function milliseconds(value: Timestamp): number | undefined {
  if (value?.seconds == null) return undefined;
  const result = Number(value.seconds) * 1000 + (value.nanos ?? 0) / 1e6;
  return Number.isFinite(result) && Number.isFinite(new Date(result).getTime()) ? result : undefined;
}

type Entry = { status: string; workflow: string; start?: number; close?: number };

function bucketStart(time: number, unit: "day" | "week" | "month"): number {
  const date = new Date(time);
  date.setUTCHours(0, 0, 0, 0);
  if (unit === "week") date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (unit === "month") date.setUTCDate(1);
  return date.getTime();
}

export function aggregateDashboard(entries: Entry[], partial: boolean, unknownWorkflows: number) {
  const counts: Record<string, number> = {};
  const workflowCounts: Record<string, number> = Object.create(null);
  const starts: number[] = [];
  const durations: number[] = [];
  let excludedDurations = 0;
  for (const entry of entries) {
    counts[entry.status] = (counts[entry.status] ?? 0) + 1;
    workflowCounts[entry.workflow] = (workflowCounts[entry.workflow] ?? 0) + 1;
    if (entry.start !== undefined) starts.push(entry.start);
    if (terminal.has(entry.status)) {
      if (entry.start !== undefined && entry.close !== undefined && entry.close >= entry.start) {
        durations.push(entry.close - entry.start);
      } else excludedDurations++;
    }
  }
  durations.sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  const medianMs = durations.length === 0 ? null : durations.length % 2
    ? durations[middle] : (durations[middle - 1] + durations[middle]) / 2;
  const span = starts.length ? Math.max(...starts) - Math.min(...starts) : 0;
  const unit = span <= 45 * 86400000 ? "day" : span <= 730 * 86400000 ? "week" : "month";
  const buckets = new Map<number, number>();
  for (const start of starts) {
    const bucket = bucketStart(start, unit);
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
  }
  return {
    generatedAt: new Date().toISOString(),
    partial,
    unknownWorkflows,
    total: entries.length,
    running: counts.RUNNING ?? 0,
    completed: counts.COMPLETED ?? 0,
    unsuccessful: [...unsuccessful].reduce((sum, status) => sum + (counts[status] ?? 0), 0),
    statuses: Object.entries(counts).map(([status, count]) => ({ status, count })),
    workflows: Object.entries(workflowCounts).map(([id, count]) => ({
      id, label: findWorkflow(id)?.title ?? (id === "unknown" ? "Unknown" : id), count,
    })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    timeline: [...buckets.entries()].sort(([a], [b]) => a - b)
      .map(([start, count]) => ({ start: new Date(start).toISOString().slice(0, 10), count })),
    timelineUnit: unit,
    missingStarts: entries.length - starts.length,
    medianMs,
    durationSample: durations.length,
    excludedDurations,
  };
}

export async function collectDashboard(client: Client) {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  const deadline = Date.now() + 20000;
  let token: Uint8Array | undefined;
  let partial = false;
  let unknownWorkflows = 0;
  let pages = 0;
  do {
    if (Date.now() >= deadline || pages >= 200) {
      partial = true;
      break;
    }
    let response: Awaited<ReturnType<typeof client.workflowService.listWorkflowExecutions>>;
    try {
      response = await client.connection.withDeadline(Math.min(deadline, Date.now() + 5000), () =>
        client.workflowService.listWorkflowExecutions({
          namespace: client.workflow.options.namespace,
          query: supportedWorkflowQuery(),
          pageSize: 100,
          nextPageToken: token,
        }));
    } catch (error) {
      if (!pages) throw error;
      partial = true;
      break;
    }
    pages++;
    token = response.nextPageToken?.length ? response.nextPageToken : undefined;
    const candidates = (response.executions ?? []).flatMap((execution) => {
      const id = execution.execution?.workflowId;
      const runId = execution.execution?.runId ?? "";
      const adapter = id && workflowAdapter(execution.type?.name ?? "", id);
      if (!id || !adapter || seen.has(`${id}:${runId}`)) return [];
      seen.add(`${id}:${runId}`);
      return [{ id, runId, adapter, execution }];
    });
    for (let i = 0; i < candidates.length; i += 5) {
      const batch = candidates.slice(i, i + 5);
      await Promise.all(batch.map(async ({ id, runId, adapter, execution }) => {
        let workflow = adapter.workflow;
        if (!workflow && Date.now() < deadline) workflow = (await readRunMetadata(client, id, runId)).workflow;
        if (!workflow) {
          unknownWorkflows++;
          partial = true;
        }
        entries.push({
          workflow: workflow ?? "unknown",
          status: statuses[execution.status ?? 0] ?? "OTHER",
          start: milliseconds(execution.startTime),
          close: milliseconds(execution.closeTime),
        });
      }));
    }
  } while (token);
  return aggregateDashboard(entries, partial, unknownWorkflows);
}

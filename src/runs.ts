import { randomUUID } from "node:crypto";
import { WorkflowNotFoundError, type Client } from "@temporalio/client";
import type { factoryWorkflow, routeRequestWorkflow } from "./temporal/workflows.js";
import { parseSuggestion, routerChoices } from "./router.js";
import type { FlowState, HumanDecision } from "./temporal/types.js";
import { taskQueue } from "./temporal/queues.js";
import { validWorkflowId } from "./image-store.js";
import { historyStatuses, listRuns, readRunMetadata, type HistoryStatus } from "./history.js";
import { needsReview, workflowAdapter } from "./workflow-adapters.js";
import { agentStepIds, findWorkflow, groups, hasReview, stepsOf, workflowCatalog, workflows } from "./workflows/registry.js";
import type { WorkflowDefinition } from "./workflows/types.js";
import { emptyUsage, type Usage } from "./usage.js";

export const runStatuses = ["RUNNING", ...historyStatuses] as const;
/** Ids of the agent steps that produce content, across all workflows. */
export const contentParts = agentStepIds() as [string, ...string[]];
export const workflowIds = workflows.map((workflow) => workflow.id) as [string, ...string[]];

export class RunError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function startWorkflow(
  client: Client, definition: WorkflowDefinition, message: string, simulateFailure = false,
): Promise<string> {
  const workflowId = randomUUID();
  await client.workflow.start<typeof factoryWorkflow>("factoryWorkflow", {
    taskQueue, workflowId, args: [message, simulateFailure, { workflow: definition.id, stages: definition.stages }],
  });
  return workflowId;
}

export async function readFlow(client: Client, id: string) {
  const handle = client.workflow.getHandle(id);
  const description = await client.connection.withDeadline(Date.now() + 5000, () => handle.describe());
  const adapter = workflowAdapter(description.type, id);
  let flow: FlowState | undefined;
  if (adapter) {
    try {
      flow = adapter.normalize(await client.connection.withDeadline(Date.now() + 3000, () => handle.query<unknown>("flowState")));
    } catch (error) {
      console.error("Could not query workflow progress:", error);
    }
  }
  // Only the first step of the second stage is ever retried.
  if (flow?.steps[1]?.status === "running") {
    const activity = description.raw.pendingActivities?.find((item) =>
      ["agentStep", "qualityAgent", "runAgent"].includes(item.activityType?.name ?? "") &&
      item.lastFailure && (item.attempt ?? 0) > 1);
    if (activity) {
      flow.steps[1].retrying = true;
      flow.steps[1].attempt = activity.attempt ?? undefined;
    }
  }
  if (adapter && description.status.name === "COMPLETED" && !flow) {
    flow = adapter.normalize(await handle.result());
  }
  // A run that ended with agents still working never learned what they cost.
  const inFlight = flow?.steps.filter((step) => step.status === "running").length ?? 0;
  if (flow && inFlight && description.status.name !== "RUNNING") {
    const usage = flow.usage ?? emptyUsage();
    flow = { ...flow, usage: { ...usage, unpriced: usage.unpriced + inFlight } };
  }
  return { handle, description, adapter, flow };
}

export async function submitHumanDecision(client: Client, id: string, decision: HumanDecision): Promise<boolean> {
  const handle = client.workflow.getHandle(id);
  const { type, status } = await handle.describe();
  // The frozen quick workflow has no decision handler; factory runs without a gate reject the update themselves.
  if (status.name !== "RUNNING" || type === "simpleAgentFlowWorkflow") return false;
  return client.connection.withDeadline(Date.now() + 10000, () =>
    handle.executeUpdate<boolean, [HumanDecision]>("humanDecision", {
      args: [decision],
      updateId: `decision-${decision.round}-${decision.action}`,
    }),
  );
}

export type RunServiceOptions = {
  getClient: () => Promise<Client>;
  appUrl: string;
  timelineUrl: (workflowId: string, runId: string) => string;
};

export type ListFilter = {
  search?: unknown;
  status?: unknown;
  startedAfter?: unknown;
  startedBefore?: unknown;
  cursor?: unknown;
  limit?: unknown;
};

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new RunError(400, `${name} must be text of at most ${max.toLocaleString("en-US")} characters.`);
  }
  return value.trim();
}

function date(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(value)
    ? new Date(value) : undefined;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    throw new RunError(400, `${name} must be a date (YYYY-MM-DD) or an ISO 8601 time with a time zone.`);
  }
  return parsed.toISOString();
}

function failureMessage(error: unknown): string {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) current = current.cause;
  return current instanceof Error ? current.message.slice(0, 500) : "Unknown failure";
}

/** Caller-facing view of runs for the API and MCP server. Agent prompts are never included. */
export function createRunService({ getClient, appUrl, timelineUrl }: RunServiceOptions) {
  const uiUrl = (id: string) => `${appUrl}/session/${id.replace(/^copilot-v4-/, "")}`;

  async function guard<T>(operation: (client: Client) => Promise<T>): Promise<T> {
    try {
      return await operation(await getClient());
    } catch (error) {
      if (error instanceof RunError) throw error;
      if (error instanceof WorkflowNotFoundError) {
        throw new RunError(404, "Run not found. The Temporal development server may have restarted.");
      }
      console.error("Run request failed:", error);
      throw new RunError(503, "Could not reach Temporal. Check the development server and worker.");
    }
  }

  async function load(client: Client, id: unknown) {
    if (typeof id !== "string" || !validWorkflowId(id)) throw new RunError(404, "Run not found.");
    const run = await readFlow(client, id);
    if (!run.adapter) throw new RunError(404, "Run not found.");
    const workflow = run.flow?.workflow ?? run.adapter.workflow ??
      (await readRunMetadata(client, id, run.description.runId)).workflow ?? "unknown";
    return { ...run, id, workflow, status: run.description.status.name as string };
  }

  async function getRun(id: unknown) {
    return guard(async (client) => {
      const run = await load(client, id);
      const { flow, status } = run;
      const running = status === "RUNNING";
      const steps = flow?.steps.map((step) => ({
        name: step.id,
        status: !running && (step.status === "running" || step.status === "waiting") ? "failed" : step.status,
        ...(step.attempt ? { attempt: step.attempt } : {}),
        ...(step.retrying ? { retrying: true } : {}),
        ...(step.usage ? { usage: step.usage } : {}),
        ...(step.tools?.length ? {
          activity: step.tools.map(({ name, status, detail }) => ({ tool: name, status, ...(detail ? { detail } : {}) })),
        } : {}),
      }));
      let failure: string | undefined;
      if (!running && status !== "COMPLETED") {
        try {
          await client.connection.withDeadline(Date.now() + 3000, () => run.handle.result());
        } catch (error) {
          failure = failureMessage(error);
        }
      }
      const question = flow?.rounds?.[0]?.text ??
        (await readRunMetadata(client, run.id, run.description.runId)).prompt;
      const answerReady = status === "COMPLETED" && !!flow?.steps.at(-1)?.output;
      const progress = flow ? {
        round: flow.round,
        steps,
        ...(flow.usage ? { usage: flow.usage } : {}),
        feedbackHistory: (flow.rounds ?? []).filter((item) => item.type === "revision")
          .map(({ round, text }) => ({ round, feedback: text })),
        availableContent: flow.steps.filter((step) => step.kind === "agent" && step.status === "completed" && step.output)
          .map((step) => step.id),
      } : { progressUnavailable: "Progress is unavailable. Check that the worker is running." };
      const view: {
        round?: number; steps?: typeof steps; feedbackHistory?: { round: number; feedback: string }[];
        availableContent?: string[]; progressUnavailable?: string; usage?: Usage;
      } = progress;
      return {
        id: run.id,
        workflow: run.workflow,
        status,
        startedAt: run.description.startTime?.toISOString(),
        ...(run.description.closeTime ? { closedAt: run.description.closeTime.toISOString() } : {}),
        question,
        needsReview: running && needsReview(flow),
        ...view,
        ...(failure ? { failure } : {}),
        links: {
          ui: uiUrl(run.id),
          temporal: timelineUrl(run.id, run.description.runId),
          ...(answerReady ? { pdf: `${appUrl}/api/agents/${run.id}/pdf` } : {}),
        },
      };
    });
  }

  return {
    catalog: () => workflowCatalog(),

    async suggest(request: unknown) {
      const message = text(request, "request", 12000);
      return guard(async (client) => {
        let response = "";
        try {
          response = await client.connection.withDeadline(Date.now() + 55000, () =>
            client.workflow.execute<typeof routeRequestWorkflow>("routeRequestWorkflow", {
              taskQueue, workflowId: `route-${randomUUID()}`, args: [message, routerChoices()],
              workflowExecutionTimeout: "50 seconds",
            }));
        } catch (error) {
          console.error("Could not route the request:", error);
        }
        const suggestion = parseSuggestion(response);
        const definition = findWorkflow(suggestion?.workflow);
        return suggestion && definition
          ? { suggestion: { ...suggestion, title: definition.title, group: groups[definition.group] ?? definition.group } }
          : { suggestion: null, reason: "No workflow could be suggested. Choose one yourself." };
      });
    },

    async start(question: unknown, workflow: unknown, options: { simulateFailure?: boolean } = {}) {
      const message = text(question, "question", 12000);
      const definition = findWorkflow(workflow);
      if (!definition) throw new RunError(400, `workflow must be one of ${workflowIds.join(", ")}.`);
      return guard(async (client) => {
        const id = await client.connection.withDeadline(Date.now() + 10000, () =>
          startWorkflow(client, definition, message, options.simulateFailure ?? false));
        return { id, workflow: definition.id, links: { ui: uiUrl(id) } };
      });
    },

    async list(filter: ListFilter = {}) {
      const { search, status, cursor } = filter;
      const limit = filter.limit === undefined ? 20 : Number(filter.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RunError(400, "limit must be from 1 to 50.");
      if (search !== undefined && (typeof search !== "string" || search.length > 200)) {
        throw new RunError(400, "search must be text of at most 200 characters.");
      }
      if (status !== undefined && !(runStatuses as readonly unknown[]).includes(status)) {
        throw new RunError(400, `status must be one of ${runStatuses.join(", ")}.`);
      }
      if (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(cursor))) {
        throw new RunError(400, "Invalid cursor.");
      }
      const startedAfter = date(filter.startedAfter, "startedAfter");
      const startedBefore = date(filter.startedBefore, "startedBefore");
      return guard(async (client) => {
        const page = await listRuns(
          client, limit, cursor ? Buffer.from(cursor, "base64url") : undefined,
          status === "RUNNING" ? "active" : undefined, search,
          status === "RUNNING" ? undefined : status as HistoryStatus | undefined,
          { startedAfter, startedBefore },
        );
        const runs = [];
        for (let i = 0; i < page.entries.length; i += 5) {
          runs.push(...await Promise.all(page.entries.slice(i, i + 5).map(async (entry) => {
            let waiting = false;
            const definition = findWorkflow(entry.type);
            if (entry.status === "RUNNING" && definition && hasReview(definition)) {
              try {
                const run = await readFlow(client, entry.id);
                waiting = needsReview(run.flow);
              } catch {
                waiting = false;
              }
            }
            return {
              id: entry.id, workflow: entry.type, status: entry.status, startedAt: entry.startedAt,
              question: entry.prompt, needsReview: waiting, links: { ui: uiUrl(entry.id) },
            };
          })));
        }
        return {
          runs,
          ...(page.nextPageToken ? { nextCursor: page.nextPageToken } : {}),
          ...(page.metadataUnavailable ? { incomplete: "Some runs could not be searched." } : {}),
        };
      });
    },

    get: getRun,

    async content(id: unknown, part: unknown) {
      if (!(contentParts as readonly unknown[]).includes(part)) {
        throw new RunError(400, `part must be one of ${contentParts.join(", ")}.`);
      }
      const selected = part as string;
      return guard(async (client) => {
        const run = await load(client, id);
        const base = { id: run.id, part: selected, round: run.flow?.round };
        const step = run.flow?.steps.find((item) => item.id === selected);
        if (step?.status === "completed" && step.output) return { ...base, available: true, content: step.output };
        const definition = findWorkflow(run.workflow);
        const reason = !run.flow ? "Progress is unavailable. Check that the worker is running." :
          definition && !stepsOf(definition).some((item) => item.id === selected)
            ? `The ${run.workflow} workflow has no ${selected} step.` :
            step?.status === "failed" || run.status !== "RUNNING" ? `The run is ${run.status.toLowerCase()} and did not produce this part.` :
              "This part is not ready yet.";
        return { ...base, available: false, reason };
      });
    },

    async decide(id: unknown, round: unknown, action: unknown, feedback?: unknown) {
      if ((action !== "approve" && action !== "revise") || !Number.isSafeInteger(round) || (round as number) < 1) {
        throw new RunError(400, "Provide the current round and the action 'approve' or 'revise'.");
      }
      const decision: HumanDecision = {
        round: round as number,
        action,
        ...(action === "revise" ? { feedback: text(feedback, "feedback", 12000) } : {}),
      };
      return guard(async (client) => {
        const run = await load(client, id);
        if (run.status !== "RUNNING" || !await submitHumanDecision(client, run.id, decision)) {
          throw new RunError(409, "This decision is not expected. Check the run status and round.");
        }
        return { accepted: true, id: run.id, round: decision.round, action };
      });
    },
  };
}

export type RunService = ReturnType<typeof createRunService>;

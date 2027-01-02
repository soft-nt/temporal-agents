import { WorkflowNotFoundError, type Client } from "@temporalio/client";
import type { FlowState, HumanDecision } from "../src/temporal/types.js";

export const reviewId = "copilot-v4-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const failedId = "copilot-v4-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type FakeRun = { type: string; status: string; flow: FlowState };

export function fakeTemporal() {
  const runs = new Map<string, FakeRun>([[reviewId, {
    type: "agentFlowWorkflow",
    status: "RUNNING",
    flow: {
      round: 2,
      rounds: [{ round: 1, type: "request", text: "Why is the sky blue?" }, { round: 2, type: "revision", text: "Shorter" }],
      prompts: [{ round: 2, step: 0, attempt: 1, instructions: "SECRET PROMPT", input: "SECRET PROMPT", tools: [] }],
      steps: [{ status: "completed", output: "The draft" }, { status: "completed", output: "Quality notes" },
        { status: "completed", output: "Source notes" }, { status: "waiting" }, { status: "pending" }],
    },
  }], [failedId, {
    type: "simpleAgentFlowWorkflow",
    status: "FAILED",
    flow: {
      round: 1,
      rounds: [{ round: 1, type: "request", text: "Broken" }],
      steps: [{ status: "failed", output: "Research failed." }, { status: "pending" }, { status: "skipped" },
        { status: "skipped" }, { status: "pending" }],
    },
  }]]);
  const decisions: HumanDecision[] = [];
  const started: { type: string; args: unknown[] }[] = [];
  const queries: string[] = [];
  /** Router replies returned, in order, by the next suggestion requests. */
  const routes: string[] = [];

  const client = {
    connection: { withDeadline: (_: number, run: () => unknown) => run() },
    workflow: {
      options: { namespace: "default" },
      start: async (type: string, options: { args: unknown[] }) => { started.push({ type, args: options.args }); },
      execute: async () => routes.shift() ?? "",
      getHandle: (id: string) => {
        const find = () => {
          const run = runs.get(id);
          if (!run) throw new WorkflowNotFoundError("missing", id, undefined);
          return run;
        };
        return {
          describe: async () => ({
            type: find().type, status: { name: find().status }, runId: "run", raw: {}, startTime: new Date(0),
          }),
          query: async () => structuredClone(find().flow),
          result: async () => { throw new Error("Workflow failed", { cause: new Error("Wikipedia is unavailable") }); },
          executeUpdate: async (_: string, { args }: { args: [HumanDecision] }) => {
            if (args[0].round !== find().flow.round || find().flow.steps[3].status !== "waiting") return false;
            decisions.push(args[0]);
            find().flow.steps[3].status = "completed";
            return true;
          },
        };
      },
    },
    workflowService: {
      listWorkflowExecutions: async ({ query }: { query: string }) => {
        queries.push(query);
        return {
          executions: [...runs].map(([workflowId, run]) => ({
            execution: { workflowId }, type: { name: run.type }, status: run.status === "RUNNING" ? 1 : 3,
            startTime: { seconds: 0 },
          })),
        };
      },
      getWorkflowExecutionHistory: async () => ({ history: { events: [] } }),
    },
  } as unknown as Client;

  return { client, runs, decisions, started, queries, routes };
}

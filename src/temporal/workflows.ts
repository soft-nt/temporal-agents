import { ActivityFailure, ApplicationFailure, condition, defineQuery, defineSignal, defineUpdate, patched, proxyActivities, setHandler, upsertMemo } from "@temporalio/workflow";
import { addUsage, emptyUsage, isUsage, type Usage } from "../usage.js";
import type { Activities } from "./activities.js";
import type { FactoryPlan, FlowState, FlowStep, HumanDecision, ResearchProgress } from "./types.js";
import type { AgentStep } from "../workflows/types.js";
import type { RouterChoice } from "../router.js";

export { agentFlowWorkflow, simpleAgentFlowWorkflow } from "./legacy-workflows.js";

const once = proxyActivities<Activities>({
  startToCloseTimeout: "130 seconds",
  scheduleToCloseTimeout: "150 seconds",
  retry: { maximumAttempts: 1 },
});
const retrying = proxyActivities<Activities>({
  startToCloseTimeout: "130 seconds",
  scheduleToCloseTimeout: "300 seconds",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});

const routing = proxyActivities<Activities>({
  startToCloseTimeout: "45 seconds",
  scheduleToCloseTimeout: "50 seconds",
  retry: { maximumAttempts: 1 },
});

/** Asks the router agent which workflow fits a request. It never starts one, and is not listed in history. */
export async function routeRequestWorkflow(request: string, choices: RouterChoice[]) {
  return routing.routeRequest({ request, choices });
}

/** Runs any registered workflow. The plan is an argument so editing a definition cannot break replay. */
export async function factoryWorkflow(request: string, simulateFailure: boolean, plan: FactoryPlan) {
  const pending = (): FlowStep[] => plan.stages.flat().map(({ id, kind }) => ({ id, kind, status: "pending" }));
  const state: FlowState = {
    workflow: plan.workflow,
    round: 1,
    rounds: [{ round: 1, type: "request", text: request }],
    steps: pending(),
  };
  const find = (id: string) => state.steps.find((step) => step.id === id);
  let decision: HumanDecision | undefined;

  setHandler(defineQuery<FlowState>("flowState"), () => state);
  setHandler(defineSignal<[ResearchProgress]>("researchProgress"), (input) => {
    const step = input && input.round === state.round ? find(input.step) : undefined;
    if (!step || step.status !== "running" ||
        (input.name !== "wikipedia_search" && input.name !== "wikipedia_read") ||
        !["completed", "failed"].includes(input.status) ||
        typeof input.id !== "string" || !input.id || input.id.length > 800 ||
        (input.detail !== undefined && (typeof input.detail !== "string" || input.detail.length > 500))) return;
    const tools = step.tools ??= [];
    const existing = tools.find((tool) => tool.id === input.id);
    if (existing) {
      existing.status = input.status;
      if (input.detail) existing.detail = input.detail;
    } else if (tools.length < 60) {
      tools.push({ id: input.id, name: input.name, status: input.status, ...(input.detail ? { detail: input.detail } : {}) });
    }
  });
  setHandler(defineUpdate<boolean, [HumanDecision]>("humanDecision"), (input) => {
    if (!input || !state.steps.some((step) => step.kind === "review" && step.status === "waiting") ||
        input.round !== state.round || decision ||
        (input.action !== "approve" && input.action !== "revise") ||
        (input.action === "revise" && (typeof input.feedback !== "string" || !input.feedback.trim() || input.feedback.length > 12000))) return false;
    decision = input;
    return true;
  });

  const agents = plan.stages.flat().filter((step): step is AgentStep => step.kind === "agent");
  const outputs = new Map<string, string>();
  const labelled = (ids: string[]) => agents.filter((agent) => ids.includes(agent.id) && outputs.has(agent.id))
    .map((agent) => ({ label: agent.outputLabel, content: outputs.get(agent.id)! }));
  let revision: { previous: { label: string; content: string }[]; feedback: string } | undefined;

  // The memo is returned with run listings, so the dashboard can total cost without querying each run.
  function publishUsage() {
    if (!patched("usage-memo")) return;
    upsertMemo({ runUsage: {
      usage: state.usage ?? emptyUsage(),
      inFlight: state.steps.filter((step) => step.status === "running").length,
    } });
  }

  function recordUsage(usage: Usage) {
    state.usage = addUsage(state.usage ?? emptyUsage(), usage);
  }

  function failureUsage(error: unknown): Usage {
    const cause = error instanceof ActivityFailure ? error.cause : undefined;
    const usage = cause instanceof ApplicationFailure ? cause.details?.[0] : undefined;
    return isUsage(usage) ? usage : { ...emptyUsage(), unpriced: 1 };
  }

  async function run(spec: AgentStep, stageIndex: number, position: number) {
    const index = state.steps.findIndex((step) => step.id === spec.id);
    state.steps[index] = { ...state.steps[index], status: "running", startedAt: Date.now() };
    const fail = simulateFailure && state.round === 1 && stageIndex === 1 && position === 0;
    publishUsage();
    try {
      const result = await (fail ? retrying : once).agentStep({
        step: spec,
        request,
        round: state.round,
        inputs: labelled(spec.inputs),
        ...(stageIndex === 0 && revision ? revision : {}),
        ...(fail ? { simulateFailure: true } : {}),
      });
      outputs.set(spec.id, result.content);
      state.steps[index] = {
        ...state.steps[index], status: "completed", completedAt: Date.now(), output: result.content, attempt: result.attempt,
        ...(result.usage ? { usage: result.usage } : {}),
      };
      if (result.usage) recordUsage(result.usage);
      publishUsage();
    } catch (error) {
      const usage = failureUsage(error);
      state.steps[index] = { ...state.steps[index], status: "failed", completedAt: Date.now(), usage };
      if (spec.requireSearch) state.steps[index].output = "Research failed. Search may be unavailable or rate-limited; check the worker logs.";
      recordUsage(usage);
      publishUsage();
      throw error;
    }
  }

  while (true) {
    let revised = false;
    for (const [stageIndex, stage] of plan.stages.entries()) {
      const gate = stage.find((step) => step.kind === "review");
      if (!gate) {
        await Promise.all(stage.map((step, position) => run(step as AgentStep, stageIndex, position)));
        continue;
      }
      const index = state.steps.findIndex((step) => step.id === gate.id);
      state.steps[index] = { ...state.steps[index], status: "waiting", startedAt: Date.now() };
      await condition(() => decision !== undefined);
      const selected = decision!;
      decision = undefined;
      state.steps[index] = {
        ...state.steps[index],
        status: "completed",
        completedAt: Date.now(),
        output: selected.action === "approve" ? "Approved" : "Revision requested",
      };
      if (selected.action === "revise") {
        const feedback = selected.feedback!.trim();
        revision = { previous: labelled(agents.map((agent) => agent.id)), feedback };
        state.rounds!.push({ round: state.round + 1, type: "revision", text: feedback });
        state.round++;
        state.steps = pending();
        outputs.clear();
        revised = true;
        break;
      }
    }
    if (!revised) return state;
  }
}

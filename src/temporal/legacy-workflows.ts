// Frozen so that existing histories replay. No new runs use these; see factoryWorkflow in workflows.ts.
import { condition, defineQuery, defineSignal, defineUpdate, patched, proxyActivities, setHandler } from "@temporalio/workflow";
import type { Activities } from "./activities.js";
import type { FakeToolRequest, HumanDecision, LegacyAgentPrompt as AgentPrompt, LegacyFlowState as FlowState, LegacyResearchProgress as ResearchProgress } from "./types.js";
import type * as fakeTools from "./fake-tools.js";
import { toolTaskQueue } from "./queues.js";

const activities = proxyActivities<Activities>({
  startToCloseTimeout: "130 seconds",
  scheduleToCloseTimeout: "150 seconds",
  retry: { maximumAttempts: 1 },
});
const retryingReview = proxyActivities<Activities>({
  startToCloseTimeout: "130 seconds",
  scheduleToCloseTimeout: "300 seconds",
  retry: { maximumAttempts: 2, initialInterval: "10 seconds" },
});
const toolActivities = proxyActivities<typeof fakeTools>({
  taskQueue: toolTaskQueue,
  startToCloseTimeout: "15 seconds",
  scheduleToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 2 },
});

const pendingSteps = () => Array.from({ length: 5 }, () => ({ status: "pending" as const }));

export async function agentFlowWorkflow(request: string, simulateFailure = false, sourceUrls: string[] = [], research = false) {
  const namedActivities = patched("named-agent-activities-v1");
  const fakeToolsEnabled = patched("fake-agent-tools-v1");
  const researchProgressEnabled = research && patched("research-tool-progress-v1");
  const wikipediaResearchEnabled = research && patched("wikipedia-research-v1");
  const roundHistoryEnabled = patched("round-history-v1");
  const promptHistoryEnabled = patched("agent-prompt-history-v1");
  const activityContext = (round: number, step: 0 | 1 | 2 | 4) => ({
    ...(fakeToolsEnabled && !research ? { toolRound: round } : {}),
    ...(sourceUrls.length && (step === 0 || step === 2 || step === 4) ? { sourceUrls } : {}),
    ...(research ? { research } : {}),
    ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}),
    ...(researchProgressEnabled && (step === 0 || step === 2)
      ? { progressRound: round, progressStep: step } : {}),
    ...(promptHistoryEnabled ? { promptRound: round, promptStep: step } : {}),
  });
  const state: FlowState = {
    round: 1,
    ...(roundHistoryEnabled ? { rounds: [{ round: 1, type: "request" as const, text: request }] } : {}),
    steps: pendingSteps(),
  };
  let decision: HumanDecision | undefined;
  setHandler(defineQuery<FlowState>("flowState"), () => state);
  if (promptHistoryEnabled) {
    setHandler(defineSignal<[AgentPrompt]>("agentPrompt"), (input) => {
      if (!input || input.round !== state.round ||
          ![0, 1, 2, 4].includes(input.step) || state.steps[input.step]?.status !== "running" ||
          !Number.isSafeInteger(input.attempt) || input.attempt < 1 ||
          typeof input.instructions !== "string" || typeof input.input !== "string" ||
          !Array.isArray(input.tools) || input.tools.some((tool) => typeof tool !== "string")) return;
      const prompts = state.prompts ??= [];
      const index = prompts.findIndex((prompt) =>
        prompt.round === input.round && prompt.step === input.step && prompt.attempt === input.attempt);
      if (index >= 0) prompts[index] = input;
      else prompts.push(input);
    });
  }

  if (researchProgressEnabled) {
    setHandler(defineSignal<[ResearchProgress]>("researchProgress"), (input) => {
      if (!input || input.round !== state.round || (input.step !== 0 && input.step !== 2) ||
          state.steps[input.step].status !== "running" ||
          (input.name !== "web-you-search" && input.name !== "web-you-extract" &&
            !(wikipediaResearchEnabled && (input.name === "wikipedia_search" || input.name === "wikipedia_read"))) ||
          (input.status !== "running" && input.status !== "completed" && input.status !== "failed") ||
          typeof input.id !== "string" || !input.id || input.id.length > 800 ||
          (input.detail !== undefined && (typeof input.detail !== "string" || input.detail.length > 500))) return;
      const tools = state.steps[input.step].tools ??= [];
      const existing = tools.find((tool) => tool.id === input.id);
      if (existing) {
        if (input.status !== "running" || existing.status === "running") existing.status = input.status;
        if (input.detail) existing.detail = input.detail;
      } else if (tools.length < 60) {
        tools.push({ id: input.id, name: input.name, status: input.status, ...(input.detail ? { detail: input.detail } : {}) });
      }
    });
  }
  setHandler(defineUpdate<boolean, [HumanDecision]>("humanDecision"), (input) => {
    if (!input || state.steps[3].status !== "waiting" || input.round !== state.round || decision ||
        (input.action !== "approve" && input.action !== "revise") ||
        (input.action === "revise" && (typeof input.feedback !== "string" || !input.feedback.trim() || input.feedback.length > 12000))) return false;
    decision = input;
    return true;
  });
  if (fakeToolsEnabled) {
    setHandler(defineUpdate<unknown, [FakeToolRequest]>("agentToolCall"), async (input) => {
      const index = input?.name === "fake_outline_lookup" ? 0 : input?.name === "fake_quality_checklist" ? 1 : -1;
      if (index < 0 || input.round !== state.round || state.steps[index].status !== "running" ||
          typeof input.query !== "string" || input.query.length > 500 ||
          typeof input.parentActivityId !== "string" || !input.parentActivityId ||
          typeof input.toolCallId !== "string" || !input.toolCallId) {
        throw new Error("Invalid or stale fake tool call");
      }
      const call: NonNullable<FlowState["steps"][number]["tools"]>[number] = {
        id: `${input.parentActivityId}:${input.toolCallId}`, name: input.name, status: "running",
      };
      const tools = state.steps[index].tools ??= [];
      if (!tools.some((existing) => existing.id === call.id)) tools.push(call);
      const recordedCall = tools.find((existing) => existing.id === call.id) ?? call;
      try {
        const args = { query: input.query, parentActivityId: input.parentActivityId, toolCallId: input.toolCallId };
        const result = await toolActivities[input.name](args);
        recordedCall.status = "completed";
        return result;
      } catch (error) {
        recordedCall.status = "failed";
        throw error;
      }
    });
  }
  async function step(index: number, run: () => Promise<{ content: string; attempt: number }>): Promise<string> {
    state.steps[index].status = "running";
    try {
      const result = await run();
      state.steps[index] = { ...state.steps[index], status: "completed", output: result.content, attempt: result.attempt };
      return result.content;
    } catch (error) {
      state.steps[index].status = "failed";
      if (research && index === 0) state.steps[index].output = "Research failed. Search may be unavailable or rate-limited; check the worker logs.";
      throw error;
    }
  }
  let previous: { draft: string; quality: string; accuracy: string; feedback: string } | undefined;
  while (true) {
    const draft = await step(0, () => (namedActivities ? activities.draftAgent : activities.runAgent)({
      role: "Draft", request, ...previous, ...activityContext(state.round, 0),
    }));
    const [quality, accuracy] = await Promise.all([
      step(1, () => simulateFailure && state.round === 1
        ? (namedActivities ? retryingReview.qualityAgent : retryingReview.runAgent)({ role: "Quality", request, draft, simulateFailure: true, ...activityContext(state.round, 1) })
        : (namedActivities ? activities.qualityAgent : activities.runAgent)({ role: "Quality", request, draft, ...activityContext(state.round, 1) })),
      step(2, () => (namedActivities ? activities.factualAgent : activities.runAgent)({
        role: "Accuracy", request, draft, ...activityContext(state.round, 2),
      })),
    ]);
    state.steps[3].status = "waiting";
    await condition(() => decision !== undefined);
    const selected = decision!;
    decision = undefined;
    state.steps[3] = { status: "completed", output: selected.action === "approve" ? "Approved" : `Revision requested: ${selected.feedback}` };
    if (selected.action === "approve") {
      await step(4, () => (namedActivities ? activities.finalAgent : activities.runAgent)({
        role: "Improve", request, draft, quality, accuracy, ...activityContext(state.round, 4),
      }));
      return state;
    }
    previous = { draft, quality, accuracy, feedback: selected.feedback!.trim() };
    if (roundHistoryEnabled) {
      state.rounds?.push({ round: state.round + 1, type: "revision", text: selected.feedback!.trim() });
    }
    state.round++;
    state.steps = pendingSteps();
  }
}

export async function simpleAgentFlowWorkflow(request: string, simulateFailure = false) {
  const state: FlowState = {
    type: "simple",
    round: 1,
    rounds: [{ round: 1, type: "request", text: request }],
    steps: [{ status: "pending" }, { status: "pending" }, { status: "skipped" },
      { status: "skipped" }, { status: "pending" }],
  };
  setHandler(defineQuery<FlowState>("flowState"), () => state);
  setHandler(defineSignal<[AgentPrompt]>("agentPrompt"), (input) => {
    if (!input || input.round !== 1 || ![0, 1, 4].includes(input.step) ||
        state.steps[input.step]?.status !== "running" || !Number.isSafeInteger(input.attempt) ||
        input.attempt < 1 || typeof input.instructions !== "string" || typeof input.input !== "string" ||
        !Array.isArray(input.tools) || input.tools.some((tool) => typeof tool !== "string")) return;
    const prompts = state.prompts ??= [];
    const index = prompts.findIndex((prompt) => prompt.step === input.step && prompt.attempt === input.attempt);
    if (index >= 0) prompts[index] = input;
    else prompts.push(input);
  });
  setHandler(defineSignal<[ResearchProgress]>("researchProgress"), (input) => {
    if (!input || input.round !== 1 || input.step !== 0 || state.steps[0].status !== "running" ||
        (input.name !== "wikipedia_search" && input.name !== "wikipedia_read") ||
        !["running", "completed", "failed"].includes(input.status) ||
        typeof input.id !== "string" || !input.id || input.id.length > 800 ||
        (input.detail !== undefined && (typeof input.detail !== "string" || input.detail.length > 500))) return;
    const tools = state.steps[0].tools ??= [];
    const existing = tools.find((tool) => tool.id === input.id);
    if (existing) {
      if (input.status !== "running" || existing.status === "running") existing.status = input.status;
      if (input.detail) existing.detail = input.detail;
    } else if (tools.length < 60) {
      tools.push({ id: input.id, name: input.name, status: input.status, ...(input.detail ? { detail: input.detail } : {}) });
    }
  });
  async function step(index: 0 | 1 | 4, run: () => Promise<{ content: string; attempt: number }>) {
    state.steps[index].status = "running";
    try {
      const result = await run();
      state.steps[index] = { ...state.steps[index], status: "completed", output: result.content, attempt: result.attempt };
      return result.content;
    } catch (error) {
      state.steps[index].status = "failed";
      if (index === 0) state.steps[index].output = "Research failed. Search may be unavailable or rate-limited; check the worker logs.";
      throw error;
    }
  }
  const context = { research: true, researchBackend: "wikipedia" as const, simple: true, promptRound: 1 };
  const draft = await step(0, () => activities.draftAgent({
    role: "Draft", request, ...context, promptStep: 0, progressRound: 1, progressStep: 0,
  }));
  const quality = await step(1, () => (simulateFailure ? retryingReview : activities).qualityAgent({
    role: "Quality", request, draft, ...context, promptStep: 1, ...(simulateFailure ? { simulateFailure: true } : {}),
  }));
  await step(4, () => activities.finalAgent({ role: "Improve", request, draft, quality, ...context, promptStep: 4 }));
  return state;
}

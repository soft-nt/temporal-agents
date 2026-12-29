import { condition, defineQuery, defineSignal, defineUpdate, patched, proxyActivities, setHandler } from "@temporalio/workflow";
import type { Activities } from "./activities.js";
import type { AgentPrompt, FakeToolRequest, FlowState, HumanDecision, ResearchProgress } from "./types.js";
import type * as fakeTools from "./fake-tools.js";
import { toolTaskQueue } from "./workflow-config.js";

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

export async function agentFlowWorkflow(request: string, simulateFailure = false, sourceUrls: string[] = [], research = false) {
  const namedActivities = patched("named-agent-activities-v1");
  const fakeToolsEnabled = patched("fake-agent-tools-v1");
  const researchProgressEnabled = research && patched("research-tool-progress-v1");
  const wikipediaResearchEnabled = research && patched("wikipedia-research-v1");
  const roundHistoryEnabled = patched("round-history-v1");
  const promptHistoryEnabled = patched("agent-prompt-history-v1");
  const state: FlowState = {
    round: 1,
    ...(roundHistoryEnabled ? { rounds: [{ round: 1, type: "request" as const, text: request }] } : {}),
    steps: Array.from({ length: 5 }, () => ({ status: "pending" })),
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
      (state.steps[index].tools ??= []).push(call);
      try {
        const args = { query: input.query, parentActivityId: input.parentActivityId, toolCallId: input.toolCallId };
        const result = await toolActivities[input.name](args);
        call.status = "completed";
        return result;
      } catch (error) {
        call.status = "failed";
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
      role: "Draft", request, ...previous, ...(fakeToolsEnabled && !research ? { toolRound: state.round } : {}),
      ...(sourceUrls.length ? { sourceUrls } : {}),
      ...(research ? { research } : {}),
      ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}),
      ...(researchProgressEnabled ? { progressRound: state.round, progressStep: 0 as const } : {}),
      ...(promptHistoryEnabled ? { promptRound: state.round, promptStep: 0 as const } : {}),
    }));
    const [quality, accuracy] = await Promise.all([
      step(1, () => simulateFailure && state.round === 1
        ? (namedActivities ? retryingReview.qualityAgent : retryingReview.runAgent)({ role: "Quality", request, draft, simulateFailure: true, ...(fakeToolsEnabled && !research ? { toolRound: state.round } : {}), ...(research ? { research } : {}), ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}), ...(promptHistoryEnabled ? { promptRound: state.round, promptStep: 1 as const } : {}) })
        : (namedActivities ? activities.qualityAgent : activities.runAgent)({ role: "Quality", request, draft, ...(fakeToolsEnabled && !research ? { toolRound: state.round } : {}), ...(research ? { research } : {}), ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}), ...(promptHistoryEnabled ? { promptRound: state.round, promptStep: 1 as const } : {}) })),
      step(2, () => (namedActivities ? activities.factualAgent : activities.runAgent)({
        role: "Accuracy", request, draft, ...(sourceUrls.length ? { sourceUrls } : {}),
        ...(research ? { research } : {}),
        ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}),
        ...(researchProgressEnabled ? { progressRound: state.round, progressStep: 2 as const } : {}),
        ...(promptHistoryEnabled ? { promptRound: state.round, promptStep: 2 as const } : {}),
      })),
    ]);
    state.steps[3].status = "waiting";
    await condition(() => decision !== undefined);
    const selected = decision!;
    decision = undefined;
    state.steps[3] = { status: "completed", output: selected.action === "approve" ? "Approved" : `Revision requested: ${selected.feedback}` };
    if (selected.action === "approve") {
      await step(4, () => (namedActivities ? activities.finalAgent : activities.runAgent)({
        role: "Improve", request, draft, quality, accuracy, ...(sourceUrls.length ? { sourceUrls } : {}),
        ...(research ? { research } : {}),
        ...(wikipediaResearchEnabled ? { researchBackend: "wikipedia" as const } : {}),
        ...(promptHistoryEnabled ? { promptRound: state.round, promptStep: 4 as const } : {}),
      }));
      return state;
    }
    previous = { draft, quality, accuracy, feedback: selected.feedback!.trim() };
    if (roundHistoryEnabled) {
      state.rounds?.push({ round: state.round + 1, type: "revision", text: selected.feedback!.trim() });
    }
    state.round++;
    state.steps = Array.from({ length: 5 }, () => ({ status: "pending" }));
  }
}

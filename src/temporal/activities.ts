import { ApplicationFailure, CancelledFailure, Context } from "@temporalio/activity";
import { addUsage, callUsage, emptyUsage, isUsage, type Usage } from "../usage.js";
import type { Client } from "@temporalio/client";
import type { AgentPrompt, FakeToolName, FakeToolRequest, LegacyStepIndex, ResearchProgress, ResearchToolName } from "./types.js";
import { createWikipediaTools } from "./wikipedia.js";
import { fetchWikimediaImage, storeImage } from "../image-store.js";
import { executeAgent, type AgentHarness, type HarnessTool } from "./harness.js";
import {
  buildAgentInstructions,
  buildAgentPrompt,
  formatAgentResponse,
  formatStepResponse,
  wikipediaUsage,
  routerInstructions,
  type ImageCandidate,
  type Role,
} from "./agent-content.js";
import type { AgentStep } from "../workflows/types.js";
import type { RouterChoice } from "../router.js";

export { formatAgentResponse } from "./agent-content.js";

type LabelledOutput = { label: string; content: string };

export type AgentStepInput = {
  step: AgentStep;
  request: string;
  round: number;
  inputs: LabelledOutput[];
  previous?: LabelledOutput[];
  feedback?: string;
  simulateFailure?: boolean;
};

type Execution = {
  name: string;
  instructions: string;
  prompt: string;
  availableTools: string[];
  tools: HarnessTool[];
  legacy: Parameters<AgentHarness["execute"]>[0]["legacy"];
  wikipedia: boolean;
  requireSearch: boolean;
  images: ImageCandidate[];
  progress?: { round: number; step: ResearchProgress["step"] | LegacyStepIndex };
  record?: { round: number; step: AgentPrompt["step"] | LegacyStepIndex };
  /** Accumulates what the harness reports, including when execution fails. */
  usage?: Usage;
};

type AgentInput = {
  role: Role;
  request: string;
  draft?: string;
  quality?: string;
  accuracy?: string;
  feedback?: string;
  simulateFailure?: boolean;
  toolRound?: number;
  sourceUrls?: string[];
  research?: boolean;
  researchBackend?: "wikipedia";
  progressRound?: number;
  progressStep?: 0 | 2;
  promptRound?: number;
  promptStep?: LegacyStepIndex;
  simple?: boolean;
};

export function createActivities(harness: AgentHarness, temporal: Client) {
  const wikipediaTools = createWikipediaTools();

  function imageTools(images: ImageCandidate[]): HarnessTool[] {
    const info = Context.current().info;
    return wikipediaTools(async (image) => {
      if (!info.workflowExecution) return undefined;
      const url = await storeImage(info.workflowExecution.workflowId, await fetchWikimediaImage(image.url));
      const stored = { ...image, url };
      images.push(stored);
      return stored;
    });
  }

  async function execute({ name: agentName, instructions, prompt, availableTools, tools, legacy, wikipedia, requireSearch, images, progress, record, usage }: Execution) {
    const info = Context.current().info;
    const attempt = info.attempt;
    const searches = new Set<string>();
    const extractions = new Set<string>();
    const calls = new Map<string, { name: ResearchToolName; detail?: string }>();
    const pending: Promise<unknown>[] = [];
    const handle = (progress || record) && info.workflowExecution
      ? temporal.workflow.getHandle(info.workflowExecution.workflowId, info.workflowExecution.runId) : undefined;
    const report = (callId: string, call: { name: ResearchToolName; detail?: string }, status: ResearchProgress["status"]) => {
      if (!handle || !progress || pending.length >= 120) return;
      const update = {
        round: progress.round, step: progress.step, id: `${info.activityId}:${attempt}:${callId}`,
        name: call.name, status, ...(call.detail ? { detail: call.detail } : {}),
      };
      pending.push(temporal.connection.withDeadline(Date.now() + 2000, () =>
        handle.signal("researchProgress", update),
      ).catch((error) => console.error("Could not report research progress:", error)));
    };
    let searched = false;
    let extracted = false;
    let attemptUsage = emptyUsage();
    const onEvent: Parameters<AgentHarness["execute"]>[0]["onEvent"] = (event) => {
      if (event.type === "usage") attemptUsage = addUsage(attemptUsage, callUsage(event));
      if (event.type === "tool-start" && (event.name === "web-you-search" || event.name === "web-you-extract" ||
          event.name === "wikipedia_search" || event.name === "wikipedia_read")) {
        const name = event.name;
        if (name === "web-you-search" || name === "wikipedia_search") searches.add(event.callId);
        else extractions.add(event.callId);
        const args = event.arguments as Record<string, unknown> | null;
        const detail = args && typeof args === "object" && !Array.isArray(args)
          ? (name === "web-you-search" || name === "wikipedia_search" ? args.query : name === "wikipedia_read" ? args.title : args.url) : undefined;
        const call: { name: ResearchToolName; detail?: string } = { name, ...(typeof detail === "string" ? { detail: detail.slice(0, 500) } : {}) };
        calls.set(event.callId, call);
      }
      if (event.type === "tool-complete") {
        if (searches.has(event.callId) && event.success) searched = true;
        if (extractions.has(event.callId) && event.success) extracted = true;
        const call = calls.get(event.callId);
        if (call) report(event.callId, call, event.success ? "completed" : "failed");
      }
    };
    if (record && handle) {
      const promptRecord = { ...record, attempt, instructions, input: prompt, tools: availableTools };
      await temporal.connection.withDeadline(Date.now() + 2000, () => handle.signal("agentPrompt", promptRecord))
        .catch((error) => console.error("Could not record agent prompt:", error));
    }
    let response: string | undefined;
    try {
      response = await executeAgent(harness, {
        instructions, prompt,
        tools: [...tools, ...(availableTools.includes("custom:wikipedia_search") ? imageTools(images) : [])],
        availableTools,
        legacy,
        timeoutMs: 120_000,
        onEvent,
      });
    } finally {
      // An attempt that reported nothing has an unknown cost, not a free one.
      if (!attemptUsage.calls) attemptUsage.unpriced = 1;
      if (usage) Object.assign(usage, addUsage(usage, attemptUsage));
    }
    await Promise.all(pending);
    if (requireSearch && !searched) {
      throw new Error(wikipedia ? "Wikipedia search failed or was not used." : "Web search failed or was not used. Check the You.com service and its rate limit.");
    }
    if (!response) throw new Error(`${agentName} agent returned no response`);
    return { response, searched, extracted, attempt };
  }

  /** Runs one agent step of a registry workflow. */
  async function agentStep({ step, request, round, inputs, previous, feedback, simulateFailure }: AgentStepInput) {
    if (simulateFailure && Context.current().info.attempt === 1) {
      throw new Error(`Simulated ${step.label.toLowerCase()} review failure`);
    }
    const wikipedia = step.tools === "wikipedia";
    const images: ImageCandidate[] = [];
    // A revision hands the first stage the previous round's outputs and the feedback.
    const prompt = [
      `User request:\n${request}`,
      ...(previous ?? inputs).map(({ label, content }) => `${label}:\n${content}`),
      ...(feedback ? [`Human feedback:\n${feedback}`] : []),
    ].join("\n\n");
    // Earlier failed attempts hand their usage on through heartbeat details.
    const earlier = Context.current().info.heartbeatDetails;
    const usage: Usage = isUsage(earlier) ? { ...earlier } : emptyUsage();
    try {
      const { response, searched, extracted, attempt } = await execute({
        name: step.label,
        instructions: `${step.instructions}${wikipedia ? wikipediaUsage : ""}`,
        prompt,
        availableTools: wikipedia ? ["custom:wikipedia_search", "custom:wikipedia_read"] : [],
        tools: [],
        legacy: { kind: "none" },
        wikipedia,
        requireSearch: wikipedia && !!step.requireSearch,
        images,
        progress: wikipedia ? { round, step: step.id } : undefined,
        usage,
      });
      return { content: formatStepResponse(step, searched, extracted, response, images), attempt, usage };
    } catch (error) {
      if (error instanceof CancelledFailure) throw error;
      Context.current().heartbeat(usage);
      throw ApplicationFailure.create({
        message: error instanceof Error ? error.message : String(error),
        cause: error instanceof Error ? error : undefined,
        details: [usage],
      });
    }
  }

  async function routeRequest({ request, choices }: { request: string; choices: RouterChoice[] }): Promise<string> {
    return await executeAgent(harness, {
      instructions: routerInstructions,
      prompt: `Available workflows:\n${JSON.stringify(choices, null, 2)}\n\nUser request, as a JSON string:\n${JSON.stringify(request)}`,
      tools: [],
      availableTools: [],
      legacy: { kind: "none" },
      timeoutMs: 40_000,
      onEvent: () => {},
    }) ?? "";
  }

  async function runAgent({ role, request, draft, quality, accuracy, feedback, simulateFailure, toolRound, sourceUrls = [], research = false, researchBackend, progressRound, progressStep, promptRound, promptStep, simple = false }: AgentInput): Promise<{ content: string; attempt: number }> {
    const info = Context.current().info;
    if (role === "Quality" && simulateFailure && info.attempt === 1) {
      throw new Error("Simulated quality review failure");
    }

    const toolName: FakeToolName | undefined = toolRound && role === "Draft" ? "fake_outline_lookup" :
      toolRound && role === "Quality" ? "fake_quality_checklist" : undefined;
    const tools: HarnessTool[] = toolName ? [{
      name: toolName,
      description: toolName === "fake_outline_lookup"
        ? "Get a simulated outline for a topic. This does not access external data."
        : "Get a simulated quality checklist. This does not access external data.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "A short topic or review focus" } },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (args, invocation) => {
        if (!info.workflowExecution || typeof args?.query !== "string" || args.query.length > 500 ||
            !invocation.toolCallId || invocation.toolCallId.length > 256) {
          throw new Error("Invalid fake tool invocation");
        }
        const handle = temporal.workflow.getHandle(info.workflowExecution.workflowId, info.workflowExecution.runId);
        const call: FakeToolRequest = {
          round: toolRound!,
          name: toolName,
          query: args.query,
          parentActivityId: info.activityId,
          toolCallId: invocation.toolCallId,
        };
        return handle.executeUpdate("agentToolCall", {
          args: [call],
          updateId: `tool-${info.activityId}-${invocation.toolCallId}`,
        });
      },
    }] : [];
    const canResearch = research && (role === "Draft" || role === "Accuracy");
    const wikipedia = research && researchBackend === "wikipedia";
    const canFetch = !research && sourceUrls.length > 0 && (role === "Draft" || role === "Accuracy");
    const availableTools = [
        ...(toolName ? [`custom:${toolName}`] : []),
        ...(canFetch ? ["builtin:web_fetch"] : []),
        ...(canResearch ? wikipedia ? ["custom:wikipedia_search", "custom:wikipedia_read"] : ["mcp:web-you-search", "mcp:web-you-extract"] : []),
    ];
    const systemInstructions = buildAgentInstructions(role, {
      simple, wikipedia, research, canResearch, canFetch,
      toolName,
      sourceUrls,
    });
    const images: ImageCandidate[] = [];
    const { response, searched, extracted, attempt } = await execute({
      name: role,
      instructions: systemInstructions,
      prompt: buildAgentPrompt(request, sourceUrls, draft, quality, accuracy, feedback),
      availableTools,
      tools,
      legacy: canResearch && !wikipedia ? { kind: "youcom" } : canFetch
        ? { kind: "restricted-url-fetch", urls: sourceUrls } : { kind: "none" },
      wikipedia,
      requireSearch: role === "Draft" && canResearch,
      images,
      progress: progressRound && progressStep !== undefined ? { round: progressRound, step: progressStep } : undefined,
      record: promptRound !== undefined && promptStep !== undefined ? { round: promptRound, step: promptStep } : undefined,
    });
    return {
      content: formatAgentResponse(role, wikipedia, canResearch, searched, extracted, response, images, simple),
      attempt,
    };
  }
  return {
    agentStep,
    routeRequest,
    runAgent,
    draftAgent: (input: AgentInput) => runAgent({ ...input, role: "Draft" }),
    qualityAgent: (input: AgentInput) => runAgent({ ...input, role: "Quality" }),
    factualAgent: (input: AgentInput) => runAgent({ ...input, role: "Accuracy" }),
    finalAgent: (input: AgentInput) => runAgent({ ...input, role: "Improve" }),
  };
}

export type Activities = ReturnType<typeof createActivities>;

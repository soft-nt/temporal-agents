import { Context } from "@temporalio/activity";
import type { Client } from "@temporalio/client";
import type { AgentPrompt, FakeToolName, FakeToolRequest, ResearchProgress, ResearchToolName } from "./types.js";
import { createWikipediaTools } from "./wikipedia.js";
import { fetchWikimediaImage, storeImage } from "../image-store.js";
import { executeAgent, type AgentHarness, type HarnessTool } from "./harness.js";
import {
  buildAgentInstructions,
  buildAgentPrompt,
  formatAgentResponse,
  type ImageCandidate,
  type Role,
} from "./agent-content.js";

export { formatAgentResponse } from "./agent-content.js";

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
  promptStep?: AgentPrompt["step"];
  simple?: boolean;
};

export function createActivities(harness: AgentHarness, temporal: Client) {
  const wikipediaTools = createWikipediaTools();
  async function runAgent({ role, request, draft, quality, accuracy, feedback, simulateFailure, toolRound, sourceUrls = [], research = false, researchBackend, progressRound, progressStep, promptRound, promptStep, simple = false }: AgentInput): Promise<{ content: string; attempt: number }> {
    const imageCandidates: ImageCandidate[] = [];
    const info = Context.current().info;
    const attempt = info.attempt;
    if (role === "Quality" && simulateFailure && attempt === 1) {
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
    {
      const searches = new Set<string>();
      const extractions = new Set<string>();
      const calls = new Map<string, { name: ResearchToolName; detail?: string }>();
      const pending: Promise<unknown>[] = [];
      const progressHandle = progressRound && progressStep !== undefined && info.workflowExecution
        ? temporal.workflow.getHandle(info.workflowExecution.workflowId, info.workflowExecution.runId) : undefined;
      const report = (callId: string, call: { name: ResearchToolName; detail?: string }, status: ResearchProgress["status"]) => {
        if (!progressHandle || progressRound === undefined || progressStep === undefined || pending.length >= 120) return;
        const progress: ResearchProgress = {
          round: progressRound, step: progressStep, id: `${info.activityId}:${attempt}:${callId}`,
          name: call.name, status, ...(call.detail ? { detail: call.detail } : {}),
        };
        pending.push(temporal.connection.withDeadline(Date.now() + 2000, () =>
          progressHandle.signal("researchProgress", progress),
        ).catch((error) => console.error("Could not report research progress:", error)));
      };
      let searched = false;
      let extracted = false;
      const onEvent: Parameters<AgentHarness["execute"]>[0]["onEvent"] = (event) => {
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
          report(event.callId, call, "running");
        }
        if (event.type === "tool-complete") {
          if (searches.has(event.callId) && event.success) searched = true;
          if (extractions.has(event.callId) && event.success) extracted = true;
          const call = calls.get(event.callId);
          if (call) report(event.callId, call, event.success ? "completed" : "failed");
        }
      };
      const prompt = buildAgentPrompt(request, sourceUrls, draft, quality, accuracy, feedback);
      if (promptRound !== undefined && promptStep !== undefined && info.workflowExecution) {
        const promptRecord: AgentPrompt = {
          round: promptRound, step: promptStep, attempt, instructions: systemInstructions, input: prompt, tools: availableTools,
        };
        const handle = temporal.workflow.getHandle(info.workflowExecution.workflowId, info.workflowExecution.runId);
        await temporal.connection.withDeadline(Date.now() + 2000, () => handle.signal("agentPrompt", promptRecord))
          .catch((error) => console.error("Could not record agent prompt:", error));
      }
      const response = await executeAgent(harness, {
        instructions: systemInstructions, prompt,
        tools: [...tools, ...(canResearch && wikipedia ? wikipediaTools(async (image) => {
          if (!info.workflowExecution) return undefined;
          const url = await storeImage(info.workflowExecution.workflowId, await fetchWikimediaImage(image.url));
          const stored = { ...image, url };
          imageCandidates.push(stored);
          return stored;
        }) : [])],
        availableTools,
        legacy: canResearch && !wikipedia ? { kind: "youcom" } : canFetch
          ? { kind: "restricted-url-fetch", urls: sourceUrls } : { kind: "none" },
        timeoutMs: 120_000,
        onEvent,
      });
      await Promise.all(pending);
      if (role === "Draft" && canResearch && !searched) {
        throw new Error(wikipedia ? "Wikipedia search failed or was not used." : "Web search failed or was not used. Check the You.com service and its rate limit.");
      }
      if (!response) throw new Error(`${role} agent returned no response`);
      return {
        content: formatAgentResponse(role, wikipedia, canResearch, searched, extracted, response, imageCandidates, simple),
        attempt,
      };
    }
  }
  return {
    runAgent,
    draftAgent: (input: AgentInput) => runAgent({ ...input, role: "Draft" }),
    qualityAgent: (input: AgentInput) => runAgent({ ...input, role: "Quality" }),
    factualAgent: (input: AgentInput) => runAgent({ ...input, role: "Accuracy" }),
    finalAgent: (input: AgentInput) => runAgent({ ...input, role: "Improve" }),
  };
}

export type Activities = ReturnType<typeof createActivities>;

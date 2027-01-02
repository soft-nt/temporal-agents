import type { Step } from "../workflows/types.js";
import type { Usage } from "../usage.js";

export type StepStatus = "pending" | "running" | "waiting" | "completed" | "failed" | "skipped";
export type FakeToolName = "fake_outline_lookup" | "fake_quality_checklist";
export type ResearchToolName = "web-you-search" | "web-you-extract" | "wikipedia_search" | "wikipedia_read";
export type ResearchProgress = {
  round: number;
  step: string;
  id: string;
  name: ResearchToolName;
  status: "running" | "completed" | "failed";
  detail?: string;
};
export type FakeToolRequest = {
  round: number;
  name: FakeToolName;
  query: string;
  parentActivityId: string;
  toolCallId: string;
};
export type AgentPrompt = {
  round: number;
  step: string;
  attempt: number;
  instructions: string;
  input: string;
  tools: string[];
};
export type StepState = {
  status: StepStatus;
  startedAt?: number;
  completedAt?: number;
  output?: string;
  attempt?: number;
  retrying?: boolean;
  usage?: Usage;
  tools?: { id: string; name: FakeToolName | ResearchToolName; status: "running" | "completed" | "failed"; detail?: string }[];
};
export type FlowStep = StepState & { id: string; kind: Step["kind"] };
export type FlowState = {
  /** Registry id of the workflow definition. */
  workflow: string;
  round: number;
  rounds?: {
    round: number;
    type: "request" | "revision";
    text: string;
  }[];
  steps: FlowStep[];
  /** Total across all rounds and attempts. Absent until an agent step settles. */
  usage?: Usage;
};
export type FactoryPlan = { workflow: string; stages: Step[][] };

/** State of the frozen workflows, which identify steps by position. */
export type LegacyStepIndex = 0 | 1 | 2 | 4;
export type LegacyAgentPrompt = Omit<AgentPrompt, "step"> & { step: LegacyStepIndex };
export type LegacyResearchProgress = Omit<ResearchProgress, "step"> & { step: 0 | 2 };
export type LegacyFlowState = Omit<FlowState, "workflow" | "prompts" | "steps"> & {
  type?: "simple";
  prompts?: LegacyAgentPrompt[];
  steps: StepState[];
};
export type HumanDecision = { round: number; action: "approve" | "revise"; feedback?: string };

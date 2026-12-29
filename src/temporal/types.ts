export type StepStatus = "pending" | "running" | "waiting" | "completed" | "failed";
export type FakeToolName = "fake_outline_lookup" | "fake_quality_checklist";
export type ResearchToolName = "web-you-search" | "web-you-extract" | "wikipedia_search" | "wikipedia_read";
export type ResearchProgress = {
  round: number;
  step: 0 | 2;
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
export type FlowState = {
  round: number;
  steps: {
    status: StepStatus;
    output?: string;
    attempt?: number;
    retrying?: boolean;
    tools?: { id: string; name: FakeToolName | ResearchToolName; status: "running" | "completed" | "failed"; detail?: string }[];
  }[];
};
export type HumanDecision = { round: number; action: "approve" | "revise"; feedback?: string };

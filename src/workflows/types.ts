export type StepColor = "research" | "quality" | "sources" | "you" | "ink";
export type ToolSet = "none" | "wikipedia";

type StepBase = {
  /** Unique within the workflow. Also the content part name in the API and MCP server. */
  id: string;
  label: string;
  /** Short text inside the step's circle. */
  mark: string;
  color: StepColor;
  note: string;
  intro: string;
};

export type AgentStep = StepBase & {
  kind: "agent";
  /** Heading for this output when a later agent reads it. */
  outputLabel: string;
  instructions: string;
  /** Ids of earlier steps whose output this agent reads. */
  inputs: string[];
  tools: ToolSet;
  /** Wikipedia steps only: fail the run if no search succeeds. */
  requireSearch?: boolean;
  /** Wikipedia steps only: label the output as a Wikipedia-only review. */
  sourceReview?: boolean;
  /** Wikipedia steps only: list retrieved image candidates for later agents. */
  shareImages?: boolean;
  /** Fixed text placed before the output. */
  notice?: string;
};

export type ReviewStep = StepBase & { kind: "review" };
export type Step = AgentStep | ReviewStep;

export type WorkflowDefinition = {
  id: string;
  group: string;
  title: string;
  tag: string;
  description: string;
  simulateFailureDemo?: boolean;
  /** Shown by list_workflows and read by the router agent. */
  whenToUse: string;
  placeholder: string;
  examples: { label: string; prompt: string }[];
  dataNote: string;
  outputTitle: string;
  /** Stages run in order; the steps inside a stage run in parallel. The last step produces the answer. */
  stages: Step[][];
};

import { validWorkflowId } from "./image-store.js";
import type { FlowState, LegacyFlowState } from "./temporal/types.js";

type WorkflowAdapter = {
  temporalType: string;
  /** Registry id, when the Temporal type alone determines it. */
  workflow?: string;
  normalize: (state: unknown) => FlowState | undefined;
};

// Positions 0-4 of the frozen workflows.
const legacySteps = [
  { id: "draft", kind: "agent" },
  { id: "quality", kind: "agent" },
  { id: "sources", kind: "agent" },
  { id: "review", kind: "review" },
  { id: "answer", kind: "agent" },
] as const;

function fromLegacy(workflow: string, state: unknown): FlowState | undefined {
  const flow = state as LegacyFlowState | undefined;
  if (!flow || !Array.isArray(flow.steps)) return undefined;
  const { type: _type, steps, prompts, ...rest } = flow;
  return {
    ...rest,
    workflow,
    steps: steps.flatMap((step, index) => step.status === "skipped" || !legacySteps[index]
      ? [] : [{ ...legacySteps[index], ...step }]),
    ...(prompts ? {
      prompts: prompts.map((prompt) => ({ ...prompt, step: legacySteps[prompt.step]?.id ?? String(prompt.step) })),
    } : {}),
  };
}

const legacy = (temporalType: string, workflow: string): WorkflowAdapter =>
  ({ temporalType, workflow, normalize: (state) => fromLegacy(workflow, state) });

const adapters: WorkflowAdapter[] = [
  {
    temporalType: "factoryWorkflow",
    normalize: (state) => Array.isArray((state as FlowState | undefined)?.steps) ? state as FlowState : undefined,
  },
  legacy("agentFlowWorkflow", "reviewed-research"),
  legacy("simpleAgentFlowWorkflow", "quick-research"),
];

export function workflowAdapter(temporalType: string, id: string): WorkflowAdapter | undefined {
  return validWorkflowId(id) ? adapters.find((adapter) => adapter.temporalType === temporalType) : undefined;
}

export const needsReview = (flow: FlowState | undefined) =>
  !!flow?.steps.some((step) => step.kind === "review" && step.status === "waiting");

export function supportedWorkflowQuery(): string {
  return `(${adapters.map((adapter) => `WorkflowType = '${adapter.temporalType}'`).join(" OR ")})`;
}

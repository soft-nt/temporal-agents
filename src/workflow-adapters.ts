import { validWorkflowId } from "./image-store.js";
import type { FlowState } from "./temporal/types.js";

type WorkflowAdapter = {
  type: string;
  temporalType: string;
  accepts: (id: string) => boolean;
  attention: (state: unknown) => "review" | "working" | "unknown";
};

const adapters: WorkflowAdapter[] = [{
  type: "research",
  temporalType: "agentFlowWorkflow",
  accepts: validWorkflowId,
  attention: (state) => {
    const steps = (state as FlowState | undefined)?.steps;
    if (!Array.isArray(steps) || !steps[3]) return "unknown";
    return steps[3].status === "waiting" ? "review" : "working";
  },
}, {
  type: "simple",
  temporalType: "simpleAgentFlowWorkflow",
  accepts: validWorkflowId,
  attention: () => "working",
}];

export function workflowAdapter(temporalType: string, id: string): WorkflowAdapter | undefined {
  return adapters.find((adapter) => adapter.temporalType === temporalType && adapter.accepts(id));
}

export function supportedWorkflowQuery(): string {
  const clauses = adapters.map((adapter) => `WorkflowType = '${adapter.temporalType}'`);
  return clauses.length === 1 ? clauses[0] : `(${clauses.join(" OR ")})`;
}

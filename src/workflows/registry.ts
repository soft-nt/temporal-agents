// To add a workflow: create a definition file next to this one and add it to `workflows`.
import { quickResearch } from "./quick-research.js";
import { reviewedResearch } from "./reviewed-research.js";
import { testPlan } from "./test-plan.js";
import type { Step, WorkflowDefinition } from "./types.js";

export const groups: Record<string, string> = {
  research: "Research",
  testing: "Testing",
};

export const workflows: WorkflowDefinition[] = [quickResearch, reviewedResearch, testPlan];

export const findWorkflow = (id: unknown) => workflows.find((workflow) => workflow.id === id);
export const stepsOf = (definition: WorkflowDefinition): Step[] => definition.stages.flat();
export const hasReview = (definition: WorkflowDefinition) => stepsOf(definition).some((step) => step.kind === "review");
export const workflowLabel = (definition: WorkflowDefinition) =>
  `${groups[definition.group] ?? definition.group} · ${definition.title}`;
export const agentStepIds = () => [...new Set(workflows.flatMap((workflow) =>
  stepsOf(workflow).filter((step) => step.kind === "agent").map((step) => step.id)))];

function requests(definition: WorkflowDefinition): string {
  const gate = definition.stages.findIndex((stage) => stage.some((step) => step.kind === "review"));
  const count = (stages: Step[][]) => stages.flat().filter((step) => step.kind === "agent").length;
  return gate < 0 ? String(count(definition.stages))
    : `${count(definition.stages.slice(0, gate))} per round, plus ${count(definition.stages.slice(gate + 1))} after approval`;
}

export function workflowCatalog() {
  return workflows.map((workflow) => ({
    id: workflow.id,
    group: groups[workflow.group] ?? workflow.group,
    title: workflow.title,
    whenToUse: workflow.whenToUse,
    steps: stepsOf(workflow).map((step) => step.id),
    copilotRequests: requests(workflow),
    pausesForReview: hasReview(workflow),
  }));
}

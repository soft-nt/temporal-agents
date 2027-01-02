import assert from "node:assert/strict";
import test from "node:test";
import { groups, stepsOf, workflows } from "../src/workflows/registry.js";

test("every registered workflow fits the engine and UI limits", () => {
  assert.equal(new Set(workflows.map((workflow) => workflow.id)).size, workflows.length);
  for (const workflow of workflows) {
    const steps = stepsOf(workflow);
    assert.match(workflow.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(groups[workflow.group], `${workflow.id}: unknown group`);
    assert.equal(new Set(steps.map((step) => step.id)).size, steps.length, `${workflow.id}: duplicate step id`);
    assert.ok(steps.filter((step) => step.kind === "review").length <= 1, `${workflow.id}: more than one review`);
    assert.ok(workflow.stages.every((stage) => stage.length >= 1 && stage.length <= 3), `${workflow.id}: stage size`);
    assert.equal(workflow.stages.at(-1)!.length, 1);
    assert.equal(workflow.stages.at(-1)![0].kind, "agent");
    assert.equal(workflow.stages[0].length, 1);
    assert.equal(workflow.stages[0][0].kind, "agent");
    const earlier = new Set<string>();
    for (const stage of workflow.stages) {
      assert.ok(stage.length === 1 || stage.every((step) => step.kind === "agent"), `${workflow.id}: review must be alone`);
      for (const step of stage) {
        if (step.kind === "agent") {
          assert.ok(step.inputs.every((input) => earlier.has(input)), `${workflow.id}/${step.id}: reads a later step`);
        }
      }
      stage.forEach((step) => earlier.add(step.id));
    }
  }
});

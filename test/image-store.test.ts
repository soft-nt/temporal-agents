import assert from "node:assert/strict";
import test from "node:test";
import { imageIdFromReference, imageReference, validWorkflowId } from "../src/image-store.js";
import { formatAgentResponse } from "../src/temporal/activities.js";

const workflowId = "copilot-v4-123e4567-e89b-42d3-a456-426614174000";
const imageId = "123e4567-e89b-42d3-a456-426614174001.png";

test("validWorkflowId accepts current and legacy workflow IDs", () => {
  assert.equal(validWorkflowId(workflowId), true);
  assert.equal(validWorkflowId("123e4567-e89b-42d3-a456-426614174000"), true);
  assert.equal(validWorkflowId("other-123e4567-e89b-42d3-a456-426614174000"), false);
});

test("image references round-trip workflow and image IDs", () => {
  const reference = imageReference(workflowId, imageId);
  assert.equal(reference, `/api/agents/${workflowId}/images/${imageId}`);
  assert.equal(imageIdFromReference(workflowId, reference), imageId);
});

test("image references reject mismatched workflows and invalid IDs", () => {
  assert.equal(imageIdFromReference(workflowId, "/api/agents/other/images/not-an-id"), undefined);
  assert.throws(() => imageReference(workflowId, "not-an-id"));
});

test("Wikipedia accuracy responses disclose verification limits", () => {
  const result = formatAgentResponse("Accuracy", true, true, true, true, "Check findings.", []);
  assert.match(result, /Wikipedia-only review/);
  assert.match(result, /not independent verification/);
});

test("Incomplete research responses disclose missing extraction", () => {
  const result = formatAgentResponse("Draft", false, true, true, false, "Draft.", []);
  assert.match(result, /No source page was successfully extracted/);
});

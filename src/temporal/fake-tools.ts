import type { FakeToolRequest } from "./types.js";

type ToolInput = Pick<FakeToolRequest, "query" | "parentActivityId" | "toolCallId">;

export async function fake_outline_lookup(input: ToolInput) {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return { simulated: true, query: input.query, outline: ["Address the request", "Explain the key point", "Conclude concisely"] };
}

export async function fake_quality_checklist(input: ToolInput) {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return { simulated: true, query: input.query, checklist: ["Clear", "Complete", "Relevant to the request"] };
}

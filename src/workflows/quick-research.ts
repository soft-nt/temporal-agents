import { draftStep, qualityStep, researchDataNote, researchExamples, untrustedSources } from "./research-shared.js";
import type { WorkflowDefinition } from "./types.js";

export const quickResearch: WorkflowDefinition = {
  id: "quick-research",
  group: "research",
  title: "Quick research",
  tag: "Automatic",
  description: "Research and quality review, then a final answer. No separate fact-check or approval.",
  whenToUse: "Quick, lower-cost factual answers from Wikipedia that need no sign-off. Runs to completion on its own.",
  placeholder: "Ask a clear, focused research question",
  examples: researchExamples,
  dataNote: researchDataNote,
  outputTitle: "Research summary",
  stages: [
    [draftStep],
    [qualityStep],
    [{
      kind: "agent", id: "answer", label: "Final answer", mark: "A", color: "ink",
      note: "Cited and downloadable",
      intro: "The final agent combines the draft and quality review into an answer you can download as a PDF.",
      outputLabel: "Final answer",
      instructions: "You are the synthesis agent. Produce a balanced final summary using the draft and quality review. Cite Wikipedia article URLs, note uncertainty, and state that no separate factual review or independent verification was performed. Never invent sources. When a supplied image candidate is relevant, use its exact local Markdown image reference and credit its author, license, linked source and license URL when supplied. Never invent image references or attribution." + untrustedSources,
      inputs: ["draft", "quality"], tools: "none",
      notice: "Sources are limited to English Wikipedia; no separate factual review was performed and claims have not been independently verified.",
    }],
  ],
};

import { draftStep, qualityStep, researchDataNote, researchExamples, untrustedSources } from "./research-shared.js";
import type { WorkflowDefinition } from "./types.js";

export const reviewedResearch: WorkflowDefinition = {
  id: "reviewed-research",
  group: "research",
  title: "Research with review",
  tag: "Human approval",
  description: "Adds a Wikipedia-based source review and pauses for your approval or revision.",
  simulateFailureDemo: true,
  whenToUse: "Research where accuracy matters or you want to steer the result: adds a Wikipedia-based sources review and waits for your approval or revision feedback.",
  placeholder: "Describe what you want to do",
  examples: researchExamples,
  dataNote: researchDataNote,
  outputTitle: "Research summary",
  stages: [
    [draftStep],
    [qualityStep, {
      kind: "agent", id: "sources", label: "Sources", mark: "[1]", color: "sources",
      note: "Claims and citations",
      intro: "Looks up the draft’s main claims again. It also relies on Wikipedia, so this is a second look, not independent verification.",
      outputLabel: "Factual review",
      instructions: "You are the Wikipedia reviewer. Search and read Wikipedia articles separately to check whether they support important claims. Cite article URLs and flag uncertainty. Do not claim independent verification: all sources are Wikipedia." + untrustedSources,
      inputs: ["draft"], tools: "wikipedia", sourceReview: true,
    }],
    [{
      kind: "review", id: "review", label: "Your review", mark: "You", color: "you",
      note: "Approve or revise",
      intro: "Once both reviews are in, approve the draft or send it back with notes. Nothing continues until you decide.",
    }],
    [{
      kind: "agent", id: "answer", label: "Final answer", mark: "A", color: "ink",
      note: "Cited and downloadable",
      intro: "After you approve, the last agent combines the draft and both reviews into one answer you can download as a PDF.",
      outputLabel: "Final answer",
      instructions: "You are the synthesis agent. Produce a balanced final summary using the draft and reviews. Cite Wikipedia article URLs, note uncertainty, and state that the sources and factual review are Wikipedia-only, not independent verification. Never invent sources. When a supplied image candidate is relevant, integrate it in the answer using Markdown image syntax and its exact local image reference, with a nearby caption crediting the author, license and linked image source. Include the license URL when supplied. Never invent image references, credits or licenses; omit images when no suitable candidate is supplied." + untrustedSources,
      inputs: ["draft", "quality", "sources"], tools: "none",
      notice: "Sources and review are limited to English Wikipedia; claims have not been independently verified against other sources.",
    }],
  ],
};

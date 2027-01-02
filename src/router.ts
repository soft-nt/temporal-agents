import { findWorkflow, groups, workflows } from "./workflows/registry.js";

export type RouterChoice = { id: string; group: string; title: string; whenToUse: string };
export type Suggestion = { workflow: string; prompt: string; reason: string };

export const routerChoices = (): RouterChoice[] => workflows.map(({ id, group, title, whenToUse }) =>
  ({ id, group: groups[group] ?? group, title, whenToUse }));

/** Returns nothing when the router declined or replied with anything unusable. */
export function parseSuggestion(response: string): Suggestion | undefined {
  const json = response.slice(response.indexOf("{"), response.lastIndexOf("}") + 1);
  try {
    const { workflow, prompt, reason } = JSON.parse(json) ?? {};
    if (!findWorkflow(workflow) || typeof prompt !== "string" || !prompt.trim() || prompt.length > 12000) return undefined;
    return { workflow, prompt: prompt.trim(), reason: typeof reason === "string" ? reason.trim().slice(0, 500) : "" };
  } catch {
    return undefined;
  }
}

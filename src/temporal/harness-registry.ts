import { CopilotHarness } from "./copilot-harness.js";
import type { AgentHarness } from "./harness.js";

const factories: Record<string, () => AgentHarness> = {
  copilot: () => new CopilotHarness(),
};

export function createHarness(name = process.env.AGENT_HARNESS ?? "copilot"): AgentHarness {
  if (!Object.hasOwn(factories, name)) {
    throw new Error(`Unknown AGENT_HARNESS ${JSON.stringify(name)}. Available harnesses: ${Object.keys(factories).join(", ")}`);
  }
  return factories[name]();
}

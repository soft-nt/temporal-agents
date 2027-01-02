import type { CallUsage } from "../usage.js";

export type HarnessTool = {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string"; description: string }>;
    required: string[];
    additionalProperties: false;
  };
  handler: (args: Record<string, unknown>, invocation: { toolCallId: string }) => Promise<unknown>;
};

export type HarnessEvent =
  | { type: "tool-start"; callId: string; name: string; arguments: unknown }
  | { type: "tool-complete"; callId: string; success: boolean }
  /** One per model call. Omit `cost` when the backend does not report one; never send zero for unknown. */
  | ({ type: "usage" } & CallUsage);

export type HarnessCapability = "youcom" | "restricted-url-fetch";

export type HarnessRequest = {
  instructions: string;
  prompt: string;
  tools: HarnessTool[];
  availableTools: string[];
  legacy: { kind: "youcom" } | { kind: "restricted-url-fetch"; urls: string[] } | { kind: "none" };
  timeoutMs: number;
  onEvent: (event: HarnessEvent) => void;
};

export interface AgentHarness {
  readonly capabilities: readonly HarnessCapability[];
  start(): Promise<void>;
  stop(): Promise<void>;
  execute(request: HarnessRequest): Promise<string | undefined>;
}

export function executeAgent(harness: AgentHarness, request: HarnessRequest): Promise<string | undefined> {
  if (request.legacy.kind !== "none" && !harness.capabilities.includes(request.legacy.kind)) {
    throw new Error(`Selected agent harness does not support required capability: ${request.legacy.kind}`);
  }
  return harness.execute(request);
}

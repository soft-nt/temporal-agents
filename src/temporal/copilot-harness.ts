import { CopilotClient, RuntimeConnection, defineTool } from "@microsoft/copilot-sdk";
import type { AgentHarness, HarnessRequest } from "./harness.js";

export class CopilotHarness implements AgentHarness {
  readonly capabilities = ["youcom", "restricted-url-fetch"] as const;
  private readonly client: CopilotClient;

  constructor(client?: CopilotClient) {
    const runtimeEnv = { ...process.env };
    delete runtimeEnv.COPILOT_CLI_PATH;
    this.client = client ?? new CopilotClient({
      mode: "coding-agent",
      runtime: RuntimeConnection.forSpawnedStdio({ env: runtimeEnv }),
    });
  }

  async start() { await this.client.start(); }
  async stop() { await this.client.stop(); }

  async execute(request: HarnessRequest): Promise<string | undefined> {
    const allowedUrls = new Set(request.legacy.kind === "restricted-url-fetch"
      ? request.legacy.urls.map((url) => new URL(url).href) : []);
    const session = await this.client.createSession({
      model: "auto",
      tools: {
        definitions: request.tools.map((tool) => defineTool<Record<string, unknown>>(tool.name, {
          description: tool.description,
          parameters: tool.parameters,
          skipPermission: true,
          idempotent: true,
          defer: "never",
          handler: (args, invocation) => tool.handler(args, { toolCallId: invocation.toolCallId }),
        })),
        availableTools: request.availableTools,
      },
      ...(request.legacy.kind === "youcom" ? {
        mcp: { servers: { web: {
          type: "http" as const, url: "https://api.you.com/mcp/free",
          tools: ["you-search", "you-extract"], deferTools: "never" as const,
        } } },
        permissions: { onRequest: (permission, invocation) =>
          permission.kind === "mcp" && permission.serverName === "web" &&
          ["web-you-search", "web-you-extract"].includes(permission.toolName) &&
          invocation.hostAutoApprovalAllowed === true
            ? { kind: "approve-once" as const }
            : { kind: "reject" as const, feedback: "This operation is not permitted." } },
      } : request.legacy.kind === "restricted-url-fetch" ? {
        hooks: { handlers: { onPreToolUse: (input) => {
          if (input.toolName !== "web_fetch") return {};
          const args = input.toolArgs as { url?: unknown } | null;
          try {
            if (typeof args?.url === "string" && allowedUrls.has(new URL(args.url).href)) return {};
          } catch {}
          return { permissionDecision: "deny" as const, permissionDecisionReason: "Only the supplied source URLs may be fetched." };
        } } },
        permissions: { onRequest: (permission, invocation) => {
          if (permission.kind === "url" && !permission.requestSandboxBypass &&
              invocation.hostAutoApprovalAllowed === true && !permission.redirectedFrom) {
            try {
              if (allowedUrls.has(new URL(permission.url).href)) return { kind: "approve-once" as const };
            } catch {}
          }
          return { kind: "reject" as const, feedback: "Only explicitly supplied URLs may be fetched." };
        } },
      } : {}),
      systemMessage: { mode: "replace", content: request.instructions },
    });
    try {
      session.on((event) => {
        if (event.type === "tool.execution_start") {
          request.onEvent({ type: "tool-start", callId: event.data.toolCallId, name: event.data.toolName, arguments: event.data.arguments });
        } else if (event.type === "tool.execution_complete") {
          request.onEvent({ type: "tool-complete", callId: event.data.toolCallId, success: event.data.success });
        } else if (event.type === "assistant.usage") {
          const { inputTokens, outputTokens, copilotUsage, aiCreditsStatus } = event.data;
          request.onEvent({
            type: "usage", inputTokens, outputTokens,
            ...(copilotUsage && aiCreditsStatus !== "unavailable"
              ? { cost: { amount: copilotUsage.totalNanoAiu / 1e9, unit: "AI credits" } } : {}),
          });
        }
      });
      return (await session.sendAndWait({ prompt: request.prompt }, request.timeoutMs))?.data.content;
    } finally {
      await session.disconnect();
    }
  }
}

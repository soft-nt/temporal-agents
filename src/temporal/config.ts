export const temporalPort = Number(process.env.TEMPORAL_PORT ?? 7233);
if (!Number.isInteger(temporalPort) || temporalPort < 1 || temporalPort > 65535) {
  throw new Error("TEMPORAL_PORT must be an integer between 1 and 65535");
}
export const temporalAddress = `127.0.0.1:${temporalPort}`;
export const taskQueue = "copilot-agent-flow-v4";
export const toolTaskQueue = "copilot-agent-fake-tools-v1";

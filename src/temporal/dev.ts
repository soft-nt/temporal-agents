import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { createActivities } from "./activities.js";
import { taskQueue, temporalAddress, temporalPort } from "./config.js";
import { createHarness } from "./harness-registry.js";

const uiPort = Number(process.env.TEMPORAL_UI_PORT ?? 8233);
if (!Number.isInteger(uiPort) || uiPort < 1 || uiPort > 65535 || uiPort === temporalPort) {
  throw new Error("TEMPORAL_UI_PORT must be a valid port different from TEMPORAL_PORT");
}

const harness = createHarness();

await new Promise<void>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", () => reject(new Error(`Temporal port ${temporalPort} is already in use; set TEMPORAL_PORT to a free port.`)));
  probe.listen(temporalPort, "127.0.0.1", () => probe.close((error) => error ? reject(error) : resolve()));
});
const environment = await TestWorkflowEnvironment.createLocal({
  server: { port: temporalPort, ui: true, uiPort },
});
try {
  await harness.start();
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: fileURLToPath(new URL("./workflows.js", import.meta.url)),
    activities: createActivities(harness, environment.client),
  });
  console.log(`Temporal development server and ${process.env.AGENT_HARNESS ?? "copilot"} worker ready at ${temporalAddress}`);
  console.log(`Temporal UI: http://127.0.0.1:${uiPort}`);
  await worker.run();
} finally {
  try {
    await harness.stop();
  } finally {
    await environment.teardown();
  }
}

import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { createActivities } from "./activities.js";
import * as fakeTools from "./fake-tools.js";
import { taskQueue, toolTaskQueue, temporalAddress, temporalPort } from "./config.js";

const uiPort = Number(process.env.TEMPORAL_UI_PORT ?? 8233);
if (!Number.isInteger(uiPort) || uiPort < 1 || uiPort > 65535 || uiPort === temporalPort) {
  throw new Error("TEMPORAL_UI_PORT must be a valid port different from TEMPORAL_PORT");
}

const runtimeEnv = { ...process.env };
delete runtimeEnv.COPILOT_CLI_PATH;
const copilot = new CopilotClient({
  mode: "coding-agent",
  runtime: RuntimeConnection.forSpawnedStdio({ env: runtimeEnv }),
});

await new Promise<void>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", () => reject(new Error(`Temporal port ${temporalPort} is already in use; set TEMPORAL_PORT to a free port.`)));
  probe.listen(temporalPort, "127.0.0.1", () => probe.close((error) => error ? reject(error) : resolve()));
});
const environment = await TestWorkflowEnvironment.createLocal({
  server: { port: temporalPort, ui: true, uiPort },
});
try {
  await copilot.start();
  const worker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue,
    workflowsPath: fileURLToPath(new URL("./workflows.js", import.meta.url)),
    activities: createActivities(copilot, environment.client),
  });
  const toolWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: toolTaskQueue,
    activities: fakeTools,
  });
  console.log(`Temporal development server and Copilot worker ready at ${temporalAddress}`);
  console.log(`Temporal UI: http://127.0.0.1:${uiPort}`);
  const runs = [worker.run(), toolWorker.run()];
  try {
    await Promise.all(runs);
  } finally {
    for (const active of [worker, toolWorker]) {
      if (active.getState() === "RUNNING") active.shutdown();
    }
    await Promise.allSettled(runs);
  }
} finally {
  await copilot.stop();
  await environment.teardown();
}

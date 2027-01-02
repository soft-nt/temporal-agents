import express from "express";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { Client, Connection, WorkflowNotFoundError } from "@temporalio/client";
import type { agentFlowWorkflow, simpleAgentFlowWorkflow } from "./temporal/workflows.js";
import type { FlowState, HumanDecision } from "./temporal/types.js";
import { taskQueue, temporalAddress } from "./temporal/config.js";
import { createSummaryPdf } from "./pdf.js";
import { cleanupImageStores, readStoredImage, validWorkflowId } from "./image-store.js";
import { historyStatuses, listRuns, readRunMetadata, type HistoryStatus } from "./history.js";
import { LiveMonitor } from "./live-monitor.js";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const origin = `http://127.0.0.1:${port}`;
const temporalUiPort = Number(process.env.TEMPORAL_UI_PORT ?? 8233);
if (!Number.isInteger(temporalUiPort) || temporalUiPort < 1 || temporalUiPort > 65535) {
  throw new Error("TEMPORAL_UI_PORT must be a valid port");
}
const temporalUiBase = new URL(process.env.TEMPORAL_UI_URL ?? `http://127.0.0.1:${temporalUiPort}`);
if (!["http:", "https:"].includes(temporalUiBase.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(temporalUiBase.hostname) ||
    temporalUiBase.username || temporalUiBase.password || temporalUiBase.search || temporalUiBase.hash) {
  throw new Error("TEMPORAL_UI_URL must be a local HTTP(S) URL without credentials, query, or fragment");
}
const app = express();
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function temporalTimelineUrl(workflowId: string, runId: string): string {
  const url = new URL(temporalUiBase);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/namespaces/default/workflows/${encodeURIComponent(workflowId)}/${encodeURIComponent(runId)}/timeline`;
  return url.href;
}

async function withTemporal<T>(run: (client: Client) => Promise<T>): Promise<T> {
  if (!temporalClientPromise) {
    temporalClientPromise = Connection.connect({ address: temporalAddress, connectTimeout: "5s" })
      .then((connection) => ({ connection, client: new Client({ connection }) }))
      .catch((error) => {
        temporalClientPromise = undefined;
        throw error;
      });
  }
  return run((await temporalClientPromise).client);
}

function workflowHandle(client: Client, id: string) {
  return client.workflow.getHandle<typeof agentFlowWorkflow>(id);
}

let temporalClientPromise: Promise<{ connection: Connection; client: Client }> | undefined;
const liveMonitor = new LiveMonitor(() => withTemporal(async (client) => client));
const liveConnections = new Set<express.Response>();

app.use((req, res, next) => {
  if (req.headers.host !== `127.0.0.1:${port}`) {
    res.sendStatus(403);
    return;
  }
  if (req.method !== "GET" && req.headers.origin !== origin) {
    res.sendStatus(403);
    return;
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' https://upload.wikimedia.org https://thumb.wikimedia.org");
  next();
});
app.use(express.json({ limit: "100kb" }));

app.post("/api/agents", async (req, res) => {
  const { message, simulateFailure = false, sourceUrls = [], research, type = "research" } = req.body ?? {};
  if (typeof message !== "string" || !message.trim() || message.length > 12000 || typeof simulateFailure !== "boolean") {
    res.status(400).json({ error: "Please enter a message of at most 12,000 characters." });
    return;
  }
  if (!Array.isArray(sourceUrls) || sourceUrls.length > 5 || sourceUrls.some((value) => {
    if (typeof value !== "string" || value.length > 2048) return true;
    try {
      const url = new URL(value);
      return !["http:", "https:"].includes(url.protocol) || !!url.username || !!url.password;
    } catch {
      return true;
    }
  })) {
    res.status(400).json({ error: "Provide up to five valid HTTP(S) source URLs without credentials." });
    return;
  }
  if (research !== undefined && typeof research !== "boolean") {
    res.status(400).json({ error: "Invalid research setting." });
    return;
  }
  if (type !== "research" && type !== "simple") {
    res.status(400).json({ error: "Invalid workflow type." });
    return;
  }
  if (type === "simple" && (sourceUrls.length || research === false)) {
    res.status(400).json({ error: "Simple workflows use Wikipedia research and do not accept source URLs." });
    return;
  }
  try {
    const workflowId = `copilot-v4-${randomUUID()}`;
    await withTemporal((temporal) => type === "simple"
      ? temporal.workflow.start<typeof simpleAgentFlowWorkflow>("simpleAgentFlowWorkflow", {
        taskQueue, workflowId, args: [message.trim(), simulateFailure],
      })
      : temporal.workflow.start<typeof agentFlowWorkflow>("agentFlowWorkflow", {
        taskQueue,
        workflowId,
        args: [message.trim(), simulateFailure, sourceUrls, research ?? sourceUrls.length === 0],
      }),
    );
    res.status(202).json({ workflowId });
  } catch (error) {
    console.error("Temporal workflow failed:", error);
    res.status(500).json({ error: "Temporal workflow failed. Check that the Temporal dev server and worker are running, then check their logs." });
  }
});

app.get("/api/agents", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const size = req.query.limit === undefined ? 20 : Number(req.query.limit);
  const token = req.query.token;
  const section = req.query.section;
  const search = req.query.q;
  const status = req.query.status;
  if (!Number.isInteger(size) || size < 1 || size > 50 ||
      (section !== undefined && section !== "active" && section !== "history") ||
      (search !== undefined && (typeof search !== "string" || search.length > 200 || section !== "history")) ||
      (status !== undefined && (typeof status !== "string" || !historyStatuses.includes(status as HistoryStatus) || section !== "history")) ||
      (token !== undefined && (typeof token !== "string" || token.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(token) ||
        Buffer.from(token, "base64url").toString("base64url") !== token))) {
    res.status(400).json({ error: "Invalid history page." });
    return;
  }
  try {
    const page = await withTemporal((client) => listRuns(client, size, token ? Buffer.from(token as string, "base64url") : undefined, section, search, status as HistoryStatus | undefined));
    res.json(page);
  } catch (error) {
    if (token && typeof error === "object" && error !== null && "code" in error && error.code === 3) {
      res.status(400).json({ error: "Invalid history page." });
      return;
    }
    console.error("Could not retrieve research history:", error);
    res.status(503).json({ error: "Could not load history. Check that Temporal is running." });
  }
});

app.get("/api/agents/events", (req, res) => {
  const ids = typeof req.query.ids === "string" ? req.query.ids.split(",") : [];
  if (!ids.length || ids.length > 20 || ids.some((id) => !validWorkflowId(id)) || new Set(ids).size !== ids.length) {
    res.status(400).json({ error: "Provide up to 20 valid workflow IDs." });
    return;
  }
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  liveConnections.add(res);
  const send = (summary: unknown) => {
    if (!res.write(`event: summary\ndata: ${JSON.stringify(summary)}\n\n`)) res.end();
  };
  const unsubscribe = ids.map((id) => liveMonitor.subscribe(id, send));
  const heartbeat = setInterval(() => { if (!res.write(": heartbeat\n\n")) res.end(); }, 15000);
  res.on("close", () => {
    liveConnections.delete(res);
    clearInterval(heartbeat);
    unsubscribe.forEach((stop) => stop());
  });
});

app.get("/api/agents/:id", async (req, res) => {
  if (!validWorkflowId(req.params.id)) {
    res.sendStatus(404);
    return;
  }
  try {
    const { status, flow, temporalUrl, metadata, type } = await withTemporal(async (temporal) => {
      const connection = temporal.connection;
      const handle = workflowHandle(temporal, req.params.id);
      const description = await handle.describe();
      let flow: FlowState | undefined;
      try {
        flow = await connection.withDeadline(Date.now() + 3000, () => handle.query<FlowState>("flowState"));
      } catch (error) {
        console.error("Could not query workflow progress:", error);
      }
      if (flow?.steps[1]?.status === "running") {
        const activity = description.raw.pendingActivities?.find((item) =>
          (item.activityType?.name === "qualityAgent" || item.activityType?.name === "runAgent") &&
          item.lastFailure && (item.attempt ?? 0) > 1);
        if (activity?.lastFailure && (activity.attempt ?? 0) > 1) {
          flow.steps[1].retrying = true;
          flow.steps[1].attempt = activity.attempt ?? undefined;
        }
      }
      if (description.status.name === "COMPLETED" && !flow) {
        flow = await handle.result();
      }
      const metadata = req.query.metadata === "1" ? await readRunMetadata(temporal, req.params.id, description.runId) : {};
      return { status: description.status.name, flow, temporalUrl: temporalTimelineUrl(req.params.id, description.runId), metadata,
        type: description.type === "simpleAgentFlowWorkflow" ? "simple" : "research" };
    });
    res.set("Cache-Control", "no-store").json({ status, flow, temporalUrl, type, ...metadata });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      res.status(404).json({ error: "Workflow not found. The Temporal development server may have restarted." });
      return;
    }
    console.error("Could not retrieve workflow status:", error);
    res.status(503).json({ error: "Could not reach Temporal. Check the development server and worker." });
  }
});

app.get("/api/agents/:id/images/:imageId", async (req, res) => {
  if (!validWorkflowId(req.params.id)) {
    res.sendStatus(404);
    return;
  }
  try {
    const image = await readStoredImage(req.params.id, req.params.imageId);
    res.set({ "Content-Type": req.params.imageId.endsWith(".png") ? "image/png" : "image/jpeg", "Cache-Control": "no-store" }).send(image);
  } catch {
    res.sendStatus(404);
  }
});

app.get("/api/agents/:id/pdf", async (req, res) => {
  if (!validWorkflowId(req.params.id)) {
    res.sendStatus(404);
    return;
  }
  try {
    const flow = await withTemporal(async (temporal) => {
      const handle = workflowHandle(temporal, req.params.id);
      if ((await handle.describe()).status.name !== "COMPLETED") return undefined;
      return handle.result();
    });
    const output = flow?.steps[4]?.output;
    if (!output) {
      res.status(409).json({ error: "The final answer is not available yet." });
      return;
    }
    const pdf = await createSummaryPdf(output, req.params.id);
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="research-summary.pdf"', "Cache-Control": "no-store" }).send(pdf);
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      res.status(404).json({ error: "Workflow not found. The Temporal development server may have restarted." });
      return;
    }
    console.error("Could not generate PDF:", error);
    res.status(503).json({ error: "Could not generate the PDF. Check the workflow and server logs." });
  }
});

app.post("/api/agents/:id/decision", async (req, res) => {
  if (!validWorkflowId(req.params.id)) {
    res.sendStatus(404);
    return;
  }
  const { action, feedback, round } = req.body ?? {};
  if ((action !== "approve" && action !== "revise") ||
      !Number.isSafeInteger(round) || round < 1 ||
      (feedback !== undefined && (typeof feedback !== "string" || feedback.length > 12000)) ||
      (action === "revise" && (typeof feedback !== "string" || !feedback.trim()))) {
    res.status(400).json({ error: "Provide a valid decision and feedback for a revision." });
    return;
  }
  try {
    const decision: HumanDecision = { round, action, ...(action === "revise" ? { feedback: feedback.trim() } : {}) };
    const accepted = await withTemporal(async (temporal) => {
      const handle = workflowHandle(temporal, req.params.id);
      if ((await handle.describe()).type === "simpleAgentFlowWorkflow") return false;
      return temporal.connection.withDeadline(Date.now() + 10000, () =>
        handle.executeUpdate<boolean, [HumanDecision]>("humanDecision", { args: [decision] }),
      );
    });
    if (!accepted) {
      res.status(409).json({ error: "This decision is no longer expected. Wait for the current review." });
      return;
    }
    res.json({ accepted: true });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) {
      res.status(404).json({ error: "Workflow not found. The Temporal development server may have restarted." });
      return;
    }
    console.error("Could not submit human decision:", error);
    res.status(503).json({ error: "Could not confirm the decision. Check the workflow status before trying again." });
  }
});

let closeDevReload = () => {};
if (process.env.DEV_RELOAD === "1") {
  const listeners = new Set<express.Response>();
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  const watchers = ["public", "dist", "dist/temporal"].map((directory) =>
    watch(resolve(root, directory), () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        for (const listener of listeners) listener.write("event: reload\ndata: changed\n\n");
      }, 200);
    }),
  );
  closeDevReload = () => {
    clearTimeout(reloadTimer);
    for (const watcher of watchers) watcher.close();
    for (const listener of listeners) listener.end();
  };
  app.get("/__dev/reload", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
  });
  app.get("/", async (_req, res) => {
    const html = await readFile(resolve(root, "public/index.html"), "utf8");
    res.set("Cache-Control", "no-store").type("html").send(html.replace("</body>", '<script type="module" src="/assets/reload.js"></script></body>'));
  });
}
app.get("/vendor/marked.js", (_req, res) => res.sendFile(resolve(root, "node_modules/marked/lib/marked.umd.js")));
app.get("/vendor/purify.js", (_req, res) => res.sendFile(resolve(root, "node_modules/dompurify/dist/purify.min.js")));
app.use(express.static(resolve(root, "public")));
app.use("/assets", express.static(resolve(root, "dist")));

const server = app.listen(port, "127.0.0.1", () => console.log(`Agent flow ready at ${origin}`));
let cleaningImages = false;
async function cleanupImages() {
  if (cleaningImages) return;
  cleaningImages = true;
  try {
    await withTemporal((temporal) => cleanupImageStores(async (id) => {
      try {
        await temporal.connection.withDeadline(Date.now() + 3000, () => workflowHandle(temporal, id).describe());
        return true;
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return false;
        throw error;
      }
    }));
  } catch (error) {
    console.error("Could not check image-store history; retained images:", error);
  } finally {
    cleaningImages = false;
  }
}
void cleanupImages();
const imageCleanupTimer = setInterval(() => void cleanupImages(), 30 * 60 * 1000);
imageCleanupTimer.unref();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(imageCleanupTimer);
    for (const connection of liveConnections) connection.end();
    liveMonitor.close();
    closeDevReload();
    server.close();
    if (temporalClientPromise) {
      void temporalClientPromise
        .then(({ connection }) => connection.close())
        .catch(() => {});
    }
  });
}

import type { Client } from "@temporalio/client";
import { needsReview, workflowAdapter } from "./workflow-adapters.js";

export type LiveSummary = {
  id: string;
  status: string;
  attention: "review" | "working" | "unknown";
  stale: boolean;
};

type Listener = (summary: LiveSummary) => void;
type Watch = {
  controller: AbortController;
  listeners: Set<Listener>;
  summary?: LiveSummary;
  refreshTimer?: ReturnType<typeof setTimeout>;
  reconcileTimer?: ReturnType<typeof setInterval>;
  refreshing: boolean;
  dirty: boolean;
};

export class LiveMonitor {
  private readonly watches = new Map<string, Watch>();
  private activeQueries = 0;
  private readonly waitingQueries: (() => void)[] = [];

  constructor(private readonly getClient: () => Promise<Client>) {}

  subscribe(id: string, listener: Listener): () => void {
    let watch = this.watches.get(id);
    if (!watch) {
      watch = { controller: new AbortController(), listeners: new Set(), refreshing: false, dirty: false };
      this.watches.set(id, watch);
      watch.reconcileTimer = setInterval(() => this.schedule(id, watch!), 30000);
      void this.follow(id, watch);
      this.schedule(id, watch, 0);
    }
    watch.listeners.add(listener);
    if (watch.summary) listener(watch.summary);
    const current = watch;
    return () => {
      current.listeners.delete(listener);
      if (!current.listeners.size) this.stop(id, current);
    };
  }

  close() {
    for (const [id, watch] of this.watches) this.stop(id, watch);
  }

  private stop(id: string, watch: Watch) {
    if (this.watches.get(id) !== watch) return;
    this.watches.delete(id);
    watch.controller.abort();
    clearTimeout(watch.refreshTimer);
    clearInterval(watch.reconcileTimer);
  }

  private schedule(id: string, watch: Watch, delay = 200) {
    if (watch.controller.signal.aborted) return;
    if (watch.refreshing) {
      watch.dirty = true;
      return;
    }
    if (watch.refreshTimer) return;
    watch.refreshTimer = setTimeout(() => {
      watch.refreshTimer = undefined;
      void this.refresh(id, watch);
    }, delay);
  }

  private async limited<T>(operation: () => Promise<T>): Promise<T> {
    if (this.activeQueries >= 5) await new Promise<void>((resolve) => this.waitingQueries.push(resolve));
    else this.activeQueries++;
    try {
      return await operation();
    } finally {
      const next = this.waitingQueries.shift();
      if (next) next();
      else this.activeQueries--;
    }
  }

  private async refresh(id: string, watch: Watch) {
    if (watch.controller.signal.aborted) return;
    watch.refreshing = true;
    let summary: LiveSummary;
    try {
      const client = await this.getClient();
      summary = await this.limited(async () => {
        if (watch.controller.signal.aborted) throw new Error("Monitor stopped");
        const handle = client.workflow.getHandle(id);
        const description = await client.connection.withDeadline(Date.now() + 3000, () => handle.describe());
        const adapter = workflowAdapter(description.type, id);
        if (!adapter) throw new Error("Unsupported workflow type");
        let attention: LiveSummary["attention"] = "unknown";
        if (description.status.name === "RUNNING") {
          try {
            const flow = adapter.normalize(await client.connection.withDeadline(Date.now() + 3000, () => handle.query<unknown>("flowState")));
            attention = !flow ? "unknown" : needsReview(flow) ? "review" : "working";
          } catch {
            attention = "unknown";
          }
        }
        return { id, status: description.status.name, attention, stale: false };
      });
    } catch {
      summary = { id, status: watch.summary?.status ?? "UNKNOWN", attention: "unknown", stale: true };
    }
    if (!watch.controller.signal.aborted) {
      const changed = JSON.stringify(watch.summary) !== JSON.stringify(summary);
      watch.summary = summary;
      if (changed) for (const listener of watch.listeners) listener(summary);
    }
    watch.refreshing = false;
    if (watch.dirty) {
      watch.dirty = false;
      this.schedule(id, watch);
    }
  }

  private async follow(id: string, watch: Watch) {
    let token: Uint8Array | undefined;
    let failures = 0;
    while (!watch.controller.signal.aborted) {
      if (watch.summary && !watch.summary.stale && !["RUNNING", "UNKNOWN"].includes(watch.summary.status)) break;
      try {
        const client = await this.getClient();
        const response = await client.connection.withAbortSignal(watch.controller.signal, () =>
          client.connection.withDeadline(Date.now() + 35000, () =>
            client.workflowService.getWorkflowExecutionHistory({
              namespace: client.workflow.options.namespace,
              execution: { workflowId: id },
              maximumPageSize: 100,
              waitNewEvent: true,
              nextPageToken: token,
            }),
          ),
        );
        failures = 0;
        if (response.history?.events?.length) this.schedule(id, watch);
        if (response.nextPageToken?.length) token = response.nextPageToken;
        else {
          this.schedule(id, watch);
          await this.pause(watch, 5000);
          token = undefined;
        }
      } catch (error) {
        if (watch.controller.signal.aborted) break;
        if (typeof error === "object" && error !== null && "code" in error && error.code === 4) continue;
        this.schedule(id, watch, 0);
        failures++;
        await this.pause(watch, Math.min(15000, 1000 * 2 ** Math.min(failures - 1, 4)));
        if (failures > 1) token = undefined;
      }
    }
  }

  private async pause(watch: Watch, milliseconds: number) {
    await new Promise<void>((resolve) => {
      if (watch.controller.signal.aborted) return resolve();
      const finish = () => {
        clearTimeout(timer);
        watch.controller.signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, milliseconds);
      watch.controller.signal.addEventListener("abort", finish, { once: true });
    });
  }
}

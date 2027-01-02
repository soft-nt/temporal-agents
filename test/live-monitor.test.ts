import assert from "node:assert/strict";
import test from "node:test";
import type { Client } from "@temporalio/client";
import { LiveMonitor, type LiveSummary } from "../src/live-monitor.js";

test("live monitor shares a watch, refreshes attention, and cancels after the last subscriber", async () => {
  let review = false;
  let aborts = 0;
  let historyCalls = 0;
  let release!: () => void;
  let currentSignal: AbortSignal;
  const client = {
    workflow: {
      options: { namespace: "default" },
      getHandle: () => ({
        describe: async () => ({ type: "agentFlowWorkflow", status: { name: "RUNNING" } }),
        query: async () => ({ steps: [{}, {}, {}, { status: review ? "waiting" : "pending" }] }),
      }),
    },
    connection: {
      withDeadline: (_deadline: number, fn: () => Promise<unknown>) => fn(),
      withAbortSignal: (signal: AbortSignal, fn: () => Promise<unknown>) => {
        currentSignal = signal;
        return fn();
      },
    },
    workflowService: {
      getWorkflowExecutionHistory: () => {
        historyCalls++;
        return new Promise((resolve, reject) => {
          release = () => resolve({ history: { events: [{}] }, nextPageToken: new Uint8Array([1]) });
          currentSignal.addEventListener("abort", () => { aborts++; reject(new Error("aborted")); }, { once: true });
        });

      },
    },
  } as unknown as Client;
  const monitor = new LiveMonitor(async () => client);
  const first: LiveSummary[] = [];
  const second: LiveSummary[] = [];
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for monitor");
  };
  const id = "copilot-v4-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const unsubscribeFirst = monitor.subscribe(id, (summary) => first.push(summary));
  const unsubscribeSecond = monitor.subscribe(id, (summary) => second.push(summary));
  try {
    await until(() => first.some((summary) => summary.attention === "working") && historyCalls === 1);
    assert.equal(second.at(-1)?.attention, "working");
    review = true;
    release();
    await until(() => first.at(-1)?.attention === "review");
    assert.equal(second.at(-1)?.attention, "review");
    unsubscribeFirst();
    assert.equal(aborts, 0);
    unsubscribeSecond();
    await until(() => aborts > 0);
  } finally {
    unsubscribeFirst();
    unsubscribeSecond();
    monitor.close();
  }
});

test("live monitor marks failed queries stale and recovers after an event", async () => {
  let available = false;
  let release!: () => void;
  let signal: AbortSignal;
  const client = {
    workflow: {
      options: { namespace: "default" },
      getHandle: () => ({
        describe: async () => {
          if (!available) throw new Error("Temporal unavailable");
          return { type: "agentFlowWorkflow", status: { name: "RUNNING" } };
        },
        query: async () => ({ steps: [{}, {}, {}, { status: "waiting" }] }),
      }),
    },
    connection: {
      withDeadline: (_deadline: number, fn: () => Promise<unknown>) => fn(),
      withAbortSignal: (value: AbortSignal, fn: () => Promise<unknown>) => { signal = value; return fn(); },
    },
    workflowService: {
      getWorkflowExecutionHistory: () => new Promise((resolve, reject) => {
        release = () => resolve({ history: { events: [{}] }, nextPageToken: new Uint8Array([1]) });
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    },
  } as unknown as Client;
  const monitor = new LiveMonitor(async () => client);
  const received: LiveSummary[] = [];
  const unsubscribe = monitor.subscribe("copilot-v4-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", (summary) => received.push(summary));
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for recovery");
  };
  try {
    await until(() => received.at(-1)?.stale === true && typeof release === "function");
    available = true;
    release();
    await until(() => received.at(-1)?.attention === "review");
    assert.equal(received.at(-1)?.stale, false);
  } finally {
    unsubscribe();
    monitor.close();
  }
});

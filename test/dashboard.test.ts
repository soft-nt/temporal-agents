import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

test("dashboard renders aggregate data and refreshes without overlapping requests", async () => {
  const html = await readFile(new URL("../public/dashboard.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "http://127.0.0.1:3000/dashboard.html", pretendToBeVisual: true });
  const { document } = window;
  Object.assign(globalThis, { window, document });
  let visible = true;
  Object.defineProperty(document, "hidden", { get: () => !visible });
  const originalInterval = globalThis.setInterval;
  const originalNow = Date.now;
  let now = 100000;
  let tick = () => {};
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void) => { tick = callback; return 0; }) as typeof setInterval;
  let requests = 0;
  let finish: ((response: Response) => void) | undefined;
  globalThis.fetch = (() => {
    requests++;
    return new Promise<Response>((resolve) => { finish = resolve; });
  }) as typeof fetch;
  const data = {
    generatedAt: new Date().toISOString(), partial: false, unknownWorkflows: 0,
    total: 3, running: 1, completed: 1, unsuccessful: 1,
    statuses: [{ status: "COMPLETED", count: 1 }, { status: "RUNNING", count: 1 }, { status: "FAILED", count: 1 }],
    workflows: [{ id: "test-plan", label: "Test planning", count: 3 }],
    timeline: [{ start: "2027-01-01", count: 3 }], timelineUnit: "day", missingStarts: 0,
    medianMs: 90000, durationSample: 2, excludedDurations: 0,
    cost: {
      measuredRuns: 2, incompleteRuns: 1, unmeasuredRuns: 1, inputTokens: 100, outputTokens: 20,
      totals: [{ unit: "AI credits", amount: 1.5, average: 1, averageSample: 1 }],
      workflows: [{ id: "test-plan", label: "Test planning", unit: "AI credits", amount: 1.5 }],
    },
  };
  const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
  try {
    await import("../src/dashboard.js");
    assert.equal(requests, 1);
    tick();
    assert.equal(requests, 1);
    finish!(new Response(JSON.stringify(data)));
    await settle();
    assert.equal(document.querySelector("#total")!.textContent, "3");
    assert.match(document.querySelector("#statuses")!.textContent!, /Completed.*1.*33%/);
    assert.match(document.querySelector("#workflows")!.textContent!, /Test planning.*3/);
    assert.equal(document.querySelector("#duration")!.textContent, "2m");
    assert.match(document.querySelector("#cost-totals")!.textContent!, /1\.5 AI credits.*1 AI credits on average/);
    assert.match(document.querySelector("#cost-note")!.textContent!, /1 of them incomplete/);
    assert.match(document.querySelector("#cost-workflows")!.textContent!, /Test planning1\.5 AI credits/);
    assert.equal(document.querySelector("#timeline li")!.getAttribute("aria-label"), "2027-01-01: 3 runs");
    visible = false;
    now += 60001;
    tick();
    assert.equal(requests, 1);
    visible = true;
    document.dispatchEvent(new window.Event("visibilitychange"));
    assert.equal(requests, 2);
    tick();
    assert.equal(requests, 2);
    finish!(new Response(JSON.stringify({ ...data, total: 0, partial: true, unknownWorkflows: 1 })));
    await settle();
    assert.match(document.querySelector("#dashboard-message")!.textContent!, /Incomplete results/);
    (document.querySelector("#dashboard-refresh") as HTMLButtonElement).click();
    assert.equal(requests, 3);
    finish!(new Response("", { status: 503 }));
    await settle();
    assert.match(document.querySelector("#dashboard-message")!.textContent!, /stale statistics/);
    tick();
    assert.equal(requests, 3, "a failed refresh should not be retried every second");
    (document.querySelector("#dashboard-refresh") as HTMLButtonElement).click();
    finish!(new Response(JSON.stringify({ ...data, total: 0, partial: false, statuses: [], workflows: [], timeline: [] })));
    await settle();
    assert.equal((document.querySelector("#dashboard-empty") as HTMLElement).hidden, false);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalInterval;
    window.close();
  }
});

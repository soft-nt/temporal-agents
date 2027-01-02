import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { FlowState } from "../src/temporal/types.js";

test("switching runs ignores stale progress and decision responses", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "http://127.0.0.1:3000" });
  const { document } = window;
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  };
  class MockEventSource {
    static OPEN = 1;
    static instances: MockEventSource[] = [];
    readyState = MockEventSource.OPEN;
    onopen?: () => void;
    onerror?: () => void;
    listeners = new Map<string, (event: { data: string }) => void>();
    constructor(public url: string) { MockEventSource.instances.push(this); }
    addEventListener(name: string, listener: (event: { data: string }) => void) { this.listeners.set(name, listener); }
    emit(name: string, value: unknown) { this.listeners.get(name)?.({ data: JSON.stringify(value) }); }
    close() { this.readyState = 2; }
  }
  Object.assign(globalThis, {
    window, document, sessionStorage: storage, Node: window.Node, HTMLElement: window.HTMLElement,
    EventSource: MockEventSource,
    location: { origin: "http://127.0.0.1:3000" },
    ResizeObserver: class { observe() {} disconnect() {} },
    marked: { parse: (text: string) => text },
    DOMPurify: { sanitize: () => document.createDocumentFragment() },
  });
  Object.defineProperty(document, "fonts", { value: { ready: Promise.resolve() } });
  let reviewScrolls = 0;
  let finalScrolls = 0;
  Object.assign(window, { scrollTo() {}, scrollBy() { finalScrolls++; } });
  window.HTMLElement.prototype.scrollIntoView = function () {
    if (this.id === "human-controls") reviewScrolls++;
  };
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: this.id === "answer-step" ? 1000 : 0 } as DOMRect;
  };
  const question = document.querySelector<HTMLTextAreaElement>("#message")!;
  const idA = "copilot-v4-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const idB = "copilot-v4-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const idC = "copilot-v4-cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const waiting: FlowState = {
    workflow: "reviewed-research",
    round: 1,
    steps: [
      { id: "draft", kind: "agent", status: "completed" }, { id: "quality", kind: "agent", status: "completed" },
      { id: "sources", kind: "agent", status: "completed" },
      { id: "review", kind: "review", status: "waiting", startedAt: Date.now() - 120_000 },
      { id: "answer", kind: "agent", status: "pending" },
    ],
  };
  const completed: FlowState = {
    workflow: "quick-research",
    round: 1,
    steps: [
      { id: "draft", kind: "agent", status: "completed", startedAt: 1000, completedAt: 65000 },
      { id: "quality", kind: "agent", status: "completed" },
      { id: "answer", kind: "agent", status: "completed", output: "answer" },
    ],
  };
  let resolveProgress!: (response: Response) => void;
  let resolveDecision!: (response: Response) => void;
  let aRequests = 0;
  let emptyActive = false;
  let resolveSearch!: (response: Response) => void;
  const searchUrls: string[] = [];
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/agents" && init?.method === "POST") {
      assert.equal(JSON.parse(String(init.body)).message, "Question C");
      assert.equal(JSON.parse(String(init.body)).workflow, "reviewed-research");
      return json({ workflowId: idC });
    }
    if (url.startsWith("/api/agents?section=active")) {
      if (emptyActive) return json({ entries: [] });
      if (url.includes("&token=")) return json({ entries: [{ id: idC, prompt: "Question C", status: "RUNNING" }] });
      return json({ entries: [{ id: idA, prompt: "Question A", status: "RUNNING" }], nextPageToken: "page2" });
    }
    if (url.startsWith("/api/agents?section=history")) {
      if (url.includes("&q=") || url.includes("&status=")) {
        searchUrls.push(url);
        if (url.includes("q=old")) return new Promise<Response>((resolve) => { resolveSearch = resolve; });
        return json({ entries: [], nextPageToken: "older", metadataUnavailable: 1 });
      }
      return json({ entries: [{ id: idB, type: "quick-research", prompt: "Question B", status: "COMPLETED" }] });
    }
    if (url.includes("/decision")) return new Promise<Response>((resolve) => { resolveDecision = resolve; });
    if (url.includes(idA)) {
      aRequests++;
      if (aRequests === 1) return new Promise<Response>((resolve) => { resolveProgress = resolve; });
      return json({ status: "RUNNING", prompt: "Question A", flow: waiting });
    }
    if (url.includes(idB)) return json({ status: "COMPLETED", workflow: "quick-research", prompt: "Question B", flow: completed });
    if (url.includes(idC)) return json({ status: "RUNNING", prompt: "Question C", flow: waiting });
    throw new Error(`Unexpected fetch ${url}`);
  }) as typeof fetch;
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for UI update");
  };

  await import("../src/chat.js");
  const simpleChoice = document.querySelector<HTMLInputElement>('input[name="workflow"][value="quick-research"]')!;
  const researchChoice = document.querySelector<HTMLInputElement>('input[name="workflow"][value="reviewed-research"]')!;
  const map = document.querySelector<HTMLElement>("#map")!;
  assert.deepEqual(Array.from(document.querySelectorAll(".workflow-group-name"), (name) => name.textContent), ["Research", "Testing"]);
  assert.equal(document.querySelector("#edit-question")!.nextElementSibling?.id, "examples");
  assert.equal(document.querySelector("#data-note")!.parentElement?.className, "action-context");
  assert.equal(simpleChoice.closest(".workflow-option")!.querySelector(".workflow-option-tag")!.textContent, "Automatic");
  assert.equal(simpleChoice.closest(".workflow-option")!.querySelector(".workflow-option-details")!.hasAttribute("open"), false);
  const simulateFailure = document.querySelector<HTMLInputElement>("#simulate-failure")!;
  assert.equal(simulateFailure.closest(".workflow-option"), researchChoice.closest(".workflow-option"));
  assert.equal(simpleChoice.closest(".workflow-option")!.querySelector("#simulate-failure"), null);
  assert.equal(simpleChoice.checked, true);
  assert.equal(map.dataset.workflow, "quick-research");
  assert.equal(document.querySelector(".stop-sources"), null);
  assert.equal(document.querySelector(".stop-review"), null);
  researchChoice.click();
  assert.equal(map.dataset.workflow, "reviewed-research");
  assert.equal(researchChoice.closest(".workflow-option")!.querySelector(".workflow-option-tag")!.textContent, "Human approval");
  assert.ok(researchChoice.closest(".workflow-option")!.querySelector(".approval-icon"));
  assert.equal(simulateFailure.closest(".workflow-option"), researchChoice.closest(".workflow-option"));
  assert.ok(document.querySelector(".stop-sources"));
  assert.ok(document.querySelector(".stop-review"));
  simpleChoice.click();
  assert.equal(map.dataset.workflow, "quick-research");
  assert.equal(simulateFailure.checked, false);
  const collapse = document.querySelector<HTMLButtonElement>("#sidebar-collapse")!;
  collapse.click();
  assert.equal(document.querySelector<HTMLElement>(".workspace")!.dataset.sidebarCollapsed, "true");
  assert.equal(collapse.getAttribute("aria-expanded"), "false");
  assert.equal(collapse.getAttribute("aria-label"), "Expand workflow sidebar");
  assert.equal(document.activeElement, collapse);
  collapse.click();
  assert.equal(document.querySelector<HTMLElement>(".workspace")!.dataset.sidebarCollapsed, "false");
  assert.equal(collapse.getAttribute("aria-expanded"), "true");
  assert.equal(document.activeElement, collapse);
  await until(() => document.querySelectorAll(".history-list button").length === 2 && MockEventSource.instances.length > 0);
  const stream = MockEventSource.instances.at(-1)!;
  stream.emit("summary", { id: idA, status: "RUNNING", attention: "review", stale: false });
  assert.match(document.querySelector("#active-list")!.textContent!, /Needs review/);
  const a = document.querySelector<HTMLButtonElement>("#active-list button")!;
  const b = document.querySelector<HTMLButtonElement>("#history-list button")!;
  a.click();
  await until(() => aRequests === 1);
  document.querySelector<HTMLButtonElement>("#edit-question")!.click();
  simpleChoice.click();
  assert.equal(document.querySelector(".stop-sources"), null);
  researchChoice.click();
  assert.ok(document.querySelector(".stop-sources"));
  resolveProgress(json({ status: "RUNNING", prompt: "Question A", flow: waiting }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(map.dataset.workflow, "reviewed-research");
  b.click();
  await until(() => document.querySelector("#status")!.textContent!.includes("final answer"));
  assert.equal(document.querySelector(".stop-draft .step-status")!.textContent, "Done · 1m 4s");
  assert.equal(document.querySelector("#draft-step .step-status")!.textContent, "Done · 1m 4s");
  assert.equal(map.dataset.workflow, "quick-research");
  assert.equal(document.querySelector("#run-workflow")!.textContent, "Research · Quick research");
  assert.ok(finalScrolls > 0, "explicitly selecting a completed run reveals the answer");
  assert.equal(question.value, "Question B");
  assert.equal(document.querySelector<HTMLAnchorElement>("#download-pdf")!.getAttribute("href"), `/api/agents/${idB}/pdf`);
  assert.equal(document.querySelector<HTMLElement>("#human-controls")!.hidden, true);

  a.click();
  await until(() => !document.querySelector<HTMLElement>("#human-controls")!.hidden);
  assert.match(document.querySelector(".stop-review .step-status")!.textContent!, /^Waiting · 2m \d+s$/);
  assert.match(document.querySelector("#review-step .step-status")!.textContent!, /^Waiting · 2m \d+s$/);
  assert.equal(map.dataset.workflow, "reviewed-research");
  assert.ok(reviewScrolls > 0, "explicitly selecting a waiting run reveals its review controls");
  const feedback = document.querySelector<HTMLTextAreaElement>("#feedback")!;
  feedback.value = "Keep this feedback";
  b.click();
  await until(() => document.querySelector("#status")!.textContent!.includes("final answer"));
  a.click();
  await until(() => !document.querySelector<HTMLElement>("#human-controls")!.hidden);
  assert.equal(feedback.value, "Keep this feedback");
  document.querySelector<HTMLButtonElement>("#approve")!.click();
  await until(() => typeof resolveDecision === "function");
  b.click();
  await until(() => document.querySelector("#status")!.textContent!.includes("final answer"));
  resolveDecision(json({ accepted: true }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(question.value, "Question B");
  assert.match(document.querySelector("#status")!.textContent!, /final answer/);
  assert.equal(document.querySelector<HTMLElement>("#human-controls")!.hidden, true);

  a.click();
  await until(() => !document.querySelector<HTMLElement>("#human-controls")!.hidden);
  document.querySelector<HTMLButtonElement>("#reset")!.click();
  question.value = "Unsent question";
  b.click();
  await until(() => document.querySelector("#status")!.textContent!.includes("final answer"));
  document.querySelector<HTMLButtonElement>("#reset")!.click();
  assert.equal(question.value, "Unsent question");
  document.querySelector<HTMLButtonElement>("#sidebar-open")!.click();
  assert.equal(document.querySelector("#sidebar-open")!.getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector<HTMLElement>(".workspace-content")!.inert, true);
  assert.equal(document.querySelector<HTMLElement>(".workspace-masthead")!.inert, true);
  assert.equal(document.activeElement, document.querySelector("#sidebar-close"));
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(document.querySelector("#sidebar-open")!.getAttribute("aria-expanded"), "false");
  assert.equal(document.querySelector<HTMLElement>(".workspace-content")!.inert, false);
  assert.equal(document.querySelector<HTMLElement>(".workspace-masthead")!.inert, false);
  question.value = "Question C";
  researchChoice.click();
  document.querySelector<HTMLFormElement>("#workflow-form")!.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await until(() => question.value === "Question C" && !document.querySelector<HTMLElement>("#human-controls")!.hidden);
  assert.equal(JSON.parse(storage.getItem("copilot-agent-flow-run-v4")!).id, idC);
  document.querySelector<HTMLButtonElement>("#reset")!.click();
  const firstStream = MockEventSource.instances.at(-1)!;
  document.querySelector<HTMLButtonElement>("#active-next")!.click();
  await until(() => document.querySelector("#active-list")!.textContent!.includes("Question C"));
  assert.equal(firstStream.readyState, 2);
  document.querySelector<HTMLButtonElement>("#active-prev")!.click();
  await until(() => document.querySelector("#active-list")!.textContent!.includes("Question A"));
  const reconnected = MockEventSource.instances.at(-1)!;
  reconnected.onerror?.();
  assert.match(document.querySelector("#live-status")!.textContent!, /Reconnecting/);
  reconnected.onopen?.();
  assert.equal(document.querySelector("#live-status")!.textContent, "Live updates");
  const activeTab = document.querySelector<HTMLButtonElement>("#active-tab")!;
  const historyTab = document.querySelector<HTMLButtonElement>("#history-tab")!;
  activeTab.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(historyTab.getAttribute("aria-selected"), "true");
  assert.equal(document.querySelector<HTMLElement>("#active-panel")!.hidden, true);
  assert.equal(document.activeElement, historyTab);
  const search = document.querySelector<HTMLInputElement>("#history-search")!;
  search.value = "old";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  await until(() => typeof resolveSearch === "function");
  search.value = "new";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  resolveSearch(json({ entries: [{ id: idB, prompt: "Stale result", status: "COMPLETED" }] }));
  await until(() => searchUrls.some((url) => url.includes("q=new")));
  await until(() => document.querySelector("#history-message")!.textContent!.includes("Select Next"));
  assert.doesNotMatch(document.querySelector("#history-list")!.textContent!, /Stale result/);
  assert.match(document.querySelector("#history-message")!.textContent!, /could not be searched/);
  document.querySelector<HTMLSelectElement>("#history-filter")!.value = "FAILED";
  document.querySelector<HTMLSelectElement>("#history-filter")!.dispatchEvent(new window.Event("change", { bubbles: true }));
  await until(() => searchUrls.some((url) => url.includes("q=new") && url.includes("status=FAILED")));
  document.querySelector<HTMLButtonElement>("#active-next")!.click();
  await until(() => document.querySelector("#active-list")!.textContent!.includes("Question C"));
  const pendingStream = MockEventSource.instances.at(-1)!;
  pendingStream.readyState = 0;
  assert.equal(document.querySelector("#live-status")!.textContent, "Connecting...");
  await new Promise((resolve) => setTimeout(resolve, 5200));
  assert.equal(document.querySelector("#live-status")!.textContent, "Live connection delayed; checking periodically");
  emptyActive = true;
  document.querySelector<HTMLButtonElement>("#history-refresh")!.click();
  await until(() => document.querySelector("#active-message")!.textContent === "No active workflows.");
  assert.equal(document.querySelector("#live-status")!.textContent, "No active workflows");
  reconnected.close();
  window.close();
});

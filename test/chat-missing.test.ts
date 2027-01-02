import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

test("missing saved workflows return to compose without discarding other selections or drafts", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "http://127.0.0.1:3000" });
  const { document } = window;
  const idA = "copilot-v4-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const idB = "copilot-v4-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const key = "copilot-agent-flow-run-v4";
  const saved = new Map([[key, JSON.stringify({ id: idA, prompt: "Earlier question", simulateFailure: true })]]);
  class MockEventSource {
    static OPEN = 1;
    readyState = MockEventSource.OPEN;
    addEventListener() {}
    close() {}
  }
  Object.assign(globalThis, {
    window, document, Node: window.Node, HTMLElement: window.HTMLElement,
    sessionStorage: {
      getItem: (name: string) => saved.get(name) ?? null,
      setItem: (name: string, value: string) => saved.set(name, value),
      removeItem: (name: string) => saved.delete(name),
    },
    EventSource: MockEventSource,
    location: { origin: "http://127.0.0.1:3000" },
    ResizeObserver: class { observe() {} disconnect() {} },
    marked: { parse: (text: string) => text },
    DOMPurify: { sanitize: () => document.createDocumentFragment() },
  });
  Object.defineProperty(document, "fonts", { value: { ready: Promise.resolve() } });
  Object.assign(window, { scrollTo() {}, scrollBy() {} });
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  let aRequests = 0;
  let resolveOld!: (response: Response) => void;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/agents?section=active")) return json({ entries: [
      { id: idA, prompt: "Earlier question", status: "RUNNING" },
      { id: idB, prompt: "Other question", status: "RUNNING" },
    ] });
    if (url.startsWith("/api/agents?section=history")) return json({ entries: [] });
    if (url.includes(idA)) {
      aRequests++;
      if (aRequests === 2) return new Promise<Response>((resolve) => { resolveOld = resolve; });
      return json({ error: "Workflow not found" }, 404);
    }
    if (url.includes(idB)) return json({ error: "Temporal unavailable" }, 503);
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
  const form = document.querySelector<HTMLFormElement>("#workflow-form")!;
  const input = document.querySelector<HTMLTextAreaElement>("#message")!;
  await until(() => form.dataset.mode === "compose" && !saved.has(key));
  assert.equal(input.value, "Earlier question");
  assert.equal(input.readOnly, false);
  assert.equal(document.querySelector<HTMLInputElement>("#simulate-failure")!.checked, false);
  assert.match(document.querySelector("#status")!.textContent!, /no longer available/);
  assert.doesNotMatch(document.querySelector("#status")!.textContent!, /Refresh to reconnect/);

  await until(() => document.querySelectorAll("#active-list button").length === 2);
  input.value = "Unsent draft";
  document.querySelector<HTMLButtonElement>(`button[data-id="${idA}"]`)!.click();
  await until(() => aRequests === 2);
  document.querySelector<HTMLButtonElement>(`button[data-id="${idB}"]`)!.click();
  await until(() => document.querySelector("#status")!.textContent!.includes("Temporal unavailable"));
  resolveOld(json({ error: "Workflow not found" }, 404));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(JSON.parse(saved.get(key)!).id, idB);
  assert.equal(form.dataset.mode, "run");

  document.querySelector<HTMLButtonElement>(`button[data-id="${idA}"]`)!.click();
  await until(() => form.dataset.mode === "compose");
  assert.equal(input.value, "Unsent draft");
  assert.equal(saved.has(key), false);
  window.close();
});

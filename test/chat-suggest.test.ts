import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

test("a suggestion is shown for editing and starts only after confirmation", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const { window } = new JSDOM(html, { url: "http://127.0.0.1:3000" });
  const { document } = window;
  Object.assign(globalThis, {
    window, document, Node: window.Node, HTMLElement: window.HTMLElement,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    EventSource: class { addEventListener() {} close() {} },
    location: { origin: "http://127.0.0.1:3000" },
    ResizeObserver: class { observe() {} disconnect() {} },
    marked: { parse: (text: string) => text },
    DOMPurify: { sanitize: () => document.createDocumentFragment() },
  });
  Object.defineProperty(document, "fonts", { value: { ready: Promise.resolve() } });
  Object.assign(window, { scrollTo() {}, scrollBy() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
  const starts: unknown[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/test-factory/v1/suggestions") {
      return json({ suggestion: { workflow: "test-plan", prompt: "Plan login tests", reason: "It is about testing" } });
    }
    if (url === "/api/agents" && init?.method === "POST") {
      starts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ error: "Stop here" }), { status: 503 });
    }
    return json({ entries: [] });
  }) as typeof fetch;
  await import("../src/chat.js");
  const element = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const input = element<HTMLTextAreaElement>("#message");
  const card = element("#suggestion");
  const ask = async () => {
    element("#suggest").click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  input.value = "Can you test login?";
  await ask();
  assert.equal(card.hidden, false);
  assert.equal(element("#suggestion-title").textContent, "Testing · Test planning");
  assert.equal(element("#map").dataset.workflow, "test-plan");
  assert.deepEqual(starts, []);

  input.dispatchEvent(new window.Event("input"));
  assert.equal(card.hidden, true, "editing the request discards the suggestion");

  await ask();
  element<HTMLTextAreaElement>("#suggestion-prompt").value = "Plan login and logout tests";
  element("#suggestion-start").click();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(starts, [{ message: "Plan login and logout tests", simulateFailure: false, workflow: "test-plan" }]);
  assert.equal(input.value, "Plan login and logout tests");
  window.close();
});

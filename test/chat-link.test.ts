import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

test("a permanent session link opens that run instead of the saved one", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const linked = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const { window } = new JSDOM(html, { url: `http://127.0.0.1:3000/session/${linked}` });
  const { document } = window;
  const key = "copilot-agent-flow-run-v4";
  const saved = new Map([[key, JSON.stringify({ id: "other", prompt: "Saved", simulateFailure: false })]]);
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
  const requested: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    const body = url.startsWith("/api/agents?") ? { entries: [] } :
      { status: "FAILED", workflow: "quick-research", prompt: "Linked question" };
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  await import("../src/chat.js");
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.ok(requested.includes(`/api/agents/${linked}?metadata=1`));
  assert.equal(document.querySelector<HTMLTextAreaElement>("#message")!.value, "Linked question");
  assert.equal(JSON.parse(saved.get(key)!).id, linked);
  assert.equal(window.location.pathname, `/session/${linked}`);
  assert.equal(document.querySelector<HTMLAnchorElement>("#session-link")!.href, `http://127.0.0.1:3000/session/${linked}`);
  assert.equal(document.querySelector("#live-status")!.textContent, "No active workflows");
  window.close();
});

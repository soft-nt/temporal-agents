import { defineTool } from "@microsoft/copilot-sdk";

type WikiPage = { title: string; extract?: string; fullurl?: string; missing?: boolean };
type WikiResponse = { error?: { info?: string }; query?: { search?: { title: string }[]; pages?: WikiPage[] } };

export function createWikipediaTools() {
  let queue: Promise<void> = Promise.resolve();

  function request(params: Record<string, string>): Promise<WikiResponse> {
    const operation = queue.then(async () => {
      const url = new URL("https://en.wikipedia.org/w/api.php");
      url.search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", ...params }).toString();
      const response = await fetch(url, {
        headers: { "User-Agent": process.env.WIKIMEDIA_USER_AGENT?.trim() || "LocalCopilotResearchDemoBot/1.0 (https://github.com/soft-nt)" },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`Wikipedia API returned HTTP ${response.status}`);
      const data = await response.json() as WikiResponse;
      if (data.error) throw new Error(`Wikipedia API error: ${data.error.info ?? "unknown error"}`);
      return data;
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  const search = defineTool<{ query: string }>("wikipedia_search", {
    description: "Search English Wikipedia for article titles. Search snippets alone do not verify claims.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Wikipedia search query, at most 400 characters" } },
      required: ["query"],
      additionalProperties: false,
    },
    skipPermission: true,
    idempotent: true,
    defer: "never",
    handler: async ({ query }) => {
      if (typeof query !== "string" || !query.trim() || query.length > 400) throw new Error("Invalid Wikipedia search query");
      const data = await request({ list: "search", srsearch: query.trim(), srlimit: "5", srprop: "" });
      const results = data.query?.search;
      if (!results?.length) throw new Error("No matching Wikipedia articles found");
      return JSON.stringify(results.map(({ title }) => ({ title })));
    },
  });
  const read = defineTool<{ title: string }>("wikipedia_read", {
    description: "Read the text and canonical URL of an English Wikipedia article by title.",
    parameters: {
      type: "object",
      properties: { title: { type: "string", description: "Article title returned by Wikipedia search" } },
      required: ["title"],
      additionalProperties: false,
    },
    skipPermission: true,
    idempotent: true,
    defer: "never",
    handler: async ({ title }) => {
      if (typeof title !== "string" || !title.trim() || title.length > 300 || title.includes("|")) throw new Error("Invalid Wikipedia article title");
      const data = await request({
        prop: "extracts|info", explaintext: "1", inprop: "url", redirects: "1", titles: title.trim(),
      });
      const page = data.query?.pages?.[0];
      if (!page || page.missing || !page.extract?.trim() || !page.fullurl) throw new Error("Wikipedia article has no readable text");
      const text = page.extract.slice(0, 24000);
      return JSON.stringify({ title: page.title, url: page.fullurl, text, truncated: page.extract.length > text.length });
    },
  });
  return [search, read];
}

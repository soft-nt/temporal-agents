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

  return () => {
    let sessionQueue: Promise<void> = Promise.resolve();
    let searchAttempts = 0;
    const foundTitles = new Set<string>();
    const readTitles = new Set<string>();
    const readResults = new Map<string, string>();
    function inSession<T>(operation: () => Promise<T>): Promise<T> {
      const result = sessionQueue.then(operation);
      sessionQueue = result.then(() => undefined, () => undefined);
      return result;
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
      handler: async ({ query }) => inSession(async () => {
        if (typeof query !== "string" || !query.trim() || query.length > 400) throw new Error("Invalid Wikipedia search query");
        if (foundTitles.size >= 2 || searchAttempts >= 2) {
          throw new Error("Wikipedia search limit reached. Use the articles already found and report any gaps.");
        }
        searchAttempts++;
        const data = await request({ list: "search", srsearch: query.trim(), srlimit: String(2 - foundTitles.size), srprop: "" });
        const results = data.query?.search;
        if (!results?.length) throw new Error("No matching Wikipedia articles found");
        const newResults = results.filter(({ title }) => {
          const key = title.trim().toLowerCase();
          if (foundTitles.has(key)) return false;
          foundTitles.add(key);
          return true;
        });
        if (!newResults.length) throw new Error("No new Wikipedia articles found");
        return JSON.stringify(newResults.map(({ title }) => ({ title })));
      }),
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
      handler: async ({ title }) => inSession(async () => {
        if (typeof title !== "string" || !title.trim() || title.length > 300 || title.includes("|")) throw new Error("Invalid Wikipedia article title");
        const key = title.trim().toLowerCase();
        const cached = readResults.get(key);
        if (cached) return cached;
        if (readTitles.has(key) || readTitles.size >= 2) {
          throw new Error("Wikipedia article read limit reached. Use the available articles and report any gaps.");
        }
        readTitles.add(key);
        const data = await request({
          prop: "extracts|info", explaintext: "1", inprop: "url", redirects: "1", titles: title.trim(),
        });
        const page = data.query?.pages?.[0];
        if (!page || page.missing || !page.extract?.trim() || !page.fullurl) throw new Error("Wikipedia article has no readable text");
        const text = page.extract.slice(0, 24000);
        const result = JSON.stringify({ title: page.title, url: page.fullurl, text, truncated: page.extract.length > text.length });
        readResults.set(key, result);
        return result;
      }),
    });
    return [search, read];
  };
}

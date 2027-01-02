// Adds active runs to a new agent session. Question text is left out because runs may belong to other users.
// Default output is Copilot's hook JSON; --claude prints plain text, which Claude Code adds as context.
const baseUrl = `http://127.0.0.1:${process.env.PORT ?? 3000}`;

try {
  const response = await fetch(`${baseUrl}/api/test-factory/v1/runs?status=RUNNING&limit=10`, { signal: AbortSignal.timeout(3000) });
  if (response.ok) {
    const { runs } = await response.json() as {
      runs: { id: string; workflow: string; needsReview: boolean; links: { ui: string } }[];
    };
    if (runs.length) {
      const context = ["Active Test Factory runs (use the test-factory MCP tools for details):", ...runs.map((run) =>
        `- ${run.id} (${run.workflow}, ${run.needsReview ? "needs review" : "working"}) ${run.links.ui}`)].join("\n");
      console.log(process.argv.includes("--claude") ? context : JSON.stringify({ additionalContext: context }));
    }
  }
} catch {
  // The web app is not running; the session starts without run context.
}

export {};

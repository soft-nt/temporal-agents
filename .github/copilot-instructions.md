# Copilot instructions

Use the project-local Omnigraph setup in
`.github/skills/omnigraph/SKILL.md` before querying or changing the code graph.
The Hono sample graph target is `code`. The separate `vscode` target has an
editor-core slice on branch `import/vscode` (its `main` is empty); it does not
cover the whole repository. Read the applicable schema with
`omnigraph schema show --target <target>`, then use queries from
`queries/code.gq` with the correct branch.

Read context from the graph before using the local graph for code-impact or
dependency questions. Write changes only on an approved branch; never merge or
load data directly to `main` without explicit approval.

## Local Copilot agent demo

The workspace also contains a local TypeScript web app, independent of the
Omnigraph targets. Its README has setup details. Install with `npm install` and
build with `npm run build`. Run `npm run temporal:dev` in one terminal and
`npm run dev` in another; the app is at `http://127.0.0.1:3000` and the
Temporal UI is at `http://127.0.0.1:8233`. Temporal defaults to port 7233;
`TEMPORAL_PORT` must match in both processes, and `TEMPORAL_UI_PORT` changes
the Temporal UI port. The Temporal dev server is in-memory: restarting it
deletes workflow history. The web dev server reloads the browser automatically,
but worker/workflow changes require restarting `temporal:dev`.

The HTTP API is in `src/server.ts`, browser logic in `src/chat.ts`, and page
assets in `public/`. `src/temporal/workflows.ts` owns orchestration;
`activities.ts` runs Copilot sessions, `wikipedia.ts` supplies Wikipedia
research tools, `fake-tools.ts` supplies simulated tools for older flows, and
`dev.ts` starts the Temporal server and both workers.

The research flow searches and reads English Wikipedia, drafts a cited answer,
runs quality and Wikipedia-based factual reviews in parallel, waits for human
approval or revision feedback, then produces a final answer and downloadable
PDF. The factual review is not independent verification. Wikipedia requests
are serialized; `WIKIMEDIA_USER_AGENT` overrides the default identifying
User-Agent. Older research workflows retain You.com, and older non-research
flows may use simulated tools. The worker uses local Copilot credentials;
prompts, feedback, and tool inputs are stored in Temporal history. Preserve
Temporal replay compatibility when changing workflow logic; existing workflows
use `patched` version markers. Run `npm run check` for TypeScript validation,
and test workflow behavior against an isolated Temporal server when changing
orchestration. Live Copilot requests may consume the account's usage allowance;
do not stop another user's servers.

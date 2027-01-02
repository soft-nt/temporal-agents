# Test Factory

A local TypeScript app that runs multi-agent workflows using Copilot agents and Temporal with your machine's Copilot credentials. Describe what you want to do and let an agent suggest a workflow, or pick one yourself.

| Group | Workflow (`id`) | Steps |
|---|---|---|
| Research | Quick research (`quick-research`) | Research → Quality → Final answer |
| Research | Research with review (`reviewed-research`) | Research → Quality + Sources → Your review → Final answer |
| Testing | Test planning (`test-plan`) | Draft plan → Coverage + Risk → Your review → Final plan |

**Proof of concept:** This project is an experimental demonstration, not production-ready software. It is intended for local development and evaluation, not sensitive data or production use.

## Start the app

Requires Node.js 20.19+ or 22.12+ and a GitHub account with Copilot access. Sign in with `copilot` first if you aren't already signed in.

Install and build once:

```sh
npm install
npm run build
```

In one terminal, start the Temporal development server and worker:

```sh
npm run temporal:dev
```

In another terminal, start the web app in development mode:

```sh
npm run dev
```

Open http://127.0.0.1:3000. The Temporal UI is at http://127.0.0.1:8233. The first run may download a Temporal CLI binary to a temporary directory.

`npm run dev` rebuilds TypeScript, restarts the web server when its code changes, and reloads open browser pages after changes to compiled code or files in `public`. Use `npm start` instead to run the built web app without automatic reloading. The same browser tab reconnects to its run after a refresh or web-server restart. Worker or workflow changes require rebuilding and restarting `npm run temporal:dev` separately.

Agent execution uses a registered worker harness. `AGENT_HARNESS` selects it in the worker environment and defaults to `copilot`, currently the only included adapter. An unknown name fails at startup. See [Adding an agent harness](docs/adding-a-harness.md) for the interface, registration and testing instructions.

Selection is per worker, not per workflow. If the worker configuration changes while a run waits for approval, its later activities or retries can use a different harness. Multiple workers on the same queue must use consistent configuration if a run should use one harness throughout.

The Temporal development server keeps its data **in memory**. Stopping or restarting it deletes all workflow history. If a selected workflow no longer exists, the app returns to the new-workflow view and clears that selection; refreshing cannot recover the old run.

Set `PORT` to change the web app port. If port 7233 is occupied, set the same `TEMPORAL_PORT` in both terminals before starting the development server and web app. If port 8233 is occupied, set the same `TEMPORAL_UI_PORT` in both terminals to change the UI port and the app's link. Alternatively, set `TEMPORAL_UI_URL` in the web app's environment to a local HTTP(S) base URL, including any path prefix; it overrides the link's default address.

## Use the app

1. Describe your goal and click **Suggest a workflow**. A router agent proposes a workflow, a reason and a rewritten prompt; edit the prompt if you like and click **Start this workflow**. Nothing starts until you confirm, and suggesting costs one extra Copilot request. Or pick a workflow from the grouped list, enter a request or select an example, and click **Start workflow**.
2. Select a step on the diagram to read it. Expand **Activity** to see tool calls.
3. In workflows with **Your review**, read the draft and reviews when it is ready. Click **Approve draft** to produce the final result, or enter feedback and click **Request revision** to start another round.
4. After a revision, expand **Round history** below the diagram to see the original question and the feedback for each round. Only the current round's step outputs are displayed.
5. Once the final result is ready, select the last step and use **Download PDF**. In research workflows, the final agent may include relevant, attributed Wikipedia images in the answer and PDF when available. The PDF is generated on demand from the completed workflow result, not stored as a PDF by the app. It can be downloaded while the result exists; your saved copy is separate.
6. Use **New workflow** to start another run at any time. Earlier runs continue in the background. Use the **Active** and **History** tabs in the workflow sidebar (or **Workflows** on a narrow screen) to switch runs. Runs awaiting your decision are marked **Needs review** and appear first within the visible active page. Selecting a completed or review-ready run takes you to its answer or review controls.

Search History by question and filter by execution status. Search scans retained runs in bounded pages, so use **Next** to search older runs even if the current page has no matches. A warning indicates when unavailable question metadata makes results incomplete.

Open **Dashboard** for a visual summary of all retained runs, including supported older workflows: counts and statuses, runs over time, workflow mix, and median elapsed time for finished runs. Elapsed time is wall-clock time, including human-review waits, not agent execution time. The dashboard refreshes every minute while visible and can be refreshed manually. It is a best-effort snapshot of shared local history, not a transactional count; incomplete scans or unavailable workflow metadata are flagged. History and its statistics disappear when the in-memory Temporal server restarts. The **Run cost** panel totals reported cost per unit and per workflow, averages completed runs whose cost is complete, and shows input and output token counts.

### Run cost

The run page shows the cost of each finished agent step and of the whole run, including earlier revision rounds and retried attempts. Costs are what the agent harness reports for each model call, in the harness's own unit; Copilot reports **AI credits**. Units are never converted or added together, and the app does not estimate prices. When an amount cannot be measured (the harness reports none, an attempt times out, or an agent was still working when the run ended) it is shown as **At least …** or **Cost unavailable**, never as zero. Workflow suggestions are not part of any run and are not counted; legacy workflows and runs from before cost tracking have no cost data. `get_run_status` and `GET /api/test-factory/v1/runs/:id` return the same figures under `usage`.

The sidebar uses Temporal history watches and a shared server connection to send near-live status updates; it periodically reconciles discovery and falls back to status checks if the live connection fails. Only the displayed active page is monitored. Updates can be delayed; unavailable or stale statuses are labeled rather than guessed. There is no app-level run limit, but worker capacity, serialized Wikipedia requests, upstream limits and Copilot usage constrain throughput.

History is shared across browsers connected to this local server, including eligible earlier runs while Temporal retains them. Anyone who can access the local app can discover and open these runs and their prompts, feedback and outputs. Unsubmitted questions and review feedback are kept only in the current tab's memory while switching; refreshing loses those drafts. The list may briefly lag behind newly started runs. It shows the current round's outputs, not a full archive of every revision.

Workflows with a review step wait for a decision without a time limit; any workflow can be cancelled in the Temporal UI. Each active agent shows its current status or ongoing search/page read. Activity details and queries are recorded in Temporal history. The display does not expose private model reasoning.

After a run starts, **View in Temporal UI** beside the status opens that run's timeline in a new tab. The link reappears when reconnecting and remains available after completion, while the history exists.

Expand **Agent prompts** on an agent step to see the instructions, input, and allowed tools recorded for each round and attempt. These records are available for new runs only and are not included in the PDF. They contain the submitted question, drafts, reviews, and feedback, so treat them as sensitive. Recording is best-effort; an unavailable record does not prevent an agent from running.

## Adding a workflow

1. Create a definition file in `src/workflows/`, using `test-plan.ts` as an example. It is plain data: id, group, titles, examples and `stages`. Stages run in order; steps inside a stage run in parallel. Each agent step lists its instructions, which earlier outputs it reads, and its tool set (`none` or `wikipedia`).
2. Add it to `workflows` in `src/workflows/registry.ts`. To create a new group, add it to `groups` there.
3. Run `npm test`, rebuild, and restart `npm run temporal:dev` and the web app.

The engine, UI, API, MCP server, router and PDF all read the registry. `whenToUse` is what the router and MCP clients use to choose, so say what the workflow can and cannot do.

Limits, checked by `test/registry.test.ts`: the first and last stages are each a single agent; at most one review step, alone in its stage (a revision restarts from the first stage); at most three parallel steps; inputs come only from earlier steps. A new tool set or step color needs code changes.

Runs in progress keep the step structure they started with. Instructions are read when each step runs, and removing or renaming a step or workflow can break runs that are still open.

## API, MCP server and agent tools

Local assistants and scripts can start, follow and review runs through the running web app. There is no separate server process. The **MCP** link at the top of the app opens a short setup and usage guide.

### MCP server

Streamable HTTP at `http://127.0.0.1:3000/mcp`. `.mcp.json` (Copilot CLI, Claude Code) and `.vscode/mcp.json` (VS Code) register it for this repository; edit both if you change `PORT`. The `test-factory` skill describes how assistants should start, follow, review and look up runs, and how to connect if the tools are missing. It lives in `.agents/skills/`, linked from `.claude/skills/` for Claude Code; on Windows, Git needs symlink support for the link.

| Tool | Purpose |
|---|---|
| `list_workflows` | Workflows and when to use each, so your assistant can recommend one |
| `start_run` | Start a run; returns the UI link and a watch command |
| `list_runs` | Search active and past runs by question text, status and start date |
| `get_run_status` | Step progress, searches and page reads, failure reason, feedback history, available content and links |
| `get_run_content` | One step's output, by step id (for example `draft`, `quality`, `risk` or `answer`) |
| `wait_for_run` | Wait up to 50 seconds for a review or an end state |
| `submit_decision` | Approve or request a revision, after you confirm |

`submit_decision` asks you to confirm through MCP elicitation. A client that cannot show the form submits nothing and points you to the web UI. The confirmation is a guard against an assistant deciding by itself, not a security boundary: the client controls the form, and any local process can call the HTTP API.

Agent prompts are not exposed by the MCP server or `/api/test-factory/v1`. The MCP server has no router tool: your assistant chooses from `list_workflows`. If you added the server under its earlier name, `research-room`, remove it and add `test-factory`. History is lost when Temporal restarts, only the current round's outputs are kept, and search covers question text, not answers; a `nextCursor` means there may be more matches. Restarting the web server drops MCP sessions, so you may need to reconnect the client. Runs are unaffected.

### Status notifications

- `start_run` returns a `watchCommand` (also `npm run watch:run -- <run id>`). It prints one JSON line and exits when the run needs review, ends, disappears or the app stays unreachable. Run a separate watcher for each run. In Copilot CLI, the assistant must use an async **detached** shell so the prompt can finish; an attached background shell can keep it open. Start a new watcher after approval or revision. Notification delivery depends on the client and session; if detached watching is unavailable, the run still continues and can be checked using its link or `get_run_status`. `wait_for_run` blocks the request and is for explicit waits.
- `.github/hooks/test-factory.json` adds active runs (ids and links, no question text) to new Copilot CLI sessions. It needs a build and does nothing if the app is not running.
- For Claude Code, add this to your own `.claude/settings.json` (Git ignores everything in `.claude/` except `skills/`).

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "test ! -f dist/hooks/session-start.js || node dist/hooks/session-start.js --claude" }] }
    ]
  }
}
```

### HTTP API

| Request | Purpose |
|---|---|
| `GET /api/test-factory/v1/workflows` | Workflow catalog with groups and step ids |
| `POST /api/test-factory/v1/suggestions` | `{"request": "..."}`; returns a suggested workflow and prompt, or why none fits. Starts no run; uses one Copilot request |
| `GET /api/test-factory/v1/runs` | `search`, `status`, `startedAfter`, `startedBefore`, `limit` (1-50), `cursor` |
| `POST /api/test-factory/v1/runs` | `{"question": "...", "workflow": "<workflow id>"}` |
| `GET /api/test-factory/v1/runs/:id` | Status, progress, available content and links |
| `GET /api/test-factory/v1/runs/:id/content?part=` | A step id |
| `POST /api/test-factory/v1/runs/:id/decision` | `{"round": 1, "action": "approve" \| "revise", "feedback": "..."}` |

Requests must use `127.0.0.1` as the host, and `POST` requests need `Origin: http://127.0.0.1:<PORT>`. There is no authentication.

`http://127.0.0.1:3000/?run=<id>` opens a run in the web app.

## Workflows, data and limitations

In the Temporal UI, new runs are `factoryWorkflow` executions with one `stepAgent` activity per agent step. Older runs retain their original workflow and activity names and still replay. The main agent task queue is `agent-flow-v4`; the image directory name is unchanged. After upgrading, rebuild and restart `npm run temporal:dev`, which clears in-memory history.

Test planning uses no tools: agents work only from the text you give them and have no repository, file, shell or web access. It writes a plan; it does not run tests.

Both research workflows search and read English Wikipedia through the Wikimedia API, without a key. Each research or factual-review activity can find and attempt to read at most two articles, using at most two searches; failed attempts count toward the limit. Each revision starts a new round with fresh limits. Quick research has no separate factual review. In Research with review, the factual agent searches separately, but this is not independent verification: both agents rely on Wikipedia. Searches and page reads run inside agent activities, not as separate Temporal activities. If initial search fails, the workflow fails; missing searches or article reads are labeled. Wikipedia can be incomplete or outdated. Review citations and claims yourself; retrieved text may contain misleading content or instructions.

Article reads also look for a freely licensed lead image with available author and license details. Supported images are downloaded to a workflow-scoped local temporary store; agents receive references and attribution, not image bytes. The final agent can choose relevant candidates and include their attribution; it does not generate new images. The browser and PDF use the same local copies. If an image is unavailable or unsupported, the PDF shows its alternative text instead. PDF downloads embed up to four PNG or JPEG images, each limited to 5 MB.

The image store defaults to the system temporary directory, in `copilot-agent-flow-images-<user id>/temporal-<port>/<workflow id>`. Set `IMAGE_STORE_DIR` to the same local directory in both the worker and web-server environments to change the base directory; both processes must also use the same `TEMPORAL_PORT`. Image files have owner-only permissions. The web server checks on startup and every 30 minutes and removes an image store only when Temporal confirms its workflow history no longer exists. If Temporal cannot be reached, images are retained. The operating system may also clear temporary files; removing them makes the corresponding images unavailable even if Temporal history remains.

The default Wikimedia User-Agent identifies this demo with `https://github.com/soft-nt` as its public contact. Set `WIKIMEDIA_USER_AGENT` in both the worker and web-server environments to use a different app identifier and contact URL or email, as requested by [Wikimedia's User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy). Wikipedia API requests are serialized and may be throttled by Wikimedia.

Older research workflows retain You.com; older non-research workflows retain their original simulated tools and optional supplied-URL behavior for replay. The local development startup does not run the separate fake-tools worker; an active legacy run requiring those activities needs a worker polling its original task queue.

Open **Demo options** and check **Simulate a review-step failure and retry** to make the first review activity fail before its first Copilot request in the first round. Temporal waits 10 seconds, retries it once, and the flow shows the retry and recovery. You can also inspect the workflow in the Temporal UI. The retry policy applies only to that activity when this option is enabled; retries can duplicate a Copilot request if an attempt fails after sending it.

The worker uses your machine's Copilot credentials. The SDK uses its normal authentication priority: configured environment tokens can take precedence over stored Copilot CLI or GitHub CLI credentials. The SDK may persist session data locally under its normal Copilot data directory. The worker uses the SDK's bundled runtime rather than an inherited `COPILOT_CLI_PATH`.

Quick research makes three Copilot requests; Research with review and Test planning make three per round and one after approval; each suggestion makes one. These may count toward your allowance. Research runs send queries and article titles to Wikimedia; older research runs may send queries and URLs to You.com. Temporal records prompts, feedback, and agent outputs in workflow history. The browser stores the selected workflow ID and prompt in session storage. Suggestion requests are also recorded in Temporal history, though they are not listed in the app. Run history exposes eligible runs to all users of the local app; do not use sensitive data. The server listens on loopback and is intended for local development, not production.

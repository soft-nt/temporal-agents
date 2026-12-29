# Copilot Agent Flow

A local TypeScript app that researches a topic using Copilot agents, parallel reviews, and a human decision with Temporal and your machine's Copilot credentials.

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

In another terminal, start the web app:

```sh
npm start
```

Open http://127.0.0.1:3000. The Temporal UI is at http://127.0.0.1:8233. The first run may download a Temporal CLI binary to a temporary directory.

For development, use `npm run dev` instead of `npm start`. It rebuilds TypeScript, restarts the web server when its code changes, and reloads open browser pages after changes to compiled code or files in `public`. The same browser tab reconnects to its run after a refresh or web-server restart. Worker or workflow changes require rebuilding and restarting `npm run temporal:dev` separately.

The Temporal development server keeps its data **in memory**. Stopping or restarting it deletes all workflow history. If the app says a workflow was not found after a restart, click **New research** and start a new run; refreshing cannot recover the old run.

Set `PORT` to change the web app port. If port 7233 is occupied, set the same `TEMPORAL_PORT` in both terminals before starting the development server and web app. If port 8233 is occupied, set the same `TEMPORAL_UI_PORT` in both terminals to change the UI port and the app's link. Alternatively, set `TEMPORAL_UI_URL` in the web app's environment to a local HTTP(S) base URL, including any path prefix; it overrides the link's default address.

## Use the app

1. Enter a question, or select an example, and click **Start research**. Research searches Wikipedia and creates a cited draft.
2. Select **Research**, **Quality**, or **Sources** on the diagram to read each step. Quality and Sources review the draft in parallel. Expand **Activity** to see a step's tool calls.
3. When **Your review** is ready, read the draft and reviews. Click **Approve draft** to produce the final answer, or enter feedback and click **Request revision** to start another round.
4. After a revision, expand **Round history** below the diagram to see the original question and the feedback for each round. Only the current round's step outputs are displayed.
5. Once approved, select **Final answer** and use **Download PDF**. The download remains available while the Temporal history exists. Use **New research** to start over.

The workflow waits for a decision without a time limit; it can also be cancelled in the Temporal UI. Each active agent shows its current status or ongoing search/page read. Activity details and queries are recorded in Temporal history. The display does not expose private model reasoning.

After a run starts, **View in Temporal UI** beside the status opens that run's timeline in a new tab. The link reappears when reconnecting and remains available after completion, while the history exists.

Expand **Agent prompts** on an agent step to see the instructions, input, and allowed tools recorded for each round and attempt. These records are available for new runs only and are not included in the PDF. They contain the submitted question, drafts, reviews, and feedback, so treat them as sensitive. Recording is best-effort; an unavailable record does not prevent an agent from running.

## Research and limitations

In the Temporal UI, new runs show the activities as `draftAgent`, `qualityAgent`, `factualAgent`, and `finalAgent`. Older runs retain their original `runAgent` activity names.

New research runs search and read English Wikipedia through the Wikimedia API, without a key. Each research or factual-review activity can find and attempt to read at most two articles, using at most two searches; failed attempts count toward the limit. Each revision starts a new round with fresh limits. The factual agent searches separately, but this is not independent verification: both agents rely on Wikipedia. Searches and page reads run inside agent activities, not as separate Temporal activities. If initial search fails, the workflow fails; missing searches or article reads are labeled. Wikipedia can be incomplete or outdated. Review citations and claims yourself; retrieved text may contain misleading content or instructions.

The default Wikimedia User-Agent identifies this demo with `https://github.com/soft-nt` as its public contact. Set `WIKIMEDIA_USER_AGENT` in the worker environment to use a different app identifier and contact URL or email, as requested by [Wikimedia's User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy). Requests are serialized and may be throttled by Wikimedia.

Older research workflows retain You.com; older non-research workflows retain their original simulated tools and optional supplied-URL behavior. The simulated tools run as separate Temporal activities on a local worker.

Open **Demo options** and check **Simulate a quality-review failure and retry** to make the quality activity fail before its first Copilot request in the first round. Temporal waits 10 seconds, retries it once, and the flow shows the retry and recovery. You can also inspect the workflow in the Temporal UI. The retry policy applies only to that quality activity when this option is enabled; retries can duplicate a Copilot request if an attempt fails after sending it.

The worker uses your machine's Copilot credentials. The SDK uses its normal authentication priority: configured environment tokens can take precedence over stored Copilot CLI or GitHub CLI credentials. The SDK may persist session data locally under its normal Copilot data directory. The worker uses the SDK's bundled runtime rather than an inherited `COPILOT_CLI_PATH`.

Each round makes three Copilot requests and approval makes one more; these may count toward your allowance. New runs send queries and article titles to Wikimedia; older research runs may send queries and URLs to You.com. Temporal records prompts, feedback, and agent outputs in workflow history. The browser stores the active workflow ID and prompt in session storage; the unguessable ID grants access to the run. Do not use sensitive data or share the ID. The server listens on loopback and is intended for local development, not production.

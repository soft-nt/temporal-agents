# Copilot Agent Flow

A local TypeScript app that researches a topic using Copilot agents, parallel reviews, and a human decision with Temporal and your machine's Copilot credentials.

## Run

Requires Node.js 20.19+ or 22.12+ and a GitHub account with Copilot access. Sign in with `copilot` first if you aren't already signed in.

```sh
npm install
npm run build
npm start
```

Open http://127.0.0.1:3000. Set `PORT` to change the port. The SDK uses its normal authentication priority: configured environment tokens can take precedence over stored Copilot CLI or GitHub CLI credentials.

The SDK may persist session data locally under its normal Copilot data directory. The server is intended for local use only and listens on loopback. The worker uses the SDK's bundled runtime rather than an inherited `COPILOT_CLI_PATH`.

For development, use `npm run dev` instead of `npm start`. It rebuilds TypeScript, restarts the web server when its code changes, and reloads open browser pages after changes to compiled code or files in `public`. The same browser tab reconnects to its run after a refresh or web-server restart. If the Temporal worker or workflow code changes, restart `npm run temporal:dev` separately to load those changes; doing so clears its in-memory workflow history.

## Test the agent flow with Temporal

After building, start the Temporal development server and worker in a separate terminal:

```sh
npm run temporal:dev
```

The first run downloads a Temporal CLI binary to a temporary directory. The development server uses port 7233 and an in-memory database; stopping it deletes workflow history. Its UI is at http://127.0.0.1:8233. Start the web app with `npm start`, enter a topic or question, and click **Start research**. The research agent searches Wikipedia and drafts a cited summary; quality and Wikipedia-based source reviews then run in parallel. Once both reviews finish, approve to run the final agent, or enter feedback and request a revision. A revision repeats the research and reviews. The workflow waits for a decision without a time limit; it can also be cancelled in the Temporal UI.

Once the workflow completes, use **Download PDF** beside the final answer. The PDF is generated on demand from the workflow result and is available while its Temporal history exists.

The page draws the run as a line that splits for the two reviews, meets at your decision, and loops back for each revision. Each active agent shows its current status or ongoing search/page read. Select a step on the line to read its output below, and expand **Activity history** to see recorded tool calls. Activity details and queries are recorded in Temporal history. The display does not expose private model reasoning.

In the Temporal UI, new runs show the activities as `draftAgent`, `qualityAgent`, `factualAgent`, and `finalAgent`. Older runs retain their original `runAgent` activity names.

New research runs search and read English Wikipedia through the Wikimedia API, without a key. The factual agent searches separately, but this is not independent verification: both agents rely on Wikipedia. Searches and page reads run inside agent activities, not as separate Temporal activities. If initial search fails, the workflow fails; missing searches or article reads are labeled. Wikipedia can be incomplete or outdated. Review citations and claims yourself; retrieved text may contain misleading content or instructions.

The default Wikimedia User-Agent identifies this demo with `https://github.com/soft-nt` as its public contact. Set `WIKIMEDIA_USER_AGENT` in the worker environment to use a different app identifier and contact URL or email, as requested by [Wikimedia's User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy). Requests are serialized and may be throttled by Wikimedia.

Older research workflows retain You.com; older non-research workflows retain their original simulated tools and optional supplied-URL behavior. The simulated tools run as separate Temporal activities on a local worker.

If port 7233 is occupied, set the same `TEMPORAL_PORT` in both terminals before starting the development server and web app. Set `TEMPORAL_UI_PORT` when starting the development server if port 8233 is occupied.

Open **Demo options** and check **Simulate a quality-review failure and retry** to make the quality activity fail before its first Copilot request in the first round. Temporal waits 10 seconds, retries it once, and the flow shows the retry and recovery. You can also inspect the workflow in the Temporal UI. The retry policy applies only to that quality activity when this option is enabled; retries can duplicate a Copilot request if an attempt fails after sending it.

The worker uses your machine's Copilot credentials. Each round makes three Copilot requests and approval makes one more; these may count toward your allowance. New runs send queries and article titles to Wikimedia; older research runs may send queries and URLs to You.com. Temporal records prompts, feedback, and agent outputs in workflow history. The browser stores the active workflow ID and prompt in session storage; the unguessable ID grants access to the run. Do not use sensitive data or share the ID. This is a local development setup, not a production deployment.

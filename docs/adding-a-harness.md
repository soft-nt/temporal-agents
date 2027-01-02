# Adding an agent harness

The worker uses an `AgentHarness` to execute each agent activity. Temporal owns orchestration, human decisions, retries and history; the harness runs one isolated agent session and returns text. Copilot is the only shipped harness. Other backends require a new adapter and any corresponding dependency and credentials.

## Implement and register

1. Implement `AgentHarness` in `src/temporal/harness.ts`. See `src/temporal/copilot-harness.ts` for the working adapter. Keep backend-specific SDK types and authentication inside the adapter.
2. Add a factory to `src/temporal/harness-registry.ts`, for example `example: () => new ExampleHarness()`. Import the implementation there and add its dependencies using the package manager. Do not load arbitrary code from the configuration value.
3. Configure the worker with `AGENT_HARNESS=example` and the adapter's own credential settings, build with `npm run build`, then restart `npm run temporal:dev`. The web server does not select the harness. `AGENT_HARNESS` defaults to `copilot`; unknown names fail at startup. Configure all workers on the task queue consistently if a run must use the same harness throughout.

Run `npm run dev` in a separate terminal for the web app. See the [startup instructions](../README.md#start-the-app) for setup and Temporal's in-memory history limitation.

An illustrative skeleton (not a shipped implementation):

```ts
import type { AgentHarness, HarnessCapability, HarnessRequest } from "./harness.js";

export class ExampleHarness implements AgentHarness {
  readonly capabilities: readonly HarnessCapability[] = [];

  async start(): Promise<void> {
    // Initialize the backend and authenticate using its supported mechanism.
  }

  async stop(): Promise<void> {
    // Release worker-wide resources, including after a partial startup failure.
  }

  async execute(request: HarnessRequest): Promise<string | undefined> {
    // Create an isolated session, configure only the allowed tools and instructions,
    // forward tool events, wait at most request.timeoutMs, and clean up in finally.
    throw new Error("Implement ExampleHarness.execute");
  }
}
```

`start` and `stop` run once per worker lifetime; `stop` must tolerate failed or partial initialization. `execute` can be called concurrently for parallel activities. Each call needs its own session and cleanup even when execution fails or times out. Respect `timeoutMs`; return the answer text or `undefined` if none was returned, and propagate backend errors. Model choice, credentials, data retention and usage costs are adapter-specific and must be documented. Do not log secrets or add them to workflow inputs.

## Tools and events

`request.instructions` is the system instruction; `request.prompt` contains the user input and prior results. `request.tools` contains host-provided tools with names, JSON schemas and async handlers. Adapt them to the SDK, pass parsed arguments and the backend's stable, nonempty tool-call ID to each handler, and pass their return values or failures back to the backend. Fake tool call IDs are used for Temporal update deduplication, so the same invocation must retain its ID.

`request.availableTools` is the complete allowlist, not a suggestion. The entries use `custom:`, `builtin:`, or `mcp:` prefixes. Do not expose other built-in tools, filesystem, shell, network or permissions implicitly. Explicitly configured host tools may run without interactive permission prompts; no other operation should be auto-approved. Follow the existing Copilot adapter's restrictions and fail closed if the backend cannot enforce them.

For each tool invocation, emit `tool-start` with its call ID, exact tool name and parsed arguments, then `tool-complete` with the same ID and an accurate success flag. Events must be emitted before `execute` resolves; unique IDs are required within a session. The activities use these events to show progress and determine whether search and article reads succeeded. Merely returning text without reporting successful research causes the research draft to fail. The activity sends prompt and progress records to Temporal and handles Wikipedia limits and image candidates; do not duplicate that logic in the adapter.

Emit one `usage` event per model call, before `execute` resolves or rejects, with that call's `inputTokens`, `outputTokens` and `cost: { amount, unit }`. The amount is what this call cost, not a running session total. Pick a stable, human-readable unit (`AI credits`, `USD`); different units are reported side by side and never converted. Omit any value the backend does not report, and omit `cost` rather than sending zero, so the run is shown as incomplete. An adapter that emits no usage events is reported as unmeasured. Activities total the events across retries and the workflow records them for the run page, API and dashboard; adapters need no other cost logic.

The `legacy` field requests special older-flow functionality. List only fully supported capabilities in `capabilities`:

- `youcom`: expose only the specified You.com search and extract tools, with restricted permission handling and matching `web-you-search` / `web-you-extract` event names.
- `restricted-url-fetch`: permit `web_fetch` only for the supplied normalized URLs, deny redirects, sandbox bypass and all other permission requests, and enforce the URL allowlist before invocation.

The activity checks capability declarations before calling the adapter. An unsupported legacy request fails explicitly; never mark a capability supported if the backend cannot enforce its constraints. `legacy: { kind: "none" }` needs no legacy capability.

## Workflow compatibility and testing

Harness choice is worker-wide and is **not recorded or pinned per workflow**. A worker restart, configuration change or another worker on the same task queue can cause an existing workflow's next activity or retry to use a different harness. Prompt contents, feedback and outputs remain in Temporal history. Keep existing activity names, inputs and results compatible, and do not read environment variables from workflow code. If workflow commands change, use Temporal patch markers and test replay of existing histories.

Add focused mocked-backend tests modeled on `test/harness.test.ts`, including allowlists, permission rejection, tool call IDs and events, errors, cleanup and unsupported capabilities. Run:

```sh
npm run check
npm test
npm run build
npm run test:workflow
```

The workflow test launches its own in-memory Temporal server on an available port and uses a fake harness; its first run may download the Temporal CLI. It exercises revision and approval, retry, research progress, legacy tools and replay of a newly generated history without calling Copilot or Wikipedia. Replay representative older histories separately when available. Live backend smoke tests may consume account usage and send prompts to the backend; obtain appropriate credentials and account for its data handling.

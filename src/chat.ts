import type { FlowState, HumanDecision } from "./temporal/types.js";

declare const marked: { parse(text: string, options: { breaks: boolean }): string };
declare const DOMPurify: { sanitize(html: string, options: object): DocumentFragment };

const form = document.querySelector<HTMLFormElement>("#workflow-form")!;
const input = document.querySelector<HTMLTextAreaElement>("#message")!;
const useExample = document.querySelector<HTMLButtonElement>("#use-example")!;
document.querySelector<HTMLElement>("#example-prompt")!.textContent = input.defaultValue;
const send = document.querySelector<HTMLButtonElement>("#send")!;
const reset = document.querySelector<HTMLButtonElement>("#reset")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const roundLabel = document.querySelector<HTMLElement>("#round")!;
const downloadPdf = document.querySelector<HTMLAnchorElement>("#download-pdf")!;
const simulateFailure = document.querySelector<HTMLInputElement>("#simulate-failure")!;
const humanControls = document.querySelector<HTMLElement>("#human-controls")!;
const feedback = document.querySelector<HTMLTextAreaElement>("#feedback")!;
const approve = document.querySelector<HTMLButtonElement>("#approve")!;
const revise = document.querySelector<HTMLButtonElement>("#revise")!;
const steps = Array.from(document.querySelectorAll<HTMLElement>(".step"));
const storageKey = "copilot-agent-flow-run-v4";
type SavedRun = { id: string; prompt: string; simulateFailure: boolean };
let workflowId: string | undefined;
let latest: FlowState | undefined;
let submittedRound: number | undefined;
let decisionBusy = false;
const renderedOutputs = new WeakMap<HTMLElement, string>();

function renderOutput(element: HTMLElement, text: string) {
  if (renderedOutputs.get(element) === text) return;
  const fragment = DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li",
      "h1", "h2", "h3", "h4", "h5", "h6", "a", "hr", "table", "thead", "tbody", "tr", "th", "td"],
    ALLOWED_ATTR: ["href", "title"],
    ALLOW_DATA_ATTR: false,
  });
  fragment.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((link) => {
    try {
      const url = new URL(link.getAttribute("href")!);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Unsupported link");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } catch {
      link.removeAttribute("href");
    }
  });
  element.replaceChildren(fragment);
  renderedOutputs.set(element, text);
}

function saveRun(run?: SavedRun) {
  try {
    if (run) sessionStorage.setItem(storageKey, JSON.stringify(run));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current run still works if browser storage is unavailable.
  }
}

function readRun(): SavedRun | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as SavedRun | null;
    return saved && typeof saved.id === "string" && typeof saved.prompt === "string" &&
      typeof saved.simulateFailure === "boolean" ? saved : undefined;
  } catch {
    return undefined;
  }
}

function setBusy(busy: boolean) {
  send.disabled = reset.disabled = useExample.disabled = input.disabled = simulateFailure.disabled = busy;
}

function updateHumanControls() {
  const waiting = latest?.steps[3]?.status === "waiting";
  humanControls.hidden = !waiting;
  const disabled = !waiting || decisionBusy || submittedRound === latest?.round;
  approve.disabled = revise.disabled = feedback.disabled = disabled;
}

function describeTool(tool: NonNullable<FlowState["steps"][number]["tools"]>[number]) {
  const label = tool.name === "web-you-search" || tool.name === "wikipedia_search" ? "Search" :
    tool.name === "web-you-extract" || tool.name === "wikipedia_read" ? "Read page" : tool.name;
  return `${label}${tool.detail ? `: ${tool.detail}` : ""} · ${tool.status}`;
}

function updateFlow(state: FlowState) {
  const labels = { pending: "Waiting", running: "Running", waiting: "Your decision", completed: "Completed", failed: "Failed" };
  roundLabel.textContent = `Round ${state.round}`;
  state.steps.forEach((step, index) => {
    const element = steps[index];
    if (!element) return;
    element.dataset.state = step.status;
    const label = element.querySelector<HTMLElement>(".step-status")!;
    const text = step.retrying ? "Retrying" : labels[step.status];
    if (label.textContent !== text) label.textContent = text;
    element.dataset.retrying = String(!!step.retrying);
    const note = element.querySelector<HTMLElement>(".retry-note");
    if (note) {
      const retried = (step.attempt ?? 1) > 1;
      note.textContent = step.retrying ? `Attempt ${step.attempt}: recovering from a failed attempt.` :
        retried ? `Recovered on attempt ${step.attempt}.` : "";
      note.hidden = !retried;
    }
    const toolEvents = element.querySelector<HTMLElement>(".tool-events");
    const activityDetails = element.querySelector<HTMLElement>(".activity-details");
    if (activityDetails) {
      activityDetails.hidden = step.status === "pending";
      const activityStatus = element.querySelector<HTMLElement>(".activity-status")!;
      activityStatus.hidden = step.status === "pending";
      const working = [
        "Working on the research draft.",
        "Reviewing the draft for clarity and completeness.",
        "Checking claims against available sources.",
        "",
        "Preparing the final answer from the draft and reviews.",
      ];
      const activeTools = (step.tools ?? []).filter((tool) => tool.status === "running");
      const activeTool = activeTools.at(-1);
      activityStatus.textContent = step.retrying ? "Waiting to retry after an error." :
        step.status === "running" ? (activeTool
          ? `Current: ${describeTool(activeTool)}${activeTools.length > 1 ? ` (+${activeTools.length - 1} more)` : ""}`
          : `Current: ${working[index]}`) :
        step.status === "completed" ? "Agent finished." : "Agent failed.";
      activityDetails.querySelector<HTMLElement>(".activity-empty")!.hidden = !!step.tools?.length;
    }
    if (toolEvents) {
      const signature = JSON.stringify(step.tools ?? []);
      if (toolEvents.dataset.signature !== signature) {
        const items = (step.tools ?? []).map((tool) => {
          const item = document.createElement("li");
          item.textContent = describeTool(tool);
          return item;
        });
        toolEvents.replaceChildren(...items);
        toolEvents.dataset.signature = signature;
      }
      toolEvents.hidden = !step.tools?.length;
    }
    const output = element.querySelector<HTMLElement>(".step-output")!;
    renderOutput(output, step.output ?? "");
    element.querySelector<HTMLElement>(".result-details")!.hidden = !step.output;
  });
  latest = state;
  if (state.steps[3]?.status !== "waiting" || submittedRound !== state.round) submittedRound = undefined;
  updateHumanControls();
}

function resetFlow() {
  latest = undefined;
  submittedRound = undefined;
  feedback.value = "";
  updateFlow({ round: 1, steps: Array.from({ length: 5 }, () => ({ status: "pending" })) });
}

async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Request failed.");
  return data;
}

async function monitor(id: string) {
  while (true) {
    const progress = await fetch(`/api/agents/${encodeURIComponent(id)}`);
    const data = await responseData<{ status: string; flow?: FlowState }>(progress);
    if (data.flow) updateFlow(data.flow);
    if (data.status === "COMPLETED") {
      if (data.flow?.steps[4]?.output) {
        downloadPdf.href = `/api/agents/${encodeURIComponent(id)}/pdf`;
        downloadPdf.hidden = false;
      }
      status.textContent = "Workflow completed.";
      return;
    }
    if (data.status !== "RUNNING") {
      if (latest) updateFlow({ ...latest, steps: latest.steps.map((step) =>
        step.status === "running" || step.status === "waiting" ? { ...step, status: "failed" } : step) });
      throw new Error(`Workflow ${data.status.toLowerCase()}. Check the worker logs.`);
    }
    status.textContent = latest?.steps[3]?.status === "waiting"
      ? submittedRound === latest.round ? "Decision accepted. Continuing..." : "Waiting for your decision."
      : data.flow ? "Agents are running..." : "Waiting for the worker...";
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function track(id: string) {
  setBusy(true);
  try {
    await monitor(id);
  } catch (error) {
    status.textContent = `${error instanceof Error ? error.message : "Request failed."} Refresh to reconnect if the workflow is still running.`;
  } finally {
    setBusy(false);
    input.focus();
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;
  setBusy(true);
  resetFlow();
  workflowId = undefined;
  saveRun();
  downloadPdf.hidden = true;
  status.textContent = "Starting workflow...";
  try {
    const response = await fetch("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: prompt, simulateFailure: simulateFailure.checked, research: true }),
    });
    const started = await responseData<{ workflowId: string }>(response);
    workflowId = started.workflowId;
    saveRun({ id: workflowId, prompt, simulateFailure: simulateFailure.checked });
    await track(workflowId);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Could not start workflow.";
    setBusy(false);
  }
});

async function submitDecision(action: HumanDecision["action"]) {
  if (!workflowId || latest?.steps[3]?.status !== "waiting" || decisionBusy || submittedRound === latest.round) return;
  const text = feedback.value.trim();
  if (action === "revise" && !text) {
    status.textContent = "Enter feedback before requesting a revision.";
    feedback.focus();
    return;
  }
  const round = latest.round;
  decisionBusy = true;
  updateHumanControls();
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(workflowId)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, action, ...(action === "revise" ? { feedback: text } : {}) }),
    });
    await responseData<{ accepted: boolean }>(response);
    submittedRound = round;
    feedback.value = "";
    status.textContent = "Decision accepted. Continuing...";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Could not submit decision.";
  } finally {
    decisionBusy = false;
    updateHumanControls();
  }
}

approve.addEventListener("click", () => void submitDecision("approve"));
revise.addEventListener("click", () => void submitDecision("revise"));

useExample.addEventListener("click", () => {
  input.value = input.defaultValue;
  input.focus();
});

reset.addEventListener("click", () => {
  workflowId = undefined;
  saveRun();
  downloadPdf.hidden = true;
  input.value = input.defaultValue;
  simulateFailure.checked = false;
  resetFlow();
  status.textContent = "";
  input.focus();
});

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});

const saved = readRun();
if (saved) {
  workflowId = saved.id;
  input.value = saved.prompt;
  simulateFailure.checked = saved.simulateFailure;
  status.textContent = "Reconnecting to workflow...";
  void track(saved.id);
}

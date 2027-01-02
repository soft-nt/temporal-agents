import { createFlowMap } from "./flow-map.js";
import { renderOutput, setContent, setText } from "./browser-dom.js";
import type { FlowState, HumanDecision, WorkflowType } from "./temporal/types.js";

const form = document.querySelector<HTMLFormElement>("#workflow-form")!;
const input = document.querySelector<HTMLTextAreaElement>("#message")!;
const workflowTypes = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="workflow-type"]'));
const runWorkflowType = document.querySelector<HTMLElement>("#run-workflow-type")!;
const getWorkflowType = (): WorkflowType => workflowTypes.find((option) => option.checked)?.value === "research" ? "research" : "simple";
function setWorkflowType(type: WorkflowType) {
  workflowTypes.forEach((option) => { option.checked = option.value === type; });
  runWorkflowType.textContent = type === "simple" ? "Simple · Automatic" : "Research with review";
}
const useExample = document.querySelector<HTMLButtonElement>("#use-example")!;
document.querySelector<HTMLElement>("#example-prompt")!.textContent = input.defaultValue;
const exampleChips = Array.from(document.querySelectorAll<HTMLButtonElement>(".example-chip"));
const characterCount = document.querySelector<HTMLElement>("#character-count")!;
const editQuestion = document.querySelector<HTMLButtonElement>("#edit-question")!;
const flowHeading = document.querySelector<HTMLElement>("#flow-heading")!;
const send = document.querySelector<HTMLButtonElement>("#send")!;
const reset = document.querySelector<HTMLButtonElement>("#reset")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const sessionLink = document.querySelector<HTMLAnchorElement>("#session-link")!;
const temporalLink = document.querySelector<HTMLAnchorElement>("#temporal-link")!;
const roundLabel = document.querySelector<HTMLElement>("#round")!;
const loopNote = document.querySelector<HTMLElement>("#loop-note")!;
const roundHistory = document.querySelector<HTMLDetailsElement>("#round-history")!;
const roundHistoryCount = document.querySelector<HTMLElement>("#round-history-count")!;
const roundHistoryList = document.querySelector<HTMLOListElement>("#round-history-list")!;
const downloadPdf = document.querySelector<HTMLAnchorElement>("#download-pdf")!;
const simulateFailure = document.querySelector<HTMLInputElement>("#simulate-failure")!;
const humanControls = document.querySelector<HTMLElement>("#human-controls")!;
const feedback = document.querySelector<HTMLTextAreaElement>("#feedback")!;
const approve = document.querySelector<HTMLButtonElement>("#approve")!;
const revise = document.querySelector<HTMLButtonElement>("#revise")!;
const decisionMessage = document.querySelector<HTMLElement>("#decision-message")!;
const stops = Array.from(document.querySelectorAll<HTMLButtonElement>(".stop"));
const sidebar = document.querySelector<HTMLElement>("#workflow-sidebar")!;
const sidebarOpen = document.querySelector<HTMLButtonElement>("#sidebar-open")!;
const sidebarClose = document.querySelector<HTMLButtonElement>("#sidebar-close")!;
const sidebarBackdrop = document.querySelector<HTMLButtonElement>("#sidebar-backdrop")!;
const workspace = document.querySelector<HTMLElement>(".workspace")!;
const workspaceContent = document.querySelector<HTMLElement>(".workspace-content")!;
const sidebarCollapse = document.querySelector<HTMLButtonElement>("#sidebar-collapse")!;
const sidebarExpand = document.querySelector<HTMLButtonElement>("#sidebar-expand")!;
const activeList = document.querySelector<HTMLOListElement>("#active-list")!;
const historyList = document.querySelector<HTMLOListElement>("#history-list")!;
const activeMessage = document.querySelector<HTMLElement>("#active-message")!;
const historyMessage = document.querySelector<HTMLElement>("#history-message")!;
const historyRefresh = document.querySelector<HTMLButtonElement>("#history-refresh")!;
const activePrev = document.querySelector<HTMLButtonElement>("#active-prev")!;
const activeNext = document.querySelector<HTMLButtonElement>("#active-next")!;
const historyPrev = document.querySelector<HTMLButtonElement>("#history-prev")!;
const historyMore = document.querySelector<HTMLButtonElement>("#history-more")!;
const liveStatus = document.querySelector<HTMLElement>("#live-status")!;
const activeTab = document.querySelector<HTMLButtonElement>("#active-tab")!;
const historyTab = document.querySelector<HTMLButtonElement>("#history-tab")!;
const activePanel = document.querySelector<HTMLElement>("#active-panel")!;
const historyPanel = document.querySelector<HTMLElement>("#history-panel")!;
const historySearch = document.querySelector<HTMLInputElement>("#history-search")!;
const historyFilter = document.querySelector<HTMLSelectElement>("#history-filter")!;
const stopNotes = stops.map((stop) => stop.querySelector<HTMLElement>(".stop-note")!.textContent!);
const chapters = Array.from(document.querySelectorAll<HTMLElement>(".chapter"));
const flowMap = createFlowMap(
  document.querySelector<HTMLElement>("#map")!,
  stops.map((stop) => stop.querySelector<HTMLElement>(".disc")!),
  document.querySelector<HTMLElement>("#loop-label")!,
);
const idleStatus = status.textContent!;
const storageKey = "copilot-agent-flow-run-v4";
type Step = FlowState["steps"][number];
type Tool = NonNullable<Step["tools"]>[number];
type SavedRun = { id: string; prompt: string; simulateFailure: boolean; type?: WorkflowType };
let workflowId: string | undefined;
let latest: FlowState | undefined;
let submittedRound: number | undefined;
let decisionBusy = false;
let followed: string | undefined;
let selection = 0;
type HistoryEntry = { id: string; type?: string; prompt?: string; simulateFailure?: boolean; status: string; startedAt?: string };
type LiveSummary = { id: string; status: string; attention: "review" | "working" | "unknown"; stale: boolean };
type Page = { entries: HistoryEntry[]; cursor?: string; next?: string; previous: (string | undefined)[]; generation: number };
const pages: Record<"active" | "history", Page> = {
  active: { entries: [], previous: [], generation: 0 },
  history: { entries: [], previous: [], generation: 0 },
};
const summaries = new Map<string, LiveSummary>();
const feedbackDrafts = new Map<string, string>();
let composeDraft = { text: input.value, simulateFailure: simulateFailure.checked, type: "simple" as WorkflowType };
let liveSource: EventSource | undefined;
let watchedIds = "";
let fallbackGeneration = 0;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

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

function setStatus(text: string, tone: "info" | "error" = "info") {
  status.dataset.tone = tone;
  setText(status, text);
}

function setSessionUrl(id: string, replace = false) {
  const publicId = id.replace(/^copilot-v4-/, "");
  const path = `/session/${encodeURIComponent(publicId)}`;
  if (window.location.pathname !== path || window.location.search || window.location.hash) {
    if (replace) window.history.replaceState(null, "", path);
    else window.history.pushState(null, "", path);
  }
  sessionLink.href = path;
  sessionLink.hidden = false;
}

function clearSessionUrl() {
  window.history.replaceState(null, "", "/");
  sessionLink.removeAttribute("href");
  sessionLink.hidden = true;
}

function fitInput() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}

function setMode(mode: "compose" | "run") {
  form.dataset.mode = mode;
  input.readOnly = mode === "run";
  workflowTypes.forEach((option) => { option.disabled = mode === "run"; });
  runWorkflowType.hidden = mode !== "run";
  fitInput();
}

function setBusy(busy: boolean) {
  editQuestion.hidden = busy;
  send.disabled = useExample.disabled = input.disabled = simulateFailure.disabled = busy;
  workflowTypes.forEach((option) => { option.disabled = busy || form.dataset.mode === "run"; });
  exampleChips.forEach((chip) => { chip.disabled = busy; });
}

function updateCharacterCount() {
  characterCount.textContent = `${input.value.length.toLocaleString()} / 12,000`;
  fitInput();
}

function updateHumanControls() {
  const waiting = latest?.steps[3]?.status === "waiting";
  humanControls.hidden = !waiting;
  if (!waiting) decisionMessage.textContent = "";
  const disabled = !waiting || decisionBusy || submittedRound === latest?.round;
  approve.disabled = revise.disabled = feedback.disabled = disabled;
}

function describeTool(tool: Tool): (string | Node)[] {
  const search = tool.name === "web-you-search" || tool.name === "wikipedia_search";
  const read = tool.name === "web-you-extract" || tool.name === "wikipedia_read";
  const verb = search ? { running: "Searching for", completed: "Searched for", failed: "Search failed:" }[tool.status] :
    read ? { running: "Reading", completed: "Read", failed: "Could not read" }[tool.status] :
    `${{ running: "Using", completed: "Used", failed: "Failed:" }[tool.status]} ${tool.name}`;
  if (!tool.detail) return [search ? `${verb} sources` : read ? `${verb} a page` : verb];
  const detail = document.createElement("cite");
  detail.textContent = tool.detail;
  return [`${verb} `, detail];
}

function updatePrompts(chapter: HTMLElement, state: FlowState, index: number) {
  const details = chapter.querySelector<HTMLDetailsElement>(".prompt-details");
  if (!details) return;
  const prompts = (state.prompts ?? []).filter((prompt) => prompt.step === index);
  details.hidden = prompts.length === 0 && state.steps[index].status === "pending";
  const container = details.querySelector<HTMLElement>(".prompt-records")!;
  const signature = JSON.stringify(prompts);
  if (container.dataset.signature === signature) return;
  container.dataset.signature = signature;
  if (!prompts.length) {
    container.textContent = "No prompt was recorded for this step.";
    return;
  }
  container.replaceChildren(...prompts.map((prompt) => {
    const record = document.createElement("section");
    record.className = "prompt-record";
    const heading = document.createElement("h4");
    heading.textContent = `Round ${prompt.round}, attempt ${prompt.attempt}`;
    record.append(heading);
    for (const [label, value] of [
      ["Instructions", prompt.instructions],
      ["Input", prompt.input],
      ["Available tools", prompt.tools.length ? prompt.tools.join("\n") : "None"],
    ]) {
      const title = document.createElement("h5");
      title.textContent = label;
      const text = document.createElement("pre");
      text.textContent = value;
      record.append(title, text);
    }
    return record;
  }));
}

function renderToolEvent(tool: Tool): HTMLLIElement {
  const labels: Record<Tool["name"], string> = {
    wikipedia_search: "Search Wikipedia",
    wikipedia_read: "Read Wikipedia article",
    "web-you-search": "Search the web",
    "web-you-extract": "Read web page",
    fake_outline_lookup: "Look up outline",
    fake_quality_checklist: "Check quality",
  };
  const item = document.createElement("li");
  item.dataset.state = tool.status;
  const marker = document.createElement("span");
  marker.className = "activity-marker";
  marker.setAttribute("aria-hidden", "true");
  marker.textContent = tool.status === "completed" ? "✓" : tool.status === "failed" ? "!" : "•";
  const content = document.createElement("div");
  content.className = "activity-event";
  const heading = document.createElement("div");
  heading.className = "activity-event-heading";
  const name = document.createElement("span");
  name.className = "activity-event-name";
  name.textContent = labels[tool.name] ?? tool.name;
  const state = document.createElement("span");
  state.className = "activity-event-state";
  state.textContent = { running: "In progress", completed: "Complete", failed: "Failed" }[tool.status];
  heading.append(name, state);
  content.append(heading);
  if (tool.detail) {
    const detail = document.createElement("p");
    detail.className = "activity-event-detail";
    detail.textContent = tool.detail;
    content.append(detail);
  }
  item.append(marker, content);
  return item;
}

function currentActivity(step: Step, index: number): (string | Node)[] {
  if (step.status === "failed") return ["This step failed. Check the worker logs, then run the question again."];
  if (step.retrying) return ["Waiting to retry after an error."];
  const activeTools = (step.tools ?? []).filter((tool) => tool.status === "running");
  const activeTool = activeTools.at(-1);
  if (activeTool) return [...describeTool(activeTool), activeTools.length > 1 ? ` and ${activeTools.length - 1} more` : ""];
  return [[
    "Working on the research draft.",
    "Reviewing the draft for clarity and completeness.",
    "Checking claims against available sources.",
    "",
    "Preparing the final answer from the draft and reviews.",
  ][index]];
}

function describeStop(step: Step, index: number): (string | Node)[] {
  if (step.retrying) return [`Attempt ${step.attempt} after an error`];
  if (step.status === "running") return step.tools?.some((tool) => tool.status === "running")
    ? currentActivity(step, index) : [stopNotes[index]];
  if (step.status === "completed" && index === 3) return [step.output === "Approved" ? "Approved" : "Sent back with notes"];
  if (step.status === "completed" && (step.attempt ?? 1) > 1) return [`Recovered on attempt ${step.attempt}`];
  if (step.status === "completed" && step.tools?.length) {
    return [`${step.tools.length} ${step.tools.length === 1 ? "lookup" : "lookups"}`];
  }
  return [stopNotes[index]];
}

function describeProgress({ round, steps }: FlowState) {
  const running = steps.map((step) => step.status === "running");
  if (running[0]) return round > 1 ? "Research is revising the draft with your notes." : "Research is working on the draft.";
  if (running[1] && running[2]) return "Quality and Sources are reviewing the draft at the same time.";
  if (running[1]) return steps[2]?.status === "skipped" ? "Quality is reviewing the draft." : "Sources is done. Quality is still reviewing.";
  if (running[2]) return "Quality is done. Sources is still reviewing.";
  if (running[4]) return "Writing the final answer.";
  return "Agents are running...";
}

function selectStep(index: number, reveal = false) {
  stops.forEach((stop, stopIndex) => stop.setAttribute("aria-pressed", String(stopIndex === index)));
  chapters.forEach((chapter, chapterIndex) => { chapter.hidden = chapterIndex !== index; });
  if (!reveal) return;
  if (index === 3 && !humanControls.hidden) {
    humanControls.scrollIntoView({ block: "nearest" });
    return;
  }
  const top = chapters[index].getBoundingClientRect().top;
  if (top < 0) chapters[index].scrollIntoView();
  else if (top > window.innerHeight * 0.7) window.scrollBy({ top: top - window.innerHeight * 0.45 });
}

function updateFlow(state: FlowState) {
  const simple = state.type === "simple";
  const map = document.querySelector<HTMLElement>("#map")!;
  map.dataset.type = simple ? "simple" : "research";
  stops[2].closest("li")!.hidden = simple;
  stops[3].closest("li")!.hidden = simple;
  document.querySelector<HTMLElement>("#loop-label")!.hidden = simple;
  document.querySelector<HTMLElement>("#quality-step .chapter-intro")!.textContent = simple
    ? "Reviews the draft for clarity, completeness and balance."
    : "Reads the draft for clarity, completeness and balance, and lists what to improve. It works at the same time as Sources.";
  document.querySelector<HTMLElement>("#final-step .chapter-intro")!.textContent = simple
    ? "The final agent combines the draft and quality review into an answer you can download as a PDF."
    : "After you approve, the last agent combines the draft and both reviews into one answer you can download as a PDF.";
  const labels = { pending: "Not started", running: "Working", waiting: "Your turn", completed: "Done", failed: "Failed", skipped: "Skipped" };
  roundLabel.textContent = `Round ${state.round}`;
  const rounds = state.rounds ?? [];
  roundHistory.hidden = rounds.length < 2;
  roundHistoryCount.textContent = `(${rounds.length})`;
  loopNote.textContent = state.round > 1 ? "Revision feedback in round history" : "Revisions go back to research";
  if (roundHistoryList.dataset.signature !== JSON.stringify(rounds)) {
    roundHistoryList.replaceChildren(...rounds.map((entry) => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = entry.type === "request" ? "Original request" : "Revision requested";
      const text = document.createElement("p");
      text.textContent = entry.text;
      item.append(title, text);
      return item;
    }));
    roundHistoryList.dataset.signature = JSON.stringify(rounds);
  }
  const humanWaiting = state.steps[3]?.status === "waiting";
  const allComplete = state.steps.every((step) => step.status === "completed" || step.status === "skipped");
  const failedStep = state.steps.findIndex((step) => step.status === "failed");
  flowHeading.textContent = allComplete ? "Research complete" :
    failedStep >= 0 ? "Research needs attention" :
    humanWaiting ? "Your review is ready" :
    state.steps.some((step) => step.status === "running") ? "Research in progress" :
    "Ready to begin";
  state.steps.forEach((step, index) => {
    const stop = stops[index];
    const chapter = chapters[index];
    if (!stop || !chapter) return;
    updatePrompts(chapter, state, index);
    for (const element of [stop, chapter]) {
      element.dataset.state = step.status;
      element.dataset.retrying = String(!!step.retrying);
      setText(element.querySelector<HTMLElement>(".step-status")!, step.retrying ? "Retrying" : labels[step.status]);
    }
    setContent(stop.querySelector<HTMLElement>(".stop-note")!, describeStop(step, index));
    chapter.querySelector<HTMLElement>(".chapter-intro")!.hidden = step.status !== "pending" && step.status !== "waiting";
    const note = chapter.querySelector<HTMLElement>(".retry-note");
    if (note) {
      const retried = (step.attempt ?? 1) > 1;
      setText(note, step.retrying ? `Attempt ${step.attempt}: recovering from a failed attempt.` :
        retried ? `Recovered on attempt ${step.attempt}.` : "");
      note.hidden = !retried;
    }
    const activityStatus = chapter.querySelector<HTMLElement>(".activity-status");
    if (activityStatus) {
      const activeTools = (step.tools ?? []).some((tool) => tool.status === "running");
      activityStatus.hidden = step.status === "running" ? activeTools : step.status !== "failed" || !!step.output;
      if (!activityStatus.hidden) setContent(activityStatus, currentActivity(step, index));
    }
    const activityDetails = chapter.querySelector<HTMLDetailsElement>(".activity-details");
    if (activityDetails) {
      const toolEvents = activityDetails.querySelector<HTMLElement>(".tool-events")!;
      const count = step.tools?.length ?? 0;
      setText(activityDetails.querySelector<HTMLElement>(".activity-count")!, `(${count})`);
      const current = activityDetails.querySelector<HTMLElement>(".activity-current")!;
      const activeTools = step.status === "running" ? (step.tools ?? []).filter((tool) => tool.status === "running") : [];
      current.hidden = activeTools.length === 0;
      if (activeTools.length) setContent(current, [
        "Now: ", ...describeTool(activeTools[activeTools.length - 1]),
        activeTools.length > 1 ? ` and ${activeTools.length - 1} more` : "",
      ]);
      const signature = JSON.stringify(step.tools ?? []);
      if (toolEvents.dataset.signature !== signature) {
        toolEvents.replaceChildren(...(step.tools ?? []).map(renderToolEvent));
        toolEvents.dataset.signature = signature;
      }
      activityDetails.hidden = !step.tools?.length;
    }
    renderOutput(chapter.querySelector<HTMLElement>(".step-output")!, step.output ?? "", workflowId);
  });
  flowMap.update(state);
  // Open the step that matters when the run moves on, without overriding what the reader picked in between.
  const next = failedStep >= 0 ? failedStep :
    state.steps[4]?.status !== "pending" ? 4 :
    state.steps[3]?.status === "waiting" ? 3 :
    state.steps[2]?.status === "running" ? 2 :
    state.steps[1]?.status === "running" ? 1 :
    0;
  if (followed !== `${state.round}:${next}`) {
    followed = `${state.round}:${next}`;
    selectStep(next);
  }
  latest = state;
  if (state.steps[3]?.status !== "waiting" || submittedRound !== state.round) submittedRound = undefined;
  updateHumanControls();
}

function resetFlow() {
  latest = undefined;
  decisionBusy = false;
  sessionLink.hidden = true;
  sessionLink.removeAttribute("href");
  temporalLink.hidden = true;
  temporalLink.removeAttribute("href");
  submittedRound = undefined;
  followed = undefined;
  feedback.value = "";
  const simple = getWorkflowType() === "simple";
  updateFlow({ type: simple ? "simple" : "research", round: 1, steps: Array.from({ length: 5 }, (_, i) =>
    ({ status: simple && (i === 2 || i === 3) ? "skipped" : "pending" })) });
}

async function responseData<T>(response: Response): Promise<T> {
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Request failed.");
  return data;
}

async function monitor(id: string, generation: number, reveal: boolean) {
  let first = true;
  let runId = id;
  while (true) {
    const progress = await fetch(`/api/agents/${encodeURIComponent(runId)}${first ? "?metadata=1" : ""}`);
    if (generation !== selection) return;
    if (progress.status === 404) {
      if (form.dataset.mode === "compose") {
        composeDraft = { text: input.value, simulateFailure: simulateFailure.checked, type: getWorkflowType() };
      } else {
        if (composeDraft.text === input.defaultValue && !composeDraft.simulateFailure && input.value !== "Research question unavailable") {
          composeDraft = { text: input.value, simulateFailure: simulateFailure.checked, type: getWorkflowType() };
        }
        input.value = composeDraft.text;
        simulateFailure.checked = composeDraft.simulateFailure;
        setWorkflowType(composeDraft.type);
      }
      selection++;
      workflowId = undefined;
      saveRun();
      clearSessionUrl();
      downloadPdf.hidden = true;
      downloadPdf.removeAttribute("href");
      setMode("compose");
      updateCharacterCount();
      resetFlow();
      setBusy(false);
      document.querySelectorAll<HTMLButtonElement>(".history-list button").forEach((button) => button.setAttribute("aria-current", "false"));
      setStatus("The previous workflow is no longer available. Temporal may have restarted; start a new workflow.", "error");
      void loadPage("active", true);
      void loadPage("history", true);
      return;
    }
    const data = await responseData<{ id?: string; status: string; flow?: FlowState; temporalUrl?: string; prompt?: string; simulateFailure?: boolean; type?: WorkflowType }>(progress);
    if (generation !== selection) return;
    if (first) {
      first = false;
      runId = data.id ?? runId;
      workflowId = runId;
      if (form.dataset.mode === "run") {
        setWorkflowType(data.type ?? data.flow?.type ?? "research");
        if (data.prompt) input.value = data.prompt;
        if (typeof data.simulateFailure === "boolean") simulateFailure.checked = data.simulateFailure;
      }
      updateCharacterCount();
      saveRun({ id: runId, prompt: data.prompt ?? input.value, simulateFailure: data.simulateFailure ?? simulateFailure.checked, type: getWorkflowType() });
    }
    if (data.temporalUrl) {
      temporalLink.href = data.temporalUrl;
      temporalLink.hidden = false;
    }
    if (data.flow) {
      updateFlow(data.flow);
      if (reveal) {
        reveal = false;
        if (data.status === "COMPLETED" && data.flow.steps[4]?.output) selectStep(4, true);
        else if (data.flow.steps[3]?.status === "waiting") selectStep(3, true);
      }
    }
    if (data.status === "COMPLETED") {
      if (data.flow?.steps[4]?.output) {
        downloadPdf.href = `/api/agents/${encodeURIComponent(id)}/pdf`;
        downloadPdf.hidden = false;
      }
      setStatus("The final answer is ready to read and download.");
      return;
    }
    if (data.status !== "RUNNING") {
      if (latest) updateFlow({ ...latest, steps: latest.steps.map((step) =>
        step.status === "running" || step.status === "waiting" ? { ...step, status: "failed" } : step) });
      throw new Error(`Workflow ${data.status.toLowerCase()}. Check the worker logs.`);
    }
    setStatus(latest?.steps[3]?.status === "waiting"
      ? submittedRound === latest.round ? "Decision accepted. Continuing..." : "Read the draft and both reviews, then approve it or ask for changes."
      : data.flow ? describeProgress(data.flow) : "Waiting for the worker...");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (generation !== selection) return;
  }
}

async function track(id: string, generation: number, reveal = false) {
  try {
    await monitor(id, generation, reveal);
  } catch (error) {
    if (generation === selection) setStatus(`${error instanceof Error ? error.message : "Request failed."} Refresh to reconnect if the workflow is still running.`, "error");
  }
}

function rememberDrafts() {
  if (form.dataset.mode === "compose") composeDraft = { text: input.value, simulateFailure: simulateFailure.checked, type: getWorkflowType() };
  if (workflowId) feedbackDrafts.set(workflowId, feedback.value);
}

function setSidebar(open: boolean, restoreFocus = true) {
  sidebar.dataset.open = String(open);
  sidebarOpen.setAttribute("aria-expanded", String(open));
  sidebarBackdrop.hidden = !open;
  workspaceContent.inert = open;
  if (open) {
    sidebar.setAttribute("role", "dialog");
    sidebar.setAttribute("aria-modal", "true");
    sidebar.getBoundingClientRect();
    sidebarClose.focus();
    window.requestAnimationFrame?.(() => {
      if (sidebar.dataset.open === "true" && !sidebar.contains(document.activeElement)) sidebarClose.focus();
    });
  } else {
    sidebar.removeAttribute("role");
    sidebar.removeAttribute("aria-modal");
    if (restoreFocus) sidebarOpen.focus();
  }
}

function openRun(run: HistoryEntry | SavedRun, reveal = false) {
  rememberDrafts();
  const generation = ++selection;
  workflowId = run.id;
  setWorkflowType(run.type === "simple" ? "simple" : "research");
  resetFlow();
  setSessionUrl(run.id);
  feedback.value = feedbackDrafts.get(run.id) ?? "";
  downloadPdf.hidden = true;
  input.value = run.prompt ?? "Research question unavailable";
  simulateFailure.checked = run.simulateFailure ?? false;
  updateCharacterCount();
  setBusy(false);
  setMode("run");
  saveRun({ id: run.id, prompt: input.value, simulateFailure: simulateFailure.checked, type: getWorkflowType() });
  setStatus("Reconnecting to workflow...");
  document.querySelectorAll<HTMLButtonElement>(".history-list button").forEach((button) => {
    button.setAttribute("aria-current", String(button.dataset.id === run.id));
  });
  if (sidebar.dataset.open === "true") setSidebar(false);
  void track(run.id, generation, reveal);
}

function renderPage(section: "active" | "history") {
  const page = pages[section];
  const list = section === "active" ? activeList : historyList;
  const focusedId = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
    ? document.activeElement.dataset.id : undefined;
  const ordered = [...page.entries];
  if (section === "active") ordered.sort((a, b) =>
    Number(summaries.get(b.id)?.attention === "review" && !summaries.get(b.id)?.stale) -
    Number(summaries.get(a.id)?.attention === "review" && !summaries.get(a.id)?.stale));
  list.replaceChildren(...ordered.map((run) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = !!run.type && run.type !== "research" && run.type !== "simple";
    button.dataset.id = run.id;
    button.setAttribute("aria-current", String(run.id === workflowId));
    const title = document.createElement("span");
    title.className = "history-title";
    title.textContent = run.prompt || "Research question unavailable";
    if (run.prompt) button.title = run.prompt;
    const meta = document.createElement("span");
    meta.className = "history-meta";
    const summary = summaries.get(run.id);
    const label = button.disabled ? "Unsupported workflow" :
      section !== "active" ? run.status.toLowerCase().replaceAll("_", " ") :
      !summary ? "Checking status" : summary.stale ? "Status unavailable" :
        summary.attention === "review" ? "Needs review" :
          summary.attention === "working" ? "In progress" :
            summary.status === "RUNNING" ? "Status unavailable" : summary.status.toLowerCase().replaceAll("_", " ");
    const badge = document.createElement("span");
    badge.className = "history-badge";
    badge.dataset.attention = summary?.attention ?? "unknown";
    badge.dataset.state = summary?.stale || label === "Status unavailable" ? "unavailable" :
      ["FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"].includes(run.status) ? "failed" : "normal";
    badge.textContent = label;
    const date = run.startedAt && !Number.isNaN(Date.parse(run.startedAt))
      ? new Date(run.startedAt).toLocaleDateString() : "";
    meta.append(badge, document.createTextNode(`${run.type === "simple" ? "Simple" : run.type === "research" || !run.type ? "Research" : "Workflow"}${date ? ` · ${date}` : ""}`));
    button.append(title, meta);
    button.addEventListener("click", () => openRun(run, true));
    item.append(button);
    return item;
  }));
  if (focusedId) list.querySelector<HTMLButtonElement>(`button[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
  (section === "active" ? activePrev : historyPrev).hidden = page.previous.length === 0;
  (section === "active" ? activeNext : historyMore).hidden = !page.next;
}

async function loadPage(section: "active" | "history", quiet = false) {
  const page = pages[section];
  const generation = ++page.generation;
  const message = section === "active" ? activeMessage : historyMessage;
  if (!quiet) message.textContent = "Loading...";
  try {
    const params = new URLSearchParams({ section, limit: "20" });
    if (page.cursor) params.set("token", page.cursor);
    if (section === "history") {
      if (historySearch.value.trim()) params.set("q", historySearch.value.trim());
      if (historyFilter.value) params.set("status", historyFilter.value);
    }
    const data = await responseData<{ entries: HistoryEntry[]; nextPageToken?: string; metadataUnavailable?: number }>(await fetch(`/api/agents?${params}`));
    if (generation !== page.generation) return;
    page.entries = data.entries;
    page.next = data.nextPageToken;
    if (section === "active") {
      const current = new Set(page.entries.map((entry) => entry.id));
      for (const id of summaries.keys()) if (!current.has(id)) summaries.delete(id);
    }
    const missing = data.metadataUnavailable ? " Some questions could not be searched." : "";
    message.textContent = (page.entries.length ? (section === "active" ? "Review first on this page." : "") :
      page.next ? "No matches in this page. Select Next to search older runs." :
        section === "active" ? "No active workflows." : historySearch.value || historyFilter.value ? "No matching history." : "No history yet.") + missing;
    renderPage(section);
    if (section === "active") watchActive();
  } catch (error) {
    if (generation !== page.generation) return;
    message.textContent = error instanceof Error ? error.message : "Could not load workflows.";
    if (section === "active") {
      for (const entry of page.entries) summaries.set(entry.id, { id: entry.id, status: entry.status, attention: "unknown", stale: true });
      liveStatus.textContent = "Status unavailable";
      renderPage("active");
    }
  }
}

function watchActive() {
  const ids = pages.active.entries.map((entry) => entry.id).sort().join(",");
  if (ids === watchedIds) return;
  watchedIds = ids;
  liveSource?.close();
  liveSource = undefined;
  fallbackGeneration++;
  if (!ids) {
    liveStatus.textContent = "No active runs";
    return;
  }
  liveStatus.textContent = "Connecting...";
  if (typeof EventSource === "undefined") {
    liveStatus.textContent = "Checking periodically";
    void fallbackRefresh();
    return;
  }
  const source = new EventSource(`/api/agents/events?ids=${encodeURIComponent(ids)}`);
  liveSource = source;
  source.onopen = () => {
    if (liveSource !== source) return;
    fallbackGeneration++;
    liveStatus.textContent = "Live updates";
  };
  source.onerror = () => {
    if (liveSource !== source) return;
    liveStatus.textContent = "Reconnecting; checking periodically";
    for (const entry of pages.active.entries) summaries.set(entry.id, { id: entry.id, status: entry.status, attention: "unknown", stale: true });
    renderPage("active");
    void fallbackRefresh();
  };
  source.addEventListener("summary", (event) => {
    if (liveSource !== source) return;
    try {
      const summary = JSON.parse((event as MessageEvent).data) as LiveSummary;
      if (!pages.active.entries.some((entry) => entry.id === summary.id)) return;
      summaries.set(summary.id, summary);
      renderPage("active");
      if (!summary.stale && !["RUNNING", "UNKNOWN", "UNSPECIFIED"].includes(summary.status)) {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => { void loadPage("active", true); void loadPage("history", true); }, 500);
      }
    } catch { liveStatus.textContent = "Live update unavailable"; }
  });
}

async function fallbackRefresh() {
  const generation = ++fallbackGeneration;
  const entries = [...pages.active.entries];
  for (let i = 0; i < entries.length; i += 5) {
    await Promise.all(entries.slice(i, i + 5).map(async (entry) => {
      try {
        const data = await responseData<{ status: string; flow?: FlowState }>(await fetch(`/api/agents/${encodeURIComponent(entry.id)}`));
        if (generation !== fallbackGeneration) return;
        summaries.set(entry.id, { id: entry.id, status: data.status, stale: false,
          attention: !data.flow ? "unknown" : data.flow.steps[3]?.status === "waiting" ? "review" : "working" });
      } catch {
        if (generation === fallbackGeneration) summaries.set(entry.id, { id: entry.id, status: entry.status, attention: "unknown", stale: true });
      }
    }));
  }
  if (generation === fallbackGeneration) renderPage("active");
}

function movePage(section: "active" | "history", next: boolean) {
  const page = pages[section];
  if (next && page.next) {
    page.previous.push(page.cursor);
    page.cursor = page.next;
  } else if (!next && page.previous.length) page.cursor = page.previous.pop();
  else return;
  void loadPage(section);
}

sidebarOpen.addEventListener("click", () => setSidebar(true));
sidebarClose.addEventListener("click", () => setSidebar(false));
sidebarBackdrop.addEventListener("click", () => setSidebar(false));
sidebarCollapse.addEventListener("click", () => {
  workspace.dataset.sidebarCollapsed = "true";
  sidebarCollapse.setAttribute("aria-expanded", "false");
  sidebarExpand.setAttribute("aria-expanded", "false");
  sidebarExpand.focus();
});
sidebarExpand.addEventListener("click", () => {
  workspace.dataset.sidebarCollapsed = "false";
  sidebarCollapse.setAttribute("aria-expanded", "true");
  sidebarExpand.setAttribute("aria-expanded", "true");
  sidebarCollapse.focus();
});
window.addEventListener("resize", () => {
  if (window.innerWidth > 900 && sidebar.dataset.open === "true") setSidebar(false, false);
});
document.addEventListener("keydown", (event) => {
  if (sidebar.dataset.open !== "true") return;
  if (event.key === "Escape") {
    event.preventDefault();
    setSidebar(false);
  } else if (event.key === "Tab") {
    const focusable = Array.from(sidebar.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]"))
      .filter((element) => element.tabIndex >= 0 && !element.closest("[hidden]") && window.getComputedStyle(element).display !== "none");
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (!sidebar.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});
function selectSection(section: "active" | "history", focus = false) {
  const active = section === "active";
  activeTab.setAttribute("aria-selected", String(active));
  historyTab.setAttribute("aria-selected", String(!active));
  activeTab.tabIndex = active ? 0 : -1;
  historyTab.tabIndex = active ? -1 : 0;
  activePanel.hidden = !active;
  historyPanel.hidden = active;
  if (focus) (active ? activeTab : historyTab).focus();
}
activeTab.addEventListener("click", () => selectSection("active"));
historyTab.addEventListener("click", () => selectSection("history"));
for (const tab of [activeTab, historyTab]) {
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    selectSection(event.key === "Home" ? "active" : event.key === "End" ? "history" :
      tab === activeTab ? "history" : "active", true);
  });
}
function resetHistorySearch(debounce: boolean) {
  clearTimeout(searchTimer);
  const page = pages.history;
  page.generation++;
  page.cursor = undefined;
  page.previous = [];
  page.next = undefined;
  page.entries = [];
  renderPage("history");
  historyMessage.textContent = "Searching history…";
  if (debounce) searchTimer = setTimeout(() => { void loadPage("history"); }, 300);
  else void loadPage("history");
}
historySearch.addEventListener("input", () => resetHistorySearch(true));
historyFilter.addEventListener("change", () => resetHistorySearch(false));
historyRefresh.addEventListener("click", () => { void loadPage("active"); void loadPage("history"); });
activeNext.addEventListener("click", () => movePage("active", true));
activePrev.addEventListener("click", () => movePage("active", false));
historyMore.addEventListener("click", () => movePage("history", true));
historyPrev.addEventListener("click", () => movePage("history", false));
window.setInterval(() => {
  void loadPage("active", true);
  if (!liveSource || liveSource.readyState !== EventSource.OPEN) void fallbackRefresh();
}, 15000);
void loadPage("active");
void loadPage("history");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;
  const failureSetting = simulateFailure.checked;
  const selectedType = getWorkflowType();
  composeDraft = { text: input.value, simulateFailure: failureSetting, type: selectedType };
  const generation = ++selection;
  setBusy(true);
  setMode("run");
  window.scrollTo({ top: 0 });
  resetFlow();
  workflowId = undefined;
  saveRun();
  clearSessionUrl();
  downloadPdf.hidden = true;
  setStatus("Starting workflow...");
  try {
    const response = await fetch("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: prompt, simulateFailure: failureSetting, research: true, type: selectedType }),
    });
    const started = await responseData<{ workflowId: string }>(response);
    if (composeDraft.text.trim() === prompt && composeDraft.simulateFailure === failureSetting) {
      composeDraft = { text: input.defaultValue, simulateFailure: false, type: selectedType };
    }
    void loadPage("active", true);
    if (generation !== selection) return;
    workflowId = started.workflowId;
    setSessionUrl(workflowId);
    saveRun({ id: workflowId, prompt, simulateFailure: failureSetting, type: selectedType });
    setBusy(false);
    await track(workflowId, generation);
  } catch (error) {
    if (generation !== selection) return;
    setStatus(error instanceof Error ? error.message : "Could not start workflow.", "error");
    setBusy(false);
    setMode("compose");
    status.scrollIntoView({ block: "nearest" });
  }
});

async function submitDecision(action: HumanDecision["action"]) {
  if (!workflowId || latest?.steps[3]?.status !== "waiting" || decisionBusy || submittedRound === latest.round) return;
  const text = feedback.value.trim();
  if (action === "revise" && !text) {
    decisionMessage.textContent = "Describe what should change before requesting a revision.";
    feedback.focus();
    return;
  }
  const round = latest.round;
  const id = workflowId;
  const generation = selection;
  decisionBusy = true;
  decisionMessage.textContent = "";
  updateHumanControls();
  try {
    const response = await fetch(`/api/agents/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round, action, ...(action === "revise" ? { feedback: text } : {}) }),
    });
    await responseData<{ accepted: boolean }>(response);
    if (feedbackDrafts.get(id)?.trim() === text) feedbackDrafts.delete(id);
    if (generation !== selection) return;
    submittedRound = round;
    feedback.value = "";
    feedbackDrafts.delete(id);
    setStatus("Decision accepted. Continuing...");
  } catch (error) {
    if (generation === selection) decisionMessage.textContent = error instanceof Error ? error.message : "Could not submit decision.";
  } finally {
    if (generation === selection) {
      decisionBusy = false;
      updateHumanControls();
    }
  }
}

approve.addEventListener("click", () => void submitDecision("approve"));
revise.addEventListener("click", () => void submitDecision("revise"));
feedback.addEventListener("input", () => { decisionMessage.textContent = ""; });

stops.forEach((stop, index) => stop.addEventListener("click", () => selectStep(index, true)));
document.querySelectorAll<HTMLButtonElement>("[data-open-step]").forEach((link) => {
  link.addEventListener("click", () => selectStep(Number(link.dataset.openStep), true));
});

editQuestion.addEventListener("click", () => {
  composeDraft = { text: input.value, simulateFailure: simulateFailure.checked, type: getWorkflowType() };
  selection++;
  workflowId = undefined;
  saveRun();
  clearSessionUrl();
  downloadPdf.hidden = true;
  setMode("compose");
  resetFlow();
  document.querySelectorAll<HTMLButtonElement>(".history-list button").forEach((button) => button.setAttribute("aria-current", "false"));
  setStatus(idleStatus);
  input.focus();
});

useExample.addEventListener("click", () => {
  input.value = input.defaultValue;
  updateCharacterCount();
  input.focus();
});

exampleChips.forEach((chip) => {
  if (chip === useExample) return;
  chip.addEventListener("click", () => {
    const prompt = chip.dataset.prompt;
    if (!prompt) return;
    input.value = prompt;
    updateCharacterCount();
    input.focus();
  });
});

reset.addEventListener("click", () => {
  rememberDrafts();
  selection++;
  workflowId = undefined;
  saveRun();
  clearSessionUrl();
  downloadPdf.hidden = true;
  input.value = composeDraft.text;
  setMode("compose");
  updateCharacterCount();
  simulateFailure.checked = composeDraft.simulateFailure;
  setWorkflowType(composeDraft.type);
  resetFlow();
  setBusy(false);
  document.querySelectorAll<HTMLButtonElement>(".history-list button").forEach((button) => button.setAttribute("aria-current", "false"));
  if (sidebar.dataset.open === "true") setSidebar(false);
  setStatus(idleStatus);
  input.focus();
});

input.addEventListener("input", updateCharacterCount);
workflowTypes.forEach((option) => option.addEventListener("change", () => {
  setWorkflowType(getWorkflowType());
  resetFlow();
}));
window.addEventListener("resize", fitInput);
void document.fonts.ready.then(fitInput);

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !input.readOnly) {
    event.preventDefault();
    form.requestSubmit();
  }
});

const saved = readRun();
updateCharacterCount();
setWorkflowType(getWorkflowType());
resetFlow();
const linked = new URLSearchParams(window.location.search).get("run");
const pathSession = window.location.pathname.match(/^\/session\/([\w-]{1,200})\/?$/)?.[1];
const sessionId = pathSession ?? (linked && /^[\w-]{1,200}$/.test(linked) ? linked : undefined);
if (sessionId) {
  openRun(saved?.id === sessionId ? saved : { id: sessionId, prompt: "Research question unavailable", simulateFailure: false }, true);
  if (!pathSession) setSessionUrl(sessionId, true);
} else if (saved) {
  openRun(saved);
}

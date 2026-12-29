import { createFlowMap } from "./flow-map.js";
import type { FlowState, HumanDecision } from "./temporal/types.js";

declare const marked: { parse(text: string, options: { breaks: boolean }): string };
declare const DOMPurify: { sanitize(html: string, options: object): DocumentFragment };

const form = document.querySelector<HTMLFormElement>("#workflow-form")!;
const input = document.querySelector<HTMLTextAreaElement>("#message")!;
const useExample = document.querySelector<HTMLButtonElement>("#use-example")!;
document.querySelector<HTMLElement>("#example-prompt")!.textContent = input.defaultValue;
const exampleChips = Array.from(document.querySelectorAll<HTMLButtonElement>(".example-chip"));
const characterCount = document.querySelector<HTMLElement>("#character-count")!;
const editQuestion = document.querySelector<HTMLButtonElement>("#edit-question")!;
const flowHeading = document.querySelector<HTMLElement>("#flow-heading")!;
const send = document.querySelector<HTMLButtonElement>("#send")!;
const reset = document.querySelector<HTMLButtonElement>("#reset")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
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
type SavedRun = { id: string; prompt: string; simulateFailure: boolean };
let workflowId: string | undefined;
let latest: FlowState | undefined;
let submittedRound: number | undefined;
let decisionBusy = false;
let followed: string | undefined;
const renderedOutputs = new WeakMap<HTMLElement, string>();

function renderOutput(element: HTMLElement, text: string) {
  if (renderedOutputs.get(element) === text) return;
  const fragment = DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li",
      "h1", "h2", "h3", "h4", "h5", "h6", "a", "img", "hr", "table", "thead", "tbody", "tr", "th", "td"],
    ALLOWED_ATTR: ["href", "src", "alt", "title"],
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
  fragment.querySelectorAll<HTMLImageElement>("img").forEach((image) => {
    try {
      const src = image.getAttribute("src") ?? "";
      const local = workflowId && src.startsWith(`/api/agents/${workflowId}/images/`) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg)$/.test(src.slice(`/api/agents/${workflowId}/images/`.length));
      const url = new URL(src, location.origin);
      const legacy = url.protocol === "https:" && ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(url.host) && !url.username && !url.password;
      if (!local && !legacy) throw new Error("Unsupported image");
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
    } catch {
      image.replaceWith(document.createTextNode(image.alt));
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

function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

function setStatus(text: string, tone: "info" | "error" = "info") {
  status.dataset.tone = tone;
  setText(status, text);
}

function fitInput() {
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}

function setMode(mode: "compose" | "run") {
  form.dataset.mode = mode;
  input.readOnly = mode === "run";
  fitInput();
}

function setBusy(busy: boolean) {
  editQuestion.hidden = busy;
  send.disabled = reset.disabled = useExample.disabled = input.disabled = simulateFailure.disabled = busy;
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

function setContent(element: HTMLElement, content: (string | Node)[]) {
  const text = content.map((part) => typeof part === "string" ? part : part.textContent).join("");
  if (element.textContent !== text) element.replaceChildren(...content);
}

function describeProgress({ round, steps }: FlowState) {
  const running = steps.map((step) => step.status === "running");
  if (running[0]) return round > 1 ? "Research is revising the draft with your notes." : "Research is working on the draft.";
  if (running[1] && running[2]) return "Quality and Sources are reviewing the draft at the same time.";
  if (running[1]) return "Sources is done. Quality is still reviewing.";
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
  const labels = { pending: "Not started", running: "Working", waiting: "Your turn", completed: "Done", failed: "Failed" };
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
  const allComplete = state.steps.every((step) => step.status === "completed");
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
    renderOutput(chapter.querySelector<HTMLElement>(".step-output")!, step.output ?? "");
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
  temporalLink.hidden = true;
  temporalLink.removeAttribute("href");
  submittedRound = undefined;
  followed = undefined;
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
    if (progress.status === 404) {
      temporalLink.hidden = true;
      temporalLink.removeAttribute("href");
    }
    const data = await responseData<{ status: string; flow?: FlowState; temporalUrl?: string }>(progress);
    if (data.temporalUrl) {
      temporalLink.href = data.temporalUrl;
      temporalLink.hidden = false;
    }
    if (data.flow) updateFlow(data.flow);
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
  }
}

async function track(id: string) {
  setBusy(true);
  try {
    await monitor(id);
  } catch (error) {
    setStatus(`${error instanceof Error ? error.message : "Request failed."} Refresh to reconnect if the workflow is still running.`, "error");
  } finally {
    setBusy(false);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;
  setBusy(true);
  setMode("run");
  window.scrollTo({ top: 0 });
  resetFlow();
  workflowId = undefined;
  saveRun();
  downloadPdf.hidden = true;
  setStatus("Starting workflow...");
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
  decisionBusy = true;
  decisionMessage.textContent = "";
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
    setStatus("Decision accepted. Continuing...");
  } catch (error) {
    decisionMessage.textContent = error instanceof Error ? error.message : "Could not submit decision.";
  } finally {
    decisionBusy = false;
    updateHumanControls();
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
  setMode("compose");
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
  workflowId = undefined;
  saveRun();
  downloadPdf.hidden = true;
  input.value = input.defaultValue;
  setMode("compose");
  updateCharacterCount();
  simulateFailure.checked = false;
  resetFlow();
  setStatus(idleStatus);
  input.focus();
});

input.addEventListener("input", updateCharacterCount);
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
if (saved) {
  workflowId = saved.id;
  input.value = saved.prompt;
  simulateFailure.checked = saved.simulateFailure;
  setMode("run");
  setStatus("Reconnecting to workflow...");
  void track(saved.id);
}

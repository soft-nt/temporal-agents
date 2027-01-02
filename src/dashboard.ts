import type { aggregateDashboard } from "./dashboard-stats.js";
import { formatAmount } from "./usage.js";

type Dashboard = ReturnType<typeof aggregateDashboard>;
const element = (id: string) => document.getElementById(id)!;
const message = element("dashboard-message");
const content = element("dashboard-content");
const refreshButton = element("dashboard-refresh") as HTMLButtonElement;
let loading = false;
let lastAttempt = 0;

function duration(ms: number | null): string {
  if (ms === null) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function bars(id: string, rows: { label: string; count: number; status?: string }[], total: number) {
  const list = element(id);
  list.replaceChildren();
  for (const row of rows) {
    const item = document.createElement("li");
    const label = document.createElement("div");
    label.className = "bar-label";
    const name = document.createElement("span");
    name.textContent = row.label;
    const value = document.createElement("span");
    value.textContent = `${row.count} · ${total ? Math.round(row.count / total * 100) : 0}%`;
    label.append(name, value);
    const track = document.createElement("div");
    track.className = "bar-track";
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    if (row.status) fill.dataset.status = row.status;
    fill.style.width = `${total ? row.count / total * 100 : 0}%`;
    track.append(fill);
    item.append(label, track);
    list.append(item);
  }
}

function renderCost(cost: Dashboard["cost"]) {
  element("cost-totals").replaceChildren(...(cost.totals.length ? cost.totals : [undefined]).map((total) => {
    const item = document.createElement("div");
    const value = document.createElement("strong");
    value.className = "duration-value";
    value.textContent = total ? `${formatAmount(total.amount)} ${total.unit}` : "—";
    const note = document.createElement("p");
    note.className = "panel-note";
    note.textContent = !total ? "No cost has been reported yet."
      : total.average === null ? "No completed run with a full cost yet."
        : `${formatAmount(total.average)} ${total.unit} on average over ${total.averageSample} completed run(s).`;
    item.append(value, note);
    return item;
  }));
  element("cost-note").textContent = `${cost.measuredRuns} run(s) with usage data` +
    `${cost.incompleteRuns ? `, ${cost.incompleteRuns} of them incomplete (totals are a lower bound)` : ""}; ` +
    `${cost.unmeasuredRuns} without. ${cost.inputTokens.toLocaleString()} input and ` +
    `${cost.outputTokens.toLocaleString()} output tokens.`;
  const largest = new Map<string, number>();
  for (const { unit, amount } of cost.workflows) largest.set(unit, Math.max(largest.get(unit) ?? 0, amount));
  element("cost-workflows").replaceChildren(...cost.workflows.map(({ label, unit, amount }) => {
    const item = document.createElement("li");
    const heading = document.createElement("div");
    heading.className = "bar-label";
    const name = document.createElement("span");
    name.textContent = label;
    const value = document.createElement("span");
    value.textContent = `${formatAmount(amount)} ${unit}`;
    heading.append(name, value);
    const track = document.createElement("div");
    track.className = "bar-track";
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("div");
    fill.className = "bar-fill";
    fill.style.width = `${largest.get(unit) ? amount / largest.get(unit)! * 100 : 0}%`;
    track.append(fill);
    item.append(heading, track);
    return item;
  }));
}

function render(data: Dashboard) {
  renderCost(data.cost);
  for (const id of ["total", "running", "completed", "unsuccessful"] as const) {
    element(id).textContent = data[id].toLocaleString();
  }
  element("dashboard-empty").hidden = data.total !== 0 || data.partial;
  element("dashboard-charts").hidden = data.total === 0;
  element("duration").textContent = duration(data.medianMs);
  element("duration-note").textContent = `${data.durationSample} finished run(s) measured; ${data.excludedDurations} excluded for missing or invalid timestamps.`;
  const statusLabels: Record<string, string> = {
    RUNNING: "Running", COMPLETED: "Completed", FAILED: "Failed", CANCELLED: "Cancelled",
    TERMINATED: "Terminated", TIMED_OUT: "Timed out", OTHER: "Other / unknown",
  };
  bars("statuses", data.statuses.map(({ status, count }) => ({
    label: statusLabels[status] ?? status, count, status,
  })), data.total);
  bars("workflows", data.workflows, data.total);
  const timeline = element("timeline");
  timeline.replaceChildren();
  const max = Math.max(1, ...data.timeline.map((item) => item.count));
  for (const { start, count } of data.timeline) {
    const item = document.createElement("li");
    const value = document.createElement("span");
    value.textContent = String(count);
    const column = document.createElement("span");
    column.className = "timeline-column";
    column.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "timeline-bar";
    bar.style.height = `${count / max * 100}%`;
    column.append(bar);
    const date = document.createElement("span");
    date.className = "timeline-date";
    date.textContent = start;
    item.setAttribute("aria-label", `${start}: ${count} run${count === 1 ? "" : "s"}`);
    item.append(value, column, date);
    timeline.append(item);
  }
  element("timeline-note").textContent = `By start ${data.timelineUnit} (UTC); ${data.missingStarts} run(s) without a start time. Only periods with runs are shown.`;
  content.hidden = false;
  const warning = data.partial ? `Incomplete results: the scan or workflow identification was incomplete (${data.unknownWorkflows} unknown workflow(s)). ` : "";
  message.dataset.warning = String(data.partial);
  message.textContent = `${warning}Updated ${new Date(data.generatedAt).toLocaleTimeString()}.`;
}

async function refresh() {
  if (loading) return;
  loading = true;
  lastAttempt = Date.now();
  refreshButton.disabled = true;
  try {
    const response = await fetch("/api/dashboard", { cache: "no-store" });
    if (!response.ok) throw new Error("Dashboard unavailable");
    render(await response.json() as Dashboard);
  } catch {
    message.dataset.warning = "true";
    message.textContent = content.hidden ? "Statistics unavailable. Check that Temporal is running and try again."
      : "Refresh failed. Showing stale statistics; check that Temporal is running.";
  } finally {
    loading = false;
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", () => void refresh());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && Date.now() - lastAttempt >= 60000) void refresh();
});
setInterval(() => {
  if (!document.hidden && Date.now() - lastAttempt >= 60000) void refresh();
}, 1000);
void refresh();

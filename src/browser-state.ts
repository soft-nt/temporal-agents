import type { WorkflowType } from "./temporal/types.js";

export type SavedRun = {
  id: string;
  prompt: string;
  simulateFailure: boolean;
  type?: WorkflowType;
};

export type HistoryEntry = {
  id: string;
  type?: string;
  prompt?: string;
  simulateFailure?: boolean;
  status: string;
  startedAt?: string;
};

export type Page = {
  entries: HistoryEntry[];
  cursor?: string;
  next?: string;
  previous: (string | undefined)[];
  generation: number;
};

export function createPageState(): Record<"active" | "history", Page> {
  return {
    active: { entries: [], previous: [], generation: 0 },
    history: { entries: [], previous: [], generation: 0 },
  };
}

export function saveRun(storageKey: string, run?: SavedRun) {
  try {
    if (run) sessionStorage.setItem(storageKey, JSON.stringify(run));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current run still works if browser storage is unavailable.
  }
}

export function readRun(storageKey: string): SavedRun | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as SavedRun | null;
    return saved && typeof saved.id === "string" && typeof saved.prompt === "string" &&
      typeof saved.simulateFailure === "boolean" ? saved : undefined;
  } catch {
    return undefined;
  }
}

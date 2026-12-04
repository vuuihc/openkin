/** Project preferences shared by both list shells: sort mode, pins, archive, local recency. */

import {
  readFiniteNumberMap,
  readStorage,
  readStringList,
  writeStorage,
} from "./safeStorage";

export type ProjectSortMode = "active" | "created";

const SORT_KEY = "kin_project_sort_mode";
const PINNED_KEY = "kin_pinned_projects";
const ARCHIVED_KEY = "kin_archived_projects";
const INTERACT_KEY = "kin_project_last_interacted";
const SESSION_INTERACT_KEY = "kin_session_last_interacted";
const SESSION_INTERACT_MAX = 500;

const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) {
    try {
      l();
    } catch {
      // ignore listener errors
    }
  }
}

/** Subscribe to sort / pin / archive / last-interact changes. */
export function subscribeProjectSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function normCwd(cwd: string): string {
  return cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function getProjectSortMode(): ProjectSortMode {
  const v = readStorage("local", SORT_KEY);
  return v === "active" || v === "created" ? v : "active";
}

export function setProjectSortMode(mode: ProjectSortMode): void {
  writeStorage("local", SORT_KEY, mode);
  emit();
}

function writeList(key: string, list: string[]): void {
  writeStorage("local", key, JSON.stringify(list));
  emit();
}

/** Pinned project cwds. Order = pin rank. */
export function getPinnedProjects(): string[] {
  return readStringList("local", PINNED_KEY);
}

export function toggleProjectPinned(cwd: string): boolean {
  if (!cwd) return false;
  const key = normCwd(cwd);
  const list = getPinnedProjects();
  const idx = list.findIndex((p) => normCwd(p) === key);
  if (idx >= 0) {
    list.splice(idx, 1);
    writeList(PINNED_KEY, list);
    return false;
  }
  if (isProjectArchived(cwd)) setProjectArchived(cwd, false);
  list.push(cwd);
  writeList(PINNED_KEY, list);
  return true;
}

/** Archived (hidden from main sidebar) project cwds. */
export function getArchivedProjects(): string[] {
  return readStringList("local", ARCHIVED_KEY);
}

export function getProjectLastInteracted(): Record<string, number> {
  return readFiniteNumberMap("local", INTERACT_KEY, normCwd);
}

function isProjectArchived(cwd: string): boolean {
  const key = normCwd(cwd);
  return getArchivedProjects().some((p) => normCwd(p) === key);
}

function setProjectArchived(cwd: string, archived: boolean): void {
  if (!cwd) return;
  const key = normCwd(cwd);
  const list = getArchivedProjects();
  const idx = list.findIndex((p) => normCwd(p) === key);
  if (archived) {
    if (idx < 0) list.push(cwd);
    // Archiving clears pin so it does not reappear at top after restore surprises.
    const pins = getPinnedProjects();
    const filtered = pins.filter((p) => normCwd(p) !== key);
    if (filtered.length !== pins.length) {
      writeStorage("local", PINNED_KEY, JSON.stringify(filtered));
    }
  } else if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    return;
  }
  writeList(ARCHIVED_KEY, list);
}

export function archiveProject(cwd: string): void {
  setProjectArchived(cwd, true);
}

export function unarchiveProject(cwd: string): void {
  setProjectArchived(cwd, false);
}

export function touchProject(cwd: string, at = Date.now()): void {
  if (!cwd) return;
  const key = normCwd(cwd);
  const map = getProjectLastInteracted();
  if ((map[key] ?? 0) >= at) return;
  map[key] = at;
  writeStorage("local", INTERACT_KEY, JSON.stringify(map));
  emit();
}

export function touchSession(taskId: string, at = Date.now()): void {
  if (!taskId) return;
  let map = readFiniteNumberMap("local", SESSION_INTERACT_KEY);
  if ((map[taskId] ?? 0) >= at) return;
  map[taskId] = at;
  const entries = Object.entries(map);
  if (entries.length > SESSION_INTERACT_MAX) {
    entries.sort((a, b) => b[1] - a[1]);
    map = Object.fromEntries(entries.slice(0, SESSION_INTERACT_MAX));
  }
  writeStorage("local", SESSION_INTERACT_KEY, JSON.stringify(map));
  emit();
}

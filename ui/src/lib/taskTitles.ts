
import { useEffect, useState } from "react";
import { readStorageJson, writeStorage } from "./safeStorage";

const STORAGE_KEY = "kin_task_titles";
const EVENT = "kin:task-titles";

const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // A reader that throws must not stop the other surfaces updating.
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(EVENT));
  }
}

export function subscribeTaskTitles(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useLocalTaskTitles(): [
  Record<string, string>,
  (titles: Record<string, string>) => void,
] {
  const [titles, setTitles] = useState(getLocalTaskTitles);
  useEffect(() => subscribeTaskTitles(() => setTitles(getLocalTaskTitles())), []);
  return [titles, setTitles];
}

export function localTaskTitle(
  taskId: string | null | undefined,
  localTitles: Record<string, string>,
): string {
  if (!taskId) return "";
  return (localTitles[taskId] ?? "").trim();
}

/** Read the local titles. Anything unreadable is simply no overrides. */
export function getLocalTaskTitles(): Record<string, string> {
  const parsed = readStorageJson("local", STORAGE_KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const titles: Record<string, string> = {};
  for (const [taskId, title] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof title !== "string") continue;
    const trimmed = title.trim();
    if (trimmed) titles[taskId] = trimmed;
  }
  return titles;
}

export function setLocalTaskTitle(taskId: string, title: string): Record<string, string> {
  const next = { ...getLocalTaskTitles() };
  const trimmed = title.trim();
  if (trimmed) next[taskId] = trimmed;
  else delete next[taskId];
  // A rename must never break the list; the in-memory copy still answers.
  writeStorage("local", STORAGE_KEY, JSON.stringify(next));
  // Every mounted reader re-reads; the writer already has the returned map.
  emit();
  return next;
}

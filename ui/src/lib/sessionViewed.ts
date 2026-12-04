/** Client-only: which terminal sessions the user has already opened. */

import { readFiniteNumberMap, writeStorage } from "./safeStorage";

const STORAGE_KEY = "kin_session_viewed";
const EVENT = "kin:session-viewed";

type ViewedMap = Record<string, number>;

const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(EVENT));
  }
}

function readMap(): ViewedMap {
  return readFiniteNumberMap("local", STORAGE_KEY);
}

function writeMap(map: ViewedMap): void {
  writeStorage("local", STORAGE_KEY, JSON.stringify(map));
  emit();
}

/** Subscribe to viewed-state changes (same-tab + storage). */
export function subscribeSessionViewed(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) listener();
  };
  const onCustom = () => listener();
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, onCustom);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, onCustom);
  };
}

/** True when the user has opened this session after it finished. */
export function isSessionViewed(taskId: string): boolean {
  if (!taskId) return false;
  return readMap()[taskId] != null;
}

export function markSessionViewed(taskId: string, at = Date.now()): void {
  if (!taskId) return;
  const map = readMap();
  if (map[taskId] != null) return;
  map[taskId] = at;
  writeMap(map);
}

export function clearSessionViewed(taskId: string): void {
  if (!taskId) return;
  const map = readMap();
  if (map[taskId] == null) return;
  delete map[taskId];
  writeMap(map);
}

/** Snapshot for pure helpers / tests. */
export function getViewedSessionIds(): string[] {
  return Object.keys(readMap());
}

export function sessionStatusDotClass(status: string, viewed: boolean): string | null {
  if (status === "failed") return "bg-kin-red";
  if (status === "canceled") return null;
  if (status === "succeeded") {
    return viewed ? null : "bg-kin-green";
  }
  if (status === "waiting_approval") return "bg-kin-orange";
  // running | queued | …
  return "bg-kin-blue animate-pulse";
}

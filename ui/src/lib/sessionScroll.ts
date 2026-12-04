
import { readFiniteNumberMap, writeStorage } from "./safeStorage";

const STORAGE_KEY = "kin.sessionScroll.v1";
const MAX_ENTRIES = 40;

type ScrollMap = Record<string, number>;

function readMap(): ScrollMap {
  const out: ScrollMap = {};
  for (const [k, v] of Object.entries(readFiniteNumberMap("local", STORAGE_KEY))) {
    if (v >= 0) out[k] = v;
  }
  return out;
}

function writeMap(map: ScrollMap): void {
  writeStorage("local", STORAGE_KEY, JSON.stringify(map));
}

/** Last known scrollTop for a key, or null if never saved. */
export function getKeyedScroll(key: string): number | null {
  if (!key) return null;
  const v = readMap()[key];
  return typeof v === "number" ? v : null;
}

/** Persist scrollTop for a key (LRU-ish: drop oldest keys when oversized). */
export function setKeyedScroll(key: string, scrollTop: number): void {
  if (!key || !Number.isFinite(scrollTop) || scrollTop < 0) return;
  const map = readMap();
  // Re-insert so this key is treated as most recent when pruning.
  if (key in map) delete map[key];
  map[key] = Math.round(scrollTop);
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) {
      delete map[k];
    }
  }
  writeMap(map);
}

/** Last known scrollTop for a task, or null if never saved. */
export function getSessionScroll(taskId: string): number | null {
  return getKeyedScroll(taskId);
}

/** Persist scrollTop for a task. */
export function setSessionScroll(taskId: string, scrollTop: number): void {
  setKeyedScroll(taskId, scrollTop);
}

export function clearSessionScroll(taskId: string): void {
  if (!taskId) return;
  const map = readMap();
  if (!(taskId in map)) return;
  delete map[taskId];
  writeMap(map);
}

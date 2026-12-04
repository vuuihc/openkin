import { readStorageJson, writeStorage } from "./safeStorage";

const KEY = "kin_session_folds";

export function readSessionFolds(): Record<string, boolean> {
  const parsed = readStorageJson("local", KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "boolean" && k) out[k] = v;
  }
  return out;
}

export function setSessionFold(stateKey: string, open: boolean): void {
  const folds = readSessionFolds();
  folds[stateKey] = open;
  // A private window or a full quota loses the preference, not the list.
  writeStorage("local", KEY, JSON.stringify(folds));
}

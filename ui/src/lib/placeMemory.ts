
import { readStorageJson, writeStorage } from "./safeStorage";

const KEY = "kin_place_projects";

function read(): Record<string, string> {
  const parsed = readStorageJson("local", KEY);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [machine, cwd] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof cwd === "string" && cwd.trim()) out[machine] = cwd;
  }
  return out;
}

/** The project this machine last worked in, or "" when none is remembered. */
export function rememberedProject(machineId: string): string {
  const map = read();
  return Object.hasOwn(map, machineId) ? map[machineId] ?? "" : "";
}

/** Remember where this machine works. An empty cwd forgets the entry. */
export function rememberProject(machineId: string, cwd: string): void {
  const map = read();
  const path = cwd.trim();
  if (path) map[machineId] = path;
  else delete map[machineId];
  writeStorage("local", KEY, JSON.stringify(map));
}

import { type Machine } from "./devices";
import { readStorage, setOrRemoveStorage } from "./safeStorage";

const KEY = "kin_routines_device";

export const THIS_MACHINE = "self";

export function readRoutineDevice(): string {
  return readStorage("local", KEY) || "";
}

export function writeRoutineDevice(id: string): void {
  setOrRemoveStorage("local", KEY, id);
}

export function resolveRoutineDevice(machines: Machine[], saved: string): string {
  const wanted = saved.trim();
  if (wanted === THIS_MACHINE) return THIS_MACHINE;
  if (wanted && machines.some((m) => m.id === wanted && !m.isSelf)) return wanted;
  const other = machines.find((m) => !m.isSelf && m.online) ?? machines.find((m) => !m.isSelf);
  return other ? other.id : THIS_MACHINE;
}

export function routineDeviceForBadge(
  machines: Machine[],
  saved: string,
  loading: boolean,
  failed: boolean,
): string | null {
  if (loading) return null;
  return failed ? saved : resolveRoutineDevice(machines, saved);
}

/** Which machine record a remembered value names. */
export function machineForRoutineDevice(machines: Machine[], id: string): Machine | undefined {
  if (!id || id === THIS_MACHINE) return machines.find((m) => m.isSelf);
  return machines.find((m) => m.id === id);
}


import { readStringList, writeStorage } from "./safeStorage";

const STORAGE_KEY = "kin.sessionTabs.v1";

export const MAX_SESSION_TABS = 12;

export function openSessionTab(order: string[], taskId: string): string[] {
  if (!taskId || order.includes(taskId)) return order;
  const next = [...order, taskId];
  return next.length > MAX_SESSION_TABS ? next.slice(next.length - MAX_SESSION_TABS) : next;
}

/** The order without a tab. Closing one that is not open is a no-op. */
export function closeSessionTab(order: string[], taskId: string): string[] {
  if (!taskId || !order.includes(taskId)) return order;
  return order.filter((id) => id !== taskId);
}

export function moveSessionTab(order: string[], taskId: string, delta: number): string[] {
  const index = order.indexOf(taskId);
  if (index === -1 || order.length < 2 || delta === 0) return order;
  const target = (((index + delta) % order.length) + order.length) % order.length;
  const next = [...order];
  next.splice(index, 1);
  next.splice(target, 0, taskId);
  return next;
}

export function readSessionTabs(): string[] {
  const unique = Array.from(new Set(readStringList("local", STORAGE_KEY).filter(Boolean)));
  return unique.length > MAX_SESSION_TABS
    ? unique.slice(unique.length - MAX_SESSION_TABS)
    : unique;
}

export function writeSessionTabs(order: readonly string[]): void {
  writeStorage("local", STORAGE_KEY, JSON.stringify(order));
}

export function neighbourTab(order: string[], taskId: string): string | null {
  const index = order.indexOf(taskId);
  const rest = closeSessionTab(order, taskId);
  if (rest.length === 0) return null;
  if (index === -1) return rest[0] ?? null;
  return rest[Math.min(index, rest.length - 1)] ?? null;
}

export function tabStopId(order: string[], activeId: string | null): string | null {
  if (order.length === 0) return null;
  return activeId !== null && order.includes(activeId) ? activeId : (order[0] ?? null);
}

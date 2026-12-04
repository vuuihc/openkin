import { readStorage, removeStorage, writeStorage } from "./safeStorage";

const KEY = "kin.returnToRow";

export function rememberRowReturn(id: string): void {
  writeStorage("session", KEY, id);
}

/** The row to focus, once — reads and clears the mark. */
export function takeRowReturn(): string | null {
  const id = readStorage("session", KEY);
  removeStorage("session", KEY);
  return id || null;
}

export function consumeRowReturn(mark: string | null, root: ParentNode = document): string | null {
  if (!mark) return null;
  return focusRowFor(mark, root) ? null : mark;
}

/** Focus the list row for `id` if it is on screen. */
export function focusRowFor(id: string, root: ParentNode = document): boolean {
  const row = Array.from(root.querySelectorAll<HTMLElement>("[data-session-row]")).find(
    (element) => element.getAttribute("data-session-row") === id,
  );
  if (!row) return false;
  row.focus();
  return true;
}

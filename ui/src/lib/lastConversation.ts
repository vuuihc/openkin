import { readStorage, removeStorage, writeStorage } from "./safeStorage";

const KEY = "kin.lastConversation";

export function rememberLastConversation(id: string): void {
  writeStorage("local", KEY, id);
}

export function lastConversation(): string | null {
  return readStorage("local", KEY) || null;
}

/** Forget the stored id, or only if it still names `id`. */
export function forgetLastConversation(id?: string): void {
  if (id && lastConversation() !== id) return;
  removeStorage("local", KEY);
}

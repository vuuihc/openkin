/** Defensive Web Storage helpers for client-only persistence modules. */

export type StorageKind = "local" | "session";

function resolveStorage(kind: StorageKind): Storage | null {
  try {
    if (kind === "local") {
      return (
        globalThis.localStorage ??
        (typeof window !== "undefined" ? window.localStorage : undefined) ??
        null
      );
    }
    return (
      (typeof window !== "undefined" ? window.sessionStorage : undefined) ??
      globalThis.sessionStorage ??
      null
    );
  } catch {
    return null;
  }
}

export function readStorage(kind: StorageKind, key: string): string | null {
  try {
    return resolveStorage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStorage(kind: StorageKind, key: string, value: string): void {
  try {
    resolveStorage(kind)?.setItem(key, value);
  } catch {
    // ignore quota / blocked storage
  }
}

export function setOrRemoveStorage(kind: StorageKind, key: string, value: string): void {
  if (value) writeStorage(kind, key, value);
  else removeStorage(kind, key);
}

export function removeStorage(kind: StorageKind, key: string): void {
  try {
    resolveStorage(kind)?.removeItem(key);
  } catch {
    // ignore blocked storage
  }
}

export function readStorageJson(kind: StorageKind, key: string): unknown {
  const raw = readStorage(kind, key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function readStringList(kind: StorageKind, key: string): string[] {
  const parsed = readStorageJson(kind, key);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
}

export function readFiniteNumberMap(
  kind: StorageKind,
  key: string,
  normalizeKey?: (k: string) => string,
): Record<string, number> {
  const parsed = readStorageJson(kind, key);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v) && k) {
      out[normalizeKey ? normalizeKey(k) : k] = v;
    }
  }
  return out;
}

export function listStorageKeysWithPrefix(kind: StorageKind, prefix: string): string[] {
  const storage = resolveStorage(kind);
  if (!storage) return [];
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
  } catch {
    // ignore blocked storage
  }
  return keys;
}

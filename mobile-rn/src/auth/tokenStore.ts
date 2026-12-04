/** The one Keychain entry. Changing this name logs every installed phone out. */
export const SESSION_KEY = "kin.session";

export type NodeSession = { kind: "node"; origin: string; token: string };
export type HubSession = { kind: "hub"; origin: string; insecure?: true };
export type Session = NodeSession | HubSession;

export type SecureBackend = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};

let cached: SecureBackend | null = null;

export async function secureStoreBackend(): Promise<SecureBackend> {
  if (cached) return cached;
  const SecureStore = await import("expo-secure-store");
  cached = {
    getItemAsync: (key) => SecureStore.getItemAsync(key),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
    deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
  };
  return cached;
}

export async function readStoredSession(fresh = false): Promise<Session | null> {
  return readSession(await secureStoreBackend(), { fresh });
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isNodeOrigin(value: unknown): value is string {
  const parsed = parseUrl(value);
  return (
    parsed !== null &&
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.origin === (value as string).replace(/\/+$/, "")
  );
}

export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function isHubOrigin(value: unknown): value is string {
  if (!isNodeOrigin(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === "https:" || isLoopbackHost(parsed.hostname);
}

function isPlaintextHubOrigin(value: unknown): value is string {
  if (!isNodeOrigin(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname);
}

function normalizeSession(value: unknown): Session | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "hub") {
    const origin = record.origin;
    if (isHubOrigin(origin)) return { kind: "hub", origin };
    if (record.insecure === true && isPlaintextHubOrigin(origin)) {
      return { kind: "hub", origin, insecure: true };
    }
    return null;
  }
  if (record.kind !== undefined && record.kind !== "node") return null;
  if (!isNodeOrigin(record.origin)) return null;
  if (typeof record.token !== "string" || record.token.trim() === "") return null;
  return { kind: "node", origin: record.origin, token: record.token };
}

export function isSession(value: unknown): value is Session {
  return normalizeSession(value) !== null;
}

const writtenSessions = new WeakMap<SecureBackend, Session>();
const pendingReads = new WeakMap<SecureBackend, Promise<Session | null>>();
const storeGenerations = new WeakMap<SecureBackend, number>();

const bumpGeneration = (backend: SecureBackend): number => {
  const next = (storeGenerations.get(backend) ?? 0) + 1;
  storeGenerations.set(backend, next);
  return next;
};

export async function readSession(
  backend: SecureBackend,
  options?: { fresh?: boolean },
): Promise<Session | null> {
  const written = writtenSessions.get(backend);
  if (written !== undefined) return written;
  if (options?.fresh !== true) {
    const shared = pendingReads.get(backend);
    if (shared !== undefined) return shared;
  }
  const generation = storeGenerations.get(backend) ?? 0;
  const read = (async (): Promise<Session | null> => {
    const raw = await backend.getItemAsync(SESSION_KEY);
    if (raw === null) return null;
    try {
      return normalizeSession(JSON.parse(raw));
    } catch {
      return null;
    }
  })().then((session) =>
    (storeGenerations.get(backend) ?? 0) === generation
      ? session
      : (writtenSessions.get(backend) ?? null),
  );
  pendingReads.set(backend, read);
  try {
    return await read;
  } finally {
    if (pendingReads.get(backend) === read) pendingReads.delete(backend);
  }
}

export async function writeSession(session: Session, backend: SecureBackend): Promise<void> {
  writtenSessions.set(backend, session);
  pendingReads.delete(backend);
  bumpGeneration(backend);
  try {
    await backend.setItemAsync(SESSION_KEY, JSON.stringify(session));
  } catch (error) {
    if (writtenSessions.get(backend) === session) {
      writtenSessions.delete(backend);
      bumpGeneration(backend);
    }
    throw error;
  }
}

export async function clearSession(backend: SecureBackend): Promise<void> {
  writtenSessions.delete(backend);
  pendingReads.delete(backend);
  bumpGeneration(backend);
  await backend.deleteItemAsync(SESSION_KEY);
}

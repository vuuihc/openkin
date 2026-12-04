
/** The one Keychain entry. Changing this name logs every installed phone out. */
export const SESSION_KEY = "kin.session";

export type NodeSession = { kind: "node"; origin: string; token: string };
export type HubSession = { kind: "hub"; origin: string; insecure?: true };
export type Session = NodeSession | HubSession;

/** The three calls the auth core needs; tests inject an in-memory stand-in. */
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

/** A stored node origin must be a plain http(s) origin. */
export function isNodeOrigin(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "https:" || parsed.protocol === "http:") &&
    parsed.origin === value.replace(/\/+$/, "")
  );
}

/** A loopback host may use http; every other Hub must be https. */
export function isLoopbackHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

export function isHubOrigin(value: unknown): value is string {
  if (!isNodeOrigin(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === "https:" || isLoopbackHost(parsed.hostname);
}

/** A plaintext Hub origin off this machine: the cookie travels unencrypted. */
function isPlaintextHubOrigin(value: unknown): value is string {
  if (!isNodeOrigin(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname);
}

function tokenOf(record: Record<string, unknown>): string | null {
  return typeof record.token === "string" && record.token.trim() !== ""
    ? record.token
    : null;
}

export function isSession(value: unknown): value is Session {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.kind === "hub") {
    if (isHubOrigin(record.origin)) return true;
    return record.insecure === true && isPlaintextHubOrigin(record.origin);
  }
  if (record.kind !== undefined && record.kind !== "node") return false;
  return isNodeOrigin(record.origin) && tokenOf(record) !== null;
}

function normalizeSession(value: unknown): Session | null {
  if (!isSession(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "hub") {
    const origin = record.origin as string;
    return record.insecure === true && isPlaintextHubOrigin(origin)
      ? { kind: "hub", origin, insecure: true }
      : { kind: "hub", origin };
  }
  const token = tokenOf(record);
  return token === null
    ? null
    : { kind: "node", origin: record.origin as string, token };
}

const writtenSessions = new WeakMap<SecureBackend, Session>();

const pendingReads = new WeakMap<SecureBackend, Promise<Session | null>>();

const storeGenerations = new WeakMap<SecureBackend, number>();

function generationOf(backend: SecureBackend): number {
  return storeGenerations.get(backend) ?? 0;
}

function bumpGeneration(backend: SecureBackend): void {
  storeGenerations.set(backend, generationOf(backend) + 1);
}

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
  const generation = generationOf(backend);
  const read = readKeychain(backend).then((session) =>
    generationOf(backend) === generation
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

async function readKeychain(backend: SecureBackend): Promise<Session | null> {
  const raw = await backend.getItemAsync(SESSION_KEY);
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return normalizeSession(parsed);
}

export async function writeSession(
  session: Session,
  backend: SecureBackend,
): Promise<void> {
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

import { describe, expect, it } from "@jest/globals";
import { SESSION_KEY, clearSession, readSession, writeSession, type SecureBackend } from "./tokenStore";

const ORIGIN = "https://kin.example.com";
const NODE = { kind: "node", origin: ORIGIN, token: "device-token" } as const;

function countingStore() {
  const entries = new Map<string, string>();
  let reads = 0;
  const store: SecureBackend & { entries: Map<string, string> } = {
    entries,
    getItemAsync: async (key) => { reads += 1; return entries.get(key) ?? null; },
    setItemAsync: async (key, value) => { entries.set(key, value); },
    deleteItemAsync: async (key) => { entries.delete(key); },
  };
  return { store, reads: () => reads };
}

describe("R-rn-hub-signin token store", () => {
  it("R-rn-hub-signin: legacy entries default to node; hub round-trips without token", async () => {
    const { store } = countingStore();
    store.entries.set(SESSION_KEY, JSON.stringify({ origin: ORIGIN, token: "fixture-token-not-real" }));
    await expect(readSession(store)).resolves.toEqual({ kind: "node", origin: ORIGIN, token: "fixture-token-not-real" });

    await writeSession({ kind: "hub", origin: ORIGIN }, store);
    const raw = store.entries.get(SESSION_KEY) ?? "";
    expect(JSON.parse(raw)).toEqual({ kind: "hub", origin: ORIGIN });
    expect(raw).not.toContain("token");
    await expect(readSession(store)).resolves.toEqual({ kind: "hub", origin: ORIGIN });
  });

  it("R-rn-hub-signin: malformed entries read as null", async () => {
    const { store } = countingStore();
    for (const raw of [
      "{not json",
      JSON.stringify({ kind: "hub" }),
      JSON.stringify({ kind: "hub", origin: "http://kin.example.com" }),
      JSON.stringify({ kind: "node", origin: ORIGIN }),
      JSON.stringify({ kind: "node", origin: ORIGIN, token: "   " }),
      JSON.stringify({ kind: "elsewhere", origin: ORIGIN, token: "x" }),
    ]) {
      store.entries.set(SESSION_KEY, raw);
      await expect(readSession(store)).resolves.toBeNull();
    }
  });
});

describe("R-rn-session-read-stall token store", () => {
  it("KIN-MOBILE-001 R2: caches written session, coalesces concurrent reads, and clears cache", async () => {
    const s1 = countingStore();
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((r) => { releaseWrite = r; });
    const nativeWrite = s1.store.setItemAsync;
    s1.store.setItemAsync = async (k, v) => { await writeGate; return nativeWrite(k, v); };
    const write = writeSession(NODE, s1.store);
    await expect(readSession(s1.store)).resolves.toEqual(NODE);
    expect(s1.reads()).toBe(0);
    releaseWrite();
    await write;

    await clearSession(s1.store);
    await expect(readSession(s1.store)).resolves.toBeNull();
    expect(s1.reads()).toBe(1);

    const s2 = countingStore();
    let releaseRead!: () => void;
    const readGate = new Promise<void>((r) => { releaseRead = r; });
    const nativeRead = s2.store.getItemAsync;
    s2.store.getItemAsync = async (k) => { await readGate; return nativeRead(k); };
    const first = readSession(s2.store);
    const second = readSession(s2.store);
    releaseRead();
    await expect(Promise.all([first, second])).resolves.toEqual([null, null]);
    expect(s2.reads()).toBe(1);
  });

  it("KIN-MOBILE-001 R2: fresh read bypasses stalled Keychain call", async () => {
    const { store } = countingStore();
    const native = store.getItemAsync;
    let calls = 0;
    store.getItemAsync = async (k) => (++calls === 1 ? new Promise<string | null>(() => undefined) : native(k));
    store.entries.set(SESSION_KEY, JSON.stringify(NODE));

    void readSession(store);
    void readSession(store);
    expect(calls).toBe(1);
    const fresh = readSession(store, { fresh: true });
    expect(calls).toBe(2);
    await expect(fresh).resolves.toEqual(NODE);
  });
});

import { describe, expect, it } from "@jest/globals";
import {
  SESSION_KEY,
  clearSession,
  readSession,
  writeSession,
  type SecureBackend,
} from "./tokenStore";

function memoryStore(): SecureBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItemAsync: async (key) => entries.get(key) ?? null,
    setItemAsync: async (key, value) => {
      entries.set(key, value);
    },
    deleteItemAsync: async (key) => {
      entries.delete(key);
    },
  };
}

const ORIGIN = "https://kin.example.com";

describe("R-rn-hub-signin token store", () => {
  it("R-rn-hub-signin: an entry written before the union reads as a node session", async () => {
    const store = memoryStore();
    store.entries.set(
      SESSION_KEY,
      JSON.stringify({ origin: ORIGIN, token: "fixture-token-not-real" }),
    );

    await expect(readSession(store)).resolves.toEqual({
      kind: "node",
      origin: ORIGIN,
      token: "fixture-token-not-real",
    });
  });

  it("R-rn-hub-signin: a hub session round-trips with no token field", async () => {
    const store = memoryStore();

    await writeSession({ kind: "hub", origin: ORIGIN }, store);

    const raw = store.entries.get(SESSION_KEY) ?? "";
    expect(JSON.parse(raw)).toEqual({ kind: "hub", origin: ORIGIN });
    expect(raw).not.toContain("token");
    await expect(readSession(store)).resolves.toEqual({
      kind: "hub",
      origin: ORIGIN,
    });
  });

  it("R-rn-hub-signin: a malformed entry reads as no session", async () => {
    const store = memoryStore();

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

function countingStore(): {
  store: SecureBackend & { entries: Map<string, string> };
  reads: () => number;
} {
  const entries = new Map<string, string>();
  let reads = 0;
  return {
    store: {
      entries,
      getItemAsync: async (key) => {
        reads += 1;
        return entries.get(key) ?? null;
      },
      setItemAsync: async (key, value) => {
        entries.set(key, value);
      },
      deleteItemAsync: async (key) => {
        entries.delete(key);
      },
    },
    reads: () => reads,
  };
}

const NODE = { kind: "node", origin: ORIGIN, token: "device-token" } as const;

describe("R-rn-session-read-stall token store", () => {
  it("KIN-MOBILE-001 R2: a session written this run answers the next read without another Keychain call", async () => {
    const { store, reads } = countingStore();
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const nativeWrite = store.setItemAsync;
    store.setItemAsync = async (key, value) => {
      await writeGate;
      return nativeWrite(key, value);
    };

    const write = writeSession(NODE, store);
    await expect(readSession(store)).resolves.toEqual(NODE);
    expect(reads()).toBe(0);

    releaseWrite();
    await write;
  });

  it("KIN-MOBILE-001 R2: two concurrent reads share one Keychain call", async () => {
    const { store, reads } = countingStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const native = store.getItemAsync;
    store.getItemAsync = async (key) => {
      await gate;
      return native(key);
    };

    const first = readSession(store);
    const second = readSession(store);
    release();

    await expect(Promise.all([first, second])).resolves.toEqual([null, null]);
    // `native` is the counting call; the gate wrapper does not count itself.
    expect(reads()).toBe(1);
  });

  it("KIN-MOBILE-001 R2: a fresh read asks the Keychain again while the first read never answered", async () => {
    const { store } = countingStore();
    const native = store.getItemAsync;
    let calls = 0;
    store.getItemAsync = async (key) => {
      calls += 1;
      if (calls === 1) return await new Promise<string | null>(() => undefined);
      return native(key);
    };
    store.entries.set(SESSION_KEY, JSON.stringify(NODE));

    // A second plain read still joins the stalled one: one native call.
    void readSession(store);
    void readSession(store);
    expect(calls).toBe(1);

    const fresh = readSession(store, { fresh: true });
    expect(calls).toBe(2);

    await expect(fresh).resolves.toEqual(NODE);
  });

  it("KIN-MOBILE-001 R2: clearing a session forgets the written answer", async () => {
    const { store, reads } = countingStore();
    await writeSession(NODE, store);
    await expect(readSession(store)).resolves.toEqual(NODE);
    expect(reads()).toBe(0);

    await clearSession(store);

    await expect(readSession(store)).resolves.toBeNull();
    expect(reads()).toBe(1);
  });
});

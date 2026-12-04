import { describe, expect, it, jest } from "@jest/globals";
import type { Task } from "@ui/api/contract";
import { createPairing } from "./pairing";
import { SESSION_KEY, type SecureBackend } from "./tokenStore";

/**
 * KIN-MOBILE-001 R2 — the boot decision reads the Keychain, never the node.
 *
 * The splash used to wait for a full resume: Keychain, then `GET /api/tasks`,
 * then the list route repeated the same read. These cases pin the split: the
 * boot answer is what the Keychain holds, and only the later `resume` is the
 * authority on whether the token is still accepted.
 */

const ORIGIN = "https://kin.example.com";
const OLD_ORIGIN = "https://old.example.com";
const TOKEN = "boot-test-token";
const OLD_TOKEN = "boot-test-old-token";
const LINK = `${ORIGIN}/?token=${TOKEN}`;

const TASKS = [
  { id: "task-1", title: "Fixture conversation" },
  { id: "task-2", title: "Second fixture" },
] as unknown as Task[];

/** A stand-in for the one `expo-secure-store` entry. */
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

function response(status: number, body?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  } as unknown as Response;
}

function recordingFetch(
  reply: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const spy = jest.fn(async (input: string, init?: RequestInit) => {
    const call = { url: input, init: init ?? {} };
    calls.push(call);
    return reply(input, call.init);
  });
  return { impl: spy as unknown as typeof fetch, calls, spy };
}

/** The first Keychain read blocks until the test releases it; later ones answer. */
function heldReadStore(initial: string) {
  const entries = new Map<string, string>([[SESSION_KEY, initial]]);
  let release: (() => void) | null = null;
  const store: SecureBackend = {
    getItemAsync: (key) => {
      if (release === null) {
        return new Promise<string | null>((resolve) => {
          release = () => resolve(entries.get(key) ?? null);
        });
      }
      return Promise.resolve(entries.get(key) ?? null);
    },
    setItemAsync: async (key, value) => {
      entries.set(key, value);
    },
    deleteItemAsync: async (key) => {
      entries.delete(key);
    },
  };
  return {
    store,
    entries,
    readStarted: () => release !== null,
    release: () => release?.(),
  };
}

/** A Keychain call that never answers, even after the boot deadline. */
function wedgedStore() {
  const entries = new Map<string, string>();
  let release: (() => void) | null = null;
  const store: SecureBackend = {
    getItemAsync: () =>
      new Promise<string | null>((resolve) => {
        release = () =>
          resolve(
            JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }),
          );
      }),
    setItemAsync: async (key, value) => {
      entries.set(key, value);
    },
    deleteItemAsync: async (key) => {
      entries.delete(key);
    },
  };
  return { store, release: () => release?.() };
}

describe("KIN-MOBILE-001 R2 boot decision", () => {
  it("KIN-MOBILE-001 R2: the boot decision answers from the Keychain and never waits for the node", async () => {
    const store = memoryStore();
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }),
    );
    const { impl, spy } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const booted = await pairing.bootRoute();

    expect(booted).toMatchObject({
      route: "list",
      reason: "none",
      origin: ORIGIN,
      tasks: [],
    });
    // The boot decision is the Keychain's answer; the node is a later fact.
    expect(spy).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: a phone with no stored session boots to pairing without a request", async () => {
    const store = memoryStore();
    const { impl, spy } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const booted = await pairing.bootRoute();

    expect(booted).toMatchObject({
      route: "pairing",
      reason: "none",
      origin: null,
      tasks: [],
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: a token the node will reject still boots to the list and is retired by the later resume", async () => {
    const store = memoryStore();
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }),
    );
    const { impl, spy } = recordingFetch(() =>
      response(401, { error: "unauthorized" }),
    );
    const pairing = createPairing({ store, fetchImpl: impl });

    const booted = await pairing.bootRoute();

    // The fast boot never claims the token is valid: it is showing the list
    // shell, not an accepted session.
    expect(booted).toMatchObject({ route: "list", origin: ORIGIN });
    expect(spy).not.toHaveBeenCalled();

    // Expiry keeps its single authority: the resume discovers it, retires the
    // token, and clears the Keychain entry.
    const resumed = await pairing.resume();

    expect(resumed).toMatchObject({ route: "pairing", reason: "expired" });
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: a token retired earlier in the run never boots the list again", async () => {
    const store = memoryStore();
    const session = JSON.stringify({
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    });
    await store.setItemAsync(SESSION_KEY, session);
    const { impl, spy } = recordingFetch(() =>
      response(401, { error: "unauthorized" }),
    );
    const pairing = createPairing({ store, fetchImpl: impl });

    const retired = await pairing.resume();
    expect(retired).toMatchObject({ route: "pairing", reason: "expired" });

    // The Keychain delete failed, so the dead entry is still there: the boot
    // decision must answer the retirement, not replay a session already known
    // dead, and it still never asks the node.
    await store.setItemAsync(SESSION_KEY, session);
    const booted = await pairing.bootRoute();

    expect(booted).toMatchObject({ route: "pairing", reason: "expired" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: a boot answer that lands after a newer flow is dropped", async () => {
    const held = heldReadStore(
      JSON.stringify({ kind: "node", origin: OLD_ORIGIN, token: OLD_TOKEN }),
    );
    const { impl } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store: held.store, fetchImpl: impl });

    const booting = pairing.bootRoute();
    // Let the boot decision reach the Keychain and be held there.
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 0);
    });
    expect(held.readStarted()).toBe(true);

    // A newer flow owns the state before the Keychain answers.
    const paired = await pairing.pairWithLink(LINK);
    expect(paired).toMatchObject({ route: "list", origin: ORIGIN });
    expect(paired.tasks).toEqual(TASKS);

    // The boot's answer lands last: it must not overwrite the newer session
    // or repaint the list with the old origin and an empty page.
    held.release();
    const stale = await booting;

    expect(stale).toEqual(paired);
    expect(JSON.parse(held.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    });
  });

  it(
    "KIN-MOBILE-001 R2: a Keychain that never answers cannot pin the boot past its bound",
    async () => {
      const wedged = wedgedStore();
      const pairing = createPairing({ store: wedged.store, bootDeadlineMs: 50 });

      const started = Date.now();
      const booted = await pairing.bootRoute();
      const elapsed = Date.now() - started;

      // The bound is the transport's own 15 s in production; the test shrinks
      // it. The splash cannot outlive it on a wedged platform call.
      expect(elapsed).toBeLessThan(2_000);
      expect(booted).toMatchObject({ route: "pairing", reason: "none" });
    },
    5_000,
  );
});

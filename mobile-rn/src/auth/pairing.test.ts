import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { Task } from "@ui/api/contract";
import { redactToken } from "./pairingLink";
import { createPairing } from "./pairing";
import { SESSION_KEY, type SecureBackend } from "./tokenStore";

/**
 * KIN-MOBILE-001 R2 — pairing and the first list read.
 *
 * These are the four acceptance rows from the signed story, plus the retry
 * path for a node that cannot be reached. The auth core returns stable reason
 * codes only; R2b owns the sentences that map them.
 */

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";
const LINK = `${ORIGIN}/?token=${TOKEN}`;
const SECRET = "one-time-secret-not-real";
const QR_LINK = `${ORIGIN}/?token=${SECRET}&pairing=1`;
const DEVICE_TOKEN = "device-token-not-real";

const TASKS = [
  { id: "task-1", title: "Fixture conversation" },
  { id: "task-2", title: "Second fixture" },
] as unknown as Task[];

type Call = { url: string; init: RequestInit };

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
  const calls: Call[] = [];
  const spy = jest.fn(async (input: string, init?: RequestInit) => {
    const call = { url: input, init: init ?? {} };
    calls.push(call);
    return reply(input, call.init);
  });
  return { impl: spy as unknown as typeof fetch, calls, spy };
}

type Pending = { url: string; init: RequestInit; resolve: (r: Response) => void };

/**
 * The first `deferredCount` requests stay unanswered until the test resolves
 * them, so two flows can land out of order; later requests answer at once.
 */
function controlledFetch(deferredCount: number, later: () => Response) {
  const pending: Pending[] = [];
  const impl = jest.fn((input: string, init?: RequestInit) => {
    if (pending.length < deferredCount) {
      return new Promise<Response>((resolve) => {
        pending.push({ url: input, init: init ?? {}, resolve });
      });
    }
    return Promise.resolve(later());
  });
  return { impl: impl as unknown as typeof fetch, pending };
}

/** A host that accepts the connection and never answers, even when aborted. */
function silentFetch() {
  return jest.fn(
    (_input: string, _init?: RequestInit) => new Promise<Response>(() => {}),
  );
}

/** A 2xx whose headers arrive but whose body read never settles. */
function stallingBodyFetch() {
  return jest.fn(
    async (_input: string, _init?: RequestInit) =>
      ({
        ok: true,
        status: 200,
        json: () => new Promise<unknown>(() => {}),
      }) as unknown as Response,
  );
}

function header(call: Call, name: string): string | undefined {
  return (call.init.headers as Record<string, string> | undefined)?.[name];
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("KIN-MOBILE-001 R2 pairing", () => {
  it("KIN-MOBILE-001 R2: no stored session starts on the pairing entry, not the list", async () => {
    const store = memoryStore();
    const { impl, spy } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const resumed = await pairing.resume();
    const started = await pairing.startRoute();

    expect(resumed.route).toBe("pairing");
    expect(resumed.reason).toBe("none");
    expect(started.route).toBe("pairing");
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ["a link with no token", `${ORIGIN}/`, "no-token"],
    ["an empty token", `${ORIGIN}/?token=`, "empty-token"],
    ["an ftp link", `ftp://kin.example.com/?token=${TOKEN}`, "bad-link"],
    ["plain text", "not a link at all", "bad-link"],
  ] as const)(
    "KIN-MOBILE-001 R2: refuses %s without a request or a stored session",
    async (_label, raw, _reason) => {
      const store = memoryStore();
      const { impl, spy } = recordingFetch(() => response(200, TASKS));
      const pairing = createPairing({ store, fetchImpl: impl });

      const state = await pairing.pairWithLink(raw);

      // The parser rejects the link before anything is stored or sent.
      expect(state.route).toBe("pairing");
      expect(state.reason).toBe("rejected");
      expect(store.entries.get(SESSION_KEY)).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it("KIN-MOBILE-001 R2: a valid link stores the session and the first list read returns the tasks", async () => {
    const store = memoryStore();
    const { impl, calls } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(LINK);

    expect(paired.route).toBe("list");
    expect(paired.tasks).toEqual(TASKS);
    // One Keychain entry holds the origin and the token together.
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    });
    expect(calls[0].url).toBe(`${ORIGIN}/api/tasks?page=1&limit=20`);
    expect(header(calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);

    const started = await pairing.startRoute();
    expect(started.route).toBe("list");
    expect(started.tasks).toEqual(TASKS);
  });

  it("KIN-MOBILE-001 R2: a 401 marks the stored session expired and is not retried on resume", async () => {
    const store = memoryStore();
    const { impl, spy } = recordingFetch(() => response(401, { error: "unauthorized" }));
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(LINK);

    expect(paired.route).toBe("pairing");
    expect(paired.reason).toBe("expired");
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    const resumed = await pairing.resume();

    expect(resumed.route).toBe("pairing");
    expect(resumed.reason).toBe("expired");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: a 401 on resume retires the stored session and is not retried", async () => {
    const store = memoryStore();
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ origin: ORIGIN, token: TOKEN }),
    );
    const { impl, spy } = recordingFetch(() => response(401, { error: "unauthorized" }));
    const pairing = createPairing({ store, fetchImpl: impl });

    const resumed = await pairing.resume();

    expect(resumed.route).toBe("pairing");
    expect(resumed.reason).toBe("expired");
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    const again = await pairing.resume();

    expect(again.route).toBe("pairing");
    expect(again.reason).toBe("expired");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  const unreachableReplies: Array<[string, () => Response]> = [
    ["a 500", () => response(500, { error: "boom" })],
    [
      "a network failure",
      () => {
        throw new TypeError("Network request failed");
      },
    ],
  ];

  it.each(unreachableReplies)(
    "KIN-MOBILE-001 R2: a stored session survives %s on resume",
    async (_label, reply) => {
      const store = memoryStore();
      await store.setItemAsync(
        SESSION_KEY,
        JSON.stringify({ origin: ORIGIN, token: TOKEN }),
      );
      const { impl } = recordingFetch(reply);
      const pairing = createPairing({ store, fetchImpl: impl });

      const resumed = await pairing.resume();

      // The node is silent, not the token: stay on the list and keep the entry
      // exactly as it was stored (a legacy entry has no `kind` and reads back
      // as a node session).
      expect(resumed.route).toBe("list");
      expect(resumed.reason).toBe("unreachable");
      expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
        origin: ORIGIN,
        token: TOKEN,
      });
    },
  );

  it("R-rn-offline-cause: a stored session read while the phone is offline stays on the list", async () => {
    const store = memoryStore();
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ origin: ORIGIN, token: TOKEN }),
    );
    const { impl } = recordingFetch(() => {
      throw new TypeError("Network request failed");
    });
    const pairing = createPairing({
      store,
      fetchImpl: impl,
      networkProbe: async () => ({ isConnected: false }),
    });

    const resumed = await pairing.resume();

    // The token is still good: a boot read on a phone with no radio is a
    // disconnected list, not a rejected session that sends the owner back to
    // pairing.
    expect(resumed.route).toBe("list");
    expect(resumed.reason).toBe("offline");
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      origin: ORIGIN,
      token: TOKEN,
    });
  });

  it("KIN-MOBILE-001 R2: a ?pairing=1 secret is exchanged for a device token before the list read", async () => {
    const store = memoryStore();
    const { impl, calls } = recordingFetch((url) =>
      url.endsWith("/api/pairing/exchange")
        ? response(200, { token: DEVICE_TOKEN })
        : response(200, TASKS),
    );
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(QR_LINK);

    expect(calls[0].url).toBe(`${ORIGIN}/api/pairing/exchange`);
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ secret: SECRET });
    // The one-time secret is never sent as a bearer token.
    expect(header(calls[0], "Authorization")).toBeUndefined();

    expect(calls[1].url).toBe(`${ORIGIN}/api/tasks?page=1&limit=20`);
    expect(header(calls[1], "Authorization")).toBe(`Bearer ${DEVICE_TOKEN}`);

    expect(paired.route).toBe("list");
    expect(paired.reason).toBe("none");
    expect(paired.tasks).toEqual(TASKS);
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: DEVICE_TOKEN,
    });
  });

  it("KIN-MOBILE-001 R2: a consumed secret is recovered with the recovery header", async () => {
    const store = memoryStore();
    const { impl, calls } = recordingFetch((url, init) => {
      if (!url.endsWith("/api/pairing/exchange")) return response(200, TASKS);
      const headers = init.headers as Record<string, string>;
      return headers["X-Kin-Pairing-Recovery"] === "1"
        ? response(200, { token: DEVICE_TOKEN })
        : response(401, { error: "pairing secret already used" });
    });
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(QR_LINK);

    expect(calls).toHaveLength(3);
    expect(header(calls[0], "X-Kin-Pairing-Recovery")).toBeUndefined();
    expect(header(calls[1], "X-Kin-Pairing-Recovery")).toBe("1");
    expect(header(calls[2], "Authorization")).toBe(`Bearer ${DEVICE_TOKEN}`);
    expect(paired.route).toBe("list");
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: DEVICE_TOKEN,
    });
  });

  it("KIN-MOBILE-001 R2: a refused exchange keeps the owner on pairing and writes nothing", async () => {
    const store = memoryStore();
    const { impl } = recordingFetch(() =>
      response(401, { error: "pairing secret invalid" }),
    );
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(QR_LINK);

    expect(paired.route).toBe("pairing");
    expect(paired.reason).toBe("expired");
    expect(paired.origin).toBe(ORIGIN);
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();
  });

  it("KIN-MOBILE-001 R2: a late 401 from a superseded pairing does not retire the newer session", async () => {
    const store = memoryStore();
    const { impl, pending } = controlledFetch(2, () => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const superseded = pairing.pairWithLink(
      `https://old.example.com/?token=old-token`,
    );
    const latest = pairing.pairWithLink(LINK);
    expect(pending).toHaveLength(2);

    pending[1].resolve(response(200, TASKS));
    const paired = await latest;
    expect(paired.route).toBe("list");
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    });

    // The older call's answer lands last: it must not clear or overwrite the
    // newer session, and it must not flash a retired pairing state.
    pending[0].resolve(response(401, { error: "unauthorized" }));
    const stale = await superseded;

    expect(stale.route).toBe("list");
    expect(stale.reason).toBe("none");
    expect(stale.tasks).toEqual(TASKS);
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    });

    // A real boot still reads the newer session instead of reporting expired.
    const resumed = await pairing.resume();
    expect(resumed.route).toBe("list");
    expect(resumed.reason).toBe("none");
  });

  it("R-rn-hub-signin: a Hub sign-in clears an earlier node retirement, so the next boot lands on the list", async () => {
    const HUB = "https://hub.example.com";
    const store = memoryStore();
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }),
    );
    const { impl, calls } = recordingFetch((url) =>
      url.startsWith(`${HUB}/api/tasks`)
        ? response(200, TASKS)
        : response(401, { error: "unauthorized" }),
    );
    const pairing = createPairing({ store, fetchImpl: impl });

    // The old node token is refused on boot and retired for good.
    const retired = await pairing.resume();
    expect(retired.route).toBe("pairing");
    expect(retired.reason).toBe("expired");
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    // The pair screen's Hub sign-in then writes its own session and clears
    // the retirement before `router.replace("/list")`.
    await store.setItemAsync(
      SESSION_KEY,
      JSON.stringify({ kind: "hub", origin: HUB }),
    );
    pairing.clearRetired();

    const booted = await pairing.resume();
    expect(booted.route).toBe("list");
    expect(booted.reason).toBe("none");
    expect(booted.origin).toBe(HUB);
    expect(
      calls.filter((call) => call.url.startsWith(`${HUB}/api/tasks`)),
    ).toHaveLength(1);
  });

  it("KIN-MOBILE-001 R2: the token never appears in the URL, the result, or a log line", async () => {
    const logged: string[] = [];
    const record = (...parts: unknown[]): void => {
      logged.push(parts.map((part) => String(part)).join(" "));
    };
    jest.spyOn(console, "log").mockImplementation(record);
    jest.spyOn(console, "info").mockImplementation(record);
    jest.spyOn(console, "warn").mockImplementation(record);
    jest.spyOn(console, "error").mockImplementation(record);

    const store = memoryStore();
    const { impl, calls } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const state = await pairing.pairWithLink(LINK);

    expect(Object.keys(state)).not.toContain("token");
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(redactToken(LINK)).toBe(ORIGIN);
    expect(redactToken(LINK)).not.toContain(TOKEN);
    expect(calls[0].url).not.toContain("token=");
    expect(calls[0].url).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("KIN-MOBILE-001 R2: an unreachable node keeps the typed link usable for a retry", async () => {
    const store = memoryStore();
    const { impl, calls } = recordingFetch(() => {
      throw new TypeError("Network request failed");
    });
    const pairing = createPairing({ store, fetchImpl: impl });

    const first = await pairing.pairWithLink(LINK);

    expect(first.route).toBe("pairing");
    expect(first.reason).toBe("unreachable");
    expect(first.origin).toBe(ORIGIN);
    expect(first.display).toBe(ORIGIN);
    // An unproven token is not written to the Keychain.
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    const retried = await pairing.pairWithLink(LINK);

    expect(retried.reason).toBe("unreachable");
    expect(calls).toHaveLength(2);
  });

  it("R-rn-offline-cause: a device-offline pairing attempt stays retryable and does not land on the list", async () => {
    const store = memoryStore();
    let attempt = 0;
    const { impl } = recordingFetch(() => {
      attempt += 1;
      if (attempt === 1) throw new TypeError("Network request failed");
      return response(200, TASKS);
    });
    const pairing = createPairing({
      store,
      fetchImpl: impl,
      networkProbe: async () => ({ isConnected: false }),
    });

    const first = await pairing.pairWithLink(LINK);

    // The phone, not the link, is what failed: stay on the connect screen,
    // keep the typed link, and never write an unproven token.
    expect(first.route).toBe("pairing");
    expect(first.reason).toBe("offline");
    expect(first.origin).toBe(ORIGIN);
    expect(first.display).toBe(ORIGIN);
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    // The radio came back: the same link, without retyping, lands on the list.
    const retried = await pairing.pairWithLink(LINK);

    expect(retried.route).toBe("list");
    expect(retried.reason).toBe("none");
    expect(store.entries.get(SESSION_KEY)).toBeDefined();
  });
});

/**
 * R-rn-pair-settle — one app-level deadline over the whole pairing attempt.
 *
 * A node that accepts the connection and then never answers (or answers with
 * headers and stalls the body) used to leave the connect screen on
 * 「正在连接这台设备」 for 30 s or forever: two 15 s exchange attempts stacked,
 * and the body read was not covered by either. Every case here settles on
 * `unreachable` and leaves the typed link for a retry.
 */
describe("KIN-MOBILE-001 R2 pairing deadline", () => {
  it(
    "KIN-MOBILE-001 R2: a re-pair whose exchange never answers settles at the pairing deadline",
    async () => {
      const store = memoryStore();
      const impl = silentFetch();
      const pairing = createPairing({
        store,
        fetchImpl: impl as unknown as typeof fetch,
        deadlineMs: 50,
      });

      const started = Date.now();
      const state = await pairing.pairWithLink(QR_LINK);
      const elapsed = Date.now() - started;

      expect(state).toMatchObject({
        route: "pairing",
        reason: "unreachable",
        origin: ORIGIN,
        display: ORIGIN,
      });
      expect(elapsed).toBeLessThan(2_000);
      // An unproven exchange never reaches the Keychain.
      expect(store.entries.get(SESSION_KEY)).toBeUndefined();
      // The deadline aborted the in-flight request, not just the screen.
      const init = (impl.mock.calls[0] as [string, RequestInit])[1];
      expect(init.signal?.aborted).toBe(true);
    },
    5_000,
  );

  it(
    "KIN-MOBILE-001 R2: a body that stalls after headers cannot outlive the pairing deadline",
    async () => {
      const store = memoryStore();
      const impl = stallingBodyFetch();
      const pairing = createPairing({
        store,
        fetchImpl: impl as unknown as typeof fetch,
        deadlineMs: 50,
      });

      const state = await pairing.pairWithLink(LINK);

      expect(state).toMatchObject({ route: "pairing", reason: "unreachable" });
      expect(store.entries.get(SESSION_KEY)).toBeUndefined();
    },
    5_000,
  );

  it(
    "KIN-MOBILE-001 R2: an older pairing that hits its deadline never clears a newer session",
    async () => {
      const store = memoryStore();
      const { impl, pending } = controlledFetch(2, () => response(200, TASKS));
      const pairing = createPairing({
        store,
        fetchImpl: impl,
        deadlineMs: 50,
      });

      const superseded = pairing.pairWithLink(QR_LINK);
      const latest = pairing.pairWithLink(LINK);
      expect(pending).toHaveLength(2);

      pending[1].resolve(response(200, TASKS));
      const paired = await latest;
      expect(paired.route).toBe("list");

      // The older flow's deadline fires while the newer flow owns the state.
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 120);
      });
      const stale = await superseded;

      expect(stale.route).toBe("list");
      expect(stale.reason).toBe("none");
      expect(stale.tasks).toEqual(TASKS);
      expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
        kind: "node",
        origin: ORIGIN,
        token: TOKEN,
      });
    },
    5_000,
  );

  it(
    "KIN-MOBILE-001 R2: a retry after the pairing deadline still pairs",
    async () => {
      const store = memoryStore();
      let first = true;
      const impl = jest.fn((input: string) => {
        if (first) {
          first = false;
          return new Promise<Response>(() => {});
        }
        return Promise.resolve(
          input.endsWith("/api/pairing/exchange")
            ? response(200, { token: DEVICE_TOKEN })
            : response(200, TASKS),
        );
      });
      const pairing = createPairing({
        store,
        fetchImpl: impl as unknown as typeof fetch,
        deadlineMs: 50,
      });

      const stalled = await pairing.pairWithLink(QR_LINK);
      expect(stalled.reason).toBe("unreachable");

      // The deadline is per attempt: it leaves no stale abort or poisoned
      // generation behind for the owner's next tap.
      const paired = await pairing.pairWithLink(QR_LINK);

      expect(paired.route).toBe("list");
      expect(paired.tasks).toEqual(TASKS);
      expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "null")).toEqual({
        kind: "node",
        origin: ORIGIN,
        token: DEVICE_TOKEN,
      });
    },
    5_000,
  );

  it(
    "KIN-MOBILE-001 R2: a late exchange after the pairing deadline cannot pair or write the Keychain",
    async () => {
      const store = memoryStore();
      const releases: Array<(answer: Response) => void> = [];
      const impl = jest.fn((input: string) => {
        if (input.endsWith("/api/pairing/exchange")) {
          return new Promise<Response>((resolve) => {
            releases.push(resolve);
          });
        }
        return Promise.resolve(response(200, TASKS));
      });
      const pairing = createPairing({
        store,
        fetchImpl: impl as unknown as typeof fetch,
        deadlineMs: 50,
      });

      const settled = await pairing.pairWithLink(QR_LINK);
      expect(settled).toMatchObject({ route: "pairing", reason: "unreachable" });

      // The node finally answers after the screen settled: the late 2xx must
      // not write a session or repaint the settled state (AGENTS.md §11).
      expect(releases).toHaveLength(1);
      releases[0](response(200, { token: DEVICE_TOKEN }));
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 20);
      });

      expect(store.entries.get(SESSION_KEY)).toBeUndefined();
    },
    5_000,
  );
});

describe("R-rn-hub-signin hub expiry", () => {
  it("R-rn-hub-signin: a 401 on a Hub read retires the session and keeps the origin", async () => {
    const store = memoryStore();
    store.entries.set(
      SESSION_KEY,
      JSON.stringify({ kind: "hub", origin: ORIGIN }),
    );
    const fetch = recordingFetch(() => response(401, {}));
    const core = createPairing({ store, fetchImpl: fetch.impl });

    const next = await core.resume();

    expect(next.route).toBe("pairing");
    expect(next.reason).toBe("expired");
    expect(next.origin).toBe(ORIGIN);
    expect(store.entries.has(SESSION_KEY)).toBe(false);
    // The read carried the cookie, never a bearer.
    const headers = fetch.calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(fetch.calls[0].init.credentials).toBe("include");
  });
});

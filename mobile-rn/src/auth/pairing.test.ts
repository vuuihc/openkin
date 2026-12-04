import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { Task } from "@ui/api/contract";
import { redactToken } from "./pairingLink";
import { createPairing } from "./pairing";
import { SESSION_KEY, type SecureBackend } from "./tokenStore";

const ORIGIN = "https://kin.example.com";
const OLD_ORIGIN = "https://old.example.com";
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

function memoryStore(seed?: string): SecureBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>(seed ? [[SESSION_KEY, seed]] : []);
  return {
    entries,
    getItemAsync: async (k) => entries.get(k) ?? null,
    setItemAsync: async (k, v) => { entries.set(k, v); },
    deleteItemAsync: async (k) => { entries.delete(k); },
  };
}

const response = (status: number, body?: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  }) as unknown as Response;

function recordingFetch(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const spy = jest.fn(async (input: string, init?: RequestInit) => {
    const call = { url: input, init: init ?? {} };
    calls.push(call);
    return reply(input, call.init);
  });
  return { impl: spy as unknown as typeof fetch, calls, spy };
}

function controlledFetch(deferredCount: number, later: () => Response) {
  const pending: Array<{ url: string; init: RequestInit; resolve: (r: Response) => void }> = [];
  const impl = jest.fn((input: string, init?: RequestInit) =>
    pending.length < deferredCount
      ? new Promise<Response>((resolve) => { pending.push({ url: input, init: init ?? {}, resolve }); })
      : Promise.resolve(later()),
  );
  return { impl: impl as unknown as typeof fetch, pending };
}

const header = (call: Call, name: string): string | undefined =>
  (call.init.headers as Record<string, string> | undefined)?.[name];
const savedSession = (entries: Map<string, string>): unknown =>
  JSON.parse(entries.get(SESSION_KEY) ?? "null");

afterEach(() => { jest.restoreAllMocks(); });

describe("KIN-MOBILE-001 R2 pairing", () => {
  it("KIN-MOBILE-001 R2: no stored session starts on pairing entry without network calls", async () => {
    const store = memoryStore();
    const { impl, spy } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });
    expect(await pairing.resume()).toMatchObject({ route: "pairing", reason: "none" });
    expect((await pairing.startRoute()).route).toBe("pairing");
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ["no token", `${ORIGIN}/`],
    ["empty token", `${ORIGIN}/?token=`],
    ["ftp scheme", `ftp://kin.example.com/?token=${TOKEN}`],
    ["plain text", "not a link at all"],
  ] as const)("KIN-MOBILE-001 R2: refuses %s without request or stored session", async (_label, raw) => {
    const store = memoryStore();
    const { impl, spy } = recordingFetch(() => response(200, TASKS));
    const state = await createPairing({ store, fetchImpl: impl }).pairWithLink(raw);
    expect(state).toMatchObject({ route: "pairing", reason: "rejected" });
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: valid link stores session and loads tasks", async () => {
    const store = memoryStore();
    const { impl, calls } = recordingFetch(() => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const paired = await pairing.pairWithLink(LINK);
    expect(paired).toMatchObject({ route: "list", tasks: TASKS });
    expect(savedSession(store.entries)).toEqual({ kind: "node", origin: ORIGIN, token: TOKEN });
    expect(calls[0].url).toBe(`${ORIGIN}/api/tasks?page=1&limit=20`);
    expect(header(calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(await pairing.startRoute()).toMatchObject({ route: "list", tasks: TASKS });
  });

  it("KIN-MOBILE-001 R2: 401 on pair or resume retires session without retry", async () => {
    const s1 = memoryStore();
    const f1 = recordingFetch(() => response(401, { error: "unauthorized" }));
    const p1 = createPairing({ store: s1, fetchImpl: f1.impl });
    expect(await p1.pairWithLink(LINK)).toMatchObject({ route: "pairing", reason: "expired" });
    expect(s1.entries.get(SESSION_KEY)).toBeUndefined();
    expect(await p1.resume()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(f1.spy).toHaveBeenCalledTimes(1);

    const s2 = memoryStore(JSON.stringify({ origin: ORIGIN, token: TOKEN }));
    const f2 = recordingFetch(() => response(401, { error: "unauthorized" }));
    const p2 = createPairing({ store: s2, fetchImpl: f2.impl });
    expect(await p2.resume()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(s2.entries.get(SESSION_KEY)).toBeUndefined();
    expect(await p2.resume()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(f2.spy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a 500", () => response(500, { error: "boom" }), undefined, "unreachable"],
    ["a network failure", () => { throw new TypeError("Network request failed"); }, undefined, "unreachable"],
    ["device offline", () => { throw new TypeError("Network request failed"); }, async () => ({ isConnected: false }), "offline"],
  ] as const)("KIN-MOBILE-001 R2: stored session survives %s on resume", async (_label, reply, networkProbe, reason) => {
    const store = memoryStore(JSON.stringify({ origin: ORIGIN, token: TOKEN }));
    const { impl } = recordingFetch(reply);
    const resumed = await createPairing({
      store, fetchImpl: impl, ...(networkProbe ? { networkProbe } : {}),
    }).resume();
    expect(resumed).toMatchObject({ route: "list", reason });
    expect(savedSession(store.entries)).toEqual({ origin: ORIGIN, token: TOKEN });
  });

  it("KIN-MOBILE-001 R2: ?pairing=1 secret exchanges for device token and recovers consumed secret", async () => {
    const s1 = memoryStore();
    const f1 = recordingFetch((url) =>
      url.endsWith("/api/pairing/exchange") ? response(200, { token: DEVICE_TOKEN }) : response(200, TASKS),
    );
    const paired = await createPairing({ store: s1, fetchImpl: f1.impl }).pairWithLink(QR_LINK);
    expect(f1.calls[0].url).toBe(`${ORIGIN}/api/pairing/exchange`);
    expect(f1.calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(f1.calls[0].init.body))).toEqual({ secret: SECRET });
    expect(header(f1.calls[0], "Authorization")).toBeUndefined();
    expect(header(f1.calls[1], "Authorization")).toBe(`Bearer ${DEVICE_TOKEN}`);
    expect(paired).toMatchObject({ route: "list", reason: "none", tasks: TASKS });
    expect(savedSession(s1.entries)).toEqual({ kind: "node", origin: ORIGIN, token: DEVICE_TOKEN });

    const s2 = memoryStore();
    const f2 = recordingFetch((url, init) => {
      if (!url.endsWith("/api/pairing/exchange")) return response(200, TASKS);
      return (init.headers as Record<string, string>)["X-Kin-Pairing-Recovery"] === "1"
        ? response(200, { token: DEVICE_TOKEN })
        : response(401, { error: "pairing secret already used" });
    });
    const recovered = await createPairing({ store: s2, fetchImpl: f2.impl }).pairWithLink(QR_LINK);
    expect(f2.calls).toHaveLength(3);
    expect(header(f2.calls[0], "X-Kin-Pairing-Recovery")).toBeUndefined();
    expect(header(f2.calls[1], "X-Kin-Pairing-Recovery")).toBe("1");
    expect(header(f2.calls[2], "Authorization")).toBe(`Bearer ${DEVICE_TOKEN}`);
    expect(recovered.route).toBe("list");

    const s3 = memoryStore();
    const refused = await createPairing({
      store: s3,
      fetchImpl: recordingFetch(() => response(401, { error: "pairing secret invalid" })).impl,
    }).pairWithLink(QR_LINK);
    expect(refused).toMatchObject({ route: "pairing", reason: "expired", origin: ORIGIN });
    expect(s3.entries.get(SESSION_KEY)).toBeUndefined();
  });

  it("KIN-MOBILE-001 R2: late 401 from superseded pairing does not retire newer session", async () => {
    const store = memoryStore();
    const { impl, pending } = controlledFetch(2, () => response(200, TASKS));
    const pairing = createPairing({ store, fetchImpl: impl });

    const superseded = pairing.pairWithLink("https://old.example.com/?token=old-token");
    const latest = pairing.pairWithLink(LINK);
    expect(pending).toHaveLength(2);
    pending[1].resolve(response(200, TASKS));
    expect((await latest).route).toBe("list");

    pending[0].resolve(response(401, { error: "unauthorized" }));
    expect(await superseded).toMatchObject({ route: "list", reason: "none", tasks: TASKS });
    expect(savedSession(store.entries)).toEqual({ kind: "node", origin: ORIGIN, token: TOKEN });
    expect(await pairing.resume()).toMatchObject({ route: "list", reason: "none" });
  });

  it("R-rn-hub-signin: Hub sign-in clears node retirement; Hub 401 retires session and keeps origin", async () => {
    const HUB = "https://hub.example.com";
    const store = memoryStore(JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }));
    const { impl, calls } = recordingFetch((url) =>
      url.startsWith(`${HUB}/api/tasks`) ? response(200, TASKS) : response(401, { error: "unauthorized" }),
    );
    const pairing = createPairing({ store, fetchImpl: impl });
    expect(await pairing.resume()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    await store.setItemAsync(SESSION_KEY, JSON.stringify({ kind: "hub", origin: HUB }));
    pairing.clearRetired();
    expect(await pairing.resume()).toMatchObject({ route: "list", reason: "none", origin: HUB });
    expect(calls.filter((c) => c.url.startsWith(`${HUB}/api/tasks`))).toHaveLength(1);

    const hubStore = memoryStore(JSON.stringify({ kind: "hub", origin: ORIGIN }));
    const hubFetch = recordingFetch(() => response(401, {}));
    const expired = await createPairing({ store: hubStore, fetchImpl: hubFetch.impl }).resume();
    expect(expired).toMatchObject({ route: "pairing", reason: "expired", origin: ORIGIN });
    expect(hubStore.entries.has(SESSION_KEY)).toBe(false);
    expect(header(hubFetch.calls[0], "Authorization")).toBeUndefined();
    expect(hubFetch.calls[0].init.credentials).toBe("include");
  });

  it("KIN-MOBILE-001 R2: token never appears in URL, result, or logs; failed pairing stays retryable", async () => {
    const logged: string[] = [];
    const record = (...parts: unknown[]) => { logged.push(parts.map(String).join(" ")); };
    for (const m of ["log", "info", "warn", "error"] as const) jest.spyOn(console, m).mockImplementation(record);

    const store = memoryStore();
    const { impl, calls } = recordingFetch(() => response(200, TASKS));
    const state = await createPairing({ store, fetchImpl: impl }).pairWithLink(LINK);
    expect(Object.keys(state)).not.toContain("token");
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(redactToken(LINK)).toBe(ORIGIN);
    expect(calls[0].url).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);

    const retryStore = memoryStore();
    let attempt = 0;
    const retryFetch = recordingFetch(() => {
      if (++attempt <= 2) throw new TypeError("Network request failed");
      return response(200, TASKS);
    });
    const retryPairing = createPairing({ store: retryStore, fetchImpl: retryFetch.impl });
    expect(await retryPairing.pairWithLink(LINK)).toMatchObject({
      route: "pairing", reason: "unreachable", origin: ORIGIN, display: ORIGIN,
    });
    expect(retryStore.entries.get(SESSION_KEY)).toBeUndefined();

    const offlineStore = memoryStore();
    let offAttempt = 0;
    const offPairing = createPairing({
      store: offlineStore,
      fetchImpl: recordingFetch(() => {
        if (++offAttempt === 1) throw new TypeError("Network request failed");
        return response(200, TASKS);
      }).impl,
      networkProbe: async () => ({ isConnected: false }),
    });
    expect(await offPairing.pairWithLink(LINK)).toMatchObject({
      route: "pairing", reason: "offline", origin: ORIGIN, display: ORIGIN,
    });
    expect(offlineStore.entries.get(SESSION_KEY)).toBeUndefined();
    expect(await offPairing.pairWithLink(LINK)).toMatchObject({ route: "list", reason: "none" });
    expect(offlineStore.entries.get(SESSION_KEY)).toBeDefined();
  });
});

describe("KIN-MOBILE-001 R2 pairing deadline", () => {
  it("KIN-MOBILE-001 R2: silent exchange or stalling body settles at deadline and aborts signal", async () => {
    const s1 = memoryStore();
    const silent = jest.fn((_i: string, _init?: RequestInit) => new Promise<Response>(() => {}));
    const started = Date.now();
    const r1 = await createPairing({ store: s1, fetchImpl: silent as unknown as typeof fetch, deadlineMs: 50 }).pairWithLink(QR_LINK);
    expect(r1).toMatchObject({ route: "pairing", reason: "unreachable", origin: ORIGIN, display: ORIGIN });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(s1.entries.get(SESSION_KEY)).toBeUndefined();
    expect((silent.mock.calls[0] as [string, RequestInit])[1].signal?.aborted).toBe(true);

    const s2 = memoryStore();
    const stalled = jest.fn(async () => ({ ok: true, status: 200, json: () => new Promise<unknown>(() => {}) }) as unknown as Response);
    const r2 = await createPairing({ store: s2, fetchImpl: stalled as unknown as typeof fetch, deadlineMs: 50 }).pairWithLink(LINK);
    expect(r2).toMatchObject({ route: "pairing", reason: "unreachable" });
    expect(s2.entries.get(SESSION_KEY)).toBeUndefined();
  }, 5_000);

  it("KIN-MOBILE-001 R2: older deadline does not clear newer session; retry after deadline pairs; late exchange is dropped", async () => {
    const s1 = memoryStore();
    const { impl, pending } = controlledFetch(2, () => response(200, TASKS));
    const p1 = createPairing({ store: s1, fetchImpl: impl, deadlineMs: 50 });
    const superseded = p1.pairWithLink(QR_LINK);
    const latest = p1.pairWithLink(LINK);
    pending[1].resolve(response(200, TASKS));
    expect((await latest).route).toBe("list");
    await new Promise<void>((r) => setTimeout(r, 120));
    expect(await superseded).toMatchObject({ route: "list", reason: "none", tasks: TASKS });
    expect(savedSession(s1.entries)).toEqual({ kind: "node", origin: ORIGIN, token: TOKEN });

    const s2 = memoryStore();
    let first = true;
    const p2 = createPairing({
      store: s2,
      fetchImpl: jest.fn((input: string) =>
        first ? ((first = false), new Promise<Response>(() => {}))
          : Promise.resolve(input.endsWith("/api/pairing/exchange") ? response(200, { token: DEVICE_TOKEN }) : response(200, TASKS)),
      ) as unknown as typeof fetch,
      deadlineMs: 50,
    });
    expect((await p2.pairWithLink(QR_LINK)).reason).toBe("unreachable");
    expect(await p2.pairWithLink(QR_LINK)).toMatchObject({ route: "list", tasks: TASKS });
    expect(savedSession(s2.entries)).toEqual({ kind: "node", origin: ORIGIN, token: DEVICE_TOKEN });

    const s3 = memoryStore();
    const releases: Array<(r: Response) => void> = [];
    const p3 = createPairing({
      store: s3,
      fetchImpl: jest.fn((input: string) =>
        input.endsWith("/api/pairing/exchange")
          ? new Promise<Response>((resolve) => { releases.push(resolve); })
          : Promise.resolve(response(200, TASKS)),
      ) as unknown as typeof fetch,
      deadlineMs: 50,
    });
    expect(await p3.pairWithLink(QR_LINK)).toMatchObject({ route: "pairing", reason: "unreachable" });
    releases[0](response(200, { token: DEVICE_TOKEN }));
    await new Promise<void>((r) => setTimeout(r, 20));
    expect(s3.entries.get(SESSION_KEY)).toBeUndefined();
  }, 5_000);
});

describe("KIN-MOBILE-001 R2 boot decision", () => {
  it("KIN-MOBILE-001 R2: bootRoute answers from Keychain without network wait", async () => {
    const seeded = memoryStore(JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN }));
    const f1 = recordingFetch(() => response(200, TASKS));
    expect(await createPairing({ store: seeded, fetchImpl: f1.impl }).bootRoute()).toMatchObject({
      route: "list", reason: "none", origin: ORIGIN, tasks: [],
    });
    expect(f1.spy).not.toHaveBeenCalled();

    const empty = memoryStore();
    const f2 = recordingFetch(() => response(200, TASKS));
    expect(await createPairing({ store: empty, fetchImpl: f2.impl }).bootRoute()).toMatchObject({
      route: "pairing", reason: "none", origin: null, tasks: [],
    });
    expect(f2.spy).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: invalid token boots to list, then retires on resume and stays retired", async () => {
    const session = JSON.stringify({ kind: "node", origin: ORIGIN, token: TOKEN });
    const store = memoryStore(session);
    const { impl, spy } = recordingFetch(() => response(401, { error: "unauthorized" }));
    const pairing = createPairing({ store, fetchImpl: impl });

    expect(await pairing.bootRoute()).toMatchObject({ route: "list", origin: ORIGIN });
    expect(spy).not.toHaveBeenCalled();
    expect(await pairing.resume()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(store.entries.get(SESSION_KEY)).toBeUndefined();

    await store.setItemAsync(SESSION_KEY, session);
    expect(await pairing.bootRoute()).toMatchObject({ route: "pairing", reason: "expired" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: late boot answer after newer flow is dropped; wedged Keychain respects boot deadline", async () => {
    const entries = new Map<string, string>([
      [SESSION_KEY, JSON.stringify({ kind: "node", origin: OLD_ORIGIN, token: "boot-test-old-token" })],
    ]);
    let releaseRead: (() => void) | null = null;
    const heldStore: SecureBackend = {
      getItemAsync: (k) =>
        releaseRead === null
          ? new Promise<string | null>((res) => { releaseRead = () => res(entries.get(k) ?? null); })
          : Promise.resolve(entries.get(k) ?? null),
      setItemAsync: async (k, v) => { entries.set(k, v); },
      deleteItemAsync: async (k) => { entries.delete(k); },
    };
    const pairing = createPairing({ store: heldStore, fetchImpl: recordingFetch(() => response(200, TASKS)).impl });
    const booting = pairing.bootRoute();
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(releaseRead).not.toBeNull();

    const paired = await pairing.pairWithLink(LINK);
    expect(paired).toMatchObject({ route: "list", origin: ORIGIN, tasks: TASKS });
    releaseRead!();
    expect(await booting).toEqual(paired);
    expect(savedSession(entries)).toEqual({ kind: "node", origin: ORIGIN, token: TOKEN });

    const wedgedStore: SecureBackend = {
      getItemAsync: () => new Promise<string | null>(() => undefined),
      setItemAsync: async () => undefined,
      deleteItemAsync: async () => undefined,
    };
    const started = Date.now();
    const booted = await createPairing({ store: wedgedStore, bootDeadlineMs: 50 }).bootRoute();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(booted).toMatchObject({ route: "pairing", reason: "none" });
  }, 5_000);
});

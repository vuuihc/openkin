import { describe, expect, it, jest } from "@jest/globals";
import type { SecureBackend, Session } from "../auth/tokenStore";
import {
  PUSH_KEY,
  createPushRegistration,
  isAskVisible,
  nodePushApi,
  type AppStateLike,
  type AppStateStatus,
  type PushApi,
  type PushApiResult,
  type PushRecord,
} from "./register";

const ORIGIN = "https://kin.example.com";
const OTHER = "https://other.example.com";
const SESSION: Session = { kind: "node", origin: ORIGIN, token: "node-token-a" };
const TOKEN = "ab".repeat(32);

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(seed?: Record<string, string>): MemoryStore {
  const map = new Map(Object.entries(seed ?? {}));
  return {
    map,
    getItemAsync: async (k) => map.get(k) ?? null,
    setItemAsync: async (k, v) => { map.set(k, v); },
    deleteItemAsync: async (k) => { map.delete(k); },
  };
}

const seedOther = (digit: string): Record<string, string> => ({
  [PUSH_KEY]: JSON.stringify({
    installId: `push-${digit.repeat(32)}`, origin: OTHER, rowId: "old-row", askDismissed: false, seenTarget: null,
  } satisfies PushRecord),
});

function storedRecord(store: MemoryStore): PushRecord {
  const raw = store.map.get(PUSH_KEY);
  if (raw === undefined) throw new Error("kin.push was not written");
  return JSON.parse(raw) as PushRecord;
}

function notifications(status: "granted" | "undetermined" | "denied" = "granted") {
  const granted = status === "granted";
  return {
    getPermissionsAsync: jest.fn(async () => ({ granted, status })),
    requestPermissionsAsync: jest.fn(async () => ({ granted, status })),
    getDevicePushTokenAsync: jest.fn(async () => ({ type: "ios", data: TOKEN })),
  };
}

type RegisterInput = Parameters<PushApi["register"]>[0];
type RemoveInput = Parameters<PushApi["remove"]>[0];

function recordingApi(handlers: {
  register?: (i: RegisterInput) => Promise<PushApiResult<{ id: string }>>;
  remove?: (i: RemoveInput) => Promise<PushApiResult<void>>;
} = {}) {
  const calls: Array<"register" | "remove"> = [];
  const register = jest.fn(async (i: RegisterInput) => {
    calls.push("register");
    return handlers.register ? handlers.register(i) : { ok: true as const, data: { id: "row-1" } };
  });
  const remove = jest.fn(async (i: RemoveInput) => {
    calls.push("remove");
    return handlers.remove ? handlers.remove(i) : { ok: true as const, data: undefined };
  });
  return { api: { register, remove } as PushApi, calls, register, remove };
}

function appStateFake() {
  const listeners = new Set<(status: AppStateStatus) => void>();
  const appState: AppStateLike = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => { listeners.delete(listener); } };
    },
  };
  return { appState, emit: (s: AppStateStatus) => { listeners.forEach((l) => l(s)); } };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
}

describe("KIN-MOBILE-001 R7 push registration", () => {
  it("KIN-MOBILE-001 R7: registers once on granted permission and reuses installId on second launch", async () => {
    const store = memoryStore();
    const platform = notifications("granted");
    const rec1 = recordingApi();
    const reg1 = createPushRegistration({ store, notifications: platform, api: rec1.api });

    expect(await reg1.register({ session: SESSION })).toBe("registered");
    expect(rec1.register).toHaveBeenCalledTimes(1);
    expect(rec1.register.mock.calls[0][0]).toMatchObject({
      install_id: expect.stringMatching(/^push-[0-9a-f]{32}$/), platform: "ios", token: TOKEN, environment: "sandbox",
    });
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(storedRecord(store)).toMatchObject({ rowId: "row-1", origin: ORIGIN });
    expect(reg1.state()).toMatchObject({ status: "registered", permission: "granted", origin: ORIGIN, rowId: "row-1" });

    const rec2 = recordingApi();
    const reg2 = createPushRegistration({ store, notifications: notifications("granted"), api: rec2.api });
    await reg2.register({ session: SESSION });
    expect(rec2.register).toHaveBeenCalledTimes(1);
    expect(rec2.register.mock.calls[0][0].install_id).toBe(storedRecord(store).installId);
    expect(rec2.remove).not.toHaveBeenCalled();
  });

  it.each(["undetermined", "denied"] as const)(
    "KIN-MOBILE-001 R7: %s permission reports status without registering or prompting",
    async (perm) => {
      const store = memoryStore();
      const platform = notifications(perm);
      const rec = recordingApi();
      const reg = createPushRegistration({ store, notifications: platform, api: rec.api });
      expect(await reg.register({ session: SESSION })).toBe(perm);
      expect(reg.state().permission).toBe(perm);
      expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
      expect(rec.register).not.toHaveBeenCalled();
      const raw = store.map.get(PUSH_KEY);
      if (raw !== undefined) expect(JSON.parse(raw)).toMatchObject({ origin: null, rowId: null });
    },
  );

  it("KIN-MOBILE-001 R7: token fetch error is retryable; foreground retries failed registration and re-checks denial", async () => {
    const s1 = memoryStore();
    const p1 = notifications("granted");
    p1.getDevicePushTokenAsync.mockImplementation(async () => { throw new Error("no remote push token in this build"); });
    const r1 = recordingApi();
    const f1 = appStateFake();
    const reg1 = createPushRegistration({ store: s1, notifications: p1, api: r1.api, appState: f1.appState });

    await expect(reg1.register({ session: SESSION })).resolves.toBe("failed");
    expect(reg1.status()).toBe("failed");
    expect((s1.map.get(PUSH_KEY) ?? "").includes(TOKEN)).toBe(false);

    p1.getDevicePushTokenAsync.mockImplementation(async () => ({ type: "ios", data: TOKEN }));
    f1.emit("active");
    f1.emit("active");
    await flush();
    expect(r1.register).toHaveBeenCalledTimes(1);
    expect(p1.getDevicePushTokenAsync).toHaveBeenCalledTimes(2);
    expect(reg1.status()).toBe("registered");

    f1.emit("active");
    await flush();
    expect(r1.register).toHaveBeenCalledTimes(2);
    reg1.dispose();

    const p2 = notifications("denied");
    const r2 = recordingApi();
    const f2 = appStateFake();
    const reg2 = createPushRegistration({ store: memoryStore(), notifications: p2, api: r2.api, appState: f2.appState });
    expect((await reg2.probe({ session: SESSION })).status).toBe("denied");
    p2.getPermissionsAsync.mockImplementation(async () => ({ granted: true, status: "granted" }));
    f2.emit("active");
    await flush();
    expect(reg2.status()).toBe("registered");
    expect(p2.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(r2.register).toHaveBeenCalledTimes(1);
    reg2.dispose();
  });

  it("KIN-MOBILE-001 R7: different node deletes old row (including 404); 401/403 removal is terminal", async () => {
    for (const removeReply of [undefined, async () => ({ ok: false as const, status: 404, reason: "rejected" as const })]) {
      const store = memoryStore(seedOther("1"));
      const rec = recordingApi(removeReply ? { remove: removeReply } : {});
      const status = await createPushRegistration({ store, notifications: notifications(), api: rec.api }).register({ session: SESSION });
      expect(status).toBe("registered");
      expect(rec.calls).toEqual(["remove", "register"]);
      expect(rec.remove.mock.calls[0][0]).toMatchObject({ id: "old-row", origin: OTHER });
      expect(storedRecord(store)).toMatchObject({ origin: ORIGIN, rowId: "row-1" });
    }

    const store = memoryStore(seedOther("3"));
    const failPlatform = notifications();
    failPlatform.getDevicePushTokenAsync.mockImplementation(async () => { throw new Error("no remote push token in this build"); });
    const rec = recordingApi({ remove: async () => ({ ok: false, status: 403, reason: "rejected" }) });
    await createPushRegistration({ store, notifications: failPlatform, api: rec.api }).register({ session: SESSION });
    expect(rec.remove).toHaveBeenCalledTimes(1);
    expect(storedRecord(store)).toMatchObject({ rowId: null, origin: null });

    const nextRec = recordingApi();
    await createPushRegistration({ store, notifications: notifications(), api: nextRec.api }).register({ session: SESSION });
    expect(nextRec.remove).not.toHaveBeenCalled();
    expect(nextRec.register).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: device token stays out of stored state; nodePushApi posts token and environment", async () => {
    const store = memoryStore();
    const reg = createPushRegistration({ store, notifications: notifications(), api: recordingApi().api });
    await reg.register({ session: SESSION });
    expect(store.map.get(PUSH_KEY) ?? "").not.toContain(TOKEN);
    expect(JSON.stringify(reg.state())).not.toContain(TOKEN);
    expect(Object.keys(reg.state()).sort()).toEqual(["origin", "permission", "rowId", "status"]);

    const requests: Array<{ url: string; init: RequestInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async (url: unknown, init?: unknown) => {
      requests.push({ url: String(url), init: (init ?? {}) as RequestInit });
      return { ok: true, status: 201, json: async () => ({ id: "row-1" }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const installId = `push-${"8".repeat(32)}`;
    try {
      expect(await nodePushApi.register({
        install_id: installId, platform: "ios", token: TOKEN, environment: "production", session: SESSION,
      })).toEqual({ ok: true, data: { id: "row-1" } });
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(requests[0].url).toBe(`${ORIGIN}/api/push/devices`);
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.headers).toMatchObject({ Authorization: `Bearer ${SESSION.token}`, "Content-Type": "application/json" });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      install_id: installId, platform: "ios", token: TOKEN, environment: "production",
    });
  });
});

describe("KIN-MOBILE-001 R7 push ask visibility", () => {
  it.each([
    [{ permission: "undetermined", askDismissed: false }, true],
    [{ permission: "denied", askDismissed: false }, true],
    [{ permission: "granted", askDismissed: false }, false],
    [{ permission: "undetermined", askDismissed: true }, false],
  ] as const)("KIN-MOBILE-001 R7: %j -> %s", (state, visible) => {
    expect(isAskVisible(state)).toBe(visible);
  });
});

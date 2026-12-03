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

/**
 * KIN-MOBILE-001 §8 / R7 — the phone registers itself with the node.
 *
 * The node contract already exists and is not changed here: `POST
 * /api/push/devices` answers `201 {"id":…}` (`internal/api/push_devices.go:163`)
 * and `DELETE /api/push/devices/{id}` answers `204` (`:232`). What is missing
 * on this branch is the phone half: obtain the APNs token, register once per
 * install, keep the row id, and delete a previous node's row when the phone
 * pairs somewhere else.
 *
 * Every dependency is injected, so these cases need no native module or HTTP.
 * The device token is a capability and must never be persisted.
 */

const ORIGIN = "https://kin.example.com";
const OTHER = "https://other.example.com";
const SESSION: Session = { kind: "node", origin: ORIGIN, token: "node-token-a" };
const OTHER_SESSION: Session = {
  kind: "node",
  origin: OTHER,
  token: "node-token-b",
};
const TOKEN = "ab".repeat(32);

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(seed?: Record<string, string>): MemoryStore {
  const map = new Map(Object.entries(seed ?? {}));
  return {
    map,
    getItemAsync: async (key) => map.get(key) ?? null,
    setItemAsync: async (key, value) => {
      map.set(key, value);
    },
    deleteItemAsync: async (key) => {
      map.delete(key);
    },
  };
}

function storedRecord(store: MemoryStore): PushRecord {
  const raw = store.map.get(PUSH_KEY);
  if (raw === undefined) throw new Error("kin.push was not written");
  return JSON.parse(raw) as PushRecord;
}

function notifications() {
  const getPermissionsAsync = jest.fn(async () => ({
    granted: true,
    status: "granted",
  }));
  const requestPermissionsAsync = jest.fn(async () => ({
    granted: true,
    status: "granted",
  }));
  const getDevicePushTokenAsync = jest.fn(async () => ({
    type: "ios",
    data: TOKEN,
  }));
  return { getPermissionsAsync, requestPermissionsAsync, getDevicePushTokenAsync };
}

type RegisterInput = Parameters<PushApi["register"]>[0];
type RemoveInput = Parameters<PushApi["remove"]>[0];

/**
 * A recording node API. `calls` keeps the cross-call order the "old row first"
 * rule is about; the returned ids are stable so a second launch can prove it
 * keeps one row.
 */
function recordingApi(
  handlers: {
    register?: (input: RegisterInput) => Promise<PushApiResult<{ id: string }>>;
    remove?: (input: RemoveInput) => Promise<PushApiResult<void>>;
  } = {},
) {
  const calls: Array<"register" | "remove"> = [];
  const register = jest.fn(
    async (input: RegisterInput): Promise<PushApiResult<{ id: string }>> => {
      calls.push("register");
      return handlers.register
        ? handlers.register(input)
        : { ok: true, data: { id: "row-1" } };
    },
  );
  const remove = jest.fn(
    async (input: RemoveInput): Promise<PushApiResult<void>> => {
      calls.push("remove");
      return handlers.remove
        ? handlers.remove(input)
        : { ok: true, data: undefined };
    },
  );
  return { api: { register, remove } as PushApi, calls, register, remove };
}

function appStateFake() {
  const listeners = new Set<(status: AppStateStatus) => void>();
  const appState: AppStateLike = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    },
  };
  return {
    appState,
    emit: (status: AppStateStatus) => {
      listeners.forEach((listener) => listener(status));
    },
    count: () => listeners.size,
  };
}

/** Let every queued microtask and zero-delay timer run. */
async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("KIN-MOBILE-001 R7 push registration", () => {
  it("KIN-MOBILE-001 R7: a granted permission registers this install once and keeps its row id", async () => {
    const store = memoryStore();
    const platform = notifications();
    const recorder = recordingApi();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
    });

    const status = await registration.register({ session: SESSION });

    expect(status).toBe("registered");
    expect(recorder.register).toHaveBeenCalledTimes(1);
    expect(recorder.register.mock.calls[0][0]).toMatchObject({
      install_id: expect.stringMatching(/^push-[0-9a-f]{32}$/),
      platform: "ios",
      token: TOKEN,
      environment: "sandbox",
    });
    // Reading the permission is not asking for it.
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();

    const saved = storedRecord(store);
    expect(saved.rowId).toBe("row-1");
    expect(saved.origin).toBe(ORIGIN);
    expect(registration.state()).toMatchObject({
      status: "registered",
      permission: "granted",
      origin: ORIGIN,
      rowId: "row-1",
    });
  });

  it("KIN-MOBILE-001 R7: the second launch re-registers with the same install id and row", async () => {
    const store = memoryStore();
    const first = createPushRegistration({
      store,
      notifications: notifications(),
      api: recordingApi().api,
    });
    await first.register({ session: SESSION });

    const recorder = recordingApi();
    const second = createPushRegistration({
      store,
      notifications: notifications(),
      api: recorder.api,
    });
    await second.register({ session: SESSION });

    expect(recorder.register).toHaveBeenCalledTimes(1);
    const firstInstall = storedRecord(store).installId;
    expect(recorder.register.mock.calls[0][0].install_id).toBe(firstInstall);
    expect(recorder.remove).not.toHaveBeenCalled();
    expect(storedRecord(store).rowId).toBe("row-1");
  });

  it("KIN-MOBILE-001 R7: an undetermined permission never registers and never prompts on its own", async () => {
    const store = memoryStore();
    const platform = notifications();
    platform.getPermissionsAsync.mockImplementation(async () => ({
      granted: false,
      status: "undetermined",
    }));
    const recorder = recordingApi();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
    });

    const status = await registration.register({ session: SESSION });

    expect(status).toBe("undetermined");
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();
    // The install id may be drawn and kept, but nothing is registered.
    const raw = store.map.get(PUSH_KEY);
    if (raw !== undefined) {
      expect(JSON.parse(raw)).toMatchObject({ origin: null, rowId: null });
    }
  });

  it("KIN-MOBILE-001 R7: a denied permission is reported without a registration", async () => {
    const store = memoryStore();
    const platform = notifications();
    platform.getPermissionsAsync.mockImplementation(async () => ({
      granted: false,
      status: "denied",
    }));
    const recorder = recordingApi();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
    });

    const status = await registration.register({ session: SESSION });

    expect(status).toBe("denied");
    expect(registration.state().permission).toBe("denied");
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R7: a token this build cannot obtain is a retryable failure, not a crash", async () => {
    const store = memoryStore();
    const platform = notifications();
    // Expo Go has no `aps-environment`; the platform call rejects.
    platform.getDevicePushTokenAsync.mockImplementation(async () => {
      throw new Error("no remote push token in this build");
    });
    const recorder = recordingApi();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
    });

    await expect(registration.register({ session: SESSION })).resolves.toBe(
      "failed",
    );
    expect(registration.state().status).toBe("failed");
    expect(recorder.register).not.toHaveBeenCalled();
    expect((store.map.get(PUSH_KEY) ?? "").includes(TOKEN)).toBe(false);
  });

  it("KIN-MOBILE-001 R7: returning to the foreground retries a failed registration once", async () => {
    const store = memoryStore();
    const platform = notifications();
    platform.getDevicePushTokenAsync.mockImplementation(async () => {
      throw new Error("no remote push token in this build");
    });
    const recorder = recordingApi();
    const fake = appStateFake();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
      appState: fake.appState,
    });

    await registration.register({ session: SESSION });
    expect(registration.status()).toBe("failed");

    // The next foreground reaches a build that can answer with a token.
    platform.getDevicePushTokenAsync.mockImplementation(async () => ({
      type: "ios",
      data: TOKEN,
    }));
    fake.emit("active");
    fake.emit("active");
    await flush();

    // The second event joins the retry already in flight instead of starting a
    // second registration (AGENTS.md §11).
    expect(recorder.register).toHaveBeenCalledTimes(1);
    expect(platform.getDevicePushTokenAsync).toHaveBeenCalledTimes(2);
    expect(registration.status()).toBe("registered");

    fake.emit("active");
    await flush();
    expect(recorder.register).toHaveBeenCalledTimes(2);
  });

  it("KIN-MOBILE-001 R7: returning from system settings after a denial re-checks and registers", async () => {
    const store = memoryStore();
    const platform = notifications();
    platform.getPermissionsAsync.mockImplementation(async () => ({
      granted: false,
      status: "denied",
    }));
    const recorder = recordingApi();
    const fake = appStateFake();
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
      appState: fake.appState,
    });

    // A launch with a denied permission only probes; the sheet offers system
    // settings and never prompts or registers.
    const probed = await registration.probe({ session: SESSION });
    expect(probed.status).toBe("denied");
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();

    // Back from Settings, where the person just turned notifications on.
    platform.getPermissionsAsync.mockImplementation(async () => ({
      granted: true,
      status: "granted",
    }));
    fake.emit("active");
    await flush();

    expect(registration.status()).toBe("registered");
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: a different node deletes the old registration before the new one", async () => {
    const store = memoryStore({
      [PUSH_KEY]: JSON.stringify({
        installId: `push-${"1".repeat(32)}`,
        origin: OTHER,
        rowId: "old-row",
        askDismissed: false,
        seenTarget: null,
      } satisfies PushRecord),
    });
    const recorder = recordingApi();
    const registration = createPushRegistration({
      store,
      notifications: notifications(),
      api: recorder.api,
    });

    await registration.register({ session: SESSION });

    expect(recorder.calls).toEqual(["remove", "register"]);
    expect(recorder.remove.mock.calls[0][0]).toMatchObject({
      id: "old-row",
      origin: OTHER,
    });
    expect(storedRecord(store)).toMatchObject({
      origin: ORIGIN,
      rowId: "row-1",
    });
  });

  it("KIN-MOBILE-001 R7: a 404 for the old row counts as gone and the new row still registers", async () => {
    const store = memoryStore({
      [PUSH_KEY]: JSON.stringify({
        installId: `push-${"2".repeat(32)}`,
        origin: OTHER,
        rowId: "old-row",
        askDismissed: false,
        seenTarget: null,
      } satisfies PushRecord),
    });
    const recorder = recordingApi({
      remove: async () => ({ ok: false, status: 404, reason: "rejected" }),
    });
    const registration = createPushRegistration({
      store,
      notifications: notifications(),
      api: recorder.api,
    });

    const status = await registration.register({ session: SESSION });

    expect(status).toBe("registered");
    expect(recorder.calls).toEqual(["remove", "register"]);
    expect(storedRecord(store).rowId).toBe("row-1");
  });

  it("KIN-MOBILE-001 R7: a 401 or 403 deleting the old row is terminal and is not retried", async () => {
    const store = memoryStore({
      [PUSH_KEY]: JSON.stringify({
        installId: `push-${"3".repeat(32)}`,
        origin: OTHER,
        rowId: "old-row",
        askDismissed: false,
        seenTarget: null,
      } satisfies PushRecord),
    });
    const platform = notifications();
    // This build cannot obtain a token, so the new registration fails after the
    // old row's deletion; the record must not still name the old row or the
    // next launch would retry a deletion that can never succeed.
    platform.getDevicePushTokenAsync.mockImplementation(async () => {
      throw new Error("no remote push token in this build");
    });
    const recorder = recordingApi({
      remove: async () => ({ ok: false, status: 403, reason: "rejected" }),
    });
    const registration = createPushRegistration({
      store,
      notifications: platform,
      api: recorder.api,
    });

    await registration.register({ session: SESSION });
    expect(recorder.remove).toHaveBeenCalledTimes(1);
    expect(storedRecord(store).rowId).toBeNull();
    expect(storedRecord(store).origin).toBeNull();

    // A later launch has nothing left to retry.
    const nextRecorder = recordingApi();
    const next = createPushRegistration({
      store,
      notifications: notifications(),
      api: nextRecorder.api,
    });
    await next.register({ session: SESSION });
    expect(nextRecorder.remove).not.toHaveBeenCalled();
    expect(nextRecorder.register).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: the device token never appears in the stored state", async () => {
    const store = memoryStore();
    const registration = createPushRegistration({
      store,
      notifications: notifications(),
      api: recordingApi().api,
    });
    await registration.register({ session: SESSION });

    const persisted = store.map.get(PUSH_KEY) ?? "";
    expect(persisted).not.toContain(TOKEN);
    expect(JSON.stringify(storedRecord(store))).not.toContain(TOKEN);
    expect(JSON.stringify(registration.state())).not.toContain(TOKEN);
    expect(Object.keys(registration.state()).sort()).toEqual([
      "origin",
      "permission",
      "rowId",
      "status",
    ]);
  });

  it("KIN-NOTIFY-001: registration posts the platform token and environment to the node's push endpoint", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = jest.fn(
      async (url: unknown, init?: unknown): Promise<Response> => {
        requests.push({
          url: String(url),
          init: (init ?? {}) as RequestInit,
        });
        return {
          ok: true,
          status: 201,
          json: async () => ({ id: "row-1" }),
        } as unknown as Response;
      },
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    const installId = `push-${"8".repeat(32)}`;
    try {
      const result = await nodePushApi.register({
        install_id: installId,
        platform: "ios",
        token: TOKEN,
        environment: "production",
        session: SESSION,
      });
      expect(result).toEqual({ ok: true, data: { id: "row-1" } });
    } finally {
      globalThis.fetch = originalFetch;
    }

    // The phone half of the node contract: one authenticated POST carrying the
    // APNs token and the build's environment, never the token in the URL.
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`${ORIGIN}/api/push/devices`);
    expect(requests[0].init.method).toBe("POST");
    expect(requests[0].init.headers).toMatchObject({
      Authorization: `Bearer ${SESSION.token}`,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      install_id: installId,
      platform: "ios",
      token: TOKEN,
      environment: "production",
    });
  });
});

describe("KIN-MOBILE-001 R7 push ask visibility", () => {
  it("KIN-MOBILE-001 R7: the ask is visible only while permission is missing and not dismissed", () => {
    expect(isAskVisible({ permission: "undetermined", askDismissed: false })).toBe(
      true,
    );
    expect(isAskVisible({ permission: "denied", askDismissed: false })).toBe(true);
    expect(isAskVisible({ permission: "granted", askDismissed: false })).toBe(
      false,
    );
    expect(isAskVisible({ permission: "undetermined", askDismissed: true })).toBe(
      false,
    );
  });
});



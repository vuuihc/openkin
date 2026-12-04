import { describe, expect, it, jest } from "@jest/globals";
import type { SecureBackend, Session } from "../auth/tokenStore";
import { PUSH_KEY, createPushRegistration, type PushRecord } from "./register";
import { wirePush } from "./wire";

const ORIGIN = "https://kin.example.com";
const SESSION: Session = { kind: "node", origin: ORIGIN, token: "node-token-fixture" };

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(seed?: PushRecord): MemoryStore {
  const map = new Map<string, string>(seed ? [[PUSH_KEY, JSON.stringify(seed)]] : []);
  return {
    map,
    getItemAsync: async (k) => map.get(k) ?? null,
    setItemAsync: async (k, v) => { map.set(k, v); },
    deleteItemAsync: async (k) => { map.delete(k); },
  };
}

const response = (kind: string, id: string, url: string): unknown => ({
  actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
  notification: {
    date: 1,
    request: {
      identifier: `${kind}:${id}`,
      content: { data: { aps: { alert: { title: "Fixture", body: "Fixture" } }, kin: { kind, id, url } } },
      trigger: { type: "push" },
    },
  },
});

function taps(cold: unknown = null) {
  let listener: ((event: unknown) => void) | null = null;
  const remove = jest.fn(() => { listener = null; });
  return {
    remove,
    notifications: {
      addNotificationResponseReceivedListener: jest.fn((next: (e: unknown) => void) => { listener = next; return { remove }; }),
      getLastNotificationResponseAsync: jest.fn(async () => cold),
    },
    live: (event: unknown) => { listener?.(event); },
  };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
}

const stored = (store: MemoryStore): PushRecord | null => {
  const raw = store.map.get(PUSH_KEY);
  return raw === undefined ? null : (JSON.parse(raw) as PushRecord);
};

describe("KIN-MOBILE-001 R7 push tap wiring", () => {
  it("KIN-MOBILE-001 R7: live tap, task tap, and foreign origin tap route as intended", async () => {
    const source = taps();
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({ notifications: source.notifications, session: async () => SESSION, store, navigate: (h) => navigations.push(h) });

    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();
    expect(navigations).toEqual(["/thread/task-1?focus=appr-1"]);

    source.live(response("task", "task-7", `${ORIGIN}/tasks/task-7`));
    await flush();
    expect(navigations).toEqual(["/thread/task-1?focus=appr-1", "/thread/task-7"]);

    source.live(response("approval", "appr-2", "https://elsewhere.example.com/tasks/task-1"));
    await flush();
    expect(navigations).toEqual(["/thread/task-1?focus=appr-1", "/thread/task-7", "/list"]);
    expect(stored(store)?.seenTarget).toBe("approval:appr-2");
    cleanup();
  });

  it("KIN-MOBILE-001 R7: cold-start tap claims durably before navigation and ignores duplicates", async () => {
    const cold = response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`);
    const source = taps(cold);
    const store = memoryStore();
    const navigations: string[] = [];
    const claims: Array<string | null> = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => { await new Promise((r) => setTimeout(r, 1)); return SESSION; },
      store,
      navigate: (href) => { claims.push(stored(store)?.seenTarget ?? null); navigations.push(href); },
    });

    source.live(cold);
    await flush();
    expect(navigations).toEqual(["/thread/task-1?focus=appr-1"]);
    expect(claims).toEqual(["approval:appr-1"]);
    expect(stored(store)?.seenTarget).toBe("approval:appr-1");

    source.live(cold);
    await flush();
    expect(navigations).toHaveLength(1);
    cleanup();
  });

  it("KIN-MOBILE-001 R7: unpaired phone ignores tap; cleanup unregisters listener; rejected claim write aborts nav", async () => {
    const s1 = taps(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    const store1 = memoryStore();
    const nav1: string[] = [];
    const c1 = wirePush({ notifications: s1.notifications, session: async () => null, store: store1, navigate: (h) => nav1.push(h) });
    s1.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();
    expect(nav1).toEqual([]);
    expect(store1.map.has(PUSH_KEY)).toBe(false);
    c1();
    expect(s1.remove).toHaveBeenCalledTimes(1);
    c1();
    expect(s1.remove).toHaveBeenCalledTimes(1);

    const s2 = taps();
    const nav2: string[] = [];
    const c2 = wirePush({ notifications: s2.notifications, session: async () => SESSION, store: memoryStore(), navigate: (h) => nav2.push(h) });
    c2();
    s2.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1`));
    await flush();
    expect(nav2).toEqual([]);

    const s3 = taps();
    const backing = memoryStore();
    const roStore: MemoryStore = { ...backing, map: backing.map, setItemAsync: async () => { throw new Error("read-only keychain"); } };
    const nav3: string[] = [];
    const c3 = wirePush({ notifications: s3.notifications, session: async () => SESSION, store: roStore, navigate: (h) => nav3.push(h) });
    s3.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();
    expect(nav3).toEqual([]);
    c3();
  });

  it("KIN-MOBILE-001 R7: serializes concurrent taps and queues taps behind in-flight registration", async () => {
    const s1 = taps();
    const store1 = memoryStore();
    const nav1: string[] = [];
    let calls = 0;
    const c1 = wirePush({
      notifications: s1.notifications,
      session: async () => (++calls === 1 ? (await new Promise((r) => setTimeout(r, 20)), SESSION) : SESSION),
      store: store1,
      navigate: (h) => nav1.push(h),
    });
    s1.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1`));
    s1.live(response("task", "task-2", `${ORIGIN}/tasks/task-2`));
    await new Promise((r) => setTimeout(r, 40));
    await flush();
    expect(nav1).toEqual(["/thread/task-1?focus=appr-1", "/thread/task-2"]);
    expect(stored(store1)?.seenTarget).toBe("task:task-2");
    c1();

    const backing = memoryStore({
      installId: `push-${"4".repeat(32)}`, origin: null, rowId: null, askDismissed: false, seenTarget: null,
    });
    let releaseWrite!: () => void;
    let markStarted!: () => void;
    const writeHeld = new Promise<void>((r) => { releaseWrite = r; });
    const writeStarted = new Promise<void>((r) => { markStarted = r; });
    let block = true;
    const store2: MemoryStore = {
      ...backing,
      map: backing.map,
      setItemAsync: async (key, value) => {
        if (block && key === PUSH_KEY && (JSON.parse(value) as PushRecord).rowId === "row-1") {
          block = false;
          markStarted();
          await writeHeld;
        }
        await backing.setItemAsync(key, value);
      },
    };
    const reg = createPushRegistration({
      store: store2,
      notifications: {
        getPermissionsAsync: async () => ({ granted: true, status: "granted" }),
        requestPermissionsAsync: async () => ({ granted: true, status: "granted" }),
        getDevicePushTokenAsync: async () => ({ type: "ios", data: "a".repeat(64) }),
      },
      api: { register: async () => ({ ok: true, data: { id: "row-1" } }), remove: async () => ({ ok: true, data: undefined }) },
    });
    const regDone = reg.register({ session: SESSION });
    await writeStarted;

    const s2 = taps();
    const nav2: string[] = [];
    const c2 = wirePush({ notifications: s2.notifications, session: async () => SESSION, store: store2, navigate: (h) => nav2.push(h) });
    s2.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush(3);
    releaseWrite();
    await regDone;
    await flush();
    expect(nav2).toEqual(["/thread/task-1?focus=appr-1"]);
    expect(stored(store2)).toMatchObject({ origin: ORIGIN, rowId: "row-1", seenTarget: "approval:appr-1" });
    c2();
    reg.dispose();
  });
});

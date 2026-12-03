import { describe, expect, it, jest } from "@jest/globals";
import type { SecureBackend, Session } from "../auth/tokenStore";
import { PUSH_KEY, createPushRegistration, type PushRecord } from "./register";
import { wirePush } from "./wire";

/**
 * KIN-MOBILE-001 §8 / R7 — a tap lands on the exact card, exactly once.
 *
 * The routing policy itself is `route.ts`'s and is already proven; these cases
 * prove the production wiring: the notification response is read (live and
 * cold), the paired origin is resolved before routing, the `"<kind>:<id>"`
 * claim is written durably before the navigation, and an unpaired phone or a
 * second tap of the same target navigates nothing.
 *
 * AGENTS.md rule 14: the claim and the record are one write; a delivered tap is
 * claimed once. Rule 11: a response that lands after the layout unmounted is
 * dropped.
 */

const ORIGIN = "https://kin.example.com";
const SESSION: Session = {
  kind: "node",
  origin: ORIGIN,
  token: "node-token-fixture",
};

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(): MemoryStore {
  const map = new Map<string, string>();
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

/** One APNs response as expo-notifications delivers it. */
function response(kind: string, id: string, url: string): unknown {
  return {
    actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
    notification: {
      date: 1,
      request: {
        identifier: `${kind}:${id}`,
        content: {
          data: {
            aps: { alert: { title: "Fixture", body: "Fixture" } },
            kin: { kind, id, url },
          },
        },
        trigger: { type: "push" },
      },
    },
  };
}

/**
 * The expo-notifications emitter, reduced to the two calls `wirePush` uses.
 * `live` pushes through the subscribed listener exactly as the platform does.
 */
function taps(cold: unknown = null) {
  let listener: ((event: unknown) => void) | null = null;
  const remove = jest.fn(() => {
    listener = null;
  });
  return {
    remove,
    notifications: {
      addNotificationResponseReceivedListener: jest.fn(
        (next: (event: unknown) => void) => {
          listener = next;
          return { remove };
        },
      ),
      getLastNotificationResponseAsync: jest.fn(async () => cold),
    },
    live: (event: unknown) => {
      listener?.(event);
    },
  };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function stored(store: MemoryStore): PushRecord | null {
  const raw = store.map.get(PUSH_KEY);
  return raw === undefined ? null : (JSON.parse(raw) as PushRecord);
}

describe("KIN-MOBILE-001 R7 push tap wiring", () => {
  it("KIN-MOBILE-001 R7: a live tap opens the conversation and the named approval card", async () => {
    const source = taps(null);
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });

    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();

    expect(navigations).toEqual(["/thread/task-1?focus=appr-1"]);
    cleanup();
  });

  it("KIN-MOBILE-001 R7: a cold-start tap lands once and a repeated tap of the same target is ignored", async () => {
    const cold = response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`);
    const source = taps(cold);
    const store = memoryStore();
    const navigations: string[] = [];
    // The claim must already be durable when the router is asked to move.
    const claimAtNavigation: Array<string | null> = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      // The paired session resolves a tick late, so a cold and a live copy of
      // the same banner really are in flight together.
      session: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return SESSION;
      },
      store,
      navigate: (href) => {
        claimAtNavigation.push(stored(store)?.seenTarget ?? null);
        navigations.push(href);
      },
    });

    // The live tap arrives while the cold-start read is still in flight.
    source.live(cold);
    await flush();

    expect(navigations).toEqual(["/thread/task-1?focus=appr-1"]);
    expect(claimAtNavigation).toEqual(["approval:appr-1"]);
    expect(stored(store)?.seenTarget).toBe("approval:appr-1");

    // A later tap of the same target consults the durable claim.
    source.live(cold);
    await flush();
    expect(navigations).toHaveLength(1);

    cleanup();
  });

  it("KIN-MOBILE-001 R7: an unpaired phone ignores a tap instead of opening the link", async () => {
    const source = taps(
      response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`),
    );
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => null,
      store,
      navigate: (href) => navigations.push(href),
    });

    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();

    expect(navigations).toEqual([]);
    // No session means no record and no claim (AGENTS.md rule 14).
    expect(store.map.has(PUSH_KEY)).toBe(false);
    cleanup();
  });

  it("KIN-MOBILE-001 R7: the listener is removed when the layout unmounts", async () => {
    const source = taps(null);
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });

    cleanup();

    expect(source.remove).toHaveBeenCalledTimes(1);
    // A late cold-start answer or a tap after teardown must not navigate.
    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1`));
    await flush();
    expect(navigations).toEqual([]);
    cleanup();
    expect(source.remove).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: a second tap waits for the first tap to finish", async () => {
    const source = taps(null);
    const store = memoryStore();
    const navigations: string[] = [];
    let calls = 0;
    const cleanup = wirePush({
      notifications: source.notifications,
      // The first tap's session read is slow; a tap that overtook it would
      // navigate out of order and both would read the same stale claim.
      session: async () => {
        calls += 1;
        if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 20));
        return SESSION;
      },
      store,
      navigate: (href) => navigations.push(href),
    });

    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1`));
    source.live(response("task", "task-2", `${ORIGIN}/tasks/task-2`));
    await new Promise((resolve) => setTimeout(resolve, 40));
    await flush();

    expect(navigations).toEqual([
      "/thread/task-1?focus=appr-1",
      "/thread/task-2",
    ]);
    expect(stored(store)?.seenTarget).toBe("task:task-2");
    cleanup();
  });

  it("KIN-MOBILE-001 R7: a rejected claim write does not navigate", async () => {
    const source = taps(null);
    const backing = memoryStore();
    const store: MemoryStore = {
      ...backing,
      map: backing.map,
      setItemAsync: async () => {
        throw new Error("read-only keychain");
      },
    };
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });

    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();

    expect(navigations).toEqual([]);
    cleanup();
  });

  it("KIN-MOBILE-001 R7: a tap queued behind registration keeps the row and the claim", async () => {
    const backing = memoryStore();
    backing.map.set(
      PUSH_KEY,
      JSON.stringify({
        installId: `push-${"4".repeat(32)}`,
        origin: null,
        rowId: null,
        askDismissed: false,
        seenTarget: null,
      } satisfies PushRecord),
    );

    let releaseWrite!: () => void;
    let markStarted!: () => void;
    const writeHeld = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const writeStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let blockRowWrite = true;
    const store: MemoryStore = {
      ...backing,
      map: backing.map,
      setItemAsync: async (key, value) => {
        let rowId: string | null = null;
        if (key === PUSH_KEY) {
          try {
            rowId = (JSON.parse(value) as PushRecord).rowId;
          } catch {
            rowId = null;
          }
        }
        if (blockRowWrite && rowId === "row-1") {
          blockRowWrite = false;
          markStarted();
          await writeHeld;
        }
        await backing.setItemAsync(key, value);
      },
    };

    const registration = createPushRegistration({
      store,
      notifications: {
        getPermissionsAsync: async () => ({ granted: true, status: "granted" }),
        requestPermissionsAsync: async () => ({ granted: true, status: "granted" }),
        getDevicePushTokenAsync: async () => ({ type: "ios", data: "a".repeat(64) }),
      },
      api: {
        register: async () => ({ ok: true, data: { id: "row-1" } }),
        remove: async () => ({ ok: true, data: undefined }),
      },
    });
    const registrationDone = registration.register({ session: SESSION });
    await writeStarted;

    const source = taps(null);
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });
    source.live(response("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush(3);

    releaseWrite();
    await registrationDone;
    await flush();

    expect(navigations).toEqual(["/thread/task-1?focus=appr-1"]);
    expect(stored(store)).toMatchObject({
      origin: ORIGIN,
      rowId: "row-1",
      seenTarget: "approval:appr-1",
    });
    cleanup();
    registration.dispose();
  });

  it("KIN-MOBILE-001 R7: a tap whose link points at another origin lands on the list, never that thread", async () => {
    const source = taps(null);
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });

    // The routing policy refuses a link outside the paired origin and falls
    // back to the list (`route.ts` `readLink`); the tap is still claimed once.
    source.live(
      response("approval", "appr-1", "https://elsewhere.example.com/tasks/task-1"),
    );
    await flush();

    expect(navigations).toEqual(["/list"]);
    expect(stored(store)?.seenTarget).toBe("approval:appr-1");
    cleanup();
  });

  it("KIN-NOTIFY-001: a task notification with no card lands on its conversation through wirePush", async () => {
    const source = taps(null);
    const store = memoryStore();
    const navigations: string[] = [];
    const cleanup = wirePush({
      notifications: source.notifications,
      session: async () => SESSION,
      store,
      navigate: (href) => navigations.push(href),
    });

    source.live(response("task", "task-7", `${ORIGIN}/tasks/task-7`));
    await flush();

    // The node's link is a web-console URL; the phone lands on its own
    // conversation route, and the delivery is claimed in the same write.
    expect(navigations).toEqual(["/thread/task-7"]);
    expect(stored(store)?.seenTarget).toBe("task:task-7");
    cleanup();
  });
});

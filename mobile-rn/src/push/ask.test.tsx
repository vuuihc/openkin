import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SESSION_KEY, type SecureBackend } from "../auth/tokenStore";
import { t } from "../i18n";
import PushAskGate from "./askGate";
import { PUSH_KEY, type PushApi, type PushRecord } from "./register";

const ORIGIN = "https://kin.example.com";
const TOKEN = "ab".repeat(32);

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(record?: Partial<PushRecord>): MemoryStore {
  const map = new Map<string, string>([
    [SESSION_KEY, JSON.stringify({ kind: "node", origin: ORIGIN, token: "node-token-a" })],
  ]);
  if (record !== undefined) {
    map.set(
      PUSH_KEY,
      JSON.stringify({
        installId: `push-${"1".repeat(32)}`, origin: ORIGIN, rowId: "row-1", askDismissed: false, seenTarget: null, ...record,
      } satisfies PushRecord),
    );
  }
  return {
    map,
    getItemAsync: async (k) => map.get(k) ?? null,
    setItemAsync: async (k, v) => { map.set(k, v); },
    deleteItemAsync: async (k) => { map.delete(k); },
  };
}

function notifications(granted: boolean, status: string, onRequest = { granted, status }) {
  let perm = { granted, status };
  return {
    getPermissionsAsync: jest.fn(async () => perm),
    requestPermissionsAsync: jest.fn(async () => ((perm = onRequest), perm)),
    getDevicePushTokenAsync: jest.fn(async () => ({ type: "ios", data: TOKEN })),
  };
}

function recordingApi() {
  const register = jest.fn<PushApi["register"]>(async () => ({ ok: true, data: { id: "row-1" } }));
  const remove = jest.fn<PushApi["remove"]>(async () => ({ ok: true, data: undefined }));
  return { api: { register, remove } as PushApi, register };
}

const stored = (store: MemoryStore): PushRecord | null => {
  const raw = store.map.get(PUSH_KEY);
  return raw === undefined ? null : (JSON.parse(raw) as PushRecord);
};

async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
}

async function mountGate(deps: Parameters<typeof PushAskGate>[0]["deps"]) {
  const screen = await render(<PushAskGate deps={deps} origin={ORIGIN} />);
  await waitFor(() => {
    expect(
      screen.queryByText(t("settings.push.enable")) ??
        screen.queryByText(t("settings.push.openSettings")) ??
        screen.queryByText(t("settings.push.heading")),
    ).not.toBeNull();
  });
  return screen;
}

describe("KIN-MOBILE-001 R7 push ask sheet", () => {
  it("KIN-MOBILE-001 R7: prompts only on tap, registers, and meets modal/44pt accessibility", async () => {
    const store = memoryStore();
    const platform = notifications(false, "undetermined", { granted: true, status: "granted" });
    const rec = recordingApi();
    const screen = await mountGate({ store, notifications: platform, api: rec.api });

    expect(screen.getByText(t("settings.push.prompt"))).toBeTruthy();
    expect(screen.getByText(t("settings.push.enable"))).toBeTruthy();
    expect(screen.getByTestId("push-ask-card").props.accessibilityViewIsModal).toBe(true);
    for (const id of ["push-ask-primary", "push-ask-dismiss"]) {
      const style = StyleSheet.flatten(screen.getByTestId(id).props.style) as { minHeight?: number; minWidth?: number };
      expect(style.minHeight ?? 0).toBeGreaterThanOrEqual(44);
      expect(style.minWidth ?? 0).toBeGreaterThanOrEqual(44);
    }
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(rec.register).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("push-ask-primary"));
    await waitFor(() => expect(platform.requestPermissionsAsync).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(rec.register).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(t("settings.push.enable"))).toBeNull());
  });

  it("KIN-MOBILE-001 R7: dismissing persists and stays hidden on next launch without registering", async () => {
    const store = memoryStore();
    const platform = notifications(false, "undetermined");
    const rec = recordingApi();
    const screen = await mountGate({ store, notifications: platform, api: rec.api });

    await fireEvent.press(screen.getByTestId("push-ask-dismiss"));
    await waitFor(() => expect(stored(store)?.askDismissed).toBe(true));
    await waitFor(() => expect(screen.queryByText(t("settings.push.enable"))).toBeNull());
    expect(rec.register).not.toHaveBeenCalled();
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    await screen.unmount();

    const p2 = notifications(false, "undetermined");
    const r2 = recordingApi();
    const second = await render(<PushAskGate deps={{ store, notifications: p2, api: r2.api }} origin={ORIGIN} />);
    await waitFor(() => expect(p2.getPermissionsAsync).toHaveBeenCalled());
    await flush(1);
    expect(second.queryByText(t("settings.push.heading"))).toBeNull();
    expect(p2.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(r2.register).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R7: denied permission opens settings instead of prompting", async () => {
    const platform = notifications(false, "denied");
    const rec = recordingApi();
    const openSettings = jest.fn();
    const screen = await mountGate({ store: memoryStore(), notifications: platform, api: rec.api, openSettings });
    expect(screen.getByText(t("settings.push.denied"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("push-ask-primary"));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(rec.register).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R7: dismissed record never flashes while reading; granted re-registers silently", async () => {
    const inner = memoryStore({ askDismissed: true });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const deferredStore: MemoryStore = {
      ...inner,
      getItemAsync: async (k) => { if (k === PUSH_KEY) await gate; return inner.getItemAsync(k); },
    };
    const p1 = notifications(false, "undetermined");
    const r1 = recordingApi();
    const s1 = await render(<PushAskGate deps={{ store: deferredStore, notifications: p1, api: r1.api }} origin={ORIGIN} />);
    await flush();
    expect(p1.getPermissionsAsync).not.toHaveBeenCalled();
    expect(s1.queryByText(t("settings.push.heading"))).toBeNull();
    release();
    await waitFor(() => expect(p1.getPermissionsAsync).toHaveBeenCalled());
    await flush();
    expect(s1.queryByText(t("settings.push.heading"))).toBeNull();
    expect(r1.register).not.toHaveBeenCalled();
    await s1.unmount();

    const p2 = notifications(true, "granted");
    const r2 = recordingApi();
    const s2 = await render(<PushAskGate deps={{ store: memoryStore({ rowId: "row-1" }), notifications: p2, api: r2.api }} origin={ORIGIN} />);
    await waitFor(() => expect(p2.getPermissionsAsync).toHaveBeenCalled());
    expect(s2.queryByText(t("settings.push.heading"))).toBeNull();
    expect(p2.requestPermissionsAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(r2.register).toHaveBeenCalledTimes(1));
  });
});

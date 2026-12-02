import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SESSION_KEY, type SecureBackend } from "../auth/tokenStore";
import { t } from "../i18n";
import PushAskGate from "./askGate";
import { PUSH_KEY, type PushApi, type PushRecord } from "./register";

/**
 * KIN-MOBILE-001 §8 / R7 — the one-time ask, and the honest alternatives.
 * KIN-NOTIFY-001 — this sheet is the iPhone surface's only notification UI.
 *
 * Never prompt on load: the system dialog may only follow the tap on 开启通知.
 * A dismissed ask stays dismissed; a denied permission offers 打开系统设置
 * instead; the sheet is modal and every action meets the 44pt floor. The gate
 * is rendered with injected dependencies, and copy is read through `t`.
 */

const ORIGIN = "https://kin.example.com";
const TOKEN = "ab".repeat(32);

type MemoryStore = SecureBackend & { map: Map<string, string> };

function memoryStore(record?: Partial<PushRecord>): MemoryStore {
  const map = new Map<string, string>();
  map.set(
    SESSION_KEY,
    JSON.stringify({ kind: "node", origin: ORIGIN, token: "node-token-a" }),
  );
  if (record !== undefined) {
    map.set(
      PUSH_KEY,
      JSON.stringify({
        installId: `push-${"1".repeat(32)}`,
        origin: ORIGIN,
        rowId: "row-1",
        askDismissed: false,
        seenTarget: null,
        ...record,
      } satisfies PushRecord),
    );
  }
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

function notifications(
  granted: boolean,
  status: string,
  grantedOnRequest: { granted: boolean; status: string } = { granted, status },
) {
  // The system dialog is the only path that can turn `undetermined` into
  // `granted`; every later read sees the answer the person gave.
  let permission = { granted, status };
  return {
    getPermissionsAsync: jest.fn(async () => permission),
    requestPermissionsAsync: jest.fn(async () => {
      permission = grantedOnRequest;
      return permission;
    }),
    getDevicePushTokenAsync: jest.fn(async () => ({ type: "ios", data: TOKEN })),
  };
}

function recordingApi(): {
  api: PushApi;
  register: jest.Mock<PushApi["register"]>;
} {
  const register = jest.fn<PushApi["register"]>(async () => ({
    ok: true,
    data: { id: "row-1" },
  }));
  const remove = jest.fn<PushApi["remove"]>(async () => ({
    ok: true,
    data: undefined,
  }));
  return { api: { register, remove }, register };
}

function stored(store: MemoryStore): PushRecord | null {
  const raw = store.map.get(PUSH_KEY);
  return raw === undefined ? null : (JSON.parse(raw) as PushRecord);
}

/**
 * A store whose record read stays pending until `release()`, so the mount
 * order (dismissal before permission) is observable.
 */
function deferredRecordStore(record: Partial<PushRecord>): {
  store: MemoryStore;
  release: () => void;
} {
  const inner = memoryStore(record);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const store: MemoryStore = {
    ...inner,
    getItemAsync: async (key) => {
      if (key === PUSH_KEY) await gate;
      return inner.getItemAsync(key);
    },
  };
  return { store, release: () => release() };
}

/** Let queued reads and their state updates settle. */
async function flush(times = 4): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Let the gate's mount reads settle. */
async function mountGate(
  deps: Parameters<typeof PushAskGate>[0]["deps"],
): ReturnType<typeof render> {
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
  it("KIN-MOBILE-001 R7: the ask sheet offers 开启通知 only after a tap and uses the signed copy", async () => {
    const store = memoryStore();
    const platform = notifications(false, "undetermined", {
      granted: true,
      status: "granted",
    });
    const recorder = recordingApi();
    const screen = await mountGate({
      store,
      notifications: platform,
      api: recorder.api,
    });

    expect(screen.getByText(t("settings.push.prompt"))).toBeTruthy();
    expect(screen.getByText(t("settings.push.enable"))).toBeTruthy();
    // Mount reads the permission; it never asks for it.
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("push-ask-primary"));
    await waitFor(() =>
      expect(platform.requestPermissionsAsync).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(recorder.register).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText(t("settings.push.enable"))).toBeNull(),
    );
  });

  it("KIN-MOBILE-001 R7: dismissing the sheet keeps it away on later launches without registering", async () => {
    const store = memoryStore();
    const platform = notifications(false, "undetermined");
    const recorder = recordingApi();
    const screen = await mountGate({
      store,
      notifications: platform,
      api: recorder.api,
    });

    await fireEvent.press(screen.getByTestId("push-ask-dismiss"));
    await waitFor(() => expect(stored(store)?.askDismissed).toBe(true));
    await waitFor(() =>
      expect(screen.queryByText(t("settings.push.enable"))).toBeNull(),
    );
    expect(recorder.register).not.toHaveBeenCalled();
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    await screen.unmount();

    // The next launch with the same store stays quiet.
    const nextPlatform = notifications(false, "undetermined");
    const nextRecorder = recordingApi();
    const second = await render(
      <PushAskGate
        deps={{ store, notifications: nextPlatform, api: nextRecorder.api }}
        origin={ORIGIN}
      />,
    );
    await waitFor(() =>
      expect(nextPlatform.getPermissionsAsync).toHaveBeenCalled(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(second.queryByText(t("settings.push.heading"))).toBeNull();
    expect(nextPlatform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(nextRecorder.register).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R7: a denied permission offers 打开系统设置 instead of asking again", async () => {
    const store = memoryStore();
    const platform = notifications(false, "denied");
    const recorder = recordingApi();
    const openSettings = jest.fn();
    const screen = await mountGate({
      store,
      notifications: platform,
      api: recorder.api,
      openSettings,
    });

    expect(screen.getByText(t("settings.push.denied"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("push-ask-primary"));

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R7: the sheet is modal to assistive tech and every action is 44pt", async () => {
    const store = memoryStore();
    const platform = notifications(false, "undetermined");
    const recorder = recordingApi();
    const screen = await mountGate({
      store,
      notifications: platform,
      api: recorder.api,
    });

    const card = screen.getByTestId("push-ask-card");
    expect(card.props.accessibilityViewIsModal).toBe(true);

    for (const testID of ["push-ask-primary", "push-ask-dismiss"]) {
      const style = StyleSheet.flatten(
        screen.getByTestId(testID).props.style,
      ) as { minHeight?: number; minWidth?: number };
      expect(style.minHeight ?? 0).toBeGreaterThanOrEqual(44);
      expect(style.minWidth ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  it("KIN-MOBILE-001 R7: a dismissed ask never flashes open while the record is still being read", async () => {
    const { store, release } = deferredRecordStore({ askDismissed: true });
    const platform = notifications(false, "undetermined");
    const recorder = recordingApi();
    const screen = await render(
      <PushAskGate
        deps={{ store, notifications: platform, api: recorder.api }}
        origin={ORIGIN}
      />,
    );

    // The dismissal has not been read yet: the permission is not read and the
    // sheet is not drawn. A dismissed phone sees nothing on launch, never a
    // sheet that opens and closes again.
    await flush();
    expect(platform.getPermissionsAsync).not.toHaveBeenCalled();
    expect(screen.queryByText(t("settings.push.heading"))).toBeNull();

    release();
    await waitFor(() =>
      expect(platform.getPermissionsAsync).toHaveBeenCalled(),
    );
    await flush();
    expect(screen.queryByText(t("settings.push.heading"))).toBeNull();
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(recorder.register).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it("KIN-MOBILE-001 R7: a granted permission re-registers on launch without showing the sheet", async () => {
    const store = memoryStore({ rowId: "row-1" });
    const platform = notifications(true, "granted");
    const recorder = recordingApi();
    const screen = await render(
      <PushAskGate deps={{ store, notifications: platform, api: recorder.api }} origin={ORIGIN} />,
    );

    await waitFor(() => expect(platform.getPermissionsAsync).toHaveBeenCalled());
    expect(screen.queryByText(t("settings.push.heading"))).toBeNull();
    expect(platform.requestPermissionsAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(recorder.register).toHaveBeenCalledTimes(1));
  });
});

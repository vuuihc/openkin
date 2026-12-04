import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { useEffect as mockUseEffect } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";

let mockWidth = 820;
let mockParams: { thread?: string } = {};
const mockFocusCallbacks: Array<() => void> = [];
const mockRouter = { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() };

function mockListProbe({ onOpen, onNeedsPairing, focusEpoch, returnFocusEpoch }: {
  onOpen: (taskId: string) => void;
  onNeedsPairing?: () => void;
  focusEpoch?: number;
  returnFocusEpoch?: number;
}) {
  return (
    <View testID="list-screen">
      <Pressable onPress={() => onOpen("task-a")} testID="row-a"><Text>task-a</Text></Pressable>
      <Text onPress={() => onNeedsPairing?.()} testID="needs-pairing">needs pairing</Text>
      <Text testID="epoch">{String(focusEpoch ?? 0)}</Text>
      <Text testID="return-epoch">{String(returnFocusEpoch ?? 0)}</Text>
    </View>
  );
}

function mockConversationProbe({ taskId, onPendingSettled, onRunChanged }: {
  taskId: string;
  onPendingSettled?: () => void;
  onRunChanged?: () => void;
}) {
  return (
    <View>
      <Text testID="conversation">{taskId}</Text>
      <Text testID="pending-wiring">{onPendingSettled === undefined ? "none" : "wired"}</Text>
      <Text testID="run-wiring">{onRunChanged === undefined ? "none" : "wired"}</Text>
      <Text onPress={() => onPendingSettled?.()} testID="settle">settle</Text>
      <Text onPress={() => onRunChanged?.()} testID="run-changed">run changed</Text>
    </View>
  );
}

function mockAskProbe({ origin }: { origin: string | null }) {
  return <Text testID="ask-origin">{origin ?? "null"}</Text>;
}

jest.mock("../src/layout/useListWidth", () => ({ useListWidth: () => mockWidth }));
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => { mockFocusCallbacks.push(cb); mockUseEffect(() => { cb(); }, [cb]); },
}));
jest.mock("../src/auth/pairing", () => ({ pairing: { startRoute: jest.fn() } }));
jest.mock("../src/screens/ListScreen", () => ({ __esModule: true, default: mockListProbe }));
jest.mock("../src/screens/ConversationScreen", () => ({ __esModule: true, default: mockConversationProbe }));
jest.mock("../src/push/askGate", () => ({ __esModule: true, default: mockAskProbe }));

import ListRoute from "./list";

const LIST: AppState = { route: "list", reason: "none", origin: "https://kin.example.com", tasks: [], display: null };
const startRoute = jest.mocked(pairing.startRoute);
const backEvent = { type: "hardwareBackPress" as const, timeStamp: 0 };

function deferred() {
  let resolve!: (s: AppState) => void;
  const promise = new Promise<AppState>((settle) => { resolve = settle; });
  return { promise, resolve };
}

async function renderLoaded() {
  const screen = await render(<ListRoute />);
  await waitFor(() => expect(screen.getByTestId("ask-origin")).toBeTruthy());
  return screen;
}

describe("KIN-MOBILE-001: list route boot, focus & split", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWidth = 820;
    mockParams = {};
    mockFocusCallbacks.length = 0;
    startRoute.mockResolvedValue(LIST);
  });

  it("KIN-MOBILE-001 R2: paints the list first, gates push ask on origin, and routes expired resume", async () => {
    startRoute.mockReturnValue(new Promise<AppState>(() => {}));
    const pending = await render(<ListRoute />);
    expect(pending.getByTestId("list-screen")).toBeTruthy();

    const resume = deferred();
    startRoute.mockReturnValue(resume.promise);
    const screen = await render(<ListRoute />);
    expect(screen.queryByTestId("ask-origin")).toBeNull();
    await fireEvent.press(screen.getByTestId("needs-pairing"));
    expect(mockRouter.replace).not.toHaveBeenCalled();

    resume.resolve({ ...LIST, route: "pairing", reason: "expired" });
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/pair?reason=expired"));

    const ready = deferred();
    startRoute.mockReturnValue(ready.promise);
    const okScreen = await render(<ListRoute />);
    ready.resolve(LIST);
    await waitFor(() => expect(okScreen.getByTestId("ask-origin").props.children).toBe(LIST.origin));
  });

  it("KIN-MOBILE-001 R5/§2: bumps focusEpoch and returnFocusEpoch on refocus, not at mount", async () => {
    const screen = await renderLoaded();
    expect(screen.getByTestId("epoch").props.children).toBe("0");
    expect(screen.getByTestId("return-epoch").props.children).toBe("0");
    await act(async () => { mockFocusCallbacks[0]!(); });
    await waitFor(() => expect(screen.getByTestId("epoch").props.children).toBe("1"));
    expect(screen.getByTestId("return-epoch").props.children).toBe("1");
  });

  it("KIN-MOBILE-001: at 820 opens tapped rows, deep links, and split callbacks beside a 304pt list", async () => {
    const screen = await renderLoaded();
    const column = StyleSheet.flatten(screen.getByTestId("list-split-column").props.style);
    expect(column.width).toBe(304);
    expect(column.flexGrow).toBe(0);
    expect(screen.getByText(t("sessions.selectConversation"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("row-a"));
    expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: "task-a" });
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(screen.getByTestId("epoch").props.children).toBe("1");

    mockParams = { thread: "task-a" };
    const linked = await renderLoaded();
    expect(linked.getByTestId("conversation").props.children).toBe("task-a");
    expect(linked.getByTestId("pending-wiring").props.children).toBe("wired");
    expect(linked.getByTestId("run-wiring").props.children).toBe("wired");
    await fireEvent.press(linked.getByTestId("settle"));
    await waitFor(() => expect(linked.getByTestId("epoch").props.children).toBe("1"));
    await fireEvent.press(linked.getByTestId("run-changed"));
    await waitFor(() => expect(linked.getByTestId("epoch").props.children).toBe("2"));
  });

  it("KIN-MOBILE-001: handles Android back in split, phone taps, deep-link handoff, and shrinking 820 -> 390", async () => {
    const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
    const spy = jest.spyOn(BackHandler, "addEventListener").mockImplementation((_e, h) => {
      handlers.push(h);
      return { remove: jest.fn() };
    });
    try {
      mockParams = { thread: "task-7" };
      const split = await renderLoaded();
      let handled: boolean | undefined;
      await act(async () => { handled = handlers[0]!(backEvent); });
      expect(handled).toBe(true);
      expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: undefined });

      mockRouter.setParams.mockClear();
      mockWidth = 390;
      await split.rerender(<ListRoute />);
      await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-7"));
      expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: undefined });
      expect(mockRouter.replace).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }

    mockRouter.push.mockClear();
    mockRouter.setParams.mockClear();
    mockWidth = 390;
    mockParams = {};
    const phone = await renderLoaded();
    expect(phone.queryByTestId("list-split-column")).toBeNull();
    await fireEvent.press(phone.getByTestId("row-a"));
    expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-a");
    expect(mockRouter.setParams).not.toHaveBeenCalled();

    mockRouter.push.mockClear();
    mockParams = { thread: "task-a" };
    const handoff = await renderLoaded();
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-a"));
    expect(handoff.queryByTestId("conversation")).toBeNull();
    expect(handoff.queryByTestId("run-wiring")).toBeNull();
  });
});

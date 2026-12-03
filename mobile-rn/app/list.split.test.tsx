import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";

/**
 * KIN-MOBILE-001 R3 — the list route across the 768pt boundary.
 *
 * The presentation is proven in `src/layout/SplitListLayout.test.tsx`; this
 * suite is about the route's navigations: a row tap at 820 rewrites the
 * `thread` URL param (the right pane follows it) and re-reads the list's
 * badges, a row tap at 390 still pushes `/thread/<id>`, shrinking a split to
 * phone width hands the same task id to the stack route without losing the
 * list beneath it, and Android's system back closes the split's conversation.
 *
 * `useListWidth` and the two screens are mocked so the route is exercised
 * without a window or a network; `expo-router` records the calls.
 */

let mockWidth = 820;
let mockParams: { thread?: string } = {};
const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  setParams: jest.fn(),
};

function mockListProbe({
  onOpen,
  focusEpoch,
}: {
  onOpen: (taskId: string) => void;
  focusEpoch?: number;
}) {
  return (
    <View testID="list-probe">
      <Pressable onPress={() => onOpen("task-a")} testID="row-a">
        <Text>task-a</Text>
      </Pressable>
      <Text testID="epoch">{String(focusEpoch ?? 0)}</Text>
    </View>
  );
}

function mockConversationProbe({
  taskId,
  onPendingSettled,
  onRunChanged,
}: {
  taskId: string;
  onPendingSettled?: () => void;
  onRunChanged?: () => void;
}) {
  return (
    <View>
      <Text testID="conversation">{taskId}</Text>
      <Text testID="pending-wiring">
        {onPendingSettled === undefined ? "none" : "wired"}
      </Text>
      <Text testID="run-wiring">
        {onRunChanged === undefined ? "none" : "wired"}
      </Text>
      <Text onPress={() => onPendingSettled?.()} testID="settle">
        settle
      </Text>
      <Text onPress={() => onRunChanged?.()} testID="run-changed">
        run changed
      </Text>
    </View>
  );
}

jest.mock("../src/layout/useListWidth", () => ({
  useListWidth: () => mockWidth,
}));

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => {},
  useLocalSearchParams: () => mockParams,
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    startRoute: jest.fn(async () => ({
      route: "list",
      reason: "none",
      origin: "https://kin.example.com",
      tasks: [],
      display: null,
    })),
  },
}));

jest.mock("../src/screens/ListScreen", () => ({
  __esModule: true,
  default: mockListProbe,
}));

jest.mock("../src/screens/ConversationScreen", () => ({
  __esModule: true,
  default: mockConversationProbe,
}));

import { t } from "../src/i18n";
import ListRoute from "./list";

type BackHandlerListener = Parameters<typeof BackHandler.addEventListener>[1];

async function renderLoaded() {
  const screen = await render(<ListRoute />);
  await waitFor(() => expect(screen.getByTestId("list-probe")).toBeTruthy());
  return screen;
}

describe("KIN-MOBILE-001: the list route across the split boundary", () => {
  beforeEach(() => {
    mockWidth = 820;
    mockParams = {};
    mockRouter.push.mockClear();
    mockRouter.replace.mockClear();
    mockRouter.setParams.mockClear();
  });

  it("KIN-MOBILE-001: at 820 a row tap shows that conversation beside the list and the URL carries the task id", async () => {
    const screen = await renderLoaded();

    // 304pt column that cannot grow or shrink away from the signed width,
    // empty right pane until something is chosen.
    const column = StyleSheet.flatten(
      screen.getByTestId("list-split-column").props.style,
    );
    expect(column.width).toBe(304);
    expect(column.flexGrow).toBe(0);
    expect(screen.getByText(t("sessions.selectConversation"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("row-a"));

    expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: "task-a" });
    expect(mockRouter.push).not.toHaveBeenCalled();
    // The list is still there, and it re-read the server's badges because the
    // split has no focus change to signal a return (KIN-MOBILE-001 R5).
    expect(screen.getByTestId("list-probe")).toBeTruthy();
    expect(screen.getByTestId("epoch").props.children).toBe("1");
  });

  it("KIN-MOBILE-001: at 820 a deep link's task id opens its conversation beside the list", async () => {
    mockParams = { thread: "task-7" };
    const screen = await renderLoaded();

    expect(screen.getByTestId("conversation").props.children).toBe("task-7");
    expect(screen.getByTestId("list-probe")).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 §8: a settled pending decision in the list route's split re-reads the list's badges", async () => {
    // The list beside the conversation counts 待批 from its own read; a
    // decision made in the right pane must drop that count without leaving
    // the route (story §8: 待批计数以服务端为准). The conversation route
    // already wires this; the list route did not.
    mockParams = { thread: "task-a" };
    const screen = await renderLoaded();

    expect(screen.getByTestId("pending-wiring").props.children).toBe("wired");
    expect(screen.getByTestId("epoch").props.children).toBe("0");

    await fireEvent.press(screen.getByTestId("settle"));

    await waitFor(() =>
      expect(screen.getByTestId("epoch").props.children).toBe("1"),
    );
  });

  it("KIN-MOBILE-001 §2: a send that starts a run in the list route's split re-reads the list's row statuses", async () => {
    // The detail pane says 运行中 from the moment the prompt is accepted; the
    // row beside it still says 已完成 until something bumps the data epoch.
    // The conversation's own running transition is that signal.
    mockParams = { thread: "task-a" };
    const screen = await renderLoaded();

    expect(screen.getByTestId("run-wiring").props.children).toBe("wired");
    expect(screen.getByTestId("epoch").props.children).toBe("0");

    await fireEvent.press(screen.getByTestId("run-changed"));

    await waitFor(() =>
      expect(screen.getByTestId("epoch").props.children).toBe("1"),
    );
  });

  it("KIN-MOBILE-001 §2: at 390 the list route hands the conversation off and draws no conversation pane", async () => {
    // A phone has no list pane beside the conversation: the route pushes the
    // stack route and the split layout draws only the list, so the
    // conversation (and any callback it was given) is never mounted and
    // cannot re-read a screen that is not there.
    mockWidth = 390;
    mockParams = { thread: "task-a" };
    const screen = await renderLoaded();

    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-a"),
    );
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(screen.queryByTestId("run-wiring")).toBeNull();
  });

  it("KIN-MOBILE-001: at 820 Android's system back closes the conversation instead of the app", async () => {
    const handlers: BackHandlerListener[] = [];
    const spy = jest
      .spyOn(BackHandler, "addEventListener")
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return { remove: jest.fn() };
      });
    try {
      mockParams = { thread: "task-7" };
      await renderLoaded();
      expect(handlers.length).toBeGreaterThan(0);

      const handled = handlers[0]!({ type: "hardwareBackPress", timeStamp: 0 });

      expect(handled).toBe(true);
      expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: undefined });
    } finally {
      spy.mockRestore();
    }
  });

  it("KIN-MOBILE-001: at 390 a row tap still pushes the stack route", async () => {
    mockWidth = 390;
    const screen = await renderLoaded();

    expect(screen.queryByTestId("list-split-column")).toBeNull();
    await fireEvent.press(screen.getByTestId("row-a"));

    expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-a");
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001: shrinking 820 to 390 keeps the task id on the stack route over the list", async () => {
    mockParams = { thread: "task-7" };
    const screen = await renderLoaded();
    expect(screen.getByTestId("conversation").props.children).toBe("task-7");

    mockWidth = 390;
    await screen.rerender(<ListRoute />);

    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-7"),
    );
    // The list's own param is cleared before the push, so Back lands on the
    // list instead of bouncing into the conversation again.
    expect(mockRouter.setParams).toHaveBeenCalledWith({ thread: undefined });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

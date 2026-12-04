import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { BackHandler, Text, View } from "react-native";

let mockWidth = 390;
let mockId = "task-7";
const mockRouter = { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn(), setParams: jest.fn() };
const backEvent = { type: "hardwareBackPress" as const, timeStamp: 0 };

function mockListProbe({ onOpen, focusEpoch }: { onOpen: (id: string) => void; focusEpoch?: number }) {
  return (
    <View testID="list-probe">
      <Text onPress={() => onOpen("task-9")} testID="row-nine">task-9</Text>
      <Text testID="epoch">{String(focusEpoch ?? 0)}</Text>
    </View>
  );
}

function mockConversationProbe({ taskId, onPendingSettled, onRunChanged }: { taskId: string; onPendingSettled?: () => void; onRunChanged?: () => void }) {
  return (
    <View>
      <Text testID="conversation">{taskId}</Text>
      <Text testID="settle-wiring">{onPendingSettled === undefined ? "none" : "wired"}</Text>
      <Text testID="run-wiring">{onRunChanged === undefined ? "none" : "wired"}</Text>
      <Text onPress={() => onPendingSettled?.()} testID="settle">settle</Text>
      <Text onPress={() => onRunChanged?.()} testID="run-changed">run changed</Text>
    </View>
  );
}

jest.mock("../../src/layout/useListWidth", () => ({ useListWidth: () => mockWidth }));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({ id: mockId }) }));
jest.mock("../../src/screens/ListScreen", () => ({ __esModule: true, default: mockListProbe }));
jest.mock("../../src/screens/ConversationScreen", () => ({ __esModule: true, default: mockConversationProbe }));

import ThreadRoute from "./[id]";

describe("KIN-MOBILE-001: the conversation route across the split boundary", () => {
  beforeEach(() => {
    mockWidth = 390;
    mockId = "task-7";
    jest.clearAllMocks();
    mockRouter.canGoBack.mockReturnValue(true);
  });

  it("KIN-MOBILE-001: phone vs split wiring, rotation, and row switching", async () => {
    const phone = await render(<ThreadRoute />);
    expect(phone.getByTestId("conversation").props.children).toBe("task-7");
    expect(phone.queryByTestId("list-probe")).toBeNull();
    expect(phone.getByTestId("settle-wiring").props.children).toBe("none");
    expect(phone.getByTestId("run-wiring").props.children).toBe("none");

    mockWidth = 820;
    await phone.rerender(<ThreadRoute />);
    expect(phone.getByTestId("conversation").props.children).toBe("task-7");
    expect(phone.getByTestId("list-probe")).toBeTruthy();
    expect(phone.getByTestId("list-split-column")).toBeTruthy();
    expect(phone.getByTestId("settle-wiring").props.children).toBe("wired");
    expect(phone.getByTestId("run-wiring").props.children).toBe("wired");
    expect(phone.getByTestId("epoch").props.children).toBe("0");

    await fireEvent.press(phone.getByTestId("settle"));
    await waitFor(() => expect(phone.getByTestId("epoch").props.children).toBe("1"));
    await fireEvent.press(phone.getByTestId("run-changed"));
    await waitFor(() => expect(phone.getByTestId("epoch").props.children).toBe("2"));

    mockId = "task-9";
    await phone.rerender(<ThreadRoute />);
    await waitFor(() => expect(phone.getByTestId("epoch").props.children).toBe("3"));
    expect(phone.getByTestId("conversation").props.children).toBe("task-9");
    await phone.rerender(<ThreadRoute />);
    expect(phone.getByTestId("epoch").props.children).toBe("3");

    await fireEvent.press(phone.getByTestId("row-nine"));
    expect(mockRouter.setParams).toHaveBeenCalledWith({ id: "task-9" });
  });

  it("KIN-MOBILE-001: at 820 Android back calls router.back() or replaces /list when deep-linked", async () => {
    const handlers: Parameters<typeof BackHandler.addEventListener>[1][] = [];
    const spy = jest.spyOn(BackHandler, "addEventListener").mockImplementation((_e, h) => {
      handlers.push(h);
      return { remove: jest.fn() };
    });
    try {
      mockWidth = 820;
      await render(<ThreadRoute />);
      expect(handlers.length).toBeGreaterThan(0);
      let handled: boolean | undefined;
      await act(async () => { handled = handlers[0]!(backEvent); });
      expect(handled).toBe(true);
      expect(mockRouter.back).toHaveBeenCalledTimes(1);

      mockRouter.canGoBack.mockReturnValueOnce(false);
      await act(async () => { handlers[0]!(backEvent); });
      expect(mockRouter.replace).toHaveBeenCalledWith("/list");
    } finally {
      spy.mockRestore();
    }
  });
});

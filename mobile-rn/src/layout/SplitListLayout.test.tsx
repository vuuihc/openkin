import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";
import { palette } from "../theme/tokens";
import SplitListLayout from "./SplitListLayout";
import { SPLIT_LIST_WIDTH, SPLIT_MIN_WIDTH, splitFor } from "./split";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;
const EMPTY_LABEL = "Pick a chat to read it here";

function LateAnswer({ taskId }: { taskId: string }) {
  const [answer, setAnswer] = useState("pending");
  useEffect(() => {
    const timer = setTimeout(() => setAnswer(`answer:${taskId}`), 50);
    return () => clearTimeout(timer);
  }, []);
  return <Text testID="conversation">{answer}</Text>;
}

function Harness({ width }: { width: number }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <SplitListLayout
      conversation={selected === null ? null : <LateAnswer taskId={selected} />}
      emptyLabel={EMPTY_LABEL}
      list={
        <View testID="list-probe">
          <Pressable onPress={() => setSelected("task-a")} testID="row-a"><Text>task-a</Text></Pressable>
          <Pressable onPress={() => setSelected("task-b")} testID="row-b"><Text>task-b</Text></Pressable>
        </View>
      }
      selectedTaskId={selected}
      width={width}
    />
  );
}

const rootBg = (screen: Awaited<ReturnType<typeof render>>) => StyleSheet.flatten(screen.getByTestId("list-layout").props.style).backgroundColor;

describe("KIN-MOBILE-001: split layout & presentation", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    systemScheme.mockReset();
    systemScheme.mockReturnValue("light");
  });
  afterEach(() => { jest.useRealTimers(); });

  it.each([
    [390, { mode: "stack" }],
    [767, { mode: "stack" }],
    [768, { mode: "split", listWidth: 304 }],
    [820, { mode: "split", listWidth: 304 }],
  ])("KIN-MOBILE-001: splitFor(%i)", (width, expected) => {
    expect(SPLIT_MIN_WIDTH).toBe(768);
    expect(SPLIT_LIST_WIDTH).toBe(304);
    expect(splitFor(width)).toEqual(expected);
  });

  it("KIN-MOBILE-001: 767pt stays the phone stack while 768pt+ splits beside a 304pt column", async () => {
    const stack = await render(<Harness width={767} />);
    const stackStyle = StyleSheet.flatten(stack.getByTestId("list-stack-column").props.style);
    expect(stackStyle.flex).toBe(1);
    expect(stackStyle.width).toBeUndefined();
    expect(stack.queryByTestId("list-split-column")).toBeNull();
    expect(stack.queryByTestId("list-split-conversation")).toBeNull();
    await fireEvent.press(stack.getByTestId("row-a"));
    expect(stack.queryByTestId("conversation")).toBeNull();

    const split = await render(<Harness width={768} />);
    expect(split.getByTestId("list-split-conversation")).toBeTruthy();
    const colStyle = StyleSheet.flatten(split.getByTestId("list-split-column").props.style);
    expect(colStyle.width).toBe(304);
    expect(colStyle.flexGrow).toBe(0);
    expect(colStyle.flexShrink).toBe(0);
  });

  it("KIN-MOBILE-001: tapping a row opens the conversation, cancels prior late answers, and makes no fetch", async () => {
    const fetchSpy = jest.fn();
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const screen = await render(<Harness width={820} />);
      expect(screen.getByText(EMPTY_LABEL)).toBeTruthy();
      expect(screen.queryByTestId("conversation")).toBeNull();
      await fireEvent.press(screen.getByTestId("row-a"));
      expect(screen.getByTestId("list-probe")).toBeTruthy();
      expect(screen.getByTestId("conversation").props.children).toBe("pending");
      expect(screen.queryByText(EMPTY_LABEL)).toBeNull();
      await fireEvent.press(screen.getByTestId("row-b"));
      await act(() => jest.advanceTimersByTime(100));
      expect(screen.getByTestId("conversation").props.children).toBe("answer:task-b");
      expect(screen.queryByText("answer:task-a")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });

  it.each(["dark", "light"] as const)("KIN-MOBILE-001 R3: the split paints the %s page background", async (scheme) => {
    systemScheme.mockReturnValue(scheme);
    const empty = await render(<SplitListLayout conversation={null} emptyLabel={EMPTY_LABEL} list={<Text>list</Text>} selectedTaskId={null} width={820} />);
    expect(empty.getByText(EMPTY_LABEL)).toBeTruthy();
    expect(rootBg(empty)).toBe(palette[scheme].bg);
    expect(StyleSheet.flatten(empty.getByTestId("list-split-conversation").props.style).backgroundColor).toBeUndefined();
    expect(StyleSheet.flatten(empty.getByText(EMPTY_LABEL).parent?.props.style)?.backgroundColor).toBeUndefined();

    const selected = await render(<SplitListLayout conversation={<Text>chat</Text>} emptyLabel={EMPTY_LABEL} list={<Text>list</Text>} selectedTaskId="task-a" width={820} />);
    expect(rootBg(selected)).toBe(palette[scheme].bg);
    const stack = await render(<SplitListLayout conversation={<Text>chat</Text>} emptyLabel={EMPTY_LABEL} list={<Text>list</Text>} selectedTaskId="task-a" width={767} />);
    expect(stack.queryByTestId("list-split-conversation")).toBeNull();
    expect(rootBg(stack)).toBe(palette[scheme].bg);
  });
});

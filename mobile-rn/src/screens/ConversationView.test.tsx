import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import { FlatList, KeyboardAvoidingView, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { ChatItem, ProgressItem, ToolStep, Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { t } from "../i18n";
import { palette } from "../theme/tokens";
import { createReadingMemory, type ReadingMemory } from "../thread/readingMemory";
import type { ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

const TASK_ID = "task-view";
const OTHER_ID = "task-elsewhere";
const VIEWPORT_HEIGHT = 800;

type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;
type View = Awaited<ReturnType<typeof render>>;
type FiberNode = { elementType?: unknown; memoizedProps?: Record<string, unknown>; return?: FiberNode | null };

const state = (turns: Turn[], overrides: Partial<ThreadState> = {}): ThreadState => ({
  taskId: TASK_ID,
  title: "Morning planning",
  status: "ready",
  turns,
  running: false,
  sendQueue: [],
  banner: null,
  reason: null,
  ...overrides,
});

const userTurn = (text: string): Turn => ({ kind: "user", item: { kind: "message", key: `user-${text}`, speaker: "you", text } });
const message = (key: string, text: string): ChatItem => ({ kind: "message", key, speaker: "kin", text });
const agentTurn = (items: ChatItem[]): Turn => ({ kind: "agent", speaker: "kin", items });
const toolStep = (overrides: Partial<ToolStep> = {}): ToolStep => ({
  kind: "tool",
  key: "call-1",
  speaker: "kin",
  name: "bash",
  summary: "checking the suite",
  status: "done",
  input: { command: "npm test" },
  output: "all green",
  ...overrides,
});
const toolCard = (key: string, steps: ToolStep[]): ProgressItem => ({ kind: "progress", key, speaker: "kin", steps });
const noteCard = (key: string, text: string): ProgressItem => ({
  kind: "progress",
  key,
  speaker: "kin",
  prose: true,
  steps: [{ kind: "note", key, speaker: "kin", text, status: "running", source: "reasoning" }],
});

const onBack = jest.fn();
let readingMemory: ReadingMemory;
let scrollToEnd: ReturnType<typeof jest.spyOn>;
let scrollToOffset: ReturnType<typeof jest.spyOn>;

const viewElement = (turns: Turn[], extra: ViewProps = {}, taskId = TASK_ID) => (
  <ConversationView onBack={onBack} readingMemory={readingMemory} state={state(turns, { taskId })} t={t} {...extra} />
);
const renderView = (turns: Turn[], extra: ViewProps = {}, taskId = TASK_ID) => render(viewElement(turns, extra, taskId));

const listOf = (view: View) => view.getByTestId("conversation:turns");
const contentHeight = (view: View, height: number) => fireEvent(listOf(view), "contentSizeChange", 390, height);
const scrollTo = (view: View, offset: number, height: number) =>
  fireEvent.scroll(listOf(view), {
    nativeEvent: { contentOffset: { x: 0, y: offset }, contentSize: { width: 390, height }, layoutMeasurement: { width: 390, height: VIEWPORT_HEIGHT } },
  });

function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((c) => strings(c, out));
  else if (node && typeof node === "object" && (node as { children?: unknown }).children !== undefined) {
    strings((node as { children?: unknown }).children, out);
  }
  return out;
}

beforeEach(() => {
  onBack.mockClear();
  readingMemory = createReadingMemory();
  scrollToEnd = jest.spyOn(FlatList.prototype, "scrollToEnd");
  scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset");
});

afterEach(() => {
  scrollToEnd.mockRestore();
  scrollToOffset.mockRestore();
});

describe("KIN-MOBILE-001 R4 loading, safe area, markdown & tables", () => {
  it("KIN-MOBILE-001 R4: first load draws accessible 44pt skeleton leaving chrome live; refresh keeps turns; error draws retry", async () => {
    const view = await renderView([], { onSend: jest.fn(), state: state([], { status: "loading" }) });
    const skeleton = view.getByTestId("conversation-skeleton");
    expect(skeleton.props.accessible).toBe(true);
    expect(skeleton.props.accessibilityLabel).toBe(t("common.loading"));
    expect(view.queryByText(t("common.loading"))).toBeNull();
    expect(view.getAllByTestId("conversation-skeleton-bar")).toHaveLength(5);
    const toolBar = view.getByTestId("conversation-skeleton-tool");
    expect(StyleSheet.flatten(toolBar.props.style).minHeight).toBeGreaterThanOrEqual(44);
    for (const bar of [...view.getAllByTestId("conversation-skeleton-bar"), toolBar]) {
      expect(bar.props.accessibilityRole).toBeUndefined();
      expect(bar.props.accessibilityLabel).toBeUndefined();
      expect(bar.props.onPress).toBeUndefined();
      await fireEvent.press(bar);
    }
    expect(onBack).not.toHaveBeenCalled();
    expect(view.getByTestId("conversation:back")).toBeTruthy();
    expect(view.getByTestId("conversation:composer")).toBeTruthy();
    expect(view.getByTestId("conversation:send")).toBeTruthy();

    const refreshing = await renderView([], { state: state([userTurn("kept while refreshing")], { status: "loading" }) });
    expect(refreshing.getByText("kept while refreshing")).toBeTruthy();
    expect(refreshing.queryByTestId("conversation-skeleton")).toBeNull();

    const errored = await renderView([], { onRetry: jest.fn(), state: state([], { status: "error", reason: "unreachable" }) });
    expect(errored.getByTestId("conversation:retry")).toBeTruthy();
    expect(errored.queryByTestId("conversation-skeleton")).toBeNull();
  });

  it("KIN-MOBILE-001 R4: safe-area insets pad header/dock and composer rides inside KeyboardAvoidingView", async () => {
    const renderInsets = (top: number, bottom: number) =>
      render(
        <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top, left: 0, right: 0, bottom } }}>
          <ConversationView onBack={onBack} onSend={jest.fn()} state={state([])} t={t} />
        </SafeAreaProvider>,
      );

    const notched = await renderInsets(59, 34);
    expect(StyleSheet.flatten(notched.getByTestId("conversation:header").props.style).paddingTop).toBe(67);
    expect(StyleSheet.flatten(notched.getByTestId("conversation:composerDock").props.style).paddingBottom).toBe(42);
    let box: FiberNode | null = notched.getByTestId("conversation:composerBar").unstable_fiber as FiberNode | null;
    while (box && box.elementType !== KeyboardAvoidingView) box = box.return ?? null;
    expect(box?.memoizedProps?.behavior).toBe("padding");
    expect(box?.memoizedProps?.keyboardVerticalOffset).toBe(0);

    const compact = await renderInsets(0, 0);
    expect(StyleSheet.flatten(compact.getByTestId("conversation:header").props.style).paddingTop).toBe(12);
    expect(StyleSheet.flatten(compact.getByTestId("conversation:composerDock").props.style).paddingBottom).toBe(24);
  });

  it("KIN-MOBILE-001 R4 / KIN-MOBILE-002 R4a: renders markdown blocks, horizontal tables, and keeps pipe errors plain", async () => {
    const md = ["## 结论", "- 一", "- 二", "```ts", "const a = 1;", "```", "> 引用", "---", "| 步骤 | 状态 |", "| --- | --- |", "| 打开 | 完成 |"].join("\n");
    const mdView = await renderView([agentTurn([message("m1", md)])]);
    expect(mdView.getByTestId("conversation:md:h2:0").props.accessibilityRole).toBe("header");
    expect(mdView.getByText("结论")).toBeTruthy();
    expect(mdView.getByTestId("conversation:md:ul:1")).toBeTruthy();
    expect(mdView.getByTestId("conversation:md:code:2")).toBeTruthy();
    expect(mdView.getByText("const a = 1;")).toBeTruthy();
    expect(mdView.getByTestId("conversation:md:quote:3")).toBeTruthy();
    expect(mdView.getByTestId("conversation:md:hr:4")).toBeTruthy();
    expect(mdView.getByTestId("conversation:md:table:5")).toBeTruthy();
    expect(mdView.getByTestId("conversation:table:0").props.horizontal).toBe(true);
    expect(within(mdView.getByTestId("conversation:table:0")).getAllByRole("header")).toHaveLength(2);
    for (const text of strings(mdView.toJSON())) {
      expect(text).not.toMatch(/^\s*(?:#{1,3}\s|[-*+]\s|>\s?)/);
      expect(text).not.toContain("```");
      expect(text.trim()).not.toBe("---");
      expect(text).not.toContain("| --- |");
    }

    const plain = await renderView([agentTurn([message("m1", "只有一段话。")])]);
    expect(plain.queryAllByTestId(/^conversation:md:/)).toHaveLength(1);
    expect(StyleSheet.flatten(plain.getByTestId("conversation:md:p:0").props.style)).toMatchObject({ fontSize: 16, color: palette.light.text });

    const tableMsg = ["跑完的结果如下：", "| 步骤 | 状态 |", "| --- | --- |", "| 打开 | 完成 |", "全部通过。"].join("\n");
    const withSiblings = await renderView([
      agentTurn([message("m1", tableMsg), { kind: "meta", key: "m2", label: "used 3 tools" }, toolCard("call-1", [toolStep()])]),
    ]);
    expect(withSiblings.getByText("跑完的结果如下：")).toBeTruthy();
    expect(withSiblings.getByText("全部通过。")).toBeTruthy();
    expect(withSiblings.getByText("used 3 tools")).toBeTruthy();
    expect(withSiblings.getByTestId("conversation:tool:call-1").props.accessibilityState).toEqual({ expanded: false });

    const pipeError = "| code | detail |\n| --- | --- |\n| E1 | failed |";
    const errView = await renderView([agentTurn([{ kind: "error", key: "e1", message: pipeError }])]);
    expect(errView.queryAllByTestId(/^conversation:table:/)).toHaveLength(0);
    expect(strings(errView.toJSON())).toContain(pipeError);
  });
});

describe("KIN-MOBILE-001 R4/§3 reading long threads & restoring scroll place", () => {
  it("KIN-MOBILE-001 R4: opens at last turn, re-issues clamped opening frames, settles when stationary or dragged", async () => {
    const clamped = await renderView([userTurn("one"), userTurn("two"), userTurn("three")], { readingMemory: createReadingMemory() });
    await contentHeight(clamped, 2400);
    expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
    await scrollTo(clamped, 400, 2400);
    await contentHeight(clamped, 2500);
    await scrollTo(clamped, 500, 2500);
    await contentHeight(clamped, 2600);
    expect(scrollToEnd).toHaveBeenCalledTimes(3);
    await clamped.unmount();

    scrollToEnd.mockClear();
    const unmoved = await renderView([userTurn("one"), userTurn("two")], { readingMemory: createReadingMemory() });
    await contentHeight(unmoved, 300);
    await scrollTo(unmoved, 0, 2400);
    await contentHeight(unmoved, 2500);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    await unmoved.unmount();

    scrollToEnd.mockClear();
    const settled = await renderView([userTurn("one"), userTurn("two")], { readingMemory: createReadingMemory() });
    await contentHeight(settled, 1600);
    await scrollTo(settled, 400, 1600);
    await contentHeight(settled, 1800);
    await scrollTo(settled, 400, 1800);
    await contentHeight(settled, 2000);
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
    await settled.unmount();

    scrollToEnd.mockClear();
    const dragged = await renderView([userTurn("one"), userTurn("two")], { readingMemory: createReadingMemory() });
    await contentHeight(dragged, 300);
    await fireEvent(listOf(dragged), "scrollBeginDrag");
    await scrollTo(dragged, 400, 2400);
    await contentHeight(dragged, 2500);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R4: pauses pinning while reading above end, re-pins at bottom, keeps offset on same rerender", async () => {
    const turns = [userTurn("one"), userTurn("two")];
    const view = await renderView(turns);
    await contentHeight(view, 1600);
    await view.rerender(viewElement(turns));
    await contentHeight(view, 1600);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);

    await scrollTo(view, 1600, 1600);
    await scrollTo(view, 0, 1600);
    await view.rerender(viewElement([...turns, userTurn("three")]));
    await contentHeight(view, 1800);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);

    await scrollTo(view, 1800, 1800);
    await view.rerender(viewElement([...turns, userTurn("three"), userTurn("four")]));
    await contentHeight(view, 2000);
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
    expect(scrollToEnd).toHaveBeenLastCalledWith({ animated: false });
  });

  it("KIN-MOBILE-001 R4: 44pt tool row expands, survives streamed note, and 300-turn list virtualizes", async () => {
    const tool = toolStep();
    const second = toolStep({ key: "call-2", output: "second result" });
    const single = await renderView([agentTurn([toolCard("call-1", [tool])])]);
    const row = single.getByTestId("conversation:tool:call-1");
    expect(row.props.accessibilityRole).toBe("button");
    expect(row.props.accessibilityState).toEqual({ expanded: false });
    expect(StyleSheet.flatten(row.props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(single.queryByText("all green")).toBeNull();
    await fireEvent.press(row);
    expect(single.getByTestId("conversation:tool:call-1").props.accessibilityState).toEqual({ expanded: true });
    expect(single.getByText("all green")).toBeTruthy();

    const streamed = await renderView([userTurn("run"), agentTurn([toolCard("call-1", [tool, second])])]);
    await fireEvent.press(streamed.getByTestId("conversation:tools:call-1"));
    await fireEvent.press(streamed.getByTestId("conversation:tool:call-1"));
    await streamed.rerender(
      viewElement([userTurn("run"), agentTurn([noteCard("note-1", "checking the suite"), toolCard("reprojected", [tool, second, toolStep({ key: "call-3" })])])]),
    );
    expect(streamed.getByText("checking the suite")).toBeTruthy();
    expect(streamed.getByText("all green")).toBeTruthy();
    expect(streamed.getByTestId("conversation:tools:call-1").props.accessibilityState).toEqual({ expanded: true });
    expect(streamed.getByTestId("conversation:tool:call-1").props.accessibilityState).toEqual({ expanded: true });

    const longList = await renderView(Array.from({ length: 300 }, (_, i) => userTurn(`turn ${i}`)));
    const rows = longList.queryAllByTestId(/^conversation:turn:/);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(300);
  });

  it("KIN-MOBILE-001 §3/§4: reopening restores scrolled offset, survives short layout, yields to drag, and preserves live edge", async () => {
    const turns = [userTurn("one"), userTurn("two")];
    const first = await renderView(turns);
    await contentHeight(first, 1600);
    await scrollTo(first, 0, 1600);
    expect(readingMemory.read(TASK_ID)).toBeNull();
    await first.unmount();

    const reopened = await renderView(turns);
    await contentHeight(reopened, 1600);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    await reopened.rerender(viewElement([...turns, userTurn("three")]));
    await contentHeight(reopened, 1800);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    await reopened.unmount();

    scrollToEnd.mockClear();
    scrollToOffset.mockClear();
    const deepMem = createReadingMemory();
    const deep1 = await renderView(turns, { readingMemory: deepMem });
    await contentHeight(deep1, 4000);
    await scrollTo(deep1, 3000, 4000);
    await deep1.unmount();
    expect(deepMem.read(TASK_ID)).toEqual({ offset: 3000, pinned: false });

    scrollToEnd.mockClear();
    const deep2 = await renderView(turns, { readingMemory: deepMem });
    await contentHeight(deep2, 1200);
    await scrollTo(deep2, 400, 1200);
    await contentHeight(deep2, 4000);
    expect(scrollToOffset).toHaveBeenCalledTimes(2);
    expect(scrollToOffset).toHaveBeenNthCalledWith(2, { offset: 3000, animated: false });
    expect(scrollToEnd).not.toHaveBeenCalled();
    await scrollTo(deep2, 3000, 4000);
    await contentHeight(deep2, 4400);
    expect(scrollToOffset).toHaveBeenCalledTimes(2);
    await deep2.unmount();

    scrollToEnd.mockClear();
    scrollToOffset.mockClear();
    const dragged = await renderView(turns, { readingMemory: deepMem });
    await contentHeight(dragged, 1200);
    await fireEvent(listOf(dragged), "scrollBeginDrag");
    await scrollTo(dragged, 100, 1200);
    await contentHeight(dragged, 4000);
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToEnd).not.toHaveBeenCalled();
    await dragged.unmount();

    scrollToEnd.mockClear();
    scrollToOffset.mockClear();
    const edgeMem = createReadingMemory();
    const edge1 = await renderView(turns, { readingMemory: edgeMem });
    await contentHeight(edge1, 1600);
    await scrollTo(edge1, 1600, 1600);
    await edge1.unmount();
    const edge2 = await renderView(turns, { readingMemory: edgeMem });
    await contentHeight(edge2, 1800);
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 §3: isolates reading memory across tasks and in-place conversation swaps", async () => {
    const a = [userTurn("a one"), userTurn("a two")];
    const b = [userTurn("b one"), userTurn("b two")];
    const first = await renderView(a);
    await contentHeight(first, 1600);
    await scrollTo(first, 0, 1600);
    await first.unmount();

    const other = await renderView(b, {}, OTHER_ID);
    await contentHeight(other, 1600);
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
    expect(scrollToOffset).not.toHaveBeenCalled();
    await other.unmount();

    const back = await renderView(a);
    await contentHeight(back, 1600);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    await back.unmount();

    const swapMem = createReadingMemory();
    const swap = await renderView(a, { readingMemory: swapMem });
    await contentHeight(swap, 1600);
    await scrollTo(swap, 0, 1600);
    await swap.rerender(viewElement(b, { readingMemory: swapMem }, OTHER_ID));
    expect(swapMem.read(TASK_ID)).toEqual({ offset: 0, pinned: false });
    expect(swapMem.read(OTHER_ID)).toBeNull();
    await swap.unmount();
    expect(swapMem.read(OTHER_ID)).toBeNull();
    expect(swapMem.read(TASK_ID)).toEqual({ offset: 0, pinned: false });
  });
});

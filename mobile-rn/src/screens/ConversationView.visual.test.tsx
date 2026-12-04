import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, FlatList, Platform, StyleSheet, useColorScheme, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Approval } from "../../../ui/src/api/contract";
import type { ChatItem, ProgressItem, ToolStep, Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { focusNode } from "../a11y/focus";
import type { ApprovalEntry, ApprovalsState } from "../approvals/approvalsModel";
import { t } from "../i18n";
import { GLASS_FALLBACK } from "../native/glass";
import { HEADER_ROW_HEIGHT, headerTopInset, headerTotalHeight, composerBottomInset } from "../native/insets";
import type { ProvidersView } from "../providers/providersModel";
import { palette, radius } from "../theme/tokens";
import type { ThreadState } from "../thread/threadModel";
import type { ApprovalsScreenProps } from "./Approvals";
import ConversationView from "./ConversationView";
import { SHEET_DISMISS_DISTANCE } from "./sheetDrag";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("expo-glass-effect", () => ({ __esModule: true, GlassView: "GlassView" }));

const focusMock = jest.mocked(focusNode);
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;
const isReduceTransparencyEnabled = jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled");
const addEventListener = jest.spyOn(AccessibilityInfo, "addEventListener");

const TASK_ID = "task-visual";
const MONO = Platform.select({ ios: "Menlo", default: "monospace" });
const EMPTY_USAGE: ProvidersView = { status: "empty", days: 30, providers: [], usage: [] };
const idT = (key: string): string => key;

type View = Awaited<ReturnType<typeof render>>;
type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;
type FiberNode = { elementType?: unknown; memoizedProps?: Record<string, unknown>; return?: FiberNode | null };

const userTurn = (text: string): Turn => ({ kind: "user", item: { kind: "message", key: `user-${text}`, speaker: "you", text } });
const message = (key: string, text: string): ChatItem => ({ kind: "message", key, speaker: "kin", text });
const agentTurn = (...items: ChatItem[]): Turn => ({ kind: "agent", speaker: "kin", items });
const agentTurnBy = (speaker: string, ...items: ChatItem[]): Turn => ({ kind: "agent", speaker, items });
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

const styleOf = (node: { props: { style?: unknown } }): Record<string, unknown> =>
  (StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>) ?? {}) as Record<string, unknown>;
const idStyle = (view: View, id: string) => styleOf(view.getByTestId(id)) as ViewStyle;
const labelStyle = (view: View, id: string, text: string) => StyleSheet.flatten(within(view.getByTestId(id)).getByText(text).props.style) as TextStyle;

function pendingApprovals(): ApprovalsScreenProps {
  const rec: Approval = { id: "a1", task_id: TASK_ID, kind: "tool_use", payload: { tool_name: "Bash", input: { command: "npm test" } }, decision: "pending", created_at: 1 };
  const entry: ApprovalEntry = { key: "approval:a1", kind: "approval", id: "a1", createdAt: 1, approval: rec, phase: "idle", pending: true };
  const s: ApprovalsState = { status: "ready", items: [entry], pendingCount: 1, online: true, revision: 1 };
  return { state: s, t, onApprove: jest.fn(), onDeny: jest.fn(), onAnswer: jest.fn() };
}

const makeState = (turns: Turn[], overrides: Partial<ThreadState> = {}): ThreadState => ({
  taskId: TASK_ID,
  title: "一轮对话",
  status: "ready",
  turns,
  running: false,
  sendQueue: [],
  banner: null,
  reason: null,
  ...overrides,
});

const renderView = (turns: Turn[], overrides: Partial<ThreadState> = {}, extra: ViewProps = {}) =>
  render(<ConversationView onBack={jest.fn()} state={makeState(turns, overrides)} t={t} {...extra} />);

const renderSafe = (turns: Turn[] = [], top = 0, bottom = 34, extra: ViewProps = {}) =>
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top, left: 0, right: 0, bottom } }}>
      <ConversationView onBack={jest.fn()} state={makeState(turns, { title: "Glass header" })} t={t} {...extra} />
    </SafeAreaProvider>,
  );

const focusSnapshots: Array<Record<string, unknown> | undefined> = [];
const textOf = (props: Record<string, unknown> | undefined) =>
  Array.isArray(props?.children) ? props.children.map(String).join("") : String(props?.children ?? "");
const focusedTestIDs = () =>
  focusMock.mock.calls.map(([ref]) => (ref as { current?: { props?: Record<string, unknown> } })?.current?.props?.testID);
const focusedLast = () =>
  (focusMock.mock.calls[focusMock.mock.calls.length - 1]?.[0] as { current?: { props?: Record<string, unknown> } } | undefined)?.current?.props;

beforeEach(() => {
  jest.clearAllMocks();
  focusSnapshots.length = 0;
  focusMock.mockImplementation((ref) => {
    focusSnapshots.push((ref as { current?: { props?: Record<string, unknown> } } | null)?.current?.props);
    return true;
  });
  systemScheme.mockReturnValue("light");
  isReduceTransparencyEnabled.mockResolvedValue(false);
  addEventListener.mockImplementation(() => ({ remove: jest.fn() }) as never);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("KIN-MOBILE-002 R4b/R4c/R4d reading surface, craft, tools & agent identity", () => {
  it("KIN-MOBILE-002 R4b: user bubble scheme, 3pt agent spines (blue/green/red/orange), and standalone no-spine", async () => {
    for (const scheme of ["light", "dark"] as const) {
      systemScheme.mockReturnValue(scheme);
      const bubble = await renderView([userTurn("把结论写成三条。")]);
      expect(styleOf(bubble.getByTestId("conversation:turn:0"))).toMatchObject({
        alignSelf: "flex-end",
        backgroundColor: palette[scheme].bubbleUser,
        borderRadius: 18,
        maxWidth: "82%",
        paddingHorizontal: 16,
        paddingVertical: 11,
      });
      const ink = styleOf(bubble.getByText("把结论写成三条。"));
      expect(ink.color).toBe(palette[scheme].onBrand);
      expect(ink.color).not.toBe(palette[scheme].text);
    }

    systemScheme.mockReturnValue("light");
    const spines = await renderView(
      [userTurn("一"), agentTurn(message("a1", "答完了")), userTurn("二"), agentTurn(message("a2", "在做"))],
      { running: true },
    );
    expect(styleOf(spines.getByTestId("conversation:turn:1"))).toMatchObject({ borderLeftColor: palette.light.green, borderLeftWidth: 3, paddingLeft: 8 });
    expect(styleOf(spines.getByTestId("conversation:turn:3"))).toMatchObject({ borderLeftColor: palette.light.blue, borderLeftWidth: 3, paddingLeft: 8 });
    expect(styleOf(spines.getByTestId("conversation:turn:0")).borderLeftWidth).toBeUndefined();

    const errored = await renderView([agentTurn(message("a2", "一半"), { kind: "error", key: "e1", message: "失败" })]);
    expect(styleOf(errored.getByTestId("conversation:turn:0")).borderLeftColor).toBe(palette.light.red);

    const stopped = await renderView([userTurn("一"), agentTurn(message("a2", "一半"), { kind: "meta", key: "s1", label: t("chat.stoppedNote") }), userTurn("二")], { running: true });
    expect(styleOf(stopped.getByTestId("conversation:turn:1")).borderLeftColor).toBe(palette.light.red);

    const orange = await renderView([agentTurn(message("m1", "要你批准"))], { running: true }, { approvals: pendingApprovals() });
    expect(styleOf(orange.getByTestId("conversation:turn:0")).borderLeftColor).toBe(palette.light.orange);

    const standalone = await renderView([
      { kind: "standalone", item: { kind: "error", key: "e1", message: "读取失败" } },
      { kind: "standalone", item: { kind: "meta", key: "s1", label: t("chat.stoppedNote") } },
    ]);
    for (const id of ["conversation:turn:0", "conversation:turn:1"]) {
      expect(styleOf(standalone.getByTestId(id)).borderLeftWidth).toBeUndefined();
      expect(styleOf(standalone.getByTestId(id)).paddingLeft).toBeUndefined();
    }
  });

  it("KIN-MOBILE-002 R4b: inline emphasis, code fences, unmatched markers, safe/unsafe links, and 16pt/23 typography", async () => {
    const inline = await renderView([agentTurn(message("m1", "**结论** 是 *重点*，跑 `npm test`。\n\n- 第一 **加粗** 项\n- 第二 `cmd` 项\n- 甲"))]);
    expect(styleOf(inline.getByText("结论")).fontWeight).toBe("700");
    expect(styleOf(inline.getByText("重点")).fontStyle).toBe("italic");
    expect(styleOf(inline.getByText("npm test"))).toMatchObject({ backgroundColor: palette.light.fillStrong, color: palette.light.blueInk, fontFamily: MONO });
    expect(styleOf(inline.getByText("加粗")).fontWeight).toBe("700");
    expect(styleOf(inline.getByText("cmd"))).toMatchObject({ backgroundColor: palette.light.fillStrong, fontFamily: MONO });
    expect(styleOf(inline.getByTestId("conversation:md:p:0"))).toMatchObject({ fontSize: 16, lineHeight: 23 });
    expect(styleOf(within(inline.getByTestId("conversation:md:ul:1")).getByText("甲"))).toMatchObject({ fontSize: 16, lineHeight: 23 });

    const literal = "const a = `x`; // **not bold**";
    const fenced = await renderView([agentTurn(message("m1", ["看：", "```", literal, "```"].join("\n")))]);
    expect(styleOf(fenced.getByText(literal)).fontFamily).toBe(MONO);
    expect(styleOf(fenced.getByText(literal)).fontWeight).not.toBe("700");

    const unmatched = "未闭合 **粗体 与 孤立 `反引号";
    expect((await renderView([agentTurn(message("m1", unmatched))])).getByText(unmatched)).toBeTruthy();

    const links = await renderView([agentTurn(message("m1", "见 [文档](https://kin.test/doc) 与 [点我](javascript:alert)。"))]);
    const label = links.getByText("文档");
    expect(styleOf(label)).toMatchObject({ color: palette.light.blueInk, textDecorationLine: "underline" });
    expect(label.props.onPress).toBeUndefined();
    expect(links.queryByRole("link")).toBeNull();
    expect(links.getByTestId("conversation:md:p:0").props.children).toEqual(["见 ", expect.anything(), " 与 ", "点我", "。"]);
  });

  it("KIN-MOBILE-002 R4b/R4c/R4d: craft header, collapsed/expanded tools, and agent identity rows", async () => {
    const headerView = await renderView([userTurn("在吗"), agentTurn(message("m1", "在"))], { running: true, tokensUsed: 1545 }, { usage: { state: EMPTY_USAGE, onSelectWindow: jest.fn() } });
    expect(styleOf(headerView.getByTestId("conversation:back"))).toMatchObject({ backgroundColor: palette.light.fill, borderRadius: 22, minHeight: 44, minWidth: 44 });
    expect(headerView.getByTestId("conversation:back").props.accessibilityLabel).toBe(t("app.back"));
    expect(styleOf(headerView.getByTestId("conversation:title"))).toMatchObject({ fontSize: 17, fontWeight: "600" });
    expect(within(headerView.getByTestId("conversation:header-subtitle")).getByText(t("sessions.statusRunning"))).toBeTruthy();
    expect(within(headerView.getByTestId("conversation:header-subtitle")).getByText("Kin")).toBeTruthy();
    expect(styleOf(headerView.getByTestId("conversation:usage"))).toMatchObject({ backgroundColor: palette.light.fill, borderRadius: 18, minHeight: 44, minWidth: 44 });
    expect(styleOf(within(headerView.getByTestId("conversation:usage")).getByText(`${t("usage.title")} 1.5k`))).toMatchObject({ fontSize: 13, fontWeight: "700" });

    const activityView = await renderView([userTurn("在吗"), agentTurn(message("a1", "在的。"))], { running: true, tokensUsed: 1545 });
    expect(styleOf(within(activityView.getByTestId("conversation:activity")).getByText(t("chat.activityRunningTokens", { tokens: "1.5k" })))).toMatchObject({ fontSize: 13, color: palette.light.blueInk });
    expect(styleOf(activityView.getByTestId("conversation:activity-dot", { includeHiddenElements: true }))).toMatchObject({ width: 6, height: 6, borderRadius: 3 });

    const groupView = await renderView([agentTurn(toolCard("work", [toolStep(), toolStep({ key: "call-2", summary: "running" })]))]);
    expect(styleOf(groupView.getByTestId("conversation:tools:call-1"))).toMatchObject({ backgroundColor: palette.light.fill, borderRadius: 12, paddingHorizontal: 12, minHeight: 44 });

    for (const scheme of ["light", "dark"] as const) {
      systemScheme.mockReturnValue(scheme);
      const steps = Array.from({ length: 6 }, (_, i) => toolStep({ key: `call-${i}` }));
      const g = await renderView([agentTurn(toolCard("work", steps))]);
      const btn = g.getByRole("button", { name: "6 个工具调用 · 全部完成" });
      expect(styleOf(btn).minHeight).toBeGreaterThanOrEqual(44);
      expect(styleOf(btn).borderWidth ?? 0).toBe(0);
      const lbl = g.getByText("6 个工具调用 · 全部完成");
      expect(styleOf(lbl)).toMatchObject({ color: palette[scheme].secondary, fontSize: 13 });
      expect(lbl.props.numberOfLines).toBeUndefined();
      await fireEvent.press(btn);
      expect(g.getAllByText("bash")).toHaveLength(6);
    }

    systemScheme.mockReturnValue("light");
    const longName = "very-long-tool-name-".repeat(6);
    const singleTool = await renderView([agentTurn(toolCard("call-1", [toolStep({ name: longName })]))]);
    const nameNode = singleTool.getByText(longName);
    expect(nameNode.props.numberOfLines).toBe(1);
    expect(nameNode.props.ellipsizeMode).toBe("tail");
    expect(styleOf(nameNode)).toMatchObject({ fontFamily: MONO, fontSize: 13 });
    expect(styleOf(singleTool.getByText(t("chat.progress.done"))).fontFamily).toBe(MONO);
    expect(singleTool.getByText(t("chat.progress.details"))).toBeTruthy();
    await fireEvent.press(singleTool.getByTestId("conversation:tool:call-1"));
    for (const n of [singleTool.getByText(/"command": "npm test"/), singleTool.getByText("all green")]) {
      expect(styleOf(n).fontFamily).toBe(MONO);
      expect(styleOf(n).fontSize as number).toBeGreaterThanOrEqual(12);
      expect(styleOf(n).fontSize as number).toBeLessThanOrEqual(13);
    }

    systemScheme.mockReturnValue("dark");
    const claude = await renderView([agentTurnBy("claude-code", message("m1", "done"))]);
    const cName = within(claude.getByTestId("conversation:turn:0:identity")).getByText("Claude Code");
    expect(styleOf(cName)).toMatchObject({ color: palette.dark.secondary, fontSize: 13, fontWeight: "600" });
    const dot = claude.getByTestId("conversation:turn:0:identity-dot", { includeHiddenElements: true });
    expect(styleOf(dot)).toMatchObject({ backgroundColor: palette.dark.agentClaude, borderRadius: 3, height: 6, width: 6 });
    expect(dot.props.accessibilityElementsHidden).toBe(true);
    expect(dot.props.importantForAccessibility).toBe("no-hide-descendants");

    systemScheme.mockReturnValue("light");
    const multi = await renderView([
      agentTurnBy("codex", { kind: "meta", key: "n1", label: "已停止" }, toolCard("c1", [toolStep()]), message("c2", "done")),
      agentTurnBy("mystery-agent", message("x1", "done")),
      userTurn("谢谢"),
      { kind: "standalone", item: { kind: "error", key: "e1", message: "读取失败" } },
    ]);
    expect(multi.getByText("Codex")).toBeTruthy();
    expect(styleOf(multi.getByTestId("conversation:turn:0:identity-dot", { includeHiddenElements: true })).backgroundColor).toBe(palette.light.agentCodex);
    expect(styleOf(multi.getByTestId("conversation:turn:1:identity-dot", { includeHiddenElements: true })).backgroundColor).toBe(palette.light.blue);
    expect(multi.getAllByTestId("conversation:turn:0:identity")).toHaveLength(1);
    for (const idx of [2, 3]) expect(multi.queryByTestId(`conversation:turn:${idx}:identity`)).toBeNull();
  });
});

describe("KIN-MOBILE-002 R5 / R7 / §3/§7 composer capsule, glass header & focus", () => {
  it("KIN-MOBILE-002 R5: composer capsule tokens, 44pt Send states, pending approval outline, Stop, and queue", async () => {
    for (const scheme of ["light", "dark"] as const) {
      systemScheme.mockReturnValue(scheme);
      const view = await renderSafe([], 0, 34, { onSend: jest.fn() });
      const bar = view.getByTestId("conversation:composerBar");
      const barStyle = idStyle(view, "conversation:composerBar");
      expect(barStyle).toMatchObject({
        borderRadius: radius.composer,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: palette[scheme].hairlineStrong,
        overflow: "hidden",
        marginHorizontal: 16,
        backgroundColor: "transparent",
        marginBottom: 8,
        paddingHorizontal: 16,
        paddingVertical: 12,
      });
      expect(barStyle.borderTopWidth).toBeUndefined();
      expect(within(bar).getByTestId(/^glass-/)).toBeTruthy();
      expect(idStyle(view, "conversation:composerDock").paddingBottom).toBe(composerBottomInset(34));
    }

    systemScheme.mockReturnValue("light");
    const onSend = jest.fn();
    const sendView = await renderSafe([], 0, 34, { onSend });
    expect(idStyle(sendView, "conversation:send")).toMatchObject({ width: 44, height: 44, borderRadius: radius.composer, backgroundColor: "transparent" });
    expect(labelStyle(sendView, "conversation:send", "↑")).toMatchObject({ color: palette.light.blueInk, fontSize: 22 });
    await fireEvent.changeText(sendView.getByTestId("conversation:composer"), "ship the capsule");
    expect(idStyle(sendView, "conversation:send").backgroundColor).toBe(palette.light.blue);
    expect(labelStyle(sendView, "conversation:send", "↑").color).toBe(palette.light.onBrand);
    await fireEvent.press(sendView.getByTestId("conversation:send"));
    expect(onSend).toHaveBeenCalledWith("ship the capsule");

    const onPendingSend = jest.fn();
    const pending = await renderSafe([], 0, 34, { approvals: pendingApprovals(), onSend: onPendingSend });
    await fireEvent.changeText(pending.getByTestId("conversation:composer"), "still send this");
    expect(idStyle(pending, "conversation:send").backgroundColor).toBe("transparent");
    expect(labelStyle(pending, "conversation:send", "↑").color).toBe(palette.light.blueInk);
    expect(pending.getByTestId("conversation:send").props.accessibilityState).toEqual({ disabled: false, busy: false });
    await fireEvent.press(pending.getByTestId("conversation:send"));
    expect(onPendingSend).toHaveBeenCalledWith("still send this");

    const running = await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 34 } }}>
        <ConversationView onBack={jest.fn()} onSend={jest.fn()} onStop={jest.fn()} onWithdraw={jest.fn()} state={makeState([], { running: true, sendQueue: [{ id: "q1", text: "then run the lint" }] })} t={t} />
      </SafeAreaProvider>,
    );
    expect(idStyle(running, "conversation:stop")).toMatchObject({ width: 44, height: 44, borderRadius: radius.composer, backgroundColor: "transparent", borderWidth: StyleSheet.hairlineWidth, borderColor: palette.light.hairlineStrong });
    expect(labelStyle(running, "conversation:stop", t("composer.stop"))).toMatchObject({ color: palette.light.redInk, fontSize: 13 });
    expect(running.getByTestId("conversation:send")).toBeTruthy();
    expect(within(running.getByTestId("conversation:composerBar")).getByText("then run the lint")).toBeTruthy();
    expect(idStyle(running, "conversation:withdraw:q1").minHeight).toBeGreaterThanOrEqual(44);
    expect(idStyle(running, "conversation:queue").gap).toBe(6);
  });

  it("KIN-MOBILE-001 R7: glass header, reduce transparency fallback, header spacer inset, and floating chrome", async () => {
    const onUsageClose = jest.fn();
    const view = await renderSafe([userTurn("hello")], 59, 0, {
      onSend: jest.fn(),
      usage: { state: EMPTY_USAGE, onSelectWindow: jest.fn(), onClose: onUsageClose },
    });
    const header = view.getByTestId("conversation:header");
    expect(within(header).getByTestId("glass-blur")).toBeTruthy();
    expect(within(header).queryByTestId("glass-opaque")).toBeNull();
    expect(styleOf(header)).toMatchObject({ backgroundColor: "transparent", position: "absolute", top: 0, borderBottomWidth: StyleSheet.hairlineWidth });
    expect((styleOf(header).zIndex as number) > 0).toBe(true);
    expect(within(header).getAllByTestId(/^conversation:(?:back|title|usage)$/).map((n) => n.props.testID)).toEqual([
      "conversation:back",
      "conversation:title",
      "conversation:usage",
    ]);

    const spacer = view.getByTestId("conversation:header-spacer", { includeHiddenElements: true });
    let node = spacer.unstable_fiber as FiberNode | null;
    while (node && node.elementType !== FlatList) node = node.return ?? null;
    const listHeader = node?.memoizedProps?.ListHeaderComponent as ReactElement<{ children?: ReactNode }>;
    expect((Children.toArray(listHeader.props.children)[0] as ReactElement<{ testID?: string }>)?.props.testID).toBe("conversation:header-spacer");
    expect(styleOf(spacer).height).toBe(headerTotalHeight(59));
    expect(headerTotalHeight(59)).toBe(HEADER_ROW_HEIGHT + headerTopInset(59));
    expect(spacer.props.accessibilityElementsHidden).toBe(true);
    expect(spacer.props.importantForAccessibility).toBe("no-hide-descendants");

    await fireEvent.press(view.getByTestId("conversation:usage"));
    expect(view.getByTestId("usage-sheet", { includeHiddenElements: true })).toBeTruthy();
    await fireEvent.press(view.getByTestId("usage-close", { includeHiddenElements: true }));
    expect(onUsageClose).toHaveBeenCalledTimes(1);

    isReduceTransparencyEnabled.mockResolvedValue(true);
    const opaque = await renderView([userTurn("hello")]);
    await waitFor(() => expect(within(opaque.getByTestId("conversation:header")).getByTestId("glass-opaque")).toBeTruthy());
    expect(styleOf(opaque.getByTestId("conversation:header")).backgroundColor).toBe(GLASS_FALLBACK.light);
  });

  it("KIN-MOBILE-001 §3/§7: entry focuses title once, untitled error focuses fallback, and usage close returns focus", async () => {
    const ready = await render(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([userTurn("plan"), agentTurn(message("m1", "ok"))], { title: "Morning planning" })} t={idT} />);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedLast()).toMatchObject({ testID: "conversation:title", accessibilityRole: "header" });
    expect(focusSnapshots.map(textOf)).toEqual(["Morning planning"]);
    expect(focusedTestIDs()).not.toContain("conversation:composer");
    expect(ready.getByTestId("conversation:composer").props.autoFocus).toBeFalsy();

    await ready.rerender(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([userTurn("plan"), agentTurn(message("m1", "ok")), agentTurn(message("m2", "more"))], { title: "Morning planning" })} t={idT} />);
    expect(focusMock).toHaveBeenCalledTimes(1);

    await ready.rerender(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([], { taskId: "task-2", title: "Afternoon review" })} t={idT} />);
    expect(focusMock).toHaveBeenCalledTimes(2);
    expect(textOf(focusedLast())).toBe("Afternoon review");

    focusMock.mockClear();
    focusSnapshots.length = 0;
    const pending = await render(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([], { status: "loading", title: "" })} t={idT} />);
    expect(focusMock).not.toHaveBeenCalled();
    await pending.rerender(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([], { status: "error", title: "" })} t={idT} />);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusSnapshots.map(textOf)).toEqual(["sessions.untitled"]);
    await pending.rerender(<ConversationView onBack={jest.fn()} onSend={jest.fn()} state={makeState([], { status: "ready", title: "Morning planning" })} t={idT} />);
    expect(focusMock).toHaveBeenCalledTimes(1);

    focusMock.mockClear();
    const usage = await render(<ConversationView onBack={jest.fn()} state={makeState([agentTurn(message("m1", "ok"))])} t={idT} usage={{ state: EMPTY_USAGE, onSelectWindow: jest.fn() }} />);
    expect(focusedTestIDs()).not.toContain("conversation:usage");
    await fireEvent.press(usage.getByTestId("conversation:usage"));
    await fireEvent.press(usage.getByTestId("usage-close"));
    await waitFor(() => expect(focusedTestIDs()).toContain("conversation:usage"));
    const moves = focusMock.mock.calls.length;
    await usage.rerender(<ConversationView onBack={jest.fn()} state={makeState([agentTurn(message("m1", "ok")), agentTurn(message("m2", "more"))])} t={idT} usage={{ state: EMPTY_USAGE, onSelectWindow: jest.fn() }} />);
    expect(focusMock).toHaveBeenCalledTimes(moves);

    focusMock.mockClear();
    const dragUsage = await render(<ConversationView onBack={jest.fn()} state={makeState([])} t={idT} usage={{ state: EMPTY_USAGE, onSelectWindow: jest.fn() }} />);
    await fireEvent.press(dragUsage.getByTestId("conversation:usage"));
    const handle = dragUsage.getByTestId("usage-drag-handle", { includeHiddenElements: true });
    const far = 300 + SHEET_DISMISS_DISTANCE + 24;
    await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: 300 } });
    await fireEvent(handle, "responderMove", { nativeEvent: { pageY: far } });
    await fireEvent(handle, "responderRelease", { nativeEvent: { pageY: far } });
    await waitFor(() => expect(focusedTestIDs()).toContain("conversation:usage"));
  });
});

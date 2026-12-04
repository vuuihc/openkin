import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type { Approval, Task, TaskEvent } from "../../../ui/src/api/contract";
import type { ChatItem, ToolStep, Turn } from "../../../ui/src/components/chat/transcriptProjection";
import type { ApprovalEntry, ApprovalsState } from "../approvals/approvalsModel";
import { setLocale, t } from "../i18n";
import { projectThread, type ThreadState } from "../thread/threadModel";
import type { ApprovalsScreenProps } from "./Approvals";
import ConversationView, { shouldShowActivity, shouldShowNoAnswer } from "./ConversationView";

const TASK_ID = "task-status";
type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;
type Decision = Exclude<Approval["decision"], "pending">;

const userTurn = (text: string): Turn => ({ kind: "user", item: { kind: "message", key: `user-${text}`, speaker: "user", text } });
const answerTurn = (text: string): Turn => ({ kind: "agent", speaker: "kin", items: [{ kind: "message", key: `answer-${text}`, speaker: "kin", text }] });

const state = (turns: Turn[], overrides: Partial<ThreadState> = {}): ThreadState => ({
  taskId: TASK_ID,
  title: "A conversation",
  status: "ready",
  turns,
  running: false,
  sendQueue: [],
  banner: null,
  reason: null,
  ...overrides,
});

const onBack = jest.fn();
const renderView = (turns: Turn[], extra: ViewProps = {}) =>
  render(<ConversationView onBack={onBack} state={state(turns)} t={t} {...extra} />);

const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent => ({
  task_id: TASK_ID,
  event_epoch: 0,
  seq,
  ts: 1_000 + seq,
  type,
  payload,
});

const tools = (): ToolStep[] =>
  Array.from({ length: 6 }, (_, i) => ({
    kind: "tool",
    key: `call-${i}`,
    speaker: "kin",
    name: "Bash",
    summary: `check ${i}`,
    status: "done",
    input: { command: `check-${i}` },
    output: `result-${i}`,
  }));

const progress = (steps: ToolStep[]): ChatItem => ({ kind: "progress", key: "work", speaker: "kin", steps });
const answerMsg: ChatItem = {
  kind: "message",
  key: "answer",
  speaker: "kin",
  text: "The checks are complete. Here is the result.\n\n| Check | Result |\n| --- | --- |\n| Check 0 | Passed |",
};

const renderToolItems = (items: ChatItem[]) =>
  render(<ConversationView onBack={jest.fn()} state={state([{ kind: "agent", speaker: "kin", items }])} t={t} />);

afterEach(() => {
  setLocale("zh");
  onBack.mockClear();
});

describe("KIN-MOBILE-001/002 thinking, no-answer & activity tokens", () => {
  it("KIN-MOBILE-001 R4: thinking row appears only on open silent round and is non-interactive polite status", async () => {
    const open = await renderView([userTurn("在吗")], { onSend: jest.fn(), state: state([userTurn("在吗")], { running: true }) });
    const row = open.getByTestId("conversation:thinking");
    expect(open.getByText(t("chat.thinking"))).toBeTruthy();
    expect(open.getByTestId("conversation:composer")).toBeTruthy();
    expect(open.getByTestId("conversation:send")).toBeTruthy();
    expect(row.props.accessibilityLiveRegion).toBe("polite");
    expect(row.props.accessibilityLabel).toBe(t("chat.thinking"));
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.onPress).toBeUndefined();
    await fireEvent.press(row);
    expect(onBack).not.toHaveBeenCalled();

    const prevTurn = [userTurn("first"), answerTurn("old"), userTurn("second")];
    expect((await renderView(prevTurn, { state: state(prevTurn, { running: true }) })).getByTestId("conversation:thinking")).toBeTruthy();

    const withToken = [userTurn("在吗"), answerTurn("在的，我看一下。")];
    expect((await renderView(withToken, { state: state(withToken, { running: true }) })).queryByTestId("conversation:thinking")).toBeNull();

    const withTool: Turn[] = [
      userTurn("跑测试"),
      { kind: "agent", speaker: "kin", items: [{ kind: "progress", key: "p1", speaker: "kin", steps: [{ kind: "tool", key: "call-1", speaker: "kin", name: "bash", summary: "run", status: "running" }] }] },
    ];
    const toolView = await renderView(withTool, { state: state(withTool, { running: true }) });
    expect(toolView.getByTestId("conversation:tool:call-1")).toBeTruthy();
    expect(toolView.queryByTestId("conversation:thinking")).toBeNull();

    expect((await renderView(withToken)).queryByTestId("conversation:thinking")).toBeNull();
    const loading = await renderView([], { state: state([], { status: "loading", running: true }) });
    expect(loading.getByTestId("conversation-skeleton")).toBeTruthy();
    expect(loading.queryByTestId("conversation:thinking")).toBeNull();
  });

  it("KIN-MOBILE-001 §3: no-answer row shows only on settled unanswered turn as polite status", async () => {
    const unanswered = await renderView([userTurn("在吗")], { onSend: jest.fn() });
    const row = unanswered.getByTestId("conversation:no-answer");
    expect(unanswered.getByText(t("chat.noAnswer"))).toBeTruthy();
    expect(unanswered.queryByTestId("conversation:thinking")).toBeNull();
    expect(unanswered.getByTestId("conversation:composer")).toBeTruthy();
    expect(row.props.accessibilityLiveRegion).toBe("polite");
    expect(row.props.accessibilityLabel).toBe(t("chat.noAnswer"));
    expect(row.props.accessibilityRole).toBeUndefined();
    await fireEvent.press(row);
    expect(onBack).not.toHaveBeenCalled();

    expect((await renderView([userTurn("在吗"), answerTurn("在的。")])).queryByTestId("conversation:no-answer")).toBeNull();
    const live = state([userTurn("在吗")], { running: true });
    expect((await renderView([userTurn("在吗")], { state: live })).queryByTestId("conversation:no-answer")).toBeNull();
    expect(shouldShowNoAnswer(live)).toBe(false);
    expect((await renderView([], { state: state([], { status: "loading" }) })).queryByTestId("conversation:no-answer")).toBeNull();

    const errored = await renderView([userTurn("在吗")], { onRetry: jest.fn(), state: state([userTurn("在吗")], { status: "error" }) });
    expect(errored.getByTestId("conversation:retry")).toBeTruthy();
    expect(errored.queryByTestId("conversation:no-answer")).toBeNull();
  });

  it("KIN-MOBILE-002 §3 慢: activity token line is exclusive with thinking and requires running + tokensUsed", async () => {
    const spoken = [userTurn("在吗"), answerTurn("在的，我看一下。")];
    const active = await renderView(spoken, { state: state(spoken, { running: true, tokensUsed: 1234 }) });
    const row = active.getByTestId("conversation:activity");
    expect(active.getByText(t("chat.activityRunningTokens", { tokens: "1.2k" }))).toBeTruthy();
    expect(active.queryByTestId("conversation:thinking")).toBeNull();
    expect(row.props.accessibilityLiveRegion).toBe("polite");
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.onPress).toBeUndefined();
    expect(active.getByTestId("conversation:activity-dot", { includeHiddenElements: true }).props.accessibilityElementsHidden).toBe(true);

    const silent = [userTurn("在吗")];
    expect(shouldShowActivity(state(silent, { running: true, tokensUsed: 1545 }), true)).toBe(false);
    expect(shouldShowActivity(state(spoken, { running: true, tokensUsed: 1545 }), false)).toBe(true);
    expect((await renderView(spoken, { state: state(spoken, { running: false, tokensUsed: 1545 }) })).queryByTestId("conversation:activity")).toBeNull();
    expect((await renderView(spoken, { state: state(spoken, { running: true }) })).queryByTestId("conversation:activity")).toBeNull();
  });
});

describe("KIN-MOBILE-001 tool noise collapse and expansion", () => {
  it.each([
    ["zh", "6 个工具调用 · 全部完成", "6 个工具调用 · 2 个运行中 · 1 个失败"],
    ["en", "6 tool calls · All completed", "6 tool calls · 2 running · 1 failed"],
  ] as const)("KIN-MOBILE-001 collapses 6 calls and updates mixed status in %s", async (locale, complete, mixed) => {
    setLocale(locale);
    const doneView = await renderToolItems([progress(tools()), answerMsg]);
    const summary = doneView.getByRole("button", { name: complete });
    expect(summary.props.accessibilityState).toEqual({ expanded: false });
    expect(StyleSheet.flatten(summary.props.style).minHeight).toBeGreaterThanOrEqual(44);
    expect(doneView.queryAllByTestId(/^conversation:tools:/)).toHaveLength(1);
    expect(doneView.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
    expect(doneView.queryByText("result-0")).toBeNull();

    const steps = tools();
    steps[1] = { ...steps[1]!, status: "running" };
    steps[2] = { ...steps[2]!, status: "running" };
    steps[4] = { ...steps[4]!, status: "error" };
    const mixView = await renderToolItems([progress(steps)]);
    expect(mixView.getByRole("button", { name: mixed })).toBeTruthy();
    expect(mixView.queryByText(complete)).toBeNull();
    await mixView.rerender(<ConversationView onBack={jest.fn()} state={state([{ kind: "agent", speaker: "kin", items: [progress(tools())] }])} t={t} />);
    expect(mixView.getByRole("button", { name: complete }).props.accessibilityState).toEqual({ expanded: false });
  });

  it.each([
    ["running", "6 个工具调用 · 1 个运行中"],
    ["error", "6 个工具调用 · 1 个失败"],
  ] as const)("KIN-MOBILE-001 collapsed summary reports %s and expands to detail", async (status, label) => {
    const steps = tools();
    steps[3] = { ...steps[3]!, status };
    const view = await renderToolItems([progress(steps)]);
    expect(view.queryByText(/全部完成/)).toBeNull();
    await fireEvent.press(view.getByRole("button", { name: label }));
    const affected = view.getByTestId("conversation:tool:call-3");
    expect(within(affected).getByText(t(`chat.progress.${status === "error" ? "failed" : "running"}`))).toBeTruthy();
    await fireEvent.press(affected);
    expect(view.getByText("result-3")).toBeTruthy();
  });

  it("KIN-MOBILE-001 single/group disclosure state, 7th call append, and note-split groups", async () => {
    const two = tools().slice(0, 2);
    const single = await renderToolItems([progress(two.slice(0, 1))]);
    await fireEvent.press(single.getByTestId("conversation:tool:call-0"));
    expect(single.getByText("result-0")).toBeTruthy();
    await single.rerender(<ConversationView onBack={jest.fn()} state={state([{ kind: "agent", speaker: "kin", items: [progress(two)] }])} t={t} />);
    expect(single.getByText("result-0")).toBeTruthy();
    expect(single.getByTestId("conversation:tools:call-0").props.accessibilityState).toEqual({ expanded: true });
    await fireEvent.press(single.getByTestId("conversation:tool:call-0"));
    expect(single.queryByText("result-0")).toBeNull();
    expect(single.queryAllByTestId(/^conversation:tool:/)).toHaveLength(2);
    await fireEvent.press(single.getByTestId("conversation:tools:call-0"));
    expect(single.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);

    const six = tools();
    const expanded = await renderToolItems([progress(six)]);
    await fireEvent.press(expanded.getByTestId("conversation:tools:call-0"));
    for (const step of six) {
      await fireEvent.press(expanded.getByTestId(`conversation:tool:${step.key}`));
      expect(expanded.getByText(JSON.stringify(step.input, null, 2))).toBeTruthy();
      expect(expanded.getByText(step.output!)).toBeTruthy();
    }
    await expanded.rerender(
      <ConversationView onBack={jest.fn()} state={state([{ kind: "agent", speaker: "kin", items: [progress([...six, { ...six[0]!, key: "call-6", output: "result-6" }]), answerMsg] }])} t={t} />,
    );
    expect(expanded.getByText("7 个工具调用 · 全部完成")).toBeTruthy();
    expect(expanded.getByText("result-5")).toBeTruthy();

    const splitItem: ChatItem = {
      kind: "progress",
      key: "with-note",
      speaker: "kin",
      steps: [...six.slice(0, 3), { kind: "note", key: "note", speaker: "kin", text: "Visible progress note", status: "done", source: "reasoning" }, ...six.slice(3)],
    };
    const split = await renderToolItems([splitItem, { kind: "error", key: "e", message: "Visible error" }, { kind: "meta", key: "m", label: "Visible metadata" }, answerMsg]);
    expect(split.queryAllByTestId(/^conversation:tools:/)).toHaveLength(2);
    expect(split.getByText("Visible progress note")).toBeTruthy();
    expect(split.getByText("Visible error")).toBeTruthy();
    expect(split.getByText("Visible metadata")).toBeTruthy();
    await fireEvent.press(split.getByTestId("conversation:tools:call-0"));
    expect(split.queryAllByTestId(/^conversation:tool:/)).toHaveLength(3);
    await fireEvent.press(split.getByTestId("conversation:tools:call-3"));
    expect(split.queryAllByTestId(/^conversation:tool:/)).toHaveLength(6);
  });
});

describe("KIN-MOBILE-001 §4/§6 turn header status & decided approvals", () => {
  const ask = () => event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } });
  const started = () => event(2, "task_started");
  const partial = () => event(3, "message", { role: "assistant", speaker: "kin", partial: true, message_id: "m1", index: 0, content: [{ type: "text", text: "first half" }] });
  const thread = (events: TaskEvent[], status: Task["status"], running: boolean): ThreadState => ({
    ...state(projectThread(events, { agent: "kin", model: "model-x", status })),
    running,
  });

  it("KIN-MOBILE-001 §4: header status matches running, succeeded, failed, stopped, empty, and pending approval", async () => {
    const running = await render(<ConversationView onBack={jest.fn()} state={thread([ask(), started(), partial()], "running", true)} t={t} />);
    expect(running.getByText(t("sessions.statusRunning"))).toBeTruthy();
    expect(running.queryByText(t("sessions.statusSucceeded"))).toBeNull();

    const settled = await render(<ConversationView onBack={jest.fn()} state={thread([ask(), started(), partial(), event(4, "result", { is_error: false })], "succeeded", false)} t={t} />);
    expect(settled.getByText(t("sessions.statusSucceeded"))).toBeTruthy();
    expect(settled.queryByText(t("sessions.statusRunning"))).toBeNull();

    const failed = await render(<ConversationView onBack={jest.fn()} state={thread([ask(), started(), partial(), event(4, "error", { message: "boom" }), event(5, "result", { is_error: true })], "failed", false)} t={t} />);
    expect(failed.getByText(t("sessions.statusFailed"))).toBeTruthy();
    expect(failed.queryByText(t("sessions.statusSucceeded"))).toBeNull();

    const stopped = await render(
      <ConversationView
        onBack={jest.fn()}
        state={thread([ask(), started(), partial(), event(4, "tool_use", { speaker: "kin", tool_use_id: "c1", name: "bash", visibility: { user: true, task: true } }), event(5, "error", { message: "canceled" }), event(6, "result", { is_error: true })], "canceled", false)}
        t={t}
      />,
    );
    expect(stopped.getByText(t("chat.stoppedNote"))).toBeTruthy();
    expect(stopped.queryByText(t("sessions.statusSucceeded"))).toBeNull();
    expect(stopped.queryByText(t("sessions.statusFailed"))).toBeNull();

    const empty = await render(<ConversationView onBack={jest.fn()} state={thread([], "running", false)} t={t} />);
    for (const k of ["sessions.statusRunning", "sessions.statusSucceeded", "sessions.statusFailed"]) expect(empty.queryByText(t(k))).toBeNull();

    const approvalRecord: Approval = { id: "a1", task_id: TASK_ID, kind: "tool_use", payload: { tool_name: "Bash", input: { command: "npm test" } }, decision: "pending", created_at: 1 };
    const entry: ApprovalEntry = { key: "approval:a1", kind: "approval", id: "a1", createdAt: 1, approval: approvalRecord, phase: "idle", pending: true };
    const approvalsState: ApprovalsState = { status: "ready", items: [entry], pendingCount: 1, online: true, revision: 1 };
    const approvals: ApprovalsScreenProps = { state: approvalsState, t, onApprove: jest.fn(), onDeny: jest.fn(), onAnswer: jest.fn() };
    const waiting = await render(<ConversationView approvals={approvals} onBack={jest.fn()} state={thread([ask(), started(), partial(), event(4, "result", { is_error: false })], "succeeded", false)} t={t} />);
    expect(waiting.queryByText(t("sessions.statusSucceeded"))).toBeNull();
  });

  it.each([
    ["approved", "approval.approvedTitle", "chat.needsApproval"],
    ["denied", "approval.deniedTitle", "chat.needsApproval"],
    [null, "chat.needsApproval", "approval.approvedTitle"],
  ] as const)("KIN-MOBILE-001 §6: approval decision=%s renders %s", async (decision, present, absent) => {
    const events: TaskEvent[] = [
      ask(),
      event(2, "approval_requested", { approval_id: "ap-1", kind: "tool_use", payload: { tool_name: "Bash", input: { command: "npm test" } } }),
      ...(decision ? [event(3, "approval_decided", { approval_id: "ap-1", decision, decided_at: 2_000 })] : []),
    ];
    const decided: Approval[] = decision
      ? [{ id: "ap-1", task_id: TASK_ID, kind: "tool_use", payload: { tool_name: "Bash", input: { command: "npm test" } }, decision: decision as Decision, created_at: 1_000, decided_at: 2_000 }]
      : [];
    const screen = await render(<ConversationView onBack={jest.fn()} state={{ ...state(projectThread(events, { agent: "kin", model: "model-x", status: "succeeded" })), decidedApprovals: decided }} t={t} />);
    expect(screen.getByText(t(present))).toBeTruthy();
    expect(screen.queryByText(t(absent))).toBeNull();
  });
});

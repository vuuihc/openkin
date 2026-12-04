import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Approval, Task, TaskEvent, UserQuestion } from "../../../ui/src/api/contract";
import { focusNode } from "../a11y/focus";
import type { ApprovalEntry, ApprovalsState } from "../approvals/approvalsModel";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { composerBottomInset } from "../native/insets";
import type { AppStateLike, AppStateStatus } from "../native/reconnect";
import type { StreamConnection, StreamRequest, StreamSource } from "../thread/stream";
import type { ThreadState } from "../thread/threadModel";
import type { ApprovalsScreenProps, ApprovalsSectionProps } from "./Approvals";
import ConversationScreen from "./ConversationScreen";
import ConversationView from "./ConversationView";

const mockSectionProps: ApprovalsSectionProps[] = [];
jest.mock("./Approvals", () => {
  const actual = jest.requireActual<typeof import("./Approvals")>("./Approvals");
  return {
    ...actual,
    ApprovalsSection: (props: ApprovalsSectionProps) => {
      mockSectionProps.push(props);
      return actual.ApprovalsSection(props);
    },
  };
});
jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const realFocus = jest.mocked(focusNode);

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token";

const task = (overrides: Partial<Task> = {}): Task => ({
  id: TASK_ID,
  title: "A conversation",
  agent: "kin",
  cwd: "/work",
  prompt: "hello",
  model: "model-x",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1,
  event_epoch: 0,
  ...overrides,
});

const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent => ({
  task_id: TASK_ID,
  event_epoch: 0,
  seq,
  ts: 1_000 + seq,
  type,
  payload,
});

const HISTORY: TaskEvent[] = [
  event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }),
  event(2, "message", { speaker: "kin", content: "all green", visibility: { user: true, task: true } }),
  event(3, "result", { is_error: false }),
];

const approval = (id: string, taskId = TASK_ID, command = "npm test --workspace api", createdAt = 1, decision: Approval["decision"] = "pending"): Approval => ({
  id,
  task_id: taskId,
  kind: "tool_use",
  payload: { tool_name: "Bash", input: { command } },
  decision,
  created_at: createdAt,
});

const question = (id: string, createdAt = 1, taskId = TASK_ID): UserQuestion => ({
  id,
  task_id: taskId,
  payload: { question: `Proceed with ${id}?`, options: [{ label: "Yes" }] },
  status: "pending",
  created_at: createdAt,
});

type Reply = { status?: number; body: unknown };
type Router = (url: string, init: RequestInit) => Reply | Promise<Reply>;
type Call = { url: string; init: RequestInit };

function routedFetch(route: Router): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input, init ?? {});
    const status = reply.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body } as unknown as Response;
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

function baseReply(approvals: Approval[], questions: UserQuestion[] = []) {
  return (url: string): Reply | undefined => {
    if (url === `${ORIGIN}/api/approvals?status=pending`) return { body: approvals };
    if (url === `${ORIGIN}/api/user-questions?status=pending`) return { body: questions };
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) return { body: HISTORY };
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return { body: task() };
    return undefined;
  };
}

const storedSession = (): Promise<Session | null> => Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
const renderConv = (fetchImpl: typeof fetch, props: Partial<Parameters<typeof ConversationScreen>[0]> = {}) =>
  render(<ConversationScreen fetchImpl={fetchImpl} onBack={jest.fn()} readSessionImpl={storedSession} taskId={TASK_ID} {...props} />);

function fakeAppState(): { port: AppStateLike; emit: (status: AppStateStatus) => void } {
  let current: AppStateStatus = "active";
  const listeners = new Set<(status: AppStateStatus) => void>();
  return {
    port: {
      get currentState() { return current; },
      addEventListener: (_t, l) => (listeners.add(l), { remove: () => { listeners.delete(l); } }),
    },
    emit: (s) => { current = s; for (const l of [...listeners]) l(s); },
  };
}

async function leaveAndReturn(app: { emit: (s: AppStateStatus) => void }) {
  await act(async () => { app.emit("background"); });
  await act(async () => { app.emit("active"); });
}

function heldStream() {
  let held = false;
  const source: StreamSource = {
    async open(_req: StreamRequest): Promise<StreamConnection> {
      if (held) return new Promise<StreamConnection>(() => undefined);
      return { status: 200, chunks: (async function* () { await new Promise<void>(() => undefined); })() };
    },
  };
  return { source, holdOpen: () => { held = true; } };
}

const focusedTestID = (ref: unknown) => (ref as { current?: { props?: Record<string, unknown> } } | null | undefined)?.current?.props?.testID;
const dockOrder = (screen: Awaited<ReturnType<typeof render>>) =>
  within(screen.getByTestId("conversation:approvalDock")).getAllByTestId(/^card:/).map((n) => String(n.props.testID));

beforeEach(() => {
  mockSectionProps.length = 0;
  realFocus.mockClear();
});

describe("KIN-MOBILE-001 R5/R8 conversation approvals, dock & pending callbacks", () => {
  it("KIN-MOBILE-002 R5d: docks pending task approvals above composer, even without onSend", async () => {
    const mine = approval("a1", TASK_ID, "npm test --workspace api", 2);
    const other = approval("a-other", "task-other", "rm -rf /tmp/other", 1);
    const { fetchImpl } = routedFetch((url) => baseReply([mine, other])(url)!);
    const screen = await renderConv(fetchImpl);
    await waitFor(() => expect(screen.getByTestId("card:approval:a1")).toBeTruthy());
    expect(screen.queryByTestId("card:approval:a-other")).toBeNull();
    expect(within(screen.getByTestId("conversation:approvalDock")).getByTestId("card:approval:a1")).toBeTruthy();
    expect(within(screen.getByTestId("conversation:turns")).queryByTestId("card:approval:a1")).toBeNull();
    expect(screen.getAllByTestId(/^conversation:(approvalDock|composerDock)$/).map((n) => n.props.testID)).toEqual(["conversation:approvalDock", "conversation:composerDock"]);

    const entry: ApprovalEntry = { key: "approval:a1", kind: "approval", id: "a1", createdAt: 1, approval: mine, phase: "idle", pending: true };
    const approvals: ApprovalsScreenProps = {
      state: { status: "ready", items: [entry], pendingCount: 1, online: true, revision: 1 } satisfies ApprovalsState,
      t,
      onApprove: jest.fn(),
      onDeny: jest.fn(),
      onAnswer: jest.fn(),
    };
    const threadState: ThreadState = { taskId: TASK_ID, title: "A", status: "ready", turns: [], running: false, sendQueue: [], banner: null, reason: null };
    const noComposer = await render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 59, left: 0, right: 0, bottom: 34 } }}>
        <ConversationView approvals={approvals} onBack={jest.fn()} state={threadState} t={t} />
      </SafeAreaProvider>,
    );
    expect(noComposer.queryByTestId("conversation:composerDock")).toBeNull();
    expect(StyleSheet.flatten(noComposer.getByTestId("conversation:approvalDock").props.style).paddingBottom).toBe(composerBottomInset(34));
  });

  it("KIN-MOBILE-001 R5: approving/denying/answering notifies onPendingSettled; failures restore card without settling", async () => {
    const first = approval("a1", TASK_ID, "npm test --workspace api", 2);
    const second = approval("a2", TASK_ID, "npm run lint", 1);
    const asked = question("q1", 3);
    const onPendingSettled = jest.fn();
    const { fetchImpl, calls } = routedFetch((url) => {
      const base = baseReply([first, second], [asked])(url);
      if (base) return base;
      if (url === `${ORIGIN}/api/approvals/a1/decision`) return { body: { ...first, decision: "approved" } };
      if (url === `${ORIGIN}/api/approvals/a2/decision`) return { body: { ...second, decision: "denied" } };
      if (url === `${ORIGIN}/api/user-questions/q1/answer`) return { body: { ...asked, status: "answered" } };
      throw new Error(`unexpected: ${url}`);
    });
    const screen = await renderConv(fetchImpl, { onPendingSettled });
    await waitFor(() => expect(screen.getByTestId("approve:a1")).toBeTruthy());
    await waitFor(() => expect(mockSectionProps[mockSectionProps.length - 1]!.state.pendingCount).toBe(3));

    await fireEvent.press(screen.getByTestId("approve:a1"));
    await waitFor(() => expect(screen.getByText(t("approval.decidedFallback"))).toBeTruthy());
    const post = calls.find((c) => c.url === `${ORIGIN}/api/approvals/a1/decision`);
    expect(post?.init.method).toBe("POST");
    expect(post?.init.body).toBe(JSON.stringify({ decision: "approved" }));
    expect(screen.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(true);
    expect(mockSectionProps[mockSectionProps.length - 1]!.state.pendingCount).toBe(2);
    await waitFor(() => expect(onPendingSettled).toHaveBeenCalledTimes(1));

    await fireEvent.press(screen.getByTestId("deny:a2"));
    await waitFor(() => expect(onPendingSettled).toHaveBeenCalledTimes(2));
    await fireEvent.press(screen.getByTestId("option:q1:0"));
    await fireEvent.press(screen.getByTestId("submit:q1"));
    await waitFor(() => expect(onPendingSettled).toHaveBeenCalledTimes(3));

    const failSettled = jest.fn();
    const failed = await renderConv(
      routedFetch((url) => baseReply([first])(url) ?? (url === `${ORIGIN}/api/approvals/a1/decision` ? { status: 500, body: {} } : { body: [] })).fetchImpl,
      { onPendingSettled: failSettled },
    );
    await waitFor(() => expect(failed.getByTestId("approve:a1")).toBeTruthy());
    await fireEvent.press(failed.getByTestId("approve:a1"));
    await waitFor(() => expect(failed.getByText(t("inbox.decisionFailed"))).toBeTruthy());
    expect(failed.getByText(t("pairing.unreachable"))).toBeTruthy();
    expect(failed.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(false);
    expect(failed.getByTestId("deny:a1").props.accessibilityState?.disabled).toBe(false);
    expect(failSettled).not.toHaveBeenCalled();

    const empty = routedFetch((url) => baseReply([])(url)!);
    const emptyScreen = await renderConv(empty.fetchImpl);
    await waitFor(() => expect(empty.calls.filter((c) => c.url.includes("status=pending"))).toHaveLength(2));
    await waitFor(() => expect(emptyScreen.queryByText(t("inbox.loading"))).toBeNull());
    expect(emptyScreen.queryAllByTestId(/^card:/)).toHaveLength(0);
    expect(emptyScreen.queryByText(t("inbox.allClear"))).toBeNull();
  });

  it("KIN-MOBILE-001 R5/R8: unmount aborts pending read & stale decision; foreground return syncs handled/kept/failed", async () => {
    let signal: AbortSignal | undefined;
    let resolveApprovals!: (r: Reply) => void;
    let resolveDecision!: (r: Reply) => void;
    const only = approval("a1");
    const onPendingSettled = jest.fn();
    const abortScreen = await renderConv(
      routedFetch((url, init) => {
        if (url === `${ORIGIN}/api/approvals?status=pending`) { signal = init.signal ?? undefined; return new Promise<Reply>((r) => { resolveApprovals = r; }); }
        return baseReply([])(url)!;
      }).fetchImpl,
    );
    await waitFor(() => expect(signal).toBeDefined());
    await abortScreen.unmount();
    expect(signal?.aborted).toBe(true);
    const count = mockSectionProps.length;
    await act(async () => { resolveApprovals({ body: [only] }); await Promise.resolve(); });
    expect(mockSectionProps.length).toBe(count);

    const staleScreen = await renderConv(
      routedFetch((url) => baseReply([only])(url) ?? (url === `${ORIGIN}/api/approvals/a1/decision` ? new Promise<Reply>((r) => { resolveDecision = r; }) : { body: [] })).fetchImpl,
      { onPendingSettled },
    );
    await waitFor(() => expect(staleScreen.getByTestId("approve:a1")).toBeTruthy());
    await fireEvent.press(staleScreen.getByTestId("approve:a1"));
    await staleScreen.unmount();
    await act(async () => { resolveDecision({ body: { ...only, decision: "approved" } }); await Promise.resolve(); });
    expect(onPendingSettled).not.toHaveBeenCalled();

    let reads = 0;
    const app1 = fakeAppState();
    const gone = await renderConv(routedFetch((url) => (url === `${ORIGIN}/api/approvals?status=pending` ? { body: ++reads === 1 ? [only] : [] } : baseReply([])(url)!)).fetchImpl, { appState: app1.port });
    await waitFor(() => expect(gone.getByTestId("approve:a1")).toBeTruthy());
    await leaveAndReturn(app1);
    await waitFor(() => expect(gone.queryByTestId("card:approval:a1")).toBeNull());

    let reads2 = 0;
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => { releaseHold = r; });
    const app2 = fakeAppState();
    const kept = await renderConv(
      routedFetch(async (url) => {
        if (url === `${ORIGIN}/api/approvals?status=pending`) {
          if (++reads2 === 2) await hold;
          return { body: [only] };
        }
        return baseReply([])(url)!;
      }).fetchImpl,
      { appState: app2.port },
    );
    await waitFor(() => expect(kept.getByTestId("approve:a1")).toBeTruthy());
    await leaveAndReturn(app2);
    await waitFor(() => expect(reads2).toBe(2));
    expect(kept.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(false);
    expect(kept.queryByTestId("conversation-skeleton")).toBeNull();
    await act(async () => { releaseHold(); await hold; });
    await waitFor(() => expect(kept.queryByText(t("inbox.loading"))).toBeNull());
    expect(kept.getByTestId("approve:a1")).toBeTruthy();

    let reads3 = 0;
    const app3 = fakeAppState();
    const failReread = await renderConv(
      routedFetch((url) => (url === `${ORIGIN}/api/approvals?status=pending` ? (++reads3 === 1 ? { body: [only] } : { status: 503, body: {} }) : baseReply([])(url)!)).fetchImpl,
      { appState: app3.port },
    );
    await waitFor(() => expect(failReread.getByTestId("approve:a1")).toBeTruthy());
    await leaveAndReturn(app3);
    await waitFor(() => expect(reads3).toBe(2));
    await waitFor(() => expect(failReread.queryByText(t("inbox.loading"))).toBeNull());
    expect(failReread.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(false);
    expect(failReread.queryByText(t("approval.decidedFallback"))).toBeNull();
  });
});

describe("KIN-MOBILE-001 R5/§6 offline approvals dock & focusCard", () => {
  it("KIN-MOBILE-001 R5 / R-rn-offline-cause: offline disables dock, drops presses, recovers on reconnect, and names device offline", async () => {
    let catchUp!: (r: Reply) => void;
    const catchUpPromise = new Promise<Reply>((r) => { catchUp = r; });
    const stream = heldStream();
    const { fetchImpl, calls } = routedFetch((url) => {
      if (url === `${ORIGIN}/api/approvals?status=pending`) return { body: [approval("a1")] };
      if (url === `${ORIGIN}/api/approvals/a1/decision`) return { body: approval("a1", TASK_ID, "npm test", 1, "approved") };
      if (url === `${ORIGIN}/api/user-questions?status=pending`) return { body: [] };
      if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) return { status: 500, body: {} };
      if (url.includes("since_seq=")) return catchUpPromise;
      return url.includes("/events") ? { body: HISTORY } : { body: task() };
    });
    const screen = await renderConv(fetchImpl, { source: stream.source });
    await waitFor(() => expect(screen.getByTestId("card:approval:a1")).toBeTruthy());
    expect(screen.getByTestId("approve:a1").props.accessibilityState.disabled).toBe(false);

    await fireEvent.changeText(screen.getByTestId("conversation:composer"), "keep this draft");
    await fireEvent.press(screen.getByTestId("conversation:send"));
    await waitFor(() => expect(screen.getByTestId("conversation:reconnect")).toBeTruthy());

    const dock = screen.getByTestId("conversation:approvalDock");
    expect(within(dock).getByTestId("approve:a1").props.accessibilityState.disabled).toBe(true);
    expect(within(dock).getByTestId("deny:a1").props.accessibilityState.disabled).toBe(true);
    expect(within(dock).getByText(t("pairing.unreachable")).props.accessibilityRole).toBe("alert");
    expect(screen.getAllByText(t("pairing.nodeUnreachable")).length).toBeGreaterThan(0);
    await fireEvent.press(within(dock).getByTestId("approve:a1"));
    expect(calls.filter((c) => c.url.endsWith("/api/approvals/a1/decision") && (c.init.method ?? "GET").toUpperCase() === "POST")).toHaveLength(0);

    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));
    await waitFor(() => expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy());
    expect(within(dock).getByTestId("approve:a1").props.accessibilityState.disabled).toBe(false);
    expect(within(dock).queryByText(t("pairing.unreachable"))).toBeNull();

    await act(async () => { catchUp({ body: [] }); });
    await waitFor(() => expect(screen.queryByTestId("conversation:reconnect-band")).toBeNull());
    await fireEvent.press(within(dock).getByTestId("approve:a1"));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/api/approvals/a1/decision") && (c.init.method ?? "GET").toUpperCase() === "POST")).toHaveLength(1));

    const devStream = heldStream();
    const devScreen = await renderConv(
      routedFetch((url) => {
        if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) throw new TypeError("Network request failed");
        return baseReply([approval("a1")])(url) ?? { body: [] };
      }).fetchImpl,
      { source: devStream.source, networkProbe: async () => ({ isConnected: false }) },
    );
    await waitFor(() => expect(devScreen.getByTestId("card:approval:a1")).toBeTruthy());
    await fireEvent.changeText(devScreen.getByTestId("conversation:composer"), "draft");
    await fireEvent.press(devScreen.getByTestId("conversation:send"));
    await waitFor(() => expect(devScreen.getByTestId("conversation:reconnect")).toBeTruthy());
    expect(within(devScreen.getByTestId("conversation:approvalDock")).getByText(t("pairing.deviceOffline"))).toBeTruthy();
    expect(within(devScreen.getByTestId("conversation:approvalDock")).queryByText(t("pairing.unreachable"))).toBeNull();
  });

  it("KIN-MOBILE-001 §6: focus card leads dock once before consume, stays stable across rerenders, waits for title, and waits on task swap", async () => {
    const a1 = approval("a1", TASK_ID, "run a1", 2);
    const a2 = approval("a2", TASK_ID, "run a2", 1);
    const q1 = question("q1", 1);
    let reads = 0;
    const app = fakeAppState();
    const focusMock = jest.fn((_r: unknown) => true);
    const consumed = jest.fn();
    const screen = await renderConv(
      routedFetch((url) => (url === `${ORIGIN}/api/approvals?status=pending` ? { body: ++reads === 1 ? [a1, a2] : [approval("a0", TASK_ID, "run a0", 3), a1, a2] } : baseReply([], [q1])(url)!)).fetchImpl,
      { appState: app.port, focus: "q1", focusNodeImpl: focusMock, onFocusConsumed: consumed },
    );
    await waitFor(() => expect(screen.getByTestId("card:question:q1")).toBeTruthy());
    expect(dockOrder(screen)).toEqual(["card:question:q1", "card:approval:a1", "card:approval:a2"]);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTestID(focusMock.mock.calls[0]![0])).toBe("card:question:q1");
    expect(focusMock.mock.invocationCallOrder[0]).toBeLessThan(consumed.mock.invocationCallOrder[0]!);

    await leaveAndReturn(app);
    await waitFor(() => expect(screen.getByTestId("card:approval:a0")).toBeTruthy());
    expect(dockOrder(screen)[0]).toBe("card:question:q1");
    expect(focusMock).toHaveBeenCalledTimes(1);

    const unknownMock = jest.fn((_r: unknown) => true);
    const unknownConsumed = jest.fn();
    const unknown = await renderConv(routedFetch((u) => baseReply([a1, a2])(u)!).fetchImpl, { focus: "missing", focusNodeImpl: unknownMock, onFocusConsumed: unknownConsumed });
    await waitFor(() => expect(unknown.getByTestId("card:approval:a1")).toBeTruthy());
    expect(dockOrder(unknown)).toEqual(["card:approval:a1", "card:approval:a2"]);
    expect(unknownMock).not.toHaveBeenCalled();
    await waitFor(() => expect(unknownConsumed).toHaveBeenCalledTimes(1));

    realFocus.mockClear();
    let releaseThread!: () => void;
    const threadGate = new Promise<void>((r) => { releaseThread = r; });
    const orderFocus = jest.fn((_r: unknown) => true);
    const orderConsumed = jest.fn();
    const ordered = await renderConv(
      routedFetch((u) => {
        if (u === `${ORIGIN}/api/approvals?status=pending`) return { body: [a1] };
        if (u === `${ORIGIN}/api/user-questions?status=pending`) return { body: [] };
        return threadGate.then(() => baseReply([])(u)!);
      }).fetchImpl,
      { focus: "a1", focusNodeImpl: orderFocus, onFocusConsumed: orderConsumed },
    );
    await waitFor(() => expect(ordered.getByTestId("card:approval:a1")).toBeTruthy());
    expect(orderFocus).not.toHaveBeenCalled();
    await act(async () => { releaseThread(); await threadGate; });
    await waitFor(() => expect(orderFocus).toHaveBeenCalledTimes(1));
    expect(focusedTestID(realFocus.mock.calls[0]![0])).toBe("conversation:title");
    expect(focusedTestID(orderFocus.mock.calls[0]![0])).toBe("card:approval:a1");
    expect(realFocus.mock.invocationCallOrder[0]).toBeLessThan(orderFocus.mock.invocationCallOrder[0]!);

    const TASK_B = "task-2";
    const b1 = approval("b1", TASK_B, "run b1", 1);
    let swapReads = 0;
    let releaseSwap!: () => void;
    const swapGate = new Promise<void>((r) => { releaseSwap = r; });
    const swapFetch = routedFetch((u) => {
      if (u === `${ORIGIN}/api/approvals?status=pending`) return ++swapReads === 1 ? { body: [a1] } : swapGate.then(() => ({ body: [a1, b1] }));
      if (u === `${ORIGIN}/api/user-questions?status=pending`) return { body: [] };
      if (u.endsWith("/events")) return { body: [] };
      return { body: task({ id: u.includes(TASK_B) ? TASK_B : TASK_ID }) };
    }).fetchImpl;
    const swapFocus = jest.fn((_r: unknown) => true);
    const swapConsumed = jest.fn();
    const swap = await renderConv(swapFetch);
    await waitFor(() => expect(swap.getByTestId("card:approval:a1")).toBeTruthy());
    await swap.rerender(<ConversationScreen fetchImpl={swapFetch} focus="b1" focusNodeImpl={swapFocus} onBack={jest.fn()} onFocusConsumed={swapConsumed} readSessionImpl={storedSession} taskId={TASK_B} />);
    await act(async () => {});
    expect(swapFocus).not.toHaveBeenCalled();
    expect(swapConsumed).not.toHaveBeenCalled();
    await act(async () => { releaseSwap(); await swapGate; });
    await waitFor(() => expect(swapFocus).toHaveBeenCalledTimes(1));
    expect(focusedTestID(swapFocus.mock.calls[0]![0])).toBe("card:approval:b1");
  });
});

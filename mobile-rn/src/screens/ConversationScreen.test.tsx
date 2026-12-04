import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { ChatItem, Turn } from "../../../ui/src/components/chat/transcriptProjection";
import type { SecureBackend, Session } from "../auth/tokenStore";
import { t } from "../i18n";
import type { ProvidersView } from "../providers/providersModel";
import { createDraftMemory } from "../thread/draftMemory";
import { createQueueMemory } from "../thread/queueMemory";
import type { StreamSource } from "../thread/stream";
import { projectThread, type ThreadState } from "../thread/threadModel";
import ConversationScreen, { SESSION_READ_TIMEOUT_MS } from "./ConversationScreen";
import ConversationView from "./ConversationView";

const TASK_ID = "task-1";
const TASK_B = "task-b";
const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";
const SESSION: Session = { kind: "node", origin: ORIGIN, token: TOKEN };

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

const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}, taskId = TASK_ID): TaskEvent => ({
  task_id: taskId,
  event_epoch: 0,
  seq,
  ts: 1_000 + seq,
  type,
  payload,
});

const HISTORY: TaskEvent[] = [
  event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }),
  event(2, "error", { message: "the suite did not finish" }),
  event(3, "task_started"),
  event(4, "message", { speaker: "kin", role: "reasoning", content: [{ type: "text", text: "checking the failing suite" }], partial: true, phase: "progress" }),
  event(5, "tool_use", { speaker: "kin", tool_use_id: "call-1", name: "bash", input: { command: "npm test" }, visibility: { user: true, task: true } }),
  event(6, "tool_result", { speaker: "kin", tool_use_id: "call-1", name: "bash", output: "ok", ok: true, visibility: { user: true, task: true } }),
  event(7, "message", { speaker: "kin", content: "all green", visibility: { user: true, task: true } }),
  event(8, "result", { is_error: false }),
];

const SHORT_HISTORY = (id = TASK_ID): TaskEvent[] => [
  event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }, id),
  event(2, "message", { speaker: "kin", content: "all green", visibility: { user: true, task: true } }, id),
  event(3, "result", { is_error: false }, id),
];

const RUNNING_HISTORY: TaskEvent[] = [
  event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }),
  event(2, "task_started"),
  event(3, "message", { speaker: "kin", content: "working on it", visibility: { user: true, task: true } }),
];

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;
type Call = { url: string; init: RequestInit };

const ok = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

function recordingFetch(route: Router, calls: Call[] = []): { fetchImpl: typeof fetch; calls: Call[] } {
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input, init);
    return ok(reply.body, reply.status ?? 200);
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

const noPending = (url: string): Reply | undefined =>
  url.endsWith("/api/approvals?status=pending") || url.endsWith("/api/user-questions?status=pending") ? { body: [] } : undefined;
const promptCalls = (calls: Call[], taskId = TASK_ID) => calls.filter((c) => c.url.endsWith(`/api/tasks/${taskId}/prompt`));
const cancelCalls = (calls: Call[]) => calls.filter((c) => c.url.endsWith(`/api/tasks/${TASK_ID}/cancel`));
const storedSession = (): Promise<Session | null> => Promise.resolve(SESSION);

function silentSource(): StreamSource {
  return {
    async open() {
      return { status: 200, chunks: (async function* () { await new Promise<void>(() => undefined); })() };
    },
  };
}

function controlledSource() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let opens = 0;
  const chunks = (async function* () {
    for (;;) {
      if (queue.length === 0) {
        await new Promise<void>((r) => { wake = r; });
        continue;
      }
      const next = queue.shift();
      if (next !== undefined) yield next;
    }
  })();
  return {
    source: { async open() { opens += 1; return { status: 200, chunks }; } } satisfies StreamSource,
    opens: () => opens,
    push(chunk: string) { queue.push(chunk); const r = wake; wake = null; r?.(); },
  };
}

const historyFetch = (status: Task["status"] = "succeeded"): typeof fetch =>
  recordingFetch((url) => noPending(url) ?? (url.endsWith("/events") ? { body: HISTORY } : { body: task({ status }) })).fetchImpl;

const renderScreen = (props: Partial<Parameters<typeof ConversationScreen>[0]> = {}) =>
  render(<ConversationScreen fetchImpl={historyFetch()} onBack={jest.fn()} readSessionImpl={storedSession} source={silentSource()} taskId={TASK_ID} {...props} />);

function heldPrompt(events = SHORT_HISTORY()) {
  let release!: (reply: Reply) => void;
  const held = new Promise<Reply>((r) => { release = r; });
  const { fetchImpl, calls } = recordingFetch((url) => {
    const p = noPending(url);
    if (p) return p;
    if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) return held;
    return url.endsWith("/events") ? { body: events } : { body: task() };
  });
  return { fetchImpl, calls, release };
}

async function settleHeld(release: (reply: Reply) => void, reply: Reply) {
  await act(async () => {
    release(reply);
    await new Promise((r) => setTimeout(r, 0));
  });
}

function spokenTexts(turns: readonly Turn[]): string[] {
  const fromItem = (item: ChatItem): string[] => {
    if (item.kind === "message") return [item.text];
    if (item.kind === "error") return [item.message];
    if (item.kind === "meta") return [item.label];
    if (item.kind === "compaction") return [item.text];
    return item.steps.flatMap((s) => (s.kind === "note" ? [s.text] : [s.name]));
  };
  return turns.flatMap((turn) => (turn.kind === "agent" ? turn.items.flatMap(fromItem) : fromItem(turn.item)));
}

const readyState = (overrides: Partial<ThreadState> = {}): ThreadState => ({
  taskId: TASK_ID,
  title: "A conversation",
  status: "ready",
  turns: [],
  running: false,
  sendQueue: [],
  banner: null,
  reason: null,
  ...overrides,
});

const EMPTY_USAGE: ProvidersView = { status: "empty", days: 30, providers: [], usage: [] };

describe("KIN-MOBILE-001 R4 conversation history, live stream, chrome & actions", () => {
  it("KIN-MOBILE-001 R4: renders projected history, appends live stream event, and toggles running status", async () => {
    const expected = spokenTexts(projectThread(HISTORY, task()));
    for (const s of ["run the tests", "the suite did not finish", "checking the failing suite", "bash", "all green"]) expect(expected).toContain(s);
    const live = controlledSource();
    const screen = await renderScreen({ fetchImpl: historyFetch("running"), source: live.source });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    for (const text of expected) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(t("sessions.statusRunning"))).toBeTruthy();
    await waitFor(() => expect(live.opens()).toBe(1));

    const reply = event(9, "message", { speaker: "kin", content: "streamed reply", visibility: { user: true, task: true } });
    await act(async () => {
      live.push(`event: event\ndata: ${JSON.stringify({ kind: "event", data: reply })}\n\n`);
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByText("streamed reply")).toBeTruthy());
    await screen.unmount();

    const settled = await renderScreen({ fetchImpl: historyFetch("succeeded") });
    await waitFor(() => expect(settled.getByText("all green")).toBeTruthy());
    expect(settled.queryByText(t("sessions.statusRunning"))).toBeNull();
  });

  it("KIN-MOBILE-001 R4: loading skeleton transitions to transcript, and failed read recovers on retry", async () => {
    const pending: Array<(res: Response) => void> = [];
    const loadFetch = jest.fn((url: string) =>
      noPending(url) ? Promise.resolve(ok([])) : new Promise<Response>((r) => { pending.push(r); }),
    ) as unknown as typeof fetch;
    const loading = await renderScreen({ fetchImpl: loadFetch });
    await waitFor(() => expect(loading.getByTestId("conversation-skeleton")).toBeTruthy());
    expect(loading.getByTestId("conversation-skeleton").props.accessibilityLabel).toBe(t("common.loading"));
    expect(pending).toHaveLength(2);
    await act(async () => { pending[0](ok(task())); pending[1](ok(HISTORY)); });
    await waitFor(() => expect(loading.getByText("all green")).toBeTruthy());
    expect(loading.queryByTestId("conversation-skeleton")).toBeNull();

    let calls = 0;
    const retryFetch = recordingFetch((url) => {
      const p = noPending(url);
      if (p) return p;
      calls += 1;
      if (calls <= 2) return { status: 500, body: {} };
      return url.endsWith("/events") ? { body: HISTORY } : { body: task() };
    }).fetchImpl;
    const failed = await renderScreen({ fetchImpl: retryFetch });
    await waitFor(() => expect(failed.getByText(t("pairing.nodeUnreachable"))).toBeTruthy());
    await fireEvent.press(failed.getByText(t("pairing.retry")));
    await waitFor(() => expect(failed.getByText("all green")).toBeTruthy());
    expect(failed.queryByText(t("pairing.nodeUnreachable"))).toBeNull();
  });

  it("KIN-MOBILE-001 R4/§3: ConversationView header, untitled fallback, 44pt back/composer controls", async () => {
    const onBack = jest.fn();
    const onStop = jest.fn();
    const onWithdraw = jest.fn();
    const view = await render(
      <ConversationView
        onBack={onBack}
        onSend={jest.fn()}
        onStop={onStop}
        onWithdraw={onWithdraw}
        state={readyState({ title: "Release notes", running: true, sendQueue: [{ id: "q1", text: "a follow-up" }] })}
        t={t}
        usage={{ state: EMPTY_USAGE, onSelectWindow: jest.fn() }}
      />,
    );
    const header = view.getByTestId("conversation:header");
    expect(within(header).getByText("Release notes").props.accessibilityRole).toBe("header");
    expect(within(header).getAllByTestId(/^conversation:(?:back|title|usage)$/).map((c) => c.props.testID)).toEqual([
      "conversation:back",
      "conversation:title",
      "conversation:usage",
    ]);
    expect(view.getByTestId("conversation:title").props.numberOfLines).toBe(1);
    expect(within(header).getByText(t("sessions.statusRunning"))).toBeTruthy();
    expect(within(header).getByText(t("usage.title"))).toBeTruthy();

    for (const id of ["conversation:back", "conversation:send", "conversation:stop", "conversation:withdraw:q1"]) {
      const s = StyleSheet.flatten(view.getByTestId(id).props.style);
      expect(s.minHeight).toBeGreaterThanOrEqual(44);
      expect(s.minWidth).toBeGreaterThanOrEqual(44);
    }
    await fireEvent.press(view.getByTestId("conversation:back"));
    expect(onBack).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByTestId("conversation:stop"));
    expect(onStop).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByTestId("conversation:withdraw:q1"));
    expect(onWithdraw).toHaveBeenCalledWith("q1");

    const untitled = await render(<ConversationView onBack={jest.fn()} state={readyState({ title: "" })} t={t} />);
    expect(within(untitled.getByTestId("conversation:header")).getByText(t("sessions.untitled"))).toBeTruthy();
    expect(within(untitled.getByTestId("conversation:header")).queryByText(TASK_ID)).toBeNull();
  });

  it("KIN-MOBILE-001 R4: composer sends once, queues & withdraws while running, stops running round, and keeps offline draft", async () => {
    let accepted = false;
    const sendRoute: Router = (url) => {
      const p = noPending(url);
      if (p) return p;
      if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) { accepted = true; return { body: task({ status: "running" }) }; }
      if (url.endsWith("/events")) {
        return { body: accepted ? [...HISTORY, event(9, "message", { speaker: "user", role: "user", content: "also check the lint", visibility: { user: true, task: true } })] : HISTORY };
      }
      return { body: task({ status: accepted ? "running" : "succeeded" }) };
    };
    const sendRec = recordingFetch(sendRoute);
    const sendView = await renderScreen({ fetchImpl: sendRec.fetchImpl });
    await waitFor(() => expect(sendView.getByText("all green")).toBeTruthy());
    await fireEvent.changeText(sendView.getByTestId("conversation:composer"), "also check the lint");
    await fireEvent.press(sendView.getByTestId("conversation:send"));
    await waitFor(() => expect(promptCalls(sendRec.calls)).toHaveLength(1));
    expect(promptCalls(sendRec.calls)[0]!.init.body).toBe(JSON.stringify({ prompt: "also check the lint" }));
    expect(sendView.getByTestId("conversation:composer").props.value).toBe("");
    sendView.rerender(<ConversationScreen fetchImpl={recordingFetch(sendRoute, sendRec.calls).fetchImpl} onBack={jest.fn()} readSessionImpl={storedSession} taskId={TASK_ID} />);
    await waitFor(() => expect(sendView.getByText("also check the lint")).toBeTruthy());
    expect(promptCalls(sendRec.calls)).toHaveLength(1);

    let stopped = false;
    const runRec = recordingFetch((url) => {
      const p = noPending(url);
      if (p) return p;
      if (url.endsWith(`/api/tasks/${TASK_ID}/cancel`)) { stopped = true; return { body: task({ status: "canceled" }) }; }
      if (url.endsWith("/events")) return { body: RUNNING_HISTORY };
      return { body: task({ status: stopped ? "canceled" : "running" }) };
    });
    const runView = await renderScreen({ fetchImpl: runRec.fetchImpl });
    await waitFor(() => expect(runView.getByText(t("sessions.statusRunning"))).toBeTruthy());
    await fireEvent.changeText(runView.getByTestId("conversation:composer"), "then run the lint");
    await fireEvent.press(runView.getByTestId("conversation:send"));
    await waitFor(() => expect(runView.getByText("then run the lint")).toBeTruthy());
    expect(promptCalls(runRec.calls)).toHaveLength(0);
    await fireEvent.press(runView.getByTestId(/^conversation:withdraw:/));
    await waitFor(() => expect(runView.queryByText("then run the lint")).toBeNull());
    await fireEvent.press(runView.getByTestId("conversation:stop"));
    await waitFor(() => expect(cancelCalls(runRec.calls)).toHaveLength(1));
    await waitFor(() => expect(runView.getByText(t("chat.stoppedNote"))).toBeTruthy());

    const offRec = recordingFetch(() => Promise.reject(new TypeError("Network request failed")));
    const offView = await renderScreen({ fetchImpl: offRec.fetchImpl });
    await waitFor(() => expect(offView.getAllByText(t("pairing.unreachable")).some((n) => n.props.accessibilityRole === "alert")).toBe(true));
    await fireEvent.changeText(offView.getByTestId("conversation:composer"), "keep my words");
    expect(offView.getByTestId("conversation:send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(offView.getByTestId("conversation:send"));
    expect(promptCalls(offRec.calls)).toHaveLength(0);
    const beforeReads = offRec.calls.filter((c) => c.url.endsWith("/events")).length;
    await fireEvent.press(offView.getByTestId("conversation:retry"));
    await waitFor(() => expect(offRec.calls.filter((c) => c.url.endsWith("/events")).length).toBeGreaterThan(beforeReads));
    expect(offView.getByTestId("conversation:composer").props.value).toBe("keep my words");
  });
});

describe("KIN-MOBILE-001 §2/§3/§4/§5 run activity, draft/queue memory, failed & slow sends", () => {
  it("KIN-MOBILE-001 §2/§3/§4: notifies split list only when a run starts or ends", async () => {
    const runningInit = jest.fn();
    const initScreen = await renderScreen({ fetchImpl: historyFetch("running"), onRunChanged: runningInit });
    await waitFor(() => expect(initScreen.getByText("all green")).toBeTruthy());
    expect(runningInit).not.toHaveBeenCalled();

    let accepted = false;
    const live = controlledSource();
    const onRunChanged = jest.fn();
    const screen = await renderScreen({
      fetchImpl: recordingFetch((u) => noPending(u) ?? (u.endsWith(`/api/tasks/${TASK_ID}/prompt`) ? { body: task({ status: "running" }) } : u.endsWith("/events") ? { body: SHORT_HISTORY() } : { body: task({ status: accepted ? "running" : "succeeded" }) })).fetchImpl,
      onRunChanged,
      source: live.source,
    });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await waitFor(() => expect(live.opens()).toBe(1));
    expect(onRunChanged).not.toHaveBeenCalled();

    accepted = true;
    await fireEvent.changeText(screen.getByTestId("conversation:composer"), "keep going");
    await fireEvent.press(screen.getByTestId("conversation:send"));
    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(1));

    await act(async () => {
      live.push(`event: event\ndata: ${JSON.stringify({ kind: "event", data: event(4, "message", { speaker: "kin", content: "still working", visibility: { user: true, task: true } }) })}\n\n`);
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.getByText("still working")).toBeTruthy());
    expect(onRunChanged).toHaveBeenCalledTimes(1);

    await act(async () => {
      live.push(`event: event\ndata: ${JSON.stringify({ kind: "event", data: event(5, "result", { is_error: false }) })}\n\n`);
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(2));
  });

  it("KIN-MOBILE-001 §5: draft memory and queue memory isolate per task and survive unmount/reopen", async () => {
    const draftMemory = createDraftMemory();
    const calls: Call[] = [];
    const draftFetch = recordingFetch((url) => noPending(url) ?? (url.endsWith("/events") ? { body: SHORT_HISTORY() } : { body: task() }), calls).fetchImpl;
    const a1 = await renderScreen({ draftMemory, fetchImpl: draftFetch });
    await waitFor(() => expect(a1.getByText("all green")).toBeTruthy());
    await fireEvent.changeText(a1.getByTestId("conversation:composer"), "only for A");
    expect(draftMemory.read(TASK_ID)).toBe("only for A");
    await a1.unmount();

    const b1 = await renderScreen({ draftMemory, fetchImpl: draftFetch, taskId: TASK_B });
    await waitFor(() => expect(b1.getByText("all green")).toBeTruthy());
    expect(b1.getByTestId("conversation:composer").props.value).toBe("");
    await b1.unmount();

    const a2 = await renderScreen({ draftMemory, fetchImpl: draftFetch });
    await waitFor(() => expect(a2.getByText("all green")).toBeTruthy());
    expect(a2.getByTestId("conversation:composer").props.value).toBe("only for A");

    await fireEvent.press(a2.getByTestId("conversation:send"));
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));
    expect(a2.getByTestId("conversation:composer").props.value).toBe("");
    expect(draftMemory.read(TASK_ID)).toBe("");
    await a2.unmount();
    const a3 = await renderScreen({ draftMemory, fetchImpl: draftFetch });
    await waitFor(() => expect(a3.getByText("all green")).toBeTruthy());
    expect(a3.getByTestId("conversation:composer").props.value).toBe("");

    const failCalls: Call[] = [];
    const failFetch = recordingFetch((url) => noPending(url) ?? (url.endsWith(`/api/tasks/${TASK_ID}/prompt`) ? { status: 500, body: {} } : url.endsWith("/events") ? { body: SHORT_HISTORY() } : { body: task() }), failCalls).fetchImpl;
    const failMem = createDraftMemory();
    const f1 = await renderScreen({ draftMemory: failMem, fetchImpl: failFetch });
    await waitFor(() => expect(f1.getByText("all green")).toBeTruthy());
    await fireEvent.changeText(f1.getByTestId("conversation:composer"), "这条不能丢");
    await fireEvent.press(f1.getByTestId("conversation:send"));
    await waitFor(() => expect(f1.getByTestId("conversation:composer").props.value).toBe("这条不能丢"));
    expect(failMem.read(TASK_ID)).toBe("这条不能丢");
    await f1.unmount();
    const f2 = await renderScreen({ draftMemory: failMem, fetchImpl: failFetch });
    await waitFor(() => expect(f2.getByText("all green")).toBeTruthy());
    expect(f2.getByTestId("conversation:composer").props.value).toBe("这条不能丢");
    expect(promptCalls(failCalls)).toHaveLength(1);

    const queueMemory = createQueueMemory();
    const qRec = recordingFetch((url) => noPending(url) ?? (url.endsWith("/events") ? { body: RUNNING_HISTORY } : { body: task({ status: "running" }) }));
    const q1 = await renderScreen({ fetchImpl: qRec.fetchImpl, queueMemory });
    await waitFor(() => expect(q1.getByText("working on it")).toBeTruthy());
    await fireEvent.changeText(q1.getByTestId("conversation:composer"), "then run the lint");
    await fireEvent.press(q1.getByTestId("conversation:send"));
    await waitFor(() => expect(q1.getByText("then run the lint")).toBeTruthy());
    const withdrawId = q1.getByTestId(/^conversation:withdraw:/).props.testID as string;
    expect(queueMemory.read(TASK_ID).map((i) => i.text)).toEqual(["then run the lint"]);
    await q1.unmount();
    const q2 = await renderScreen({ fetchImpl: qRec.fetchImpl, queueMemory });
    await waitFor(() => expect(q2.getByText("working on it")).toBeTruthy());
    expect(q2.getByTestId(withdrawId)).toBeTruthy();
    expect(promptCalls(qRec.calls)).toHaveLength(0);
  });

  it("KIN-MOBILE-001 §5: slow sends show busy indicator, keep draft editable, and failed/unreachable sends keep words", async () => {
    const slow = heldPrompt();
    const slowScreen = await renderScreen({ fetchImpl: slow.fetchImpl });
    await waitFor(() => expect(slowScreen.getByText("all green")).toBeTruthy());
    await fireEvent.changeText(slowScreen.getByTestId("conversation:composer"), "first thought");
    await fireEvent.press(slowScreen.getByTestId("conversation:send"));
    await waitFor(() => expect(promptCalls(slow.calls)).toHaveLength(1));
    expect(slowScreen.getByTestId("conversation:sending").props.accessibilityLabel).toBe(t("composer.sending"));
    expect(slowScreen.getByTestId("conversation:send").props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(slowScreen.getByTestId("conversation:composer").props.value).toBe("");

    await fireEvent.changeText(slowScreen.getByTestId("conversation:composer"), "second thought");
    await fireEvent.press(slowScreen.getByTestId("conversation:send"));
    expect(promptCalls(slow.calls)).toHaveLength(1);
    await settleHeld(slow.release, { body: task() });
    await waitFor(() => expect(slowScreen.queryByTestId("conversation:sending")).toBeNull());
    expect(slowScreen.getByTestId("conversation:composer").props.value).toBe("second thought");
    expect(slowScreen.getByTestId("conversation:send").props.accessibilityLabel).toBe(t("composer.send"));
    expect(slowScreen.getByText("↑")).toBeTruthy();

    for (const mode of ["refused", "network"] as const) {
      const rec = recordingFetch((url) => {
        const p = noPending(url);
        if (p) return p;
        if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) {
          if (mode === "network") throw new TypeError("Network request failed");
          return { status: 500, body: {} };
        }
        return url.endsWith("/events") ? { body: SHORT_HISTORY() } : { body: task() };
      });
      const screen = await renderScreen({ fetchImpl: rec.fetchImpl });
      await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
      await fireEvent.changeText(screen.getByTestId("conversation:composer"), "keep my words");
      await fireEvent.press(screen.getByTestId("conversation:send"));
      await waitFor(() => expect(screen.getByTestId("conversation:composer").props.value).toBe("keep my words"));
      const failure = screen.getByTestId("conversation:sendFailure");
      expect(failure).toHaveTextContent(t("pairing.nodeUnreachable"));
      expect(failure.props.accessibilityRole).toBe("alert");
      if (mode === "network") {
        expect(screen.getAllByText(t("pairing.nodeUnreachable")).some((n) => n.props.accessibilityRole === "alert")).toBe(true);
        expect(screen.getByTestId("conversation:send").props.accessibilityState?.disabled).toBe(true);
      }
    }
  });
});

describe("R-rn-session-read-stall session read timeout & retry", () => {
  it("KIN-MOBILE-001 R4: session timeout shows retry, late answer opens, and retry re-reads session & Keychain", async () => {
    jest.useFakeTimers();
    try {
      const hung = jest.fn(() => new Promise<Session | null>(() => undefined));
      const timedOut = await renderScreen({ readSessionImpl: hung });
      expect(timedOut.getByLabelText(t("common.loading"))).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS); });
      expect(timedOut.getByText(t("sessions.loadErrorHint"))).toBeTruthy();
      expect(timedOut.queryByText(t("pairing.expired"))).toBeNull();
      expect(timedOut.getAllByTestId("conversation:retry")).toHaveLength(1);

      let lateAnswer!: (s: Session | null) => void;
      const late = await renderScreen({ readSessionImpl: () => new Promise<Session | null>((r) => { lateAnswer = r; }) });
      await act(async () => { await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS); });
      expect(late.getByText(t("sessions.loadErrorHint"))).toBeTruthy();
      await act(async () => { lateAnswer(SESSION); });
      await waitFor(() => expect(late.getByText("all green")).toBeTruthy());

      let reads = 0;
      const backend: SecureBackend = {
        getItemAsync: async () => (++reads === 1 ? new Promise<string | null>(() => undefined) : JSON.stringify(SESSION)),
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      };
      const keychain = await renderScreen({ readSessionImpl: undefined, secureBackendImpl: async () => backend });
      await act(async () => { await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS); });
      expect(reads).toBe(1);
      await act(async () => { fireEvent.press(keychain.getByTestId("conversation:retry")); });
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(keychain.getByText("all green")).toBeTruthy());
    } finally {
      jest.useRealTimers();
    }
  });
});

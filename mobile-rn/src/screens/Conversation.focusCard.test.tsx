import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor, within } from "@testing-library/react-native";
import type {
  Approval,
  Task,
  TaskEvent,
  UserQuestion,
} from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import type { AppStateLike, AppStateStatus } from "../native/reconnect";
import { focusNode } from "../a11y/focus";
import ConversationScreen from "./ConversationScreen";

type Screen = Awaited<ReturnType<typeof render>>;

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const realFocus = jest.mocked(focusNode);

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "token-1";

function task(overrides: Partial<Task> = {}): Task {
  return {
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
  };
}

function event(
  seq: number,
  type = "message",
  payload: TaskEvent["payload"] = {},
): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type,
    payload,
  };
}

const HISTORY: TaskEvent[] = [
  event(1, "message", {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: { user: true, task: true },
  }),
  event(2, "message", {
    speaker: "kin",
    content: "all green",
    visibility: { user: true, task: true },
  }),
  event(3, "result", { is_error: false }),
];

function approval(
  id: string,
  createdAt: number,
  taskId = TASK_ID,
): Approval {
  return {
    id,
    task_id: taskId,
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: `run ${id}` } },
    decision: "pending",
    created_at: createdAt,
  };
}

function question(id: string, createdAt: number, taskId = TASK_ID): UserQuestion {
  return {
    id,
    task_id: taskId,
    payload: { question: `Proceed with ${id}?`, options: [{ label: "Yes" }] },
    status: "pending",
    created_at: createdAt,
  };
}

type Reply = { status?: number; body: unknown };
type Router = (url: string, init: RequestInit) => Reply | Promise<Reply>;
type Call = { url: string; init: RequestInit };

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** Records every request and answers through the test's own router. */
function routedFetch(route: Router): {
  fetchImpl: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input, init ?? {});
    return ok(reply.body, reply.status ?? 200);
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

function threadReply(url: string): Reply | undefined {
  if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) return { body: HISTORY };
  if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return { body: task() };
  return undefined;
}

function pendingReply(
  approvals: Approval[],
  questions: UserQuestion[] = [],
): (url: string) => Reply | undefined {
  return (url) => {
    if (url === `${ORIGIN}/api/approvals?status=pending`) {
      return { body: approvals };
    }
    if (url === `${ORIGIN}/api/user-questions?status=pending`) {
      return { body: questions };
    }
    return undefined;
  };
}

function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

function fakeAppState(): {
  port: AppStateLike;
  emit: (status: AppStateStatus) => void;
} {
  let current: AppStateStatus = "active";
  const listeners = new Set<(status: AppStateStatus) => void>();
  return {
    port: {
      get currentState() {
        return current;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
        return {
          remove() {
            listeners.delete(listener);
          },
        };
      },
    },
    emit(status) {
      current = status;
      for (const listener of [...listeners]) listener(status);
    },
  };
}

/** The card testIDs in draw order inside the dock. */
function dockOrder(screen: Screen): string[] {
  return within(screen.getByTestId("conversation:approvalDock"))
    .getAllByTestId(/^card:/)
    .map((node) => String(node.props.testID));
}

/** The testID of the node an injected focus call landed on. */
function focusedTestID(ref: unknown): unknown {
  return (
    ref as { current?: { props?: Record<string, unknown> } } | null | undefined
  )?.current?.props?.testID;
}

describe("KIN-MOBILE-001 §6 conversation focus card", () => {
  beforeEach(() => {
    realFocus.mockClear();
  });

  it("KIN-MOBILE-001 §6: a pending focus id leads the dock and moves the reader to that card once", async () => {
    const a1 = approval("a1", 2);
    const a2 = approval("a2", 1);
    const q1 = question("q1", 1);
    const { fetchImpl } = routedFetch((url) => {
      const pending = pendingReply([a1, a2], [q1])(url);
      if (pending) return pending;
      const thread = threadReply(url);
      if (thread) return thread;
      throw new Error(`unexpected request: ${url}`);
    });
    const focusMock = jest.fn((_ref: unknown) => true);
    const consumed = jest.fn();

    const screen = await render(
      <ConversationScreen
        fetchImpl={fetchImpl}
        focus="q1"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("card:question:q1")).toBeTruthy());

    expect(dockOrder(screen)).toEqual([
      "card:question:q1",
      "card:approval:a1",
      "card:approval:a2",
    ]);

    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTestID(focusMock.mock.calls[0]![0])).toBe(
      "card:question:q1",
    );

    // The parameter is spent only after the move, so the route drops it.
    expect(consumed).toHaveBeenCalledTimes(1);
    expect(focusMock.mock.invocationCallOrder[0]).toBeLessThan(
      consumed.mock.invocationCallOrder[0]!,
    );
  });

  it("KIN-MOBILE-001 §6: a repaint or a streamed event does not move the reader again", async () => {
    const a1 = approval("a1", 1);
    const a2 = approval("a2", 2);
    let pendingReads = 0;
    const { fetchImpl } = routedFetch((url) => {
      if (url === `${ORIGIN}/api/approvals?status=pending`) {
        pendingReads += 1;
        return {
          body:
            pendingReads === 1
              ? [a1, a2]
              : [approval("a0", 3), a1, a2],
        };
      }
      const pending = pendingReply([], [])(url);
      if (pending) return pending;
      const thread = threadReply(url);
      if (thread) return thread;
      throw new Error(`unexpected request: ${url}`);
    });
    const focusMock = jest.fn((_ref: unknown) => true);
    const consumed = jest.fn();
    const app = fakeAppState();

    const screen = await render(
      <ConversationScreen
        appState={app.port}
        fetchImpl={fetchImpl}
        focus="a2"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("card:approval:a2")).toBeTruthy());
    expect(focusMock).toHaveBeenCalledTimes(1);

    // A plain repaint with the same state.
    await screen.rerender(
      <ConversationScreen
        appState={app.port}
        fetchImpl={fetchImpl}
        focus="a2"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );
    expect(focusMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      app.emit("background");
    });
    await act(async () => {
      app.emit("active");
    });
    await waitFor(() => expect(screen.getByTestId("card:approval:a0")).toBeTruthy());

    // The named card still leads and the reader was not moved a second time.
    expect(dockOrder(screen)).toEqual([
      "card:approval:a2",
      "card:approval:a0",
      "card:approval:a1",
    ]);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §6: an unknown focus id leaves the dock order and the reader where they were", async () => {
    const a1 = approval("a1", 2);
    const a2 = approval("a2", 1);
    const { fetchImpl } = routedFetch((url) => {
      const pending = pendingReply([a1, a2])(url);
      if (pending) return pending;
      const thread = threadReply(url);
      if (thread) return thread;
      throw new Error(`unexpected request: ${url}`);
    });
    const focusMock = jest.fn((_ref: unknown) => true);
    const consumed = jest.fn();

    const screen = await render(
      <ConversationScreen
        fetchImpl={fetchImpl}
        focus="names-nothing"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("card:approval:a1")).toBeTruthy());

    expect(dockOrder(screen)).toEqual([
      "card:approval:a1",
      "card:approval:a2",
    ]);
    expect(focusMock).not.toHaveBeenCalled();

    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1));
  });

  it("KIN-MOBILE-001 §6: a pending read that lands before the thread does not move the reader before the title", async () => {
    const a1 = approval("a1", 1);
    let releaseThread!: () => void;
    const threadGate = new Promise<void>((resolve) => {
      releaseThread = resolve;
    });
    const { fetchImpl } = routedFetch((url) => {
      const pending = pendingReply([a1])(url);
      if (pending) return pending;
      const thread = threadReply(url);
      if (thread) return threadGate.then(() => thread);
      throw new Error(`unexpected request: ${url}`);
    });
    const focusMock = jest.fn((_ref: unknown) => true);
    const consumed = jest.fn();

    const screen = await render(
      <ConversationScreen
        fetchImpl={fetchImpl}
        focus="a1"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("card:approval:a1")).toBeTruthy());
    expect(focusMock).not.toHaveBeenCalled();
    expect(realFocus).not.toHaveBeenCalled();

    await act(async () => {
      releaseThread();
      await threadGate;
    });
    await waitFor(() => expect(focusMock).toHaveBeenCalledTimes(1));

    expect(focusedTestID(realFocus.mock.calls[0]![0])).toBe(
      "conversation:title",
    );
    expect(focusedTestID(focusMock.mock.calls[0]![0])).toBe("card:approval:a1");
    expect(realFocus.mock.invocationCallOrder[0]).toBeLessThan(
      focusMock.mock.invocationCallOrder[0]!,
    );
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §6: a conversation swap waits for the new task's pending read instead of spending the old list", async () => {
    const TASK_B = "task-2";
    const a1 = approval("a1", 1, TASK_ID);
    const b1 = approval("b1", 1, TASK_B);
    let pendingReads = 0;
    let releasePending!: () => void;
    const pendingGate = new Promise<void>((resolve) => {
      releasePending = resolve;
    });
    const { fetchImpl } = routedFetch((url) => {
      if (url === `${ORIGIN}/api/approvals?status=pending`) {
        pendingReads += 1;
        return pendingReads === 1
          ? { body: [a1] }
          : pendingGate.then(() => ({ body: [a1, b1] }));
      }
      if (url === `${ORIGIN}/api/user-questions?status=pending`) {
        return { body: [] };
      }
      if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) return { body: [] };
      if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return { body: task() };
      if (url === `${ORIGIN}/api/tasks/${TASK_B}/events`) return { body: [] };
      if (url === `${ORIGIN}/api/tasks/${TASK_B}`) {
        return { body: task({ id: TASK_B, title: "B conversation" }) };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const focusMock = jest.fn((_ref: unknown) => true);
    const consumed = jest.fn();

    const screen = await render(
      <ConversationScreen
        fetchImpl={fetchImpl}
        onBack={jest.fn()}
        readSessionImpl={storedSession}
        taskId={TASK_ID}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("card:approval:a1")).toBeTruthy());

    await screen.rerender(
      <ConversationScreen
        fetchImpl={fetchImpl}
        focus="b1"
        focusNodeImpl={focusMock}
        onBack={jest.fn()}
        onFocusConsumed={consumed}
        readSessionImpl={storedSession}
        taskId={TASK_B}
      />,
    );
    await act(async () => {});
    expect(consumed).not.toHaveBeenCalled();
    expect(focusMock).not.toHaveBeenCalled();

    await act(async () => {
      releasePending();
      await pendingGate;
    });
    await waitFor(() => expect(focusMock).toHaveBeenCalledTimes(1));
    expect(focusedTestID(focusMock.mock.calls[0]![0])).toBe("card:approval:b1");
    expect(consumed).toHaveBeenCalledTimes(1);
  });
});

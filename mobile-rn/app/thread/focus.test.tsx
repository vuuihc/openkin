import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";
import type {
  Approval,
  Task,
  TaskEvent,
  UserQuestion,
} from "../../../ui/src/api/contract";
import type { Session } from "../../src/auth/tokenStore";
import { focusNode } from "../../src/a11y/focus";

let mockParams: Record<string, string> = {};
const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
  setParams: jest.fn(),
};

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

jest.mock("../../src/layout/useListWidth", () => ({
  useListWidth: () => 390,
}));

jest.mock("../../src/auth/tokenStore", () => {
  const actual =
    jest.requireActual<typeof import("../../src/auth/tokenStore")>(
      "../../src/auth/tokenStore",
    );
  return {
    ...actual,
    readSession: jest.fn(
      async (): Promise<Session> => ({
        kind: "node",
        origin: "https://kin.example.com",
        token: "token-1",
      }),
    ),
    secureStoreBackend: jest.fn(async () => ({})),
  };
});

jest.mock("../../src/a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const focusMock = jest.mocked(focusNode);

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";

function task(): Task {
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
  };
}

function event(seq: number, payload: TaskEvent["payload"] = {}): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type: "message",
    payload,
  };
}

const HISTORY: TaskEvent[] = [
  event(1, {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: { user: true, task: true },
  }),
  event(2, {
    speaker: "kin",
    content: "all green",
    visibility: { user: true, task: true },
  }),
  event(3, { is_error: false }),
];

function approval(id: string, createdAt: number): Approval {
  return {
    id,
    task_id: TASK_ID,
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: `run ${id}` } },
    decision: "pending",
    created_at: createdAt,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function holdPending(): {
  readonly approvals: Promise<Approval[]>;
  readonly questions: Promise<UserQuestion[]>;
  answer: (approvals: Approval[], questions?: UserQuestion[]) => void;
} {
  let answerApprovals!: (rows: Approval[]) => void;
  let answerQuestions!: (rows: UserQuestion[]) => void;
  const approvals = new Promise<Approval[]>((resolve) => {
    answerApprovals = resolve;
  });
  const questions = new Promise<UserQuestion[]>((resolve) => {
    answerQuestions = resolve;
  });
  return {
    approvals,
    questions,
    answer(rows, asked = []) {
      answerApprovals(rows);
      answerQuestions(asked);
    },
  };
}

/** The app's network for this case: the thread, its history, the held lists. */
function installFetch(held: ReturnType<typeof holdPending>): void {
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) {
      return jsonResponse(HISTORY);
    }
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return jsonResponse(task());
    if (url === `${ORIGIN}/api/approvals?status=pending`) {
      return jsonResponse(await held.approvals);
    }
    if (url === `${ORIGIN}/api/user-questions?status=pending`) {
      return jsonResponse(await held.questions);
    }
    return jsonResponse([]);
  }) as unknown as typeof fetch;
}

/** The testID of the node a focus call landed on. */
function focusedTestID(ref: unknown): unknown {
  return (
    ref as { current?: { props?: Record<string, unknown> } } | null | undefined
  )?.current?.props?.testID;
}

/** The first focus call that landed on `testID`, if any. */
function focusCallFor(testID: string): unknown[] | undefined {
  return focusMock.mock.calls.find(
    (call) => focusedTestID(call[0]) === testID,
  );
}

function droppedFocusParam(): boolean {
  const [params] = mockRouter.setParams.mock.calls[0] ?? [];
  if (params === undefined) return false;
  const record = params as Record<string, unknown>;
  return (
    Object.keys(record).length === 1 &&
    Object.prototype.hasOwnProperty.call(record, "focus") &&
    record.focus === undefined
  );
}

import ThreadRoute from "./[id]";

describe("KIN-MOBILE-001 §6 thread route focus", () => {
  beforeEach(() => {
    mockParams = { id: TASK_ID };
    mockRouter.back.mockClear();
    mockRouter.canGoBack.mockClear();
    mockRouter.replace.mockClear();
    mockRouter.setParams.mockClear();
    focusMock.mockClear();
  });

  it("KIN-MOBILE-001 §6: opening /thread/<id>?focus=<approval> applies the reveal and drops the param", async () => {
    mockParams = { id: TASK_ID, focus: "a2" };
    const held = holdPending();
    installFetch(held);

    await render(<ThreadRoute />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(focusCallFor("card:approval:a2")).toBeUndefined();
    expect(mockRouter.setParams).not.toHaveBeenCalled();

    await act(async () => {
      held.answer([approval("a1", 2), approval("a2", 1)]);
    });

    // The reader landed on the named card before the route dropped the id.
    await waitFor(() =>
      expect(focusCallFor("card:approval:a2")).toBeDefined(),
    );
    await waitFor(() => expect(droppedFocusParam()).toBe(true));
    const focusOrder = focusMock.mock.invocationCallOrder[
      focusMock.mock.calls.findIndex(
        (call) => focusedTestID(call[0]) === "card:approval:a2",
      )
    ]!;
    expect(focusOrder).toBeLessThan(
      mockRouter.setParams.mock.invocationCallOrder[0]!,
    );
  });

  it("KIN-MOBILE-001 §6: a cold-start deep link applies the reveal only after the first pending read", async () => {
    mockParams = { id: TASK_ID, focus: "a2" };
    const held = holdPending();
    installFetch(held);

    const screen = await render(<ThreadRoute />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("card:approval:a2")).toBeNull();
    expect(focusCallFor("card:approval:a2")).toBeUndefined();
    expect(mockRouter.setParams).not.toHaveBeenCalled();

    await act(async () => {
      held.answer([approval("a1", 2), approval("a2", 1)]);
    });

    await waitFor(() =>
      expect(screen.getByTestId("card:approval:a2")).toBeTruthy(),
    );
    await waitFor(() =>
      expect(focusCallFor("card:approval:a2")).toBeDefined(),
    );
    await waitFor(() => expect(droppedFocusParam()).toBe(true));
  });

  it("KIN-MOBILE-001 §6: a pending read that lands after the screen closed moves nothing", async () => {
    mockParams = { id: TASK_ID, focus: "a2" };
    const held = holdPending();
    installFetch(held);

    const screen = await render(<ThreadRoute />);
    await act(async () => {
      await Promise.resolve();
    });
    screen.unmount();

    await act(async () => {
      held.answer([approval("a1", 2), approval("a2", 1)]);
      await Promise.resolve();
    });

    expect(focusCallFor("card:approval:a2")).toBeUndefined();
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });
});

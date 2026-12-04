import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";
import type { Approval, TaskEvent, UserQuestion } from "../../../ui/src/api/contract";
import type { Session } from "../../src/auth/tokenStore";
import { focusNode } from "../../src/a11y/focus";
import { ORIGIN, task as fixtureTask } from "../../src/start/testSupport";

let mockParams: Record<string, string> = {};
const mockRouter = { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn(), setParams: jest.fn() };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("../../src/layout/useListWidth", () => ({ useListWidth: () => 390 }));
jest.mock("../../src/auth/tokenStore", () => {
  const actual = jest.requireActual<typeof import("../../src/auth/tokenStore")>("../../src/auth/tokenStore");
  return {
    ...actual,
    readSession: jest.fn(async (): Promise<Session> => ({ kind: "node", origin: "https://kin.example.com", token: "token-1" })),
    secureStoreBackend: jest.fn(async () => ({})),
  };
});
jest.mock("../../src/a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const focusMock = jest.mocked(focusNode);
const TASK_ID = "task-1";
const ev = (seq: number, payload: TaskEvent["payload"] = {}): TaskEvent =>
  ({ task_id: TASK_ID, event_epoch: 0, seq, ts: 1_000 + seq, type: "message", payload });
const HISTORY: TaskEvent[] = [
  ev(1, { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }),
  ev(2, { speaker: "kin", content: "all green", visibility: { user: true, task: true } }),
  ev(3, { is_error: false }),
];
const approval = (id: string, createdAt: number): Approval => ({
  id,
  task_id: TASK_ID,
  kind: "tool_use",
  payload: { tool_name: "Bash", input: { command: `run ${id}` } },
  decision: "pending",
  created_at: createdAt,
});
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function holdPending() {
  let answerApprovals!: (rows: Approval[]) => void;
  let answerQuestions!: (rows: UserQuestion[]) => void;
  const approvals = new Promise<Approval[]>((resolve) => { answerApprovals = resolve; });
  const questions = new Promise<UserQuestion[]>((resolve) => { answerQuestions = resolve; });
  globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) return json(HISTORY);
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return json({ ...fixtureTask(), status: "succeeded" });
    if (url === `${ORIGIN}/api/approvals?status=pending`) return json(await approvals);
    if (url === `${ORIGIN}/api/user-questions?status=pending`) return json(await questions);
    return json([]);
  }) as unknown as typeof fetch;
  return { answer: (rows: Approval[], asked: UserQuestion[] = []) => { answerApprovals(rows); answerQuestions(asked); } };
}

const focusedTestID = (ref: unknown) => (ref as { current?: { props?: Record<string, unknown> } } | null | undefined)?.current?.props?.testID;
const focusCallFor = (testID: string) => focusMock.mock.calls.find((call) => focusedTestID(call[0]) === testID);
const droppedFocusParam = () => {
  const [params] = mockRouter.setParams.mock.calls[0] ?? [];
  if (!params) return false;
  const record = params as Record<string, unknown>;
  return Object.keys(record).length === 1 && Object.prototype.hasOwnProperty.call(record, "focus") && record.focus === undefined;
};

import ThreadRoute from "./[id]";

describe("KIN-MOBILE-001 §6 thread route focus", () => {
  beforeEach(() => {
    mockParams = { id: TASK_ID, focus: "a2" };
    jest.clearAllMocks();
  });

  it("KIN-MOBILE-001 §6: cold-start deep link reveals and focuses after the first pending read, then drops focus", async () => {
    const held = holdPending();
    const screen = await render(<ThreadRoute />);
    await act(async () => Promise.resolve());
    expect(screen.queryByTestId("card:approval:a2")).toBeNull();
    expect(focusCallFor("card:approval:a2")).toBeUndefined();
    expect(mockRouter.setParams).not.toHaveBeenCalled();

    await act(async () => { held.answer([approval("a1", 2), approval("a2", 1)]); });
    await waitFor(() => expect(screen.getByTestId("card:approval:a2")).toBeTruthy());
    await waitFor(() => expect(focusCallFor("card:approval:a2")).toBeDefined());
    await waitFor(() => expect(droppedFocusParam()).toBe(true));

    const focusOrder = focusMock.mock.invocationCallOrder[focusMock.mock.calls.findIndex((c) => focusedTestID(c[0]) === "card:approval:a2")]!;
    expect(focusOrder).toBeLessThan(mockRouter.setParams.mock.invocationCallOrder[0]!);
  });

  it("KIN-MOBILE-001 §6: a pending read that lands after unmount moves nothing", async () => {
    const held = holdPending();
    const screen = await render(<ThreadRoute />);
    await act(async () => Promise.resolve());
    screen.unmount();

    await act(async () => { held.answer([approval("a1", 2), approval("a2", 1)]); await Promise.resolve(); });
    expect(focusCallFor("card:approval:a2")).toBeUndefined();
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });
});

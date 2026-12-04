import { describe, expect, it, jest } from "@jest/globals";
import type { Approval, UserQuestion } from "@ui/api/contract";
import {
  answerQuestionPath,
  approvalDecisionPath,
  createApprovals,
  entriesForTask,
  pendingApprovalsPath,
  pendingQuestionsPath,
  type ApprovalsModel,
  type PendingEntry,
} from "./approvalsModel";

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

const approval = (id: string, createdAt = 1, task_id = "task-1"): Approval => ({
  id, task_id, kind: "tool_use", payload: { tool_name: "Bash", input: { command: "ls" } }, decision: "pending", created_at: createdAt,
});

const question = (id: string, createdAt = 2, task_id = "task-1"): UserQuestion => ({
  id, task_id, payload: { question: "Proceed?", options: [] }, status: "pending", created_at: createdAt,
});

type Call = { url: string; init: RequestInit };
const jsonResponse = (status: number, body: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function listRouter(
  approvals: Approval[],
  questions: UserQuestion[],
  extra?: (url: string) => Response | Promise<Response> | undefined,
) {
  const calls: Call[] = [];
  const fetchImpl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const special = extra?.(input);
    if (special !== undefined) return special;
    if (input === ORIGIN + pendingApprovalsPath) return jsonResponse(200, approvals);
    if (input === ORIGIN + pendingQuestionsPath) return jsonResponse(200, questions);
    throw new Error(`unexpected request: ${input}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const modelWith = (fetchImpl: typeof fetch, timeoutMs?: number): ApprovalsModel =>
  createApprovals({ origin: ORIGIN, token: TOKEN, fetchImpl, ...(timeoutMs === undefined ? {} : { timeoutMs }) });

const entryOf = (model: ApprovalsModel, id: string): PendingEntry => {
  const found = model.getState().items.find((i) => i.id === id);
  if (!found) throw new Error(`no item ${id}`);
  return found;
};

describe("KIN-MOBILE-001 R5 approvals and questions", () => {
  it("KIN-MOBILE-001 R5: load reads pending endpoints and sorts items", async () => {
    const { fetchImpl, calls } = listRouter([approval("a1", 10), approval("a2", 20)], [question("q1")]);
    const model = modelWith(fetchImpl);
    expect(model.getState().status).toBe("idle");
    await model.load();

    expect(calls.map((c) => c.url).sort()).toEqual([ORIGIN + pendingApprovalsPath, ORIGIN + pendingQuestionsPath].sort());
    expect(calls.every((c) => c.init.method === "GET")).toBe(true);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(model.getState()).toMatchObject({ status: "ready", pendingCount: 3 });
    expect(model.getState().items.map((i) => i.id)).toEqual(["a2", "a1", "q1"]);
    expect(entryOf(model, "a1").phase).toBe("idle");
    expect(entryOf(model, "q1").kind).toBe("question");
  });

  it("KIN-MOBILE-001 R5: approve transitions idle -> submitting -> resolved and deduplicates double submit", async () => {
    const decision = deferred<Response>();
    const { fetchImpl, calls } = listRouter(
      [approval("a1"), approval("a2", 0)],
      [question("q1")],
      (u) => (u === ORIGIN + approvalDecisionPath("a1") ? decision.promise : undefined),
    );
    const model = modelWith(fetchImpl);
    await model.load();

    const first = model.approve("a1");
    expect(entryOf(model, "a1").phase).toBe("submitting");
    await expect(model.approve("a1")).resolves.toEqual({ ok: false, reason: "busy" });

    decision.resolve(jsonResponse(200, { ...approval("a1"), decision: "approved", decided_via: "ios:ios-fixture" }));
    await expect(first).resolves.toMatchObject({ ok: true });

    const decided = entryOf(model, "a1");
    expect(decided).toMatchObject({ phase: "resolved", pending: false, kind: "approval", resolution: { kind: "approval", decision: "approved" } });
    if (decided.kind === "approval") expect(decided.approval.decision).toBe("approved");
    expect(model.getState().pendingCount).toBe(2);
    expect(model.getState().items).toHaveLength(3);

    const posts = calls.filter((c) => c.url === ORIGIN + approvalDecisionPath("a1"));
    expect(posts).toHaveLength(1);
    expect(posts[0].init).toMatchObject({ method: "POST", body: JSON.stringify({ decision: "approved" }) });
  });

  it("KIN-MOBILE-001 R5: failed decision restores idle; offline blocks submit; stalled decision times out", async () => {
    const { fetchImpl, calls } = listRouter(
      [approval("a1")],
      [question("q1")],
      (u) => (u === ORIGIN + approvalDecisionPath("a1") ? jsonResponse(409, { error: "already decided" }) : undefined),
    );
    const model = modelWith(fetchImpl);
    await model.load();

    expect(await model.deny("a1")).toMatchObject({ ok: false, reason: "rejected" });
    expect(entryOf(model, "a1")).toMatchObject({ phase: "idle", pending: true, failure: { reason: "rejected", status: 409 }, resolution: undefined });
    expect(model.getState().pendingCount).toBe(2);

    model.setOnline(false);
    expect(await model.approve("a1")).toEqual({ ok: false, reason: "offline" });
    expect(calls.filter((c) => c.url.includes("/decision"))).toHaveLength(1);
    expect(model.getState()).toMatchObject({ online: false, pendingCount: 2 });

    const hanging = modelWith(
      jest.fn((input: string, init?: RequestInit) => {
        if (input === ORIGIN + pendingApprovalsPath) return Promise.resolve(jsonResponse(200, [approval("a1")]));
        if (input === ORIGIN + pendingQuestionsPath) return Promise.resolve(jsonResponse(200, []));
        return new Promise<Response>((_r, rej) => { init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))); });
      }) as unknown as typeof fetch,
      20,
    );
    await hanging.load();
    expect(await hanging.approve("a1")).toMatchObject({ ok: false, reason: "unreachable" });
    expect(entryOf(hanging, "a1")).toMatchObject({ phase: "idle", failure: { reason: "unreachable", status: null } });
  });

  it("KIN-MOBILE-001 R5: reload supersedes in-flight decision and lets card be re-submitted", async () => {
    const firstDecision = deferred<Response>();
    let posts = 0;
    let rounds = 0;
    const { fetchImpl } = listRouter([], [], (u) => {
      if (u === ORIGIN + pendingApprovalsPath) { rounds += 1; return jsonResponse(200, [approval("a1")]); }
      if (u === ORIGIN + pendingQuestionsPath) return jsonResponse(200, []);
      if (u === ORIGIN + approvalDecisionPath("a1")) {
        return ++posts === 1 ? firstDecision.promise : jsonResponse(200, { ...approval("a1"), decision: "approved" });
      }
      return undefined;
    });
    const model = modelWith(fetchImpl);
    await model.load();
    const rev1 = model.getState().revision;

    const superseded = model.approve("a1");
    expect(entryOf(model, "a1").phase).toBe("submitting");
    await model.load();
    expect(model.getState().revision).toBeGreaterThan(rev1);
    expect(entryOf(model, "a1").phase).toBe("idle");

    await expect(model.approve("a1")).resolves.toMatchObject({ ok: true });
    expect(posts).toBe(2);
    expect(entryOf(model, "a1").phase).toBe("resolved");

    firstDecision.resolve(jsonResponse(200, { ...approval("a1"), decision: "approved" }));
    await expect(superseded).resolves.toEqual({ ok: false, reason: "stale" });
    expect(entryOf(model, "a1").phase).toBe("resolved");
    expect(model.getState().pendingCount).toBe(0);
    expect(rounds).toBe(2);
  });

  it("KIN-MOBILE-001 R5: stale list read keeps a card decided while it was on the wire", async () => {
    const stale = deferred<Response>();
    let rounds = 0;
    const { fetchImpl } = listRouter([], [], (u) => {
      if (u === ORIGIN + pendingApprovalsPath) return ++rounds === 1 ? jsonResponse(200, [approval("a1")]) : stale.promise;
      if (u === ORIGIN + pendingQuestionsPath) return jsonResponse(200, []);
      if (u === ORIGIN + approvalDecisionPath("a1")) return jsonResponse(200, { ...approval("a1"), decision: "approved" });
      return undefined;
    });
    const model = modelWith(fetchImpl);
    await model.load();

    const refreshing = model.load();
    await expect(model.approve("a1")).resolves.toMatchObject({ ok: true });
    stale.resolve(jsonResponse(200, [approval("a1")]));
    await refreshing;

    expect(entryOf(model, "a1")).toMatchObject({ phase: "resolved", pending: false, resolution: { kind: "approval", decision: "approved" } });
    expect(model.getState().pendingCount).toBe(0);
  });

  it("KIN-MOBILE-001 R5: answering a question resolves it and drops count", async () => {
    const { fetchImpl, calls } = listRouter([], [question("q1")], (u) =>
      u === ORIGIN + answerQuestionPath("q1")
        ? jsonResponse(200, { ...question("q1"), status: "answered", response: { selected: [], other_text: "Because the tests pass" } })
        : undefined,
    );
    const model = modelWith(fetchImpl);
    await model.load();
    expect(await model.answer("q1", "Because the tests pass")).toMatchObject({ ok: true });

    const answered = entryOf(model, "q1");
    expect(answered).toMatchObject({ phase: "resolved", pending: false, resolution: { kind: "question", text: "Because the tests pass" } });
    if (answered.kind === "question") expect(answered.question.status).toBe("answered");
    expect(model.getState().pendingCount).toBe(0);
    const posted = calls.find((c) => c.url === ORIGIN + answerQuestionPath("q1"));
    expect(posted?.init).toMatchObject({ method: "POST", body: JSON.stringify({ selected: [], other_text: "Because the tests pass" }) });
  });

  it("KIN-MOBILE-001 R5: entriesForTask filters by task without mutating model state", async () => {
    const { fetchImpl } = listRouter(
      [approval("a1", 20, "task-1"), approval("a2", 10, "task-2")],
      [question("q1", 30, "task-1")],
      (u) => (u === ORIGIN + approvalDecisionPath("a1") ? jsonResponse(200, { ...approval("a1"), decision: "approved" }) : undefined),
    );
    const model = modelWith(fetchImpl);
    await model.load();
    model.setOnline(false);
    const whole = model.getState();
    const originalItems = whole.items;

    const t1 = entriesForTask(whole, "task-1");
    expect(t1.items.map((i) => i.id)).toEqual(["a1", "q1"]);
    expect(t1).toMatchObject({ pendingCount: 2, status: whole.status, online: false, error: whole.error, revision: whole.revision });

    const t2 = entriesForTask(whole, "task-2");
    expect(t2).not.toBe(whole);
    expect(t2.items).not.toBe(originalItems);
    expect(t2.items.map((i) => i.id)).toEqual(["a2"]);
    expect(entriesForTask(whole, "task-unknown")).toMatchObject({ items: [], pendingCount: 0 });

    model.setOnline(true);
    await expect(model.approve("a1")).resolves.toMatchObject({ ok: true });
    expect(model.getState().pendingCount).toBe(2);
    expect(whole.items).toBe(originalItems);
    expect(whole.pendingCount).toBe(3);
  });
});

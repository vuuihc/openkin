import type {
  Approval,
  ApprovalDecisionRequest,
  UserQuestion,
  UserQuestionResponse,
} from "@ui/api/contract";
import type { Session } from "../auth/tokenStore";
import {
  apiFetch,
  DEFAULT_TIMEOUT_MS,
  type TransportReason,
  type TransportResult,
} from "../api/transport";

export const pendingApprovalsPath = "/api/approvals?status=pending";
export const pendingQuestionsPath = "/api/user-questions?status=pending";
export const approvalDecisionPath = (id: string): string =>
  `/api/approvals/${encodeURIComponent(id)}/decision`;
export const answerQuestionPath = (id: string): string =>
  `/api/user-questions/${encodeURIComponent(id)}/answer`;

export type ApprovalsStatus = "idle" | "loading" | "ready" | "error";
export type EntryPhase = "idle" | "submitting" | "resolved";
export type EntryFailure = { reason: TransportReason; status: number | null };
export type EntryResolution =
  | { kind: "approval"; decision: Approval["decision"] }
  | { kind: "question"; text: string };

type EntryBase = {
  key: string;
  id: string;
  createdAt: number;
  phase: EntryPhase;
  pending: boolean;
  resolution?: EntryResolution;
  failure?: EntryFailure;
};

export type ApprovalEntry = EntryBase & { kind: "approval"; approval: Approval };
export type QuestionEntry = EntryBase & { kind: "question"; question: UserQuestion };
export type PendingEntry = ApprovalEntry | QuestionEntry;

export type ApprovalsState = {
  status: ApprovalsStatus;
  items: PendingEntry[];
  pendingCount: number;
  online: boolean;
  error?: EntryFailure;
  revision: number;
};

export type SubmitBlockReason = "offline" | "missing" | "busy" | "resolved" | "stale";
export type SubmitReason = SubmitBlockReason | TransportReason;
export type SubmitResult =
  | { ok: true; entry: PendingEntry }
  | { ok: false; reason: SubmitReason; status?: number | null };

export type ApprovalsOptions = {
  origin: string;
  session?: Session | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type ApprovalsModel = {
  getState(): ApprovalsState;
  subscribe(listener: (state: ApprovalsState) => void): () => void;
  load(): Promise<ApprovalsState>;
  approve(id: string): Promise<SubmitResult>;
  deny(id: string): Promise<SubmitResult>;
  answer(id: string, text: string): Promise<SubmitResult>;
  setOnline(online: boolean): void;
  dispose(): void;
};

type EntryPatch = Partial<
  Pick<EntryBase, "phase" | "pending" | "failure" | "resolution"> & {
    approval: Approval;
    question: UserQuestion;
  }
>;

const failureOf = (r: { reason: TransportReason; status: number | null }): EntryFailure => ({
  reason: r.reason,
  status: r.status,
});

const fromApproval = (approval: Approval): ApprovalEntry => ({
  key: `approval:${approval.id}`,
  kind: "approval",
  id: approval.id,
  createdAt: approval.created_at,
  approval,
  phase: "idle",
  pending: approval.decision === "pending",
});

const fromQuestion = (question: UserQuestion): QuestionEntry => ({
  key: `question:${question.id}`,
  kind: "question",
  id: question.id,
  createdAt: question.created_at,
  question,
  phase: "idle",
  pending: question.status === "pending",
});

const countPending = (items: PendingEntry[]): number =>
  items.reduce((n, item) => n + (item.pending ? 1 : 0), 0);

export function entriesForTask(state: ApprovalsState, taskId: string): ApprovalsState {
  const items = state.items.filter((e) =>
    e.kind === "approval" ? e.approval.task_id === taskId : e.question.task_id === taskId,
  );
  return { ...state, items, pendingCount: countPending(items) };
}

export function createApprovals(options: ApprovalsOptions): ApprovalsModel {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const listeners = new Set<(state: ApprovalsState) => void>();
  const controllers = new Set<AbortController>();
  const inFlight = new Map<string, AbortController>();
  let state: ApprovalsState = { status: "idle", items: [], pendingCount: 0, online: true, revision: 0 };
  let loadCalls = 0;
  let approvalRevision = 0;
  let questionRevision = 0;
  let mutationRevision = 0;
  const resolutionRevisions = new Map<string, number>();
  let disposed = false;

  const publish = (next: ApprovalsState): void => {
    state = next;
    for (const listener of [...listeners]) listener(state);
  };

  const request = <T,>(path: string, signal: AbortSignal, body?: unknown) =>
    apiFetch<T>(options.origin, path, {
      ...(body !== undefined
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
      session: options.session,
      token: options.token,
      fetchImpl: options.fetchImpl,
      timeoutMs,
      signal,
    });

  const patchEntry = (key: string, patch: EntryPatch): void => {
    let changed = false;
    const items = state.items.map((item) => {
      if (item.key !== key) return item;
      changed = true;
      const common = {
        phase: patch.phase ?? item.phase,
        pending: patch.pending ?? item.pending,
        failure: "failure" in patch ? patch.failure : item.failure,
        resolution: "resolution" in patch ? patch.resolution : item.resolution,
      };
      return item.kind === "approval"
        ? { ...item, ...common, approval: patch.approval ?? item.approval }
        : { ...item, ...common, question: patch.question ?? item.question };
    });
    if (changed) publish({ ...state, items, pendingCount: countPending(items) });
  };

  const mergeKind = <R, T extends PendingEntry>(
    prefix: "approval:" | "question:",
    kept: T[],
    res: TransportResult<R[]>,
    toEntry: (raw: R) => T,
    startedAt: number,
  ): T[] => {
    if (!res.ok || !Array.isArray(res.data)) return kept;
    for (const [key, controller] of [...inFlight]) {
      if (!key.startsWith(prefix)) continue;
      inFlight.delete(key);
      controller.abort();
    }
    const carried = new Map<string, T>();
    for (const item of kept) {
      const rev = resolutionRevisions.get(item.key);
      if (rev !== undefined && rev > startedAt) carried.set(item.key, item);
    }
    for (const [key, rev] of [...resolutionRevisions]) {
      if (rev <= startedAt && key.startsWith(prefix)) resolutionRevisions.delete(key);
    }
    return res.data.map(toEntry).map((item) => carried.get(item.key) ?? item);
  };

  async function load(): Promise<ApprovalsState> {
    if (disposed) return state;
    const call = ++loadCalls;
    const startedAt = mutationRevision;
    const controller = new AbortController();
    controllers.add(controller);
    publish({ ...state, status: "loading", error: undefined });

    const [approvals, questions] = await Promise.all([
      request<Approval[]>(pendingApprovalsPath, controller.signal),
      request<UserQuestion[]>(pendingQuestionsPath, controller.signal),
    ]);
    controllers.delete(controller);
    if (disposed || call !== loadCalls) return state;

    const approvalItems = mergeKind(
      "approval:",
      state.items.filter((item): item is ApprovalEntry => item.kind === "approval"),
      approvals,
      fromApproval,
      startedAt,
    );
    const questionItems = mergeKind(
      "question:",
      state.items.filter((item): item is QuestionEntry => item.kind === "question"),
      questions,
      fromQuestion,
      startedAt,
    );

    const items: PendingEntry[] = [
      ...approvalItems.sort((a, b) => b.createdAt - a.createdAt),
      ...questionItems.sort((a, b) => a.createdAt - b.createdAt),
    ];
    const error = !approvals.ok ? failureOf(approvals) : !questions.ok ? failureOf(questions) : undefined;
    const status: ApprovalsStatus = approvals.ok || questions.ok || items.length > 0 ? "ready" : "error";
    if (approvals.ok) approvalRevision += 1;
    if (questions.ok) questionRevision += 1;

    publish({
      status,
      items,
      pendingCount: countPending(items),
      online: state.online,
      error,
      revision: approvals.ok || questions.ok ? state.revision + 1 : state.revision,
    });
    return state;
  }

  async function submitEntry<T>(
    key: string,
    kind: "approval" | "question",
    path: string,
    body: unknown,
    buildPatch: (current: PendingEntry, data: T | undefined) => EntryPatch | null,
  ): Promise<SubmitResult> {
    if (disposed) return { ok: false, reason: "stale" };
    const existing = state.items.find((item) => item.key === key);
    if (!existing) return { ok: false, reason: "missing" };
    if (existing.phase === "resolved") return { ok: false, reason: "resolved" };
    if (existing.phase === "submitting" || inFlight.has(key)) return { ok: false, reason: "busy" };
    if (!state.online) return { ok: false, reason: "offline" };

    const revFor = () => (kind === "approval" ? approvalRevision : questionRevision);
    const revision = revFor();
    const controller = new AbortController();
    controllers.add(controller);
    inFlight.set(key, controller);
    patchEntry(key, { phase: "submitting", failure: undefined, resolution: undefined });

    const outcome = await request<T>(path, controller.signal, body);
    controllers.delete(controller);
    if (inFlight.get(key) === controller) inFlight.delete(key);

    if (disposed || revFor() !== revision) return { ok: false, reason: "stale" };
    if (!outcome.ok) {
      patchEntry(key, { phase: "idle", failure: failureOf(outcome) });
      return { ok: false, reason: outcome.reason, status: outcome.status };
    }
    const current = state.items.find((item) => item.key === key);
    const patch = current ? buildPatch(current, outcome.data) : null;
    if (!patch) return { ok: false, reason: "stale" };

    mutationRevision += 1;
    resolutionRevisions.set(key, mutationRevision);
    patchEntry(key, { phase: "resolved", pending: false, failure: undefined, ...patch });
    const entry = state.items.find((item) => item.key === key);
    return entry ? { ok: true, entry } : { ok: false, reason: "stale" };
  }

  const decide = (id: string, decision: "approved" | "denied") =>
    submitEntry<Approval>(
      `approval:${id}`,
      "approval",
      approvalDecisionPath(id),
      { decision } satisfies ApprovalDecisionRequest,
      (current, data) => {
        if (current.kind !== "approval") return null;
        const decided = data ?? current.approval;
        return { approval: decided, resolution: { kind: "approval", decision: decided.decision } };
      },
    );

  const answer = (id: string, text: string) =>
    submitEntry<UserQuestion>(
      `question:${id}`,
      "question",
      answerQuestionPath(id),
      { selected: [], other_text: text } satisfies UserQuestionResponse,
      (current, data) =>
        current.kind === "question"
          ? { question: data ?? current.question, resolution: { kind: "question", text } }
          : null,
    );

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    approve: (id) => decide(id, "approved"),
    deny: (id) => decide(id, "denied"),
    answer,
    setOnline(online) {
      if (!disposed && state.online !== online) publish({ ...state, online });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      inFlight.clear();
      resolutionRevisions.clear();
      listeners.clear();
    },
  };
}

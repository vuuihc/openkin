import type { Session } from "../auth/tokenStore";
import type { Approval, Task, TaskEvent } from "../../../ui/src/api/contract";
import {
  buildChatItems,
  groupIntoTurns,
  mergeProcessRuns,
  normalizeModel,
  type Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import { hasSequenceGap, highestContiguousSeq, mergeEventsBySeq } from "../../../ui/src/lib/eventStream";
import { decidedApprovalsFromEvents } from "../../../ui/src/lib/needsYou";
import { pendingSend, settlePendingSends, type PendingSend } from "../../../ui/src/lib/pendingSend";
import { apiFetch, isDisconnected, phoneIsOffline, type NetworkProbe, type TransportReason } from "../api/transport";
import { createQueueMemory, type QueueMemory } from "./queueMemory";
import {
  createFetchStreamSource,
  defaultSchedule,
  startTaskStream,
  type Scheduler,
  type StreamSource,
  type StreamStatus,
  type TaskStream,
} from "./stream";

export type ThreadStatus = "loading" | "ready" | "error";
const STREAM_POLL_INTERVAL_MS = 3_000;
export type ThreadBanner = "offline" | "unreachable" | "resuming" | null;
type GapFillOutcome = "ok" | "offline" | "unreachable" | "failed" | "stale";

const bannerForReason = (reason: TransportReason | null): ThreadBanner =>
  reason === "offline" || reason === "unreachable" ? reason : null;

function bannerAfterResume(outcome: GapFillOutcome, current: ThreadBanner): ThreadBanner | undefined {
  if (outcome === "stale") return undefined;
  if (outcome === "offline" || outcome === "unreachable") {
    return current === "resuming" && outcome !== "offline" ? undefined : outcome;
  }
  return current === "resuming" ? null : undefined;
}

export type QueuedSend = { id: string; text: string };

export type ThreadState = {
  taskId: string;
  title: string;
  status: ThreadStatus;
  turns: Turn[];
  running: boolean;
  sendQueue: QueuedSend[];
  banner: ThreadBanner;
  reason: TransportReason | null;
  tokensUsed?: number | null;
  decidedApprovals?: Approval[];
};

export const taskEventsPath = (taskId: string, sinceSeq = 0): string =>
  `/api/tasks/${encodeURIComponent(taskId)}/events${sinceSeq > 0 ? `?since_seq=${sinceSeq}` : ""}`;
export const taskPath = (taskId: string): string => `/api/tasks/${encodeURIComponent(taskId)}`;
export const cancelTaskPath = (taskId: string): string => `/api/tasks/${encodeURIComponent(taskId)}/cancel`;
export const promptPath = (taskId: string): string => `/api/tasks/${encodeURIComponent(taskId)}/prompt`;
export const isTerminalStatus = (status: string): boolean =>
  status === "succeeded" || status === "failed" || status === "canceled";

export function projectThread(
  events: readonly TaskEvent[],
  task: Pick<Task, "agent" | "model" | "status"> | null,
  previous: readonly Turn[] = [],
  pending: readonly PendingSend[] = [],
): Turn[] {
  const hostSpeaker = task?.agent || "kin";
  const hostModel = normalizeModel(task?.model);
  const finalized = task ? isTerminalStatus(task.status) : false;
  const items = mergeProcessRuns(
    buildChatItems([...events], hostSpeaker, hostModel, finalized, task?.status ?? null),
    !finalized,
  );
  const reused = groupIntoTurns(items, hostSpeaker, hostModel).map((turn, index) => {
    const before = previous[index];
    return before && JSON.stringify(before) === JSON.stringify(turn) ? before : turn;
  });
  if (pending.length === 0) return reused;
  return [
    ...reused,
    ...pending.map(
      (send): Turn => ({
        kind: "user",
        item: { kind: "message", key: send.id, speaker: "user", text: send.text, images: send.images, partial: false },
      }),
    ),
  ];
}

export type LoadThreadOptions = {
  session?: Session | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  networkProbe?: NetworkProbe;
};

export type ThreadSnapshot = ThreadState & { task: Task | null; events: TaskEvent[] };

const emptyState = (taskId: string): ThreadState => ({
  taskId,
  title: "",
  status: "loading",
  turns: [],
  running: false,
  sendQueue: [],
  banner: null,
  reason: null,
  tokensUsed: null,
});

export async function loadThread(
  origin: string,
  token: string | undefined,
  taskId: string,
  options: LoadThreadOptions = {},
): Promise<ThreadSnapshot> {
  const req = {
    session: options.session,
    token,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    networkProbe: options.networkProbe,
  };
  const [taskResult, eventsResult] = await Promise.all([
    apiFetch<Task>(origin, taskPath(taskId), req),
    apiFetch<TaskEvent[]>(origin, taskEventsPath(taskId), req),
  ]);
  if (!taskResult.ok || !eventsResult.ok) {
    const reason = !taskResult.ok ? taskResult.reason : !eventsResult.ok ? eventsResult.reason : null;
    return { ...emptyState(taskId), status: "error", banner: bannerForReason(reason), reason, task: null, events: [] };
  }
  const task = taskResult.data;
  const events = eventsResult.data;
  return {
    taskId,
    title: task.title ?? "",
    status: "ready",
    turns: projectThread(events, task),
    running: !isTerminalStatus(task.status),
    sendQueue: [],
    banner: null,
    reason: null,
    tokensUsed: task.tokens_in + task.tokens_out,
    task,
    events,
  };
}

export type SendOutcome = { ok: true; queued: boolean } | { ok: false; reason: TransportReason | "empty" | "stale" };
export type StopOutcome = { ok: true } | { ok: false; reason: TransportReason | "not_running" | "stale" };

export type ThreadOptions = {
  origin: string;
  session?: Session | null;
  token?: string;
  taskId: string;
  fetchImpl?: typeof fetch;
  source?: StreamSource;
  schedule?: Scheduler;
  pollSchedule?: Scheduler;
  pollIntervalMs?: number;
  backoff?: { baseMs?: number; maxMs?: number; maxAttempts?: number };
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  timeoutMs?: number;
  networkProbe?: NetworkProbe;
  newId?: () => string;
  queueMemory?: QueueMemory;
  onState?: (state: ThreadState) => void;
};

export type Thread = {
  getState(): ThreadState;
  subscribe(listener: (state: ThreadState) => void): () => void;
  start(): Promise<ThreadState>;
  load(): Promise<ThreadState>;
  resume(): Promise<ThreadState>;
  send(text: string): Promise<SendOutcome>;
  cancelQueued(id: string): void;
  stop(): Promise<StopOutcome>;
  close(): void;
};

let nextFallbackId = 0;

export function createThread(options: ThreadOptions): Thread {
  const { origin, session, token, taskId, fetchImpl, schedule, timeoutMs } = options;
  const newId = options.newId ?? (() => `send-${++nextFallbackId}`);
  const queueMemory = options.queueMemory ?? createQueueMemory();

  let state: ThreadState = { ...emptyState(taskId), sendQueue: queueMemory.read(taskId) };
  let events: TaskEvent[] = [];
  let task: Task | null = null;
  let epoch = -1;
  let generation = 0;
  let closed = false;
  let stream: TaskStream | null = null;
  let flushing = false;
  let inFlightId: string | null = null;
  let recovering: Promise<GapFillOutcome> | null = null;
  let polling = false;
  let cancelPoll: (() => void) | null = null;
  let pollReading = false;
  let pollNow: (() => void) | null = null;
  let inFlightResume = false;
  let pending: readonly PendingSend[] = [];
  const listeners = new Set<(state: ThreadState) => void>();

  const publish = (patch: Partial<ThreadState>): void => {
    state = { ...state, ...patch };
    if (patch.sendQueue !== undefined) queueMemory.write(taskId, patch.sendQueue);
    listeners.forEach((listener) => listener(state));
    options.onState?.(state);
  };

  const settlePending = (): void => {
    pending = settlePendingSends(pending, events);
  };
  const decidedNow = (): Approval[] => decidedApprovalsFromEvents(events);
  const adoptEpoch = (next: number): void => {
    if (next === epoch) return;
    const replaced = epoch !== -1;
    epoch = next;
    if (replaced) pending = [];
  };
  const project = (previous: readonly Turn[], current: Task | null = task): Turn[] =>
    projectThread(events, current, previous, pending);
  const request = { session, token, fetchImpl, timeoutMs, networkProbe: options.networkProbe };

  const applyResultStatus = (ended: TaskEvent | undefined): void => {
    if (ended && ended.type === "result" && task) {
      task = { ...task, status: ended.payload.is_error === true ? "failed" : "succeeded" };
    }
  };
  const clearBannerAndFlush = (): void => {
    publish({ banner: null });
    if (!state.running && state.sendQueue.length > 0) void flushQueue();
  };

  const read = async (): Promise<ThreadState> => {
    const myGeneration = ++generation;
    publish({ status: "loading", reason: null });
    const snapshot = await loadThread(origin, token, taskId, request);
    if (myGeneration !== generation) return state;
    if (snapshot.status === "error") {
      publish({ status: "error", banner: snapshot.banner, reason: snapshot.reason, turns: state.turns });
      return state;
    }
    task = snapshot.task;
    events = snapshot.events;
    adoptEpoch(task?.event_epoch ?? 0);
    settlePending();
    publish({
      status: "ready",
      title: task?.title ?? "",
      turns: project(state.turns, task),
      running: task ? !isTerminalStatus(task.status) : false,
      banner: null,
      reason: null,
      decidedApprovals: decidedNow(),
      tokensUsed: (task?.tokens_in ?? 0) + (task?.tokens_out ?? 0),
    });
    return state;
  };

  const gapFailure = (reason: TransportReason): GapFillOutcome => {
    if (isDisconnected(reason) && (state.banner !== "resuming" || reason === "offline")) {
      publish({ banner: bannerForReason(reason) });
    }
    return reason === "offline" ? "offline" : reason === "unreachable" ? "unreachable" : "failed";
  };

  const applyGapFill = async (afterSeq: number, myGeneration: number): Promise<GapFillOutcome> => {
    const result = await apiFetch<TaskEvent[]>(origin, taskEventsPath(taskId, afterSeq), request);
    if (myGeneration !== generation) return "stale";
    if (!result.ok) return gapFailure(result.reason);
    let data = result.data;
    const topEpoch = data.reduce((top, e) => Math.max(top, e.event_epoch), epoch);
    if (topEpoch > epoch) {
      adoptEpoch(topEpoch);
      events = [];
      const reread = await apiFetch<TaskEvent[]>(origin, taskEventsPath(taskId, 0), request);
      if (myGeneration !== generation) return "stale";
      if (!reread.ok) return gapFailure(reread.reason);
      data = reread.data;
    }
    const incoming = data.filter((e) => e.event_epoch === epoch);
    if (incoming.length === 0) return "ok";
    const merged = mergeEventsBySeq(events, incoming);
    if (merged.length === events.length) return "ok";
    events = merged;
    settlePending();
    const ended = incoming.reduce<TaskEvent | undefined>((found, e) => (e.type === "result" ? e : found), undefined);
    applyResultStatus(ended);
    publish({ turns: project(state.turns), ...(ended ? { running: false } : {}), decidedApprovals: decidedNow() });
    if (ended) void flushQueue();
    return "ok";
  };

  const recoverGap = (afterSeq: number): Promise<GapFillOutcome> => {
    if (recovering) return recovering;
    const pendingRecover = applyGapFill(afterSeq, generation).finally(() => {
      if (recovering === pendingRecover) recovering = null;
    });
    recovering = pendingRecover;
    return pendingRecover;
  };

  const stopPolling = (): void => {
    polling = false;
    pollNow = null;
    cancelPoll?.();
    cancelPoll = null;
  };

  const startPolling = (): void => {
    if (closed || polling) return;
    polling = true;
    const pollSchedule = options.pollSchedule ?? defaultSchedule;
    const pollIntervalMs = options.pollIntervalMs ?? STREAM_POLL_INTERVAL_MS;
    const tick = async (): Promise<void> => {
      cancelPoll = null;
      if (closed || !polling) return;
      const myGeneration = generation;
      pollReading = true;
      let outcome: GapFillOutcome;
      try {
        outcome = await recoverGap(highestContiguousSeq(events));
      } finally {
        pollReading = false;
      }
      if (closed || !polling || myGeneration !== generation) return;
      if (outcome === "ok" && (state.banner === "offline" || state.banner === "unreachable")) {
        clearBannerAndFlush();
      }
      cancelPoll = pollSchedule(() => void tick(), pollIntervalMs);
    };
    pollNow = (): void => {
      if (closed || !polling || pollReading) return;
      cancelPoll?.();
      cancelPoll = null;
      void tick();
    };
    void tick();
  };

  const applyEvent = (event: TaskEvent): void => {
    if (event.task_id !== taskId || event.event_epoch < epoch) return;
    const replacedTimeline = event.event_epoch > epoch;
    if (replacedTimeline) {
      adoptEpoch(event.event_epoch);
      events = [];
      recovering = null;
    }
    const cursor = highestContiguousSeq(events);
    const merged = mergeEventsBySeq(events, [event]);
    if (merged.length === events.length) return;
    events = merged;
    settlePending();
    const roundEnded = event.type === "result" || event.type === "error";
    applyResultStatus(event);
    const decidedChanged = replacedTimeline || event.type === "approval_decided";
    publish({
      turns: project(state.turns),
      ...(roundEnded ? { running: false } : {}),
      ...(decidedChanged ? { decidedApprovals: decidedNow() } : {}),
      banner: null,
    });
    if (hasSequenceGap(cursor, event.seq)) void recoverGap(cursor);
    if (roundEnded) void flushQueue();
  };

  let streamStatusEpoch = 0;
  const onStreamStatus = (status: StreamStatus): void => {
    const myEpoch = ++streamStatusEpoch;
    if (status === "offline") {
      if (state.banner === null) {
        void phoneIsOffline(options.networkProbe).then((offline) => {
          if (!closed && myEpoch === streamStatusEpoch) publish({ banner: offline ? "offline" : "unreachable" });
        });
      } else {
        publish({ banner: state.banner === "offline" ? "offline" : "unreachable" });
      }
    }
    if (status === "connected" && state.banner !== null) clearBannerAndFlush();
  };

  const startStream = (afterSeq = highestContiguousSeq(events)): void => {
    if (stream) return;
    stopPolling();
    stream = startTaskStream({
      origin,
      session,
      token,
      taskId,
      source:
        options.source ??
        createFetchStreamSource({ fetchImpl, firstByteTimeoutMs: options.firstByteTimeoutMs, idleTimeoutMs: options.idleTimeoutMs }),
      afterSeq,
      onEvent: applyEvent,
      onTask: (next) => publish({ tokensUsed: next.tokens_in + next.tokens_out }),
      onStatus: onStreamStatus,
      onReconnect: (seq, failedAttempts) => {
        if (failedAttempts > 0 && state.banner !== "offline" && state.banner !== "unreachable") {
          publish({ banner: "resuming" });
        }
        void recoverGap(seq);
      },
      onUnavailable: () => {
        if (state.banner === "resuming") clearBannerAndFlush();
        startPolling();
      },
      schedule,
      backoff: options.backoff,
    });
  };

  const postPrompt = (text: string) =>
    apiFetch<Task>(origin, promptPath(taskId), {
      ...request,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: text }),
    });

  const flushQueue = async (): Promise<void> => {
    if (flushing) return;
    flushing = true;
    try {
      while (state.sendQueue.length > 0 && state.banner === null) {
        const item = state.sendQueue[0];
        if (!item) return;
        const myGeneration = generation;
        const local = pendingSend(item.text, events);
        inFlightId = item.id;
        const result = await postPrompt(item.text);
        inFlightId = null;
        if (myGeneration !== generation) return;
        if (!result.ok) {
          if (isDisconnected(result.reason)) publish({ banner: bannerForReason(result.reason) });
          return;
        }
        task = result.data;
        const running = !isTerminalStatus(result.data.status);
        pending = settlePendingSends([...pending, local], events);
        publish({
          sendQueue: state.sendQueue.filter((q) => q.id !== item.id),
          running,
          turns: project(state.turns),
        });
        if (running) return;
      }
    } finally {
      flushing = false;
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load: read,
    async start() {
      const next = await read();
      if (next.status === "ready") {
        stream?.stop();
        stream = null;
        startStream();
        if (!state.running && state.sendQueue.length > 0) void flushQueue();
      }
      return state;
    },
    async resume() {
      if (closed || state.status !== "ready" || inFlightResume || state.banner === "resuming") return state;
      const failedBanner = state.banner === "offline" || state.banner === "unreachable";
      if (!failedBanner && (stream || polling)) return state;
      if (polling) {
        pollNow?.();
        return state;
      }
      const resumeAfter = highestContiguousSeq(events);
      inFlightResume = true;
      publish({ banner: "resuming" });
      stream?.stop();
      stream = null;
      startStream(resumeAfter);
      let outcome: GapFillOutcome = "failed";
      try {
        outcome = await applyGapFill(resumeAfter, generation);
      } catch {
      } finally {
        inFlightResume = false;
      }
      const nextBanner = bannerAfterResume(outcome, state.banner);
      if (nextBanner !== undefined) publish({ banner: nextBanner });
      return state;
    },
    async send(text) {
      const trimmed = text.trim();
      if (!trimmed) return { ok: false, reason: "empty" };
      if (state.banner !== null) return { ok: false, reason: state.banner === "unreachable" ? "unreachable" : "offline" };
      if (state.running || flushing || state.sendQueue.length > 0) {
        publish({ sendQueue: [...state.sendQueue, { id: newId(), text: trimmed }] });
        return { ok: true, queued: true };
      }
      const myGeneration = generation;
      const local = pendingSend(trimmed, events);
      pending = [...pending, local];
      publish({ turns: project(state.turns) });
      const result = await postPrompt(trimmed);
      if (myGeneration !== generation) return { ok: false, reason: "stale" };
      if (!result.ok) {
        pending = pending.filter((item) => item.id !== local.id);
        publish({
          turns: project(state.turns),
          banner: isDisconnected(result.reason) ? bannerForReason(result.reason) : state.banner,
          reason: result.reason,
        });
        return { ok: false, reason: result.reason };
      }
      task = result.data;
      publish({ running: !isTerminalStatus(result.data.status), reason: null, banner: null });
      return { ok: true, queued: false };
    },
    cancelQueued(id) {
      publish({ sendQueue: state.sendQueue.filter((item) => item.id !== id) });
    },
    async stop() {
      if (!state.running) return { ok: false, reason: "not_running" };
      const myGeneration = generation;
      const result = await apiFetch<Task>(origin, cancelTaskPath(taskId), { ...request, method: "POST" });
      if (!result.ok) {
        if (myGeneration !== generation) return { ok: false, reason: "stale" };
        publish({
          banner: isDisconnected(result.reason) ? bannerForReason(result.reason) : state.banner,
          reason: result.reason,
        });
        return { ok: false, reason: result.reason };
      }
      state = { ...state, sendQueue: [] };
      queueMemory.write(taskId, []);
      if (myGeneration !== generation) return { ok: false, reason: "stale" };
      task = result.data;
      settlePending();
      publish({ running: false, sendQueue: [], turns: project(state.turns, result.data), banner: null, reason: null });
      return { ok: true };
    },
    close() {
      closed = true;
      generation += 1;
      if (pending.length > 0) {
        pending = [];
        state = { ...state, turns: projectThread(events, task, state.turns) };
      }
      if (inFlightId !== null) {
        const next = state.sendQueue.filter((item) => item.id !== inFlightId);
        state = { ...state, sendQueue: next };
        queueMemory.write(taskId, next);
        inFlightId = null;
      }
      stream?.stop();
      stream = null;
      stopPolling();
      listeners.clear();
    },
  };
}

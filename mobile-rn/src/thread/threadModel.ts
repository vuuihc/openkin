/**
 * KIN-MOBILE-001 R4a — the headless conversation read model.
 *
 * The signed R4 row says the phone reads with the *same* projection the web
 * console uses. So nothing here re-derives the transcript: it loads the task
 * and its events through the RN transport, then calls `buildChatItems` ->
 * `mergeProcessRuns` -> `groupIntoTurns` in place from
 * `ui/src/components/chat/transcriptProjection.ts`.
 *
 * The screen layer (R4b) is pure presentation over `ThreadState`; this module
 * also owns the stream append, the send queue and the stop row, plus the
 * generation rule that keeps a late answer from repainting a newer one.
 */

import type { Session } from "../auth/tokenStore";
import type { Approval, Task, TaskEvent } from "../../../ui/src/api/contract";
import {
  buildChatItems,
  groupIntoTurns,
  mergeProcessRuns,
  normalizeModel,
  type Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import {
  hasSequenceGap,
  highestContiguousSeq,
  mergeEventsBySeq,
} from "../../../ui/src/lib/eventStream";
import { decidedApprovalsFromEvents } from "../../../ui/src/lib/needsYou";
import {
  pendingSend,
  settlePendingSends,
  type PendingSend,
} from "../../../ui/src/lib/pendingSend";
import {
  apiFetch,
  isDisconnected,
  phoneIsOffline,
  type NetworkProbe,
  type TransportReason,
} from "../api/transport";
import { createQueueMemory, type QueueMemory } from "./queueMemory";
import {
  followUpBody,
  promptRunConfig,
  taskRunSettings,
  type RunConfigFields,
  type RunSettings,
  type TaskRunSettings,
} from "./runSettings";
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

/**
 * How often the durable-log fallback reads when SSE is accepted but cannot
 * deliver bytes. The log read is the whole transcript repair, so it is also
 * the fallback's liveness; three seconds keeps a live round readable without
 * hammering the node.
 */
const STREAM_POLL_INTERVAL_MS = 3_000;

/**
 * The network sentence above the transcript: `offline` when the phone itself
 * has no network, `unreachable` when the node does not answer, `resuming`
 * while one resume's stream and catch-up are still in flight. It outlives the
 * resume call until the stream's own give-up or its first byte takes it down
 * (KIN-MOBILE-001 §8 慢).
 */
export type ThreadBanner = "offline" | "unreachable" | "resuming" | null;

/** What one durable catch-up did; `resume()` settles its pending band on it. */
type GapFillOutcome = "ok" | "offline" | "unreachable" | "failed" | "stale";

/**
 * The banner a transport reason names. HTTP answers and network failures both
 * arrive as a reason, so this is the one place the two causes become the two
 * sentences the screen draws (R-rn-offline-cause).
 */
function bannerForReason(reason: TransportReason | null): ThreadBanner {
  if (reason === "offline") return "offline";
  if (reason === "unreachable") return "unreachable";
  return null;
}

/**
 * Whether a catch-up failure may replace the pending 「正在重连…」 band. A
 * failed read is the same outage the retry series is still naming, not a
 * newer fact, so the band stays the one cue until the stream itself gives up
 * (which does not pass through here). Only a precise 设备离线 — the phone
 * saying it has no network — outranks the pending sentence
 * (KIN-MOBILE-001 §8 慢).
 */
function outranksResuming(reason: TransportReason): boolean {
  return reason === "offline";
}

/**
 * The node's own refusal sentence from a failed prompt POST's body, when it
 * wrote one. The transport never interprets the body; the conversation draws
 * the node's reason verbatim so a refused agent/permission pair is not
 * reported as a generic connection failure.
 */
function refusalMessage(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const error = (data as { error?: unknown }).error;
  return typeof error === "string" && error.trim() !== "" ? error : undefined;
}

/**
 * The banner a resume ends on, or `undefined` when it must leave the state
 * alone. A success with nothing to merge publishes no update of its own, so
 * the resume — not the catch-up — is what takes 「正在重连…」 down. A refusal
 * that is not a lost network ends the pending line without claiming to be
 * offline; an unreachable answer is the same outage the band already names
 * and leaves it up, while 设备离线 is precise enough to win (see
 * `outranksResuming`). A stale answer belongs to a flow that is no longer
 * current (AGENTS.md §11).
 */
function bannerAfterResume(
  outcome: GapFillOutcome,
  current: ThreadBanner,
): ThreadBanner | undefined {
  if (outcome === "stale") return undefined;
  if (outcome === "offline" || outcome === "unreachable") {
    if (current === "resuming" && !outranksResuming(outcome)) return undefined;
    return outcome;
  }
  return current === "resuming" ? null : undefined;
}

export type QueuedSend = {
  id: string;
  text: string;
  /** KIN-CONTINUE-001 §5 — the pick made when this send was queued. */
  runConfig?: RunSettings | null;
};

export type ThreadState = {
  taskId: string;
  /**
   * The task's name as the list knows it; `""` when the node reports none.
   * The header draws it, falling back to the catalogue's `sessions.untitled`.
   */
  title: string;
  status: ThreadStatus;
  turns: Turn[];
  running: boolean;
  sendQueue: QueuedSend[];
  banner: ThreadBanner;
  /** Why the last load or send failed; null while healthy. */
  reason: TransportReason | null;
  /**
   * The round's cumulative token use — the task row's own
   * `tokens_in + tokens_out`, republished by the daemon after every usage
   * event. Never a client-side estimate. Absent/null until a task row has been
   * read; the running round's activity line draws only when it is known.
   */
  tokensUsed?: number | null;
  /** KIN-CONTINUE-001 §5 — the task row's current values; absent until read. */
  runSettings?: TaskRunSettings | null;
  /**
   * The approvals this conversation already decided, joined from its own
   * events by the shared helper the web console uses (KIN-MOBILE-001 §6
   * 离开再回来: the handled state is re-read from the server, never remembered
   * locally). Absent means "no timeline read yet"; `[]` means read and none.
   */
  decidedApprovals?: Approval[];
};

/** The web client's `/api/tasks/:id/events` path and query, in one place. */
export function taskEventsPath(taskId: string, sinceSeq = 0): string {
  const query = sinceSeq > 0 ? `?since_seq=${sinceSeq}` : "";
  return `/api/tasks/${encodeURIComponent(taskId)}/events${query}`;
}

export function taskPath(taskId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}`;
}

export function cancelTaskPath(taskId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/cancel`;
}

export function promptPath(taskId: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/prompt`;
}

/** The web console's terminal set (`isTerminal` in `ui/src/api/client.ts`). */
export function isTerminalStatus(status: string): boolean {
  return status === "succeeded" || status === "failed" || status === "canceled";
}

/**
 * Turn an event list into turns exactly as the web transcript does. `previous`
 * lets a later read reuse the turn objects whose projected content did not
 * change, so an earlier turn is not redrawn (and a memoized row can skip).
 *
 * `pending` are the sends the composer already handed over whose own user
 * event the daemon has not echoed yet (`ui/src/lib/pendingSend.ts`). They are
 * appended after the projection, exactly where the web console draws them
 * (`ChatStream.tsx`): they have no event, so they start no round and carry no
 * seq, but they do have a place — after everything the transcript knows.
 */
export function projectThread(
  events: readonly TaskEvent[],
  task: Pick<Task, "agent" | "model" | "status"> | null,
  previous: readonly Turn[] = [],
  pending: readonly PendingSend[] = [],
): Turn[] {
  const hostSpeaker = task?.agent || "kin";
  const hostModel = normalizeModel(task?.model);
  const finalized = task ? isTerminalStatus(task.status) : false;
  // While the turn runs, the projection keeps its notes as body text and its
  // tools in a card; a settled turn folds into one row. This is the same
  // `mergeProcessRuns(..., !finalized)` pair the web transcript builds
  // (`ui/src/components/chat/ChatStream.tsx`), so the phone cannot disagree
  // about where a process card begins or ends.
  const items = mergeProcessRuns(
    buildChatItems([...events], hostSpeaker, hostModel, finalized, task?.status ?? null),
    !finalized,
  );
  const next = groupIntoTurns(items, hostSpeaker, hostModel);
  const reused = next.map((turn, index) => {
    const before = previous[index];
    return before && turnSignature(before) === turnSignature(turn) ? before : turn;
  });
  if (pending.length === 0) return reused;
  // After the `previous`-reuse map, never inside it: a local copy has no
  // projected counterpart to compare against, and inserting it earlier would
  // shift every following turn's index onto the wrong previous object.
  return [
    ...reused,
    ...pending.map(
      (send): Turn => ({
        kind: "user",
        item: {
          kind: "message",
          key: send.id,
          speaker: "user",
          text: send.text,
          images: send.images,
          partial: false,
        },
      }),
    ),
  ];
}

function turnSignature(turn: Turn): string {
  return JSON.stringify(turn);
}

export type LoadThreadOptions = {
  session?: Session | null;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Tests inject the phone's connectivity; production uses expo-network. */
  networkProbe?: NetworkProbe;
};

/** The view state plus the snapshot it was projected from. */
export type ThreadSnapshot = ThreadState & {
  task: Task | null;
  events: TaskEvent[];
};

function emptyState(taskId: string): ThreadState {
  return {
    taskId,
    title: "",
    status: "loading",
    turns: [],
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
    tokensUsed: null,
  };
}

/**
 * One read of a conversation. Both requests are bounded by the transport's
 * timeout. A failure is one whole-screen error, never a half transcript.
 */
export async function loadThread(
  origin: string,
  token: string | undefined,
  taskId: string,
  options: LoadThreadOptions = {},
): Promise<ThreadSnapshot> {
  const request = {
    session: options.session,
    token,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    networkProbe: options.networkProbe,
  };
  // The events are the transcript; the task row rides along because its status
  // is the durable running/stopped fact the projection needs (a canceled task
  // is what puts the stop row back after a reload), and it names the host
  // speaker/model the shared projection groups by.
  const [taskResult, eventsResult] = await Promise.all([
    apiFetch<Task>(origin, taskPath(taskId), request),
    apiFetch<TaskEvent[]>(origin, taskEventsPath(taskId), request),
  ]);

  if (!taskResult.ok || !eventsResult.ok) {
    const reason = !taskResult.ok ? taskResult.reason : !eventsResult.ok ? eventsResult.reason : null;
    return {
      ...emptyState(taskId),
      status: "error",
      banner: bannerForReason(reason),
      reason,
      task: null,
      events: [],
    };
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

export type SendOutcome =
  | { ok: true; queued: boolean }
  | {
      ok: false;
      reason: TransportReason | "empty" | "stale";
      /**
       * The HTTP status when the node answered; `null` when the request never
       * reached it (an offline phone or an unreachable node). A pick is only
       * reverted when the node itself refused it, so the composer reads this
       * beside `message`.
       */
      status: number | null;
      /**
       * The node's own refusal sentence when its body carried one (a refused
       * agent/permission pair, for example). The composer draws it verbatim
       * instead of pretending the pick applied.
       */
      message?: string;
    };

export type StopOutcome =
  | { ok: true }
  | { ok: false; reason: TransportReason | "not_running" | "stale" };

export type ThreadOptions = {
  origin: string;
  /** The stored session; a Hub session sends its cookie instead of a token. */
  session?: Session | null;
  token?: string;
  taskId: string;
  fetchImpl?: typeof fetch;
  /** Tests inject a chunk source; production builds the fetch reader. */
  source?: StreamSource;
  schedule?: Scheduler;
  /** Drives the durable-log poll when SSE is not viable; tests inject one. */
  pollSchedule?: Scheduler;
  pollIntervalMs?: number;
  backoff?: { baseMs?: number; maxMs?: number; maxAttempts?: number };
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
  timeoutMs?: number;
  /** Tests inject the phone's connectivity; production uses expo-network. */
  networkProbe?: NetworkProbe;
  newId?: () => string;
  /**
   * What the queue must not forget when the route unmounts (KIN-MOBILE-001
   * §5 离开再回来). Production injects the app's one shared memory; a model
   * built without one gets its own, so every existing test stays isolated.
   */
  queueMemory?: QueueMemory;
  onState?: (state: ThreadState) => void;
};

export type Thread = {
  getState(): ThreadState;
  subscribe(listener: (state: ThreadState) => void): () => void;
  /** Read the history and begin streaming. */
  start(): Promise<ThreadState>;
  /** Read the history only; `start()` also opens the stream. */
  load(): Promise<ThreadState>;
  /**
   * Rejoin a conversation whose live stream gave up, without the visible
   * re-read `start()` does: the new connection resumes from the last applied
   * seq and one bounded catch-up repairs what the dead stream missed. A no-op
   * while the stream is healthy, before the first read, or after `close()`.
   */
  resume(): Promise<ThreadState>;
  /** `baseline` is the task's effective values, so an unchanged pick sends nothing. */
  send(
    text: string,
    runSettings?: RunSettings | null,
    baseline?: TaskRunSettings | null,
  ): Promise<SendOutcome>;
  cancelQueued(id: string): void;
  stop(): Promise<StopOutcome>;
  close(): void;
};

let nextFallbackId = 0;

export function createThread(options: ThreadOptions): Thread {
  const { origin, session, token, taskId, fetchImpl, schedule, timeoutMs } =
    options;
  const newId = options.newId ?? (() => `send-${++nextFallbackId}`);
  const queueMemory = options.queueMemory ?? createQueueMemory();

  // The queue outlives this model (the route unmounts it on Back), so the
  // first state is seeded from the memory: the rows a previous visit left are
  // drawn again before the read answers, with their original ids.
  let state: ThreadState = { ...emptyState(taskId), sendQueue: queueMemory.read(taskId) };
  let events: TaskEvent[] = [];
  let task: Task | null = null;
  let epoch = -1;
  // Every async answer carries the generation of the flow that asked for it
  // (AGENTS.md §11). A closed screen or a newer load bumps this, and the late
  // answer is dropped instead of repainting the conversation.
  let generation = 0;
  let closed = false;
  let stream: TaskStream | null = null;
  let flushing = false;
  // The queued item whose prompt POST is in flight. The node may already have
  // accepted it, so leaving the screen must settle it rather than leave it in
  // the shared memory for the next visit to post again.
  let inFlightId: string | null = null;
  let recovering: Promise<GapFillOutcome> | null = null;
  // The durable-log fallback that takes over when SSE is not viable on this
  // network (accepted, then silent — a buffering proxy). One poll at a time,
  // stopped by `close()` or by a stream that opens again.
  let polling = false;
  let cancelPoll: (() => void) | null = null;
  // A fallback read is in flight. The banner's 重试 must not add a second
  // one: the read already running is that retry (KIN-MOBILE-001 §8 失败).
  let pollReading = false;
  // Runs the next fallback read now instead of on the armed tick. Set while
  // the fallback polls and cleared with it, so a resume for a failed poll
  // makes its 重试 a real read (KIN-MOBILE-001 §8 失败).
  let pollNow: (() => void) | null = null;
  // One resume at a time: a second press during the first flight must not open
  // a second stream or a second catch-up (KIN-MOBILE-001 §8 慢).
  let inFlightResume = false;
  const listeners = new Set<(state: ThreadState) => void>();

  const publish = (patch: Partial<ThreadState>): void => {
    state = { ...state, ...patch };
    // The queue's one write-through. Enqueue, withdraw, a flushed item, a
    // stop and the restored flush all land in a publish, so the memory and
    // the rows cannot disagree about what is still owed; writing at each call
    // site instead would leave one path silently out of the memory.
    if (patch.sendQueue !== undefined) queueMemory.write(taskId, patch.sendQueue);
    listeners.forEach((listener) => listener(state));
    options.onState?.(state);
  };

  // The local copy of every direct send (and flushed queue item) whose own
  // user event the transcript has not carried yet. The composer clears at tap
  // (KIN-MOBILE-001 §5 「立刻看到」), so until the daemon writes the message
  // back this is the only copy the screen can draw.
  let pending: readonly PendingSend[] = [];

  // Settle before projecting: an event list that now carries a send's own user
  // message takes that local copy over. The shared helper owns the rule — one
  // event settles one send, and only an event after the send began can.
  const settlePending = (): void => {
    pending = settlePendingSends(pending, events);
  };

  // The settled approvals the timeline already carries. Read from the events,
  // not from the pending list: that list drops a row once it is decided, and
  // the transcript line must still read its answer after a reload
  // (KIN-MOBILE-001 §6 离开再回来). Called only where the timeline changes —
  // decisions are rare, streamed message chunks are not.
  const decidedNow = (): Approval[] => decidedApprovalsFromEvents(events);

  // A retry can rewrite the tail at a new epoch, where earlier seqs no longer
  // mean what they did (the same reason `applyEvent` drops the old events). A
  // local copy's `startSeq` came from the old timeline, and its echo's new seq
  // can sit at or below that mark, so the copy could never settle there:
  // drop the copies along with the timeline they belonged to.
  const adoptEpoch = (next: number): void => {
    if (next === epoch) return;
    // Only a replaced timeline invalidates the copies. The first successful
    // read (−1 → 0) lands under what the screen already draws: a send made
    // while that read was in flight carries `startSeq 0`, so its echo can
    // settle it in the timeline the read delivers.
    const replaced = epoch !== -1;
    epoch = next;
    if (replaced) pending = [];
  };

  /** The turns to draw now: the durable projection plus the local copies. */
  const project = (previous: readonly Turn[], current: Task | null = task): Turn[] =>
    projectThread(events, current, previous, pending);

  const request = { session, token, fetchImpl, timeoutMs, networkProbe: options.networkProbe };

  // One read, generation-guarded, through the same `loadThread` the tests call
  // so the model and the pure read cannot disagree about the projection.
  const read = async (): Promise<ThreadState> => {
    const myGeneration = ++generation;
    publish({ status: "loading", reason: null });
    const snapshot = await loadThread(origin, token, taskId, {
      session,
      fetchImpl,
      timeoutMs,
      networkProbe: options.networkProbe,
    });
    if (myGeneration !== generation) return state;
    if (snapshot.status === "error") {
      // An offline read keeps whatever the screen already had.
      publish({
        status: "error",
        banner: snapshot.banner,
        reason: snapshot.reason,
        turns: state.turns,
      });
      return state;
    }
    const loadedTask = snapshot.task;
    task = loadedTask;
    events = snapshot.events;
    // The task row carries the current epoch (`event_epoch >= 0` in the
    // contract). Deriving it from the events alone left `-1` on an empty
    // history, so a gap-fill filtered out every real epoch-0 event.
    adoptEpoch(loadedTask?.event_epoch ?? 0);
    settlePending();
    publish({
      status: "ready",
      title: loadedTask?.title ?? "",
      turns: project(state.turns, loadedTask),
      running: loadedTask ? !isTerminalStatus(loadedTask.status) : false,
      banner: null,
      reason: null,
      decidedApprovals: decidedNow(),
      // The read's task row is the durable count; a failed read publishes no
      // count at all, so the last known number survives it.
      tokensUsed: (loadedTask?.tokens_in ?? 0) + (loadedTask?.tokens_out ?? 0),
      runSettings: taskRunSettings(loadedTask),
    });
    return state;
  };

  // The stream can skip a seq (a reconnect, a daemon that replays past the
  // cursor). The durable log is the repair: one REST catch-up at the contiguous
  // cursor, filtered to the epoch the stream is delivering.
  //
  // The outcome is returned because `resume()` owns the pending banner: a
  // successful catch-up with nothing to merge publishes no state of its own,
  // so a caller that only awaited this would leave 「正在重连…」 up forever.
  // One failure mapping for both reads of a catch-up: the first at the live
  // cursor, the second (after an epoch rewrite) from the tail's start. A lost
  // network names the banner — except that an unreachable answer must not
  // paint over the pending band the retry series still owns (see
  // `outranksResuming`); a rejection does not.
  const gapFailure = (reason: TransportReason): GapFillOutcome => {
    if (
      isDisconnected(reason) &&
      (state.banner !== "resuming" || outranksResuming(reason))
    ) {
      publish({ banner: bannerForReason(reason) });
    }
    return reason === "offline"
      ? "offline"
      : reason === "unreachable"
        ? "unreachable"
        : "failed";
  };

  const applyGapFill = async (
    afterSeq: number,
    myGeneration: number,
  ): Promise<GapFillOutcome> => {
    const result = await apiFetch<TaskEvent[]>(
      origin,
      taskEventsPath(taskId, afterSeq),
      request,
    );
    if (myGeneration !== generation) return "stale";
    if (!result.ok) return gapFailure(result.reason);
    let data = result.data;
    let topEpoch = epoch;
    for (const entry of data) {
      if (entry.event_epoch > topEpoch) topEpoch = entry.event_epoch;
    }
    if (topEpoch > epoch) {
      // The tail was rewritten while this read was in flight. Seqs from the
      // old epoch cannot be merged into the new one, and a cursor taken under
      // the old epoch does not address the new tail, so adopt the epoch and
      // read the rewritten tail from its start. This is the one rewrite the
      // fallback can recover without a live stream to announce it.
      adoptEpoch(topEpoch);
      events = [];
      const reread = await apiFetch<TaskEvent[]>(
        origin,
        taskEventsPath(taskId, 0),
        request,
      );
      if (myGeneration !== generation) return "stale";
      if (!reread.ok) return gapFailure(reread.reason);
      data = reread.data;
    }
    // Only the epoch the screen is on may merge: a lower one is a stale
    // answer, a higher one was adopted above, and (event_epoch, seq) stays the
    // identity because the merge runs inside one epoch.
    const incoming = data.filter((event) => event.event_epoch === epoch);
    if (incoming.length === 0) return "ok";
    const merged = mergeEventsBySeq(events, incoming);
    // Nothing new: do not repaint a transcript that is already correct.
    if (merged.length === events.length) return "ok";
    events = merged;
    settlePending();
    // A recovered `result` is the round's durable end even when the live
    // stream skipped it: settle the task row before projecting (the shared
    // projection folds the settled process card on that status), stop the
    // round, and let the queue send its next item. The last recovered result
    // is the round end that matters when the catch-up spans several rounds.
    const ended = incoming.reduce<TaskEvent | undefined>(
      (found, event) => (event.type === "result" ? event : found),
      undefined,
    );
    if (ended && task) {
      task = {
        ...task,
        status: ended.payload.is_error === true ? "failed" : "succeeded",
      };
    }
    publish({
      turns: project(state.turns),
      ...(ended ? { running: false } : {}),
      decidedApprovals: decidedNow(),
    });
    if (ended) void flushQueue();
    return "ok";
  };

  const recoverGap = (afterSeq: number): Promise<GapFillOutcome> => {
    if (recovering) return recovering;
    const myGeneration = generation;
    const pending = applyGapFill(afterSeq, myGeneration).finally(() => {
      // Only the repair still in the slot may clear it: an epoch bump or a
      // newer gap may already have put a fresh catch-up there.
      if (recovering === pending) recovering = null;
    });
    recovering = pending;
    return pending;
  };

  const stopPolling = (): void => {
    polling = false;
    pollNow = null;
    cancelPoll?.();
    cancelPoll = null;
  };

  /**
   * SSE is an accelerant, never the only truth. When the stream is accepted
   * but delivers no bytes, the same durable log that repairs a gap becomes
   * the live channel: one bounded read at the contiguous cursor, then the
   * next tick only after that read settles, so requests never overlap. The
   * merge owns order and `(event_epoch, seq)` dedupe — there is no second
   * event applier here.
   */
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
      // A closed screen, a newer flow, or a stream that reopened the channel
      // outranks this answer: it must not schedule another read.
      if (closed || !polling || myGeneration !== generation) return;
      if (
        outcome === "ok" &&
        (state.banner === "offline" || state.banner === "unreachable")
      ) {
        publish({ banner: null });
        if (!state.running && state.sendQueue.length > 0) {
          void flushQueue();
        }
      }
      cancelPoll = pollSchedule(() => void tick(), pollIntervalMs);
    };
    // The banner's 重试 for a failed fallback: run the next read now, not on
    // the armed tick (KIN-MOBILE-001 §8 失败). A read already in flight is
    // that retry, so a second press adds nothing; the armed tick is cancelled
    // first so the read reschedules one loop, never two.
    pollNow = (): void => {
      if (closed || !polling || pollReading) return;
      cancelPoll?.();
      cancelPoll = null;
      void tick();
    };
    void tick();
  };

  const applyEvent = (event: TaskEvent): void => {
    if (event.task_id !== taskId) return;
    if (event.event_epoch < epoch) return;
    const replacedTimeline = event.event_epoch > epoch;
    if (replacedTimeline) {
      // A retry rewrote the tail: earlier seqs no longer mean what they did,
      // and a repair still fetching the old epoch must not answer for the new
      // one, so drop it from the slot before the next gap asks.
      adoptEpoch(event.event_epoch);
      events = [];
      recovering = null;
    }
    const cursor = highestContiguousSeq(events);
    const merged = mergeEventsBySeq(events, [event]);
    if (merged.length === events.length) return; // duplicate seq
    events = merged;
    settlePending();
    const roundEnded = event.type === "result" || event.type === "error";
    if (event.type === "result" && task) {
      // The task row is the durable fact the shared projection folds a settled
      // process card on; leaving it at `running` kept the card open after the
      // round's own `result` arrived.
      task = {
        ...task,
        status: event.payload.is_error === true ? "failed" : "succeeded",
      };
    }
    // Only a decision, or a timeline that was replaced (and so lost the old
    // events), changes the decided set. A streamed message chunk must not
    // rescan the event list.
    const decidedChanged =
      replacedTimeline || event.type === "approval_decided";
    publish({
      turns: project(state.turns),
      ...(roundEnded ? { running: false } : {}),
      ...(decidedChanged ? { decidedApprovals: decidedNow() } : {}),
      banner: null,
    });
    if (hasSequenceGap(cursor, event.seq)) void recoverGap(cursor);
    if (roundEnded) void flushQueue();
  };

  // The stream names the connection, not the phone: only the probe can tell
  // 设备离线 from 网络不可达. Every status bumps the epoch, so an answer that
  // outlives its own offline event — a stream that reconnected meanwhile —
  // cannot repaint the newer fact (AGENTS.md §11).
  let streamStatusEpoch = 0;
  const onStreamStatus = (status: StreamStatus): void => {
    const myEpoch = ++streamStatusEpoch;
    if (status === "offline") {
      if (state.banner === null) {
        // Nothing has named a cause yet: ask the phone before blaming the
        // node, and settle 设备离线 when it has no network (R-rn-offline-cause).
        void phoneIsOffline(options.networkProbe).then((offline) => {
          if (closed || myEpoch !== streamStatusEpoch) return;
          publish({ banner: offline ? "offline" : "unreachable" });
        });
      } else {
        // A precise 设备离线 cause an HTTP read already published outranks
        // this guess; otherwise the live connection to the node died (or a
        // resume is pending), which is 网络不可达.
        publish({
          banner: state.banner === "offline" ? "offline" : "unreachable",
        });
      }
    }
    // A connection that came back clears either network sentence: the pending
    // one while the catch-up is still reading, the failure one after a dead
    // stream. A resume's own failure publishes after this, so the final word
    // is the failure, not a stale success.
    if (
      status === "connected" &&
      (state.banner === "offline" ||
        state.banner === "unreachable" ||
        state.banner === "resuming")
    ) {
      publish({ banner: null });
      // A reconnect band held the queue back (`flushQueue` posts nothing while
      // a banner is up), and an idle conversation has no round whose `result`
      // would come to flush it. Mirror `start()`: the reconnected stream is the
      // send. A running round already gets its flush from its own `result`.
      if (!state.running && state.sendQueue.length > 0) void flushQueue();
    }
  };

  // The stream cannot deliver bytes on this network; the durable log is the
  // live channel now. A retry band that was up belongs to the dead stream, so
  // it comes down — the fallback's own reads are what name a failure from
  // here, and a silent working poll must not leave a sentence stuck on.
  const onStreamUnavailable = (): void => {
    if (state.banner === "resuming") {
      publish({ banner: null });
      if (!state.running && state.sendQueue.length > 0) void flushQueue();
    }
    startPolling();
  };

  const startStream = (afterSeq = highestContiguousSeq(events)): void => {
    if (stream) return;
    // A real stream takes the channel back from the polling fallback.
    stopPolling();
    stream = startTaskStream({
      origin,
      session,
      token,
      taskId,
      source:
        options.source ??
        createFetchStreamSource({
          fetchImpl,
          firstByteTimeoutMs: options.firstByteTimeoutMs,
          idleTimeoutMs: options.idleTimeoutMs,
        }),
      afterSeq,
      onEvent: applyEvent,
      // The row is cumulative and arrives after every usage event, so the
      // latest one replaces the count rather than adding to it. The stream
      // already drops a late chunk by generation (AGENTS.md §11).
      onTask: (next) =>
        publish({ tokensUsed: next.tokens_in + next.tokens_out }),
      onStatus: onStreamStatus,
      onReconnect: (afterSeq, failedAttempts) => {
        // The first retry after a drop is usually a Wi-Fi flap that heals at
        // once; catching up quietly is then invisible, which is the point. A
        // retry that follows a failed retry is a network state the person
        // needs to read, so only that one paints the band. The stream owns
        // the count: a connection that delivered bytes marks its first retry
        // 0 (`everConnected`), while an accepted-but-silent attempt is itself
        // a failure the person waited through, so the retry after it reports
        // 1 and paints — a first connect with no silent attempt still cannot
        // paint. A give-up is the newer, stronger fact: it is not overwritten
        // by a retry that follows it.
        if (
          failedAttempts > 0 &&
          state.banner !== "offline" &&
          state.banner !== "unreachable"
        ) {
          publish({ banner: "resuming" });
        }
        // Web parity: a reconnect catches up through the durable cursor
        // (`listEvents(since_seq)`) before the new connection replays anything.
        void recoverGap(afterSeq);
      },
      onUnavailable: onStreamUnavailable,
      schedule,
      backoff: options.backoff,
    });
  };

  const postPrompt = (text: string, config: RunConfigFields) =>
    apiFetch<Task>(origin, promptPath(taskId), {
      ...request,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(followUpBody(text, config)),
    });

  const postStop = () =>
    apiFetch<Task>(origin, cancelTaskPath(taskId), {
      ...request,
      method: "POST",
    });

  // Strictly one at a time, in order. A failure keeps the item (it is still
  // visible text the person can cancel) and stops the flush.
  const flushQueue = async (): Promise<void> => {
    if (flushing) return;
    flushing = true;
    try {
      while (state.sendQueue.length > 0) {
        // Neither an offline node nor one still reconnecting takes a prompt;
        // the items stay queued for the round that comes back.
        if (state.banner !== null) return;
        const item = state.sendQueue[0];
        if (!item) return;
        const myGeneration = generation;
        // The transcript's high-water mark before this prompt leaves. The
        // daemon writes the visible user event at accept time, so its echo
        // can reach the stream before the POST answers; stamping the copy
        // after the await would put its `startSeq` at or past that echo and
        // it could never settle.
        const local = pendingSend(item.text, events);
        inFlightId = item.id;
        const result = await postPrompt(
          item.text,
          promptRunConfig(taskRunSettings(task), item.runConfig ?? null),
        );
        inFlightId = null;
        if (myGeneration !== generation) return;
        if (!result.ok) {
          if (isDisconnected(result.reason)) {
            publish({ banner: bannerForReason(result.reason) });
          }
          return;
        }
        task = result.data;
        const running = !isTerminalStatus(result.data.status);
        // The queue row stood in for these words while the send waited; the
        // same update that removes it hands them to the transcript, so no
        // frame goes by with neither drawn. If the echo already landed, this
        // settle is what keeps the words drawn exactly once.
        pending = settlePendingSends([...pending, local], events);
        publish({
          sendQueue: state.sendQueue.filter((queued) => queued.id !== item.id),
          running,
          turns: project(state.turns),
          // The accepted prompt's run settings are the task's now; a picker
          // that opened while it was queued starts from these.
          runSettings: taskRunSettings(result.data),
        });
        // One prompt per round: an accepted prompt opens a new round, so the
        // rest of the queue waits for that round's `result` (which flushes
        // this loop again). Draining it here sent several prompts into one
        // round and raced a concurrent `send` past the queue.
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
      return () => {
        listeners.delete(listener);
      };
    },

    load: read,

    async start() {
      const next = await read();
      if (next.status === "ready") {
        // A stream that gave up (`offline`) is dead but still in the slot, and
        // `startStream` returns early on a non-null handle. A retried `start()`
        // is a fresh subscription: replace the dead stream rather than report
        // ready with nothing listening.
        stream?.stop();
        stream = null;
        startStream();
        // A queue restored from a previous visit may belong to a round that
        // already ended while the route was gone: nobody is left to carry it,
        // so the reopen is the send. A running round already gets its flush
        // from that round's own `result`; sending here would race it.
        if (!state.running && state.sendQueue.length > 0) void flushQueue();
      }
      return state;
    },

    async resume() {
      // A closed screen owns nothing: its listeners are gone and the
      // conversation may already be open elsewhere (AGENTS.md §11).
      if (closed) return state;
      // Before the first read there is nothing to continue, and the
      // blank/expired screen keeps its own full-screen retry (`canRetry` in
      // native/reconnect.ts), so neither is a resume.
      if (state.status !== "ready") return state;
      // One flight at a time. The banner is the same fact made visible; the
      // flag also covers the instant between the publish and the first await,
      // so two taps in one frame cannot open two streams or two catch-ups
      // (KIN-MOBILE-001 §8 慢).
      if (inFlightResume || state.banner === "resuming") return state;
      // Healthy: a live stream is in the slot and nothing says offline, or
      // the durable fallback polls without a failure on the banner. A
      // foreground return must not open a second connection, must not read,
      // and must not paint a banner either — the refresh is silent.
      const failedBanner =
        state.banner === "offline" || state.banner === "unreachable";
      if (!failedBanner && (stream || polling)) {
        return state;
      }

      // A failed fallback keeps `polling` true and its sentence up, so the
      // banner's 重试 lands here: it must read now instead of being told the
      // fallback is already live (KIN-MOBILE-001 §8 失败). No stream, no
      // catch-up and no `resuming` band — the poll's own success clears the
      // sentence, and a failure leaves it standing.
      if (polling) {
        pollNow?.();
        return state;
      }

      // Resume from the last applied seq, not from zero: replaying would
      // redraw what the reader already read. The dead stream is replaced (a
      // no-op if it already stopped itself) and the bounded catch-up repairs
      // what it missed while the screen was away.
      const resumeAfter = highestContiguousSeq(events);
      inFlightResume = true;
      // The press repaints at once: the offline sentence becomes the pending
      // one before the round trip, and nothing else moves. No
      // `status: "loading"` here, by design: `turns`, `sendQueue`, `task` and
      // `running` stay as they are, so the page is never cleared.
      publish({ banner: "resuming" });
      stream?.stop();
      stream = null;
      startStream(resumeAfter);
      // The catch-up's own result settles the sentence. A success with
      // nothing to merge publishes no state of its own, so this method — not
      // `applyGapFill` — is what takes the pending line down on every exit.
      let outcome: GapFillOutcome = "failed";
      try {
        outcome = await applyGapFill(resumeAfter, generation);
      } catch {
        // The transport reports failures as results; a thrown one is still a
        // failed resume, and the band must not stay pending on it.
      } finally {
        inFlightResume = false;
      }
      // Re-read after the await: the stream may have repainted the banner
      // meanwhile, and the compiler's pre-await narrowing of `state` is stale.
      const nextBanner = bannerAfterResume(outcome, state.banner);
      if (nextBanner !== undefined) publish({ banner: nextBanner });
      return state;
    },

    async send(text, runSettings = null, baseline = null) {
      const trimmed = text.trim();
      if (!trimmed) return { ok: false, reason: "empty", status: null };
      // Neither an offline node nor one still reconnecting takes a prompt; a
      // POST now would only fail. The composer is closed in both states, so
      // this guard is the model's own copy of the same rule.
      if (state.banner !== null) {
        return {
          ok: false,
          reason: state.banner === "unreachable" ? "unreachable" : "offline",
          status: null,
        };
      }
      // A queue that still holds items (a failed flush keeps them) must keep
      // its order: a direct post here would jump ahead of the queue. The
      // picked settings travel with the row, so a later pick cannot rewrite
      // the prompt that was already waiting (KIN-CONTINUE-001 §5).
      if (state.running || flushing || state.sendQueue.length > 0) {
        const item: QueuedSend = { id: newId(), text: trimmed };
        if (runSettings !== null) item.runConfig = runSettings;
        publish({ sendQueue: [...state.sendQueue, item] });
        return { ok: true, queued: true };
      }
      const myGeneration = generation;
      // The composer cleared at tap; draw the words now rather than after the
      // round trip. The daemon writes the same message when it accepts the
      // prompt, and that event settles this copy.
      const local = pendingSend(trimmed, events);
      pending = [...pending, local];
      publish({ turns: project(state.turns) });
      // Only the values this prompt changes travel: the endpoint keeps the
      // task's current agent/model/permission for anything omitted. The
      // effective baseline fills the agent's defaults into a row that predates
      // the field, so an unchanged display saves nothing.
      const result = await postPrompt(
        trimmed,
        promptRunConfig(baseline ?? taskRunSettings(task), runSettings),
      );
      if (myGeneration !== generation) {
        return { ok: false, reason: "stale", status: null };
      }
      if (!result.ok) {
        // A refused send is handed back to the composer; keeping the local
        // copy too would draw the same words twice.
        pending = pending.filter((item) => item.id !== local.id);
        publish({
          turns: project(state.turns),
          banner: isDisconnected(result.reason)
            ? bannerForReason(result.reason)
            : state.banner,
          reason: result.reason,
        });
        return {
          ok: false,
          reason: result.reason,
          status: result.status,
          message: refusalMessage(result.data),
        };
      }
      task = result.data;
      publish({
        running: !isTerminalStatus(result.data.status),
        reason: null,
        banner: null,
        runSettings: taskRunSettings(result.data),
      });
      return { ok: true, queued: false };
    },

    cancelQueued(id) {
      publish({ sendQueue: state.sendQueue.filter((item) => item.id !== id) });
    },

    async stop() {
      if (!state.running) return { ok: false, reason: "not_running" };
      const myGeneration = generation;
      const result = await postStop();
      if (!result.ok) {
        if (myGeneration !== generation) return { ok: false, reason: "stale" };
        publish({
          banner: isDisconnected(result.reason)
            ? bannerForReason(result.reason)
            : state.banner,
          reason: result.reason,
        });
        return { ok: false, reason: result.reason };
      }
      // The node accepted the stop, so the queue is dropped whether or not
      // this screen is still the live one: an answer that lands after Back
      // must still clear the shared memory, or the reopen sends the prompts
      // the person stopped. A newer read is repainted by its own publish,
      // which carries this state.
      state = { ...state, sendQueue: [] };
      queueMemory.write(taskId, []);
      if (myGeneration !== generation) return { ok: false, reason: "stale" };
      task = result.data;
      // The durable fact is the task's status. Projecting the events we hold
      // with that status is what puts the stopped meta row on the transcript,
      // and the same call after a reload puts the same row back.
      settlePending();
      publish({
        running: false,
        sendQueue: [],
        turns: project(state.turns, result.data),
        banner: null,
        reason: null,
      });
      return { ok: true };
    },

    close() {
      closed = true;
      generation += 1;
      // A closed screen owns nothing, including a local copy whose POST is
      // still in flight: a late answer cannot put it back on a newer flow
      // (AGENTS.md §11), and a reopen reads the durable log only.
      if (pending.length > 0) {
        pending = [];
        state = { ...state, turns: projectThread(events, task, state.turns) };
      }
      // The same rule for the queued item whose prompt was already dispatched:
      // the node may have accepted it, and its answer cannot land on a closed
      // model to settle it. Leaving it in the shared memory would make the
      // reopen post the same words twice (「不重复发送」).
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

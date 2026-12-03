/**
 * KIN-MOBILE-001 R4a — the RN task-event stream.
 *
 * The web console consumes `/api/events` with `EventSource`-shaped retries
 * (`ui/src/api/client.ts` `streamEvents`). React Native has no `EventSource`,
 * so this is the same protocol over a bounded `fetch` reader, behind a
 * `StreamSource` seam the tests inject chunks into.
 *
 * Every wait is bounded (AGENTS.md §13): the opening frame has its own
 * timeout and a live stream that goes quiet is aborted. A stream that gives up
 * reports `offline`; it never leaves the caller waiting.
 */

import {
  parseWSMessage,
  type Task,
  type TaskEvent,
  type WSMessage,
} from "../../../ui/src/api/contract";
import { apiUrl } from "../api/transport";
import type { Session } from "../auth/tokenStore";

export type StreamStatus = "connecting" | "connected" | "offline";

export type StreamRequest = {
  /** Absolute stream URL, `after_seq` already applied. */
  url: string;
  /**
   * The stored session. A node sends its bearer; a Hub sends no header and
   * asks `fetch` for the native cookie jar where `kin_session` lives.
   */
  session?: Session | null;
  /** A one-shot bearer for a caller that has no session object. */
  token?: string;
  /** Highest applied seq; a reconnect resumes after it. */
  afterSeq: number;
  signal: AbortSignal;
};

export type StreamConnection = {
  status: number;
  chunks: AsyncIterable<string>;
};

/** The part of a fetch body reader this module uses. */
type StreamReader = {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
};

/** The seam tests replace: open a connection, then read decoded text chunks. */
export interface StreamSource {
  open(request: StreamRequest): Promise<StreamConnection>;
}

export const SSE_FIRST_BYTE_TIMEOUT_MS = 10_000;
/**
 * The daemon writes a heartbeat comment every 15s (`internal/api/realtime.go`).
 * The web console allows three missed beats; matching it keeps a jittery phone
 * network from being declared dead at the second beat.
 */
export const SSE_IDLE_TIMEOUT_MS = 45_000;
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 15_000;
export const RECONNECT_MAX_ATTEMPTS = 5;
/**
 * Accepted streams that deliver no bytes before we stop trusting SSE on this
 * network. A proxy that buffers the response looks exactly like this: headers
 * arrive, the opening frame never does. Web parity (`ui/src/api/client.ts`).
 */
export const SSE_MAX_BARREN_ATTEMPTS = 2;

/** `/api/events` with the shared URL builder; `after_seq` only when resuming. */
export function eventsStreamUrl(origin: string, afterSeq = 0): string {
  const url = apiUrl(origin, "/api/events");
  return afterSeq > 0 ? `${url}?after_seq=${afterSeq}` : url;
}

/**
 * One SSE frame -> the message it carries, or null for heartbeats and
 * malformed frames. The daemon's frame is `data: {"kind":...,"data":...}`;
 * `parseWSMessage` is the same validator the web console uses, so an unknown
 * shape is dropped rather than trusted. One de-framer for every kind keeps the
 * event and task-row filters from disagreeing about where a frame begins.
 */
export function messageFromFrame(frame: string): WSMessage | null {
  let data = "";
  for (const raw of frame.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "" || line.startsWith(":")) continue;
    if (line.startsWith("data:")) data += line.slice(5).trimStart();
  }
  if (!data) return null;
  return parseWSMessage(data);
}

/**
 * One SSE frame -> the task event it carries, or null for heartbeats, other
 * message kinds, and events for a different task.
 */
export function eventFromFrame(frame: string, taskId: string): TaskEvent | null {
  const message = messageFromFrame(frame);
  if (!message || message.kind !== "event") return null;
  return message.data.task_id === taskId ? message.data : null;
}

export type FetchStreamOptions = {
  fetchImpl?: typeof fetch;
  firstByteTimeoutMs?: number;
  idleTimeoutMs?: number;
};

/**
 * The production source: `fetch` + a reader. The controller carries three
 * bounds — the caller's abort, the first-byte timeout, and the idle timeout —
 * so a proxy that accepts the connection and then says nothing is treated as
 * a dead stream instead of a healthy one.
 */
export function createFetchStreamSource(options: FetchStreamOptions = {}): StreamSource {
  const doFetch = options.fetchImpl ?? fetch;
  const firstByteMs = options.firstByteTimeoutMs ?? SSE_FIRST_BYTE_TIMEOUT_MS;
  const idleMs = options.idleTimeoutMs ?? SSE_IDLE_TIMEOUT_MS;

  return {
    async open(request) {
      const controller = new AbortController();
      const forwardAbort = (): void => controller.abort();
      if (request.signal.aborted) controller.abort();
      else request.signal.addEventListener("abort", forwardAbort);

      const headers: Record<string, string> = { Accept: "text/event-stream" };
      if (request.session?.kind === "node") {
        headers.Authorization = `Bearer ${request.session.token}`;
      } else if (request.session == null && request.token) {
        headers.Authorization = `Bearer ${request.token}`;
      }
      // A Hub's only credential is the session cookie; the native jar sends it
      // when the request asks for it explicitly.
      const credentials =
        request.session?.kind === "hub" ? "include" : undefined;
      // The daemon does not read this yet; it is the standard SSE resume marker
      // and the model still dedupes by seq, so sending it can only help.
      if (request.afterSeq > 0) headers["Last-Event-ID"] = String(request.afterSeq);

      const openTimer = setTimeout(() => controller.abort(), firstByteMs);
      let response: Response;
      try {
        response = await doFetch(request.url, {
          headers,
          signal: controller.signal,
          ...(credentials === undefined ? {} : { credentials }),
        });
      } catch (error) {
        clearTimeout(openTimer);
        request.signal.removeEventListener("abort", forwardAbort);
        throw error;
      }
      clearTimeout(openTimer);
      // Structural so the module does not depend on the DOM lib's exact
      // `ReadableStream` typings; RN's fetch body has the same reader shape.
      const body = response.body as unknown as { getReader(): StreamReader } | null;
      if (!body) {
        request.signal.removeEventListener("abort", forwardAbort);
        throw new Error("event stream has no body");
      }

      const reader = body.getReader();
      const decoder = new TextDecoder();
      return {
        status: response.status,
        chunks: (async function* readChunks(): AsyncGenerator<string> {
          // Headers were received above; this timer is the *first byte* bound.
          // Arming it here, not before `fetch`, is what makes it measure the
          // claim: a proxy can accept the response and then say nothing, and
          // that silence must not look like a healthy connection.
          const firstByteTimer = setTimeout(() => controller.abort(), firstByteMs);
          let sawBytes = false;
          try {
            for (;;) {
              const idleTimer = sawBytes
                ? setTimeout(() => controller.abort(), idleMs)
                : null;
              let next: { done: boolean; value?: Uint8Array };
              try {
                next = await reader.read();
              } finally {
                if (idleTimer !== null) clearTimeout(idleTimer);
              }
              if (next.done) return;
              if (next.value && next.value.length > 0) {
                if (!sawBytes) {
                  sawBytes = true;
                  clearTimeout(firstByteTimer);
                }
                yield decoder.decode(next.value, { stream: true });
              }
            }
          } finally {
            clearTimeout(firstByteTimer);
            request.signal.removeEventListener("abort", forwardAbort);
            controller.abort();
            try {
              await reader.cancel();
            } catch {
              // Already closed by the abort above.
            }
          }
        })(),
      };
    },
  };
}

export type Scheduler = (run: () => void, delayMs: number) => () => void;

export const defaultSchedule: Scheduler = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
};

export type TaskStreamOptions = {
  /** The session's origin is used when one is given. */
  origin?: string;
  session?: Session | null;
  /** A one-shot bearer; a session takes precedence. */
  token?: string;
  taskId: string;
  source: StreamSource;
  /** Resume cursor when a caller already holds a snapshot. */
  afterSeq?: number;
  onEvent: (event: TaskEvent) => void;
  /**
   * The task row the daemon republishes after every usage event: the running
   * round's cumulative `tokens_in` / `tokens_out` (KIN-MOBILE-002 §3 慢). The
   * read loop filters it to this stream's task, beside the event filter.
   */
  onTask?: (task: Task) => void;
  onStatus?: (status: StreamStatus) => void;
  /** Before a reconnect opens, with the seq to resume after and how many
   * consecutive attempts already failed before this one (0 = the first retry
   * after a connection that delivered bytes). An accepted attempt that
   * delivers none counts too: a network that takes the connection and starves
   * it must not read as a transient first retry. */
  onReconnect?: (afterSeq: number, failedAttempts: number) => void;
  /**
   * The stream is accepted but delivers no bytes on this network (a buffering
   * proxy). The stream stops retrying; the caller owns the fallback. Without
   * this handler the stream keeps its ordinary retry/offline behaviour.
   */
  onUnavailable?: () => void;
  backoff?: {
    baseMs?: number;
    maxMs?: number;
    maxAttempts?: number;
  };
  /** Tests drive retries deterministically. */
  schedule?: Scheduler;
};

export type TaskStream = {
  stop(): void;
  /** Highest applied seq; the resume cursor. */
  lastSeq(): number;
};

/**
 * Consume one task's events from the daemon stream.
 *
 * Identity is `(event_epoch, seq)`: a higher epoch is a rewritten tail, which
 * resets both the cursor and the seen set; a lower one is a stale chunk from a
 * stream the caller already left and is dropped. Within an epoch an applied
 * seq is never delivered twice, so a reconnect (or a daemon that replays) can
 * not redraw what the transcript already has.
 */
export function startTaskStream(options: TaskStreamOptions): TaskStream {
  const {
    session,
    token,
    taskId,
    source,
    onEvent,
    onTask,
    onStatus,
    onReconnect,
    schedule = defaultSchedule,
  } = options;
  const origin = session?.origin ?? options.origin;
  if (!origin) {
    throw new Error("startTaskStream needs an origin or a session");
  }
  const baseMs = options.backoff?.baseMs ?? RECONNECT_BASE_MS;
  const maxMs = options.backoff?.maxMs ?? RECONNECT_MAX_MS;
  const maxAttempts = options.backoff?.maxAttempts ?? RECONNECT_MAX_ATTEMPTS;

  let stopped = false;
  let generation = 0;
  let failures = 0;
  let barrenAttempts = 0;
  // Consecutive accepted attempts that delivered no byte, reset by the first
  // byte of a response. A stream that has never connected still accumulates
  // this: the network answering the handshake and then saying nothing is
  // already evidence, so the retry that follows it is not the transient first
  // retry the model keeps quiet.
  let barrenStreak = 0;
  let everConnected = false;
  // `event_epoch >= 0` in the contract (`ui/src/api/contract.ts`), so 0 is the
  // first epoch: starting at -1 would treat a normal first event as a rewritten
  // tail and wipe the snapshot's `afterSeq`.
  let epoch = 0;
  let lastSeq = options.afterSeq ?? 0;
  let seen = new Set<number>();
  let cancelTimer: (() => void) | null = null;
  let activeController: AbortController | null = null;

  const scheduleRetry = (): void => {
    if (stopped) return;
    if (failures >= maxAttempts) {
      onStatus?.("offline");
      return;
    }
    const delay = Math.min(maxMs, baseMs * 2 ** Math.min(failures, 4));
    failures += 1;
    cancelTimer = schedule(run, delay);
  };

  const run = async (): Promise<void> => {
    if (stopped) return;
    const myGeneration = ++generation;
    cancelTimer = null;
    // `failures` counts this attempt too (it was incremented when the retry
    // was scheduled), so one less is the number of retries already spent on
    // this outage: 0 on the first retry after a delivered byte. A stream that
    // has never delivered one has no such transient first retry to protect:
    // every accepted-but-silent attempt before this one is a failure the
    // person already waited through, so `barrenStreak` raises the report and
    // the model can paint the band on the retry that follows.
    if (everConnected || barrenStreak > 0) {
      onReconnect?.(lastSeq, Math.max(0, failures - 1, barrenStreak));
    }
    onStatus?.("connecting");

    const controller = new AbortController();
    activeController = controller;
    let connection: StreamConnection;
    try {
      connection = await source.open({
        url: eventsStreamUrl(origin, lastSeq),
        session,
        token,
        afterSeq: lastSeq,
        signal: controller.signal,
      });
    } catch {
      if (stopped || myGeneration !== generation) return;
      scheduleRetry();
      return;
    }
    // stop() (or a newer run) while the connection was opening: its chunks
    // belong to a flow nobody is watching.
    if (stopped || myGeneration !== generation) {
      controller.abort();
      return;
    }
    if (connection.status === 401 || connection.status === 403) {
      // Retrying an unauthorized stream cannot fix it.
      stopped = true;
      controller.abort();
      onStatus?.("offline");
      return;
    }
    if (connection.status < 200 || connection.status >= 300) {
      controller.abort();
      scheduleRetry();
      return;
    }

    // Accepted (2xx), but not yet connected: `connected` is published when
    // the first byte arrives below. Until then the reader is in the same
    // state as the opening handshake.
    let buffer = "";
    let sawBytes = false;
    try {
      for await (const chunk of connection.chunks) {
        // A closed stream's late chunk carries an older generation and is
        // dropped before it can touch the transcript.
        if (stopped || myGeneration !== generation) return;
        // A zero-length chunk is not a delivered byte.
        if (chunk.length > 0 && !sawBytes) {
          // `connected` means bytes arrived, not that the response was
          // accepted: a buffering proxy answers with headers and then nothing,
          // and claiming `connected` there is the bug this guards.
          sawBytes = true;
          failures = 0;
          barrenAttempts = 0;
          barrenStreak = 0;
          everConnected = true;
          onStatus?.("connected");
        }
        buffer += chunk;
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          // One filter per kind, in one place: an event or a task row for a
          // different task belongs to a stream nobody here is watching.
          const message = messageFromFrame(frame);
          if (message?.kind === "event") {
            if (message.data.task_id === taskId) apply(message.data);
          } else if (
            message?.kind === "task_update" &&
            message.data.id === taskId
          ) {
            onTask?.(message.data);
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Aborted by a bound, offline, or the node closed: all retried the same.
    }
    if (stopped || myGeneration !== generation) return;
    // The connection was accepted (every rejected status returned above) and
    // the body produced no byte: the network took the connection and starved
    // it. Count it whether or not this stream ever connected, so the next
    // attempt reports a real failure rather than a first retry.
    if (!sawBytes) barrenStreak += 1;
    if (!sawBytes && !everConnected) {
      // The response was accepted and then produced no byte: a buffering
      // proxy, not a transient drop. Two attempts are enough evidence, and
      // retrying cannot fix it — hand the caller its polling fallback.
      barrenAttempts += 1;
      if (barrenAttempts >= SSE_MAX_BARREN_ATTEMPTS && options.onUnavailable) {
        stopped = true;
        options.onUnavailable();
        return;
      }
    }
    scheduleRetry();
  };

  const apply = (event: TaskEvent): void => {
    if (event.event_epoch < epoch) return;
    if (event.event_epoch > epoch) {
      epoch = event.event_epoch;
      lastSeq = 0;
      seen = new Set<number>();
    }
    if (event.seq <= lastSeq || seen.has(event.seq)) return;
    seen.add(event.seq);
    lastSeq = event.seq;
    onEvent(event);
  };

  void run();

  return {
    stop(): void {
      stopped = true;
      generation += 1;
      cancelTimer?.();
      cancelTimer = null;
      activeController?.abort();
    },
    lastSeq(): number {
      return lastSeq;
    },
  };
}

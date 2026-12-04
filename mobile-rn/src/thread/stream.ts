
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
export const SSE_IDLE_TIMEOUT_MS = 45_000;
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 15_000;
export const RECONNECT_MAX_ATTEMPTS = 5;
export const SSE_MAX_BARREN_ATTEMPTS = 2;

/** `/api/events` with the shared URL builder; `after_seq` only when resuming. */
export function eventsStreamUrl(origin: string, afterSeq = 0): string {
  const url = apiUrl(origin, "/api/events");
  return afterSeq > 0 ? `${url}?after_seq=${afterSeq}` : url;
}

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
      const credentials =
        request.session?.kind === "hub" ? "include" : undefined;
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
  onTask?: (task: Task) => void;
  onStatus?: (status: StreamStatus) => void;
  onReconnect?: (afterSeq: number, failedAttempts: number) => void;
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
  let barrenStreak = 0;
  let everConnected = false;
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

    let buffer = "";
    let sawBytes = false;
    try {
      for await (const chunk of connection.chunks) {
        if (stopped || myGeneration !== generation) return;
        // A zero-length chunk is not a delivered byte.
        if (chunk.length > 0 && !sawBytes) {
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
    if (!sawBytes) barrenStreak += 1;
    if (!sawBytes && !everConnected) {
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

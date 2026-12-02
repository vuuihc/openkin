/**
 * KIN-MOBILE-001 R2 — the RN transport adapter from ADR 0036 §2.
 *
 * Same job as `ui/src/api/client.ts`'s `apiFetch`, without the browser: the
 * origin comes from the stored session (not `window.location`), the token goes
 * in an `Authorization` header (never the query string), and failures come back
 * as reason codes instead of thrown browser errors. It adds no endpoint and
 * changes no payload shape.
 */

import type { CreateTaskRequest, Task } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";

export type TransportReason = "expired" | "rejected" | "unreachable";

export type TransportResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number | null;
      reason: TransportReason;
      /**
       * The refusal body when it parsed. The transport never interprets it;
       * a caller that knows the endpoint reads its stable `code`.
       */
      data?: unknown;
    };

export type ApiFetchOptions = {
  /**
   * The stored session. A node session sends its device token as a bearer; a
   * Hub session sends no header and asks `fetch` for the native cookie jar
   * (`credentials: "include"`), where `kin_session` lives.
   */
  session?: Session | null;
  /**
   * A one-shot bearer for a call made before a session exists (the pairing
   * exchange). Prefer `session` everywhere a session is already known.
   */
  token?: string | null;
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  /**
   * Explicit cookie policy. Hub sessions imply `"include"`; the sign-in calls
   * set it themselves because the cookie is what they are here to obtain.
   */
  credentials?: RequestCredentials;
  /** Tests inject their own; production uses the platform fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Bound on the whole request. A dead node must not leave the caller waiting
   * forever (AGENTS.md §13), so every call has one.
   */
  timeoutMs?: number;
  /** An outer cancellation, e.g. the screen that asked is gone. */
  signal?: AbortSignal;
};

/** Every request is bounded; a dead host maps to `unreachable`, not a hang. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Rejects when `signal` aborts, including one that already has. The request
 * timer is the whole-exchange bound, but a synthetic `Response` (and some
 * polyfills) never observes the signal on a body read, so the read is raced
 * against the abort instead of trusted to reject on its own.
 */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const rejectNow = (): void => reject(new Error("aborted"));
    if (signal.aborted) rejectNow();
    else signal.addEventListener("abort", rejectNow, { once: true });
  });
}

/** `${origin}${path}` with exactly one slash at the seam. */
export function apiUrl(origin: string, path: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

/**
 * The list read: the same query the web client's `listTasks` builds.
 *
 * A term adds the node's own `q` filter (KIN-MOBILE-001 §2 搜索), which
 * matches title / prompt / cwd / agent / id (`internal/store/store.go`). The
 * node owns the 200-character and LIKE-escaping rules, so the client adds no
 * second copy of them. A blank term is today's string byte for byte, so every
 * existing call site and URL assertion is untouched.
 */
export function listTasksPath(limit = 20, query = ""): string {
  const base = `/api/tasks?page=1&limit=${limit}`;
  const term = query.trim();
  return term === "" ? base : `${base}&q=${encodeURIComponent(term)}`;
}

/** The project records that name the list's headings, as the console reads them. */
export const listProjectsPath = "/api/projects";

/** Turn a daemon QR link's one-time secret into a device token. */
export const pairingExchangePath = "/api/pairing/exchange";

/**
 * KIN-MOBILE-001 R7 — the node's push-device registration
 * (`internal/api/push_devices.go`). `POST` answers `201 {"id":…}`; `DELETE`
 * answers `204`. The phone adds no endpoint and no payload field.
 */
export const pushDevicesPath = "/api/push/devices";

/** One registration row; the id is the node's, not the install id. */
export function pushDevicePath(id: string): string {
  return `${pushDevicesPath}/${encodeURIComponent(id)}`;
}

/**
 * KIN-START-002 — `POST /api/tasks`, the web console's own endpoint and body
 * (`CreateTaskRequest`); the answer is the created `Task`.
 */
export const createTaskPath = "/api/tasks";

export function createTask(
  origin: string,
  body: CreateTaskRequest,
  options: ApiFetchOptions = {},
): Promise<TransportResult<Task>> {
  return apiFetch<Task>(origin, createTaskPath, {
    ...options,
    method: "POST",
    headers: { "Content-Type": "application/json", ...options.headers },
    body: JSON.stringify(body),
  });
}

export async function apiFetch<T>(
  origin: string,
  path: string,
  options: ApiFetchOptions = {},
): Promise<TransportResult<T>> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers,
  };
  // A session decides the credential: a node has a bearer token, a Hub has
  // only the cookie the native jar sends. The legacy `token` covers the pairing
  // exchange, which runs before any session can exist.
  if (options.session?.kind === "node") {
    headers.Authorization = `Bearer ${options.session.token}`;
  } else if (options.session == null && options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const credentials =
    options.credentials ??
    (options.session?.kind === "hub" ? "include" : undefined);

  const doFetch = options.fetchImpl ?? fetch;
  // One controller carries both bounds: the timeout and the caller's signal.
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const outer = options.signal;
  const forwardAbort = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", forwardAbort);
  }

  try {
    let res: Response;
    try {
      res = await doFetch(apiUrl(origin, path), {
        method: options.method ?? "GET",
        headers,
        body: options.body,
        signal: controller.signal,
        ...(credentials === undefined ? {} : { credentials }),
      });
    } catch {
      // A rejected fetch (TypeError on RN), a timeout, and an unreachable node
      // look the same without expo-network, which ADR 0036 does not pin.
      return { ok: false, status: null, reason: "unreachable" };
    }

    if (!res.ok) {
      const status = res.status;
      const reason: TransportReason =
        status === 401
          ? "expired"
          : status >= 500
            ? "unreachable"
            : "rejected";
      // A refusal carries the server's stable `code`; read the body while it is
      // still available. A body that does not parse leaves the code absent.
      let data: unknown;
      try {
        data = await Promise.race([res.json(), aborted(controller.signal)]);
      } catch {
        data = undefined;
      }
      return data === undefined
        ? { ok: false, status, reason }
        : { ok: false, status, reason, data };
    }
    if (res.status === 204) {
      return { ok: true, status: 204, data: undefined as T };
    }
    try {
      const data = (await Promise.race([
        res.json(),
        aborted(controller.signal),
      ])) as T;
      return { ok: true, status: res.status, data };
    } catch {
      // An abort during the body read, or a 2xx whose body cannot be read, is
      // not a usable answer.
      return { ok: false, status: res.status, reason: "unreachable" };
    }
  } finally {
    // The timer bounds the whole exchange — headers and body — and is cleared
    // only once the last read has settled (the `ui/src/api/client.ts` shape).
    clearTimeout(timer);
    outer?.removeEventListener("abort", forwardAbort);
  }
}

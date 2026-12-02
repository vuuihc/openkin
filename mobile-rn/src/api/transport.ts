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

export type TransportReason = "expired" | "rejected" | "offline" | "unreachable";

/**
 * The phone's own connectivity, as `expo-network` reports it. Unknown is a
 * value, not an error: a platform that cannot answer leaves the reason at
 * `unreachable` rather than guessing 设备离线.
 */
export type NetworkState = { isConnected?: boolean | null } | null | undefined;

/** Injected by tests; production uses `expo-network` (ADR 0036 §177). */
export type NetworkProbe = () => Promise<NetworkState>;

/** The probe is a courtesy, not a second request: it may not outlive this. */
export const NETWORK_PROBE_TIMEOUT_MS = 1_500;

/**
 * `expo-network` is loaded lazily. Its native module is absent under Jest and
 * a web build without it, and a probe that cannot load is "unknown", never an
 * import that takes this whole transport down.
 */
async function readNetworkState(): Promise<NetworkState> {
  try {
    const network = require("expo-network") as typeof import("expo-network");
    return await network.getNetworkStateAsync();
  } catch {
    return null;
  }
}

/**
 * True only when the device says it has no network. A probe that throws, hangs
 * or answers "unknown" settles `false`, so the caller keeps `unreachable`
 * instead of claiming the phone is offline (AGENTS.md §13).
 */
export async function phoneIsOffline(
  probe?: NetworkProbe,
  timeoutMs: number = NETWORK_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const state = await Promise.race<NetworkState>([
      Promise.resolve()
        .then(() => (probe ?? readNetworkState)())
        .catch(() => null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return state?.isConnected === false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One implementation of "these rows were kept, say 离线 not 读取失败": both
 * network causes read as disconnected on the list and provider surfaces. The
 * conversation and connect screens still keep the two causes apart.
 */
export function isDisconnected(
  reason: TransportReason | null | undefined,
): boolean {
  return reason === "offline" || reason === "unreachable";
}

/** The reason a network-layer failure settles on, after consulting the phone. */
async function networkReason(
  probe?: NetworkProbe,
  timeoutMs?: number,
): Promise<TransportReason> {
  return (await phoneIsOffline(probe, timeoutMs)) ? "offline" : "unreachable";
}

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
   * The phone's connectivity, consulted only when the network layer fails.
   * Tests inject it; production defaults to `expo-network`. An HTTP answer
   * never asks: a 401 is an expired link whatever the radio says.
   */
  networkProbe?: NetworkProbe;
  /** Bound on the probe; tests shrink it, production keeps 1.5 s. */
  networkProbeTimeoutMs?: number;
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
      // A rejected fetch (TypeError on RN), a timeout, and a body-read abort
      // are the same at this edge. The phone's own network state is what
      // separates 设备离线 from 网络不可达; an unknown probe stays unreachable.
      return {
        ok: false,
        status: null,
        reason: await networkReason(
          options.networkProbe,
          options.networkProbeTimeoutMs,
        ),
      };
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
      // not a usable answer. Same split as a thrown fetch: only the phone's
      // own state can tell the two causes apart.
      return {
        ok: false,
        status: res.status,
        reason: await networkReason(
          options.networkProbe,
          options.networkProbeTimeoutMs,
        ),
      };
    }
  } finally {
    // The timer bounds the whole exchange — headers and body — and is cleared
    // only once the last read has settled (the `ui/src/api/client.ts` shape).
    clearTimeout(timer);
    outer?.removeEventListener("abort", forwardAbort);
  }
}


import type { CreateTaskRequest, Task } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";

export type TransportReason = "expired" | "rejected" | "offline" | "unreachable";

export type NetworkState = { isConnected?: boolean | null } | null | undefined;

/** Injected by tests; production uses `expo-network` (ADR 0036 §177). */
export type NetworkProbe = () => Promise<NetworkState>;

/** The probe is a courtesy, not a second request: it may not outlive this. */
export const NETWORK_PROBE_TIMEOUT_MS = 1_500;

async function readNetworkState(): Promise<NetworkState> {
  try {
    const network = require("expo-network") as typeof import("expo-network");
    return await network.getNetworkStateAsync();
  } catch {
    return null;
  }
}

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
      data?: unknown;
    };

export type ApiFetchOptions = {
  session?: Session | null;
  token?: string | null;
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  /** Tests inject their own; production uses the platform fetch. */
  fetchImpl?: typeof fetch;
  networkProbe?: NetworkProbe;
  /** Bound on the probe; tests shrink it, production keeps 1.5 s. */
  networkProbeTimeoutMs?: number;
  timeoutMs?: number;
  /** An outer cancellation, e.g. the screen that asked is gone. */
  signal?: AbortSignal;
};

/** Every request is bounded; a dead host maps to `unreachable`, not a hang. */
export const DEFAULT_TIMEOUT_MS = 15_000;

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

export function listTasksPath(limit = 20, query = ""): string {
  const base = `/api/tasks?page=1&limit=${limit}`;
  const term = query.trim();
  return term === "" ? base : `${base}&q=${encodeURIComponent(term)}`;
}

/** The project records that name the list's headings, as the console reads them. */
export const listProjectsPath = "/api/projects";

/** Turn a daemon QR link's one-time secret into a device token. */
export const pairingExchangePath = "/api/pairing/exchange";

export const pushDevicesPath = "/api/push/devices";

/** One registration row; the id is the node's, not the install id. */
export function pushDevicePath(id: string): string {
  return `${pushDevicesPath}/${encodeURIComponent(id)}`;
}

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
    clearTimeout(timer);
    outer?.removeEventListener("abort", forwardAbort);
  }
}

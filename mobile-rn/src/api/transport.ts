import type { CreateTaskRequest, Task } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";

export type TransportReason = "expired" | "rejected" | "offline" | "unreachable";

export type NetworkState = { isConnected?: boolean | null } | null | undefined;

export type NetworkProbe = () => Promise<NetworkState>;

export const NETWORK_PROBE_TIMEOUT_MS = 1_500;
export const DEFAULT_TIMEOUT_MS = 15_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function bounded<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work).catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readNetworkState(): Promise<NetworkState> {
  const network = require("expo-network") as typeof import("expo-network");
  return network.getNetworkStateAsync();
}

export async function phoneIsOffline(
  probe?: NetworkProbe,
  timeoutMs: number = NETWORK_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const state = await bounded<NetworkState>(
    () => (probe ?? readNetworkState)(),
    timeoutMs,
    null,
  );
  return state?.isConnected === false;
}

export function isDisconnected(reason: TransportReason | null | undefined): boolean {
  return reason === "offline" || reason === "unreachable";
}

export function transportReasonKey(
  reason: TransportReason | null | undefined,
  options: { fallback?: string; unreachable?: string } = {},
): string {
  switch (reason) {
    case "expired":
      return "pairing.expired";
    case "rejected":
      return "pairing.rejected";
    case "offline":
      return "pairing.deviceOffline";
    case "unreachable":
      return options.unreachable ?? "pairing.unreachable";
    default:
      return options.fallback ?? "pairing.unreachable";
  }
}

async function networkReason(
  probe?: NetworkProbe,
  timeoutMs?: number,
): Promise<TransportReason> {
  return (await phoneIsOffline(probe, timeoutMs)) ? "offline" : "unreachable";
}

export type TransportResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number | null; reason: TransportReason; data?: unknown };

export type ApiFetchOptions = {
  session?: Session | null;
  token?: string | null;
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
  networkProbe?: NetworkProbe;
  networkProbeTimeoutMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export function authInit(
  headers: Record<string, string>,
  session?: Session | null,
  token?: string | null,
  credentials?: RequestCredentials,
): { headers: Record<string, string>; credentials?: RequestCredentials } {
  const out = { ...headers };
  if (session?.kind === "node") out.Authorization = `Bearer ${session.token}`;
  else if (session == null && token) out.Authorization = `Bearer ${token}`;
  const resolved = credentials ?? (session?.kind === "hub" ? "include" : undefined);
  return resolved === undefined ? { headers: out } : { headers: out, credentials: resolved };
}

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const rejectNow = (): void => reject(new Error("aborted"));
    if (signal.aborted) rejectNow();
    else signal.addEventListener("abort", rejectNow, { once: true });
  });
}

export function apiUrl(origin: string, path: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export function listTasksPath(limit = 20, query = ""): string {
  const base = `/api/tasks?page=1&limit=${limit}`;
  const term = query.trim();
  return term === "" ? base : `${base}&q=${encodeURIComponent(term)}`;
}

export const listProjectsPath = "/api/projects";
export const pairingExchangePath = "/api/pairing/exchange";
export const pushDevicesPath = "/api/push/devices";
export const createTaskPath = "/api/tasks";

export function pushDevicePath(id: string): string {
  return `${pushDevicesPath}/${encodeURIComponent(id)}`;
}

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
  const auth = authInit(
    { Accept: "application/json", ...options.headers },
    options.session,
    options.token,
    options.credentials,
  );
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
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
        ...auth,
        body: options.body,
        signal: controller.signal,
      });
    } catch {
      return {
        ok: false,
        status: null,
        reason: await networkReason(options.networkProbe, options.networkProbeTimeoutMs),
      };
    }

    if (!res.ok) {
      const status = res.status;
      const reason: TransportReason =
        status === 401 ? "expired" : status >= 500 ? "unreachable" : "rejected";
      let data: unknown;
      try {
        data = await Promise.race([res.json(), aborted(controller.signal)]);
      } catch {
        data = undefined;
      }
      return data === undefined ? { ok: false, status, reason } : { ok: false, status, reason, data };
    }
    if (res.status === 204) return { ok: true, status: 204, data: undefined as T };
    try {
      const data = (await Promise.race([res.json(), aborted(controller.signal)])) as T;
      return { ok: true, status: res.status, data };
    } catch {
      return {
        ok: false,
        status: res.status,
        reason: await networkReason(options.networkProbe, options.networkProbeTimeoutMs),
      };
    }
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", forwardAbort);
  }
}

import type { Task } from "@ui/api/contract";
import { DEFAULT_TIMEOUT_MS, apiFetch, isDisconnected, isRecord, listTasksPath, pairingExchangePath, type NetworkProbe } from "../api/transport";
import { parsePairingLink, redactToken } from "./pairingLink";
import { clearSession, readSession, secureStoreBackend, writeSession, type SecureBackend, type Session } from "./tokenStore";

export type PairingReason = "none" | "expired" | "rejected" | "offline" | "unreachable";
export const PAIRING_DEADLINE_MS = 20_000;
export const BOOT_DECISION_DEADLINE_MS = DEFAULT_TIMEOUT_MS;
export type AppRoute = "pairing" | "list";
export type AppState = { route: AppRoute; reason: PairingReason; origin: string | null; tasks: Task[]; display: string | null };
export type PairingOptions = {
  store?: SecureBackend;
  fetchImpl?: typeof fetch;
  networkProbe?: NetworkProbe;
  deadlineMs?: number;
  bootDeadlineMs?: number;
};
export type Pairing = {
  pairWithLink(raw: string): Promise<AppState>;
  resume(): Promise<AppState>;
  bootRoute(): Promise<AppState>;
  startRoute(): Promise<AppState>;
  clearRetired(): void;
};

async function raceDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const settled = await Promise.race([
      work,
      new Promise<"deadline">((resolve) => {
        timer = setTimeout(() => resolve("deadline"), ms);
      }),
    ]);
    return settled === "deadline" ? onTimeout() : settled;
  } finally {
    clearTimeout(timer);
  }
}

export function createPairing(options: PairingOptions = {}): Pairing {
  let retired = false;
  let lastDisplay: string | null = null;
  let lastOrigin: string | null = null;
  let tasks: Task[] = [];
  let flowId = 0;
  let current: AppState = { route: "pairing", reason: "none", origin: null, tasks: [], display: null };

  const backend = async (): Promise<SecureBackend> => options.store ?? (await secureStoreBackend());
  const setState = (route: AppRoute, reason: PairingReason, origin: string | null, read: Task[]): AppState => {
    current = { route, reason, origin, tasks: read, display: lastDisplay };
    return current;
  };

  async function retireExpired(origin: string | null, myFlow: number): Promise<AppState> {
    const store = await backend();
    if (myFlow !== flowId) return current;
    retired = true;
    tasks = [];
    await clearSession(store);
    return myFlow === flowId ? setState("pairing", "expired", origin, []) : current;
  }

  async function exchangeOnce(
    origin: string,
    secret: string,
    recovery: boolean,
    signal: AbortSignal,
  ): Promise<{ token: string | null; reason: PairingReason }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (recovery) headers["X-Kin-Pairing-Recovery"] = "1";
    const result = await apiFetch<unknown>(origin, pairingExchangePath, {
      method: "POST",
      headers,
      body: JSON.stringify({ secret }),
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
      signal,
    });
    if (!result.ok) return { token: null, reason: result.reason };
    const token = isRecord(result.data) && typeof result.data.token === "string" && result.data.token !== "" ? result.data.token : null;
    return { token, reason: "rejected" };
  }

  async function exchangeSecret(origin: string, secret: string, signal: AbortSignal): Promise<{ token: string } | { reason: PairingReason }> {
    const first = await exchangeOnce(origin, secret, false, signal);
    if (first.token !== null) return { token: first.token };
    const recovered = await exchangeOnce(origin, secret, true, signal);
    return recovered.token !== null ? { token: recovered.token } : { reason: first.reason };
  }

  async function readList(session: Session, myFlow: number): Promise<AppState> {
    const result = await apiFetch<Task[]>(session.origin, listTasksPath(), {
      session,
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
    });
    if (myFlow !== flowId) return current;
    lastOrigin = session.origin;
    if (result.ok) {
      tasks = result.data;
      return setState("list", "none", session.origin, result.data);
    }
    if (result.reason === "expired") return retireExpired(session.origin, myFlow);
    return setState("list", isDisconnected(result.reason) ? result.reason : "rejected", session.origin, tasks);
  }

  async function pairWithLink(raw: string): Promise<AppState> {
    const myFlow = ++flowId;
    lastDisplay = redactToken(raw);
    const parsed = parsePairingLink(raw);
    if (!parsed.ok || parsed.link.origin === null) {
      lastOrigin = null;
      tasks = [];
      return setState("pairing", "rejected", null, []);
    }
    const { origin, pairing: oneTime, display } = parsed.link;
    lastDisplay = display;
    lastOrigin = origin;
    retired = false;

    const controller = new AbortController();
    const attempt = (async (): Promise<AppState> => {
      let token = parsed.link.token;
      if (oneTime) {
        const exchanged = await exchangeSecret(origin, token, controller.signal);
        if (myFlow !== flowId) return current;
        if (!("token" in exchanged)) {
          tasks = [];
          return setState("pairing", exchanged.reason, origin, []);
        }
        token = exchanged.token;
      }
      const result = await apiFetch<Task[]>(origin, listTasksPath(), {
        token,
        fetchImpl: options.fetchImpl,
        networkProbe: options.networkProbe,
        signal: controller.signal,
      });
      if (myFlow !== flowId) return current;
      if (result.ok) {
        const store = await backend();
        if (myFlow !== flowId) return current;
        await writeSession({ kind: "node", origin, token }, store);
        if (myFlow !== flowId) return current;
        tasks = result.data;
        return setState("list", "none", origin, result.data);
      }
      if (result.reason === "expired") return retireExpired(origin, myFlow);
      tasks = [];
      return setState("pairing", result.reason, origin, []);
    })();

    return raceDeadline(attempt, options.deadlineMs ?? PAIRING_DEADLINE_MS, () => {
      controller.abort();
      if (myFlow !== flowId) return current;
      flowId += 1;
      tasks = [];
      return setState("pairing", "unreachable", origin, []);
    });
  }

  async function bootRoute(): Promise<AppState> {
    const myFlow = ++flowId;
    const store = await backend();
    if (myFlow !== flowId) return current;
    const answer = (async (): Promise<AppState> => {
      if (retired) return setState("pairing", "expired", lastOrigin, []);
      const session = await readSession(store);
      if (myFlow !== flowId) return current;
      if (session === null) return setState("pairing", "none", lastOrigin, []);
      lastOrigin = session.origin;
      return setState("list", "none", session.origin, []);
    })();
    return raceDeadline(answer, options.bootDeadlineMs ?? BOOT_DECISION_DEADLINE_MS, () => {
      if (myFlow !== flowId) return current;
      flowId += 1;
      return setState("pairing", "none", lastOrigin, []);
    });
  }

  async function resume(): Promise<AppState> {
    const myFlow = ++flowId;
    const store = await backend();
    if (myFlow !== flowId) return current;
    if (retired) {
      await clearSession(store);
      return myFlow === flowId ? setState("pairing", "expired", lastOrigin, []) : current;
    }
    const session = await readSession(store);
    if (myFlow !== flowId) return current;
    return session === null ? setState("pairing", "none", lastOrigin, []) : readList(session, myFlow);
  }

  return {
    pairWithLink,
    resume,
    bootRoute,
    startRoute: resume,
    clearRetired: () => {
      retired = false;
    },
  };
}

export const pairing = createPairing();

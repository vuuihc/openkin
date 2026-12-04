import type { Task } from "@ui/api/contract";
import {
  DEFAULT_TIMEOUT_MS,
  apiFetch,
  isDisconnected,
  listTasksPath,
  pairingExchangePath,
  type NetworkProbe,
} from "../api/transport";
import { parsePairingLink, redactToken } from "./pairingLink";
import {
  clearSession,
  readSession,
  secureStoreBackend,
  writeSession,
  type SecureBackend,
  type Session,
} from "./tokenStore";

export type PairingReason =
  | "none"
  | "expired"
  | "rejected"
  | "offline"
  | "unreachable";

export const PAIRING_DEADLINE_MS = 20_000;

export const BOOT_DECISION_DEADLINE_MS = DEFAULT_TIMEOUT_MS;

export type AppRoute = "pairing" | "list";

export type AppState = {
  route: AppRoute;
  reason: PairingReason;
  /** The node this phone is paired with, for display and retry. */
  origin: string | null;
  /** The first list read's tasks; empty until a read succeeds. */
  tasks: Task[];
  /** Origin-only text of the typed link, kept so a retry needs no retyping. */
  display: string | null;
};

export type PairingOptions = {
  /** Tests inject an in-memory Keychain stand-in. */
  store?: SecureBackend;
  /** Tests inject a recording fetch. */
  fetchImpl?: typeof fetch;
  /** Tests inject the phone's connectivity; production uses expo-network. */
  networkProbe?: NetworkProbe;
  /** Tests shrink the whole-attempt bound so a stalled host settles fast. */
  deadlineMs?: number;
  /** Tests shrink the boot decision's Keychain bound so a wedged read settles fast. */
  bootDeadlineMs?: number;
};

export type Pairing = {
  pairWithLink(raw: string): Promise<AppState>;
  resume(): Promise<AppState>;
  bootRoute(): Promise<AppState>;
  /** The authoritative resume: re-reads the node and moves the route when it must. */
  startRoute(): Promise<AppState>;
  clearRetired(): void;
};

export function createPairing(options: PairingOptions = {}): Pairing {
  let retired = false;
  let lastDisplay: string | null = null;
  let lastOrigin: string | null = null;
  let tasks: Task[] = [];
  let flowId = 0;
  let current: AppState = {
    route: "pairing",
    reason: "none",
    origin: null,
    tasks: [],
    display: null,
  };

  async function backend(): Promise<SecureBackend> {
    return options.store ?? (await secureStoreBackend());
  }

  function state(
    route: AppRoute,
    reason: PairingReason,
    origin: string | null,
    read: Task[],
  ): AppState {
    current = { route, reason, origin, tasks: read, display: lastDisplay };
    return current;
  }

  /** One `POST /api/pairing/exchange`: the device token, or why there is none. */
  async function exchangeOnce(
    origin: string,
    secret: string,
    recovery: boolean,
    signal: AbortSignal,
  ): Promise<{ token: string | null; reason: PairingReason }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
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
    const body = result.data;
    const token =
      body !== null &&
      typeof body === "object" &&
      "token" in body &&
      typeof (body as { token: unknown }).token === "string" &&
      (body as { token: string }).token !== ""
        ? (body as { token: string }).token
        : null;
    // A 2xx without a usable token is a refusal, not a pairing.
    return { token, reason: "rejected" };
  }

  async function exchangeSecret(
    origin: string,
    secret: string,
    signal: AbortSignal,
  ): Promise<{ token: string } | { reason: PairingReason }> {
    const first = await exchangeOnce(origin, secret, false, signal);
    if (first.token !== null) return { token: first.token };
    const recovered = await exchangeOnce(origin, secret, true, signal);
    if (recovered.token !== null) return { token: recovered.token };
    return { reason: first.reason };
  }

  async function readList(
    session: Session,
    myFlow: number,
  ): Promise<AppState> {
    const result = await apiFetch<Task[]>(session.origin, listTasksPath(), {
      session,
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
    });
    if (myFlow !== flowId) return current;

    lastOrigin = session.origin;
    if (result.ok) {
      tasks = result.data;
      return state("list", "none", session.origin, result.data);
    }
    if (result.reason === "expired") {
      const store = await backend();
      if (myFlow !== flowId) return current;
      retired = true;
      tasks = [];
      await clearSession(store);
      if (myFlow !== flowId) return current;
      return state("pairing", "expired", session.origin, []);
    }
    if (isDisconnected(result.reason)) {
      return state("list", result.reason, session.origin, tasks);
    }
    return state("list", "rejected", session.origin, tasks);
  }

  async function pairWithLink(raw: string): Promise<AppState> {
    const myFlow = ++flowId;
    lastDisplay = redactToken(raw);
    const parsed = parsePairingLink(raw);
    if (!parsed.ok || parsed.link.origin === null) {
      lastOrigin = null;
      tasks = [];
      return state("pairing", "rejected", null, []);
    }

    const { origin, pairing: oneTime, display } = parsed.link;
    lastDisplay = display;
    lastOrigin = origin;
    retired = false;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("deadline");
      }, options.deadlineMs ?? PAIRING_DEADLINE_MS);
    });

    const attempt = (async (): Promise<AppState> => {
      let token = parsed.link.token;
      if (oneTime) {
        const exchanged = await exchangeSecret(origin, token, controller.signal);
        if (myFlow !== flowId) return current;
        if (!("token" in exchanged)) {
          tasks = [];
          return state("pairing", exchanged.reason, origin, []);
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
        return state("list", "none", origin, result.data);
      }
      if (result.reason === "expired") {
        const store = await backend();
        if (myFlow !== flowId) return current;
        retired = true;
        tasks = [];
        await clearSession(store);
        if (myFlow !== flowId) return current;
        return state("pairing", "expired", origin, []);
      }
      tasks = [];
      return state("pairing", result.reason, origin, []);
    })();

    try {
      const settled = await Promise.race([attempt, deadline]);
      if (settled !== "deadline") return settled;
    } finally {
      clearTimeout(timer);
    }

    if (myFlow !== flowId) return current;
    flowId += 1;
    tasks = [];
    return state("pairing", "unreachable", origin, []);
  }

  async function bootRoute(): Promise<AppState> {
    const myFlow = ++flowId;
    const store = await backend();
    if (myFlow !== flowId) return current;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(
        () => resolve("deadline"),
        options.bootDeadlineMs ?? BOOT_DECISION_DEADLINE_MS,
      );
    });

    const answer = (async (): Promise<AppState> => {
      if (retired) {
        return state("pairing", "expired", lastOrigin, []);
      }
      const session = await readSession(store);
      if (myFlow !== flowId) return current;
      if (session === null) {
        return state("pairing", "none", lastOrigin, []);
      }
      lastOrigin = session.origin;
      return state("list", "none", session.origin, []);
    })();

    try {
      const settled = await Promise.race([answer, deadline]);
      if (settled !== "deadline") return settled;
    } finally {
      clearTimeout(timer);
    }

    if (myFlow !== flowId) return current;
    flowId += 1;
    return state("pairing", "none", lastOrigin, []);
  }

  async function resume(): Promise<AppState> {
    const myFlow = ++flowId;
    const store = await backend();
    if (myFlow !== flowId) return current;
    if (retired) {
      await clearSession(store);
      if (myFlow !== flowId) return current;
      return state("pairing", "expired", lastOrigin, []);
    }
    const session = await readSession(store);
    if (myFlow !== flowId) return current;
    if (session === null) {
      return state("pairing", "none", lastOrigin, []);
    }
    return readList(session, myFlow);
  }

  function clearRetired(): void {
    retired = false;
  }

  return { pairWithLink, resume, bootRoute, startRoute: resume, clearRetired };
}

/** The app-wide instance. R2b's pairing screen and list route use this. */
export const pairing = createPairing();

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

/**
 * KIN-MOBILE-001 R2 — pairing and the first list read.
 *
 * The headless half of the signed R2 row. It returns stable reason codes
 * (`none` / `expired` / `rejected` / `unreachable`) and never a sentence: R2b
 * maps them to the shared i18n catalogue. The token is written to the Keychain
 * only after the node has accepted it, and a 401 retires it for good until the
 * owner pairs again.
 */

export type PairingReason =
  | "none"
  | "expired"
  | "rejected"
  | "offline"
  | "unreachable";

/**
 * One bound on the whole pairing attempt (AGENTS.md §13). The transport bounds
 * each request at 15 s, but the exchange stacks two of them and a body that
 * stalls after its headers is not covered at all; without this deadline a
 * re-pair can leave the connect screen spinning for 30 s or forever.
 */
export const PAIRING_DEADLINE_MS = 20_000;

/**
 * The ceiling on the boot decision's Keychain read (AGENTS.md §13). The
 * Keychain is a local call and normally answers in milliseconds; the only
 * other wait the boot path may ever stack is one node request, which the
 * transport already bounds at 15 s. A boot decision that outlived one full
 * request bound is indistinguishable from a hung splash, so the same 15 s is
 * the ceiling, not a second, longer one on top (AGENTS.md §30).
 */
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
  /**
   * The boot decision: where the next frame starts, from the Keychain alone.
   *
   * It exists beside `resume` because the two waits are different facts. The
   * Keychain answers in milliseconds; the node may not answer for seconds,
   * and a cold start must not hold the first frame on it. Expiry is a later
   * fact too: this never calls the node, so a token the node would reject
   * still boots to the list shell, and the authoritative `resume` retires it
   * and clears the Keychain afterwards.
   */
  bootRoute(): Promise<AppState>;
  /** The authoritative resume: re-reads the node and moves the route when it must. */
  startRoute(): Promise<AppState>;
  /**
   * A successful Hub sign-in is a fresh credential; a node token retired
   * before it must not bounce the next boot back to `/pair?reason=expired`.
   */
  clearRetired(): void;
};

export function createPairing(options: PairingOptions = {}): Pairing {
  // A rejected token is dead until the owner pairs again: resume never retries
  // it on its own, even if a stale entry survives a crash.
  let retired = false;
  let lastDisplay: string | null = null;
  let lastOrigin: string | null = null;
  let tasks: Task[] = [];
  // Every call takes a generation before its first await. A call that lands
  // after a newer one started must not touch shared state or the Keychain:
  // a late 401 from an older pairing may not retire a newer valid session
  // (AGENTS.md §11).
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

  /**
   * A daemon QR link's token is a one-time secret, not a device token. Exchange
   * it once; retry once with the recovery header, because the node may have
   * committed the device and lost its response (the same fallback the web
   * client uses in `ui/src/api/client.ts`).
   */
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
      // The token is still good; the network is not answering. Keep the cached
      // rows so the list surface can stay readable while disconnected, and
      // report the cause the transport settled on (offline or unreachable).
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

    // One abort for the whole attempt: both exchange calls and the list read
    // share it, so the recovery retry cannot stack a second request bound on
    // top of the first (the 30 s spinner this row removes).
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"deadline">((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve("deadline");
      }, options.deadlineMs ?? PAIRING_DEADLINE_MS);
    });

    const attempt = (async (): Promise<AppState> => {
      // A QR link carries a one-time secret; only the exchange yields the device
      // token the API accepts. A plain `?token=` link already carries one.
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
      // An unproven token is never persisted: the owner keeps the typed link and
      // can retry, and the app stays on the pairing entry.
      tasks = [];
      return state("pairing", result.reason, origin, []);
    })();

    try {
      const settled = await Promise.race([attempt, deadline]);
      if (settled !== "deadline") return settled;
    } finally {
      clearTimeout(timer);
    }

    // A newer flow already owns the state: leave it untouched. Otherwise
    // retire this generation, so a late answer after the deadline cannot
    // write the Keychain or repaint the settled screen (AGENTS.md §11).
    if (myFlow !== flowId) return current;
    flowId += 1;
    tasks = [];
    return state("pairing", "unreachable", origin, []);
  }

  /**
   * The boot decision from the Keychain alone: the list shell when an entry
   * exists, the pairing entry when none does. It never calls `apiFetch` and
   * therefore never waits on the node (the seconds the splash used to spend);
   * whether the token is still accepted is `resume`'s answer, taken after the
   * first frame.
   *
   * The read is bounded (BOOT_DECISION_DEADLINE_MS): a wedged platform call
   * must not pin the splash forever, and a deadline retires this generation so
   * the late answer cannot repaint the pairing entry it settled on (AGENTS.md
   * §11 / §13).
   */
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
      // A token retired earlier in this run is already known dead; do not let
      // a stale entry boot the list back to `/pair?reason=expired` (the same
      // answer `resume` gives, without the Keychain clear it owns).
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

    // The Keychain never answered. Retire this generation, so the late read
    // cannot repaint the pairing entry this deadline just settled on.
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

  /**
   * Forget a retired node token. A Hub sign-in writes a different session, and
   * the next `startRoute` must read it instead of replaying the old expiry.
   */
  function clearRetired(): void {
    retired = false;
  }

  return { pairWithLink, resume, bootRoute, startRoute: resume, clearRetired };
}

/** The app-wide instance. R2b's pairing screen and list route use this. */
export const pairing = createPairing();

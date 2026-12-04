import type { AuthErrorCode } from "./accountGate";
import type { LoginVisit } from "./loginLink";
import type { AccountState } from "../store/appStore";

export const LINK_EXCHANGE_DEADLINE_MS = 1500;

export type LinkExchangeDeps = {
  /** The one-time token from the URL fragment. */
  token: string;
  /** POST the token. A rejection is an answer: it keeps its own code. */
  exchange: (token: string) => Promise<void>;
  boot: () => Promise<void>;
  /** Report the one failure the console should show. Called at most once. */
  onFailed: (code: AuthErrorCode, message?: string) => void;
  /** Ask the Hub who the visitor is now, after a late success. */
  reprobe: () => Promise<AccountState>;
  /** Open the gate for a session that arrived after the console did. */
  setAuthOk: () => void;
  /** Remove one-time credentials from the address bar. */
  cleanVisitCredentials: () => void;
  /** Drop the timeout message once a late success makes it false. */
  clearAuthErrorFromURL: () => void;
  deadlineMs?: number;
};

/** What the entry point should do with the sign-in link this visit carries. */
export type LinkVisitPlan =
  { kind: "none" } | { kind: "malformed" } | { kind: "exchange"; token: string };

export function linkVisitPlan(visit: LoginVisit | null): LinkVisitPlan {
  if (!visit) return { kind: "none" };
  if (visit.malformed) return { kind: "malformed" };
  return { kind: "exchange", token: visit.token };
}

type ExchangeOutcome = { ok: true } | { ok: false; code: AuthErrorCode; message: string };

function outcomeOf(exchange: Promise<void>): Promise<ExchangeOutcome> {
  return exchange.then(
    () => ({ ok: true }) as const,
    (err: unknown) => {
      const code = (err as { code?: unknown } | null)?.code;
      return {
        ok: false,
        code: typeof code === "string" ? (code as AuthErrorCode) : "sign_in_failed",
        message: err instanceof Error ? err.message : "",
      } as const;
    },
  );
}

type Bounded<T> = { answered: true; value: T } | { answered: false };

/** The answer if it lands within the deadline, otherwise "too late". */
function settlesWithin<T>(work: Promise<T>, deadlineMs: number): Promise<Bounded<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ answered: false }), deadlineMs);
    work.then((value) => {
      clearTimeout(timer);
      resolve({ answered: true, value });
    });
  });
}

export async function linkExchange(deps: LinkExchangeDeps): Promise<void> {
  const outcome = outcomeOf(deps.exchange(deps.token));
  const bounded = await settlesWithin(outcome, deps.deadlineMs ?? LINK_EXCHANGE_DEADLINE_MS);

  if (bounded.answered) {
    if (!bounded.value.ok) deps.onFailed(bounded.value.code, bounded.value.message);
    await deps.boot();
    return;
  }

  deps.onFailed("login_link_timeout");
  await deps.boot();

  const late = await outcome;
  if (!late.ok) return;
  const state = await deps.reprobe().catch(() => null);
  if (!state?.authenticated) return;
  deps.cleanVisitCredentials();
  deps.clearAuthErrorFromURL();
  deps.setAuthOk();
}

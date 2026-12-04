import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkExchange, linkVisitPlan, LINK_EXCHANGE_DEADLINE_MS, type LinkExchangeDeps } from "./linkExchange";
import { loginVisit } from "./loginLink";
import type { AuthErrorCode } from "./accountGate";
import type { AccountState } from "../store/appStore";

const TOKEN = "ab".repeat(32);
const SIGNED_IN: AccountState = {
  enabled: true, authenticated: true, needsBootstrap: false, claimable: false,
  providers: [{ id: "password", label: "password", kind: "password" }], identities: [], linked: [],
};

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness(over: { exchange?: (token: string) => Promise<void>; reprobe?: () => Promise<AccountState> } = {}) {
  let session = false;
  const order: string[] = [];
  const push = (s: string) => () => { order.push(s); };
  const render = vi.fn(push("render"));
  const deps: LinkExchangeDeps = {
    token: TOKEN,
    exchange: vi.fn((t) => { order.push("exchange"); return (over.exchange ? over.exchange(t) : Promise.resolve()).then(() => { session = true; }); }),
    boot: vi.fn(async () => { order.push(session ? "boot:signed-in" : "boot:signed-out"); render(); }),
    onFailed: vi.fn((code: AuthErrorCode, message = "") => { order.push(message ? `failed:${code}:${message}` : `failed:${code}`); }),
    reprobe: vi.fn(async () => { order.push("reprobe"); return over.reprobe ? await over.reprobe() : SIGNED_IN; }),
    setAuthOk: vi.fn(push("auth-ok")),
    cleanVisitCredentials: vi.fn(push("clean")),
    clearAuthErrorFromURL: vi.fn(push("clear-error")),
  };
  return { deps, order, render };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("linkExchange", () => {
  it("renders at deadline when unanswered, or waits for in-time success/rejection", async () => {
    const stalled = harness({ exchange: () => new Promise<void>(() => {}) });
    void linkExchange(stalled.deps);
    await vi.advanceTimersByTimeAsync(LINK_EXCHANGE_DEADLINE_MS - 1);
    expect(stalled.render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stalled.order).toEqual(["exchange", "failed:login_link_timeout", "boot:signed-out", "render"]);

    const ex = deferred<undefined>();
    const timely = harness({ exchange: () => ex.promise });
    const runTimely = linkExchange(timely.deps);
    await vi.advanceTimersByTimeAsync(20);
    expect(timely.deps.boot).not.toHaveBeenCalled();
    ex.resolve(undefined);
    await runTimely;
    await vi.advanceTimersByTimeAsync(LINK_EXCHANGE_DEADLINE_MS * 2);
    expect(timely.order).toEqual(["exchange", "boot:signed-in", "render"]);

    const err = Object.assign(new Error("this link is gone"), { code: "login_link_invalid" });
    const rejected = harness({ exchange: () => Promise.reject(err) });
    await linkExchange(rejected.deps);
    await vi.advanceTimersByTimeAsync(LINK_EXCHANGE_DEADLINE_MS * 2);
    expect(rejected.order).toEqual(["exchange", "failed:login_link_invalid:this link is gone", "boot:signed-out", "render"]);
  });

  it("re-probes on late success after deadline, ignores late failure, and plans visits", async () => {
    const exOk = deferred<undefined>();
    const ok = harness({ exchange: () => exOk.promise });
    const runOk = linkExchange(ok.deps);
    await vi.advanceTimersByTimeAsync(LINK_EXCHANGE_DEADLINE_MS);
    expect(ok.deps.reprobe).not.toHaveBeenCalled();
    exOk.resolve(undefined);
    await runOk;
    expect(ok.order).toEqual(["exchange", "failed:login_link_timeout", "boot:signed-out", "render", "reprobe", "clean", "clear-error", "auth-ok"]);

    const exErr = deferred<undefined>();
    const err = harness({ exchange: () => exErr.promise });
    const runErr = linkExchange(err.deps);
    await vi.advanceTimersByTimeAsync(LINK_EXCHANGE_DEADLINE_MS);
    exErr.reject(Object.assign(new Error("gone"), { code: "login_link_invalid" }));
    await runErr;
    expect(err.order).toEqual(["exchange", "failed:login_link_timeout", "boot:signed-out", "render"]);

    const visit = loginVisit("#login=truncated");
    expect(visit).toEqual({ token: "", malformed: true });
    expect([linkVisitPlan(visit), linkVisitPlan(null), linkVisitPlan({ token: TOKEN, malformed: false })]).toEqual([
      { kind: "malformed" },
      { kind: "none" },
      { kind: "exchange", token: TOKEN },
    ]);
  });
});

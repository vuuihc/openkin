import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootProbe, PRE_RENDER_DEADLINE_MS, type BootProbeDeps } from "./bootProbe";
import type { AccountState } from "../store/appStore";

const HUB: AccountState = {
  enabled: true, authenticated: false, needsBootstrap: false, claimable: false,
  providers: [{ id: "password", label: "password", kind: "password" }], identities: [], linked: [],
};

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function harness(over: Partial<BootProbeDeps> = {}) {
  const order: string[] = [];
  const push = (s: string) => () => { order.push(s); };
  const deps: BootProbeDeps = {
    probe: new Promise<AccountState>(() => {}),
    render: vi.fn(push("render")),
    setAuthOk: vi.fn(push("auth-ok")),
    applyVisitGate: vi.fn(push("gate")),
    cleanVisitCredentials: vi.fn(),
    endUnanswered: vi.fn(push("unanswered-end")),
    hasDeviceToken: () => false,
    clearAuthErrorFromURL: vi.fn(),
    ...over,
  };
  return { deps, order };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("bootProbe", () => {
  it("renders at deadline when unanswered, then applies late signed-out verdict once", async () => {
    const probe = deferred<AccountState>();
    const h = harness({ probe: probe.promise });
    const run = bootProbe(h.deps);
    await vi.advanceTimersByTimeAsync(PRE_RENDER_DEADLINE_MS);
    expect(h.order).toEqual(["auth-ok", "render"]);
    expect(h.deps.applyVisitGate).not.toHaveBeenCalled();
    expect(h.deps.endUnanswered).not.toHaveBeenCalled();

    probe.resolve(HUB);
    await run;
    expect(h.deps.endUnanswered).toHaveBeenCalledTimes(1);
    expect(h.deps.applyVisitGate).toHaveBeenCalledTimes(1);
    expect(h.deps.render).toHaveBeenCalledTimes(1);
    expect(h.deps.setAuthOk).toHaveBeenCalledTimes(1);
  });

  it("decides before render on fast probe or error fallback", async () => {
    const fastProbe = deferred<AccountState>();
    const fast = harness({ probe: fastProbe.promise });
    const runFast = bootProbe(fast.deps);
    await vi.advanceTimersByTimeAsync(100);
    fastProbe.resolve(HUB);
    await runFast;
    await vi.advanceTimersByTimeAsync(PRE_RENDER_DEADLINE_MS * 2);
    expect(fast.order).toEqual(["unanswered-end", "gate", "render"]);
    expect(fast.deps.setAuthOk).not.toHaveBeenCalled();

    const errProbe = deferred<AccountState>();
    const err = harness({ probe: errProbe.promise });
    const runErr = bootProbe(err.deps);
    errProbe.reject(new Error("unreachable"));
    await runErr;
    expect(err.order).toEqual(["unanswered-end", "gate", "render"]);
    expect(err.deps.clearAuthErrorFromURL).not.toHaveBeenCalled();
  });

  it("handles late authenticated verdict and device-token open gate without re-rendering", async () => {
    const authProbe = deferred<AccountState>();
    const auth = harness({ probe: authProbe.promise });
    const runAuth = bootProbe(auth.deps);
    await vi.advanceTimersByTimeAsync(PRE_RENDER_DEADLINE_MS);
    authProbe.resolve({ ...HUB, authenticated: true });
    await runAuth;
    expect(auth.deps.render).toHaveBeenCalledTimes(1);
    expect(auth.deps.applyVisitGate).not.toHaveBeenCalled();
    expect(auth.deps.cleanVisitCredentials).toHaveBeenCalledTimes(1);
    expect(auth.deps.setAuthOk).toHaveBeenCalledTimes(2);

    const tokProbe = deferred<AccountState>();
    const tok = harness({ probe: tokProbe.promise, hasDeviceToken: () => true });
    const runTok = bootProbe(tok.deps);
    await vi.advanceTimersByTimeAsync(PRE_RENDER_DEADLINE_MS);
    expect(tok.deps.cleanVisitCredentials).toHaveBeenCalledTimes(1);
    tokProbe.resolve(HUB);
    await runTok;
    expect(tok.deps.applyVisitGate).not.toHaveBeenCalled();
    expect(tok.deps.render).toHaveBeenCalledTimes(1);
  });
});

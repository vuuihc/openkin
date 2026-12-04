// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canLeaveScreen, isLeaveGuardArmed, resetLeaveGuard, runGuardedNavigation, scheduleLeaveGuardReconcile, setLeaveGuard } from "./leaveGuard";

const tick = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));
async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50; i += 1) {
    if (predicate()) return;
    await tick();
  }
  throw new Error("condition never became true");
}
const backWait = async (cond: () => boolean) => { window.history.back(); await until(cond); };

beforeEach(() => { resetLeaveGuard(); window.history.replaceState({ idx: 0 }, "", "/base"); window.history.pushState({ idx: 1 }, "", "/page"); });
afterEach(() => { resetLeaveGuard(); vi.restoreAllMocks(); });

describe("leave guard history entry", () => {
  it("arms while dirty, disarms on unregister, and silently releases after reset", async () => {
    const length = window.history.length;
    const unregister = setLeaveGuard(() => true, true);
    await tick();
    expect(window.history.state.kinLeaveGuard).toBeTruthy();
    expect([window.location.pathname, window.history.length, isLeaveGuardArmed()]).toEqual(["/page", length + 1, true]);

    unregister();
    await until(() => !window.history.state?.kinLeaveGuard);
    expect(window.location.pathname).toBe("/page");

    const canLeave = vi.fn(() => true);
    setLeaveGuard(canLeave, true);
    await tick();
    resetLeaveGuard();
    await backWait(() => window.location.pathname === "/page");
    expect(canLeave).not.toHaveBeenCalled();
  });

  it("blocks Back when refused and leaves once allowed", async () => {
    let allowed = false;
    const canLeave = vi.fn(() => allowed);
    setLeaveGuard(canLeave, true);
    await tick();
    const armed = window.history.state.kinLeaveGuard;

    await backWait(() => canLeave.mock.calls.length > 0);
    expect(window.location.pathname).toBe("/page");
    expect(window.history.state.kinLeaveGuard).toBeTruthy();
    expect(window.history.state.kinLeaveGuard).not.toBe(armed);

    allowed = true;
    await backWait(() => window.location.pathname === "/base");
  });
});

describe("same-pathname moves & guarded navigation", () => {
  it("re-arms after replaceState or pushState on the same pathname", async () => {
    let allowed = false;
    const canLeave = vi.fn(() => allowed);
    setLeaveGuard(canLeave, true);
    await tick();

    window.history.replaceState({ idx: window.history.state.idx, key: "rewritten" }, "", "/page?tab=b");
    expect(isLeaveGuardArmed()).toBe(false);
    scheduleLeaveGuardReconcile();
    await tick();
    expect(isLeaveGuardArmed()).toBe(true);

    await backWait(() => canLeave.mock.calls.length === 1);
    expect([window.location.search, isLeaveGuardArmed()]).toEqual(["?tab=b", true]);

    allowed = true;
    await backWait(() => window.location.pathname === "/page" && window.location.search === "");
    await until(() => isLeaveGuardArmed());

    allowed = false;
    window.history.pushState({ idx: window.history.state.idx + 1, key: "pushed" }, "", "/page?tab=c");
    scheduleLeaveGuardReconcile();
    await tick();
    await backWait(() => canLeave.mock.calls.length === 3);
    expect([window.location.search, isLeaveGuardArmed()]).toEqual(["?tab=c", true]);
  });

  it("re-arms after guarded navigation or allowed Back landing on another copy of this pathname", async () => {
    let allowed = true;
    const canLeave = vi.fn(() => allowed);
    setLeaveGuard(canLeave, true);
    await tick();

    expect(runGuardedNavigation(() => window.history.replaceState({ idx: window.history.state.idx }, "", "/page?tab=kept"))).toBe(true);
    await until(() => window.location.search === "?tab=kept" && isLeaveGuardArmed());
    allowed = false;
    await backWait(() => canLeave.mock.calls.length === 1);
    expect(window.location.search).toBe("?tab=kept");

    resetLeaveGuard();
    window.history.replaceState({ idx: 0 }, "", "/base");
    window.history.pushState({ idx: 1 }, "", "/page?tab=a");
    window.history.pushState({ idx: 2 }, "", "/page");
    allowed = true;
    const canLeave2 = vi.fn(() => allowed);
    setLeaveGuard(canLeave2, true);
    await tick();

    await backWait(() => canLeave2.mock.calls.length === 1 && isLeaveGuardArmed());
    expect(window.location.search).toBe("?tab=a");
    allowed = false;
    await backWait(() => canLeave2.mock.calls.length === 2);
    expect(window.location.search).toBe("?tab=a");
    allowed = true;
    await backWait(() => window.location.pathname === "/base");
  });

  it("blocks refused navigation, releases sentinel, prevents concurrent departures, and avoids leaking to next page", async () => {
    setLeaveGuard(() => false, true);
    const blocked = vi.fn();
    expect(runGuardedNavigation(blocked)).toBe(false);
    expect(blocked).not.toHaveBeenCalled();
    expect(canLeaveScreen()).toBe(false);

    setLeaveGuard(() => true, true);
    await tick();
    const seen: unknown[] = [];
    runGuardedNavigation(() => seen.push(window.history.state?.kinLeaveGuard));
    await until(() => seen.length === 1);
    expect(seen[0]).toBeUndefined();

    setLeaveGuard(() => true, true);
    await tick();
    const first = vi.fn();
    const second = vi.fn();
    expect(runGuardedNavigation(first)).toBe(true);
    expect(runGuardedNavigation(second)).toBe(false);
    await until(() => first.mock.calls.length === 1);
    await tick();
    expect(second).not.toHaveBeenCalled();

    const nextAsk = vi.fn(() => false);
    setLeaveGuard(nextAsk, true);
    await until(() => isLeaveGuardArmed());
    await backWait(() => nextAsk.mock.calls.length === 1);
    expect(first).toHaveBeenCalledTimes(1);
  });
});

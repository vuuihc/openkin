import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBootWindow } from "./boot-window.ts";

function fakeHost() {
  const calls: string[] = [];
  let window = false;
  const push = (entry: string) => { calls.push(entry); window = true; };
  return {
    calls,
    host: {
      hasWindow: () => window,
      showBoot: (p: string) => push(`boot:${p}`),
      showConsole: (p: string) => push(`console:${p}`),
      showBootFailure: (r: string) => push(`failure:${r}`),
      reveal: () => { calls.push("reveal"); },
    },
  };
}

describe("the window opens before the daemon answers", () => {
  it("a foreground launch shows the boot surface before the daemon answers", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    assert.deepEqual(calls, ["boot:/"]);
    assert.equal(calls.filter((c) => c.startsWith("console:")).length, 0);
    boot.settle("ready");
    assert.deepEqual(calls, ["boot:/", "console:/"]);
  });

  it("a background launch stays in the tray with no window", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start({ background: true });
    boot.settle("ready");
    assert.deepEqual(calls, []);
  });

  it("the console replaces the boot surface once, at the deep-link path", () => {
    const linked = fakeHost();
    const withLink = createBootWindow(linked.host);
    withLink.start({ deepLinkPath: "/tasks/abc?tab=log" });
    withLink.settle("ready");
    withLink.settle("ready");
    assert.deepEqual(linked.calls, ["boot:/tasks/abc?tab=log", "console:/tasks/abc?tab=log"]);

    const plain = fakeHost();
    const withoutLink = createBootWindow(plain.host);
    withoutLink.start();
    withoutLink.settle("ready");
    withoutLink.settle("ready");
    assert.deepEqual(plain.calls, ["boot:/", "console:/"]);
  });

  it("an unavailable daemon keeps the boot surface, and recovery swaps it in place", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    boot.settle("unavailable");
    assert.deepEqual(calls, ["boot:/"]);
    boot.settle("ready");
    boot.settle("ready");
    assert.deepEqual(calls, ["boot:/", "console:/"]);
  });

  it("a tray open during boot does not create a second window", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    boot.show("/");
    boot.show("/tasks/xyz");
    assert.equal(calls.filter((c) => c.startsWith("boot:")).length, 1);
    assert.equal(calls.filter((c) => c.startsWith("console:")).length, 0);
    boot.settle("ready");
    assert.deepEqual(calls, ["boot:/", "reveal", "reveal", "console:/tasks/xyz"]);
  });

  it("a retry that gives up swaps the boot surface for the failure page once", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    boot.settle("unavailable");
    boot.fail("crash");
    boot.fail("crash");
    assert.deepEqual(calls, ["boot:/", "failure:crash"]);
    assert.equal(calls.filter((c) => c.startsWith("console:")).length, 0);
    assert.equal(boot.phase, "failed");
  });

  it("a failure never replaces a ready console", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    boot.settle("ready");
    boot.fail("missing");
    assert.deepEqual(calls, ["boot:/", "console:/"]);
    assert.equal(boot.phase, "ready");
  });

  it("a recovery after the failure swaps in the console exactly once", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start();
    boot.fail("rival");
    boot.settle("ready");
    boot.settle("ready");
    assert.deepEqual(calls, ["boot:/", "failure:rival", "console:/"]);
    assert.equal(boot.phase, "ready");
  });

  it("a background launch that failed stays in the tray until asked", () => {
    const { calls, host } = fakeHost();
    const boot = createBootWindow(host);
    boot.start({ background: true });
    boot.fail("missing");
    assert.deepEqual(calls, []);
    assert.equal(boot.phase, "failed");
    boot.show();
    assert.deepEqual(calls, ["failure:missing"]);
    boot.show();
    assert.deepEqual(calls, ["failure:missing", "reveal"]);
  });
});

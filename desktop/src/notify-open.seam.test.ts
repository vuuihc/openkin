import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBootWindow } from "./boot-window.ts";
import { Notifier, type NotificationHandle, type NotificationOptions } from "./notifications.ts";
import type { NotifyEvent } from "./native-notifications.ts";

class FakeNotification {
  options: NotificationOptions;
  showCount = 0;
  private clickHandler?: () => void;
  constructor(options: NotificationOptions) { this.options = options; }
  on(event: string, listener: (...args: unknown[]) => void): void {
    if (event === "click") this.clickHandler = listener as () => void;
  }
  show(): void { this.showCount += 1; }
  close(): void {}
  emitClick(): void { this.clickHandler?.(); }
}

function shell() {
  const calls: string[] = [];
  let open = false;
  const push = (entry: string) => { calls.push(entry); open = true; };
  const boot = createBootWindow({
    hasWindow: () => open,
    showBoot: (p) => push(`boot:${p}`),
    showConsole: (p) => push(`console:${p}`),
    showBootFailure: (r) => push(`failure:${r}`),
    reveal: () => calls.push("reveal"),
  });
  const created: FakeNotification[] = [];
  const notifier = new Notifier(
    { openPath: (p) => boot.show(p), getToken: () => "test-token", origin: () => "http://127.0.0.1:7777" },
    {
      createNotification: (opts) => {
        const n = new FakeNotification(opts);
        created.push(n);
        return n as unknown as NotificationHandle;
      },
      isSupported: () => true,
      decideApproval: async () => ({}),
    },
  );
  return { boot, calls, closeWin: () => { open = false; }, created, notifier };
}

const completedTask: NotifyEvent = {
  kind: "task", id: "01ABC", url: "https://kin.example.com/tasks/01ABC",
  title: "Write the report — Completed", body: "Completed", task_id: "01ABC",
};

const tap = (created: FakeNotification[]) => {
  assert.equal(created.length, 1, "the banner was not shown");
  created[0]?.emitClick();
};

const consoles = (calls: string[]) => calls.filter((c) => c.startsWith("console:"));

describe("a notification click reaches the window", () => {
  it("ready with a window: the tap navigates the window that is open", () => {
    const { boot, calls, created, notifier } = shell();
    boot.start();
    boot.settle("ready");
    calls.length = 0;
    notifier.onNotify(completedTask);
    tap(created);
    assert.deepEqual(consoles(calls), ["console:/tasks/01ABC"]);
    assert.ok(!calls.includes("console:/sessions"));
  });

  it("ready with no window: a tap after close-to-tray reopens at the task", () => {
    const { boot, calls, closeWin, created, notifier } = shell();
    boot.start();
    boot.settle("ready");
    closeWin();
    calls.length = 0;
    notifier.onNotify(completedTask);
    tap(created);
    assert.deepEqual(calls, ["console:/tasks/01ABC"]);
  });

  it("booting: the tap waits for the daemon and lands on the task", () => {
    const { boot, calls, created, notifier } = shell();
    boot.start();
    calls.length = 0;
    notifier.onNotify(completedTask);
    tap(created);
    assert.deepEqual(consoles(calls), []);
    boot.settle("ready");
    assert.deepEqual(consoles(calls), ["console:/tasks/01ABC"]);
  });

  it("failed then recovered: the tap survives the failure page", () => {
    const { boot, calls, created, notifier } = shell();
    boot.start();
    boot.settle("unavailable");
    boot.fail("crash");
    calls.length = 0;
    notifier.onNotify(completedTask);
    tap(created);
    assert.deepEqual(consoles(calls), []);
    boot.settle("ready");
    assert.deepEqual(consoles(calls), ["console:/tasks/01ABC"]);
  });

  it("a banner with no link still opens the task it names", () => {
    const { boot, calls, created, notifier } = shell();
    boot.start();
    boot.settle("ready");
    calls.length = 0;
    notifier.onNotify({ ...completedTask, id: "01DEF", task_id: "01DEF", url: "" });
    tap(created);
    assert.deepEqual(calls, ["console:/tasks/01DEF"]);
  });
});

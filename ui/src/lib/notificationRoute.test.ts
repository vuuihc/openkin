import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearNotificationRoute,
  consumeNativeNotificationRoute,
  consumeNotificationRoute,
  installForegroundNotifications,
  installNotificationRouting,
  parseForegroundNotification,
  parseNotificationRoute,
  queueNotificationRoute,
} from "./notificationRoute";

const ORIGIN = "https://kin.example.com";
const ok = (path: string, focus: string | null = null) => ({ path, focus, fallback: false });
const fallback = { path: "/inbox", focus: null, fallback: true };

beforeEach(() => clearNotificationRoute());

describe("parseNotificationRoute", () => {
  it.each([
    ["/inbox?focus=appr-1", ok("/inbox?focus=appr-1", "appr-1")],
    ["https://kin.example.com/tasks/task-1", ok("/tasks/task-1")],
    ["https://kin.example.com/tasks/task-1?focus=appr-1", ok("/tasks/task-1?focus=appr-1", "appr-1")],
    ["/tasks/task-1?utm=push", ok("/tasks/task-1")],
    ["/approvals?focus=q1", ok("/approvals?focus=q1", "q1")],
    ["/machines/dev-1/tasks/task-9", ok("/machines/dev-1/tasks/task-9")],
    ["/tasks/task-9?device=dev-1", ok("/tasks/task-9?device=dev-1")],
    ["/tasks/task-9?device=dev-1&focus=appr-1", ok("/tasks/task-9?focus=appr-1&device=dev-1", "appr-1")],
    ["/routines?device=dev-1", ok("/routines?device=dev-1")],
    ["/routines?utm=push", ok("/routines")],
    ["https://evil.example/inbox?focus=a1", ok("/inbox?focus=a1", "a1")],
    ["/settings?tab=operations", ok("/settings?tab=operations")],
    ["/settings?tab=advanced", ok("/settings?tab=advanced")],
    ["/settings?tab=general", ok("/settings")],
    ["/settings?tab=remote", ok("/settings")],
    ["/settings?tab=routing", ok("/settings")],
    ["https://evil.example/admin/delete?focus=a1", fallback],
    ["/admin/delete?focus=a1", fallback],
    ["/projectss", fallback],
    ["/settings/operations", fallback],
    ["javascript:alert(1)", fallback],
    ["file:///etc/passwd", fallback],
    ["data:text/html,x", fallback],
    ["", fallback],
    ["http://[::1", fallback],
  ])("parseNotificationRoute(%s)", (href, want) => {
    expect(parseNotificationRoute(href, ORIGIN)).toEqual(want);
  });
});

describe("queue, install, native drain & foreground notifications", () => {
  it("consumes queued route once, delivers listener taps, and drains native launch taps", async () => {
    queueNotificationRoute("/inbox?focus=a1");
    queueNotificationRoute("/tasks/task-2");
    expect([consumeNotificationRoute(ORIGIN)?.path, consumeNotificationRoute(ORIGIN)]).toEqual(["/tasks/task-2", null]);

    const handlers = new Map<string, (e: Event) => void>();
    const onRoute = vi.fn();
    const stop = installNotificationRouting(onRoute, {
      __kinPendingNotification: "/inbox?focus=a1",
      addEventListener: (t, fn) => handlers.set(t, fn),
      removeEventListener: (t) => handlers.delete(t),
    });
    handlers.get("kin:notification")?.(new CustomEvent("kin:notification", { detail: { url: "/inbox?focus=a1" } }));
    handlers.get("kin:notification")?.(new CustomEvent("kin:notification", { detail: { url: "/tasks/task-1" } }));
    expect(onRoute).toHaveBeenCalledTimes(3);
    expect(onRoute).toHaveBeenLastCalledWith(ok("/tasks/task-1"));
    stop();
    expect(handlers.has("kin:notification")).toBe(false);

    await expect(consumeNativeNotificationRoute({ takePendingURL: vi.fn(async () => ({ url: "/inbox?focus=appr-1" })) }, ORIGIN)).resolves.toEqual(ok("/inbox?focus=appr-1", "appr-1"));
    await expect(consumeNativeNotificationRoute({ takePendingURL: vi.fn(async () => ({ url: "javascript:alert(1)" })) }, ORIGIN)).resolves.toEqual(fallback);
    for (const src of [null, {}, { takePendingURL: async () => null }, { takePendingURL: async () => { throw new Error("down"); } }]) {
      await expect(consumeNativeNotificationRoute(src, ORIGIN)).resolves.toBeNull();
    }
  });

  it("parses/clips foreground payloads and installs/stops foreground listener", () => {
    const payload = { title: "Fix", body: "Done", kind: "task", id: "01ABC", url: "https://kin.example.com/tasks/01ABC" };
    expect(parseForegroundNotification(payload)).toEqual(payload);
    expect([parseForegroundNotification(null), parseForegroundNotification({ title: "", body: "" }), parseForegroundNotification({ title: 42, body: [] })]).toEqual([null, null, null]);
    const clipped = parseForegroundNotification({ title: "t".repeat(1000), body: "b".repeat(5000), kind: "approval" });
    expect([clipped?.title.length, clipped?.body.length]).toEqual([200, 600]);

    const handlers = new Map<string, (e: Event) => void>();
    const onNotify = vi.fn();
    const stop = installForegroundNotifications(onNotify, { addEventListener: (t, fn) => handlers.set(t, fn), removeEventListener: (t) => handlers.delete(t) });
    handlers.get("kin:notification-received")?.(new CustomEvent("kin:notification-received", { detail: { title: "Approval needed", body: "", kind: "approval", id: "a1" } }));
    expect(onNotify).toHaveBeenCalledWith(expect.objectContaining({ kind: "approval", id: "a1", title: "Approval needed" }));
    stop();
    expect(handlers.has("kin:notification-received")).toBe(false);
  });
});

import type { NotificationAction } from "electron";
import {
  NotifyDeduper,
  notifyHasDecisionActions,
  notifyOpenPath,
  shouldAnnounceNotify,
  type NotifyEvent,
} from "./native-notifications.ts";

export type NotificationCallbacks = {
  /** Open a console path in the main window. */
  openPath: (path: string) => void;
  getToken: () => string | null;
  onDecided?: (id: string, decision: "approved" | "denied") => void;
  /** Whether the main window is the focused window. */
  isFocused?: () => boolean;
  /** The task the main window is showing, if any. */
  viewingTaskId?: () => string | null;
  /** Origin of the console the window is showing, for resolving relative links. */
  origin?: () => string | null;
};

/** The slice of Electron's Notification the shell uses. */
export type NotificationHandle = {
  on(event: "click", listener: () => void): void;
  on(event: "action", listener: (event: unknown, index: number) => void): void;
  show(): void;
  /** Remove an earlier banner for the same target. */
  close?(): void;
};

export type NotificationOptions = {
  title: string;
  body: string;
  silent: boolean;
  actions: NotificationAction[];
  urgency: "critical" | "normal";
};

/** The approval decision the shell sends when an action button is pressed. */
export type DecideApproval = (
  token: string,
  id: string,
  decision: "approved" | "denied",
) => Promise<unknown>;

/** Injectable seams, so the display policy can be tested without Electron. */
export type NotifierDeps = {
  createNotification?: (options: NotificationOptions) => NotificationHandle;
  isSupported?: () => boolean;
  decideApproval?: DecideApproval;
};

function electronNotification(options: NotificationOptions): NotificationHandle {
  const { Notification } = require("electron") as typeof import("electron");
  return new Notification(options);
}

function electronSupported(): boolean {
  const { Notification } = require("electron") as typeof import("electron");
  return Notification.isSupported();
}

function daemonDecideApproval(
  token: string,
  id: string,
  decision: "approved" | "denied",
): Promise<unknown> {
  const { decideApproval } = require("./daemon-api") as typeof import("./daemon-api");
  return decideApproval(token, id, decision);
}

export class Notifier {
  private cb: NotificationCallbacks;
  private dedupe = new NotifyDeduper();
  private createNotification: (options: NotificationOptions) => NotificationHandle;
  private isSupported: () => boolean;
  private decideApproval: DecideApproval;
  private showing = new Map<string, NotificationHandle>();
  static readonly MAX_SHOWN = 512;

  constructor(cb: NotificationCallbacks, deps: NotifierDeps = {}) {
    this.cb = cb;
    this.createNotification = deps.createNotification ?? electronNotification;
    this.isSupported = deps.isSupported ?? electronSupported;
    this.decideApproval = deps.decideApproval ?? daemonDecideApproval;
  }

  onNotify(ev: NotifyEvent): void {
    const announce = shouldAnnounceNotify(ev, {
      focused: this.cb.isFocused?.() ?? false,
      viewingTaskId: this.cb.viewingTaskId?.() ?? null,
    });
    if (!this.dedupe.remember(ev)) return;
    const key = notificationKey(ev);
    const previous = this.showing.get(key);
    if (!announce) {
      if (previous) this.closeBanner(key, previous);
      console.log(`[kin-desktop] notification: ${ev.kind} ${ev.id} on screen — not announced`);
      return;
    }
    if (!this.isSupported()) {
      console.warn("[kin-desktop] Notification API not supported");
      return;
    }

    const path = this.pathFor(ev);
    const actions = notifyHasDecisionActions(ev.kind) ? notificationActions() : [];
    const n = this.createNotification({
      title: ev.title.trim() || "Kin",
      body: ev.body,
      silent: false,
      // macOS actions (best-effort; see module comment).
      actions,
      // Approvals are the one kind that blocks an agent until a person acts.
      urgency: ev.kind === "approval" ? "critical" : "normal",
    });

    // The new state replaces the banner it supersedes, on the phone and here.
    this.showing.get(key)?.close?.();
    this.showing.delete(key);
    if (this.showing.size >= Notifier.MAX_SHOWN) {
      const oldest = this.showing.keys().next().value;
      if (oldest !== undefined) {
        this.showing.get(oldest)?.close?.();
        this.showing.delete(oldest);
      }
    }
    this.showing.set(key, n);

    n.on("click", () => {
      this.closeBanner(key, n);
      this.cb.openPath(path);
    });

    if (actions.length > 0) {
      n.on("action", (_ev, index) => {
        const decision = index === 0 ? "approved" : "denied";
        void this.decide(ev, decision);
      });
    }

    n.show();
    console.log(
      `[kin-desktop] notification: ${ev.kind} ${ev.id} — ${ev.title} path=${path}`,
    );
  }

  private closeBanner(key: string, handle: NotificationHandle): void {
    if (this.showing.get(key) !== handle) return;
    this.showing.delete(key);
    handle.close?.();
  }

  private pathFor(ev: NotifyEvent): string {
    return notifyOpenPath(ev, this.cb.origin?.() ?? undefined);
  }

  private async decide(ev: NotifyEvent, decision: "approved" | "denied"): Promise<void> {
    const token = this.cb.getToken();
    if (!token) {
      console.error("[kin-desktop] cannot decide: no token");
      this.cb.openPath(this.pathFor(ev));
      return;
    }
    try {
      await this.decideApproval(token, ev.id, decision);
      const key = notificationKey(ev);
      const shown = this.showing.get(key);
      if (shown) this.closeBanner(key, shown);
      console.log(`[kin-desktop] decided ${ev.id} → ${decision} via notification`);
      this.cb.onDecided?.(ev.id, decision);
    } catch (err) {
      console.error("[kin-desktop] decide failed", err);
      this.cb.openPath(this.pathFor(ev));
    }
  }
}

function notificationKey(ev: NotifyEvent): string {
  return `${ev.kind}:${ev.id}`;
}

function notificationActions(): NotificationAction[] {
  // Electron: actions supported on macOS (and Windows with limitations).
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return [];
  }
  return [
    { type: "button", text: "Approve" },
    { type: "button", text: "Deny" },
  ];
}

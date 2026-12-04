import type { NotificationAction } from "electron";
import {
  NotifyDeduper,
  notifyHasDecisionActions,
  notifyOpenPath,
  shouldAnnounceNotify,
  type NotifyEvent,
} from "./native-notifications.ts";

export type NotificationCallbacks = {
  openPath: (path: string) => void;
  getToken: () => string | null;
  onDecided?: (id: string, decision: "approved" | "denied") => void;
  isFocused?: () => boolean;
  viewingTaskId?: () => string | null;
  origin?: () => string | null;
};

export type NotificationHandle = {
  on(event: "click", listener: () => void): void;
  on(event: "action", listener: (event: unknown, index: number) => void): void;
  show(): void;
  close?(): void;
};

export type NotificationOptions = {
  title: string;
  body: string;
  silent: boolean;
  actions: NotificationAction[];
  urgency: "critical" | "normal";
};

export type DecideApproval = (token: string, id: string, decision: "approved" | "denied") => Promise<unknown>;

export type NotifierDeps = {
  createNotification?: (options: NotificationOptions) => NotificationHandle;
  isSupported?: () => boolean;
  decideApproval?: DecideApproval;
};

const electronNotification = (options: NotificationOptions): NotificationHandle =>
  new (require("electron") as typeof import("electron")).Notification(options);

const electronSupported = (): boolean =>
  (require("electron") as typeof import("electron")).Notification.isSupported();

const daemonDecideApproval: DecideApproval = (token, id, decision) =>
  (require("./daemon-api") as typeof import("./daemon-api")).decideApproval(token, id, decision);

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
    const key = `${ev.kind}:${ev.id}`;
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
    const actions: NotificationAction[] = notifyHasDecisionActions(ev.kind) &&
      (process.platform === "darwin" || process.platform === "win32")
      ? [{ type: "button", text: "Approve" }, { type: "button", text: "Deny" }]
      : [];
    const n = this.createNotification({
      title: ev.title.trim() || "Kin",
      body: ev.body,
      silent: false,
      actions,
      urgency: ev.kind === "approval" ? "critical" : "normal",
    });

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
      n.on("action", (_ev, index) => void this.decide(ev, index === 0 ? "approved" : "denied"));
    }
    n.show();
    console.log(`[kin-desktop] notification: ${ev.kind} ${ev.id} — ${ev.title} path=${path}`);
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
      const key = `${ev.kind}:${ev.id}`;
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

import { BrowserWindow, screen, type BrowserWindowConstructorOptions } from "electron";
import { DAEMON_BASE, DAEMON_HOST } from "./config";
import { consoleUrlWithToken, isAllowedURL } from "./console-url";
import { popoverNeedsLoad } from "./popover-load";

const POPOVER_W = 360;
const POPOVER_H = 480;
const ERR_ABORTED = -3;

export type TrayPopoverHandlers = { openMain: (path: string) => void; getToken: () => string | null };

export class TrayPopover {
  private win: BrowserWindow | null = null;
  private handlers: TrayPopoverHandlers;
  private ignoreBlur = false;
  private loadRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private loadAttempts = 0;
  private loaded = false;
  private loadedToken: string | null = null;
  private loadFailed = false;

  constructor(handlers: TrayPopoverHandlers) {
    this.handlers = handlers;
  }

  get isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed() && this.win.isVisible();
  }

  toggle(trayBounds: Electron.Rectangle): void {
    if (this.isOpen) this.hide();
    else this.show(trayBounds);
  }

  show(trayBounds: Electron.Rectangle): void {
    if (!this.win || this.win.isDestroyed()) this.create();
    if (!this.win) return;
    this.ignoreBlur = true;
    this.position(trayBounds);
    if (popoverNeedsLoad(`${DAEMON_BASE}/tray`, {
      currentURL: this.win.webContents.getURL(),
      loaded: this.loaded,
      loadedToken: this.loadedToken,
      token: this.handlers.getToken(),
    })) {
      this.navigate();
    }
    this.win.show();
    this.win.focus();
    setTimeout(() => { this.ignoreBlur = false; }, 400);
  }

  hide(): void {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  destroy(): void {
    this.clearLoadRetry();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  reloadWhenReady(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.loadAttempts = 0;
    this.clearLoadRetry();
    this.navigate();
  }

  refresh(): void {
    if (!this.win || this.win.isDestroyed() || !this.win.isVisible()) return;
    this.win.webContents.send?.("kin-tray-refresh");
  }

  private create(): void {
    const opts: BrowserWindowConstructorOptions = {
      width: POPOVER_W, height: POPOVER_H, show: false, frame: false, resizable: false,
      maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true,
      alwaysOnTop: true, transparent: false, hasShadow: true, title: "Kin", backgroundColor: "#28282c",
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      ...(process.platform === "darwin" ? { vibrancy: "popover", visualEffectState: "active" } : {}),
    };
    this.win = new BrowserWindow(opts);
    this.loaded = false;
    this.loadedToken = null;
    this.loadFailed = false;

    this.win.on("blur", () => { if (!this.ignoreBlur) this.hide(); });
    this.win.on("closed", () => { this.clearLoadRetry(); this.win = null; });
    this.win.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") { event.preventDefault(); this.hide(); }
    });
    this.win.webContents.on("did-fail-load", (_e, code, desc, _u, isMain) => {
      if (!isMain || code === ERR_ABORTED) return;
      console.warn("[kin-desktop] tray did-fail-load", code, desc, "attempt=", this.loadAttempts + 1);
      this.loadFailed = true;
      this.loaded = false;
      this.scheduleLoadRetry();
    });
    this.win.webContents.on("did-finish-load", () => {
      if (this.loadFailed) return;
      this.loaded = true;
      this.loadAttempts = 0;
      this.clearLoadRetry();
    });
    this.win.webContents.on("will-navigate", (event, url) => {
      const promote = (path: string) => { event.preventDefault(); this.handlers.openMain(path); this.hide(); };
      try {
        const u = new URL(url);
        if (!isAllowedURL(url)) {
          event.preventDefault();
          if (u.hostname !== DAEMON_HOST && u.hostname !== "localhost") promote(u.pathname + u.search);
        } else if (!u.pathname.startsWith("/tray")) {
          promote(u.pathname + u.search);
        }
      } catch {
        if (!isAllowedURL(url)) event.preventDefault();
      }
    });
    this.win.webContents.setWindowOpenHandler(({ url }) => {
      try { const u = new URL(url); this.handlers.openMain(u.pathname + u.search); } catch { this.handlers.openMain("/"); }
      this.hide();
      return { action: "deny" };
    });
  }

  private navigate(): void {
    if (!this.win || this.win.isDestroyed()) return;
    const token = this.handlers.getToken();
    this.loadedToken = token;
    this.loadFailed = false;
    this.loaded = false;
    void this.win.loadURL(consoleUrlWithToken("/tray", token));
  }

  private scheduleLoadRetry(): void {
    if (this.loadRetryTimer) return;
    if (++this.loadAttempts > 40) {
      return console.error("[kin-desktop] tray giving up reloading after", this.loadAttempts, "attempts");
    }
    this.loadRetryTimer = setTimeout(() => {
      this.loadRetryTimer = null;
      if (this.win && !this.win.isDestroyed()) this.navigate();
    }, Math.min(2000, 250 * this.loadAttempts));
  }

  private clearLoadRetry(): void {
    if (this.loadRetryTimer) { clearTimeout(this.loadRetryTimer); this.loadRetryTimer = null; }
  }

  private position(trayBounds: Electron.Rectangle): void {
    if (!this.win || this.win.isDestroyed()) return;
    const work = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y }).workArea;
    let x = Math.round(trayBounds.x + trayBounds.width / 2 - POPOVER_W / 2);
    let y = Math.round(trayBounds.y + trayBounds.height + 6);
    if (y + POPOVER_H > work.y + work.height) y = Math.round(trayBounds.y - POPOVER_H - 6);
    x = Math.max(work.x + 8, Math.min(x, work.x + work.width - POPOVER_W - 8));
    y = Math.max(work.y + 8, Math.min(y, work.y + work.height - POPOVER_H - 8));
    this.win.setPosition(x, y, false);
  }
}

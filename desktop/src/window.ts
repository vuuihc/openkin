import { BrowserWindow, app, nativeImage, screen, shell, type BrowserWindowConstructorOptions } from "electron";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DAEMON_BASE, boundsPath, appIconPath } from "./config";
import { traceStartup } from "./startup-trace";
import { consoleUrlWithToken, isAllowedURL, isConsoleURL } from "./console-url";
import { failureCopy, failureLocale, type FailureReason } from "./boot-failure";
import { MIN_HEIGHT, MIN_WIDTH, restoreWindow, savedBoundsFrom, type RestoredWindow, type SavedBounds } from "./window-bounds";

const WINDOW_TITLE = "Kin";
const WINDOW_BG = "#0e0e10";
const DEFAULT_BOUNDS = { width: 1100, height: 760 };
const BOOT_PAGE = join(__dirname, "boot.html");
const BOOT_FAILED_PAGE = join(__dirname, "boot-failed.html");
const ERR_ABORTED = -3;

export class MainWindow {
  private win: BrowserWindow | null = null;
  private token: string | null = null;
  private tokenSource: (() => string | null) | null = null;
  private allowClose = false;
  private pendingPath = "/";
  private booting = false;
  private failureReason: FailureReason | null = null;
  private loadRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private loadAttempts = 0;

  setToken(token: string | null): void { this.token = token; }
  setTokenSource(source: () => string | null): void { this.tokenSource = source; }
  get isOpen(): boolean { return this.win !== null && !this.win.isDestroyed(); }
  get browserWindow(): BrowserWindow | null { return this.win && !this.win.isDestroyed() ? this.win : null; }

  prepareQuit(): void {
    this.allowClose = true;
    this.clearLoadRetry();
  }

  show(path?: string): void {
    const wantsRestore = path == null || path === "" || path === "/";
    if (this.win && !this.win.isDestroyed()) {
      if (!wantsRestore) {
        if (this.booting) this.pendingPath = asConsolePath(path);
        else this.navigate(path);
      }
      this.reveal();
      return;
    }
    const target = asConsolePath(wantsRestore ? this.pendingPath || "/" : path);
    this.pendingPath = target;
    this.create(target);
  }

  showBoot(path?: string): void {
    if (path != null && path !== "") this.pendingPath = asConsolePath(path);
    if (this.win && !this.win.isDestroyed()) return this.reveal();
    this.booting = true;
    this.failureReason = null;
    this.create(this.pendingPath || "/");
  }

  showBootFailure(reason: FailureReason): void {
    this.booting = true;
    this.failureReason = reason;
    if (this.win && !this.win.isDestroyed()) {
      const visible = this.win.isVisible();
      this.loadFailurePage(reason);
      if (visible) this.reveal();
      return;
    }
    this.create(this.pendingPath || "/");
  }

  enterConsole(path: string): void {
    if (!this.win || this.win.isDestroyed()) {
      this.booting = false;
      return this.create(asConsolePath(path));
    }
    if (this.booting) return this.reloadWhenReady(path);
    this.show(path);
  }

  revealWindow(): void { this.reveal(); }

  hide(): void {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
    this.hideDockIfNoWindows();
  }

  reloadWhenReady(path?: string): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.booting = false;
    this.failureReason = null;
    this.loadAttempts = 0;
    this.clearLoadRetry();
    this.navigate(path ?? this.pendingPath);
  }

  private reveal(): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
    this.showDock();
  }

  private create(path: string): void {
    const { rect: bounds, state } = loadWindow();
    const iconPath = appIconPath();
    const opts: BrowserWindowConstructorOptions = {
      width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y,
      minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, title: WINDOW_TITLE, show: false, backgroundColor: WINDOW_BG,
      ...(existsSync(iconPath) ? { icon: iconPath } : {}),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(__dirname, "preload.js") },
    };
    this.win = new BrowserWindow(opts);
    traceStartup("window-created");

    this.win.on("page-title-updated", (e) => { e.preventDefault(); this.win?.setTitle(WINDOW_TITLE); });
    this.win.setTitle(WINDOW_TITLE);

    this.win.once("ready-to-show", () => {
      this.win?.setTitle(WINDOW_TITLE);
      if (state === "maximized") this.win?.maximize();
      traceStartup("window-ready-to-show");
      this.win?.show();
      traceStartup("window-shown");
      if (state === "fullscreen") this.win?.setFullScreen(true);
      this.showDock();
    });

    this.win.on("close", (e) => {
      if (this.allowClose) return;
      e.preventDefault();
      this.win?.hide();
      this.hideDockIfNoWindows();
      console.log("[kin-desktop] window closed → hide to tray");
    });
    this.win.on("closed", () => { this.clearLoadRetry(); this.win = null; });
    this.win.on("resize", () => this.persistBounds());
    this.win.on("move", () => this.persistBounds());
    this.win.on("maximize", () => this.persistBounds());
    this.win.on("unmaximize", () => this.persistBounds());
    this.win.on("enter-full-screen", () => this.persistBounds());
    this.win.on("leave-full-screen", () => this.persistBounds());

    this.win.webContents.on("did-fail-load", (_e, code, desc, _u, isMain) => {
      if (!isMain || code === ERR_ABORTED) return;
      if (this.booting) return console.warn("[kin-desktop] boot page failed to load", code, desc);
      console.warn("[kin-desktop] did-fail-load", code, desc, "path=", this.pendingPath, "attempt=", this.loadAttempts + 1);
      this.scheduleLoadRetry();
    });
    this.win.webContents.on("did-finish-load", () => {
      const url = this.win?.webContents.getURL() ?? "";
      if (isConsoleURL(url)) traceStartup("window-first-load");
      this.loadAttempts = 0;
      this.clearLoadRetry();
      this.rememberPathFromURL(url);
    });
    this.win.webContents.on("did-navigate-in-page", (_e, url) => this.rememberPathFromURL(url));
    this.win.webContents.on("did-navigate", (_e, url) => this.rememberPathFromURL(url));
    this.win.webContents.on("will-navigate", (event, url) => {
      if (!isAllowedURL(url)) {
        event.preventDefault();
        console.warn("[kin-desktop] blocked navigation to", url);
      }
    });
    this.win.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedURL(url)) return { action: "allow" };
      void shell.openExternal(url);
      return { action: "deny" };
    });

    if (this.booting) {
      if (this.failureReason) this.loadFailurePage(this.failureReason);
      else this.loadBootPage();
    } else {
      this.navigate(path);
    }
  }

  private loadBootPage(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.clearLoadRetry();
    this.failureReason = null;
    console.log("[kin-desktop] boot page", this.pendingPath);
    void this.win.loadFile(BOOT_PAGE);
  }

  private loadFailurePage(reason: FailureReason): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.clearLoadRetry();
    this.failureReason = reason;
    console.log("[kin-desktop] boot failure page", reason);
    const locale = app.getLocale();
    void this.win.loadFile(BOOT_FAILED_PAGE, { query: { ...failureCopy(locale, reason), lang: failureLocale(locale) } });
  }

  private navigate(path: string): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.pendingPath = asConsolePath(path);
    const tok = this.resolveToken();
    console.log("[kin-desktop] loadURL", this.pendingPath, "token=", tok ? "yes" : "no");
    void this.win.loadURL(consoleUrlWithToken(this.pendingPath, tok));
  }

  private rememberPathFromURL(url: string): void {
    if (!url || !isAllowedURL(url)) return;
    try {
      const u = new URL(url);
      u.searchParams.delete("token");
      const qs = u.searchParams.toString();
      const next = `${u.pathname}${qs ? `?${qs}` : ""}${u.hash || ""}`;
      if (next && next !== "/tray") this.pendingPath = asConsolePath(next);
    } catch {}
  }

  private resolveToken(): string | null {
    try {
      const live = this.tokenSource?.() ?? null;
      if (live) return (this.token = live);
    } catch {}
    return this.token;
  }

  private scheduleLoadRetry(): void {
    if (this.loadRetryTimer) return;
    if (++this.loadAttempts > 40) {
      return console.error("[kin-desktop] giving up reloading after", this.loadAttempts, "attempts — is the daemon up on", DAEMON_BASE, "?");
    }
    this.loadRetryTimer = setTimeout(() => {
      this.loadRetryTimer = null;
      if (!this.win || this.win.isDestroyed()) return;
      console.log("[kin-desktop] retry load attempt=", this.loadAttempts, "path=", this.pendingPath);
      this.navigate(this.pendingPath);
    }, Math.min(2000, 250 * this.loadAttempts));
  }

  private clearLoadRetry(): void {
    if (this.loadRetryTimer) { clearTimeout(this.loadRetryTimer); this.loadRetryTimer = null; }
  }

  private persistBounds(): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.allowClose) return;
    saveBounds({ ...this.win.getNormalBounds(), maximized: this.win.isMaximized(), fullScreen: this.win.isFullScreen() });
  }

  private showDock(): void {
    if (process.platform !== "darwin" || !app.dock) return;
    const iconPath = appIconPath();
    if (existsSync(iconPath)) {
      const image = nativeImage.createFromPath(iconPath);
      if (!image.isEmpty()) app.dock.setIcon(image);
    }
    app.dock.show();
  }

  private hideDockIfNoWindows(): void {
    if (process.platform !== "darwin" || !app.dock) return;
    if (!BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible())) app.dock.hide();
  }
}

const asConsolePath = (path: string) => (path.startsWith("/") ? path : `/${path}`);

function loadWindow(): RestoredWindow {
  return restoreWindow(
    readSavedBounds(),
    screen.getAllDisplays().map((d) => d.workArea),
    screen.getPrimaryDisplay().workArea,
  );
}

function readSavedBounds(): SavedBounds {
  try {
    const p = boundsPath();
    return (existsSync(p) && savedBoundsFrom(JSON.parse(readFileSync(p, "utf8")))) || { ...DEFAULT_BOUNDS };
  } catch {
    return { ...DEFAULT_BOUNDS };
  }
}

function saveBounds(b: SavedBounds): void {
  try {
    const p = boundsPath();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(b), "utf8");
  } catch {}
}

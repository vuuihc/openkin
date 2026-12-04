import { app, dialog, nativeImage, Notification, shell } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Sidecar } from "./sidecar";
import { MainWindow } from "./window";
import { createBootWindow } from "./boot-window";
import { reasonFrom, retryOutcomeEffect } from "./boot-failure";
import { AppTray } from "./tray";
import { TrayPopover } from "./tray-popover";
import { DaemonWS } from "./ws-client";
import { Notifier } from "./notifications";
import { approvalPath, routeNotifyMessage } from "./native-notifications";
import { taskIdFromURL } from "./task-notifications";
import { retryWhileUnavailable } from "./daemon-retry";
import { registerIpcHandlers } from "./ipc";
import { appIconPath, isDev, resolveUserDataDir, TOKEN_PATH } from "./config";
import { traceStartup } from "./startup-trace";
import { Updater } from "./updater-wiring";
import {
  clearDownload,
  dmgDownloadPath,
  downloadDmg,
  fetchLatestRelease,
} from "./updater";
import {
  listPendingApprovals,
  type Approval,
  type WSMessage,
} from "./daemon-api";

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", () => {});
}

traceStartup("process");

const APP_NAME = "Kin";
app.setName(APP_NAME);
process.title = APP_NAME;

const explicitUserData = resolveUserDataDir(process.env);
if (explicitUserData) {
  app.setPath("userData", explicitUserData);
} else if (process.env.KIN_DESKTOP_DEV === "1") {
  app.setPath("userData", join(app.getPath("appData"), "Kin-dev"));
}

const sidecar = new Sidecar();
const mainWindow = new MainWindow();
mainWindow.setTokenSource(() => sidecar.readToken());

const boot = createBootWindow({
  hasWindow: () => mainWindow.isOpen,
  showBoot: (path) => mainWindow.showBoot(path),
  showConsole: (path) => mainWindow.enterConsole(path),
  showBootFailure: (reason) => mainWindow.showBootFailure(reason),
  reveal: () => mainWindow.revealWindow(),
});

let tray: AppTray | null = null;
let popover: TrayPopover | null = null;
let ws: DaemonWS | null = null;
let updater: Updater;
let notifier: Notifier | null = null;
let pending: Approval[] = [];
let quitting = false;
let pendingDeepLinkPath: string | null = null;

const DEEP_LINK_SCHEME = "kin";

function registerDeepLinkProtocol(): void {
  try {
    if (process.defaultApp && process.argv[1]) {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [
        process.argv[1],
      ]);
    } else {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    }
  } catch (err) {
    console.warn("[kin-desktop] register deep link protocol failed", err);
  }
}

function pathFromDeepLink(rawURL: string): string | null {
  try {
    const u = new URL(rawURL);
    if (u.protocol !== `${DEEP_LINK_SCHEME}:`) return null;
    let path = u.pathname || "/";
    if (u.hostname === "settings") {
      path = "/settings";
    } else if (u.hostname) {
      path = `/${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
    }
    const qs = u.searchParams.toString();
    return `${path.startsWith("/") ? path : `/${path}`}${qs ? `?${qs}` : ""}${u.hash || ""}`;
  } catch {
    return null;
  }
}

function handleDeepLink(rawURL: string): boolean {
  const path = pathFromDeepLink(rawURL);
  if (!path) return false;
  console.log("[kin-desktop] deep link", path);
  if (!app.isReady()) {
    pendingDeepLinkPath = path;
    return true;
  }
  boot.show(path);
  return true;
}

function deepLinkFromArgv(argv: string[]): string | null {
  return argv.find((arg) => arg.startsWith(`${DEEP_LINK_SCHEME}://`)) ?? null;
}

function isBackgroundLaunch(): boolean {
  if (process.argv.includes("--hidden") || process.argv.includes("--background")) {
    return true;
  }
  if (process.platform !== "darwin") return false;
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin;
  } catch {
    return false;
  }
}

function applyAppBranding(): void {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    copyright: "Copyright © Kin contributors",
  });

  const iconPath = appIconPath();
  if (!existsSync(iconPath)) {
    console.warn("[kin-desktop] app icon missing:", iconPath);
    return;
  }
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    console.warn("[kin-desktop] app icon failed to load:", iconPath);
    return;
  }
  // Dev dock uses Electron's default binary icon unless we override.
  if (process.platform === "darwin" && app.dock) {
    app.dock.setIcon(image);
  }
  console.log("[kin-desktop] branding applied", {
    name: app.getName(),
    iconPath,
  });
}

async function refreshPending(): Promise<Approval[]> {
  const token = sidecar.readToken();
  if (!token) {
    pending = [];
    tray?.setPending([]);
    return [];
  }
  try {
    pending = await listPendingApprovals(token);
    tray?.setPending(pending);
    return pending;
  } catch (err) {
    console.warn("[kin-desktop] refresh pending failed", err);
    return pending;
  }
}

function handleWSMessage(msg: WSMessage): void {
  if (msg.kind === "notify") {
    if (notifier) routeNotifyMessage(msg, notifier);
    return;
  }

  if (msg.kind === "approval_update") {
    if (msg.data.decision === "pending") {
      void refreshPending();
    } else {
      pending = pending.filter((x) => x.id !== msg.data.id);
      tray?.setPending(pending);
    }
    return;
  }

  if (msg.kind === "event") {
    if (msg.data.type === "approval_requested") {
      void refreshPending();
    }
    return;
  }

  if (msg.kind === "task_update") {
    if (
      msg.data.status === "succeeded" ||
      msg.data.status === "failed" ||
      msg.data.status === "canceled"
    ) {
      void refreshPending();
    }
  }
}

function connectWS(): void {
  const token = sidecar.readToken();
  if (!token) {
    console.warn(`[kin-desktop] no token at ${TOKEN_PATH} — WS deferred`);
    return;
  }
  mainWindow.setToken(token);
  if (!ws) {
    ws = new DaemonWS({
      onMessage: handleWSMessage,
      onStatus: (s) => console.log(`[kin-desktop] WS status=${s}`),
    });
  }
  ws.connect(token);
}

function announceDaemonUnavailable(reason: string): void {
  if (!Notification.isSupported()) return;
  new Notification({ title: "Kin daemon", body: reason }).show();
}

let recovering = false;

async function recoverWhenDaemonAppears(reason?: string): Promise<void> {
  if (recovering) return;
  recovering = true;
  try {
    const outcome = await retryWhileUnavailable({
      ensureRunning: () => sidecar.ensureRunning(),
      resolved: () =>
        sidecar.isStopped || sidecar.current.state !== "unavailable",
    });
    console.log(`[kin-desktop] daemon retry → ${outcome}`);
    const effect = retryOutcomeEffect(outcome);
    if (effect === "failed") {
      boot.fail(reasonFrom(reason));
      return;
    }
    if (effect === "none") return;
    connectWS();
    await refreshPending();
    boot.settle("ready");
    popover?.reloadWhenReady();
    tray?.refresh();
  } finally {
    recovering = false;
  }
}

function setupTray(): void {
  popover = new TrayPopover({
    openMain: (path) => {
      popover?.hide();
      boot.show(path || "/");
    },
    getToken: () => sidecar.readToken(),
  });

  updater = new Updater({
    appVersion: () => app.getVersion(),
    check: () => fetchLatestRelease(fetch),
    download: (url, dest, onProgress) =>
      downloadDmg(fetch, url, dest, onProgress),
    downloadPath: (v) => dmgDownloadPath(v),
    notify: (title, body) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body });
      n.on("click", () => {
        if (updater.current.phase === "downloaded") {
          void updater.installDownloaded();
        } else if (updater.current.phase === "available") {
          void updater.download();
        }
      });
      n.show();
    },
    openPath: (path) => shell.openPath(path),
    clear: (path) => clearDownload(path),
    confirmQuitToInstall: async () => {
      const { response } = await dialog.showMessageBox({
        type: "question",
        title: "Kin 更新",
        message: `Kin ${updater.current.phase === "downloaded" ? updater.current.version : ""} 已下载`,
        detail:
          "接下来把新版本拖入 Applications 覆盖旧版本，需要先退出 Kin。",
        buttons: ["稍后", "退出并打开"],
        defaultId: 1,
        cancelId: 0,
      });
      return response === 1;
    },
    quitApp: () => {
      quitApp();
    },
    setState: () => tray?.refresh(),
  });

  tray = new AppTray({
    openKin: () => {
      popover?.hide();
      boot.show("/");
    },
    openApproval: (id, taskId) => {
      popover?.hide();
      boot.show(approvalPath(id, taskId));
    },
    togglePopover: (bounds) => {
      popover?.toggle(bounds);
    },
    startDaemon: () => {
      void (async () => {
        const status = await sidecar.startFromMenu();
        console.log("[kin-desktop] start daemon →", JSON.stringify(status));
        const unavailable = status.state === "unavailable";
        if (unavailable) {
          announceDaemonUnavailable(status.reason);
          boot.settle("unavailable");
          void recoverWhenDaemonAppears();
        }
        connectWS();
        await refreshPending();
        if (!unavailable) {
          mainWindow.reloadWhenReady();
          boot.settle("ready");
        }
        popover?.reloadWhenReady();
        tray?.refresh();
      })();
    },
    stopDaemon: () => {
      void (async () => {
        const r = await sidecar.stopFromMenu();
        console.log("[kin-desktop]", r.message);
        tray?.refresh();
      })();
    },
    quit: () => {
      quitApp();
    },
    getDaemonRunning: () => {
      const s = sidecar.current.state;
      return s === "external" || s === "spawned";
    },
    getWeOwnDaemon: () => sidecar.weOwnProcess,
    checkForUpdate: () => {
      void updater.checkNow();
    },
    downloadUpdate: () => {
      void updater.download();
    },
    installDownloadedUpdate: () => {
      void updater.installDownloaded();
    },
    clearDownloadedUpdate: () => {
      void updater.clearDownloaded();
    },
    currentVersion: () => app.getVersion(),
    updaterState: () => updater.current,
  });
  tray.create();
}

function beginQuit(): void {
  if (quitting) return;
  quitting = true;
  mainWindow.prepareQuit();
  ws?.disconnect();
  sidecar.detach();
  popover?.destroy();
  tray?.destroy();
}

function quitApp(): void {
  beginQuit();
  app.quit();
}

console.log("[kin-desktop] main process starting", {
  electron: process.versions.electron,
  node: process.versions.node,
  packaged: app.isPackaged,
  dev: isDev(),
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.error(
    "[kin-desktop] another Kin desktop instance is already running — exiting.\n" +
      "  Tip: quit the menu-bar Kin first, or re-run `npm run dev` (dev launcher kills prior instances).",
  );
  app.exit(0);
} else {
  app.on("second-instance", (_event, argv) => {
    const deepLink = deepLinkFromArgv(argv);
    if (deepLink && handleDeepLink(deepLink)) return;
    // Re-launch / second npm run: bring UI forward instead of looking dead.
    boot.show("/");
  });

  app.on("open-url", (event, rawURL) => {
    event.preventDefault();
    handleDeepLink(rawURL);
  });

  app
    .whenReady()
    .then(async () => {
      traceStartup("app-ready");
      console.log("[kin-desktop] app ready");
      registerDeepLinkProtocol();
      applyAppBranding();
      registerIpcHandlers();

      if (process.platform === "darwin" && app.dock && !isDev()) {
        app.dock.hide();
      }

      if (process.platform !== "darwin") {
        console.warn(
          "[kin-desktop] only macOS (darwin-arm64) is supported for now; continuing best-effort",
        );
      }

      mainWindow.setToken(sidecar.readToken());

      setupTray();

      notifier = new Notifier({
        openPath: (path) => boot.show(path),
        getToken: () => sidecar.readToken(),
        onDecided: () => {
          void refreshPending();
        },
        isFocused: () => mainWindow.browserWindow?.isFocused() ?? false,
        viewingTaskId: () =>
          taskIdFromURL(mainWindow.browserWindow?.webContents.getURL() ?? ""),
        origin: () => {
          try {
            return new URL(mainWindow.browserWindow?.webContents.getURL() ?? "").origin;
          } catch {
            return null;
          }
        },
      });

      traceStartup("sidecar-start");

      const launchPath = pendingDeepLinkPath;
      pendingDeepLinkPath = null;
      if (isBackgroundLaunch()) {
        console.log(
          "[kin-desktop] background launch — idle in menu bar (window hidden)",
        );
        boot.start({ background: true });
      } else {
        boot.start({ deepLinkPath: launchPath });
      }

      const status = await sidecar.ensureRunning();
      if (status.state !== "unavailable") traceStartup("sidecar-ready");
      console.log("[kin-desktop] sidecar status", JSON.stringify(status));

      if (status.state !== "unavailable") {
        connectWS();
        await refreshPending();
        boot.settle("ready");
        popover?.reloadWhenReady();
      } else {
        console.error(
          "[kin-desktop] daemon unavailable:",
          status.state === "unavailable" ? status.reason : "",
        );
        boot.settle("unavailable");
        announceDaemonUnavailable(status.reason);
        void recoverWhenDaemonAppears(status.reason);
      }
    })
    .catch((err) => {
      console.error("[kin-desktop] startup failed", err);
    });

  app.on("activate", () => {
    boot.show("/");
  });

  app.on("window-all-closed", () => {
    /* intentionally empty — do not app.quit() */
  });

  app.on("before-quit", () => {
    beginQuit();
  });
}

process.on("unhandledRejection", (err) => {
  console.error("[kin-desktop] unhandledRejection", err);
});

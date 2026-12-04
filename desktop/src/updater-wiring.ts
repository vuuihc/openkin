
import { decideUpdate, type CheckResult, type ProgressFn } from "./updater.ts";

export type UpdaterState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current"; version: string }
  | { phase: "available"; version: string; downloadUrl: string }
  | {
      phase: "downloading";
      version: string;
      fraction: number;
      /** False when the server declared no length: show no percentage. */
      hasTotal?: boolean;
    }
  | {
      phase: "downloaded";
      version: string;
      path: string;
      offered?: boolean;
    }
  | { phase: "error"; message: string };

/** What the orchestrator may do to the world, injected for tests. */
export type UpdaterEnv = {
  /** This build's version (app.getVersion()). */
  appVersion: () => string;
  /** Fetch the latest release info, or throw. */
  check: () => Promise<{ tag: string; assets: string[] }>;
  /** Stream the dmg to disk; fraction callbacks on progress. */
  download: (
    url: string,
    destPath: string,
    onProgress: ProgressFn,
  ) => Promise<string>;
  /** Where a download for this version lands. */
  downloadPath: (version: string) => string;
  /** Show a macOS notification. */
  notify: (title: string, body: string) => void;
  /** Open a file in Finder; resolves "" on success, else the error. */
  openPath: (path: string) => Promise<string>;
  /** Delete a downloaded dmg; missing file is fine. */
  clear: (path: string) => Promise<void>;
  confirmQuitToInstall: () => Promise<boolean>;
  /** Quit the whole app (install = drag over the mounted dmg's app). */
  quitApp: () => void;
  /** Post state for the tray menu to render. */
  setState: (s: UpdaterState) => void;
};

export class Updater {
  private env: UpdaterEnv;
  private state: UpdaterState = { phase: "idle" };
  private busy = false;

  constructor(env: UpdaterEnv) {
    this.env = env;
  }

  get current(): UpdaterState {
    return this.state;
  }

  private setState(s: UpdaterState): void {
    this.state = s;
    this.env.setState(s);
  }

  /** Tray's "检查更新…". */
  async checkNow(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const staleDownload =
      this.state.phase === "downloaded" ? this.state.path : null;
    this.setState({ phase: "checking" });
    try {
      const release = await this.env.check();
      const result: CheckResult = decideUpdate(this.env.appVersion(), release);
      switch (result.kind) {
        case "dev":
          // Never nagged, never offered: a dev build is ahead of any release.
          this.setState({ phase: "idle" });
          this.env.notify("Kin", "开发构建不检查更新");
          break;
        case "current":
          this.setState({ phase: "current", version: result.version });
          break;
        case "available":
          this.setState({
            phase: "available",
            version: result.version,
            downloadUrl: result.downloadUrl,
          });
          this.env.notify(
            `发现 Kin ${result.version}`,
            "点击托盘菜单下载更新",
          );
          break;
        case "no-mac-asset":
          this.setState({ phase: "idle" });
          this.env.notify(
            `Kin ${result.version}`,
            "这个版本没有 Mac 安装包，去 GitHub 看",
          );
          break;
        case "error":
          this.setState({ phase: "error", message: result.message });
          break;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({ phase: "error", message: truncate(message, 60) });
      this.env.notify("Kin", "检查失败：无法连接 GitHub");
    } finally {
      if (staleDownload) {
        // Never throw from cleanup on the way out of a finished check.
        void this.env.clear(staleDownload).catch(() => {});
      }
      this.busy = false;
    }
  }

  /** Download the version the last check found. */
  async download(): Promise<void> {
    if (this.busy) return;
    if (this.state.phase !== "available") return;
    const { version, downloadUrl } = this.state;
    this.busy = true;
    this.setState({ phase: "downloading", version, fraction: 0, hasTotal: false });
    try {
      const path = await this.env.download(
        downloadUrl,
        this.env.downloadPath(version),
        (f, hasTotal) =>
          this.setState({ phase: "downloading", version, fraction: f, hasTotal }),
      );
      this.setState({ phase: "downloaded", version, path });
      this.env.notify(
        `Kin ${version} 已下载`,
        "点击安装：拖入 Applications 覆盖旧版本",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({ phase: "available", version, downloadUrl });
      this.env.notify("Kin", `下载失败：${truncate(message, 60)}`);
    } finally {
      this.busy = false;
    }
  }

  async installDownloaded(): Promise<void> {
    if (this.busy) return; // one confirm dialog at a time (review N8)
    if (this.state.phase !== "downloaded") return;
    const { version, path, offered } = this.state;
    if (!offered) {
      this.setState({ phase: "downloaded", version, path, offered: true });
    }
    this.busy = true;
    try {
      const openError = await this.env.openPath(path);
      if (openError) {
        this.env.notify("Kin", "安装包打不开，请手动下载");
        return;
      }
      if (offered) return;
      const quit = await this.env.confirmQuitToInstall();
      if (quit) {
        this.env.quitApp();
      }
    } finally {
      this.busy = false;
    }
  }

  async clearDownloaded(): Promise<void> {
    if (this.state.phase !== "downloaded") return;
    const { path } = this.state;
    this.setState({ phase: "idle" });
    try {
      await this.env.clear(path);
    } catch {
    }
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

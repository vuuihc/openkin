import { decideUpdate, type ProgressFn } from "./updater.ts";

export type UpdaterState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current"; version: string }
  | { phase: "available"; version: string; downloadUrl: string }
  | { phase: "downloading"; version: string; fraction: number; hasTotal?: boolean }
  | { phase: "downloaded"; version: string; path: string; offered?: boolean }
  | { phase: "error"; message: string };

export type UpdaterEnv = {
  appVersion: () => string;
  check: () => Promise<{ tag: string; assets: string[] }>;
  download: (url: string, destPath: string, onProgress: ProgressFn) => Promise<string>;
  downloadPath: (version: string) => string;
  notify: (title: string, body: string) => void;
  openPath: (path: string) => Promise<string>;
  clear: (path: string) => Promise<void>;
  confirmQuitToInstall: () => Promise<boolean>;
  quitApp: () => void;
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

  async checkNow(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const staleDownload = this.state.phase === "downloaded" ? this.state.path : null;
    this.setState({ phase: "checking" });
    try {
      const result = decideUpdate(this.env.appVersion(), await this.env.check());
      switch (result.kind) {
        case "dev":
          this.setState({ phase: "idle" });
          this.env.notify("Kin", "开发构建不检查更新");
          break;
        case "current":
          this.setState({ phase: "current", version: result.version });
          break;
        case "available":
          this.setState({ phase: "available", version: result.version, downloadUrl: result.downloadUrl });
          this.env.notify(`发现 Kin ${result.version}`, "点击托盘菜单下载更新");
          break;
        case "no-mac-asset":
          this.setState({ phase: "idle" });
          this.env.notify(`Kin ${result.version}`, "这个版本没有 Mac 安装包，去 GitHub 看");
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
      if (staleDownload) void this.env.clear(staleDownload).catch(() => {});
      this.busy = false;
    }
  }

  async download(): Promise<void> {
    if (this.busy || this.state.phase !== "available") return;
    const { version, downloadUrl } = this.state;
    this.busy = true;
    this.setState({ phase: "downloading", version, fraction: 0, hasTotal: false });
    try {
      const path = await this.env.download(downloadUrl, this.env.downloadPath(version), (f, hasTotal) =>
        this.setState({ phase: "downloading", version, fraction: f, hasTotal }),
      );
      this.setState({ phase: "downloaded", version, path });
      this.env.notify(`Kin ${version} 已下载`, "点击安装：拖入 Applications 覆盖旧版本");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setState({ phase: "available", version, downloadUrl });
      this.env.notify("Kin", `下载失败：${truncate(message, 60)}`);
    } finally {
      this.busy = false;
    }
  }

  async installDownloaded(): Promise<void> {
    if (this.busy || this.state.phase !== "downloaded") return;
    const { version, path, offered } = this.state;
    if (!offered) this.setState({ phase: "downloaded", version, path, offered: true });
    this.busy = true;
    try {
      if (await this.env.openPath(path)) {
        this.env.notify("Kin", "安装包打不开，请手动下载");
        return;
      }
      if (!offered && (await this.env.confirmQuitToInstall())) this.env.quitApp();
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
    } catch {}
  }
}

const truncate = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);


import { contextBridge, ipcRenderer } from "electron";
import type { ExternalApp, ExternalAppId } from "./open-external";

export type KinDesktopAPI = {
  /** True when running inside the Electron shell. */
  isDesktop: true;
  platform: string;
  selectDirectory: (opts?: {
    defaultPath?: string;
    title?: string;
  }) => Promise<string | null>;
  /** Detect installed editors / file managers for "Open in…". */
  listExternalApps: () => Promise<ExternalApp[]>;
  /** Open an absolute filesystem path in a detected app. */
  openInApp: (
    path: string,
    appId: ExternalAppId,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  markConsoleInteractive?: () => void;
};

const api: KinDesktopAPI = {
  isDesktop: true,
  platform: process.platform,
  selectDirectory: (opts) =>
    ipcRenderer.invoke("kin:select-directory", opts ?? {}),
  listExternalApps: () => ipcRenderer.invoke("kin:list-external-apps"),
  openInApp: (path, appId) =>
    ipcRenderer.invoke("kin:open-in-app", { path, appId }),
  markConsoleInteractive: () => {
    ipcRenderer.send("kin:console-interactive");
  },
};

contextBridge.exposeInMainWorld("kinDesktop", api);

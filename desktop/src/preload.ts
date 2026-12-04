import { contextBridge, ipcRenderer } from "electron";
import type { ExternalApp, ExternalAppId } from "./open-external";

export type KinDesktopAPI = {
  isDesktop: true;
  platform: string;
  selectDirectory: (opts?: { defaultPath?: string; title?: string }) => Promise<string | null>;
  listExternalApps: () => Promise<ExternalApp[]>;
  openInApp: (path: string, appId: ExternalAppId) => Promise<{ ok: true } | { ok: false; error: string }>;
  markConsoleInteractive?: () => void;
};

const api: KinDesktopAPI = {
  isDesktop: true,
  platform: process.platform,
  selectDirectory: (opts) => ipcRenderer.invoke("kin:select-directory", opts ?? {}),
  listExternalApps: () => ipcRenderer.invoke("kin:list-external-apps"),
  openInApp: (path, appId) => ipcRenderer.invoke("kin:open-in-app", { path, appId }),
  markConsoleInteractive: () => ipcRenderer.send("kin:console-interactive"),
};

contextBridge.exposeInMainWorld("kinDesktop", api);

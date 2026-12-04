import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname } from "node:path";
import { shell } from "electron";

const execFileAsync = promisify(execFile);

export type ExternalAppId =
  | "finder" | "explorer" | "files"
  | "vscode" | "cursor" | "idea" | "webstorm" | "pycharm" | "goland" | "sublime" | "zed"
  | "default";

export type ExternalApp = {
  id: ExternalAppId;
  labelKey: string;
  label: string;
  reveal?: boolean;
};

type AppProbe = ExternalApp & {
  detect: () => Promise<boolean> | boolean;
  open: (targetPath: string) => Promise<void>;
};

type CmdSpec = { id: ExternalAppId; label: string; cmds: string[] };

const MAC_APPS: Array<{ id: ExternalAppId; label: string; bundle: string }> = [
  { id: "vscode", label: "VS Code", bundle: "Visual Studio Code.app" },
  { id: "cursor", label: "Cursor", bundle: "Cursor.app" },
  { id: "idea", label: "IntelliJ IDEA", bundle: "IntelliJ IDEA.app" },
  { id: "idea", label: "IntelliJ IDEA CE", bundle: "IntelliJ IDEA CE.app" },
  { id: "webstorm", label: "WebStorm", bundle: "WebStorm.app" },
  { id: "pycharm", label: "PyCharm", bundle: "PyCharm.app" },
  { id: "goland", label: "GoLand", bundle: "GoLand.app" },
  { id: "sublime", label: "Sublime Text", bundle: "Sublime Text.app" },
  { id: "zed", label: "Zed", bundle: "Zed.app" },
];

const MAC_CLI_EXTRAS: CmdSpec[] = [
  { id: "vscode", label: "VS Code", cmds: ["code"] },
  { id: "cursor", label: "Cursor", cmds: ["cursor"] },
  { id: "zed", label: "Zed", cmds: ["zed"] },
  { id: "sublime", label: "Sublime Text", cmds: ["subl"] },
];

const WIN_CMDS: CmdSpec[] = [
  { id: "vscode", label: "VS Code", cmds: [
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe` : "",
    process.env.PROGRAMFILES ? `${process.env.PROGRAMFILES}\\Microsoft VS Code\\Code.exe` : "",
    "code.cmd", "code",
  ] },
  { id: "cursor", label: "Cursor", cmds: [
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Programs\\cursor\\Cursor.exe` : "",
    "cursor.cmd", "cursor",
  ] },
  { id: "idea", label: "IntelliJ IDEA", cmds: ["idea64.exe", "idea.bat", "idea"] },
  { id: "sublime", label: "Sublime Text", cmds: [
    process.env.PROGRAMFILES ? `${process.env.PROGRAMFILES}\\Sublime Text\\sublime_text.exe` : "", "subl",
  ] },
  { id: "zed", label: "Zed", cmds: ["zed.exe", "zed"] },
];

const LINUX_CMDS: CmdSpec[] = [
  { id: "vscode", label: "VS Code", cmds: ["code", "code-insiders"] },
  { id: "cursor", label: "Cursor", cmds: ["cursor"] },
  { id: "idea", label: "IntelliJ IDEA", cmds: ["idea", "intellij-idea-ultimate", "intellij-idea-community"] },
  { id: "webstorm", label: "WebStorm", cmds: ["webstorm"] },
  { id: "pycharm", label: "PyCharm", cmds: ["pycharm", "pycharm-professional", "pycharm-community"] },
  { id: "goland", label: "GoLand", cmds: ["goland"] },
  { id: "sublime", label: "Sublime Text", cmds: ["subl", "sublime_text"] },
  { id: "zed", label: "Zed", cmds: ["zed", "zeditor"] },
];

const FILE_MANAGERS: Record<string, [ExternalAppId, string]> = {
  darwin: ["finder", "Finder"],
  win32: ["explorer", "File Explorer"],
};

function macAppPath(bundle: string): string | null {
  for (const p of [`/Applications/${bundle}`, `${process.env.HOME || ""}/Applications/${bundle}`]) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

async function commandExists(cmd: string): Promise<boolean> {
  if (!cmd) return false;
  if (cmd.includes("/") || cmd.includes("\\")) return existsSync(cmd);
  try {
    await execFileAsync(process.platform === "win32" ? "where" : "which", [cmd], { timeout: 2000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function cmdProbe({ id, label, cmds }: CmdSpec): AppProbe {
  return {
    id,
    labelKey: id,
    label,
    detect: async () => {
      for (const c of cmds) if (await commandExists(c)) return true;
      return false;
    },
    open: async (targetPath) => {
      for (const c of cmds) {
        if (await commandExists(c)) {
          await execFileAsync(c, [targetPath], { timeout: 15_000, windowsHide: true });
          return;
        }
      }
      throw new Error(`${label} is not available`);
    },
  };
}

function buildProbes(): AppProbe[] {
  const platform = process.platform;
  const [fmId, fmLabel] = FILE_MANAGERS[platform] ?? ["files", "Files"];
  const probes: AppProbe[] = [{
    id: fmId,
    labelKey: fmId,
    label: fmLabel,
    reveal: true,
    detect: () => true,
    open: async (targetPath) => {
      try {
        shell.showItemInFolder(targetPath);
      } catch {
        await shell.openPath(dirname(targetPath));
      }
    },
  }];

  if (platform === "darwin") {
    const seen = new Set<ExternalAppId>();
    for (const app of MAC_APPS) {
      if (seen.has(app.id)) continue;
      const bundlePath = macAppPath(app.bundle);
      if (!bundlePath) continue;
      seen.add(app.id);
      probes.push({
        id: app.id,
        labelKey: app.id,
        label: app.label,
        detect: () => true,
        open: async (targetPath) => {
          await execFileAsync("open", ["-a", bundlePath, targetPath], { timeout: 15_000, windowsHide: true });
        },
      });
    }
    for (const extra of MAC_CLI_EXTRAS) {
      if (!seen.has(extra.id)) probes.push(cmdProbe(extra));
    }
  } else {
    probes.push(...(platform === "win32" ? WIN_CMDS : LINUX_CMDS).map(cmdProbe));
  }

  probes.push({
    id: "default",
    labelKey: "default",
    label: "Default app",
    detect: () => true,
    open: async (targetPath) => {
      const err = await shell.openPath(targetPath);
      if (err) throw new Error(err);
    },
  });
  return probes;
}

let cachedApps: ExternalApp[] | null = null;
let cacheAt = 0;
const CACHE_MS = 60_000;

export async function listExternalApps(): Promise<ExternalApp[]> {
  const now = Date.now();
  if (cachedApps && now - cacheAt < CACHE_MS) return cachedApps;
  const available: ExternalApp[] = [];
  const seen = new Set<ExternalAppId>();
  for (const p of buildProbes()) {
    if (seen.has(p.id)) continue;
    try {
      if (await p.detect()) {
        seen.add(p.id);
        available.push({ id: p.id, labelKey: p.labelKey, label: p.label, reveal: p.reveal });
      }
    } catch {
      /* ignore probe failures */
    }
  }
  cachedApps = available;
  cacheAt = now;
  return available;
}

export async function openPathInApp(targetPath: string, appId: ExternalAppId): Promise<void> {
  if (!targetPath || typeof targetPath !== "string") throw new Error("path is required");
  if (!targetPath.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(targetPath) && !targetPath.startsWith("\\\\")) {
    throw new Error("path must be absolute");
  }
  if (!existsSync(targetPath)) throw new Error(`path does not exist: ${targetPath}`);
  const probe = buildProbes().find((p) => p.id === appId);
  if (!probe) throw new Error(`unknown app: ${appId}`);
  if (!(await probe.detect())) throw new Error(`${probe.label} is not installed`);
  await probe.open(targetPath);
}

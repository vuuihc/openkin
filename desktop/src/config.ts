import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

let cachedApp: typeof import("electron").app | null = null;
const electronApp = () => (cachedApp ??= (require("electron") as typeof import("electron")).app);

export const DAEMON_HOST = "127.0.0.1";
const DEFAULT_DAEMON_PORT = 7777;
export type ShellEnv = Record<string, string | undefined>;

export function resolveDaemonPort(env: ShellEnv): number {
  const raw = env.KIN_PORT;
  if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_DAEMON_PORT;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : DEFAULT_DAEMON_PORT;
}

export function resolveStateDir(env: ShellEnv, home: string): string {
  const trimmed = env.KIN_STATE_DIR?.trim() ?? "";
  return trimmed !== "" ? trimmed : join(home, ".kin");
}

export function resolveUserDataDir(env: ShellEnv): string | null {
  const raw = env.KIN_DESKTOP_USER_DATA;
  return raw !== undefined && raw.trim() !== "" ? raw : null;
}

export const DAEMON_PORT = resolveDaemonPort(process.env);
export const DAEMON_BASE = `http://${DAEMON_HOST}:${DAEMON_PORT}`;
export const DAEMON_WS = `ws://${DAEMON_HOST}:${DAEMON_PORT}/api/ws`;
export const STATE_DIR = resolveStateDir(process.env, homedir());
export const TOKEN_PATH = join(STATE_DIR, "token");

export function isDev(): boolean {
  return process.env.KIN_DESKTOP_DEV === "1" || !electronApp().isPackaged;
}

export function kinBinaryPath(): string {
  if (!isDev()) return join(process.resourcesPath, "kin");
  const candidates = [
    resolve(process.cwd(), "..", "kin"),
    resolve(process.cwd(), "kin"),
    resolve(electronApp().getAppPath(), "..", "kin"),
    resolve(electronApp().getAppPath(), "..", "..", "kin"),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

function assetPath(file: string): string {
  const fromApp = join(electronApp().getAppPath(), "assets", file);
  return existsSync(fromApp) ? fromApp : join(__dirname, "..", "assets", file);
}

export const trayIconPath = () => assetPath("trayTemplate.png");
export const appIconPath = () => assetPath("icon.png");
export const boundsPath = () => join(electronApp().getPath("userData"), "window-bounds.json");

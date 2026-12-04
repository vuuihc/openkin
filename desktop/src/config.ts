import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

let cachedApp: typeof import("electron").app | null = null;

function electronApp(): typeof import("electron").app {
  cachedApp ??= (require("electron") as typeof import("electron")).app;
  return cachedApp;
}

/** Default daemon loopback bind (matches Go server). */
export const DAEMON_HOST = "127.0.0.1";

/** The daemon port when KIN_PORT is absent or not a port. */
const DEFAULT_DAEMON_PORT = 7777;

/** Environment slice the resolvers read; `process.env` satisfies it. */
export type ShellEnv = Record<string, string | undefined>;

export function resolveDaemonPort(env: ShellEnv): number {
  const raw = env.KIN_PORT;
  if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_DAEMON_PORT;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : DEFAULT_DAEMON_PORT;
}

/** KIN_STATE_DIR (trimmed) when non-empty, else `<home>/.kin` (the daemon's default). */
export function resolveStateDir(env: ShellEnv, home: string): string {
  const raw = env.KIN_STATE_DIR;
  const trimmed = raw?.trim() ?? "";
  return trimmed !== "" ? trimmed : join(home, ".kin");
}

export function resolveUserDataDir(env: ShellEnv): string | null {
  const raw = env.KIN_DESKTOP_USER_DATA;
  if (raw === undefined || raw.trim() === "") return null;
  return raw;
}

export const DAEMON_PORT = resolveDaemonPort(process.env);
export const DAEMON_BASE = `http://${DAEMON_HOST}:${DAEMON_PORT}`;
export const DAEMON_WS = `ws://${DAEMON_HOST}:${DAEMON_PORT}/api/ws`;

export const STATE_DIR = resolveStateDir(process.env, homedir());
export const TOKEN_PATH = join(STATE_DIR, "token");

/** True when running from `electron .` / `npm run dev` (not a release build). */
export function isDev(): boolean {
  // Branded macOS Kin.app clone can make app.isPackaged flip true; env wins.
  if (process.env.KIN_DESKTOP_DEV === "1") return true;
  return !electronApp().isPackaged;
}

export function kinBinaryPath(): string {
  if (!isDev()) {
    // process.resourcesPath → …/Kin.app/Contents/Resources
    return join(process.resourcesPath, "kin");
  }
  // desktop/ is cwd when launched via make desktop-dev
  const candidates = [
    resolve(process.cwd(), "..", "kin"),
    resolve(process.cwd(), "kin"),
    resolve(electronApp().getAppPath(), "..", "kin"),
    resolve(electronApp().getAppPath(), "..", "..", "kin"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0];
}

/** Tray template icon (macOS). nativeImage can read from asar. */
export function trayIconPath(): string {
  const fromApp = join(electronApp().getAppPath(), "assets", "trayTemplate.png");
  if (existsSync(fromApp)) return fromApp;
  return join(__dirname, "..", "assets", "trayTemplate.png");
}

export function appIconPath(): string {
  const candidates = [
    join(electronApp().getAppPath(), "assets", "icon.png"),
    join(__dirname, "..", "assets", "icon.png"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[candidates.length - 1]!;
}

/** electron-store-free bounds key path under userData. */
export function boundsPath(): string {
  return join(electronApp().getPath("userData"), "window-bounds.json");
}

import { DAEMON_BASE, DAEMON_HOST, DAEMON_PORT } from "./config";

export function isAllowedURL(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === "about:") return true;
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.hostname !== DAEMON_HOST && u.hostname !== "localhost") return false;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return port === DAEMON_PORT;
  } catch {
    return false;
  }
}

export function isConsoleURL(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && isAllowedURL(url);
  } catch {
    return false;
  }
}

export function consoleUrlWithToken(path: string, token: string | null): string {
  const base = DAEMON_BASE.replace(/\/$/, "");
  if (!token) return `${base}${path}`;
  return `${base}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
}

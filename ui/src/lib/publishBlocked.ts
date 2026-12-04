import { t } from "../i18n";

export const BLOCKED_CODES = [
  "not_a_checkout",
  "no_github_remote",
  "detached_head",
  "default_branch",
  "uncommitted_changes",
  "no_gh",
] as const;

export function blockedHeadline(code: string): string {
  if (!code || !(BLOCKED_CODES as readonly string[]).includes(code)) return "";
  const path = `publish.blockedWhy.${code}`;
  const line = t(path);
  return line === path ? "" : line;
}

/** The code the Hub puts on a write it will not do for a session running here. */
const SESSION_RUNS_HERE = "session_runs_here";

export function isSessionRunsHere(err: { status: number; body?: unknown }): boolean {
  if (err.status !== 409) return false;
  const code = (err.body as { code?: unknown } | undefined)?.code;
  return code === SESSION_RUNS_HERE;
}

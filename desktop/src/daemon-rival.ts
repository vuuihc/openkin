
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** How long an existing daemon gets to answer before we stop waiting. */
export const RIVAL_WAIT_MS = 15_000;
/** Poll cadence while waiting. */
export const RIVAL_POLL_MS = 500;

export type RivalOutcome =
  /** The existing daemon answers; attach to it. */
  | "healthy"
  /** Nothing is running; spawning is safe. */
  | "none"
  /** A process is there but never answers; do not add a second one. */
  | "stuck";

export type RivalOptions = {
  /** PIDs of kin processes that supervise or serve on this machine. */
  listRivals: () => Promise<number[]>;
  probeHealth: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  intervalMs?: number;
};

export async function waitForRivalDaemon(
  opts: RivalOptions,
): Promise<RivalOutcome> {
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? RIVAL_WAIT_MS;
  const intervalMs = opts.intervalMs ?? RIVAL_POLL_MS;

  if ((await rivals(opts.listRivals)).length === 0) return "none";
  const deadline = now() + timeoutMs;

  for (;;) {
    if (await opts.probeHealth()) return "healthy";
    if ((await rivals(opts.listRivals)).length === 0) return "none";
    if (now() >= deadline) return "stuck";
    await sleep(intervalMs);
  }
}

async function rivals(list: () => Promise<number[]>): Promise<number[]> {
  try {
    return await list();
  } catch {
    return [];
  }
}

export function kinDaemonPidsFromPS(
  stdout: string,
  selfPid: number = process.pid,
  port: number = DEFAULT_DAEMON_PORT,
): number[] {
  const pids: number[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid === selfPid) continue;
    const command = match[2] ?? "";
    if (!/(?:^|\/)(?:kin|ok)\s+(?:supervise|serve)(?:\s|$)/.test(command)) {
      continue;
    }
    if (kinDaemonUsesPort(command, port)) pids.push(pid);
  }
  return pids;
}

/** The daemon's own default port, used when a command line names none. */
export const DEFAULT_DAEMON_PORT = 7777;

export function kinDaemonUsesPort(command: string, port: number): boolean {
  // Go's flag package accepts one dash or two, a space or `=`.
  const match = /(?:^|\s)--?port(?:=|\s+)(\d+)(?=\s|$)/.exec(command);
  if (!match) return port === DEFAULT_DAEMON_PORT;
  return Number(match[1]) === port;
}

export async function listKinDaemonPids(
  port: number = DEFAULT_DAEMON_PORT,
): Promise<number[]> {
  // `ps` is not a Windows tool, and the Windows shell is best-effort anyway.
  if (process.platform === "win32") return [];
  const { stdout } = await execFileAsync("ps", ["-ww", "-axo", "pid=,command="], {
    timeout: 2000,
  });
  return kinDaemonPidsFromPS(stdout, process.pid, port);
}

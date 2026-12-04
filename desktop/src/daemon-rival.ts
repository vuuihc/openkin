import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const RIVAL_WAIT_MS = 15_000;
export const RIVAL_POLL_MS = 500;
export const DEFAULT_DAEMON_PORT = 7777;

export type RivalOutcome = "healthy" | "none" | "stuck";

export type RivalOptions = {
  listRivals: () => Promise<number[]>;
  probeHealth: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  intervalMs?: number;
};

export async function waitForRivalDaemon(opts: RivalOptions): Promise<RivalOutcome> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? RIVAL_WAIT_MS;
  const intervalMs = opts.intervalMs ?? RIVAL_POLL_MS;
  const rivals = async () => {
    try {
      return await opts.listRivals();
    } catch {
      return [];
    }
  };

  if ((await rivals()).length === 0) return "none";
  const deadline = now() + timeoutMs;
  for (;;) {
    if (await opts.probeHealth()) return "healthy";
    if ((await rivals()).length === 0) return "none";
    if (now() >= deadline) return "stuck";
    await sleep(intervalMs);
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
    const command = match[2] ?? "";
    if (!Number.isInteger(pid) || pid === selfPid) continue;
    if (!/(?:^|\/)(?:kin|ok)\s+(?:supervise|serve)(?:\s|$)/.test(command)) continue;
    if (kinDaemonUsesPort(command, port)) pids.push(pid);
  }
  return pids;
}

export function kinDaemonUsesPort(command: string, port: number): boolean {
  const match = /(?:^|\s)--?port(?:=|\s+)(\d+)(?=\s|$)/.exec(command);
  return match ? Number(match[1]) === port : port === DEFAULT_DAEMON_PORT;
}

export async function listKinDaemonPids(port: number = DEFAULT_DAEMON_PORT): Promise<number[]> {
  if (process.platform === "win32") return [];
  const { stdout } = await execFileAsync("ps", ["-ww", "-axo", "pid=,command="], { timeout: 2000 });
  return kinDaemonPidsFromPS(stdout, process.pid, port);
}

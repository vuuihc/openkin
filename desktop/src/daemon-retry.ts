export const DAEMON_RETRY_INTERVAL_MS = 15_000;
export const DAEMON_RETRY_ATTEMPTS = 20;

export type DaemonRetryOutcome = "ready" | "resolved" | "gave-up";

export type DaemonRetryOptions = {
  ensureRunning: () => Promise<{ state: string }>;
  resolved?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  intervalMs?: number;
};

export async function retryWhileUnavailable(opts: DaemonRetryOptions): Promise<DaemonRetryOutcome> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? DAEMON_RETRY_ATTEMPTS;
  const intervalMs = opts.intervalMs ?? DAEMON_RETRY_INTERVAL_MS;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await sleep(intervalMs);
    if (opts.resolved?.()) return "resolved";
    try {
      if ((await opts.ensureRunning()).state !== "unavailable") return "ready";
    } catch {
      /* transient failure — retry */
    }
  }
  return "gave-up";
}

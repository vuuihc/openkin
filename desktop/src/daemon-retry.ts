
export const DAEMON_RETRY_INTERVAL_MS = 15_000;
export const DAEMON_RETRY_ATTEMPTS = 20;

export type DaemonRetryOutcome =
  /** A later attempt found (or started) a daemon. */
  | "ready"
  /** Something else changed the state; leave it alone. */
  | "resolved"
  /** The attempts ran out with the daemon still unavailable. */
  | "gave-up";

export type DaemonRetryOptions = {
  /** Asks the sidecar to start or attach; returns its status afterwards. */
  ensureRunning: () => Promise<{ state: string }>;
  /** True when the state is no longer "unavailable" for another reason. */
  resolved?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  attempts?: number;
  intervalMs?: number;
};

export async function retryWhileUnavailable(
  opts: DaemonRetryOptions,
): Promise<DaemonRetryOutcome> {
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? DAEMON_RETRY_ATTEMPTS;
  const intervalMs = opts.intervalMs ?? DAEMON_RETRY_INTERVAL_MS;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await sleep(intervalMs);
    if (opts.resolved?.()) return "resolved";
    let status: { state: string };
    try {
      status = await opts.ensureRunning();
    } catch {
      // A transient failure is another attempt, not the end of recovery.
      continue;
    }
    if (status.state !== "unavailable") return "ready";
  }
  return "gave-up";
}

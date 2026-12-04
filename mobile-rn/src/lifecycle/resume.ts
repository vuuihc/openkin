
export type AppStateStatus =
  | "active"
  | "background"
  | "inactive"
  | "unknown"
  | "extension";

export type AppStateSubscription = { remove(): void };

export type AppStateLike = {
  addEventListener(
    type: "change",
    listener: (status: AppStateStatus) => void,
  ): AppStateSubscription;
};

export type RefreshOutcome = { ok: boolean; reason?: string } | void;

export type ResumeStatus = "idle" | "resuming" | "online" | "offline" | "expired";

export type ResumeControllerOptions = {
  appState: AppStateLike;
  /** Refresh the list the reader is on. Must be safe to call repeatedly. */
  refreshList: () => Promise<RefreshOutcome>;
  resumeStream?: (lastSeq: number) => void | Promise<void>;
  /** The open conversation's last applied seq; 0 when nothing is open. */
  getLastSeq: () => number;
  /** Status transitions, for the screen's reconnect banner. */
  onStatus?: (status: ResumeStatus) => void;
  /** Test seam; production uses the platform clock. */
  now?: () => number;
};

export type ResumeController = {
  status(): ResumeStatus;
  retry(): void;
  invalidate(): void;
  dispose(): void;
};

/** A glance at a notification is not a return; half a minute is. */
export const RESUME_THRESHOLD_MS = 30_000;

/** Initial and total attempts: 1 + 12 retries, then `offline`. */
export const MAX_RESUME_ATTEMPTS = 13;

export const RETRY_BASE_MS = 1_000;
export const RETRY_CAP_MS = 30_000;

export function createResumeController(
  options: ResumeControllerOptions,
): ResumeController {
  const now = options.now ?? Date.now;

  let disposed = false;
  let generation = 0;
  let running = false;
  let leftForegroundAt: number | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let status: ResumeStatus = "idle";

  const report = (next: ResumeStatus): void => {
    if (disposed || next === status) return;
    status = next;
    options.onStatus?.(next);
  };

  const clearRetry = (): void => {
    if (retryTimer === null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  };

  /** True when this attempt still describes what the screen is showing. */
  const current = (mine: number): boolean => !disposed && mine === generation;

  const settle = (next: ResumeStatus): void => {
    running = false;
    report(next);
  };

  const fail = (mine: number, attempt: number, reason?: string): void => {
    if (!current(mine)) return;
    if (reason === "expired") {
      settle("expired");
      return;
    }
    if (attempt >= MAX_RESUME_ATTEMPTS) {
      settle("offline");
      return;
    }
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_CAP_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!current(mine)) return;
      void attemptResume(mine, attempt + 1);
    }, delay);
  };

  const attemptResume = async (mine: number, attempt: number): Promise<void> => {
    let outcome: RefreshOutcome;
    try {
      outcome = await options.refreshList();
    } catch {
      fail(mine, attempt);
      return;
    }
    if (!current(mine)) return;
    if (outcome && !outcome.ok) {
      fail(mine, attempt, outcome.reason);
      return;
    }

    if (options.resumeStream) {
      try {
        await options.resumeStream(options.getLastSeq());
      } catch {
        fail(mine, attempt);
        return;
      }
      if (!current(mine)) return;
    }
    settle("online");
  };

  const onChange = (next: AppStateStatus): void => {
    if (disposed) return;

    if (next === "background" || next === "inactive") {
      if (leftForegroundAt === null) leftForegroundAt = now();
      return;
    }
    if (next !== "active") return;

    const leftAt = leftForegroundAt;
    leftForegroundAt = null;
    if (leftAt === null) return;
    if (running) return;
    if (now() - leftAt < RESUME_THRESHOLD_MS) return;

    running = true;
    const mine = generation;
    report("resuming");
    void attemptResume(mine, 1);
  };

  const subscription = options.appState.addEventListener("change", onChange);

  return {
    status: () => status,

    retry(): void {
      if (disposed) return;
      if (status !== "offline") return;
      clearRetry();
      generation += 1;
      running = true;
      report("resuming");
      void attemptResume(generation, 1);
    },

    invalidate(): void {
      if (disposed) return;
      generation += 1;
      running = false;
      clearRetry();
      report("idle");
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      generation += 1;
      running = false;
      clearRetry();
      subscription.remove();
    },
  };
}

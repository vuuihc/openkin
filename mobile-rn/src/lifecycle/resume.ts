import type { AppStateSource, AppStateStatus, AppStateSubscription } from "../native/reconnect";

export type { AppStateStatus, AppStateSubscription };
export type AppStateLike = AppStateSource;
export type RefreshOutcome = { ok: boolean; reason?: string } | void;
export type ResumeStatus = "idle" | "resuming" | "online" | "offline" | "expired";

export type ResumeControllerOptions = {
  appState: AppStateLike;
  refreshList: () => Promise<RefreshOutcome>;
  resumeStream?: (lastSeq: number) => void | Promise<void>;
  getLastSeq: () => number;
  onStatus?: (status: ResumeStatus) => void;
  now?: () => number;
};

export type ResumeController = { status(): ResumeStatus; retry(): void; invalidate(): void; dispose(): void };

export const RESUME_THRESHOLD_MS = 30_000;
export const MAX_RESUME_ATTEMPTS = 13;
export const RETRY_BASE_MS = 1_000;
export const RETRY_CAP_MS = 30_000;

export function createResumeController(options: ResumeControllerOptions): ResumeController {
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
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };
  const current = (mine: number): boolean => !disposed && mine === generation;
  const settle = (next: ResumeStatus): void => {
    running = false;
    report(next);
  };

  const fail = (mine: number, attempt: number, reason?: string): void => {
    if (!current(mine)) return;
    if (reason === "expired") return settle("expired");
    if (attempt >= MAX_RESUME_ATTEMPTS) return settle("offline");
    const delay = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_CAP_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (current(mine)) void attemptResume(mine, attempt + 1);
    }, delay);
  };

  const attemptResume = async (mine: number, attempt: number): Promise<void> => {
    let outcome: RefreshOutcome;
    try {
      outcome = await options.refreshList();
    } catch {
      return fail(mine, attempt);
    }
    if (!current(mine)) return;
    if (outcome && !outcome.ok) return fail(mine, attempt, outcome.reason);
    if (options.resumeStream) {
      try {
        await options.resumeStream(options.getLastSeq());
      } catch {
        return fail(mine, attempt);
      }
      if (!current(mine)) return;
    }
    settle("online");
  };

  const subscription = options.appState.addEventListener("change", (next) => {
    if (disposed) return;
    if (next === "background" || next === "inactive") {
      if (leftForegroundAt === null) leftForegroundAt = now();
      return;
    }
    if (next !== "active") return;
    const leftAt = leftForegroundAt;
    leftForegroundAt = null;
    if (leftAt === null || running || now() - leftAt < RESUME_THRESHOLD_MS) return;
    running = true;
    report("resuming");
    void attemptResume(generation, 1);
  });

  return {
    status: () => status,
    retry() {
      if (disposed || status !== "offline") return;
      clearRetry();
      generation += 1;
      running = true;
      report("resuming");
      void attemptResume(generation, 1);
    },
    invalidate() {
      if (disposed) return;
      generation += 1;
      running = false;
      clearRetry();
      report("idle");
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      generation += 1;
      running = false;
      clearRetry();
      subscription.remove();
    },
  };
}

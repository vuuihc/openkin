import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  createResumeController,
  MAX_RESUME_ATTEMPTS,
  RESUME_THRESHOLD_MS,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  type AppStateStatus,
  type RefreshOutcome,
  type ResumeStatus,
} from "./resume";

function fakeAppState() {
  const listeners = new Set<(status: AppStateStatus) => void>();
  let removals = 0;
  return {
    port: {
      addEventListener: (_t: "change", fn: (s: AppStateStatus) => void) => {
        listeners.add(fn);
        return { remove: () => { removals += 1; listeners.delete(fn); } };
      },
    },
    emit: (status: AppStateStatus) => { for (const fn of [...listeners]) fn(status); },
    listenerCount: () => listeners.size,
    removals: () => removals,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const settle = () => advance(0);

function setup(overrides: { refreshList?: () => Promise<RefreshOutcome>; resumeStream?: (seq: number) => void | Promise<void>; getLastSeq?: () => number } = {}) {
  const app = fakeAppState();
  const refreshList = jest.fn<() => Promise<RefreshOutcome>>(overrides.refreshList ?? (async () => ({ ok: true })));
  const resumeStream = jest.fn<(seq: number) => void | Promise<void>>(overrides.resumeStream ?? (async () => {}));
  const getLastSeq = jest.fn<() => number>(overrides.getLastSeq ?? (() => 0));
  const statuses: ResumeStatus[] = [];
  const controller = createResumeController({
    appState: app.port,
    refreshList,
    resumeStream,
    getLastSeq,
    onStatus: (status) => statuses.push(status),
  });
  return { app, refreshList, resumeStream, getLastSeq, statuses, controller };
}

async function leaveAndReturn(app: ReturnType<typeof fakeAppState>) {
  app.emit("background");
  await advance(RESUME_THRESHOLD_MS);
  app.emit("active");
  await settle();
}

async function exhaustRetries() {
  for (let i = 0; i < MAX_RESUME_ATTEMPTS; i += 1) await advance(RETRY_CAP_MS);
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe("KIN-MOBILE-001 R7 resume on foreground", () => {
  it("KIN-MOBILE-001 R7: a return after a long absence refreshes, then resumes from the last applied seq", async () => {
    const { app, refreshList, resumeStream, statuses, controller } = setup({ getLastSeq: () => 41 });
    await leaveAndReturn(app);
    expect(refreshList).toHaveBeenCalledTimes(1);
    expect(resumeStream).toHaveBeenCalledWith(41);
    expect(resumeStream.mock.invocationCallOrder[0]!).toBeGreaterThan(refreshList.mock.invocationCallOrder[0]!);
    expect(statuses).toEqual(["resuming", "online"]);
    expect(controller.status()).toBe("online");
  });

  it("KIN-MOBILE-001 R7: a short blip does nothing, while inactive-then-background starts at the first event", async () => {
    const short = setup();
    short.app.emit("inactive");
    await advance(RESUME_THRESHOLD_MS - 1);
    short.app.emit("active");
    await settle();
    expect(short.refreshList).not.toHaveBeenCalled();
    expect(short.resumeStream).not.toHaveBeenCalled();
    expect(short.statuses).toEqual([]);
    expect(short.controller.status()).toBe("idle");

    const split = setup();
    split.app.emit("inactive");
    await advance(RESUME_THRESHOLD_MS / 2);
    split.app.emit("background");
    await advance(RESUME_THRESHOLD_MS / 2);
    split.app.emit("active");
    await settle();
    expect(split.refreshList).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: rapid flapping coalesces and resumes from the seq applied when refresh finishes", async () => {
    const gate = deferred<RefreshOutcome>();
    let appliedSeq = 10;
    const { app, refreshList, resumeStream } = setup({ refreshList: () => gate.promise, getLastSeq: () => appliedSeq });
    await leaveAndReturn(app);
    await leaveAndReturn(app);
    expect(refreshList).toHaveBeenCalledTimes(1);
    appliedSeq = 17;
    gate.resolve({ ok: true });
    await settle();
    expect(refreshList).toHaveBeenCalledTimes(1);
    expect(resumeStream).toHaveBeenCalledWith(17);
  });
});

describe("KIN-MOBILE-001 R7 reconnect backoff", () => {
  it("KIN-MOBILE-001 R7: a failed refresh backs off, stops at the attempt bound and reports offline", async () => {
    const { app, refreshList, resumeStream, statuses, controller } = setup({ refreshList: async () => { throw new Error("unreachable"); } });
    await leaveAndReturn(app);
    expect(refreshList).toHaveBeenCalledTimes(1);

    await advance(RETRY_BASE_MS - 1);
    expect(refreshList).toHaveBeenCalledTimes(1);
    await advance(1);
    await settle();
    expect(refreshList).toHaveBeenCalledTimes(2);

    await advance(RETRY_BASE_MS * 2 - 1);
    expect(refreshList).toHaveBeenCalledTimes(2);
    await advance(1);
    await settle();
    expect(refreshList).toHaveBeenCalledTimes(3);

    await exhaustRetries();
    expect(refreshList).toHaveBeenCalledTimes(MAX_RESUME_ATTEMPTS);
    expect(resumeStream).not.toHaveBeenCalled();
    expect(statuses).toEqual(["resuming", "offline"]);
    expect(controller.status()).toBe("offline");
    expect(jest.getTimerCount()).toBe(0);
    await advance(RETRY_CAP_MS * 2);
    expect(refreshList).toHaveBeenCalledTimes(MAX_RESUME_ATTEMPTS);
  });

  it("KIN-MOBILE-001 R7: a failed stream resume retries and ends online, while expired stops immediately", async () => {
    let attempts = 0;
    const retried = setup({ resumeStream: async () => { if (++attempts === 1) throw new Error("socket closed"); } });
    await leaveAndReturn(retried.app);
    expect(retried.resumeStream).toHaveBeenCalledTimes(1);
    expect(retried.controller.status()).toBe("resuming");
    await advance(RETRY_BASE_MS);
    await settle();
    expect(retried.resumeStream).toHaveBeenCalledTimes(2);
    expect(retried.refreshList).toHaveBeenCalledTimes(2);
    expect(retried.controller.status()).toBe("online");

    const expired = setup({ refreshList: async () => ({ ok: false, reason: "expired" }) });
    await leaveAndReturn(expired.app);
    expect(expired.refreshList).toHaveBeenCalledTimes(1);
    expect(expired.statuses).toEqual(["resuming", "expired"]);
    expect(expired.controller.status()).toBe("expired");
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("KIN-MOBILE-001 R7 manual retry", () => {
  it("KIN-MOBILE-001 R7: manual retry after bounded failures settles online, or returns to offline if it fails again", async () => {
    let calls = 0;
    const ok = setup({ refreshList: async () => (++calls <= MAX_RESUME_ATTEMPTS ? { ok: false, reason: "unreachable" } : { ok: true }) });
    await leaveAndReturn(ok.app);
    await exhaustRetries();
    expect(ok.controller.status()).toBe("offline");
    ok.controller.retry();
    await settle();
    expect(ok.refreshList).toHaveBeenCalledTimes(MAX_RESUME_ATTEMPTS + 1);
    expect(ok.controller.status()).toBe("online");
    expect(ok.statuses).toEqual(["resuming", "offline", "resuming", "online"]);

    const failAgain = setup({ refreshList: async () => { throw new Error("unreachable"); } });
    await leaveAndReturn(failAgain.app);
    await exhaustRetries();
    failAgain.controller.retry();
    await settle();
    expect(failAgain.controller.status()).toBe("resuming");
    await exhaustRetries();
    expect(failAgain.refreshList).toHaveBeenCalledTimes(MAX_RESUME_ATTEMPTS * 2);
    expect(failAgain.controller.status()).toBe("offline");
    expect(jest.getTimerCount()).toBe(0);
    await advance(RETRY_CAP_MS * 5);
    expect(failAgain.refreshList).toHaveBeenCalledTimes(MAX_RESUME_ATTEMPTS * 2);
  });

  it("KIN-MOBILE-001 R7: manual retry while resuming, online, disposed, or expired is a no-op; missing resumeStream skips getLastSeq", async () => {
    const gate = deferred<RefreshOutcome>();
    const busy = setup({ refreshList: () => gate.promise });
    await leaveAndReturn(busy.app);
    busy.controller.retry();
    await settle();
    expect(busy.refreshList).toHaveBeenCalledTimes(1);
    gate.resolve({ ok: true });
    await settle();
    expect(busy.controller.status()).toBe("online");
    busy.controller.retry();
    busy.controller.dispose();
    busy.controller.retry();
    await settle();
    expect(busy.refreshList).toHaveBeenCalledTimes(1);

    const expired = setup({ refreshList: async () => ({ ok: false, reason: "expired" }) });
    await leaveAndReturn(expired.app);
    expired.controller.retry();
    await settle();
    expect(expired.refreshList).toHaveBeenCalledTimes(1);
    expect(expired.controller.status()).toBe("expired");
    expect(jest.getTimerCount()).toBe(0);

    const app = fakeAppState();
    const refreshList = jest.fn<() => Promise<RefreshOutcome>>(async () => ({ ok: true }));
    const getLastSeq = jest.fn<() => number>(() => 7);
    const statuses: ResumeStatus[] = [];
    const listOnly = createResumeController({ appState: app.port, refreshList, getLastSeq, onStatus: (s) => statuses.push(s) });
    await leaveAndReturn(app);
    expect(getLastSeq).not.toHaveBeenCalled();
    expect(statuses).toEqual(["resuming", "online"]);
    expect(listOnly.status()).toBe("online");
  });
});

describe("KIN-MOBILE-001 R7 dispose and generation guard", () => {
  it("KIN-MOBILE-001 R7: dispose removes listener, clears timer, ignores late resolves, and is idempotent", async () => {
    const { app, refreshList, controller } = setup({ refreshList: async () => { throw new Error("unreachable"); } });
    await leaveAndReturn(app);
    expect(jest.getTimerCount()).toBe(1);
    controller.dispose();
    expect(app.listenerCount()).toBe(0);
    expect(app.removals()).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
    await advance(RETRY_CAP_MS * 10);
    await leaveAndReturn(app);
    expect(refreshList).toHaveBeenCalledTimes(1);
    controller.dispose();
    expect(app.removals()).toBe(1);

    const gate = deferred<RefreshOutcome>();
    const late = setup({ refreshList: () => gate.promise, getLastSeq: () => 5 });
    await leaveAndReturn(late.app);
    late.controller.dispose();
    gate.resolve({ ok: true });
    await settle();
    expect(late.resumeStream).not.toHaveBeenCalled();
    expect(late.statuses).toEqual(["resuming"]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("KIN-MOBILE-001 R7: an invalidated refresh is ignored, then the next return resumes", async () => {
    const first = deferred<RefreshOutcome>();
    const { app, refreshList, resumeStream, statuses, controller } = setup({ refreshList: () => first.promise, getLastSeq: () => 3 });
    await leaveAndReturn(app);
    controller.invalidate();
    expect(statuses).toEqual(["resuming", "idle"]);
    first.resolve({ ok: true });
    await settle();
    expect(resumeStream).not.toHaveBeenCalled();
    expect(statuses).toEqual(["resuming", "idle"]);

    refreshList.mockResolvedValue({ ok: true });
    await leaveAndReturn(app);
    expect(refreshList).toHaveBeenCalledTimes(2);
    expect(resumeStream).toHaveBeenCalledWith(3);
    expect(controller.status()).toBe("online");
  });
});

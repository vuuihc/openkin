
import type { RivalOutcome } from "./daemon-rival.ts";

/** How often a spawning daemon is asked whether it answers yet. */
export const HEALTH_POLL_MS = 50;

/** How long a freshly spawned daemon gets to answer health. */
export const HEALTH_TIMEOUT_MS = 15_000;

/** How long a cosmetic version label may hold the result after health. */
export const LABEL_WAIT_MS = 250;

export type SpawnResult =
  | { ok: true; pid: number }
  | { ok: false; reason: string };

export type HandshakeOptions = {
  /** One GET /api/health; false for a refused connection or a bad answer. */
  probeHealth: () => Promise<boolean>;
  /** `kin version` — a whole process, so it starts beside the probe, never in front. */
  binaryVersion: () => Promise<string | null>;
  /** One GET /api/version. */
  probeVersion: () => Promise<string | null>;
  /** True when this shell already owns a child (its exit is handled elsewhere). */
  ownsChild: () => boolean;
  /** The rival-daemon wait; see daemon-rival.ts. */
  waitForRival: () => Promise<RivalOutcome>;
  /** Why a stuck rival means no spawn; carried into the unavailable outcome. */
  stuckReason: string;
  /** Starts the daemon. Reports failure as a reason rather than throwing. */
  spawn: () => SpawnResult;
  /** False once this attempt was superseded (quit, Stop, child exit). */
  isCurrent?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  healthTimeoutMs?: number;
  labelWaitMs?: number;
};

export type HandshakeOutcome =
  /** A daemon was already answering; attach to it. */
  | { state: "external"; version: string; expected: string | null }
  /** This shell spawned a daemon and it answered health. */
  | { state: "spawned"; version: string; pid: number }
  /** A spawned daemon never answered within `healthTimeoutMs`. */
  | { state: "unhealthy" }
  /** Nothing could be started, or a rival process would not answer. */
  | { state: "unavailable"; reason: string }
  /** The caller moved on while this was in flight; leave its state alone. */
  | { state: "superseded" };

export async function bringUpDaemon(
  opts: HandshakeOptions,
): Promise<HandshakeOutcome> {
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const current = opts.isCurrent ?? (() => true);
  const pollMs = opts.pollMs ?? HEALTH_POLL_MS;
  const healthTimeoutMs = opts.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  const labelWaitMs = opts.labelWaitMs ?? LABEL_WAIT_MS;

  let healthy = await opts.probeHealth();
  if (!current()) return { state: "superseded" };

  const expected = labelled(opts.binaryVersion());

  if (!healthy && !opts.ownsChild()) {
    const outcome = await opts.waitForRival();
    if (!current()) return { state: "superseded" };
    if (outcome === "stuck") {
      return { state: "unavailable", reason: opts.stuckReason };
    }
    healthy = outcome === "healthy";
  }

  if (healthy) {
    const running = labelled(opts.probeVersion());
    const [version, expectedVersion] = await Promise.all([
      within(running, null, labelWaitMs, sleep),
      within(expected, null, labelWaitMs, sleep),
    ]);
    if (!current()) return { state: "superseded" };
    return {
      state: "external",
      version: version ?? "unknown",
      expected: expectedVersion,
    };
  }

  if (!current()) return { state: "superseded" };
  const spawned = opts.spawn();
  if (!spawned.ok) return { state: "unavailable", reason: spawned.reason };

  const wait = await waitForHealth(opts.probeHealth, opts.probeVersion, {
    now,
    sleep,
    pollMs,
    healthTimeoutMs,
    current,
  });
  if (wait.state === "superseded") return { state: "superseded" };
  if (wait.state === "timeout") return { state: "unhealthy" };

  const [version, expectedVersion] = await Promise.all([
    within(wait.version, null, labelWaitMs, sleep),
    within(expected, null, labelWaitMs, sleep),
  ]);
  if (!current()) return { state: "superseded" };
  return {
    state: "spawned",
    version: version ?? expectedVersion ?? "unknown",
    pid: spawned.pid,
  };
}

type HealthWait =
  /** Health answered; the version request is already in flight. */
  | { state: "healthy"; version: Promise<string | null> }
  | { state: "timeout" }
  | { state: "superseded" };

async function waitForHealth(
  probeHealth: () => Promise<boolean>,
  probeVersion: () => Promise<string | null>,
  o: {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
    pollMs: number;
    healthTimeoutMs: number;
    current: () => boolean;
  },
): Promise<HealthWait> {
  const deadline = o.now() + o.healthTimeoutMs;
  while (o.now() < deadline) {
    if (await probeHealth()) {
      return { state: "healthy", version: labelled(probeVersion()) };
    }
    if (!o.current()) return { state: "superseded" };
    await o.sleep(o.pollMs);
  }
  return o.current() ? { state: "timeout" } : { state: "superseded" };
}

/** Never let a label's failure become an unhandled rejection. */
function labelled(p: Promise<string | null>): Promise<string | null> {
  return p.catch(() => null);
}

/** The label wins if it arrives within `ms`; otherwise the fallback does. */
function within(
  p: Promise<string | null>,
  fallback: string | null,
  ms: number,
  sleep: (ms: number) => Promise<void>,
): Promise<string | null> {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

import type { RivalOutcome } from "./daemon-rival.ts";

export const HEALTH_POLL_MS = 50;
export const HEALTH_TIMEOUT_MS = 15_000;
export const LABEL_WAIT_MS = 250;

export type SpawnResult = { ok: true; pid: number } | { ok: false; reason: string };

export type HandshakeOptions = {
  probeHealth: () => Promise<boolean>;
  binaryVersion: () => Promise<string | null>;
  probeVersion: () => Promise<string | null>;
  ownsChild: () => boolean;
  waitForRival: () => Promise<RivalOutcome>;
  stuckReason: string;
  spawn: () => SpawnResult;
  isCurrent?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  healthTimeoutMs?: number;
  labelWaitMs?: number;
};

export type HandshakeOutcome =
  | { state: "external"; version: string; expected: string | null }
  | { state: "spawned"; version: string; pid: number }
  | { state: "unhealthy" }
  | { state: "unavailable"; reason: string }
  | { state: "superseded" };

export async function bringUpDaemon(opts: HandshakeOptions): Promise<HandshakeOutcome> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const current = opts.isCurrent ?? (() => true);
  const pollMs = opts.pollMs ?? HEALTH_POLL_MS;
  const healthTimeoutMs = opts.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;
  const labelWaitMs = opts.labelWaitMs ?? LABEL_WAIT_MS;
  const within = (p: Promise<string | null>) => Promise.race([p, sleep(labelWaitMs).then(() => null)]);

  let healthy = await opts.probeHealth();
  if (!current()) return { state: "superseded" };

  // Start `kin version` after first health probe so a warm daemon isn't delayed by spawning.
  const expected = opts.binaryVersion().catch(() => null);

  if (!healthy && !opts.ownsChild()) {
    const outcome = await opts.waitForRival();
    if (!current()) return { state: "superseded" };
    if (outcome === "stuck") return { state: "unavailable", reason: opts.stuckReason };
    healthy = outcome === "healthy";
  }

  if (healthy) {
    const [version, expectedVersion] = await Promise.all([
      within(opts.probeVersion().catch(() => null)),
      within(expected),
    ]);
    if (!current()) return { state: "superseded" };
    return { state: "external", version: version ?? "unknown", expected: expectedVersion };
  }

  if (!current()) return { state: "superseded" };
  const spawned = opts.spawn();
  if (!spawned.ok) return { state: "unavailable", reason: spawned.reason };

  const deadline = now() + healthTimeoutMs;
  let runningVersion: Promise<string | null> | null = null;
  while (now() < deadline) {
    if (await opts.probeHealth()) {
      runningVersion = opts.probeVersion().catch(() => null);
      break;
    }
    if (!current()) return { state: "superseded" };
    await sleep(pollMs);
  }
  if (!runningVersion) return current() ? { state: "unhealthy" } : { state: "superseded" };

  const [version, expectedVersion] = await Promise.all([within(runningVersion), within(expected)]);
  if (!current()) return { state: "superseded" };
  return { state: "spawned", version: version ?? expectedVersion ?? "unknown", pid: spawned.pid };
}

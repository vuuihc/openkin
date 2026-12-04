export type TraceEnv = Record<string, string | undefined>;

const TRACE_ENV = "KIN_STARTUP_TRACE";
const ORIGIN_ENV = "KIN_STARTUP_ORIGIN_MS";

/** How old an exported origin may be before it is a leftover, not this launch. */
export const STARTUP_TRACE_MAX_AGE_MS = 10 * 60 * 1000;

export function resolveStartupOrigin(env: TraceEnv, now: number): number {
  const raw = env[ORIGIN_ENV];
  if (raw === undefined || raw === "") return now;
  if (!/^-?\d+$/.test(raw)) return now;
  const origin = Number(raw);
  if (!Number.isSafeInteger(origin)) return now;
  const age = now - origin;
  if (age < 0 || age > STARTUP_TRACE_MAX_AGE_MS) return now;
  return origin;
}

/** The one trace line for a mark, without its newline. */
export function formatMark(name: string, ms: number): string {
  return `[kin-desktop] trace ${name} ${ms}`;
}

export function createStartupTrace(
  env: TraceEnv,
  now: () => number,
  write: (line: string) => void,
): (name: string) => void {
  const enabled = env[TRACE_ENV] === "1";
  const origin = enabled ? resolveStartupOrigin(env, now()) : now();
  if (!enabled) return () => {};
  return (name: string) => {
    const ms = Math.max(0, Math.floor(now() - origin));
    try {
      write(formatMark(name, ms));
    } catch {
      /* logging is never fatal */
    }
  };
}

let cached: ((name: string) => void) | null = null;

/** Record one startup mark. No-op unless KIN_STARTUP_TRACE=1. */
export function traceStartup(name: string): void {
  cached ??= createStartupTrace(process.env, Date.now, (line) => {
    process.stdout.write(`${line}\n`);
  });
  cached(name);
}

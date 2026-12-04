export type TraceEnv = Record<string, string | undefined>;

export const STARTUP_TRACE_MAX_AGE_MS = 10 * 60 * 1000;

export function resolveStartupOrigin(env: TraceEnv, now: number): number {
  const raw = env.KIN_STARTUP_ORIGIN_MS;
  if (!raw || !/^-?\d+$/.test(raw)) return now;
  const origin = Number(raw);
  const age = now - origin;
  return Number.isSafeInteger(origin) && age >= 0 && age <= STARTUP_TRACE_MAX_AGE_MS ? origin : now;
}

export const formatMark = (name: string, ms: number): string => `[kin-desktop] trace ${name} ${ms}`;

export function createStartupTrace(env: TraceEnv, now: () => number, write: (line: string) => void): (name: string) => void {
  if (env.KIN_STARTUP_TRACE !== "1") return () => {};
  const origin = resolveStartupOrigin(env, now());
  return (name: string) => {
    try {
      write(formatMark(name, Math.max(0, Math.floor(now() - origin))));
    } catch {
      /* logging is never fatal */
    }
  };
}

let cached: ((name: string) => void) | null = null;

export function traceStartup(name: string): void {
  cached ??= createStartupTrace(process.env, Date.now, (line) => process.stdout.write(`${line}\n`));
  cached(name);
}

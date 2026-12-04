export type RoutineRule =
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekdays"; hour: number; minute: number }
  | { kind: "weekly"; hour: number; minute: number; weekdays: number[] }
  | { kind: "monthly"; hour: number; minute: number; days: number[] }
  | { kind: "minutes"; every: number }
  | { kind: "hours"; every: number }
  | { kind: "once" };

/** A rule describing when a recurring routine should run. */

export const ROUTINE_HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const;
export const ROUTINE_MINUTE_STEPS = [5, 10, 15, 20, 30] as const;

export type RoutineRuleKind = RoutineRule["kind"];

/** The browser's zone, which is the one the picker is expressed in. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Whether the platform knows this zone name (the daemon rejects unknown ones). */
function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function parseRuleJson(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function ruleTimeZone(raw: string | null | undefined): string | null {
  const data = parseRuleJson(raw);
  if (!data) return null;
  const zone = data.time_zone;
  if (zone === undefined || zone === null || zone === "") return "";
  if (typeof zone !== "string") return null;
  const trimmed = zone.trim();
  if (!trimmed) return "";
  return isKnownTimeZone(trimmed) ? trimmed : null;
}

export function serializeRoutineRule(
  rule: RoutineRule | null,
  onceAt: number | null,
  zone: string = localTimeZone(),
): string {
  if (!rule) return "";
  if (rule.kind === "once") {
    if (onceAt == null) return "";
    return JSON.stringify({ kind: "once", at: onceAt, time_zone: zone });
  }
  if (rule.kind === "minutes" || rule.kind === "hours") {
    return JSON.stringify({ kind: rule.kind, every: rule.every, time_zone: zone });
  }
  const base = {
    kind: rule.kind,
    hour: rule.hour,
    minute: rule.minute,
    time_zone: zone,
  };
  if (rule.kind === "weekly") {
    return JSON.stringify({ ...base, weekdays: [...rule.weekdays].sort((a, b) => a - b) });
  }
  if (rule.kind === "monthly") {
    return JSON.stringify({ ...base, days: [...rule.days].sort((a, b) => a - b) });
  }
  return JSON.stringify(base);
}

function clockField(row: Record<string, unknown>, key: string, max: number): number | null {
  const v = row[key];
  if (v === undefined || v === null) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) return null;
  return v;
}

/** A day list the daemon would accept: integers in range, no repeats, non-empty. */
function dayList(
  row: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number[] | null {
  const raw = row[key];
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const days: number[] = [];
  for (const d of raw) {
    if (typeof d !== "number" || !Number.isInteger(d) || d < min || d > max) return null;
    if (days.includes(d)) return null;
    days.push(d);
  }
  return days;
}

function stepField(kind: "minutes" | "hours", raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  const steps: readonly number[] = kind === "minutes" ? ROUTINE_MINUTE_STEPS : ROUTINE_HOUR_STEPS;
  return steps.includes(raw) ? raw : null;
}

export function parseRoutineRule(raw: string | null | undefined): RoutineRule | null {
  const row = parseRuleJson(raw);
  if (!row) return null;
  const kind = row.kind;
  const zone = row.time_zone;
  if (zone !== undefined && zone !== null && zone !== "") {
    if (typeof zone !== "string" || !isKnownTimeZone(zone.trim())) return null;
  }
  switch (kind) {
    case "daily":
    case "weekdays": {
      const hour = clockField(row, "hour", 23);
      const minute = clockField(row, "minute", 59);
      if (hour == null || minute == null) return null;
      return { kind, hour, minute };
    }
    case "weekly": {
      const hour = clockField(row, "hour", 23);
      const minute = clockField(row, "minute", 59);
      const days = dayList(row, "weekdays", 0, 6);
      if (hour == null || minute == null || !days) return null;
      return { kind, hour, minute, weekdays: days };
    }
    case "monthly": {
      const hour = clockField(row, "hour", 23);
      const minute = clockField(row, "minute", 59);
      const days = dayList(row, "days", 1, 31);
      if (hour == null || minute == null || !days) return null;
      return { kind, hour, minute, days };
    }
    case "once": {
      const at = row.at;
      if (typeof at !== "number" || !Number.isInteger(at) || at <= 0) return null;
      return { kind: "once" };
    }
    case "minutes":
    case "hours": {
      const every = stepField(kind, row.every);
      if (every == null) return null;
      return { kind, every };
    }
    default:
      return null;
  }
}

/** "09:05" for a rule's time of day. */
export function formatRuleTime(rule: RoutineRule): string {
  if (rule.kind === "once" || rule.kind === "minutes" || rule.kind === "hours") return "";
  return `${pad(rule.hour)}:${pad(rule.minute)}`;
}

export function describeRoutineRule(
  rule: RoutineRule | null,
  tr: (key: string, params?: Record<string, string | number>) => string,
): string | null {
  if (!rule) return null;
  const time = formatRuleTime(rule);
  switch (rule.kind) {
    case "daily":
      return tr("routines.ruleDaily", { time });
    case "weekdays":
      return tr("routines.ruleWeekdays", { time });
    case "weekly":
      return tr("routines.ruleWeekly", {
        time,
        days: rule.weekdays.map((d) => tr(`routines.weekday${d}`)).join(", "),
      });
    case "monthly":
      return tr("routines.ruleMonthly", { time, days: rule.days.join(", ") });
    case "minutes":
      return tr("routines.ruleEveryMinutes", { every: rule.every });
    case "hours":
      return tr("routines.ruleEveryHours", { every: rule.every });
    case "once":
      return null;
  }
}

export function defaultOnceLocalValue(from = new Date()): string {
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

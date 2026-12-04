import { useMemo } from "react";
import { useT } from "../../i18n/react";
import Button from "../ui/Button";
import SearchSelect, { type SearchSelectOption } from "../ui/SearchSelect";
import {
  localTimeZone,
  ROUTINE_HOUR_STEPS,
  ROUTINE_MINUTE_STEPS,
  type RoutineRule,
} from "../../lib/routineRecurrence";

export const ROUTINE_INTERVAL_PRESETS = [
  { secs: 3600, key: "interval1h" as const },
  { secs: 21600, key: "interval6h" as const },
  { secs: 86400, key: "interval1d" as const },
  { secs: 604800, key: "interval1w" as const },
];

/** Local datetime-local string → unix ms, or null if empty/invalid. */
export function parseLocalDateTime(value: string): number | null {
  const v = value.trim();
  if (!v) return null;
  const ms = new Date(v).getTime();
  if (Number.isNaN(ms)) return null;
  return ms;
}

/** Default datetime-local value: next top of the hour (or +1h if already past). */
export function defaultNextRunLocal(from = new Date()): string {
  const d = new Date(from);
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return toLocalInputValue(d);
}

export function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

function formatRuleInstant(ms: number, zone?: string | null): string {
  const date = new Date(ms);
  if (!zone) return date.toLocaleString();
  try {
    return date.toLocaleString(undefined, { timeZone: zone });
  } catch {
    return date.toLocaleString();
  }
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

type Props = {
  intervalSecs: number;
  onIntervalChange: (secs: number) => void;
  /** datetime-local string; empty = run ASAP (next tick). */
  nextRunLocal: string;
  onNextRunLocalChange: (v: string) => void;
  rule: RoutineRule | null;
  onRuleChange: (rule: RoutineRule | null) => void;
  ruleZone?: string | null;
  nextRunPreview?: number | null;
  disabled?: boolean;
  /** Compact single-row layout for composer footer. */
  compact?: boolean;
};

/** The option value for the current schedule. */
function selectValue(rule: RoutineRule | null, intervalSecs: number): string {
  if (rule) return rule.kind;
  return `interval:${intervalSecs}`;
}

export default function RoutineScheduleFields({
  intervalSecs,
  onIntervalChange,
  nextRunLocal,
  onNextRunLocalChange,
  rule,
  onRuleChange,
  ruleZone,
  nextRunPreview,
  disabled,
  compact,
}: Props) {
  const tr = useT();
  const value = selectValue(rule, intervalSecs);
  const known = useMemo(
    () => rule !== null || ROUTINE_INTERVAL_PRESETS.some((p) => p.secs === intervalSecs),
    [rule, intervalSecs],
  );

  const hint = useMemo(() => {
    if (rule && rule.kind !== "once") {
      if (ruleZone === "") return tr("routines.ruleTimezoneDaemon");
      return tr("routines.ruleTimezone", { zone: ruleZone || localTimeZone() });
    }
    const ms = parseLocalDateTime(nextRunLocal);
    if (ms == null) return tr("routines.nextRunAsap");
    try {
      return tr("routines.nextRunAt", { when: new Date(ms).toLocaleString() });
    } catch {
      return tr("routines.nextRunAsap");
    }
  }, [rule, ruleZone, nextRunLocal, tr]);

  function choose(next: string) {
    if (next.startsWith("interval:")) {
      onRuleChange(null);
      onIntervalChange(Number(next.slice("interval:".length)));
      return;
    }
    const kind = next as RoutineRule["kind"];
    if (rule && rule.kind === kind) return;
    switch (kind) {
      case "daily":
      case "weekdays":
        onRuleChange({ kind, hour: 9, minute: 0 });
        return;
      case "weekly":
        onRuleChange({ kind, hour: 9, minute: 0, weekdays: [1] });
        return;
      case "monthly":
        onRuleChange({ kind, hour: 9, minute: 0, days: [1] });
        return;
      case "hours":
        onRuleChange({ kind: "hours", every: 6 });
        return;
      case "minutes":
        onRuleChange({ kind: "minutes", every: 15 });
        return;
      case "once":
        onRuleChange({ kind: "once" });
        return;
    }
  }

  const clockRule =
    rule &&
    (rule.kind === "daily" ||
      rule.kind === "weekdays" ||
      rule.kind === "weekly" ||
      rule.kind === "monthly")
      ? rule
      : null;
  const stepRule = rule && (rule.kind === "minutes" || rule.kind === "hours") ? rule : null;

  const repeatOptions: SearchSelectOption[] = [
    ...ROUTINE_INTERVAL_PRESETS.map((p) => ({
      id: `interval:${p.secs}`,
      label: tr(`routines.${p.key}`),
      group: tr("routines.repeatIntervalGroup"),
    })),
    ...(
      [
        ["daily", "routines.repeatDaily"],
        ["weekdays", "routines.repeatWeekdays"],
        ["weekly", "routines.repeatWeekly"],
        ["monthly", "routines.repeatMonthly"],
        ["hours", "routines.repeatEveryHours"],
        ["minutes", "routines.repeatEveryMinutes"],
        ["once", "routines.repeatOnce"],
      ] as const
    ).map(([id, key]) => ({
      id,
      label: tr(key),
      group: tr("routines.repeatRuleGroup"),
    })),
  ];
  const stepOptions: SearchSelectOption[] = stepRule
    ? (stepRule.kind === "minutes" ? ROUTINE_MINUTE_STEPS : ROUTINE_HOUR_STEPS).map((step) => ({
        id: String(step),
        label: tr(stepRule.kind === "minutes" ? "routines.everyNMinutes" : "routines.everyNHours", {
          n: step,
        }),
      }))
    : [];

  return (
    <div
      className={compact ? "flex flex-wrap items-end gap-x-3 gap-y-2" : "grid gap-3 sm:grid-cols-2"}
    >
      <div className="block min-w-[8rem]">
        <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
          {tr("routines.repeatLabel")}
        </span>
        <SearchSelect
          variant="field"
          className="mt-1 text-body"
          label={tr("routines.repeatLabel")}
          value={known ? value : `interval:${intervalSecs}`}
          options={repeatOptions}
          onChange={choose}
          disabled={disabled}
        />
      </div>

      {stepRule ? (
        <div className="block min-w-[8rem]">
          <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
            {tr("routines.everyLabel")}
          </span>
          <SearchSelect
            variant="field"
            className="mt-1 text-body"
            label={tr("routines.everyLabel")}
            value={String(stepRule.every)}
            options={stepOptions}
            onChange={(every) => onRuleChange({ ...stepRule, every: Number(every) })}
            disabled={disabled}
          />
        </div>
      ) : clockRule ? (
        <>
          <label className="block min-w-[8rem]">
            <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
              {tr("routines.timeLabel")}
            </span>
            <input
              type="time"
              value={`${pad(clockRule.hour)}:${pad(clockRule.minute)}`}
              disabled={disabled}
              onChange={(e) => {
                const [h, m] = e.target.value.split(":");
                const hour = Number(h);
                const minute = Number(m);
                if (!Number.isFinite(hour) || !Number.isFinite(minute)) return;
                onRuleChange({ ...clockRule, hour, minute });
              }}
              className="mt-1 w-full rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-2.5 py-1.5 text-body text-kin-text outline-none focus:border-kin-blue/40 disabled:opacity-50"
            />
          </label>

          {clockRule.kind === "weekly" && (
            <fieldset className="block min-w-[12rem] flex-1">
              <legend className="text-caption font-medium uppercase tracking-label text-kin-muted">
                {tr("routines.weekdayLabel")}
              </legend>
              <div className="mt-1 flex gap-1">
                {WEEKDAYS.map((d) => {
                  const on = clockRule.weekdays.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      disabled={disabled}
                      aria-pressed={on}
                      aria-label={tr(`routines.weekday${d}`)}
                      onClick={() => {
                        const next = on
                          ? clockRule.weekdays.filter((x) => x !== d)
                          : [...clockRule.weekdays, d];
                        if (next.length === 0) return;
                        onRuleChange({ ...clockRule, weekdays: next });
                      }}
                      className={[
                        "h-9 w-9 rounded-lg text-caption font-medium transition-colors disabled:opacity-50",
                        on
                          ? "bg-kin-blue/15 text-kin-blue-ink"
                          : "bg-[var(--kin-fill)] text-kin-secondary hover:text-kin-text",
                      ].join(" ")}
                    >
                      {tr(`routines.weekday${d}`)}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          {clockRule.kind === "monthly" && (
            <label className="block min-w-[6rem]">
              <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
                {tr("routines.dayOfMonthLabel")}
              </span>
              <input
                type="number"
                min={1}
                max={31}
                value={clockRule.days[0] ?? 1}
                disabled={disabled}
                onChange={(e) => {
                  const day = Math.min(31, Math.max(1, Number(e.target.value) || 1));
                  onRuleChange({ ...clockRule, days: [day] });
                }}
                className="mt-1 w-full rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-2.5 py-1.5 text-body text-kin-text outline-none focus:border-kin-blue/40 disabled:opacity-50"
              />
            </label>
          )}
        </>
      ) : (
        <label className="block min-w-[12rem] flex-1">
          <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
            {rule && rule.kind === "once" ? tr("routines.onceLabel") : tr("routines.firstRunLabel")}
          </span>
          <input
            type="datetime-local"
            value={nextRunLocal}
            disabled={disabled}
            onChange={(e) => onNextRunLocalChange(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-2.5 py-1.5 text-body text-kin-text outline-none focus:border-kin-blue/40 disabled:opacity-50"
          />
        </label>
      )}

      {/* Its own line: in the compact strip the hint shares the row with the
          fields, and a wrapping sentence there squeezes the input it explains. */}
      <span className="block basis-full text-caption text-kin-muted">{hint}</span>

      {/* The daemon's own answer, not the form's arithmetic: for a repeated
          rule this is the first time its runs would actually land. A one-off
          already shows its instant in the field above. */}
      {rule && rule.kind !== "once" && nextRunPreview != null && (
        <span className="block basis-full text-caption text-kin-secondary">
          {tr("routines.nextRunPreview", {
            when: formatRuleInstant(nextRunPreview, ruleZone),
          })}
        </span>
      )}

      {!rule && nextRunLocal && (
        <Button
          variant="quiet"
          disabled={disabled}
          onClick={() => onNextRunLocalChange("")}
          className="group h-8 self-end px-2 py-1 text-body"
        >
          {/* Quiet inks its label at full strength at rest; this affordance is
              muted until it is hovered, the same idiom the chat selection bar
              uses for its inline text actions. */}
          <span className="text-kin-muted transition-colors group-hover:text-kin-text">
            {tr("routines.clearFirstRun")}
          </span>
        </Button>
      )}
    </div>
  );
}

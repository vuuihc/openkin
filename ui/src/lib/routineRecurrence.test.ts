import { describe, expect, it } from "vitest";
import {
  defaultOnceLocalValue,
  describeRoutineRule,
  formatRuleTime,
  parseRoutineRule,
  ruleTimeZone,
  serializeRoutineRule,
  type RoutineRule,
} from "./routineRecurrence";

const tr = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(",")})` : key;

describe("routine recurrence", () => {
  it("serializes, sorts days, preserves timezone, and round-trips every rule kind", () => {
    const rules: RoutineRule[] = [
      { kind: "daily", hour: 9, minute: 5 },
      { kind: "weekdays", hour: 8, minute: 30 },
      { kind: "weekly", hour: 18, minute: 0, weekdays: [1, 3] },
      { kind: "monthly", hour: 9, minute: 0, days: [1, 15] },
      { kind: "minutes", every: 15 },
      { kind: "hours", every: 6 },
      { kind: "once" },
    ];
    for (const rule of rules) {
      const raw = serializeRoutineRule(rule, rule.kind === "once" ? 1_800_000_000_000 : null);
      expect(parseRoutineRule(raw)).toEqual(rule);
    }

    expect(serializeRoutineRule(null, null)).toBe("");
    expect(serializeRoutineRule({ kind: "once" }, null)).toBe("");
    expect((JSON.parse(serializeRoutineRule({ kind: "weekly", hour: 18, minute: 0, weekdays: [5, 1, 3] }, null)) as { weekdays: number[] }).weekdays).toEqual([1, 3, 5]);
    expect((JSON.parse(serializeRoutineRule({ kind: "monthly", hour: 9, minute: 0, days: [31, 1, 15] }, null)) as { days: number[] }).days).toEqual([1, 15, 31]);
    expect(JSON.parse(serializeRoutineRule({ kind: "hours", every: 6 }, null, "Asia/Shanghai"))).toEqual({
      kind: "hours",
      every: 6,
      time_zone: "Asia/Shanghai",
    });
  });

  it("parses edge steps, defaults missing clock fields, and validates time zones", () => {
    expect(parseRoutineRule(`{"kind":"minutes","every":5}`)).toEqual({ kind: "minutes", every: 5 });
    expect(parseRoutineRule(`{"kind":"minutes","every":30}`)).toEqual({ kind: "minutes", every: 30 });
    expect(parseRoutineRule(`{"kind":"hours","every":12}`)).toEqual({ kind: "hours", every: 12 });
    expect(parseRoutineRule(`{"kind":"daily"}`)).toEqual({ kind: "daily", hour: 0, minute: 0 });

    expect(ruleTimeZone(`{"kind":"daily","hour":9,"time_zone":"Asia/Shanghai"}`)).toBe("Asia/Shanghai");
    expect(ruleTimeZone(`{"kind":"daily","hour":9}`)).toBe("");
    expect(ruleTimeZone(`{"kind":"daily","hour":9,"time_zone":""}`)).toBe("");
    expect(ruleTimeZone(`{"kind":"daily","hour":9,"time_zone":"Mars/Olympus"}`)).toBeNull();
    expect(ruleTimeZone("not json")).toBeNull();
    expect(ruleTimeZone(null)).toBeNull();
  });

  it.each([
    "", "   ", "not json", "[]",
    `{"kind":"hourly","hour":1}`, `{"kind":"weekly","hour":9}`, `{"kind":"weekly","hour":9,"weekdays":[9]}`,
    `{"kind":"weekly","hour":9,"weekdays":[1,1]}`, `{"kind":"monthly","hour":9,"days":[0]}`,
    `{"kind":"daily","hour":25,"minute":0}`, `{"kind":"daily","hour":9,"minute":60}`,
    `{"kind":"daily","hour":9,"time_zone":"Mars/Olympus"}`, `{"kind":"once"}`, `{"kind":"once","at":0}`,
    `{"kind":"minutes","every":1}`, `{"kind":"minutes","every":7}`, `{"kind":"minutes","every":45}`,
    `{"kind":"minutes","every":7.5}`, `{"kind":"minutes","every":"15"}`,
    `{"kind":"hours","every":5}`, `{"kind":"hours","every":13}`, `{"kind":"hours"}`,
  ])("rejects invalid rule %s", (raw) => {
    expect(parseRoutineRule(raw)).toBeNull();
  });

  it("formats rule time, describes rules, and computes default once timestamp", () => {
    expect(formatRuleTime({ kind: "daily", hour: 9, minute: 5 })).toBe("09:05");
    expect(formatRuleTime({ kind: "daily", hour: 23, minute: 59 })).toBe("23:59");
    expect(formatRuleTime({ kind: "minutes", every: 30 })).toBe("");
    expect(formatRuleTime({ kind: "once" })).toBe("");

    expect(describeRoutineRule(null, tr)).toBeNull();
    expect(describeRoutineRule({ kind: "once" }, tr)).toBeNull();
    expect(describeRoutineRule({ kind: "daily", hour: 9, minute: 0 }, tr)).toBe("routines.ruleDaily(time=09:00)");
    expect(describeRoutineRule({ kind: "weekly", hour: 18, minute: 0, weekdays: [1, 3] }, tr)).toBe("routines.ruleWeekly(time=18:00,days=routines.weekday1, routines.weekday3)");
    expect(describeRoutineRule({ kind: "monthly", hour: 9, minute: 0, days: [1, 15] }, tr)).toBe("routines.ruleMonthly(time=09:00,days=1, 15)");
    expect(describeRoutineRule({ kind: "minutes", every: 30 }, tr)).toBe("routines.ruleEveryMinutes(every=30)");
    expect(describeRoutineRule({ kind: "hours", every: 6 }, tr)).toBe("routines.ruleEveryHours(every=6)");

    expect(defaultOnceLocalValue(new Date(2026, 2, 2, 14, 37))).toBe("2026-03-02T15:00");
  });
});

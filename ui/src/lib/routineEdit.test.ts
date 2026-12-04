import { describe, expect, it } from "vitest";
import type { Routine } from "../api/client";
import { parseLocalDateTime, toLocalInputValue } from "../components/routine/RoutineScheduleFields";
import { routineForm, routinePatch, routineTitle } from "./routineEdit";
import { localTimeZone, serializeRoutineRule, type RoutineRule } from "./routineRecurrence";

const routine = (overrides: Partial<Routine> = {}): Routine => ({
  id: "r1", cwd: "/work/project", agent: "kin", permission_mode: "default", prompt: "summarise the open issues",
  interval_secs: 86400, enabled: true, next_due_at: 1_700_000_000_000, consec_failures: 0, created_at: 1_600_000_000_000,
  title: "Open issues", missed_run_policy: "coalesce", lane: "", ...overrides,
});
const daily = (hour = 9, minute = 0): RoutineRule => ({ kind: "daily", hour, minute });
const form = (r: Routine, changes: Partial<ReturnType<typeof routineForm>> = {}) => ({ ...routineForm(r), ...changes });

describe("routineEdit", () => {
  it("returns null when unchanged or only whitespace/weekday-order/minute-roundtrip differs", () => {
    expect(routinePatch(routine(), form(routine()))).toBeNull();
    const ruled = routine({ recurrence: serializeRoutineRule(daily(), null) });
    expect(routinePatch(ruled, form(ruled))).toBeNull();
    const weekly = routine({ recurrence: JSON.stringify({ kind: "weekly", hour: 8, minute: 30, weekdays: [1, 3, 5], time_zone: "UTC" }) });
    expect(routinePatch(weekly, form(weekly, { rule: { kind: "weekly", hour: 8, minute: 30, weekdays: [5, 1, 3] } }))).toBeNull();
    expect(routinePatch(routine({ prompt: "p\n" }), form(routine({ prompt: "p\n" }), { prompt: "  p  " }))).toBeNull();
    expect(routinePatch(routine({ model: "m1" }), form(routine({ model: "m1" }), { model: "  m1 " }))).toBeNull();
    expect(routinePatch(routine({ permission_mode: "plan" }), form(routine({ permission_mode: "plan" })))).toBeNull();

    const stored = 1_700_000_012_345;
    const r = routine({ next_due_at: stored });
    expect(routinePatch(r, form(r, { title: "Renamed", nextRunMs: parseLocalDateTime(toLocalInputValue(new Date(stored))) }))).toEqual({ title: "Renamed" });
  });

  it("patches scalar fields only when changed and preserves time_zone across rule edits", () => {
    const r = routine({ recurrence: serializeRoutineRule(daily(), null), title: "A".repeat(60) });
    expect(routinePatch(r, form(r, { title: "Weekly" }))).toEqual({ title: "Weekly" });
    expect(routinePatch(r, form(r, { title: "" }))).toEqual({ title: "summarise the open issues" });
    expect(routinePatch(r, form(r, { prompt: "new" }))).toEqual({ prompt: "new" });
    expect(routinePatch(r, form(r, { agent: "claude-code" }))).toEqual({ agent: "claude-code" });
    expect(routinePatch(r, form(r, { permissionMode: "accept_edits" }))).toEqual({ permission_mode: "accept_edits" });
    expect(routinePatch(r, form(r, { model: "sonnet" }))).toEqual({ model: "sonnet" });
    expect(routinePatch(routine({ model: "m" }), form(routine({ model: "m" }), { model: "" }))).toEqual({ model: "" });

    expect(routinePatch(r, form(r, { conversationMode: "continue" }))).toBeNull();
    expect(routinePatch(routine({ conversation_mode: "" }), form(routine({ conversation_mode: "" })))).toBeNull();
    expect(routinePatch(r, form(r, { conversationMode: "fresh" }))).toEqual({ conversation_mode: "fresh" });
    expect(routinePatch(routine({ conversation_mode: "fresh" }), form(routine({ conversation_mode: "fresh" }), { conversationMode: "continue" }))).toEqual({ conversation_mode: "continue" });

    const foreign = ["Asia/Shanghai", "America/New_York", "Europe/Berlin"].find((z) => z !== localTimeZone())!;
    const step = routine({ recurrence: JSON.stringify({ kind: "hours", every: 6, time_zone: "Asia/Shanghai" }) });
    expect(routinePatch(step, form(step, { prompt: "new" }))).toEqual({ prompt: "new" });
    expect(JSON.parse(String(routinePatch(step, form(step, { rule: { kind: "hours", every: 4 } }))?.recurrence))).toEqual({ kind: "hours", every: 4, time_zone: "Asia/Shanghai" });
    const zoned = routine({ recurrence: JSON.stringify({ kind: "weekly", hour: 9, minute: 0, weekdays: [1], time_zone: foreign }) });
    expect(JSON.parse(String(routinePatch(zoned, form(zoned, { rule: { kind: "weekly", hour: 9, minute: 0, weekdays: [2] } }))?.recurrence))).toMatchObject({ weekdays: [2], time_zone: foreign });
    const unzoned = routine({ recurrence: JSON.stringify({ kind: "weekly", hour: 9, minute: 0, weekdays: [1] }) });
    expect(JSON.parse(String(routinePatch(unzoned, form(unzoned, { rule: { kind: "weekly", hour: 9, minute: 0, weekdays: [2] } }))?.recurrence))).toMatchObject({ weekdays: [2], time_zone: "" });
  });

  it("handles schedule conversions, one-off timestamps, corrupt rules, and routineTitle", () => {
    const ruled = routine({ recurrence: serializeRoutineRule(daily(), null) });
    expect(JSON.parse(String(routinePatch(ruled, form(ruled, { rule: { kind: "weekdays", hour: 9, minute: 0 }, nextRunMs: 1_800_000_000_000 }))?.recurrence)).kind).toBe("weekdays");
    expect(JSON.parse(String(routinePatch(ruled, form(ruled, { rule: { kind: "minutes", every: 30 } }))?.recurrence)).kind).toBe("minutes");
    const minStep = routine({ recurrence: serializeRoutineRule({ kind: "minutes", every: 15 }, null) });
    expect(JSON.parse(String(routinePatch(minStep, form(minStep, { rule: daily() }))?.recurrence)).kind).toBe("daily");

    const interval = routine();
    expect(Object.keys(routinePatch(interval, form(interval, { rule: daily(), nextRunMs: interval.next_due_at })) ?? {})).toEqual(["recurrence"]);
    expect(routinePatch(ruled, form(ruled, { rule: null, intervalSecs: 3600, nextRunMs: 1_800_000_000_000 }))).toEqual({ recurrence: "", interval_secs: 3600, next_due_at: 1_800_000_000_000 });
    expect(routinePatch(interval, form(interval, { intervalSecs: 3600 }))).toEqual({ interval_secs: 3600 });
    expect(routinePatch(interval, form(interval, { nextRunMs: 1_800_000_000_000 }))).toEqual({ next_due_at: 1_800_000_000_000 });
    expect(routinePatch(interval, form(interval, { nextRunMs: null }), 1_800_000_000_000)).toEqual({ next_due_at: 1_800_000_000_000 });

    const toOnce = routinePatch(interval, form(interval, { rule: { kind: "once" }, nextRunMs: 1_800_000_000_000 }));
    expect(JSON.parse(String(toOnce?.recurrence))).toMatchObject({ kind: "once", at: 1_800_000_000_000 });
    expect(toOnce).not.toHaveProperty("next_due_at");
    expect(routinePatch(ruled, form(ruled, { rule: { kind: "once" }, nextRunMs: null }))).toBeNull();

    const once = routine({ recurrence: JSON.stringify({ kind: "once", at: 1_700_000_000_000, time_zone: "UTC" }) });
    const retime = routinePatch(once, form(once, { nextRunMs: 1_800_000_000_000 }));
    expect(retime?.next_due_at).toBe(1_800_000_000_000);
    expect(JSON.parse(String(retime?.recurrence)).at).toBe(1_800_000_000_000);
    expect(routinePatch(once, form(once, { nextRunMs: parseLocalDateTime(toLocalInputValue(new Date(once.next_due_at))) }))).toBeNull();

    expect(routinePatch(routine({ recurrence: "{not json" }), form(routine({ recurrence: "{not json" }), { intervalSecs: 3600, nextRunMs: 1_800_000_000_000 }))).toEqual({
      recurrence: "", interval_secs: 3600, next_due_at: 1_800_000_000_000,
    });
    expect(routineTitle("", "fix the tests")).toBe("fix the tests");
    expect(routineTitle("  ", "一".repeat(60))).toBe("一".repeat(48) + "…");
  });
});

import type { PatchRoutineBody, Routine } from "../api/client";
import { normalizePermissionMode } from "./permissionMode";
import {
  conversationModeOf,
  type ConversationMode,
} from "./routineConversation";
import {
  localTimeZone,
  parseRoutineRule,
  ruleTimeZone,
  serializeRoutineRule,
  type RoutineRule,
} from "./routineRecurrence";

/** The form fields an edit can change, as the page holds them. */
export type RoutineForm = {
  title: string;
  prompt: string;
  cwd: string;
  agent: string;
  /** The agent model the routine's runs start with; "" = the agent default. */
  model: string;
  permissionMode: string;
  /** Where each run's agent session starts; the signed default is "continue". */
  conversationMode: ConversationMode;
  intervalSecs: number;
  rule: RoutineRule | null;
  /** The first/next run the form holds, in ms; read for intervals and one-offs. */
  nextRunMs: number | null;
  ruleZone: string | null;
};

/** The form a routine opens with. */
export function routineForm(routine: Routine): RoutineForm {
  return {
    title: routine.title ?? "",
    prompt: routine.prompt,
    cwd: routine.cwd,
    agent: routine.agent ?? "",
    model: routine.model ?? "",
    permissionMode: routine.permission_mode,
    conversationMode: conversationModeOf(routine),
    intervalSecs: routine.interval_secs,
    rule: parseRoutineRule(routine.recurrence),
    nextRunMs: routine.next_due_at || null,
    ruleZone: ruleTimeZone(routine.recurrence),
  };
}

export function routineTitle(title: string, prompt: string): string {
  const runes = Array.from(title.trim() || prompt.trim());
  return runes.length > 48 ? runes.slice(0, 48).join("") + "…" : runes.join("");
}

function ruleShape(rule: RoutineRule): string {
  switch (rule.kind) {
    case "once":
      return "once";
    case "daily":
      return `daily ${rule.hour}:${rule.minute}`;
    case "weekdays":
      return `weekdays ${rule.hour}:${rule.minute}`;
    case "weekly":
      return `weekly ${rule.hour}:${rule.minute} ${[...rule.weekdays].sort((a, b) => a - b).join(",")}`;
    case "monthly":
      return `monthly ${rule.hour}:${rule.minute} ${[...rule.days].sort((a, b) => a - b).join(",")}`;
    case "minutes":
      return `minutes ${rule.every}`;
    case "hours":
      return `hours ${rule.every}`;
  }
}

function sameMinute(a: number, b: number): boolean {
  return Math.floor(a / 60_000) === Math.floor(b / 60_000);
}

function schedulePatch(
  routine: Routine,
  original: RoutineRule | null,
  form: RoutineForm,
  now: number,
): PatchRoutineBody {
  const nextRunMs = form.nextRunMs;
  const nextRun = nextRunMs ?? now;
  const zone = form.ruleZone ?? localTimeZone();
  if (form.rule) {
    if (original && ruleShape(original) === ruleShape(form.rule)) {
      // The same rule. Only a one-off has an instant the reader can re-time.
      if (form.rule.kind !== "once") return {};
      if (nextRunMs == null || sameMinute(nextRunMs, routine.next_due_at)) return {};
      return {
        recurrence: serializeRoutineRule(form.rule, nextRunMs, zone),
        next_due_at: nextRunMs,
      };
    }
    const recurrence = serializeRoutineRule(form.rule, nextRunMs, zone);
    return recurrence ? { recurrence } : {};
  }
  if (original || (routine.recurrence ?? "").trim()) {
    return { recurrence: "", interval_secs: form.intervalSecs, next_due_at: nextRun };
  }
  const patch: PatchRoutineBody = {};
  if (form.intervalSecs !== routine.interval_secs) patch.interval_secs = form.intervalSecs;
  if (!sameMinute(nextRun, routine.next_due_at)) patch.next_due_at = nextRun;
  return patch;
}

export function routinePatch(
  routine: Routine,
  form: RoutineForm,
  now: number = Date.now(),
): PatchRoutineBody | null {
  const patch: PatchRoutineBody = {};
  const typedTitle = form.title.trim();
  const nextTitle = typedTitle || routineTitle("", form.prompt.trim());
  if (nextTitle !== (routine.title ?? "")) patch.title = nextTitle;
  const prompt = form.prompt.trim();
  if (prompt !== (routine.prompt ?? "").trim()) patch.prompt = prompt;
  const cwd = form.cwd.trim();
  if (cwd !== routine.cwd) patch.cwd = cwd;
  if ((form.agent ?? "") !== (routine.agent ?? "")) patch.agent = form.agent;
  if ((form.model ?? "").trim() !== (routine.model ?? "").trim()) {
    patch.model = form.model.trim();
  }
  if (
    normalizePermissionMode(form.permissionMode) !==
    normalizePermissionMode(routine.permission_mode)
  ) {
    patch.permission_mode = form.permissionMode;
  }
  if (form.conversationMode !== conversationModeOf(routine)) {
    patch.conversation_mode = form.conversationMode;
  }
  Object.assign(patch, schedulePatch(routine, parseRoutineRule(routine.recurrence), form, now));
  return Object.keys(patch).length > 0 ? patch : null;
}

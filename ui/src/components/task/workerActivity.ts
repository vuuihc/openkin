import type { TaskEvent, WorkerStep } from "../../api/client";
import { prettyToolName, type ToolStep } from "../chat/transcriptProjection";
import { readExecution } from "../chat/eventMeta";

/** How many tool calls a row shows before it says how many more there were. */
const WORKER_ACTIVITY_MAX_LINES = 4;

const WORKER_STEP_OFFSET = 1;

/** A plan row with the tool calls that belong to it. */
export type WorkerRow = {
  executionId: string;
  stepIndex: number;
  /** From the plan row when there is one, otherwise from the events. */
  agent: string;
  model?: string;
  /** Absent on a row the plan table does not have — see `unplanned`. */
  role?: string;
  access?: string;
  /** The plan row's status, or one read off the events when unplanned. */
  status: string;
  attempt?: number;
  resultSummary?: string;
  error?: string;
  /** Oldest first. Capped — see `total`. */
  activity: ToolStep[];
  /** Every tool call seen for this step, so a capped list can say so. */
  total: number;
  tokensIn: number;
  tokensOut: number;
  tokensKnown: boolean;
  unplanned: boolean;
};

/** The status of an unplanned row, which no row has told us the end of yet. */
export const WORKER_STATUS_UNPLANNED = "unplanned";

type Group = {
  executionId: string;
  stepIndex: number;
  activity: ToolStep[];
  byKey: Map<string, ToolStep>;
  /** Who the events say is running this step, for a row the plan has no name in. */
  agent: string;
  model?: string;
  attempts: Map<string, AttemptTokens>;
};

type AttemptTokens = {
  usageIn: number;
  usageOut: number;
  /** A usage event arrived, so this attempt's result is a repeat, not a source. */
  sawUsage: boolean;
  usageKnown: boolean;
  resultIn: number;
  resultOut: number;
  resultKnown: boolean;
};

function groupKey(executionId: string, stepIndex: number): string {
  return `${executionId}\u0000${stepIndex}`;
}

/** One of the numbers, keyed the way the adapters and the engine's decoder key it. */
function firstInt(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function usageTokens(p: Record<string, unknown>): { input: number; output: number } | undefined {
  const nested =
    p.usage && typeof p.usage === "object" ? (p.usage as Record<string, unknown>) : {};
  const input = firstInt(
    nested.input_tokens,
    nested.prompt_tokens,
    nested.tokens_in,
    p.input_tokens,
    p.prompt_tokens,
    p.tokens_in,
  );
  const output = firstInt(
    nested.output_tokens,
    nested.completion_tokens,
    nested.tokens_out,
    p.output_tokens,
    p.completion_tokens,
    p.tokens_out,
  );
  if (input === undefined && output === undefined) return undefined;
  return { input: input ?? 0, output: output ?? 0 };
}

/** What a row prints: per-attempt usage sums, else each attempt's result total. */
function groupTokens(group: Group | undefined): {
  tokensIn: number;
  tokensOut: number;
  tokensKnown: boolean;
} {
  if (!group) return { tokensIn: 0, tokensOut: 0, tokensKnown: false };
  let tokensIn = 0;
  let tokensOut = 0;
  let known = false;
  for (const attempt of group.attempts.values()) {
    if (attempt.sawUsage) {
      if (attempt.usageKnown) {
        tokensIn += attempt.usageIn;
        tokensOut += attempt.usageOut;
        known = true;
      }
      continue;
    }
    if (attempt.resultKnown) {
      tokensIn += attempt.resultIn;
      tokensOut += attempt.resultOut;
      known = true;
    }
  }
  return known ? { tokensIn, tokensOut, tokensKnown: true } : { tokensIn: 0, tokensOut: 0, tokensKnown: false };
}

function callKey(p: Record<string, unknown>, seq: number): string {
  return String(p.tool_use_id ?? p.id ?? `seq-${seq}`);
}

/** The one-line description of a call: the adapter's own summary when it sent one. */
function callSummary(p: Record<string, unknown>, name: string): string {
  const summary = typeof p.summary === "string" ? p.summary.trim() : "";
  return summary || prettyToolName(name);
}

function toolNameHint(p: Record<string, unknown>): string {
  const content = p.content as Record<string, unknown> | undefined;
  return firstString(
    content?.name,
    p.name,
    p.tool_name,
    (p.item as { type?: string } | undefined)?.type,
  );
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function workerActivity(
  events: TaskEvent[],
  steps: WorkerStep[],
  options: { maxLines?: number } = {},
): WorkerRow[] {
  const maxLines = options.maxLines ?? WORKER_ACTIVITY_MAX_LINES;
  const groups = new Map<string, Group>();

  for (const event of events) {
    if (
      event.type !== "tool_use" &&
      event.type !== "tool_result" &&
      event.type !== "usage" &&
      event.type !== "result"
    ) {
      continue;
    }
    const p = (event.payload ?? {}) as Record<string, unknown>;
    const exec = readExecution(p);
    // No step means no worker: the host's own run carries an execution id too.
    if (!exec || exec.step === undefined) continue;
    const runId = exec.runId || exec.id || "";
    if (!runId) continue;
    const stepIndex = exec.step - WORKER_STEP_OFFSET;
    if (stepIndex < 0) continue;

    const key = groupKey(runId, stepIndex);
    let group = groups.get(key);
    if (!group) {
      group = {
        executionId: runId,
        stepIndex,
        activity: [],
        byKey: new Map(),
        agent: exec.agent ?? "",
        model: exec.model,
        attempts: new Map(),
      };
      groups.set(key, group);
    } else {
      if (exec.agent) group.agent = exec.agent;
      if (exec.model) group.model = exec.model;
    }

    if (event.type === "usage" || event.type === "result") {
      const attemptKey = exec.id || runId;
      let attempt = group.attempts.get(attemptKey);
      if (!attempt) {
        attempt = {
          usageIn: 0,
          usageOut: 0,
          sawUsage: false,
          usageKnown: false,
          resultIn: 0,
          resultOut: 0,
          resultKnown: false,
        };
        group.attempts.set(attemptKey, attempt);
      }
      const tokens = usageTokens(p);
      if (event.type === "usage") {
        attempt.sawUsage = true;
        if (tokens) {
          attempt.usageIn += tokens.input;
          attempt.usageOut += tokens.output;
          attempt.usageKnown = true;
        }
      } else if (tokens) {
        attempt.resultIn = tokens.input;
        attempt.resultOut = tokens.output;
        attempt.resultKnown = true;
      }
      continue;
    }

    const applySummary = (step: ToolStep, nextName: string) => {
      const hadGeneric = step.summary === prettyToolName(step.name);
      if (nextName) step.name = nextName;
      if (typeof p.summary === "string" && p.summary.trim()) {
        step.summary = p.summary.trim();
      } else if (nextName && hadGeneric) {
        step.summary = prettyToolName(nextName);
      }
    };

    const nameHint = toolNameHint(p);
    const name = nameHint || "tool";
    const id = callKey(p, event.seq);
    const existing = group.byKey.get(id);
    if (event.type === "tool_use") {
      if (existing) {
        applySummary(existing, nameHint);
        continue;
      }
      const line: ToolStep = {
        kind: "tool",
        key: `tool-${id}`,
        speaker: group.agent,
        model: group.model,
        name,
        summary: callSummary(p, name),
        status: "running",
        input: p.input ?? (p.content as { input?: unknown } | undefined)?.input ?? p.content,
        seq: event.seq,
      };
      group.byKey.set(id, line);
      group.activity.push(line);
      continue;
    }

    const ok = p.ok !== false && p.status !== "error";
    const patch = {
      status: ok ? ("done" as const) : ("error" as const),
      output: typeof p.output === "string" ? p.output : undefined,
    };
    if (existing) {
      Object.assign(existing, patch);
      applySummary(existing, firstString(p.name, p.tool_name));
      continue;
    }
    const line: ToolStep = {
      kind: "tool",
      key: `tool-${id}`,
      speaker: group.agent,
      model: group.model,
      name,
      summary: callSummary(p, name),
      input: p.input,
      seq: event.seq,
      ...patch,
    };
    group.byKey.set(id, line);
    group.activity.push(line);
  }

  const rows: WorkerRow[] = [];
  const placed = new Set<string>();
  for (const step of steps) {
    const key = groupKey(step.execution_id, step.step_index);
    placed.add(key);
    const group = groups.get(key);
    rows.push({
      executionId: step.execution_id,
      stepIndex: step.step_index,
      agent: step.agent,
      model: step.model,
      role: step.role,
      access: step.access,
      status: step.status,
      attempt: step.attempt,
      resultSummary: step.result_summary,
      error: step.error,
      activity: capActivity(group?.activity ?? [], maxLines),
      total: group?.activity.length ?? 0,
      ...groupTokens(group),
      unplanned: false,
    });
  }

  const orphans = [...groups.values()]
    .filter((group) => !placed.has(groupKey(group.executionId, group.stepIndex)))
    .sort((a, b) =>
      a.executionId === b.executionId
        ? a.stepIndex - b.stepIndex
        : a.executionId.localeCompare(b.executionId),
    );
  for (const group of orphans) {
    const last = group.activity[group.activity.length - 1];
    rows.push({
      executionId: group.executionId,
      stepIndex: group.stepIndex,
      agent: group.agent,
      model: group.model,
      status: last?.status === "error" ? "failed" : WORKER_STATUS_UNPLANNED,
      activity: capActivity(group.activity, maxLines),
      total: group.activity.length,
      ...groupTokens(group),
      unplanned: true,
    });
  }
  return rows;
}

function capActivity(activity: ToolStep[], maxLines: number): ToolStep[] {
  if (activity.length <= maxLines) return activity;
  return activity.slice(activity.length - maxLines);
}

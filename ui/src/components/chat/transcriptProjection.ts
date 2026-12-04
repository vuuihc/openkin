import type { TaskEvent } from "../../api/client";
import { isCancelNoise } from "../../lib/friendlyError";
import { t } from "../../i18n";
import {
  decodeCanonicalEventMeta,
  isHostVoice,
  isProgressMessageMeta,
  resolveSpeaker,
} from "./eventMeta";
import { parseUserPrompt, type UserImage } from "../../lib/attachments";
import {
  recordedRoundEvidence,
  recordedRounds,
  roundEvidence,
  type RoundEvidence,
} from "../../lib/roundEvidence";
import type { PendingRef } from "../../lib/needsYou";

export type ToolStep = {
  kind: "tool";
  key: string;
  speaker: string;
  model?: string;
  name: string;
  summary: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  input?: unknown;
  output?: string;
  sidechain?: boolean;
  /** Key of the tool call that spawned this one, when the agent said. */
  parentKey?: string;
  /** Subagent calls, nested under the call that spawned them. */
  children?: ToolStep[];
  /** Source event seq, when an event is behind this step. */
  seq?: number;
};

export type NoteSource = "reasoning" | "plan" | "note" | "subagent";

export type NoteStep = {
  kind: "note";
  key: string;
  speaker: string;
  model?: string;
  text: string;
  status: "running" | "done" | "error";
  source: NoteSource;
  /** Source event seq, when an event is behind this step. */
  seq?: number;
};

export function noteSourceOf(meta: {
  role?: string;
  phase?: string;
  sidechain?: boolean;
}): NoteSource {
  if (meta.sidechain) return "subagent";
  if (meta.role === "reasoning") return "reasoning";
  if (meta.phase === "plan") return "plan";
  return "note";
}

export function noteNeedsAttribution(note: NoteStep, hostSpeaker: string): boolean {
  return !isHostVoice(note.speaker, hostSpeaker);
}

const NOTE_LABEL_KEYS: Record<
  NoteSource,
  "chat.progress.thinking" | "chat.progress.plan" | "chat.progress.subagent" | null
> = {
  reasoning: "chat.progress.thinking",
  plan: "chat.progress.plan",
  subagent: "chat.progress.subagent",
  note: null,
};

export function noteLabelKey(
  source: NoteSource,
): "chat.progress.thinking" | "chat.progress.plan" | "chat.progress.subagent" | null {
  return NOTE_LABEL_KEYS[source];
}

export type ProgressStep = ToolStep | NoteStep;

export type ProgressItem = {
  kind: "progress";
  key: string;
  /** Host speaker for alignment (usually kin). */
  speaker: string;
  model?: string;
  steps: ProgressStep[];
  durationMs?: number;
  prose?: true;
  live?: true;
};

const PROGRESS_SPAN = Symbol("kin.progressSpan");
type ProgressSpan = { first: number; last: number; seqs: Set<number> };
type ProgressItemWithSpan = ProgressItem & { [PROGRESS_SPAN]?: ProgressSpan };

/** Epoch milliseconds, with 0 and non-finite values read as "not stamped". */
function isStampedTs(ts: unknown): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0;
}

function elapsedBetween(from: unknown, to: unknown): number | undefined {
  if (!isStampedTs(from) || !isStampedTs(to)) return undefined;
  const ms = to - from;
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

function progressSpan(item: ProgressItem): ProgressSpan | undefined {
  return (item as ProgressItemWithSpan)[PROGRESS_SPAN];
}

/** Fold one event's timestamp into an item's run. A seq counts once. */
function stampProgress(item: ProgressItem | null | undefined, ts: unknown, seq: number): void {
  if (!item || !isStampedTs(ts)) return;
  const holder = item as ProgressItemWithSpan;
  const span = holder[PROGRESS_SPAN] ?? { first: ts, last: ts, seqs: new Set<number>() };
  span.first = Math.min(span.first, ts);
  span.last = Math.max(span.last, ts);
  span.seqs.add(seq);
  holder[PROGRESS_SPAN] = span;
  item.durationMs = span.seqs.size >= 2 ? span.last - span.first : undefined;
}

/** Combine the spans of the groups a settled card is made from. */
function mergeProgressSpans(
  into: ProgressSpan | undefined,
  from: ProgressSpan | undefined,
): ProgressSpan | undefined {
  if (!from) return into;
  if (!into) return { first: from.first, last: from.last, seqs: new Set(from.seqs) };
  into.first = Math.min(into.first, from.first);
  into.last = Math.max(into.last, from.last);
  for (const seq of from.seqs) into.seqs.add(seq);
  return into;
}

export type CompactionItem = {
  kind: "compaction";
  key: string;
  speaker: string;
  model?: string;
  /** The summary so far; complete once `partial` is false. */
  text: string;
  /** Still streaming: the row says it is compacting and draws no text. */
  partial?: boolean;
  /** Source event seq, so the item can anchor the turn it belongs to. */
  seq?: number;
};

export type ChatItem =
  | {
      kind: "message";
      key: string;
      speaker: string;
      model?: string;
      text: string;
      /** Pictures a user message carried, drawable above its body. */
      images?: UserImage[];
      partial?: boolean;
      phase?: string;
      /** Source event seq (for retry/fork). */
      seq?: number;
    }
  | ProgressItem
  | { kind: "error"; key: string; message: string }
  | {
      kind: "meta";
      key: string;
      label: string;
      pending?: PendingRef;
      withdrawal?: boolean;
    }
  | CompactionItem;

const PENDING_REF_SPEC = {
  approval_requested: { kind: "approval", field: "approval_id" },
  user_question_requested: { kind: "question", field: "question_id" },
} as const;

/** The pending card an event asks for, if it is one of the two asking kinds. */
export function pendingRefOf(ev: TaskEvent): PendingRef | null {
  const spec = PENDING_REF_SPEC[ev.type as keyof typeof PENDING_REF_SPEC];
  if (!spec) return null;
  const id = nonEmpty(((ev.payload ?? {}) as Record<string, unknown>)[spec.field]);
  return id ? { kind: spec.kind, id } : null;
}

export function pendingRefSeqs(events: TaskEvent[]): Map<string, number> {
  const seqs = new Map<string, number>();
  for (const ev of events) {
    if (typeof ev.seq !== "number") continue;
    const ref = pendingRefOf(ev);
    if (ref) seqs.set(ref.id, ev.seq);
  }
  return seqs;
}

type ProcessRunItem = Extract<ChatItem, { kind: "message" | "progress" }>;

export type TurnSeqRange = {
  fromSeq?: number;
  toSeq?: number;
};

/** Visual grouping: one user bubble, or one agent column (single avatar). */
export type Turn = (
  | { kind: "user"; item: Extract<ChatItem, { kind: "message" }> }
  | {
      kind: "agent";
      /** Host speaker for the shared left avatar. */
      speaker: string;
      model?: string;
      items: ChatItem[];
    }
  | {
      kind: "standalone";
      item: Extract<ChatItem, { kind: "error" | "meta" | "compaction" }>;
    }
) &
  TurnSeqRange;

function roundTailStart(items: ChatItem[]): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "message" && item.speaker === "user") return index + 1;
  }
  return 0;
}

function mergeBounds(
  ranges: Iterable<{ from?: number; to?: number } | undefined>,
): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (const r of ranges) {
    if (!r) continue;
    if (r.from !== undefined && r.from < from) from = r.from;
    if (r.to !== undefined && r.to > to) to = r.to;
  }
  return to >= from ? { from, to } : null;
}

export function chatItemSeqRange(item: ChatItem): { from: number; to: number } | null {
  if (item.kind === "message" || item.kind === "compaction") {
    return typeof item.seq === "number" ? { from: item.seq, to: item.seq } : null;
  }
  if (item.kind === "progress") {
    return mergeBounds(item.steps.map((s) => (typeof s.seq === "number" ? { from: s.seq, to: s.seq } : undefined)));
  }
  return null;
}

export function buildChatItems(
  events: TaskEvent[],
  hostSpeaker = "",
  hostModel?: string | null,
  finalized = false,
  taskStatus?: string | null,
): ChatItem[] {
  const items: ChatItem[] = [];
  let streamBuf = "";
  const compactionById = new Map<string, CompactionItem>();

  let streamFromSeq = 0;
  let streamSpeaker = hostSpeaker;
  let streamModel = normalizeModel(hostModel);
  let streamKey = "stream";
  let streamProgress = false;
  let streamRole = "";
  let streamSource: NoteSource = "note";
  let streamImages: UserImage[] | undefined;
  let canceledRound = false;
  let canceledByInterrupt = false;
  let bareStopRound = false;
  let roundStarted = false;
  const modelsBySpeaker = new Map<string, string>();
  if (streamModel) modelsBySpeaker.set(hostSpeaker, streamModel);

  // Merge tool_use -> tool_result by tool_use_id so UI shows one step.
  const toolById = new Map<string, ToolStep>();
  // When each call opened, so its result can say how long it took.
  const toolStartedAt = new Map<string, number>();
  const toolProgress = new WeakMap<ToolStep, ProgressItem>();
  const progressRef: { current: ProgressItem | null } = { current: null };
  let currentTs = 0;
  let currentSeq = 0;
  // Streaming note step key inside the progress box.
  let streamNoteKey: string | null = null;

  const hasRoundAbove = () =>
    items
      .slice(roundTailStart(items))
      .some((item) => item.kind === "message" || item.kind === "progress" || item.kind === "compaction");

  const clearStreamState = (resetProgressFlag = false) => {
    streamBuf = "";
    streamFromSeq = 0;
    streamNoteKey = null;
    if (resetProgressFlag) streamProgress = false;
    streamRole = "";
    streamSource = "note";
    streamImages = undefined;
  };
  const flushToStep = () => { flushStream(); streamNoteKey = null; };
  const breakProgress = () => { flushToStep(); progressRef.current = null; };
  const settleRound = (status: ToolStep["status"]) => {
    flushStream(true, status);
    streamNoteKey = null;
    settlePartialMessages();
    settleRunningSteps(status);
    progressRef.current = null;
  };
  const pushMeta = (key: string, label: string, extra?: { pending?: PendingRef; withdrawal?: boolean }) => {
    breakProgress();
    items.push({ kind: "meta", key, label, ...extra });
  };

  const flushStream = (final = false, progressStatus: NoteStep["status"] = "done") => {
    if (!streamBuf) return;
    if (!streamBuf.trim()) {
      const active = progressRef.current;
      if (streamNoteKey && active) {
        active.steps = active.steps.filter((step) => step.key !== streamNoteKey);
        if (active.steps.length === 0) {
          const index = items.indexOf(active);
          if (index >= 0) items.splice(index, 1);
          progressRef.current = null;
        }
      }
      clearStreamState(true);
      return;
    }
    if (streamProgress) {
      const active = progressRef.current;
      const note = streamNoteKey && active
        ? active.steps.find((s): s is NoteStep => s.kind === "note" && s.key === streamNoteKey)
        : undefined;
      if (note) {
        note.text = streamBuf;
        note.status = progressStatus;
        if (note.seq === undefined && streamFromSeq) note.seq = streamFromSeq;
      } else {
        pushNote(streamSpeaker, streamModel, streamBuf, streamKey, progressStatus, streamSource, streamFromSeq || undefined);
      }
    } else {
      progressRef.current = null;
      items.push({ kind: "message", key: streamKey, speaker: streamSpeaker, model: streamModel, text: streamBuf, images: streamImages, partial: !final });
    }
    clearStreamState();
  };

  const ensureProgress = (speaker: string): ProgressItem => {
    if (progressRef.current) return progressRef.current;
    const prog: ProgressItem = { kind: "progress", key: `prog-${items.length}`, speaker: speaker || "agent", model: modelsBySpeaker.get(speaker), steps: [] };
    items.push(prog);
    progressRef.current = prog;
    return prog;
  };

  const planNotes = new Map<string, NoteStep>();
  const upsertPlanNote = (speaker: string, model: string | undefined, text: string, seq: number) => {
    const existing = planNotes.get(speaker);
    if (existing) {
      Object.assign(existing, { speaker, model, text, status: "running" as const });
      stampProgress(progressRef.current, currentTs, currentSeq);
      return;
    }
    const note: NoteStep = { kind: "note", key: `${PLAN_NOTE_PREFIX}${seq}`, speaker, model, text, status: "running", source: "plan", seq };
    ensureProgress(hostSpeaker).steps.push(note);
    planNotes.set(speaker, note);
    stampProgress(progressRef.current, currentTs, currentSeq);
  };

  const pushNote = (speaker: string, model: string | undefined, text: string, key: string, status: NoteStep["status"], source: NoteSource, seq?: number) => {
    const prog = ensureProgress(hostSpeaker);
    const last = prog.steps[prog.steps.length - 1];
    const lastIsPlan = !!last && last.kind === "note" && last.key.startsWith(PLAN_NOTE_PREFIX);
    if (
      !key.startsWith(PLAN_NOTE_PREFIX) && !lastIsPlan && last?.kind === "note" &&
      last.speaker === speaker && last.model === model &&
      (last.key === key || (last.status === "running" && status === "running"))
    ) {
      Object.assign(last, { text, status, key });
      stampProgress(prog, currentTs, currentSeq);
      return;
    }
    prog.steps.push({ kind: "note", key, speaker, model, text, status, source, seq });
    stampProgress(prog, currentTs, currentSeq);
  };

  const replaceProgressNote = (key: string, speaker: string, model: string | undefined, text: string): boolean => {
    for (const item of items) {
      if (item.kind !== "progress") continue;
      const note = item.steps.find((step): step is NoteStep => step.kind === "note" && step.key === key);
      if (!note) continue;
      Object.assign(note, { speaker, model, text, status: "done" as const });
      stampProgress(item, currentTs, currentSeq);
      return true;
    }
    return false;
  };

  const upsertTool = (id: string, patch: Partial<ToolStep> & { speaker: string; parentId?: string }) => {
    const { parentId, ...fields } = patch;
    const existing = toolById.get(id);
    if (existing) {
      const { seq, ...rest } = fields;
      Object.assign(existing, rest);
      if (existing.seq === undefined) existing.seq = seq;
      stampProgress(toolProgress.get(existing), currentTs, currentSeq);
      return;
    }
    const name = fields.name ?? "tool";
    const item: ToolStep = {
      kind: "tool", key: `tool-${id}`, speaker: fields.speaker, model: fields.model, name,
      summary: fields.summary ?? name, status: fields.status ?? "running", durationMs: fields.durationMs,
      input: fields.input, output: fields.output, sidechain: fields.sidechain,
      parentKey: parentId ? `tool-${parentId}` : undefined, seq: fields.seq,
    };
    toolById.set(id, item);
    const parent = parentId ? toolById.get(parentId) : undefined;
    const owner = parent && parent !== item
      ? ((parent.children ??= []).push(item), toolProgress.get(parent) ?? ensureProgress(hostSpeaker))
      : (() => { const prog = ensureProgress(hostSpeaker); prog.steps.push(item); return prog; })();
    toolProgress.set(item, owner);
    stampProgress(owner, currentTs, currentSeq);
  };

  const settleSteps = (steps: ProgressStep[], status: ToolStep["status"]) => {
    for (const step of steps) {
      if (step.status === "running") step.status = status;
      if (step.kind === "tool" && step.children?.length) settleSteps(step.children, status);
    }
  };
  const settleRunningSteps = (status: ToolStep["status"]) => {
    for (const item of items) if (item.kind === "progress") settleSteps(item.steps, status);
  };
  const settlePartialMessages = () => {
    for (let i = roundTailStart(items); i < items.length; i += 1) {
      const item = items[i];
      if ((item.kind === "message" || item.kind === "compaction") && item.partial) item.partial = false;
    }
  };
  const compactionInTurn = (): CompactionItem | null => {
    const start = roundTailStart(items);
    for (let i = items.length - 1; i >= start; i -= 1) if (items[i].kind === "compaction") return items[i] as CompactionItem;
    return null;
  };
  const upsertCompaction = (speaker: string, model: string | undefined, text: string, messageKey: string, final: boolean, seq: number, compactionId: string) => {
    const keyed = compactionId ? compactionById.get(compactionId) : undefined;
    if (keyed && !keyed.partial && !final) return;
    let open = keyed;
    if (!open && !compactionId) open = compactionInTurn() ?? undefined;
    if (!open && compactionId) {
      const inTurn = compactionInTurn();
      if (inTurn?.partial && ![...compactionById.values()].includes(inTurn)) open = inTurn;
    }
    if (open && (open.partial || keyed)) {
      if (final) { if (text) open.text = text; open.partial = false; } else open.text += text;
      open.speaker = speaker;
      open.model = model ?? open.model;
      if (compactionId && !keyed) compactionById.set(compactionId, open);
      return;
    }
    const item: CompactionItem = {
      kind: "compaction", key: `compaction-${compactionId || messageKey || seq}`, speaker, model, text, partial: !final, seq,
    };
    items.push(item);
    if (compactionId) compactionById.set(compactionId, item);
  };
  const addStoppedMeta = (seq: number) => {
    const stopKey = `stopped-${seq}`;
    if (!items.some((item) => item.kind === "meta" && item.key === stopKey)) items.push({ kind: "meta", key: stopKey, label: t("chat.stoppedNote") });
  };

  for (const ev of events) {
    currentTs = ev.ts;
    currentSeq = ev.seq;
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const speaker = resolveSpeaker(p, hostSpeaker);
    const reportedModel = normalizeModel(p.model);
    if (reportedModel) modelsBySpeaker.set(speaker, reportedModel);
    const model = reportedModel ?? modelsBySpeaker.get(speaker);

    switch (ev.type) {
      case "message": {
        const partial = Boolean(p.partial);
        const role = str(p.role);
        const phase = typeof p.phase === "string" ? p.phase : undefined;
        const sidechain = p.sidechain === true;
        const interruptsRound =
          speaker === "user" && (p.interrupted === true || p.source === "interrupt");
        const roundWasStarted = roundStarted;
        if (speaker === "user") {
          canceledRound = interruptsRound;
          if (interruptsRound) canceledByInterrupt = true;
        }
        let text = extractText(p.content) || str(p.text);
        let images: UserImage[] | undefined;
        if (speaker === "user" && text) {
          const parsed = parseUserPrompt(text);
          text = parsed.text;
          if (parsed.images.length > 0) images = parsed.images;
          if (text.trim()) planNotes.clear();
        }
        const messageID = str(p.message_id);
        const blockIndex =
          typeof p.index === "number" || typeof p.index === "string" ? String(p.index) : "";
        const messageKey =
          messageID && blockIndex ? `message-${speaker}-${role}-${messageID}-${blockIndex}` : "";
        if (phase === "compaction") {
          breakProgress();
          upsertCompaction(speaker, model, text, messageKey, !partial, ev.seq, str(p.compaction_id));
          break;
        }
        // Skip legacy expanded tool dumps from older kinagent builds.
        if (isLegacyToolDumpMessage(text)) {
          flushToStep();
          const legacy = parseLegacyToolDump(text, speaker, model, `legacy-${ev.seq}`);
          if (legacy) {
            legacy.seq = ev.seq;
            const prog = ensureProgress(hostSpeaker);
            prog.steps.push(legacy);
            toolProgress.set(legacy, prog);
            stampProgress(prog, currentTs, currentSeq);
            toolById.set(legacy.key, legacy);
          }
          break;
        }

        const asProgress = speaker !== "user" && isProgressMessage(p, speaker, text, hostSpeaker);
        const source = noteSourceOf({ role, phase, sidechain });

        if (partial) {
          if (streamBuf && (streamSpeaker !== speaker || streamProgress !== asProgress || (!!messageKey && streamKey !== messageKey))) {
            flushStream();
          }
          if (!streamBuf) {
            if (asProgress) streamNoteKey = messageKey || `note-s-${ev.seq}`;
            else { progressRef.current = null; streamNoteKey = null; }
            streamFromSeq = ev.seq;
          }
          streamBuf += text;
          streamSpeaker = speaker;
          streamModel = model;
          streamKey = messageKey || `s-${ev.seq}`;
          streamProgress = asProgress;
          streamRole = role;
          streamSource = source;
          if (asProgress) pushNote(speaker, model, streamBuf, streamNoteKey ?? streamKey, "running", source, ev.seq);
          else streamImages = images;
          break;
        }

        if (speaker !== "user") {
          let crossedWithdrawal = false;
          for (let index = items.length - 1; index >= 0; index -= 1) {
            const item = items[index];
            if ((item.kind === "message" && item.speaker === "user") || item.kind === "error") break;
            if (item.kind === "meta" && !messageKey) {
              if (!item.withdrawal || crossedWithdrawal) break;
              crossedWithdrawal = true;
              continue;
            }
            if (item.kind === "message" && item.partial && (messageKey ? item.key === messageKey : item.speaker === speaker)) {
              items.splice(index, 1);
              if (!messageKey) break;
            }
          }
        }
        const supersedesPreview = !!streamBuf && (messageKey ? streamKey === messageKey : streamSpeaker === speaker && streamRole === role);
        if (supersedesPreview) {
          const active = progressRef.current;
          if (streamProgress && streamNoteKey && active && !(asProgress && messageKey === streamNoteKey)) {
            active.steps = active.steps.filter((step) => step.key !== streamNoteKey);
          }
          streamBuf = "";
          streamFromSeq = 0;
          if (!asProgress) progressRef.current = null;
        } else {
          flushStream();
        }
        streamNoteKey = null;
        if (interruptsRound && (roundWasStarted || hasRoundAbove())) {
          const markKey = `interrupt-${messageKey || ev.seq}`;
          if (!items.some((item) => item.kind === "meta" && item.key === markKey)) items.push({ kind: "meta", key: markKey, label: t("chat.interruptedNote") });
        }
        if (!text.trim()) break;
        if (asProgress) {
          if (!messageKey || !replaceProgressNote(messageKey, speaker, model, text)) {
            pushNote(speaker, model, text, messageKey || `note-${ev.seq}`, "done", source, ev.seq);
          }
        } else {
          progressRef.current = null;
          items.push({ kind: "message", key: messageKey || `t-${ev.seq}`, speaker, model: speaker === "user" ? undefined : model, text, images, phase, seq: ev.seq });
        }
        break;
      }
      case "tool_use":
      case "tool_result": {
        if (!isUserFacingEvent(p, speaker, hostSpeaker)) break;
        flushToStep();
        const id = String(p.tool_use_id ?? p.id ?? `seq-${ev.seq}`);
        const parentId = parentToolUseIdOf(p);
        const sidechain = p.sidechain === true || !!parentId;
        if (ev.type === "tool_use") {
          const content = p.content as Record<string, unknown> | undefined;
          const nameHint = nonBlank(content?.name ?? p.name ?? p.tool_name ?? (p.item as { type?: string } | undefined)?.type);
          if (isStampedTs(ev.ts) && !toolStartedAt.has(id)) toolStartedAt.set(id, ev.ts);
          const summary = nonEmpty(p.summary) ?? (!toolById.has(id) ? `${t("chat.progress.running")} · ${prettyToolName(nameHint ?? "tool")}` : undefined);
          upsertTool(id, {
            speaker, model, status: "running", input: p.input ?? content?.input ?? content, seq: ev.seq, sidechain, parentId,
            ...(nameHint ? { name: nameHint } : {}),
            ...(summary !== undefined ? { summary } : {}),
          });
        } else {
          const durationMs = elapsedBetween(toolStartedAt.get(id), ev.ts);
          const name = String(p.name ?? p.tool_name ?? toolById.get(id)?.name ?? "tool");
          const ok = p.ok !== false && p.status !== "error";
          upsertTool(id, {
            name, speaker, model,
            summary: nonEmpty(p.summary) ?? `${ok ? t("chat.progress.done") : t("chat.progress.failed")} · ${prettyToolName(name)}`,
            status: ok ? "done" : "error",
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(p.input !== undefined ? { input: p.input } : {}),
            output: typeof p.output === "string" ? p.output : undefined,
            seq: ev.seq,
            ...(sidechain ? { sidechain: true } : {}),
            ...(parentId ? { parentId } : {}),
          });
        }
        break;
      }
      case "notice": {
        const title = trimStr(p.title);
        const message = trimStr(p.message);
        const severity = str(p.severity);
        const withdrawal = p.code === "prompt_withdrawn";
        if (p.code === "context_compacted") {
          const compactionId = str(p.compaction_id);
          const status = str(p.status);
          breakProgress();
          if (status === "failed" || status === "cancelled") {
            const running = compactionId ? compactionById.get(compactionId) : compactionInTurn();
            if (running?.partial) {
              const index = items.indexOf(running);
              if (index >= 0) items.splice(index, 1);
              if (compactionId) compactionById.delete(compactionId);
            }
            const label = t(status === "failed" ? "chat.compaction.failed" : "chat.compaction.cancelled");
            items.push({ kind: "meta", key: `compaction-${compactionId || ev.seq}`, label: `${noticeSeverityMark(severity)}${message ? `${label}: ${message}` : label}` });
          } else {
            const completed = status === "completed";
            upsertCompaction(speaker, model, completed ? message : "", "", completed, ev.seq, compactionId);
          }
          break;
        }
        if (title.toLowerCase() === "context compacted") {
          breakProgress();
          if (!compactionInTurn()) items.push({ kind: "compaction", key: `compaction-notice-${ev.seq}`, speaker, model, text: "", partial: true, seq: ev.seq });
          break;
        }
        const label = withdrawal ? t("chat.withdrawnNote") : [title, message].filter(Boolean).join(": ");
        if (label) pushMeta(`notice-${ev.seq}`, `${noticeSeverityMark(severity)}${label}`, { withdrawal });
        break;
      }
      case "plan": {
        flushToStep();
        const parts = (Array.isArray(p.entries) ? p.entries : []).flatMap((entry) => {
          if (!entry || typeof entry !== "object") return [];
          const row = entry as Record<string, unknown>;
          const content = trimStr(row.content);
          return content ? [`${planMarker(str(row.status))} ${content}`] : [];
        });
        if (!parts.length) {
          const note = planNotes.get(speaker);
          if (note) { note.text = t("chat.progress.planCleared"); note.status = "done"; }
          break;
        }
        upsertPlanNote(speaker, model, parts.join(" · "), ev.seq);
        break;
      }
      case "error": {
        const errMsg = String(p.message ?? "error");
        if (isCancelNoise(errMsg)) {
          canceledRound = true;
          if (isUserFacingEvent(p, speaker, hostSpeaker)) bareStopRound = true;
          break;
        }
        settleRound("error");
        const discardCount = typeof p.count === "number" ? p.count : null;
        if (discardCount !== null && /queued prompt\(s\) discarded/i.test(errMsg)) {
          items.push({ kind: "meta", key: `discard-${ev.seq}`, label: discardCount === 1 ? t("chat.discardedPrompt") : t("chat.discardedPrompts", { count: discardCount }) });
        } else {
          items.push({ kind: "error", key: `err-${ev.seq}`, message: errMsg });
        }
        break;
      }
      case "task_started":
        roundStarted = true;
        canceledByInterrupt = false;
        bareStopRound = false;
        break;
      case "result": {
        settleRound(p.is_error === true && !canceledRound ? "error" : "done");
        if (bareStopRound && !canceledByInterrupt && p.is_error === true && roundStarted && isUserFacingEvent(p, speaker, hostSpeaker)) {
          addStoppedMeta(ev.seq);
        }
        canceledRound = false;
        canceledByInterrupt = false;
        bareStopRound = false;
        roundStarted = false;
        break;
      }
      case "limit_hit":
        break;
      default: {
        const metaItem = normalizeMetaEvent(ev, p);
        if (metaItem) pushMeta(metaItem.key, metaItem.label, metaItem.pending ? { pending: metaItem.pending } : undefined);
        break;
      }
    }
  }
  flushStream(finalized);
  if (finalized) {
    for (const item of items) if (item.kind === "compaction" && item.partial) item.partial = false;
    if (taskStatus === "canceled" && roundStarted && !canceledByInterrupt) {
      settlePartialMessages();
      settleRunningSteps("done");
      addStoppedMeta(events.length > 0 ? events[events.length - 1].seq : 0);
    }
  }
  return items;
}

function normalizeMetaEvent(ev: TaskEvent, p: Record<string, unknown>): { key: string; label: string; pending?: PendingRef } | null {
  if (ev.type === "approval_requested" || ev.type === "user_question_requested") {
    const pending = pendingRefOf(ev);
    return {
      key: `${ev.type === "approval_requested" ? "ar" : "uq"}-${ev.seq}`,
      label: t(ev.type === "approval_requested" ? "chat.needsApproval" : "question.cardTitle"),
      ...(pending ? { pending } : {}),
    };
  }
  if (ev.type === "route_decision") {
    const team = str(p.team);
    return { key: `rd-${ev.seq}`, label: `Routing: ${str(p.phase)} → ${str(p.provider)}/${str(p.model)}${team ? ` (team: ${team})` : ""}` };
  }
  if (ev.type === "route_fallback") {
    const from = p.fallback_from as Record<string, string> | undefined;
    return { key: `rf-${ev.seq}`, label: `Fallback: ${from ? `${from.provider}/${from.model}` : "unknown"} → ${str(p.provider)}/${str(p.model)}` };
  }
  if (typeof ev.type === "string" && ev.type.startsWith("workspace_")) {
    const genNum = typeof p.generation === "number" ? p.generation : typeof p.generation === "string" ? parseInt(p.generation, 10) : undefined;
    const label = workspaceEventLabel(ev.type, str(p.workspace_id), genNum);
    return label ? { key: `ws-${ev.seq}`, label } : null;
  }
  return null;
}

function findLastIndex<T>(arr: readonly T[], pred: (item: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i -= 1) if (pred(arr[i])) return i;
  return -1;
}

export function mergeProcessRuns(items: ChatItem[], splitNotes = false): ChatItem[] {
  const out: ChatItem[] = [];
  let run: ProcessRunItem[] = [];
  const flushRun = (live = false) => {
    if (run.length === 0) return;
    out.push(...mergeProcessRun(run, splitNotes && live));
    run = [];
  };
  for (const item of items) {
    if (item.kind === "progress" || (item.kind === "message" && item.speaker !== "user")) run.push(item);
    else { flushRun(); out.push(item); }
  }
  flushRun(true);
  return out;
}

function mergeProcessRun(run: ProcessRunItem[], splitNotes: boolean): ChatItem[] {
  if (!run.some((item) => item.kind === "progress")) return run;
  let finalMessageIdx = findLastIndex(run, (item) => item.kind === "message" && item.phase === "summary");
  if (finalMessageIdx < 0) {
    finalMessageIdx = findLastIndex(run, (item) => item.kind === "message" && !item.partial && item.phase !== "plan" && item.phase !== "progress");
  }
  return splitNotes ? splitProcessRun(run, finalMessageIdx) : collapseProcessRun(run, finalMessageIdx);
}

const isFoldableMessage = (item: Extract<ChatItem, { kind: "message" }>, index: number, finalMessageIdx: number) =>
  !item.partial && item.phase !== "summary" && index !== finalMessageIdx;

function splitProcessRun(run: ProcessRunItem[], finalMessageIdx: number): ChatItem[] {
  const out: ChatItem[] = [];
  let tools: ProgressItem | null = null;
  const flushTools = () => { if (tools && tools.steps.length > 0) out.push(tools); tools = null; };
  for (let index = 0; index < run.length; index += 1) {
    const item = run[index];
    if (item.kind === "message") {
      flushTools();
      out.push(isFoldableMessage(item, index, finalMessageIdx) ? noteItemOf(item.key, item.speaker, item.model, noteStepOfMessage(item)) : item);
      continue;
    }
    for (const step of item.steps) {
      if (step.kind === "tool") {
        tools ??= { kind: "progress", key: step.key, speaker: item.speaker, model: item.model, steps: [], live: true };
        tools.steps.push(step);
      } else {
        flushTools();
        out.push(noteItemOf(step.key, step.speaker || item.speaker, step.model ?? item.model, step));
      }
    }
  }
  flushTools();
  return out;
}

const noteItemOf = (key: string, speaker: string, model: string | undefined, step: NoteStep): ProgressItem =>
  ({ kind: "progress", key, speaker, model, steps: [step], prose: true });

const noteStepOfMessage = (item: Extract<ChatItem, { kind: "message" }>): NoteStep =>
  ({ kind: "note", key: item.key, speaker: item.speaker, model: item.model, text: item.text, status: "done", source: noteSourceOf({ phase: item.phase }), seq: item.seq });

function collapseProcessRun(run: ProcessRunItem[], finalMessageIdx: number): ChatItem[] {
  const merged: ChatItem[] = [];
  let segment: ProcessRunItem[] = [];
  const flushSegment = () => {
    if (segment.length === 0) return;
    const anchor = segment.find((item): item is ProgressItem => item.kind === "progress");
    if (!anchor) { merged.push(...segment); segment = []; return; }
    const steps: ProgressStep[] = [];
    let span: ProgressSpan | undefined;
    for (const item of segment) {
      if (item.kind === "progress") { steps.push(...item.steps); span = mergeProgressSpans(span, progressSpan(item)); }
      else steps.push(noteStepOfMessage(item));
    }
    const mergedItem: ProgressItem = { kind: "progress", key: anchor.key, speaker: anchor.speaker, model: anchor.model, steps };
    if (span) {
      (mergedItem as ProgressItemWithSpan)[PROGRESS_SPAN] = span;
      mergedItem.durationMs = span.seqs.size >= 2 ? span.last - span.first : undefined;
    }
    merged.push(mergedItem);
    segment = [];
  };
  for (let index = 0; index < run.length; index += 1) {
    const item = run[index];
    if (item.kind === "progress" || isFoldableMessage(item, index, finalMessageIdx)) segment.push(item);
    else { flushSegment(); merged.push(item); }
  }
  flushSegment();
  return merged;
}

export function groupIntoTurns(items: ChatItem[], hostSpeaker = "", hostModel?: string): Turn[] {
  const turns: Turn[] = [];
  for (const item of items) {
    if (item.kind === "message" && item.speaker === "user") { turns.push({ kind: "user", item }); continue; }
    const last = turns[turns.length - 1];
    if (item.kind === "error" || item.kind === "meta" || item.kind === "compaction") {
      if (last?.kind === "agent") last.items.push(item);
      else turns.push({ kind: "standalone", item });
      continue;
    }
    if (last?.kind === "agent") { last.items.push(item); last.model ??= chatItemModel(item); continue; }
    const speaker = item.kind === "message" ? item.speaker : item.speaker || hostSpeaker;
    turns.push({ kind: "agent", speaker, model: chatItemModel(item) ?? hostModel, items: [item] });
  }
  assignTurnSeqRanges(turns, items);
  return turns;
}

function assignTurnSeqRanges(turns: Turn[], items: ChatItem[]): void {
  const ranges = new Map<ChatItem, { from: number; to: number }>();
  for (const item of items) { const r = chatItemSeqRange(item); if (r) ranges.set(item, r); }
  for (const turn of turns) {
    const held = turn.kind === "agent" ? turn.items : [turn.item];
    const range = mergeBounds(held.map((item) => ranges.get(item)));
    if (range) { turn.fromSeq = range.from; turn.toSeq = range.to; }
  }
  for (let index = 0; index < turns.length; index += 1) {
    const to = turns[index].toSeq;
    if (to === undefined) continue;
    for (let next = index + 1; next < turns.length; next += 1) {
      const nextFrom = turns[next].fromSeq;
      if (nextFrom === undefined) continue;
      if (nextFrom - 1 > to) turns[index].toSeq = nextFrom - 1;
      break;
    }
  }
}

export type Round = { user: Extract<Turn, { kind: "user" }>; turns: Turn[]; fromSeq?: number; toSeq?: number };

const spokenItems = (turn: Turn): ChatItem[] | null =>
  turn.kind === "agent" ? turn.items : turn.kind === "standalone" ? [turn.item] : null;

function lastContentItem(items: ChatItem[]): ChatItem | undefined {
  const i = findLastIndex(items, (item) => item.kind !== "meta" && item.kind !== "compaction");
  return i >= 0 ? items[i] : undefined;
}

function stoppedAtError(turns: Turn[], index: number): boolean {
  const items = spokenItems(turns[index]);
  if (!items || lastContentItem(items)?.kind !== "error") return false;
  for (let next = index + 1; next < turns.length; next += 1) {
    const turn = turns[next];
    if (turn.kind === "user") return true;
    if (turn.kind === "agent" && turn.items.some((item) => item.kind === "message" && !item.partial)) return false;
  }
  return true;
}

export function roundsOf(turns: Turn[]): Round[] {
  const rounds: Round[] = [];
  let open: Round | null = null;
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.kind === "user") {
      if (open) open.turns.push(turn);
      else { open = { user: turn, turns: [turn] }; rounds.push(open); }
      continue;
    }
    if (!open) continue;
    open.turns.push(turn);
    const answered = turn.kind === "agent" && turn.items.some((item) => item.kind === "message" && !item.partial);
    if (answered || stoppedAtError(turns, index)) open = null;
  }
  for (const round of rounds) {
    const bounds = mergeBounds(round.turns.map((turn) => ({ from: turn.fromSeq, to: turn.toSeq })));
    if (bounds) { round.fromSeq = bounds.from; round.toSeq = bounds.to; }
  }
  return rounds;
}

export function roundEvidenceByTurn(events: TaskEvent[], turns: Turn[]): Map<Turn, RoundEvidence> {
  const byTurn = new Map<Turn, RoundEvidence>();
  const recorded = recordedRounds(events);
  for (const round of roundsOf(turns)) {
    const lastTurn = round.turns[round.turns.length - 1];
    const record = round.fromSeq === undefined ? undefined : recorded.get(round.fromSeq);
    if (record) {
      const { fromSeq, toSeq } = round;
      const slice = fromSeq === undefined || toSeq === undefined ? [] : events.filter((e) => e.seq >= fromSeq && e.seq <= toSeq);
      const evidence = recordedRoundEvidence(record, slice);
      if (evidence) byTurn.set(lastTurn, evidence);
    } else {
      const evidence = roundEvidence(events, round);
      if (evidence) byTurn.set(lastTurn, evidence);
    }
  }
  return byTurn;
}

export function shouldShowGenericThinking(items: ChatItem[], loading: boolean): boolean {
  if (!loading) return false;
  return !items.slice(roundTailStart(items)).some((item) =>
    item.kind === "message"
      ? item.text.trim().length > 0
      : item.kind === "compaction"
        ? item.partial === true
        : item.kind === "progress" && item.steps.some((step) => step.kind === "tool" || step.text.trim().length > 0),
  );
}

export function isProgressCardRunning(items: ChatItem[], item: ProgressItem, loading: boolean): boolean {
  const lastItem = items[items.length - 1];
  return loading && lastItem?.kind === "progress" && lastItem.key === item.key;
}

export type ProgressRow = { step: ProgressStep; depth: number; index: number };

export function progressRows(steps: ProgressStep[]): ProgressRow[] {
  const rows: ProgressRow[] = [];
  let index = 0;
  const walk = (list: ProgressStep[], depth: number) => {
    for (const step of list) {
      if (depth === 0) index += 1;
      rows.push({ step, depth, index: depth === 0 ? index : 0 });
      if (step.kind === "tool" && step.children?.length) walk(step.children, depth + 1);
    }
  };
  walk(steps, 0);
  return rows;
}

const flattenProgressSteps = (steps: ProgressStep[]): ProgressStep[] => progressRows(steps).map((r) => r.step);

export function summarizeProgressDetails(steps: ProgressStep[]): { toolCounts: string; latestNote: string; noteCount: number } {
  const counts = new Map<string, number>();
  let latestNote = "";
  let noteCount = 0;
  for (const step of flattenProgressSteps(steps)) {
    if (step.kind === "tool") {
      const name = prettyToolName(step.name);
      counts.set(name, (counts.get(name) ?? 0) + 1);
      continue;
    }
    const text = step.text.trim().replace(/\s+/g, " ");
    if (text) { latestNote = text; noteCount += 1; }
  }
  return { toolCounts: [...counts.entries()].map(([n, c]) => `${n} × ${c}`).join(" · "), latestNote, noteCount };
}

export function summarizeProgressStatus(steps: ProgressStep[], running: boolean): {
  state: "running" | "done" | "failed" | "partial_failed";
  doneTools: number;
  failedTools: number;
  failedNotes: number;
  totalTools: number;
} {
  const tools = flattenProgressSteps(steps).filter((s): s is ToolStep => s.kind === "tool");
  const countStatus = (list: ProgressStep[], status: ProgressStep["status"]) => list.filter((s) => s.status === status).length;
  const doneTools = countStatus(tools, "done");
  const failedTools = countStatus(tools, "error");
  const done = tools.length > 0 ? doneTools : countStatus(steps, "done");
  const failed = tools.length > 0 ? failedTools : countStatus(steps, "error");
  const state = running ? "running" : failed === 0 ? "done" : done === 0 ? "failed" : "partial_failed";
  return { state, doneTools, failedTools, failedNotes: tools.length > 0 ? 0 : failed, totalTools: tools.length };
}

const PLAN_MARKERS: Record<string, string> = { completed: "✓", in_progress: "▸" };
const planMarker = (status: string): string => PLAN_MARKERS[status] ?? "·";
const PLAN_NOTE_PREFIX = "plan-";
const NOTICE_SEVERITY_MARKS: Record<string, string> = { error: "⚠ ", warning: "! " };
const noticeSeverityMark = (severity: string): string => NOTICE_SEVERITY_MARKS[severity] ?? "";

function isLegacyToolDumpMessage(text: string): boolean {
  return typeof text === "string" && !!text && /^\*\*(bash|read_file|write_file|edit_file|list_dir|glob)\*\*\s*\n```/m.test(text.trim());
}

function parseLegacyToolDump(text: string, speaker: string, model: string | undefined, key: string): ToolStep | null {
  const m = text.trim().match(/^\*\*([a-z_]+)\*\*\s*\n```(?:\w*)\n?([\s\S]*?)```\s*$/i);
  if (!m) return null;
  const name = m[1];
  const output = m[2].trim();
  const failed = /^ERROR:/m.test(output) || output.includes("ERROR: ");
  const trimmedOutput = output.replace(/\n+$/, "");
  const lines = trimmedOutput ? trimmedOutput.split("\n").length : 0;
  return {
    kind: "tool", key, speaker, model, name,
    summary: `${t(failed ? "chat.progress.failed" : "chat.progress.done")} · ${prettyToolName(name)} · ${t("chat.progress.lines", { n: lines })}`,
    status: failed ? "error" : "done", output,
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const trimStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const nonBlank = (v: unknown): string | undefined => (typeof v === "string" ? v.trim() || undefined : undefined);
const parentToolUseIdOf = (p: Record<string, unknown>): string | undefined => nonBlank(p.parent_tool_use_id);

function canonicalMeta(p: Record<string, unknown>, speaker: string, hostSpeaker: string) {
  const meta = decodeCanonicalEventMeta(p, hostSpeaker);
  if (speaker) meta.speaker = speaker;
  return meta;
}

function isUserFacingEvent(p: Record<string, unknown>, speaker: string, hostSpeaker = ""): boolean {
  const meta = canonicalMeta(p, speaker, hostSpeaker);
  if (meta.origin === "orchestrator" || meta.origin === "delegate") return true;
  if (meta.visibility && typeof meta.visibility.user === "boolean") return meta.visibility.user;
  return meta.speaker === "user" || isHostVoice(meta.speaker, hostSpeaker);
}

const isProgressMessage = (p: Record<string, unknown>, speaker: string, text: string, hostSpeaker = ""): boolean =>
  isProgressMessageMeta(canonicalMeta(p, speaker, hostSpeaker), text);

export const normalizeModel = (value: unknown): string | undefined => nonBlank(value);

export function findSpeakerModel(events: TaskEvent[], speaker: string): string | undefined {
  let model: string | undefined;
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (resolveSpeaker(payload, speaker) === speaker) model = normalizeModel(payload.model) ?? model;
  }
  return model;
}

export function chatItemModel(item: ChatItem): string | undefined {
  return item.kind === "message" || item.kind === "progress" || item.kind === "compaction" ? item.model : undefined;
}

const TOOL_ALIASES: Record<string, string> = {
  bash: "shell", read_file: "read", write_file: "write", edit_file: "edit", list_dir: "list", glob: "glob",
};
export const prettyToolName = (name: string): string => TOOL_ALIASES[name] ?? (name || "tool");

const WORKSPACE_EVENT_KEYS: Record<string, string> = {
  workspace_provisioning: "workspace.generation.eventProvisioning",
  workspace_ready: "workspace.generation.eventReady",
  workspace_active: "workspace.generation.eventActive",
  workspace_finalizing: "workspace.generation.eventFinalizing",
  workspace_integrated: "workspace.generation.eventIntegrated",
  workspace_released: "workspace.generation.eventReleased",
  workspace_merge_blocked: "workspace.generation.eventMergeBlocked",
  workspace_finalize_blocked: "workspace.generation.eventFinalizeBlocked",
  workspace_orphaned: "workspace.generation.eventOrphaned",
  workspace_legacy_pending: "workspace.generation.eventLegacyPending",
};

function workspaceEventLabel(eventType: string, workspaceId: string, generation?: number): string {
  const key = WORKSPACE_EVENT_KEYS[eventType];
  if (!key) return "";
  const genSuffix = generation !== undefined && !isNaN(generation) ? ` #${generation}` : "";
  const idSuffix = workspaceId ? ` (${workspaceId.slice(0, 8)})` : "";
  return `${t(key)}${genSuffix}${idSuffix}`;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text ?? "") : "")).join("");
}

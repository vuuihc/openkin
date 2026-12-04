
export type EventOrigin =
  "user" | "host" | "worker" | "orchestrator" | "delegate" | "create" | "follow_up" | string;

export type EventPhase = "plan" | "progress" | "summary" | string;

export type EventVisibility = {
  user: boolean;
  task: boolean;
};

export type ExecutionAttribution = {
  id?: string;
  runId?: string;
  agent?: string;
  step?: number;
  model?: string;
};

/** Discriminated view of canonical envelope fields on a payload. */
export type CanonicalEventMeta = {
  speaker: string;
  agent?: string;
  origin?: EventOrigin;
  phase?: EventPhase;
  model?: string;
  role?: string;
  visibility?: EventVisibility;
  execution?: ExecutionAttribution;
  /** True when visibility was inferred by the legacy compatibility path. */
  legacyVisibility: boolean;
};

/** Transport/control labels that must not become chat speakers. */
const CONTROL_SOURCE_LABELS = new Set([
  "follow_up",
  "create",
  "orchestrator",
  "delegate",
  "host",
  "user",
  "system",
  "assistant",
]);

function trimmedStr(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function decodeCanonicalEventMeta(
  payload: Record<string, unknown>,
  hostSpeaker = "",
): CanonicalEventMeta {
  const speaker = resolveSpeaker(payload, hostSpeaker);
  const origin = trimmedStr(payload.source) as EventOrigin | undefined;
  const explicit = readVisibility(payload);
  const visibility = explicit ?? legacyVisibilityFor(speaker, hostSpeaker, origin);
  return {
    speaker,
    agent: trimmedStr(payload.agent),
    origin,
    phase: trimmedStr(payload.phase) as EventPhase | undefined,
    model: trimmedStr(payload.model),
    role: trimmedStr(payload.role),
    visibility,
    execution: readExecution(payload),
    legacyVisibility: !explicit,
  };
}

export function resolveSpeaker(p: Record<string, unknown>, hostSpeaker = ""): string {
  for (const raw of [p.speaker, p.agent]) {
    const s = trimmedStr(raw);
    if (s) return s;
  }
  if (p.role === "user") return "user";
  // Narrow legacy path: older rows sometimes used source as agent identity.
  const src = trimmedStr(p.source);
  if (src && !CONTROL_SOURCE_LABELS.has(src)) return src;
  return hostSpeaker || "assistant";
}

function readVisibility(p: Record<string, unknown>): EventVisibility | undefined {
  const v = p.visibility as { task?: boolean; user?: boolean } | undefined;
  if (!v || typeof v !== "object") return undefined;
  if (typeof v.user !== "boolean" && typeof v.task !== "boolean") {
    return undefined;
  }
  return {
    user: Boolean(v.user),
    task: typeof v.task === "boolean" ? v.task : true,
  };
}

export function isHostVoice(speaker: string, hostSpeaker: string): boolean {
  return speaker === "kin" || speaker === hostSpeaker || speaker === "orchestrator";
}

function legacyVisibilityFor(
  speaker: string,
  hostSpeaker: string,
  origin?: EventOrigin,
): EventVisibility {
  if (
    speaker === "user" ||
    isHostVoice(speaker, hostSpeaker) ||
    origin === "orchestrator" ||
    origin === "delegate"
  ) {
    return { user: true, task: true };
  }
  // Historical workers without visibility → task-only.
  if (speaker && speaker !== "assistant") {
    return { user: false, task: true };
  }
  return { user: true, task: true };
}

export function readExecution(p: Record<string, unknown>): ExecutionAttribution | undefined {
  const id = trimmedStr(p.execution_id);
  const runId = trimmedStr(p.run_execution_id);
  const agent = trimmedStr(p.execution_agent);
  const model = trimmedStr(p.execution_model);
  const step =
    typeof p.execution_step === "number" && Number.isFinite(p.execution_step)
      ? p.execution_step
      : undefined;
  if (!id && !runId && !agent && step === undefined && !model) return undefined;
  return { id, runId, agent, step, model };
}

export function isTaskOnlyMeta(meta: CanonicalEventMeta): boolean {
  return meta.speaker !== "user" && Boolean(meta.visibility && !meta.visibility.user && meta.visibility.task);
}

export function isProgressMessageMeta(meta: CanonicalEventMeta, text: string): boolean {
  if (meta.speaker === "user") return false;
  if (isTaskOnlyMeta(meta)) return true;
  if (meta.role === "reasoning") return true;
  if (meta.phase === "summary") return false;
  if (meta.phase === "plan" || meta.phase === "progress") return true;
  if (meta.origin === "delegate") return true;
  if (meta.origin === "orchestrator") {
    // Legacy rows without phase: keep wording heuristic only for history.
    if (meta.legacyVisibility || !meta.phase) {
      if (isLegacyOrchestratorSummaryWording(text)) return false;
    }
    return true;
  }
  return false;
}

export function isLegacyOrchestratorSummaryWording(text: string): boolean {
  const trimmed = text.trim();
  return (
    /^完成(（有失败）)?[：:]/u.test(trimmed) || /^(done|completed)([:：]|\s*\()/i.test(trimmed)
  );
}

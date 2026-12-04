import type { TaskEvent, WorkspaceChange } from "../api/client";
import {
  changedFilesFromDiff,
  extractChangedFiles,
  extractFileDiff,
  summarizeChangedFiles,
  type ChangedFile,
} from "./changedFiles";
import { previewFromTexts, type DiffPreview, type PreviewOptions } from "./diffPreview";

export type RoundEvidence = {
  /** The files to list, newest change first. Capped — see `totalFiles`. */
  files: ChangedFile[];
  /** How many files the round touched in all, so a capped list can say so. */
  totalFiles: number;
  additions: number;
  deletions: number;
  /** True when at least one file contributed a known delta. */
  hasStats: boolean;
  /** The events the two sides of every preview are read from. */
  events: TaskEvent[];
  source: "workspace" | "tools";
};

export const ROUND_EVIDENCE_MAX_FILES = 6;

export function recordedRounds(events: TaskEvent[]): Map<number, WorkspaceChange[]> {
  const out = new Map<number, WorkspaceChange[]>();
  for (const event of events) {
    if (event.type !== "round_changed") continue;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const fromSeq = payload.from_seq;
    if (typeof fromSeq !== "number") continue;
    const raw = Array.isArray(payload.files) ? payload.files : [];
    const changes: WorkspaceChange[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const file = entry as Record<string, unknown>;
      if (typeof file.path !== "string" || typeof file.status !== "string") continue;
      changes.push({
        path: file.path,
        status: file.status as WorkspaceChange["status"],
        ...(typeof file.old_path === "string" ? { old_path: file.old_path } : {}),
        ...(typeof file.additions === "number" ? { additions: file.additions } : {}),
        ...(typeof file.deletions === "number" ? { deletions: file.deletions } : {}),
        ...(file.binary === true ? { binary: true } : {}),
      });
    }
    out.set(fromSeq, changes);
  }
  return out;
}

export function recordedRoundEvidence(
  changes: WorkspaceChange[] | undefined,
  events: TaskEvent[],
  options: { maxFiles?: number } = {},
): RoundEvidence | null {
  if (!changes || changes.length === 0) return null;
  const files = changedFilesFromDiff(null, null, changes);
  const stats = summarizeChangedFiles(files);
  const maxFiles = options.maxFiles ?? ROUND_EVIDENCE_MAX_FILES;
  return {
    files: files.slice(0, maxFiles),
    totalFiles: files.length,
    additions: stats.additions,
    deletions: stats.deletions,
    hasStats: stats.hasStats,
    events,
    source: "workspace",
  };
}

export function roundEvidence(
  events: TaskEvent[],
  range: { fromSeq?: number; toSeq?: number },
  options: { maxFiles?: number } = {},
): RoundEvidence | null {
  const { fromSeq, toSeq } = range;
  if (fromSeq === undefined || toSeq === undefined) return null;
  const slice = events.filter((event) => event.seq >= fromSeq && event.seq <= toSeq);
  if (slice.length === 0) return null;

  const files = extractChangedFiles(slice);
  if (files.length === 0) return null;

  const stats = summarizeChangedFiles(files);
  const maxFiles = options.maxFiles ?? ROUND_EVIDENCE_MAX_FILES;
  return {
    files: files.slice(0, maxFiles),
    totalFiles: files.length,
    additions: stats.additions,
    deletions: stats.deletions,
    hasStats: stats.hasStats,
    events: slice,
    source: "tools",
  };
}

export function evidenceFilePreview(
  evidence: RoundEvidence,
  path: string,
  options: PreviewOptions = {},
): DiffPreview | null {
  const snippet = extractFileDiff(evidence.events, path);
  if (!snippet) return null;
  return previewFromTexts(snippet.original, snippet.modified, options);
}

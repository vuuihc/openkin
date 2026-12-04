import type { TaskEvent, WorkspaceChange } from "../api/client";

export type ChangedFileAction = "write" | "edit" | "delete" | "read" | "other";

export type ChangedFile = {
  /** Raw path as seen in the event (abs or rel). */
  path: string;
  action: ChangedFileAction;
  /** Last tool name that touched this path. */
  tool: string;
  /** Last event seq (higher = more recent). */
  seq: number;
  additions?: number;
  deletions?: number;
  /** Workspace generation ID (set when derived from API diff). */
  workspaceId?: string;
  /** Workspace generation number (set when derived from API diff). */
  generation?: number;
  /** Git status from API diff (added|modified|deleted|renamed|binary). */
  status?: string;
  /** Previous path when renamed. */
  oldPath?: string;
  /** True when the file is binary. */
  binary?: boolean;
};

export function sourceChangesFor<T extends { taskId: string }>(
  answer: T | null,
  taskId: string,
): T | null {
  return answer !== null && answer.taskId === taskId ? answer : null;
}

export function changedFilesFromDiff(
  workspaceId: string | null,
  generation: number | null,
  changes: WorkspaceChange[],
): ChangedFile[] {
  return changes.map((c) => ({
    path: c.path,
    action: GIT_STATUS_ACTION[c.status] ?? "other",
    tool: "git",
    seq: 0,
    additions: c.additions,
    deletions: c.deletions,
    ...(workspaceId ? { workspaceId } : {}),
    ...(generation ? { generation } : {}),
    status: c.status,
    oldPath: c.old_path,
    binary: c.binary,
  }));
}

const GIT_STATUS_ACTION: Record<string, ChangedFileAction> = {
  added: "write",
  modified: "write",
  deleted: "delete",
  renamed: "edit",
  binary: "write",
};

const ACTION_RANK: Record<ChangedFileAction, number> = {
  delete: 4,
  write: 3,
  edit: 2,
  read: 1,
  other: 0,
};

function extractToolEvent(ev: TaskEvent): { name: string; input: unknown } | null {
  if (ev.type !== "tool_use" && ev.type !== "tool_result") return null;
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  const content = asRecord(p.content);
  const item = asRecord(p.item);
  const name = String(
    content?.name ?? p.name ?? p.tool_name ?? item?.type ?? item?.name ?? "tool",
  ).trim();
  const input = p.input ?? content?.input ?? item?.input ?? item?.changes ?? item ?? content;
  return { name, input };
}

const READ_TOOLS = new Set(["read_file", "read", "view"]);

export function extractChangedFiles(events: TaskEvent[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();

  for (const ev of events) {
    const parsed = extractToolEvent(ev);
    if (!parsed) continue;
    const { name, input } = parsed;

    // Line deltas are per tool call; attribute to each touched path.
    const delta = lineDeltaFromTool(name, input);
    for (const rawPath of collectPaths(input, name)) {
      const path = rawPath.trim();
      if (!path || path === "." || path === "/") continue;
      const action = actionForTool(name, path, input);
      const key = path.replace(/\\/g, "/");
      const prev = byPath.get(key);
      // Prefer write/edit over read when the same path is seen multiple times.
      if (prev && ACTION_RANK[prev.action] > ACTION_RANK[action]) {
        if (ev.seq > prev.seq) {
          byPath.set(key, {
            ...prev,
            seq: ev.seq,
            tool: name || prev.tool,
            ...mergeDelta(prev, delta),
          });
        }
        continue;
      }
      byPath.set(key, {
        path: prev?.path ?? path,
        action,
        tool: name || prev?.tool || "tool",
        seq: Math.max(prev?.seq ?? 0, ev.seq),
        ...mergeDelta(prev, delta),
      });
    }
  }

  return Array.from(byPath.values())
    .filter((f) => f.action !== "read" && f.action !== "other")
    .sort((a, b) => b.seq - a.seq || a.path.localeCompare(b.path));
}

function actionForTool(name: string, _path: string, input: unknown): ChangedFileAction {
  const n = name.toLowerCase();
  if (n.includes("delete") || n.includes("remove") || n === "rm") {
    return "delete";
  }
  if (n.includes("edit") || n.includes("replace") || n.includes("patch") || n === "file_change") {
    return "edit";
  }
  if (n.includes("write") || n.includes("create")) {
    return "write";
  }
  // Codex-style file_change items often carry a changes array with kind.
  const rec = asRecord(input);
  const changes = rec?.changes;
  if (Array.isArray(changes) && changes.length > 0) {
    return "edit";
  }
  if (READ_TOOLS.has(n) || n.includes("read") || n.includes("view")) {
    return "read";
  }
  return "other";
}

function collectPaths(input: unknown, toolName: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (v: unknown) => {
    if (typeof v !== "string") return;
    const s = v.trim();
    if (!s || seen.has(s)) return;
    // Ignore obvious non-paths (shell commands without slash/dot).
    if (s.length > 512) return;
    seen.add(s);
    out.push(s);
  };

  const rec = asRecord(input);
  if (!rec) {
    // Sometimes input is a bare path string.
    if (typeof input === "string" && looksLikePath(input)) add(input);
    return out;
  }

  // Common single-path fields.
  for (const key of [
    "path",
    "file_path",
    "filePath",
    "file",
    "filename",
    "target",
    "target_file",
    "targetFile",
  ]) {
    add(rec[key]);
  }

  const addEntryPaths = (item: unknown) => {
    const r = asRecord(item);
    if (!r) return;
    add(r.path);
    add(r.file_path);
    add(r.filePath);
  };

  // Multi-path fields & Codex change lists: [{ path, kind }]
  for (const key of ["paths", "files", "file_paths", "changes"]) {
    const arr = rec[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === "string" && key !== "changes") add(item);
      else addEntryPaths(item);
    }
  }

  // Nested item.changes from some adapters when whole item was passed as input.
  const nestedItem = !Array.isArray(rec.item) ? asRecord(rec.item) : null;
  if (nestedItem && Array.isArray(nestedItem.changes)) {
    for (const c of nestedItem.changes) {
      const r = asRecord(c);
      if (r) add(r.path ?? r.file_path ?? r.filePath);
    }
  }

  // Apply-patch style: try to scrape *** Update File: path lines from patch text.
  const patch =
    typeof rec.patch === "string"
      ? rec.patch
      : typeof rec.diff === "string"
        ? rec.diff
        : typeof rec.content === "string" && toolName.toLowerCase().includes("patch")
          ? rec.content
          : null;
  if (patch) {
    for (const line of patch.split("\n")) {
      const m =
        /^\*\*\*\s+(?:Add|Update|Delete|Rename)\s+File:\s+(.+)\s*$/i.exec(line) ||
        /^diff --git a\/(.+?) b\//.exec(line) ||
        /^\+\+\+\s+b\/(.+)\s*$/.exec(line);
      if (m?.[1] && m[1] !== "/dev/null") add(m[1].trim());
    }
  }

  return out;
}

function looksLikePath(s: string): boolean {
  const t = s.trim();
  if (!t || /\s{2,}/.test(t)) return false;
  if (t.startsWith("-")) return false;
  return t.includes("/") || t.includes("\\") || /\.[A-Za-z0-9]{1,8}$/.test(t);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return v as Record<string, unknown>;
  }
  return null;
}

function mergeDelta(
  prev: ChangedFile | undefined,
  delta: { additions: number; deletions: number } | null,
): { additions?: number; deletions?: number } {
  if (!delta) {
    return {
      additions: prev?.additions,
      deletions: prev?.deletions,
    };
  }
  return {
    additions: (prev?.additions ?? 0) + delta.additions,
    deletions: (prev?.deletions ?? 0) + delta.deletions,
  };
}

/** Count lines in a string; a trailing final newline does not add an extra line. */
export function countLines(text: string): number {
  if (!text) return 0;
  const parts = text.split("\n");
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts.length;
}

function firstStr(rec: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    if (typeof rec[k] === "string") return rec[k] as string;
  }
  return null;
}

function fullWriteText(rec: Record<string, unknown>, lowerName: string): string | null {
  if (!lowerName.includes("write") && lowerName !== "create_file") return null;
  return firstStr(rec, "contents", "content", "new_content", "text");
}

function replacePairs(rec: Record<string, unknown>): { oldText: string; newText: string }[] {
  const singleOld = firstStr(rec, "old_string", "old_str", "oldText", "before");
  const singleNew = firstStr(rec, "new_string", "new_str", "newText", "after");
  if (singleOld != null && singleNew != null) return [{ oldText: singleOld, newText: singleNew }];
  const edits = Array.isArray(rec.edits)
    ? rec.edits
    : Array.isArray(rec.replacements)
      ? rec.replacements
      : null;
  if (!edits) return [];
  const pairs: { oldText: string; newText: string }[] = [];
  for (const raw of edits) {
    const e = asRecord(raw);
    if (!e) continue;
    const o = firstStr(e, "old_string", "old_str", "before");
    const nw = firstStr(e, "new_string", "new_str", "after");
    if (o != null && nw != null) pairs.push({ oldText: o, newText: nw });
  }
  return pairs;
}

export function lineDeltaFromTool(
  toolName: string,
  input: unknown,
): { additions: number; deletions: number } | null {
  const rec = asRecord(input);
  if (!rec) return null;
  const n = toolName.toLowerCase();

  const patch = firstStr(rec, "patch", "diff");
  if (
    patch &&
    (patch.includes("\n+") ||
      patch.includes("\n-") ||
      patch.startsWith("@@") ||
      patch.includes("@@ "))
  ) {
    return deltaFromUnifiedPatch(patch);
  }

  const full = fullWriteText(rec, n);
  if (full != null) return { additions: countLines(full), deletions: 0 };

  if (n.includes("delete") || n.includes("remove") || n === "rm") {
    return typeof rec.content === "string"
      ? { additions: 0, deletions: countLines(rec.content) }
      : null;
  }

  const pairs = replacePairs(rec);
  if (pairs.length === 0) return null;
  let additions = 0;
  let deletions = 0;
  for (const p of pairs) {
    additions += countLines(p.newText);
    deletions += countLines(p.oldText);
  }
  return { additions, deletions };
}

function deltaFromUnifiedPatch(patch: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split("\n")) {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("@@")
    ) {
      continue;
    }
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

/** Aggregate line stats across a changed-file list. */
export function summarizeChangedFiles(files: ChangedFile[]): {
  files: number;
  additions: number;
  deletions: number;
  /** True when at least one file contributed a known delta. */
  hasStats: boolean;
} {
  let additions = 0;
  let deletions = 0;
  let hasStats = false;
  for (const f of files) {
    if (f.additions != null || f.deletions != null) {
      hasStats = true;
      additions += f.additions ?? 0;
      deletions += f.deletions ?? 0;
    }
  }
  return { files: files.length, additions, deletions, hasStats };
}

/** Best-effort single path from a tool input payload (for deep-links). */
export function extractPrimaryToolPath(toolName: string, input: unknown): string | null {
  const paths = collectPaths(input, toolName || "tool");
  return paths[0] ?? null;
}

/** Side-by-side content for Monaco DiffEditor, reconstructed from tool inputs. */
export type FileDiffSnippet = {
  path: string;
  /** Previous content when known (empty string = added file / unknown before). */
  original: string;
  /** New content after the tool edit. */
  modified: string;
  /** How the snippet was derived. */
  source: "write" | "str_replace" | "patch" | "unknown";
};

export function extractFileDiff(events: TaskEvent[], filePath: string): FileDiffSnippet | null {
  const target = normalizePathKey(filePath);
  if (!target) return null;

  // Walk newest → oldest so the latest mutation wins.
  for (let i = events.length - 1; i >= 0; i--) {
    const parsed = extractToolEvent(events[i]);
    if (!parsed) continue;
    const { name, input } = parsed;

    const paths = collectPaths(input, name).map(normalizePathKey);
    if (!paths.some((x) => x === target || x.endsWith("/" + target) || target.endsWith("/" + x))) {
      continue;
    }

    const action = actionForTool(name, filePath, input);
    if (action === "read" || action === "other") continue;

    const snippet = diffFromToolInput(name, input);
    if (!snippet) continue;
    return { path: filePath, ...snippet };
  }
  return null;
}

function normalizePathKey(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/** The before/after pair one tool input describes, with no file attached to it. */
export type ToolInputDiff = {
  original: string;
  modified: string;
  source: FileDiffSnippet["source"];
};

export function toolInputDiff(toolName: string, input: unknown): ToolInputDiff | null {
  return diffFromToolInput(toolName, input);
}

function diffFromToolInput(
  toolName: string,
  input: unknown,
): ToolInputDiff | null {
  const rec = asRecord(input);
  if (!rec) return null;

  const full = fullWriteText(rec, toolName.toLowerCase());
  if (full != null) return { original: "", modified: full, source: "write" };

  const pairs = replacePairs(rec);
  if (pairs.length > 0) {
    return {
      original: pairs.map((p) => p.oldText).join("\n\n---\n\n"),
      modified: pairs.map((p) => p.newText).join("\n\n---\n\n"),
      source: "str_replace",
    };
  }

  const patch = firstStr(rec, "patch", "diff");
  if (patch && patch.includes("@@")) {
    return {
      ...(applyUnifiedPatchSides(patch) ?? { original: "", modified: patch }),
      source: "patch",
    };
  }
  return null;
}

function applyUnifiedPatchSides(patch: string): { original: string; modified: string } | null {
  const orig: string[] = [];
  const mod: string[] = [];
  let sawHunk = false;
  for (const line of patch.split("\n")) {
    if (
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      continue;
    }
    if (line.startsWith("@@")) {
      sawHunk = true;
      continue;
    }
    if (!sawHunk) continue;
    if (line.startsWith("+")) {
      mod.push(line.slice(1));
    } else if (line.startsWith("-")) {
      orig.push(line.slice(1));
    } else if (line.startsWith("\\")) {
      // "\ No newline at end of file"
      continue;
    } else {
      // context line (may start with a space)
      const body = line.startsWith(" ") ? line.slice(1) : line;
      orig.push(body);
      mod.push(body);
    }
  }
  if (!sawHunk || (orig.length === 0 && mod.length === 0)) return null;
  return { original: orig.join("\n"), modified: mod.join("\n") };
}

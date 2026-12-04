
/** One changed block, as Monaco's `getLineChanges()` reports it. */
export type LineChange = {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
};

/** What a comment points at. Data only — see the part-2 note below. */
export type DiffAnchor = {
  path: string;
  /** The unified-diff header for the block, e.g. `@@ -10,3 +10,4 @@`. */
  hunkHeader: string;
  /** The modified line's text, trailing whitespace trimmed. */
  quote: string;
  /** 1-based line number in the modified file. */
  line: number;
};

/** A saved comment: its anchor plus the person's words. */
export type DiffComment = DiffAnchor & {
  id: string;
  text: string;
  createdAt: number;
};

/** The slice of `Storage` the adapter needs, so the pure tests can supply one. */
export type CommentStorage = Pick<Storage, "getItem" | "setItem">;

const STORAGE_PREFIX = "kin.diffComments.";

/** `kin.diffComments.<taskId>` — comments belong to one conversation. */
export function commentsStorageKey(taskId: string): string {
  return `${STORAGE_PREFIX}${taskId}`;
}

function defaultStorage(): CommentStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function side(start: number, end: number): { start: number; count: number } {
  return { start, count: end === 0 ? 0 : Math.max(0, end - start + 1) };
}

/** `@@ -oStart,oCount +mStart,mCount @@` for one changed block. */
function formatHunkHeader(change: LineChange): string {
  const original = side(change.originalStartLineNumber, change.originalEndLineNumber);
  const modified = side(change.modifiedStartLineNumber, change.modifiedEndLineNumber);
  return `@@ -${original.start},${original.count} +${modified.start},${modified.count} @@`;
}

/** The quote for a line: its text with trailing whitespace removed. */
function quoteLine(text: string): string {
  return text.replace(/\s+$/, "");
}

/** Whether `line` (1-based, modified file) sits inside a commentable change. */
export function isChangedLine(lineChanges: readonly LineChange[] | null, line: number): boolean {
  if (!lineChanges || line < 1) return false;
  return lineChanges.some(
    (change) =>
      change.modifiedEndLineNumber !== 0 &&
      line >= change.modifiedStartLineNumber &&
      line <= change.modifiedEndLineNumber,
  );
}

export function anchorForLine(input: {
  path: string;
  line: number;
  lineContent: string;
  lineChanges: readonly LineChange[] | null;
}): DiffAnchor | null {
  const { path, line, lineContent, lineChanges } = input;
  if (!lineChanges) return null;
  const change = lineChanges.find(
    (candidate) =>
      candidate.modifiedEndLineNumber !== 0 &&
      line >= candidate.modifiedStartLineNumber &&
      line <= candidate.modifiedEndLineNumber,
  );
  if (!change) return null;
  return {
    path,
    hunkHeader: formatHunkHeader(change),
    quote: quoteLine(lineContent),
    line,
  };
}

function formatCommentBlock(comment: DiffComment, blankQuote: string): string {
  return [
    `${comment.path}:${comment.line}`,
    comment.hunkHeader,
    `> ${comment.quote === "" ? blankQuote : comment.quote}`,
    "",
    comment.text,
  ].join("\n");
}

export function formatDiffCommentsMessage(
  comments: readonly DiffComment[],
  intro: string,
  blankQuote: string,
): string {
  if (comments.length === 0) return intro;
  return `${intro}\n\n${comments
    .map((comment) => formatCommentBlock(comment, blankQuote))
    .join("\n\n")}`;
}

function isComment(value: unknown): value is DiffComment {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.path === "string" &&
    typeof item.hunkHeader === "string" &&
    typeof item.quote === "string" &&
    typeof item.line === "number" &&
    typeof item.text === "string" &&
    typeof item.createdAt === "number"
  );
}

export function readDiffComments(
  taskId: string,
  storage: CommentStorage | null = defaultStorage(),
): DiffComment[] {
  if (!storage) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(commentsStorageKey(taskId));
  } catch {
    return [];
  }
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isComment);
}

/** Persist the tray for one conversation. A storage failure is not fatal. */
export function writeDiffComments(
  taskId: string,
  comments: readonly DiffComment[],
  storage: CommentStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(commentsStorageKey(taskId), JSON.stringify(comments));
  } catch {
    // A full or blocked store leaves the tray working for this visit.
  }
}

/** A stable-enough id for one comment; no server ever sees it. */
export function newCommentId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `dc_${Date.now().toString(36)}_${random}`;
}

/** Where one saved comment points in the diff that is open now. */
export type CommentAnchorState = {
  /** 1-based modified line: the current one, or the saved one when stale. */
  line: number;
  /** The quoted line is no longer in the diff. */
  stale: boolean;
};

/** A comment plus the answer for where it points now. */
export type ReanchoredComment = { id: string } & CommentAnchorState;

function matchingLines(
  quote: string,
  lineChanges: readonly LineChange[],
  lines: readonly string[],
): number[] {
  const matches: number[] = [];
  for (const change of lineChanges) {
    if (change.modifiedEndLineNumber === 0) continue;
    for (
      let line = change.modifiedStartLineNumber;
      line <= change.modifiedEndLineNumber;
      line += 1
    ) {
      const text = lines[line - 1];
      if (text !== undefined && quoteLine(text) === quote) matches.push(line);
    }
  }
  return matches;
}

export function reanchorComments(
  comments: readonly DiffComment[],
  input: { path: string; lineChanges: readonly LineChange[] | null; lines: readonly string[] },
): ReanchoredComment[] {
  const { path, lineChanges, lines } = input;
  if (!lineChanges || lineChanges.length === 0) return [];

  return comments
    .filter((comment) => comment.path === path)
    .map((comment) => {
      const candidates = matchingLines(comment.quote, lineChanges, lines);
      if (candidates.length === 0) {
        return { id: comment.id, line: comment.line, stale: true };
      }
      const inSavedHunk = new Set(
        lineChanges
          .filter((change) => formatHunkHeader(change) === comment.hunkHeader)
          .flatMap((change) =>
            change.modifiedEndLineNumber === 0
              ? []
              : Array.from(
                  {
                    length: change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1,
                  },
                  (_, offset) => change.modifiedStartLineNumber + offset,
                ),
          ),
      );
      const preferred = candidates.filter((line) => inSavedHunk.has(line));
      const pool = preferred.length > 0 ? preferred : candidates;
      const line = pool.reduce((best, candidate) => {
        const distance = Math.abs(candidate - comment.line);
        const bestDistance = Math.abs(best - comment.line);
        return distance < bestDistance || (distance === bestDistance && candidate < best)
          ? candidate
          : best;
      });
      return { id: comment.id, line, stale: false };
    });
}

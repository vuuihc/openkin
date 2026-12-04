import { ApiError } from "../../api/client";
import { fileExtension, mediaKind } from "../../lib/mediaPreview";

export type PreviewKind = "image" | "media" | "table" | "binary" | "text";

/** The image types the daemon draws inline; kept in step with `rawFileType`. */
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"]);

const BINARY_EXTENSIONS = new Set([
  "pdf",
  "zip",
  "gz",
  "tgz",
  "tar",
  "bz2",
  "xz",
  "zst",
  "7z",
  "rar",
  "jar",
  "war",
  "class",
  "wasm",
  "exe",
  "dll",
  "so",
  "dylib",
  "o",
  "a",
  "bin",
  "db",
  "sqlite",
  "sqlite3",
  // Office documents are containers; their bytes are not what a reader wants.
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "psd",
  "tif",
  "tiff",
  "heic",
  "heif",
]);

/** How a table file separates its fields. */
const TABLE_DELIMITERS: Record<string, string> = {
  csv: ",",
  tsv: "\t",
};

/** The name's extension, lowercased, without the dot. Empty when there is none. */
export { fileExtension };

export function previewKind(path: string): PreviewKind {
  const ext = fileExtension(path);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext in TABLE_DELIMITERS) return "table";
  if (mediaKind(path)) return "media";
  if (BINARY_EXTENSIONS.has(ext)) return "binary";
  return "text";
}

export function tableDelimiter(path: string): string {
  return TABLE_DELIMITERS[fileExtension(path)] ?? ",";
}

export const TABLE_MAX_ROWS = 200;
export const TABLE_MAX_COLUMNS = 30;

export type ParsedTable = {
  rows: string[][];
  /** More rows or columns existed than the bounds allow. */
  truncated: boolean;
};

export function parseDelimited(text: string, delimiter: string): ParsedTable {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  let stopped = false;

  const endField = () => {
    if (row.length < TABLE_MAX_COLUMNS) {
      row.push(field);
    } else {
      truncated = true;
    }
    field = "";
  };
  const endRow = () => {
    endField();
    if (rows.length >= TABLE_MAX_ROWS) {
      truncated = true;
      stopped = true;
      return;
    }
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length && !stopped; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      endField();
      continue;
    }
    if (ch === "\n") {
      endRow();
      continue;
    }
    if (ch === "\r") {
      endRow();
      if (text[i + 1] === "\n") i += 1;
      continue;
    }
    field += ch;
  }
  if (!stopped && (field !== "" || row.length > 0)) {
    endRow();
  }
  return { rows, truncated };
}

export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function workspaceErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    try {
      const parsed = JSON.parse(error.message) as { error?: unknown };
      if (typeof parsed.error === "string" && parsed.error) {
        return parsed.error;
      }
    } catch {
      /* the message is already plain */
    }
    return error.message;
  }
  return error instanceof Error && error.message ? error.message : fallback;
}

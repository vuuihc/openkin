import { ApiError, FileBytesTimeoutError } from "../api/client";

/** The biggest file the byte route will read, and so the biggest playable one. */
export const MEDIA_PREVIEW_LIMIT_BYTES = 4 * 1024 * 1024;

/** How long a media read may take before the pane says the workspace is silent. */
export const MEDIA_READ_TIMEOUT_MS = 15_000;

const MEDIA_TYPES: Record<string, { kind: "video" | "audio"; mime: string }> = {
  mp4: { kind: "video", mime: "video/mp4" },
  mov: { kind: "video", mime: "video/quicktime" },
  webm: { kind: "video", mime: "video/webm" },
  mp3: { kind: "audio", mime: "audio/mpeg" },
  m4a: { kind: "audio", mime: "audio/mp4" },
  wav: { kind: "audio", mime: "audio/wav" },
  ogg: { kind: "audio", mime: "audio/ogg" },
  flac: { kind: "audio", mime: "audio/flac" },
};

/** The name's extension, lowercased, without the dot. Empty when there is none. */
export function fileExtension(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf(".");
  // A leading dot is a hidden file's name, not an extension: ".bashrc".
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

/** `video`, `audio`, or null when the extension is not on the whitelist. */
export function mediaKind(path: string): "video" | "audio" | null {
  return MEDIA_TYPES[fileExtension(path)]?.kind ?? null;
}

/** The MIME type for a whitelisted name; null for anything else. */
export function mediaMimeType(path: string): string | null {
  return MEDIA_TYPES[fileExtension(path)]?.mime ?? null;
}

export function mediaFitsPreview(size: number): boolean {
  return Number.isFinite(size) && size >= 0 && size <= MEDIA_PREVIEW_LIMIT_BYTES;
}

const TOO_LARGE_RE = /file exceeds \d+ bytes/i;

export function classifyMediaReadError(
  error: unknown,
): "timeout" | "too-large" | "remote" | "failed" {
  if (error instanceof FileBytesTimeoutError) return "timeout";
  if (error instanceof ApiError) {
    if (error.status === 501) return "remote";
    if (error.status === 400 && TOO_LARGE_RE.test(error.message)) return "too-large";
  }
  return "failed";
}

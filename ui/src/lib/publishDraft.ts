import type { TaskEvent } from "../api/client";

export type PublishDraft = {
  title: string;
  body: string;
};

/** The longest title a first line is allowed to become, before it is cut. */
const MAX_TITLE = 120;

const MAX_BODY = 16000;

export function publishDraftFrom(events: readonly TaskEvent[]): PublishDraft {
  const body = lastAssistantText(events);
  if (!body.trim()) return { title: "", body: "" };
  return { title: titleFrom(body), body: cut(body, MAX_BODY) };
}

function lastAssistantText(events: readonly TaskEvent[]): string {
  let answer = "";
  let streaming = "";
  for (const ev of events) {
    if (ev.type !== "message") continue;
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (String(p.role ?? "assistant") !== "assistant") continue;
    const text = messageText(p.content);
    if (!text) continue;
    if (p.partial) {
      streaming += text;
      continue;
    }
    answer = text;
    streaming = "";
  }
  return streaming || answer;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c) =>
      c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text ?? "") : "",
    )
    .join("");
}

function titleFrom(body: string): string {
  const first = body.split("\n").find((line) => line.trim().length > 0) ?? "";
  const cleaned = first
    .replace(/^\s*(#{1,6}\s*|[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cut(cleaned, MAX_TITLE);
}

function cut(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return trimmed.slice(0, limit).trimEnd() + "…";
}

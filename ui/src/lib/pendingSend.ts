import type { TaskEvent } from "../api/client";
import { resolveSpeaker } from "../components/chat/eventMeta";
import { displayUserPrompt, parseUserPrompt, type UserImage } from "./attachments";

export type PendingSend = {
  /** Identity for React keys; a counter, not a server id. */
  id: string;
  /** What the reader sees, already normalised by `displayUserPrompt`. */
  text: string;
  images: UserImage[];
  /** Highest event seq the transcript held when the send started. */
  startSeq: number;
};

let idCounter = 0;

/** A local id, unique for the life of this page. */
function nextPendingSendId(): string {
  idCounter += 1;
  return `pending-${idCounter}`;
}

export function pendingSend(rawText: string, events: TaskEvent[]): PendingSend {
  let startSeq = 0;
  for (const event of events) {
    if (event.seq > startSeq) startSeq = event.seq;
  }
  const parsed = parseUserPrompt(rawText);
  return {
    id: nextPendingSendId(),
    text: parsed.text,
    images: parsed.images,
    startSeq,
  };
}

/** The visible text of a user message event, or null when it is not one. */
export function userMessageText(event: TaskEvent): string | null {
  if (event.type !== "message") return null;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (resolveSpeaker(payload) !== "user") return null;
  const content = payload.content;
  let text = "";
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    text = content
      .map((part) => {
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  if (!text && typeof payload.text === "string") text = payload.text;
  return displayUserPrompt(text);
}

export function settlePendingSends(
  pending: readonly PendingSend[],
  events: readonly TaskEvent[],
): readonly PendingSend[] {
  if (pending.length === 0) return pending;
  const consumed = new Set<number>();
  const remaining: PendingSend[] = [];
  for (const send of pending) {
    const match = events.find((event) => {
      if (consumed.has(event.seq) || event.seq <= send.startSeq) return false;
      const text = userMessageText(event);
      return text !== null && text.trim() === send.text.trim();
    });
    if (match) consumed.add(match.seq);
    else remaining.push(send);
  }
  return remaining.length === pending.length ? pending : remaining;
}

/** The list as React state holds it: same instance when nothing settled. */
export function settlePendingSendList(
  pending: PendingSend[],
  events: readonly TaskEvent[],
): PendingSend[] {
  const next = settlePendingSends(pending, events);
  return next === pending ? pending : [...next];
}

type PendingSendHandoff = { taskId: string; send: PendingSend };

let handoff: PendingSendHandoff | null = null;

/** Leave `send` for the conversation `taskId`, replacing any older record. */
export function handOffPendingSend(taskId: string, send: PendingSend): void {
  handoff = { taskId, send };
}

export function peekPendingSend(taskId: string): PendingSend | null {
  return handoff?.taskId === taskId ? handoff.send : null;
}

export function forgetPendingSend(taskId: string): void {
  if (handoff?.taskId === taskId) handoff = null;
}

/** Per-task follow-up composer draft (client-only localStorage). */

import type { Upload } from "../api/client";
import { isUpload } from "./draftChat";
import {
  listStorageKeysWithPrefix,
  readStorageJson,
  removeStorage,
  writeStorage,
} from "./safeStorage";

const KEY_PREFIX = "kin_followup_draft:";
const MAX_ENTRIES = 40;

export type FollowUpDraft = {
  prompt: string;
  attachments: Upload[];
  updatedAt: number;
};

function storageKey(taskId: string): string {
  return `${KEY_PREFIX}${taskId}`;
}

function emptyDraft(): FollowUpDraft {
  return { prompt: "", attachments: [], updatedAt: 0 };
}

function parseDraft(parsed: unknown): FollowUpDraft {
  if (!parsed || typeof parsed !== "object") return emptyDraft();
  const obj = parsed as Record<string, unknown>;
  return {
    prompt: typeof obj.prompt === "string" ? obj.prompt : "",
    attachments: Array.isArray(obj.attachments) ? obj.attachments.filter(isUpload) : [],
    updatedAt:
      typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0,
  };
}

export function getFollowUpDraft(taskId: string): FollowUpDraft {
  return taskId ? parseDraft(readStorageJson("local", storageKey(taskId))) : emptyDraft();
}

export function setFollowUpDraft(
  taskId: string,
  draft: { prompt: string; attachments?: Upload[] },
): void {
  if (!taskId) return;
  const prompt = draft.prompt ?? "";
  const attachments = draft.attachments ?? [];
  const key = storageKey(taskId);
  if (!prompt.trim() && attachments.length === 0) {
    removeStorage("local", key);
    return;
  }
  const payload: FollowUpDraft = { prompt, attachments, updatedAt: Date.now() };
  writeStorage("local", key, JSON.stringify(payload));
  pruneFollowUpDrafts(taskId);
}

export function clearFollowUpDraft(taskId: string): void {
  if (taskId) removeStorage("local", storageKey(taskId));
}

/** Keep only the newest MAX_ENTRIES drafts (plus the just-written one). */
function pruneFollowUpDrafts(keepTaskId: string): void {
  const keys = listStorageKeysWithPrefix("local", KEY_PREFIX);
  if (keys.length <= MAX_ENTRIES) return;
  const ranked = keys
    .map((k) => ({
      k,
      taskId: k.slice(KEY_PREFIX.length),
      updatedAt: parseDraft(readStorageJson("local", k)).updatedAt,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  for (const entry of ranked.slice(MAX_ENTRIES)) {
    if (entry.taskId !== keepTaskId) removeStorage("local", entry.k);
  }
}

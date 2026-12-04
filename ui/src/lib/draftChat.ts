/** Client-only draft chat slot (one "new chat" at a time). */

import type { Upload } from "../api/client";
import {
  readStorage,
  readStorageJson,
  removeStorage,
  setOrRemoveStorage,
  writeStorage,
} from "./safeStorage";

const CWD_KEY = "kin_draft_cwd";
const MACHINE_KEY = "kin_draft_machine";
const PROMPT_KEY = "kin_draft_prompt";
const ATTACHMENTS_KEY = "kin_draft_attachments";
const MODEL_KEY = "kin_draft_model";
const HOST_KEY = "kin_draft_host";

const DRAFT_EVENT = "kin:draft";

function notifyDraft(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DRAFT_EVENT));
}

export function getDraftCwd(): string {
  return readStorage("local", CWD_KEY) || "";
}

export function setDraftCwd(cwd: string): void {
  writeStorage("local", CWD_KEY, cwd);
  notifyDraft();
}

export function getDraftMachine(): string {
  return readStorage("local", MACHINE_KEY) || "";
}

export function setDraftMachine(id: string): void {
  setOrRemoveStorage("local", MACHINE_KEY, id);
  notifyDraft();
}

export function getDraftPrompt(): string {
  return readStorage("local", PROMPT_KEY) || "";
}

export function setDraftPrompt(prompt: string): void {
  setOrRemoveStorage("local", PROMPT_KEY, prompt);
  notifyDraft();
}

export function clearDraftPrompt(): void {
  removeStorage("local", PROMPT_KEY);
  notifyDraft();
}

export function isUpload(value: unknown): value is Upload {
  if (!value || typeof value !== "object") return false;
  const upload = value as Record<string, unknown>;
  return (
    typeof upload.id === "string" &&
    typeof upload.name === "string" &&
    typeof upload.mime === "string" &&
    typeof upload.size === "number" &&
    typeof upload.url === "string" &&
    typeof upload.path === "string"
  );
}

export function getDraftAttachments(): Upload[] {
  const parsed = readStorageJson("local", ATTACHMENTS_KEY);
  return Array.isArray(parsed) ? parsed.filter(isUpload) : [];
}

export function setDraftAttachments(attachments: Upload[]): void {
  setOrRemoveStorage(
    "local",
    ATTACHMENTS_KEY,
    attachments.length > 0 ? JSON.stringify(attachments) : "",
  );
  notifyDraft();
}

export function getDraftModel(): string {
  return readStorage("local", MODEL_KEY) || "";
}

export function setDraftModel(model: string): void {
  setOrRemoveStorage("local", MODEL_KEY, model);
}

export function getDraftHost(): string {
  return readStorage("local", HOST_KEY) || "";
}

export function setDraftHost(agentId: string): void {
  setOrRemoveStorage("local", HOST_KEY, agentId);
}

/** Subscribe to draft cwd/prompt/attachment changes (cross-component). */
export function subscribeDraft(fn: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = () => fn();
  window.addEventListener(DRAFT_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(DRAFT_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

/** Always the same path — one draft entry in the sidebar. */
export const DRAFT_PATH = "/new";

export function draftSurfaceActive(pathname: string, wide: boolean): boolean {
  if (pathname === DRAFT_PATH) return true;
  if (!wide) return false;
  return pathname.replace(/\/+$/, "") === "/sessions";
}

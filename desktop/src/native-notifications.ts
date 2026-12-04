
export const NOTIFY_KINDS = [
  "approval",
  "question",
  "task",
  "quota",
  "routine",
  "worker",
  "test",
] as const;

export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export type NotifyEvent = {
  kind: NotifyKind;
  id: string;
  url: string;
  title: string;
  body: string;
  task_id?: string;
  status?: string;
};

const MAX_TITLE = 200;
const MAX_BODY = 600;

function clip(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export function parseNotifyEvent(data: unknown): NotifyEvent | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const kind = raw.kind;
  if (typeof kind !== "string" || !(NOTIFY_KINDS as readonly string[]).includes(kind)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!id) return null;
  const status =
    typeof raw.status === "string" && raw.status ? raw.status.slice(0, 40) : "";
  return {
    kind: kind as NotifyKind,
    id,
    url: typeof raw.url === "string" ? raw.url : "",
    title: clip(raw.title, MAX_TITLE),
    body: clip(raw.body, MAX_BODY),
    task_id: typeof raw.task_id === "string" && raw.task_id ? raw.task_id : undefined,
    ...(status ? { status } : {}),
  };
}

export function notifyKey(ev: NotifyEvent): string {
  return `${ev.kind}:${ev.id}` + (ev.status ? `:${ev.status}` : "");
}

export class NotifyDeduper {
  static readonly MAX_SEEN = 512;

  private seen = new Map<string, true>();

  /** Returns true when this event has not been seen before. */
  remember(ev: NotifyEvent): boolean {
    const key = notifyKey(ev);
    if (this.seen.has(key)) return false;
    this.seen.set(key, true);
    if (this.seen.size > NotifyDeduper.MAX_SEEN) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }

  forget(kind: NotifyKind, id: string): void {
    const prefix = `${kind}:${id}`;
    for (const key of [...this.seen.keys()]) {
      if (key === prefix || key.startsWith(prefix + ":")) this.seen.delete(key);
    }
  }
}

export function shouldAnnounceNotify(
  ev: NotifyEvent,
  view: { focused: boolean; viewingTaskId: string | null },
): boolean {
  if (!view.focused) return true;
  return !(ev.task_id && view.viewingTaskId === ev.task_id);
}

/** Approve / Deny belong on an approval; every other kind only opens. */
export function notifyHasDecisionActions(kind: NotifyKind): boolean {
  return kind === "approval";
}

const KNOWN_PATHS = new Set(["/", "/sessions", "/routines", "/settings"]);
const TASK_PATH = /^\/tasks\/[A-Za-z0-9_-]+\/?$/;
/** The id class `TASK_PATH` accepts, used to build a path from a bare id. */
const TASK_ID = /^[A-Za-z0-9_-]+$/;

function knownNotifyPath(url: string, origin?: string): string | null {
  if (!url.trim()) return null;
  let base: URL | null = null;
  if (origin) {
    try {
      base = new URL(origin);
    } catch {
      base = null;
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(url, base ?? "http://kin.local");
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const path = parsed.pathname;
  if (!KNOWN_PATHS.has(path) && !TASK_PATH.test(path)) return null;
  return path + parsed.search;
}

export function safeNotifyPath(url: string, origin?: string): string {
  return knownNotifyPath(url, origin) ?? "/sessions";
}

export function notifyOpenPath(ev: NotifyEvent, origin?: string): string {
  const path = knownNotifyPath(ev.url, origin);
  if (path !== null) return path;
  if (ev.task_id && TASK_ID.test(ev.task_id)) return `/tasks/${ev.task_id}`;
  return "/sessions";
}

export function approvalPath(approvalId: string, taskId?: string): string {
  if (!taskId) return "/sessions";
  return `/tasks/${encodeURIComponent(taskId)}?focus=${encodeURIComponent(approvalId)}`;
}

/** A bus message as the shell sees it. */
export type NotifyMessage = { kind: string; data: unknown };

/** Anything that can display a parsed event; `Notifier` is the real one. */
export type NotifySink = { onNotify(ev: NotifyEvent): void };

export function routeNotifyMessage(msg: NotifyMessage, sink: NotifySink): boolean {
  if (msg.kind !== "notify") return false;
  const ev = parseNotifyEvent(msg.data);
  if (!ev) return false;
  sink.onNotify(ev);
  return true;
}

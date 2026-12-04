export const NOTIFY_KINDS = ["approval", "question", "task", "quota", "routine", "worker", "test"] as const;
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

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

export function parseNotifyEvent(data: unknown): NotifyEvent | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const kind = raw.kind;
  if (typeof kind !== "string" || !(NOTIFY_KINDS as readonly string[]).includes(kind)) return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!id) return null;
  const status = typeof raw.status === "string" && raw.status ? raw.status.slice(0, 40) : "";
  return {
    kind: kind as NotifyKind,
    id,
    url: typeof raw.url === "string" ? raw.url : "",
    title: clip(raw.title, 200),
    body: clip(raw.body, 600),
    task_id: typeof raw.task_id === "string" && raw.task_id ? raw.task_id : undefined,
    ...(status ? { status } : {}),
  };
}

export const notifyKey = (ev: NotifyEvent): string =>
  `${ev.kind}:${ev.id}` + (ev.status ? `:${ev.status}` : "");

export class NotifyDeduper {
  static readonly MAX_SEEN = 512;
  private seen = new Map<string, true>();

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
  return !view.focused || !(ev.task_id && view.viewingTaskId === ev.task_id);
}

export const notifyHasDecisionActions = (kind: NotifyKind): boolean => kind === "approval";

const KNOWN_PATHS = new Set(["/", "/sessions", "/routines", "/settings"]);
const TASK_PATH = /^\/tasks\/[A-Za-z0-9_-]+\/?$/;
const TASK_ID = /^[A-Za-z0-9_-]+$/;

function knownNotifyPath(url: string, origin?: string): string | null {
  if (!url.trim()) return null;
  let base: URL | null = null;
  if (origin) {
    try { base = new URL(origin); } catch { base = null; }
  }
  try {
    const parsed = new URL(url, base ?? "http://kin.local");
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!KNOWN_PATHS.has(parsed.pathname) && !TASK_PATH.test(parsed.pathname)) return null;
    return parsed.pathname + parsed.search;
  } catch {
    return null;
  }
}

export const safeNotifyPath = (url: string, origin?: string): string =>
  knownNotifyPath(url, origin) ?? "/sessions";

export function notifyOpenPath(ev: NotifyEvent, origin?: string): string {
  const path = knownNotifyPath(ev.url, origin);
  if (path !== null) return path;
  return ev.task_id && TASK_ID.test(ev.task_id) ? `/tasks/${ev.task_id}` : "/sessions";
}

export const approvalPath = (approvalId: string, taskId?: string): string =>
  taskId ? `/tasks/${encodeURIComponent(taskId)}?focus=${encodeURIComponent(approvalId)}` : "/sessions";

export type NotifyMessage = { kind: string; data: unknown };
export type NotifySink = { onNotify(ev: NotifyEvent): void };

export function routeNotifyMessage(msg: NotifyMessage, sink: NotifySink): boolean {
  if (msg.kind !== "notify") return false;
  const ev = parseNotifyEvent(msg.data);
  if (!ev) return false;
  sink.onNotify(ev);
  return true;
}

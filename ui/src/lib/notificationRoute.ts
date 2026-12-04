
import { resolveAreaRoute } from "./areaNavigation";

export type NotificationRoute = {
  /** A same-origin console path, always known. */
  path: string;
  /** A pending item named by `?focus=`, on a route that owns the parameter. */
  focus: string | null;
  /** True when the original link was rejected and the inbox was substituted. */
  fallback: boolean;
};

const FALLBACK_PATH = "/inbox";

export function parseNotificationRoute(
  href: string,
  origin: string = typeof window === "undefined" ? "http://localhost" : window.location.origin,
): NotificationRoute {
  if (!href.trim()) {
    return { path: FALLBACK_PATH, focus: null, fallback: true };
  }
  let url: URL;
  let base: URL;
  try {
    base = new URL(origin);
    url = new URL(href, base);
  } catch {
    return { path: FALLBACK_PATH, focus: null, fallback: true };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { path: FALLBACK_PATH, focus: null, fallback: true };
  }
  const resolved = resolveAreaRoute({ pathname: url.pathname, search: url.search });
  if (!resolved) {
    return { path: FALLBACK_PATH, focus: null, fallback: true };
  }
  const ownsFocus =
    resolved.name === "conversations.inbox" ||
    resolved.name === "conversations.approvals" ||
    resolved.name === "conversations.task";
  const focus = ownsFocus ? resolved.focus : null;
  const parts: string[] = [];
  if (focus) parts.push(`focus=${encodeURIComponent(focus)}`);
  if (resolved.name === "conversations.task" && resolved.device) {
    parts.push(`device=${encodeURIComponent(resolved.device)}`);
  } else if (resolved.name === "routines.root" && resolved.device) {
    parts.push(`device=${encodeURIComponent(resolved.device)}`);
  } else if (
    (resolved.name === "settings.root" || resolved.name === "settings.section") &&
    resolved.tab &&
    resolved.tab !== "general"
  ) {
    parts.push(`tab=${encodeURIComponent(resolved.tab)}`);
  }
  const query = parts.length ? `?${parts.join("&")}` : "";
  return { path: url.pathname + query, focus, fallback: false };
}

let pending: string | null = null;

/** Hold a link until the console is ready to navigate. */
export function queueNotificationRoute(href: string): void {
  pending = href;
}

/** Take the held link, if any. The second call returns null. */
export function consumeNotificationRoute(origin?: string): NotificationRoute | null {
  if (pending === null) return null;
  const href = pending;
  pending = null;
  return parseNotificationRoute(href, origin);
}

/** Drop a held link without consuming it into a navigation. */
export function clearNotificationRoute(): void {
  pending = null;
}

export const NOTIFICATION_EVENT = "kin:notification";

export type NotificationTapSource = {
  takePendingURL?: () => Promise<{ url?: unknown } | null | undefined>;
};

export async function consumeNativeNotificationRoute(
  source: NotificationTapSource | null,
  origin?: string,
): Promise<NotificationRoute | null> {
  if (!source?.takePendingURL) return null;
  try {
    const held = await source.takePendingURL();
    const url = held && typeof held.url === "string" ? held.url : "";
    if (!url.trim()) return null;
    return parseNotificationRoute(url, origin);
  } catch {
    return null;
  }
}

export function installNotificationRouting(
  onRoute: (route: NotificationRoute) => void,
  scope: {
    addEventListener?: (type: string, listener: (event: Event) => void) => void;
    removeEventListener?: (type: string, listener: (event: Event) => void) => void;
    __kinPendingNotification?: string;
  } = typeof window === "undefined" ? {} : window,
): () => void {
  const deliver = (href: string) => {
    onRoute(parseNotificationRoute(href));
  };

  if (typeof scope.__kinPendingNotification === "string") {
    const pendingHref = scope.__kinPendingNotification;
    delete scope.__kinPendingNotification;
    deliver(pendingHref);
  }
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ url?: unknown }>).detail;
    if (detail && typeof detail.url === "string") deliver(detail.url);
  };
  scope.addEventListener?.(NOTIFICATION_EVENT, listener);
  return () => scope.removeEventListener?.(NOTIFICATION_EVENT, listener);
}

const NOTIFICATION_RECEIVED_EVENT = "kin:notification-received";

export type ForegroundNotification = {
  title: string;
  body: string;
  kind: string;
  id: string;
  url: string | null;
};

const MAX_NOTIFICATION_TITLE = 200;
const MAX_NOTIFICATION_BODY = 600;

/** Parse the shell's foreground payload without trusting its shape. */
export function parseForegroundNotification(detail: unknown): ForegroundNotification | null {
  if (!detail || typeof detail !== "object") return null;
  const raw = detail as Record<string, unknown>;
  const title =
    typeof raw.title === "string" ? raw.title.slice(0, MAX_NOTIFICATION_TITLE).trim() : "";
  const body = typeof raw.body === "string" ? raw.body.slice(0, MAX_NOTIFICATION_BODY) : "";
  if (!title && !body) return null;
  return {
    title,
    body,
    kind: typeof raw.kind === "string" ? raw.kind.slice(0, 40) : "",
    id: typeof raw.id === "string" ? raw.id.slice(0, 120) : "",
    url: typeof raw.url === "string" && raw.url ? raw.url : null,
  };
}

export function installForegroundNotifications(
  onNotify: (notification: ForegroundNotification) => void,
  scope: {
    addEventListener?: (type: string, listener: (event: Event) => void) => void;
    removeEventListener?: (type: string, listener: (event: Event) => void) => void;
  } = typeof window === "undefined" ? {} : window,
): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    const parsed = parseForegroundNotification(detail);
    if (parsed) onNotify(parsed);
  };
  scope.addEventListener?.(NOTIFICATION_RECEIVED_EVENT, listener);
  return () => scope.removeEventListener?.(NOTIFICATION_RECEIVED_EVENT, listener);
}

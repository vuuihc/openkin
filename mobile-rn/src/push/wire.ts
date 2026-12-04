
import type { SecureBackend, Session } from "../auth/tokenStore";
import { routeForPush, toHref } from "./route";
import {
  PLATFORM_TIMEOUT_MS,
  bounded,
  randomInstallId,
  updatePushRecord,
  type PushRecord,
} from "./register";

/** The expo-notifications emitter, narrowed to the two calls this module uses. */
export type PushTapSource = {
  addNotificationResponseReceivedListener(
    listener: (response: unknown) => void,
  ): { remove(): void };
  getLastNotificationResponseAsync(): Promise<unknown>;
};

export type PushWireOptions = {
  notifications: PushTapSource;
  /** The stored session at tap time; null means this phone is unpaired. */
  session: () => Promise<Session | null>;
  store: SecureBackend;
  navigate: (href: string) => void;
  /** Test seam; production uses the same bound as registration. */
  timeoutMs?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The node's `{"kin":…}` payload, or undefined for a foreign notification. */
function payloadOf(response: unknown): unknown {
  if (!isRecord(response)) return undefined;
  const notification = response["notification"];
  if (!isRecord(notification)) return undefined;
  const request = notification["request"];
  if (!isRecord(request)) return undefined;
  const content = request["content"];
  if (!isRecord(content)) return undefined;
  return content["data"];
}

export function wirePush(options: PushWireOptions): () => void {
  const timeoutMs = options.timeoutMs ?? PLATFORM_TIMEOUT_MS;
  let disposed = false;
  let chain: Promise<void> = Promise.resolve();

  async function handleTap(response: unknown): Promise<void> {
    if (disposed) return;
    const payload = payloadOf(response);
    if (payload === undefined) return;

    const session = await bounded(options.session, timeoutMs, null);
    if (disposed || session === null) return;

    let href: string | null = null;
    try {
      await updatePushRecord(options.store, (current) => {
        const record: PushRecord = current ?? {
          installId: randomInstallId(),
          origin: null,
          rowId: null,
          askDismissed: false,
          seenTarget: null,
        };

        let claim: string | null = null;
        const route = routeForPush(payload, {
          pairedOrigin: session.origin,
          seen: (key) => {
            if (record.seenTarget === key) return true;
            claim = key;
            return false;
          },
        });
        href = toHref(route);
        if (href === null || claim === null) return null;
        return { ...record, seenTarget: claim };
      });
    } catch {
      return;
    }
    if (disposed || href === null) return;
    options.navigate(href);
  }

  const enqueue = (response: unknown): void => {
    chain = chain
      .then(() => handleTap(response))
      .catch(() => undefined);
  };

  const subscription =
    options.notifications.addNotificationResponseReceivedListener(enqueue);

  void bounded(
    () => options.notifications.getLastNotificationResponseAsync(),
    timeoutMs,
    null,
  )
    .then((response) => {
      if (disposed || response === null || response === undefined) return;
      enqueue(response);
    })
    .catch(() => undefined);

  return () => {
    if (disposed) return;
    disposed = true;
    subscription.remove();
  };
}

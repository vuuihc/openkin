import { isRecord } from "../api/transport";
import type { SecureBackend, Session } from "../auth/tokenStore";
import { routeForPush, toHref } from "./route";
import { PLATFORM_TIMEOUT_MS, bounded, emptyPushRecord, updatePushRecord } from "./register";

export type PushTapSource = {
  addNotificationResponseReceivedListener(listener: (response: unknown) => void): { remove(): void };
  getLastNotificationResponseAsync(): Promise<unknown>;
};

export type PushWireOptions = {
  notifications: PushTapSource;
  session: () => Promise<Session | null>;
  store: SecureBackend;
  navigate: (href: string) => void;
  timeoutMs?: number;
};

function payloadOf(response: unknown): unknown {
  if (!isRecord(response) || !isRecord(response.notification)) return undefined;
  const req = response.notification.request;
  if (!isRecord(req) || !isRecord(req.content)) return undefined;
  return req.content.data;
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
        const record = current ?? emptyPushRecord();
        let claim: string | null = null;
        href = toHref(
          routeForPush(payload, {
            pairedOrigin: session.origin,
            seen: (key) => {
              if (record.seenTarget === key) return true;
              claim = key;
              return false;
            },
          }),
        );
        return href === null || claim === null ? null : { ...record, seenTarget: claim };
      });
    } catch {
      return;
    }
    if (!disposed && href !== null) options.navigate(href);
  }

  const enqueue = (response: unknown): void => {
    chain = chain.then(() => handleTap(response)).catch(() => undefined);
  };
  const subscription = options.notifications.addNotificationResponseReceivedListener(enqueue);

  void bounded(() => options.notifications.getLastNotificationResponseAsync(), timeoutMs, null)
    .then((response) => {
      if (!disposed && response != null) enqueue(response);
    })
    .catch(() => undefined);

  return () => {
    if (disposed) return;
    disposed = true;
    subscription.remove();
  };
}

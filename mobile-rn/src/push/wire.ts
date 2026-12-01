/**
 * KIN-MOBILE-001 §8 / R7 — a notification tap becomes one navigation.
 *
 * `route.ts` decides where a tap lands; this module is the production wiring
 * the policy was missing. It reads the response the platform delivers — live
 * (`addNotificationResponseReceivedListener`) and the cold-start one
 * (`getLastNotificationResponseAsync`) — resolves the paired origin before
 * asking the policy anything, and writes the `"<kind>:<id>"` claim into the
 * same `kin.push` entry that holds the device state before it navigates.
 *
 * AGENTS.md rule 14: the claim and the delivery record are one write, so a
 * banner tapped twice (or a cold start that is also delivered live) navigates
 * once. Rule 11: a response that lands after the layout unmounted is dropped.
 * Rule 13: the platform read is bounded.
 */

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

/**
 * Subscribe to taps and read the cold-start response once. Returns a cleanup
 * that removes the listener and drops every answer that lands afterwards.
 */
export function wirePush(options: PushWireOptions): () => void {
  const timeoutMs = options.timeoutMs ?? PLATFORM_TIMEOUT_MS;
  let disposed = false;
  // One tap at a time: the cold-start read and a live tap of the same banner
  // arrive out of order, and the second must see the first one's claim.
  let chain: Promise<void> = Promise.resolve();

  async function handleTap(response: unknown): Promise<void> {
    if (disposed) return;
    const payload = payloadOf(response);
    if (payload === undefined) return;

    const session = await bounded(options.session, timeoutMs, null);
    if (disposed || session === null) return;

    // The session read is asynchronous, so registration may be writing the
    // same record while this tap is in flight. Re-read it inside the single
    // serialized `kin.push` write section and decide there; never write the
    // stale snapshot that was current when the tap started.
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

        // `routeForPush` asks `seen` exactly once, before choosing a
        // destination; the answer is persisted only if the tap lands.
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
      // A rejected write means the tap is not claimed. Navigating anyway would
      // let the next cold or live copy deliver the same target again.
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

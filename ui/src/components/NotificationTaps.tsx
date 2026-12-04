import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { deletePushDevice, registerPushDevice } from "../api/client";
import { usePendingResources } from "../api/useLiveResources";
import { liveResources } from "../api/liveResources";
import {
  consumeNativeNotificationRoute,
  installForegroundNotifications,
  installNotificationRouting,
  type NotificationRoute,
  type NotificationTapSource,
} from "../lib/notificationRoute";
import {
  clearDeliveredNotification,
  deliveredNotificationTargets,
  flushPendingNativeDelete,
  nativePushPlugin,
  rememberNativeDevice,
  syncNativePush,
  type NativePushApi,
  type NativePushPlugin,
} from "../lib/nativePush";
import { phonePush } from "../lib/phoneNavigation";
import { runGuardedNavigation } from "../lib/leaveGuard";
import { closeTopSheet } from "../lib/sheetExit";
import { useAppStore } from "../store/appStore";

const clientPushApi: NativePushApi = { registerPushDevice, deletePushDevice };

export function NotificationTaps({
  source = nativePushPlugin(),
  pushPlugin = nativePushPlugin(),
  pushApi = clientPushApi,
}: {
  source?: NotificationTapSource | null;
  /** The iOS bridge; injected so the launch registration is testable. */
  pushPlugin?: NativePushPlugin | null;
  pushApi?: NativePushApi;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const locationRef = useRef(location);
  locationRef.current = location;
  const pushToast = useAppStore((s) => s.pushToast);
  const reconnectGen = useAppStore((s) => s.reconnectGen);
  const authed = useAppStore((s) => s.auth.status === "ok");
  const here = location.pathname + location.search;
  const deliveredRef = useRef(here);
  deliveredRef.current = here;
  const queuedTarget = useRef<string | null>(null);
  const activeTarget = useRef<string | null>(null);
  const draining = useRef(false);
  const pushSyncInFlight = useRef(false);
  const pushSyncAgain = useRef(false);

  useEffect(() => {
    if (!authed || !pushPlugin) return;
    const sync = () => {
      if (pushSyncInFlight.current) {
        pushSyncAgain.current = true;
        return;
      }
      pushSyncInFlight.current = true;
      void flushPendingNativeDelete(pushApi)
        .then((stillPending) => {
          if (stillPending) return null;
          return syncNativePush(pushPlugin, pushApi);
        })
        .then((result) => {
          if (result) rememberNativeDevice(result.id);
        })
        .catch(() => undefined)
        .finally(() => {
          pushSyncInFlight.current = false;
          if (pushSyncAgain.current) {
            pushSyncAgain.current = false;
            sync();
          }
        });
    };
    sync();
    const onVisible = () => {
      if (document.visibilityState === "visible") sync();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [authed, pushApi, pushPlugin, reconnectGen]);

  useEffect(() => {
    return installForegroundNotifications((notification) => {
      const text = [notification.title, notification.body].filter(Boolean).join(" — ");
      pushToast(text || "Kin", notification.kind === "approval" ? "error" : "info");
    });
  }, [pushToast]);

  useEffect(() => {
    const startDrain = () => {
      if (draining.current) return;
      draining.current = true;
      void (async () => {
        try {
          while (queuedTarget.current !== null) {
            const target = queuedTarget.current;
            queuedTarget.current = null;
            if (target === deliveredRef.current) continue;
            activeTarget.current = target;
            let retries = 0;
            for (;;) {
              await closeTopSheet();
              if (queuedTarget.current !== null) break;
              const sheet = (window.history.state as { kinSheet?: string } | null)?.kinSheet;
              if (!sheet) break;
              if (retries >= 2) {
                activeTarget.current = null;
                return;
              }
              retries += 1;
              await new Promise<void>((resolve) => {
                window.setTimeout(resolve, 200);
              });
            }
            if (queuedTarget.current !== null) {
              activeTarget.current = null;
              continue;
            }
            runGuardedNavigation(() =>
              phonePush(navigateRef.current, locationRef.current, target),
            );
            activeTarget.current = null;
          }
        } finally {
          draining.current = false;
          activeTarget.current = null;
          // An enqueue that raced the loop's exit still gets a drain.
          if (queuedTarget.current !== null) startDrain();
        }
      })();
    };

    const deliver = (route: NotificationRoute) => {
      void source?.takePendingURL?.().catch(() => {});
      if (route.path === deliveredRef.current) return;
      const target = route.path;
      if (target === activeTarget.current || target === queuedTarget.current) return;
      queuedTarget.current = target;
      startDrain();
    };

    const uninstall = installNotificationRouting(deliver);
    void consumeNativeNotificationRoute(source).then((route) => {
      if (route) deliver(route);
    });
    return uninstall;
  }, [source]);

  const pending = usePendingResources(authed);
  const knownPending = useRef<{ approvals: Set<string>; questions: Set<string> } | null>(null);
  useEffect(() => {
    if (!pending.loaded) return;
    const approvals = new Set(pending.data.approvals.map((item) => item.id));
    const questions = new Set(pending.data.questions.map((item) => item.id));
    const previous = knownPending.current;
    knownPending.current = { approvals, questions };
    if (!previous) {
      void reconcileDelivered(approvals, questions);
      return;
    }
    for (const id of previous.approvals) {
      if (!approvals.has(id)) clearDeliveredNotification("approval", id);
    }
    for (const id of previous.questions) {
      if (!questions.has(id)) clearDeliveredNotification("question", id);
    }
  }, [pending.loaded, pending.data]);

  useEffect(() => {
    if (!source || !authed) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void liveResources.refreshPending();
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [source, authed]);

  return null;
}

async function reconcileDelivered(
  approvals: Set<string>,
  questions: Set<string>,
): Promise<void> {
  const delivered = await deliveredNotificationTargets();
  for (const target of delivered) {
    if (target.kind === "approval" && !approvals.has(target.id)) {
      clearDeliveredNotification("approval", target.id);
    } else if (target.kind === "question" && !questions.has(target.id)) {
      clearDeliveredNotification("question", target.id);
    }
  }
}

export default NotificationTaps;

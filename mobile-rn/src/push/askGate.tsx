
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { readSession, secureStoreBackend } from "../auth/tokenStore";
import type { SecureBackend } from "../auth/tokenStore";
import { t } from "../i18n";
import PushAskSheet, { type PushAskStatus } from "./ask";
import { expoPushNotifications } from "./expoNotifications";
import {
  createPushRegistration,
  dismissPushAsk,
  isAskVisible,
  nodePushApi,
  readPushRecord,
  type AppStateLike,
  type PushApi,
  type PushNotificationPort,
  type PushPublicState,
  type PushRegistration,
} from "./register";

export type PushAskDeps = {
  /** Tests inject an in-memory Keychain stand-in. */
  store?: SecureBackend;
  notifications?: PushNotificationPort;
  api?: PushApi;
  appState?: AppStateLike;
  openSettings?: () => void;
};

export type PushAskGateProps = {
  /** The paired node/Hub origin from the list route; null before pairing. */
  origin: string | null;
  /** Test seam; production resolves every dependency itself. */
  deps?: PushAskDeps;
};

type View = { visible: boolean; status: PushAskStatus; busy: boolean };

const HIDDEN: View = { visible: false, status: "undetermined", busy: false };

/** The three sheet states, from the controller's permission and status. */
function askStatusOf(state: PushPublicState): PushAskStatus {
  if (state.status === "failed") return "failed";
  return state.permission === "denied" ? "denied" : "undetermined";
}

export default function PushAskGate({ origin, deps }: PushAskGateProps) {
  const [view, setView] = useState<View>(HIDDEN);
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const dismissed = useRef(false);
  const controllers = useRef<{
    store: SecureBackend;
    registration: PushRegistration;
  } | null>(null);

  const apply = useCallback((state: PushPublicState) => {
    if (state.permission === "granted") {
      setView(HIDDEN);
      return;
    }
    setView({
      visible: isAskVisible({
        permission: state.permission,
        askDismissed: dismissed.current,
      }),
      status: askStatusOf(state),
      busy: state.status === "registering",
    });
  }, []);

  useEffect(() => {
    if (origin === null) {
      setView(HIDDEN);
      return;
    }
    let live = true;

    void (async () => {
      const injected = depsRef.current;
      const store = injected?.store ?? (await secureStoreBackend());
      const notifications =
        injected?.notifications ?? (await expoPushNotifications());
      const api = injected?.api ?? nodePushApi;
      if (!live) return;

      const registration = createPushRegistration({
        store,
        notifications,
        api,
        appState: injected?.appState ?? AppState,
        onChange: (state) => {
          if (live) apply(state);
        },
      });
      controllers.current = { store, registration };

      const session = await readSession(store);
      if (!live || session === null) return;

      const record = await readPushRecord(store);
      if (!live) return;
      dismissed.current = record?.askDismissed ?? false;

      const state = await registration.probe({ session });
      if (!live) return;
      apply(state);

      if (state.permission === "granted") {
        void registration.register({ session });
      }
    })().catch(() => {
      if (live) setView(HIDDEN);
    });

    return () => {
      live = false;
      controllers.current?.registration.dispose();
      controllers.current = null;
    };
  }, [apply, origin]);

  const enable = useCallback(() => {
    const current = controllers.current;
    if (current === null) return;
    setView((previous) => ({ ...previous, busy: true }));
    void (async () => {
      const session = await readSession(current.store);
      if (session !== null) {
        await current.registration.requestAndRegister({ session });
      }
      setView((previous) => ({ ...previous, busy: false }));
    })();
  }, []);

  const dismiss = useCallback(() => {
    dismissed.current = true;
    setView((previous) => ({ ...previous, visible: false }));
    const current = controllers.current;
    if (current !== null) {
      void dismissPushAsk(current.store).catch(() => undefined);
    }
  }, []);

  const openSettings = useCallback(() => {
    const injected = depsRef.current?.openSettings;
    if (injected !== undefined) {
      injected();
      return;
    }
    void import("expo-linking")
      .then((Linking) => Linking.openSettings())
      .catch(() => undefined);
  }, []);

  if (origin === null) return null;

  return (
    <PushAskSheet
      busy={view.busy}
      onDismiss={dismiss}
      onEnable={enable}
      onOpenSettings={openSettings}
      status={view.status}
      t={t}
      visible={view.visible}
    />
  );
}

import { useEffect } from "react";
import { Stack, useRouter } from "expo-router";
import * as Linking from "expo-linking";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { parseHubConnectLink } from "../src/auth/hub";
import {
  readSession,
  secureStoreBackend,
  type SecureBackend,
} from "../src/auth/tokenStore";
import {
  expoPushNotifications,
  type ExpoPushNotifications,
} from "../src/push/expoNotifications";
import { PLATFORM_TIMEOUT_MS, bounded } from "../src/push/register";
import { wirePush } from "../src/push/wire";

export default function RootLayout() {
  const router = useRouter();

  // `kin://connect?hub=…` is the console's G8 link: it pre-fills the pair
  // screen with a Hub address, never a credential. The person still taps
  // Continue, exactly as for a typed address.
  useEffect(() => {
    let live = true;

    const handle = (url: string | null): void => {
      if (!url || !live) return;
      const hub = parseHubConnectLink(url);
      if (hub !== null) router.replace({ pathname: "/pair", params: { hub } });
    };

    const subscription = Linking.addEventListener("url", ({ url }) => {
      handle(url);
    });
    void Linking.getInitialURL()
      .then(handle)
      .catch(() => undefined);

    return () => {
      live = false;
      subscription.remove();
    };
  }, [router]);

  // KIN-MOBILE-001 §8 / R7 — a notification tap is a deep link with a claim.
  // Wiring starts only once the store and the notification module are readable;
  // every tap then resolves the paired origin before it routes, so a cold start
  // can never land before pairing is known. The cleanup removes the listener
  // and drops any answer that lands after unmount (AGENTS.md rule 11).
  useEffect(() => {
    let live = true;
    let cleanup: (() => void) | null = null;

    void (async () => {
      // Both loaders import a native module; a platform that never answers
      // must not leave the wiring half-started (AGENTS.md rule 13).
      const store = await bounded<SecureBackend | null>(
        () => secureStoreBackend(),
        PLATFORM_TIMEOUT_MS,
        null,
      );
      if (!live || store === null) return;
      const notifications = await bounded<ExpoPushNotifications | null>(
        () => expoPushNotifications(),
        PLATFORM_TIMEOUT_MS,
        null,
      );
      if (!live || notifications === null) return;
      cleanup = wirePush({
        notifications,
        session: () => readSession(store),
        store,
        navigate: (href) => router.push(href),
      });
    })().catch(() => undefined);

    return () => {
      live = false;
      cleanup?.();
      cleanup = null;
    };
  }, [router]);

  return (
    // Production metrics come from the platform's own safe area; nothing is
    // guessed at launch. Every screen reads the same provider (R4/R7).
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </SafeAreaProvider>
  );
}

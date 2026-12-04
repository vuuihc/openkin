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

  useEffect(() => {
    let live = true;
    let cleanup: (() => void) | null = null;

    void (async () => {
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
    <SafeAreaProvider>
      <StatusBar style="auto" />
      <Stack screenOptions={{ headerShown: false }} />
    </SafeAreaProvider>
  );
}

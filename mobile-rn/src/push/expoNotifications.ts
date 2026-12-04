
import type { PushNotificationPort } from "./register";
import type { PushTapSource } from "./wire";

export type ExpoPushNotifications = PushNotificationPort & PushTapSource;

export async function expoPushNotifications(): Promise<ExpoPushNotifications> {
  const Notifications = await import("expo-notifications");
  return {
    getPermissionsAsync: () => Notifications.getPermissionsAsync(),
    requestPermissionsAsync: () => Notifications.requestPermissionsAsync(),
    getDevicePushTokenAsync: () => Notifications.getDevicePushTokenAsync(),
    addNotificationResponseReceivedListener: (listener) =>
      Notifications.addNotificationResponseReceivedListener(listener),
    getLastNotificationResponseAsync: () =>
      Notifications.getLastNotificationResponseAsync(),
  };
}

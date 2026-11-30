/**
 * KIN-MOBILE-001 §8 / R7 — the expo-notifications adapter.
 *
 * Loaded through a dynamic import so nothing that only renders the sheet (or a
 * unit test) pulls the native module into its graph. It narrows the module to
 * the permission/token reads registration needs; no Expo push service is
 * involved — the node sends APNs directly, so `getDevicePushTokenAsync` is the
 * right call, never `getExpoPushTokenAsync`.
 */

import type { PushNotificationPort } from "./register";

export type ExpoPushNotifications = PushNotificationPort;

export async function expoPushNotifications(): Promise<ExpoPushNotifications> {
  const Notifications = await import("expo-notifications");
  return {
    getPermissionsAsync: () => Notifications.getPermissionsAsync(),
    requestPermissionsAsync: () => Notifications.requestPermissionsAsync(),
    getDevicePushTokenAsync: () => Notifications.getDevicePushTokenAsync(),
  };
}

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";
import { SESSION_KEY, type SecureBackend, type Session } from "../src/auth/tokenStore";

const ORIGIN = "https://kin.example.com";
const SESSION: Session = { kind: "node", origin: ORIGIN, token: "layout-token-fixture" };
type TapListener = (response: unknown) => void;
type MemoryStore = SecureBackend & { map: Map<string, string> };

const mockRouter = { push: jest.fn(), replace: jest.fn(), setParams: jest.fn() };
const mockRemoveTapListener = jest.fn();
let mockTapListener: TapListener | null = null;
let mockStore: MemoryStore;

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, Stack: () => null }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("react-native-safe-area-context", () => ({ SafeAreaProvider: ({ children }: { children?: unknown }) => children }));
jest.mock("expo-linking", () => ({ addEventListener: jest.fn(() => ({ remove: jest.fn() })), getInitialURL: jest.fn(async () => null) }));
jest.mock("../src/auth/tokenStore", () => {
  const actual = jest.requireActual<Record<string, unknown>>("../src/auth/tokenStore");
  return { ...actual, secureStoreBackend: jest.fn(async () => mockStore) };
});
jest.mock("../src/push/expoNotifications", () => ({
  expoPushNotifications: jest.fn(async () => ({
    addNotificationResponseReceivedListener: (listener: TapListener) => {
      mockTapListener = listener;
      return { remove: mockRemoveTapListener };
    },
    getLastNotificationResponseAsync: async () => null,
    getPermissionsAsync: async () => ({ granted: true, status: "granted" }),
    requestPermissionsAsync: async () => ({ granted: true, status: "granted" }),
    getDevicePushTokenAsync: async () => ({ type: "ios", data: "ab" }),
  })),
}));

import RootLayout from "./_layout";

const tapResponse = (kind: string, id: string, url: string) => ({
  actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
  notification: {
    date: 1,
    request: {
      identifier: `${kind}:${id}`,
      content: { data: { aps: { alert: { title: "Fixture", body: "Fixture" } }, kin: { kind, id, url } } },
      trigger: { type: "push" },
    },
  },
});

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockTapListener = null;
  const map = new Map<string, string>([[SESSION_KEY, JSON.stringify(SESSION)]]);
  mockStore = {
    map,
    getItemAsync: async (k) => map.get(k) ?? null,
    setItemAsync: async (k, v) => { map.set(k, v); },
    deleteItemAsync: async (k) => { map.delete(k); },
  };
});

describe("KIN-MOBILE-001 R7 root layout push wiring", () => {
  it("KIN-MOBILE-001 R7: wires a tap to the conversation once the store and notifications are readable", async () => {
    const screen = await render(<RootLayout />);
    await waitFor(() => expect(mockTapListener).not.toBeNull());
    await act(async () => {
      mockTapListener?.(tapResponse("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-1?focus=appr-1");
    screen.unmount();
  });

  it("KIN-MOBILE-001 R7: removes the tap listener on unmount and ignores late responses", async () => {
    const screen = await render(<RootLayout />);
    await waitFor(() => expect(mockTapListener).not.toBeNull());
    screen.unmount();
    await flush(1);
    expect(mockRemoveTapListener).toHaveBeenCalledTimes(1);

    mockTapListener?.(tapResponse("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`));
    await flush();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

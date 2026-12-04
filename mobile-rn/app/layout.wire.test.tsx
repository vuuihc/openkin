import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";
import {
  SESSION_KEY,
  type SecureBackend,
  type Session,
} from "../src/auth/tokenStore";

const ORIGIN = "https://kin.example.com";
const SESSION: Session = {
  kind: "node",
  origin: ORIGIN,
  token: "layout-token-fixture",
};

type MemoryStore = SecureBackend & { map: Map<string, string> };

type TapListener = (response: unknown) => void;

type TapSource = {
  addNotificationResponseReceivedListener: (
    listener: TapListener,
  ) => { remove(): void };
  getLastNotificationResponseAsync(): Promise<unknown>;
  getPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  requestPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  getDevicePushTokenAsync(): Promise<{ type?: string; data?: unknown }>;
};

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  setParams: jest.fn(),
};

let mockTapListener: TapListener | null = null;
const mockRemoveTapListener = jest.fn();
let mockColdResponse: unknown = null;
let mockStore: MemoryStore;
let mockNotifications: TapSource;

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  Stack: () => null,
}));

jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: { children?: unknown }) => children,
}));

jest.mock("expo-linking", () => ({
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  getInitialURL: jest.fn(async () => null),
}));

jest.mock("../src/auth/tokenStore", () => {
  const actual =
    jest.requireActual<Record<string, unknown>>("../src/auth/tokenStore");
  return { ...actual, secureStoreBackend: jest.fn(async () => mockStore) };
});

jest.mock("../src/push/expoNotifications", () => ({
  expoPushNotifications: jest.fn(async () => mockNotifications),
}));

import RootLayout from "./_layout";

function memoryStore(): MemoryStore {
  const map = new Map<string, string>();
  return {
    map,
    getItemAsync: async (key) => map.get(key) ?? null,
    setItemAsync: async (key, value) => {
      map.set(key, value);
    },
    deleteItemAsync: async (key) => {
      map.delete(key);
    },
  };
}

/** The adapter's surface, with the emitter captured for the test to fire. */
function tapSource(): TapSource {
  return {
    addNotificationResponseReceivedListener: (listener) => {
      mockTapListener = listener;
      return { remove: mockRemoveTapListener };
    },
    getLastNotificationResponseAsync: async () => mockColdResponse,
    getPermissionsAsync: async () => ({ granted: true, status: "granted" }),
    requestPermissionsAsync: async () => ({ granted: true, status: "granted" }),
    getDevicePushTokenAsync: async () => ({ type: "ios", data: "ab" }),
  };
}

/** One APNs response as expo-notifications delivers it. */
function tapResponse(kind: string, id: string, url: string): unknown {
  return {
    actionIdentifier: "expo.modules.notifications.actions.DEFAULT",
    notification: {
      date: 1,
      request: {
        identifier: `${kind}:${id}`,
        content: {
          data: {
            aps: { alert: { title: "Fixture", body: "Fixture" } },
            kin: { kind, id, url },
          },
        },
        trigger: { type: "push" },
      },
    },
  };
}

async function flush(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockTapListener = null;
  mockColdResponse = null;
  mockStore = memoryStore();
  mockStore.map.set(SESSION_KEY, JSON.stringify(SESSION));
  mockNotifications = tapSource();
});

describe("KIN-MOBILE-001 R7 root layout push wiring", () => {
  it("KIN-MOBILE-001 R7: the root layout wires a tap to the conversation once the store and notifications are readable", async () => {
    const screen = await render(<RootLayout />);
    await waitFor(() => expect(mockTapListener).not.toBeNull());

    await act(async () => {
      mockTapListener?.(
        tapResponse("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`),
      );
    });
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(mockRouter.push).toHaveBeenCalledWith("/thread/task-1?focus=appr-1");

    screen.unmount();
  });

  it("KIN-MOBILE-001 R7: the root layout removes the tap listener when it unmounts", async () => {
    const screen = await render(<RootLayout />);
    await waitFor(() => expect(mockTapListener).not.toBeNull());

    screen.unmount();
    // React 19 flushes the unmount's effect cleanup on the next tick.
    await flush(1);
    expect(mockRemoveTapListener).toHaveBeenCalledTimes(1);

    // A response that lands after teardown must navigate nothing.
    mockTapListener?.(
      tapResponse("approval", "appr-1", `${ORIGIN}/tasks/task-1?focus=appr-1`),
    );
    await flush();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

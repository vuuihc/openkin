import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { t } from "../src/i18n";
import type { PairingReason } from "../src/auth/pairing";

const ORIGIN = "https://kin.example.com";
const LINK = `${ORIGIN}?token=one-time`;

let mockPairState: unknown = null;
const mockRouter = { replace: jest.fn(), push: jest.fn() };

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));

jest.mock("../src/auth/hubSignIn", () => ({
  hubSignIn: {
    probe: jest.fn(async () => null),
    signInWithPassword: jest.fn(),
    startProvider: jest.fn(),
    completeCallback: jest.fn(),
    cancel: jest.fn(),
  },
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    pairWithLink: jest.fn(async () => mockPairState),
    clearRetired: jest.fn(),
  },
}));

import PairScreen from "./pair";

async function failWith(
  reason: PairingReason,
): Promise<Awaited<ReturnType<typeof render>>> {
  mockPairState = {
    route: "pairing",
    reason,
    origin: ORIGIN,
    tasks: [],
    display: ORIGIN,
  };
  const screen = await render(<PairScreen />);
  await fireEvent.press(screen.getByTestId("pair-segment-node"));
  await fireEvent.changeText(screen.getByTestId("pair-node-link"), LINK);
  await fireEvent.press(screen.getByTestId("pair-submit"));
  return screen;
}

beforeEach(() => {
  mockPairState = null;
  jest.clearAllMocks();
});

describe("R-rn-offline-cause connect screen", () => {
  it("R-rn-offline-cause: an offline pairing attempt names 设备离线", async () => {
    const screen = await failWith("offline");

    await waitFor(() =>
      expect(screen.getByText(t("pairing.deviceOffline"))).toBeTruthy(),
    );
    expect(screen.queryByText(t("pairing.unreachable"))).toBeNull();
  });

  it("R-rn-offline-cause: a node that does not answer names 网络不可达", async () => {
    const screen = await failWith("unreachable");

    await waitFor(() =>
      expect(screen.getByText(t("pairing.nodeUnreachable"))).toBeTruthy(),
    );
    expect(screen.queryByText(t("pairing.deviceOffline"))).toBeNull();
  });

  it("R-rn-offline-cause: an expired link still names 链接过期", async () => {
    const screen = await failWith("expired");

    await waitFor(() =>
      expect(screen.getByText(t("pairing.expired"))).toBeTruthy(),
    );
  });

  it("R-rn-offline-cause: each cause leaves exactly one action", async () => {
    for (const reason of ["offline", "unreachable", "expired"] as const) {
      const screen = await failWith(reason);
      await waitFor(() =>
        expect(screen.getAllByTestId("pair-submit")).toHaveLength(1),
      );
      expect(screen.getAllByTestId("pair-submit")).toHaveLength(1);
      expect(
        within(screen.getByTestId("pair-submit")).getByText(
          t("pairing.submit"),
        ),
      ).toBeTruthy();
      expect(screen.queryByText(t("pairing.retry"))).toBeNull();
      await screen.unmount();
    }
  });
});

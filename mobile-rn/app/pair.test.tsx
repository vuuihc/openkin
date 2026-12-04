import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { pairing, type PairingReason } from "../src/auth/pairing";
import { t } from "../src/i18n";

const HUB = "https://h.example";
const ORIGIN = "https://kin.example.com";
let mockParams: { hub?: string; reason?: string } = { hub: HUB };
let mockProbeResult: unknown = null;
let mockSignInResult: unknown = null;
let mockPairState: unknown = null;
const mockRouter = { replace: jest.fn(), push: jest.fn() };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("../src/auth/hubSignIn", () => ({
  hubSignIn: {
    probe: jest.fn(async () => mockProbeResult),
    signInWithPassword: jest.fn(async () => mockSignInResult),
    startProvider: jest.fn(),
    completeCallback: jest.fn(),
    cancel: jest.fn(),
  },
}));
jest.mock("../src/auth/pairing", () => ({
  pairing: { pairWithLink: jest.fn(async () => mockPairState), clearRetired: jest.fn() },
}));

import PairScreen from "./pair";

async function signIn(screen: Awaited<ReturnType<typeof render>>) {
  await fireEvent.press(screen.getByText(t("pairing.hubContinue")));
  await fireEvent.changeText(screen.getByLabelText(t("account.emailLabel")), "owner@example.com");
  await fireEvent.changeText(screen.getByLabelText(t("account.passwordLabel")), "not-a-real-password");
  await fireEvent.press(screen.getByText(t("pairing.hubSignIn")));
}

beforeEach(() => {
  mockParams = { hub: HUB };
  mockProbeResult = {
    ok: true,
    origin: HUB,
    status: { origin: HUB, needsBootstrap: false, claimable: false, authenticated: false, providers: [{ id: "password", label: "Password", kind: "password" }] },
  };
  mockSignInResult = null;
  mockPairState = null;
  jest.clearAllMocks();
});

describe("R-rn-hub-signin & R-rn-offline-cause pair screen", () => {
  it("R-rn-hub-signin: kin://connect?hub= pre-fills and /pair?reason=expired stays collapsed", async () => {
    const prefilled = await render(<PairScreen />);
    expect(prefilled.getByDisplayValue(HUB)).toBeTruthy();

    mockParams = { reason: "expired" };
    const expired = await render(<PairScreen />);
    expect(expired.getByText(t("pairing.expired"))).toBeTruthy();
    expect(expired.queryByText(t("pairing.hubNodeTitle"))).toBeNull();
  });

  it("R-rn-hub-signin: signed-in Hub clears retirement before /list", async () => {
    mockSignInResult = { ok: true, origin: HUB };
    const screen = await render(<PairScreen />);
    await signIn(screen);
    const clearRetired = pairing.clearRetired as jest.Mock;
    expect(clearRetired).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith("/list");
    expect(clearRetired.mock.invocationCallOrder[0]!).toBeLessThan(mockRouter.replace.mock.invocationCallOrder[0]!);
  });

  it.each([
    [{ ok: false, reason: "rejected", origin: HUB }, "pairing.hubRejected", "pairing.rejected"],
    [{ ok: false, reason: "rejected", origin: HUB, errorCode: "invalid_credentials" }, "account.errors.invalid_credentials", "pairing.hubRejected"],
  ])("R-rn-hub-signin: refused sign-in shows %s", async (result, expectedKey, absentKey) => {
    mockSignInResult = result;
    const screen = await render(<PairScreen />);
    await signIn(screen);
    expect(screen.getByText(t(expectedKey))).toBeTruthy();
    expect(screen.queryByText(t(absentKey))).toBeNull();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["offline", "pairing.deviceOffline", "pairing.unreachable"],
    ["unreachable", "pairing.nodeUnreachable", "pairing.deviceOffline"],
    ["expired", "pairing.expired", "pairing.deviceOffline"],
  ] as const satisfies ReadonlyArray<readonly [PairingReason, string, string]>)(
    "R-rn-offline-cause: node %s names %s and keeps one action",
    async (reason, expectedKey, absentKey) => {
      mockParams = {};
      mockPairState = { route: "pairing", reason, origin: ORIGIN, tasks: [], display: ORIGIN };
      const screen = await render(<PairScreen />);
      await fireEvent.press(screen.getByTestId("pair-segment-node"));
      await fireEvent.changeText(screen.getByTestId("pair-node-link"), `${ORIGIN}?token=one-time`);
      await fireEvent.press(screen.getByTestId("pair-submit"));

      await waitFor(() => expect(screen.getByText(t(expectedKey))).toBeTruthy());
      expect(screen.queryByText(t(absentKey))).toBeNull();
      expect(screen.getAllByTestId("pair-submit")).toHaveLength(1);
      expect(within(screen.getByTestId("pair-submit")).getByText(t("pairing.submit"))).toBeTruthy();
      expect(screen.queryByText(t("pairing.retry"))).toBeNull();
    },
  );
});

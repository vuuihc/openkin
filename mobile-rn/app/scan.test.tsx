import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { useEffect as mockUseEffect } from "react";
import { Pressable, Text } from "react-native";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";
import type { ScanSheetProps } from "../src/screens/ScanSheet";

const ORIGIN = "http://192.0.2.10:7777";
const TOKEN = "c3".repeat(32);
const QR = `${ORIGIN}/?pairing=1&token=${TOKEN}&desktop_id=desktop-1&desktop_name=Mac`;
const LIST: AppState = { route: "list", reason: "none", origin: ORIGIN, tasks: [], display: ORIGIN };

let mockPairResult: AppState = LIST;
let mockEmitted = "";
let mockBlur: (() => void) | undefined;
const mockStack = ["/pair", "/scan"];
const mockRouter = {
  dismissAll: jest.fn(() => mockStack.splice(1)),
  canGoBack: jest.fn(() => true),
  back: jest.fn(),
  push: jest.fn(),
  replace: jest.fn((path: string) => { mockStack[mockStack.length - 1] = path; }),
};

jest.mock("expo-router", () => ({
  useFocusEffect: (cb: () => () => void) => mockUseEffect(() => { mockBlur = cb(); return mockBlur; }, [cb]),
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));
jest.mock("../src/auth/hubSignIn", () => ({
  hubSignIn: { probe: jest.fn(), signInWithPassword: jest.fn(), startProvider: jest.fn(), completeCallback: jest.fn(), cancel: jest.fn() },
}));
jest.mock("../src/auth/pairing", () => ({
  pairing: { pairWithLink: jest.fn(async () => mockPairResult), clearRetired: jest.fn() },
}));
function mockScanSheetProbe(props: ScanSheetProps) {
  return (
    <>
      <Text testID="busy">{String(props.busy)}</Text>
      <Text testID="failure">{props.failureKey ?? "none"}</Text>
      <Pressable onPress={props.onClose} testID="close-scan"><Text>close</Text></Pressable>
      <Pressable onPress={() => props.onScanned(mockEmitted)} testID="emit-scan"><Text>emit</Text></Pressable>
    </>
  );
}

jest.mock("../src/screens/ScanSheet", () => ({ __esModule: true, default: mockScanSheetProbe }));

import PairScreen from "./pair";
import ScanRoute from "./scan";

function renderedText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const children = (node as { children?: unknown[] }).children;
  return Array.isArray(children) ? children.map(renderedText).join("\n") : "";
}

const pairWithLink = jest.mocked(pairing.pairWithLink);

beforeEach(() => {
  mockPairResult = LIST;
  mockEmitted = QR;
  mockStack.splice(0, mockStack.length, "/pair", "/scan");
  jest.clearAllMocks();
});

describe("KIN-MOBILE-001 R2 scan route & entry", () => {
  it("KIN-MOBILE-001 R2: a scan pairs through the same submit, lands on /list, and draws no secret", async () => {
    const screen = await render(<ScanRoute />);
    await fireEvent.press(screen.getByTestId("emit-scan"));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/list"));
    expect(pairWithLink).toHaveBeenCalledWith(QR);
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockStack).toEqual(["/list"]);
    expect(renderedText(screen.toJSON())).not.toContain(TOKEN);
  });

  it("KIN-MOBILE-001 R2: scan failures stay on camera with the reason, and non-pairing links are rejected locally", async () => {
    const screen = await render(<ScanRoute />);
    for (const [reason, key] of [
      ["expired", "pairing.expired"],
      ["unreachable", "pairing.nodeUnreachable"],
      ["rejected", "pairing.rejected"],
    ] as const) {
      mockPairResult = { route: "pairing", reason, origin: ORIGIN, tasks: [], display: ORIGIN };
      await fireEvent.press(screen.getByTestId("emit-scan"));
      await waitFor(() => expect(screen.getByTestId("failure").props.children).toBe(key));
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(screen.getByTestId("busy").props.children).toBe("false");
    }
    expect(pairWithLink).toHaveBeenCalledTimes(3);

    mockEmitted = "https://kin.example.com/";
    await fireEvent.press(screen.getByTestId("emit-scan"));
    await waitFor(() => expect(screen.getByTestId("failure").props.children).toBe("scan.notPairing"));
    expect(pairWithLink).toHaveBeenCalledTimes(3);
  });

  it("KIN-MOBILE-001 R2: blur drops late pairing answers and closing without history replaces /pair", async () => {
    let release!: (state: AppState) => void;
    pairWithLink.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const screen = await render(<ScanRoute />);
    await fireEvent.press(screen.getByTestId("emit-scan"));
    await act(async () => { mockBlur?.(); });
    expect(screen.queryByTestId("emit-scan")).toBeNull();
    await act(async () => { release(LIST); });
    expect(mockRouter.replace).not.toHaveBeenCalled();

    mockRouter.canGoBack.mockReturnValueOnce(false);
    const closed = await render(<ScanRoute />);
    await fireEvent.press(closed.getByTestId("close-scan"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/pair");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: the node section offers /scan beside the paste box", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    await fireEvent.press(screen.getByText(t("scan.open")));
    expect(mockRouter.push).toHaveBeenCalledWith("/scan");
    expect(screen.getByLabelText(t("pairing.hint"))).toBeTruthy();
    expect(screen.getByTestId("pair-submit")).toBeTruthy();
  });
});

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { Pressable, Text } from "react-native";
import { useEffect as mockUseEffect } from "react";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";
import type { ScanSheetProps } from "../src/screens/ScanSheet";

/**
 * KIN-MOBILE-001 R2 — the scan route's wiring.
 *
 * The camera surface is a probe here (its own states are pinned in
 * `src/screens/ScanSheet.test.tsx`), so these cases are about the one thing
 * the route decides: a scanned string goes through the paste box's submit,
 * a pair lands on the list, a refusal keeps the screen with the signed
 * sentence, and the pair screen offers the way in.
 */

const ORIGIN = "http://192.0.2.10:7777";
const TOKEN = "c3".repeat(32);
const QR = `${ORIGIN}/?pairing=1&token=${TOKEN}&desktop_id=desktop-1&desktop_name=Mac`;

const LIST: AppState = {
  route: "list",
  reason: "none",
  origin: ORIGIN,
  tasks: [],
  display: ORIGIN,
};

let mockPairResult: AppState = LIST;
/** The string the camera stand-in reports; the default is the node's QR. */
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
  useFocusEffect: (callback: () => (() => void)) => mockUseEffect(() => {
    mockBlur = callback();
    return mockBlur;
  }, [callback]),
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));

jest.mock("../src/auth/hubSignIn", () => ({
  hubSignIn: {
    probe: jest.fn(),
    signInWithPassword: jest.fn(),
    startProvider: jest.fn(),
    completeCallback: jest.fn(),
    cancel: jest.fn(),
  },
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    pairWithLink: jest.fn(async () => mockPairResult),
    clearRetired: jest.fn(),
  },
}));

/**
 * The camera surface, replaced by the two props the route drives. `failure`
 * renders the key the route handed over, so a reason mapping is asserted as
 * the route's own decision rather than through a second translation.
 */
function mockScanSheetProbe(props: ScanSheetProps) {
  return (
    <>
      <Text testID="busy">{String(props.busy)}</Text>
      <Text testID="failure">{props.failureKey ?? "none"}</Text>
      <Pressable onPress={props.onClose} testID="close-scan"><Text>close</Text></Pressable>
      <Pressable
        onPress={() => props.onScanned(mockEmitted)}
        testID="emit-scan"
      >
        <Text>emit</Text>
      </Pressable>
    </>
  );
}

jest.mock("../src/screens/ScanSheet", () => ({
  __esModule: true,
  default: (props: ScanSheetProps) => mockScanSheetProbe(props),
}));

import PairScreen from "./pair";
import ScanRoute from "./scan";

type Screen = Awaited<ReturnType<typeof render>>;

/** Every string the screen actually draws, joined for a secret scan. */
function renderedText(screen: Screen): string {
  const found: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      found.push(node);
      return;
    }
    if (!node || typeof node !== "object") return;
    const children = (node as { children?: unknown[] }).children;
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk(screen.toJSON());
  return found.join("\n");
}

const pairWithLink = jest.mocked(pairing.pairWithLink);

beforeEach(() => {
  mockPairResult = LIST;
  mockEmitted = QR;
  mockStack.splice(0, mockStack.length, "/pair", "/scan");
  jest.clearAllMocks();
});

describe("KIN-MOBILE-001 R2 scan route", () => {
  it("KIN-MOBILE-001 R2: a scan pairs through the same submit as the paste box and lands on the list", async () => {
    const screen = await render(<ScanRoute />);

    await fireEvent.press(screen.getByTestId("emit-scan"));

    // The paste box's one submit, with the camera's own string.
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/list"));
    expect(pairWithLink).toHaveBeenCalledTimes(1);
    expect(pairWithLink).toHaveBeenCalledWith(QR);
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockStack).toEqual(["/list"]);

    // A QR is a secret: nothing the screen drew contains it.
    expect(renderedText(screen)).not.toContain(TOKEN);
  });

  it("KIN-MOBILE-001 R2: a scan failure keeps the camera screen open and reads the reason", async () => {
    const screen = await render(<ScanRoute />);

    // One screen, three refusals: after each one the camera is still the
    // surface in front and the next scan can start.
    for (const reason of ["expired", "unreachable", "rejected"] as const) {
      mockPairResult = {
        route: "pairing",
        reason,
        origin: ORIGIN,
        tasks: [],
        display: ORIGIN,
      };

      await fireEvent.press(screen.getByTestId("emit-scan"));

      // The signed `pairing.*` sentence, and no navigation: the camera screen
      // is still the one in front.
      // The pair view-model maps each reason to its own phone-only key; the
      // scan screen draws that key unchanged (R-rn-offline-cause).
      const key =
        reason === "unreachable"
          ? "pairing.nodeUnreachable"
          : `pairing.${reason}`;
      await waitFor(() =>
        expect(screen.getByTestId("failure").props.children).toBe(key),
      );
      expect(mockRouter.replace).not.toHaveBeenCalled();
      expect(mockRouter.back).not.toHaveBeenCalled();
      expect(screen.getByTestId("busy").props.children).toBe("false");
      expect(screen.getByTestId("emit-scan")).toBeTruthy();
      expect(pairWithLink).toHaveBeenCalledWith(QR);
    }
    expect(pairWithLink).toHaveBeenCalledTimes(3);
  });

  it("KIN-MOBILE-001 R2: a code that is not a pairing link says so without a submit", async () => {
    mockEmitted = "https://kin.example.com/";
    const screen = await render(<ScanRoute />);

    await fireEvent.press(screen.getByTestId("emit-scan"));

    // The scan screen's own sentence, and no exchange: a foreign code never
    // reaches the node.
    await waitFor(() =>
      expect(screen.getByTestId("failure").props.children).toBe(
        "scan.notPairing",
      ),
    );
    expect(pairWithLink).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe("KIN-MOBILE-001 R2 scan lifecycle", () => {
  it("KIN-MOBILE-001 R2: leaving focus drops a late pairing answer and unmounts the camera", async () => {
    let release!: (state: AppState) => void;
    pairWithLink.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const screen = await render(<ScanRoute />);
    await fireEvent.press(screen.getByTestId("emit-scan"));
    await act(async () => { mockBlur?.(); });
    expect(screen.queryByTestId("emit-scan")).toBeNull();
    await act(async () => { release(LIST); });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: opening scan without history returns to the paste screen", async () => {
    mockRouter.canGoBack.mockReturnValueOnce(false);
    const screen = await render(<ScanRoute />);
    await fireEvent.press(screen.getByTestId("close-scan"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/pair");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});

describe("KIN-MOBILE-001 R2 pair screen scan entry", () => {
  it("KIN-MOBILE-001 R2: the node section offers the scan screen beside the paste box", async () => {
    const screen = await render(<PairScreen />);

    // The node section is the paste box's home; scanning is offered there.
    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    await fireEvent.press(screen.getByText(t("scan.open")));

    expect(mockRouter.push).toHaveBeenCalledWith("/scan");
    // The paste box is not demoted: its field and its one submit stay.
    expect(screen.getByLabelText(t("pairing.hint"))).toBeTruthy();
    expect(screen.getByTestId("pair-submit")).toBeTruthy();
  });
});

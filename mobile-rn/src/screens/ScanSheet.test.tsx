import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { StyleSheet, type ViewStyle } from "react-native";
import { t } from "../i18n";
import ScanSheet, { type ScanSheetProps } from "./ScanSheet";

type Permission = { granted: boolean; canAskAgain: boolean; status: string } | null;

let mockPermission: Permission = null;
let mockScanned = "";
let mockCameraReady = true;
const mockGetPermission = jest.fn(async () => mockPermission);
const mockRequestPermission = jest.fn(async () => ({ granted: true, canAskAgain: true, status: "granted" }));

jest.mock("expo-camera", () => {
  const React = require("react") as typeof import("react");
  const { Pressable, Text, View } = require("react-native");
  function MockCameraView(props: {
    onBarcodeScanned?: (event: { type: string; data: string }) => void;
    onCameraReady?: () => void;
  }) {
    React.useEffect(() => {
      if (mockCameraReady) props.onCameraReady?.();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <>
        <View testID="camera-view" />
        <Pressable onPress={() => props.onBarcodeScanned?.({ type: "qr", data: mockScanned })} testID="camera-emit">
          <Text>emit</Text>
        </Pressable>
      </>
    );
  }
  return { __esModule: true, CameraView: MockCameraView, useCameraPermissions: () => [mockPermission, mockRequestPermission, mockGetPermission] };
});

const UNDETERMINED = { granted: false, canAskAgain: true, status: "undetermined" };
const DENIED = { granted: false, canAskAgain: false, status: "denied" };
const GRANTED = { granted: true, canAskAgain: true, status: "granted" };

async function renderSheet(overrides: Partial<ScanSheetProps> = {}) {
  const props: ScanSheetProps = {
    busy: false,
    failureKey: null,
    onClose: jest.fn(),
    onOpenSettings: jest.fn(async () => undefined),
    onScanned: jest.fn(),
    onRetry: jest.fn(),
    t,
    ...overrides,
  };
  const screen = await render(<ScanSheet {...props} />);
  return { props, screen };
}

function buttonStyles(screen: Awaited<ReturnType<typeof render>>): ViewStyle[] {
  const found: ViewStyle[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const el = node as { props?: { accessibilityRole?: string; style?: unknown }; children?: unknown[] };
    if (el.props?.accessibilityRole === "button") found.push((StyleSheet.flatten(el.props.style as never) ?? {}) as ViewStyle);
    if (Array.isArray(el.children)) el.children.forEach(walk);
  };
  walk(screen.toJSON());
  return found;
}

beforeEach(() => {
  mockPermission = UNDETERMINED;
  mockScanned = "";
  jest.clearAllMocks();
  mockCameraReady = true;
});

describe("KIN-MOBILE-001 R2 scan sheet", () => {
  it("KIN-MOBILE-001 R2: requests camera only on tap and handles denied settings + paste fallback", async () => {
    let release!: (v: NonNullable<Permission>) => void;
    mockRequestPermission.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const { screen } = await renderSheet();
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(screen.getByText(t("scan.allow"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("scan-allow"));
    await fireEvent.press(screen.getByTestId("scan-allow"));
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    release(GRANTED);

    mockPermission = DENIED;
    const denied = await renderSheet();
    expect(denied.screen.queryByTestId("camera-view")).toBeNull();
    expect(denied.screen.getByText(t("scan.denied"))).toBeTruthy();
    expect(denied.screen.getByText(t("scan.openSettings"))).toBeTruthy();
    await fireEvent.press(denied.screen.getByTestId("scan-settings"));
    expect(denied.props.onOpenSettings).toHaveBeenCalledTimes(1);
    await fireEvent.press(denied.screen.getByTestId("scan-paste"));
    expect(denied.props.onClose).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: unavailable camera and hung permission fall back cleanly after timeout", async () => {
    jest.useFakeTimers();
    try {
      mockPermission = GRANTED;
      mockCameraReady = false;
      const noCam = await renderSheet();
      await act(async () => { jest.advanceTimersByTime(8_000); });
      expect(noCam.screen.getByText(t("scan.unavailable"))).toBeTruthy();
      expect(noCam.screen.queryByTestId("camera-view")).toBeNull();
      await fireEvent.press(noCam.screen.getByTestId("scan-paste"));
      expect(noCam.props.onClose).toHaveBeenCalledTimes(1);
      await noCam.screen.unmount();

      mockPermission = UNDETERMINED;
      mockCameraReady = true;
      mockRequestPermission.mockImplementationOnce(() => new Promise(() => {}));
      const hung = await renderSheet();
      await fireEvent.press(hung.screen.getByTestId("scan-allow"));
      await act(async () => { jest.advanceTimersByTime(15_000); });
      expect(hung.screen.getByText(t("scan.unavailable"))).toBeTruthy();
      expect(hung.screen.queryByTestId("camera-view")).toBeNull();
      expect(hung.screen.getByTestId("scan-paste")).toBeTruthy();
      await hung.screen.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it("KIN-MOBILE-001 R2: modal a11y, 44pt buttons, failure retry, and secret non-echo", async () => {
    for (const permission of [UNDETERMINED, GRANTED]) {
      mockPermission = permission;
      const { screen } = await renderSheet();
      expect(screen.getByTestId("scan-sheet").props.accessibilityViewIsModal).toBe(true);
      const found = buttonStyles(screen);
      expect(found.length).toBeGreaterThan(0);
      for (const s of found) {
        expect(s.minHeight).toBeGreaterThanOrEqual(44);
        expect(s.minWidth).toBeGreaterThanOrEqual(44);
      }
      await screen.unmount();
    }

    mockPermission = GRANTED;
    const failed = await renderSheet({ failureKey: "pairing.expired" });
    await fireEvent.press(failed.screen.getByTestId("camera-emit"));
    expect(failed.props.onScanned).not.toHaveBeenCalled();
    expect(failed.screen.getByText(t("pairing.expired"))).toBeTruthy();
    await fireEvent.press(failed.screen.getByTestId("scan-retry"));
    expect(failed.props.onRetry).toHaveBeenCalledTimes(1);

    mockScanned = `http://192.0.2.10:7777/?pairing=1&token=${"b2".repeat(32)}`;
    const scanned = await renderSheet();
    await fireEvent.press(scanned.screen.getByTestId("camera-emit"));
    expect(scanned.props.onScanned).toHaveBeenCalledWith(mockScanned);
    expect(scanned.screen.queryByText(mockScanned)).toBeNull();
  });
});

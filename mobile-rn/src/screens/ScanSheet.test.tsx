import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { StyleSheet, type ViewStyle } from "react-native";
import { t } from "../i18n";
import ScanSheet, { type ScanSheetProps } from "./ScanSheet";

/**
 * KIN-MOBILE-001 R2 — the scan screen's camera surface.
 *
 * `expo-camera` is replaced by a movable stand-in: the suite sets the
 * permission the hook reports and whether the preview can mount, then drives
 * the same props the real native view would (a barcode result, a mount
 * error). That keeps the four honest states real renders rather than a second
 * guess about the platform.
 */

type MockPermission = {
  granted: boolean;
  canAskAgain: boolean;
  status: string;
} | null;

let mockPermission: MockPermission = null;
let mockMountError: string | null = null;
let mockScanned = "";
let mockCameraReady = true;
const mockGetPermission = jest.fn(async () => mockPermission);

const mockRequestPermission = jest.fn(async () => ({
  granted: true,
  canAskAgain: true,
  status: "granted",
}));

jest.mock("expo-camera", () => {
  const React = require("react") as typeof import("react");
  const { Pressable, Text, View } = require("react-native");

  function MockCameraView(props: {
    onBarcodeScanned?: (event: { type: string; data: string }) => void;
    onMountError?: (event: { message: string }) => void;
    onCameraReady?: () => void;
  }) {
    React.useEffect(() => {
      if (mockCameraReady) props.onCameraReady?.();
      if (mockMountError !== null) props.onMountError?.({ message: mockMountError });
      // The preview mounts once; the platform reports a dead camera from there.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <>
        <View testID="camera-view" />
        <Pressable
          onPress={() =>
            props.onBarcodeScanned?.({ type: "qr", data: mockScanned })
          }
          testID="camera-emit"
        >
          <Text>emit</Text>
        </Pressable>
      </>
    );
  }

  return {
    __esModule: true,
    CameraView: MockCameraView,
    useCameraPermissions: () => [mockPermission, mockRequestPermission, mockGetPermission],
  };
});

const UNDETERMINED = {
  granted: false,
  canAskAgain: true,
  status: "undetermined",
};
const DENIED = { granted: false, canAskAgain: false, status: "denied" };
const GRANTED = { granted: true, canAskAgain: true, status: "granted" };

function view(overrides: Partial<ScanSheetProps> = {}) {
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
  return props;
}

async function renderSheet(overrides: Partial<ScanSheetProps> = {}) {
  const props = view(overrides);
  const screen = await render(<ScanSheet {...props} />);
  return { props, screen };
}

/** Every announced button's flattened style, wherever it sits on the screen. */
function buttons(screen: Awaited<ReturnType<typeof render>>): ViewStyle[] {
  const found: ViewStyle[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const element = node as {
      props?: { accessibilityRole?: string; style?: unknown };
      children?: unknown[];
    };
    if (element.props?.accessibilityRole === "button") {
      found.push(
        (StyleSheet.flatten(element.props.style as never) ?? {}) as ViewStyle,
      );
    }
    const children = Array.isArray(element.children) ? element.children : [];
    for (const child of children) walk(child);
  };
  walk(screen.toJSON());
  return found;
}

beforeEach(() => {
  mockPermission = UNDETERMINED;
  mockMountError = null;
  mockScanned = "";
  jest.clearAllMocks();
  mockCameraReady = true;
});

describe("KIN-MOBILE-001 R2 scan sheet", () => {
  it("KIN-MOBILE-001 R2: the camera is requested only from the person's tap", async () => {
    mockPermission = UNDETERMINED;
    // The system prompt stays open until the person answers it; while it is,
    // a second tap must not ask again.
    let release!: (value: {
      granted: boolean;
      canAskAgain: boolean;
      status: string;
    }) => void;
    mockRequestPermission.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { screen } = await renderSheet();

    // Opening the screen reads the status; it does not open the system prompt.
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(screen.getByText(t("scan.allow"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("scan-allow"));
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByTestId("scan-allow"));
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);

    release({ granted: true, canAskAgain: true, status: "granted" });
  });

  it("KIN-MOBILE-001 R2: a denied camera says so, offers 打开系统设置 and keeps the paste fallback", async () => {
    mockPermission = DENIED;
    const { props, screen } = await renderSheet();

    // No preview behind a refusal: the sentence is the state.
    expect(screen.queryByTestId("camera-view")).toBeNull();
    expect(screen.getByText(t("scan.denied"))).toBeTruthy();
    expect(screen.getByText(t("scan.openSettings"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("scan-settings"));
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);

    // The paste box stays the fallback: this closes back to the pair screen.
    await fireEvent.press(screen.getByTestId("scan-paste"));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: a device with no camera says so instead of drawing a black frame", async () => {
    mockPermission = GRANTED;
    mockCameraReady = false;
    jest.useFakeTimers();
    try {
      const { screen, props } = await renderSheet();
      await act(async () => { jest.advanceTimersByTime(8_000); });
      expect(screen.getByText(t("scan.unavailable"))).toBeTruthy();
      expect(screen.queryByTestId("camera-view")).toBeNull();
      await fireEvent.press(screen.getByTestId("scan-paste"));
      expect(props.onClose).toHaveBeenCalledTimes(1);
      await screen.unmount();
    } finally { jest.useRealTimers(); }
  });

  it("KIN-MOBILE-001 R2: the scan screen is modal to assistive tech and every action is 44pt", async () => {
    for (const permission of [UNDETERMINED, GRANTED]) {
      mockPermission = permission;
      mockMountError = null;
      const { screen } = await renderSheet();

      expect(screen.getByTestId("scan-sheet").props.accessibilityViewIsModal).toBe(
        true,
      );

      const found = buttons(screen);
      expect(found.length).toBeGreaterThan(0);
      for (const style of found) {
        expect(style.minHeight).toBeGreaterThanOrEqual(44);
        expect(style.minWidth).toBeGreaterThanOrEqual(44);
      }

      await screen.unmount();
    }
  });

  it("KIN-MOBILE-001 R2: a permission failure is bounded and keeps the paste fallback", async () => {
    mockRequestPermission.mockImplementationOnce(() => new Promise(() => {}));
    jest.useFakeTimers();
    try {
      const { screen } = await renderSheet();
      await fireEvent.press(screen.getByTestId("scan-allow"));
      await act(async () => { jest.advanceTimersByTime(15_000); });
      expect(screen.getByText(t("scan.unavailable"))).toBeTruthy();
      expect(screen.queryByTestId("camera-view")).toBeNull();
      expect(screen.getByTestId("scan-paste")).toBeTruthy();
      await screen.unmount();
    } finally { jest.useRealTimers(); }
  });

  it("KIN-MOBILE-001 R2: a failed scan pauses the reader until the person retries", async () => {
    mockPermission = GRANTED;
    const { props, screen } = await renderSheet({ failureKey: "pairing.expired" });
    await fireEvent.press(screen.getByTestId("camera-emit"));
    expect(props.onScanned).not.toHaveBeenCalled();
    expect(screen.getByText(t("pairing.expired"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("scan-retry"));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R2: a scanned code is handed to the route and never drawn back", async () => {
    mockPermission = GRANTED;
    mockScanned = `http://192.0.2.10:7777/?pairing=1&token=${"b2".repeat(32)}`;
    const { props, screen } = await renderSheet();

    await fireEvent.press(screen.getByTestId("camera-emit"));
    expect(props.onScanned).toHaveBeenCalledWith(mockScanned);

    // A QR is a secret: the surface never echoes what it read.
    expect(screen.queryByText(mockScanned)).toBeNull();
  });
});

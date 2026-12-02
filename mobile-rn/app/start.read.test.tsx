import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { t } from "../src/i18n";
import { rememberStartHandoff } from "../src/start/startModel";
import { sheetDevices } from "../src/start/testSupport";

/**
 * KIN-START-003 §4 — the draft's read states are the list's. The route used to
 * mount `StartScreen` without the read seams, so the loading, failed and
 * offline branches existed only under test injection; these cases pin that the
 * real route maps the handoff and wires both 重试 to the list's own refresh.
 */

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  push: jest.fn(),
  replace: jest.fn(),
};

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
}));

import StartRoute from "./start";

describe("KIN-START-003 the start route's read state", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    rememberStartHandoff(sheetDevices(), "ready", jest.fn());
  });

  it("KIN-START-003 §4: a handoff with no answer yet reads loading, so the target sheet shows its skeleton", async () => {
    rememberStartHandoff(sheetDevices(), "loading", jest.fn());
    const screen = await render(<StartRoute />);
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByTestId("start-device-skeleton")).toBeTruthy();
  });

  it("KIN-START-003 §4: the draft follows the list's read while the target sheet is open", async () => {
    rememberStartHandoff(sheetDevices(), "loading", jest.fn());
    const screen = await render(<StartRoute />);
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByTestId("start-device-skeleton")).toBeTruthy();

    // The list's read answers while the sheet is up: the draft must take the
    // fresh state, not the snapshot it rendered with. This case isolates the
    // subscription; the list's own write is pinned in list.startHandoff.
    await act(async () => {
      rememberStartHandoff(sheetDevices(), "ready", jest.fn());
    });

    expect(screen.queryByTestId("start-device-skeleton")).toBeNull();
    expect(
      screen.getByTestId("start-target-apply").props.accessibilityState?.disabled,
    ).toBe(false);
  });

  it("KIN-START-003 §4: an offline list read reaches both sheets as 可能已过期", async () => {
    rememberStartHandoff(sheetDevices(), "offline", jest.fn());
    const screen = await render(<StartRoute />);
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.devicesStale"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(screen.getByText(t("start.stale"))).toBeTruthy();
  });

  it("KIN-START-003 §4: a failed list read shows both retries and each asks the list to refresh", async () => {
    const refresh = jest.fn();
    rememberStartHandoff(sheetDevices(), "failed", refresh);
    const screen = await render(<StartRoute />);
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.deviceReadFailed"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-devices-retry"));
    expect(refresh).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(screen.getByText(t("start.refreshFailed"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-run-retry"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

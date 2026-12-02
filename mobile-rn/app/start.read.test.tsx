import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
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

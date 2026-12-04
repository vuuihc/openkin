import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { t } from "../src/i18n";
import { rememberStartHandoff } from "../src/start/startModel";
import { sheetDevices } from "../src/start/testSupport";

const mockRouter = { back: jest.fn(), canGoBack: jest.fn(() => true), push: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useRouter: () => mockRouter }));

import StartRoute from "./start";

describe("KIN-START-003 the start route's read state", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    rememberStartHandoff(sheetDevices(), "ready", jest.fn());
  });

  it("KIN-START-003 §4: loading shows the target skeleton and follows updates to ready", async () => {
    rememberStartHandoff(sheetDevices(), "loading", jest.fn());
    const screen = await render(<StartRoute />);
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByTestId("start-device-skeleton")).toBeTruthy();

    await act(async () => { rememberStartHandoff(sheetDevices(), "ready", jest.fn()); });
    expect(screen.queryByTestId("start-device-skeleton")).toBeNull();
    expect(screen.getByTestId("start-target-apply").props.accessibilityState?.disabled).toBe(false);
  });

  it("KIN-START-003 §4: offline marks both sheets stale, and failed wires both retries", async () => {
    rememberStartHandoff(sheetDevices(), "offline", jest.fn());
    const offline = await render(<StartRoute />);
    await fireEvent.press(offline.getByTestId("start-target"));
    expect(offline.getByText(t("start.devicesStale"))).toBeTruthy();
    await fireEvent.press(offline.getByTestId("start-sheet-close"));
    await fireEvent.press(offline.getByTestId("start-run-settings"));
    expect(offline.getByText(t("start.stale"))).toBeTruthy();
    await offline.unmount();

    const refresh = jest.fn();
    rememberStartHandoff(sheetDevices(), "failed", refresh);
    const failed = await render(<StartRoute />);
    await fireEvent.press(failed.getByTestId("start-target"));
    expect(failed.getByText(t("start.deviceReadFailed"))).toBeTruthy();
    await fireEvent.press(failed.getByTestId("start-devices-retry"));
    await fireEvent.press(failed.getByTestId("start-sheet-close"));
    await fireEvent.press(failed.getByTestId("start-run-settings"));
    expect(failed.getByText(t("start.refreshFailed"))).toBeTruthy();
    await fireEvent.press(failed.getByTestId("start-run-retry"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

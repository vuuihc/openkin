import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import { focusNode } from "../a11y/focus";
import { t } from "../i18n";
import { createStartDraftMemory } from "../start/startModel";
import { sheetDevices, storedSession } from "../start/testSupport";
import StartScreen from "./StartScreen";

/** KIN-START-003 §2/§3 — the draft's target sheet picks a device and project. */

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
const focusMock = jest.mocked(focusNode);

async function renderDraft(overrides: Record<string, unknown> = {}) {
  const draft = createStartDraftMemory();
  const screen = await render(
    <StartScreen
      devices={sheetDevices()}
      draft={draft}
      onClose={jest.fn()}
      onCreated={jest.fn()}
      readSessionImpl={storedSession}
      {...overrides}
    />,
  );
  return { screen, draft };
}

function focusedTestID(): string | undefined {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  const ref = call?.[0] as
    | { current?: { props?: { testID?: string } } }
    | undefined;
  return ref?.current?.props?.testID;
}

function childTestIDs(screen: { getByTestId: (id: string) => { children: unknown[] } }, id: string): string[] {
  return screen
    .getByTestId(id)
    .children.map((child) =>
      typeof child === "string"
        ? child
        : (child as { props?: { testID?: string } }).props?.testID,
    )
    .filter((item): item is string => typeof item === "string");
}

describe("KIN-START-003 the target sheet", () => {
  beforeEach(() => {
    focusMock.mockClear();
  });

  it("KIN-START-003 step 2: the target row opens the 目标 sheet with online devices first and the current target marked 当前", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.targetSheet"))).toBeTruthy();
    expect(screen.getByTestId("start-target-title")).toBeTruthy();
    const order = childTestIDs(screen, "start-device-list");
    expect(order).toEqual([
      "start-device:dev-a",
      "start-device:dev-b",
      "start-device:dev-d",
      "start-device:dev-e",
      "start-device:dev-c",
    ]);
    const currentDevice = screen.getByTestId("start-device:dev-a");
    expect(within(currentDevice).getByText(t("start.current"))).toBeTruthy();
    const currentProject = screen.getByTestId("start-project:/work/alpha");
    expect(within(currentProject).getByText(t("start.current"))).toBeTruthy();
  });

  it("KIN-START-003 step 2: an offline device is disabled and reads 离线，不可选 while staying focusable", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    const offline = screen.getByTestId("start-device:dev-c");
    expect(offline.props.accessibilityState?.disabled).toBe(true);
    expect(String(offline.props.accessibilityLabel)).toContain(
      t("start.offlineUnavailable"),
    );
    expect(offline.props.accessible).not.toBe(false);
    expect(within(offline).getAllByText(t("start.offline")).length).toBeGreaterThan(0);
    await fireEvent.press(offline);
    // Still looking at the applied device's projects: the tap selected nothing.
    expect(screen.getByTestId("start-project:/work/alpha")).toBeTruthy();
    expect(screen.queryByTestId("start-project:/work/gamma")).toBeNull();
  });

  it("KIN-START-003 step 3: tapping a project only selects it and 用这个目标 applies the new target", async () => {
    const { screen } = await renderDraft();
    const before = screen.getByTestId("start-target").props.accessibilityLabel;
    await fireEvent.press(screen.getByTestId("start-target"));
    await fireEvent.press(screen.getByTestId("start-device:dev-b"));
    await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
    // Selecting a project is not applying it: the draft still points at Alpha.
    expect(screen.getByTestId("start-target").props.accessibilityLabel).toBe(before);
    await fireEvent.press(screen.getByTestId("start-target-apply"));
    expect(screen.queryByTestId("start-target-apply")).toBeNull();
    const after = String(screen.getByTestId("start-target").props.accessibilityLabel);
    expect(after).toContain("Studio");
    expect(after).toContain("Beta");
    expect(focusedTestID()).toBe("start-target");
    expect(screen.getByTestId("start-announce").props.children).toBe(
      t("start.targetUpdated"),
    );
  });

  it("KIN-START-003 step 3: applying a target recomputes the run settings from the new devices defaults", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    await fireEvent.press(screen.getByTestId("start-device:dev-b"));
    await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
    await fireEvent.press(screen.getByTestId("start-target-apply"));
    const footer = String(
      screen.getByTestId("start-run-settings").props.accessibilityLabel,
    );
    expect(footer).toContain("Codex");
    expect(footer).toContain("gpt-6.1-sol");
    expect(footer).toContain(t("permission.yolo"));
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(screen.getByText(t("start.defaultsApplied"))).toBeTruthy();
    expect(
      within(screen.getByTestId("start-row-agent")).getByText("Codex"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("start-row-model")).getByText("gpt-6.1-sol"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("start-row-permission")).getByText(
        t("permission.yolo"),
      ),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 2: closing the sheet by ×, scrim or drag changes nothing and reopening shows the applied target", async () => {
    const { screen } = await renderDraft();
    const applied = screen.getByTestId("start-target").props.accessibilityLabel;
    const closeWays = ["close", "scrim", "drag"] as const;
    for (const way of closeWays) {
      await fireEvent.press(screen.getByTestId("start-target"));
      await fireEvent.press(screen.getByTestId("start-device:dev-b"));
      await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
      if (way === "close") {
        await fireEvent.press(screen.getByTestId("start-sheet-close"));
      } else if (way === "scrim") {
        await fireEvent.press(
          screen.getByTestId("start-sheet-scrim", { includeHiddenElements: true }),
        );
      } else {
        const handle = screen.getByTestId("start-sheet-handle", {
          includeHiddenElements: true,
        });
        await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: 100 } });
        await fireEvent(handle, "responderMove", { nativeEvent: { pageY: 300 } });
        await fireEvent(handle, "responderRelease", { nativeEvent: { pageY: 300 } });
      }
      expect(screen.queryByTestId("start-target-apply")).toBeNull();
      expect(screen.getByTestId("start-target").props.accessibilityLabel).toBe(applied);
      // Reopening starts from the applied target: Alpha is 当前 again and the
      // un-applied Studio selection is gone.
      await fireEvent.press(screen.getByTestId("start-target"));
      expect(
        within(screen.getByTestId("start-device:dev-a")).getByText(t("start.current")),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId("start-project:/work/alpha")).getByText(
          t("start.current"),
        ),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId("start-device:dev-b")).queryByText(t("start.current")),
      ).toBeNull();
      await fireEvent.press(screen.getByTestId("start-sheet-close"));
    }
  });

  it("KIN-START-003 step 2: a device read failure keeps the applied target, shows 设备列表没读到 and offers 重试", async () => {
    const retry = jest.fn();
    const { screen } = await renderDraft({
      deviceRead: "failed",
      onRetryDevices: retry,
    });
    const applied = screen.getByTestId("start-target").props.accessibilityLabel;
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.deviceReadFailed"))).toBeTruthy();
    expect(screen.getByTestId("start-target").props.accessibilityLabel).toBe(applied);
    await fireEvent.press(screen.getByTestId("start-devices-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("KIN-START-003 step 2: a failed read with no cached devices does not claim 还没有已配对的设备", async () => {
    const retry = jest.fn();
    const { screen } = await renderDraft({
      devices: [],
      deviceRead: "failed",
      onRetryDevices: retry,
    });
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.deviceReadFailed"))).toBeTruthy();
    expect(screen.getByTestId("start-devices-retry")).toBeTruthy();
    expect(screen.queryByText(t("start.noDevicesPaired"))).toBeNull();
  });

  it("KIN-START-003 step 2: a device read in flight does not claim 还没有已配对的设备", async () => {
    const { screen } = await renderDraft({ devices: [], deviceRead: "loading" });
    await fireEvent.press(screen.getByTestId("start-target"));
    const sheet = within(screen.getByTestId("start-target-sheet"));
    expect(sheet.getByTestId("start-device-skeleton")).toBeTruthy();
    expect(sheet.getByText(t("start.loadingDevices"))).toBeTruthy();
    expect(screen.queryByText(t("start.noDevicesPaired"))).toBeNull();
  });

  it("KIN-START-003 step 2: a settled empty read still says 还没有已配对的设备", async () => {
    const { screen } = await renderDraft({ devices: [], deviceRead: "ready" });
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.noDevicesPaired"))).toBeTruthy();
  });

  it("KIN-START-003 step 2: a stale offline read does not claim 还没有已配对的设备", async () => {
    const { screen } = await renderDraft({ devices: [], deviceRead: "offline" });
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(screen.getByText(t("start.devicesStale"))).toBeTruthy();
    expect(screen.queryByText(t("start.noDevicesPaired"))).toBeNull();
  });

  it("KIN-START-003 step 3: a device with no projects says 这台设备还没有项目 and disables the primary", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    await fireEvent.press(screen.getByTestId("start-device:dev-d"));
    expect(screen.getByText(t("start.noProjects"))).toBeTruthy();
    expect(
      screen.getByTestId("start-target-apply").props.accessibilityState?.disabled,
    ).toBe(true);
    await fireEvent.press(screen.getByTestId("start-device:dev-a"));
    expect(
      screen.getByTestId("start-target-apply").props.accessibilityState?.disabled,
    ).toBe(false);
  });

  it("KIN-START-003 step 3: re-entering from the same device heading keeps the project the draft already applied", async () => {
    // The draft memory is what an apply left behind; the list's device
    // heading names the device only, so its first project must not win.
    const draft = createStartDraftMemory({
      deviceId: "dev-a",
      projectKey: "/work/reports",
      prompt: "",
      agentId: "",
      model: "",
      permissionMode: "",
    });
    const { screen } = await renderDraft({ deviceId: "dev-a", draft });
    const label = String(
      screen.getByTestId("start-target").props.accessibilityLabel,
    );
    expect(label).toContain("Reports");
    expect(label).not.toContain("Alpha");
  });

  it("KIN-START-003 step 2: opening the sheet focuses its title and closing returns focus to the target row", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(focusedTestID()).toBe("start-target-title");
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    expect(focusedTestID()).toBe("start-target");
  });
});

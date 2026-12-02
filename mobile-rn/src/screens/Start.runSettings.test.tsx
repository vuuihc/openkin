import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { t } from "../i18n";
import { createStartDraftMemory } from "../start/startModel";
import { sheetDevices, storedSession } from "../start/testSupport";
import StartScreen from "./StartScreen";

/** KIN-START-003 §4/§5/§6 — the run-settings sheet edits one row at a time. */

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

async function openRunSheet(screen: Awaited<ReturnType<typeof renderDraft>>["screen"]) {
  await fireEvent.press(screen.getByTestId("start-run-settings"));
}

/** The card's current downward travel, read off its rendered transform. */
function cardTranslateY(
  screen: Awaited<ReturnType<typeof renderDraft>>["screen"],
): number {
  const card = screen.getByTestId("start-sheet-card");
  const style = StyleSheet.flatten(card.props.style) as {
    transform?: { translateY: number }[];
  };
  return style.transform?.[0]?.translateY ?? Number.NaN;
}

function rowValue(
  screen: Awaited<ReturnType<typeof renderDraft>>["screen"],
  id: string,
  value: string,
) {
  return within(screen.getByTestId(id)).getByText(value);
}

describe("KIN-START-003 the run-settings sheet", () => {
  it("KIN-START-003 step 4: the run-settings sheet shows the current agent model and permission on three rows", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    expect(rowValue(screen, "start-row-agent", t("start.agent"))).toBeTruthy();
    expect(rowValue(screen, "start-row-agent", "Claude Code")).toBeTruthy();
    expect(rowValue(screen, "start-row-model", t("start.model"))).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.default")),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 4: tapping the model row opens only the model options as a second layer and picking one updates only that row", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    await fireEvent.press(screen.getByTestId("start-row-model"));
    expect(screen.getByTestId("start-run-layer")).toBeTruthy();
    expect(screen.getByTestId("start-option:sonnet")).toBeTruthy();
    expect(screen.queryByTestId("start-option:claude")).toBeNull();
    expect(screen.queryByTestId("start-option:accept_edits")).toBeNull();
    await fireEvent.press(screen.getByTestId("start-option:sonnet"));
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    expect(rowValue(screen, "start-row-model", "sonnet")).toBeTruthy();
    expect(rowValue(screen, "start-row-agent", "Claude Code")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.default")),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 4: the sheet card keeps the same height while a second layer is open", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    const bodyHeight = () =>
      StyleSheet.flatten(screen.getByTestId("start-run-sheet-body").props.style)
        .height;
    const closed = bodyHeight();
    expect(typeof closed).toBe("number");
    expect(closed as number).toBeGreaterThan(0);
    await fireEvent.press(screen.getByTestId("start-row-model"));
    expect(bodyHeight()).toBe(closed);
    expect(
      StyleSheet.flatten(screen.getByTestId("start-run-layer").props.style)
        .position,
    ).toBe("absolute");
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it("KIN-START-003 §4: × closes only the open second layer first and a second × closes the sheet", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    await fireEvent.press(screen.getByTestId("start-row-model"));
    expect(screen.getByTestId("start-run-layer")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    // The sheet is still up with all three rows behind the dismissed layer.
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    expect(screen.queryByTestId("start-run-done")).toBeNull();
  });

  it("KIN-START-003 §5: drag and Android back close only the open second layer first", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    await fireEvent.press(screen.getByTestId("start-row-permission"));
    const handle = screen.getByTestId("start-sheet-handle", {
      includeHiddenElements: true,
    });
    await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: 100 } });
    await fireEvent(handle, "responderMove", { nativeEvent: { pageY: 300 } });
    await fireEvent(handle, "responderRelease", { nativeEvent: { pageY: 300 } });
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    expect(screen.getByTestId("start-row-agent")).toBeTruthy();
    // The layer closed instead of the sheet, so the card is still on screen:
    // it must have sprung back from where the finger let go, not stay there.
    // A spring rests inside its own displacement threshold, so the position
    // is zero to a hundredth of a point rather than exactly zero.
    await waitFor(() => expect(cardTranslateY(screen)).toBeCloseTo(0, 2));
    // The Modal's back handler reaches the same layer-first gate.
    await fireEvent.press(screen.getByTestId("start-row-agent"));
    const sheet = screen.getByTestId("start-sheet", {
      includeHiddenElements: true,
    });
    await fireEvent(sheet, "requestClose");
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    expect(screen.getByTestId("start-row-model")).toBeTruthy();
    await fireEvent(sheet, "requestClose");
    expect(screen.queryByTestId("start-run-done")).toBeNull();
  });

  it("KIN-START-003 step 5: changing the agent re-reads its models and falls back to the default when the old model is gone", async () => {
    const { screen } = await renderDraft();
    await openRunSheet(screen);
    await fireEvent.press(screen.getByTestId("start-row-agent"));
    await fireEvent.press(screen.getByTestId("start-option:codex"));
    expect(rowValue(screen, "start-row-model", "gpt-6.1-sol")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.yolo")),
    ).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-row-agent"));
    await fireEvent.press(screen.getByTestId("start-option:claude"));
    // opus is Claude's default, not a silent restore of the codex model.
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.default")),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 4: no available agent disables all three rows with a reason and 完成 still closes", async () => {
    const empty = sheetDevices().filter((device) => device.id === "dev-e");
    const { screen } = await renderDraft({ devices: empty });
    await openRunSheet(screen);
    expect(
      screen.getByTestId("start-run-disabled-reason").props.children,
    ).toBe(t("start.noAgents"));
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) {
      const row = screen.getByTestId(id);
      expect(row.props.accessibilityState?.disabled).toBe(true);
      expect(row.props.accessible).not.toBe(false);
    }
    await fireEvent.press(screen.getByTestId("start-row-model"));
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    await fireEvent.press(screen.getByTestId("start-run-done"));
    expect(screen.queryByTestId("start-run-done")).toBeNull();
  });

  it("KIN-START-003 step 4: a failed refresh keeps the previous values and shows 刚刚更新失败 · 重试", async () => {
    const retry = jest.fn();
    const { screen } = await renderDraft({
      runRead: "failed",
      onRetryRunSettings: retry,
    });
    await openRunSheet(screen);
    expect(screen.getByText(t("start.refreshFailed"))).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(rowValue(screen, "start-row-agent", "Claude Code")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-run-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("KIN-START-003 step 4: offline keeps the chosen values and says 可能已过期", async () => {
    const { screen } = await renderDraft({ runRead: "offline" });
    await openRunSheet(screen);
    expect(screen.getByText(t("start.stale"))).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.default")),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 5: after a target change the three values are recomputed from the new devices defaults", async () => {
    const { screen } = await renderDraft();
    await fireEvent.press(screen.getByTestId("start-target"));
    await fireEvent.press(screen.getByTestId("start-device:dev-b"));
    await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
    await fireEvent.press(screen.getByTestId("start-target-apply"));
    await openRunSheet(screen);
    expect(rowValue(screen, "start-row-agent", "Codex")).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "gpt-6.1-sol")).toBeTruthy();
    expect(
      rowValue(screen, "start-row-permission", t("permission.yolo")),
    ).toBeTruthy();
  });

  it("KIN-START-003 step 6: closing keeps this sessions values and a fresh session returns to the defaults", async () => {
    const { screen, draft } = await renderDraft();
    await openRunSheet(screen);
    await fireEvent.press(screen.getByTestId("start-row-model"));
    await fireEvent.press(screen.getByTestId("start-option:sonnet"));
    await fireEvent.press(screen.getByTestId("start-run-done"));
    expect(draft.read()?.model).toBe("sonnet");
    await openRunSheet(screen);
    expect(rowValue(screen, "start-row-model", "sonnet")).toBeTruthy();
  });

  it("KIN-START-003 step 6: a fresh session returns to the defaults without a stored key", async () => {
    // A new app session gets a fresh memory, so the device's default is back.
    const fresh = await renderDraft();
    await openRunSheet(fresh.screen);
    expect(rowValue(fresh.screen, "start-row-model", "opus")).toBeTruthy();
  });
});

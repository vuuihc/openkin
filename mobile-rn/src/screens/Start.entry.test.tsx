import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { focusNode } from "../a11y/focus";
import { t } from "../i18n";
import type { DeviceGroup, ListViewState } from "../list/listModel";
import { devices, storedSession } from "../start/testSupport";
import ConversationList, { ROW_MIN_HEIGHT } from "./ConversationList";
import StartScreen from "./StartScreen";

/**
 * KIN-START-002 §1/§4 — the list's two 新建 entries and the draft's one
 * run-settings entry. `onStart` is the route seam; `focusNode` is mocked so
 * the suite proves which control a return asks for, not that iOS lands there.
 */

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
const focusMock = jest.mocked(focusNode);

function groups(): DeviceGroup[] {
  const project = (key: string, label: string) => ({
    key,
    label,
    open: true,
    lastActivityAt: 1000,
    rows: [],
  });
  return [
    { id: "dev-a", label: "Laptop", isSelf: true, online: true, count: 2,
      projects: [project("/work/alpha", "Alpha")] },
    { id: "dev-b", label: "Studio", isSelf: false, online: true, count: 0,
      projects: [project("/work/beta", "Beta")] },
    { id: "dev-c", label: "Old tower", isSelf: false, online: false, count: 0,
      projects: [] },
  ];
}

const READY: ListViewState = { status: "ready", groups: groups(), error: null, tasks: [] };

function renderList(onStart: (deviceId?: string) => void, epoch = 0) {
  return (
    <ConversationList
      onOpen={() => {}}
      onQueryChange={() => {}}
      onRefresh={() => {}}
      onStart={onStart}
      query=""
      returnFocusEpoch={epoch}
      state={READY}
      t={t}
    />
  );
}

function focusedNodeProps(): Record<string, unknown> | undefined {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  const ref = call?.[0] as { current?: { props?: Record<string, unknown> } } | undefined;
  return ref?.current?.props;
}

describe("KIN-START-002 the list's 新建 entries and the draft's one footer entry", () => {
  beforeEach(() => {
    focusMock.mockClear();
  });

  it("KIN-START-002 §1: the header entry is a 44×44 secondary control after the search field", async () => {
    const screen = await render(renderList(jest.fn()));
    const entry = screen.getByTestId("list-start");
    expect(entry.props.accessibilityLabel).toBe(t("start.entry"));
    const style = StyleSheet.flatten(entry.props.style);
    expect(style.minWidth).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    expect(style.minHeight).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    // Secondary: it never takes the screen's one solid primary paint.
    expect(style.backgroundColor).not.toBe("#2563eb");
    const order = screen
      .getByTestId("list-nav")
      .children.map((child: { props?: { testID?: string } } | string) =>
        typeof child === "string" ? child : child.props?.testID,
      )
      .filter(Boolean);
    expect(order.indexOf("list-search-field")).toBeLessThan(order.indexOf("list-start"));
  });

  it("KIN-START-002 §1: a device heading's 新建 preselects that device", async () => {
    const onStart = jest.fn();
    const screen = await render(renderList(onStart));
    await fireEvent.press(screen.getByTestId("device-start:dev-b"));
    expect(onStart).toHaveBeenCalledWith("dev-b");
    await fireEvent.press(screen.getByTestId("list-start"));
    // No device rides along: the draft chooses D4's default target.
    expect(jest.mocked(onStart).mock.calls[1]).toEqual([]);
  });

  it("KIN-START-002 §1: an offline device's entry is disabled and names its reason", async () => {
    const onStart = jest.fn();
    const screen = await render(renderList(onStart));
    const offline = screen.getByTestId("device-start:dev-c");
    expect(offline.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(offline);
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.getByText(t("start.offline"))).toBeTruthy();
  });

  it("KIN-START-002 §1: the empty list keeps its two lines and adds the third", async () => {
    const screen = await render(
      <ConversationList
        onOpen={() => {}}
        onQueryChange={() => {}}
        onRefresh={() => {}}
        onStart={jest.fn()}
        query=""
        state={{ status: "empty", groups: [], error: null }}
        t={t}
      />,
    );
    expect(screen.getByText(t("sessions.empty"))).toBeTruthy();
    expect(screen.getByText(t("sessions.deviceEmpty"))).toBeTruthy();
    expect(screen.getByText(t("start.emptyHint"))).toBeTruthy();
  });

  it("KIN-START-002 §1: Back returns reader focus to the control that opened the draft", async () => {
    const screen = await render(renderList(jest.fn()));
    await fireEvent.press(screen.getByTestId("list-start"));
    await screen.rerender(renderList(jest.fn(), 1));
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedNodeProps()?.testID).toBe("list-start");
  });

  it("KIN-START-002 §4: the draft's footer is one run-settings entry, not three controls", async () => {
    const screen = await render(
      <StartScreen
        devices={devices()}
        onClose={jest.fn()}
        onCreated={jest.fn()}
        readSessionImpl={storedSession}
      />,
    );
    expect(screen.getByTestId("start-run-settings")).toBeTruthy();
    for (const id of ["start-agent", "start-model", "start-permission"]) {
      expect(screen.queryByTestId(id)).toBeNull();
    }
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    // The one entry opens the sheet with its rows on one screen.
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });
});

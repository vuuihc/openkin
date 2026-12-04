import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { KeyboardAvoidingView, Platform, StyleSheet } from "react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { focusNode } from "../a11y/focus";
import { listTasksPath } from "../api/transport";
import { t } from "../i18n";
import { buildListGroups, type DeviceGroup, type ListViewState } from "../list/listModel";
import { buildStartDevices, createStartDraftMemory, createTaskBody, defaultTarget, rememberStartHandoff } from "../start/startModel";
import { ORIGIN, answeringFetch, devices, sheetDevices, storedSession, task } from "../start/testSupport";
import ConversationList, { ROW_MIN_HEIGHT } from "./ConversationList";
import ListScreen from "./ListScreen";
import StartScreen from "./StartScreen";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
const focusMock = jest.mocked(focusNode);

type Screen = Awaited<ReturnType<typeof render>>;
type FiberNode = { elementType?: unknown; memoizedProps?: Record<string, unknown>; return?: FiberNode | null };

const READY_GROUPS: DeviceGroup[] = [
  { id: "dev-a", label: "Laptop", isSelf: true, online: true, count: 2, projects: [{ key: "/work/alpha", label: "Alpha", open: true, lastActivityAt: 1000, rows: [] }] },
  { id: "dev-b", label: "Studio", isSelf: false, online: true, count: 0, projects: [{ key: "/work/beta", label: "Beta", open: true, lastActivityAt: 1000, rows: [] }] },
  { id: "dev-c", label: "Old tower", isSelf: false, online: false, count: 0, projects: [] },
];
const READY: ListViewState = { status: "ready", groups: READY_GROUPS, error: null, tasks: [] };

const renderList = (onStart: (deviceId?: string) => void, epoch = 0) => (
  <ConversationList onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} onStart={onStart} query="" returnFocusEpoch={epoch} state={READY} t={t} />
);

async function renderDraft(overrides: Record<string, unknown> = {}, useSheetDevices = false) {
  const onCreated = jest.fn();
  const draft = (overrides.draft as ReturnType<typeof createStartDraftMemory> | undefined) ?? createStartDraftMemory();
  const screen = await render(
    <StartScreen devices={useSheetDevices ? sheetDevices() : devices()} draft={draft} onClose={jest.fn()} onCreated={onCreated} readSessionImpl={storedSession} {...overrides} />,
  );
  return { screen, draft, onCreated };
}

function focusedProps(): Record<string, unknown> | undefined {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  return (call?.[0] as { current?: { props?: Record<string, unknown> } } | undefined)?.current?.props;
}

function keyboardBoxOf(node: { unstable_fiber: unknown }): FiberNode {
  let box: FiberNode | null = node.unstable_fiber as FiberNode | null;
  while (box && box.elementType !== KeyboardAvoidingView) box = box.return ?? null;
  expect(box).not.toBeNull();
  return box as FiberNode;
}

const rowValue = (screen: Screen, id: string, value: string) => within(screen.getByTestId(id)).getByText(value);

function cardTranslateY(screen: Screen): number {
  const style = StyleSheet.flatten(screen.getByTestId("start-sheet-card").props.style) as { transform?: { translateY: number }[] };
  return style.transform?.[0]?.translateY ?? Number.NaN;
}

async function dragSheetHandle(screen: Screen, from = 100, to = 300) {
  const handle = screen.getByTestId("start-sheet-handle", { includeHiddenElements: true });
  await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: from } });
  await fireEvent(handle, "responderMove", { nativeEvent: { pageY: to } });
  await fireEvent(handle, "responderRelease", { nativeEvent: { pageY: to } });
}

beforeEach(() => {
  focusMock.mockClear();
  rememberStartHandoff([], "ready");
});

describe("KIN-START-002 entry, keyboard, send & failures", () => {
  it("KIN-START-002 §1/§4: list entries, offline device, empty list, Back focus, and single run-settings footer", async () => {
    const onStart = jest.fn();
    const list = await render(renderList(onStart));
    const entry = list.getByTestId("list-start");
    expect(entry.props.accessibilityLabel).toBe(t("start.entry"));
    const style = StyleSheet.flatten(entry.props.style);
    expect(style.minWidth).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    expect(style.minHeight).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    expect(style.backgroundColor).not.toBe("#2563eb");
    expect(style.borderRadius).toBe(22);
    expect(list.getByTestId("list-search-field")).toBeTruthy();

    await fireEvent.press(list.getByTestId("device-start:dev-b"));
    expect(onStart).toHaveBeenCalledWith("dev-b");
    await fireEvent.press(entry);
    expect(onStart.mock.calls[1]).toEqual([]);

    const offline = list.getByTestId("device-start:dev-c");
    expect(offline.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(offline);
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(list.getByText(t("start.offline"))).toBeTruthy();

    await list.rerender(renderList(onStart, 1));
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedProps()?.testID).toBe("list-start");

    const empty = await render(
      <ConversationList onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} onStart={jest.fn()} query="" state={{ status: "empty", groups: [], error: null }} t={t} />,
    );
    for (const key of ["sessions.empty", "sessions.deviceEmpty", "start.emptyHint"]) expect(empty.getByText(t(key))).toBeTruthy();

    const { screen } = await renderDraft();
    expect(screen.getByTestId("start-run-settings")).toBeTruthy();
    for (const id of ["start-agent", "start-model", "start-permission"]) expect(screen.queryByTestId(id)).toBeNull();
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) expect(screen.getByTestId(id)).toBeTruthy();
  });

  it("KIN-START-002 §3: prompt, footer, and send share one keyboard-avoiding box without autoFocus", async () => {
    const { screen } = await renderDraft();
    const promptBox = keyboardBoxOf(screen.getByTestId("start-prompt"));
    expect(keyboardBoxOf(screen.getByTestId("start-send"))).toBe(promptBox);
    expect(keyboardBoxOf(screen.getByTestId("start-run-settings"))).toBe(promptBox);
    expect(promptBox.memoizedProps?.behavior).toBe(Platform.OS === "ios" ? "padding" : "height");
    expect(promptBox.memoizedProps?.keyboardVerticalOffset).toBe(0);
    expect(screen.getByTestId("start-prompt").props.autoFocus).not.toBe(true);
  });

  it("KIN-START-002 §3/§5: empty draft disabled, valid draft POSTs once, preselected device, single flight, multi-root cwd", async () => {
    const empty = answeringFetch();
    const { screen: emptyScreen } = await renderDraft({ fetchImpl: empty.impl });
    expect(emptyScreen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(emptyScreen.getByTestId("start-prompt"), "   \n  ");
    expect(emptyScreen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(emptyScreen.getByTestId("start-send"));
    expect(empty.calls).toHaveLength(0);

    const valid = answeringFetch();
    const { screen, onCreated } = await renderDraft({ fetchImpl: valid.impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "Summarise the report");
    await waitFor(() => expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(false));
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("task-1"));
    expect(valid.calls).toHaveLength(1);
    expect(valid.calls[0]!.url).toBe(`${ORIGIN}/api/tasks`);
    expect(valid.calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(valid.calls[0]!.init?.body))).toMatchObject({
      agent: "claude",
      cwd: "/work/alpha",
      prompt: "Summarise the report",
      permission_mode: "default",
      model: "opus",
      executing_device_id: "dev-a",
    });

    const preselected = await renderDraft({ deviceId: "dev-b", fetchImpl: answeringFetch().impl });
    await waitFor(() => expect(preselected.screen.getByTestId("start-target").props.accessibilityLabel).toContain("Studio"));
    expect(preselected.screen.getByTestId("start-target").props.accessibilityLabel).toContain("Beta");
    expect(preselected.onCreated).not.toHaveBeenCalled();

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const singleCalls: string[] = [];
    const gatedFetch = jest.fn(async (url: string) => {
      singleCalls.push(url);
      await gate;
      return { ok: true, status: 201, json: async () => task() } as unknown as Response;
    }) as unknown as typeof fetch;
    const single = await renderDraft({ fetchImpl: gatedFetch });
    await fireEvent.changeText(single.screen.getByTestId("start-prompt"), "hello");
    await fireEvent.press(single.screen.getByTestId("start-send"));
    expect(single.screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(single.screen.getByTestId("start-send"));
    expect(singleCalls).toHaveLength(1);
    release();
    await waitFor(() => expect(single.onCreated).toHaveBeenCalled());

    const signed = { ...task(), cwd: "/Work/Gamma" };
    const machine = { ...devices()[0]!, isSelf: true, roots: [], agents: [] };
    const groups = buildListGroups([signed], { selfDeviceId: machine.id, machines: [machine], projects: [{ id: "p1", name: "Alpha", roots: ["/Work/Alpha", "/Work/Gamma"] }], t });
    const target = defaultTarget(buildStartDevices(groups, [signed], [machine]))!;
    expect(createTaskBody("hi", target, { agentId: "a", model: "m", permissionMode: "p" }).cwd).toBe("/Work/Gamma");
  });

  it("KIN-START-002 §1/§5: failures keep draft for retry, offline disables send, and failed list read keeps 新建 usable", async () => {
    for (const status of [500, 503] as const) {
      const { impl, calls } = answeringFetch(status);
      const { screen, draft } = await renderDraft({ fetchImpl: impl });
      await fireEvent.changeText(screen.getByTestId("start-prompt"), "keep me");
      await waitFor(() => expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(false));
      await fireEvent.press(screen.getByTestId("start-send"));
      await waitFor(() => expect(screen.getByText(t("start.sendFailed"))).toBeTruthy());
      expect(screen.getByTestId("start-prompt").props.value).toBe("keep me");
      expect(draft.read()?.prompt).toBe("keep me");
      expect(screen.getByText(t("common.retry"))).toBeTruthy();
      await fireEvent.press(screen.getByTestId("start-send"));
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(screen.getByTestId("start-prompt").props.value).toBe("keep me");
    }

    const noDevice = answeringFetch();
    const { screen: offline } = await renderDraft({ devices: devices(false), fetchImpl: noDevice.impl });
    await fireEvent.changeText(offline.getByTestId("start-prompt"), "hello");
    expect(offline.getByText(t("start.noDevice"))).toBeTruthy();
    expect(offline.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(offline.getByTestId("start-send"));
    expect(noDevice.calls).toHaveLength(0);

    const machines: Machine[] = [{ id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] }];
    const onStart = jest.fn();
    const failing = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ code: "boom" }) })) as unknown as typeof fetch;
    const list = await render(<ListScreen fetchImpl={failing} machines={machines} onNeedsPairing={jest.fn()} onOpen={jest.fn()} onStart={onStart} readSessionImpl={storedSession} selfDeviceId="dev-a" />);
    await fireEvent.press(list.getByTestId("list-start"));
    expect(onStart).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(list.getByTestId("list-start")).toBeTruthy());
    expect(failing).toHaveBeenCalledWith(expect.stringContaining(listTasksPath()), expect.anything());
  });
});

describe("KIN-START-003 target and run-settings sheets", () => {
  it("KIN-START-003 §2/§3: target sheet orders devices, marks current, ignores offline, and applies on confirm", async () => {
    const { screen } = await renderDraft({}, true);
    const before = screen.getByTestId("start-target").props.accessibilityLabel;
    await fireEvent.press(screen.getByTestId("start-target"));
    expect(focusedProps()?.testID).toBe("start-target-title");
    expect(screen.getByText(t("start.targetSheet"))).toBeTruthy();
    const order = screen.getByTestId("start-device-list").children
      .map((c) => (typeof c === "string" ? c : (c as { props?: { testID?: string } }).props?.testID))
      .filter((x): x is string => typeof x === "string");
    expect(order).toEqual(["start-device:dev-a", "start-device:dev-b", "start-device:dev-d", "start-device:dev-e", "start-device:dev-c"]);
    expect(within(screen.getByTestId("start-device:dev-a")).getByText(t("start.current"))).toBeTruthy();
    expect(within(screen.getByTestId("start-project:/work/alpha")).getByText(t("start.current"))).toBeTruthy();

    const offline = screen.getByTestId("start-device:dev-c");
    expect(offline.props.accessibilityState?.disabled).toBe(true);
    expect(String(offline.props.accessibilityLabel)).toContain(t("start.offlineUnavailable"));
    expect(offline.props.accessible).not.toBe(false);
    expect(within(offline).getAllByText(t("start.offline")).length).toBeGreaterThan(0);
    await fireEvent.press(offline);
    expect(screen.getByTestId("start-project:/work/alpha")).toBeTruthy();
    expect(screen.queryByTestId("start-project:/work/gamma")).toBeNull();

    await fireEvent.press(screen.getByTestId("start-device:dev-b"));
    await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
    expect(screen.getByTestId("start-target").props.accessibilityLabel).toBe(before);
    await fireEvent.press(screen.getByTestId("start-target-apply"));
    expect(screen.queryByTestId("start-target-apply")).toBeNull();
    expect(String(screen.getByTestId("start-target").props.accessibilityLabel)).toContain("Studio");
    expect(String(screen.getByTestId("start-target").props.accessibilityLabel)).toContain("Beta");
    expect(focusedProps()?.testID).toBe("start-target");
    expect(screen.getByTestId("start-announce").props.children).toBe(t("start.targetUpdated"));

    const footer = String(screen.getByTestId("start-run-settings").props.accessibilityLabel);
    expect(footer).toContain("Codex");
    expect(footer).toContain("gpt-6.1-sol");
    expect(footer).toContain(t("permission.yolo"));
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(screen.getByText(t("start.defaultsApplied"))).toBeTruthy();
    expect(rowValue(screen, "start-row-agent", "Codex")).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "gpt-6.1-sol")).toBeTruthy();
    expect(rowValue(screen, "start-row-permission", t("permission.yolo"))).toBeTruthy();
  });

  it("KIN-START-003 §2/§3: closing by ×, scrim, or drag discards selection; empty-project device disables apply; re-entry keeps project", async () => {
    const { screen } = await renderDraft({}, true);
    const applied = screen.getByTestId("start-target").props.accessibilityLabel;
    for (const way of ["close", "scrim", "drag"] as const) {
      await fireEvent.press(screen.getByTestId("start-target"));
      await fireEvent.press(screen.getByTestId("start-device:dev-b"));
      await fireEvent.press(screen.getByTestId("start-project:/work/beta"));
      if (way === "close") await fireEvent.press(screen.getByTestId("start-sheet-close"));
      else if (way === "scrim") await fireEvent.press(screen.getByTestId("start-sheet-scrim", { includeHiddenElements: true }));
      else await dragSheetHandle(screen);
      expect(screen.queryByTestId("start-target-apply")).toBeNull();
      expect(screen.getByTestId("start-target").props.accessibilityLabel).toBe(applied);
      expect(focusedProps()?.testID).toBe("start-target");
      await fireEvent.press(screen.getByTestId("start-target"));
      expect(within(screen.getByTestId("start-device:dev-a")).getByText(t("start.current"))).toBeTruthy();
      expect(within(screen.getByTestId("start-project:/work/alpha")).getByText(t("start.current"))).toBeTruthy();
      expect(within(screen.getByTestId("start-device:dev-b")).queryByText(t("start.current"))).toBeNull();
      await fireEvent.press(screen.getByTestId("start-sheet-close"));
    }

    await fireEvent.press(screen.getByTestId("start-target"));
    await fireEvent.press(screen.getByTestId("start-device:dev-d"));
    expect(screen.getByText(t("start.noProjects"))).toBeTruthy();
    expect(screen.getByTestId("start-target-apply").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("start-device:dev-a"));
    expect(screen.getByTestId("start-target-apply").props.accessibilityState?.disabled).toBe(false);

    const draft = createStartDraftMemory({ deviceId: "dev-a", projectKey: "/work/reports", prompt: "", agentId: "", model: "", permissionMode: "" });
    const reentered = await renderDraft({ deviceId: "dev-a", draft }, true);
    const label = String(reentered.screen.getByTestId("start-target").props.accessibilityLabel);
    expect(label).toContain("Reports");
    expect(label).not.toContain("Alpha");
  });

  it.each([
    ["failed", "start.deviceReadFailed", true, false],
    ["loading", "start.loadingDevices", false, true],
    ["ready", "start.noDevicesPaired", false, false],
    ["offline", "start.devicesStale", false, false],
  ] as const)("KIN-START-003 §2: empty devices with deviceRead=%s shows %s", async (deviceRead, key, hasRetry, hasSkeleton) => {
    const retry = jest.fn();
    const { screen } = await renderDraft({ devices: [], deviceRead, onRetryDevices: retry }, true);
    await fireEvent.press(screen.getByTestId("start-target"));
    const sheet = within(screen.getByTestId("start-target-sheet"));
    expect(sheet.getByText(t(key))).toBeTruthy();
    if (hasSkeleton) expect(sheet.getByTestId("start-device-skeleton")).toBeTruthy();
    if (key !== "start.noDevicesPaired") expect(screen.queryByText(t("start.noDevicesPaired"))).toBeNull();
    if (hasRetry) {
      await fireEvent.press(screen.getByTestId("start-devices-retry"));
      expect(retry).toHaveBeenCalledTimes(1);
    }

    const withCache = await renderDraft({ deviceRead: "failed", onRetryDevices: retry }, true);
    const applied = withCache.screen.getByTestId("start-target").props.accessibilityLabel;
    await fireEvent.press(withCache.screen.getByTestId("start-target"));
    expect(withCache.screen.getByText(t("start.deviceReadFailed"))).toBeTruthy();
    expect(withCache.screen.getByTestId("start-target").props.accessibilityLabel).toBe(applied);
  });

  it("KIN-START-003 §4/§5/§6: run-settings rows, second layer geometry & dismissal, agent fallback, and session memory", async () => {
    const { screen, draft } = await renderDraft({}, true);
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(rowValue(screen, "start-row-agent", t("start.agent"))).toBeTruthy();
    expect(rowValue(screen, "start-row-agent", "Claude Code")).toBeTruthy();
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(rowValue(screen, "start-row-permission", t("permission.default"))).toBeTruthy();

    const bodyHeight = () => StyleSheet.flatten(screen.getByTestId("start-run-sheet-body").props.style).height;
    const closedHeight = bodyHeight();
    expect(typeof closedHeight).toBe("number");
    expect(closedHeight as number).toBeGreaterThan(0);

    await fireEvent.press(screen.getByTestId("start-row-model"));
    expect(bodyHeight()).toBe(closedHeight);
    expect(StyleSheet.flatten(screen.getByTestId("start-run-layer").props.style).position).toBe("absolute");
    expect(screen.getByTestId("start-option:sonnet")).toBeTruthy();
    expect(screen.queryByTestId("start-option:claude")).toBeNull();
    expect(screen.queryByTestId("start-option:accept_edits")).toBeNull();

    // × closes layer first, then sheet.
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) expect(screen.getByTestId(id)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-sheet-close"));
    expect(screen.queryByTestId("start-run-done")).toBeNull();

    // Drag & Android requestClose close layer first.
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    await fireEvent.press(screen.getByTestId("start-row-permission"));
    await dragSheetHandle(screen);
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    await waitFor(() => expect(cardTranslateY(screen)).toBeCloseTo(0, 2));
    await fireEvent.press(screen.getByTestId("start-row-agent"));
    const sheet = screen.getByTestId("start-sheet", { includeHiddenElements: true });
    await fireEvent(sheet, "requestClose");
    expect(screen.queryByTestId("start-run-layer")).toBeNull();
    await fireEvent(sheet, "requestClose");
    expect(screen.queryByTestId("start-run-done")).toBeNull();

    // Pick model -> persists in session; switch agent -> recomputes default.
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    await fireEvent.press(screen.getByTestId("start-row-model"));
    await fireEvent.press(screen.getByTestId("start-option:sonnet"));
    expect(rowValue(screen, "start-row-model", "sonnet")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-run-done"));
    expect(draft.read()?.model).toBe("sonnet");
    await fireEvent.press(screen.getByTestId("start-run-settings"));
    expect(rowValue(screen, "start-row-model", "sonnet")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("start-row-agent"));
    await fireEvent.press(screen.getByTestId("start-option:codex"));
    expect(rowValue(screen, "start-row-model", "gpt-6.1-sol")).toBeTruthy();
    expect(rowValue(screen, "start-row-permission", t("permission.yolo"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("start-row-agent"));
    await fireEvent.press(screen.getByTestId("start-option:claude"));
    expect(rowValue(screen, "start-row-model", "opus")).toBeTruthy();
    expect(rowValue(screen, "start-row-permission", t("permission.default"))).toBeTruthy();

    // Fresh session resets to default.
    const fresh = await renderDraft({}, true);
    await fireEvent.press(fresh.screen.getByTestId("start-run-settings"));
    expect(rowValue(fresh.screen, "start-row-model", "opus")).toBeTruthy();
  });

  it("KIN-START-003 §4: no agents disables rows; failed refresh and offline preserve values", async () => {
    const empty = await renderDraft({ devices: sheetDevices().filter((d) => d.id === "dev-e") }, true);
    await fireEvent.press(empty.screen.getByTestId("start-run-settings"));
    expect(empty.screen.getByTestId("start-run-disabled-reason").props.children).toBe(t("start.noAgents"));
    for (const id of ["start-row-agent", "start-row-model", "start-row-permission"]) {
      const row = empty.screen.getByTestId(id);
      expect(row.props.accessibilityState?.disabled).toBe(true);
      expect(row.props.accessible).not.toBe(false);
    }
    await fireEvent.press(empty.screen.getByTestId("start-row-model"));
    expect(empty.screen.queryByTestId("start-run-layer")).toBeNull();
    await fireEvent.press(empty.screen.getByTestId("start-run-done"));
    expect(empty.screen.queryByTestId("start-run-done")).toBeNull();

    const retry = jest.fn();
    const failed = await renderDraft({ runRead: "failed", onRetryRunSettings: retry }, true);
    await fireEvent.press(failed.screen.getByTestId("start-run-settings"));
    expect(failed.screen.getByText(t("start.refreshFailed"))).toBeTruthy();
    expect(rowValue(failed.screen, "start-row-model", "opus")).toBeTruthy();
    await fireEvent.press(failed.screen.getByTestId("start-run-retry"));
    expect(retry).toHaveBeenCalledTimes(1);

    const offline = await renderDraft({ runRead: "offline" }, true);
    await fireEvent.press(offline.screen.getByTestId("start-run-settings"));
    expect(offline.screen.getByText(t("start.stale"))).toBeTruthy();
    expect(rowValue(offline.screen, "start-row-model", "opus")).toBeTruthy();
    expect(rowValue(offline.screen, "start-row-permission", t("permission.default"))).toBeTruthy();
  });
});

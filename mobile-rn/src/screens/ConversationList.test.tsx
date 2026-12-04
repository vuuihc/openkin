import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { SectionList, StyleSheet, Text, useColorScheme } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Task } from "../../../ui/src/api/contract";
import type { Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { t as realT } from "../i18n";
import SplitListLayout from "../layout/SplitListLayout";
import { buildListGroups, type ConversationRow, type DeviceGroup, type ListSearchView, type ListViewState } from "../list/listModel";
import { headerTopInset } from "../native/insets";
import { palette, wash } from "../theme/tokens";
import type { ThreadState } from "../thread/threadModel";
import ConversationList, { BOTTOM_TAB_INSET, FOCUS_RING, LIST_HEADER_HEIGHT, PRESSED_BG, ROW_HEIGHT, ROW_MIN_HEIGHT, rowsOnScreen } from "./ConversationList";
import ConversationView from "./ConversationView";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;

const t = (key: string): string => key;
const STATUS_KEY: Record<string, string> = {
  running: "sessions.statusRunning",
  waiting_approval: "sessions.statusWaitingApproval",
  waiting_input: "sessions.statusWaitingInput",
  succeeded: "sessions.statusSucceeded",
  failed: "sessions.statusFailed",
  canceled: "sessions.statusCanceled",
};

const row = (id: string, title = `${id} title`, at = 1000, status: string | null = "succeeded", pending = 0): ConversationRow => ({
  id,
  title,
  agentId: "kin",
  at,
  timeLabel: `t${at}`,
  statusKey: status === null ? null : (STATUS_KEY[status] ?? null),
  status,
  pending,
  remote: false,
});

function state(overrides: Partial<ListViewState> = {}): ListViewState {
  const groups: DeviceGroup[] = [
    {
      id: "dev-a",
      label: "Laptop",
      isSelf: true,
      online: true,
      count: 4,
      projects: [
        { key: "/work/alpha", label: "Alpha", open: true, lastActivityAt: 1000, rows: [row("a1", "a1 title", 1000, "succeeded", 2), row("a2", "a2 title", 900)] },
        { key: "/work/beta", label: "Beta", open: false, lastActivityAt: 700, rows: [row("b1", "b1 title", 700), row("b2", "b2 title", 600)] },
      ],
    },
  ];
  return { status: "ready", groups, error: null, ...overrides };
}

const listElement = (overrides: Partial<ListViewState> = {}, props: Partial<Parameters<typeof ConversationList>[0]> = {}) => (
  <ConversationList onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} query="" state={state(overrides)} t={t} {...props} />
);
const renderList = (overrides: Partial<ListViewState> = {}, props: Partial<Parameters<typeof ConversationList>[0]> = {}) =>
  render(listElement(overrides, props));

const touchEvent = () => ({
  currentTarget: { measure: () => {} },
  nativeEvent: { changedTouches: [], identifier: 0, locationX: 0, locationY: 0, pageX: 0, pageY: 0, target: 0, timestamp: Date.now(), touches: [] },
  persist: () => {},
});

type Screen = Awaited<ReturnType<typeof render>>;
const styleOf = (screen: Screen, id: string, hidden = false) =>
  StyleSheet.flatten(screen.getByTestId(id, hidden ? { includeHiddenElements: true } : undefined).props.style);

beforeEach(() => {
  systemScheme.mockReturnValue("light");
});
afterEach(() => {
  jest.clearAllMocks();
});

describe("KIN-MOBILE-001 R3 conversation list screen & states", () => {
  it("KIN-MOBILE-001 R3: rows, headings, 44pt targets, pending badge, actions, and pressed states", async () => {
    const onOpen = jest.fn();
    const onToggleProject = jest.fn();
    const screen = await renderList({}, { onOpen, onToggleProject });
    expect(screen.getByText("Laptop")).toBeTruthy();
    expect(screen.getByText("▾ Alpha")).toBeTruthy();
    expect(screen.getByText("a1 title")).toBeTruthy();
    expect(screen.getByText("▸ Beta")).toBeTruthy();
    expect(screen.queryByText("b1 title")).toBeNull();

    for (const id of ["row:a1", "row:a2"]) {
      const s = styleOf(screen, id);
      expect(Math.max(s.height ?? 0, s.minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    }
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByLabelText("sessions.pendingApprovals")).toBeTruthy();
    expect(screen.getByTestId("row:a1").props.accessibilityLabel).toBe("a1 title · kin · t1000 · sessions.statusSucceeded · sessions.pendingApprovals");
    expect(screen.getByTestId("row:a2").props.accessibilityLabel).toBe("a2 title · kin · t900 · sessions.statusSucceeded");

    await fireEvent.press(screen.getByTestId("row:a1"));
    expect(onOpen).toHaveBeenCalledWith("a1");
    await fireEvent.press(screen.getByTestId("project:/work/beta"));
    expect(onToggleProject).toHaveBeenCalledWith("dev-a", "/work/beta");

    for (const id of ["row:a1", "project:/work/alpha"]) {
      const resting = styleOf(screen, id).backgroundColor;
      expect(resting).not.toBe(PRESSED_BG);
      await fireEvent(screen.getByTestId(id), "responderGrant", touchEvent());
      expect(styleOf(screen, id).backgroundColor).toBe(PRESSED_BG);
      await fireEvent(screen.getByTestId(id), "responderRelease", touchEvent());
      await waitFor(() => expect(styleOf(screen, id).backgroundColor).toBe(resting));
    }
  });

  it("KIN-MOBILE-001 R3/§2: loading skeleton, empty states, device-offline, expired, and empty-device groups", async () => {
    const onOpen = jest.fn();
    const loading = await renderList({ status: "loading", groups: [] }, { onOpen });
    const skeleton = loading.getByTestId("list-skeleton");
    expect(skeleton.props.accessible).toBe(true);
    expect(skeleton.props.accessibilityLabel).toBe("sessions.loading");
    expect(loading.getByTestId("list-skeleton-heading")).toBeTruthy();
    expect(loading.getAllByTestId("list-skeleton-row")).toHaveLength(3);
    expect(loading.queryByText("sessions.loading")).toBeNull();
    expect(within(skeleton).queryAllByTestId(/^row:/)).toHaveLength(0);
    expect(skeleton.queryAll((n) => n.props.accessibilityRole === "button")).toHaveLength(0);
    for (const bar of loading.getAllByTestId("list-skeleton-row")) await fireEvent.press(bar);
    expect(onOpen).not.toHaveBeenCalled();

    const refreshing = await renderList({ status: "loading" });
    expect(refreshing.getByTestId("row:a1")).toBeTruthy();
    expect(refreshing.queryByTestId("list-skeleton")).toBeNull();

    const empty = await renderList({ status: "empty", groups: [] }, { t: realT });
    expect(empty.getByText(realT("sessions.empty"))).toBeTruthy();
    expect(empty.queryByText(realT("sessions.emptyHint"))).toBeNull();
    expect(empty.queryByText(realT("start.emptyHint"))).toBeNull();
    expect(empty.queryByText(/新建|New chat/)).toBeNull();

    const emptyGroups: DeviceGroup[] = [{ id: "dev-empty", label: "Empty machine", isSelf: false, online: true, count: 0, projects: [] }];
    const emptyDev = await renderList({ status: "empty", groups: emptyGroups });
    expect(emptyDev.getByText("sessions.empty")).toBeTruthy();
    expect(emptyDev.queryByText("Empty machine")).toBeNull();

    const devOffline = await renderList({ status: "failed", error: "offline", groups: [] });
    expect(devOffline.getByText("pairing.deviceOffline")).toBeTruthy();
    expect(devOffline.queryByText("sessions.loadErrorHint")).toBeNull();

    const expired = await renderList({ status: "failed", groups: [], error: "expired" });
    for (const k of ["sessions.loadError", "pairing.expired", "pairing.retry"]) expect(expired.getByText(k)).toBeTruthy();

    const offlineRows = await renderList({ status: "offline", error: "unreachable" });
    expect(offlineRows.getByText("a1 title")).toBeTruthy();
    expect(offlineRows.getByText("pairing.unreachable")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R7/R3: resume bands, search field, older footer, and rowsOnScreen", async () => {
    const resuming = await renderList({}, { resume: { status: "resuming", onRetry: () => {} } });
    expect(resuming.getByText("app.reconnecting").props.accessibilityLiveRegion).toBe("polite");
    expect(resuming.queryByTestId("list-resume-retry")).toBeNull();

    const onRetry = jest.fn();
    const offline = await renderList({ status: "failed", error: "unreachable" }, { resume: { status: "offline", onRetry } });
    expect(offline.getAllByText("pairing.unreachable")).toHaveLength(1);
    expect(offline.getByText("pairing.unreachable").props.accessibilityRole).toBe("alert");
    const retryBtn = offline.getByTestId("list-resume-retry");
    expect(retryBtn.props.accessibilityRole).toBe("button");
    expect(styleOf(offline, "list-resume-retry").minHeight).toBeGreaterThanOrEqual(44);
    expect(styleOf(offline, "list-resume-retry").minWidth).toBeGreaterThanOrEqual(44);
    await fireEvent.press(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);

    const noRowsOffline = await renderList({ status: "offline", groups: [], error: "unreachable" }, { resume: { status: "offline", onRetry } });
    expect(noRowsOffline.getAllByText("pairing.unreachable")).toHaveLength(1);
    expect(noRowsOffline.getByText("sessions.loadError")).toBeTruthy();
    const noRowsResuming = await renderList({ status: "offline", groups: [], error: "unreachable" }, { resume: { status: "resuming", onRetry } });
    expect(noRowsResuming.getByText("sessions.loading")).toBeTruthy();
    expect(noRowsResuming.queryByText("pairing.retry")).toBeNull();
    const rejected = await renderList({ status: "failed", groups: [], error: "rejected" }, { resume: { status: "offline", onRetry } });
    expect(rejected.getByText("pairing.rejected")).toBeTruthy();

    expect(ROW_MIN_HEIGHT).toBeGreaterThanOrEqual(44);
    expect(ROW_HEIGHT).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    expect(rowsOnScreen(1180)).toBe(Math.floor((1180 - LIST_HEADER_HEIGHT - BOTTOM_TAB_INSET) / ROW_HEIGHT));
    expect(rowsOnScreen(1180)).toBeGreaterThanOrEqual(10);

    const onQueryChange = jest.fn();
    const search = await renderList({}, { query: "alpha", onQueryChange });
    const field = search.getByTestId("list-search");
    expect(field.props.accessibilityLabel).toBe("sessions.searchPlaceholder");
    expect(field.props.placeholder).toBe("sessions.searchPlaceholder");
    expect(styleOf(search, "list-search").color).toBe(palette.light.text);
    expect(field.props.placeholderTextColor).toBe(palette.light.muted);
    expect(Math.max(styleOf(search, "list-search").height ?? 0, styleOf(search, "list-search").minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    const clear = styleOf(search, "list-search-clear");
    expect(Math.max(clear.height ?? 0, clear.minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    expect(Math.max(clear.width ?? 0, clear.minWidth ?? 0)).toBeGreaterThanOrEqual(44);
    await fireEvent.changeText(field, "beta");
    expect(onQueryChange).toHaveBeenCalledWith("beta");
    await fireEvent.press(search.getByTestId("list-search-clear"));
    expect(onQueryChange).toHaveBeenCalledWith("");

    const noMatch = await renderList({ status: "ready", groups: [] }, { query: "  zzz  ", t: realT });
    expect(noMatch.getByText(realT("sessions.searchEmpty", { query: "zzz" }))).toBeTruthy();
    expect(noMatch.queryByText(realT("sessions.empty"))).toBeNull();

    const onLoadOlder = jest.fn();
    const older = await render(listElement({ hasMore: true }, { onLoadOlder }));
    expect(older.getByTestId("list-older").props.accessibilityRole).toBe("button");
    expect(Math.max(styleOf(older, "list-older").height ?? 0, styleOf(older, "list-older").minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    await fireEvent.press(older.getByTestId("list-older"));
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    await older.rerender(listElement({ hasMore: true, loadingOlder: true }, { onLoadOlder }));
    expect(older.getByText("sessions.loadingOlder")).toBeTruthy();
    expect(older.queryByTestId("list-older")).toBeNull();
    await older.rerender(listElement({ hasMore: true, olderError: "unreachable" }, { onLoadOlder }));
    expect(older.getByText("pairing.unreachable")).toBeTruthy();
    await fireEvent.press(older.getByTestId("list-older"));
    expect(onLoadOlder).toHaveBeenCalledTimes(2);
    await older.rerender(listElement({ hasMore: false }, { onLoadOlder }));
    expect(older.queryByTestId("list-older")).toBeNull();
  });

  it("KIN-MOBILE-001 R3/§2: scroll restore/report and keyboard focus navigation", async () => {
    const scrollTo = jest.fn();
    const getSpy = jest.spyOn(SectionList.prototype, "getScrollResponder").mockReturnValue({ scrollTo } as unknown as ReturnType<SectionList<never, never>["getScrollResponder"]>);
    const scrollToLocation = jest.spyOn(SectionList.prototype, "scrollToLocation").mockImplementation(() => {});
    try {
      const onScrollOffset = jest.fn();
      const offsetScreen = await renderList({}, { initialOffset: 240, onScrollOffset });
      const scroller = offsetScreen.getByTestId("list-scroller");
      expect(scroller.props.contentOffset).toEqual({ x: 0, y: 240 });
      await fireEvent(scroller, "contentSizeChange", 390, 4000);
      await fireEvent(scroller, "contentSizeChange", 390, 4200);
      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(scrollTo).toHaveBeenCalledWith({ x: 0, y: 240, animated: false });
      await fireEvent.scroll(scroller, { nativeEvent: { contentOffset: { x: 0, y: 180 }, contentSize: { width: 390, height: 4000 }, layoutMeasurement: { width: 390, height: 800 } } });
      expect(onScrollOffset).toHaveBeenCalledWith(180);

      const RING = palette.light.focusRing;
      expect(FOCUS_RING).toBe(RING);
      const onOpen = jest.fn();
      const kb = await renderList({}, { initialFocusId: "a1", onOpen });
      const kbScroll = kb.getByTestId("list-scroller");
      expect(styleOf(kb, "row:a1").borderColor).toBe(RING);
      await fireEvent(kbScroll, "keyDown", { nativeEvent: { key: "ArrowUp" } });
      expect(styleOf(kb, "row:a1").borderColor).toBe(RING);
      await fireEvent(kbScroll, "keyDown", { nativeEvent: { key: "ArrowDown" } });
      expect(styleOf(kb, "row:a2").borderColor).toBe(RING);
      expect(styleOf(kb, "row:a1").borderColor).toBeUndefined();
      await fireEvent(kbScroll, "keyDown", { nativeEvent: { key: "Enter" } });
      expect(onOpen).toHaveBeenCalledWith("a2");

      const field = kb.getByTestId("list-search");
      await fireEvent(field, "focus");
      await fireEvent(kbScroll, "keyDown", { nativeEvent: { key: "ArrowDown" } });
      expect(styleOf(kb, "row:a2").borderColor).toBe(RING);
      await fireEvent(field, "blur");
      await fireEvent.press(kb.getByTestId("row:a1"));
      expect(styleOf(kb, "row:a1").borderColor).toBe(RING);

      const fresh = await renderList({}, { onOpen: jest.fn() });
      await fireEvent(fresh.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowUp" } });
      expect(styleOf(fresh, "row:a1").borderColor).toBe(RING);

      scrollToLocation.mockClear();
      const longRows = Array.from({ length: 18 }, (_, i) => row(`r${i + 1}`, `r${i + 1} title`, 1000 - i));
      const longScreen = await renderList({ groups: [{ id: "dev-a", label: "Laptop", isSelf: true, online: true, count: longRows.length, projects: [{ key: "/work/long", label: "Long", open: true, lastActivityAt: 1000, rows: longRows }] }] });
      for (let i = 0; i < 14; i += 1) await fireEvent(longScreen.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowDown" } });
      expect(scrollToLocation).toHaveBeenCalledTimes(14);
      expect(scrollToLocation).toHaveBeenLastCalledWith({ sectionIndex: 0, itemIndex: 14, animated: true, viewPosition: 0.5 });
    } finally {
      getSpy.mockRestore();
      scrollToLocation.mockRestore();
    }
  });
});

describe("KIN-MOBILE-002 R3 visual, split selection, safe-area, search cause & taps", () => {
  const rgbOf = (color: string): [number, number, number] => {
    const hex = /^#([0-9a-f]{6})$/i.exec(color);
    if (hex) {
      const n = parseInt(hex[1]!, 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = /^rgba?\((\d+), (\d+), (\d+)(?:, [\d.]+)?\)$/.exec(color);
    if (!m) throw new Error(`bad color ${color}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const expectedFill = (scheme: "light" | "dark") => {
    const c = palette[scheme];
    const a = scheme === "light" ? 0.08 : 0.22;
    const fill = wash(c.blue, a);
    const over = rgbOf(fill);
    const under = rgbOf(c.bg);
    const [r, g, b] = [0, 1, 2].map((i) => Math.round(over[i]! * a + under[i]! * (1 - a)));
    return `rgb(${r}, ${g}, ${b})`;
  };
  const contrast = (a: [number, number, number], b: [number, number, number]) => {
    const lum = (rgb: [number, number, number]) => {
      const [r, g, bl] = rgb.map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };

  it("KIN-MOBILE-002 R3/R2: status marks, hairlines, inset card, focus ring clip, banner, search header & insecure marker", async () => {
    const sampleTask: Task = { id: "a1", title: "a1 title", agent: "kin", cwd: "/work/alpha", prompt: "h", model: "m", status: "running", tokens_in: 0, tokens_out: 0, created_at: 1000, started_at: 1000, finished_at: null, executing_device_id: "dev-a", event_epoch: 0 };
    expect(buildListGroups([sampleTask], { selfDeviceId: "dev-a", t })[0]!.projects[0]!.rows[0]).toMatchObject({ status: "running", statusKey: "sessions.statusRunning" });

    const visualState = (betaOpen: boolean): ListViewState => ({
      status: "ready",
      error: null,
      groups: [
        {
          id: "dev-a",
          label: "Laptop",
          isSelf: true,
          online: true,
          count: 5,
          projects: [
            { key: "/work/alpha", label: "Alpha", open: true, lastActivityAt: 1000, rows: [row("a1", "a1 title", 1000, "running"), row("a2", "a2 title", 900, "failed"), row("a3", "a3 title", 800, "succeeded"), row("a4", "a4 title", 700, "waiting_approval", 2)] },
            { key: "/work/beta", label: "Beta", open: betaOpen, lastActivityAt: 600, rows: [row("b1", "b1 title", 600, "canceled")] },
          ],
        },
      ],
    });
    const screen = await renderList({}, { state: visualState(false), initialFocusId: "b1", onStart: () => {}, insecure: true, resume: { status: "offline", onRetry: () => {} } });

    const mark = (id: string) => within(within(screen.getByTestId(`row:${id}`)).getByTestId("row-mark", { includeHiddenElements: true }));
    expect(StyleSheet.flatten(mark("a1").getByTestId("mark-dot", { includeHiddenElements: true }).props.style).backgroundColor).toBe(palette.light.blue);
    expect(StyleSheet.flatten(mark("a2").getByTestId("mark-square", { includeHiddenElements: true }).props.style).backgroundColor).toBe(palette.light.red);
    expect(StyleSheet.flatten(mark("a3").getByTestId("mark-dot", { includeHiddenElements: true }).props.style).backgroundColor).toBe(palette.light.muted);
    expect(StyleSheet.flatten(mark("a4").getByTestId("mark-triangle", { includeHiddenElements: true }).props.style)).toMatchObject({ borderBottomColor: palette.light.orange, width: 0 });
    expect(within(screen.getByTestId("row:a4")).getByText("2")).toBeTruthy();
    expect(screen.getByTestId("row:a1").props.accessibilityLabel).toContain("sessions.statusRunning");
    expect(screen.getByTestId("row:a4").props.accessibilityLabel).toContain("sessions.pendingApprovals");
    const rawMark = within(screen.getByTestId("row:a1")).getByTestId("row-mark", { includeHiddenElements: true });
    expect(rawMark.props.accessibilityElementsHidden).toBe(true);
    expect(rawMark.props.importantForAccessibility).toBe("no-hide-descendants");

    for (const id of ["a1", "a2", "a3", "a4"]) {
      const node = screen.getByTestId(`row:${id}`);
      expect(styleOf(screen, `row:${id}`).minHeight).toBeGreaterThanOrEqual(54);
      expect(node.props.accessibilityRole).toBe("button");
      expect(within(node).queryAllByRole("button")).toHaveLength(0);
    }
    expect(ROW_HEIGHT).toBeGreaterThanOrEqual(ROW_MIN_HEIGHT);
    expect(styleOf(screen, "hairline:a1")).toMatchObject({ position: "absolute", left: 16, height: StyleSheet.hairlineWidth, backgroundColor: palette.light.hairlineStrong });
    expect(screen.queryByTestId("hairline:a4")).toBeNull();
    expect(styleOf(screen, "row:a1").marginHorizontal).toBe(16);
    expect(styleOf(screen, "project:/work/alpha")).toMatchObject({ borderTopLeftRadius: 14, borderTopRightRadius: 14, overflow: "hidden" });
    expect(styleOf(screen, "project:/work/beta")).toMatchObject({ borderBottomLeftRadius: 14, borderBottomRightRadius: 14 });
    expect(styleOf(screen, "device-status:dev-a", true).backgroundColor).toBe(palette.light.green);
    const openBeta = await renderList({}, { state: visualState(true), initialFocusId: "b1" });
    expect(styleOf(openBeta, "row:b1")).toMatchObject({ borderWidth: 2, borderBottomLeftRadius: 14, borderBottomRightRadius: 14, overflow: "hidden" });

    const root = screen.getByTestId("list-root");
    expect(root.children.indexOf(screen.getByTestId("list-resume-band"))).toBeLessThan(root.children.indexOf(screen.getByTestId("list-scroller")));
    expect(styleOf(screen, "list-resume-band").position).toBeUndefined();
    expect(within(screen.getByTestId("list-scroller")).getByTestId("list-insecure-marker")).toBeTruthy();

    const nav = screen.getByTestId("list-nav");
    expect(within(nav).getByText("nav.sessions")).toBeTruthy();
    expect(styleOf(screen, "list-search-field")).toMatchObject({ backgroundColor: palette.light.elevated, borderRadius: 12 });
    expect(styleOf(screen, "list-search-field").maxWidth).toBeUndefined();
    expect(StyleSheet.flatten(within(nav).getByText("nav.sessions").props.style)).toMatchObject({ fontSize: 28, fontWeight: "700" });

    for (const scheme of ["light", "dark"] as const) {
      systemScheme.mockReturnValue(scheme);
      const themed = await renderList({}, { onStart: () => {} });
      expect(styleOf(themed, "device:dev-a").backgroundColor).toBe(palette[scheme].page);
      expect(styleOf(themed, "row:a1").backgroundColor).toBe(palette[scheme].bg);
      expect(styleOf(themed, "list-start")).toMatchObject({ backgroundColor: palette[scheme].blue, borderRadius: 22 });
      expect(StyleSheet.flatten(within(themed.getByTestId("list-start")).getByText(/＋/).props.style)).toMatchObject({ fontSize: 17, color: palette[scheme].onBrand });
      expect(themed.queryByTestId("list-insecure-marker")).toBeNull();
    }
  });

  it("KIN-MOBILE-001 R3: split selection fill, deep-link encoding, dark contrast, focus isolation, and phone stack", async () => {
    const Harness = ({ width, selected, focused, rows }: { width: number; selected: string | null; focused?: string; rows?: ConversationRow[] }) => (
      <SplitListLayout
        conversation={<Text>conversation</Text>}
        emptyLabel="Pick a chat"
        list={<ConversationList initialFocusId={focused} onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} query="" state={state({ groups: [{ id: "dev-a", label: "Laptop", isSelf: true, online: true, count: (rows ?? []).length || 4, projects: [{ key: "/work/alpha", label: "Alpha", open: true, lastActivityAt: 1000, rows: rows ?? [row("a1"), row("a2"), row("a3"), row("a4")] }] }] })} t={t} />}
        selectedTaskId={selected}
        width={width}
      />
    );

    const screen = await render(<Harness selected="a2" width={820} />);
    const fill = styleOf(screen, "row:a2").backgroundColor as string;
    expect(fill).toBe(expectedFill("light"));
    const rgb = rgbOf(fill);
    [238, 243, 255].forEach((v, i) => expect(Math.abs(rgb[i]! - v)).toBeLessThanOrEqual(4));
    expect(screen.getByTestId("row:a2").props.accessibilityState).toEqual({ selected: true });
    expect(screen.getAllByTestId(/^row:/).filter((n) => n.props.accessibilityState?.selected === true)).toHaveLength(1);
    expect(styleOf(screen, "row:a1").backgroundColor).toBe(palette.light.bg);
    expect(styleOf(screen, "row:a2").minHeight).toBeGreaterThanOrEqual(44);

    await screen.rerender(<Harness selected="a3" width={820} />);
    expect(styleOf(screen, "row:a3").backgroundColor).toBe(expectedFill("light"));
    expect(styleOf(screen, "row:a2").backgroundColor).toBe(palette.light.bg);

    await screen.rerender(<Harness selected={null} width={820} />);
    for (const id of ["a1", "a2", "a3", "a4"]) expect(styleOf(screen, `row:${id}`).backgroundColor).toBe(palette.light.bg);

    const focusedSplit = await render(<Harness focused="a1" selected="a2" width={820} />);
    expect(styleOf(focusedSplit, "row:a1")).toMatchObject({ borderColor: palette.light.focusRing, borderWidth: 2, backgroundColor: palette.light.bg });
    expect(styleOf(focusedSplit, "row:a2").backgroundColor).toBe(expectedFill("light"));
    expect(styleOf(focusedSplit, "row:a2").borderWidth).toBeUndefined();
    await focusedSplit.rerender(<Harness focused="a1" selected="a1" width={820} />);
    expect(styleOf(focusedSplit, "row:a1")).toMatchObject({ backgroundColor: expectedFill("light"), borderColor: palette.light.focusRing, borderWidth: 2 });

    const encoded = await render(<Harness rows={[row("a/2")]} selected="a%2F2" width={820} />);
    expect(styleOf(encoded, "row:a/2").backgroundColor).toBe(expectedFill("light"));

    const phone = await render(<Harness selected="a2" width={767} />);
    expect(styleOf(phone, "row:a2").backgroundColor).toBe(palette.light.bg);

    systemScheme.mockReturnValue("dark");
    const dark = await render(<Harness selected="a2" width={820} />);
    const darkFill = styleOf(dark, "row:a2").backgroundColor as string;
    expect(darkFill).toBe(expectedFill("dark"));
    expect(contrast(rgbOf(darkFill), rgbOf(palette.dark.text))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(rgbOf(darkFill), rgbOf(palette.dark.muted))).toBeGreaterThanOrEqual(4.5);
  });

  it("KIN-MOBILE-001 R3 / R-rn-offline-nits: safe-area insets, search failure cause, and keyboard tap policy", async () => {
    const withInset = (top: number, child: ReactNode) => (
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top, left: 0, right: 0, bottom: 34 } }}>{child}</SafeAreaProvider>
    );
    expect(headerTopInset(59)).toBe(67);
    expect(styleOf(await render(withInset(59, listElement())), "list-nav").paddingTop).toBe(67);
    expect(styleOf(await render(withInset(0, listElement())), "list-nav").paddingTop).toBe(12);
    expect(styleOf(await render(listElement()), "list-nav").paddingTop).toBe(12);
    expect(styleOf(await render(withInset(59, listElement({ status: "loading", groups: [] }))), "list-nav").paddingTop).toBe(67);
    const split = await render(withInset(59, <SplitListLayout conversation={null} emptyLabel="pick" list={listElement()} selectedTaskId={null} width={820} />));
    expect(styleOf(split, "list-nav").paddingTop).toBe(67);
    expect(styleOf(split, "list-layout").paddingTop ?? 0).toBe(0);

    const searchView = (s: Partial<ListSearchView>, onSearchRetry = jest.fn()) => (
      <ConversationList onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} onSearchRetry={onSearchRetry} query="alpha" search={{ query: "alpha", status: "ready", groups: state().groups, error: null, ...s }} state={state()} t={t} />
    );
    for (const groups of [state().groups, []]) {
      const onRetry = jest.fn();
      const off = await render(searchView({ status: "offline", groups, error: "offline" }, onRetry));
      expect(off.getByText("pairing.deviceOffline")).toBeTruthy();
      expect(off.queryByText("pairing.unreachable")).toBeNull();
      await fireEvent.press(off.getByTestId("list-search-retry"));
      expect(onRetry).toHaveBeenCalledTimes(1);

      const unreach = await render(searchView({ status: "offline", groups, error: "unreachable" }));
      expect(unreach.getByText("pairing.nodeUnreachable")).toBeTruthy();
      expect(unreach.queryByText("pairing.deviceOffline")).toBeNull();
    }
    expect((await render(searchView({ status: "failed", error: "rejected" }))).getByText("sessions.loadError")).toBeTruthy();

    const onOpen = jest.fn();
    const onQuery = jest.fn();
    const tapList = await renderList({}, { query: "", onOpen, onQueryChange: onQuery });
    expect(tapList.getByTestId("list-scroller").props.keyboardShouldPersistTaps).toBe("handled");
    await fireEvent.changeText(tapList.getByTestId("list-search"), "alpha");
    expect(onQuery).toHaveBeenCalledWith("alpha");
    await fireEvent.press(tapList.getByTestId("row:a1"));
    expect(onOpen).toHaveBeenCalledWith("a1");

    const thread: ThreadState = { taskId: "t1", title: "Tap", status: "ready", turns: [{ kind: "agent", speaker: "kin", items: [{ kind: "message", key: "m", speaker: "kin", text: "| A | B |\n| - | - |\n| 1 | 2 |" }] }] as Turn[], running: false, sendQueue: [], banner: null, reason: null };
    expect((await render(<ConversationView onBack={jest.fn()} state={thread} t={t} />)).getByTestId("conversation:turns").props.keyboardShouldPersistTaps).toBe("handled");
  });
});

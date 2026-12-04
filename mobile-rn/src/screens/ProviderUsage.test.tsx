import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import type { ComponentProps } from "react";
import { StyleSheet, useColorScheme, type TextStyle, type ViewStyle } from "react-native";
import { cacheRateLabel, formatTokenCount, summarizeUsage } from "../../../ui/src/lib/usage";
import { focusNode } from "../a11y/focus";
import { t as realT } from "../i18n";
import type { ProviderEntry, ProvidersView, UsageRow } from "../providers/providersModel";
import { palette, radius } from "../theme/tokens";
import ProviderUsage from "./ProviderUsage";
import ProviderUsageSheet from "./ProviderUsageSheet";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));

const focusMock = jest.mocked(focusNode);
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;
const t = (key: string): string => key;

const TILE_KEYS = ["spend", "tokens", "cache", "tasks"] as const;
type TileKey = (typeof TILE_KEYS)[number];
type Screen = Awaited<ReturnType<typeof render>>;

const row = (overrides: Partial<UsageRow> = {}): UsageRow => ({
  date: "2026-11-20",
  agent: "planner",
  tasks: 2,
  tokens_in: 1000,
  tokens_out: 500,
  cost_usd: 0.03,
  request_count: 4,
  reasoning_output_tokens: 0,
  cache_read_tokens: 300,
  cache_write_tokens: 0,
  cache_eligible_input_tokens: 1200,
  cache_hit_rate: 0.25,
  cache_coverage: 1,
  cache_status: "reported",
  ...overrides,
});

const THIRTY_DAY_ROWS = [
  row({ date: "2026-11-20" }),
  row({ date: "2026-11-21", tasks: 1, tokens_in: 300, tokens_out: 200, cost_usd: 0.03, request_count: 2, cache_read_tokens: 200, cache_eligible_input_tokens: 800 }),
];
const NINETY_DAY_ROWS = [
  ...THIRTY_DAY_ROWS,
  row({ date: "2026-09-01", tasks: 5, tokens_in: 5000, tokens_out: 3000, cost_usd: 0.12, request_count: 10, cache_read_tokens: 4000, cache_eligible_input_tokens: 8000 }),
];
const VISUAL_ROWS = [
  row({ agent: "claude-code", cost_usd: 30, tokens_in: 1000, tokens_out: 500 }),
  row({ agent: "codex", cost_usd: 10, tokens_in: 2000, tokens_out: 1000 }),
  row({ agent: "planner", cost_usd: null, tokens_in: 400, tokens_out: 100 }),
];

const PROVIDERS: ProviderEntry[] = [
  { id: "provider-primary", name: "Primary fixture", kind: "openai-compatible", base_url: "https://llm.example.com/v1", model: "fixture-large", stream: true, active: true },
  { id: "provider-fast", name: "Fast fixture", kind: "openai-compatible", base_url: "https://llm.example.com/v1", model: "fixture-small", stream: false, active: false },
];

const view = (overrides: Partial<ProvidersView> = {}): ProvidersView => ({
  status: "ready",
  days: 30,
  providers: PROVIDERS,
  usage: THIRTY_DAY_ROWS,
  ...overrides,
});

const renderUsage = (overrides: Partial<ProvidersView> = {}, props: Partial<ComponentProps<typeof ProviderUsage>> = {}) =>
  render(<ProviderUsage onSelectWindow={() => {}} state={view(overrides)} t={t} {...props} />);

const styleOf = (screen: Screen, id: string, hidden = false) =>
  StyleSheet.flatten(screen.getByTestId(id, hidden ? { includeHiddenElements: true } : undefined).props.style) as ViewStyle;

function foldValue(rows: UsageRow[], key: TileKey): string {
  const totals = summarizeUsage(rows);
  if (key === "spend") return `$${totals.cost.toFixed(3)}`;
  if (key === "tokens") return formatTokenCount(totals.tokens);
  if (key === "cache") return cacheRateLabel(totals.cacheStatus, totals.cacheEligible > 0 ? totals.cacheRead / totals.cacheEligible : null);
  return String(totals.tasks);
}

const tileValue = (screen: Screen, key: TileKey, rows: UsageRow[]) =>
  String(within(screen.getByTestId(`tile:${key}`)).getByText(foldValue(rows, key)).props.children);

function focusedProps(): Record<string, unknown> | undefined {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  return (call?.[0] as { current?: { props?: Record<string, unknown> } } | undefined)?.current?.props;
}

beforeEach(() => {
  jest.clearAllMocks();
  systemScheme.mockReturnValue("dark");
});

describe("KIN-MOBILE-001 R6 provider/usage screen & first open", () => {
  it("KIN-MOBILE-001 R6: switching 7/30/90 window redraws shared formatter numbers and updates selection", async () => {
    const onSelectWindow = jest.fn();
    const screen = await renderUsage({}, { onSelectWindow });
    for (const key of TILE_KEYS) expect(tileValue(screen, key, THIRTY_DAY_ROWS)).toBe(foldValue(THIRTY_DAY_ROWS, key));
    expect(screen.getByTestId("usage-window:30").props.accessibilityState?.selected).toBe(true);

    await fireEvent.press(screen.getByTestId("usage-window:90"));
    expect(onSelectWindow).toHaveBeenCalledWith(90);

    await screen.rerender(<ProviderUsage onSelectWindow={onSelectWindow} state={view({ days: 90, usage: NINETY_DAY_ROWS })} t={t} />);
    for (const key of TILE_KEYS) {
      const next = foldValue(NINETY_DAY_ROWS, key);
      expect(next).not.toBe(foldValue(THIRTY_DAY_ROWS, key));
      expect(tileValue(screen, key, NINETY_DAY_ROWS)).toBe(next);
    }
    expect(screen.getByTestId("usage-window:90").props.accessibilityState?.selected).toBe(true);
  });

  it("KIN-MOBILE-001 R6: empty device and quiet ready states distinguish wording without zeros", async () => {
    const device = await renderUsage({ status: "empty", providers: [], usage: [] });
    expect(device.getByText("agents.emptyUsageDevice")).toBeTruthy();
    expect(device.queryByText("agents.emptyUsage")).toBeNull();
    expect(device.getByText("agents.emptyUsageHint")).toBeTruthy();
    expect(device.queryAllByText(/^\$0\.00/)).toHaveLength(0);
    expect(device.queryAllByTestId(/^tile:/)).toHaveLength(0);

    const quiet = await renderUsage({ status: "ready", usage: [] });
    expect(quiet.getByText("Primary fixture")).toBeTruthy();
    expect(quiet.getByText("agents.emptyUsage")).toBeTruthy();
    expect(quiet.queryByText("agents.emptyUsageDevice")).toBeNull();
    for (const key of TILE_KEYS) expect(within(quiet.getByTestId(`tile:${key}`)).getByText("—")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R6: failed/offline stale keeps tiles; expired/first failures clear tiles; device offline names device", async () => {
    const onRefresh = jest.fn();
    const stale = await renderUsage({ status: "failed", error: { reason: "unreachable", stale: true } }, { onRefresh });
    for (const key of TILE_KEYS) expect(tileValue(stale, key, THIRTY_DAY_ROWS)).toBe(foldValue(THIRTY_DAY_ROWS, key));
    expect(stale.getByText("agents.intervalFailed")).toBeTruthy();
    await fireEvent.press(stale.getByTestId("usage-retry"));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const offlineStale = await renderUsage({ status: "offline", error: { reason: "unreachable", stale: true } });
    for (const key of TILE_KEYS) expect(tileValue(offlineStale, key, THIRTY_DAY_ROWS)).toBe(foldValue(THIRTY_DAY_ROWS, key));
    expect(offlineStale.getByText("settings.disconnected")).toBeTruthy();

    for (const [status, reason, expected] of [
      ["failed", "expired", "pairing.expired"],
      ["failed", "rejected", "pairing.rejected"],
      ["offline", "unreachable", "pairing.unreachable"],
      ["offline", "offline", "pairing.deviceOffline"],
    ] as const) {
      const screen = await renderUsage({ status, providers: [], usage: [], error: { reason, stale: false } }, { onRefresh });
      expect(screen.getByText(expected)).toBeTruthy();
      expect(screen.queryAllByTestId(/^tile:/)).toHaveLength(0);
      expect(screen.queryAllByText(/^\$/)).toHaveLength(0);
      if (reason === "offline") {
        expect(screen.queryByText("pairing.unreachable")).toBeNull();
        expect(screen.queryByText("pairing.nodeUnreachable")).toBeNull();
      }
      if (status === "offline") expect(screen.queryByText("settings.disconnected")).toBeNull();
    }
  });

  it("KIN-MOBILE-001 R6: read-only providers, 44pt touch targets, close callback, and degraded providerListError", async () => {
    const onClose = jest.fn();
    const screen = await renderUsage(
      { status: "failed", error: { reason: "rejected", stale: true } },
      { onClose, onRefresh: () => {} },
    );
    const active = screen.getByTestId("provider:provider-primary");
    expect(within(active).getByText("Primary fixture")).toBeTruthy();
    expect(within(active).getByText("fixture-large · openai-compatible")).toBeTruthy();
    expect(within(active).getByText("settings.provider.activeBadge")).toBeTruthy();
    const inactive = screen.getByTestId("provider:provider-fast");
    expect(within(inactive).getByText("Fast fixture")).toBeTruthy();
    expect(within(inactive).queryByText("settings.provider.activeBadge")).toBeNull();
    for (const action of ["edit", "use", "delete"]) expect(screen.queryByText(`settings.provider.${action}`)).toBeNull();

    for (const id of ["usage-window:7", "usage-window:30", "usage-window:90", "usage-close", "usage-retry"]) {
      expect(styleOf(screen, id).minHeight ?? 0).toBeGreaterThanOrEqual(44);
      expect(styleOf(screen, id).minWidth ?? 0).toBeGreaterThanOrEqual(44);
    }
    await fireEvent.press(screen.getByTestId("usage-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect((await renderUsage()).queryByTestId("usage-close")).toBeNull();

    const degraded = await renderUsage({ status: "ready", providers: [], providerListError: { reason: "rejected", stale: false } });
    for (const key of TILE_KEYS) expect(tileValue(degraded, key, THIRTY_DAY_ROWS)).toBe(foldValue(THIRTY_DAY_ROWS, key));
    expect(degraded.getByTestId("usage-provider-list-error")).toBeTruthy();
    expect(degraded.getByText("usage.providerListUnavailable")).toBeTruthy();
    expect(degraded.queryByTestId("usage-retry")).toBeNull();

    const partial = await renderUsage({ providerListError: { reason: "rejected", stale: true } });
    expect(partial.getByTestId("provider:provider-primary")).toBeTruthy();
    expect(partial.getByTestId("usage-provider-list-error")).toBeTruthy();

    const wholeFail = await renderUsage({ status: "failed", error: { reason: "rejected", stale: false } }, { onRefresh: () => {} });
    expect(wholeFail.getByTestId("usage-retry")).toBeTruthy();
    expect(wholeFail.queryByTestId("usage-provider-list-error")).toBeNull();
  });

  it("KIN-MOBILE-001 R6: first-open skeleton accessibility, close/scrim/focus, and refresh keeps rows", async () => {
    const first = { status: "loading" as const, days: 30 as const, providers: [], usage: [] };
    const screen = await renderUsage(first, { onClose: () => {} });
    const skeleton = screen.getByTestId("usage-skeleton");
    expect(skeleton.props.accessible).toBe(true);
    expect(skeleton.props.accessibilityLabel).toBe("usage.loading");
    expect(screen.getAllByLabelText("usage.loading")).toHaveLength(1);
    expect(screen.getAllByTestId("usage-skeleton-tile")).toHaveLength(4);
    expect(screen.queryByTestId("usage-skeleton-bar")).toBeNull();
    expect(screen.getAllByTestId("usage-skeleton-bar", { includeHiddenElements: true })).toHaveLength(3);
    expect(screen.queryByText("usage.loading")).toBeNull();
    expect(screen.getByTestId("usage-close").props.accessibilityState?.disabled).not.toBe(true);
    for (const days of [7, 30, 90]) expect(screen.getByTestId(`usage-window:${days}`)).toBeTruthy();
    expect(screen.queryByTestId("usage-skeleton-rows")).toBeNull();
    expect(screen.getByTestId("usage-skeleton-rows", { includeHiddenElements: true }).props.importantForAccessibility).toBe("no-hide-descendants");
    for (const bar of screen.getAllByTestId("usage-skeleton-bar", { includeHiddenElements: true })) {
      expect(bar.props.accessibilityLabel).toBeUndefined();
      expect(bar.props.accessibilityRole).toBeUndefined();
      expect(bar.props.accessible).not.toBe(true);
    }

    const localized = await renderUsage(first, { t: realT });
    expect(localized.getByTestId("usage-skeleton").props.accessibilityLabel).toBe(realT("usage.loading"));
    expect(localized.queryByText(realT("usage.loading"))).toBeNull();
    expect(focusMock).not.toHaveBeenCalled();

    const onClose = jest.fn();
    const sheet = await render(<ProviderUsageSheet onClose={onClose} onSelectWindow={() => {}} state={first} t={t} visible />);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedProps()).toMatchObject({ testID: "usage-title", accessibilityRole: "header" });
    await fireEvent.press(sheet.getByTestId("usage-close"));
    await fireEvent.press(sheet.getByTestId("usage-sheet-scrim", { includeHiddenElements: true }));
    expect(onClose).toHaveBeenCalledTimes(2);

    const refreshing = await renderUsage({ status: "loading", providers: [PROVIDERS[0]!], usage: [row()] });
    expect(refreshing.queryByTestId("usage-skeleton")).toBeNull();
    expect(refreshing.getByTestId("tile:spend")).toBeTruthy();
  });
});

describe("KIN-MOBILE-002 R6 usage sheet visual", () => {
  it("KIN-MOBILE-002 R6: agent identity dots, proportional bars, tabular amounts, and segmented control", async () => {
    const onSelectWindow = jest.fn();
    const screen = await renderUsage({ providers: [PROVIDERS[0]!], usage: VISUAL_ROWS }, { onSelectWindow });
    expect(screen.getAllByTestId(/^usage-agent:/).map((n) => n.props.testID)).toEqual([
      "usage-agent:claude-code",
      "usage-agent:codex",
      "usage-agent:planner",
    ]);
    expect(styleOf(screen, "usage-agent-dot:claude-code", true).backgroundColor).toBe(palette.dark.agentClaude);
    expect(styleOf(screen, "usage-agent-dot:codex", true).backgroundColor).toBe(palette.dark.agentCodex);
    expect(styleOf(screen, "usage-agent-dot:planner", true).backgroundColor).toBe(palette.dark.blue);

    const amountStyle = StyleSheet.flatten(within(screen.getByTestId("usage-agent:claude-code")).getByText("$30.000").props.style) as TextStyle;
    expect(amountStyle.fontVariant).toContain("tabular-nums");
    expect(amountStyle.textAlign).toBe("right");

    expect(styleOf(screen, "usage-agent-bar:claude-code").width).toBe("75%");
    expect(styleOf(screen, "usage-agent-bar:codex").width).toBe("25%");
    expect(styleOf(screen, "usage-agent-bar:planner").width).toBe("0%");
    expect(within(screen.getByTestId("usage-agent:claude-code")).getByText("75% · chat.progress.input 1.0k · chat.progress.output 500")).toBeTruthy();
    expect(screen.getByTestId("usage-window-total").props.children).toBe("usage.spend $40.000 · usage.tokens 5.0k");

    const segments = within(screen.getByTestId("usage-window-control")).getAllByTestId(/^usage-window:/);
    expect(segments.map((n) => n.props.testID)).toEqual(["usage-window:7", "usage-window:30", "usage-window:90"]);
    expect(styleOf(screen, "usage-window:30").backgroundColor).toBe(palette.dark.elevated);
    expect(styleOf(screen, "usage-window:7").backgroundColor).toBeUndefined();
    expect(styleOf(screen, "usage-window:30").minHeight).toBeGreaterThanOrEqual(44);
    await fireEvent.press(screen.getByTestId("usage-window:7"));
    await fireEvent.press(screen.getByTestId("usage-window:90"));
    expect(onSelectWindow).toHaveBeenLastCalledWith(90);

    const localized = await renderUsage({ providers: [PROVIDERS[0]!], usage: VISUAL_ROWS }, { t: realT });
    const claude = localized.getByTestId("usage-agent:claude-code");
    expect(within(claude).getByText(/输入/)).toBeTruthy();
    expect(within(claude).getByText(/输出/)).toBeTruthy();
    expect(localized.queryByText(/progress\.(input|output)/)).toBeNull();
  });

  it.each(["dark", "light"] as const)("KIN-MOBILE-002 R6: %s tokens paint controls, bars, and sheet corner/grabber", async (scheme) => {
    systemScheme.mockReturnValue(scheme);
    const screen = await renderUsage({ providers: [PROVIDERS[0]!], usage: VISUAL_ROWS });
    expect(styleOf(screen, "usage-window:30").backgroundColor).toBe(palette[scheme].elevated);
    expect(styleOf(screen, "usage-agent-track:codex").backgroundColor).toBe(palette[scheme].fill);
    expect(styleOf(screen, "usage-agent-dot:codex", true).backgroundColor).toBe(palette[scheme].agentCodex);
    expect(styleOf(screen, "usage-agent-bar:codex").backgroundColor).toBe(palette[scheme].agentCodex);
    expect((StyleSheet.flatten(within(screen.getByTestId("usage-agent:codex")).getByText("codex").props.style) as TextStyle).color).toBe(palette[scheme].text);

    if (scheme === "dark") {
      const sheet = await render(<ProviderUsageSheet onClose={() => {}} onSelectWindow={() => {}} state={view({ providers: [PROVIDERS[0]!], usage: VISUAL_ROWS })} t={t} visible />);
      expect(radius.sheet).toBe(20);
      expect(styleOf(sheet, "usage-card")).toMatchObject({ borderTopLeftRadius: 20, borderTopRightRadius: 20 });
      expect(styleOf(sheet, "usage-drag-handle", true)).toMatchObject({ height: 44, alignItems: "center", justifyContent: "center" });
      expect(sheet.getByTestId("usage-drag-bar", { includeHiddenElements: true })).toBeTruthy();
    }
  });
});

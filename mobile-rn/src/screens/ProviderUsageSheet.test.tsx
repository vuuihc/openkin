import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { StrictMode } from "react";
import { AccessibilityInfo, StyleSheet } from "react-native";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { GLASS_FALLBACK } from "../native/glass";
import type { ProviderEntry, ProvidersView, UsageRow } from "../providers/providersModel";
import ConversationScreen from "./ConversationScreen";
import ProviderUsageSheet from "./ProviderUsageSheet";
import { SHEET_DISMISS_DISTANCE } from "./sheetDrag";

const mockSetItem = jest.fn(async (): Promise<void> => {});
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: (...args: unknown[]) => mockSetItem(...(args as [])),
  deleteItemAsync: jest.fn(async () => {}),
}));

const isReduceTransparencyEnabled = jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled");
const addEventListener = jest.spyOn(AccessibilityInfo, "addEventListener");

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token";

const PROVIDER: ProviderEntry = {
  id: "provider-primary",
  name: "Primary fixture",
  kind: "openai-compatible",
  base_url: "https://llm.example.com/v1",
  model: "fixture-large",
  stream: true,
  active: true,
};

const usageRow = (overrides: Partial<UsageRow> = {}): UsageRow => ({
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

const VIEW: ProvidersView = { status: "ready", days: 30, providers: [PROVIDER], usage: [usageRow()] };
const TASK = { id: TASK_ID, title: "A conversation", agent: "kin", cwd: "/work", prompt: "hello", model: "model-x", status: "succeeded", tokens_in: 0, tokens_out: 0, created_at: 1, event_epoch: 0 };
const HISTORY = [
  { task_id: TASK_ID, event_epoch: 0, seq: 1, ts: 1_001, type: "message", payload: { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } } },
  { task_id: TASK_ID, event_epoch: 0, seq: 2, ts: 1_002, type: "message", payload: { speaker: "kin", content: "all green", visibility: { user: true, task: true } } },
];

type Screen = Awaited<ReturnType<typeof render>>;
type Reply = { status?: number; body: unknown };
type Router = (url: string, init: RequestInit) => Reply | Promise<Reply>;
type Call = { url: string; init: RequestInit };

const unhandledRejections: unknown[] = [];
const recordRejection = (reason: unknown) => unhandledRejections.push(reason);
beforeAll(() => {
  process.on("unhandledRejection", recordRejection);
});
afterAll(() => {
  process.off("unhandledRejection", recordRejection);
});

beforeEach(() => {
  unhandledRejections.length = 0;
  mockSetItem.mockClear();
  isReduceTransparencyEnabled.mockResolvedValue(false);
  addEventListener.mockImplementation(() => ({ remove: jest.fn() }) as never);
});

afterEach(() => {
  jest.clearAllMocks();
});

async function renderSheet(visible = true, wrapper?: typeof StrictMode) {
  const onClose = jest.fn();
  const screen = await render(
    <ProviderUsageSheet onClose={onClose} onRefresh={jest.fn()} onSelectWindow={jest.fn()} state={VIEW} t={t} visible={visible} />,
    wrapper ? { wrapper } : undefined,
  );
  return { screen, onClose };
}

function cardTranslateY(screen: Screen): number {
  const style = StyleSheet.flatten(screen.getByTestId("usage-card").props.style) as { transform?: { translateY: number }[] };
  return style.transform?.[0]?.translateY ?? Number.NaN;
}

async function drag(screen: Screen, from: number, to: number, event: "responderRelease" | "responderTerminate" = "responderRelease") {
  const handle = screen.getByTestId("usage-drag-handle", { includeHiddenElements: true });
  await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: from } });
  await fireEvent(handle, "responderMove", { nativeEvent: { pageY: to } });
  await fireEvent(handle, event, { nativeEvent: { pageY: to } });
}

function routedFetch(route: Router): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input, init ?? {});
    const status = reply.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => reply.body } as unknown as Response;
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

const storedSession = (): Promise<Session | null> => Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });

function usageRouter(providers: ProviderEntry[] = [PROVIDER], usage: UsageRow[] = [usageRow()], providersHold?: Promise<Reply>): Router {
  return (url) => {
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}/events`) return { body: HISTORY };
    if (url === `${ORIGIN}/api/tasks/${TASK_ID}`) return { body: TASK };
    if (url === `${ORIGIN}/api/approvals?status=pending` || url === `${ORIGIN}/api/user-questions?status=pending`) return { body: [] };
    if (url === `${ORIGIN}/api/providers`) return providersHold ?? { body: { active_id: providers[0]?.id ?? "", providers } };
    if (url.startsWith(`${ORIGIN}/api/usage/summary`)) return { body: usage };
    throw new Error(`unexpected request: ${url}`);
  };
}

async function settledConversation(fetchImpl: typeof fetch, readSessionImpl = storedSession) {
  const screen = await render(<ConversationScreen fetchImpl={fetchImpl} onBack={jest.fn()} readSessionImpl={readSessionImpl} taskId={TASK_ID} />);
  if (readSessionImpl === storedSession) {
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await waitFor(() => expect(screen.queryByText(t("inbox.loading"))).toBeNull());
  }
  return screen;
}

describe("KIN-MOBILE-001 R6/§7 ProviderUsageSheet dismiss & glass", () => {
  it("KIN-MOBILE-001 R6: pull-down thresholds, finger tracking, cancel, reopen reset, and 44pt handle", async () => {
    const past = await renderSheet();
    await drag(past.screen, 300, 300 + SHEET_DISMISS_DISTANCE + 24);
    expect(past.onClose).toHaveBeenCalledTimes(1);

    const short = await renderSheet();
    await drag(short.screen, 300, 300 + SHEET_DISMISS_DISTANCE - 24);
    expect(short.onClose).not.toHaveBeenCalled();
    expect(short.screen.getByTestId("usage-card")).toBeTruthy();

    const upward = await renderSheet();
    await drag(upward.screen, 500, 120);
    expect(upward.onClose).not.toHaveBeenCalled();

    const cancelled = await renderSheet();
    const far = 300 + SHEET_DISMISS_DISTANCE + 40;
    await drag(cancelled.screen, 300, far, "responderTerminate");
    expect(cardTranslateY(cancelled.screen)).toBe(0);
    expect(cancelled.onClose).not.toHaveBeenCalled();
    await fireEvent(cancelled.screen.getByTestId("usage-drag-handle", { includeHiddenElements: true }), "responderRelease", { nativeEvent: { pageY: far } });
    expect(cancelled.onClose).not.toHaveBeenCalled();

    const track = await renderSheet();
    const handle = track.screen.getByTestId("usage-drag-handle", { includeHiddenElements: true });
    await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: 300 } });
    await fireEvent(handle, "responderMove", { nativeEvent: { pageY: 420 } });
    expect(cardTranslateY(track.screen)).toBe(120);
    await track.screen.rerender(<ProviderUsageSheet onClose={track.onClose} onRefresh={jest.fn()} onSelectWindow={jest.fn()} state={VIEW} t={t} visible={false} />);
    await track.screen.rerender(<ProviderUsageSheet onClose={track.onClose} onRefresh={jest.fn()} onSelectWindow={jest.fn()} state={VIEW} t={t} visible />);
    expect(cardTranslateY(track.screen)).toBe(0);

    expect(StyleSheet.flatten(handle.props.style).height).toBeGreaterThanOrEqual(44);
    expect(handle.props.onStartShouldSetResponder?.()).toBe(true);
    expect(handle.props.accessibilityElementsHidden).toBe(true);
    expect(handle.props.importantForAccessibility).toBe("no-hide-descendants");
    expect(StyleSheet.flatten(track.screen.getByTestId("usage-drag-bar", { includeHiddenElements: true }).props.style)).toMatchObject({ width: 36, height: 5 });

    const byBtn = await renderSheet();
    await fireEvent.press(byBtn.screen.getByTestId("usage-close"));
    expect(byBtn.onClose).toHaveBeenCalledTimes(1);
    const byScrim = await renderSheet();
    await fireEvent.press(byScrim.screen.getByTestId("usage-sheet-scrim", { includeHiddenElements: true }));
    expect(byScrim.onClose).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §7: blur default, reduce transparency toggle, unmount cleanup, and StrictMode stale drop", async () => {
    const { screen } = await renderSheet();
    expect(screen.getByTestId("glass-blur")).toBeTruthy();
    expect(screen.queryByTestId("glass-opaque")).toBeNull();
    expect((StyleSheet.flatten(screen.getByTestId("usage-card").props.style) as { backgroundColor?: string }).backgroundColor ?? "transparent").toBe("transparent");
    expect((StyleSheet.flatten(screen.getByTestId("provider-usage-screen").props.style) as { backgroundColor?: string }).backgroundColor).toBeUndefined();

    const listeners = addEventListener.mock.calls.map((c) => c[1] as unknown as (enabled: boolean) => void);
    const subs = addEventListener.mock.results.map((r) => r.value as unknown as { remove: jest.Mock });
    await act(async () => { listeners.forEach((l) => l(true)); });
    expect(screen.getByTestId("glass-opaque")).toBeTruthy();
    await act(async () => { listeners.forEach((l) => l(false)); });
    expect(screen.getByTestId("glass-blur")).toBeTruthy();
    await screen.unmount();
    subs.forEach((s) => expect(s.remove).toHaveBeenCalledTimes(1));

    isReduceTransparencyEnabled.mockResolvedValue(true);
    const opaque = await renderSheet();
    await waitFor(() => expect(opaque.screen.getByTestId("glass-opaque")).toBeTruthy());
    expect((StyleSheet.flatten(opaque.screen.getByTestId("usage-card").props.style) as { backgroundColor?: string }).backgroundColor).toBe(GLASS_FALLBACK.light);
    expect((StyleSheet.flatten(opaque.screen.getByTestId("glass-opaque").props.style) as { backgroundColor?: string }).backgroundColor).toBe(GLASS_FALLBACK.light);
    await opaque.screen.unmount();

    isReduceTransparencyEnabled.mockRejectedValue(new Error("unavailable"));
    const fallback = await renderSheet();
    await waitFor(() => expect(fallback.screen.getByTestId("glass-blur")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandledRejections).toEqual([]);
    await fallback.screen.unmount();

    const answers: Array<(enabled: boolean) => void> = [];
    isReduceTransparencyEnabled.mockImplementation(() => new Promise<boolean>((r) => { answers.push(r); }));
    const errors: unknown[][] = [];
    const errSpy = jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args); });
    try {
      const stale = await renderSheet();
      await stale.screen.unmount();
      await act(async () => { answers.forEach((a) => a(true)); await Promise.resolve(); });
      expect(errors).toEqual([]);
      expect(unhandledRejections).toEqual([]);

      answers.length = 0;
      const strict = await renderSheet(true, StrictMode);
      const replayed = answers.slice(0, -2);
      expect(replayed.length).toBeGreaterThan(0);
      await act(async () => { answers.slice(-2).forEach((a) => a(false)); await Promise.resolve(); });
      await act(async () => { replayed.forEach((a) => a(true)); await Promise.resolve(); });
      expect(strict.screen.getByTestId("glass-blur")).toBeTruthy();
      expect(strict.screen.queryByTestId("glass-opaque")).toBeNull();
    } finally {
      errSpy.mockRestore();
    }
  });
});

describe("KIN-MOBILE-001 R6 sheet mounted in ConversationScreen", () => {
  it("KIN-MOBILE-001 R6: opens lazily, preserves window choice without storage, and returns cleanly", async () => {
    const { fetchImpl, calls } = routedFetch(usageRouter());
    const screen = await settledConversation(fetchImpl);
    expect(calls.filter((c) => c.url === `${ORIGIN}/api/providers`)).toHaveLength(0);

    const entry = screen.getByTestId("conversation:usage");
    expect(entry.props.accessibilityLabel).toBe(t("usage.openPhone"));
    expect(entry.props.accessibilityRole).toBe("button");
    expect(StyleSheet.flatten(entry.props.style).minHeight ?? 0).toBeGreaterThanOrEqual(44);
    expect(StyleSheet.flatten(entry.props.style).minWidth ?? 0).toBeGreaterThanOrEqual(44);

    await fireEvent.press(entry);
    await waitFor(() => expect(screen.getByTestId("provider-usage-screen")).toBeTruthy());
    expect(calls.filter((c) => c.url === `${ORIGIN}/api/providers`)).toHaveLength(1);
    expect(screen.getByText("all green")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("usage-window:30").props.accessibilityState?.selected).toBe(true));

    await fireEvent.press(screen.getByTestId("usage-window:7"));
    await waitFor(() => expect(screen.getByTestId("usage-window:7").props.accessibilityState?.selected).toBe(true));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("?days=7"))).toHaveLength(1));

    await fireEvent.press(screen.getByTestId("usage-close"));
    await waitFor(() => expect(screen.queryByTestId("provider-usage-screen")).toBeNull());
    expect(calls.filter((c) => c.url === `${ORIGIN}/api/tasks/${TASK_ID}/events`)).toHaveLength(1);

    await fireEvent.press(screen.getByTestId("conversation:usage"));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("?days=7"))).toHaveLength(2));
    expect(screen.getByTestId("usage-window:7").props.accessibilityState?.selected).toBe(true);
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R6: no session hides entry; empty device shows empty text; close or unmount aborts in-flight read", async () => {
    const noSess = routedFetch(usageRouter());
    const unpaired = await settledConversation(noSess.fetchImpl, () => Promise.resolve(null));
    await waitFor(() => expect(unpaired.getByText(t("pairing.expired"))).toBeTruthy());
    expect(unpaired.queryByTestId("conversation:usage")).toBeNull();
    expect(noSess.calls.filter((c) => c.url === `${ORIGIN}/api/providers`)).toHaveLength(0);

    const empty = await settledConversation(routedFetch(usageRouter([], [])).fetchImpl);
    await fireEvent.press(empty.getByTestId("conversation:usage"));
    await waitFor(() => expect(empty.getByText(t("agents.emptyUsageDevice"))).toBeTruthy());
    expect(empty.getByText(t("agents.emptyUsageHint"))).toBeTruthy();
    expect(empty.queryAllByTestId(/^tile:/)).toHaveLength(0);

    for (const action of ["close", "unmount"] as const) {
      let release!: () => void;
      const held = new Promise<Reply>((r) => { release = () => r({ body: { active_id: PROVIDER.id, providers: [PROVIDER] } }); });
      const { fetchImpl, calls } = routedFetch(usageRouter([PROVIDER], [usageRow()], held));
      const screen = await settledConversation(fetchImpl);
      await fireEvent.press(screen.getByTestId("conversation:usage"));
      await waitFor(() => expect(calls.find((c) => c.url === `${ORIGIN}/api/providers`)).toBeDefined());
      const signal = calls.find((c) => c.url === `${ORIGIN}/api/providers`)?.init.signal;
      expect(signal?.aborted).toBe(false);
      if (action === "close") {
        await fireEvent.press(screen.getByTestId("usage-close"));
        await waitFor(() => expect(screen.queryByTestId("provider-usage-screen")).toBeNull());
      } else {
        await screen.unmount();
      }
      expect(signal?.aborted).toBe(true);
      await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
      if (action === "close") expect(screen.queryByText("Primary fixture")).toBeNull();
    }
  });
});

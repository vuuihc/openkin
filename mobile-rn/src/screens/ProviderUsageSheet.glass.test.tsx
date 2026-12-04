import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react-native";
import { StrictMode } from "react";
import { AccessibilityInfo, StyleSheet } from "react-native";
import { t } from "../i18n";
import { GLASS_FALLBACK } from "../native/glass";
import type {
  ProviderEntry,
  ProvidersView,
  UsageRow,
} from "../providers/providersModel";
import ProviderUsageSheet from "./ProviderUsageSheet";
import { SHEET_DISMISS_DISTANCE } from "./sheetDrag";

const PROVIDER: ProviderEntry = {
  id: "provider-primary",
  name: "Primary provider",
  kind: "openai-compatible",
  base_url: "https://llm.example.com/v1",
  model: "primary-large",
  stream: true,
  active: true,
};

function usageRow(overrides: Partial<UsageRow> = {}): UsageRow {
  return {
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
  };
}

/** A ready view with one provider and one usage row: the resting sheet. */
const VIEW: ProvidersView = {
  status: "ready",
  days: 30,
  providers: [PROVIDER],
  usage: [usageRow()],
};

const isReduceTransparencyEnabled = jest.spyOn(
  AccessibilityInfo,
  "isReduceTransparencyEnabled",
);
const addEventListener = jest.spyOn(AccessibilityInfo, "addEventListener");

/** One live `reduceTransparencyChanged` handler per registered reader. */
type TransparencyListener = (enabled: boolean) => void;

/** The remove handle the platform handed back for one registration. */
type TransparencySubscription = { remove: jest.Mock };

function transparencyListeners(): TransparencyListener[] {
  return addEventListener.mock.calls.map(
    (call) => call[1] as unknown as TransparencyListener,
  );
}

function transparencySubscriptions(): TransparencySubscription[] {
  return addEventListener.mock.results.map(
    (result) => result.value as unknown as TransparencySubscription,
  );
}

const unhandledRejections: unknown[] = [];
function recordUnhandledRejection(reason: unknown) {
  unhandledRejections.push(reason);
}

beforeAll(() => {
  process.on("unhandledRejection", recordUnhandledRejection);
});
afterAll(() => {
  process.off("unhandledRejection", recordUnhandledRejection);
});

beforeEach(() => {
  unhandledRejections.length = 0;
  isReduceTransparencyEnabled.mockResolvedValue(false);
  addEventListener.mockImplementation(() => ({ remove: jest.fn() }) as never);
});

afterEach(() => {
  jest.clearAllMocks();
});

async function renderSheet() {
  const onClose = jest.fn();
  const screen = await render(
    <ProviderUsageSheet
      onClose={onClose}
      onRefresh={jest.fn()}
      onSelectWindow={jest.fn()}
      state={VIEW}
      t={t}
      visible
    />,
  );
  return { screen, onClose };
}

describe("KIN-MOBILE-001 §7 provider/usage sheet glass", () => {
  it("KIN-MOBILE-001 §7: the usage sheet draws a glass surface over the conversation", async () => {
    const { screen } = await renderSheet();

    const card = screen.getByTestId("usage-card");
    expect(screen.getByTestId("glass-blur")).toBeTruthy();
    expect(screen.queryByTestId("glass-opaque")).toBeNull();

    const cardStyle = StyleSheet.flatten(card.props.style) as {
      backgroundColor?: string;
    };
    expect(cardStyle.backgroundColor ?? "transparent").toBe("transparent");

    const hostedStyle = StyleSheet.flatten(
      screen.getByTestId("provider-usage-screen").props.style,
    ) as { backgroundColor?: string };
    expect(hostedStyle.backgroundColor).toBeUndefined();
  });

  it("KIN-MOBILE-001 §7: reduce transparency swaps the blur for an opaque surface", async () => {
    isReduceTransparencyEnabled.mockResolvedValue(true);
    const { screen } = await renderSheet();

    // The asynchronous platform answer lands after the first paint.
    await waitFor(() => expect(screen.getByTestId("glass-opaque")).toBeTruthy());
    expect(screen.queryByTestId("glass-blur")).toBeNull();

    const cardStyle = StyleSheet.flatten(
      screen.getByTestId("usage-card").props.style,
    ) as { backgroundColor?: string };
    expect(cardStyle.backgroundColor).toBe(GLASS_FALLBACK.light);
    const opaqueStyle = StyleSheet.flatten(
      screen.getByTestId("glass-opaque").props.style,
    ) as { backgroundColor?: string };
    expect(opaqueStyle.backgroundColor).toBe(GLASS_FALLBACK.light);
  });

  it("KIN-MOBILE-001 §7: a live preference change swaps the surface and unmount stops listening", async () => {
    const { screen } = await renderSheet();
    const listeners = transparencyListeners();
    const subscriptions = transparencySubscriptions();

    expect(listeners.length).toBeGreaterThan(0);
    expect(subscriptions.length).toBe(listeners.length);
    expect(screen.getByTestId("glass-blur")).toBeTruthy();

    await act(async () => {
      listeners.forEach((listener) => listener(true));
    });
    expect(screen.getByTestId("glass-opaque")).toBeTruthy();
    expect(screen.queryByTestId("glass-blur")).toBeNull();

    // And turning it back off restores the blur.
    await act(async () => {
      listeners.forEach((listener) => listener(false));
    });
    expect(screen.getByTestId("glass-blur")).toBeTruthy();
    expect(screen.queryByTestId("glass-opaque")).toBeNull();

    await screen.unmount();

    subscriptions.forEach((subscription) =>
      expect(subscription.remove).toHaveBeenCalledTimes(1),
    );
  });

  it("KIN-MOBILE-001 §7: a platform that cannot answer keeps the blur", async () => {
    isReduceTransparencyEnabled.mockRejectedValue(
      new Error("accessibility info unavailable"),
    );
    const { screen } = await renderSheet();

    await waitFor(() => expect(screen.getByTestId("glass-blur")).toBeTruthy());
    expect(screen.queryByTestId("glass-opaque")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(unhandledRejections).toEqual([]);
  });

  it("KIN-MOBILE-001 §7: an answer that lands after the sheet closed is dropped", async () => {
    const answers: Array<(enabled: boolean) => void> = [];
    isReduceTransparencyEnabled.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
    );
    const { screen } = await renderSheet();
    expect(screen.getByTestId("glass-blur")).toBeTruthy();

    const errors: unknown[][] = [];
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        errors.push(args);
      });
    try {
      await screen.unmount();
      await act(async () => {
        answers.forEach((answer) => answer(true));
        await Promise.resolve();
      });
      expect(errors).toEqual([]);
      expect(unhandledRejections).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("KIN-MOBILE-001 §7: an answer from a replaced registration cannot repaint the sheet", async () => {
    const answers: Array<(enabled: boolean) => void> = [];
    isReduceTransparencyEnabled.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
    );
    const onClose = jest.fn();
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      const screen = await render(
        <ProviderUsageSheet
          onClose={onClose}
          onRefresh={jest.fn()}
          onSelectWindow={jest.fn()}
          state={VIEW}
          t={t}
          visible
        />,
        { wrapper: StrictMode },
      );

      const replayed = answers.slice(0, -2);
      expect(replayed.length).toBeGreaterThan(0);

      // The live generation answers first: the sheet keeps the default blur.
      await act(async () => {
        answers.slice(-2).forEach((answer) => answer(false));
        await Promise.resolve();
      });
      expect(screen.getByTestId("glass-blur")).toBeTruthy();

      await act(async () => {
        replayed.forEach((answer) => answer(true));
        await Promise.resolve();
      });
      expect(screen.getByTestId("glass-blur")).toBeTruthy();
      expect(screen.queryByTestId("glass-opaque")).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("KIN-MOBILE-001 §7: the glass sheet still dismisses three ways", async () => {
    const byScrim = await renderSheet();
    await fireEvent.press(
      byScrim.screen.getByTestId("usage-sheet-scrim", {
        includeHiddenElements: true,
      }),
    );
    expect(byScrim.onClose).toHaveBeenCalledTimes(1);

    const byDrag = await renderSheet();
    const handle = byDrag.screen.getByTestId("usage-drag-handle", {
      includeHiddenElements: true,
    });
    const from = 300;
    const to = from + SHEET_DISMISS_DISTANCE + 24;
    await fireEvent(handle, "responderGrant", { nativeEvent: { pageY: from } });
    await fireEvent(handle, "responderMove", { nativeEvent: { pageY: to } });
    await fireEvent(handle, "responderRelease", { nativeEvent: { pageY: to } });
    expect(byDrag.onClose).toHaveBeenCalledTimes(1);

    const byButton = await renderSheet();
    await fireEvent.press(byButton.screen.getByTestId("usage-close"));
    expect(byButton.onClose).toHaveBeenCalledTimes(1);
  });
});

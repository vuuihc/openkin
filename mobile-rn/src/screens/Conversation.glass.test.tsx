import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import {
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import { Children, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, FlatList, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { t } from "../i18n";
import { GLASS_FALLBACK } from "../native/glass";
import {
  HEADER_ROW_HEIGHT,
  headerTopInset,
  headerTotalHeight,
} from "../native/insets";
import type { ProvidersView } from "../providers/providersModel";
import type { ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

const TASK_ID = "task-glass";

const EMPTY_USAGE: ProvidersView = {
  status: "empty",
  days: 30,
  providers: [],
  usage: [],
};

type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;
type View = Awaited<ReturnType<typeof render>>;

function state(
  turns: Turn[],
  overrides: Partial<ThreadState> = {},
): ThreadState {
  return {
    taskId: TASK_ID,
    title: "Glass header",
    status: "ready",
    turns,
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
    ...overrides,
  };
}

function userTurn(text: string): Turn {
  return {
    kind: "user",
    item: { kind: "message", key: `user-${text}`, speaker: "you", text },
  };
}

const isReduceTransparencyEnabled = jest.spyOn(
  AccessibilityInfo,
  "isReduceTransparencyEnabled",
);
const addEventListener = jest.spyOn(AccessibilityInfo, "addEventListener");

beforeEach(() => {
  isReduceTransparencyEnabled.mockResolvedValue(false);
  addEventListener.mockImplementation(() => ({ remove: jest.fn() }) as never);
});

afterEach(() => {
  jest.clearAllMocks();
});

function element(turns: Turn[], extra: ViewProps = {}) {
  return (
    <ConversationView
      onBack={jest.fn()}
      state={state(turns)}
      t={t}
      {...extra}
    />
  );
}

async function renderView(
  turns: Turn[] = [],
  extra: ViewProps = {},
): Promise<View> {
  return render(element(turns, extra));
}

/** The conversation under a provider carrying a notched iPhone's top inset. */
async function renderWithInsets(top: number, turns: Turn[] = []): Promise<View> {
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top, left: 0, right: 0, bottom: 0 },
      }}
    >
      {element(turns)}
    </SafeAreaProvider>,
  );
}

/** The list's declared header element, which holds the spacer and notices. */
type ListHeaderElement = ReactElement<{ children?: ReactNode }>;

type FiberNode = {
  elementType?: unknown;
  memoizedProps?: Record<string, unknown>;
  return?: FiberNode | null;
};

function listHeaderOf(view: View): ListHeaderElement {
  const spacer = view.getByTestId("conversation:header-spacer", {
    includeHiddenElements: true,
  });
  let node = spacer.unstable_fiber as FiberNode | null;
  while (node && node.elementType !== FlatList) node = node.return ?? null;

  expect(node).not.toBeNull();
  const header = node?.memoizedProps?.ListHeaderComponent;
  expect(header).toBeDefined();
  return header as ListHeaderElement;
}

describe("KIN-MOBILE-001 R7 the conversation's glass header", () => {
  it("KIN-MOBILE-001 R7: the conversation header draws glass behind its row", async () => {
    const view = await renderView([userTurn("hello")]);
    const header = view.getByTestId("conversation:header");

    expect(within(header).getByTestId("glass-blur")).toBeTruthy();
    expect(within(header).queryByTestId("glass-opaque")).toBeNull();

    const headerStyle = StyleSheet.flatten(header.props.style) as {
      backgroundColor?: string;
    };
    expect(headerStyle.backgroundColor).toBe("transparent");
  });

  it("KIN-MOBILE-001 R7: reduce transparency swaps the header's blur for an opaque bar", async () => {
    isReduceTransparencyEnabled.mockResolvedValue(true);
    const view = await renderView([userTurn("hello")]);
    const header = view.getByTestId("conversation:header");

    // The asynchronous platform answer lands after the first paint.
    await waitFor(() =>
      expect(within(header).getByTestId("glass-opaque")).toBeTruthy(),
    );
    expect(within(header).queryByTestId("glass-blur")).toBeNull();

    const headerStyle = StyleSheet.flatten(header.props.style) as {
      backgroundColor?: string;
    };
    expect(headerStyle.backgroundColor).toBe(GLASS_FALLBACK.light);
  });

  it("KIN-MOBILE-001 R7: the transcript's first line rests below the header, never under it", async () => {
    const view = await renderWithInsets(59, [userTurn("hello")]);

    const first = Children.toArray(listHeaderOf(view).props.children)[0] as
      | ReactElement<{ testID?: string }>
      | undefined;
    expect(first?.props.testID).toBe("conversation:header-spacer");

    const spacer = view.getByTestId("conversation:header-spacer", {
    includeHiddenElements: true,
  });
    const spacerStyle = StyleSheet.flatten(spacer.props.style) as {
      height?: number;
    };
    expect(spacerStyle.height).toBe(headerTotalHeight(59));
    expect(headerTotalHeight(59)).toBe(HEADER_ROW_HEIGHT + headerTopInset(59));

    expect(spacer.props.accessibilityElementsHidden).toBe(true);
    expect(spacer.props.importantForAccessibility).toBe(
      "no-hide-descendants",
    );
  });

  it("KIN-MOBILE-001 R7: the header stays chrome above the transcript while the composer keeps the bottom", async () => {
    const onUsageClose = jest.fn();
    const view = await renderView([userTurn("hello")], {
      onSend: jest.fn(),
      usage: {
        state: EMPTY_USAGE,
        onSelectWindow: jest.fn(),
        onClose: onUsageClose,
      },
    });

    const headerStyle = StyleSheet.flatten(
      view.getByTestId("conversation:header").props.style,
    ) as {
      borderBottomWidth?: number;
      position?: string;
      top?: number;
      zIndex?: number;
    };
    expect(headerStyle.position).toBe("absolute");
    expect(headerStyle.top).toBe(0);
    expect(headerStyle.zIndex).toBeGreaterThan(0);
    expect(headerStyle.borderBottomWidth).toBe(StyleSheet.hairlineWidth);

    // The transcript still renders its turns...
    expect(view.getByText("hello")).toBeTruthy();
    // ...and the composer is still the surface's bottom sibling.
    expect(view.getByTestId("conversation:composerBar")).toBeTruthy();
    expect(view.getByTestId("conversation:composer")).toBeTruthy();

    await fireEvent.press(view.getByTestId("conversation:usage"));
    expect(view.getByTestId("usage-sheet", { includeHiddenElements: true })).toBeTruthy();
    const close = view.getByTestId("usage-close", { includeHiddenElements: true });
    await fireEvent.press(close);
    expect(onUsageClose).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R7: the header's back control is still the first stop and its title still speaks as the heading", async () => {
    const view = await renderView([], {
      usage: { state: EMPTY_USAGE, onSelectWindow: jest.fn() },
    });
    const header = view.getByTestId("conversation:header");

    const cells = within(header)
      .getAllByTestId(/^conversation:(?:back|title|usage)$/)
      .map((cell) => cell.props.testID);
    expect(cells).toEqual([
      "conversation:back",
      "conversation:title",
      "conversation:usage",
    ]);

    expect(view.getByTestId("conversation:back").props.accessibilityLabel).toBe(
      t("app.back"),
    );
    expect(
      view.getByTestId("conversation:usage").props.accessibilityLabel,
    ).toBe(t("usage.openPhone"));

    const title = view.getByTestId("conversation:title");
    expect(title.props.accessibilityRole).toBe("header");
    expect(within(header).getByText("Glass header")).toBeTruthy();
  });
});

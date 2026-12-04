import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor, within } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import {
  Platform,
  StyleSheet,
  useColorScheme,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { Approval } from "@ui/api/contract";
import type { ApprovalEntry, ApprovalsState } from "../approvals/approvalsModel";
import { palette } from "../theme/tokens";
import Approvals from "./Approvals";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock("expo-haptics", () => ({
  __esModule: true,
  ImpactFeedbackStyle: { Medium: "medium" },
  NotificationFeedbackType: { Error: "error", Success: "success" },
  impactAsync: jest.fn(async () => undefined),
  notificationAsync: jest.fn(async () => undefined),
}));

const impactAsync = jest.mocked(Haptics.impactAsync);
const notificationAsync = jest.mocked(Haptics.notificationAsync);

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const t = (key: string): string => key;

const COMMAND = "ls -la";

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

function approval(id: string, createdAt = 1): Approval {
  return {
    id,
    task_id: "task-1",
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: COMMAND } },
    decision: "pending",
    created_at: createdAt,
  };
}

function approvalEntry(
  id: string,
  overrides: Partial<ApprovalEntry> = {},
): ApprovalEntry {
  const record = approval(id);
  return {
    key: `approval:${id}`,
    kind: "approval",
    id,
    createdAt: record.created_at,
    approval: record,
    phase: "idle",
    pending: true,
    ...overrides,
  };
}

function state(overrides: Partial<ApprovalsState> = {}): ApprovalsState {
  return {
    status: "ready",
    items: [approvalEntry("a1")],
    pendingCount: 1,
    online: true,
    revision: 1,
    ...overrides,
  };
}

type Screen = Awaited<ReturnType<typeof render>>;

/** The rendered style of one testID, flattened the way RN resolves it. */
function style(screen: Screen, id: string): ViewStyle {
  return StyleSheet.flatten(
    screen.getByTestId(id).props.style,
  ) as ViewStyle;
}

/** The flattened style of the label inside one control. */
function labelStyle(screen: Screen, id: string, text: string): TextStyle {
  const control = within(screen.getByTestId(id));
  return StyleSheet.flatten(control.getByText(text).props.style) as TextStyle;
}

function cardButtons(
  screen: Screen,
  cardID: string,
): { id: string; style: ViewStyle }[] {
  const found: { id: string; style: ViewStyle }[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const element = node as {
      props?: {
        accessibilityRole?: string;
        style?: StyleProp<ViewStyle>;
        testID?: string;
      };
      children?: unknown[];
    };
    const props = element.props ?? {};
    if (props.accessibilityRole === "button") {
      found.push({
        id: props.testID ?? "",
        style: (StyleSheet.flatten(props.style) ?? {}) as ViewStyle,
      });
    }
    const children = Array.isArray(element.children) ? element.children : [];
    for (const child of children) walk(child);
  };
  walk(screen.getByTestId(cardID));
  return found;
}

function screenElement(overrides: Partial<ApprovalsState> = {}) {
  return (
    <Approvals
      onAnswer={() => {}}
      onApprove={() => {}}
      onDeny={() => {}}
      state={state(overrides)}
      t={t}
    />
  );
}

function renderScreen(overrides: Partial<ApprovalsState> = {}): Promise<Screen> {
  return render(screenElement(overrides));
}

beforeEach(() => {
  jest.clearAllMocks();
  systemScheme.mockReturnValue("dark");
});

describe("KIN-MOBILE-002 R5 approval card visual", () => {
  it("KIN-MOBILE-002 R5: approve is the only filled primary and deny is outlined", async () => {
    for (const scheme of ["dark", "light"] as const) {
      systemScheme.mockReturnValue(scheme);
      const screen = await renderScreen();

      const approve = style(screen, "approve:a1");
      expect(approve.backgroundColor).toBe(palette[scheme].blue);
      expect(approve.borderRadius).toBe(22);
      const approveLabel = labelStyle(screen, "approve:a1", "chat.approve");
      expect(approveLabel.color).toBe(palette[scheme].onBrand);
      expect(approveLabel.fontWeight).toBe("600");

      // The safe alternative: no fill, one strong hairline, red ink.
      const deny = style(screen, "deny:a1");
      expect(deny.backgroundColor).toBe("transparent");
      expect(deny.borderWidth).toBeGreaterThanOrEqual(1);
      expect(deny.borderColor).toBe(palette[scheme].hairlineStrong);
      const denyLabel = labelStyle(screen, "deny:a1", "chat.deny");
      expect(denyLabel.color).toBe(palette[scheme].redInk);
      expect(denyLabel.fontWeight).toBe("600");

      // Both stay the signed 44pt floor (TASTE 11).
      for (const id of ["approve:a1", "deny:a1"]) {
        expect(style(screen, id).minHeight).toBeGreaterThanOrEqual(44);
        expect(style(screen, id).minWidth).toBeGreaterThanOrEqual(44);
      }

      // And nothing else on the card is filled: the primary is unambiguous.
      const filled = cardButtons(screen, "card:approval:a1").filter(
        (button) =>
          button.style.backgroundColor !== undefined &&
          button.style.backgroundColor !== "transparent",
      );
      expect(filled.map((button) => button.id)).toEqual(["approve:a1"]);
    }
  });

  it("KIN-MOBILE-002 R5: a card with no action available dims both buttons and keeps approve the filled one", async () => {
    const screen = await renderScreen({ online: false });

    for (const id of ["approve:a1", "deny:a1"]) {
      expect(style(screen, id).opacity).toBe(0.5);
      expect(screen.getByTestId(id).props.accessibilityState).toEqual({
        disabled: true,
      });
    }
    // Dimmed is still legible as the primary: the fill survives the state.
    expect(style(screen, "approve:a1").backgroundColor).toBe(palette.dark.blue);
    expect(style(screen, "deny:a1").backgroundColor).toBe("transparent");
  });

  it("KIN-MOBILE-002 R5: the approval card sits on the elevated surface and keeps the command monospace", async () => {
    for (const scheme of ["dark", "light"] as const) {
      systemScheme.mockReturnValue(scheme);
      const screen = await renderScreen();

      const card = style(screen, "card:approval:a1");
      expect(card.backgroundColor).toBe(palette[scheme].elevated);
      expect(card.borderRadius).toBe(16);
      expect(card.borderColor).toBe(palette[scheme].orange);
      expect(card.borderWidth).toBe(1);
      expect(cardButtons(screen, "card:approval:a1").map((button) => button.id)).toEqual([
        "deny:a1",
        "approve:a1",
      ]);

      // The command is what the person is approving: it stays mono.
      const command = StyleSheet.flatten(
        screen.getByText(COMMAND).props.style,
      ) as TextStyle;
      expect(command.fontFamily).toBe(MONO);
    }
  });
});

describe("KIN-MOBILE-002 R5 approval haptics", () => {
  const RESOLVED: Partial<ApprovalEntry> = {
    phase: "resolved",
    pending: false,
    resolution: { kind: "approval", decision: "approved" },
  };

  it("KIN-MOBILE-002 R5: an approved card fires one medium impact and one success notification", async () => {
    const screen = await renderScreen({
      items: [approvalEntry("a1", { phase: "submitting" })],
    });

    // Pressing is not the outcome: a submit in flight is silent.
    expect(impactAsync).not.toHaveBeenCalled();
    expect(notificationAsync).not.toHaveBeenCalled();

    screen.rerender(
      screenElement({
        items: [approvalEntry("a1", RESOLVED)],
        pendingCount: 0,
      }),
    );

    await waitFor(() => expect(impactAsync).toHaveBeenCalledTimes(1));
    expect(impactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
    expect(notificationAsync).toHaveBeenCalledTimes(1);
    expect(notificationAsync).toHaveBeenCalledWith(
      Haptics.NotificationFeedbackType.Success,
    );
  });

  it("KIN-MOBILE-002 R5: a card that mounts already resolved fires no haptics", async () => {
    const screen = await renderScreen({
      items: [approvalEntry("a1", RESOLVED)],
      pendingCount: 0,
    });

    expect(screen.getByTestId("result:approval:a1")).toBeTruthy();
    expect(impactAsync).not.toHaveBeenCalled();
    expect(notificationAsync).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-002 R5: a failed approval fires the error notification, not the success one", async () => {
    const screen = await renderScreen({
      items: [approvalEntry("a1", { phase: "submitting" })],
    });

    screen.rerender(
      screenElement({
        items: [
          approvalEntry("a1", {
            phase: "idle",
            failure: { reason: "rejected", status: 403 },
          }),
        ],
        pendingCount: 1,
      }),
    );

    await waitFor(() => expect(notificationAsync).toHaveBeenCalledTimes(1));
    expect(notificationAsync).toHaveBeenCalledWith(
      Haptics.NotificationFeedbackType.Error,
    );
    expect(impactAsync).not.toHaveBeenCalled();
  });
});

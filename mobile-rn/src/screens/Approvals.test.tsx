import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import {
  Platform,
  StyleSheet,
  useColorScheme,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { Approval, UserQuestion } from "@ui/api/contract";
import { focusNode } from "../a11y/focus";
import type { ApprovalEntry, ApprovalsState, QuestionEntry } from "../approvals/approvalsModel";
import { palette } from "../theme/tokens";
import Approvals, { type ApprovalsScreenProps } from "./Approvals";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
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

const focusMock = jest.mocked(focusNode);
const impactAsync = jest.mocked(Haptics.impactAsync);
const notificationAsync = jest.mocked(Haptics.notificationAsync);
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const t = (key: string): string => key;
const COMMAND = "ls -la";
const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

type Screen = Awaited<ReturnType<typeof render>>;
type Translation = { key: string; params?: Record<string, string | number> };

const approval = (id: string, createdAt = 1, decision: Approval["decision"] = "pending"): Approval => ({
  id,
  task_id: "task-1",
  kind: "tool_use",
  payload: { tool_name: "Bash", input: { command: COMMAND } },
  decision,
  created_at: createdAt,
});

const question = (id: string, createdAt = 2): UserQuestion => ({
  id,
  task_id: "task-1",
  payload: { question: "Proceed?", options: [{ label: "Yes" }, { label: "No" }] },
  status: "pending",
  created_at: createdAt,
});

const approvalEntry = (id: string, overrides: Partial<ApprovalEntry> = {}): ApprovalEntry => ({
  key: `approval:${id}`,
  kind: "approval",
  id,
  createdAt: overrides.createdAt ?? 1,
  approval: approval(id, overrides.createdAt ?? 1),
  phase: "idle",
  pending: true,
  ...overrides,
});

const resolvedApproval = (id: string, createdAt = 1): ApprovalEntry =>
  approvalEntry(id, {
    createdAt,
    approval: approval(id, createdAt, "approved"),
    phase: "resolved",
    pending: false,
    resolution: { kind: "approval", decision: "approved" },
  });

const questionEntry = (id: string, overrides: Partial<QuestionEntry> = {}): QuestionEntry => ({
  key: `question:${id}`,
  kind: "question",
  id,
  createdAt: 2,
  question: question(id),
  phase: "idle",
  pending: true,
  ...overrides,
});

const state = (overrides: Partial<ApprovalsState> = {}): ApprovalsState => ({
  status: "ready",
  items: [],
  pendingCount: 0,
  online: true,
  revision: 1,
  ...overrides,
});

const view = (overrides: Partial<ApprovalsState> = {}, props: Partial<ApprovalsScreenProps> = {}) => (
  <Approvals onAnswer={() => {}} onApprove={() => {}} onDeny={() => {}} state={state(overrides)} t={t} {...props} />
);

const styleOf = (screen: Screen, id: string) =>
  StyleSheet.flatten(screen.getByTestId(id).props.style) as ViewStyle;

const labelStyle = (screen: Screen, id: string, text: string) =>
  StyleSheet.flatten(within(screen.getByTestId(id)).getByText(text).props.style) as TextStyle;

const focusedProps = (): Record<string, unknown> | undefined => {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  return (call?.[0] as { current?: { props?: Record<string, unknown> } } | undefined)?.current?.props;
};

function liveRegions(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const el = node as { props?: { accessibilityLiveRegion?: string }; children?: unknown[] };
  const self = el.props?.accessibilityLiveRegion === "polite" ? 1 : 0;
  return self + (Array.isArray(el.children) ? el.children.reduce<number>((n, c) => n + liveRegions(c), 0) : 0);
}

function cardButtons(screen: Screen, cardID: string): { id: string; style: ViewStyle }[] {
  const found: { id: string; style: ViewStyle }[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const el = node as { props?: { accessibilityRole?: string; style?: StyleProp<ViewStyle>; testID?: string }; children?: unknown[] };
    if (el.props?.accessibilityRole === "button") {
      found.push({ id: el.props.testID ?? "", style: (StyleSheet.flatten(el.props.style) ?? {}) as ViewStyle });
    }
    if (Array.isArray(el.children)) el.children.forEach(walk);
  };
  walk(screen.getByTestId(cardID));
  return found;
}

beforeEach(() => {
  jest.clearAllMocks();
  systemScheme.mockReturnValue("dark");
});

describe("KIN-MOBILE-001 R5 approvals and questions screen", () => {
  it("KIN-MOBILE-001 R5: approving enters waiting, keeps handled row, and drops badge by one", async () => {
    const onApprove = jest.fn();
    const seen: Translation[] = [];
    const translate = (key: string, params?: Record<string, string | number>) => (seen.push({ key, params }), key);
    const first = approvalEntry("a1");
    const second = approvalEntry("a2", { createdAt: 2 });
    const screen = await render(view({ items: [first, second], pendingCount: 2 }, { onApprove, t: translate }));

    expect(screen.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(false);
    expect(seen).toContainEqual({ key: "inbox.waiting", params: { count: 2 } });

    await screen.rerender(view({ items: [{ ...first, phase: "submitting" }, second], pendingCount: 2 }, { onApprove, t: translate }));
    const waiting = screen.getByTestId("approve:a1");
    expect(waiting.props.accessibilityState?.disabled).toBe(true);
    expect(screen.getByText("approval.approving")).toBeTruthy();
    await fireEvent.press(waiting);
    expect(onApprove).not.toHaveBeenCalled();

    seen.length = 0;
    await screen.rerender(view({ items: [resolvedApproval("a1"), second], pendingCount: 1 }, { onApprove, t: translate }));
    expect(screen.getByText("approval.approvedTitle")).toBeTruthy();
    expect(screen.getByText("approval.decidedFallback")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("approve:a1"));
    expect(onApprove).not.toHaveBeenCalled();
    expect(seen).toContainEqual({ key: "inbox.waiting", params: { count: 1 } });
  });

  it("KIN-MOBILE-001 R5: failed decision restores card as operable and shows retry only with callback", async () => {
    const onApprove = jest.fn();
    const onDeny = jest.fn();
    const onRetry = jest.fn();
    const failed = approvalEntry("a1", { failure: { reason: "unreachable", status: null } });
    const screen = await render(view({ items: [failed], pendingCount: 1 }, { onApprove, onDeny, onRetry }));

    expect(screen.getByTestId("approve:a1").props.accessibilityState?.disabled).toBe(false);
    expect(screen.getByTestId("deny:a1").props.accessibilityState?.disabled).toBe(false);
    expect(screen.getByText("pairing.unreachable")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("retry:a1"));
    expect(onRetry).toHaveBeenCalledWith("a1");

    await screen.rerender(view({ items: [failed], pendingCount: 1 }, { onApprove, onDeny }));
    expect(screen.queryByTestId("retry:a1")).toBeNull();
  });

  it("KIN-MOBILE-001 R5: offline disables submit and keeps handled rows visible", async () => {
    const screen = await render(
      view({ items: [resolvedApproval("a1"), approvalEntry("a2", { createdAt: 2 }), questionEntry("q1")], pendingCount: 2, online: false }),
    );
    expect(screen.getByText("approval.decidedFallback")).toBeTruthy();
    expect(screen.getByText("pairing.unreachable")).toBeTruthy();
    expect(screen.getByTestId("approve:a2").props.accessibilityState?.disabled).toBe(true);
    expect(screen.getByTestId("deny:a2").props.accessibilityState?.disabled).toBe(true);

    await fireEvent.press(screen.getByTestId("option:q1:0"));
    expect(screen.getByTestId("submit:q1").props.accessibilityState?.disabled).toBe(true);
  });

  it("KIN-MOBILE-001 R5: empty, loading, and error states render expected text and retry", async () => {
    const empty = await render(view({ status: "ready", items: [] }));
    expect(empty.queryAllByTestId(/^card:/)).toHaveLength(0);
    for (const key of ["inbox.noneWaiting", "inbox.allClear", "inbox.allClearHint"]) expect(empty.getByText(key)).toBeTruthy();

    const loading = await render(view({ status: "loading", items: [] }));
    expect(loading.getByText("inbox.loading")).toBeTruthy();

    const onRefresh = jest.fn();
    const failed = await render(view({ status: "error", items: [], error: { reason: "unreachable", status: null } }, { onRefresh }));
    expect(failed.getByText("inbox.loadFailed")).toBeTruthy();
    expect(failed.getByText("pairing.retry")).toBeTruthy();
    await fireEvent.press(failed.getByTestId("refresh"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 R5: every action is 44pt and speaks its action and object", async () => {
    const screen = await render(view({ items: [approvalEntry("a1")], pendingCount: 1 }));
    for (const [id, title] of [["approve:a1", "approval.approvedTitle"], ["deny:a1", "approval.deniedTitle"]] as const) {
      const control = screen.getByTestId(id);
      expect(control.props.accessibilityRole).toBe("button");
      expect(String(control.props.accessibilityLabel)).toContain(title);
      expect(String(control.props.accessibilityLabel)).toContain("Bash");
      expect(styleOf(screen, id).minHeight ?? 0).toBeGreaterThanOrEqual(44);
      expect(styleOf(screen, id).minWidth ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  it("KIN-MOBILE-001 R5: question card answers, keeps result row, and announces handled card once", async () => {
    const onAnswer = jest.fn();
    const pending = questionEntry("q1");
    const screen = await render(view({ items: [pending], pendingCount: 1 }, { onAnswer }));
    const option = screen.getByTestId("option:q1:0");
    expect((StyleSheet.flatten(option.props.style).minHeight ?? 0)).toBeGreaterThanOrEqual(44);
    expect((StyleSheet.flatten(option.props.style).minWidth ?? 0)).toBeGreaterThanOrEqual(44);

    await fireEvent.press(option);
    await fireEvent.press(screen.getByTestId("submit:q1"));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith("q1", "Yes");

    await screen.rerender(view({ items: [{ ...pending, phase: "resolved", pending: false, resolution: { kind: "question", text: "Yes" } }] }, { onAnswer }));
    expect(screen.getByText("Yes")).toBeTruthy();
    const submit = screen.queryByTestId("submit:q1");
    expect(submit === null || submit.props.accessibilityState?.disabled === true).toBe(true);

    const announced = await render(view({ items: [resolvedApproval("a1"), approvalEntry("a2", { createdAt: 2 })], pendingCount: 1 }));
    expect(announced.getByText("approval.decidedFallback").props.accessibilityLiveRegion).toBe("polite");
    expect(liveRegions(announced.toJSON())).toBe(1);
    expect(announced.getByText("approval.approvedTitle").props.accessibilityLiveRegion).toBeUndefined();
  });

  it("KIN-MOBILE-001 R5: approving, answering, and failed decisions move reader focus appropriately", async () => {
    const first = approvalEntry("a1");
    const screen = await render(view({ items: [first], pendingCount: 1 }));
    await screen.rerender(view({ items: [{ ...first, phase: "submitting" }], pendingCount: 1 }));
    expect(focusMock).not.toHaveBeenCalled();

    await screen.rerender(view({ items: [resolvedApproval("a1")], pendingCount: 0 }));
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedProps()).toMatchObject({ testID: "result:approval:a1", accessible: true, accessibilityRole: "text", accessibilityLabel: "approval.approvedTitle · Bash" });

    focusMock.mockClear();
    const pendingQ = questionEntry("q1");
    const qScreen = await render(view({ items: [pendingQ], pendingCount: 1 }));
    await fireEvent.press(qScreen.getByTestId("option:q1:0"));
    await fireEvent.press(qScreen.getByTestId("submit:q1"));
    await qScreen.rerender(view({ items: [{ ...pendingQ, phase: "submitting" }], pendingCount: 1 }));
    expect(focusMock).not.toHaveBeenCalled();
    await qScreen.rerender(view({ items: [{ ...pendingQ, phase: "resolved", pending: false, resolution: { kind: "question", text: "Yes" } }], pendingCount: 0 }));
    expect(qScreen.queryByTestId("option:q1:0")).toBeNull();
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedProps()).toMatchObject({ testID: "result:question:q1", accessible: true, accessibilityRole: "text" });
    expect(String(focusedProps()?.accessibilityLabel)).toContain("Proceed?");
    expect(String(focusedProps()?.accessibilityLabel)).toContain("Yes");

    focusMock.mockClear();
    const onRetry = jest.fn();
    const fScreen = await render(view({ items: [first], pendingCount: 1 }, { onRetry }));
    await fScreen.rerender(view({ items: [{ ...first, phase: "submitting" }], pendingCount: 1 }, { onRetry }));
    expect(focusMock).not.toHaveBeenCalled();
    await fScreen.rerender(view({ items: [{ ...first, phase: "idle", failure: { reason: "unreachable", status: null } }], pendingCount: 1 }, { onRetry }));
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedProps()).toMatchObject({ testID: "failure:a1", accessible: true, accessibilityRole: "alert" });
    expect(fScreen.getByTestId("retry:a1")).toBeTruthy();

    await fScreen.rerender(view({ items: [{ ...first, phase: "submitting" }], pendingCount: 1 }, { onRetry }));
    await fScreen.rerender(view({ items: [resolvedApproval("a1")], pendingCount: 0 }, { onRetry }));
    expect(focusMock).toHaveBeenCalledTimes(2);
    expect(focusedProps()?.testID).toBe("result:approval:a1");
  });

  it("KIN-MOBILE-001 R5: pre-handled cards, submitting, and offline presses move no focus", async () => {
    const resolved = resolvedApproval("a1");
    const failedQ = questionEntry("q1", { failure: { reason: "rejected", status: 409 } });
    const pre = await render(view({ items: [resolved, failedQ], pendingCount: 1 }));
    expect(focusMock).not.toHaveBeenCalled();
    await pre.rerender(view({ items: [resolved, failedQ], pendingCount: 1 }));
    expect(focusMock).not.toHaveBeenCalled();

    const first = approvalEntry("a1");
    const s = await render(view({ items: [first], pendingCount: 1 }));
    await s.rerender(view({ items: [{ ...first, phase: "submitting" }], pendingCount: 1 }));
    await s.rerender(view({ items: [approvalEntry("a2", { createdAt: 2 })], pendingCount: 1, online: false }));
    const approve = s.getByTestId("approve:a2");
    expect(approve.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(approve);
    expect(focusMock).not.toHaveBeenCalled();
  });
});

describe("KIN-MOBILE-002 R5 approval card visual & haptics", () => {
  it.each(["dark", "light"] as const)("KIN-MOBILE-002 R5: %s card tokens, filled primary, outlined deny, and mono command", async (scheme) => {
    systemScheme.mockReturnValue(scheme);
    const screen = await render(view({ items: [approvalEntry("a1")], pendingCount: 1 }));

    const approve = styleOf(screen, "approve:a1");
    expect(approve.backgroundColor).toBe(palette[scheme].blue);
    expect(approve.borderRadius).toBe(22);
    expect(labelStyle(screen, "approve:a1", "chat.approve")).toMatchObject({ color: palette[scheme].onBrand, fontWeight: "600" });

    const deny = styleOf(screen, "deny:a1");
    expect(deny.backgroundColor).toBe("transparent");
    expect(deny.borderWidth).toBeGreaterThanOrEqual(1);
    expect(deny.borderColor).toBe(palette[scheme].hairlineStrong);
    expect(labelStyle(screen, "deny:a1", "chat.deny")).toMatchObject({ color: palette[scheme].redInk, fontWeight: "600" });

    for (const id of ["approve:a1", "deny:a1"]) {
      expect(styleOf(screen, id).minHeight).toBeGreaterThanOrEqual(44);
      expect(styleOf(screen, id).minWidth).toBeGreaterThanOrEqual(44);
    }
    const buttons = cardButtons(screen, "card:approval:a1");
    expect(buttons.map((b) => b.id)).toEqual(["deny:a1", "approve:a1"]);
    expect(buttons.filter((b) => b.style.backgroundColor && b.style.backgroundColor !== "transparent").map((b) => b.id)).toEqual(["approve:a1"]);

    expect(styleOf(screen, "card:approval:a1")).toMatchObject({
      backgroundColor: palette[scheme].elevated,
      borderRadius: 16,
      borderColor: palette[scheme].orange,
      borderWidth: 1,
    });
    expect((StyleSheet.flatten(screen.getByText(COMMAND).props.style) as TextStyle).fontFamily).toBe(MONO);
  });

  it("KIN-MOBILE-002 R5: offline dims both buttons while preserving approve fill", async () => {
    const screen = await render(view({ items: [approvalEntry("a1")], pendingCount: 1, online: false }));
    for (const id of ["approve:a1", "deny:a1"]) {
      expect(styleOf(screen, id).opacity).toBe(0.5);
      expect(screen.getByTestId(id).props.accessibilityState).toEqual({ disabled: true });
    }
    expect(styleOf(screen, "approve:a1").backgroundColor).toBe(palette.dark.blue);
    expect(styleOf(screen, "deny:a1").backgroundColor).toBe("transparent");
  });

  it("KIN-MOBILE-002 R5: haptics fire on transition to resolved or failed, never on mount or submitting", async () => {
    const mounted = await render(view({ items: [resolvedApproval("a1")], pendingCount: 0 }));
    expect(mounted.getByTestId("result:approval:a1")).toBeTruthy();
    expect(impactAsync).not.toHaveBeenCalled();
    expect(notificationAsync).not.toHaveBeenCalled();

    const approved = await render(view({ items: [approvalEntry("a1", { phase: "submitting" })], pendingCount: 1 }));
    expect(impactAsync).not.toHaveBeenCalled();
    await approved.rerender(view({ items: [resolvedApproval("a1")], pendingCount: 0 }));
    await waitFor(() => expect(impactAsync).toHaveBeenCalledTimes(1));
    expect(impactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
    expect(notificationAsync).toHaveBeenCalledWith(Haptics.NotificationFeedbackType.Success);

    jest.clearAllMocks();
    const failed = await render(view({ items: [approvalEntry("a1", { phase: "submitting" })], pendingCount: 1 }));
    await failed.rerender(view({ items: [approvalEntry("a1", { phase: "idle", failure: { reason: "rejected", status: 403 } })], pendingCount: 1 }));
    await waitFor(() => expect(notificationAsync).toHaveBeenCalledTimes(1));
    expect(notificationAsync).toHaveBeenCalledWith(Haptics.NotificationFeedbackType.Error);
    expect(impactAsync).not.toHaveBeenCalled();
  });
});

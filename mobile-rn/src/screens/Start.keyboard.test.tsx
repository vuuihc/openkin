import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import { KeyboardAvoidingView, Platform } from "react-native";
import { createStartDraftMemory } from "../start/startModel";
import { devices, storedSession } from "../start/testSupport";
import StartScreen from "./StartScreen";

/**
 * KIN-START-002 §3 — the draft's keyboard.
 *
 * The iOS keyboard is drawn over the window instead of resizing it, so the
 * prompt and the footer must ride inside one `KeyboardAvoidingView`: opening
 * the keyboard then moves the whole draft above it and the send button stays
 * reachable while the person types. The conversation and pairing surfaces
 * already take this shape (`ConversationView.tsx:1301`, `app/pair.tsx:276`);
 * this suite pins the draft to the same one.
 *
 * Testing Library 14 resolves props on host elements, so a composite such as
 * `KeyboardAvoidingView` is not a query result; the ancestry of a control is
 * where its behavior is observable (the technique
 * `Conversation.safearea.test.tsx:70-87` already uses).
 */

type FiberNode = {
  elementType?: unknown;
  memoizedProps?: Record<string, unknown>;
  return?: FiberNode | null;
};

function ancestorOfType(
  fiber: FiberNode | null | undefined,
  type: unknown,
): FiberNode | null {
  for (let node = fiber ?? null; node; node = node.return ?? null) {
    if (node.elementType === type) return node;
  }
  return null;
}

function keyboardBoxOf(node: { unstable_fiber: unknown }): FiberNode {
  const box = ancestorOfType(
    node.unstable_fiber as FiberNode | null,
    KeyboardAvoidingView,
  );
  expect(box).not.toBeNull();
  return box as FiberNode;
}

async function renderDraft() {
  return render(
    <StartScreen
      devices={devices()}
      draft={createStartDraftMemory()}
      onClose={jest.fn()}
      onCreated={jest.fn()}
      readSessionImpl={storedSession}
    />,
  );
}

describe("KIN-START-002 §3 the draft and the software keyboard", () => {
  it("KIN-START-002 §3: the prompt and send ride inside one keyboard-avoiding box", async () => {
    const screen = await renderDraft();

    const promptBox = keyboardBoxOf(screen.getByTestId("start-prompt"));
    const sendBox = keyboardBoxOf(screen.getByTestId("start-send"));

    // One box, not two: the prompt and the send button must move together.
    expect(sendBox).toBe(promptBox);
    expect(promptBox.memoizedProps?.behavior).toBe(
      Platform.OS === "ios" ? "padding" : "height",
    );
    expect(promptBox.memoizedProps?.keyboardVerticalOffset).toBe(0);
  });

  it("KIN-START-002 §3: a wide keyboard fits, so the box wraps the footer too", async () => {
    const screen = await renderDraft();

    // The footer is the part the keyboard covers; a box around only the
    // ScrollView would leave the run-settings entry and send underneath it.
    const promptBox = keyboardBoxOf(screen.getByTestId("start-prompt"));
    const runBox = keyboardBoxOf(screen.getByTestId("start-run-settings"));
    const sendBox = keyboardBoxOf(screen.getByTestId("start-send"));
    expect(runBox).toBe(promptBox);
    expect(sendBox).toBe(promptBox);
  });

  it("KIN-START-002 §3: opening the draft does not raise the keyboard", async () => {
    const screen = await renderDraft();

    // 进入草稿面不自动弹键盘: the person reads the target first, then taps
    // the prompt themselves. This clause is a regression guard, not the red
    // proof.
    expect(screen.getByTestId("start-prompt").props.autoFocus).not.toBe(true);
  });
});

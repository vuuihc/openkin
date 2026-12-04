import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, within } from "@testing-library/react-native";
import type { Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { focusNode } from "../a11y/focus";
import type { ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const focusMock = jest.mocked(focusNode);

const focusSnapshots: Array<Record<string, unknown> | undefined> = [];

const t = (key: string): string => key;

const TASK_ID = "task-1";

function state(overrides: Partial<ThreadState> = {}): ThreadState {
  return {
    taskId: TASK_ID,
    title: "Morning planning",
    status: "ready",
    turns: [],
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

function agentTurn(text: string): Turn {
  return {
    kind: "agent",
    speaker: "kin",
    items: [{ kind: "message", key: `agent-${text}`, speaker: "kin", text }],
  };
}

/** The props of the node the recorded focus call landed on. */
function focusedNodeProps(): Record<string, unknown> | undefined {
  const calls = focusMock.mock.calls;
  const call = calls[calls.length - 1];
  const ref = call?.[0] as
    | { current?: { props?: Record<string, unknown> } }
    | null
    | undefined;
  return ref?.current?.props;
}

/** The testID of the node each recorded focus call landed on. */
function focusedTestIDs(): unknown[] {
  return focusMock.mock.calls.map(([ref]) => {
    const current = (ref as { current?: { props?: Record<string, unknown> } })
      ?.current;
    return current?.props?.testID;
  });
}

/** A Text node's spoken text, whichever way the renderer flattened it. */
function textOf(props: Record<string, unknown> | undefined): string {
  const children = props?.children;
  return Array.isArray(children)
    ? children.map(String).join("")
    : String(children ?? "");
}

/** The text each focus call's node spoke at the moment it was moved to. */
function focusedTexts(): string[] {
  return focusSnapshots.map((props) => textOf(props));
}

describe("KIN-MOBILE-001 §3 conversation entry focus", () => {
  beforeEach(() => {
    focusMock.mockClear();
    focusSnapshots.length = 0;
    focusMock.mockImplementation((ref) => {
      const current = (
        ref as { current?: { props?: Record<string, unknown> } } | null
      )?.current;
      focusSnapshots.push(current?.props);
      return true;
    });
  });

  it("KIN-MOBILE-001 §3: entering a conversation moves reader focus to the title, not the composer", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({ turns: [userTurn("plan the day"), agentTurn("here is the plan")] })}
        t={t}
      />,
    );

    expect(screen.getByTestId("conversation:title")).toBeTruthy();
    expect(focusMock).toHaveBeenCalledTimes(1);
    const props = focusedNodeProps();
    expect(props?.testID).toBe("conversation:title");
    expect(props?.accessibilityRole).toBe("header");
    expect(focusedTexts()).toEqual(["Morning planning"]);
    // The writing box is where the reader is *not* put on entry (先读再写).
    expect(focusedTestIDs()).not.toContain("conversation:composer");
  });

  it("KIN-MOBILE-001 §3: a conversation that opens while its read is still pending starts at the title the read names", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({ status: "loading", title: "", turns: [] })}
        t={t}
      />,
    );

    expect(focusMock).not.toHaveBeenCalled();

    await screen.rerender(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({
          status: "ready",
          title: "Morning planning",
          turns: [userTurn("plan the day")],
        })}
        t={t}
      />,
    );

    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedNodeProps()?.testID).toBe("conversation:title");
    expect(focusedTexts()).toEqual(["Morning planning"]);
  });

  it("KIN-MOBILE-001 §3: a read that settles without a name moves once, to the untitled heading", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({ status: "loading", title: "", turns: [] })}
        t={t}
      />,
    );
    expect(focusMock).not.toHaveBeenCalled();

    await screen.rerender(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({ status: "error", title: "", turns: [] })}
        t={t}
      />,
    );
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTexts()).toEqual(["sessions.untitled"]);

    await screen.rerender(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state({ status: "ready", title: "Morning planning", turns: [] })}
        t={t}
      />,
    );
    expect(focusMock).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §3: a later repaint or a streamed append does not move the reader again", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={state({ turns: [userTurn("plan the day")] })}
        t={t}
      />,
    );
    expect(focusMock).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <ConversationView
        onBack={jest.fn()}
        state={state({
          status: "ready",
          turns: [
            userTurn("plan the day"),
            agentTurn("here is the plan"),
            agentTurn("and the afternoon"),
          ],
        })}
        t={t}
      />,
    );

    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedNodeProps()?.testID).toBe("conversation:title");
  });

  it("KIN-MOBILE-001 §3: another conversation in the same view focuses its own title once", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={state({ taskId: "task-1", title: "Morning planning" })}
        t={t}
      />,
    );
    expect(focusMock).toHaveBeenCalledTimes(1);

    await screen.rerender(
      <ConversationView
        onBack={jest.fn()}
        state={state({ taskId: "task-2", title: "Afternoon review" })}
        t={t}
      />,
    );

    expect(focusMock).toHaveBeenCalledTimes(2);
    const props = focusedNodeProps();
    expect(props?.testID).toBe("conversation:title");
    expect(textOf(props)).toBe("Afternoon review");
  });

  it("KIN-MOBILE-001 §3: the back control is the header's first stop, before the title", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={state({ title: "Release notes", running: true })}
        t={t}
        usage={{
          state: { status: "empty", days: 30, providers: [], usage: [] },
          onSelectWindow: jest.fn(),
        }}
      />,
    );

    const header = screen.getByTestId("conversation:header");
    const cells = within(header)
      .getAllByTestId(/^conversation:(?:back|title)$/)
      .map((cell) => cell.props.testID);

    expect(cells).toEqual(["conversation:back", "conversation:title"]);
  });

  it("KIN-MOBILE-001 §3: the composer carries no entry autoFocus", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        onSend={jest.fn()}
        state={state()}
        t={t}
      />,
    );

    expect(
      screen.getByTestId("conversation:composer").props.autoFocus,
    ).toBeFalsy();
  });
});

import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
import type {
  ChatItem,
  Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import type { DeviceGroup, ListViewState } from "../list/listModel";
import type { ThreadState } from "../thread/threadModel";
import ConversationList from "./ConversationList";
import ConversationView from "./ConversationView";

/**
 * KIN-MOBILE-001 §2「搜索、点一条对话」— the first tap after typing.
 *
 * React Native's ScrollView defaults `keyboardShouldPersistTaps` to `'never'`:
 * while the keyboard is up, the first tap outside the focused input only
 * dismisses the keyboard and the row never receives it (RN ScrollView docs).
 * Jest has no native keyboard to dismiss, so the tap-capture contract itself
 * is what these tests can pin: `'handled'` lets a child handle the tap and
 * still dismisses on empty space. `keyboardTap.mutants.json` proves that
 * removing the prop turns the two contract tests red.
 */

const t = (key: string): string => key;

function row(id: string, title: string, at: number) {
  return {
    id,
    title,
    agentId: "kin",
    at,
    timeLabel: `t${at}`,
    statusKey: "sessions.statusSucceeded",
    status: "succeeded" as const,
    pending: 0,
    remote: false,
  };
}

function state(): ListViewState {
  const groups: DeviceGroup[] = [
    {
      id: "dev-a",
      label: "Laptop",
      isSelf: true,
      online: true,
      count: 2,
      projects: [
        {
          key: "/work/alpha",
          label: "Alpha",
          open: true,
          lastActivityAt: 1000,
          rows: [row("a1", "a1 title", 1000), row("a2", "a2 title", 900)],
        },
      ],
    },
  ];
  return { status: "ready", groups, error: null };
}

const answer: ChatItem = {
  kind: "message",
  key: "answer",
  speaker: "kin",
  text:
    "The checks are complete. Here is the result.\n\n" +
    "| Check | Result |\n| --- | --- |\n" +
    "| List tap | Passed |\n| Transcript tap | Passed |\n",
};

function transcript() {
  const turns: Turn[] = [{ kind: "agent", speaker: "kin", items: [answer] }];
  const thread: ThreadState = {
    taskId: "task-keyboard-tap",
    title: "Keyboard tap",
    status: "ready",
    turns,
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
  };
  return <ConversationView onBack={jest.fn()} state={thread} t={t} />;
}

function list(
  query: string,
  onOpen: (taskId: string) => void = jest.fn(),
  onQueryChange: (next: string) => void = jest.fn(),
) {
  return (
    <ConversationList
      onOpen={onOpen}
      onQueryChange={onQueryChange}
      onRefresh={() => {}}
      query={query}
      state={state()}
      t={t}
    />
  );
}

describe("KIN-MOBILE-001 keyboard tap policy", () => {
  it("KIN-MOBILE-001 keyboard: the list scroller accepts a handled tap while the search keyboard is up", async () => {
    const view = await render(list("alpha"));
    expect(view.getByTestId("list-scroller").props.keyboardShouldPersistTaps).toBe(
      "handled",
    );
  });

  it("KIN-MOBILE-001 keyboard: a row tap after typing a query still reports the task id", async () => {
    const onOpen = jest.fn();
    const onQueryChange = jest.fn();
    const view = await render(list("", onOpen, onQueryChange));

    // The field is controlled: typing reports upward, and the container
    // applies the query to the page it already filtered.
    await fireEvent.changeText(view.getByTestId("list-search"), "alpha");
    expect(onQueryChange).toHaveBeenCalledWith("alpha");
    await view.rerender(list("alpha", onOpen, onQueryChange));

    await fireEvent.press(view.getByTestId("row:a1"));
    expect(onOpen).toHaveBeenCalledWith("a1");
  });

  it("KIN-MOBILE-001 keyboard: the transcript scroller accepts a handled tap while the composer keyboard is up", async () => {
    const view = await render(transcript());
    expect(
      view.getByTestId("conversation:turns").props.keyboardShouldPersistTaps,
    ).toBe("handled");
  });
});

import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
import type {
  DeviceGroup,
  ListSearchView,
  ListViewState,
} from "../list/listModel";
import ConversationList from "./ConversationList";

/**
 * R-rn-offline-nits — a failed search names the cause the transport reported
 * (KIN-MOBILE-001 §2 搜索). The view already carries `error`; the one sentence
 * must read it instead of folding both network causes into the generic
 * unreachable line. One sentence and one retry in either shape (TASTE 15).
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

function matches(): DeviceGroup[] {
  return [
    {
      id: "dev-a",
      label: "Laptop",
      isSelf: true,
      online: true,
      count: 1,
      projects: [
        {
          key: "/work/alpha",
          label: "Alpha",
          open: true,
          lastActivityAt: 1000,
          rows: [row("a1", "alpha one", 1000)],
        },
      ],
    },
  ];
}

function state(): ListViewState {
  return { status: "ready", groups: matches(), error: null };
}

function search(overrides: Partial<ListSearchView>): ListSearchView {
  return {
    query: "alpha",
    status: "ready",
    groups: matches(),
    error: null,
    ...overrides,
  };
}

function list(view: ListSearchView, onSearchRetry: () => void = jest.fn()) {
  return (
    <ConversationList
      onOpen={() => {}}
      onQueryChange={() => {}}
      onRefresh={() => {}}
      onSearchRetry={onSearchRetry}
      query={view.query}
      search={view}
      state={state()}
      t={t}
    />
  );
}

describe("R-rn-offline-nits failed search cause", () => {
  it("R-rn-offline-nits: a search that dies with the phone offline names 设备离线", async () => {
    const view = await render(
      list(search({ status: "offline", error: "offline" })),
    );

    expect(view.getByText("pairing.deviceOffline")).toBeTruthy();
    expect(view.queryByText("pairing.unreachable")).toBeNull();
    expect(view.queryByText("sessions.loadError")).toBeNull();
  });

  it("R-rn-offline-nits: an offline search with no matches names 设备离线 in the empty state", async () => {
    const view = await render(
      list(search({ status: "offline", groups: [], error: "offline" })),
    );

    expect(view.getByText("pairing.deviceOffline")).toBeTruthy();
    expect(view.queryByText("pairing.unreachable")).toBeNull();
  });

  it("R-rn-offline-nits: a search the node does not answer names 节点没有响应", async () => {
    for (const groups of [matches(), []]) {
      const view = await render(
        list(search({ status: "offline", groups, error: "unreachable" })),
      );

      expect(view.getByText("pairing.nodeUnreachable")).toBeTruthy();
      expect(view.queryByText("pairing.deviceOffline")).toBeNull();
      expect(view.queryByText("sessions.loadError")).toBeNull();
      await view.unmount();
    }
  });

  it("R-rn-offline-nits: either failed search keeps exactly one retry", async () => {
    for (const groups of [matches(), []]) {
      const onSearchRetry = jest.fn();
      const view = await render(
        list(search({ status: "offline", groups, error: "offline" }), onSearchRetry),
      );

      expect(view.getAllByTestId("list-search-retry")).toHaveLength(1);
      await fireEvent.press(view.getByTestId("list-search-retry"));
      expect(onSearchRetry).toHaveBeenCalledTimes(1);
      await view.unmount();
    }
  });

  it("R-rn-offline-nits: a refused search keeps the load-failed sentence", async () => {
    const view = await render(
      list(search({ status: "failed", error: "rejected" })),
    );

    expect(view.getByText("sessions.loadError")).toBeTruthy();
    expect(view.queryByText("pairing.deviceOffline")).toBeNull();
  });
});

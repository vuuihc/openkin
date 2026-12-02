import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Task } from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { createListMemory } from "../list/listModel";
import ListScreen from "./ListScreen";

/**
 * KIN-MOBILE-001 §2「搜索」— the list's search must ask the node.
 *
 * `filterGroups` narrows only the ~20 rows the first page happens to hold, so
 * a conversation older than the page reads as 「没有匹配」 even though the
 * node has it. These cases pin the screen wiring: the debounced term reaches
 * `GET /api/tasks?q=`, the page and the search stay two flows, and every
 * moment has one status (TASTE 15). The model's own seven cases live in
 * `listModel.test.ts`.
 *
 * The Keychain and the network are injected; the container harness is the one
 * `ListScreen.test.tsx` uses (`storedSession`, `ok`, `task`, `MACHINES`).
 */

const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";

/**
 * The signed window: three keystrokes inside it are one read, and the web
 * sibling's `SEARCH_DEBOUNCE_MS` is the same 200 ms. Written as a literal on
 * purpose — a mutant that changes the screen's constant must turn these red.
 */
const DEBOUNCE_MS = 200;

const MACHINES: Machine[] = [
  { id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] },
];

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "First conversation",
    agent: "kin",
    cwd: "/work/alpha",
    prompt: "hello",
    model: "model-x",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1000,
    started_at: 1000,
    finished_at: 1000,
    executing_device_id: "dev-a",
    event_epoch: 0,
    ...overrides,
  };
}

/** A conversation the node has and the loaded page does not. */
function olderTask(id: string, title: string, at = 50): Task {
  return task({ id, title, cwd: "/work/alpha", created_at: at });
}

function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Route = (url: string) => Reply | Promise<Reply>;

/** A fake node that records every URL, so the reads are inspectable. */
function fakeNode(route: Route) {
  const urls: string[] = [];
  const fetchImpl = jest.fn(async (input: string) => {
    const url = String(input);
    urls.push(url);
    const reply = await route(url);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    urls,
    /** The node reads a term: `GET /api/tasks?...&q=<term>`. */
    searchUrls: () => urls.filter((url) => url.includes("&q=")),
    pageReads: () =>
      urls.filter(
        (url) => url.includes("/api/tasks?") && !url.includes("&q="),
      ),
  };
}

/** A full first page: 20 rows is what leaves `hasMore` true. */
function fullPage(): Task[] {
  return Array.from({ length: 20 }, (_, index) =>
    task({
      id: `p${String(index).padStart(2, "0")}`,
      title: index === 0 ? "First conversation" : `Conversation ${index}`,
      cwd: "/work/alpha",
      created_at: 1000 - index,
    }),
  );
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function renderList(
  props: Partial<Parameters<typeof ListScreen>[0]> = {},
) {
  return render(
    <ListScreen
      fetchImpl={fakeNode(() => ({ body: [] })).fetchImpl}
      formatTime={(at) => `t${at}`}
      machines={MACHINES}
      memory={createListMemory()}
      onNeedsPairing={jest.fn()}
      onOpen={jest.fn()}
      readSessionImpl={storedSession}
      selfDeviceId="dev-a"
      {...props}
    />,
  );
}

/** Let the 200 ms window close and the node's answer land. */
async function settle(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(DEBOUNCE_MS + 20);
  });
}

describe("KIN-MOBILE-001 §2 list search — the screen asks the node", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("KIN-MOBILE-001 §2: a term reaches the node and draws a match outside the loaded page", async () => {
    const node = fakeNode((url) => {
      if (url.includes("&q=sunrise")) {
        return { body: [olderTask("z9", "Sunrise plan")] };
      }
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );
    // z9 is not on the loaded page, so only a node read can draw it.
    expect(screen.queryByText("Sunrise plan")).toBeNull();

    await fireEvent.changeText(screen.getByTestId("list-search"), "sunrise");
    await settle();

    expect(node.searchUrls()).toEqual([
      `${ORIGIN}/api/tasks?page=1&limit=20&q=sunrise`,
    ]);
    expect(screen.getByText("Sunrise plan")).toBeTruthy();
  });

  it("KIN-MOBILE-001 §2: one read per settled term — typing three characters asks once", async () => {
    const node = fakeNode((url) => {
      if (url.includes("&q=")) return { body: [olderTask("z9", "Sunrise plan")] };
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );
    const field = screen.getByTestId("list-search");

    // Three keystrokes inside the window: the term is not settled.
    await fireEvent.changeText(field, "s");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
    await fireEvent.changeText(field, "su");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
    await fireEvent.changeText(field, "sun");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
    expect(node.searchUrls()).toHaveLength(0);

    await settle();

    // One read, for the full settled term — never one per character.
    expect(node.searchUrls()).toEqual([
      `${ORIGIN}/api/tasks?page=1&limit=20&q=sun`,
    ]);
  });

  it("KIN-MOBILE-001 §2: clearing the term sends nothing and hands the page back", async () => {
    const node = fakeNode((url) => {
      if (url.includes("&q=")) return { body: [olderTask("z9", "Sunrise plan")] };
      if (url.includes("/api/tasks?")) return { body: fullPage() };
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() => expect(screen.getByTestId("list-older")).toBeTruthy());
    expect(screen.getByText("First conversation")).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("list-search"), "sunrise");
    await settle();
    expect(screen.getByText("Sunrise plan")).toBeTruthy();
    // The footer continues the page, and a term hides it.
    expect(screen.queryByTestId("list-older")).toBeNull();
    const sent = node.searchUrls().length;

    await fireEvent.press(screen.getByTestId("list-search-clear"));
    await settle();

    // Clearing is not a search: no read, and the page (with its footer) is
    // exactly what the reader left.
    expect(node.searchUrls()).toHaveLength(sent);
    expect(screen.queryByText("Sunrise plan")).toBeNull();
    expect(screen.getByText("First conversation")).toBeTruthy();
    expect(screen.getByTestId("list-older")).toBeTruthy();
  });

  it("KIN-MOBILE-001 §2: a search with no match says the term found nothing", async () => {
    const node = fakeNode((url) => {
      if (url.includes("&q=")) return { body: [] };
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );

    await fireEvent.changeText(screen.getByTestId("list-search"), "zzz");
    await settle();

    // The empty answer is the node's, not the loaded page's own filter.
    expect(node.searchUrls()).toEqual([
      `${ORIGIN}/api/tasks?page=1&limit=20&q=zzz`,
    ]);
    // The account has conversations; the term found none. Saying "no chats"
    // here would blame the account for the reader's search.
    expect(
      screen.getByText(t("sessions.searchEmpty", { query: "zzz" })),
    ).toBeTruthy();
    expect(screen.queryByText(t("sessions.empty"))).toBeNull();
    expect(screen.queryByText("First conversation")).toBeNull();
  });

  it("KIN-MOBILE-001 §2: a failed search keeps the matches it had and one retry asks again", async () => {
    let betaAttempts = 0;
    const node = fakeNode((url) => {
      if (url.includes("&q=alpha")) {
        return { body: [olderTask("m1", "Alpha match", 500)] };
      }
      if (url.includes("&q=beta")) {
        betaAttempts += 1;
        // A 4xx is a refusal: the search failed, the node answered.
        if (betaAttempts === 1) return { status: 422, body: { error: "bad" } };
        return { body: [olderTask("m2", "Beta match", 400)] };
      }
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );

    await fireEvent.changeText(screen.getByTestId("list-search"), "alpha");
    await settle();
    expect(screen.getByText("Alpha match")).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("list-search"), "beta");
    await settle();

    // The newer term failed; the rows the reader already had stay painted,
    // with one sentence and one retry — never a blank screen.
    expect(screen.getByText("Alpha match")).toBeTruthy();
    expect(screen.getByText(t("sessions.loadError"))).toBeTruthy();
    expect(screen.getAllByTestId("list-search-retry")).toHaveLength(1);

    await fireEvent.press(screen.getByTestId("list-search-retry"));
    await settle();

    expect(
      node.searchUrls().filter((url) => url.includes("&q=beta")),
    ).toHaveLength(2);
    expect(screen.getByText("Beta match")).toBeTruthy();
  });

  it("KIN-MOBILE-001 §2: a late answer for an older term never paints", async () => {
    const oldAnswer = deferred<Reply>();
    const node = fakeNode((url) => {
      if (url.includes("&q=alpha")) return oldAnswer.promise;
      if (url.includes("&q=beta")) {
        return { body: [olderTask("m2", "Beta match", 400)] };
      }
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );
    const field = screen.getByTestId("list-search");

    await fireEvent.changeText(field, "alpha");
    await settle();
    // alpha is still out at the node when the reader moves on. beta's own
    // window has not closed yet, so the model has not been told about it:
    // only the field says the reader is on beta now.
    await fireEvent.changeText(field, "beta");
    await act(async () => {
      oldAnswer.resolve({ body: [olderTask("m1", "Alpha match", 500)] });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByText("Alpha match")).toBeNull();

    await settle();
    expect(screen.getByText("Beta match")).toBeTruthy();
    expect(screen.queryByText("Alpha match")).toBeNull();
    expect(node.searchUrls()).toHaveLength(2);
  });

  it("KIN-MOBILE-001 §2: leaving the list and coming back keeps the term and asks the node again", async () => {
    const node = fakeNode((url) => {
      if (url.includes("&q=")) return { body: [olderTask("z9", "Sunrise plan")] };
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const memory = createListMemory();
    const first = await renderList({ fetchImpl: node.fetchImpl, memory });
    await waitFor(() =>
      expect(first.getByText("First conversation")).toBeTruthy(),
    );
    await fireEvent.changeText(first.getByTestId("list-search"), "sunrise");
    await settle();
    expect(first.getByText("Sunrise plan")).toBeTruthy();
    expect(node.searchUrls()).toHaveLength(1);
    await first.unmount();

    const second = await renderList({ fetchImpl: node.fetchImpl, memory });

    // The remembered term is in the field from the first frame, and the page
    // filter is never painted as its answer: the row area is the loading
    // state until the node answers (KIN-MOBILE-001 §2 离开再回来).
    expect(second.getByTestId("list-search").props.value).toBe("sunrise");
    expect(second.queryByText("First conversation")).toBeNull();
    expect(
      second.queryByText(t("sessions.searchEmpty", { query: "sunrise" })),
    ).toBeNull();

    await settle();

    // One read for the remembered term, and the node's match is the answer.
    expect(node.searchUrls()).toHaveLength(2);
    expect(second.getByText("Sunrise plan")).toBeTruthy();
    expect(second.queryByText("First conversation")).toBeNull();
  });

  it("KIN-MOBILE-001 §2: an unreachable node reads as offline, not as a refusal", async () => {
    let betaAttempts = 0;
    const node = fakeNode((url) => {
      if (url.includes("&q=alpha")) {
        return { body: [olderTask("m1", "Alpha match", 500)] };
      }
      if (url.includes("&q=beta")) {
        betaAttempts += 1;
        throw new TypeError("Network request failed");
      }
      if (url.includes("/api/tasks?")) {
        return { body: [task({ id: "a1", title: "First conversation" })] };
      }
      return { body: [] };
    });
    const screen = await renderList({ fetchImpl: node.fetchImpl });
    await waitFor(() =>
      expect(screen.getByText("First conversation")).toBeTruthy(),
    );

    await fireEvent.changeText(screen.getByTestId("list-search"), "alpha");
    await settle();
    expect(screen.getByText("Alpha match")).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId("list-search"), "beta");
    await settle();

    // A node the phone cannot reach names the node, not the combined sentence;
    // the match the reader already had stays painted (R-rn-offline-nits).
    expect(screen.getByText(t("pairing.nodeUnreachable"))).toBeTruthy();
    expect(screen.queryByText(t("sessions.loadError"))).toBeNull();
    expect(screen.getByText("Alpha match")).toBeTruthy();
    expect(screen.getAllByTestId("list-search-retry")).toHaveLength(1);

    await fireEvent.press(screen.getByTestId("list-search-retry"));
    await settle();

    expect(betaAttempts).toBe(2);
    expect(screen.getByText("Alpha match")).toBeTruthy();
    expect(screen.getByText(t("pairing.nodeUnreachable"))).toBeTruthy();
  });
});

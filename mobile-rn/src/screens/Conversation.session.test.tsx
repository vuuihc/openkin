import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { SecureBackend, Session } from "../auth/tokenStore";
import { t } from "../i18n";
import type { StreamSource } from "../thread/stream";
import ConversationScreen, {
  SESSION_READ_TIMEOUT_MS,
} from "./ConversationScreen";

/**
 * R-rn-session-read-stall — the reading surface's own session read.
 *
 * A freshly paired phone used to open a conversation onto a skeleton that
 * never left: the screen's second Keychain read could stall behind the
 * pairing write with no bound and no error. The screen now waits a bounded
 * time, names the read failure and offers one retry, and still adopts an
 * answer that lands after the bound while the screen is mounted.
 *
 * The Keychain read and the network are injected, so nothing here touches
 * either.
 */

const TASK_ID = "task-session";
const ORIGIN = "https://kin.example.com";
const TOKEN = "device-token";

const SESSION: Session = { kind: "node", origin: ORIGIN, token: TOKEN };

function task(): Task {
  return {
    id: TASK_ID,
    title: "A conversation",
    agent: "kin",
    cwd: "/work",
    prompt: "hello",
    model: "model-x",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1,
    event_epoch: 0,
  };
}

function event(
  seq: number,
  type = "message",
  payload: TaskEvent["payload"] = {},
): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type,
    payload,
  };
}

const HISTORY: TaskEvent[] = [
  event(1, "message", {
    speaker: "user",
    role: "user",
    content: "hello",
    visibility: { user: true, task: true },
  }),
  event(2, "task_started"),
  event(3, "message", {
    speaker: "kin",
    content: "the answer is 42",
    visibility: { user: true, task: true },
  }),
  event(4, "result", { is_error: false }),
];

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** The task row and its event log; the pending lists are empty. */
function historyFetch(): typeof fetch {
  return jest.fn(async (input: string) => {
    if (input.endsWith("/api/approvals?status=pending")) return ok([]);
    if (input.endsWith("/api/user-questions?status=pending")) return ok([]);
    return ok(input.endsWith("/events") ? HISTORY : task());
  }) as unknown as typeof fetch;
}

/** A stream that opens and says nothing: these cases are about the read. */
function silentSource(): StreamSource {
  return {
    async open() {
      return {
        status: 200,
        chunks: (async function* never(): AsyncGenerator<string> {
          await new Promise<void>(() => undefined);
        })(),
      };
    },
  };
}

/** A session read the test answers when it chooses. */
function heldSessionRead(): {
  read: () => Promise<Session | null>;
  answer: (session: Session | null) => void;
} {
  let answer!: (session: Session | null) => void;
  const held = new Promise<Session | null>((resolve) => {
    answer = resolve;
  });
  return { read: () => held, answer: (session) => answer(session) };
}

async function screenWith(
  readSessionImpl?: () => Promise<Session | null>,
  secureBackendImpl?: () => Promise<SecureBackend>,
) {
  return render(
    <ConversationScreen
      fetchImpl={historyFetch()}
      onBack={jest.fn()}
      readSessionImpl={readSessionImpl}
      secureBackendImpl={secureBackendImpl}
      source={silentSource()}
      taskId={TASK_ID}
    />,
  );
}

describe("R-rn-session-read-stall the conversation's session read", () => {
  it("KIN-MOBILE-001 R4: a session read that never answers leaves the loading skeleton at the bound and offers one retry", async () => {
    jest.useFakeTimers();
    try {
      const read = jest.fn(
        () => new Promise<Session | null>(() => undefined),
      );
      const screen = await screenWith(read);

      // Before the bound the screen is still honestly loading.
      expect(screen.getByLabelText(t("common.loading"))).toBeTruthy();
      expect(screen.queryByText(t("sessions.loadErrorHint"))).toBeNull();

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
      });

      // The bound names the read failure, not a refused session: the stored
      // session was never read, so `pairing.expired` would be a lie.
      expect(screen.getByText(t("sessions.loadErrorHint"))).toBeTruthy();
      expect(screen.queryByText(t("pairing.expired"))).toBeNull();
      expect(screen.queryByLabelText(t("common.loading"))).toBeNull();
      // One cue, one retry (TASTE §15).
      expect(screen.getAllByTestId("conversation:retry")).toHaveLength(1);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("KIN-MOBILE-001 R4: a late session answer after the bound still opens the conversation", async () => {
    jest.useFakeTimers();
    try {
      const held = heldSessionRead();
      const screen = await screenWith(held.read);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
      });
      expect(screen.getByText(t("sessions.loadErrorHint"))).toBeTruthy();

      // The Keychain answers after the deadline while the screen is still
      // the one that asked: the answer replaces the failure (AGENTS.md §11).
      await act(async () => {
        held.answer(SESSION);
      });

      await waitFor(() =>
        expect(screen.getByText("the answer is 42")).toBeTruthy(),
      );
      expect(screen.queryByText(t("sessions.loadErrorHint"))).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("KIN-MOBILE-001 R4: retry after a timed-out session read opens the conversation once the read answers", async () => {
    jest.useFakeTimers();
    try {
      const first = heldSessionRead();
      const second = heldSessionRead();
      const read = jest
        .fn<() => Promise<Session | null>>()
        .mockImplementationOnce(first.read)
        .mockImplementationOnce(second.read);
      const screen = await screenWith(read);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
      });
      expect(screen.getByText(t("sessions.loadErrorHint"))).toBeTruthy();

      await act(async () => {
        fireEvent.press(screen.getByTestId("conversation:retry"));
      });

      // The retry is a fresh read, and the screen waits on it rather than
      // leaving the old failure standing.
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(t("sessions.loadErrorHint"))).toBeNull();
      expect(screen.getByLabelText(t("common.loading"))).toBeTruthy();

      await act(async () => {
        second.answer(SESSION);
      });

      await waitFor(() =>
        expect(screen.getByText("the answer is 42")).toBeTruthy(),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("KIN-MOBILE-001 R4: retry after a timed-out session read asks the Keychain a second time", async () => {
    jest.useFakeTimers();
    try {
      // The real tokenStore against an in-memory Keychain: the first native
      // read never answers, which is exactly the stall. Only the platform
      // module is injected — the single-flight read under test is production.
      let reads = 0;
      const backend: SecureBackend = {
        getItemAsync: async () => {
          reads += 1;
          if (reads === 1) {
            return await new Promise<string | null>(() => undefined);
          }
          return JSON.stringify(SESSION);
        },
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      };
      const screen = await screenWith(undefined, async () => backend);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(SESSION_READ_TIMEOUT_MS);
      });
      expect(screen.getByText(t("sessions.loadErrorHint"))).toBeTruthy();
      expect(reads).toBe(1);

      await act(async () => {
        fireEvent.press(screen.getByTestId("conversation:retry"));
      });

      // The retry reached the platform: a second native read, not the shared
      // promise that never settled (R-rn-session-read-stall).
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() =>
        expect(screen.getByText("the answer is 42")).toBeTruthy(),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

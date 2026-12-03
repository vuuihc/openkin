import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { t } from "../i18n";
import { createThread, type ThreadBanner, type ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

/**
 * R-rn-offline-cause — the conversation banner names the same three causes the
 * connect screen does, and either network cause offers exactly the one retry
 * (KIN-MOBILE-001 §3 断线, TASTE 15). A late answer from an older visit never
 * repaints the newer cause (AGENTS.md §11).
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

function state(banner: ThreadBanner): ThreadState {
  return {
    taskId: TASK_ID,
    title: "A conversation",
    status: "ready",
    turns: [
      {
        kind: "user",
        item: { kind: "message", key: "user-1", speaker: "you", text: "hello" },
      },
    ],
    running: false,
    sendQueue: [],
    banner,
    reason: banner === "offline" ? "offline" : banner === "unreachable" ? "unreachable" : null,
  };
}

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("R-rn-offline-cause conversation banner", () => {
  it("R-rn-offline-cause: the banner names 设备离线 when the phone has no network", async () => {
    const screen = await render(
      <ConversationView onBack={() => undefined} state={state("offline")} t={t} />,
    );

    expect(screen.getByText(t("pairing.deviceOffline"))).toBeTruthy();
    expect(screen.queryByText(t("pairing.nodeUnreachable"))).toBeNull();
  });

  it("R-rn-offline-cause: the banner names 网络不可达 when the node does not answer", async () => {
    const screen = await render(
      <ConversationView
        onBack={() => undefined}
        state={state("unreachable")}
        t={t}
      />,
    );

    expect(screen.getByText(t("pairing.nodeUnreachable"))).toBeTruthy();
    expect(screen.queryByText(t("pairing.deviceOffline"))).toBeNull();
  });

  it("R-rn-offline-cause: either cause offers exactly one retry", async () => {
    for (const banner of ["offline", "unreachable"] as const) {
      const onReconnect = jest.fn();
      const screen = await render(
        <ConversationView
          onBack={() => undefined}
          onReconnect={onReconnect}
          state={state(banner)}
          t={t}
        />,
      );

      expect(screen.getAllByTestId("conversation:reconnect")).toHaveLength(1);
      // The banner owns the retry; the blank/error screen's own retry is not
      // drawn beside a readable transcript (TASTE 15).
      expect(screen.queryByTestId("conversation:retry")).toBeNull();
      await fireEvent.press(screen.getByTestId("conversation:reconnect"));
      expect(onReconnect).toHaveBeenCalledTimes(1);
      await screen.unmount();
    }
  });

  it("R-rn-offline-cause: a read that fails with the phone offline publishes the 设备离线 banner", async () => {
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: (async () => {
        throw new TypeError("Network request failed");
      }) as unknown as typeof fetch,
      networkProbe: async () => ({ isConnected: false }),
    });

    const loaded = await model.load();

    expect(loaded.reason).toBe("offline");
    expect(loaded.banner).toBe("offline");
    model.close();
  });

  it("R-rn-offline-cause: a dead stream on an offline phone publishes the 设备离线 banner", async () => {
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: (async (input: string) =>
        String(input).includes("/events")
          ? ok([])
          : ok({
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
            })) as unknown as typeof fetch,
      // The stream gives up at once: one failed open and no retry budget.
      source: {
        async open() {
          throw new TypeError("Network request failed");
        },
      },
      networkProbe: async () => ({ isConnected: false }),
      backoff: { maxAttempts: 0 },
    });

    await model.start();

    // The dead connection has no reason of its own; the phone's probe is what
    // turns it into 设备离线 instead of blaming the node.
    await waitFor(() => expect(model.getState().banner).toBe("offline"));
    model.close();
  });

  it("R-rn-offline-cause: a probe answer that lands after the stream reconnected does not repaint the banner", async () => {
    let opens = 0;
    // The reconnected stream stays open: the test ends with it live, exactly
    // like a screen still reading a healthy conversation.
    const chunks = (async function* openForever() {
      await new Promise<never>(() => {});
    })();
    const source = {
      async open() {
        opens += 1;
        if (opens === 1) throw new TypeError("Network request failed");
        return { status: 200, chunks };
      },
    };
    let resolveProbe: (next: { isConnected: boolean }) => void = () => {};
    const probe = jest.fn(
      () =>
        new Promise<{ isConnected: boolean }>((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: (async (input: string) =>
        String(input).includes("/events")
          ? ok([])
          : ok({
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
            })) as unknown as typeof fetch,
      source,
      networkProbe: probe,
      backoff: { maxAttempts: 0 },
    });

    // The first stream gives up on an offline phone; its probe is still out.
    await model.start();
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    expect(model.getState().banner).toBeNull();

    // The reader's retry opens a new stream, which connects and reports its own
    // status. `close()` runs only after the assertions below, so a repaint here
    // can only come from the epoch guard failing to drop the dead phone's older
    // answer (AGENTS.md §11); deleting that guard repaints `offline` below.
    await model.start();
    await waitFor(() => expect(opens).toBe(2));

    resolveProbe({ isConnected: false });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(model.getState().banner).toBeNull();
    expect(model.getState().reason).toBeNull();
    model.close();
  });

  it("R-rn-offline-cause: a late answer from an older visit does not overwrite the newer cause", async () => {
    const pending: Array<{
      resolve: (response: Response) => void;
      reject: (error: unknown) => void;
    }> = [];
    let calls = 0;
    const impl = jest.fn((_url: string) => {
      calls += 1;
      if (calls <= 2) {
        return new Promise<Response>((resolve, reject) => {
          pending.push({ resolve, reject });
        });
      }
      // The newer visit gets a node that answered 500: 网络不可达.
      return Promise.resolve(ok({}, 500));
    }) as unknown as typeof fetch;
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: impl,
      networkProbe: async () => ({ isConnected: false }),
    });

    const older = model.load();
    const newer = model.load();
    await newer;
    expect(pending).toHaveLength(2);
    expect(model.getState().banner).toBe("unreachable");

    // The older visit was offline when it finally answers; it belongs to a
    // flow the reader has left and must not repaint the newer cause.
    pending[0].reject(new TypeError("Network request failed"));
    pending[1].reject(new TypeError("Network request failed"));
    await older;

    await waitFor(() => expect(model.getState().banner).toBe("unreachable"));
    expect(model.getState().reason).toBe("unreachable");
    model.close();
  });

  it("R-rn-reconnect-band-starvation: the reading surface shows the reconnect band while the stream is starved", async () => {
    const screen = await render(
      <ConversationView
        onBack={() => undefined}
        state={state("resuming")}
        t={t}
      />,
    );

    // One sentence and no control, over the transcript that stays exactly
    // where it was (TASTE 15): the band's own surface, reached by the
    // starved-stream trigger the model now publishes.
    const band = screen.getByTestId("conversation:reconnect-band");
    expect(band).toBeTruthy();
    expect(screen.getByText(t("app.reconnecting"))).toBeTruthy();
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
  });
});

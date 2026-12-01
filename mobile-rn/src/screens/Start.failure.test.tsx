import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { t } from "../i18n";
import { listTasksPath } from "../api/transport";
import { createStartDraftMemory } from "../start/startModel";
import { answeringFetch, devices, storedSession } from "../start/testSupport";
import ListScreen from "./ListScreen";
import StartScreen from "./StartScreen";

/**
 * KIN-START-002 §5/§6 — a failed create keeps the draft and names one reason;
 * an offline target disables send; a failed list read never takes the list's
 * local 新建 entry away.
 */

async function renderDraft(overrides: Record<string, unknown> = {}) {
  const draft = createStartDraftMemory();
  const screen = await render(
    <StartScreen
      devices={devices()}
      draft={draft}
      onClose={jest.fn()}
      onCreated={jest.fn()}
      readSessionImpl={storedSession}
      {...overrides}
    />,
  );
  return { screen, draft };
}

describe("KIN-START-002 §5/§6 failures keep the draft and name one reason", () => {
  it("KIN-START-002 §5: a failed create keeps the draft and retries without a second task", async () => {
    const { impl, calls } = answeringFetch(500);
    const { screen } = await renderDraft({ fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "keep me");
    await waitFor(() =>
      expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(false),
    );
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(screen.getByText(t("start.sendFailed"))).toBeTruthy());
    // The draft is exactly what the reader wrote, and one POST has run.
    expect(screen.getByTestId("start-prompt").props.value).toBe("keep me");
    expect(calls).toHaveLength(1);
    // The same send, not a new conversation: the retry runs the one POST again.
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(screen.getByTestId("start-prompt").props.value).toBe("keep me");
  });

  it("KIN-START-002 §5: an unreachable node names one reason and keeps the draft", async () => {
    const { impl } = answeringFetch(503);
    const { screen, draft } = await renderDraft({ fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "still here");
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(screen.getByText(t("start.sendFailed"))).toBeTruthy());
    // The draft survives in the field and in the app session's memory; the
    // button now offers the same send again rather than a dead end.
    expect(screen.getByTestId("start-prompt").props.value).toBe("still here");
    expect(draft.read()?.prompt).toBe("still here");
    expect(screen.getByText(t("common.retry"))).toBeTruthy();
  });

  it("KIN-START-002 §5: no online device disables send and says why", async () => {
    const { impl, calls } = answeringFetch();
    const { screen } = await renderDraft({ devices: devices(false), fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "hello");
    // D4's default needs an online device; with none, the draft names the
    // reason and send stays off instead of firing at a dead machine.
    expect(screen.getByText(t("start.noDevice"))).toBeTruthy();
    expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("start-send"));
    expect(calls).toHaveLength(0);
  });

  it("KIN-START-002 §1: a failed list read leaves the 新建 entry usable", async () => {
    const machines: Machine[] = [
      { id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] },
    ];
    const onStart = jest.fn();
    const failing = jest.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ code: "boom" }),
    })) as unknown as typeof fetch;
    const screen = await render(
      <ListScreen
        fetchImpl={failing}
        machines={machines}
        onNeedsPairing={jest.fn()}
        onOpen={jest.fn()}
        onStart={onStart}
        readSessionImpl={storedSession}
        selfDeviceId="dev-a"
      />,
    );
    // The entry is a local action: it is there before the page and stays
    // after the read fails.
    await fireEvent.press(screen.getByTestId("list-start"));
    expect(onStart).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(screen.getByTestId("list-start")).toBeTruthy());
    expect(failing).toHaveBeenCalledWith(
      expect.stringContaining(listTasksPath()),
      expect.anything(),
    );
  });
});

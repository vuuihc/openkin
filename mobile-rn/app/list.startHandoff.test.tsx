import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Machine } from "../../ui/src/lib/devices";
import { listTasksPath } from "../src/api/transport";
import type { Session } from "../src/auth/tokenStore";
import { t } from "../src/i18n";
import { createListMemory } from "../src/list/listModel";
import ListScreen from "../src/screens/ListScreen";
import { readStartHandoffState } from "../src/start/startModel";

/**
 * KIN-START-003 §4 — the list hands the draft its read status and refresh,
 * so the sheet retries re-read the list instead of calling a no-op.
 */

const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";

const MACHINES: Machine[] = [
  { id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] },
];

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

describe("KIN-START-003 the list's handoff to the draft", () => {
  it("KIN-START-003 §4: opening the draft from a failed list hands it that read and the list's refresh", async () => {
    let calls = 0;
    const fetchImpl = jest.fn(async (input: string) => {
      if (!input.endsWith(listTasksPath())) return ok([]);
      calls += 1;
      return ok({}, 500);
    }) as unknown as typeof fetch;
    const onStart = jest.fn();
    const screen = await render(
      <ListScreen
        fetchImpl={fetchImpl}
        machines={MACHINES}
        memory={createListMemory()}
        onNeedsPairing={jest.fn()}
        onOpen={jest.fn()}
        onStart={onStart}
        readSessionImpl={storedSession}
        selfDeviceId="dev-a"
      />,
    );
    await waitFor(() =>
      expect(screen.getByText(t("sessions.loadError"))).toBeTruthy(),
    );
    expect(calls).toBe(1);

    await fireEvent.press(screen.getByTestId("list-start"));
    expect(onStart).toHaveBeenCalledTimes(1);
    const handoff = readStartHandoffState();
    expect(handoff.status).toBe("failed");

    // 重试 in either sheet is this refresh: it must re-read the list itself.
    await act(async () => {
      handoff.refresh();
    });
    await waitFor(() => expect(calls).toBe(2));
  });
});

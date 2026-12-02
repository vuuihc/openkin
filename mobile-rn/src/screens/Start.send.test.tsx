import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { t } from "../i18n";
import type { DeviceGroup } from "../list/listModel";
import { buildStartDevices, createStartDraftMemory } from "../start/startModel";
import {
  ORIGIN,
  answeringFetch,
  devices,
  storedSession,
  task,
} from "../start/testSupport";
import StartScreen from "./StartScreen";

/**
 * KIN-START-002 §3/§5 — the draft sends once, with the target and the run
 * settings the device reported. The session read and fetch are injected, so
 * the POST under inspection is the one production would make.
 */

async function renderDraft(overrides: Record<string, unknown> = {}) {
  const onCreated = jest.fn();
  const draft = createStartDraftMemory();
  const screen = await render(
    <StartScreen
      devices={devices()}
      draft={draft}
      onClose={jest.fn()}
      onCreated={onCreated}
      readSessionImpl={storedSession}
      {...overrides}
    />,
  );
  return { screen, onCreated, draft };
}

describe("KIN-START-002 §3/§5 the draft sends once", () => {
  it("KIN-START-002 §3: an empty or whitespace draft keeps send disabled and sends nothing", async () => {
    const { impl, calls } = answeringFetch();
    const { screen } = await renderDraft({ fetchImpl: impl });
    expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "   \n  ");
    expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("start-send"));
    expect(calls).toHaveLength(0);
  });

  it("KIN-START-002 §5: a valid draft POSTs once with the target and the run settings", async () => {
    const { impl, calls } = answeringFetch();
    const { screen, onCreated } = await renderDraft({ fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "Summarise the report");
    await waitFor(() =>
      expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(false),
    );
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("task-1"));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${ORIGIN}/api/tasks`);
    expect(calls[0]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({
      agent: "claude",
      cwd: "/work/alpha",
      prompt: "Summarise the report",
      permission_mode: "default",
      model: "opus",
      executing_device_id: "dev-a",
    });
  });

  it("KIN-START-002 §5: the per-device entry lands with that device selected", async () => {
    const { impl } = answeringFetch();
    const { screen, onCreated } = await renderDraft({ deviceId: "dev-b", fetchImpl: impl });
    await waitFor(() =>
      expect(screen.getByTestId("start-target").props.accessibilityLabel).toContain("Studio"),
    );
    expect(screen.getByTestId("start-target").props.accessibilityLabel).toContain("Beta");
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("KIN-START-002 §5: one tap cannot create two conversations", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[] = [];
    const impl = jest.fn(async (url: string) => {
      calls.push(url);
      await gate;
      return { ok: true, status: 201, json: async () => task() } as unknown as Response;
    }) as unknown as typeof fetch;
    const { screen, onCreated } = await renderDraft({ fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "hello");
    await fireEvent.press(screen.getByTestId("start-send"));
    expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(screen.getByTestId("start-send"));
    expect(calls).toHaveLength(1);
    release!();
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it("KIN-START-002 §5: a multi-root project sends the row's real cwd, not the lower-cased key", async () => {
    // A project record whose heading key is its first root, lower-cased, with
    // the only row living in a second root: the draft must post that row's
    // real path, which the heading key cannot spell.
    const secondRoot = "/Work/Gamma";
    const groups: DeviceGroup[] = [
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
            rows: [
              {
                id: "task-1",
                title: "Report",
                agentId: "claude",
                at: 1000,
                timeLabel: "now",
                statusKey: null,
                status: "running",
                pending: 0,
                remote: false,
              },
            ],
          },
        ],
      },
    ];
    const machines: Machine[] = [
      {
        id: "dev-a",
        label: "Laptop",
        isSelf: true,
        online: true,
        roots: ["/Work/Alpha", secondRoot],
        agents: [
          {
            id: "claude",
            name: "Claude Code",
            installed: true,
            available: true,
            models: ["opus"],
            defaultModel: "opus",
            permissionModes: ["default"],
          },
        ],
      },
    ];
    const built = buildStartDevices(
      groups,
      [{ ...task(), cwd: secondRoot }],
      machines,
    );
    const { impl, calls } = answeringFetch();
    const { screen, onCreated } = await renderDraft({ devices: built, fetchImpl: impl });
    await fireEvent.changeText(screen.getByTestId("start-prompt"), "Summarise the report");
    await waitFor(() =>
      expect(screen.getByTestId("start-send").props.accessibilityState?.disabled).toBe(false),
    );
    await fireEvent.press(screen.getByTestId("start-send"));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("task-1"));
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ cwd: secondRoot });
  });
});

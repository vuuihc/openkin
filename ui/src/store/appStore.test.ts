import { beforeEach, describe, expect, it } from "vitest";
import { SHELL_VIEW } from "../lib/panels";
import { useAppStore } from "./appStore";

const store = () => useAppStore.getState();

beforeEach(() => useAppStore.setState({ shownPanel: null, lensPick: null }));

describe("appStore", () => {
  it("toggles, shows, and hides shownPanel for the active view only", () => {
    store().togglePanel("task-1", "files");
    expect(store().shownPanel).toEqual({ view: "task-1", id: "files" });
    store().togglePanel(SHELL_VIEW, "terminal");
    expect(store().shownPanel).toEqual({ view: SHELL_VIEW, id: "terminal" });
    store().togglePanel(SHELL_VIEW, "terminal");
    expect(store().shownPanel).toBeNull();

    store().showPanel("task-1", "files");
    store().showPanel("task-1", "files");
    expect(store().shownPanel).toEqual({ view: "task-1", id: "files" });

    store().hidePanel("task-2");
    expect(store().shownPanel).toEqual({ view: "task-1", id: "files" });
    store().hidePanel("task-1");
    expect(store().shownPanel).toBeNull();
    store().hidePanel("task-1");
    expect(store().shownPanel).toBeNull();
  });

  it("tracks workspace lens pick and starts wsStatus as connecting", () => {
    expect(store().wsStatus).toBe("connecting");
    store().pickWorkspaceLens("task-1", "generation:w1", "files");
    expect(store().lensPick).toEqual({ taskId: "task-1", view: "generation:w1", lens: "files" });
    store().pickWorkspaceLens("task-1", "source", "changes");
    expect(store().lensPick).toEqual({ taskId: "task-1", view: "source", lens: "changes" });
  });
});

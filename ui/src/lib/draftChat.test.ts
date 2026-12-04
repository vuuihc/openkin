import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
});

class MiniTarget {
  private listeners = new Map<string, Set<EventListener>>();
  addEventListener(type: string, fn: EventListener) {
    (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn);
  }
  removeEventListener(type: string, fn: EventListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event: { type: string }) {
    for (const fn of this.listeners.get(event.type) ?? []) fn(event as Event);
    return true;
  }
}

vi.stubGlobal("window", new MiniTarget());
vi.stubGlobal("CustomEvent", class CustomEvent { constructor(public type: string) {} });

const {
  clearDraftPrompt,
  draftSurfaceActive,
  getDraftAttachments,
  getDraftPrompt,
  setDraftAttachments,
  setDraftPrompt,
  subscribeDraft,
} = await import("./draftChat");

describe("draftChat", () => {
  beforeEach(() => store.clear());
  afterEach(() => {
    clearDraftPrompt();
    setDraftAttachments([]);
  });

  it("persists/clears prompt and notifies subscribers", () => {
    const fn = vi.fn();
    const unsub = subscribeDraft(fn);
    setDraftPrompt("hello draft");
    expect(getDraftPrompt()).toBe("hello draft");
    expect(fn).toHaveBeenCalled();
    setDraftPrompt("");
    expect(getDraftPrompt()).toBe("");
    unsub();
  });

  it("persists, clears, and ignores malformed attachments", () => {
    const attachments = [
      { id: "upload-1.png", name: "diagram.png", mime: "image/png", size: 1234, url: "/api/uploads/upload-1.png", path: "/tmp/kin/uploads/upload-1.png" },
    ];
    setDraftAttachments(attachments);
    expect(getDraftAttachments()).toEqual(attachments);
    setDraftAttachments([]);
    expect(getDraftAttachments()).toEqual([]);

    store.set("kin_draft_attachments", JSON.stringify([{ id: "incomplete" }]));
    expect(getDraftAttachments()).toEqual([]);
  });

  it.each([
    ["/new", true, true],
    ["/new", false, true],
    ["/sessions", true, true],
    ["/sessions/", true, true],
    ["/sessions", false, false],
    ["/tasks/abc", true, false],
    ["/settings", true, false],
  ])("draftSurfaceActive(%s, wide=%s) -> %s", (path, wide, want) => {
    expect(draftSurfaceActive(path, wide)).toBe(want);
  });

  it("is wired into AppShell.tsx", () => {
    const shell = readFileSync(fileURLToPath(new URL("../components/layout/AppShell.tsx", import.meta.url)), "utf8");
    expect(shell).toContain("draftSurfaceActive(location.pathname, wide)");
  });
});

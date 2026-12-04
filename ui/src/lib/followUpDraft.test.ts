import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  get length() { return store.size; },
});

const { clearFollowUpDraft, getFollowUpDraft, setFollowUpDraft } = await import("./followUpDraft");

describe("followUpDraft", () => {
  beforeEach(() => store.clear());

  it("stores, isolates, updates, and clears prompt + attachments per task", () => {
    expect(getFollowUpDraft("task-1")).toEqual({ prompt: "", attachments: [], updatedAt: 0 });
    const attachments = [
      { id: "u1.png", name: "diagram.png", mime: "image/png", size: 1234, url: "/api/uploads/u1.png", path: "/tmp/u1.png" },
    ];
    setFollowUpDraft("task-a", { prompt: "follow up", attachments });
    setFollowUpDraft("task-b", { prompt: "other" });

    expect(getFollowUpDraft("task-a")).toMatchObject({ prompt: "follow up", attachments });
    expect(getFollowUpDraft("task-a").updatedAt).toBeGreaterThan(0);
    expect(getFollowUpDraft("task-b")).toMatchObject({ prompt: "other", attachments: [] });

    setFollowUpDraft("task-a", { prompt: "   ", attachments: [] });
    expect(store.has("kin_followup_draft:task-a")).toBe(false);
    expect(getFollowUpDraft("task-a").prompt).toBe("");

    clearFollowUpDraft("task-b");
    expect(getFollowUpDraft("task-b").prompt).toBe("");
  });

  it("ignores malformed JSON, drops incomplete attachments, and prunes beyond cap", () => {
    store.set("kin_followup_draft:t1", "{not-json");
    expect(getFollowUpDraft("t1")).toEqual({ prompt: "", attachments: [], updatedAt: 0 });

    store.set(
      "kin_followup_draft:t1",
      JSON.stringify({
        prompt: "hi",
        attachments: [{ id: "bad" }, { id: "ok.txt", name: "ok.txt", mime: "text/plain", size: 1, url: "/api/uploads/ok.txt", path: "/tmp/ok.txt" }],
        updatedAt: 1,
      }),
    );
    expect(getFollowUpDraft("t1").attachments.map((a) => a.id)).toEqual(["ok.txt"]);

    const now = Date.now();
    for (let i = 0; i < 45; i++) {
      store.set(`kin_followup_draft:old-${i}`, JSON.stringify({ prompt: `p${i}`, attachments: [], updatedAt: now - (45 - i) * 1000 }));
    }
    setFollowUpDraft("fresh", { prompt: "newest" });
    expect(getFollowUpDraft("fresh").prompt).toBe("newest");
    expect(Array.from(store.keys()).filter((k) => k.startsWith("kin_followup_draft:")).length).toBeLessThanOrEqual(40);
    expect(store.has("kin_followup_draft:fresh")).toBe(true);
  });
});

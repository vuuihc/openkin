// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetLastConversation, lastConversation, rememberLastConversation } from "./lastConversation";

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("lastConversation", () => {
  it("remembers latest conversation, forgets only matching id, and handles storage failure", () => {
    expect(lastConversation()).toBeNull();
    rememberLastConversation("task-1");
    rememberLastConversation("task-2");
    expect(lastConversation()).toBe("task-2");

    forgetLastConversation("task-old");
    expect(lastConversation()).toBe("task-2");
    forgetLastConversation("task-2");
    forgetLastConversation();
    expect(lastConversation()).toBeNull();

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    expect(() => rememberLastConversation("task-1")).not.toThrow();
    expect(lastConversation()).toBeNull();
  });
});

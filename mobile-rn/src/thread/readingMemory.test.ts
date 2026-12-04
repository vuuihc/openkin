import { describe, expect, it } from "@jest/globals";
import { createReadingMemory } from "./readingMemory";

describe("KIN-MOBILE-001 §3 leaving and coming back", () => {
  it("KIN-MOBILE-001 §3: an unseen conversation has no reading place", () => {
    const memory = createReadingMemory();

    expect(memory.read("task-never-opened")).toBeNull();
  });

  it("KIN-MOBILE-001 §3: the last place is read back per conversation", () => {
    const memory = createReadingMemory();

    memory.write("task-a", { offset: 120, pinned: false });

    expect(memory.read("task-a")).toEqual({ offset: 120, pinned: false });
    // A conversation never reads another conversation's place (AGENTS.md §11).
    expect(memory.read("task-b")).toBeNull();

    memory.write("task-a", { offset: 0, pinned: true });
    expect(memory.read("task-a")).toEqual({ offset: 0, pinned: true });
    expect(memory.read("task-b")).toBeNull();
  });
});

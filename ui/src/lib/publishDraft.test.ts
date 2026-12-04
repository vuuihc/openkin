import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../api/client";
import { publishDraftFrom } from "./publishDraft";

const message = (seq: number, role: string, text: string, partial = false): TaskEvent =>
  ({ seq, type: "message", payload: { role, content: [{ type: "text", text }], partial } }) as unknown as TaskEvent;

describe("publishDraftFrom", () => {
  it("picks newest/streaming assistant reply, trims heading/list prefix, and ignores user messages", () => {
    expect(
      publishDraftFrom([
        message(1, "user", "please fix"),
        message(2, "assistant", "## Fix the parser\n\nIt now handles empty input."),
      ]),
    ).toEqual({ title: "Fix the parser", body: "## Fix the parser\n\nIt now handles empty input." });

    expect(publishDraftFrom([message(1, "assistant", "First."), message(2, "assistant", "Second.")]).title).toBe("Second.");
    expect(publishDraftFrom([message(1, "assistant", "Part 1 ", true), message(2, "assistant", "Part 2.", true)]).title).toBe(
      "Part 1 Part 2.",
    );
    expect(
      publishDraftFrom([
        message(1, "assistant", "Part 1 ", true),
        message(2, "assistant", "Part 2.", true),
        message(3, "assistant", "Final answer."),
      ]).body,
    ).toBe("Final answer.");
    expect(
      publishDraftFrom([message(1, "assistant", "Old."), message(2, "assistant", "Streaming", true)]).body,
    ).toBe("Streaming");
    expect(publishDraftFrom([message(1, "assistant", "Done."), message(2, "user", "thanks!")]).body).toBe("Done.");
    expect(publishDraftFrom([message(1, "assistant", "- Add retry\n- and test")]).title).toBe("Add retry");
  });

  it("handles empty answers and clamps oversized titles/bodies", () => {
    expect(publishDraftFrom([message(1, "user", "go")])).toEqual({ title: "", body: "" });
    expect(publishDraftFrom([])).toEqual({ title: "", body: "" });

    const draft = publishDraftFrom([message(1, "assistant", `${"x".repeat(200)}\n\n${"y".repeat(20000)}`)]);
    expect(draft.title.length).toBeLessThanOrEqual(121);
    expect(draft.title.endsWith("…")).toBe(true);
    expect(draft.body.length).toBeLessThanOrEqual(16001);
    expect(draft.body.endsWith("…")).toBe(true);
  });
});

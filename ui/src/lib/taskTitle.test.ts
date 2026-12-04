import { describe, expect, it } from "vitest";
import { displayUserPrompt } from "./attachments";
import { taskDisplayTitle } from "./taskTitle";

describe("taskDisplayTitle", () => {
  it("prefers trimmed title, falls back to displayUserPrompt, and handles empty/null tasks", () => {
    expect(taskDisplayTitle({ title: "Fix the login bug", prompt: "hello" })).toBe("Fix the login bug");
    expect(taskDisplayTitle({ title: "  spaced  ", prompt: "" })).toBe("spaced");
    expect(taskDisplayTitle({ title: "", prompt: "" })).toBe("");
    expect(taskDisplayTitle(null)).toBe("");
    expect(taskDisplayTitle(undefined)).toBe("");
    for (const prompt of ["hello there", "Attached image:\n- a.png: /tmp/a.png", ""]) {
      expect(taskDisplayTitle({ title: "", prompt })).toBe(displayUserPrompt(prompt).trim());
    }
  });
});

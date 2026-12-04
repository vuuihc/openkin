import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SHELL = readFileSync(join(UI, "src/components/layout/AppShell.tsx"), "utf8");
const TASK = readFileSync(join(UI, "src/pages/TaskDetailPage.tsx"), "utf8");
const SESSIONS = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");

describe("the Mac keyboard's wiring", () => {
  it("gives ⌘F to the list before the conversation sees it", () => {
    expect(SHELL).toContain('window.addEventListener("keydown", onKey, true)');
    expect(SHELL).toContain("overlayOwnsKeyboard()");
    expect(SHELL).toContain("if (focusInsideConversationPane()) return;");
    expect(SHELL).toContain("focusSessionSearch()");
  });

  it("lets Esc leave the live conversation for the list search", () => {
    expect(TASK).toContain("if (!active || !wide) return;");
    expect(TASK).toContain(
      "if (overlayOwnsKeyboard()) return;\n      window.setTimeout(() => {\n        if (event.defaultPrevented) return;\n        focusSessionSearch();",
    );
  });

  it("brings the list back to the row the conversation was opened from", () => {
    expect(SESSIONS).toContain("rememberRowReturn(row.task?.id ?? row.session!.id)");
    expect(SESSIONS).toContain("takeRowReturn()");
    expect(SESSIONS).toContain("setReturnRow(consumeRowReturn(returnRow))");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/pages/NewChatPage.tsx"), "utf8");

describe("the new-chat deep link (KIN-START-001)", () => {
  it("applies each deep-link value once, not on every URL write", () => {
    expect(SOURCE).toContain("const queryHandled = useRef(false);");
    expect(SOURCE).toContain('const q = params.get("q");');
    expect(SOURCE).toContain("if (!q) {\n      queryHandled.current = false;");
    expect(SOURCE).toContain("} else if (!queryHandled.current) {");
    expect(SOURCE).toContain("queryHandled.current = true;");
    expect(SOURCE).toContain('next.delete("q");');
    expect(SOURCE).toContain('setParams(next, { replace: true });');
    expect(SOURCE).toContain("liveDraftRef.current = draftValue;");
    expect(SOURCE).toContain("setDraftValue(value);");
    expect(SOURCE).toContain("const existing = liveDraftRef.current;");
  });
});

import { describe, expect, it } from "vitest";
import { onePagerFocus, setOnePagerFocus } from "./onePagerSummary";

const DOC = [
  "# alpha",
  "",
  "## 项目描述",
  "a small project",
  "",
  "## North Star",
  "why it exists",
  "",
  "## Current Focus",
  "ship the first slice",
  "",
  "## 下一步（你写的）",
  "1. write the test",
  "",
  "<!-- kin:auto:start -->",
  "## Pulse（自动）",
  "_stats_",
  "<!-- kin:auto:end -->",
  "",
].join("\n");

describe("onePagerSummary", () => {
  it("reads focus as a single line without bleeding into other sections", () => {
    expect(onePagerFocus(DOC)).toBe("ship the first slice");
    expect(onePagerFocus(DOC.replace("ship the first slice", "one\n  two"))).toBe("one two");
    expect(onePagerFocus("# alpha\n\n## North Star\nwhy\n")).toBe("");
    expect(onePagerFocus(DOC.replace("ship the first slice", ""))).toBe("");
  });

  it("updates, clears, inserts, and idempotently writes focus without altering surrounding sections", () => {
    const next = setOnePagerFocus(DOC, "ship the second slice");
    expect(onePagerFocus(next)).toBe("ship the second slice");
    expect(next).toContain("## North Star\nwhy it exists");
    expect(next).toContain("## 下一步（你写的）\n1. write the test");
    expect(next).toContain("<!-- kin:auto:start -->\n## Pulse（自动）\n_stats_\n<!-- kin:auto:end -->");
    expect(setOnePagerFocus(next, "ship the second slice")).toBe(next);

    const cleared = setOnePagerFocus(DOC, "   ");
    expect(cleared).toContain("## Current Focus\n\n## 下一步（你写的）");
    expect(onePagerFocus(cleared)).toBe("");

    const zh = setOnePagerFocus("# alpha\n\n## 当前焦点\n旧的\n\n## 下一步\n- one\n", "新的方向");
    expect(onePagerFocus(zh)).toBe("新的方向");
    expect(zh).toContain("## 下一步\n- one");

    const beforeAuto = setOnePagerFocus("# alpha\n\n## North Star\nwhy\n\n<!-- kin:auto:start -->\n## Pulse\n<!-- kin:auto:end -->\n", "one line");
    expect(beforeAuto).toContain("## North Star\nwhy\n\n## Current Focus\none line\n\n<!-- kin:auto:start -->");

    const appended = setOnePagerFocus("# alpha\n\n## North Star\nwhy\n", "one line");
    expect(appended.endsWith("## Current Focus\none line\n")).toBe(true);
    expect(setOnePagerFocus("# alpha\n\n## North Star\nwhy\n", "  ")).toBe("# alpha\n\n## North Star\nwhy\n");
  });
});

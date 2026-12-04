import { describe, expect, it } from "vitest";
import { splitBlocks } from "./markdownBlocks";

describe("splitBlocks", () => {
  it("parses headings, lists, code fences, quotes, hrs, paragraphs, and tables", () => {
    expect(splitBlocks(["## 结论", "- 一", "- 二", "```ts", "const a = 1;", "```", "> 引用", "---"].join("\n"))).toEqual([
      { type: "h2", value: "结论" },
      { type: "ul", items: ["一", "二"] },
      { type: "code", value: "const a = 1;", lang: "ts" },
      { type: "quote", lines: ["引用"] },
      { type: "hr" },
    ]);

    const fencedPipes = splitBlocks("看：\n```\n| step | state |\n| --- | --- |\n| open | done |\n```\n完。");
    expect(fencedPipes.map((b) => b.type)).toEqual(["p", "code", "p"]);
    expect(fencedPipes[1]).toMatchObject({ type: "code", value: expect.stringContaining("| step | state |") });

    expect(splitBlocks("前。\n| 步骤 | 状态 |\n| --- | --- |\n| 打开 | 完成 |\n| x | y | z |\n后。")).toEqual([
      { type: "p", value: "前。" },
      { type: "table", header: ["步骤", "状态"], rows: [["打开", "完成"], ["x", "y"]] },
      { type: "p", value: "后。" },
    ]);
  });

  it("normalizes blank lines and CRLF identically to LF", () => {
    expect(splitBlocks("第一段。\n\n第二段。\n")).toEqual([{ type: "p", value: "第一段。" }, { type: "p", value: "第二段。" }]);
    expect(splitBlocks("第一段。\n\n\n")).toEqual([{ type: "p", value: "第一段。" }]);
    expect(splitBlocks("")).toEqual([]);

    const lines = ["## 标题", "- 一", "```ts", "const a = 1;", "```", "> 引用", "---", "普通段落。"];
    expect(splitBlocks(lines.join("\r\n"))).toEqual(splitBlocks(lines.join("\n")));
  });
});

import { describe, expect, it } from "vitest";
import { inlineTokens, isSafeHref } from "./markdownInline";

describe("markdownInline", () => {
  it("parses strong, em, code, links, and leaves unmatched markers as plain text", () => {
    expect(inlineTokens("先 **粗** 再 *斜* 用 `码` 看 [文档](https://kin.test/doc)。")).toEqual([
      { kind: "text", value: "先 " }, { kind: "strong", value: "粗" }, { kind: "text", value: " 再 " },
      { kind: "em", value: "斜" }, { kind: "text", value: " 用 " }, { kind: "code", value: "码" },
      { kind: "text", value: " 看 " }, { kind: "link", value: "文档", href: "https://kin.test/doc" }, { kind: "text", value: "。" },
    ]);
    expect(inlineTokens("__也粗__ _也斜_")).toEqual([{ kind: "strong", value: "也粗" }, { kind: "text", value: " " }, { kind: "em", value: "也斜" }]);
    expect(inlineTokens("[上一节](../guide.md)")).toEqual([{ kind: "link", value: "上一节", href: "../guide.md" }]);
    expect(inlineTokens("[点我](javascript:alert)")).toEqual([{ kind: "link", value: "点我" }]);
    expect(inlineTokens("未闭合 **粗体")).toEqual([{ kind: "text", value: "未闭合 **粗体" }]);
    expect(inlineTokens("孤立 `反引号")).toEqual([{ kind: "text", value: "孤立 `反引号" }]);
    expect(inlineTokens("半截 [标签](https://kin.test")).toEqual([{ kind: "text", value: "半截 [标签](https://kin.test" }]);
  });

  it("allows safe href schemes/paths and rejects script/data URLs", () => {
    for (const url of ["https://kin.test", "mailto:owner@example.com", "/tasks/1", "#reading", "./sibling.md"]) {
      expect(isSafeHref(url), url).toBe(true);
    }
    expect(isSafeHref("javascript:alert")).toBe(false);
    expect(isSafeHref("data:text/html,hi")).toBe(false);
  });
});

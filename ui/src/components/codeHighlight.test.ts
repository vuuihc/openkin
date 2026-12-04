import { describe, expect, it } from "vitest";
import { HIGHLIGHT_LANGUAGES, highlight, resolveLanguage } from "./codeHighlight";

describe("codeHighlight", () => {
  it("tokenizes supported languages, marks diffs, and returns null for unknown/empty labels", () => {
    const goHtml = highlight('package main\n\nfunc main() { fmt.Println("hi") }\n', "go");
    expect(goHtml).toContain("hljs-keyword");
    expect(goHtml).toContain("hljs-string");

    const diffHtml = highlight("@@ -1 +1 @@\n-old name\n+new name\n", "diff");
    expect(diffHtml).toContain("hljs-deletion");
    expect(diffHtml).toContain("hljs-addition");

    for (const lang of ["brainfuck", "text", undefined, ""]) {
      expect(highlight("x", lang)).toBeNull();
    }
  });

  it("emits span elements only and escapes hostile HTML", () => {
    const hostile = "<script>alert(1)</script>\n<img src=x onerror=\"alert(1)\">\n&lt;ok&gt; &amp; &#65;";
    for (const fence of ["html", "xml", "markdown", "bash", "json"]) {
      const html = highlight(hostile, fence)!;
      const tags = html.match(/<[^>]*>/g) ?? [];
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) expect(tag).toMatch(/^<\/?span( class="[^"]*")?>$/);
      expect(html.replace(/<[^>]*>/g, "")).not.toContain("<");
    }
    expect(highlight(hostile, "html")!.replace(/<[^>]*>/g, "")).toContain("&lt;script&gt;");
  });

  it("resolves fence info strings, registered languages, and chat aliases", () => {
    for (const [label, expected] of [
      ['ts title="a.ts"', "ts"],
      ["go:internal/api.go", "go"],
      ["tsx{1,3}", "tsx"],
    ] as const) {
      expect(resolveLanguage(label)).toBe(expected);
    }
    expect(HIGHLIGHT_LANGUAGES.length).toBeGreaterThan(20);
    for (const name of HIGHLIGHT_LANGUAGES) {
      expect(resolveLanguage(name)).toBe(name);
      expect(highlight("x = 1", name)).not.toBeNull();
    }
    for (const [alias, canonical] of Object.entries({
      sh: "bash", ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
      py: "python", yml: "yaml", rs: "rust", md: "markdown", patch: "diff", golang: "go",
      html: "xml", toml: "ini", cs: "csharp", "c++": "cpp", rb: "ruby",
      docker: "dockerfile", mk: "makefile", kt: "kotlin",
    })) {
      expect(resolveLanguage(alias)).toBe(alias);
      expect(resolveLanguage(canonical)).toBe(canonical);
    }
  });
});

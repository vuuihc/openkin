import { describe, expect, it } from "vitest";
import { PROJECT_INSTRUCTIONS_MAX, projectInstructions } from "./projectInstructions";

describe("projectInstructions", () => {
  it("extracts instructions in zh/en headings preserving line breaks and stopping at next heading or managed block", () => {
    const doc = [
      "# alpha",
      "## North Star\nwhy",
      "## 工作方式\n先跑 make test\n不要手改 generated/\n\n- 先读 docs/README.md\n- 再看 ADR 0013",
      "## 下一步（你写的）\n1. ship it",
    ].join("\n\n");
    expect(projectInstructions(doc)).toEqual({
      text: "先跑 make test\n不要手改 generated/\n\n- 先读 docs/README.md\n- 再看 ADR 0013",
      truncated: false,
    });
    expect(projectInstructions("# a\n\n## How to work here\nrun tests\n").text).toBe("run tests");
    expect(projectInstructions("# a\n\n## Instructions\nrun tests\n").text).toBe("run tests");
    expect(projectInstructions("# a\n\n## 工作方式\nrun tests\n\n<!-- kin:auto:start -->\n## Pulse\n_stats_\n").text).toBe("run tests");
  });

  it.each([
    "",
    "# a\n\n## North Star\nwhy\n",
    "# a\n\n## 工作方式\n\n## Next\n- one\n",
    "# a\n\n## 工作方式\n-\n",
    "# a\n\n## 工作方式\n—\n",
    "# a\n\n## 工作方式\n \n\t\n",
  ])("returns empty for missing/placeholder instructions %j", (md) => {
    expect(projectInstructions(md)).toEqual({ text: "", truncated: false });
  });

  it("caps by Unicode code points at PROJECT_INSTRUCTIONS_MAX", () => {
    const atLimit = "工".repeat(PROJECT_INSTRUCTIONS_MAX);
    expect(projectInstructions(`# a\n\n## 工作方式\n${atLimit}\n`)).toEqual({ text: atLimit, truncated: false });

    const emoji = "😀".repeat(PROJECT_INSTRUCTIONS_MAX + 1);
    const got = projectInstructions(`# a\n\n## 工作方式\n${emoji}\n`);
    expect(got).toEqual({ text: "😀".repeat(PROJECT_INSTRUCTIONS_MAX) + "…", truncated: true });
    expect(Array.from(got.text)).toHaveLength(PROJECT_INSTRUCTIONS_MAX + 1);
  });
});

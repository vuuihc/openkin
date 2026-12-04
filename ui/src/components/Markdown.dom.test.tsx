// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import Markdown from "./Markdown";

describe("Markdown", () => {
  it("renders GFM tables, preserves prose pipes, and keeps fenced pipe tables as pre/code", () => {
    const { container } = render(
      <Markdown text={"Here is the plan:\n| step | state |\n| --- | --- |\n| open | done |\n| closed | skipped |\nThat is all."} />,
    );
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect([...container.querySelectorAll("th")].map((c) => c.textContent)).toEqual(["step", "state"]);
    expect([...container.querySelectorAll("td")].map((c) => c.textContent)).toEqual(["open", "done", "closed", "skipped"]);

    const prose = "Use the a | b operator when the shell needs both.";
    const pView = render(<Markdown text={prose} />);
    expect(pView.container.querySelectorAll("table")).toHaveLength(0);
    expect(pView.container.querySelector("p")?.textContent).toBe(prose);

    const fenced = render(<Markdown text={"Run this sample:\n```\n| step | state |\n| --- | --- |\n| open | done |\n```"} />);
    expect(fenced.container.querySelectorAll("table")).toHaveLength(0);
    expect(fenced.container.querySelector("pre")?.textContent).toContain("| step | state |");
  });

  it("styles inline strong, em, code, safe links, and neutralizes javascript: links", () => {
    const { container } = render(<Markdown text={"一段 **粗体** 与 *斜体* 与 `npm test` 与 [文档](https://kin.test/doc)。"} />);
    const p = container.querySelector("p")!;
    expect(p.querySelector("strong")?.className).toBe("font-semibold text-kin-text");
    expect(p.querySelector("em")?.className).toBe("italic text-kin-secondary");
    expect(p.querySelector("code")?.className).toBe("rounded bg-[var(--kin-fill-strong)] px-1 py-0.5 text-body font-mono text-kin-blue-ink");
    const link = p.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://kin.test/doc");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer noopener");
    expect(link.className).toBe("text-kin-blue-ink underline decoration-kin-blue/40 underline-offset-2 hover:decoration-kin-blue");
    expect(p.textContent).not.toContain("**");
    expect(p.textContent).not.toContain("`");

    const unsafe = render(<Markdown text={"见 [点我](javascript:alert)。"} />);
    expect(unsafe.container.querySelector("a")).toBeNull();
    expect(unsafe.container.querySelector("span")?.textContent).toBe("点我");
    expect(unsafe.container.textContent).toBe("见 点我。");
  });
});

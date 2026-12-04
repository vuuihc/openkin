import { describe, expect, it } from "@jest/globals";
import { render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { MessageBody } from "./MarkdownBody";

const MESSAGE = ["依次执行：", "| 步骤 | 状态 |", "| --- | --- |", "| 打开 | 完成 |", "以上。"].join("\n");

function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((c) => strings(c, out));
  else if (node && typeof node === "object" && (node as { children?: unknown }).children !== undefined) {
    strings((node as { children?: unknown }).children, out);
  }
  return out;
}

describe("KIN-MOBILE-001 R4 drawing a table", () => {
  it("KIN-MOBILE-001 R4: renders horizontal scroll table with header roles, no raw dividers, and preserved order", async () => {
    const view = await render(<MessageBody text={MESSAGE} textStyle={{ fontSize: 16 }} />);

    expect(view.getByTestId("conversation:table:0").props.horizontal).toBe(true);
    const cell = StyleSheet.flatten(view.getByText("打开").props.style);
    expect(cell.flex).toBeUndefined();
    expect(cell.width).not.toBe("100%");
    expect(cell.flexShrink).toBe(0);

    const headers = view.getAllByRole("header");
    expect(headers).toHaveLength(2);
    expect(headers[0].props.children).toBe("步骤");
    expect(headers[1].props.children).toBe("状态");
    expect(view.getByText("打开")).toBeTruthy();
    expect(view.getByText("完成")).toBeTruthy();

    const drawn = strings(view.toJSON());
    expect(drawn.length).toBeGreaterThan(0);
    for (const text of drawn) {
      expect(text).not.toContain("|");
      expect(text.trim()).not.toMatch(/^:?-+:?$/);
    }

    expect(view.getByText("依次执行：")).toBeTruthy();
    expect(view.getByText("以上。")).toBeTruthy();
    expect(drawn.indexOf("依次执行：")).toBeLessThan(drawn.indexOf("步骤"));
    expect(drawn.indexOf("步骤")).toBeLessThan(drawn.indexOf("以上。"));
  });
});

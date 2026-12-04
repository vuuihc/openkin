import { describe, expect, it } from "vitest";
import { bodyBytes, MAX_BODY_BYTES, MAX_TITLE_CHARS, publishWordsRefusal } from "./publishWords";
import { en, zh } from "../i18n";

const at = (cat: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((c, p) => (c as Record<string, unknown> | undefined)?.[p], cat);

describe("publishWords", () => {
  it("validates title/body bounds and resolves localized bodyTooLong messages", () => {
    expect(publishWordsRefusal({ title: "Add thing", body: "It works." })).toBe("");
    expect(publishWordsRefusal({ title: "   ", body: "b" })).toBe("publish.needsTitle");
    expect(publishWordsRefusal({ title: "标".repeat(MAX_TITLE_CHARS), body: "" })).toBe("");

    const key = publishWordsRefusal({ title: "t", body: "x".repeat(MAX_BODY_BYTES + 1) });
    expect(key).toBe("publish.bodyTooLong");
    for (const cat of [en, zh]) {
      expect(String(at(cat, key))).toContain("32");
    }

    const multibyte = "标".repeat(20000);
    expect(multibyte.length).toBeLessThan(MAX_BODY_BYTES);
    expect(bodyBytes(multibyte)).toBeGreaterThan(MAX_BODY_BYTES);
    expect(publishWordsRefusal({ title: "t", body: multibyte })).toBe("publish.bodyTooLong");
  });
});

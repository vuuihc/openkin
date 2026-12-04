import { describe, expect, it } from "vitest";
import { displayUserPrompt, parseUserPrompt, stripAttachmentBlock } from "./attachments";

describe("attachments", () => {
  it("strips local paths for display and extracts image/file metadata", () => {
    const imgRaw = "what is this?\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png";
    expect(displayUserPrompt(imgRaw)).toBe("what is this?\n\nAttached image: shot.png");
    expect(stripAttachmentBlock(imgRaw)).not.toContain("/Users");
    expect(parseUserPrompt(imgRaw)).toEqual({
      text: "what is this?\n\nAttached image: shot.png",
      images: [{ name: "shot.png", src: "/api/uploads/abc.png" }],
      files: [],
    });

    expect(displayUserPrompt("Attached file:\n- notes.txt: /tmp/notes.txt")).toBe("Attached file: notes.txt");
    expect(displayUserPrompt("hello")).toBe("hello");
    expect(parseUserPrompt("hello")).toEqual({ text: "hello", images: [], files: [] });

    const spaced = "look\n\nAttached image:\n- a b.png: /Users/me/my shots/a b.png";
    expect(displayUserPrompt(spaced)).toBe("look\n\nAttached image: a b.png");
    expect(parseUserPrompt(spaced).images).toEqual([{ name: "a b.png", src: "/api/uploads/a%20b.png" }]);

    const mixed = "look\n\nAttached files:\n- a.png: /tmp/up/a.png\n- notes.pdf: /tmp/up/notes.pdf\n- b.JPG: /tmp/up/b.JPG";
    expect(parseUserPrompt(mixed)).toEqual({
      text: "look\n\nAttached file: a.png, notes.pdf, b.JPG",
      images: [{ name: "a.png", src: "/api/uploads/a.png" }, { name: "b.JPG", src: "/api/uploads/b.JPG" }],
      files: ["notes.pdf"],
    });
  });
});

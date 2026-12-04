import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import {
  TABLE_MAX_COLUMNS,
  TABLE_MAX_ROWS,
  fileBaseName,
  fileExtension,
  parseDelimited,
  previewKind,
  tableDelimiter,
  workspaceErrorMessage,
} from "./workspacePreview";

describe("workspacePreview", () => {
  it.each([
    ["image", ["shot.png", "shot.PNG", "photo.jpeg", "photo.jpg", "anim.gif", "shot.webp", "shot.bmp", "favicon.ico", "shot.avif", "/repo/assets/logo.png"]],
    ["table", ["data.csv", "DATA.CSV", "data.tsv"]],
    ["binary", ["report.pdf", "bundle.zip", "app.wasm", "font.woff2", "letter.docx", "budget.xlsx", "deck.pptx"]],
    ["media", ["clip.mp4", "clip.mov", "clip.webm", "track.mp3", "track.m4a", "track.wav", "track.ogg", "track.flac"]],
    ["text", ["logo.svg", "Makefile", "Dockerfile", ".bashrc", "notes.txt", "main.go", "data.dat"]],
  ] as const)("classifies %s files", (expected, names) => {
    for (const name of names) expect([name, previewKind(name)]).toEqual([name, expected]);
  });

  it("reads extension, table delimiter, and basename across POSIX and Windows paths", () => {
    expect(tableDelimiter("data.csv")).toBe(",");
    expect(tableDelimiter("data.tsv")).toBe("\t");
    expect(tableDelimiter("notes.txt")).toBe(",");
    expect(fileExtension("/repo/v1.2/README")).toBe("");
    expect(fileExtension("C:\\repo\\shot.png")).toBe("png");
    expect(fileExtension(".bashrc")).toBe("");
    expect(fileExtension("archive.tar.gz")).toBe("gz");
    expect(fileBaseName("/repo/assets/shot.png")).toBe("shot.png");
    expect(fileBaseName("C:\\repo\\assets\\shot.png")).toBe("shot.png");
    expect(fileBaseName("shot.png")).toBe("shot.png");
  });

  it.each([
    ["basic CSV", "a,b\n1,2\n", ",", [["a", "b"], ["1", "2"]]],
    ["TSV", "a\tb\tc", "\t", [["a", "b", "c"]]],
    ["trailing newline + CRLF", "a,b\r\n", ",", [["a", "b"]]],
    ["blank line in middle", "a\n\nb\n", ",", [["a"], [""], ["b"]]],
    ["quoted delimiter", 'name,note\n"Smith, John",hi\n', ",", [["name", "note"], ["Smith, John", "hi"]]],
    ["doubled quotes", 'a\n"say ""hi"""\n', ",", [["a"], ['say "hi"']]],
    ["quoted newline", 'a,b\n"line one\nline two",2\n', ",", [["a", "b"], ["line one\nline two", "2"]]],
    ["unclosed quote", 'a\n"unfinished\nmore', ",", [["a"], ["unfinished\nmore"]]],
    ["empty", "", ",", []],
  ])("parseDelimited: %s", (_label, text, delim, expected) => {
    expect(parseDelimited(text, delim)).toEqual({ rows: expected, truncated: false });
  });

  it("enforces row and column truncation bounds", () => {
    const exact = parseDelimited(Array.from({ length: TABLE_MAX_ROWS }, (_, i) => `r${i}`).join("\n"), ",");
    expect(exact.rows).toHaveLength(TABLE_MAX_ROWS);
    expect(exact.truncated).toBe(false);

    const overRows = parseDelimited(Array.from({ length: TABLE_MAX_ROWS + 1 }, (_, i) => `r${i}`).join("\n"), ",");
    expect(overRows.rows).toHaveLength(TABLE_MAX_ROWS);
    expect(overRows.rows[TABLE_MAX_ROWS - 1]).toEqual([`r${TABLE_MAX_ROWS - 1}`]);
    expect(overRows.truncated).toBe(true);

    const overCols = parseDelimited(Array.from({ length: TABLE_MAX_COLUMNS + 1 }, (_, i) => `c${i}`).join(","), ",");
    expect(overCols.rows[0]).toHaveLength(TABLE_MAX_COLUMNS);
    expect(overCols.rows[0]![TABLE_MAX_COLUMNS - 1]).toBe(`c${TABLE_MAX_COLUMNS - 1}`);
    expect(overCols.truncated).toBe(true);
  });

  it("unwraps daemon API error envelopes or falls back cleanly", () => {
    expect(workspaceErrorMessage(new ApiError(400, "file exceeds 4194304 bytes"), "fallback")).toBe("file exceeds 4194304 bytes");
    expect(workspaceErrorMessage(new ApiError(500, '{"error":"git failed"}'), "fallback")).toBe("git failed");
    expect(workspaceErrorMessage(new Error("offline"), "fallback")).toBe("offline");
    expect(workspaceErrorMessage(undefined, "fallback")).toBe("fallback");
  });
});

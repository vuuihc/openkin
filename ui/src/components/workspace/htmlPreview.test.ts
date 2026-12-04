// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PREVIEW_CSP, buildPreviewDocument, isHtmlPath, previewDocumentIsEmpty } from "./htmlPreview";

const parse = (doc: string) => new DOMParser().parseFromString(doc, "text/html");

describe("htmlPreview", () => {
  it("detects .html/.htm paths", () => {
    expect(isHtmlPath("index.html")).toBe(true);
    expect(isHtmlPath("/repo/design/DESIGN.HTM")).toBe(true);
    expect(isHtmlPath("notes.html.txt")).toBe(false);
    expect(isHtmlPath("html")).toBe(false);
    expect(isHtmlPath("index.htmx")).toBe(false);
  });

  it("preserves safe styles and data PNG images while stripping executable/external content and enforcing CSP", () => {
    const safeDoc = buildPreviewDocument(
      '<style>p { padding: 6px; }</style><p class="lead" style="margin: 0">Hello</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="dot" width="12" height="12">',
    );
    expect(safeDoc).toContain("p { padding: 6px; }");
    const safeParsed = parse(safeDoc);
    expect(safeParsed.body.querySelector("p")?.getAttribute("class")).toBe("lead");
    expect(safeParsed.body.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");

    const hostileDoc = buildPreviewDocument(`
      <meta http-equiv="refresh" content="0; url=https://example.com">
      <meta http-equiv="Content-Security-Policy" content="default-src *">
      <script>alert(1)</script><a href="https://example.com">go</a>
      <form action="https://example.com"><input name="q"></form>
      <iframe src="https://example.com"></iframe><object data="x"></object><embed src="x">
      <link rel="stylesheet" href="https://example.com/x.css"><base href="https://example.com/">
      <img src="https://example.com/x.png"><img src="data:image/svg+xml;base64,PHN2Zz4=">
      <img srcset="https://example.com/a.png 1x, data:image/png;base64,iVBORw0KGgo= 2x">
      <style>@import url(https://example.com/x.css); p { color: red; }</style>
      <style>p { background: url(https://example.com/x.png); color: blue; }</style>
      <style>p { color: green; }</style>
      <p onclick="alert(1)" style="background: url(https://example.com/x.png); color: pink">ok</p>
    `);
    expect(hostileDoc.toLowerCase()).not.toContain('http-equiv="refresh"');
    expect(hostileDoc).not.toContain("https://example.com");
    expect(hostileDoc).not.toContain("data:image/svg");
    expect(hostileDoc).not.toContain("srcset");
    const parsed = parse(hostileDoc);
    for (const sel of ["script", "a", "form", "input", "iframe", "object", "embed", "link", "base", "img"]) {
      expect(parsed.querySelector(sel)).toBeNull();
    }
    const p = parsed.querySelector("p")!;
    expect(p.textContent).toBe("ok");
    expect(p.hasAttribute("style")).toBe(false);
    expect(p.getAttributeNames().filter((n) => n.startsWith("on"))).toEqual([]);
    const css = Array.from(parsed.querySelectorAll("style")).map((s) => s.textContent ?? "").join("\n");
    expect(css).toContain("color: green");
    expect(css).not.toContain("color: red");
    expect(css).not.toContain("color: blue");
    const csp = parsed.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
    expect(csp).toHaveLength(1);
    expect(csp[0]!.getAttribute("content")).toBe(PREVIEW_CSP);
    expect(PREVIEW_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
  });

  it("detects visually empty documents", () => {
    expect(previewDocumentIsEmpty(buildPreviewDocument(""))).toBe(true);
    expect(previewDocumentIsEmpty(buildPreviewDocument("   \n<div></div>"))).toBe(true);
    expect(previewDocumentIsEmpty(buildPreviewDocument("<style>p{color:red}</style>"))).toBe(true);
    expect(previewDocumentIsEmpty(buildPreviewDocument("<p>hi</p>"))).toBe(false);
    expect(previewDocumentIsEmpty(buildPreviewDocument('<img src="data:image/png;base64,iVBORw0KGgo=">'))).toBe(false);
  });
});

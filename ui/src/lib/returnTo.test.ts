import { describe, expect, it } from "vitest";
import { returnToFrom, safeReturnTo } from "./returnTo";

describe("returnTo", () => {
  it("preserves search and hash on returnToFrom and sanitizes unsafe pathnames", () => {
    expect(returnToFrom({ pathname: "/tasks/t1", search: "?panel=files&file=a%20b.html", hash: "#frag" })).toBe(
      "/tasks/t1?panel=files&file=a%20b.html#frag",
    );
    expect(returnToFrom({ pathname: "/routines", search: "", hash: "" })).toBe("/routines");
    expect(returnToFrom({ pathname: "", search: "", hash: "" })).toBe("/");
    expect(returnToFrom({ pathname: "/%09/evil.example.com", search: "", hash: "" })).toBe("/");
  });

  it.each([
    ["//evil.example/x", "/"],
    ["/\\evil.example/x", "/"],
    ["https://evil.example/x", "/"],
    ["/%09/evil.example.com", "/"],
    ["/%0d%0a/evil.example.com", "/"],
    ["/%00evil.example.com", "/"],
    ["/%7fevil.example.com", "/"],
    ["/%2F/evil.example.com", "/"],
    ["/%2f%2fevil.example.com", "/"],
    ["/%5Cevil.example.com", "/"],
    ["/%2509/evil.example.com", "/"],
    ["/a%zz", "/"],
    ["/%80evil.example.com", "/"],
    ["/a%25b", "/"],
    ["/\t/evil.example.com", "/"],
    ["  /tasks/t1?x=1  ", "/tasks/t1?x=1"],
    ["/caf%C3%A9", "/caf%C3%A9"],
    ["/tasks/a%20b", "/tasks/a%20b"],
    ["/tasks/t1?panel=files&file=a%20b.html#frag", "/tasks/t1?panel=files&file=a%20b.html#frag"],
    ["/tasks/t1?panel=files&file=src%2Fa%20b.ts", "/tasks/t1?panel=files&file=src%2Fa%20b.ts"],
    ["  /settings  ", "/settings"],
  ])("safeReturnTo(%j) -> %j", (input, want) => {
    expect(safeReturnTo(input)).toBe(want);
  });
});

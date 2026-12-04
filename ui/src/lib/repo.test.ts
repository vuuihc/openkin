import { describe, expect, it } from "vitest";
import { repoLink } from "./repo";

describe("repoLink", () => {
  it.each([
    ["github.com/owner/app", { label: "owner/app", href: "https://github.com/owner/app" }],
    ["GitHub.com/owner/app", { label: "owner/app", href: "https://github.com/owner/app" }],
    ["gitlab.com/owner/app", { label: "gitlab.com/owner/app", href: "" }],
    ["github.com", { label: "github.com", href: "" }],
    ["", null],
    ["   ", null],
    [null, null],
    [undefined, null],
  ])("repoLink(%s)", (raw, want) => {
    expect(repoLink(raw)).toEqual(want);
  });
});

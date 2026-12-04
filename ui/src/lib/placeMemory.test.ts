// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { rememberedProject, rememberProject } from "./placeMemory";

describe("placeMemory", () => {
  beforeEach(() => localStorage.clear());

  it("isolates projects per machine, clears blanks, and survives corrupt/prototype keys", () => {
    rememberProject("device-studio", "/srv/gamma");
    rememberProject("", "/work/alpha");
    rememberProject("device-studio", "/srv/delta");
    expect([rememberedProject("device-studio"), rememberedProject(""), rememberedProject("device-nas")]).toEqual([
      "/srv/delta",
      "/work/alpha",
      "",
    ]);

    rememberProject("device-studio", "  ");
    expect(rememberedProject("device-studio")).toBe("");

    for (const bad of ["{not json", "[1,2]"]) {
      localStorage.setItem("kin_place_projects", bad);
      expect(rememberedProject("device-studio")).toBe("");
    }
    expect(rememberedProject("constructor")).toBe("");
    expect(rememberedProject("toString")).toBe("");
  });
});

import { describe, expect, it } from "vitest";
import { getRecipe, listRecipes, renderRecipe } from "./catalog";

describe("recipes catalog", () => {
  it("renders placeholders, defaults empty user_note, and lists built-in recipes", () => {
    expect(renderRecipe("A={{project_name}} B={{cwd}} C={{user_note}}", { project_name: "Kin", cwd: "/tmp/x", user_note: "go" }))
      .toBe("A=Kin B=/tmp/x C=go");
    expect(renderRecipe("N={{user_note}}", {})).toContain("（无）");

    const prompt = renderRecipe(getRecipe("focus.continue").promptTemplate, { project_name: "Demo", cwd: "/repo" });
    expect(prompt.length).toBeGreaterThan(20);
    expect(prompt).toContain("Demo");

    const ids = listRecipes().map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["focus.continue", "cover.update", "project.memory.tidy"]));
  });
});

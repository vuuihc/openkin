import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));

const read = (rel: string) => readFileSync(join(UI, rel), "utf8");

describe("the composer's run-config face", () => {
  it("is hidden from md up unless the page asks for it at every width", () => {
    const composer = read("src/components/chat/Composer.tsx");
    expect(composer).toContain('footerWide ? "" : "md:hidden"');
    expect(composer).toContain("footerWide = false");
  });

  it("gives the session page one face at every width", () => {
    const source = read("src/components/task/TaskComposerDock.tsx");
    const footerAt = source.indexOf("footer={");
    expect(footerAt).toBeGreaterThan(-1);
    expect(source.indexOf("<RunConfigControl", footerAt)).toBeGreaterThan(footerAt);
    // The slot survives `md`: the face is the entry at every width.
    expect(source).toContain("footerWide");

    expect(source).not.toContain("<PermissionModePicker");
    expect(source).not.toContain("<ModelPicker");
    expect(source).not.toContain("hidden md:flex");
  });

  it("is the new-chat page's only run control, at every width", () => {
    const source = read("src/pages/NewChatPage.tsx");
    const footerAt = source.indexOf("footer={");
    expect(footerAt).toBeGreaterThan(-1);
    expect(source.indexOf("<RunConfigControl", footerAt)).toBeGreaterThan(footerAt);
    expect(source.indexOf("footerWide", footerAt)).toBeGreaterThan(footerAt);
    expect(source.indexOf("extraRows=")).toBeGreaterThan(footerAt);
    expect(source).not.toContain("desktopStrip");
    expect(source).not.toContain("md:flex items-center gap-x-2");
    expect(source.indexOf("setControlsOpen")).toBe(-1);
  });

  it("sizes every run-settings tap target by pointer, not by viewport", () => {
    const files = [
      "src/components/chat/RunConfigSheet.tsx",
      "src/pages/NewChatPage.tsx",
    ];
    for (const file of files) {
      const source = read(file);
      expect(source, `${file} asks the pointer`).toContain("useCoarsePointer");
      expect(source, `${file} has no viewport tap-size shrink`).not.toMatch(
        /sm:(?:min-h-7|min-h-0|min-w-0|h-\[26px\]|w-\[26px\])/,
      );
    }
  });

  it("puts the machine and the project in one row above the card", () => {
    const source = read("src/pages/NewChatPage.tsx");
    const composerAt = source.indexOf("<Composer");
    const placeAt = source.indexOf("<PlacePicker");
    expect(composerAt).toBeGreaterThan(-1);
    expect(placeAt).toBeGreaterThan(-1);
    expect(placeAt).toBeLessThan(composerAt);
    expect(source.indexOf("<ProjectSummaryCard", placeAt)).toBeGreaterThan(placeAt);

    expect(source).not.toContain('renderControl("cwd")');
    expect(source).not.toContain('renderControl("machine")');
    const extras = source.match(/const sheetExtraRows =[\s\S]*?;/)?.[0] ?? "";
    expect(extras).not.toBe("");
    expect(extras).not.toContain('"machine"');
    expect(extras).not.toContain('"cwd"');
    expect(extras).not.toContain('"dispatch"');
    for (const id of ['"branch"', '"routine"']) {
      expect(extras).toContain(id);
    }
  });
});

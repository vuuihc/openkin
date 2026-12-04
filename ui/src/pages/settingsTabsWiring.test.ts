// KIN-SETTINGS-001 — 改默认设置（J6）：本套件持有六组目录与已删面板的验收行。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { normalizeSettingsTab } from "../lib/areaNavigation";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/pages/SettingsPage.tsx"), "utf8");

function declaredTabIds(): string[] {
  const start = SOURCE.indexOf("const settingsTabs: SettingsTabItem[] = [");
  const end = SOURCE.indexOf("];", start);
  expect(start).toBeGreaterThan(-1);
  const body = SOURCE.slice(start, end);
  return [...body.matchAll(/\bid: "([a-z]+)"/g)].map((match) => match[1]);
}

describe("the settings page tabs", () => {
  it("offers exactly the six settings that are still used", () => {
    expect(declaredTabIds()).toEqual([
      "general",
      "agents",
      "operations",
      "providers",
      "advanced",
    ]);
  });

  it("still routes /agents on its own", () => {
    const app = readFileSync(join(UI, "src/App.tsx"), "utf8");
    expect(app).toContain('<Route path="/agents"');
  });

  it("normalizes an unknown tab to general", () => {
    for (const retired of ["remote", "notifications", "routing", "nope", "", null]) {
      expect(normalizeSettingsTab(retired)).toBe("general");
    }
    expect(normalizeSettingsTab("operations")).toBe("operations");
    expect(normalizeSettingsTab("advanced")).toBe("advanced");
  });

  it("reads the initial tab through the area table", () => {
    expect(SOURCE).toContain("normalizeSettingsTab");
    expect(SOURCE).not.toContain("settingsTabFromSearch");
  });

  it("renders no retired panel", () => {
    expect(SOURCE).not.toContain('id="remote"');
    expect(SOURCE).not.toContain('id="notifications"');
    expect(SOURCE).not.toContain("NativePushSettings");
    expect(SOURCE).not.toContain("PhoneSection");
    expect(SOURCE).not.toContain("RelayGuidance");
  });
});

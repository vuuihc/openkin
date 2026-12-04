import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const PAGE = readFileSync(join(UI, "src/pages/RoutinesPage.tsx"), "utf8");
const FIELDS = readFileSync(join(UI, "src/components/routine/RoutineScheduleFields.tsx"), "utf8");

describe("the routine form's next-run preview", () => {
  it("asks about the rule a save would send, zone included", () => {
    expect(PAGE).toContain(
      "return serializeRoutineRule(routineRule, null, ruleZone ?? localTimeZone());",
    );
    expect(PAGE).toContain("const rulePreviewAt = useRoutinePreview(rulePayload);");
  });

  it("asks nothing for a schedule that has no rule", () => {
    expect(PAGE).toContain('if (!routineRule || routineRule.kind === "once") return "";');
  });

  it("hands the daemon's answer to the schedule fields", () => {
    expect(PAGE).toContain("nextRunPreview={rulePreviewAt}");
    expect(FIELDS).toContain("nextRunPreview != null");
    expect(FIELDS).toContain('rule.kind !== "once"');
  });
});

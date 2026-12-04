import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
const FOLDS = readFileSync(join(UI, "src/lib/sessionListFolds.ts"), "utf8");

describe("the phone list's imported group", () => {
  it("folds a machine's imports until the reader opens them", () => {
    expect(SOURCE).toContain("resolveSessionListFolds(foldCandidates, folds)");
    expect(FOLDS).toContain("resolved[candidate.stateKey] = candidate.imported");
    expect(SOURCE).toContain("setSessionFold(stateKey, !foldIsOpen(stateKey, imported))");
    expect(SOURCE).toContain("collapsed={isBucketCollapsed({");
  });

  it("lets a search open every fold, imports included", () => {
    expect(SOURCE).toContain("searching,");
    expect(SOURCE).toContain("canToggle={!searching}");
  });

  it("counts the rows the group holds and names the heading with it", () => {
    expect(SOURCE).toContain('tr("sessions.imported", { count: String(bucket.rows.length) })');
    expect(SOURCE).toContain("aria-label={heading}");
  });

  it("draws the conversation mark instead of a project folder", () => {
    expect(SOURCE).toContain("{imported ? (\n            <IconSessions");
  });
});

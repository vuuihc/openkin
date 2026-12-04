import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
const ROW = readFileSync(join(UI, "src/components/sessions/SessionRow.tsx"), "utf8");

describe("the pinned section's machine label", () => {
  it("asks the shared rule about every row", () => {
    expect(SOURCE).toContain("deviceLabel={pinnedRowDeviceName(bucket.key, row, machines)}");
  });

  it("shows the answer on the row and reads it out", () => {
    expect(ROW).toContain("{deviceLabel}");
    expect(ROW).toContain("const label = [row.title, agent, at, status, deviceLabel]");
  });
});

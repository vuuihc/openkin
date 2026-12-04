import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "./relativeTime";

const NOW = Date.UTC(2026, 9, 23, 12, 0, 0);
const min = 60_000;
const hour = 60 * min;

describe("formatRelativeTime", () => {
  it("formats missing, relative, localized, >1 week date, and future timestamps", () => {
    expect(formatRelativeTime(0, NOW, "zh")).toBe("—");
    const twoMinZh = formatRelativeTime(NOW - 2 * min, NOW, "zh");
    expect(twoMinZh).toContain("2");
    expect(twoMinZh).toContain("分");
    expect(twoMinZh).not.toContain("2026");
    expect(twoMinZh).not.toMatch(/minute|ago/);
    expect(formatRelativeTime(NOW - 3 * hour, NOW, "zh")).not.toContain("2026");
    expect(formatRelativeTime(NOW - 2 * min, NOW, "en")).toContain("minute");

    const old = formatRelativeTime(NOW - 9 * 24 * hour, NOW, "zh");
    expect(old).not.toMatch(/前|ago/);
    expect(old.length).toBeGreaterThan(2);
    expect(formatRelativeTime(NOW + 5_000, NOW, "zh")).not.toBe("—");
  });
});

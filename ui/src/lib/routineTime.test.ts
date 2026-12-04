import { describe, expect, it } from "vitest";
import { formatInterval, formatWhen } from "./routineTime";

describe("routineTime", () => {
  it("formats timestamps and handles missing values", () => {
    expect([formatWhen(), formatWhen(null), formatWhen(0)]).toEqual(["—", "—", "—"]);
    const older = Date.UTC(2026, 0, 2, 3, 4, 5);
    const now = Date.now();
    expect(formatWhen(older)).toBe(new Date(older).toLocaleString());
    expect(formatWhen(now)).toBe(new Date(now).toLocaleString());
  });

  it.each([
    [5, "5s"],
    [59, "59s"],
    [60, "1m"],
    [90, "2m"],
    [3600, "1h"],
    [7200, "2h"],
    [86400, "1d"],
    [172800, "2d"],
  ])("formatInterval(%d) -> %s", (secs, want) => {
    expect(formatInterval(secs)).toBe(want);
  });
});

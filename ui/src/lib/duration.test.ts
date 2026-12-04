import { describe, expect, it } from "vitest";
import { formatElapsed, type Task } from "../api/client";
import { formatDuration } from "./duration";

describe("duration formatting", () => {
  it.each([
    [0, "<1s"],
    [999, "<1s"],
    [1_000, "1s"],
    [12_400, "12s"],
    [59_999, "59s"],
    [60_000, "1m 0s"],
    [80_000, "1m 20s"],
    [3_900_000, "1h 5m"],
    [7_200_000, "2h 0m"],
  ])("formatDuration(%d) -> %s", (ms, want) => {
    expect(formatDuration(ms)).toBe(want);
  });

  it("formats elapsed task durations", () => {
    expect(formatElapsed({ started_at: 5_000, finished_at: 5_000 } as unknown as Task)).toBe("0s");
    expect(formatElapsed({ started_at: 0, finished_at: 80_000 } as unknown as Task)).toBe("1m 20s");
  });
});

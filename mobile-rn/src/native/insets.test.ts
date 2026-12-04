import { describe, expect, it } from "@jest/globals";
import { composerBottomInset, HEADER_ROW_HEIGHT, headerTopInset, headerTotalHeight } from "./insets";

describe("KIN-MOBILE-001 R4/R7 safe-area arithmetic", () => {
  it.each([
    [59, 67, 56 + 67],
    [0, 12, 56 + 12],
  ])("headerTopInset(%i) === %i and headerTotalHeight === %i", (top, expectedTop, expectedTotal) => {
    expect(HEADER_ROW_HEIGHT).toBe(56);
    expect(headerTopInset(top)).toBe(expectedTop);
    expect(headerTotalHeight(top)).toBe(expectedTotal);
    expect(headerTotalHeight(top)).toBe(HEADER_ROW_HEIGHT + headerTopInset(top));
  });

  it.each([
    [34, 42],
    [0, 24],
  ])("composerBottomInset(%i) === %i", (bottom, expected) => {
    expect(composerBottomInset(bottom)).toBe(expected);
  });
});

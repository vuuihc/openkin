import { describe, expect, it } from "@jest/globals";
import {
  composerBottomInset,
  HEADER_ROW_HEIGHT,
  headerTopInset,
  headerTotalHeight,
} from "./insets";

describe("KIN-MOBILE-001 R4 safe-area arithmetic", () => {
  it("KIN-MOBILE-001 R4: insets: the header clears the notch and keeps a floor without one", () => {
    // A notched iPhone reports top 59; the header draws below it with 8pt of air.
    expect(headerTopInset(59)).toBe(67);
    expect(headerTopInset(0)).toBe(12);
  });

  it("KIN-MOBILE-001 R4: insets: the composer clears the home indicator and stays at 24 without one", () => {
    // The home indicator is 34pt tall; 8pt above it keeps Send off the bar.
    expect(composerBottomInset(34)).toBe(42);
    // No inset: the composer keeps the 24pt it has always had.
    expect(composerBottomInset(0)).toBe(24);
  });
});

describe("KIN-MOBILE-001 R7 header height", () => {
  it("KIN-MOBILE-001 R7: the header's total height adds the status-bar air to its row", () => {
    expect(headerTotalHeight(59)).toBe(HEADER_ROW_HEIGHT + 67);
    // No inset: the compact 12pt padding is still air above the same row.
    expect(headerTotalHeight(0)).toBe(HEADER_ROW_HEIGHT + 12);
  });

  it("KIN-MOBILE-001 R7: the header row is one constant", () => {
    expect(HEADER_ROW_HEIGHT).toBe(56);
    expect(headerTotalHeight(59)).toBe(HEADER_ROW_HEIGHT + headerTopInset(59));
    expect(headerTotalHeight(0)).toBe(HEADER_ROW_HEIGHT + headerTopInset(0));
  });
});

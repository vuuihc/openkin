import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { setLocale } from "../i18n";
import { formatRowTime } from "./rowTime";

const NOW = new Date(2026, 5, 12, 12).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

afterEach(() => {
  setLocale("zh");
  jest.restoreAllMocks();
});

describe("KIN-MOBILE-001 row time", () => {
  it("KIN-MOBILE-001 row time: a fresh row says just now in both locales", () => {
    for (const [locale, expected] of [
      ["zh", "刚刚"],
      ["en", "just now"],
    ] as const) {
      setLocale(locale);
      expect(formatRowTime(NOW, NOW)).toBe(expected);
      expect(formatRowTime(NOW - 59_999, NOW)).toBe(expected);
    }
  });

  it("KIN-MOBILE-001 row time: minutes hours and days are relative inside a week", () => {
    const cases = [
      [MINUTE, "1 分钟前", "1 minute ago"],
      [2 * MINUTE, "2 分钟前", "2 minutes ago"],
      [HOUR - 1, "59 分钟前", "59 minutes ago"],
      [HOUR, "1 小时前", "1 hour ago"],
      [3 * HOUR, "3 小时前", "3 hours ago"],
      [DAY - 1, "23 小时前", "23 hours ago"],
      [DAY, "1 天前", "1 day ago"],
      [3 * DAY, "3 天前", "3 days ago"],
      [7 * DAY - 1, "6 天前", "6 days ago"],
    ] as const;
    for (const [age, zh, en] of cases) {
      setLocale("zh");
      expect(formatRowTime(NOW - age, NOW)).toBe(zh);
      setLocale("en");
      expect(formatRowTime(NOW - age, NOW)).toBe(en);
    }
  });

  it("KIN-MOBILE-001 row time: a row older than a week prints a short date", () => {
    for (const [age, zh, en] of [
      [7 * DAY, "6月5日", "Jun 5"],
      [9 * DAY, "6月3日", "Jun 3"],
    ] as const) {
      setLocale("zh");
      expect(formatRowTime(NOW - age, NOW)).toBe(zh);
      setLocale("en");
      expect(formatRowTime(NOW - age, NOW)).toBe(en);
    }
    jest.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(() => {
      throw new RangeError("date formatting unavailable");
    });
    expect(formatRowTime(NOW - 9 * DAY, NOW)).toBe("");
  });

  it("KIN-MOBILE-001 row time: a missing clock prints nothing rather than a dash", () => {
    for (const locale of ["zh", "en"] as const) {
      setLocale(locale);
      expect(formatRowTime(0, NOW)).toBe("");
      expect(formatRowTime(-MINUTE, NOW)).toBe("");
      expect(formatRowTime(Number.NaN, NOW)).toBe("");
      expect(formatRowTime(Number.POSITIVE_INFINITY, NOW)).toBe("");
    }
  });

  it("KIN-MOBILE-001 row time: a future clock never prints a negative age", () => {
    for (const [locale, expected] of [
      ["zh", "刚刚"],
      ["en", "just now"],
    ] as const) {
      setLocale(locale);
      expect(formatRowTime(NOW + 5_000, NOW)).toBe(expected);
      expect(formatRowTime(NOW + 9 * DAY, NOW)).toBe(expected);
    }
  });
});

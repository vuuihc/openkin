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
  it.each([
    [0, "刚刚", "just now"],
    [59_999, "刚刚", "just now"],
    [MINUTE, "1 分钟前", "1 minute ago"],
    [2 * MINUTE, "2 分钟前", "2 minutes ago"],
    [HOUR - 1, "59 分钟前", "59 minutes ago"],
    [HOUR, "1 小时前", "1 hour ago"],
    [3 * HOUR, "3 小时前", "3 hours ago"],
    [DAY - 1, "23 小时前", "23 hours ago"],
    [DAY, "1 天前", "1 day ago"],
    [3 * DAY, "3 天前", "3 days ago"],
    [7 * DAY - 1, "6 天前", "6 days ago"],
    [7 * DAY, "6月5日", "Jun 5"],
    [9 * DAY, "6月3日", "Jun 3"],
    [-5_000, "刚刚", "just now"],
    [-9 * DAY, "刚刚", "just now"],
  ] as const)("KIN-MOBILE-001 row time: age %i -> %s / %s", (age, zh, en) => {
    setLocale("zh");
    expect(formatRowTime(NOW - age, NOW)).toBe(zh);
    setLocale("en");
    expect(formatRowTime(NOW - age, NOW)).toBe(en);
  });

  it("KIN-MOBILE-001 row time: invalid timestamps and throwing formatter print empty string", () => {
    for (const locale of ["zh", "en"] as const) {
      setLocale(locale);
      for (const bad of [0, -MINUTE, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(formatRowTime(bad, NOW)).toBe("");
      }
    }
    jest.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(() => {
      throw new RangeError("date formatting unavailable");
    });
    expect(formatRowTime(NOW - 9 * DAY, NOW)).toBe("");
  });
});

import { getLocale, t } from "../i18n";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

/** A row's clock in the phone's locale, without Intl.RelativeTimeFormat. */
export function formatRowTime(at: number, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return "";
  const elapsed = now - at;
  if (elapsed < MINUTE_MS) return t("time.justNow");
  if (elapsed < HOUR_MS) {
    const count = Math.floor(elapsed / MINUTE_MS);
    return count === 1
      ? t("time.minuteAgo", { count })
      : t("time.minutesAgo", { count });
  }
  if (elapsed < DAY_MS) {
    const count = Math.floor(elapsed / HOUR_MS);
    return count === 1
      ? t("time.hourAgo", { count })
      : t("time.hoursAgo", { count });
  }
  if (elapsed < WEEK_MS) {
    const count = Math.floor(elapsed / DAY_MS);
    return count === 1
      ? t("time.dayAgo", { count })
      : t("time.daysAgo", { count });
  }
  try {
    return new Date(at).toLocaleDateString(getLocale(), {
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}

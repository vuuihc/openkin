/**
 * KIN-MOBILE-001 R2b — the RN i18n adapter from ADR 0036 §2.
 *
 * Same signatures as `ui/src/i18n/index.ts` (`t`, `getLocale`, `setLocale`,
 * `subscribeLocale`) over shared catalogs plus phone-only labels. It touches
 * no browser global: the web module persists the locale in
 * `localStorage` and syncs tabs through `window`, which the RN bundle may not
 * reference. The catalogs are imported in place; the default locale is `zh`,
 * exactly as on the web.
 *
 * The catalogs are reached by relative path rather than the `@ui/*` alias so
 * the same module resolves under tsconfig, Metro and the jest-expo preset
 * (which does not read tsconfig `paths`). Phone-only disclosure labels extend
 * both catalogs here, without changing the shared console catalogue.
 */

import sharedEn from "../../ui/src/i18n/locales/en";
import sharedZh from "../../ui/src/i18n/locales/zh";

export type Locale = "zh" | "en";

const zh = {
  ...sharedZh,
  time: {
    justNow: "刚刚",
    minuteAgo: "{count} 分钟前",
    minutesAgo: "{count} 分钟前",
    hourAgo: "{count} 小时前",
    hoursAgo: "{count} 小时前",
    dayAgo: "{count} 天前",
    daysAgo: "{count} 天前",
  },
  chat: {
    ...sharedZh.chat,
    progress: {
      ...sharedZh.chat.progress,
      toolCalls: "{count} 个工具调用",
      allCompleted: "全部完成",
      runningCalls: "{count} 个运行中",
      failedCalls: "{count} 个失败",
    },
  },
};
const en: typeof zh = {
  ...sharedEn,
  time: {
    justNow: "just now",
    minuteAgo: "{count} minute ago",
    minutesAgo: "{count} minutes ago",
    hourAgo: "{count} hour ago",
    hoursAgo: "{count} hours ago",
    dayAgo: "{count} day ago",
    daysAgo: "{count} days ago",
  },
  chat: {
    ...sharedEn.chat,
    progress: {
      ...sharedEn.chat.progress,
      toolCalls: "{count} tool calls",
      allCompleted: "All completed",
      runningCalls: "{count} running",
      failedCalls: "{count} failed",
    },
  },
};
const catalogs: Record<Locale, typeof zh> = { zh, en };

export const DEFAULT_LOCALE: Locale = "zh";

let currentLocale: Locale = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  if (locale === currentLocale) return;
  currentLocale = locale;
  listeners.forEach((listener) => listener());
}

export function subscribeLocale(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

type Params = Record<string, string | number | undefined | null>;

/** Dot-path lookup with `{name}` interpolation. */
export function t(path: string, params?: Params): string {
  const catalog = catalogs[currentLocale] ?? catalogs.zh;
  const raw = lookup(catalog, path) ?? lookup(catalogs.zh, path) ?? path;
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = params[key];
    return value == null ? "" : String(value);
  });
}

function lookup(tree: typeof zh, path: string): string | undefined {
  const parts = path.split(".");
  let current: unknown = tree;
  for (const part of parts) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

export { zh, en };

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
  app: {
    ...sharedZh.app,
    splashTagline: "你的 agent 驾驶舱",
  },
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
    activityRunningTokens: "运行中 · 已用 {tokens} Token",
    runSettingsEntry: "运行设置",
    runSettingsOpen: "运行设置：{value}",
    runSettingsHint: "这些设置用于下一条消息；正在跑的这一轮不受影响。",
    runSettingsUnavailable: "这台设备没有提供可切换的设置，当前值仅供查看。",
    progress: {
      ...sharedZh.chat.progress,
      toolCalls: "{count} 个工具调用",
      allCompleted: "全部完成",
      runningCalls: "{count} 个运行中",
      failedCalls: "{count} 个失败",
    },
  },
  /**
   * KIN-MOBILE-002 R2 — the signed connect screen's phone-only labels. The
   * shared catalogue keeps the Hub-first wording the console uses; the phone
   * frame names the screen 连接 and puts a label above every box.
   *
   * R-rn-offline-cause: the shared `unreachable` sentence keeps its generic
   * "no network, or node offline" wording; the phone can tell the two apart
   * with expo-network, so these two name one cause and one action each.
   */
  pairing: {
    ...sharedZh.pairing,
    pairTitle: "连接",
    pairSubtitle: "连到你的 Kin，接着昨天的对话。",
    hubAccountSegment: "Hub 账号",
    nodeSegment: "直连这台设备",
    hubAddressLabel: "Hub 地址",
    emailFieldLabel: "邮箱",
    passwordFieldLabel: "密码",
    nodeLinkLabel: "配对链接",
    showPassword: "显示",
    hidePassword: "隐藏",
    deviceOffline: "手机没有网络，请恢复网络后再试",
    nodeUnreachable: "节点没有响应，请确认节点在线后再试",
  },
  /**
   * R-rn-qr-pair — phone-only, because the console pairs from the browser and
   * has no camera surface of its own. The secret is never interpolated into a
   * sentence; the origin is not shown here at all.
   */
  start: {
    ...sharedZh.start,
    entryShort: "新建",
  },
  scan: {
    title: "扫描二维码",
    hint: "对准节点上打印的配对二维码",
    allow: "允许使用相机",
    allowing: "正在请求相机权限…",
    denied: "相机权限已关闭，扫码需要相机。",
    openSettings: "打开系统设置",
    unavailable: "这台设备没有可用的相机。返回后粘贴节点链接即可配对。",
    notPairing: "这不是 Kin 的配对二维码。请扫描节点打印的二维码，或返回粘贴链接。",
    retry: "重新扫描",
    pairing: "正在配对…",
    paste: "改用粘贴链接",
    open: "扫描二维码",
  },
};
const en: typeof zh = {
  ...sharedEn,
  app: {
    ...sharedEn.app,
    splashTagline: "Your agent cockpit",
  },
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
    activityRunningTokens: "Running · {tokens} tokens used",
    runSettingsEntry: "Run settings",
    runSettingsOpen: "Run settings: {value}",
    runSettingsHint:
      "These settings apply to your next message; the running round is unaffected.",
    runSettingsUnavailable:
      "This device offers no switchable settings; these values are read-only.",
    progress: {
      ...sharedEn.chat.progress,
      toolCalls: "{count} tool calls",
      allCompleted: "All completed",
      runningCalls: "{count} running",
      failedCalls: "{count} failed",
    },
  },
  pairing: {
    ...sharedEn.pairing,
    pairTitle: "Connect",
    pairSubtitle: "Connect to your Kin and pick up yesterday's conversation.",
    hubAccountSegment: "Hub account",
    nodeSegment: "This device",
    hubAddressLabel: "Hub address",
    emailFieldLabel: "Email",
    passwordFieldLabel: "Password",
    nodeLinkLabel: "Pairing link",
    showPassword: "Show",
    hidePassword: "Hide",
    deviceOffline: "The phone has no network; reconnect and try again",
    nodeUnreachable: "The node is not answering; check that it is online and try again",
  },
  start: {
    ...sharedEn.start,
    entryShort: "New",
  },
  scan: {
    title: "Scan the QR code",
    hint: "Point the camera at the pairing code your node printed",
    allow: "Allow camera",
    allowing: "Asking for camera access…",
    denied: "Camera access is off; scanning needs the camera.",
    openSettings: "Open Settings",
    unavailable: "No camera is available on this device. Go back and paste the node link instead.",
    notPairing:
      "This is not a Kin pairing code. Scan the code your node printed, or go back and paste the link.",
    retry: "Scan again",
    pairing: "Pairing…",
    paste: "Paste the link instead",
    open: "Scan the QR code",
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

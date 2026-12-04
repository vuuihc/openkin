
/** The Capacitor plugin implemented by the iOS app target. */
export type HubConfigPlugin = {
  getHubUrl(): Promise<{ url?: string }>;
  setHubUrl(input: { url: string; confirm?: boolean }): Promise<{ url: string; insecure?: boolean }>;
  clearHubUrl(): Promise<void>;
  forgetSession?(): Promise<void>;
  openSystemBrowser(input: { url: string }): Promise<void>;
  takeAuthCallback(): Promise<{ url?: string }>;
  takeConnectLink?(): Promise<{ url?: string }>;
};

type CapacitorGlobal = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: Record<string, unknown>;
};

export function iosCapacitorPlugin<T extends object>(
  pluginName: string,
  requiredMethods: readonly (keyof T & string)[],
  scope: unknown = globalThis,
): T | null {
  if (!scope || typeof scope !== "object") return null;
  const capacitor = (scope as { Capacitor?: unknown }).Capacitor as CapacitorGlobal | undefined;
  if (!capacitor || typeof capacitor !== "object") return null;
  if (typeof capacitor.isNativePlatform === "function" && !capacitor.isNativePlatform()) {
    return null;
  }
  if (typeof capacitor.getPlatform === "function" && capacitor.getPlatform() !== "ios") {
    return null;
  }
  const plugin = capacitor.Plugins?.[pluginName] as Partial<T> | undefined;
  if (!plugin || typeof plugin !== "object") return null;
  if (requiredMethods.some((m) => typeof plugin[m] !== "function")) return null;
  return plugin as T;
}

/** The iOS plugin, or null in a browser, on macOS, or in an old shell build. */
export function hubConfigPlugin(scope: unknown = globalThis): HubConfigPlugin | null {
  return iosCapacitorPlugin<HubConfigPlugin>(
    "KinHubConfig",
    ["getHubUrl", "setHubUrl", "openSystemBrowser", "takeAuthCallback"],
    scope,
  );
}

/** Whether this console runs inside the shell that owns the Hub URL. */
export function isHubShell(scope: unknown = globalThis): boolean {
  return hubConfigPlugin(scope) !== null;
}

export async function forgetHubSession(scope: unknown = globalThis): Promise<void> {
  const plugin = hubConfigPlugin(scope);
  if (!plugin || typeof plugin.forgetSession !== "function") return;
  try {
    await plugin.forgetSession();
  } catch {
    // Leaving is the point; the console is already dropping its own copies.
  }
}

async function readPluginUrl(call: () => Promise<{ url?: string }>): Promise<string> {
  const answer = await call();
  return typeof answer?.url === "string" ? answer.url : "";
}

export function currentHubUrl(plugin: HubConfigPlugin): Promise<string> {
  return readPluginUrl(() => plugin.getHubUrl());
}

export function takeAuthCallback(plugin: HubConfigPlugin): Promise<string> {
  return readPluginUrl(() => plugin.takeAuthCallback());
}

export async function takeConnectLink(plugin: HubConfigPlugin): Promise<string> {
  if (typeof plugin.takeConnectLink !== "function") return "";
  return readPluginUrl(() => plugin.takeConnectLink!());
}

export type AuthCallback =
  | { kind: "code"; code: string }
  | { kind: "error"; code: string; deviceKey: string };

export function parseAuthCallback(raw: string): AuthCallback | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "kin:" || url.host !== "auth-callback") return null;
  const errorCode = url.searchParams.get("error");
  if (errorCode) {
    return {
      kind: "error",
      code: errorCode.slice(0, 64),
      deviceKey: (url.searchParams.get("device_key") ?? "").slice(0, 128),
    };
  }
  const code = url.searchParams.get("code") ?? "";
  if (!/^[0-9a-f]{64}$/.test(code)) return null;
  return { kind: "code", code };
}

export function newDeviceKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function parseConnectLink(raw: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "kin:" || url.host !== "connect") return null;
  const value = (url.searchParams.get("url") ?? "").trim();
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const hub = new URL(value);
    if (!hub.host) return null;
    return hub.origin;
  } catch {
    return null;
  }
}

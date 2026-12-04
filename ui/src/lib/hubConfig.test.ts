// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  forgetHubSession,
  hubConfigPlugin,
  isHubShell,
  newDeviceKey,
  parseAuthCallback,
  parseConnectLink,
  type HubConfigPlugin,
} from "./hubConfig";

const iosScope = (plugin: Partial<HubConfigPlugin>) => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { KinHubConfig: plugin } },
});

const fullPlugin = (): Partial<HubConfigPlugin> => ({
  getHubUrl: () => Promise.resolve({}),
  setHubUrl: () => Promise.resolve({ url: "https://kin.example.com" }),
  clearHubUrl: () => Promise.resolve(),
  openSystemBrowser: () => Promise.resolve(),
  takeAuthCallback: () => Promise.resolve({}),
});

describe("hubConfigPlugin & forgetHubSession", () => {
  it("finds complete native plugin, rejects browser or partial plugin", () => {
    expect(hubConfigPlugin(iosScope(fullPlugin()))).not.toBeNull();
    expect(isHubShell(iosScope(fullPlugin()))).toBe(true);
    expect(hubConfigPlugin({})).toBeNull();
    expect(isHubShell({})).toBe(false);
    expect(hubConfigPlugin(iosScope({}))).toBeNull();
    const { setHubUrl: _dropped, ...partial } = fullPlugin();
    expect(hubConfigPlugin(iosScope(partial))).toBeNull();
  });

  it("calls forgetSession when present and stays silent outside shell or on error", async () => {
    let forgotten = 0;
    await forgetHubSession(iosScope({ ...fullPlugin(), forgetSession: async () => void forgotten++ }));
    expect(forgotten).toBe(1);
    await expect(forgetHubSession({})).resolves.toBeUndefined();
    await expect(forgetHubSession(iosScope(fullPlugin()))).resolves.toBeUndefined();
    await expect(forgetHubSession(iosScope({ ...fullPlugin(), forgetSession: async () => Promise.reject(new Error("nope")) }))).resolves.toBeUndefined();
  });
});

describe("auth callback, device key & connect link", () => {
  const code = "a".repeat(64);

  it.each([
    [`kin://auth-callback?code=${code}`, { kind: "code", code }],
    ["kin://auth-callback?error=identity_not_linked&device_key=k1", { kind: "error", code: "identity_not_linked", deviceKey: "k1" }],
    ["kin://auth-callback?error=identity_not_linked", { kind: "error", code: "identity_not_linked", deviceKey: "" }],
    ["kin://auth-callback?code=short&error=x", { kind: "error", code: "x", deviceKey: "" }],
    [`https://auth-callback?code=${code}`, null],
    [`kin://other?code=${code}`, null],
    ["kin://auth-callback?code=short", null],
    ["", null],
    ["not a url", null],
  ])("parseAuthCallback(%s)", (url, want) => {
    expect(parseAuthCallback(url)).toEqual(want);
  });

  it("generates unique 64-char hex device keys", () => {
    const k1 = newDeviceKey();
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(k1).not.toBe(newDeviceKey());
  });

  it.each([
    ["kin://connect?url=https%3A%2F%2Fkin.example.com", "https://kin.example.com"],
    ["kin://connect?url=https%3A%2F%2Fhub.example.com%3A8443%2Fconsole", "https://hub.example.com:8443"],
    ["kin://connect?url=http%3A%2F%2F192.168.1.42%3A7777", "http://192.168.1.42:7777"],
    ["kin://connect?url=ftp://kin.example.com", null],
    ["kin://connect?url=javascript:alert(1)", null],
    ["kin://connect", null],
    ["kin://connect?url=", null],
    ["https://kin.example.com", null],
    ["kin://other?url=https://kin.example.com", null],
    ["", null],
    ["not a url", null],
  ])("parseConnectLink(%s)", (url, want) => {
    expect(parseConnectLink(url)).toBe(want);
  });
});

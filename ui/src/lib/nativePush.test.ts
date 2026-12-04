// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDeliveredNotification,
  deliveredNotificationTargets,
  disableNativePushOnSignOut,
  enableNativePush,
  flushPendingNativeDelete,
  forgetNativeDevice,
  forgetPendingNativeDelete,
  NativePushPermissionError,
  pendingNativeDelete,
  rememberedNativeDevice,
  rememberNativeDevice,
  rememberPendingNativeDelete,
  requestNativePushPermission,
  syncNativePush,
  type NativePushApi,
  type NativePushPlugin,
} from "./nativePush";

const fakePlugin = (over: Partial<NativePushPlugin> = {}): NativePushPlugin => ({
  permission: vi.fn(async () => ({ status: "granted" as const })),
  requestPermission: vi.fn(async () => ({ status: "granted" as const })),
  register: vi.fn(async () => ({ installId: "install-0001", token: "ab".repeat(32), environment: "sandbox" as const, name: "iPhone" })),
  unregister: vi.fn(async () => undefined),
  openSettings: vi.fn(async () => undefined),
  ...over,
});
const fakeApi = (): NativePushApi & { registerPushDevice: ReturnType<typeof vi.fn>; deletePushDevice: ReturnType<typeof vi.fn> } => ({
  registerPushDevice: vi.fn(async () => ({ id: "row-1" })),
  deletePushDevice: vi.fn(async () => undefined),
});
const mountIos = (plugin: NativePushPlugin) => {
  (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", Plugins: { KinNativePush: plugin } };
};

beforeEach(() => { forgetNativeDevice(); forgetPendingNativeDelete(); vi.clearAllMocks(); });
afterEach(() => { delete (globalThis as { Capacitor?: unknown }).Capacitor; });

describe("permission, enableNativePush & syncNativePush", () => {
  it("prompts only on prompt status and enables/syncs according to permission", async () => {
    const promptOk = fakePlugin({ permission: vi.fn(async () => ({ status: "prompt" as const })) });
    expect(await requestNativePushPermission(promptOk)).toBe("granted");
    expect(promptOk.requestPermission).toHaveBeenCalledTimes(1);

    const granted = fakePlugin();
    expect(await requestNativePushPermission(granted)).toBe("granted");
    expect(granted.requestPermission).not.toHaveBeenCalled();

    const denied = fakePlugin({ permission: vi.fn(async () => ({ status: "prompt" as const })), requestPermission: vi.fn(async () => ({ status: "denied" as const })) });
    expect(await requestNativePushPermission(denied)).toBe("denied");

    const api = fakeApi();
    expect((await enableNativePush(promptOk, api)).id).toBe("row-1");
    expect(api.registerPushDevice).toHaveBeenCalledWith({ install_id: "install-0001", platform: "ios", token: "ab".repeat(32), environment: "sandbox", name: "iPhone" });

    const api2 = fakeApi();
    await expect(enableNativePush(denied, api2)).rejects.toBeInstanceOf(NativePushPermissionError);
    expect(denied.register).not.toHaveBeenCalled();
    expect(api2.registerPushDevice).not.toHaveBeenCalled();

    const syncPlugin = fakePlugin();
    const syncApi = fakeApi();
    expect((await syncNativePush(syncPlugin, syncApi))?.id).toBe("row-1");
    expect(syncPlugin.requestPermission).not.toHaveBeenCalled();
    expect(syncApi.registerPushDevice).toHaveBeenCalledTimes(1);

    const revoked = fakePlugin({ permission: vi.fn(async () => ({ status: "denied" as const })) });
    expect(await syncNativePush(revoked, fakeApi())).toBeNull();
    expect(revoked.register).not.toHaveBeenCalled();
  });
});

describe("delete, sign-out & delivered notification cleanup", () => {
  it.each([
    ["success", null, false, null],
    ["404", Object.assign(new Error("not found"), { status: 404 }), false, null],
    ["403", Object.assign(new Error("forbidden"), { status: 403 }), false, null],
    ["offline", new Error("offline"), true, "row-1"],
  ] as const)("flushPendingNativeDelete & disableNativePushOnSignOut (%s)", async (_label, err, wantRet, wantPending) => {
    rememberPendingNativeDelete("row-1");
    const api = fakeApi();
    if (err) api.deletePushDevice.mockRejectedValue(err);
    expect(await flushPendingNativeDelete(api)).toBe(wantRet);
    expect(pendingNativeDelete()).toBe(wantPending);

    forgetPendingNativeDelete();
    const plugin = fakePlugin();
    mountIos(plugin);
    rememberNativeDevice("row-1");
    const signOutApi = fakeApi();
    if (err) signOutApi.deletePushDevice.mockRejectedValue(err);
    await disableNativePushOnSignOut(signOutApi);
    expect(signOutApi.deletePushDevice).toHaveBeenCalledWith("row-1");
    expect([rememberedNativeDevice(), pendingNativeDelete()]).toEqual([null, wantPending]);
    expect(plugin.unregister).toHaveBeenCalledTimes(1);
  });

  it("handles empty flush, prior pending flush on sign-out, non-native no-op, and delivered banners", async () => {
    const emptyApi = fakeApi();
    expect(await flushPendingNativeDelete(emptyApi)).toBe(false);
    expect(emptyApi.deletePushDevice).not.toHaveBeenCalled();

    const plugin = fakePlugin();
    mountIos(plugin);
    rememberPendingNativeDelete("row-old");
    const api = fakeApi();
    await disableNativePushOnSignOut(api);
    expect(api.deletePushDevice).toHaveBeenCalledWith("row-old");
    expect(pendingNativeDelete()).toBeNull();

    delete (globalThis as { Capacitor?: unknown }).Capacitor;
    rememberNativeDevice("row-1");
    await disableNativePushOnSignOut(emptyApi);
    expect(emptyApi.deletePushDevice).not.toHaveBeenCalled();
    expect(rememberedNativeDevice()).toBe("row-1");
    forgetNativeDevice();
    expect(rememberedNativeDevice()).toBeNull();

    expect(() => clearDeliveredNotification("approval", "appr-1")).not.toThrow();
    await expect(deliveredNotificationTargets()).resolves.toEqual([]);

    const clearDelivered = vi.fn().mockRejectedValueOnce(new Error("missing")).mockResolvedValueOnce(undefined);
    mountIos(fakePlugin({
      clearDelivered,
      deliveredTargets: vi.fn(async () => ({ targets: [{ kind: "approval", id: "appr-1" }, { kind: "", id: "nameless" }, { kind: "task" }, { kind: "approval", id: 42 }, null] })),
    }));
    clearDeliveredNotification("question", "q-1");
    clearDeliveredNotification("approval", "appr-1");
    await Promise.resolve();
    expect(clearDelivered).toHaveBeenCalledWith({ kind: "approval", id: "appr-1" });
    await expect(deliveredNotificationTargets()).resolves.toEqual([{ kind: "approval", id: "appr-1" }, { kind: "", id: "nameless" }]);

    mountIos(fakePlugin({ deliveredTargets: vi.fn(async () => { throw new Error("gone"); }) }));
    await expect(deliveredNotificationTargets()).resolves.toEqual([]);
    mountIos(fakePlugin({ deliveredTargets: vi.fn(async () => ({ targets: "nope" })) }));
    await expect(deliveredNotificationTargets()).resolves.toEqual([]);
  });
});

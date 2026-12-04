// KIN-NOTIFY-001: Web Push is gone, including the worker older builds left behind.
import { describe, expect, it, vi } from "vitest";
import { cleanupLegacyWebPush } from "./legacyWebPush";

describe("cleanupLegacyWebPush", () => {
  it("unsubscribes then unregisters only legacy /sw.js registrations", async () => {
    const order: string[] = [];
    const unsubscribe = vi.fn(async () => { order.push("unsubscribe"); return true; });
    const unregister = vi.fn(async () => { order.push("unregister"); return true; });
    const otherUnreg = vi.fn(async () => true);

    await cleanupLegacyWebPush({
      getRegistrations: async () => [
        { active: { scriptURL: "http://127.0.0.1:7777/sw.js" }, pushManager: { getSubscription: async () => ({ unsubscribe }) }, unregister },
        { active: { scriptURL: "http://127.0.0.1:7777/another-app/sw.js" }, pushManager: { getSubscription: async () => ({ unsubscribe }) }, unregister: otherUnreg },
        { waiting: { scriptURL: "https://kin.example.com/sw.js?v=2" }, unregister: otherUnreg },
      ],
    });

    expect(order).toEqual(["unsubscribe", "unregister"]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(otherUnreg).toHaveBeenCalledTimes(1);
  });

  it("ignores missing serviceWorker APIs or rejected cleanup calls", async () => {
    await expect(cleanupLegacyWebPush(null)).resolves.toBeUndefined();
    await expect(cleanupLegacyWebPush({ getRegistrations: async () => { throw new Error("denied"); } })).resolves.toBeUndefined();
    await expect(
      cleanupLegacyWebPush({
        getRegistrations: async () => [
          {
            active: { scriptURL: "http://127.0.0.1:7777/sw.js" },
            pushManager: { getSubscription: async () => { throw new Error("gone"); } },
            unregister: async () => { throw new Error("gone"); },
          },
        ],
      }),
    ).resolves.toBeUndefined();
  });
});

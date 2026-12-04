import { describe, expect, it } from "@jest/globals";
import type { AppState, PairingReason } from "../auth/pairing";
import { en, t, zh } from "../i18n";
import { bootHref, pairView } from "./pairModel";

function lookup(tree: unknown, path: string): string | undefined {
  let current: unknown = tree;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

const state = (route: AppState["route"], reason: PairingReason): AppState => ({
  route,
  reason,
  origin: null,
  tasks: [],
  display: null,
});

const reasons = ["none", "expired", "rejected", "offline", "unreachable"] as const;

describe("KIN-MOBILE-001 R2b pairing view-model", () => {
  it("KIN-MOBILE-001 R2b: unpaired boot, submit in flight, and boot routes behave as expected", () => {
    const fresh = pairView(state("pairing", "none"), { busy: false, typed: "" });
    expect(fresh).toMatchObject({ headingKey: "pairing.title", bodyKey: null, actionKey: "pairing.submit", landing: null, canSubmit: false });

    const typed = pairView(state("pairing", "none"), { busy: false, typed: "https://kin.example.com/?token=fixture-token-not-real" });
    expect(typed).toMatchObject({ canSubmit: true, landing: null });

    const busy = pairView(state("pairing", "none"), { busy: true, typed: "https://kin.example.com/?token=fixture-token-not-real" });
    expect(busy).toMatchObject({ canSubmit: false, actionKey: "pairing.connecting" });
    expect(pairView(state("pairing", "none"), { busy: false, typed: "   " }).canSubmit).toBe(false);

    expect(bootHref(state("list", "none"))).toBe("/list");
    expect(bootHref(state("pairing", "none"))).toBe("/pair");
    expect(bootHref(state("pairing", "expired"))).toBe("/pair?reason=expired");
    expect(bootHref(state("pairing", "rejected"))).toBe("/pair");
    expect(pairView(state("list", "none"), { busy: false, typed: "" }).landing).toBe("/list");
  });

  it("KIN-MOBILE-001 R2b: each failure keeps typed link and maps to distinct translated keys", () => {
    const failures = (["expired", "rejected", "offline", "unreachable"] as const).map((reason) =>
      pairView(state("pairing", reason), { busy: false, typed: "kept" }),
    );
    for (const view of failures) {
      expect(view.landing).toBeNull();
      expect(view.bodyKey).not.toBeNull();
      expect(Object.keys(view).sort()).toEqual(["actionKey", "bodyKey", "canSubmit", "headingKey", "landing"]);
    }
    const keys = failures.map((v) => v.bodyKey);
    expect(new Set(keys).size).toBe(4);
    for (const key of keys) {
      expect(lookup(zh, key!)).toBeDefined();
      expect(lookup(en, key!)).toBeDefined();
    }
  });

  it("KIN-MOBILE-001 R2b: all renderable keys exist in both catalogs and interpolation works", () => {
    const keys = new Set<string>();
    for (const reason of reasons) {
      for (const busy of [false, true]) {
        const view = pairView(state("pairing", reason), { busy, typed: "kept" });
        keys.add(view.headingKey);
        keys.add(view.actionKey);
        if (view.bodyKey !== null) keys.add(view.bodyKey);
      }
    }
    for (const key of keys) {
      for (const [locale, catalog] of [["zh", zh], ["en", en]] as const) {
        const value = lookup(catalog, key);
        expect({ key, locale, value }).toEqual({ key, locale, value: expect.any(String) });
        expect(value?.trim()).not.toBe("");
        expect(value).not.toBe(key);
      }
    }
    const connected = t("pairing.connected", { origin: "kin.example.com" });
    expect(connected).toContain("kin.example.com");
    expect(connected).not.toMatch(/[{}]/);
    expect(t("pairing.doesNotExist")).toBe("pairing.doesNotExist");
  });
});

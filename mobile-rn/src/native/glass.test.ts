import { describe, expect, it } from "@jest/globals";
import { GLASS_FALLBACK, glassFor, liquidGlassFor } from "./glass";
import { palette } from "../theme/tokens";

describe("KIN-MOBILE-001 R7 & KIN-MOBILE-002 R5 glass surface", () => {
  it.each([
    ["ios light blur", { reduceTransparency: false, platform: "ios" as const, scheme: "light" as const }, { kind: "blur", intensity: 60, tint: "systemMaterialLight" }],
    ["ios dark blur", { reduceTransparency: false, platform: "ios" as const, scheme: "dark" as const }, { kind: "blur", intensity: 60, tint: "systemMaterialDark" }],
    ["ios reduceTransparency light", { reduceTransparency: true, platform: "ios" as const, scheme: "light" as const }, { kind: "opaque", color: GLASS_FALLBACK.light }],
    ["ios reduceTransparency dark", { reduceTransparency: true, platform: "ios" as const, scheme: "dark" as const }, { kind: "opaque", color: palette.dark.elevated }],
    ["android opaque light", { reduceTransparency: false, platform: "android" as const, scheme: "light" as const }, { kind: "opaque", color: GLASS_FALLBACK.light }],
  ])("glassFor(%s)", (_label, opts, expected) => {
    expect(GLASS_FALLBACK.light).toBe(palette.light.elevated);
    expect(GLASS_FALLBACK.dark).toBe(palette.dark.elevated);
    expect(GLASS_FALLBACK.dark).not.toBe("#ffffff");
    expect(glassFor(opts)).toEqual(expected);
  });

  it.each([
    ["iOS 26 liquid", { reduceTransparency: false, platform: "ios" as const, version: "26.0", scheme: "light" as const }, { kind: "liquid" }],
    ["iOS 25 blur", { reduceTransparency: false, platform: "ios" as const, version: "25.6", scheme: "dark" as const }, { kind: "blur", intensity: 60, tint: "systemMaterialDark" }],
    ["reduceTransparency beats liquid", { reduceTransparency: true, platform: "ios" as const, version: "26.1", scheme: "light" as const }, { kind: "opaque", color: GLASS_FALLBACK.light }],
  ])("liquidGlassFor(%s)", (_label, opts, expected) => {
    expect(liquidGlassFor(opts)).toEqual(expected);
  });
});

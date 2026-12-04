import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";

const PACKAGE_ROOT = path.resolve(__dirname, "../..");
const config = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, "app.json"), "utf8")) as {
  expo: {
    version?: string;
    scheme?: string;
    icon?: string;
    ios?: { buildNumber?: string; bundleIdentifier?: string; infoPlist?: Record<string, unknown> };
  };
};

describe("R-rn-testflight: the iOS release config", () => {
  it.each([
    ["bundleIdentifier targets TestFlight app record", config.expo.ios?.bundleIdentifier, "dev.openkin.ios"],
    ["scheme keeps kin callback", config.expo.scheme, "kin"],
    ["export compliance is non-exempt false", config.expo.ios?.infoPlist?.ITSAppUsesNonExemptEncryption, false],
    ["ATS allows local networking", config.expo.ios?.infoPlist?.NSAppTransportSecurity, { NSAllowsLocalNetworking: true }],
    ["script owns buildNumber", config.expo.ios?.buildNumber, undefined],
    ["marketing version matches Capacitor default", config.expo.version, "1.0"],
  ])("R-rn-testflight: %s", (_label, actual, expected) => {
    expect(actual).toEqual(expected);
  });

  it("R-rn-testflight: the icon app.json names is a 1024 square PNG", () => {
    const icon = config.expo.icon;
    expect(typeof icon).toBe("string");
    if (typeof icon !== "string") throw new Error("app.json names no icon");
    const file = path.resolve(PACKAGE_ROOT, icon);
    expect(fs.existsSync(file)).toBe(true);
    const png = fs.readFileSync(file);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(1024);
  });
});

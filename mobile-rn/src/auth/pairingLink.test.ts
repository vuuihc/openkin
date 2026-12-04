import { describe, expect, it } from "@jest/globals";
import { parsePairingLink, redactToken } from "./pairingLink";

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

describe("KIN-MOBILE-001 R2 pairing link", () => {
  it.each([
    `kin://pair?token=${TOKEN}&origin=${encodeURIComponent(ORIGIN)}`,
    `${ORIGIN}/pair?token=${TOKEN}`,
  ])("KIN-MOBILE-001 R2: parses %s and redacts its token", (raw) => {
    expect(parsePairingLink(raw)).toEqual({
      ok: true,
      link: { origin: ORIGIN, token: TOKEN, pairing: false, display: ORIGIN },
    });
    expect(redactToken(raw)).toBe(ORIGIN);
    expect(redactToken(raw)).not.toContain(TOKEN);
    expect(redactToken(raw)).not.toContain("token=");
  });

  it.each([
    ["no token parameter", `${ORIGIN}/pair`, "no-token"],
    ["an empty token", `${ORIGIN}/?token=`, "empty-token"],
    ["a foreign scheme", `ftp://kin.example.com/?token=${TOKEN}`, "bad-link"],
    ["plain text", "not a link at all", "bad-link"],
  ] as const)("KIN-MOBILE-001 R2: refuses %s with %s", (_label, raw, reason) => {
    expect(parsePairingLink(raw)).toEqual({ ok: false, reason });
  });
});

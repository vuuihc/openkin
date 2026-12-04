import { describe, expect, it } from "vitest";
import { hasLoginHash, loginTokenFromHash, loginVisit, withoutClaimHash, withoutLoginHash } from "./loginLink";

const token = "0123456789abcdef".repeat(4);

describe("loginLink", () => {
  it.each([
    [`#login=${token}`, token, true, { token, malformed: false }],
    [`login=${token}`, token, true, { token, malformed: false }],
    [`#from=chat&login=${token}`, token, true, { token, malformed: false }],
    [`#login=${token.toUpperCase()}`, token.toUpperCase(), true, { token: token.toUpperCase(), malformed: false }],
    ["#login=0123456789abcdef", "", true, { token: "", malformed: true }],
    [`#login=${token}extra`, "", true, { token: "", malformed: true }],
    ["#login=", "", true, { token: "", malformed: true }],
    ["", "", false, null],
    ["#settings", "", false, null],
  ])("parses %s", (hash, tok, has, visit) => {
    expect(loginTokenFromHash(hash)).toBe(tok);
    expect(hasLoginHash(hash)).toBe(has);
    expect(loginVisit(hash)).toEqual(visit);
  });

  it.each([
    [`https://kin.example.com/?claim=abcde23456#login=${token}`, "https://kin.example.com/?claim=abcde23456"],
    [`https://kin.example.com/#from=chat&login=${token}`, "https://kin.example.com/#from=chat"],
    ["https://kin.example.com/#section", "https://kin.example.com/#section"],
  ])("withoutLoginHash(%s) -> %s", (href, want) => {
    expect(withoutLoginHash(href)).toBe(want);
  });

  it.each([
    ["https://kin.example.com/?room=r1#claim=abcde23456", "https://kin.example.com/?room=r1"],
    ["https://kin.example.com/#from=chat&claim=abcde23456", "https://kin.example.com/#from=chat"],
    [`https://kin.example.com/#login=${token}`, `https://kin.example.com/#login=${token}`],
    ["https://kin.example.com/#claim=", "https://kin.example.com/"],
  ])("withoutClaimHash(%s) -> %s", (href, want) => {
    expect(withoutClaimHash(href)).toBe(want);
  });
});

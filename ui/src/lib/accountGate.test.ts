import { describe, expect, it } from "vitest";
import {
  authErrorText,
  claimFromHash,
  claimFromQuery,
  CODE_FIELDS,
  formatClaimCode,
  formatInviteCode,
  gateFor,
  gateForVisit,
  inviteFromQuery,
  prefilledCode,
} from "./accountGate";
import { NO_ACCOUNT, type AccountState } from "../store/appStore";
import { en } from "../i18n";

const account = (over: Partial<AccountState> = {}): AccountState => ({
  ...NO_ACCOUNT, enabled: true, providers: [{ id: "password", label: "password", kind: "password" }], ...over,
});

describe("gateFor, gateForVisit & authErrorText", () => {
  const invite = "?invite=HZ9EW-V3DPK-4MNQB-7RTXS";
  const tr = (key: string) => (key === "account.errors.weak_password" ? "密码太弱" : key);

  it("chooses token/claim/login/join gates and formats auth errors", () => {
    expect([
      gateFor(NO_ACCOUNT),
      gateFor(account({ needsBootstrap: true, claimable: true })),
      gateFor(account({ needsBootstrap: true, claimable: false })),
      gateFor(account({ needsBootstrap: false })),
    ]).toEqual(["token", "claim", "claim", "login"]);

    expect([
      gateForVisit(account({ needsBootstrap: false }), invite),
      gateForVisit(account({ needsBootstrap: true, claimable: true }), invite),
      gateForVisit(account({ needsBootstrap: false }), ""),
      gateForVisit(account({ needsBootstrap: true }), "?token=abc&pairing=1"),
      gateForVisit(NO_ACCOUNT, invite),
    ]).toEqual(["join", "claim", "login", "claim", "token"]);

    expect([
      authErrorText({ code: "weak_password", message: "too weak" }, tr),
      authErrorText({ code: "from_the_future", message: "nope" }, tr),
      authErrorText({ code: "from_the_future", message: "" }, tr),
    ]).toEqual(["密码太弱", "nope", "account.errors.sign_in_failed"]);
  });
});

describe("code formatting, extraction & CODE_FIELDS", () => {
  const inviteCode = "HZ9EW-V3DPK-4MNQB-7RTXS";

  it("formats claim/invite codes and extracts from query and hash", () => {
    for (const [raw, want] of [["hz9ewv3dpk", "HZ9EW-V3DPK"], ["HZ9EW-V3DPK", "HZ9EW-V3DPK"], [" hz9ew v3dpk ", "HZ9EW-V3DPK"], ["HZ9EWV3DPKEXTRA", "HZ9EW-V3DPK"]] as const) {
      expect(formatClaimCode(raw)).toBe(want);
    }
    expect(formatInviteCode("hz9ewv3dpk4mnqb7rtxs")).toBe(inviteCode);
    expect(formatInviteCode(inviteCode + "ZZZZZ")).toBe(inviteCode);
    expect(formatInviteCode(inviteCode)).toHaveLength(23);

    expect([
      inviteFromQuery("?invite=hz9ewv3dpk4mnqb7rtxs"),
      inviteFromQuery(`?room=r1&invite=${inviteCode}&key=k`),
      inviteFromQuery(""),
      inviteFromQuery("?token=abc&pairing=1"),
      inviteFromQuery("?invite="),
    ]).toEqual([inviteCode, inviteCode, "", "", ""]);

    expect([
      claimFromQuery("?claim=abcde23456"),
      claimFromQuery("?claim=abcde-23456"),
      claimFromQuery(""),
      claimFromQuery(`?invite=${inviteCode}`),
      claimFromQuery("?claim="),
    ]).toEqual(["ABCDE-23456", "ABCDE-23456", "", "", ""]);

    expect([claimFromHash("#claim=abcde23456"), claimFromHash("claim=abcde-23456"), claimFromHash("#login=" + "a".repeat(64)), claimFromHash("")]).toEqual([
      "ABCDE-23456", "ABCDE-23456", "", "",
    ]);
  });

  it.each([
    ["join", `?invite=${inviteCode}`, "", inviteCode],
    ["claim", "?claim=abcde23456", "", "ABCDE-23456"],
    ["claim", "", "#claim=abcde23456", "ABCDE-23456"],
    ["claim", `?invite=${inviteCode}`, "", ""],
    ["join", "?claim=abcde23456", "#claim=abcde23456", ""],
    ["login", `?invite=${inviteCode}`, "#claim=abcde23456", ""],
    ["join", "", "", ""],
    ["claim", "", "", ""],
  ] as const)("prefilledCode(%s, %s, %s) -> %s", (mode, q, h, want) => {
    expect(prefilledCode(mode, q, h)).toBe(want);
  });

  it("matches CODE_FIELDS formats against i18n placeholder shapes", () => {
    const text = (path: string) => path.split(".").reduce<unknown>((cur, p) => (cur as Record<string, unknown>)[p], en) as string;
    for (const mode of ["claim", "join"] as const) {
      const shape = text(CODE_FIELDS[mode].placeholder);
      expect(CODE_FIELDS[mode].format("A".repeat(shape.replace(/-/g, "").length + 3))).toBe(shape.replace(/X/g, "A"));
    }
    expect(CODE_FIELDS.claim.label).not.toBe(CODE_FIELDS.join.label);
    expect(CODE_FIELDS.claim.placeholder).not.toBe(CODE_FIELDS.join.placeholder);
  });
});

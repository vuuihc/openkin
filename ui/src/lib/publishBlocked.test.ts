import { afterEach, describe, expect, it } from "vitest";
import { BLOCKED_CODES, blockedHeadline, isSessionRunsHere } from "./publishBlocked";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n";

afterEach(() => setLocale(DEFAULT_LOCALE));

describe("publishBlocked", () => {
  it("resolves non-empty localized headlines for known codes and detects session_runs_here 409", () => {
    for (const code of BLOCKED_CODES) {
      const line = blockedHeadline(code);
      expect(line, code).not.toBe("");
      expect(line, code).not.toContain("publish.blockedWhy");
    }
    expect(blockedHeadline("branch_protected")).toBe("");
    expect(blockedHeadline("")).toBe("");

    setLocale("zh");
    expect(blockedHeadline("default_branch")).toBe(t("publish.blockedWhy.default_branch"));
    expect(blockedHeadline("default_branch")).toContain("默认分支");
    setLocale("en");
    expect(blockedHeadline("default_branch")).toContain("default branch");

    expect(isSessionRunsHere({ status: 409, body: { code: "session_runs_here" } })).toBe(true);
    expect(isSessionRunsHere({ status: 409, body: { error: "cannot place it" } })).toBe(false);
    expect(isSessionRunsHere({ status: 409 })).toBe(false);
    expect(isSessionRunsHere({ status: 400, body: { code: "session_runs_here" } })).toBe(false);
  });
});

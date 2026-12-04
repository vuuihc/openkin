import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { failureCopy, failureLocale, reasonFrom, retryOutcomeEffect, type FailureReason } from "./boot-failure.ts";

const REASONS: FailureReason[] = ["rival", "missing", "crash", "unknown"];

describe("a daemon that never arrives", () => {
  it("failure copy speaks both languages", () => {
    for (const reason of REASONS) {
      const zh = failureCopy("zh-Hans", reason);
      const en = failureCopy("en-US", reason);
      for (const copy of [zh, en]) {
        assert.ok(copy.state.trim().length > 0);
        assert.ok(copy.action.trim().length > 0);
        assert.doesNotMatch(copy.state, /%s|[{}]/);
        assert.doesNotMatch(copy.action, /%s|[{}]/);
      }
      assert.notEqual(zh.state, en.state);
      assert.notEqual(zh.action, en.action);
    }
  });

  it("failure copy falls back to zh-Hans for an unknown locale", () => {
    const zh = failureCopy("zh-Hans", "missing");
    for (const locale of ["de-DE", "", undefined]) assert.deepEqual(failureCopy(locale, "missing"), zh);
  });

  it("failure copy names the language it wrote", () => {
    for (const [loc, want] of [["en-US", "en"], ["EN-gb", "en"], ["zh-Hans", "zh-Hans"], ["de-DE", "zh-Hans"], [undefined, "zh-Hans"]] as const) {
      assert.equal(failureLocale(loc), want);
    }
  });

  it("each reason class gets its own sentence", () => {
    assert.equal(new Set(REASONS.map((r) => failureCopy("zh-Hans", r).state)).size, REASONS.length);
  });

  it("reasonFrom classifies without leaking the raw text", () => {
    for (const [raw, want] of [
      ["another Kin daemon is listening on port 7777", "rival"],
      ["a kin daemon process is running but not answering on :7777 — not starting a second one", "rival"],
      ["kin binary not found at /opt/kin/bin/kin", "missing"],
      ["spawn failed: ENOENT /opt/kin/bin/kin", "missing"],
      ["spawned daemon did not become healthy in time", "crash"],
      ["connect ETIMEDOUT", "crash"],
      ["stopped by user", "unknown"],
      ["", "unknown"],
      [null, "unknown"],
      [undefined, "unknown"],
    ] as const) {
      assert.equal(reasonFrom(raw), want);
    }
    for (const raw of ["kin binary not found at /Users/someone/.kin/node/kin", "daemon never answered on :7777", "spawn failed: EACCES /Users/someone/.kin/bin/kin"]) {
      const reason = reasonFrom(raw);
      assert.ok(REASONS.includes(reason));
      assert.doesNotMatch(reason, /Users|\/|7777/);
    }
  });

  it("only a gave-up retry is a failure", () => {
    assert.equal(retryOutcomeEffect("ready"), "recovered");
    assert.equal(retryOutcomeEffect("resolved"), "none");
    assert.equal(retryOutcomeEffect("gave-up"), "failed");
  });
});

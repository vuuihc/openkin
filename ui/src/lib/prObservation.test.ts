import { describe, expect, it } from "vitest";
import type { PullRequestObservation } from "../api/client";
import {
  absentRepoLabel,
  ciLabel,
  headerLabel,
  leadObservation,
  observedBranch,
  otherPullRequests,
  parseCISummary,
  parseReviews,
  reviewStateLabel,
  shortRepo,
  shouldAskForRead,
  stateLabel,
  unobservedLabel,
  type CISummary,
} from "./prObservation";

const tr = (key: string, params?: Record<string, string | number | undefined | null>) =>
  params ? `${key}(${Object.values(params).join("|")})` : key;
const ci = (over: Partial<CISummary> = {}): CISummary => ({ total: 0, passed: 0, failed: 0, pending: 0, failing: [], ...over });
const obs = (over: Partial<PullRequestObservation> & { head_branch: string }): PullRequestObservation =>
  ({ repo: "github.com/owner/repo", task_id: "t1", attempted_at: 0, ...over });

describe("parseCISummary & parseReviews", () => {
  it.each([
    [JSON.stringify({ state: "failure", total: 5, passed: 3, failed: 2, pending: 0, failing: ["lint", "test"] }), { total: 5, passed: 3, failed: 2, pending: 0, failing: ["lint", "test"] }],
    ["{}", { total: 0, passed: 0, failed: 0, pending: 0, failing: [] }],
    ['{"total":"five","failing":["ok",3,null]}', { total: 0, passed: 0, failed: 0, pending: 0, failing: ["ok"] }],
    ["not json", null], ["", null], [undefined, null], ["[1,2,3]", null], ["null", null], ['"a string"', null],
  ])("parseCISummary(%s)", (raw, want) => { expect(parseCISummary(raw)).toEqual(want); });

  it.each([
    [JSON.stringify([{ author: "ada", state: "COMMENTED", body: "first" }, { author: "grace", state: "APPROVED", body: "second" }]), [{ author: "ada", state: "COMMENTED", body: "first" }, { author: "grace", state: "APPROVED", body: "second" }]],
    ["[]", []],
    [JSON.stringify([null, 42, "str", [], { state: "APPROVED" }, { author: "", state: "APPROVED" }, { author: "ada", state: "COMMENTED", body: 7 }]), [{ author: "ada", state: "COMMENTED", body: "" }]],
    ["", null], [undefined, null], ["not json", null], ["{}", null], ["null", null],
  ])("parseReviews(%s)", (raw, want) => { expect(parseReviews(raw)).toEqual(want); });
});

describe("observation selection & labels", () => {
  it("picks current branch, falls back to most recent observed, and filters otherPullRequests", () => {
    const rows = [
      obs({ head_branch: "g9", last_error: "404" }),
      obs({ head_branch: "g1", observed_at: 100, number: 7 }),
      obs({ head_branch: "g2", observed_at: 900, number: 42 }),
      obs({ repo: "github.com/other/repo", head_branch: "g2", number: 43 }),
    ];
    const g9 = leadObservation(rows, "g9");
    expect(g9?.head_branch).toBe("g9");
    expect(g9?.observed_at).toBeUndefined();
    expect(leadObservation(rows, "gone")?.head_branch).toBe("g2");
    expect(leadObservation(rows, undefined)?.head_branch).toBe("g2");
    expect(leadObservation([obs({ head_branch: "g9", last_error: "404" }), obs({ head_branch: "g1", observed_at: 100 })], "gone")?.head_branch).toBe("g1");
    expect([leadObservation([], "b"), leadObservation(undefined, "b")]).toEqual([null, null]);

    expect(observedBranch(rows, "g9")?.last_error).toBe("404");
    expect(observedBranch([obs({ head_branch: "g1", observed_at: 500 })], "g2")).toBeUndefined();
    expect([observedBranch(undefined, "b"), observedBranch([obs({ head_branch: "b" })], undefined)]).toEqual([undefined, undefined]);

    const lead = rows[2]!;
    expect(otherPullRequests(rows, lead).map((o) => o.number)).toEqual([7, 43]);
    expect([otherPullRequests([lead], lead), otherPullRequests(undefined, lead)]).toEqual([[], []]);
  });

  it("formats review, PR state, CI, header, absent repo, and read gating", () => {
    for (const [s, w] of [["APPROVED", "pr.reviewStateApproved"], ["CHANGES_REQUESTED", "pr.reviewStateChangesRequested"], ["COMMENTED", "pr.reviewStateCommented"], ["DISMISSED", "pr.reviewStateDismissed"], ["PENDING", "pr.reviewStatePending"], ["FUTURE_STATE", "FUTURE_STATE"]] as const) {
      expect(reviewStateLabel(tr, s)).toBe(w);
    }
    for (const [row, w] of [[{ is_draft: true, state: "open" }, "pr.stateDraft"], [{ state: "merged" }, "pr.stateMerged"], [{ state: "closed" }, "pr.stateClosed"], [{ state: "open" }, "pr.stateOpen"], [{ state: undefined }, "pr.stateOpen"]] as const) {
      expect(stateLabel(tr, row)).toBe(w);
    }
    for (const [v, s, w] of [
      ["success", null, "pr.ciSuccessPlain"], ["success", ci(), "pr.ciSuccessPlain"], ["success", ci({ total: 4 }), "pr.ciSuccess(4)"],
      ["failure", ci({ total: 5, failed: 2, failing: ["lint", "unit", "e2e", "docs"] }), "pr.ciFailureNamed(5|2|lint, unit, e2e)"],
      ["failure", ci({ total: 5, failed: 2 }), "pr.ciFailureCount(5|2)"], ["failure", null, "pr.ciFailure"],
      ["pending", null, "pr.ciPending"], ["pending", ci({ total: 5, passed: 3 }), "pr.ciPendingCount(5|3)"],
    ] as const) {
      expect(ciLabel(tr, v, s)).toBe(w);
    }

    expect(headerLabel({ repo: "github.com/cli/cli", branch: "b1" }, obs({ head_branch: "b0" }))).toBe("cli/cli · b1");
    expect(headerLabel({}, obs({ head_branch: "b1" }))).toBe("owner/repo · b1");
    expect([headerLabel(null, null), headerLabel({}, null)]).toEqual(["", ""]);
    expect([shortRepo("github.com/owner/repo"), shortRepo("garbage")]).toEqual(["owner/repo", "garbage"]);

    expect(absentRepoLabel(tr, null)).toBe("pr.noRepo");
    expect(absentRepoLabel(tr, { text: "studio", known: true })).toBe("pr.repoElsewhere(studio)");
    expect(absentRepoLabel(tr, { text: "node-7", known: false })).toBe("pr.repoElsewhereUnknown(node-7)");
    expect(unobservedLabel(tr)).toBe("pr.notChecked");

    const elsewhere = { text: "Work Mac", known: true };
    expect(shouldAskForRead({ branch: "feature/x", observations: [] }, null)).toBe(true);
    expect(shouldAskForRead({ branch: "feature/x", observations: [obs({ head_branch: "feature/x", last_error: "429" })] }, null)).toBe(false);
    expect(shouldAskForRead({ branch: "", observations: [] }, elsewhere)).toBe(true);
    expect([shouldAskForRead({ branch: "", observations: [] }, null), shouldAskForRead(null, elsewhere)]).toEqual([false, false]);
  });
});

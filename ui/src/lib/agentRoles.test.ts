import { describe, expect, it } from "vitest";
import {
  AGENT_ROLE_NAME_MAX,
  AGENT_ROLE_PROMPT_MAX,
  AGENT_ROLES_MAX,
  appliedRole,
  filterRoles,
  hasRole,
  insertRole,
  newAgentRoleId,
  parseAgentRoles,
  removeRole,
  selectRole,
  serializeAgentRoles,
  type AgentRole,
} from "./agentRoles";

const review: AgentRole = { id: "review", name: "Review", prompt: "Review as a security engineer." };
const commit: AgentRole = { id: "commit", name: "Commit", prompt: "Write the message in the imperative." };

describe("parseAgentRoles & serializeAgentRoles", () => {
  it("rejects corrupt payloads, drops incomplete rows, deduplicates ids, clamps/caps, and round-trips", () => {
    for (const bad of ["", null, "not json", '{"name":"x"}']) expect(parseAgentRoles(bad)).toEqual([]);

    expect(
      parseAgentRoles(JSON.stringify([{ id: "a", name: "Review", prompt: "Be strict." }, { id: "b", name: "", prompt: "No name." }, { id: "c", name: "No prompt", prompt: "   " }, { id: "d", name: "N", prompt: 42 }, null, "row"])),
    ).toEqual([{ id: "a", name: "Review", prompt: "Be strict." }]);

    expect(parseAgentRoles(JSON.stringify([{ name: "Review", prompt: "Be strict." }, { name: "Review", prompt: "Be kind." }, { id: "kept", name: "Commit", prompt: "Imperative." }])).map((r) => r.id)).toEqual([
      "review", "review-2", "kept",
    ]);
    expect(new Set(parseAgentRoles(JSON.stringify([{ id: "same", name: "1", prompt: "a" }, { id: "same", name: "2", prompt: "b" }])).map((r) => r.id)).size).toBe(2);

    const clamped = parseAgentRoles(JSON.stringify([{ name: "n".repeat(200), prompt: "p".repeat(AGENT_ROLE_PROMPT_MAX + 10) }, ...Array.from({ length: AGENT_ROLES_MAX + 5 }, (_, i) => ({ name: `R${i}`, prompt: "x" }))]));
    expect([Array.from(clamped[0]!.name).length, Array.from(clamped[0]!.prompt).length, clamped.length]).toEqual([AGENT_ROLE_NAME_MAX, AGENT_ROLE_PROMPT_MAX, AGENT_ROLES_MAX]);

    expect(parseAgentRoles(serializeAgentRoles([review, commit]))).toEqual([review, commit]);
    expect(JSON.parse(serializeAgentRoles([review, { id: "bp", name: "Half", prompt: "   " }, { id: "bn", name: " ", prompt: "Do it." }]))).toEqual([review]);
  });
});

describe("role editing & filterRoles", () => {
  it("inserts, detects, removes, switches, and generates unused ids", () => {
    expect(insertRole("", review)).toBe("Review as a security engineer.");
    const inserted = insertRole("Check the login flow.", review);
    expect(inserted).toBe("Review as a security engineer.\n\nCheck the login flow.");
    expect(insertRole("\n\n  Check it.", review)).toBe("Review as a security engineer.\n\nCheck it.");
    expect(insertRole(inserted, review)).toBe(inserted);
    expect([hasRole(inserted, review), hasRole("Check it.", review)]).toEqual([true, false]);

    expect([
      removeRole(inserted, review),
      removeRole(insertRole("", review), review),
      removeRole("Check it.", review),
      removeRole("Review as a security engineer.\nCheck it.", review),
      removeRole("Review as a security engineer.  \n\nCheck it.", review),
      removeRole(insertRole("Line one.\n\nLine two.", review), review),
    ]).toEqual(["Check the login flow.", "", "Check it.", "Check it.", "Check it.", "Line one.\n\nLine two."]);

    const edited = "Review as a security engineer. Edited.";
    expect([hasRole(edited, review), removeRole(edited, review)]).toEqual([false, edited]);

    expect(appliedRole("Check it.", [review, commit])).toBeNull();
    expect(appliedRole(inserted, [review, commit])).toBe(review);
    expect(appliedRole(insertRole("", commit), [review, commit])).toBe(commit);

    const switched = selectRole(inserted, [review, commit], commit.id);
    expect(switched).toBe("Write the message in the imperative.\n\nCheck the login flow.");
    expect([appliedRole(switched, [review, commit]), selectRole(inserted, [review, commit], null), selectRole(inserted, [review, commit], ""), selectRole(inserted, [], review.id)]).toEqual([
      commit, "Check the login flow.", "Check the login flow.", inserted,
    ]);
    expect(selectRole("Review as a security engineer. Also check headers.", [review, commit], commit.id)).toBe(
      "Write the message in the imperative.\n\nReview as a security engineer. Also check headers.",
    );

    const id = newAgentRoleId([review, commit]);
    expect(id && ![review.id, commit.id].includes(id)).toBe(true);
  });

  it.each([
    ["", [review, commit]], ["   ", [review, commit]], ["commit", [commit]], ["COMMIT", [commit]],
    ["  Review  ", [review]], ["security", [review]], ["imperative", [commit]], ["e", [review, commit]], ["zzz", []],
  ])("filterRoles(%j)", (q, want) => {
    const roles = [review, commit];
    const got = filterRoles(roles, q);
    expect(got).toEqual(want);
    expect(got).not.toBe(roles);
  });
});

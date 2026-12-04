import { describe, expect, it } from "vitest";
import { canContinueAgentSession, displayAgentSessionTitle, isOpaqueAgentSessionTitle } from "./agentSessionTitle";

const UUID = "6d8f4e35-3b8f-4a6a-8e1a-7ce0fca2d6f4";

describe("agentSessionTitle", () => {
  it("detects opaque UUID/source titles and falls back to Agent · project · short ref", () => {
    expect(isOpaqueAgentSessionTitle(UUID, UUID)).toBe(true);
    expect(isOpaqueAgentSessionTitle("Review auth flow", "session-1")).toBe(false);
    expect(
      displayAgentSessionTitle({ agent_id: "claude-code", external_ref: UUID, project_label: "openkin", title: UUID }, "Untitled"),
    ).toBe("Claude Code · openkin · 6d8f4e35…d6f4");
  });

  it.each([
    [{ linked: false, cwd: "/repo", capabilities: ["session_attach"] }, true],
    [{ linked: true, cwd: "/repo", capabilities: ["session_attach"] }, false],
    [{ linked: false, cwd: "", capabilities: ["session_attach"] }, false],
    [{ linked: false, cwd: "/repo", capabilities: [] }, false],
  ])("canContinueAgentSession(%o) -> %s", (session, want) => {
    expect(canContinueAgentSession(session)).toBe(want);
  });
});

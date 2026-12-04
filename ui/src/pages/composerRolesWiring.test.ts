import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const HOST = readFileSync(join(UI, "src/pages/TaskSessionHost.tsx"), "utf8");
const DETAIL = readFileSync(join(UI, "src/pages/TaskDetailPage.tsx"), "utf8");
const DOCK = readFileSync(join(UI, "src/components/task/TaskComposerDock.tsx"), "utf8");
const SESSION = readFileSync(join(UI, "src/components/sessions/AgentSessionSheet.tsx"), "utf8");
const NEW_CHAT = readFileSync(join(UI, "src/pages/NewChatPage.tsx"), "utf8");
const SETTINGS = readFileSync(join(UI, "src/pages/SettingsPage.tsx"), "utf8");

describe("the composer's prompt shortcuts", () => {
  it("reads the roles once for every pane the host keeps alive", () => {
    expect(HOST.match(/useAgentRoles\(\)/g)).toHaveLength(1);
    expect(HOST).toContain("const agentRoles = useAgentRoles();");
    expect(HOST).toContain("agentRoles={agentRoles}");
    expect(DETAIL).not.toContain("useAgentRoles(");
  });

  it("threads the list from the page into the composer", () => {
    expect(DETAIL).toContain('import type { AgentRole } from "../lib/agentRoles";');
    expect(DETAIL).toContain("agentRoles?: AgentRole[] | null;");
    expect(DETAIL).toContain("agentRoles = [],");
    // The page threads the list into the dock, and the dock into the composer.
    expect(DETAIL).toContain("agentRoles={agentRoles}");
    expect(DOCK).toContain("roles={agentRoles}");
  });

  it("gives the imported session's continue box the same list", () => {
    expect(SESSION).toContain("const roles = useAgentRoles();");
    expect(SESSION).toContain("roles={roles}");
  });

  it("gives the new-chat composer the list the page already reads", () => {
    expect(NEW_CHAT).toContain("const agentRoles = useAgentRoles();");
    expect(NEW_CHAT).toContain("roles={agentRoles}");
  });

  it("re-reads when a save announces itself, after the write", () => {
    expect(SETTINGS).toContain("AGENT_ROLES_CHANGED_EVENT,");
    expect(SETTINGS).toContain("window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT));");
    expect(
      SETTINGS.indexOf("window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT));"),
    ).toBeGreaterThan(SETTINGS.indexOf("const s = await updateSettings(body);"));
  });
});

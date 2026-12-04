import { describe, expect, it } from "vitest";
import { AREA_IDS } from "./areas";
import {
  areaById,
  coldStartPhoneParent,
  normalizeSettingsTab,
  resolveArea,
  resolveAreaRoute,
  SETTINGS_TAB_IDS,
  showsAreaTabs,
  type LocationLike,
} from "./areaNavigation";

const loc = (url: string): LocationLike => {
  const clean = url.split("#")[0]!;
  const q = clean.indexOf("?");
  return q === -1 ? { pathname: clean, search: "" } : { pathname: clean.slice(0, q), search: clean.slice(q) };
};

describe("resolveArea & resolveAreaRoute", () => {
  it.each([
    ["/", "conversations"], ["/sessions", "conversations"], ["/sessions/", "conversations"],
    ["/sessions?search=needle&status=pending&scope=archived", "conversations"], ["/new?cwd=%2FUsers%2Fowner%2Fproject", "conversations"],
    ["/inbox?focus=appr-1", "conversations"], ["/approvals?focus=question-1", "conversations"],
    ["/tasks/task-1", "conversations"], ["/tasks/task-1?focus=appr-1", "conversations"], ["/tasks/task-1?device=dev-1", "conversations"],
    ["/agent-sessions/session-1", "conversations"], ["/projects", "conversations"], ["/projects/project-1", "conversations"],
    ["/routines", "routines"], ["/routines?device=dev-1", "routines"], ["/machines/dev-1/tasks/task-9", "routines"], ["/machines/dev%2F1/tasks/task%2D9", "routines"],
    ["/settings", "settings"], ["/settings?tab=general", "settings"], ["/settings?tab=agents", "settings"], ["/settings?tab=providers", "settings"],
    ["/settings?tab=advanced", "settings"], ["/settings?tab=operations", "settings"], ["/settings?tab=remote", "settings"], ["/settings?tab=notifications", "settings"],
    ["/agents", "settings"], ["/usage", "settings"],
  ])("resolves %s -> %s", (url, area) => {
    const resolved = resolveArea(loc(url));
    expect(resolved).toBe(area);
    expect(AREA_IDS.includes(resolved as never)).toBe(true);
  });

  it("rejects invalid paths without throwing and extracts/decodes route params", () => {
    for (const bad of ["/tray", "/unknown", "/tasks", "/tasks/", "/agent-sessions", "/agent-sessions/", "/machines/dev-1/tasks", "/machines/dev-1/tasks/", "/machines//tasks/task-1", "/tasks/%E0%A4%A", "/projects/%", "/projects/a/b", "sessions", ""]) {
      const l = loc(bad);
      expect([resolveArea(l), resolveAreaRoute(l), showsAreaTabs(l), coldStartPhoneParent(l)], bad).toEqual([null, null, false, null]);
    }
    expect(resolveAreaRoute({ pathname: "/tasks/task-1#card", search: "?focus=appr-1" })).toMatchObject({ area: "conversations", name: "conversations.task", id: "task-1", focus: "appr-1", device: null });
    expect(resolveAreaRoute(loc("/tasks/task-1?device=dev-1&focus=appr-1"))).toMatchObject({ device: "dev-1", focus: "appr-1" });
    expect(resolveAreaRoute(loc("/machines/dev%201/tasks/task%2D9"))).toMatchObject({ area: "routines", name: "routines.machineTask", device: "dev 1", id: "task-9" });
    expect(resolveAreaRoute(loc("/projects/a%252Fb"))?.id).toBe("a%2Fb");
    expect(resolveAreaRoute(loc("/projects/a%2Fb"))?.id).toBe("a/b");
    expect(resolveAreaRoute(loc("/new?cwd=%2FUsers%2Fowner%2Fproject"))?.cwd).toBe("/Users/owner/project");
    expect(resolveAreaRoute(loc("/projects"))).toEqual({ area: "conversations", name: "conversations.collection", id: null, device: null, focus: null, cwd: null, tab: null, root: true });
    expect(resolveAreaRoute(loc("/projects?tab=chats"))?.name).toBe("conversations.collection");
    expect(resolveAreaRoute(loc("/projects/project-1"))).toMatchObject({ area: "conversations", name: "conversations.projectCover", id: "project-1", root: false });
    for (const url of ["/agents", "/usage"]) expect(resolveAreaRoute(loc(url))).toMatchObject({ area: "settings", name: "settings.operations", tab: "operations", root: false });
  });
});

describe("coldStartPhoneParent, showsAreaTabs & settings tabs", () => {
  it.each([
    ["/tasks/task-1?focus=appr-1&utm=push", "/sessions"], ["/agent-sessions/session-1?from=project-1", "/sessions"], ["/new?cwd=%2Froot&machine=node-1", "/sessions"],
    ["/inbox?focus=appr-1", "/sessions?focus=appr-1"], ["/inbox?focus=a%26b", "/sessions?focus=a%26b"], ["/approvals?focus=question-1", "/sessions?focus=question-1"],
    ["/inbox", "/sessions"], ["/approvals", "/sessions"], ["/projects/project-1?tab=chats", "/sessions"],
    ["/machines/dev-1/tasks/task-9?device=dev-2&foo=bar&focus=appr-1", "/routines?device=dev-1&foo=bar"], ["/machines/dev%2F1/tasks/task-9", "/routines?device=dev%2F1"],
    ["/settings?tab=agents", "/settings"], ["/settings?tab=providers", "/settings"], ["/settings?tab=advanced", "/settings"], ["/settings?tab=operations", "/settings"],
    ["/agents", "/settings?tab=operations"], ["/usage", "/settings?tab=operations"],
    ["/", null], ["/sessions?search=x", null], ["/projects", null], ["/routines", null], ["/settings", null], ["/settings?tab=general", null], ["/settings?tab=remote", null], ["/settings?tab=nonsense", null],
  ])("coldStartPhoneParent(%s) -> %s", (url, want) => {
    expect(coldStartPhoneParent(loc(url))).toBe(want);
  });

  it("computes showsAreaTabs, normalizes settings tabs, and exposes areaById", () => {
    for (const url of ["/", "/sessions", "/sessions/", "/sessions?search=x&status=pending&scope=archived", "/projects", "/routines?device=dev-1", "/settings", "/settings?foo=1&tab=general", "/settings?tab=remote"]) {
      expect(showsAreaTabs(loc(url)), url).toBe(true);
    }
    for (const url of ["/new", "/tasks/task-1?focus=appr-1", "/agent-sessions/session-1", "/inbox?focus=appr-1", "/approvals", "/projects/project-1", "/machines/dev-1/tasks/task-9", "/settings?tab=agents", "/settings?tab=providers", "/settings?tab=advanced", "/settings?tab=operations", "/agents", "/usage", "/tray", "/unknown"]) {
      expect(showsAreaTabs(loc(url)), url).toBe(false);
    }
    expect(SETTINGS_TAB_IDS).toEqual(["general", "agents", "providers", "advanced", "operations"]);
    for (const id of SETTINGS_TAB_IDS) expect(normalizeSettingsTab(id)).toBe(id);
    for (const retired of [null, undefined, "", "remote", "notifications", "routing", "unknown", "GENERAL"]) expect(normalizeSettingsTab(retired)).toBe("general");
    expect(resolveAreaRoute(loc("/settings?tab=agents"))).toMatchObject({ name: "settings.section", tab: "agents" });
    expect(resolveAreaRoute(loc("/settings?tab=operations"))).toMatchObject({ name: "settings.section", tab: "operations" });
    expect([areaById("routines").root, areaById("settings").icon]).toEqual(["/routines", "settings"]);
  });
});

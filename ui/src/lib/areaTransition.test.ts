import { describe, expect, it } from "vitest";
import { ROUTE_DEPTH, routeTransition, transitionMotion } from "./areaTransition";
import { resolveAreaRoute, type AreaRouteName, type LocationLike } from "./areaNavigation";

function loc(url: string): LocationLike {
  const clean = url.split("#")[0]!;
  const q = clean.indexOf("?");
  return q === -1 ? { pathname: clean, search: "" } : { pathname: clean.slice(0, q), search: clean.slice(q) };
}

describe("routeTransition", () => {
  it.each([
    ["/sessions", "/routines", "area"],
    ["/projects", "/routines", "area"],
    ["/routines", "/settings", "area"],
    ["/tasks/t1", "/routines", "area"],
    ["/projects/p1", "/settings?tab=agents", "area"],
    ["/sessions", "/tasks/t1", "push"],
    ["/projects", "/projects/p1", "push"],
    ["/routines", "/machines/dev-1/tasks/t1", "push"],
    ["/new", "/tasks/t1", "push"],
    ["/tasks/t1", "/sessions", "pop"],
    ["/projects/p1", "/projects", "pop"],
    ["/machines/dev-1/tasks/t1", "/routines", "pop"],
    ["/tasks/t1", "/tasks/t2", "swap"],
    ["/tasks/t1", "/agent-sessions/s1", "swap"],
    ["/agent-sessions/s1", "/agent-sessions/s2", "swap"],
    ["/settings", "/settings?tab=agents", "none"],
    ["/settings?tab=agents", "/settings?tab=providers", "none"],
    ["/settings?tab=agents", "/settings", "none"],
    ["/settings", "/agents", "none"],
    ["/sessions", "/new", "none"],
    ["/new", "/sessions", "none"],
    ["/sessions", "/inbox?focus=x", "none"],
    ["/sessions", "/approvals?focus=q", "none"],
    ["/inbox?focus=x", "/approvals?focus=q", "none"],
    ["/sessions", "/projects", "none"],
    ["/tasks/t1", "/tasks/t1?focus=a1", "none"],
    ["/tasks/t1?focus=a1", "/tasks/t1?focus=a2", "none"],
    ["/sessions?search=needle&status=pending", "/sessions", "none"],
    ["/routines?device=dev-1", "/routines?device=dev-2", "none"],
    ["/nope", "/sessions", "none"],
    ["/sessions", "/nope", "none"],
    ["/nope", "/also-nope", "none"],
    ["/tray", "/sessions", "none"],
    ["/sessions", "/sessions/", "none"],
  ] as const)("routeTransition(%s -> %s) = %s", (from, to, want) => {
    expect(routeTransition(loc(from), loc(to))).toBe(want);
  });

  it("maps every AreaRouteName in ROUTE_DEPTH", () => {
    const urls = [
      "/sessions", "/new", "/inbox", "/approvals", "/tasks/t1", "/agent-sessions/s1",
      "/projects", "/projects/p1", "/routines", "/machines/dev-1/tasks/t1", "/settings", "/settings?tab=agents", "/agents",
    ];
    const names = new Set<AreaRouteName>();
    for (const url of urls) {
      const route = resolveAreaRoute(loc(url));
      expect(route, url).not.toBeNull();
      if (route) names.add(route.name);
    }
    expect([...names].sort()).toEqual(Object.keys(ROUTE_DEPTH).sort());
    expect(ROUTE_DEPTH).toEqual({
      "conversations.collection": 0, "conversations.new": 0, "conversations.inbox": 0, "conversations.approvals": 0,
      "conversations.task": 1, "conversations.agentSession": 1, "conversations.projectCover": 1,
      "routines.root": 0, "routines.machineTask": 1, "settings.root": 0, "settings.section": 0, "settings.operations": 0,
    });
  });

  it("turns area/push/pop into fade under reduced motion and leaves none/swap as none", () => {
    for (const m of ["area", "push", "pop"] as const) {
      expect(transitionMotion(m, false)).toBe(m);
      expect(transitionMotion(m, true)).toBe("fade");
    }
    for (const m of ["none", "swap"] as const) {
      expect(transitionMotion(m, false)).toBe("none");
      expect(transitionMotion(m, true)).toBe("none");
    }
  });
});

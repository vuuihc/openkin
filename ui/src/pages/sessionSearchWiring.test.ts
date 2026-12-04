import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
/** The selection rule moved to its own module so it can be tested without a daemon. */
const FEED = readFileSync(join(UI, "src/lib/sessionFeed.ts"), "utf8");

const count = (needle: string) => SOURCE.split(needle).length - 1;

describe("the phone list's search wiring", () => {
  it("builds the task requests from the shared parameter rule", () => {
    expect(count("sessionListParams(searchTerm, status, false, routineId)")).toBe(4);
  });

  it("builds the imported-session requests without a status", () => {
    expect(count("sessionListParams(searchTerm)")).toBe(2);
  });

  it("reads both filters from the URL through their normalizers", () => {
    expect(SOURCE).toContain('normalizeStatusFilter(params.get("status"))');
    expect(SOURCE).toContain('normalizeScopeFilter(params.get("scope"))');
  });

  it("re-reads imported sessions when the query settles, a retry asks, or the link returns", () => {
    expect(SOURCE).toContain("[searchTerm, reconnectGen, sessionReload]");
  });

  it("keeps the previous answer on screen while the next one loads", () => {
    expect(SOURCE).toContain("lastLoadedTasks");
  });

  it("pages from the oldest loaded row, not from the top", () => {
    expect(SOURCE).toContain("before: oldest");
    expect(SOURCE).toContain("const cursor = sessionCursorRef.current;");
    expect(SOURCE).toContain("before: cursor");
    expect(SOURCE).toContain("if (sessionCursorRef.current !== cursor) return;");
  });

  it("does not page imported sessions under a status filter", () => {
    expect(SOURCE).toContain("Boolean(sessionCursor) && !status");
  });

  it("tells a failed request apart from an empty library", () => {
    expect(SOURCE).toContain("taskList.error");
  });

  it("narrows the merged list locally as well as on the server", () => {
    expect(FEED.split("task.status === status").length - 1).toBe(1);
    expect(SOURCE).toContain("sessionFeedTasks(liveRows, archivedRows, scope, status, routineId)");
  });

  it("reconciles the older page with the live store", () => {
    expect(count("mergeTaskTail(liveTasks, olderTasks")).toBe(1);
    expect(SOURCE).toContain("liveResources.taskSnapshot(id)");
  });

  it("ignores a page that lands after the filter moved on", () => {
    expect(count("requestGeneration.current !== generation")).toBe(3);
  });
});

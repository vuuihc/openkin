import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const source = (path: string) => readFileSync(join(UI, "src", path), "utf8");
const SOURCE = source("components/sessions/SessionList.tsx");
const STORE = source("lib/taskTitles.ts");
const HOST = source("pages/TaskSessionHost.tsx");

describe("the page's rename wiring", () => {
  it("SessionList persists the row's new title", () => {
    expect(SOURCE).toContain(
      'import { setLocalTaskTitle, useLocalTaskTitles } from "../../lib/taskTitles";',
    );
    expect(SOURCE).toContain("setLocalTitles(setLocalTaskTitle(row.task.id, title))");
  });

  it("the row list recomputes after a rename", () => {
    const start = SOURCE.indexOf("const buckets = useMemo(");
    expect(start).toBeGreaterThan(-1);
    const block = SOURCE.slice(start, SOURCE.indexOf("const canSeed"));
    const deps = block.slice(block.lastIndexOf("["));
    expect(deps).toContain("localTitles");
  });

  it("the row receives the rename handler", () => {
    expect(SOURCE).toContain("onRename={(title) => onRename(row, title)}");
  });

  it("the list re-reads a title written by another surface", () => {
    expect(SOURCE).toContain("const [localTitles, setLocalTitles] = useLocalTaskTitles();");
  });

  it("the tab strip draws the rename and hears the store", () => {
    expect(HOST).toContain("const [localTitles] = useLocalTaskTitles();");
    expect(HOST).toContain("taskDisplayTitle(tasksById.get(id), localTitles)");
  });

  it("every name-drawing surface subscribes through the one hook", () => {
    expect(STORE).toContain(
      "useEffect(() => subscribeTaskTitles(() => setTitles(getLocalTaskTitles())), []);",
    );
    for (const path of [
      "components/sessions/SessionList.tsx",
      "components/task/TaskHeader.tsx",
      "pages/TaskSessionHost.tsx",
    ]) {
      const reader = source(path);
      expect(reader, path).toContain("useLocalTaskTitles()");
      expect(reader, path).not.toContain("subscribeTaskTitles");
    }
  });
});

import { describe, expect, it } from "vitest";
import { derivedLens, lensForPick, WORKSPACE_LENSES, type LensPick } from "./workspaceLens";

describe("workspaceLens", () => {
  it("derives lens from changes flag and honors matching pick only", () => {
    expect(derivedLens(true)).toBe("changes");
    expect(derivedLens(false)).toBe("files");
    expect([...WORKSPACE_LENSES].sort()).toEqual(["changes", "files"]);

    expect(lensForPick(null, "task-1", "source", true)).toBe("changes");
    expect(lensForPick(null, "task-1", "source", false)).toBe("files");

    const sourcePick: LensPick = { taskId: "task-1", view: "source", lens: "files" };
    expect(lensForPick(sourcePick, "task-1", "source", true)).toBe("files");

    const genPick: LensPick = { taskId: "task-1", view: "generation:g3", lens: "changes" };
    expect(lensForPick(genPick, "task-1", "generation:g3", false)).toBe("changes");
    expect(lensForPick({ taskId: "task-1", view: "generation:g3", lens: "files" }, "task-1", "generation:g4", true)).toBe("changes");
    expect(lensForPick({ taskId: "task-1", view: "generation:g3", lens: "files" }, "task-2", "generation:g3", true)).toBe("changes");
    expect(lensForPick(genPick, "task-1", "source", true)).toBe("changes");
    expect(lensForPick(genPick, "task-1", "generation:g3", true)).toBe("changes");
  });
});

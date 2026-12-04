import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const SOURCE = readFileSync(
  existsSync("src/window.ts") ? "src/window.ts" : "desktop/src/window.ts",
  "utf8",
);
const MAIN = readFileSync(
  existsSync("src/main.ts") ? "src/main.ts" : "desktop/src/main.ts",
  "utf8",
);

/** The source between two anchors, so assertions are scoped, not global. */
function slice(from: string, to: string): string {
  return sliceOf(SOURCE, from, to);
}

function sliceOf(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + 1);
  assert.ok(start >= 0, `missing anchor ${from}`);
  assert.ok(end > start, `missing anchor ${to} after ${from}`);
  return source.slice(start, end);
}

describe("the window remembers how it was left", () => {
  it("saves the normal rect, not the one on screen", () => {
    const persist = slice("private persistBounds", "private showDock");
    assert.match(persist, /getNormalBounds\(\)/);
    assert.doesNotMatch(persist, /getBounds\(\)/);
    assert.match(persist, /maximized:\s*this\.win\.isMaximized\(\)/);
    assert.match(persist, /fullScreen:\s*this\.win\.isFullScreen\(\)/);
  });

  it("stops saving once the app is quitting", () => {
    const persist = slice("private persistBounds", "private showDock");
    const guard = persist.indexOf("if (this.allowClose) return;");
    assert.ok(guard > 0, "persistBounds does not stop while quitting");
    assert.ok(guard < persist.indexOf("saveBounds({"), "the guard runs after the write");
  });

  it("takes the state from the file, not from the restored rect", () => {
    assert.match(SOURCE, /restoreWindow\(/);
    assert.doesNotMatch(SOURCE, /restoreWindowState\(/);
  });

  it("records the transitions that do not resize the window", () => {
    for (const event of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
      assert.ok(
        SOURCE.includes(`this.win.on("${event}", () => this.persistBounds());`),
        `the ${event} transition is not recorded, so the next launch forgets it`,
      );
    }
  });

  it("restores the state inside ready-to-show, never before the first paint", () => {
    const restore = slice('once("ready-to-show"', "this.showDock();");
    const maximize = restore.indexOf('if (state === "maximized") this.win?.maximize();');
    const show = restore.indexOf("this.win?.show()");
    const fullScreen = restore.indexOf('if (state === "fullscreen") this.win?.setFullScreen(true);');
    assert.ok(maximize > 0, "maximize is not inside ready-to-show");
    assert.ok(show > 0, "show is not inside ready-to-show");
    assert.ok(fullScreen > 0, "full screen is not inside ready-to-show");
    assert.ok(maximize < show, "maximize must run before show");
    assert.ok(fullScreen > show, "full screen must run after show");
    assert.equal(SOURCE.match(/\.maximize\(\)/g)?.length, 1, "maximize is called outside ready-to-show");
  });
});

describe("the boot window opens before the daemon is awaited", () => {
  it("the boot page's load is not the console's window-first-load", () => {
    const finished = sliceOf(SOURCE, 'on("did-finish-load"', 'on("did-navigate-in-page"');
    const guard = finished.indexOf("isConsoleURL(");
    const mark = finished.indexOf('traceStartup("window-first-load")');
    assert.ok(guard > 0, "the mark is not guarded by the console URL check");
    assert.ok(
      mark > guard,
      "the boot page's load would be counted as the console's first load",
    );
  });

  it("the window is shown before the sidecar is awaited", () => {
    const body = sliceOf(
      MAIN,
      'traceStartup("sidecar-start")',
      'traceStartup("sidecar-ready")',
    );
    const boot = body.indexOf("boot.start(");
    const awaited = body.indexOf("await sidecar.ensureRunning()");
    assert.ok(boot >= 0, "main.ts never starts the boot window");
    assert.ok(awaited > 0, "the sidecar is no longer awaited at startup");
    assert.ok(
      boot < awaited,
      "the boot window is shown only after the sidecar was awaited",
    );
  });

  it("a background launch never shows a boot window", () => {
    const body = sliceOf(
      MAIN,
      'traceStartup("sidecar-start")',
      'traceStartup("sidecar-ready")',
    );
    const background = body.indexOf("isBackgroundLaunch()");
    const boot = body.indexOf("boot.start(");
    assert.ok(background > 0, "the background-launch branch is gone");
    assert.ok(
      background < boot,
      "a background launch would show the boot window before checking",
    );
  });
});

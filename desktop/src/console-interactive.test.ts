import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createConsoleInteractiveRecorder } from "./console-interactive.ts";

const CONSOLE = "http://127.0.0.1:7777/";
const BOOT = "file:///Applications/Kin.app/Contents/Resources/app.asar/dist/boot.html";

function setup() {
  const traces: string[] = [];
  const recorder = createConsoleInteractiveRecorder({
    trace: (name) => {
      traces.push(name);
    },
    isConsoleURL: (url) => url.startsWith("http://127.0.0.1:7777/"),
  });
  return { traces, recorder };
}

describe("the console-interactive mark", () => {
  it("stamps console-interactive for the console document only", () => {
    const { traces, recorder } = setup();

    assert.equal(recorder(CONSOLE), true);
    assert.deepEqual(traces, ["console-interactive"]);
  });

  it("stamps at most once per launch", () => {
    const { traces, recorder } = setup();

    assert.equal(recorder(CONSOLE), true);
    assert.equal(recorder(`${CONSOLE}tasks/abc`), false);
    assert.deepEqual(traces, ["console-interactive"]);
  });

  it("ignores the boot page and about:blank", () => {
    const { traces, recorder } = setup();

    assert.equal(recorder(BOOT), false);
    assert.equal(recorder("about:blank"), false);
    assert.deepEqual(traces, []);

    // A rejected document does not spend the one mark.
    assert.equal(recorder(CONSOLE), true);
    assert.deepEqual(traces, ["console-interactive"]);
  });
});

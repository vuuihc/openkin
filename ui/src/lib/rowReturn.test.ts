// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { consumeRowReturn, focusRowFor, rememberRowReturn, takeRowReturn } from "./rowReturn";

beforeEach(() => {
  sessionStorage.clear();
  document.body.innerHTML = "";
});
afterEach(() => { document.body.innerHTML = ""; });

describe("rowReturn", () => {
  it("takes remembered row once and focuses matching row when present", () => {
    expect(takeRowReturn()).toBeNull();
    rememberRowReturn("task-1");
    expect(takeRowReturn()).toBe("task-1");
    expect(takeRowReturn()).toBeNull();

    document.body.innerHTML = '<div><input /><button type="button" data-session-row="task-1">one</button></div>';
    expect(focusRowFor("task-2")).toBe(false);
    expect(focusRowFor("task-1")).toBe(true);
    expect(document.activeElement?.getAttribute("data-session-row")).toBe("task-1");
  });

  it("keeps pending return id until row is mounted, then avoids stealing focus", () => {
    expect(consumeRowReturn("task-1")).toBe("task-1");
    expect(document.activeElement).toBe(document.body);

    document.body.innerHTML = '<div><input /><button type="button" data-session-row="task-1">one</button></div>';
    expect(consumeRowReturn("task-1")).toBeNull();
    expect(document.activeElement?.getAttribute("data-session-row")).toBe("task-1");

    const field = document.querySelector("input")!;
    field.focus();
    expect(consumeRowReturn(null)).toBeNull();
    expect(document.activeElement).toBe(field);
  });
});

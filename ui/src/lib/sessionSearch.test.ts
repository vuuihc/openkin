// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { focusInsideConversationPane, focusSessionSearch } from "./sessionSearch";

afterEach(() => { document.body.innerHTML = ""; });

describe("sessionSearch", () => {
  it("focuses and selects search input when present, and detects focus inside conversation pane", () => {
    expect(focusSessionSearch()).toBe(false);
    document.body.innerHTML = '<input data-session-search type="search" value="alpha" />';
    const search = document.querySelector<HTMLInputElement>("[data-session-search]")!;
    expect(focusSessionSearch()).toBe(true);
    expect(document.activeElement).toBe(search);
    expect([search.selectionStart, search.selectionEnd]).toEqual([0, 5]);

    document.body.innerHTML =
      '<input id="out" /><div data-conversation-pane><input id="in1" /></div><div data-conversation-pane><input id="in2" /></div>';
    document.querySelector<HTMLInputElement>("#in2")!.focus();
    expect(focusInsideConversationPane()).toBe(true);
    document.querySelector<HTMLInputElement>("#out")!.focus();
    expect(focusInsideConversationPane()).toBe(false);
  });
});

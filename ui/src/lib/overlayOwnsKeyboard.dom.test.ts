// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { overlayOwnsKeyboard } from "./overlayOwnsKeyboard";

afterEach(() => { document.body.innerHTML = ""; });

describe("overlayOwnsKeyboard", () => {
  it.each([
    ["plain control", '<button type="button">plain</button>', false],
    ["dialog", '<div role="dialog" aria-label="Run settings"></div>', true],
    ["alertdialog", '<div role="alertdialog" aria-label="Confirm"></div>', true],
    ["menu", '<div role="menu" aria-label="Permission"></div>', true],
    ["listbox", '<div role="listbox" aria-label="Model"></div>', true],
    ["phone sheet layer", '<div data-sheet-layer><div role="listbox"></div></div>', true],
    ["hidden display:none", '<div role="dialog" style="display:none"></div>', false],
    ["aria-hidden pane", '<div aria-hidden="true"><div role="listbox"></div></div>', false],
    ["visibility:hidden pane", '<div style="visibility:hidden"><div data-sheet-layer></div></div>', false],
  ])("%s -> %s", (_name, markup, want) => {
    document.body.innerHTML = markup;
    expect(overlayOwnsKeyboard()).toBe(want);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { popoverNeedsLoad, sameRoute, type PopoverLoadState } from "./popover-load.ts";

const TRAY = "http://127.0.0.1:7777/tray";
const state = (overrides: Partial<PopoverLoadState>): PopoverLoadState => ({
  currentURL: TRAY, loaded: true, loadedToken: "abc", token: "abc", ...overrides,
});

describe("loading the tray popover", () => {
  it("loads a window that has never finished loading the page", () => {
    assert.equal(popoverNeedsLoad(TRAY, state({ currentURL: "", loaded: false })), true);
    assert.equal(popoverNeedsLoad(TRAY, state({ currentURL: "about:blank", loaded: false })), true);
  });

  it("keeps a live page it loaded, whose URL no longer carries the token", () => {
    assert.equal(popoverNeedsLoad(TRAY, state({ currentURL: TRAY })), false);
    assert.equal(popoverNeedsLoad(TRAY, state({ currentURL: `${TRAY}/` })), false);
  });

  it("reloads a page that never arrived, even though its URL looks right", () => {
    assert.equal(popoverNeedsLoad(TRAY, state({ currentURL: `${TRAY}?token=abc`, loaded: false })), true);
  });

  it("reloads when the page holds a token the daemon has replaced", () => {
    assert.equal(popoverNeedsLoad(TRAY, state({ loadedToken: "old", token: "new" })), true);
    assert.equal(popoverNeedsLoad(TRAY, state({ loadedToken: null, token: "new" })), true);
  });

  it("says nothing about a machine with no token to compare", () => {
    assert.equal(popoverNeedsLoad(TRAY, state({ loadedToken: null, token: null })), false);
  });

  it("reloads when the window is showing another page", () => {
    for (const currentURL of ["http://127.0.0.1:7777/sessions", "chrome-error://chromewebdata/", `${TRAY}s`, `${TRAY}/settings`]) {
      assert.equal(popoverNeedsLoad(TRAY, state({ currentURL })), true);
    }
  });
});

describe("comparing the popover's route", () => {
  it("ignores the query, the hash and one trailing slash", () => {
    for (const [a, b] of [[`${TRAY}?token=abc#x`, TRAY], [`${TRAY}/`, TRAY], [TRAY, `${TRAY}/`]] as const) {
      assert.equal(sameRoute(a, b), true);
    }
  });

  it("separates routes that only share a prefix", () => {
    for (const u of [`${TRAY}s`, `${TRAY}-x`, `${TRAY}/a`]) assert.equal(sameRoute(u, TRAY), false);
  });

  it("separates origins", () => assert.equal(sameRoute("http://127.0.0.1:7778/tray", TRAY), false));

  it("treats an unreadable URL as somewhere else", () => {
    for (const u of ["", "not a url"]) assert.equal(sameRoute(u, TRAY), false);
  });
});

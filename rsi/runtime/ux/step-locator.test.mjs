#!/usr/bin/env node
// step-locator.test.mjs — the CSS branch must resolve the match a person sees.
//
// The floating approval card keeps a hidden copy mounted next to the visible
// inline card. The CSS branch returned `.first()`, so the 2026-11-30 05:00 F5
// walk's approve tap resolved the hidden copy and never landed. Hermetic:
// Playwright-shaped stubs only; no browser, no daemon, no timers.
// Run with `node rsi/runtime/ux/step-locator.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stepLocator } from './step-locator.mjs';

// A locator stub with a fixed set of matches, each carrying its own visibility.
// The returned objects are compared by identity, so the case proves WHICH match
// the walk gets, not merely that it got one.
function stubPage(matches) {
  const leaves = matches.map((visible, index) => ({
    index,
    isVisible: async () => visible,
    evaluate: async () => { throw new Error('receivesPointer must not be consulted without opts.reachable'); },
  }));
  const collection = {
    count: async () => leaves.length,
    nth: (i) => leaves[i],
    first: () => leaves[0],
  };
  return { page: { locator: () => collection }, leaves, collection };
}

test('test_step_locator_prefers_the_visible_match', async () => {
  const { page, leaves } = stubPage([false, true]);
  const got = await stepLocator(page, '[data-kin-approval-card]');
  assert.equal(got, leaves[1], 'the hidden first match must lose to the visible second one');
});

test('test_step_locator_falls_back_to_the_first_when_none_is_visible', async () => {
  const { page, leaves } = stubPage([false, false]);
  const got = await stepLocator(page, '[data-kin-approval-card]');
  assert.equal(got, leaves[0], 'with nothing on screen the first match stays the caller\'s locator');
});

test('test_step_locator_text_branch_also_prefers_the_visible_match', async () => {
  // The text branches already walked their matches; the case keeps the moved
  // implementation honest for them too (a move must not change their answer).
  const hidden = { isVisible: async () => false };
  const visible = { isVisible: async () => true };
  const page = {
    getByText: () => ({ count: async () => 2, nth: (i) => [hidden, visible][i], first: () => hidden }),
  };
  const got = await stepLocator(page, 'text=需要权限');
  assert.equal(got, visible, 'a hidden literal match must not shadow the visible one');
});

#!/usr/bin/env node
// spa-nav.test.mjs — a pushed route is awaited on the address, not on a load.
//
// `page.waitForURL` waits for a navigation lifecycle event, and React Router
// reaches `/tasks/<id>` with pushState, which fires none. The 2026-11-30 05:00
// F4 comparison expired its bounded wait on exactly that. This case gives the
// helper a page whose waitForURL would throw if it were trusted, and whose
// waitForFunction observes a pushState-shaped pathname change, so a helper that
// went back to waitForURL cannot pass. Hermetic: fake page, no browser.
// Run with `node rsi/runtime/ux/spa-nav.test.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForTaskRoute } from './spa-nav.mjs';

test('test_spa_nav_waits_on_the_pushed_pathname_and_never_on_wait_for_url', async () => {
  let waitedOnUrl = false;
  let predicateCalls = 0;
  const page = {
    // If the helper ever consults waitForURL, the case fails twice: the flag
    // records the call and this throw turns the helper's promise into a throw.
    waitForURL: async () => { waitedOnUrl = true; throw new Error('waitForURL waits on load; a pushState route never fires it'); },
    // A send that started on the list and then pushed the task route: the first
    // poll sees the old path, the second sees the address the app wrote.
    waitForFunction: async (fn) => {
      globalThis.location = { pathname: '/sessions/01M8MQ8PZVVA9B2VCT2CNYGDGZ' };
      assert.equal(fn(), false, 'the predicate must not match before the route changes');
      predicateCalls += 1;
      globalThis.location = { pathname: '/tasks/01M8MQ8PZVVA9B2VCT2CNYGDGZ' };
      assert.equal(fn(), true, 'the predicate must match the pushed task route');
      predicateCalls += 1;
      return {};
    },
    url: () => 'http://127.0.0.1:1/tasks/01M8MQ8PZVVA9B2VCT2CNYGDGZ',
  };
  try {
    const path = await waitForTaskRoute(page, 15000);
    assert.equal(path, '/tasks/01M8MQ8PZVVA9B2VCT2CNYGDGZ');
    assert.equal(waitedOnUrl, false, 'waitForURL must never be called for a route the app pushes');
    assert.ok(predicateCalls >= 2, 'the helper must poll location.pathname until it matches');
  } finally {
    delete globalThis.location;
  }
});

test('test_spa_nav_reports_the_budget_when_the_route_never_arrives', async () => {
  const page = {
    waitForURL: async () => { throw new Error('must not be called'); },
    waitForFunction: async () => { throw new Error('page.waitForFunction: Timeout 25ms exceeded.'); },
    url: () => 'http://127.0.0.1:1/sessions',
  };
  await assert.rejects(
    () => waitForTaskRoute(page, 25),
    /waiting for \/tasks\/<id> in location\.pathname: 25ms exceeded/,
    'an expired budget must name the route and the budget, not a bare load timeout',
  );
});

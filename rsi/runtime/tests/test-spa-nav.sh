#!/bin/bash
# test-spa-nav.sh — a route the console pushes is awaited on the address.
#
# `page.waitForURL` resolves on a navigation lifecycle event; React Router
# reaches `/tasks/<id>` with pushState, which fires no `load`. The unit suite
# proves the helper polls location.pathname and never calls waitForURL; the pin
# below proves walk.mjs's send step is the caller — a helper with no call site
# would pass the unit suite while F4 kept expiring its wait.
#
# Hermetic: node and grep only; no browser, daemon, npm or go.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
WALK="$REPO/rsi/runtime/ux/walk.mjs"

node "$REPO/rsi/runtime/ux/spa-nav.test.mjs" || exit 1

calls="$(grep -c 'waitForTaskRoute(page, WAIT_MS)' "$WALK")"
[ "$calls" -eq 1 ] || { echo "FAIL test_spa_nav_waits_on_the_pushed_pathname_and_never_on_wait_for_url: walk.mjs has $calls waitForTaskRoute(page, WAIT_MS) call(s), want 1 (the send step)" >&2; exit 1; }
loads="$(grep -c 'page.waitForURL(' "$WALK")"
[ "$loads" -eq 0 ] || { echo "FAIL test_spa_nav_waits_on_the_pushed_pathname_and_never_on_wait_for_url: walk.mjs still calls page.waitForURL $loads time(s); a pushed route never fires load" >&2; exit 1; }

node "$WALK" --check-spec >/dev/null || { echo "FAIL walk.mjs --check-spec failed with the SPA route wait" >&2; exit 1; }
echo "PASS the send step waits on the pushed address, not on waitForURL"

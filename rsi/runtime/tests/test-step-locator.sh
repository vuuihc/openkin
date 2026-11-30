#!/bin/bash
# test-step-locator.sh — the walk's selectors resolve the match a person sees.
#
# The CSS branch used to return `.first()` without asking whether that match was
# on screen, so the floating approval card's hidden copy won over the visible
# inline card and the 2026-11-30 05:00 F5 approve tap never landed. The unit
# suite proves the visible-match rule hermetically; the two pins below prove the
# moved implementation is the walker's only one (AGENTS 24) and that walk.mjs
# still loads with it — a fork re-added next to the import would pass the unit
# suite while the walk kept its own copy.
#
# Hermetic: node and grep only; no browser, daemon, npm or go.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
WALK="$REPO/rsi/runtime/ux/walk.mjs"

node "$REPO/rsi/runtime/ux/step-locator.test.mjs" || exit 1

# walk.mjs imports the shared implementation and defines no second one.
imports="$(grep -c "from './step-locator.mjs'" "$WALK")"
[ "$imports" -eq 1 ] || { echo "FAIL test_step_locator_prefers_the_visible_match: walk.mjs has $imports step-locator import(s), want 1" >&2; exit 1; }
forks="$(grep -cE '^(async )?function (stepLocator|receivesPointer)\(' "$WALK")"
[ "$forks" -eq 0 ] || { echo "FAIL test_step_locator_prefers_the_visible_match: walk.mjs still defines $forks local selector helper(s), want 0" >&2; exit 1; }

# The module the import names is loadable and the walker's own spec path still
# runs with it (--check-spec parses every journey, no browser, no daemon).
node "$WALK" --check-spec >/dev/null || { echo "FAIL walk.mjs --check-spec failed with the shared step locator" >&2; exit 1; }
echo "PASS the walker resolves visible matches through one shared step locator"

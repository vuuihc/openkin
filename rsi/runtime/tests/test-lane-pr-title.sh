#!/bin/bash
# test-lane-pr-title.sh — a merged PR's title names the round, not an incidental commit.
#
# Squash-merge makes the PR title the subject that lands on main. The lane took that title from
# the branch's first non-housekeeping commit, so a round that delivered a feature but carried a
# drive-by fix first landed as `fix(scripts): discard the throwaway daemon when boot fails`
# (PR #671, commit e8632542): `git log` and release notes no longer say what shipped.
#
# derive_pr_title (rsi/runtime/lane-pr.sh) reads the human sentence the worker wrote as the PR
# body's first H1, then the brief's first H1, then the worker's commit subject; it always keeps
# the item or slug in the title. These cases exercise the real production seam
# (`bash rsi/runtime/lane.sh --pr-title ...`) rather than the helper in isolation.
#
# Hermetic: mktemp dirs, no network, no real git. Prints "PASS <case>" per case and exits
# non-zero on the first failure. Set RSI_TEST_ONLY=<case name> to run one case.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$RUNTIME/../.." && pwd)"
LANE="$RUNTIME/lane.sh"
CHECK="$REPO/scripts/check.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
ITEM="R-loop-pr-title"
SLUG="loop-pr-title"
CASE=""

pass() { echo "PASS $*"; }
fail() { echo "FAIL $CASE: $*" >&2; exit 1; }

# derive <body> <brief> <fallback> — run the production seam and print its stdout.
derive() {
  bash "$LANE" --pr-title "$ITEM" "$SLUG" "$1" "$2" "$3" 2>"$T/seam.err" \
    || fail "the --pr-title seam exited non-zero: $(cat "$T/seam.err")"
}

# --- cases -------------------------------------------------------------------------------------

# 1. The measured case: the body's first H1 is the human sentence; the branch tip is an unrelated
# fix. The body title must win, or the round lands under the drive-by commit again.
test_body_heading_wins_over_an_incidental_commit() {
  local out
  printf '# %s — a human sentence\n\n## Symptom\n\nsomething\n' "$ITEM" > "$T/body.md"
  printf '# %s — a brief sentence\n' "$ITEM" > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'fix(scripts): discard the throwaway daemon when boot fails')"
  [ "$out" = "$ITEM — a human sentence" ] || fail "got '$out', want the body's H1"
  [ "$out" != 'fix(scripts): discard the throwaway daemon when boot fails' ] \
    || fail "the incidental commit subject became the title"
}

# 2. Today's worker body opens with `## Symptom`; the brief carries the round's title. The brief
# H1 is the first heading available, so it must be used rather than the commit subject.
test_brief_heading_used_when_the_body_has_none() {
  local out
  printf '## Symptom\n\nthe bug\n\n## Change\n\nfixed\n' > "$T/body.md"
  printf '# %s — another sentence\n' "$ITEM" > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'feat(thing): the commit subject')"
  [ "$out" = "$ITEM — another sentence" ] || fail "got '$out', want the brief's H1"
}

# 3. Neither file has a heading: the commit subject is the only evidence, and it names neither the
# item nor the slug, so it is prefixed with the item.
test_commit_subject_only_when_neither_has_a_heading() {
  local out
  printf '## Symptom\n\nno H1 here\n' > "$T/body.md"
  printf '## Read first\n\nno H1 here either\n' > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'fix(scripts): discard the throwaway daemon when boot fails')"
  [ "$out" = "$ITEM: fix(scripts): discard the throwaway daemon when boot fails" ] \
    || fail "got '$out', want the prefixed commit subject"
}

# 4. A `# ` line inside a fenced block is code, not a title.
test_heading_inside_a_fence_is_not_the_title() {
  local out
  printf '```\n# not a title\n```\n# %s: the real heading\n' "$SLUG" > "$T/body.md"
  : > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'chore(rsi): fallback')"
  [ "$out" = "$SLUG: the real heading" ] || fail "got '$out', want the H1 outside the fence"
  [ "$out" != 'not a title' ] || fail "a fenced line became the title"
}

# 5. A title that names neither the item nor the slug is prefixed so `git log` names the round.
test_title_that_names_neither_item_nor_slug_is_prefixed() {
  local out
  printf '# tidy the loop docs\n' > "$T/body.md"
  : > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'chore(rsi): fallback')"
  [ "$out" = "$ITEM: tidy the loop docs" ] || fail "got '$out', want '$ITEM: tidy the loop docs'"
}

# 6. A title that already names the item or slug is not prefixed twice.
test_heading_already_naming_item_or_slug_is_not_prefixed() {
  local out
  printf '# %s: tidy the loop docs\n' "$ITEM" > "$T/body.md"
  : > "$T/brief.md"
  out="$(derive "$T/body.md" "$T/brief.md" 'chore(rsi): fallback')"
  [ "$out" = "$ITEM: tidy the loop docs" ] || fail "got '$out', want no second prefix"
}

# 7. The production seam is what the lane calls, and the creation site uses it: the PR is opened
# with the derived title, the old `TITLE="$WORKER_TITLE"` creation value is gone, and BODY is
# assigned before TITLE (the script runs under `set -u`, and TITLE reads BODY).
test_lane_opens_the_pr_with_the_derived_title() {
  local out body_line title_line
  printf '# %s — the lane opens with this\n' "$ITEM" > "$T/body.md"
  : > "$T/brief.md"
  out="$(bash "$LANE" --pr-title "$ITEM" "$SLUG" "$T/body.md" "$T/brief.md" 'fix(scripts): unrelated')" \
    || fail "the --pr-title subprocess exited non-zero"
  [ "$out" = "$ITEM — the lane opens with this" ] || fail "seam printed '$out'"

  grep -Eq '^[[:space:]]*TITLE=.*--pr-title' "$LANE" \
    || fail "lane.sh has no executable TITLE= line that calls --pr-title"
  if grep -Eq '^[[:space:]]*TITLE="\$WORKER_TITLE"' "$LANE"; then
    fail "lane.sh still uses TITLE=\"\$WORKER_TITLE\" as a creation value"
  fi
  body_line="$(grep -nE '^[[:space:]]*BODY=' "$LANE" | head -1 | cut -d: -f1)"
  title_line="$(grep -nE '^[[:space:]]*TITLE=.*--pr-title' "$LANE" | head -1 | cut -d: -f1)"
  [ -n "$body_line" ] || fail "lane.sh has no executable BODY= assignment"
  [ -n "$title_line" ] || fail "lane.sh has no executable TITLE= creation line"
  [ "$body_line" -lt "$title_line" ] || fail "BODY= is assigned after TITLE= ($body_line >= $title_line)"
}

# 8. The gate runs this suite (AGENTS.md rule 12); a suite nobody wires is not a check.
test_suite_is_wired_into_check_sh() {
  local body
  body="$(awk '/^job_shell_test\(\)[[:space:]]*\{/ { on = 1 } on { print } on && /^\}/ { exit }' "$CHECK")"
  [ -n "$body" ] || fail "scripts/check.sh has no job_shell_test()"
  body="$(sed -E 's/(^|[[:space:]])#.*$//' <<<"$body")"
  grep -qF 'bash rsi/runtime/tests/test-lane-pr-title.sh || return 1' <<<"$body" \
    || fail "job_shell_test() does not run this suite"
}

# --- runner ------------------------------------------------------------------------------------
RAN=0; PASSED=0
run() {
  local name="$1" short="${1#test_}"; short="${short//_/-}"
  [ -z "$ONLY" ] || [ "$ONLY" = "$1" ] || [ "$ONLY" = "$short" ] || return 0
  RAN=$((RAN + 1)); CASE="$name"
  "$name" || exit 1
  PASSED=$((PASSED + 1))
  pass "$name"
}

run test_body_heading_wins_over_an_incidental_commit
run test_brief_heading_used_when_the_body_has_none
run test_commit_subject_only_when_neither_has_a_heading
run test_heading_inside_a_fence_is_not_the_title
run test_title_that_names_neither_item_nor_slug_is_prefixed
run test_heading_already_naming_item_or_slug_is_not_prefixed
run test_lane_opens_the_pr_with_the_derived_title
run test_suite_is_wired_into_check_sh
[ "$RAN" -gt 0 ] || fail "RSI_TEST_ONLY='$ONLY' matched no case"
echo "lane PR title: $PASSED/$RAN cases passed"

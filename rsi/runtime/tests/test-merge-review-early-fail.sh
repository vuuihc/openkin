#!/bin/bash
# test-merge-review-early-fail.sh — a cached independent-review FAIL for the current head must
# send the PR back BEFORE the machine-wide serialised gate. Measured 2026-11-30: on #905
# (rn-capture-dense-list, head 9d449015) state/merge/<slug>.strong already read FAIL at 22:44,
# yet the verifier started the machine-wide gate at ~23:02 and held state/.gate.lock inside
# scripts/check.sh until ~23:21 before writing .blocked; #917 and #919, both with an independent
# review PASS, waited behind that lock the whole time. The verdict the rework round needs was
# already on disk, so the gate's 8-19 min bought nothing for that round.
#
# Hermetic: a temp state dir holding the .strong/.strong.txt cache, a gh stub that exits 1
# (pr_state/pr_head read as unreadable, so no suppression), and a temp control tree whose PAUSE
# file stops the unmodified dispatcher at its first step — on the red run merge.sh has no such
# seam, falls through to the dispatcher and does nothing, so every case fails there. No network,
# gate, review or dispatch; fixlist.py runs locally on the fixture report.
#
# Exercises merge.sh --review-early-check, which runs the same review_early_fail_decision() and
# review_early_fail_step() the verifier's step 3c calls. Prints "PASS <case>" per case and exits
# non-zero on the first failure. Set RSI_TEST_ONLY=<case name> to run one case (used to show the
# red run per case).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
MERGE="$(cd "$HERE/.." && pwd)/merge.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
RC=0; OUT=""; ST=""; HEAD=0123456789abcdef0123456789abcdef01234567
OTHER=89abcdef0123456789abcdef0123456789abcdef
mkdir -p "$T/ctrl/rsi/state"; : > "$T/ctrl/rsi/state/PAUSE"
# The step resolves fixlist.py through RSI_DIR (= RSI_CTRL/rsi), so the temp control tree carries
# the real runtime dir: the fixture report must go through the production fix-list builder, not
# merely appear in the raw report tail the sendback also embeds.
ln -s "$(cd "$HERE/.." && pwd)" "$T/ctrl/rsi/runtime"
printf '#!/bin/sh\nexit 1\n' > "$T/gh"; chmod +x "$T/gh"
REPORT='Reviewed the delta.

FIXLIST:
- rsi/runtime/merge.sh:2823 | major | the cached verdict is not read before the gate | read it

VERDICT: FAIL'

pass() { echo "PASS $*"; }
CASE=""
fail() { echo "FAIL ${CASE:+$CASE: }$*" >&2; exit 1; }

new_state() { ST="$T/state"; rm -rf "$ST"; mkdir -p "$ST/merge" "$ST/sendback"; }
strong() { printf '%s\n' "$1" > "$ST/merge/t.strong"; }
report() { printf '%s\n' "$REPORT" > "$ST/merge/t.strong.txt"; }

seam() { # <sha> [state] [worktree] -> RC, OUT
  RSI_CTRL="$T/ctrl" RSI_GH="$T/gh" bash "$MERGE" --review-early-check t "$1" "${2:-$ST}" "${3:-}" > "$T/out" 2>&1
  RC=$?; OUT="$(cat "$T/out")"
}

expect_sendback() { # <case>
  [ "$RC" -eq 0 ] || fail "$1: exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"SENDBACK independent review FAIL (cached)"*) ;;
    *) fail "$1: output '$OUT', want a SENDBACK independent review FAIL (cached) line" ;;
  esac
}

expect_gate() { # <case>
  [ "$RC" -eq 1 ] || fail "$1: exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *GATE*) ;;
    *) fail "$1: output '$OUT', want a GATE line" ;;
  esac
  [ ! -e "$ST/sendback/t.md" ] || fail "$1: gated yet wrote a sendback"
}

# --- cases -------------------------------------------------------------------------------------

# The whole point: FAIL for THIS head, a report on disk -> sendback now, no gate lock taken.
test_cached_fail_sends_back_before_gate() {
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"; report
  seam "$HEAD"
  expect_sendback cached-fail-sends-back
  [ -s "$ST/sendback/t.md" ] || fail "cached-fail-sends-back: no sendback/t.md"
  grep -qx 'attempt: 1' "$ST/sendback/t.md" \
    || fail "cached-fail-sends-back: sendback does not carry attempt: 1 ($(head -3 "$ST/sendback/t.md" | tr '\n' ' '))"
  grep -qx '## Fix list (file:line, issue, required change)' "$ST/sendback/t.md" \
    || fail "cached-fail-sends-back: no fix list section (fixlist.py did not run)"
  awk '/^## Fix list/{f=1} /^## Raw report/{f=0} f' "$ST/sendback/t.md" | grep -q 'rsi/runtime/merge.sh:2823' \
    || fail "cached-fail-sends-back: the review's FIXLIST row is not in the fix list"
  [ ! -e "$ST/.gate.lock" ] || fail "cached-fail-sends-back: the gate lock was taken"
}

# A PASS on the same head is not a reason to skip the gate, and never a sendback.
test_cached_pass_gates() {
  new_state; strong "$HEAD PASS agy/gemini-4-hydrogen-medium"; report
  seam "$HEAD"
  expect_gate cached-pass-gates
}

# A FAIL saved for another head says nothing about this tree.
test_cached_fail_other_head_gates() {
  new_state; strong "$OTHER FAIL agy/gemini-4-hydrogen-medium"; report
  seam "$HEAD"
  expect_gate cached-fail-other-head
}

# A blank, multi-line or over-long stamp is not the format escalate.py --save-strong writes.
test_unreadable_strong_gates() {
  new_state; report; : > "$ST/merge/t.strong"
  seam "$HEAD"; expect_gate unreadable-strong-empty
  new_state; report; printf 'not a stamp\n' > "$ST/merge/t.strong"
  seam "$HEAD"; expect_gate unreadable-strong-garbage
  new_state; report; printf '%s FAIL model extra-field\n' "$HEAD" > "$ST/merge/t.strong"
  seam "$HEAD"; expect_gate unreadable-strong-extra-field
  new_state; report; printf '%s FAIL model\nsecond line\n' "$HEAD" > "$ST/merge/t.strong"
  seam "$HEAD"; expect_gate unreadable-strong-two-lines
}

# A verdict with no report behind it would send a rework lane an empty fix list.
test_missing_report_gates() {
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"
  seam "$HEAD"; expect_gate missing-report
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"; : > "$ST/merge/t.strong.txt"
  seam "$HEAD"; expect_gate empty-report
}

# UNSURE is the reviewer saying "I could not decide", not a decided round.
test_unsure_gates() {
  new_state; strong "$HEAD UNSURE agy/gemini-4-hydrogen-medium"; report
  seam "$HEAD"
  expect_gate unsure-gates
}

# Guard 5: a PASS already covers this tree, so the cycle's normal reuse path must win.
test_verified_pass_gates() {
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"; report
  printf '%s PASS reviewer-alt\n' "$HEAD" > "$ST/merge/t.verified"
  seam "$HEAD"
  expect_gate verified-pass-gates
  # The same guard for the review cache, keyed by the PR diff: unknown diff in the seam, so the
  # stamp's own sha must be the one it passed.
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"; report
  printf 'abcdef0123456789 PASS %s reviewer-alt\n' "$HEAD" > "$ST/merge/t.reviewed"
  seam "$HEAD"
  expect_gate reviewed-pass-gates
}

# A review PASS is keyed by the PR diff, not the head: a main move or a format-only rebuild can
# change HEAD without changing the diff the reviewer read. With a worktree in hand the decision
# keys .reviewed with the same pr_diff_hash step 4 uses, so that PASS still gates.
test_reviewed_pass_diff_gates() {
  local repo dh
  repo="$T/repo"; rm -rf "$repo"; mkdir -p "$repo"
  git -C "$repo" init -q
  printf 'a\n' > "$repo/f.txt"
  git -C "$repo" add f.txt
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q -m base
  git -C "$repo" update-ref refs/remotes/origin/main HEAD
  printf 'b\n' >> "$repo/f.txt"
  git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q -am head
  dh="$(git -C "$repo" diff origin/main...HEAD -- . ':!web/dist/index.html' ':!*package-lock.json' | shasum | cut -c1-16)"
  [ -n "$dh" ] || fail "reviewed-pass-diff: cannot key the temp repo's diff"
  new_state; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"; report
  printf '%s PASS %s reviewer-alt\n' "$dh" "$OTHER" > "$ST/merge/t.reviewed"
  seam "$HEAD" "$ST" "$repo"
  expect_gate reviewed-pass-diff
}

# Production wiring, not just the seam: the 3c call sits between the CI short-circuit and the
# gate lock, so a cached FAIL cannot reach the gate it was meant to skip.
test_verifier_calls_step_before_gate() {
  local region sline mline cline
  region="$(sed -n '/^# 3b\. CI already concluded red/,/^  if mklock "\$STATE\/\.gate\.lock" 1800; then$/p' "$MERGE")"
  [ -n "$region" ] || fail "wiring: cannot delimit the region from the CI short-circuit to the gate lock"
  cline="$(grep -nF 'ci_early_red "$N" "$SLUG" "$STATE/merge/$SLUG.ci.txt"' <<<"$region" | head -1 | cut -d: -f1)"
  sline="$(grep -nF 'review_early_fail_step "$N" "$SLUG" "$SHA" "$STATE" "$ITEM" "$WT"' <<<"$region" | head -1 | cut -d: -f1)"
  mline="$(grep -nF 'mklock "$STATE/.gate.lock" 1800' <<<"$region" | head -1 | cut -d: -f1)"
  [ -n "$cline" ] || fail "wiring: the CI short-circuit is not in the region"
  [ -n "$sline" ] || fail "wiring: the verifier never calls review_early_fail_step()"
  [ -n "$mline" ] || fail "wiring: the gate lock is not in the region"
  [ "$cline" -lt "$sline" ] || fail "wiring: the 3c step runs before the CI short-circuit"
  [ "$sline" -lt "$mline" ] || fail "wiring: the gate lock is taken before the 3c step runs"
}

# A missing or partial argument list is a usage error, never a fall-through into the dispatcher.
test_seam_usage() {
  RSI_CTRL="$T/ctrl" RSI_GH="$T/gh" bash "$MERGE" --review-early-check > "$T/usage" 2>&1
  [ $? -ne 0 ] || fail "usage: the seam without arguments exited 0"
  grep -q 'usage: merge.sh --review-early-check' "$T/usage" \
    || fail "usage: no usage line ($(tr '\n' ' ' < "$T/usage"))"
  RSI_CTRL="$T/ctrl" RSI_GH="$T/gh" bash "$MERGE" --review-early-check t "$HEAD" > "$T/usage" 2>&1
  [ $? -ne 0 ] || fail "usage: a short argument list exited 0"
  grep -q 'usage: merge.sh --review-early-check' "$T/usage" \
    || fail "usage: a short argument list printed no usage line"
}

run() {
  if [ -n "$ONLY" ] && [ "$1" != "$ONLY" ]; then return 0; fi
  CASE="$1"
  "$1" || exit 1
  pass "$1"
}

run test_cached_fail_sends_back_before_gate
run test_cached_pass_gates
run test_cached_fail_other_head_gates
run test_unreadable_strong_gates
run test_missing_report_gates
run test_unsure_gates
run test_verified_pass_gates
run test_reviewed_pass_diff_gates
run test_verifier_calls_step_before_gate
run test_seam_usage
echo ALL-PASS

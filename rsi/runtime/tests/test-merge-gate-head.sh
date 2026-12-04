#!/bin/bash
# test-merge-gate-head.sh — a gate that starts on a PR head which then moves must not finish on the
# stale SHA. 2026-11-27 14:24 (followup rsi/state/followups.md:2198): #812's .gate-head was
# a257d605 while a CEO touch-up had pushed the live head to 67460726; the verifier kept running
# check.sh for eight minutes and its verdict could not be used either way. Today the only head-move
# protection is AFTER the review (sendback()'s suppression). The gate must re-read the head while
# it runs and unwind as a SKIP: no sendback, no attempt, no PASS line, the gate's process tree dead,
# the gate lock released, a killed reviewer's partial output discarded, one operator line per stale
# head, and fail-closed on an unreadable head (a blank, a gh warning line or a failing gh keeps
# today's behaviour).
#
# R-loop-gate-inflight-early-stop adds the other decided-while-running case: the reviewer is
# launched beside the gate, so its strong FAIL for the head being gated can land during the gate.
# The watcher then writes the audit marker, stops the gate, and the caller runs the SAME step 3c
# sendback — while a FAIL for another head, a PASS stamp, a PASS cache, or a FAIL with no report
# all keep gating (fail open).
#
# Hermetic: temp control tree (with PAUSE set, so a red run that falls through to the dispatcher
# stops before gh), temp state dir, a stubbed PR head through RSI_PR_HEAD_CMD, a stub gate script
# that records its pid/child and waits for a release file, RSI_HEAD_POLL_SECS=1. gh is a stub that
# exits 1. No network, npm or real gate; fixlist.py runs locally on the fixture report.
#
# Exercises merge.sh --gate-head-check, which runs the same gate_watched() + gate_head_unwind()
# the gate body calls. Prints "PASS <case>" per case and exits non-zero on the first failure.
# Set RSI_TEST_ONLY=<case name> to run one case (used to show the red run per case).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
MERGE="$(cd "$HERE/.." && pwd)/merge.sh"
T="$(mktemp -d)"
PIDS=""
trap 'for p in $PIDS; do kill "$p" 2>/dev/null; done
      for f in "$T"/*.gatepid "$T"/*.childpid; do [ -e "$f" ] && kill "$(cat "$f" 2>/dev/null)" 2>/dev/null; done
      rm -rf "$T"' EXIT
# Stub head modes (STUB_HEAD_MODE): file = print the file, warn = a gh warning line then a blank,
# fail = non-zero, blank = exit 0 with nothing.
HEAD=0123456789abcdef0123456789abcdef01234567
HEAD2=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
HEAD3=cccccccccccccccccccccccccccccccccccccccc
ONLY="${RSI_TEST_ONLY:-}"
RC=0; OUT=""; CASE=""; ST=""; RPID=""; SEAM_PID=""; CURRENT=""

pass() { echo "PASS $*"; }
fail() { echo "FAIL ${CURRENT:-$CASE}: $*" >&2; exit 1; }

# --- stubs -------------------------------------------------------------------------------------
cat > "$T/head-stub.sh" <<'SH'
#!/bin/bash
set -u
[ -n "${STUB_HEAD_ARG_FILE:-}" ] && printf '%s' "${1:-UNSET}" > "$STUB_HEAD_ARG_FILE"
# Record a COMPLETED poll, not its start: when a waiter sees this line the stub has exited, so
# head_moved_live() already holds the value and its comparison is the next thing the watcher runs.
trap '[ -z "${STUB_HEAD_LOG:-}" ] || printf "poll\n" >> "$STUB_HEAD_LOG"' EXIT
case "${STUB_HEAD_MODE:-file}" in
  warn)  printf 'warning: failed to read the PR head\n\n'; exit 0 ;;
  fail)  exit 1 ;;
  blank) exit 0 ;;
esac
cat "${STUB_HEAD_FILE:?}" 2>/dev/null || exit 1
SH

# Stand-in for gate.sh: records its pid, optionally starts a sleeping child, and holds until a
# release file appears — so a case can move the head while the gate is certainly still running.
cat > "$T/gate-stub.sh" <<'SH'
#!/bin/bash
set -u
printf '%s\n' "$$" > "${STUB_GATE_PID:?}"
printf 'ran\n' >> "${STUB_GATE_RAN:?}"
: > "${STUB_GATE_STARTED:?}"
if [ "${STUB_GATE_HOLD:-0}" = 1 ]; then
  sleep 30 & c=$!
  printf '%s\n' "$c" > "${STUB_GATE_CHILD:?}"
  while [ ! -e "${STUB_GATE_RELEASE:?}" ]; do sleep 0.1; done
  kill "$c" 2>/dev/null
  wait "$c" 2>/dev/null
fi
exit "${STUB_GATE_RC:-0}"
SH

# Stand-in for the review child: half-writes $PREV.new, then sleeps long enough to be killed.
cat > "$T/review-stub.sh" <<'SH'
#!/bin/bash
set -u
printf 'partial review: still reading the diff\n' > "${1:?}.new"
sleep 30
printf 'VERDICT: PASS\n' >> "$1.new"
SH

# --- helpers -----------------------------------------------------------------------------------
alive() { # <pid> -> 0 while the process exists and is not a zombie
  local s
  s="$(ps -o state= -p "${1:-0}" 2>/dev/null | tr -d ' ')"
  [ -n "$s" ] && [ "${s#Z}" = "$s" ]
}

wait_file() { # <secs> <file>
  local i=0 n=$(( $1 * 10 ))
  while [ "$i" -lt "$n" ]; do [ -e "$2" ] && return 0; sleep 0.1; i=$((i+1)); done
  return 1
}

wait_polls() { # <secs> <n> — bounded wait for >= <n> completed head-stub polls in $STUB_HEAD_LOG
  local i=0 lim=$(( $1 * 10 )) have=0
  while [ "$i" -lt "$lim" ]; do
    have="$(grep -c . "$STUB_HEAD_LOG" 2>/dev/null || true)"
    [ "${have:-0}" -ge "$2" ] && return 0
    sleep 0.1; i=$((i+1))
  done
  return 1
}

new_case() { # <name> — fresh state dir and control tree
  CASE="$1"; ST="$T/state"; RPID=""; SEAM_PID=""
  STUB_HEAD_LOG="$T/$CASE.polls"
  rm -rf "$ST"; mkdir -p "$ST/merge" "$ST/sendback"
  rm -rf "$T/ctrl"; mkdir -p "$T/ctrl/rsi/state"; : > "$T/ctrl/rsi/state/PAUSE"
  # The step resolves fixlist.py through RSI_DIR (= RSI_CTRL/rsi), so the temp control tree needs
  # the real runtime dir: the early-stop sendback must go through the production fix-list builder.
  ln -s "$(cd "$HERE/.." && pwd)" "$T/ctrl/rsi/runtime"
  rm -f "$T/$CASE".head "$T/$CASE".started "$T/$CASE".release "$T/$CASE".out \
        "$T/$CASE".gatepid "$T/$CASE".childpid "$T/$CASE".ran "$T/$CASE".polls
}

# A gh stub for the early-stop path: pr_finished/pr_state read as unreadable, so the sendback is
# never suppressed and no real GitHub call leaves the test.
printf '#!/bin/sh\nexit 1\n' > "$T/gh"; chmod +x "$T/gh"

start_seam() { # <case> <stale-sha> <hold|fast> [head-mode] [gate-rc]
  local hold=0
  [ "$3" = hold ] && hold=1
  STUB_HEAD_MODE="${4:-file}" STUB_HEAD_FILE="$T/$1.head" STUB_HEAD_LOG="$STUB_HEAD_LOG" \
  STUB_GATE_HOLD="$hold" STUB_GATE_RC="${5:-0}" \
  STUB_GATE_STARTED="$T/$1.started" STUB_GATE_RELEASE="$T/$1.release" \
  STUB_GATE_PID="$T/$1.gatepid" STUB_GATE_CHILD="$T/$1.childpid" \
  STUB_GATE_RAN="$T/$1.ran" \
  RSI_HEAD_POLL_SECS=1 RSI_CTRL="$T/ctrl" RSI_GH="$T/gh" \
  RSI_PR_HEAD_CMD="bash $T/head-stub.sh \"\$1\"" \
  RSI_TEST_REV_PID="$RPID" \
    bash "$MERGE" --gate-head-check 242 "$2" "$ST" t "$ST/gate.log" bash "$T/gate-stub.sh" \
      > "$T/$1.out" 2>&1 &
  SEAM_PID=$!
  PIDS="$PIDS $SEAM_PID"
}

finish_seam() { # <secs> — bounded wait; fails instead of hanging when the gate was not killed
  local i=0 n=$(( $1 * 10 ))
  while [ "$i" -lt "$n" ] && alive "$SEAM_PID"; do sleep 0.1; i=$((i+1)); done
  if alive "$SEAM_PID"; then
    : > "$T/$CASE.release"      # let a surviving gate end, then reap it
    sleep 0.5
    kill "$SEAM_PID" 2>/dev/null; wait "$SEAM_PID" 2>/dev/null
    fail "$CASE: the seam did not return within ${1}s (gate not killed?): $(tr '\n' ' ' < "$T/$CASE.out")"
  fi
  wait "$SEAM_PID" 2>/dev/null; RC=$?
  OUT="$(cat "$T/$CASE.out")"
}

moved_cycle() { # <tag> <stale> <live> — one seam run whose head moves while the gate holds
  CASE="$1"
  printf '%s\n' "$2" > "$T/$1.head"
  mkdir -p "$ST/.gate.lock"     # the production gate block holds it; the unwind must release it
  start_seam "$1" "$2" hold
  wait_file 10 "$T/$1.started" || fail "$1: the stub gate never started"
  printf '%s\n' "$3" > "$T/$1.head"
  finish_seam 15
  case "$OUT" in *"SKIP $3"*) ;; *) fail "$1: output '$OUT', want SKIP $3" ;; esac
}

# --- in-flight strong-review FAIL -----------------------------------------------------------------
# The report and stamp dispatch.sh's stamp_review()/escalate.py --save-strong writes for a FAIL.
REPORT='Reviewed the delta.

FIXLIST:
- rsi/runtime/merge.sh:2189 | major | the gate keeps running after the review is decided | stop it

VERDICT: FAIL'
strong() { printf '%s\n' "$1" > "$ST/merge/t.strong"; }
report() { printf '%s\n' "$REPORT" > "$ST/merge/t.strong.txt"; }
start_hold_gate() { # <case> <sha> — a holding gate while the production gate block's lock is held
  printf '%s\n' "$2" > "$T/$1.head"
  mkdir -p "$ST/.gate.lock"
  start_seam "$1" "$2" hold
  wait_file 10 "$T/$1.started" || fail "$1: the stub gate never started"
}
# The decision runs once per completed head poll: two more polls prove it saw the stamp on disk.
wait_more_polls() { # <secs> <n more than now>
  local i=0 lim=$(( $1 * 10 )) want have
  want=$(( $(grep -c . "$STUB_HEAD_LOG" 2>/dev/null || true) + $2 ))
  while [ "$i" -lt "$lim" ]; do
    have="$(grep -c . "$STUB_HEAD_LOG" 2>/dev/null || true)"
    [ "${have:-0}" -ge "$want" ] && return 0
    sleep 0.1; i=$((i+1))
  done
  return 1
}
gate_tree_dead() { # <tag> — the gate pid and its child are gone after the stop
  local gp cp i=0
  wait_file 5 "$T/$1.childpid" || fail "$1: the gate never started its child"
  gp="$(cat "$T/$1.gatepid")"; cp="$(cat "$T/$1.childpid")"
  while [ "$i" -lt 50 ] && { alive "$gp" || alive "$cp"; }; do sleep 0.1; i=$((i+1)); done
  alive "$gp" && fail "$1: the gate itself (pid $gp) survived the early stop"
  alive "$cp" && fail "$1: the gate's sleeping child (pid $cp) survived the early stop"
  return 0
}
no_head_move() { # <tag> — the early stop is not a head-move skip
  ! grep -q head_moved_skip "$ST/merge/cycles.log" 2>/dev/null \
    || fail "$1: wrote a head_moved_skip line"
  [ ! -e "$ST/needs-ceo.md" ] || fail "$1: wrote a head-move operator line"
  return 0
}

# --- cases -------------------------------------------------------------------------------------

# The head stays the same: the gate runs to completion and its own PASS/FAIL code is untouched.
test_same_head_keeps_the_gate() {
  new_case same-head
  printf '%s\n' "$HEAD" > "$T/$CASE.head"
  start_seam "$CASE" "$HEAD" hold
  wait_file 10 "$T/$CASE.started" || fail "same-head: the stub gate never started"
  # Two completed polls: the first poll's whole compare/kill path has finished. A bare sleep
  # would let a loaded machine release the gate before the watcher ever wrote its marker.
  wait_polls 10 2 || fail "same-head: the watcher never polled the head"
  : > "$T/$CASE.release"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "same-head: seam exited $RC ($OUT)"
  case "$OUT" in *"GATE 0"*) ;; *) fail "same-head: output '$OUT', want GATE 0" ;; esac
  [ "$(grep -c . "$T/$CASE.ran" 2>/dev/null || echo 0)" = 1 ] \
    || fail "same-head: the gate ran $(grep -c . "$T/$CASE.ran" 2>/dev/null || echo 0) times, want 1"
  [ "$(grep -c head_moved_skip "$ST/merge/cycles.log" 2>/dev/null || echo 0)" = 0 ] \
    || fail "same-head: recorded a head move for an unchanged head"
  [ ! -e "$ST/needs-ceo.md" ] || fail "same-head: wrote an operator line"
  return 0
}

# The live head moves mid-gate: skip, never a verdict. No sendback, no attempt, no PASS line.
test_moved_head_skips_the_cycle() {
  new_case moved-skip
  moved_cycle moved-skip "$HEAD" "$HEAD2"
  [ "$RC" -eq 0 ] || fail "moved-skip: seam exited $RC ($OUT)"
  grep -q 'head_moved_skip' "$ST/merge/cycles.log" \
    || fail "moved-skip: no head_moved_skip line in cycles.log"
  [ ! -e "$ST/sendback/t.md" ] || fail "moved-skip: wrote a sendback"
  [ ! -e "$ST/merge/t.attempts" ] || fail "moved-skip: created an attempts file"
  [ ! -e "$ST/merge/t.verified" ] || fail "moved-skip: wrote a verified PASS"
  [ ! -e "$ST/merge/t.reviewed" ] || fail "moved-skip: wrote a reviewed PASS"
  [ "$(grep -c . "$ST/needs-ceo.md" 2>/dev/null || echo 0)" = 1 ] \
    || fail "moved-skip: needs-ceo.md is not exactly one line: $(cat "$ST/needs-ceo.md" 2>/dev/null)"
  grep -q 'head moved 01234567 -> bbbbbbbb during the gate' "$ST/needs-ceo.md" \
    || fail "moved-skip: operator line wrong: $(cat "$ST/needs-ceo.md")"
  [ ! -e "$ST/.gate.lock" ] || fail "moved-skip: the gate lock survived the unwind"
  return 0
}

# Fail closed on READING: a gh warning line, a failing gh and a blank all keep today's behaviour.
test_unreadable_head_fails_open() {
  local mode
  for mode in warn fail blank; do
    new_case "unreadable-$mode"
    printf '%s\n' "$HEAD" > "$T/$CASE.head"
    start_seam "$CASE" "$HEAD" hold "$mode"
    wait_file 10 "$T/$CASE.started" || fail "$mode: the stub gate never started"
    # Two completed polls on an unreadable head must not kill the gate.
    wait_polls 10 2 || fail "$mode: the watcher did not poll the head twice"
    : > "$T/$CASE.release"
    finish_seam 15
    [ "$RC" -eq 0 ] || fail "$mode: seam exited $RC ($OUT)"
    case "$OUT" in *"GATE 0"*) ;; *) fail "$mode: output '$OUT', want GATE 0 (fail open)" ;; esac
    [ "$(grep -c . "$T/$CASE.ran" 2>/dev/null || echo 0)" = 1 ] \
      || fail "$mode: the gate did not run to completion"
    [ "$(grep -c head_moved_skip "$ST/merge/cycles.log" 2>/dev/null || echo 0)" = 0 ] \
      || fail "$mode: skipped the cycle on an unreadable head"
    [ ! -e "$ST/needs-ceo.md" ] || fail "$mode: wrote an operator line"
  done
  return 0
}

# The gate's whole process tree dies with the unwind, and the lock is released on the skip path.
test_moved_head_kills_the_gate_tree() {
  new_case moved-kill
  moved_cycle moved-kill "$HEAD" "$HEAD2"
  [ ! -e "$ST/.gate.lock" ] || fail "moved-kill: .gate.lock survived the unwind"
  wait_file 5 "$T/moved-kill.childpid" || fail "moved-kill: the gate never started its child"
  local gp cp i=0
  gp="$(cat "$T/moved-kill.gatepid")"; cp="$(cat "$T/moved-kill.childpid")"
  while [ "$i" -lt 50 ] && { alive "$gp" || alive "$cp"; }; do sleep 0.1; i=$((i+1)); done
  alive "$cp" && fail "moved-kill: the gate's sleeping child (pid $cp) survived the unwind"
  alive "$gp" && fail "moved-kill: the gate itself (pid $gp) survived the unwind"
  return 0
}

# A killed reviewer's half-written review is discarded, never promoted over the last real one.
test_moved_head_discards_the_partial_review() {
  new_case moved-review
  printf 'reviewed head, VERDICT: PASS\n' > "$ST/merge/t.review.txt"
  bash "$T/review-stub.sh" "$ST/merge/t.review.txt" & RPID=$!
  disown "$RPID" 2>/dev/null || true   # the kill below is a SIGKILL: keep bash's job line out of the PASS output
  PIDS="$PIDS $RPID"
  wait_file 10 "$ST/merge/t.review.txt.new" || fail "moved-review: the review stub wrote no partial"
  moved_cycle moved-review "$HEAD" "$HEAD2"
  [ ! -e "$ST/merge/t.review.txt.new" ] || fail "moved-review: the partial review survived the unwind"
  [ "$(cat "$ST/merge/t.review.txt")" = 'reviewed head, VERDICT: PASS' ] \
    || fail "moved-review: \$PREV was overwritten: $(cat "$ST/merge/t.review.txt")"
  local i=0
  while [ "$i" -lt 50 ] && alive "$RPID"; do sleep 0.1; i=$((i+1)); done
  alive "$RPID" && fail "moved-review: the killed reviewer (pid $RPID) survived the unwind"
  wait "$RPID" 2>/dev/null || true
  return 0
}

# A skip never burns a rework attempt: an existing count is untouched.
test_moved_head_does_not_burn_an_attempt() {
  new_case moved-attempts
  echo 2 > "$ST/merge/t.attempts"
  moved_cycle moved-attempts "$HEAD" "$HEAD2"
  [ "$(cat "$ST/merge/t.attempts")" = 2 ] \
    || fail "moved-attempts: attempts became $(cat "$ST/merge/t.attempts"), want 2"
  [ ! -e "$ST/sendback/t.md" ] || fail "moved-attempts: wrote a sendback"
  return 0
}

# The operator line is keyed per stale head: repeated cycles on one stale head write it once.
test_moved_head_marker_is_per_head() {
  new_case marker
  moved_cycle marker-a "$HEAD" "$HEAD2"
  moved_cycle marker-b "$HEAD" "$HEAD2"
  [ "$(grep -c . "$ST/needs-ceo.md" 2>/dev/null || echo 0)" = 1 ] \
    || fail "marker: two cycles on one stale head wrote $(grep -c . "$ST/needs-ceo.md") lines, want 1"
  [ "$(grep -c head_moved_skip "$ST/merge/cycles.log")" = 2 ] \
    || fail "marker: cycles.log has $(grep -c head_moved_skip "$ST/merge/cycles.log") skip lines, want 2"
  moved_cycle marker-c "$HEAD2" "$HEAD3"
  [ "$(grep -c . "$ST/needs-ceo.md" 2>/dev/null || echo 0)" = 2 ] \
    || fail "marker: a new stale head did not get its own line"
  return 0
}

# A strong FAIL for the head the gate is running lands mid-gate: the round is decided, so the
# gate must die, the audit marker must exist, and no head-move skip may be recorded.
test_inflight_same_head_fail_stops_the_gate() {
  new_case inflight-fail
  start_hold_gate inflight-fail "$HEAD"
  report; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"   # report first, stamp last: never a partial report
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-fail: seam exited $RC ($OUT)"
  case "$OUT" in *"EARLY_STOP $HEAD"*) ;; *) fail "inflight-fail: output '$OUT', want EARLY_STOP $HEAD" ;; esac
  [ -s "$ST/merge/t.gate-early-stop.$HEAD" ] || fail "inflight-fail: no audit marker"
  grep -q 'model=agy/gemini-4-hydrogen-medium' "$ST/merge/t.gate-early-stop.$HEAD" \
    || fail "inflight-fail: the marker names no model: $(cat "$ST/merge/t.gate-early-stop.$HEAD" 2>/dev/null)"
  grep -q 'reason=independent review FAIL (cached)' "$ST/merge/t.gate-early-stop.$HEAD" \
    || fail "inflight-fail: the marker names no reason: $(cat "$ST/merge/t.gate-early-stop.$HEAD" 2>/dev/null)"
  grep -q 'gate_early_stop sha=01234567' "$ST/merge/cycles.log" \
    || fail "inflight-fail: no gate_early_stop line in cycles.log"
  [ ! -e "$ST/.gate.lock" ] || fail "inflight-fail: the gate lock survived the unwind"
  no_head_move inflight-fail
  gate_tree_dead inflight-fail
  [ "$(grep -c . "$T/inflight-fail.ran" 2>/dev/null || echo 0)" = 1 ] \
    || fail "inflight-fail: the gate did not run exactly once"
  return 0
}

# A FAIL saved for ANOTHER head says nothing about the tree the gate is running: keep gating.
test_inflight_stale_head_fail_keeps_gating() {
  new_case inflight-stale
  start_hold_gate inflight-stale "$HEAD"
  report; strong "$HEAD2 FAIL agy/gemini-4-hydrogen-medium"
  wait_more_polls 10 2 || fail "inflight-stale: the watcher never polled after the stamp"
  : > "$T/$CASE.release"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-stale: seam exited $RC ($OUT)"
  case "$OUT" in *"GATE 0"*) ;; *) fail "inflight-stale: output '$OUT', want GATE 0" ;; esac
  [ ! -e "$ST/merge/t.gate-early-stop.$HEAD" ] || fail "inflight-stale: stopped on another head's FAIL"
  ! grep -q gate_early_stop "$ST/merge/cycles.log" 2>/dev/null || fail "inflight-stale: recorded an early stop"
  return 0
}

# A PASS stamp, or a PASS cache that already covers this tree, is not a decided FAIL: keep gating.
test_inflight_pass_cache_keeps_gating() {
  new_case inflight-pass-stamp
  start_hold_gate inflight-pass-stamp "$HEAD"
  report; strong "$HEAD PASS agy/gemini-4-hydrogen-medium"
  wait_more_polls 10 2 || fail "inflight-pass-stamp: the watcher never polled after the stamp"
  : > "$T/$CASE.release"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-pass-stamp: seam exited $RC ($OUT)"
  case "$OUT" in *"GATE 0"*) ;; *) fail "inflight-pass-stamp: output '$OUT', want GATE 0" ;; esac
  [ ! -e "$ST/merge/t.gate-early-stop.$HEAD" ] || fail "inflight-pass-stamp: stopped on a PASS stamp"
  # Guard 5: the verified cache already covers the head, so the cycle's normal reuse path wins.
  new_case inflight-pass-cache
  start_hold_gate inflight-pass-cache "$HEAD"
  report; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"
  printf '%s PASS reviewer-alt\n' "$HEAD" > "$ST/merge/t.verified"
  wait_more_polls 10 2 || fail "inflight-pass-cache: the watcher never polled after the stamp"
  : > "$T/$CASE.release"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-pass-cache: seam exited $RC ($OUT)"
  case "$OUT" in *"GATE 0"*) ;; *) fail "inflight-pass-cache: output '$OUT', want GATE 0" ;; esac
  [ ! -e "$ST/merge/t.gate-early-stop.$HEAD" ] || fail "inflight-pass-cache: stopped under a verified PASS"
  return 0
}

# A FAIL verdict with no report would send a rework lane an empty fix list: keep gating.
test_inflight_fail_without_report_keeps_gating() {
  new_case inflight-noreport
  start_hold_gate inflight-noreport "$HEAD"
  strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"
  wait_more_polls 10 2 || fail "inflight-noreport: the watcher never polled after the stamp"
  : > "$T/$CASE.release"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-noreport: seam exited $RC ($OUT)"
  case "$OUT" in *"GATE 0"*) ;; *) fail "inflight-noreport: output '$OUT', want GATE 0" ;; esac
  [ ! -e "$ST/merge/t.gate-early-stop.$HEAD" ] || fail "inflight-noreport: stopped without a report"
  return 0
}

# The early stop reuses step 3c: one combined report and one fix list, no second sendback writer.
test_inflight_stop_uses_the_cached_review_sendback() {
  new_case inflight-step
  start_hold_gate inflight-step "$HEAD"
  report; strong "$HEAD FAIL agy/gemini-4-hydrogen-medium"
  finish_seam 15
  [ "$RC" -eq 0 ] || fail "inflight-step: seam exited $RC ($OUT)"
  grep -qx '=== INDEPENDENT REVIEW: independent review FAIL (cached) ===' "$ST/merge/t.combined.txt" \
    || fail "inflight-step: the combined report is not the step-3c shape: $(head -2 "$ST/merge/t.combined.txt" 2>/dev/null | tr '\n' ' ')"
  grep -q 'rsi/runtime/merge.sh:2189' "$ST/merge/t.fixlist.md" \
    || fail "inflight-step: fixlist.py did not build the fix list"
  [ -s "$ST/sendback/t.md" ] || fail "inflight-step: no sendback"
  grep -qx 'attempt: 1' "$ST/sendback/t.md" || fail "inflight-step: the sendback carries no attempt: 1"
  grep -qx '## Fix list (file:line, issue, required change)' "$ST/sendback/t.md" \
    || fail "inflight-step: the sendback has no fix list section"
  no_head_move inflight-step
  return 0
}

run() {
  if [ -n "$ONLY" ] && [ "$1" != "$ONLY" ]; then return 0; fi
  CURRENT="$1"
  "$1" || exit 1
  pass "$1"
}

run test_same_head_keeps_the_gate
run test_moved_head_skips_the_cycle
run test_unreadable_head_fails_open
run test_moved_head_kills_the_gate_tree
run test_moved_head_discards_the_partial_review
run test_moved_head_does_not_burn_an_attempt
run test_moved_head_marker_is_per_head
run test_inflight_same_head_fail_stops_the_gate
run test_inflight_stale_head_fail_keeps_gating
run test_inflight_pass_cache_keeps_gating
run test_inflight_fail_without_report_keeps_gating
run test_inflight_stop_uses_the_cached_review_sendback
echo ALL-PASS

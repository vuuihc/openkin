#!/bin/bash
# test-gate-load-replay.sh — a gate that failed only on the load-timeout shape is replayed ONCE
# on the same tree, quieter, before the failure spends a rework attempt (R-loop-gate-load-replay;
# AGENTS.md #15). 22 of 128 gate+review sendbacks in the measured 7d window named a wall-clock
# timeout under the gate's parallel load, not an assertion (rsi/state/rework-attrib.md and the
# two sendback notes quoted in the PR body). A semantic line anywhere in the log is never
# replayed; a timeout that reproduces stays red; at most two runs; the one-shot marker is per
# head and a lock-timeout skip keeps it. A unittest `FAILED` summary is neutral only after the
# same log's `case_` timeout line; a cropped traceback plus summary stays fail-closed.
#
# Hermetic: a temp control tree (runtime symlinked), a fake gate runner that records its
# environment and appends the run count, and logs on disk. No network, gh, review or dispatch.
# Exercises merge.sh --gate-load-replay-check, which runs the same gate_load_replay_step() and
# load-timeout.py classifier both merge paths call. Prints "PASS <case>" per case and exits
# non-zero on the first failure. Set RSI_TEST_ONLY=<case name> to run one case.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
MERGE="$(cd "$HERE/.." && pwd)/merge.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
RC=0; OUT=""; FIRST_RC=0

mkdir -p "$T/ctrl/rsi/state"
ln -s "$(cd "$HERE/.." && pwd)" "$T/ctrl/rsi/runtime"
mkdir -p "$T/fx" "$T/wt" "$T/state"
export FAKE_GATE_DIR="$T/fx"
# The ambient gate defaults gate.sh itself exports (GOMAXPROCS/GO_TEST_P/VITEST_MAX_WORKERS=2);
# the replay must lower them, the first run must not.
export GOMAXPROCS=2 GO_TEST_P=2 VITEST_MAX_WORKERS=2
export RSI_GATE_LOCK_POLL=1

cat > "$T/fx/gate.sh" <<'SH'
#!/bin/bash
d="${FAKE_GATE_DIR:?}"
n=$(( $(cat "$d/count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$d/count"
printf 'GOMAXPROCS=%s GO_TEST_P=%s VITEST_MAX_WORKERS=%s\n' \
  "${GOMAXPROCS:-unset}" "${GO_TEST_P:-unset}" "${VITEST_MAX_WORKERS:-unset}" > "$d/env.$n"
mode="$(sed -n "${n}p" "$d/modes" 2>/dev/null)"
case "$mode" in
  timeout)
    echo "--- shell-test"
    echo "FAIL: shell-test (see /tmp/run.log)"
    echo "FAIL shell-test"
    echo "case_dogfood_empty_report_still_fails: dispatch not reached (rc=124; )"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  timeout_nostart)
    echo "--- shell-test"
    echo "FAIL shell-test"
    echo "case_harness_timeout_reaps_worker_group: hanging worker was not started"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  timeout_rc1)
    echo "--- shell-test"
    echo "FAIL shell-test"
    echo "case_x: dispatch not reached (rc=1; )"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  timeout_unittest_tail)
    echo "--- shell-test"
    echo "FAIL shell-test"
    echo "case_dogfood_empty_report_still_fails: dispatch not reached (rc=124; )"
    echo "FAILED (errors=1)"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  unittest_error)
    echo "FAIL shell-test"
    echo "ERROR: test_a (x.y.T)"
    echo "FAILED (errors=1)"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  unittest_error_cropped)
    # gate.sh's head-20/tail-25 copy can drop the `ERROR: test_` header and keep the
    # TimeoutExpired traceback tail plus the unittest summary; that is a real failure.
    echo "FAIL rn-capture"
    echo "subprocess.TimeoutExpired: Command 'x' timed out after 20 seconds"
    echo "FAILED (errors=1)"
    echo "GATE_RESULT=FAIL: check"; exit 1 ;;
  semantic)
    echo "--- shell-test"
    echo "FAIL shell-test"
    echo "FAIL default-list: expected 16 entries, got 17"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  semantic_testfile)
    echo "FAIL shell-test"
    echo "FAIL src/components/x.test.tsx > adds two numbers"
    echo "GATE_RESULT=FAIL: test"; exit 1 ;;
  no_verdict) echo "GATE_RESULT=NO_VERDICT: probe write failed"; exit 3 ;;
  nov_rc0) echo "GATE_RESULT=NO_VERDICT: probe write failed"; exit 0 ;;
  exit3) exit 3 ;;
  exit3_fail) echo "GATE_RESULT=FAIL: shell-test"; exit 3 ;;
  killed) exit 143 ;;
  mixed)
    echo "FAIL shell-test"
    echo "case_slow: test timed out after 30s"
    echo "AssertionError: expected 1 to be 2"
    echo "GATE_RESULT=FAIL: shell-test"; exit 1 ;;
  pass) echo "GATE_RESULT=PASS"; exit 0 ;;
  *) echo "GATE_RESULT=FAIL: unknown"; exit 1 ;;
esac
SH
chmod +x "$T/fx/gate.sh"

pass() { echo "PASS $*"; }
fail() { echo "FAIL ${CASE:+$CASE: }$*" >&2; exit 1; }
want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
CASE=""

# A tree without the seam (origin/main) must fail inside the case that asked, never fall
# through to the dispatcher: calling merge.sh without the seam would start one.
HAS_SEAM=1
grep -q -- '--gate-load-replay-check' "$MERGE" || HAS_SEAM=0

new_case() { # <mode-1> [mode-2 ...]
  rm -rf "$T/state"; mkdir -p "$T/state/merge" "$T/state/sendback"
  rm -f "$T/fx/count" "$T/fx/env."*
  printf '%s\n' "$@" > "$T/fx/modes"
}
# The gate evaluation under test starts with the verifier's own ambient run; the seam then
# applies the same decision the verifier applies after that run failed.
first_run() { ( cd "$T/wt" && bash "$T/fx/gate.sh" ) > "$T/state/gate.log" 2>&1; FIRST_RC=$?; }
seam_run() { # [head-key]
  [ "$HAS_SEAM" -eq 1 ] || fail "merge.sh has no --gate-load-replay-check seam"
  OUT="$(RSI_CTRL="$T/ctrl" bash "$MERGE" --gate-load-replay-check "#7 t" t "${1:-HEADA}" \
    "$T/state" "$T/wt" "$T/state/gate.log" bash "$T/fx/gate.sh" 2>&1)"
  RC=$?
}
runs() { cat "$T/fx/count" 2>/dev/null || echo 0; }

# --- 1. a load timeout is replayed once and a green replay clears the gate -------------------
case_load_timeout_is_replayed_once_and_green_clears() {
  CASE=load-timeout-is-replayed-once-and-green-clears; want "$CASE" || return 0
  new_case timeout pass
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 0 ] || fail "exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"load-timeout replay PASS"*) ;;
    *) fail "no replay-PASS line ($OUT)" ;;
  esac
  case "$OUT" in
    *"load-timeout shape (rc=124)"*) ;;
    *) fail "the say line does not name the matched shape ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "expected exactly 2 runs, got $(runs)"
  grep -q '^GATE_RESULT=PASS' "$T/state/gate.log" || fail "the log the verifier keeps is not PASS"
  [ -e "$T/state/merge/t.gate-load-replay.HEADA" ] || fail "no one-shot marker for the head"
  [ ! -e "$T/state/sendback/t.md" ] || fail "a green replay must not send back"
  [ ! -e "$T/state/merge/t.attempts" ] || fail "a green replay must not spend an attempt"
  [ ! -e "$T/state/.gate.lock" ] || fail "the gate lock leaked"
  pass load-timeout-is-replayed-once-and-green-clears
}

# --- 2. a semantic failure is never replayed -------------------------------------------------
case_semantic_failure_is_not_replayed() {
  CASE=semantic-failure-is-not-replayed; want "$CASE" || return 0
  new_case semantic
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY SEMANTIC"*) ;;
    *) fail "semantic failure did not stay a no-replay ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run, got $(runs)"
  [ ! -e "$T/state/merge/t.gate-load-replay.HEADA" ] || fail "a semantic failure consumed the marker"
  [ ! -e "$T/state/.gate.lock" ] || fail "the gate lock leaked"
  pass semantic-failure-is-not-replayed
}

# --- 2b. a FAIL line that names a test file is a real failure, not a job header --------------
case_fail_test_file_is_semantic() {
  CASE=fail-test-file-is-semantic; want "$CASE" || return 0
  new_case semantic_testfile
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY SEMANTIC"*) ;;
    *) fail "a FAIL <test file> line was not semantic ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run, got $(runs)"
  pass fail-test-file-is-semantic
}

# --- 3. a timeout that reproduces stays red, and there is no third run -----------------------
case_timeout_twice_stays_red() {
  CASE=timeout-twice-stays-red; want "$CASE" || return 0
  new_case timeout timeout
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"load-timeout replay still red"*) ;;
    *) fail "no replay-still-red line ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "expected exactly 2 runs (no third), got $(runs)"
  grep -q '^GATE_RESULT=FAIL' "$T/state/gate.log" || fail "the log the verifier keeps is not FAIL"
  # A second evaluation on the same head must not stack a third run on the consumed replay.
  seam_run
  [ "$RC" -eq 1 ] || fail "repeat evaluation exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY already replayed"*) ;;
    *) fail "the consumed replay was reused ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "a third run happened after a red replay ($(runs))"
  pass timeout-twice-stays-red
}

# --- 4. the replay runs with reduced parallelism; the first run does not ---------------------
case_replay_runs_with_reduced_parallelism() {
  CASE=replay-runs-with-reduced-parallelism; want "$CASE" || return 0
  new_case timeout pass
  first_run
  [ "$(cat "$T/fx/env.1")" = "GOMAXPROCS=2 GO_TEST_P=2 VITEST_MAX_WORKERS=2" ] \
    || fail "the first run did not keep the ambient concurrency ($(cat "$T/fx/env.1"))"
  seam_run
  [ "$RC" -eq 0 ] || fail "exit $RC, want 0 ($OUT)"
  [ "$(cat "$T/fx/env.2")" = "GOMAXPROCS=1 GO_TEST_P=1 VITEST_MAX_WORKERS=1" ] \
    || fail "the replay did not run with reduced parallelism ($(cat "$T/fx/env.2"))"
  pass replay-runs-with-reduced-parallelism
}

# --- 5. a mixed log is semantic: a green replay must not mask another failure ----------------
case_green_replay_does_not_mask_another_failure() {
  CASE=green-replay-does-not-mask-another-failure; want "$CASE" || return 0
  new_case mixed
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY SEMANTIC"*) ;;
    *) fail "a mixed log was replayed ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run on a mixed log, got $(runs)"
  pass green-replay-does-not-mask-another-failure
}

# --- 6. the marker is one-shot per head; a later head may replay again -----------------------
case_replay_marker_is_one_shot_per_head() {
  CASE=replay-marker-is-one-shot-per-head; want "$CASE" || return 0
  new_case timeout pass
  first_run
  seam_run HEADA
  [ "$RC" -eq 0 ] || fail "first replay exit $RC, want 0 ($OUT)"
  [ "$(runs)" = 2 ] || fail "expected 2 runs, got $(runs)"
  # A second gate evaluation for the SAME head, even with a fresh timeout log, must not replay.
  printf 'case_x: dispatch not reached (rc=124; )\nGATE_RESULT=FAIL: shell-test\n' > "$T/state/gate.log"
  seam_run HEADA
  [ "$RC" -eq 1 ] || fail "second evaluation exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY already replayed"*) ;;
    *) fail "the marker did not stop the second replay ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "a second evaluation for the same head ran the gate again ($(runs))"
  # A later head is a new evaluation and gets its own one replay.
  printf 'timeout\npass\n' > "$T/fx/modes"; rm -f "$T/fx/count"
  first_run
  seam_run HEADB
  [ "$RC" -eq 0 ] || fail "new-head replay exit $RC, want 0 ($OUT)"
  [ -e "$T/state/merge/t.gate-load-replay.HEADB" ] || fail "no marker for the new head"
  pass replay-marker-is-one-shot-per-head
}

# --- 7. every timeout shape the classifier names arms the replay -----------------------------
case_every_timeout_shape_arms_the_replay() {
  CASE=every-timeout-shape-arms-the-replay; want "$CASE" || return 0
  new_case timeout_nostart pass
  first_run
  seam_run
  [ "$RC" -eq 0 ] || fail "a 'hanging worker was not started' failure was not replayed ($OUT)"
  pass every-timeout-shape-arms-the-replay
}

# --- 8. a replay that cannot judge reports no verdict, never green ----------------------------
case_replay_no_verdict_is_not_green() {
  CASE=replay-no-verdict-is-not-green; want "$CASE" || return 0
  new_case timeout no_verdict
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 4 ] || fail "exit $RC, want 4 (no verdict) ($OUT)"
  case "$OUT" in
    *"could not judge"*) ;;
    *) fail "no no-verdict line ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "expected 2 runs, got $(runs)"
  grep -q '^GATE_RESULT=NO_VERDICT' "$T/state/gate.log" || fail "the kept log is not NO_VERDICT"
  # A replay killed before it could judge (with_timeout / signal) is no verdict too, never red.
  rm -f "$T/fx/count"; printf 'timeout\nkilled\n' > "$T/fx/modes"
  first_run; seam_run HEADK
  [ "$RC" -eq 4 ] || fail "a killed replay exit $RC, want 4 ($OUT)"
  case "$OUT" in
    *"killed before a verdict"*) ;;
    *) fail "no killed-replay no-verdict line ($OUT)" ;;
  esac
  # An exit-3 replay that printed no NO_VERDICT line is still no verdict, never red.
  rm -f "$T/fx/count"; printf 'timeout\nexit3\n' > "$T/fx/modes"
  first_run; seam_run HEADE
  [ "$RC" -eq 4 ] || fail "an exit-3 replay exit $RC, want 4 ($OUT)"
  case "$OUT" in
    *"could not judge"*) ;;
    *) fail "no exit-3 no-verdict line ($OUT)" ;;
  esac
  # A runner that printed the verdict line but exited 0 is judged by the line, never PASS.
  rm -f "$T/fx/count"; printf 'timeout\nnov_rc0\n' > "$T/fx/modes"
  first_run; seam_run HEADF
  [ "$RC" -eq 4 ] || fail "an rc=0 NO_VERDICT replay exit $RC, want 4 ($OUT)"
  pass replay-no-verdict-is-not-green
}

# --- 8b. an exit-3 replay whose log says FAIL is still red, never no verdict -------------------
case_exit3_with_fail_verdict_stays_red() {
  CASE=exit3-with-fail-verdict-stays-red; want "$CASE" || return 0
  new_case timeout exit3_fail
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"REPLAY FAIL"*) ;;
    *) fail "an exit-3 replay that printed FAIL was not still red ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "expected exactly 2 runs, got $(runs)"
  pass exit3-with-fail-verdict-stays-red
}

# --- 7b. fail closed on an unclassifiable failure --------------------------------------------
case_unclassified_failure_is_not_replayed() {
  CASE=unclassified-failure-is-not-replayed; want "$CASE" || return 0
  new_case timeout pass
  printf 'something broke rc=7\nGATE_RESULT=FAIL: check\n' > "$T/state/gate.log"
  seam_run HEADC
  [ "$RC" -eq 1 ] || fail "an unclassified failure was replayed ($OUT)"
  case "$OUT" in
    *"NO REPLAY UNKNOWN"*) ;;
    *) fail "an unclassified failure did not fail closed ($OUT)" ;;
  esac
  pass unclassified-failure-is-not-replayed
}

# --- 7c. a non-124 exit code on a `not reached` line is a real failure, not a load timeout ----
case_non_124_rc_beats_not_reached() {
  CASE=non-124-rc-beats-not-reached; want "$CASE" || return 0
  new_case timeout_rc1
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY UNKNOWN"*) ;;
    *) fail "a case failure with rc=1 was replayed as a load timeout ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run, got $(runs)"
  [ ! -e "$T/state/merge/t.gate-load-replay.HEADA" ] || fail "a real failure consumed the marker"
  pass non-124-rc-beats-not-reached
}

# --- 7d. the unittest tail gate.sh copies from a timed-out step is not a second failure --------
case_unittest_tail_does_not_stop_a_timeout_replay() {
  CASE=unittest-tail-does-not-stop-a-timeout-replay; want "$CASE" || return 0
  new_case timeout_unittest_tail pass
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 0 ] || fail "exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"load-timeout replay PASS"*) ;;
    *) fail "the unittest summary stopped a load-timeout replay ($OUT)" ;;
  esac
  [ "$(runs)" = 2 ] || fail "expected exactly 2 runs, got $(runs)"
  pass unittest-tail-does-not-stop-a-timeout-replay
}

# --- 7e. a unittest ERROR header is a real failure, never replayed -----------------------------
case_unittest_error_is_semantic() {
  CASE=unittest-error-is-semantic; want "$CASE" || return 0
  new_case unittest_error
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY SEMANTIC"*) ;;
    *) fail "a unittest ERROR header was not semantic ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run, got $(runs)"
  pass unittest-error-is-semantic
}

# --- 7f. a cropped unittest tail stays fail-closed: a real TimeoutExpired is not a load replay --
case_unittest_error_cropped_keeps_the_replay_shut() {
  CASE=unittest-error-cropped-keeps-the-replay-shut; want "$CASE" || return 0
  new_case unittest_error_cropped
  first_run; [ "$FIRST_RC" -ne 0 ] || fail "first run was not red"
  seam_run
  [ "$RC" -eq 1 ] || fail "exit $RC, want 1 ($OUT)"
  case "$OUT" in
    *"NO REPLAY UNKNOWN"*|*"NO REPLAY SEMANTIC"*) ;;
    *) fail "a cropped unittest failure was replayed ($OUT)" ;;
  esac
  [ "$(runs)" = 1 ] || fail "expected exactly 1 run, got $(runs)"
  [ ! -e "$T/state/merge/t.gate-load-replay.HEADA" ] || fail "a real failure consumed the marker"
  pass unittest-error-cropped-keeps-the-replay-shut
}

case_load_timeout_is_replayed_once_and_green_clears
case_semantic_failure_is_not_replayed
case_fail_test_file_is_semantic
case_timeout_twice_stays_red
case_replay_runs_with_reduced_parallelism
case_green_replay_does_not_mask_another_failure
case_replay_marker_is_one_shot_per_head
case_every_timeout_shape_arms_the_replay
case_unclassified_failure_is_not_replayed
case_non_124_rc_beats_not_reached
case_unittest_tail_does_not_stop_a_timeout_replay
case_unittest_error_is_semantic
case_unittest_error_cropped_keeps_the_replay_shut
case_replay_no_verdict_is_not_green
case_exit3_with_fail_verdict_stays_red

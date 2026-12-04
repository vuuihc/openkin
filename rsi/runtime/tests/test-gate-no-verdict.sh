#!/bin/bash
# test-gate-no-verdict.sh — a gate that cannot run must say "no verdict", never "your change failed".
#
# 2026-11-22: two sendbacks in one night were the machine, not the branch.
# contract-story-012159 and approval-strip-reading-021235 were both 20 lines of
# `cp: … No space left on device` from a test that never ran, reported to the worker as
# `GATE_RESULT=FAIL: check` and billed as PR rework. AGENTS.md item 13 is explicit: a path that
# cannot produce a verdict reports "no verdict" instead of a fabricated one.
#
# `df` is not a usable precondition: APFS reported 18 GB available on this machine while cp was
# failing with ENOSPC in the same state (it counts purgeable space). The guard is therefore a
# probe write in $TMPDIR plus a scan of the failing step's own log for the ENOSPC marker.
#
# Hermetic: temp dirs, fake logs, a stub scripts/check.sh in a temp git repo, no network, no
# worktree, no npm, no model. The gate cases run the real gate.sh only far enough to decide:
# the probe fails before any step, and the step case runs a stub check.sh that cannot recurse.
#
# Prints "PASS <case>" per case and exits non-zero on the first failure.
# Set RSI_TEST_ONLY=<case name> to run one case (used to show the red run per case).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$(cd "$HERE/.." && pwd)"
GATE="$RUNTIME/gate.sh"
MERGE="$RUNTIME/merge.sh"
T="$(mktemp -d)"
trap 'chmod -R u+rwX "$T" 2>/dev/null; rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
export GIT_AUTHOR_NAME=gate-nv-test GIT_AUTHOR_EMAIL=gate-nv@example.com
export GIT_COMMITTER_NAME=gate-nv-test GIT_COMMITTER_EMAIL=gate-nv@example.com
export GIT_TERMINAL_PROMPT=0
GIT=/usr/bin/git
mkdir -p "$T/ctrl/rsi/state"
export RSI_CTRL="$T/ctrl"
RC=0; OUT=""

# The decision helpers, callable without running a gate: this suite must not recurse through
# check.sh (the gate runs check.sh, and check.sh runs this suite).
source "$RUNTIME/gate-env.sh"

# run() sets CASE, so a failing line names the case: the lane's red-first checker requires the
# named test to appear on the line that marks the failure, not only in the command that ran it.
CASE=""
fail() { echo "FAIL ${CASE:+$CASE: }$*" >&2; exit 1; }
run_cmd() { # <cmd...> -> RC, OUT
  "$@" > "$T/out" 2>&1; RC=$?; OUT="$(cat "$T/out")"
}

# The exact failure shape from state/sendback/done/contract-story-012159.md: a copy that never
# happened because the volume was full, followed by the test's own misleading assertion.
ENOSPC_LINE='cp: /var/folders/4_/xxxx/T/tmp.rvevPv0Mef/bootstrap-fail/rsi/runtime/merge.sh: No space left on device'

# 1. The failing step's own log is the evidence: it carries the OS marker from the sendback.
test_gate_env_failure_detects_enospc_in_a_step_log() {
  local log="$T/enospc.log" r
  {
    echo "FAIL shell-test"
    echo "$ENOSPC_LINE"
    echo "FAIL bootstrap-failure-reported: stderr does not name merge: "
  } > "$log"
  r="$(gate_env_failure_in_log check "$log")" \
    || fail "enospc: a step log with 'No space left on device' was classified as a real failure"
  case "$r" in *check*) ;; *) fail "enospc: reason '$r' does not name the step" ;; esac
  case "$r" in *"no space left on device"*) ;; *) fail "enospc: reason '$r' does not name the cause" ;; esac
  # The bare errno spelling is the same environment failure.
  printf 'write error: ENOSPC\n' > "$log"
  gate_env_failure_in_log lint "$log" > /dev/null \
    || fail "enospc: a bare ENOSPC marker was not detected"
}

# 2. A normal red test log keeps today's FAIL verdict, byte for byte. No marker, no no-verdict.
test_gate_env_failure_ignores_a_red_test_log() {
  local log="$T/red.log"
  {
    echo "FAIL  src/design/tokens.test.ts > focus ring uses the outline token"
    echo "AssertionError: expected 'outline-none' to contain 'outline-kin-focus-ring'"
    echo "--- FAIL: TestTaskList (0.02s)"
    echo "Test Files  1 failed (1)"
  } > "$log"
  if gate_env_failure_in_log test "$log" > "$T/red.out"; then
    fail "red: an ordinary failing-test log was classified as an environment failure"
  fi
  [ -s "$T/red.out" ] && fail "red: the classifier printed a reason for a normal red log"
  # A FAIL line that only QUOTES the marker (this suite's own fail() text, or a test that dumps a
  # gate log) is test-runner output, not the machine: it must stay a real red.
  {
    echo "FAIL gate-nv: a step log with 'No space left on device' was classified as a real failure"
    echo "FAIL step-red: exit 1, want 1 (GATE_RESULT=FAIL: check ... No space left on device ...)"
    echo "AssertionError: expected 'no space left on device' to be absent"
    echo "✗ ENOSPC was detected in a log that only quoted it"
    echo "× --- FAIL: TestX (ENOSPC)"
  } > "$T/red-quoted.log"
  if gate_env_failure_in_log check "$T/red-quoted.log" > "$T/red-quoted.out"; then
    fail "red-quoted: a log quoting the marker in test output was classified as an environment failure"
  fi
  [ -s "$T/red-quoted.out" ] && fail "red-quoted: the classifier printed a reason for a quoted marker"
  return 0
}

# 3. A probe that writes, reads back and deletes: the only honest precondition on APFS.
test_gate_probe_write_fails_on_an_unwritable_target() {
  local ro="$T/ro" rw="$T/rw"
  mkdir -p "$ro" "$rw"
  chmod 500 "$ro"
  if gate_disk_probe "$ro"; then
    fail "probe: an unwritable target passed the write probe"
  fi
  case "$GATE_PROBE_REASON" in
    *"$ro"*) ;;
    *) fail "probe: reason '$GATE_PROBE_REASON' does not name the target" ;;
  esac
  gate_disk_probe "$rw" || fail "probe: a writable target failed ($GATE_PROBE_REASON)"
  [ -z "$(ls -A "$rw")" ] || fail "probe: left a file behind: $(ls -A "$rw")"
  chmod 700 "$ro"
  return 0
}

# 4. The end-to-end probe decision: one NO_VERDICT line, exit 3, and no PASS/FAIL line.
test_gate_prints_no_verdict_and_exits_three_when_the_probe_fails() {
  local wt="$T/wt-probe" ro="$T/ro-probe"
  mkdir -p "$wt" "$ro"
  chmod 500 "$ro"
  ( cd "$wt" && TMPDIR="$ro" bash "$GATE" "$wt" ) > "$T/out-probe" 2>&1
  local rc=$?
  chmod 700 "$ro"
  [ "$rc" -eq 3 ] || fail "probe-e2e: exit $rc, want 3 ($(tr '\n' ' ' < "$T/out-probe"))"
  [ "$(grep -c '^GATE_RESULT=NO_VERDICT: ' "$T/out-probe")" -eq 1 ] \
    || fail "probe-e2e: want exactly one 'GATE_RESULT=NO_VERDICT: ' line: $(tr '\n' ' ' < "$T/out-probe")"
  if grep -qE '^GATE_RESULT=(PASS|FAIL)' "$T/out-probe"; then
    fail "probe-e2e: printed a PASS/FAIL verdict on a run that could not judge"
  fi
  grep -q 'probe write failed' "$T/out-probe" \
    || fail "probe-e2e: the no-verdict reason does not say the probe failed"
  return 0
}

# 5. The one place a gate log is classified for a union batch: NO_VERDICT is its own arm,
# never FAIL (a batch would bisect and send back a member for the machine's full disk).
test_batch_gate_verdict_reads_no_verdict_not_fail() {
  local log="$T/nv-batch.log"
  printf '%s\n' 'GATE_RESULT=NO_VERDICT: disk: probe write failed in /tmp/x' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --batch-verdict-check "$log" 3
  [ "$RC" -eq 0 ] || fail "batch: seam exited $RC ($OUT)"
  case "$OUT" in
    NO_VERDICT:*) ;;
    *) fail "batch: classified '$OUT', want the NO_VERDICT arm" ;;
  esac
  case "$OUT" in FAIL:*) fail "batch: read a no-verdict log as '$OUT'" ;; esac
  # A real red log keeps today's classification byte for byte.
  printf '%s\n' 'GATE_RESULT=FAIL: check' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --batch-verdict-check "$log" 1
  [ "$RC" -eq 0 ] || fail "batch: red seam exited $RC ($OUT)"
  [ "$OUT" = "FAIL:check" ] || fail "batch: red log classified '$OUT', want FAIL:check"
  return 0
}

# 6. The merge lane retries a no-verdict cycle: no sendback, no attempt burned, exit 0.
test_merge_no_verdict_path_writes_no_sendback() {
  # merge.sh's $STATE is $RSI_CTRL/rsi/state, so the assertions must observe THAT dir: a state
  # tree the seam never reads would keep them green even if the skip wrote a sendback.
  local st="$T/ctrl/rsi/state" log="$T/nv-merge.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  echo 1 > "$st/merge/t.attempts"
  printf '%s\n' \
    'GATE_RESULT=NO_VERDICT: disk: no space left on device during check' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --no-verdict-check 42 t "$log"
  [ "$RC" -eq 0 ] || fail "merge-nv: exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"no attempt burned"*) ;;
    *) fail "merge-nv: '$OUT' does not say the cycle is a retry, not a sendback" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-nv: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/t.attempts")" = 1 ] \
    || fail "merge-nv: attempts moved to $(cat "$st/merge/t.attempts")"
  # A real red log is still a verdict: the guard must not swallow FAIL.
  printf '%s\n' 'GATE_RESULT=FAIL: check' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --no-verdict-check 42 t "$log"
  [ "$RC" -eq 1 ] || fail "merge-nv: a FAIL log exited $RC, want 1 (it must reach the judge path)"
  return 0
}

# 7. A step that fails mid-run on ENOSPC prints no-verdict instead of FAIL:<steps>. The whole
# gate.sh runs, but only against a temp repo whose check.sh is a stub, so nothing recurses.
test_gate_step_enospc_prints_no_verdict() {
  local repo="$T/repo-step" out="$T/out-step" rc
  rm -rf "$repo"; mkdir -p "$repo/scripts"
  cat > "$repo/scripts/check.sh" <<'SH'
#!/bin/bash
# The exact shape of the 2026-11-22 sendback: the copy never happened, then a test assertion
# that reads as the PR's fault.
echo "$0: line 3: /tmp/tmp.rvevPv0Mef/err: No space left on device" >&2
echo "FAIL shell-test" >&2
echo "FAIL bootstrap-failure-reported: stderr does not name merge: " >&2
exit 1
SH
  chmod +x "$repo/scripts/check.sh"
  echo base > "$repo/README.md"
  $GIT init -q -b main "$repo" || fail "step-e2e: git init"
  $GIT -C "$repo" add -A || fail "step-e2e: git add"
  $GIT -C "$repo" commit -qm base || fail "step-e2e: git commit"
  $GIT -C "$repo" update-ref refs/remotes/origin/main HEAD || fail "step-e2e: origin/main"
  ( cd "$repo" && RSI_CTRL="$T/ctrl" bash "$GATE" "$repo" ) > "$out" 2>&1
  rc=$?
  [ "$rc" -eq 3 ] || fail "step-e2e: exit $rc, want 3 ($(tr '\n' ' ' < "$out"))"
  [ "$(grep -c '^GATE_RESULT=NO_VERDICT: ' "$out")" -eq 1 ] \
    || fail "step-e2e: want exactly one 'GATE_RESULT=NO_VERDICT: ' line: $(tr '\n' ' ' < "$out")"
  grep -q '^GATE_RESULT=NO_VERDICT: .*check' "$out" \
    || fail "step-e2e: the no-verdict reason does not name the step"
  if grep -qE '^GATE_RESULT=(PASS|FAIL)' "$out"; then
    fail "step-e2e: printed a PASS/FAIL verdict on a step the machine could not run"
  fi
  return 0
}

# 8. The other half of the contract: a red test log with no marker still fails the gate, so the
# no-verdict path can never become a blanket amnesty.
test_gate_step_red_test_still_fails() {
  local repo="$T/repo-red" out="$T/out-red" rc
  rm -rf "$repo"; mkdir -p "$repo/scripts"
  cat > "$repo/scripts/check.sh" <<'SH'
#!/bin/bash
echo "FAIL  src/design/tokens.test.ts > focus ring uses the outline token" >&2
echo "AssertionError: expected 'outline-none' to contain 'outline-kin-focus-ring'" >&2
exit 1
SH
  chmod +x "$repo/scripts/check.sh"
  echo base > "$repo/README.md"
  $GIT init -q -b main "$repo" || fail "step-red: git init"
  $GIT -C "$repo" add -A || fail "step-red: git add"
  $GIT -C "$repo" commit -qm base || fail "step-red: git commit"
  $GIT -C "$repo" update-ref refs/remotes/origin/main HEAD || fail "step-red: origin/main"
  ( cd "$repo" && RSI_CTRL="$T/ctrl" bash "$GATE" "$repo" ) > "$out" 2>&1
  rc=$?
  [ "$rc" -eq 1 ] || fail "step-red: exit $rc, want 1 ($(tr '\n' ' ' < "$out"))"
  grep -qE '^GATE_RESULT=FAIL: check( |$)' "$out" \
    || fail "step-red: want GATE_RESULT=FAIL: check, got: $(grep '^GATE_RESULT' "$out" | tr '\n' ' ')"
  if grep -q '^GATE_RESULT=NO_VERDICT' "$out"; then
    fail "step-red: an ordinary red test was excused as no-verdict"
  fi
  return 0
}

# 9. A bisect run that cannot judge (exit 3) attributes nothing. At a singleton the old read
# printed CULPRIT and batch_run sent that member back for the machine's own failure.
test_bisect_no_verdict_is_not_a_culprit() {  local repo="$T/repo-bisect" ctrl="$T/ctrl-bisect" base h1 h2 out
  rm -rf "$repo" "$ctrl"; mkdir -p "$repo/scripts" "$ctrl/rsi/runtime"
  # gate.sh is invoked from the runtime under merge.sh's RSI_CTRL; stage only the files a --only
  # check run sources, so this stays hermetic without copying runtime/runs.
  cp "$RUNTIME/common.sh" "$RUNTIME/node-stamp.sh" "$RUNTIME/gate-env.sh" "$RUNTIME/gate.sh" \
    "$ctrl/rsi/runtime/" || fail "bisect-nv: cannot stage the runtime"
  cat > "$repo/scripts/check.sh" <<'SH'
#!/bin/bash
# The machine's own failure text on a line that is not test-runner output: gate.sh reports
# GATE_RESULT=NO_VERDICT and exits 3.
echo "cp: /tmp/bisect: No space left on device" >&2
exit 1
SH
  chmod +x "$repo/scripts/check.sh"
  echo base > "$repo/README.md"
  $GIT init -q -b main "$repo" || fail "bisect-nv: git init"
  $GIT -C "$repo" add -A || fail "bisect-nv: git add"
  $GIT -C "$repo" commit -qm base || fail "bisect-nv: git commit"
  base="$($GIT -C "$repo" rev-parse HEAD)"
  $GIT -C "$repo" update-ref refs/remotes/origin/main HEAD
  $GIT -C "$repo" checkout -q -b rsi/nv1 main
  echo one > "$repo/one.txt"; $GIT -C "$repo" add -A; $GIT -C "$repo" commit -qm one
  h1="$($GIT -C "$repo" rev-parse HEAD)"
  $GIT -C "$repo" checkout -q -b rsi/nv2 main
  echo two > "$repo/two.txt"; $GIT -C "$repo" add -A; $GIT -C "$repo" commit -qm two
  h2="$($GIT -C "$repo" rev-parse HEAD)"
  $GIT -C "$repo" checkout -q main
  # Singleton: before the fix this printed CULPRIT <h1>, which batch_run sends back.
  out="$(RSI_CTRL="$ctrl" bash "$MERGE" --batch-bisect-check "$repo" "$base" check "$h1" 2>&1)"
  printf '%s\n' "$out" | grep -q '^NO_VERDICT' \
    || fail "bisect-nv: a run that could not judge did not print NO_VERDICT ($out)"
  printf '%s\n' "$out" | grep -q '^CULPRIT' \
    && fail "bisect-nv: blamed a member for the machine's own failure ($out)"
  # Two heads: the no-verdict union stops the branch instead of recursing into two more runs.
  out="$(RSI_CTRL="$ctrl" bash "$MERGE" --batch-bisect-check "$repo" "$base" check "$h1" "$h2" 2>&1)"
  [ "$(printf '%s\n' "$out" | grep -c '^NO_VERDICT')" -eq 1 ] \
    || fail "bisect-nv: want exactly one NO_VERDICT for a two-head bisect ($out)"
  printf '%s\n' "$out" | grep -q '^CULPRIT' \
    && fail "bisect-nv: a two-head no-verdict bisect blamed a member ($out)"
  return 0
}

# 10. A step harness killed by a signal never judged the branch. #640 was SIGTERM'd at 15m20s
# (two start() jobs still running, no failing test anywhere in the log) and the gate called it
# `FAIL: check`; the branch paid a rework round that found nothing to fix. Signal death of the
# harness is no verdict; a red test exits 1 through the harness, so this arm cannot excuse one.
test_gate_step_sigterm_is_no_verdict() {
  local repo="$T/repo-sig" out="$T/out-sig" rc
  rm -rf "$repo"; mkdir -p "$repo/scripts"
  cat > "$repo/scripts/check.sh" <<'SH'
#!/bin/bash
# The exact shape of state/sendback/done/claim-seam-retry-213549.md: two jobs reported ok, then
# the harness itself is killed with no summary and no failing test.
echo "ok   gofmt"
echo "ok   vet"
kill -TERM $$
sleep 5
SH
  chmod +x "$repo/scripts/check.sh"
  echo base > "$repo/README.md"
  $GIT init -q -b main "$repo" || fail "step-sig: git init"
  $GIT -C "$repo" add -A || fail "step-sig: git add"
  $GIT -C "$repo" commit -qm base || fail "step-sig: git commit"
  $GIT -C "$repo" update-ref refs/remotes/origin/main HEAD || fail "step-sig: origin/main"
  ( cd "$repo" && RSI_CTRL="$T/ctrl" bash "$GATE" "$repo" ) > "$out" 2>&1
  rc=$?
  [ "$rc" -eq 3 ] || fail "step-sig: exit $rc, want 3 ($(tr '\n' ' ' < "$out"))"
  [ "$(grep -c '^GATE_RESULT=NO_VERDICT: ' "$out")" -eq 1 ] \
    || fail "step-sig: want exactly one 'GATE_RESULT=NO_VERDICT: ' line: $(tr '\n' ' ' < "$out")"
  grep -q '^GATE_RESULT=NO_VERDICT: .*check' "$out" \
    || fail "step-sig: the no-verdict reason does not name the step"
  grep -q 'killed by signal 15' "$out" \
    || fail "step-sig: the no-verdict reason does not name the signal"
  if grep -qE '^GATE_RESULT=(PASS|FAIL)' "$out"; then
    fail "step-sig: printed a PASS/FAIL verdict on a step that never judged"
  fi
  return 0
}

# 11. check.sh names what a kill interrupted, and does not name a job that already answered.
# The report is the evidence a later reader needs to tell "the machine was killed" from "a test
# failed": it used to be two bare PIDs. RSI_CHECK_JOB_STUB keeps the run inert and hermetic.
test_check_sh_names_the_job_a_signal_interrupts() {
  local check="$RUNTIME/../../scripts/check.sh" out="$T/out-int" rc pid i st
  [ -x "$check" ] || fail "interrupt: no scripts/check.sh at $check"
  # gofmt exits at once (so it is a zombie or already reaped, never "still running"); every
  # other job sleeps past the signal.
  RSI_CHECK_JOB_STUB='if [ "$0" = gofmt ]; then exit 0; fi; sleep 30' \
    bash "$check" > "$out" 2>&1 &
  pid=$!
  # Synchronise on the run, not on a guessed duration. gofmt is the first job check.sh waits
  # for, so its `ok` line means gofmt was reaped (never reported as still running) and
  # check.sh is now blocked on probe's 30s sleep. A fixed sleep raced the gate's parallel
  # load: TERM too early named gofmt, too late was not a failure this test could see.
  for ((i = 0; i < 100; i++)); do
    grep -qxF 'ok   gofmt' "$out" 2>/dev/null && break
    sleep 0.1
  done
  if ! grep -qxF 'ok   gofmt' "$out" 2>/dev/null; then
    rsi_kill_tree "$pid"
    fail "interrupt: gofmt did not report ok within 10s ($(tail -3 "$out" | tr '\n' ' '))"
  fi
  kill -TERM "$pid" 2>/dev/null
  # Bound the wait the same way. The handler prints its report, TERMs the recorded jobs and
  # exits, so a run that outlives the deadline is wedged; kill it and fail with the log.
  # `ps` is the liveness read (a zombie has exited too, just not yet reaped), the same
  # distinction check.sh's own interrupt report uses.
  for ((i = 0; i < 100; i++)); do
    st="$(ps -o state= -p "$pid" 2>/dev/null | tr -d ' ')"
    if [ -z "$st" ] || [ "${st#Z}" != "$st" ]; then break; fi
    sleep 0.1
  done
  if [ -n "$st" ] && [ "${st#Z}" = "$st" ]; then
    rsi_kill_tree "$pid"
    fail "interrupt: check.sh did not exit within 10s of SIGTERM ($(tail -3 "$out" | tr '\n' ' '))"
  fi
  wait "$pid"; rc=$?
  for i in $(pgrep -P "$pid" 2>/dev/null || true); do rsi_kill_tree "$i"; done
  [ "$rc" -eq 143 ] || fail "interrupt: exit $rc, want 143 ($(tail -3 "$out" | tr '\n' ' '))"
  grep -q 'interrupted by SIGTERM; jobs still running:' "$out" \
    || fail "interrupt: no report naming the interrupted jobs ($(tail -3 "$out" | tr '\n' ' '))"
  grep -q 'jobs still running: .*\bprobe\b' "$out" \
    || fail "interrupt: the report does not name the job that was running ($(tail -3 "$out" | tr '\n' ' '))"
  if grep -q 'jobs still running: .*\bgofmt\b' "$out"; then
    fail "interrupt: named a job that had already finished ($(tail -3 "$out" | tr '\n' ' '))"
  fi
  grep -q 'jobs still running: none' "$out" \
    && fail "interrupt: reported no in-flight job while jobs were running"
  return 0
}

# 12. A gate killed before it printed any verdict is the machine, not the branch. 2026-12-04:
# the gate's process tree got `Killed: 9` under host swap pressure, its log was empty, and the
# verifier recorded `gate FAIL: ` with an empty reason — a sendback a worker had nothing to fix,
# one of its three rework rounds gone. AGENTS.md §13: no verdict, never a fabricated one.
test_merge_empty_gate_log_after_a_sigkill_is_no_verdict() {
  local st="$T/ctrl/rsi/state" log="$T/nv-sigkill.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  echo 1 > "$st/merge/t.attempts"
  : > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=sigkill0000 bash "$MERGE" --no-verdict-check 42 t "$log" 137
  [ "$RC" -eq 0 ] || fail "merge-sigkill: exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"no attempt burned"*) ;;
    *) fail "merge-sigkill: '$OUT' does not say the cycle is a retry, not a sendback" ;;
  esac
  case "$OUT" in
    *"signal 9"*) ;;
    *) fail "merge-sigkill: the reason does not name the signal ($OUT)" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-sigkill: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/t.attempts")" = 1 ] \
    || fail "merge-sigkill: attempts moved to $(cat "$st/merge/t.attempts")"
  return 0
}

# 13. A dead gate does not always die at a signal boundary the exit status can name: the log can
# hold step output and still never carry a GATE_RESULT line. It judged nothing either way.
test_merge_log_without_a_verdict_line_is_no_verdict() {
  local st="$T/ctrl/rsi/state" log="$T/nv-noline.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  echo 1 > "$st/merge/t.attempts"
  printf '%s\n' 'ok   gofmt' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=noline0000 bash "$MERGE" --no-verdict-check 42 t "$log" 1
  [ "$RC" -eq 0 ] || fail "merge-noline: exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"no attempt burned"*) ;;
    *) fail "merge-noline: '$OUT' does not say the cycle is a retry, not a sendback" ;;
  esac
  case "$OUT" in
    *"logged no verdict line"*) ;;
    *) fail "merge-noline: the reason does not say the log had no verdict line ($OUT)" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-noline: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/t.attempts")" = 1 ] \
    || fail "merge-noline: attempts moved to $(cat "$st/merge/t.attempts")"
  return 0
}

# 13b. The log can exist but be unreadable (mode 000 after a crash). It still judged nothing, so
# the classifier keys on existence, not readability: the cycle retries with no attempt burned
# instead of reaching the judge as `gate FAIL: ` with an empty reason.
test_merge_unreadable_gate_log_is_no_verdict() {
  local st="$T/ctrl/rsi/state" log="$T/nv-unreadable.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  echo 1 > "$st/merge/t5.attempts"
  : > "$log"; chmod 000 "$log"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=unread0000 bash "$MERGE" --no-verdict-check 45 t5 "$log" 137
  [ "$RC" -eq 0 ] || fail "merge-unreadable: exit $RC, want 0 ($OUT)"
  case "$OUT" in
    *"no attempt burned"*) ;;
    *) fail "merge-unreadable: '$OUT' does not say the cycle is a retry, not a sendback" ;;
  esac
  case "$OUT" in
    *"signal 9"*) ;;
    *) fail "merge-unreadable: the reason does not name the signal ($OUT)" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-unreadable: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/t5.attempts")" = 1 ] \
    || fail "merge-unreadable: attempts moved to $(cat "$st/merge/t5.attempts")"
  [ -f "$st/merge/t5.gate-unjudged.unread0000" ] \
    || fail "merge-unreadable: no per-head retry marker at merge/t5.gate-unjudged.unread0000"
  return 0
}

# 14. A permanently broken gate must not retry silently forever: the second unjudged cycle on
# the same head leaves exactly ONE needs-ceo line naming PR, slug, SHA and reason; later cycles
# still skip with no sendback and no attempt burned. Reverse: delete the marker.
test_merge_unjudged_retry_is_bounded_and_escalates() {
  local st="$T/ctrl/rsi/state" log="$T/nv-bound.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  echo 1 > "$st/merge/t3.attempts"
  : > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=deadbeefcafe bash "$MERGE" --no-verdict-check 43 t3 "$log" 137
  [ "$RC" -eq 0 ] || fail "merge-bound: first skip exited $RC, want 0 ($OUT)"
  [ ! -s "$st/needs-ceo.md" ] \
    || fail "merge-bound: the first unjudged cycle already escalated: $(cat "$st/needs-ceo.md")"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=deadbeefcafe bash "$MERGE" --no-verdict-check 43 t3 "$log" 137
  [ "$RC" -eq 0 ] || fail "merge-bound: second skip exited $RC, want 0 ($OUT)"
  [ -f "$st/needs-ceo.md" ] || fail "merge-bound: the second unjudged cycle did not escalate"
  [ "$(wc -l < "$st/needs-ceo.md" | tr -d ' ')" -eq 1 ] \
    || fail "merge-bound: want exactly one needs-ceo line, got $(wc -l < "$st/needs-ceo.md")"
  grep -q 'PR #43' "$st/needs-ceo.md" || fail "merge-bound: the line does not name the PR"
  grep -q 't3' "$st/needs-ceo.md" || fail "merge-bound: the line does not name the slug"
  grep -q 'deadbeef' "$st/needs-ceo.md" || fail "merge-bound: the line does not name the SHA"
  # A third cycle keeps skipping and must not append a second line.
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=deadbeefcafe bash "$MERGE" --no-verdict-check 43 t3 "$log" 137
  [ "$RC" -eq 0 ] || fail "merge-bound: third skip exited $RC, want 0 ($OUT)"
  [ "$(wc -l < "$st/needs-ceo.md" | tr -d ' ')" -eq 1 ] \
    || fail "merge-bound: a later cycle wrote another needs-ceo line"
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-bound: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/t3.attempts")" = 1 ] \
    || fail "merge-bound: attempts moved to $(cat "$st/merge/t3.attempts")"
  return 0
}

# 15. The other half of the contract: the new arms must never swallow a real red. A log whose
# first GATE_RESULT is FAIL: check stays a verdict and reaches the judge/sendback path.
test_merge_red_verdict_still_reaches_the_judge() {
  local st="$T/ctrl/rsi/state" log="$T/nv-red.log"
  rm -rf "$st"; mkdir -p "$st/merge" "$st/sendback"
  printf '%s\n' 'GATE_RESULT=FAIL: check' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" RSI_TEST_SHA=red00000000 bash "$MERGE" --no-verdict-check 44 t4 "$log" 1
  [ "$RC" -eq 1 ] || fail "merge-red: a FAIL log exited $RC, want 1 (it must reach the judge path)"
  case "$OUT" in
    *JUDGE*) ;;
    *) fail "merge-red: '$OUT' never reached the judge path" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "merge-red: the no-verdict seam wrote a sendback for a red log"
  return 0
}

# 16. The batch's one classifier: a union gate log with no verdict line is its own NO_VERDICT
# arm, never OTHER (no per-PR judge has anything to read) and never FAIL (a batch would bisect
# and bill a member for the machine).
test_batch_unjudged_gate_log_is_no_verdict() {
  local log="$T/nv-batch-empty.log"
  : > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --batch-verdict-check "$log" 137
  [ "$RC" -eq 0 ] || fail "batch-unjudged: seam exited $RC ($OUT)"
  case "$OUT" in
    NO_VERDICT:*) ;;
    *) fail "batch-unjudged: classified '$OUT', want the NO_VERDICT arm" ;;
  esac
  case "$OUT" in
    *"signal 9"*) ;;
    *) fail "batch-unjudged: the reason does not name the signal ($OUT)" ;;
  esac
  # A real red log keeps today's classification byte for byte.
  printf '%s\n' 'GATE_RESULT=FAIL: check' > "$log"
  run_cmd env RSI_CTRL="$T/ctrl" bash "$MERGE" --batch-verdict-check "$log" 1
  [ "$RC" -eq 0 ] || fail "batch-unjudged: red seam exited $RC ($OUT)"
  [ "$OUT" = "FAIL:check" ] || fail "batch-unjudged: red log classified '$OUT', want FAIL:check"
  return 0
}

# 17. The verifier arm itself, not the seam. 2026-12-04: the gate's process tree was SIGKILLed
# (exit 137, empty log) on a PR whose failing tests were outside its footprint, so the
# outside-footprint rule paid for a second full gate on a log that had judged nothing. The real
# `--one` verifier must take the unjudged skip on the FIRST unjudged log: one gate run, no
# sendback, no attempt burned, the signal named, and the per-head retry marker written so a
# permanently broken gate still escalates.
test_merge_one_verifier_skips_an_unjudged_gate() {
  local base="$T/one" home="$T/one/home" wtroot="$T/one/home/.kin/worktrees" ctrl="$T/one/ctrl"
  local wt rt st gh runs sha dh n out rc
  rm -rf "$base"; mkdir -p "$wtroot"
  $GIT init -q --bare "$base/origin.git" || fail "one-unjudged: bare init"
  $GIT -C "$base/origin.git" symbolic-ref HEAD refs/heads/main || fail "one-unjudged: bare HEAD"
  $GIT init -q -b main "$base/seed" || fail "one-unjudged: seed init"
  ( cd "$base/seed" && $GIT config user.email t@t && $GIT config user.name t \
    && $GIT config commit.gpgsign false \
    && echo base > f && $GIT add f && $GIT commit -qm init \
    && $GIT checkout -qb rsi/unjudged \
    && echo lane > g && $GIT add g && $GIT commit -qm lane \
    && $GIT push -q "$base/origin.git" main rsi/unjudged ) || fail "one-unjudged: seed push"
  $GIT clone -q "$base/origin.git" "$ctrl" || fail "one-unjudged: clone"
  ( cd "$ctrl" && $GIT config user.email t@t && $GIT config user.name t \
    && $GIT config commit.gpgsign false \
    && $GIT branch rsi/unjudged origin/rsi/unjudged \
    && $GIT worktree add "$wtroot/rsi-unjudged" rsi/unjudged >/dev/null ) \
    || fail "one-unjudged: worktree add"
  wt="$wtroot/rsi-unjudged"; rt="$ctrl/rsi/runtime"; st="$ctrl/rsi/state"
  mkdir -p "$rt/runs" "$st/merge" "$st/sendback" "$st/merge/unjudged.lock"
  # Paid dependencies stubbed: only the gate and the outside-footprint rule are under test.
  noop='#!/bin/sh
exit 0'
  for f in prep-worktree.sh screenshots-obligation.sh run.sh; do
    printf '%s\n' "$noop" > "$rt/$f"; chmod +x "$rt/$f"
  done
  # A log with no verdict line would qualify as "outside footprint" under the old rule; the guard
  # must keep the verifier from buying a second gate with a log that judged nothing.
  # outside_tests_only() runs this file with python3, so it must be Python, not /bin/sh: a shell
  # stub exits 1 and the outside-footprint rule would never fire, leaving the guard at 3178
  # unexercised.
  printf 'import sys\nsys.exit(0)\n' > "$rt/outside-tests.py"
  printf '#!/bin/sh\necho 1\n' > "$rt/diff-size.sh"; chmod +x "$rt/diff-size.sh"
  : > "$rt/review-tier.py"; : > "$rt/slices.py"; : > "$rt/item_marker.py"; : > "$rt/lanes.py"
  runs="$T/one/gate-runs"
  cat > "$rt/gate.sh" <<SH
#!/bin/bash
printf 'ran\n' >> "$runs"
exit 137
SH
  chmod +x "$rt/gate.sh"
  gh="$T/one/gh"
  cat > "$gh" <<'SH'
#!/bin/bash
case "$*" in
  *"--json body"*) echo "one unjudged case body" ;;
  *"pr checks"*) echo "no checks reported" ;;
esac
exit 0
SH
  chmod +x "$gh"
  sha="$($GIT -C "$wt" rev-parse HEAD)" || fail "one-unjudged: HEAD"
  dh="$($GIT -C "$wt" diff origin/main...HEAD -- . ':!web/dist/index.html' ':!*package-lock.json' | shasum | cut -c1-16)"
  echo 1 > "$st/merge/unjudged.attempts"
  printf '%s PASS %s reviewer-alt\n' "$dh" "$sha" > "$st/merge/unjudged.reviewed"
  : > "$st/merge/unjudged.force-alt"   # pin the cached review's role against the tier script
  out="$(HOME="$home" RSI_CTRL="$ctrl" RSI_GH="$gh" RSI_HEAD_POLL_SECS=1 \
    bash "$MERGE" --one 51 unjudged "unjudged case" 2>"$T/one/err")"
  rc=$?
  [ "$rc" -eq 0 ] || fail "one-unjudged: verifier exited $rc ($out; $(cat "$T/one/err"))"
  n=0; [ -f "$runs" ] && n="$(wc -l < "$runs" | tr -d ' ')"
  [ "$n" -eq 1 ] \
    || fail "one-unjudged: gate ran $n times, want 1 (an unjudged log bought an outside-footprint re-gate)"
  case "$out" in
    *"gate could not judge ("*"signal 9"*) ;;
    *) fail "one-unjudged: no unjudged skip naming signal 9 in: $out" ;;
  esac
  [ -z "$(ls -A "$st/sendback")" ] \
    || fail "one-unjudged: wrote a sendback: $(ls -A "$st/sendback")"
  [ "$(cat "$st/merge/unjudged.attempts")" = 1 ] \
    || fail "one-unjudged: attempts moved to $(cat "$st/merge/unjudged.attempts")"
  [ -f "$st/merge/unjudged.gate-unjudged.$sha" ] \
    || fail "one-unjudged: no per-head retry marker at merge/unjudged.gate-unjudged.$sha"
  return 0
}

run() {
  if [ -n "$ONLY" ] && [ "$1" != "$ONLY" ]; then return 0; fi
  CASE="$1"
  "$1" || exit 1
  echo "PASS $1"
}

run test_gate_env_failure_detects_enospc_in_a_step_log
run test_gate_env_failure_ignores_a_red_test_log
run test_gate_probe_write_fails_on_an_unwritable_target
run test_gate_prints_no_verdict_and_exits_three_when_the_probe_fails
run test_batch_gate_verdict_reads_no_verdict_not_fail
run test_merge_no_verdict_path_writes_no_sendback
run test_gate_step_enospc_prints_no_verdict
run test_gate_step_red_test_still_fails
run test_gate_step_sigterm_is_no_verdict
run test_check_sh_names_the_job_a_signal_interrupts
run test_bisect_no_verdict_is_not_a_culprit
run test_merge_empty_gate_log_after_a_sigkill_is_no_verdict
run test_merge_log_without_a_verdict_line_is_no_verdict
run test_merge_unreadable_gate_log_is_no_verdict
run test_merge_unjudged_retry_is_bounded_and_escalates
run test_merge_red_verdict_still_reaches_the_judge
run test_batch_unjudged_gate_log_is_no_verdict
run test_merge_one_verifier_skips_an_unjudged_gate
echo ALL-PASS

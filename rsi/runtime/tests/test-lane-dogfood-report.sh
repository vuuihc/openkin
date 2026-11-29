#!/bin/bash
# Report-only dogfood deliveries drive the real lane with isolated git/state/HOME.
# No network, gh, or model calls. RSI_TEST_ONLY selects one named case.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$RUNTIME/../.." && pwd)"
LANE="$RUNTIME/lane.sh"
T="$(mktemp -d)"
cleanup() {
  # The red timeout case must clean up the worker it deliberately strands.
  if [ -f "$T/hanging-worker" ]; then
    read -r worker_pid worker_group < "$T/hanging-worker"
    kill -KILL -- "-$worker_group" 2>/dev/null || :
  fi
  rm -rf "$T"
}
trap cleanup EXIT
ONLY="${RSI_TEST_ONLY:-}"
ok() { echo "PASS $*"; }
bad() { echo "FAIL $*" >&2; exit 1; }
run_case() { [ -z "$ONLY" ] || [ "$1" = "$ONLY" ]; }

REAL_GIT="$(command -v git)" || bad "git is required for this suite"
export GIT_AUTHOR_NAME="dogfood report test" GIT_AUTHOR_EMAIL=owner@example.com
export GIT_COMMITTER_NAME="dogfood report test" GIT_COMMITTER_EMAIL=owner@example.com
mkdir -p "$T/runs" "$T/bin"
printf 'brief\n' > "$T/brief.md"
# lane.sh asks lanes.py host-ok before the guard; pin the probes as the sibling lane suites do.
cat > "$T/bin/sysctl" <<'SH'
#!/bin/sh
case " $* " in
  *" kern.memorystatus_vm_pressure_level "*) echo 1 ;;
  *" vm.swapusage "*) echo "vm.swapusage: total = 0.00M  used = 0.00M  free = 999999.00M  (encrypted)" ;;
esac
exit 0
SH
cat > "$T/bin/vm_stat" <<'SH'
#!/bin/sh
p=$(( 999999 * 64 )); q=$(( p / 4 ))
cat <<EOF
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               ${q}.
Pages inactive:                           ${q}.
Pages speculative:                        ${q}.
Pages purgeable:                          ${q}.
EOF
SH
chmod +x "$T/bin/sysctl" "$T/bin/vm_stat"

# new_ctrl <name> — a control checkout with a bare origin, a pushed main, and the runtime stubs
# that keep every step after worktree setup hermetic. Prints its path.
new_ctrl() {
  local ctrl="$T/$1" bare="$T/$1.git"
  rm -rf "$ctrl" "$bare"
  git init -q --bare "$bare" || bad "new_ctrl $1: bare init failed"
  git init -q -b main "$ctrl" || bad "new_ctrl $1: git init failed"
  git -C "$ctrl" config user.name tester
  git -C "$ctrl" config user.email owner@example.com
  git -C "$ctrl" config commit.gpgsign false
  mkdir -p "$ctrl/rsi/runtime" "$ctrl/rsi/state/lanes"
  printf 'base\n' > "$ctrl/README.md"
  git -C "$ctrl" add -A && git -C "$ctrl" commit -q -m base || bad "new_ctrl $1: commit failed"
  git -C "$ctrl" remote add origin "$bare" || bad "new_ctrl $1: remote add failed"
  git -C "$ctrl" push -q -u origin main || bad "new_ctrl $1: push main failed"
  git -C "$ctrl" update-ref refs/remotes/origin/main HEAD
  cp "$RUNTIME/lanes.py" "$RUNTIME/lane-pr.sh" "$RUNTIME/lane-push.sh" "$ctrl/rsi/runtime/" \
    || bad "new_ctrl $1: cannot copy runtime helpers"
  printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$ctrl/rsi/runtime/volc-budget.py"
  printf '#!/bin/bash\nexit 0\n' > "$ctrl/rsi/runtime/prep-worktree.sh"
  printf '#!/bin/bash\nexit 0\n' > "$ctrl/rsi/runtime/commit-leftovers.sh"
  printf '#!/bin/bash\nexit 0\n' > "$ctrl/rsi/runtime/format-changed.sh"
  printf '#!/bin/bash\nexit 0\n' > "$ctrl/rsi/runtime/merge.sh"
  printf '#!/bin/bash\nexit 0\n' > "$ctrl/rsi/runtime/run.sh"
  cat > "$ctrl/rsi/runtime/dispatch.sh" <<'SH'
#!/bin/bash
: > "${SENTINEL:?SENTINEL unset}"
if [ "${HANG_WORKER:-0}" = 1 ]; then
  exec python3 - "$HANG_WORKER_FILE" <<'PY_HANG'
import os, pathlib, sys, time
pathlib.Path(sys.argv[1]).write_text(f"{os.getpid()} {os.getpgrp()}\n")
time.sleep(60)
PY_HANG
fi
if [ "${REPORT_KIND:-none}" != none ]; then
  python3 - "$DOGFOOD_STATE" "$REPORT_KIND" "${REPORT_BYTES:-400}" <<'PY_REPORT' || exit 1
import pathlib, sys, time
state, kind, size = pathlib.Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
# BSD find compares whole seconds. Cross the boundary while dispatch is running.
start = int(time.time())
time.sleep(1 - time.time() % 1 + 0.01)
root = state / "dogfood"
root.mkdir(exist_ok=True)
path = root / "walk report.md"
if kind in ("nested", "symlink"):
    path = root / "nested" / "report.md"
    path.parent.mkdir(exist_ok=True)
elif kind == "outside":
    path = state / "report.md"
elif kind == "non_markdown":
    path = root / "report.txt"
path.write_bytes(b"x" * size)
assert int(path.stat().st_mtime) > start, "fixture did not cross worker-start second"
if kind == "symlink":
    (root / "link.md").symlink_to("nested/report.md")
PY_REPORT
fi
exit "${WORKER_RC:-0}"
SH
  echo "$ctrl"
}

# Unexpected publication is a failure, even if the lane ignores its return code.
cat > "$T/bin/git" <<'SH'
#!/bin/bash
for arg in "$@"; do
  if [ "$arg" = push ]; then
    echo push >> "$PUBLICATION_LOG"
    exit 79
  fi
done
exec "$REAL_GIT" "$@"
SH
cat > "$T/bin/gh" <<'SH'
#!/bin/bash
echo gh >> "$PUBLICATION_LOG"
exit 79
SH
chmod +x "$T/bin/git" "$T/bin/gh"
export REAL_GIT
# common.sh invokes osascript by absolute path; shadow it in the child shells.
cat > "$T/shell-env" <<'SH'
function /usr/bin/osascript { return 0; }
xcrun() { printf '{"devices":{}}\n'; }
SH

claim_lane() {
  python3 - "$1/rsi/state/lanes/1.json" "$2" "$3" "$T/brief.md" <<'PY_CLAIM'
import json, sys, time
path, slug, item, brief = sys.argv[1:]
with open(path, "w") as out:
    json.dump({"lane": 1, "slug": slug, "item": item, "brief": brief, "mode": "new",
               "paths": ["rsi/runtime/x.sh"], "status": "claimed", "claimed_at": time.time()}, out)
PY_CLAIM
}
lane_field() {
  python3 - "$CTRL/rsi/state/lanes/1.json" "$1" <<'PY_FIELD'
import json, sys
print(json.load(open(sys.argv[1])).get(sys.argv[2], "MISSING"))
PY_FIELD
}
run_lane() {
  local lane_home="$T/home-$C"
  mkdir -p "$lane_home/.local/bin" "$lane_home/.kin/worktrees"
  cp "$T/bin/sysctl" "$T/bin/vm_stat" "$lane_home/.local/bin/" || bad "$C: host stubs"
  export SENTINEL="$T/$C.dispatched" PUBLICATION_LOG="$T/$C.publication"
  export DOGFOOD_STATE="$CTRL/rsi/state"
  BASH_ENV="$T/shell-env" HOME="$lane_home" RSI_CTRL="$CTRL" GIT="$T/bin/git" RSI_GH="$T/bin/gh" \
    RSI_MAX_LANES=2 RSI_LOAD_MAX=9999 RSI_MEM_AVAIL_MIN_MB=0 RSI_SWAP_USED_MAX_MB=999999999 \
    RSI_LANE2_MEM_MIN_MB=0 RSI_LANE2_PRESSURE_MAX=99 RSI_LANE2_SWAP_FREE_MIN_MB=0 \
    RSI_RUNS="$T/runs" python3 - "$LANE" "$T/$C.out" "$T/$C.err" <<'PY_RUN'
import os, signal, subprocess, sys
with open(sys.argv[2], "w") as out, open(sys.argv[3], "w") as err:
    proc = subprocess.Popen(["bash", sys.argv[1], "run", "1"], stdout=out, stderr=err,
                            start_new_session=True)
    try:
        rc = proc.wait(timeout=float(os.environ.get("RSI_DOGFOOD_TEST_TIMEOUT", "30")))
    except subprocess.TimeoutExpired:
        try:
            # Dispatch creates its own group. Snapshot descendants before killing
            # their parent so they cannot escape this tree through reparenting.
            listing = subprocess.run(["ps", "-axo", "pid=,ppid=,pgid="],
                                     capture_output=True, text=True, timeout=3, check=True)
            rows = [tuple(map(int, row.split())) for row in listing.stdout.splitlines()]
            descendants = {proc.pid}
            while True:
                children = {pid for pid, ppid, _ in rows if ppid in descendants}
                if children <= descendants:
                    break
                descendants.update(children)
            groups = {group for pid, _, group in rows if pid in descendants}
            for group in groups - {proc.pid}:
                try:
                    os.killpg(group, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        finally:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=5)
        rc = 124
sys.exit(rc)
PY_RUN
  RC=$?
  [ -e "$SENTINEL" ] || bad "$C: dispatch not reached (rc=$RC; $(tail -3 "$T/$C.err"))"
  if [ "${EXPECT_TIMEOUT:-0}" = 1 ]; then
    [ "$RC" = 124 ] || bad "$C: timeout fixture exited $RC"
    return
  fi
  [ "$RC" != 124 ] || bad "$C: lane exceeded 30s"
  grep -Fq "worker rc=$WORKER_RC " "$T/$C.out" || bad "$C: worker fixture exited unexpectedly"
  [ ! -s "$PUBLICATION_LOG" ] || bad "$C: unexpected publication $(cat "$PUBLICATION_LOG")"
}

if run_case case_R-loop-dogfood-clean-pass_dogfood_report_only_finishes_done; then
  C=case_R-loop-dogfood-clean-pass_dogfood_report_only_finishes_done
  CTRL="$(new_ctrl "$C")"
  claim_lane "$CTRL" plain-slug R-dogfood-20260101-00
  echo 3 > "$CTRL/rsi/state/consec_fail"
  echo 2 > "$CTRL/rsi/state/consec_timeout"
  export REPORT_KIND=fresh REPORT_BYTES=400 WORKER_RC=0
  run_lane
  [ "$RC" = 0 ] || bad "$C: expected rc=0, got $RC; status=$(lane_field status); note=$(lane_field note); stderr=$(cat "$T/$C.err"); reports=$(ls -l "$CTRL/rsi/state/dogfood")"
  [ "$(lane_field status)" = done ] || bad "$C: status=$(lane_field status)"
  [ "$(lane_field note)" = 'dogfood report walk report.md; no product change' ] || bad "$C: note=$(lane_field note)"
  [ "$(cat "$CTRL/rsi/state/consec_fail")" = 0 ] || bad "$C: failure streak not reset"
  [ "$(cat "$CTRL/rsi/state/consec_timeout")" = 0 ] || bad "$C: timeout streak not reset"
  [ "$(wc -l < "$CTRL/rsi/state/scorecard.md" | tr -d ' ')" = 1 ] || bad "$C: expected one scorecard row"
  grep -Fq '| done | - | - | dogfood report walk report.md |' "$CTRL/rsi/state/scorecard.md" || bad "$C: scorecard missing done/report"
  [ ! -e "$CTRL/rsi/state/PAUSE" ] || bad "$C: success paused loop"
  ok "$C"
fi

assert_failed() {
  [ "$RC" = 1 ] || bad "$C: expected rc=1, got $RC"
  [ "$(lane_field status)" = failed ] || bad "$C: status=$(lane_field status)"
  [ "$(lane_field note)" = "worker produced no commits rc=$WORKER_RC after 0m" ] \
    || bad "$C: changed failure note: $(lane_field note)"
  if [ "$WORKER_RC" = 143 ]; then
    [ "$(cat "$CTRL/rsi/state/consec_timeout")" = 1 ] || bad "$C: timeout not counted"
    [ "$(cat "$CTRL/rsi/state/consec_fail")" = 0 ] || bad "$C: timeout charged as failure"
  else
    [ "$(cat "$CTRL/rsi/state/consec_fail")" = 1 ] || bad "$C: failure not counted"
    [ "$(cat "$CTRL/rsi/state/consec_timeout")" = 0 ] || bad "$C: failure charged as timeout"
  fi
  [ "$(wc -l < "$CTRL/rsi/state/scorecard.md" | tr -d ' ')" = 1 ] || bad "$C: expected one scorecard row"
  grep -Fq '| failed | slice smaller |' "$CTRL/rsi/state/scorecard.md" || bad "$C: missing failed scorecard"
}

for scenario in dogfood_without_report_still_fails non_dogfood_no_commits_still_fails \
  dogfood_report_from_a_previous_pass_does_not_count dogfood_199_byte_report_still_fails \
  dogfood_empty_report_still_fails dogfood_nested_report_still_fails \
  dogfood_outside_report_still_fails dogfood_non_markdown_report_still_fails \
  dogfood_symlink_report_still_fails dogfood_timeout_without_report_still_counts_timeout; do
  C="case_R-loop-dogfood-clean-pass_$scenario"
  run_case "$C" || continue
  CTRL="$(new_ctrl "$C")"
  ITEM=R-dogfood-20260101-00
  SLUG=plain-slug
  export REPORT_KIND=none REPORT_BYTES=400 WORKER_RC=0
  case "$scenario" in
    non_dogfood*) ITEM=R-some-product-row; SLUG=R-dogfood-misleading-slug; REPORT_KIND=fresh ;;
    dogfood_199*) REPORT_KIND=fresh; REPORT_BYTES=199 ;;
    dogfood_empty*) REPORT_KIND=fresh; REPORT_BYTES=0 ;;
    dogfood_timeout*) WORKER_RC=143 ;;
    dogfood_nested*) REPORT_KIND=nested ;;
    dogfood_outside*) REPORT_KIND=outside ;;
    dogfood_non_markdown*) REPORT_KIND=non_markdown ;;
    dogfood_symlink*) REPORT_KIND=symlink ;;
    dogfood_report_from*)
      mkdir -p "$CTRL/rsi/state/dogfood"
      python3 - "$CTRL/rsi/state/dogfood/old.md" <<'PY_REPORT'
import pathlib, sys
pathlib.Path(sys.argv[1]).write_bytes(b"x" * 400)
PY_REPORT
      touch -t 202001010000 "$CTRL/rsi/state/dogfood/old.md" ;;
  esac
  claim_lane "$CTRL" "$SLUG" "$ITEM"
  echo 0 > "$CTRL/rsi/state/consec_fail"
  echo 0 > "$CTRL/rsi/state/consec_timeout"
  run_lane
  assert_failed
  ok "$C"
done

for scenario in dogfood_200_byte_report_finishes_done dogfood_timeout_with_report_finishes_done; do
  C="case_R-loop-dogfood-clean-pass_$scenario"
  run_case "$C" || continue
  CTRL="$(new_ctrl "$C")"
  claim_lane "$CTRL" plain-slug R-dogfood-20260101-00
  export REPORT_KIND=fresh REPORT_BYTES=200 WORKER_RC=0
  [ "$scenario" != dogfood_timeout_with_report_finishes_done ] || WORKER_RC=143
  echo 3 > "$CTRL/rsi/state/consec_fail"
  echo 2 > "$CTRL/rsi/state/consec_timeout"
  run_lane
  [ "$RC" = 0 ] && [ "$(lane_field status)" = done ] || bad "$C: report rejected: $(lane_field note)"
  [ "$(cat "$CTRL/rsi/state/consec_fail")" = 0 ] || bad "$C: failure streak not reset"
  [ "$(cat "$CTRL/rsi/state/consec_timeout")" = 0 ] || bad "$C: timeout streak not reset"
  ok "$C"
done

# Execute the real shell job with other suites stubbed. Both invocation and
# propagation of this suite's failure are observable; removing the line goes red.
if run_case case_R-loop-dogfood-clean-pass_shell_job_runs_dogfood_suite; then
  C=case_R-loop-dogfood-clean-pass_shell_job_runs_dogfood_suite
  mkdir -p "$T/wiring/scripts"
  printf '#!/bin/bash\nexit 0\n' > "$T/wiring/scripts/install-hub.test.sh"
  chmod +x "$T/wiring/scripts/install-hub.test.sh"
  sed -n '/^job_shell_test()/,/^}/p' "$REPO/scripts/check.sh" > "$T/shell-job.sh"
  for result in 0 47; do
    marker="$T/wiring-$result"
    (
      cd "$T/wiring" || exit 2
      bash() {
        if [ "$1" = rsi/runtime/tests/test-lane-dogfood-report.sh ]; then
          echo invoked >> "$marker"
          return "$result"
        fi
        return 0
      }
      python3() { return 0; }
      source "$T/shell-job.sh"
      job_shell_test
    )
    rc=$?
    [ -f "$marker" ] || bad "$C: shell job did not execute dogfood suite"
    [ "$(wc -l < "$marker" | tr -d ' ')" = 1 ] || bad "$C: suite must run once"
    if [ "$result" = 0 ]; then
      [ "$rc" = 0 ] || bad "$C: green suite failed job"
    else
      [ "$rc" != 0 ] || bad "$C: red suite did not fail job"
    fi
  done
  ok "$C"
fi

# lane.sh puts dispatch into a separate process group. A bounded test run must
# reap that worker too, even when the lane never reaches its own EXIT cleanup.
if run_case case_R-loop-dogfood-clean-pass_harness_timeout_reaps_worker_group; then
  C=case_R-loop-dogfood-clean-pass_harness_timeout_reaps_worker_group
  CTRL="$(new_ctrl "$C")"
  claim_lane "$CTRL" plain-slug R-dogfood-20260101-00
  export HANG_WORKER=1 HANG_WORKER_FILE="$T/hanging-worker" EXPECT_TIMEOUT=1
  export RSI_DOGFOOD_TEST_TIMEOUT=3 REPORT_KIND=none WORKER_RC=0
  run_lane
  [ -s "$HANG_WORKER_FILE" ] || bad "$C: hanging worker was not started"
  read -r worker_pid worker_group < "$HANG_WORKER_FILE"
  python3 - "$worker_pid" <<'PY_REAP' || bad "$C: detached worker survived harness timeout"
import subprocess, sys
result = subprocess.run(["ps", "-o", "stat=", "-p", sys.argv[1]],
                        capture_output=True, text=True, timeout=3)
state = result.stdout.strip()
if state and not state.startswith("Z"):
    raise SystemExit(1)
PY_REAP
  ok "$C"
fi

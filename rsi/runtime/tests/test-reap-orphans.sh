#!/bin/bash
# Real detached sleepers; only ps ancestry/age/argv facts are fixtures. No host kills.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
COMMON="$REPO/rsi/runtime/common.sh"
SCRIPT="$REPO/rsi/runtime/reap-orphans.sh"
T="$(mktemp -d)"
PIDS=""; n=0
cleanup() {
  for p in $PIDS; do kill -KILL "$p" 2>/dev/null || true; done
  rm -rf "$T"
}
trap cleanup EXIT
mkdir -p "$T/home/.local/bin" "$T/home/.kin/node" "$T/ctrl/rsi/state/lanes" "$T/wt-finished"
T="$(cd "$T" && pwd -P)"
fail() { echo "FAIL: $CASE: $*" >&2; exit 1; }
# Even a broken --ps-file path must never select a real host command in tests.
cat > "$T/home/.local/bin/ps" <<'STUB'
#!/bin/bash
if [ "${1:-}" = -axo ]; then
  /bin/ps "$@" | awk '{ print $1, $2, $3, "test-process" }'
else
  exec /bin/ps "$@"
fi
STUB
chmod +x "$T/home/.local/bin/ps"
run() {
  HOME="$T/home" RSI_CTRL="$T/ctrl" RSI_REAP_ORPHANS="$T/stub.sh" bash -c '
    source "$1"; shift; body="$1"; shift; eval "$body"
  ' _ "$COMMON" "$@"
}
alive() { kill -0 "$1" 2>/dev/null && ! ps -o stat= -p "$1" | grep -q Z; }
wait_gone() {
  for _ in $(seq 1 30); do alive "$1" || return 0; sleep 0.1; done
  return 1
}
spawn_orphan() {
  local dir="$1" file="$T/pid.$RANDOM"
  mkdir -p "$dir"
  python3 -c 'import subprocess,sys
p = subprocess.Popen(["/bin/sleep", "300"], cwd=sys.argv[1], start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
with open(sys.argv[2], "w") as f: f.write(str(p.pid))' "$dir" "$file"
  for _ in $(seq 1 50); do [ -s "$file" ] && break; sleep 0.1; done
  [ -s "$file" ] || fail 'sleeper did not start'
  SPAWNED="$(cat "$file")"; PIDS="$PIDS $SPAWNED"
  alive "$SPAWNED" || fail 'sleeper died before the sweep'
}
fixture() { printf '%s %s %s %s\n' "$1" "$2" "$3" "$4" >> "$T/ps"; }
sweep() { run 'bash "$1" --ps-file "$2" "${@:3}"' "$SCRIPT" "$T/ps" "$@" >"$T/out" 2>"$T/err"; }

test_reaps_orphan_caffeinate_from_a_finished_lane() {
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED"
  fixture "$p" 1 02:00:00 'caffeinate -dimsu'
  sweep || fail "sweep failed: $(cat "$T/err")"
  wait_gone "$p" || fail 'finished lane inhibitor survived'
  grep -qx 'reap-orphans: killed 1 (caffeinate 1, daemons 0)' "$T/err" || fail 'missing killed summary'
}
test_keeps_the_live_nodes_inhibitor() {
  spawn_orphan "$T/home/.kin/node"; local p="$SPAWNED"
  fixture "$p" 1 02:00:00 'caffeinate -dimsu'
  sweep || fail 'sweep failed'
  alive "$p" || fail 'live node inhibitor was killed'
  sweep --dry-run || fail 'dry run failed'
  grep -Eq "skip $p .*live node cwd" "$T/out" || fail 'missing live node exclusion reason'
}
test_keeps_a_caffeinate_under_a_live_lane() {
  local status p
  echo '[{"label":"unrelated evidence"}]' > "$T/ctrl/rsi/state/lanes/evidence.mutants.json"
  for status in running claimed; do
    printf '{"status":"%s","slug":"x"}\n' "$status" > "$T/ctrl/rsi/state/lanes/1.json"
    spawn_orphan "$T/home/.kin/worktrees/rsi-x/sub"; p="$SPAWNED"
    fixture "$p" 1 1-02:00:00 'caffeinate -dimsu'
    sweep || fail 'sweep failed'
    alive "$p" || fail "$status lane inhibitor was killed"
    sweep --dry-run || fail 'dry run failed'
    grep -Eq "skip $p .*live lane cwd" "$T/out" || fail 'missing lane exclusion reason'
  done
  rm -f "$T/ctrl/rsi/state/lanes/1.json"
}
test_keeps_a_young_or_parented_process() {
  spawn_orphan "$T/wt-finished"; local young="$SPAWNED"
  spawn_orphan "$T/wt-finished"; local child="$SPAWNED"
  fixture "$young" 1 00:10:00 'caffeinate -dimsu'
  fixture "$child" "$young" 02:00:00 'caffeinate -dimsu'
  sweep || fail 'sweep failed'
  alive "$young" || fail 'young process was killed'
  alive "$child" || fail 'parented process was killed'
}
test_reaps_a_throwaway_serve_on_an_ephemeral_port() {
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED" q
  fixture "$p" 1 01:00:00 './kin serve --port 50040'
  local safe=('kin serve --hub http://node:7777' './kin serve --port 7777' "$T/home/.kin/node/kin serve --port 50041")
  ln -sf "$T/home/.kin/node/kin" "$T/node-link"
  touch "$T/home/.kin/node/kin"
  safe+=("$T/node-link serve --port 50042")
  # The alias must still be named kin to qualify for the daemon classifier.
  mkdir -p "$T/alias"; ln -sf "$T/home/.kin/node/kin" "$T/alias/kin"
  safe+=("$T/alias/kin serve --port 50043")
  ln -sf "$T/home/.kin/node/kin" "$T/home/.local/bin/kin"
  chmod +x "$T/home/.kin/node/kin"
  safe+=("kin serve --port 50044")
  local kept="" cmd
  for cmd in "${safe[@]}"; do
    spawn_orphan "$T/wt-finished"; q="$SPAWNED"; kept="$kept $q"
    fixture "$q" 1 02:00:00 "$cmd"
  done
  sweep || fail "sweep failed: $(cat "$T/err")"
  wait_gone "$p" || fail 'throwaway daemon survived'
  for q in $kept; do alive "$q" || fail 'live daemon or alias was killed'; done
  grep -qx 'reap-orphans: killed 1 (caffeinate 0, daemons 1)' "$T/err" || fail 'missing daemon summary'
}
test_dry_run_kills_nothing() {
  spawn_orphan "$T/wt-finished"; local a="$SPAWNED"
  spawn_orphan "$T/wt-finished"; local b="$SPAWNED"
  fixture "$a" 1 02:00:00 'caffeinate -dimsu'
  fixture "$b" 1 02:00:00 './kin serve --port 50040'
  sweep --dry-run || fail 'dry run failed'
  alive "$a" && alive "$b" || fail 'dry run killed a candidate'
  grep -q "^would kill $a caffeinate 02:00:00 $T/wt-finished$" "$T/out" || fail 'missing inhibitor candidate'
  grep -q "^would kill $b daemon 02:00:00 $T/wt-finished$" "$T/out" || fail 'missing daemon candidate'
}
test_lane_release_host_runs_the_sweep() {
  local fn
  fn="$(awk '/^lane_release_host\(\) \{/,/^\}/' "$REPO/rsi/runtime/lane.sh")"
  [ -n "$fn" ] || fail 'release function missing'
  cat > "$T/stub.sh" <<'STUB'
#!/bin/bash
printf '%s\n' "$@" >> "$HOME/sweep-argv"
echo 'reap-orphans: no verdict (fixture)' >&2
exit 1
STUB
  run 'eval "$1"; N=1; WT=""; LK="$STATE/lanes/1.lock"; mkdir -p "$LK"; set -e; lane_release_host' "$fn" || fail 'no-verdict sweep failed lane release'
  [ -f "$T/home/sweep-argv" ] || fail 'sweep did not run'
  grep -qx -- '--apply' "$T/home/sweep-argv" || fail 'sweep missing --apply'
  grep -q 'no verdict' "$T/ctrl/rsi/state/reap-orphans.log" || fail 'sweep output was not logged'
}
test_failed_lsof_is_no_verdict() {
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED" rc start
  fixture "$p" 1 02:00:00 'caffeinate -dimsu'
  cat > "$T/home/.local/bin/lsof" <<'STUB'
#!/bin/bash
/bin/sleep 60
STUB
  chmod +x "$T/home/.local/bin/lsof"
  start=$(date +%s)
  sweep && rc=0 || rc=$?
  rm -f "$T/home/.local/bin/lsof"
  [ "$rc" -eq 1 ] || fail "lsof timeout exit=$rc"
  [ "$(( $(date +%s) - start ))" -lt 33 ] || fail 'sweep exceeded whole-script bound'
  alive "$p" || fail 'candidate killed without cwd verdict'
  [ "$(grep -c '^reap-orphans: no verdict (lsof' "$T/err")" -eq 1 ] || fail 'missing single lsof no-verdict line'
}
test_protects_ancestors_and_rejects_malformed_age() {
  fixture "$$" 1 02:00:00 'caffeinate -dimsu'
  fixture 1 1 02:00:00 'caffeinate -dimsu'
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED"
  fixture "$p" 1 bogus 'caffeinate -dimsu'
  sweep --dry-run || fail 'dry run failed'
  grep -Eq "skip $$ .*ancestor" "$T/out" || fail 'ancestor not protected'
  ! grep -q '^would kill ' "$T/out" || fail 'unsafe candidate accepted'
  : > "$T/ps" # Never put the test runner in an apply-mode fixture.
  fixture "$p" 1 bogus 'caffeinate -dimsu'
  sweep || fail 'sweep failed'
  alive "$p" || fail 'malformed age accepted'
}
test_finished_lane_is_not_protected() {
  echo '{"status":"done","slug":"finished"}' > "$T/ctrl/rsi/state/lanes/2.json"
  spawn_orphan "$T/home/.kin/worktrees/rsi-finished"; local p="$SPAWNED"
  fixture "$p" 1 1-00:00:00 'caffeinate -dimsu'
  sweep || fail 'sweep failed'
  wait_gone "$p" || fail 'finished lane was treated as live'
}

test_bad_lane_record_is_no_verdict() {
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED" rc
  fixture "$p" 1 02:00:00 'caffeinate -dimsu'
  echo '{' > "$T/ctrl/rsi/state/lanes/1.json"
  sweep && rc=0 || rc=$?
  rm -f "$T/ctrl/rsi/state/lanes/1.json"
  [ "$rc" -eq 1 ] || fail 'invalid lane state did not fail closed'
  alive "$p" || fail 'invalid lane state allowed a kill'
  grep -q '^reap-orphans: no verdict (lane records' "$T/err" || fail 'missing state no-verdict line'
}
test_unreadable_fixture_never_falls_back() {
  spawn_orphan "$T/wt-finished"; local p="$SPAWNED" rc
  fixture "$p" 1 02:00:00 'caffeinate -dimsu'
  run 'bash "$1" --dry-run --ps-file "$2"' "$SCRIPT" "$T/missing-ps" >"$T/out" 2>"$T/err" && rc=0 || rc=$?
  [ "$rc" -eq 1 ] || fail 'missing ps fixture silently fell back'
  alive "$p" || fail 'missing ps fixture killed a process'
  run 'bash "$1" --dry-run --unknown' "$SCRIPT" >"$T/out" 2>"$T/err" && rc=0 || rc=$?
  [ "$rc" -eq 2 ] || fail 'unknown flag accepted'
}

test_keeps_a_root_with_a_protected_descendant() {
  mkdir -p "$T/home/.kin/worktrees/rsi-x"
  echo '{"status":"running","slug":"x"}' > "$T/ctrl/rsi/state/lanes/1.json"
  python3 -c 'import subprocess,sys
code = "import subprocess,sys,time; p=subprocess.Popen([\"/bin/sleep\",\"300\"],cwd=sys.argv[1]); open(sys.argv[2],\"w\").write(str(p.pid)); time.sleep(300)"
p = subprocess.Popen([sys.executable,"-c",code,sys.argv[1],sys.argv[2]],cwd=sys.argv[3],start_new_session=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
open(sys.argv[4],"w").write(str(p.pid))' "$T/home/.kin/worktrees/rsi-x" "$T/child.pid" "$T/wt-finished" "$T/root.pid"
  for _ in $(seq 1 50); do [ -s "$T/child.pid" ] && break; sleep 0.1; done
  local root child
  root="$(cat "$T/root.pid")"; child="$(cat "$T/child.pid")"; PIDS="$PIDS $root $child"
  fixture "$root" 1 02:00:00 './kin serve --port 50040'
  sweep || fail 'sweep failed'
  alive "$root" && alive "$child" || fail 'protected descendant was reached by the tree killer'
  sweep --dry-run || fail 'dry run failed'
  grep -q "skip $root protected descendant cwd" "$T/out" || fail 'missing protected descendant reason'
  rm -f "$T/ctrl/rsi/state/lanes/1.json"
}

CASES='test_reaps_orphan_caffeinate_from_a_finished_lane test_keeps_the_live_nodes_inhibitor test_keeps_a_caffeinate_under_a_live_lane test_keeps_a_young_or_parented_process test_reaps_a_throwaway_serve_on_an_ephemeral_port test_dry_run_kills_nothing test_lane_release_host_runs_the_sweep test_failed_lsof_is_no_verdict test_protects_ancestors_and_rejects_malformed_age test_finished_lane_is_not_protected test_bad_lane_record_is_no_verdict test_unreadable_fixture_never_falls_back test_keeps_a_root_with_a_protected_descendant'
for CASE in $CASES; do
  [ -z "${RSI_TEST_ONLY:-}" ] || [ "$RSI_TEST_ONLY" = "$CASE" ] || continue
  : > "$T/ps"
  "$CASE"
  n=$((n + 1)); echo "ok: $CASE"
done
[ "$n" -gt 0 ] || { CASE=selector; fail 'no matching test'; }
echo "reap orphans: ALL-PASS ($n cases)"

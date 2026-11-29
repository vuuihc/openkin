#!/bin/bash
# test-retire-lane.sh — a merged lane's local worktree and branch retire; everything unproven stays.
#
# Motivation (2026-11-28, Ethan): lanes cost 1.2-1.9 GB each in build artifacts and the loop was
# forbidden to delete anything, so merged lanes piled up for the outside hourly GC — the tidal
# disk-pressure pattern. MANDATE now lets a merged lane retire itself through retire-lane.sh.
# Because the delete is irreversible locally, every invariant is re-verified inside the script:
#
#   PR MERGED (gh) · clean tree · branch tip not ahead of origin · path is a lane worktree
#   under WT_ROOT · never the control or primary checkout · never the control branch
#
# Hermetic: temp git repos, a stubbed gh (RSI_GH), RSI_CTRL and RSI_WT_ROOT redirected into
# mktemp dirs. No network, no real ~/.kin. Prints "PASS <case>" per case and exits non-zero on
# the first failure. Set RSI_TEST_ONLY=<case id> to run one case (the mutant red proofs use it).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$(cd "$HERE/.." && pwd)"
RETIRE="$RUNTIME/retire-lane.sh"
MERGE="$RUNTIME/merge.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
RC=0; O=""; E=""
ok() { echo "PASS retire-lane: $*"; }
bad() { echo "FAIL retire-lane: $*" >&2; exit 1; }
run_case() { [ -z "$ONLY" ] || [ "$1" = "$ONLY" ]; }

# --- stubs -----------------------------------------------------------------------------------
# gh-stub: prints $GH_STATE for the `pr view` state query; exits $GH_RC when non-zero (an
# unreadable GitHub). GH_AFTER_RC fails the command *after* it printed a state, and GH_HANG makes
# it print the state and then stall, so the caller's deadline is the only thing that ends it.
# GH_CREATED_RC fails only the `--json createdAt` read, leaving the PR-state reads intact.
# Anything it prints is data, never a verdict the test pre-supposes.
mkdir -p "$T/bin"
cat > "$T/bin/gh-stub" <<'SH'
#!/bin/sh
case "$*" in
  *"--json createdAt"*) [ "${GH_CREATED_RC:-0}" -eq 0 ] || exit "${GH_CREATED_RC}" ;;
esac
[ "${GH_RC:-0}" -eq 0 ] || exit "${GH_RC}"
/bin/echo "${GH_STATE:-}"
[ -z "${GH_HANG:-}" ] || sleep "${GH_HANG}"
exit "${GH_AFTER_RC:-0}"
SH
chmod +x "$T/bin/gh-stub"

# This container ships no `pgrep`/`ps` (macOS always does), so bounded_run's process-tree kill
# cannot find the orphaned `sleep` and a deadline case would wait out the stub's full sleep for a
# reason unrelated to the code under test. Provide a stdlib `pgrep -P` from /proc as an exported
# function (common.sh resets PATH, so a file shim would be invisible), only when the real tool is
# absent; the assertions are untouched. `ps` stays absent: bounded_run already treats an
# unreadable identity as "fall back to liveness".
if ! command -v pgrep >/dev/null 2>&1; then
  pgrep() { # -P <pid>: direct children from /proc
    [ "${1:-}" = "-P" ] && [ -n "${2:-}" ] || return 2
    local parent="$2" d st
    for d in /proc/[0-9]*; do
      [ -r "$d/stat" ] || continue
      st="$(sed 's/.*) //' "$d/stat" 2>/dev/null)" || continue
      set -- $st
      [ "${2:-}" = "$parent" ] && printf '%s\n' "${d#/proc/}"
    done
  }
  export -f pgrep
fi

# gh-success-stub: answers the calls the `--one` verifier makes on a green, cached, mergeable PR.
# `pr checks` says "no checks reported" because an unparsable answer makes ci_state poll six times
# for 25 minutes; the merge and the two metadata reads are the values the success tail records.
cat > "$T/bin/gh-success-stub" <<'SH'
#!/bin/bash
case "$*" in
  *"pr checks"*) echo "no checks reported" ;;
  *"pr merge"*) : ;;
  *"--json body"*) echo "success case body" ;;
  *"--json mergeCommit"*) echo 0123456789abcdef0123456789abcdef01234567 ;;
  *"--json createdAt"*) echo 2026-11-29T00:00:00Z ;;
  *"--json state"*) echo MERGED ;;
  *"pr list"*) echo "[]" ;;
esac
exit 0
SH
chmod +x "$T/bin/gh-success-stub"

# --- fixture ---------------------------------------------------------------------------------
# new_fixture <name> <slug> [wtroot] — a bare origin, a control clone at $CTRL with main plus
# local branch rsi/<slug> exactly at origin/rsi/<slug>, and a clean worktree at $WTROOT/rsi-<slug>
# with that branch checked out. $WTROOT is <name>/wts unless the caller names one (the production
# `--one` case redirects HOME, so its worktree must live under that HOME).
CTRL=""; WTROOT=""; WT=""
new_fixture() {
  local name="$1" slug="$2" base="$T/$1" wtroot="${3:-$T/$1/wts}"
  mkdir -p "$wtroot"
  git init -q --bare "$base/origin.git" || bad "$name: bare init failed"
  # Pin the bare HEAD to main: a git whose init.defaultBranch is master otherwise leaves the
  # clone with no checked-out HEAD and `worktree add -b` fails on a fixture that is not the code
  # under test.
  git -C "$base/origin.git" symbolic-ref HEAD refs/heads/main || bad "$name: bare HEAD failed"
  git init -q -b main "$base/seed" || bad "$name: seed init failed"
  ( cd "$base/seed" && git config user.email t@t && git config user.name t && git config commit.gpgsign false \
    && echo base > f && printf 'node_modules/\n' > .gitignore && git add f .gitignore && git commit -qm init \
    && git checkout -qb "rsi/$slug" && echo lane > g && git add g && git commit -qm lanework \
    && git push -q "$base/origin.git" main "rsi/$slug" ) || bad "$name: seed/push failed"
  git clone -q "$base/origin.git" "$base/ctrl" 2>/dev/null || bad "$name: clone failed"
  ( cd "$base/ctrl" && git config user.email t@t && git config user.name t && git config commit.gpgsign false \
    && git branch "rsi/$slug" "origin/rsi/$slug" 2>/dev/null \
    && git worktree add "$wtroot/rsi-$slug" "rsi/$slug" >/dev/null 2>&1 ) || bad "$name: worktree add failed"
  CTRL="$base/ctrl"; WTROOT="$wtroot"; WT="$wtroot/rsi-$slug"
}

# retire <slug> [state] [gh-rc] [after-rc] [hang-secs] — run the script against the current
# fixture, capture rc/stdout/stderr. The state defaults only when the argument is absent
# entirely, so a case can pass an explicit empty string for the unreadable-state proof. after-rc
# makes gh print a state and then fail; hang-secs makes it print a state and stall, with the
# read's own deadline cut to one second so the timeout proof stays fast.
retire() {
  local slug="$1" st="${2-MERGED}" grc="${3-0}" arc="${4-0}" hang="${5-}" secs=20
  [ -n "$hang" ] && secs=1
  O="$(RSI_CTRL="$CTRL" RSI_WT_ROOT="$WTROOT" RSI_GH="$T/bin/gh-stub" RSI_RETIRE_PR_SECS="$secs" \
    GH_STATE="$st" GH_RC="$grc" GH_AFTER_RC="$arc" GH_HANG="$hang" \
    bash "$RETIRE" "$slug" 2>"$T/err")"
  RC=$?; E="$(cat "$T/err")"
}
have_branch() { git -C "$CTRL" rev-parse --verify -q "refs/heads/rsi/$1" >/dev/null 2>&1; }

# --- retires-merged-clean --------------------------------------------------------------------
# The happy path: MERGED + clean + pushed → worktree gone, branch gone, exit 0.
if run_case retires-merged-clean; then
  new_fixture f1 alpha
  retire alpha
  [ "$RC" -eq 0 ] || bad "retires-merged-clean: exit $RC ($O; $E)"
  [ ! -e "$WT" ] || bad "retires-merged-clean: worktree still exists"
  have_branch alpha && bad "retires-merged-clean: branch rsi/alpha still exists"
  git -C "$CTRL" rev-parse --verify -q "refs/remotes/origin/rsi/alpha" >/dev/null \
    || bad "retires-merged-clean: the REMOTE ref is gone — the red line is broken"
  ok "merged + clean retires the worktree and the local branch, remote ref untouched"
fi

# --- open-pr-refused -------------------------------------------------------------------------
# An OPEN pull request is unmerged work: nothing may be removed, however clean the tree is.
if run_case open-pr-refused; then
  new_fixture f2 beta
  retire beta OPEN
  [ "$RC" -eq 1 ] || bad "open-pr-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "open-pr-refused: worktree removed although the PR is OPEN"
  have_branch beta || bad "open-pr-refused: branch removed although the PR is OPEN"
  ok "an OPEN PR refuses the whole retirement"
fi

# --- closed-pr-refused -----------------------------------------------------------------------
# CLOSED means closed-unmerged (a superseded PR): the branch content is in neither main nor a
# merged squash, so removing it would be exactly the data loss the red line exists against.
if run_case closed-pr-refused; then
  new_fixture f3 gamma
  retire gamma CLOSED
  [ "$RC" -eq 1 ] || bad "closed-pr-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "closed-pr-refused: worktree removed although the PR is CLOSED"
  have_branch gamma || bad "closed-pr-refused: branch removed although the PR is CLOSED"
  ok "a CLOSED (unmerged) PR refuses the whole retirement"
fi

# --- gh-unreadable-fail-closed ---------------------------------------------------------------
# A gh error or an empty answer is not a verdict: the merge cannot be proven, nothing moves.
if run_case gh-unreadable-fail-closed; then
  new_fixture f4 delta
  retire delta "" 1
  [ "$RC" -eq 1 ] || bad "gh-unreadable-fail-closed: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "gh-unreadable-fail-closed: worktree removed with gh failing"
  retire delta "" 0
  [ "$RC" -eq 1 ] || bad "gh-unreadable-fail-closed: empty state exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "gh-unreadable-fail-closed: worktree removed on an empty state read"
  ok "an unreadable or empty PR state fails closed"
fi

# --- gh-failed-read-refused --------------------------------------------------------------------
# A read that prints MERGED and then fails is not a merge proof: the state line is data, the exit
# status is the verdict. Nothing may be removed.
if run_case gh-failed-read-refused; then
  new_fixture f13 lambda
  retire lambda MERGED 0 1
  [ "$RC" -eq 1 ] || bad "gh-failed-read-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "gh-failed-read-refused: worktree removed after a failed PR read"
  have_branch lambda || bad "gh-failed-read-refused: branch removed after a failed PR read"
  ok "a PR read that prints MERGED and exits non-zero refuses the whole retirement"
fi

# --- gh-timeout-refused ------------------------------------------------------------------------
# A read killed at its deadline is a no-verdict, even when the line it printed looks MERGED.
if run_case gh-timeout-refused; then
  new_fixture f14 mu
  started=$(date +%s)
  retire mu MERGED 0 0 8
  elapsed=$(( $(date +%s) - started ))
  [ "$RC" -eq 1 ] || bad "gh-timeout-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "gh-timeout-refused: worktree removed after a timed-out PR read"
  have_branch mu || bad "gh-timeout-refused: branch removed after a timed-out PR read"
  [ "$elapsed" -le 6 ] || bad "gh-timeout-refused: the read was not bounded (${elapsed}s)"
  ok "a timed-out PR read refuses, even when it printed MERGED first"
fi

# --- dirty-worktree-kept ---------------------------------------------------------------------
# Untracked work in the tree is somebody's in-flight state: the whole retirement refuses,
# branch included, because the branch is still checked out in that tree.
if run_case dirty-worktree-kept; then
  new_fixture f5 epsilon
  echo scratch > "$WT/scratch.txt"
  retire epsilon
  [ "$RC" -eq 1 ] || bad "dirty-worktree-kept: exit $RC, want 1 ($O; $E)"
  [ -e "$WT/scratch.txt" ] || bad "dirty-worktree-kept: dirty worktree removed"
  have_branch epsilon || bad "dirty-worktree-kept: branch removed although the tree is dirty"
  ok "a dirty worktree refuses the whole retirement"
fi

# --- ignored-artifacts-ok ----------------------------------------------------------------------
# node_modules-style ignored artifacts must NOT count as dirty, or no lane would ever retire.
if run_case ignored-artifacts-ok; then
  new_fixture f6 zeta
  mkdir -p "$WT/node_modules/x" && echo big > "$WT/node_modules/x/f"
  retire zeta
  [ "$RC" -eq 0 ] || bad "ignored-artifacts-ok: exit $RC ($O; $E)"
  [ ! -e "$WT" ] || bad "ignored-artifacts-ok: worktree with only ignored artifacts was kept"
  ok "ignored build artifacts do not block retirement"
fi

# --- unpushed-branch-kept ----------------------------------------------------------------------
# Local commits ahead of the remote branch exist nowhere else. Provenance is proven before any
# delete, so the whole retirement refuses and BOTH the worktree and the branch stay for a human.
if run_case unpushed-branch-kept; then
  new_fixture f7 eta
  ( cd "$WT" && echo more >> g && git add g && git commit -qm unpushed ) || bad "unpushed-branch-kept: commit failed"
  retire eta
  [ "$RC" -eq 1 ] || bad "unpushed-branch-kept: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "unpushed-branch-kept: worktree removed although the branch has unpushed commits"
  have_branch eta || bad "unpushed-branch-kept: branch with unpushed commits was deleted"
  case "$E" in *unpushed*) : ;; *) bad "unpushed-branch-kept: no unpushed refusal on stderr: $E" ;; esac
  ok "unpushed commits refuse the whole retirement, keeping the worktree and the branch"
fi

# --- control-checkout-refused ------------------------------------------------------------------
# The lane path resolving to the control checkout itself is the loop-eats-itself case: refuse
# even when every other signal says merged and clean.
if run_case control-checkout-refused; then
  slug=selfctrl; base="$T/f8"
  mkdir -p "$base/wts"
  git init -q --bare "$base/origin.git" || bad "control-checkout-refused: bare init failed"
  git init -q -b main "$base/seed" || bad "control-checkout-refused: seed init failed"
  ( cd "$base/seed" && git config user.email t@t && git config user.name t && git config commit.gpgsign false \
    && echo base > f && git add f && git commit -qm init \
    && git push -q "$base/origin.git" main ) || bad "control-checkout-refused: seed failed"
  git clone -q "$base/origin.git" "$base/wts/rsi-$slug" 2>/dev/null || bad "control-checkout-refused: clone failed"
  CTRL="$base/wts/rsi-$slug"; WTROOT="$base/wts"; WT="$base/wts/rsi-$slug"
  retire "$slug"
  [ "$RC" -eq 1 ] || bad "control-checkout-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "control-checkout-refused: the control checkout was removed"
  ok "a lane path resolving to the control checkout refuses"
fi

# --- foreign-branch-refused --------------------------------------------------------------------
# A worktree at the lane path on another branch is a foreign object, never lane residue.
if run_case foreign-branch-refused; then
  new_fixture f9 theta
  git -C "$CTRL" worktree remove --force "$WT" 2>/dev/null
  ( cd "$CTRL" && git worktree add "$WT" -b rsi/other-lane >/dev/null 2>&1 ) || bad "foreign-branch-refused: setup failed"
  retire theta
  [ "$RC" -eq 1 ] || bad "foreign-branch-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "foreign-branch-refused: a foreign worktree was removed"
  ok "a worktree on a different branch refuses"
fi

# --- no-worktree-branch-pruned -----------------------------------------------------------------
# Idempotence: the worktree already gone (a crash mid-retire, a manual cleanup) still lets the
# branch half finish.
if run_case no-worktree-branch-pruned; then
  new_fixture f10 iota
  git -C "$CTRL" worktree remove "$WT" 2>/dev/null
  retire iota
  [ "$RC" -eq 0 ] || bad "no-worktree-branch-pruned: exit $RC ($O; $E)"
  have_branch iota && bad "no-worktree-branch-pruned: branch kept although only it remained"
  ok "a missing worktree does not block branch retirement"
fi

# --- weird-slug-refused ------------------------------------------------------------------------
# Anything outside the lane slug charset never reaches a git or path operation.
if run_case weird-slug-refused; then
  new_fixture f11 kappa
  retire "../.."
  [ "$RC" -eq 2 ] || bad "weird-slug-refused: ../.. exited $RC, want 2"
  retire "UPPER"
  [ "$RC" -eq 2 ] || bad "weird-slug-refused: UPPER exited $RC, want 2"
  [ -e "$WT" ] || bad "weird-slug-refused: the fixture worktree was touched"
  ok "slugs outside [a-z0-9-] are usage errors"
fi

# --- control-branch-refused --------------------------------------------------------------------
# rsi/ceo-loop is the control branch: refused by name before any verification runs.
if run_case control-branch-refused; then
  new_fixture f12 ceo-loop
  retire ceo-loop
  [ "$RC" -eq 1 ] || bad "control-branch-refused: exit $RC, want 1 ($O; $E)"
  [ -e "$WT" ] || bad "control-branch-refused: the control worktree was removed"
  ok "the control branch never retires"
fi

# --- hook-wired --------------------------------------------------------------------------------
# The merge-success block runs land_success_tail(), and the seam runs that same production
# function. A stub retire-lane.sh inside a redirected RSI_CTRL proves the invocation by its own
# execution record: deleting the retirement call from the success tail leaves the calls file
# absent, so the seam cannot stay green on a path that never retires.
hook_ctrl() { # <name> <stub-script> -> sets HCTRL and makes a writable state dir
  HCTRL="$T/hook-ctrl-$1"; mkdir -p "$HCTRL/rsi/runtime" "$T/hook-state-$1/merge"
  printf '%s\n' "$2" > "$HCTRL/rsi/runtime/retire-lane.sh"
  chmod +x "$HCTRL/rsi/runtime/retire-lane.sh"
}
if run_case hook-wired; then
  hook_ctrl calls '#!/bin/bash
echo "$1" >> "${RETIRE_CALLS:?}"'
  CALLS="$T/retire-calls"; rm -f "$CALLS"
  O="$(RSI_CTRL="$HCTRL" RSI_GH=/bin/true RETIRE_CALLS="$CALLS" \
    bash "$MERGE" --retire-hook-check "$T/hook-state-calls" alphahook 2>"$T/err")"
  RC=$?
  [ "$RC" -eq 0 ] || bad "hook-wired: seam exited $RC ($O; $(cat "$T/err"))"
  [ -f "$CALLS" ] || bad "hook-wired: retire-lane.sh was never invoked"
  [ "$(cat "$CALLS")" = alphahook ] || bad "hook-wired: stub saw '$(cat "$CALLS")', want alphahook"
  ok "the merge success path invokes retire-lane.sh with the lane slug"
fi

# --- merge-success-retires ---------------------------------------------------------------------
# The production success branch, not a helper seam: the real per-PR verifier (`merge.sh --one`)
# runs with its paid dependencies stubbed (gate and review cached for this head and diff, gh,
# prep-worktree, tier, slices, item parser, recorder, lanes, run.sh), lands through the same
# `gh pr merge` call the live lane uses, and must archive the answered sendback and record a
# retirement of THIS slug. The gate and review caches are seeded, so removing the land_success_tail
# call from the success block leaves the retire record absent and reddens this case — deleting the
# production call is what the wiring claim has to survive.
if run_case merge-success-retires; then
  mkdir -p "$T/home"
  new_fixture f15 success "$T/home/.kin/worktrees"
  RT="$CTRL/rsi/runtime" ST="$CTRL/rsi/state"
  mkdir -p "$RT/runs" "$ST/merge" "$ST/sendback"
  noop='#!/bin/sh
exit 0'
  for f in prep-worktree.sh record-merged.sh run.sh screenshots-obligation.sh; do
    printf '%s\n' "$noop" > "$RT/$f"; chmod +x "$RT/$f"
  done
  printf '#!/bin/sh\necho 1\n' > "$RT/diff-size.sh"; chmod +x "$RT/diff-size.sh"   # one changed line
  : > "$RT/review-tier.py"; : > "$RT/slices.py"; : > "$RT/item_marker.py"; : > "$RT/lanes.py"
  printf '#!/bin/sh\necho "$1" >> "${RETIRE_CALLS:?}"\n' > "$RT/retire-lane.sh"
  chmod +x "$RT/retire-lane.sh"
  CALLS="$T/success-retire-calls"; rm -f "$CALLS"
  SHA="$(git -C "$WT" rev-parse HEAD)"
  DH="$(git -C "$WT" diff origin/main...HEAD -- . ':!web/dist/index.html' ':!*package-lock.json' | shasum | cut -c1-16)"
  printf '%s PASS reviewer-alt\n' "$SHA" > "$ST/merge/success.verified"
  printf '%s PASS %s reviewer-alt\n' "$DH" "$SHA" > "$ST/merge/success.reviewed"
  : > "$ST/merge/success.force-alt"                       # pin the cached review's role
  printf 'answered rework\n' > "$ST/sendback/success.md"  # the merge-success block must archive it
  O="$(HOME="$T/home" RSI_CTRL="$CTRL" RSI_GH="$T/bin/gh-success-stub" \
    RETIRE_CALLS="$CALLS" RSI_RECORD_RETRY_SLEEP=0 RSI_RETIRE_SECS=20 \
    bash "$MERGE" --one 101 success "success case" 2>"$T/err")"
  RC=$?
  [ "$RC" -eq 0 ] || bad "merge-success-retires: verifier exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"success: MERGED"*) : ;; *) bad "merge-success-retires: no MERGED report in the verifier output: $O" ;; esac
  [ -f "$CALLS" ] || bad "merge-success-retires: the production success block never invoked retire-lane.sh"
  [ "$(cat "$CALLS")" = success ] || bad "merge-success-retires: stub saw '$(cat "$CALLS")', want success"
  [ ! -e "$ST/sendback/success.md" ] || bad "merge-success-retires: the success block left the sendback in the queue"
  [ -s "$ST/sendback/done/success-merged-01234567.md" ] \
    || bad "merge-success-retires: the answered sendback was not archived under done/"
  ok "the production merge-success branch archives the sendback and retires the merged lane"
fi

# --- retire-timeout-no-verdict -----------------------------------------------------------------
# A stalled retirement must not keep the verifier's slot: the success tail logs "no verdict",
# returns success (the merge itself stands) and leaves the lane for the hourly GC.
if run_case retire-timeout-no-verdict; then
  hook_ctrl stall '#!/bin/bash
sleep 8'
  started=$(date +%s)
  O="$(RSI_CTRL="$HCTRL" RSI_GH=/bin/true RSI_RETIRE_SECS=1 \
    bash "$MERGE" --retire-hook-check "$T/hook-state-stall" stallhook 2>"$T/err")"
  RC=$?; elapsed=$(( $(date +%s) - started ))
  [ "$RC" -eq 0 ] || bad "retire-timeout-no-verdict: seam exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"no verdict"*) : ;; *) bad "retire-timeout-no-verdict: no no-verdict line in output: $O" ;; esac
  [ "$elapsed" -le 6 ] || bad "retire-timeout-no-verdict: the retirement was not bounded (${elapsed}s)"
  ok "a stalled retirement is bounded, logged as no verdict, and the success tail still exits 0"
fi

# --- land-tail-hang ----------------------------------------------------------------------------
# The success tail's createdAt read is a GitHub call made after the merge already landed. A
# stalled gh must not hold the verifier's slot: the read is bounded, the tail says "no verdict",
# and the merge's success row is still recorded. On the unbounded tail this case blocks for the
# stub's full sleep and prints no no-verdict line.
# The ceiling is derived from the stall, not a bare second count: the seam must finish in at most
# half the stub's hang. The 2026-11-30 gate measured 5s against the old 4s ceiling with a 5s hang
# — the read was bounded (its no-verdict line was there) but the ceiling counted this seam's
# process startup under 15 parallel check jobs, where an idle machine takes 2s. Ten seconds is
# twice that high-water mark, and the stub's 20s stall stays clear of it on the unbounded path.
if run_case land-tail-hang; then
  hook_ctrl meta-hang '#!/bin/bash
exit 0'
  HANG=20
  started=$(date +%s)
  O="$(RSI_CTRL="$HCTRL" RSI_GH="$T/bin/gh-stub" RSI_RETIRE_SECS=1 RSI_LAND_META_SECS=1 \
    GH_STATE="2026-11-29T00:00:00Z" GH_HANG="$HANG" \
    bash "$MERGE" --retire-hook-check "$T/hook-state-meta-hang" tailhang 2>"$T/err")"
  RC=$?; elapsed=$(( $(date +%s) - started ))
  [ "$RC" -eq 0 ] || bad "land-tail-hang: seam exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"no verdict"*) : ;; *) bad "land-tail-hang: no no-verdict line in output: $O" ;; esac
  [ "$elapsed" -le $((HANG / 2)) ] \
    || bad "land-tail-hang: the metadata read was not bounded (${elapsed}s of the stub's ${HANG}s hang)"
  # The stub printed a valid timestamp before it stalled. That partial line is not a verdict:
  # the timed-out read must be cleared, or the cycle line would record a MERGED row from it.
  ! grep -q 'MERGED' "$T/hook-state-meta-hang/merge/cycles.log" 2>/dev/null \
    || bad "land-tail-hang: a timed-out read still wrote a MERGED cycle row"
  grep -q 'MERGED' "$T/hook-state-meta-hang/scorecard.md" 2>/dev/null \
    || bad "land-tail-hang: the merge's success row was not recorded"
  ok "a stalled createdAt read is bounded, logged as no verdict, and the merge row still lands"
fi

# --- land-tail-fail ----------------------------------------------------------------------------
# A failed createdAt read must be said out loud, not swallowed by the cycle-line's writer: the
# cycle line is skipped, the tail reports "created-at read failed", and the merge's success row
# still lands. On the old tail the failure is discarded silently.
if run_case land-tail-fail; then
  hook_ctrl meta-fail '#!/bin/bash
exit 0'
  started=$(date +%s)
  O="$(RSI_CTRL="$HCTRL" RSI_GH="$T/bin/gh-stub" RSI_RETIRE_SECS=1 RSI_LAND_META_SECS=1 \
    GH_STATE="2026-11-29T00:00:00Z" GH_CREATED_RC=1 \
    bash "$MERGE" --retire-hook-check "$T/hook-state-meta-fail" tailfail 2>"$T/err")"
  RC=$?; elapsed=$(( $(date +%s) - started ))
  [ "$RC" -eq 0 ] || bad "land-tail-fail: seam exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"created-at read failed"*) : ;; *) bad "land-tail-fail: no failure line in output: $O" ;; esac
  [ "$elapsed" -le 4 ] || bad "land-tail-fail: the failed read hung (${elapsed}s)"
  grep -q 'MERGED' "$T/hook-state-meta-fail/scorecard.md" 2>/dev/null \
    || bad "land-tail-fail: the merge's success row was not recorded"
  ok "a failed createdAt read is reported and still records the merge's success row"
fi

# --- land-tail-partial-fail --------------------------------------------------------------------
# gh can print a timestamp and then still exit non-zero: the line is data, the exit status is the
# verdict. The tail must clear the partial line, say the read failed, skip the cycle row, and
# still record the merge's success row. Only a read that prints before failing proves the clearing:
# with GH_CREATED_RC the failed read has already printed nothing, so a missing reset looks green.
if run_case land-tail-partial-fail; then
  hook_ctrl meta-partial '#!/bin/bash
exit 0'
  O="$(RSI_CTRL="$HCTRL" RSI_GH="$T/bin/gh-stub" RSI_RETIRE_SECS=1 RSI_LAND_META_SECS=1 \
    GH_STATE="2026-11-29T00:00:00Z" GH_AFTER_RC=1 \
    bash "$MERGE" --retire-hook-check "$T/hook-state-meta-partial" tailpartial 2>"$T/err")"
  RC=$?
  [ "$RC" -eq 0 ] || bad "land-tail-partial-fail: seam exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"created-at read failed"*) : ;; *) bad "land-tail-partial-fail: no failure line in output: $O" ;; esac
  ! grep -q 'MERGED' "$T/hook-state-meta-partial/merge/cycles.log" 2>/dev/null \
    || bad "land-tail-partial-fail: a rejected partial read still wrote a MERGED cycle row"
  grep -q 'MERGED' "$T/hook-state-meta-partial/scorecard.md" 2>/dev/null \
    || bad "land-tail-partial-fail: the merge's success row was not recorded"
  ok "a createdAt read that printed a timestamp then failed skips the cycle row and still records the merge"
fi

# --- land-tail-scorecard-fail ------------------------------------------------------------------
# The success block's scorecard write is the durable record of the merge. A write the disk
# rejects must be said out loud instead of disappearing into a discarded exit status; the tail
# still returns 0 because the merge itself stands.
if run_case land-tail-scorecard-fail; then
  hook_ctrl meta-score '#!/bin/bash
exit 0'
  mkdir -p "$T/hook-state-meta-score/scorecard.md"   # a directory where the row file must be written
  O="$(RSI_CTRL="$HCTRL" RSI_GH="$T/bin/gh-success-stub" RSI_RETIRE_SECS=1 RSI_LAND_META_SECS=5 \
    bash "$MERGE" --retire-hook-check "$T/hook-state-meta-score" tailscore 2>"$T/err")"
  RC=$?
  [ "$RC" -eq 0 ] || bad "land-tail-scorecard-fail: seam exited $RC ($O; $(cat "$T/err"))"
  case "$O" in *"scorecard row write failed"*) : ;; *) bad "land-tail-scorecard-fail: the failed scorecard write was silent: $O" ;; esac
  ok "a failed scorecard write is reported, not swallowed"
fi

echo "PASS retire-lane: all cases"

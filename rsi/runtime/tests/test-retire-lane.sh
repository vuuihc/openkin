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
# unreadable GitHub). Anything it prints is data, never a verdict the test pre-supposes.
mkdir -p "$T/bin"
cat > "$T/bin/gh-stub" <<'SH'
#!/bin/sh
[ "${GH_RC:-0}" -eq 0 ] || exit "${GH_RC}"
printf '%s\n' "${GH_STATE:-}"
SH
chmod +x "$T/bin/gh-stub"

# --- fixture ---------------------------------------------------------------------------------
# new_fixture <name> <slug> — a bare origin, a control clone at $CTRL with main plus local
# branch rsi/<slug> exactly at origin/rsi/<slug>, and a clean worktree at $WTROOT/rsi-<slug>
# with that branch checked out. $WTROOT is <name>/wts.
CTRL=""; WTROOT=""; WT=""
new_fixture() {
  local name="$1" slug="$2" base="$T/$1"
  mkdir -p "$base/wts"
  git init -q --bare "$base/origin.git" || bad "$name: bare init failed"
  git init -q -b main "$base/seed" || bad "$name: seed init failed"
  ( cd "$base/seed" && git config user.email t@t && git config user.name t && git config commit.gpgsign false \
    && echo base > f && printf 'node_modules/\n' > .gitignore && git add f .gitignore && git commit -qm init \
    && git checkout -qb "rsi/$slug" && echo lane > g && git add g && git commit -qm lanework \
    && git push -q "$base/origin.git" main "rsi/$slug" ) || bad "$name: seed/push failed"
  git clone -q "$base/origin.git" "$base/ctrl" 2>/dev/null || bad "$name: clone failed"
  ( cd "$base/ctrl" && git config user.email t@t && git config user.name t && git config commit.gpgsign false \
    && git branch "rsi/$slug" "origin/rsi/$slug" 2>/dev/null \
    && git worktree add "$base/wts/rsi-$slug" "rsi/$slug" >/dev/null 2>&1 ) || bad "$name: worktree add failed"
  CTRL="$base/ctrl"; WTROOT="$base/wts"; WT="$base/wts/rsi-$slug"
}

# retire <slug> [state] [gh-rc] — run the script against the current fixture, capture
# rc/stdout/stderr. The state defaults only when the argument is absent entirely, so a case
# can pass an explicit empty string for the unreadable-state proof.
retire() {
  local slug="$1" st="${2-MERGED}" grc="${3-0}"
  O="$(RSI_CTRL="$CTRL" RSI_WT_ROOT="$WTROOT" RSI_GH="$T/bin/gh-stub" \
    GH_STATE="$st" GH_RC="$grc" bash "$RETIRE" "$slug" 2>"$T/err")"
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
# Local commits ahead of the remote branch exist nowhere else: the worktree retires but the
# branch stays for a human.
if run_case unpushed-branch-kept; then
  new_fixture f7 eta
  ( cd "$WT" && echo more >> g && git add g && git commit -qm unpushed ) || bad "unpushed-branch-kept: commit failed"
  retire eta
  [ "$RC" -eq 0 ] || bad "unpushed-branch-kept: exit $RC ($O; $E)"
  [ ! -e "$WT" ] || bad "unpushed-branch-kept: clean worktree should still retire"
  have_branch eta || bad "unpushed-branch-kept: branch with unpushed commits was deleted"
  case "$O" in *unpushed*) : ;; *) bad "unpushed-branch-kept: no unpushed note in output: $O" ;; esac
  ok "unpushed commits keep the branch while the clean worktree retires"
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
# The merge-success path retires through the same retire_merged_lane() this seam runs. A stub
# retire-lane.sh inside a redirected RSI_CTRL proves the invocation by its own execution record:
# a merge.sh that never calls it leaves the calls file absent.
if run_case hook-wired; then
  HCTRL="$T/hook-ctrl"; mkdir -p "$HCTRL/rsi/runtime" "$T/hook-state"
  cat > "$HCTRL/rsi/runtime/retire-lane.sh" <<'SH'
#!/bin/bash
echo "$1" >> "${RETIRE_CALLS:?}"
SH
  chmod +x "$HCTRL/rsi/runtime/retire-lane.sh"
  CALLS="$T/retire-calls"; rm -f "$CALLS"
  O="$(RSI_CTRL="$HCTRL" RETIRE_CALLS="$CALLS" bash "$MERGE" --retire-hook-check "$T/hook-state" alphahook 2>"$T/err")"
  RC=$?
  [ "$RC" -eq 0 ] || bad "hook-wired: seam exited $RC ($O; $(cat "$T/err"))"
  [ -f "$CALLS" ] || bad "hook-wired: retire-lane.sh was never invoked"
  [ "$(cat "$CALLS")" = alphahook ] || bad "hook-wired: stub saw '$(cat "$CALLS")', want alphahook"
  ok "the merge success path invokes retire-lane.sh with the lane slug"
fi

echo "PASS retire-lane: all cases"

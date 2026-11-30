#!/bin/bash
# retire-lane.sh <slug> — remove a MERGED lane's local worktree and branch.
#
# Why this exists: every lane worktree carries 1.2-1.9 GB of build artifacts (ui/desktop
# node_modules clones, web/dist, vite/tsc output). Before 2026-11-28 the loop merged PRs but
# could never clean up after itself (MANDATE red line: no deleting branches or worktrees), so
# merged lanes piled up until an outside hourly GC reaped them six hours later — the tidal
# disk-pressure pattern on a 16 GB machine. Ethan amended the mandate on 2026-11-28: a lane
# whose PR is merged retires itself right away, and the GC stays as the safety net.
#
# Safety invariants, all checked independently here, never trusted from the caller:
#   1. The PR for rsi/<slug> must read MERGED from GitHub. OPEN, CLOSED, unreadable or a
#      timed-out read all refuse: a retirement that cannot prove the merge is a data-loss
#      bug, not a cleanup. The remote branch is never touched (the red line stands), so the
#      full pre-squash history stays on origin either way.
#   2. The worktree must be clean (no modified tracked files, no untracked files; ignored
#      build artifacts do not count). A dirty tree is someone's in-flight work: refuse the
#      whole retirement, branch included, because the branch is still checked out there.
#   3. The local branch tip must not be ahead of origin/rsi/<slug>, and that provenance is
#      proven BEFORE anything is deleted: unpushed local commits would exist nowhere after the
#      delete. The whole retirement refuses then, so both the worktree and the branch stay for
#      a human (MANDATE: unpushed work is left for the hourly GC and Ethan).
#   4. The path must be a worktree directly under $WT_ROOT and must never resolve to the
#      control checkout or the primary checkout (same family of guard as lane.sh's
#      control-tree guard). The control branch rsi/ceo-loop is refused by name too.
#
# Idempotent: a missing worktree or branch is not an error. Exit 0 = retired (or nothing to
# do), 1 = refused, 2 = usage error. Seams for the hermetic test: RSI_CTRL / RSI_GH (both
# honoured by common.sh) and RSI_WT_ROOT redirecting the worktree root into a temp dir.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/common.sh"

usage() { echo "usage: retire-lane.sh <slug>" >&2; exit 2; }
refuse() { echo "retire ${SLUG:-?}: refused: $*" >&2; exit 1; }
note() { echo "retire $SLUG: $*"; }

SLUG="${1:-}"
[ -n "$SLUG" ] || usage
case "$SLUG" in
  *[!a-z0-9-]*) usage ;;
esac
[ "$SLUG" = ceo-loop ] && refuse "rsi/ceo-loop is the control branch and never retires"

BR="rsi/$SLUG"
WTROOT="${RSI_WT_ROOT:-$WT_ROOT}"
WT="$WTROOT/rsi-$SLUG"

# --- invariant 4a: the worktree path must sit directly under the worktree root and must not ----
# resolve to the control or primary checkout. A resolution failure fails closed, the same rule
# lane.sh's control-tree guard follows.
real_path() { python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$1" 2>/dev/null; }
WTROOT_REAL="$(real_path "$WTROOT")" || WTROOT_REAL=""
WT_REAL="$(real_path "$WT")" || WT_REAL=""
CTRL_REAL="$(real_path "$RSI_CTRL")" || CTRL_REAL=""
MAIN_REAL="$(real_path "$MAIN_CHECKOUT")" || MAIN_REAL=""
[ -n "$WTROOT_REAL" ] && [ -n "$WT_REAL" ] || refuse "cannot resolve $WTROOT or $WT"
case "$WT_REAL" in
  "$WTROOT_REAL"/rsi-"$SLUG") : ;;
  *) refuse "$WT is not a lane worktree directly under $WTROOT" ;;
esac
[ "$WT_REAL" = "$CTRL_REAL" ] && refuse "$WT resolves to the control checkout"
[ -n "$MAIN_REAL" ] && [ "$WT_REAL" = "$MAIN_REAL" ] && refuse "$WT resolves to the primary checkout"

# --- invariant 1: the PR must read MERGED AND the read itself must have succeeded. Anything ----
# else — OPEN, CLOSED, empty output, a gh error or a bounded-run timeout — is a refusal, because
# the delete is irreversible locally and only the merge makes it reversible (content in main,
# history on the remote branch). A command that prints MERGED and then fails or is killed at the
# deadline is not a merge proof: the state line is data, the exit status is the verdict.
PR_READ_SECS="${RSI_RETIRE_PR_SECS:-20}"
case "$PR_READ_SECS" in ''|*[!0-9]*) PR_READ_SECS=20 ;; esac
pstate="$(bounded_run "$PR_READ_SECS" "$GH" pr view "$BR" --repo "$GH_REPO" --json state --jq .state 2>/dev/null)"; prc=$?
if [ "$prc" -ne 0 ] || [ "$pstate" != MERGED ]; then
  refuse "PR $BR is not provably MERGED (state='${pstate:-unreadable}', read exit $prc)"
fi

# --- invariant 3: provenance of the local branch, proven BEFORE any delete ----------------------
# The worktree and the branch retire together or not at all. A missing remote ref is unexpected
# under the mandate (remote branches are never deleted), so it refuses; a local tip ahead of the
# remote exists nowhere else after a delete, so it refuses too, leaving both objects in place.
if "$GIT" -C "$RSI_CTRL" rev-parse --verify -q "refs/heads/$BR" >/dev/null 2>&1; then
  if ! "$GIT" -C "$RSI_CTRL" rev-parse --verify -q "refs/remotes/origin/$BR" >/dev/null 2>&1; then
    refuse "origin/$BR is missing; cannot prove the local branch is pushed"
  fi
  if ! "$GIT" -C "$RSI_CTRL" merge-base --is-ancestor "$BR" "origin/$BR" 2>/dev/null; then
    refuse "local tip of $BR is ahead of origin/$BR (unpushed commits); nothing is removed"
  fi
fi

# --- worktree half -----------------------------------------------------------------------------
wt_removed=0
if [ -e "$WT" ]; then
  # A worktree at the lane path that checked out another branch is a foreign object, not the
  # lane's residue: a human looks at it, never this script.
  wtbr="$(cd "$WT" 2>/dev/null && "$GIT" rev-parse --abbrev-ref HEAD 2>/dev/null)"
  [ "$wtbr" = "$BR" ] || refuse "$WT is on '${wtbr:-unknown}', not $BR"
  if [ -n "$(cd "$WT" && "$GIT" status --porcelain 2>/dev/null)" ]; then
    refuse "$WT is dirty (uncommitted or untracked work); nothing is removed"
  fi
  if ! "$GIT" -C "$RSI_CTRL" worktree remove "$WT" 2>/dev/null; then
    refuse "git worktree remove $WT failed; nothing else is removed either"
  fi
  wt_removed=1
  note "removed worktree $WT"
fi

# --- branch half (provenance already established above) ----------------------------------------
if "$GIT" -C "$RSI_CTRL" rev-parse --verify -q "refs/heads/$BR" >/dev/null 2>&1; then
  if ! "$GIT" -C "$RSI_CTRL" branch -D "$BR" >/dev/null 2>&1; then
    refuse "git branch -D $BR failed (worktree already removed: $wt_removed)"
  fi
  note "deleted branch $BR (merged; history remains on origin/$BR)"
fi

[ "$wt_removed" -eq 0 ] && note "nothing to do"
exit 0

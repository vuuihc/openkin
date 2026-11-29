#!/bin/bash
# test-diff-size.sh — R-producer-checks part B: the 1800-line merge cap is measured ONCE
# (diff-size.sh) and enforced at the producers, not only inside merge.sh.
#
#   (a) diff-size.sh prints exactly merge.sh's old inline formula on the same tree — three-dot
#       numstat minus web/dist/index.html and *package-lock.json — and merge.sh now calls the
#       shared script instead of its own copy.
#   (b) lane.sh --diff-size-check (the seam the run path calls before the push) refuses an
#       oversize branch (rc!=0, "OVERSIZE <n>") unless the CEO waiver file merge.sh honours
#       (state/merge/<slug>.size-ok) stands.
#   (c) merge.sh's and ingest-nas.sh's own size decisions, extracted verbatim and executed on
#       real worktrees: 1800 lines is accepted, 1801 is held without the waiver, and the
#       waiver file releases it. A mutant inside either hold path reddens the behaviour.
#
# Hermetic: mktemp repos, stub state dirs, no gh, no model. Set RSI_TEST_ONLY=<case> for one.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RSI="$(cd "$HERE/../.." && pwd)"
DS="$RSI/runtime/diff-size.sh"
LANE="$RSI/runtime/lane.sh"
MERGE="$RSI/runtime/merge.sh"
INGEST="$RSI/runtime/nas/ingest-nas.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ONLY="${RSI_TEST_ONLY:-}"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export RSI_STATE="$T/state"
GIT=/usr/bin/git
pass() { echo "PASS $*"; }
fail() { echo "FAIL ${RUN_NAME:+$RUN_NAME: }$*" >&2; exit 1; }
run() { if [ -n "$ONLY" ] && [ "$1" != "$ONLY" ]; then return 0; fi; RUN_NAME="$1"; "$1" || exit 1; pass "$1"; }

# mk_repo <dir> <added-lines> — `main` plus a `feat` commit appending N lines to a.go and
# rewriting web/dist/index.html (regenerated output the count must exclude).
mk_repo() {
  local d="$1" n="${2:-5}" i
  $GIT init -q -b main "$d" || fail "init $d"
  mkdir -p "$d/internal/x" "$d/web/dist"
  printf 'package x\n' > "$d/internal/x/a.go"
  echo v1 > "$d/web/dist/index.html"
  $GIT -C "$d" add -A && $GIT -C "$d" commit -qm base || fail "base commit"
  $GIT -C "$d" update-ref refs/remotes/origin/main HEAD
  $GIT -C "$d" checkout -q -b feat
  for i in $(seq "$n"); do echo "var v$i = $i" >> "$d/internal/x/a.go"; done
  echo v2 > "$d/web/dist/index.html"
  $GIT -C "$d" add -A && $GIT -C "$d" commit -qm feat || fail "feat commit"
}

# extract_between <file> <start-fixed> <end-fixed> <out> — the production lines verbatim from the
# start line up to (not including) the end line. The size decisions are top-level blocks inside
# merge.sh/ingest-nas.sh, so the tests run the extracted lines themselves: a mutant inside the
# block changes what the test observes instead of only what a grep finds.
extract_between() {
  awk -v s="$2" -v e="$3" 'index($0,s){on=1} on && index($0,e){exit} on{print}' "$1" > "$4"
}

test_diff_size_matches_merge_formula() {
  mk_repo "$T/r1" 7
  local want got
  want="$($GIT -C "$T/r1" diff --numstat origin/main...HEAD -- . ':!web/dist/index.html' ':!*package-lock.json' | awk '{s+=$1+$2} END{print s+0}')"
  got="$(bash "$DS" "$T/r1")"
  [ "$got" = "$want" ] || fail "formula: diff-size.sh=$got, inline formula=$want"
  [ "$got" = 7 ] || fail "formula: expected 7 (web/dist/index.html excluded), got $got"
  # and merge.sh no longer carries its own copy of the formula
  grep -q 'runtime/diff-size.sh" "$WT"' "$MERGE" \
    || fail "merge: SIZE is not computed by diff-size.sh"
  ! grep -q 'cap \${RSI_SIZE_CAP}' "$LANE" \
    || fail "lane: the followups printf would print a literal RSI_SIZE_CAP"
}

# Run merge.sh's real size decision (the shared-formula comment through the hold dispatch, just
# before step 3) on a worktree whose diff-size count is exactly what mk_repo produced. Host
# boundaries are stubbed and recorded: say/sendback, and redline_hold_decision (a different gate,
# covered by test-merge-ceo-ok.sh) clears. Prints CONTINUED when the block accepted the PR and
# nothing when the hold wrote its sendback and exited.
run_merge_size_block() { # <worktree> <waiver 0|1> <statedir>
  local wt="$1" waiver="$2" st="$3"
  mkdir -p "$st/merge"
  [ "$waiver" = 1 ] && : > "$st/merge/myslug.size-ok"
  (
    STATE="$st" SLUG=myslug ITEM=R-test N=1 WT="$wt" RSI_DIR="$RSI" GIT="$GIT"
    RSI_SIZE_CAP=1800 CH="internal/x/a.go" LANES_PY=/bin/false
    say() { echo "$*" >> "$st/say.log"; }
    sendback() { echo "$*" >> "$st/sendback.log"; }
    redline_hold_decision() { REDLINE_REASON=""; return 1; }
    . "$T/merge-size-block.sh"
    echo CONTINUED
  )
}

test_merge_size_decision_holds_1801() {
  mk_repo "$T/m1800" 1800
  mk_repo "$T/m1801" 1801
  extract_between "$MERGE" '# The one formula producers and this lane share' \
    '# 3. MANDATE 5 screenshots' "$T/merge-size-block.sh"
  [ -s "$T/merge-size-block.sh" ] || fail "merge: no size decision block extracted from merge.sh"
  local out st
  # 1800 is inside the cap: accepted, no sendback detail, no sendback call.
  st="$T/mst-ok"; out="$(run_merge_size_block "$T/m1800" 0 "$st")"
  case "$out" in *CONTINUED*) ;; *) fail "merge: 1800 lines was held ($(cat "$st/sendback.log" 2>/dev/null))";; esac
  [ ! -e "$st/merge/myslug.err" ] || fail "merge: 1800 lines wrote a sendback detail"
  [ ! -s "$st/sendback.log" ] || fail "merge: 1800 lines called sendback ($(cat "$st/sendback.log"))"
  # 1801 without the waiver: held through the size sendback before any gate slot.
  st="$T/mst-over"; out="$(run_merge_size_block "$T/m1801" 0 "$st")"
  case "$out" in *CONTINUED*) fail "merge: 1801 lines was accepted";; *) ;; esac
  grep -q '^diff is 1801 changed lines (>1800): split it$' "$st/merge/myslug.err" \
    || fail "merge: 1801-line hold detail is '$(cat "$st/merge/myslug.err" 2>/dev/null)'"
  grep -q 'hold-size' "$st/sendback.log" 2>/dev/null \
    || fail "merge: 1801 lines did not reach the hold-size sendback"
  # the same 1801 with the CEO waiver file: accepted, and the waiver is said out loud.
  st="$T/mst-waived"; out="$(run_merge_size_block "$T/m1801" 1 "$st")"
  case "$out" in *CONTINUED*) ;; *) fail "merge: waived 1801 lines was held";; esac
  grep -q 'CEO size waiver' "$st/say.log" 2>/dev/null \
    || fail "merge: waived 1801 lines did not report the CEO waiver"
  [ ! -e "$st/merge/myslug.err" ] || fail "merge: waived 1801 lines wrote a sendback detail"
}

test_lane_oversize_refuses_without_waiver() {
  mk_repo "$T/r2" 1900
  mk_repo "$T/r2-in-cap" 1200
  local out rc
  out="$(env -u RSI_SIZE_CAP bash "$LANE" --diff-size-check "$T/r2-in-cap" "$T/no-waiver" 2>&1)"; rc=$?
  [ $rc -eq 0 ] || fail "lane: 1200-line capability branch refused under the relaxed cap ($out)"
  out="$(env -u RSI_SIZE_CAP bash "$LANE" --diff-size-check "$T/r2" "$T/no-waiver" 2>&1)"; rc=$?
  [ $rc -ne 0 ] || fail "lane: oversize branch accepted ($out)"
  case "$out" in *"OVERSIZE 1900"*) ;; *) fail "lane: verdict '$out', want OVERSIZE 1900";; esac
  : > "$T/waiver"
  out="$(bash "$LANE" --diff-size-check "$T/r2" "$T/waiver" 2>&1)"; rc=$?
  [ $rc -eq 0 ] || fail "lane: waived oversize refused ($out)"
  case "$out" in OK*) ;; *) fail "lane: waived verdict '$out', want OK";; esac
  # the run path calls the same seam before the push, not after it
  local size_ln push_ln
  size_ln="$(grep -n '"\$SELF" --diff-size-check' "$LANE" | head -1 | cut -d: -f1)"
  push_ln="$(grep -n 'git_push_retry' "$LANE" | tail -1 | cut -d: -f1)"
  [ -n "$size_ln" ] && [ -n "$push_ln" ] && [ "$size_ln" -lt "$push_ln" ] \
    || fail "lane wiring: oversize check (line $size_ln) is not before the push (line $push_ln)"
}

# Run ingest-nas.sh's real size gate (the comment through the block that holds and continues) on a
# worktree whose diff-size count is exactly what mk_repo produced. hold_oversize is the production
# function; only the host boundary (mark_remote/ack/with_timeout) is stubbed. PRN=1 keeps the
# waiver-push path out of the test. Prints CONTINUED when the gate let the result through.
run_ingest_size_block() { # <worktree> <waiver 0|1> <statedir> <jobdir>
  local wt="$1" waiver="$2" st="$3" j="$4"
  mkdir -p "$st/merge" "$j"
  [ "$waiver" = 1 ] && : > "$st/merge/myslug.size-ok"
  (
    STATE="$st" SLUG=myslug ITEM=R-test J="$j" WT="$wt" RSI_DIR="$RSI" GIT="$GIT"
    RSI_SIZE_CAP=1800 PRN=1 CTRL="$T/ctrl" GH_REPO="x/y" BR=rsi/myslug REF=refs/nas/myslug
    PUSH_NOTE="" IDENT=x ACK_KEY=x
    with_timeout() { shift; "$@"; }
    mark_remote() { echo "$*" >> "$st/mark.log"; }
    ack() { :; }
    . "$T/hold.sh"
    for _ in 1; do
      . "$T/ingest-size-block.sh"
      echo CONTINUED
    done
  )
}

test_ingest_holds_oversize() {
  mk_repo "$T/i1800" 1800
  mk_repo "$T/i1801" 1801
  # The hold writer is the same shape as hold_claim: hold file + needs-ceo line, no publish.
  sed -n '/^hold_oversize()/,/^}/p' "$INGEST" > "$T/hold.sh"
  [ -s "$T/hold.sh" ] || fail "ingest: no hold_oversize function"
  # The gate block itself, verbatim: its condition, the hold call and the `continue` that skips
  # publishing all execute; a mutant that disables the hold makes the 1801 case publish.
  extract_between "$INGEST" "# The merge lane's 1800-line cap, held before the heavy self-check" \
    '  SC="green"' "$T/ingest-size-block.sh"
  [ -s "$T/ingest-size-block.sh" ] || fail "ingest: no size gate block extracted from ingest-nas.sh"
  local out st
  # 1800 is inside the cap: the gate falls through to the publish/self-check path.
  st="$T/ist-ok"; out="$(run_ingest_size_block "$T/i1800" 0 "$st" "$T/j1")"
  case "$out" in *CONTINUED*) ;; *) fail "ingest: 1800 lines was held ($(cat "$st/nas/hold/myslug.md" 2>/dev/null))";; esac
  [ ! -e "$st/nas/hold/myslug.md" ] || fail "ingest: 1800 lines wrote a hold record"
  if grep -q 'held.*oversize' "$st/needs-ceo.md" 2>/dev/null; then fail "ingest: 1800 lines wrote a needs-ceo hold line"; fi
  # 1801 without the waiver: held before publishing, with the real hold record.
  st="$T/ist-over"; out="$(run_ingest_size_block "$T/i1801" 0 "$st" "$T/j2")"
  case "$out" in *CONTINUED*) fail "ingest: 1801 lines was published";; *) ;; esac
  [ -s "$st/nas/hold/myslug.md" ] || fail "ingest: 1801 lines wrote no hold record"
  grep -q 'held: oversize (1801 changed lines, cap 1800)' "$st/nas/hold/myslug.md" \
    || fail "ingest: hold record is '$(head -1 "$st/nas/hold/myslug.md" 2>/dev/null)'"
  grep -q 'held.*oversize' "$st/needs-ceo.md" 2>/dev/null \
    || fail "ingest: 1801 lines wrote no needs-ceo hold line"
  # the same 1801 with the CEO waiver file: published, no hold record.
  st="$T/ist-waived"; out="$(run_ingest_size_block "$T/i1801" 1 "$st" "$T/j3")"
  case "$out" in *CONTINUED*) ;; *) fail "ingest: waived 1801 lines was held";; esac
  [ ! -e "$st/nas/hold/myslug.md" ] || fail "ingest: waived 1801 lines wrote a hold record"
  # the oversize gate runs before the publish push (the last $REF push in the loop body)
  local gate_ln pub_ln
  gate_ln="$(grep -n 'hold_oversize "' "$INGEST" | head -1 | cut -d: -f1)"
  pub_ln="$(grep -n 'push -q origin "$REF:refs/heads/$BR"' "$INGEST" | tail -1 | cut -d: -f1)"
  [ -n "$gate_ln" ] && [ -n "$pub_ln" ] && [ "$gate_ln" -lt "$pub_ln" ] \
    || fail "ingest wiring: oversize hold (line $gate_ln) is not before the publish push (line $pub_ln)"
}


test_nas_worker_contract_uses_relaxed_cap() {
  # Execute the real NAS lane far enough to produce its worker prompt: fake only the host
  # boundary (base picker, timeout, claude), not the contract generation under test.
  local root="$T/nas-contract" slug=capproof prompt rc
  mkdir -p "$root/bl" "$root/bin" "$root/work/jobs/$slug" "$root/src/rsi/runtime"
  (
    cd "$root/src" || exit 1
    $GIT init -q -b main .
    printf '#!/bin/sh\nexit 0\n' > rsi/runtime/commit-leftovers.sh
    chmod +x rsi/runtime/commit-leftovers.sh
    $GIT add -A && $GIT commit -qm base
  ) || fail "nas-contract: could not create source repo"
  $GIT clone -q --bare "$root/src" "$root/work/openkin.git" || fail "nas-contract: bare clone failed"
  printf '#!/bin/sh\necho refs/heads/main\n' > "$root/bl/nas-base.sh"
  chmod +x "$root/bl/nas-base.sh"
  : > "$root/bl/claude-env.sh"
  cat > "$root/bin/timeout" <<'SH'
#!/bin/sh
while [ $# -gt 0 ]; do
  case "$1" in
    --*) shift ;;
    *[!0-9]*) break ;;
    *) shift; break ;;
  esac
done
exec "$@"
SH
  cat > "$root/bin/claude" <<'SH'
#!/bin/sh
echo captured > generated.txt
git add generated.txt
git commit -qm 'test: generated'
SH
  chmod +x "$root/bin/timeout" "$root/bin/claude"
  cat > "$root/work/jobs/$slug/job.json" <<'JSON'
{"paths":["x"],"item":"R-test","brief":"test brief"}
JSON
  NAS_LANE_BL="$root/bl" NAS_LANE_WORK="$root/work" PATH="$root/bin:$PATH" \
    bash "$RSI/runtime/nas/nas-side/nas-lane.sh" "$slug" >"$root/stdout" 2>&1; rc=$?
  if [ $rc -ne 0 ]; then
    cat "$root/work/logs/$slug.log" 2>/dev/null >&2
    fail "nas-contract: nas-lane.sh exited $rc"
  fi
  prompt="$root/work/jobs/$slug/worker-prompt.md"
  [ -s "$prompt" ] || fail "nas-contract: no worker prompt generated"
  grep -Fq 'Size: target ≤1200 changed lines, hard cap 1800' "$prompt" \
    || fail "nas-contract: prompt does not carry the 1200/1800 envelope"
  grep -Fq 'do not split merely to make the diff small' "$prompt" \
    || fail "nas-contract: prompt does not forbid fragmentation inside the cap"
  ! grep -Fq 'target ≤800 changed lines, hard cap 1000' "$prompt" \
    || fail "nas-contract: prompt still carries the old 800/1000 envelope"
}

run test_diff_size_matches_merge_formula
run test_merge_size_decision_holds_1801
run test_lane_oversize_refuses_without_waiver
run test_ingest_holds_oversize
run test_nas_worker_contract_uses_relaxed_cap
echo ALL-PASS

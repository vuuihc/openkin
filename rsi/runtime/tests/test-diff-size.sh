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
#   (c) ingest-nas.sh's hold_oversize writes the same hold record the claim-check hold writes,
#       and the oversize gate sits before the publish push.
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
fail() { echo "FAIL $*" >&2; exit 1; }
run() { if [ -n "$ONLY" ] && [ "$1" != "$ONLY" ]; then return 0; fi; "$1" || exit 1; pass "$1"; }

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
  grep -q 'if \[ "\$SIZE" -gt "\$RSI_SIZE_CAP" \]; then' "$MERGE" \
    || fail "merge: the hard cap does not use RSI_SIZE_CAP"
  ! grep -q 'cap \${RSI_SIZE_CAP}' "$LANE" \
    || fail "lane: the followups printf would print a literal RSI_SIZE_CAP"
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

test_ingest_holds_oversize() {
  # The hold writer is the same shape as hold_claim: hold file + needs-ceo line, no publish.
  sed -n '/^hold_oversize()/,/^}/p' "$INGEST" > "$T/hold.sh"
  [ -s "$T/hold.sh" ] || fail "ingest: no hold_oversize function"
  mkdir -p "$T/j"; : > "$T/j/pr-body.md"
  (
    . "$T/hold.sh"
    STATE="$T/st"; CTRL="$T/ctrl"; GH_REPO="x/y"; RSI_SIZE_CAP=1800
    hold_oversize myslug R-test "$T/j" 1900 "" "branch push ok"
    [ -s "$STATE/nas/hold/myslug.md" ] || exit 1
    grep -q 'oversize' "$STATE/nas/hold/myslug.md" || exit 1
    grep -q 'held.*oversize' "$STATE/needs-ceo.md" || exit 1
  ) || fail "ingest: hold_oversize did not write the hold record"
  # the oversize gate runs before the publish push (the last $REF push in the loop body)
  local gate_ln pub_ln
  gate_ln="$(grep -n 'hold_oversize "' "$INGEST" | head -1 | cut -d: -f1)"
  pub_ln="$(grep -n 'push -q origin "$REF:refs/heads/$BR"' "$INGEST" | tail -1 | cut -d: -f1)"
  [ -n "$gate_ln" ] && [ -n "$pub_ln" ] && [ "$gate_ln" -lt "$pub_ln" ] \
    || fail "ingest wiring: oversize hold (line $gate_ln) is not before the publish push (line $pub_ln)"
  grep -q '"\$NAS_SIZE" -gt "\$RSI_SIZE_CAP"' "$INGEST" \
    || fail "ingest: the gate does not use the shared size cap"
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
run test_lane_oversize_refuses_without_waiver
run test_ingest_holds_oversize
run test_nas_worker_contract_uses_relaxed_cap
echo ALL-PASS

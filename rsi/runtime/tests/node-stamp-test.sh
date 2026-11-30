#!/bin/bash
# node-stamp-test.sh — R-node-stamp: the one predicate for "this install matches its lockfile",
# and the three call sites that must repair before they compile.
#
#   bash rsi/runtime/tests/node-stamp-test.sh
#
# Self-contained: no network, no real npm (a stub is substituted through RSI_NPM), no model,
# no Chrome, no daemon. One `ok "name"` line per case; exits non-zero if any case fails.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
RT="$(cd "$HERE/.." && pwd)"
fail=0
ok() { printf 'ok   %s\n' "$*"; }
bad() { printf 'FAIL %s\n' "$*"; fail=1; }

T="$(mktemp -d "${TMPDIR:-/tmp}/node-stamp-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT

if [ ! -f "$RT/node-stamp.sh" ]; then
  bad "rsi/runtime/node-stamp.sh is missing: the predicate every repair depends on does not exist"
  echo "node-stamp-test: FAILED"
  exit 1
fi
# shellcheck source=../node-stamp.sh
. "$RT/node-stamp.sh"

sha() { shasum -a 256 "$1/package-lock.json" | cut -d' ' -f1; }
fixture() { # <pkg-dir> — a package dir with a lockfile and an install directory
  mkdir -p "$1/node_modules/.bin"
  printf '{"name":"fixture","lockfileVersion":3}\n' > "$1/package-lock.json"
}
listing() { ( cd "$1" && find node_modules | sort | shasum -a 256 | cut -d' ' -f1 ); }

# --- the predicate -------------------------------------------------------------------------
mkdir -p "$T/absent"
printf '{"name":"fixture","lockfileVersion":3}\n' > "$T/absent/package-lock.json"
out="$(node_stamp_state "$T/absent")"
if [ "$out" = absent ]; then ok "absent when node_modules is missing"; else bad "absent when node_modules is missing (got '$out')"; fi

# A link to a perfectly valid install is still not ours: installing through it writes into
# another worktree, and reading it compiles against a tree this one does not own.
fixture "$T/donor2"
node_stamp_mark "$T/donor2"
mkdir -p "$T/link2"
printf '{"name":"fixture","lockfileVersion":3}\n' > "$T/link2/package-lock.json"
ln -s "$T/donor2/node_modules" "$T/link2/node_modules"
out="$(node_stamp_state "$T/link2")"
if [ "$out" = symlink ]; then ok "a symlink is never fresh"; else bad "a symlink is never fresh (got '$out')"; fi

fixture "$T/nomark3"
out="$(node_stamp_state "$T/nomark3")"
if [ "$out" = stale ]; then ok "a missing marker is stale"; else bad "a missing marker is stale (got '$out')"; fi

# One dependency bump rewrites package-lock.json; every install made before it is stale at once.
fixture "$T/moved4"
node_stamp_mark "$T/moved4"
before="$(node_stamp_state "$T/moved4")"
printf '{"name":"fixture","lockfileVersion":3,"packages":{"x":{}}}\n' > "$T/moved4/package-lock.json"
out="$(node_stamp_state "$T/moved4")"
if [ "$before" = fresh ] && [ "$out" = stale ]; then ok "a marker that no longer matches the lockfile is stale"; else bad "a marker that no longer matches the lockfile is stale (before '$before', after '$out')"; fi

fixture "$T/fresh5"
node_stamp_mark "$T/fresh5"
out="$(node_stamp_state "$T/fresh5")"
if [ "$out" = fresh ]; then ok "a matching marker is fresh"; else bad "a matching marker is fresh (got '$out')"; fi

fixture "$T/garbage"
printf 'not-a-sha\n' > "$T/garbage/node_modules/.kin-lock-sha"
out="$(node_stamp_state "$T/garbage")"
if [ "$out" = stale ]; then ok "garbage in the marker is stale"; else bad "garbage in the marker is stale (got '$out')"; fi

# The marker is the only write path; it must refuse a link rather than stamp another tree's install.
fixture "$T/donor9"
node_stamp_mark "$T/donor9"
mkdir -p "$T/marklink9"
printf '{"name":"fixture","lockfileVersion":3}\n' > "$T/marklink9/package-lock.json"
ln -s "$T/donor9/node_modules" "$T/marklink9/node_modules"
donor9_before="$(sha "$T/donor9")"
if ! node_stamp_mark "$T/marklink9" && [ "$(sha "$T/donor9")" = "$donor9_before" ]; then
  ok "mark refuses to write through a symlink"
else
  bad "mark refuses to write through a symlink"
fi

# --- the repair call sites -----------------------------------------------------------------
# A stub stands in for `npm ci`: it records its argv and performs the install in the current
# package dir, exactly where a real npm would run.
STUB="$T/npm-stub.sh"
cat > "$STUB" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "$NODE_STAMP_STUB_LOG"
mkdir -p node_modules/.bin
if [ -f package-lock.json ]; then
  : # node_stamp_mark, not npm, records a successful install
else
  mkdir -p node_modules/jest/bin
  printf '#!/bin/sh\nexit 0\n' > node_modules/jest/bin/jest.js
  chmod +x node_modules/jest/bin/jest.js
  ln -sf ../jest/bin/jest.js node_modules/.bin/jest
fi
STUB
chmod +x "$STUB"

# prep: a symlinked tree becomes a private install, and the old link target is not touched.
H6="$T/home6"; C6="$T/ctrl6"; WT6="$H6/.kin/worktrees/rsi-t"
mkdir -p "$WT6/ui" "$C6/rsi"
printf '{"name":"ui","lockfileVersion":3}\n' > "$WT6/ui/package-lock.json"
fixture "$T/donor6"
node_stamp_mark "$T/donor6"
ln -s "$T/donor6/node_modules" "$WT6/ui/node_modules"
donor_listing="$(listing "$T/donor6")"
donor_sha="$(sha "$T/donor6")"
LOG6="$T/npm6.log"
HOME="$H6" RSI_CTRL="$C6" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$LOG6" \
  bash "$RT/prep-worktree.sh" "$WT6" > "$T/prep6.out" 2>&1
rc6=$?
calls6=0
[ -f "$LOG6" ] && calls6="$(wc -l < "$LOG6" | tr -d ' ')"
if [ $rc6 -eq 0 ] && [ ! -L "$WT6/ui/node_modules" ] && [ -d "$WT6/ui/node_modules" ] &&
  [ "$calls6" = 1 ] && grep -q '^ci' "$LOG6" 2>/dev/null &&
  [ "$(node_stamp_state "$WT6/ui")" = fresh ] &&
  [ "$(listing "$T/donor6")" = "$donor_listing" ] && [ "$(sha "$T/donor6")" = "$donor_sha" ]; then
  ok "prep replaces a symlink with a private install"
else
  bad "prep replaces a symlink with a private install (rc=$rc6 npm-calls=$calls6 state=$(node_stamp_state "$WT6/ui") donor-intact=$([ "$(listing "$T/donor6")" = "$donor_listing" ] && echo yes || echo no))"
fi

# prep: a fresh tree costs nothing — no install, no clone, no stamp rewrite.
H7="$T/home7"; C7="$T/ctrl7"; WT7="$H7/.kin/worktrees/rsi-t"
mkdir -p "$WT7/ui" "$C7/rsi"
printf '{"name":"ui","lockfileVersion":3}\n' > "$WT7/ui/package-lock.json"
mkdir -p "$WT7/ui/node_modules/.bin"
node_stamp_mark "$WT7/ui"
LOG7="$T/npm7.log"
HOME="$H7" RSI_CTRL="$C7" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$LOG7" \
  bash "$RT/prep-worktree.sh" "$WT7" > "$T/prep7.out" 2>&1
rc7=$?
if [ $rc7 -eq 0 ] && [ ! -e "$LOG7" ] && [ "$(node_stamp_state "$WT7/ui")" = fresh ]; then
  ok "prep leaves a fresh tree alone"
else
  bad "prep leaves a fresh tree alone (rc=$rc7 npm-log=$([ -e "$LOG7" ] && echo present || echo absent) state=$(node_stamp_state "$WT7/ui"))"
fi

# prep: a real install made before the current lockfile is stale, not "installed" — repair it.
H8="$T/home8"; C8="$T/ctrl8"; WT8="$H8/.kin/worktrees/rsi-t"
mkdir -p "$WT8/ui" "$C8/rsi"
printf '{"name":"ui","lockfileVersion":3}\n' > "$WT8/ui/package-lock.json"
fixture "$WT8/ui"
node_stamp_mark "$WT8/ui"
printf '{"name":"ui","lockfileVersion":3,"packages":{"x":{}}}\n' > "$WT8/ui/package-lock.json"
LOG8="$T/npm8.log"
HOME="$H8" RSI_CTRL="$C8" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$LOG8" \
  bash "$RT/prep-worktree.sh" "$WT8" > "$T/prep8.out" 2>&1
rc8=$?
calls8=0
[ -f "$LOG8" ] && calls8="$(wc -l < "$LOG8" | tr -d ' ')"
if [ $rc8 -eq 0 ] && [ "$calls8" = 1 ] && grep -q '^ci' "$LOG8" 2>/dev/null &&
  [ "$(node_stamp_state "$WT8/ui")" = fresh ]; then
  ok "prep repairs a real install that predates the lockfile"
else
  bad "prep repairs a real install that predates the lockfile (rc=$rc8 npm-calls=$calls8 state=$(node_stamp_state "$WT8/ui"))"
fi

# prep: an absent target clones a fresh, lock-identical donor instead of running npm ci.
H9="$T/home9"; C9="$T/ctrl9"; D9="$H9/.kin/worktrees/rsi-donor"; WT9="$H9/.kin/worktrees/rsi-t"
mkdir -p "$D9/ui" "$WT9/ui" "$C9/rsi"
fixture "$D9/ui"
cp "$D9/ui/package-lock.json" "$WT9/ui/package-lock.json"   # identical lock, absent target
node_stamp_mark "$D9/ui"
LOG9="$T/npm9.log"
HOME="$H9" RSI_CTRL="$C9" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$LOG9" \
  bash "$RT/prep-worktree.sh" "$WT9" > "$T/prep9.out" 2>&1
rc9=$?
if [ $rc9 -eq 0 ] && [ ! -e "$LOG9" ] && [ -d "$WT9/ui/node_modules/.bin" ] &&
  [ "$(node_stamp_state "$WT9/ui")" = fresh ]; then
  ok "prep clones a fresh lock-identical donor instead of installing"
else
  bad "prep clones a fresh lock-identical donor instead of installing (rc=$rc9 npm-log=$([ -e "$LOG9" ] && echo present || echo absent) state=$(node_stamp_state "$WT9/ui"))"
fi

# prep: a donor with an identical lockfile but no stamp is stale — never clone it; install in the
# target and leave the donor's tree untouched.
H10="$T/home10"; C10="$T/ctrl10"; D10="$H10/.kin/worktrees/rsi-donor"; WT10="$H10/.kin/worktrees/rsi-t"
mkdir -p "$D10/ui" "$WT10/ui" "$C10/rsi"
fixture "$D10/ui"          # a real install, never stamped: stale although the lock matches
cp "$D10/ui/package-lock.json" "$WT10/ui/package-lock.json"
donor10_listing="$(listing "$D10/ui")"
donor10_sha="$(sha "$D10/ui")"
LOG10="$T/npm10.log"
HOME="$H10" RSI_CTRL="$C10" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$LOG10" \
  bash "$RT/prep-worktree.sh" "$WT10" > "$T/prep10.out" 2>&1
rc10=$?
calls10=0
[ -f "$LOG10" ] && calls10="$(wc -l < "$LOG10" | tr -d ' ')"
if [ $rc10 -eq 0 ] && [ "$calls10" = 1 ] && [ "$(node_stamp_state "$WT10/ui")" = fresh ] &&
  [ "$(listing "$D10/ui")" = "$donor10_listing" ] && [ "$(sha "$D10/ui")" = "$donor10_sha" ]; then
  ok "prep skips a stale lock-identical donor and installs in the target"
else
  bad "prep skips a stale lock-identical donor and installs in the target (rc=$rc10 npm-calls=$calls10 state=$(node_stamp_state "$WT10/ui") donor-intact=$([ "$(listing "$D10/ui")" = "$donor10_listing" ] && echo yes || echo no))"
fi

# --- manifest-mode RN installs (cases 11–15) -------------------------------------------------
manifest_fixture() {
  mkdir -p "$1/node_modules/.bin"
  printf '{"name":"rn-fixture","private":true}\n' > "$1/package.json"
}
pkg_sha() { git hash-object "$1/package.json"; }
tree_sha() { ( cd "$1" && find node_modules -type f -exec shasum -a 256 {} \; | sort | shasum -a 256 | cut -d' ' -f1 ); }

# 11: the existing gate's git-blob stamp must be accepted, then invalidated by a manifest edit.
manifest_fixture "$T/manifest11"
pkg_sha "$T/manifest11" > "$T/manifest11/node_modules/.kin-pkg-sha"
before11="$(node_stamp_state "$T/manifest11")"
printf '{"name":"rn-fixture","private":true,"version":"2.0.0"}\n' > "$T/manifest11/package.json"
after11="$(node_stamp_state "$T/manifest11")"
if [ "$before11" = fresh ] && [ "$after11" = stale ]; then
  ok "case 11 manifest stamp is fresh until package.json changes"
else
  bad "case 11 manifest stamp is fresh until package.json changes (before=$before11 after=$after11)"
fi

for marker in '' garbage; do
  printf '%s\n' "$marker" > "$T/manifest11/node_modules/.kin-pkg-sha"
  if [ "$(node_stamp_state "$T/manifest11")" = stale ]; then
    ok "manifest marker '${marker:-empty}' is stale"
  else
    bad "manifest marker '${marker:-empty}' is stale"
  fi
done
printf '{"name":"ignored-until-lock-changes"}\n' > "$T/fresh5/package.json"
if [ "$(node_stamp_state "$T/fresh5")" = fresh ]; then
  ok "a lockfile still takes precedence over package.json"
else
  bad "a lockfile still takes precedence over package.json"
fi

# 12–14: fresh, linked and dangling RN lanes all end with an install they own.
for case_id in 12 13 14; do
  hn="$T/home$case_id"; cn="$T/ctrl$case_id"; wn="$hn/.kin/worktrees/rsi-t"
  pn="$wn/mobile-rn"; dn="$T/donor$case_id"; logn="$T/npm$case_id.log"
  mkdir -p "$pn" "$cn/rsi"
  printf '{"name":"rn-fixture","private":true}\n' > "$pn/package.json"
  if [ "$case_id" != 12 ]; then
    manifest_fixture "$dn"
    pkg_sha "$dn" > "$dn/node_modules/.kin-pkg-sha"
    printf 'donor stays untouched\n' > "$dn/node_modules/sentinel"
    ln -s "$dn/node_modules" "$pn/node_modules"
    donor_list="$(listing "$dn")"; donor_hash="$(tree_sha "$dn")"; donor_pkg="$(pkg_sha "$dn")"
    [ "$case_id" = 14 ] && rm -rf "$dn"
  fi
  HOME="$hn" RSI_CTRL="$cn" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$logn" \
    bash "$RT/prep-worktree.sh" "$wn" > "$T/prep$case_id.out" 2>&1
  rcn=$?; callsn=0
  [ -f "$logn" ] && callsn="$(wc -l < "$logn" | tr -d ' ')"
  case "$case_id" in
    12) label="case 12 prep installs mobile-rn without a lockfile" ;;
    13) label="case 13 prep replaces an RN symlink without changing its donor" ;;
    14) label="case 14 prep repairs a dangling RN link with a local jest" ;;
  esac
  intact=yes
  if [ "$case_id" = 14 ] && [ -e "$dn" ]; then intact=no; fi
  if [ "$case_id" = 13 ]; then
    [ "$(listing "$dn")" = "$donor_list" ] && [ "$(tree_sha "$dn")" = "$donor_hash" ] &&
      [ "$(pkg_sha "$dn")" = "$donor_pkg" ] || intact=no
  fi
  if [ "$rcn" -eq 0 ] && [ "$callsn" = 1 ] &&
    grep -q '^install --no-package-lock ' "$logn" 2>/dev/null &&
    [ ! -L "$pn/node_modules" ] && [ -d "$pn/node_modules" ] &&
    [ "$(node_stamp_state "$pn")" = fresh ] && [ "$intact" = yes ] &&
    [ -x "$pn/node_modules/.bin/jest" ] &&
    [ "$(cd "$pn/node_modules/.bin/.." && pwd -P)" = "$(cd "$pn" && pwd -P)/node_modules" ] &&
    [ "$(readlink "$pn/node_modules/.bin/jest")" = ../jest/bin/jest.js ]; then
    ok "$label"
  else
    bad "$label (rc=$rcn npm-calls=$callsn state=$(node_stamp_state "$pn") donor-intact=$intact)"
  fi
done

# 15: execute the real gate job, not a text assertion about its helper call.
G15="$T/gate15"; P15="$G15/mobile-rn"; D15="$T/donor15"
mkdir -p "$G15/rsi/runtime" "$T/bin15"
cp "$RT/node-stamp.sh" "$G15/rsi/runtime/"
manifest_fixture "$D15"
pkg_sha "$D15" > "$D15/node_modules/.kin-pkg-sha"
printf 'gate must leave this alone\n' > "$D15/node_modules/sentinel"
mkdir -p "$P15"
cp "$D15/package.json" "$P15/package.json"
ln -s "$D15/node_modules" "$P15/node_modules"
donor15_list="$(listing "$D15")"; donor15_hash="$(tree_sha "$D15")"
ln -s "$STUB" "$T/bin15/npm"
cat > "$T/bin15/npx" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "$NODE_STAMP_NPX_LOG"
STUB
chmod +x "$T/bin15/npx"
job_body="$(awk '/^job_mobile_rn\(\)/,/^}/' "$RT/../../scripts/check.sh")"
run_gate15() {
  PATH="$T/bin15:$PATH" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$T/npm15.log" NODE_STAMP_NPX_LOG="$T/npx15.log" \
    bash -c 'set -uo pipefail; cd "$1" || exit 1; ROOT="$PWD"; eval "$2"; job_mobile_rn' _ "$G15" "$job_body"
}
run_gate15 > "$T/gate15.out" 2>&1
rc15=$?
if [ "$rc15" -eq 0 ] && [ ! -L "$P15/node_modules" ] && [ -d "$P15/node_modules" ] &&
  [ "$(listing "$D15")" = "$donor15_list" ] && [ "$(tree_sha "$D15")" = "$donor15_hash" ] &&
  grep -q '^install --no-package-lock ' "$T/npm15.log" 2>/dev/null &&
  [ "$(cat "$P15/node_modules/.kin-pkg-sha" 2>/dev/null)" = "$(pkg_sha "$P15")" ] &&
  [ "$(cat "$T/npx15.log" 2>/dev/null)" = "$(printf 'tsc --noEmit\njest --ci')" ]; then
  ok "case 15 gate repairs the RN symlink without writing into its donor"
else
  bad "case 15 gate repairs the RN symlink without writing into its donor (rc=$rc15)"
fi

# A stale donor reproduces the original write-through failure, in addition to the fresh link.
GS15="$T/gate15-stale"; PS15="$GS15/mobile-rn"; DS15="$T/donor15-stale"
mkdir -p "$GS15/rsi/runtime" "$PS15"
cp "$RT/node-stamp.sh" "$GS15/rsi/runtime/"
manifest_fixture "$DS15"
printf 'stale donor must stay untouched\n' > "$DS15/node_modules/sentinel"
cp "$DS15/package.json" "$PS15/package.json"
ln -s "$DS15/node_modules" "$PS15/node_modules"
ds15_list="$(listing "$DS15")"; ds15_hash="$(tree_sha "$DS15")"
PATH="$T/bin15:$PATH" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$T/npm15-stale.log" NODE_STAMP_NPX_LOG="$T/npx15-stale.log" \
  bash -c 'set -uo pipefail; cd "$1" || exit 1; ROOT="$PWD"; eval "$2"; job_mobile_rn' _ "$GS15" "$job_body" > "$T/gate15-stale.out" 2>&1
rcs15=$?
if [ "$rcs15" -eq 0 ] && [ ! -L "$PS15/node_modules" ] && [ -d "$PS15/node_modules" ] &&
  [ "$(listing "$DS15")" = "$ds15_list" ] && [ "$(tree_sha "$DS15")" = "$ds15_hash" ] &&
  [ "$(node_stamp_state "$PS15")" = fresh ] && grep -q '^install --no-package-lock ' "$T/npm15-stale.log" 2>/dev/null; then
  ok "gate replaces a stale RN symlink without installing through its donor"
else
  bad "gate replaces a stale RN symlink without installing through its donor"
fi

# A repeat gate skips installation; changing package.json causes exactly one repair.
run_gate15 >> "$T/gate15.out" 2>&1
repeat15=$?
calls15=0
[ -f "$T/npm15.log" ] && calls15="$(wc -l < "$T/npm15.log" | tr -d ' ')"
printf '{"name":"rn-fixture","version":"2.0.0"}\n' > "$P15/package.json"
run_gate15 >> "$T/gate15.out" 2>&1
changed15=$?
changed_calls15=0
[ -f "$T/npm15.log" ] && changed_calls15="$(wc -l < "$T/npm15.log" | tr -d ' ')"
if [ "$repeat15" -eq 0 ] && [ "$changed15" -eq 0 ] && [ "$calls15" = 1 ] && [ "$changed_calls15" = 2 ] &&
  [ "$(node_stamp_state "$P15")" = fresh ]; then
  ok "gate skips a fresh manifest install and repairs a changed manifest"
else
  bad "gate skips a fresh manifest install and repairs a changed manifest"
fi

# Failed repair must stop the real job before typecheck/Jest and leave its old stamp stale.
cat > "$T/failing-npm" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >> "$NODE_STAMP_STUB_LOG"
exit 17
STUB
chmod +x "$T/failing-npm"
old_stamp15="$(cat "$P15/node_modules/.kin-pkg-sha" 2>/dev/null)"
old_npx15="$(cat "$T/npx15.log")"
printf '{"name":"rn-fixture","version":"3.0.0"}\n' > "$P15/package.json"
PATH="$T/bin15:$PATH" RSI_NPM="$T/failing-npm" NODE_STAMP_STUB_LOG="$T/npm15-fail.log" NODE_STAMP_NPX_LOG="$T/npx15.log" \
  bash -c 'set -uo pipefail; cd "$1" || exit 1; ROOT="$PWD"; eval "$2"; job_mobile_rn' _ "$G15" "$job_body" > "$T/gate15-fail.out" 2>&1
failed15=$?
if [ "$failed15" -ne 0 ] && [ "$(cat "$T/npx15.log")" = "$old_npx15" ] &&
  [ "$(cat "$P15/node_modules/.kin-pkg-sha" 2>/dev/null)" = "$old_stamp15" ] &&
  [ "$(node_stamp_state "$P15")" = stale ] && [ -s "$T/npm15-fail.log" ]; then
  ok "gate stops before compilation when RN installation fails"
else
  bad "gate stops before compilation when RN installation fails"
fi

# 16: only a stamped, matching manifest donor is eligible for a private clone.
for donor_mode in matching unstamped stale different locked; do
  hn="$T/donor-home-$donor_mode"; cn="$T/donor-ctrl-$donor_mode"
  wn="$hn/.kin/worktrees/rsi-t"; dn="$hn/.kin/worktrees/rsi-donor/mobile-rn"
  pn="$wn/mobile-rn"; logn="$T/donor-$donor_mode.log"
  manifest_fixture "$dn"
  mkdir -p "$pn" "$cn/rsi"
  cp "$dn/package.json" "$pn/package.json"
  printf 'clone evidence\n' > "$dn/node_modules/from-donor"
  [ "$donor_mode" != unstamped ] && pkg_sha "$dn" > "$dn/node_modules/.kin-pkg-sha"
  case "$donor_mode" in
    stale) printf 'old-manifest\n' > "$dn/node_modules/.kin-pkg-sha" ;;
    different) printf '{"name":"other"}\n' > "$dn/package.json"; pkg_sha "$dn" > "$dn/node_modules/.kin-pkg-sha" ;;
    locked) fixture "$dn"; node_stamp_mark "$dn" ;;
  esac
  donor_list="$(listing "$dn")"; donor_hash="$(tree_sha "$dn")"
  HOME="$hn" RSI_CTRL="$cn" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$logn" \
    bash "$RT/prep-worktree.sh" "$wn" > "$T/donor-$donor_mode.out" 2>&1
  rcn=$?; callsn=0; expected=1
  [ -f "$logn" ] && callsn="$(wc -l < "$logn" | tr -d ' ')"
  [ "$donor_mode" = matching ] && expected=0
  clone_ok=yes
  if [ "$donor_mode" = matching ]; then
    [ -f "$pn/node_modules/from-donor" ] || clone_ok=no
  else
    [ ! -e "$pn/node_modules/from-donor" ] || clone_ok=no
  fi
  if [ "$rcn" -eq 0 ] && [ "$callsn" = "$expected" ] && [ "$clone_ok" = yes ] &&
    [ ! -L "$pn/node_modules" ] && [ "$(node_stamp_state "$pn")" = fresh ] &&
    [ "$(listing "$dn")" = "$donor_list" ] && [ "$(tree_sha "$dn")" = "$donor_hash" ]; then
    ok "manifest donor $donor_mode obeys freshness and hash checks"
  else
    bad "manifest donor $donor_mode obeys freshness and hash checks (rc=$rcn calls=$callsn expected=$expected)"
  fi
done

# 17: manifest fallback is RN-only in prep; UI and desktop keep their lockfile guard.
H17="$T/home17"; C17="$T/ctrl17"; W17="$H17/.kin/worktrees/rsi-t"
mkdir -p "$C17/rsi"
for sub17 in ui desktop; do manifest_fixture "$W17/$sub17"; done
HOME="$H17" RSI_CTRL="$C17" RSI_NPM="$STUB" NODE_STAMP_STUB_LOG="$T/npm17.log" \
  bash "$RT/prep-worktree.sh" "$W17" > "$T/prep17.out" 2>&1
rc17=$?
if [ "$rc17" -eq 0 ] && [ ! -e "$T/npm17.log" ] &&
  [ "$(node_stamp_state "$W17/ui")" = stale ] && [ "$(node_stamp_state "$W17/desktop")" = stale ]; then
  ok "prep skips lockless UI and desktop packages"
else
  bad "prep skips lockless UI and desktop packages"
fi

# The gate must repair before the first console compile, and the old `-d` test must be gone:
# `-d` followed a symlink and accepted a pre-lockfile install, so the repair never ran and
# tsc/vitest/build failed on a tree that was not the PR's fault.
repair="$(grep -n 'step node-stamp' "$RT/gate.sh" | head -1 | cut -d: -f1)"
check="$(grep -n 'step check ./scripts/check.sh' "$RT/gate.sh" | head -1 | cut -d: -f1)"
if [ -n "$repair" ] && [ -n "$check" ] && [ "$repair" -lt "$check" ] &&
  grep -q 'node_stamp_ensure ui' "$RT/gate.sh" &&
  ! grep -q -- '-d ui/node_modules' "$RT/gate.sh"; then
  ok "the gate repairs before the first compile"
else
  bad "the gate repairs before the first compile (repair line '${repair:-none}', step check line '${check:-none}', -d test survives: $(grep -c -- '-d ui/node_modules' "$RT/gate.sh"))"
fi

# merge.sh rebuilds web/dist/index.html in two places; each build used to sit behind a `-d`
# test, so a stale tree left the dist stale and the gate then failed the PR for stale-dist.
if grep -q 'node_stamp_ensure "$WT/ui"' "$RT/merge.sh" && grep -q 'node_stamp_ensure "$wt/ui"' "$RT/merge.sh" &&
  ! grep -q -- '-d "$WT/ui/node_modules"' "$RT/merge.sh"; then
  ok "merge repairs before both of its dist builds"
else
  bad "merge repairs before both of its dist builds"
fi

# --- syntax --------------------------------------------------------------------------------
syntax_bad=""
for f in "$RT/node-stamp.sh" "$RT/prep-worktree.sh" "$RT/gate.sh" "$RT/merge.sh" "$HERE/node-stamp-test.sh"; do
  bash -n "$f" || syntax_bad="$syntax_bad ${f##*/}"
done
if [ -z "$syntax_bad" ]; then ok "bash -n clean on every touched script"; else bad "bash -n failed:$syntax_bad"; fi

echo
if [ $fail -eq 0 ]; then echo "node-stamp-test: PASSED"; else echo "node-stamp-test: FAILED"; fi
exit $fail

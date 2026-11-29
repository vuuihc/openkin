#!/bin/bash
# test-worker-route.sh — the per-brief worker route (Codex vs DeepSeek) and the
# reviewer independence that follows from recording the worker's actual model.
#
# A brief may carry one line `Worker route: codex`. Anything else — absent, empty,
# unknown — stays DeepSeek. The resolver must never fail: a routing decision is not
# an error. dispatch.sh applies the route only to worker roles, records the model it
# actually used in $STATE/lanes/<slug>.worker-model, and reviewer-alt must skip that
# model family (a Codex worker is not reviewed by Codex).
#
# Hermetic: temp RSI_CTRL tree (so common.sh's STATE stays out of the repo), temp
# RSI_STATE, a fake launcher that records argv, a fake agy, no network, no real
# claude/codex/agy. Prints "ok <case>" / "not ok <case>" and exits non-zero if any
# case fails.
set -u
H="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$H/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fails=0
ok() { echo "ok $*"; }
notok() { echo "not ok $*"; fails=$((fails + 1)); }

WR="$H/worker-route.py"
ESC="$H/escalate.py"
DISPATCH="$H/dispatch.sh"
CODE_40=0123456789abcdef0123456789abcdef01234567

# route <brief> <state> [stderr-file] — resolver stdout; stderr defaults to $T/err.
route() {
  local brief="$1" st="$2" errf="${3:-$T/err}"
  python3 "$WR" --brief "$brief" --state "$st" 2>"$errf"
}

# --- route_marker_codex -----------------------------------------------------
# Value is case-insensitive; surrounding spaces are ignored.
mkdir -p "$T/st_codex"
printf 'Item: R1\n  worker ROUTE:   CoDeX  \n' > "$T/b_codex.md"
out="$(route "$T/b_codex.md" "$T/st_codex")"; rc=$?
[ "$rc" -eq 0 ] && [ "$out" = "codex" ] \
  && ok route_marker_codex \
  || notok "route_marker_codex: expected codex/exit0, got ($rc) '$out'"

# --- route_default_deepseek -------------------------------------------------
mkdir -p "$T/st_plain"
printf 'Item: R1\nDo the thing.\n' > "$T/b_plain.md"
out="$(route "$T/b_plain.md" "$T/st_plain")"; rc=$?
[ "$rc" -eq 0 ] && [ "$out" = "deepseek" ] \
  && ok route_default_deepseek \
  || notok "route_default_deepseek: expected deepseek/exit0, got ($rc) '$out'"

# --- route_sol_limited_falls_back -------------------------------------------
# A future sol-limited-until means the ChatGPT allowance is exhausted: route DeepSeek
# and say so on stderr.
mkdir -p "$T/st_limited"
echo $(( $(date +%s) + 3600 )) > "$T/st_limited/sol-limited-until"
out="$(route "$T/b_codex.md" "$T/st_limited" "$T/err_limited")"; rc=$?
err="$(cat "$T/err_limited")"
[ "$rc" -eq 0 ] && [ "$out" = "deepseek" ] && grep -q "sol-limited" <<<"$err" \
  && ok route_sol_limited_falls_back \
  || notok "route_sol_limited_falls_back: got ($rc) '$out' stderr='$err'"

# A stale timestamp in the past must not block Codex.
mkdir -p "$T/st_stale"
echo $(( $(date +%s) - 60 )) > "$T/st_stale/sol-limited-until"
out="$(route "$T/b_codex.md" "$T/st_stale")"; rc=$?
[ "$rc" -eq 0 ] && [ "$out" = "codex" ] \
  && ok route_stale_limit_ignored \
  || notok "route_stale_limit_ignored: expected codex/exit0, got ($rc) '$out'"

# --- route_unknown_marker_is_deepseek ---------------------------------------
mkdir -p "$T/st_unknown"
printf 'Worker route: gpt5\n' > "$T/b_unknown.md"
out="$(route "$T/b_unknown.md" "$T/st_unknown" "$T/err_unknown")"; rc=$?
err="$(cat "$T/err_unknown")"
[ "$rc" -eq 0 ] && [ "$out" = "deepseek" ] && ! grep -qi "traceback" <<<"$err" \
  && ok route_unknown_marker_is_deepseek \
  || notok "route_unknown_marker_is_deepseek: got ($rc) '$out' stderr='$err'"

# A missing brief is a routing decision too, not a crash.
out="$(route "$T/does-not-exist.md" "$T/st_unknown" "$T/err_missing")"; rc=$?
err="$(cat "$T/err_missing")"
[ "$rc" -eq 0 ] && [ "$out" = "deepseek" ] && ! grep -qi "traceback" <<<"$err" \
  && ok route_missing_brief_is_deepseek \
  || notok "route_missing_brief_is_deepseek: got ($rc) '$out' stderr='$err'"

# --- fill_prompt_teaches_worker_route ---------------------------------------
# The director is the only writer of new implementation briefs. If its fill prompt
# drops the marker rule, the resolver above becomes dead code and every clear
# implementation falls back to DeepSeek even while the subscription allowance is
# available.
FILL_PROMPT="$REPO/rsi/runtime/prompts/fill.md"
grep -q 'Worker route: codex' "$FILL_PROMPT" \
  && grep -q 'clear-acceptance implementation brief' "$FILL_PROMPT" \
  && grep -q 'every rework brief omit' "$FILL_PROMPT" \
  && grep -q 'sol-limited-until' "$FILL_PROMPT" \
  && ok fill_prompt_teaches_worker_route \
  || notok "fill_prompt_teaches_worker_route: fill prompt no longer teaches the per-brief Codex marker"

# --- dispatch_uses_routed_model ---------------------------------------------
# The production pin: dispatch.sh must actually call the resolver and pass the routed
# model to the launcher, and record it for the reviewer. A resolver nobody calls
# leaves this red.
CTRL="$T/ctrl"; mkdir -p "$CTRL/rsi"
git init -q "$CTRL"
ln -s "$H" "$CTRL/rsi/runtime"
STATE5="$CTRL/rsi/state"
mkdir -p "$STATE5/lanes"

cat > "$T/fake-claude" <<'SH'
#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_ARGV"
printf '{"type":"result","result":"ok","is_error":false}\n'
exit 0
SH
chmod +x "$T/fake-claude"

# run_dispatch <brief> <slug> — one worker dispatch through the fake launcher.
# HOME points at a shim holding the same fake: origin/main's dispatch.sh resolves
# ~/.local/bin/claude before RSI_CLAUDE_BIN exists, and red-first reverts the file
# there, so without the shim a revert would launch the real model.
mkdir -p "$T/home/.local/bin"
ln -sf "$T/fake-claude" "$T/home/.local/bin/claude"
run_dispatch() {
  local brief="$1" slug="$2"
  : > "$T/argv"
  HOME="$T/home" RSI_CTRL="$CTRL" RSI_RUNS="$T/runs" RSI_STATE="$STATE5" \
  RSI_CLAUDE_BIN="$T/fake-claude" FAKE_ARGV="$T/argv" \
  RSI_AGY_ENABLED=0 RSI_CARBON_ENABLED=0 \
    bash "$DISPATCH" worker "$REPO" "$brief" "lane9-$slug-worker" \
    >/dev/null 2>"$T/dispatch.err"
}

printf 'Worker route: codex\nBuild it.\n' > "$T/b_codex_dispatch.md"
run_dispatch "$T/b_codex_dispatch.md" probe
argv="$(cat "$T/argv")"
rec="$(cat "$STATE5/lanes/probe.worker-model" 2>/dev/null || true)"
grep -q -- "--model codex/gpt-6.1-sol" <<<"$argv" && [ "$rec" = "codex/gpt-6.1-sol" ] \
  && ok dispatch_uses_routed_model \
  || notok "dispatch_uses_routed_model: argv='$argv' record='$rec' stderr=$(cat "$T/dispatch.err")"

# No marker: the same path must run DeepSeek and record DeepSeek.
run_dispatch "$T/b_plain.md" probe-ds
argv="$(cat "$T/argv")"
rec="$(cat "$STATE5/lanes/probe-ds.worker-model" 2>/dev/null || true)"
deepseek_model='volcengine-gw/volcengine/deepseek-v4.1-flash[1m]'
grep -qF -- "--model $deepseek_model" <<<"$argv" && [ "$rec" = "$deepseek_model" ] \
  && ok dispatch_defaults_to_deepseek \
  || notok "dispatch_defaults_to_deepseek: argv='$argv' record='$rec' stderr=$(cat "$T/dispatch.err")"

# --- rework_keeps_codex_worker_record ---------------------------------------
# A rework brief always runs DeepSeek, but the PR's code was still written by Codex:
# overwriting the record would let reviewer-alt pick Codex to review Codex. The fresh
# DeepSeek worker above recorded its own model, so the guard is one-way.
printf 'codex/gpt-6.1-sol\n' > "$STATE5/lanes/rework.worker-model"
run_dispatch "$T/b_plain.md" rework
argv="$(cat "$T/argv")"
rec="$(cat "$STATE5/lanes/rework.worker-model" 2>/dev/null || true)"
fresh="$(cat "$STATE5/lanes/probe-ds.worker-model" 2>/dev/null || true)"
grep -qF -- "--model $deepseek_model" <<<"$argv" && [ "$rec" = "codex/gpt-6.1-sol" ] \
  && [ "$fresh" = "$deepseek_model" ] \
  && ok rework_keeps_codex_worker_record \
  || notok "rework_keeps_codex_worker_record: argv='$argv' record='$rec' fresh='$fresh' stderr=$(cat "$T/dispatch.err")"

# The guard is one-way: a Codex brief still replaces an older DeepSeek record.
printf 'volcengine-gw/volcengine/deepseek-v4.1-flash[1m]\n' > "$STATE5/lanes/rework2.worker-model"
run_dispatch "$T/b_codex_dispatch.md" rework2
argv="$(cat "$T/argv")"
rec="$(cat "$STATE5/lanes/rework2.worker-model" 2>/dev/null || true)"
grep -q -- "--model codex/gpt-6.1-sol" <<<"$argv" && [ "$rec" = "codex/gpt-6.1-sol" ] \
  && ok codex_run_replaces_deepseek_record \
  || notok "codex_run_replaces_deepseek_record: argv='$argv' record='$rec' stderr=$(cat "$T/dispatch.err")"

# --- reviewer_avoids_worker_model -------------------------------------------
# A Codex worker's independent review starts on Hydrogen, not Codex. A DeepSeek
# worker record leaves the documented Codex-first order alone.
printf '#!/bin/sh\nexit 0\n' > "$T/fake-agy"; chmod +x "$T/fake-agy"
ST6="$T/st6"; mkdir -p "$ST6/lanes" "$ST6/merge"
: > "$T/usage.jsonl"

# An empty cwd keeps the check hermetic: pointed at the live tree it would read this
# PR's own diff, so any 3+ top-level-area PR would add an architecture reason and
# change the model the reviewer cases assert.
mkdir -p "$T/empty-cwd"
run_check() { # role slug sha [state]
  RSI_STATE="${4:-$ST6}" RSI_AGY_ENABLED=1 RSI_CARBON_ENABLED=1 AGY="$T/fake-agy" \
  RSI_VOLC_KIMI_DAY_MAX=0 MAGPIE_USAGE_JSONL="$T/usage.jsonl" \
    python3 "$ESC" --check --role "$1" --slug "$2" --sha "$3" --cwd "$T/empty-cwd"
}

printf 'codex/gpt-6.1-sol\n' > "$ST6/lanes/probe.worker-model"
out="$(run_check reviewer-alt probe "$CODE_40")"
grep -qx 'RSI_ESCALATE_MODEL=hydrogen' <<<"$out" && ! grep -q '^RSI_ESCALATE_MODEL=codex' <<<"$out" \
  && ok reviewer_avoids_worker_model \
  || notok "reviewer_avoids_worker_model: expected hydrogen, got: $out"

printf 'volcengine-gw/volcengine/deepseek-v4.1-flash[1m]\n' > "$ST6/lanes/probe.worker-model"
out="$(run_check reviewer-alt probe fedcba9876543210fedcba9876543210fedcba98)"
grep -qx 'RSI_ESCALATE_MODEL=codex' <<<"$out" \
  && ok reviewer_keeps_codex_for_deepseek_worker \
  || notok "reviewer_keeps_codex_for_deepseek_worker: expected codex, got: $out"

# --- route_does_not_change_reviewer_role ------------------------------------
# The first reviewer is DeepSeek by default and this route must not upgrade it to a
# strong model. With no necessity signal the check emits no model, so dispatch keeps
# its DeepSeek default; and it must not name the worker's family either.
printf 'codex/gpt-6.1-sol\n' > "$ST6/lanes/probe.worker-model"
out="$(run_check reviewer probe "$CODE_40")"
model="$(sed -n 's/^RSI_ESCALATE_MODEL=//p' <<<"$out")"
case "$model" in
  ""|*deepseek*|*volcengine-gw*) ok route_does_not_change_reviewer_role ;;
  *) notok "route_does_not_change_reviewer_role: reviewer picked '$model' with a Codex worker record" ;;
esac

# --- reviewer_escalation_avoids_worker_family -------------------------------
# A necessity signal (here: a second rework round) escalates the first reviewer.
# Even then it must not pick the family that wrote the PR.
printf 'codex/gpt-6.1-sol\n' > "$ST6/lanes/esc.worker-model"
printf '2\n' > "$ST6/merge/esc.attempts"
out="$(run_check reviewer esc "$CODE_40")"
grep -qx 'RSI_ESCALATE_MODEL=hydrogen' <<<"$out" && ! grep -q '^RSI_ESCALATE_MODEL=codex' <<<"$out" \
  && ok reviewer_escalation_avoids_worker_family \
  || notok "reviewer_escalation_avoids_worker_family: expected hydrogen, got: $out"

# --- ux_fallback_avoids_worker_family ---------------------------------------
# With agy limited a UX review reaches its fallbacks; a Codex worker's PR must hold
# rather than send Codex to review Codex.
ST7="$T/st7"; mkdir -p "$ST7/lanes" "$ST7/merge"
echo $(( $(date +%s) + 3600 )) > "$ST7/agy-limited-until"
printf 'codex/gpt-6.1-sol\n' > "$ST7/lanes/uxprobe.worker-model"
out="$(run_check ux-reviewer uxprobe "$CODE_40" "$ST7")"
grep -qx 'RSI_ESCALATE_MODEL=' <<<"$out" && ! grep -q '^RSI_ESCALATE_MODEL=codex' <<<"$out" \
  && ok ux_fallback_avoids_worker_family \
  || notok "ux_fallback_avoids_worker_family: expected a hold, got: $out"

if [ "$fails" -ne 0 ]; then
  echo "test-worker-route: $fails case(s) failed" >&2
  exit 1
fi
echo "test-worker-route: ALL-OK"

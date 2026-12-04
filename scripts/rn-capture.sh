#!/usr/bin/env bash
# Local RN evidence only. All state and process logs belong to this invocation.
set -euo pipefail
set +x
umask 077
SLUG= JOURNEY= SCHEME= DEVICE= OUT= DRY=0 LANDSCAPE=0 SIM_UDID=
precondition() { EVIDENCE_REASON="$*"; printf 'PRECONDITION %s\n' "$*" >&2; exit 2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --slug|--journey|--scheme|--device|--out)
      [[ $# -ge 2 ]] || precondition "arguments: $1 needs a value"
      case "$1" in
        --slug) SLUG="$2" ;; --journey) JOURNEY="$2" ;;
        --scheme) SCHEME="$2" ;; --device) DEVICE="$2" ;; --out) OUT="$2" ;;
      esac
      shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --landscape) LANDSCAPE=1; shift ;;
    *) precondition "arguments: unknown option $1" ;;
  esac
done
# A real run must name the evidence directory it writes to; a dry-run plan
# writes nothing, so it may omit the slug and print a neutral plan path.
if [[ -n "$SLUG" ]]; then
  [[ "$SLUG" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || precondition 'slug: use letters, digits, _ or -'
elif [[ "$DRY" != 1 ]]; then
  precondition 'slug: a capture run needs the evidence directory name (--slug)'
fi
case "$JOURNEY" in list|thread|thread-focus|keyboard|approvals|usage|run-settings) ;; *) precondition 'journey: choose list, thread, thread-focus, keyboard, approvals, usage or run-settings' ;; esac
# The flow's own `timeout:` values are the real deadline; this outer bound only
# catches a wedged Maestro, so it must exceed their sum. The two landing
# journeys wait up to 778s across their steps (240s composer + 180s card after
# the openLink); the keyboard flow's cold conversation bundle needs the same
# 240s composer bound (598s of waits); usage adds that 240s bundle and two 30s
# sheet waits (663s); list and thread fit inside 420s.
case "$JOURNEY" in
  thread-focus) MAESTRO_LIMIT=800 ;;
  approvals) MAESTRO_LIMIT=800 ;;
  usage) MAESTRO_LIMIT=700 ;;
  run-settings) MAESTRO_LIMIT=700 ;;
  keyboard) MAESTRO_LIMIT=600 ;;
  *) MAESTRO_LIMIT=420 ;;
esac
# The run-settings sheet's rows are switchable only when /api/machines names a
# machine that offers agents. A standalone daemon answers about *other*
# machines and never lists itself (internal/api/devices.go runsWork), and a
# phone paired straight to it has no catalogue to pick from. This journey
# therefore runs a second `kin serve --hub` as a Node: it says hello with the
# same fake agent catalogue, and the app reads that hello as the machine to
# send to. Every other journey keeps the daemon it has always photographed.
wants_node() { [[ "$JOURNEY" == run-settings ]]; }
# Gate 5 wants the 820 frame to show the answer's markdown table, and the open
# run sheet covers the reading pane's lower half. Only the tablet has room
# above the sheet for the table, so its flow lifts the answer by a fixed
# gesture before the sheet opens; the phone frame keeps the sheet over the
# beginning of the same long answer.
SHOT_LIFT=0
[[ "$DEVICE" == 'iPad Air 11-inch (M4)' ]] && SHOT_LIFT=1
case "$SCHEME" in light|dark|both) ;; *) precondition 'scheme: choose light, dark or both' ;; esac
case "$DEVICE" in
  'iPhone 17e') WIDTH=390; PIXELS=1170x2532 ;;
  'iPad Air 11-inch (M4)') WIDTH=820; PIXELS=1640x2360 ;;
  *) precondition 'device: choose iPhone 17e or iPad Air 11-inch (M4)' ;;
esac
# The landscape frame exists only on the tablet: rotating the iPhone would
# photograph a width the phone never has, so refuse it instead of naming a
# 1180 file from a 390pt device.
if [[ "$LANDSCAPE" == 1 ]]; then
  [[ "$DEVICE" == 'iPad Air 11-inch (M4)' ]] || precondition 'landscape: the 1180x820 frame is the iPad capture; the phone stays portrait'
  WIDTH=1180; PIXELS=2360x1640
fi
# This first check uses only shell builtins, including with a stripped PATH.
if [[ "$DRY" == 0 && -z "${JAVA_HOME:-}" ]] && ! command -v java >/dev/null; then
  precondition 'java: set JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home'
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# Defense in depth for the same contract: if the early guard is ever removed
# or bypassed, a real run still may not fall back to the dry-run directory.
# The message differs from the early guard's on purpose: an identical one
# would make deleting that guard unobservable (same exit 2, same text), and
# this line is what should name the fallback it just prevented.
[[ -n "$SLUG" || -n "$OUT" || "$DRY" == 1 ]] || precondition 'slug: a real run may not fall back to the dry-run evidence directory; pass --slug or --out'
OUT="${OUT:-$ROOT/rsi/state/shots/${SLUG:-dry-run}/rn}"
SCHEMES=light
[[ "$SCHEME" == dark ]] && SCHEMES=dark
[[ "$SCHEME" == both ]] && SCHEMES='light dark'
BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/kin-rn-capture.XXXXXX")"
STATE="$BUILD_DIR/state"
mkdir -p "$STATE"
PIDS=()
SIM_ATTEMPTED=0
EVIDENCE_REASON=""
# A failed run is exactly when the evidence matters: Maestro's debug output
# carries the screen it could not get past, and the logs say whether the
# daemon, Metro or the app was the one that stalled. A success may still
# remove its temporary state; a failure copies a bounded, redacted bundle to
# a deterministic path under the output directory first.
preserve_evidence() {
  local status="$1" dest="$OUT/diagnostics" log file
  rm -rf "$dest"
  mkdir -p "$dest"
  printf 'status=%s\nreason=%s\n' "$status" "${EVIDENCE_REASON:-none}" >"$dest/failure.txt"
  # The seed's tail names the fixtures the run expected; the logs carry the
  # actual request/response. Tails only: a bundle is evidence, not an archive.
  for log in java build daemon seed metro node maestro; do
    [[ -f "$BUILD_DIR/$log.log" ]] || continue
    tail -n 300 "$BUILD_DIR/$log.log" | redact >"$dest/$log.log"
  done
  # Maestro writes the failing hierarchy and screenshot into its debug
  # directory. The hierarchy carries the typed pairing link, so it is redacted
  # like a log; the shot is binary and stays as Maestro wrote it.
  if [[ -d "$BUILD_DIR/maestro" ]]; then
    while IFS= read -r file; do
      case "$file" in
        *.png) cp "$file" "$dest/maestro-$(basename "$file")" ;;
        *) redact <"$file" >"$dest/maestro-$(basename "$file")" ;;
      esac
    done < <(find "$BUILD_DIR/maestro" -type f \
      \( -name '*.xml' -o -name '*.json' -o -name '*.png' \) -size -2M -print0 \
      | xargs -0 stat -f '%m %N' 2>/dev/null | sort -n | tail -20 | cut -d' ' -f2-)
  fi
  printf 'diagnostics=%s\n' "$dest" >&2
}
cleanup() {
  local status=$? pid
  for pid in "${PIDS[@]:-}"; do
    [[ -z "$pid" ]] && continue
    kill -TERM "$pid" 2>/dev/null || true
  done
  # timeout owns a process group and forwards TERM; its kill-after bounds cleanup.
  for pid in "${PIDS[@]:-}"; do
    [[ -z "$pid" ]] && continue
    wait "$pid" 2>/dev/null || true
  done
  if [[ "$SIM_ATTEMPTED" == 1 ]] && {
    [[ -z "${RSI_LANE_PID:-}" || -z "${RSI_SIM_SLOT:-}" ]] ||
      [[ "$(cat "$RSI_SIM_SLOT/pid" 2>/dev/null || true)" == "$RSI_LANE_PID" ]]
  }; then
    bounded_run 20 xcrun simctl shutdown "$SIM_UDID" >/dev/null 2>&1 || true
  fi
  # The device is no longer this lane's to protect once its own trap has shut
  # it down (or the trap never reached the boot); a claim left behind would
  # keep lane cleanup from reaping a device this run abandoned.
  [[ -z "${SIM_CLAIM:-}" ]] || rm -f "$SIM_CLAIM"
  if [[ "$status" != 0 && -n "${BUILD_DIR:-}" && -n "${OUT:-}" ]]; then
    preserve_evidence "$status" || true
  fi
  rm -rf "$BUILD_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bounded_run() {
  local limit="$1" rc=0
  shift
  timeout --kill-after=3 "$limit" "$@" || rc=$?
  if [[ "$rc" == 124 || "$rc" == 137 ]]; then
    printf 'no verdict: command exceeded %ss
' "$limit" >&2
  fi
  return "$rc"
}
# Redact even tool diagnostics, in the terminal and in the preserved bundle:
# a pairing link is a credential until it is spent, and the node token travels
# in an Authorization header.
redact() {
  sed -E -e 's/(token=)[^[:space:]"<>]+/\1<redacted>/g' \
    -e 's/(Bearer )[A-Za-z0-9._~+/=-]+/\1<redacted>/g'
}
fail() {
  EVIDENCE_REASON="$*"
  printf 'FAIL: %s\n' "$*" >&2
  for log in "$BUILD_DIR"/*.log; do
    [[ -f "$log" ]] && tail -15 "$log" | redact >&2
  done
  exit 1
}
free_port() {
  python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
}
pairing_link() { printf '%s/pair?pairing=1&token=%s' "$BASE" "$1"; }
PORT="$(free_port)"
BASE="http://127.0.0.1:$PORT"
METRO_PORT="$(free_port)"
while [[ "$METRO_PORT" == "$PORT" ]]; do METRO_PORT="$(free_port)"; done
EXP_URL="exp://127.0.0.1:$METRO_PORT"
if [[ "$DRY" == 1 ]]; then
  printf 'daemon=%s\nstate=%s\ndevice=%s\nmetro=%s\n' "$BASE" "$STATE" "$DEVICE" "$EXP_URL"
  printf 'pairing=%s\n' "$(pairing_link '<redacted>')"
  # The live run reads the conversation and card from the seed; a plan has no
  # seed yet, so name the source rather than inventing an id.
  [[ "$JOURNEY" == thread-focus ]] && printf 'target=seed:j15\n'
  [[ "$JOURNEY" == approvals ]] && printf 'target=seed:j1\n'
  wants_node && printf 'catalogue=node\n'
  [[ "$JOURNEY" == run-settings ]] && printf 'lift=%s\n' "$SHOT_LIFT"
  for appearance in $SCHEMES; do
    printf 'appearance=%s\n' "$appearance"
    printf 'pixels=%s\n' "$PIXELS"
    printf 'output=%s/%s-%s-%s.png\n' "$OUT" "$WIDTH" "$JOURNEY" "$appearance"
    # The run-settings journey also photographs the reading state after the
    # sheet closes: gate 5 wants the 820 frame to show the conversation's
    # markdown table in pixels, and the open sheet (card top at y≈670pt on
    # the 820 frame, measured 2026-12-04) sits over a reading pane that fits
    # its viewport, so one frame cannot hold both.
    [[ "$JOURNEY" == run-settings ]] && printf 'output=%s/%s-%s-reading-%s.png\n' "$OUT" "$WIDTH" "$JOURNEY" "$appearance"
  done
  # The thread capture photographs the same conversation twice: settled, then
  # with a follow-up turn still working so the running footer is painted.
  if [[ "$JOURNEY" == thread ]]; then
    for appearance in $SCHEMES; do
      printf 'output=%s/%s-thread-running-%s.png\n' "$OUT" "$WIDTH" "$appearance"
    done
  fi
  exit 0
fi
for tool in timeout python3 go curl npx; do
  command -v "$tool" >/dev/null || precondition "tool: $tool is missing; never installed automatically"
done
[[ -d "$ROOT/mobile-rn/node_modules" ]] || precondition 'node_modules: mobile-rn/node_modules is missing'
EXPO_APP="$HOME/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app"
[[ -d "$EXPO_APP" ]] || precondition 'expo-cache: Expo Go 58.0.7 missing from ~/.expo/ios-simulator-app-cache/'
# Always enter through the lane shim, including calls made outside the lane launcher.
export PATH="$ROOT/rsi/runtime/shim:$PATH:$HOME/.maestro/bin"
command -v maestro >/dev/null || precondition 'maestro: executable is missing' # bounds-ok: shell builtin only checks executable lookup
if [[ -n "${JAVA_HOME:-}" ]]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
bounded_run 10 java -version >"$BUILD_DIR/java.log" 2>&1 || precondition 'java: set JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home'
MEMORY="$(bounded_run 5 vm_stat)"
SWAP="$(bounded_run 5 sysctl vm.swapusage)"
READING="$(python3 - "$MEMORY" "$SWAP" <<'PY'
import re, sys
vm, swap = sys.argv[1:]
page = int(re.search(r'page size of (\d+) bytes', vm)[1])
free = sum(int(re.search(r'^Pages '+name+r':\s+(\d+)', vm, re.M)[1])
           for name in ('free', 'speculative', 'inactive')) * page // (1024 * 1024)
m = re.search(r'free\s*=\s*([\d.]+)([MGT])', swap)
swap_free = float(m[1]) * {'M': 1, 'G': 1024, 'T': 1024**2}[m[2]]
print(f'{free} {swap_free:.2f}')
PY
)"
read -r MEM_FREE SWAP_FREE <<<"$READING"
printf 'headroom: memory_available_mib=%s swap_free_mib=%s\n' "$MEM_FREE" "$SWAP_FREE"
python3 - "$MEM_FREE" "$SWAP_FREE" <<'PY' || precondition "memory: memory_available_mib=$MEM_FREE swap_free_mib=$SWAP_FREE; require 4096 / 512"
import sys
sys.exit(0 if float(sys.argv[1]) >= 4096 and float(sys.argv[2]) >= 512 else 1)
PY
export PATH="$ROOT/scripts/journeys_fake_agent:$PATH"
# The reading fixture's answer is preceded by two completed read-only calls, so
# the capture photographs the collapsed tool group above the reading content.
# The shared fake agent already speaks every other prompt; this wrapper only
# adds that history for the reading marker and delegates the rest byte for
# byte, so the seed's own conversations keep their exact behaviour.
# The seed only seeds conversations when the daemon's claude-code binary sits
# under a directory named journeys_fake_agent (journeys_seed.py:976); a wrapper
# anywhere else makes the list journey lose Project Alpha/Beta before its
# screenshot. Keep the wrapper's directory name part of the contract.
READING_AGENT="$BUILD_DIR/journeys_fake_agent/claude"
mkdir -p "$(dirname "$READING_AGENT")"
cat >"$READING_AGENT" <<'WRAPPER'
#!/bin/sh
set -u
prompt=""
previous=""
for argument in "$@"; do
  if [ "$previous" = "-p" ]; then prompt="$argument"; break; fi
  previous="$argument"
done
case "$prompt" in
  *"[seed] reading"*)
    cat <<'EOF'
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_seed_reading_1","name":"Bash","input":{"command":"git status --short"}},{"type":"tool_use","id":"toolu_seed_reading_2","name":"Bash","input":{"command":"git log -1 --oneline"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_seed_reading_1","is_error":false,"content":"clean workspace"}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_seed_reading_2","is_error":false,"content":"0000000 seed fixture"}]}}
EOF
    ;;
esac
exec "${KIN_READING_REAL_AGENT:?}" "$@"
WRAPPER
chmod +x "$READING_AGENT"
export KIN_READING_REAL_AGENT="$ROOT/scripts/journeys_fake_agent/claude"
export KIN_CLAUDE_BIN="$READING_AGENT"
# Every child process tree has its own timeout group, also used on early exit.
bounded_run 180 go build -o "$BUILD_DIR/kin" ./cmd/kin >"$BUILD_DIR/build.log" 2>&1 || fail 'go build'
mkdir -p "$BUILD_DIR/seed-tmp"
export KIN_STATE_DIR="$STATE" KIN_BASE="$BASE" TMPDIR="$BUILD_DIR/seed-tmp"
# The thread capture keeps this daemon through both appearances and then the
# running state after them; 600s covered two appearances but not the third
# pass, and a daemon that dies at the follow-up turns the round into a fail
# with no running shot. Still bounded, far under the lane watchdog.
timeout --kill-after=3 1200 "$BUILD_DIR/kin" serve --port "$PORT" >"$BUILD_DIR/daemon.log" 2>&1 &
PIDS+=("$!")
wait_http() {
  local url="$1" limit="$2" until_time=$((SECONDS + $2))
  while (( SECONDS < until_time )); do
    if bounded_run 3 curl -fsS --connect-timeout 1 --max-time 2 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  fail "readiness deadline ${limit}s: $url"
}
wait_http "$BASE/api/health" 30
KIN_TOKEN="$(cat "$STATE/token")"
export KIN_TOKEN
bounded_run 120 python3 scripts/journeys_seed.py >"$BUILD_DIR/seed.log" 2>&1 || fail 'journey seed'
# The only source of the push landing's conversation and card. The seed prints
# `j15 target conversation=<task> focus=<question>` when its two-question turn
# is really waiting; a missing line is a precondition failure, never an id
# this harness invents.
CONVERSATION= FOCUS=
read -r CONVERSATION FOCUS <<<"$(sed -n 's/^j15 target conversation=\([^ ]*\) focus=\([^ ]*\)$/\1 \2/p' "$BUILD_DIR/seed.log")" || true
if [[ "$JOURNEY" == thread-focus && ( -z "$CONVERSATION" || -z "$FOCUS" ) ]]; then
  precondition "seed: no j15 target line in $BUILD_DIR/seed.log; the thread-focus journey needs the seeded waiting card"
fi
# The approval card's target comes from the seed's own `j1 targets approve …`
# line (scripts/journeys_seed.py:36). Only the approve pair is this capture's
# target; the deny pair is the other card on the same turn. A missing line is
# again a precondition failure, never an id this harness invents.
APPROVAL_CONVERSATION= APPROVAL_FOCUS=
read -r APPROVAL_CONVERSATION APPROVAL_FOCUS <<<"$(sed -n 's/^j1 targets approve conversation=\([^ ]*\) focus=\([^ ]*\) deny .*$/\1 \2/p' "$BUILD_DIR/seed.log")" || true
if [[ "$JOURNEY" == approvals && ( -z "$APPROVAL_CONVERSATION" || -z "$APPROVAL_FOCUS" ) ]]; then
  precondition "seed: no j1 targets line in $BUILD_DIR/seed.log; the approvals journey needs the seeded waiting card"
fi
# The standard seed has no long reading answer. Create one before pairing on
# either device; the wrapper agent above puts two completed tool calls before
# that answer so the collapsed tool group is in the frame.
TASK_BODY="$(python3 - "$STATE" <<'PYBODY'
import json, sys
print(json.dumps(dict(cwd=sys.argv[1], prompt="[seed] reading", title="[seed] reading",
                     agent="claude-code", permission_mode="yolo", workspace_mode="shared")))
PYBODY
)"
TASK="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" -H 'Content-Type: application/json' -d "$TASK_BODY" "$BASE/api/tasks")"
TASK_ID="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' <<<"$TASK")"
READY=0
for ((i=0; i<30; i++)); do
  TASK="$(bounded_run 5 curl -fsS --max-time 3 -H "Authorization: Bearer $KIN_TOKEN" "$BASE/api/tasks/$TASK_ID")"
  STATUS="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])' <<<"$TASK")"
  if [[ "$STATUS" == succeeded ]]; then READY=1; break; fi
  [[ "$STATUS" != failed && "$STATUS" != canceled ]] || fail "reading fixture: $STATUS"
  sleep 1
done
[[ "$READY" == 1 ]] || fail 'reading fixture did not finish before deadline'
if wants_node; then
  NODE_PORT="$(free_port)"
  while [[ "$NODE_PORT" == "$PORT" || "$NODE_PORT" == "$METRO_PORT" ]]; do NODE_PORT="$(free_port)"; done
  NODE_SECRET="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" -H 'Content-Type: application/json' -d '{"label":"capture-node"}' "$BASE/api/pairing/sessions" | python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])')"
  NODE_TOKEN="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H 'Content-Type: application/json' -d "{\"secret\":\"$NODE_SECRET\",\"label\":\"capture-node\"}" "$BASE/api/pairing/exchange" | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')"
  mkdir -p "$BUILD_DIR/node-state"
  KIN_STATE_DIR="$BUILD_DIR/node-state" timeout --kill-after=3 1200 "$BUILD_DIR/kin" serve --port "$NODE_PORT" --hub "$BASE" --token "$NODE_TOKEN" --allow-yolo --checkout-root off >"$BUILD_DIR/node.log" 2>&1 &
  PIDS+=("$!")
  unset NODE_SECRET NODE_TOKEN
  NODE_READY=0
  for ((i=0; i<60; i++)); do
    if bounded_run 5 curl -fsS --max-time 3 -H "Authorization: Bearer $KIN_TOKEN" "$BASE/api/machines" | python3 -c 'import json,sys; sys.exit(0 if any(m.get("agents") for m in json.load(sys.stdin)) else 1)'; then NODE_READY=1; break; fi
    sleep 1
  done
  [[ "$NODE_READY" == 1 ]] || fail 'node catalogue: no machine with agents appeared in /api/machines'
fi
if ! bounded_run 3 curl -fsS --max-time 2 "http://127.0.0.1:$METRO_PORT/" >/dev/null 2>&1; then
  # npx may use only the already installed package. No downloads or Expo login.
  timeout --kill-after=3 600 bash -c 'cd "$1"; exec npx --no-install expo start --offline --port "$2"' bash "$ROOT/mobile-rn" "$METRO_PORT" >"$BUILD_DIR/metro.log" 2>&1 & # bounds-ok: parent timeout bounds the Metro process tree
  PIDS+=("$!")
fi
wait_http "http://127.0.0.1:$METRO_PORT/" 90
# Resolve this capture's device to its UDID before the conflict check: the
# literal `booted` target would drive whichever simulator happens to be up —
# possibly another lane's — and "any device is booted" would refuse a run beside
# an unrelated booted device. Parallel capture is still bounded by the loop:
# inside a lane, rsi/runtime/shim/xcrun grants the machine's simulator slot to
# one lane at a time, so a second lane's boot waits there until this line's
# 45 s bound reports "no verdict" (M1, R-rn-capture-parallel rework).
AVAILABLE="$(bounded_run 10 xcrun simctl list devices available -j)" || precondition 'simulator: xcrun simctl list devices available failed'
SIM_UDID="$(python3 -c 'import json,sys
name = sys.argv[1]
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device.get("name") == name and device.get("udid"):
            print(device["udid"])
            sys.exit(0)
sys.exit(3)' "$DEVICE" <<<"$AVAILABLE")" || precondition "simulator: $DEVICE is not an available simulator on this host"
BOOTED="$(bounded_run 10 xcrun simctl list devices booted -j)"
# Only this run's own device is a conflict: erasing, installing over or
# shutting down a device another lane booted would trample its capture.
BOOTED_STATE="$(python3 -c 'import json,sys
udid = sys.argv[1]
print("booted" if any(d.get("udid") == udid for ds in json.load(sys.stdin)["devices"].values() for d in ds) else "free")' "$SIM_UDID" <<<"$BOOTED")" || precondition 'simulator: the booted device list could not be read'
if [[ "$BOOTED_STATE" == booted ]]; then
  precondition "simulator: $DEVICE ($SIM_UDID) is already booted; leave its owner alone"
fi
SIM_ATTEMPTED=1
# Name the device in this lane's lock dir while this capture owns it. A lane
# ending must shut down only simulators it booted; a UDID another live lane
# still names here is that lane's capture and stays up (lane_release_host
# appends live lanes' claims to its snapshot before rsi_sim_shutdown_new).
SIM_CLAIM=""
if [[ -n "${RSI_LANE_LOCK:-}" && -d "$RSI_LANE_LOCK" ]]; then
  SIM_CLAIM="$RSI_LANE_LOCK/sim.$SIM_UDID"
  : > "$SIM_CLAIM"
fi
# A simulator that still carries a previous run's install opens the app on its
# stale stored session: the list route draws "对话列表读不出来" and the pairing
# screen the flow waits for never appears (measured on a dirty iPad Air
# 11-inch (M4), 2026-12-02). The first appearance needs the same clean device
# every later one already gets, not the previous run's leftovers.
bounded_run 60 xcrun simctl erase "$SIM_UDID"
bounded_run 45 xcrun simctl boot "$SIM_UDID"
bounded_run 60 xcrun simctl bootstatus "$SIM_UDID" -b
# A freshly erased simulator settles system apps after bootstatus returns; install
# blocks on that for ~45s on a cold first boot, so a 30s bound fails before Expo Go
# ever lands. Still bounded, and the launch below stays on the same watchdog.
bounded_run 120 xcrun simctl install "$SIM_UDID" "$EXPO_APP"
# Evidence-only: hide Expo Go's floating dev button, which covers the header's
# new-conversation square at the top right. The first `simctl spawn` after a
# cold boot waits for launchd_sim inside the freshly erased device: measured on
# an erased iPad Air 11-inch (M4) on 2026-12-03, a 10s bound killed the run
# before Maestro ever started; a 60s bound died the same way at host load 405
# later that day. Bound it like the launch below; still bounded.
bounded_run 180 xcrun simctl spawn "$SIM_UDID" defaults write host.exp.Exponent EXDevMenuShowFloatingActionButton -bool false
# The first launch after a cold boot waits for SpringBoard and the app's own
# first-run setup; a 10s bound fires before Expo Go ever draws, which is the
# clean-install path this harness exists to photograph. The 2026-12-03 17:53
# run at host load 405 also outlived 60s here. Still bounded.
bounded_run 180 xcrun simctl launch "$SIM_UDID" host.exp.Exponent
mkdir -p "$OUT"
# The two landing journeys are the only ones that need a seed target; the other
# flows must not see a half-set pair, so thread it only when it was required.
TARGET_ENV=()
if [[ "$JOURNEY" == thread-focus ]]; then
  export CONVERSATION FOCUS
  TARGET_ENV=(-e CONVERSATION="$CONVERSATION" -e FOCUS="$FOCUS")
elif [[ "$JOURNEY" == approvals ]]; then
  export CONVERSATION="$APPROVAL_CONVERSATION" FOCUS="$APPROVAL_FOCUS"
  TARGET_ENV=(-e CONVERSATION="$CONVERSATION" -e FOCUS="$FOCUS")
fi
FIRST_APPEARANCE=1
for appearance in $SCHEMES; do
  if [[ "$FIRST_APPEARANCE" == 0 ]]; then
    # A second pairing against the same install never leaves the app's
    # "connecting this device" state (measured on an erased iPhone 17e:
    # 2026-12-02 09:21, still busy after 30s, so list-root never appeared).
    # Every appearance is a clean install instead of a re-pair: erase, boot
    # and reinstall Expo Go before its own one-time pairing.
    bounded_run 30 xcrun simctl shutdown "$SIM_UDID"
    bounded_run 60 xcrun simctl erase "$SIM_UDID"
    bounded_run 45 xcrun simctl boot "$SIM_UDID"
    bounded_run 60 xcrun simctl bootstatus "$SIM_UDID" -b
    bounded_run 120 xcrun simctl install "$SIM_UDID" "$EXPO_APP"
    bounded_run 180 xcrun simctl spawn "$SIM_UDID" defaults write host.exp.Exponent EXDevMenuShowFloatingActionButton -bool false
    bounded_run 180 xcrun simctl launch "$SIM_UDID" host.exp.Exponent
  fi
  FIRST_APPEARANCE=0
  bounded_run 30 xcrun simctl ui "$SIM_UDID" appearance "$appearance"
  PAIR_JSON="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" -H 'Content-Type: application/json' -d '{"label":"rn-capture"}' "$BASE/api/pairing/sessions")"
  SECRET="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])' <<<"$PAIR_JSON")"
  export PAIR_URL="$(pairing_link "$SECRET")" EXP_URL
  # Reopen /pair so each appearance exercises a fresh one-time pairing.
  # A cold first appearance rebuilds the JS bundle before the pairing screen
  # answers; measured at over a minute on an erased simulator, and 60s inside
  # the flow was not enough on its own. Every wait stays bounded.
  # Maestro picks its own device when none is named (`booted`), which with a
  # foreign simulator up is that device, not this run's. Pin every call to the
  # UDID resolved above.
  bounded_run "$MAESTRO_LIMIT" maestro test --device "$SIM_UDID" -e PAIR_URL="$PAIR_URL" -e EXP_URL="$EXP_URL" -e SHOT_LIFT="$SHOT_LIFT" ${TARGET_ENV[@]+"${TARGET_ENV[@]}"} --debug-output "$BUILD_DIR/maestro" "$ROOT/scripts/rn/flows/$JOURNEY.yaml" >"$BUILD_DIR/maestro.log" 2>&1 || fail 'Maestro journey'
  # The tablet's 1180x820 reading is the same journey rotated after it reaches
  # its surface: the app must keep its state, so rotate here and let the
  # re-layout settle before the screenshot rather than re-running the flow.
  if [[ "$LANDSCAPE" == 1 ]]; then
    ROTATE_FLOW="$BUILD_DIR/landscape.yaml"
    cat >"$ROTATE_FLOW" <<'YAML'
appId: host.exp.Exponent
---
- setOrientation: LANDSCAPE_RIGHT
- waitForAnimationToEnd:
    timeout: 10000
YAML
    bounded_run 120 maestro test --device "$SIM_UDID" --debug-output "$BUILD_DIR/maestro" "$ROTATE_FLOW" >"$BUILD_DIR/maestro-landscape.log" 2>&1 || fail 'Maestro landscape rotation'
  fi
  FILE="$OUT/$WIDTH-$JOURNEY-$appearance.png"
  bounded_run 15 xcrun simctl io "$SIM_UDID" screenshot "$FILE" >"$BUILD_DIR/screenshot.log" 2>&1
  SIZE="$(python3 - "$FILE" <<'PY'
import struct, sys
with open(sys.argv[1], 'rb') as f:
    header = f.read(24)
assert header[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
print('%sx%s' % struct.unpack('>II', header[16:24]))
PY
)"
  [[ "$SIZE" == "$PIXELS" ]] || fail "unexpected screenshot size: $SIZE (expected $PIXELS)"
  printf 'written=%s pixels=%s\n' "$FILE" "$SIZE"
  # Gate 5's 820 frame must show the conversation's markdown table in pixels.
  # The open sheet covers the reading pane from y≈670pt down on that frame
  # (measured on the 2026-12-04 recapture; its fixed 380pt body cannot
  # shrink), and the reading pane's content fits its viewport (two 590pt
  # upward swipes left the frame unchanged), so no scroll can lift the table
  # above the card. An open sheet also hides the whole
  # conversation from the accessibility tree (`accessibilityViewIsModal`), so
  # an in-sheet assertion on the table can never pass. The same run therefore
  # closes the sheet and photographs the reading state as its own frame.
  if [[ "$JOURNEY" == run-settings ]]; then
    READING_FLOW="$BUILD_DIR/run-settings-reading.yaml"
    cat >"$READING_FLOW" <<'YAML'
appId: host.exp.Exponent
---
# Close the sheet through its × and leave the conversation's table on screen:
# this frame is the gate-5 reading state, the previous one is the sheet.
- tapOn:
    id: "thread-run-close"
- extendedWaitUntil:
    visible:
      id: "conversation:md:table:4"
    timeout: 10000
- waitForAnimationToEnd:
    timeout: 5000
YAML
    bounded_run 120 maestro test --device "$SIM_UDID" --debug-output "$BUILD_DIR/maestro" "$READING_FLOW" >"$BUILD_DIR/maestro-reading.log" 2>&1 || fail 'Maestro reading journey'
    FILE="$OUT/$WIDTH-$JOURNEY-reading-$appearance.png"
    bounded_run 15 xcrun simctl io "$SIM_UDID" screenshot "$FILE" >"$BUILD_DIR/screenshot.log" 2>&1
    SIZE="$(python3 - "$FILE" <<'PY'
import struct, sys
with open(sys.argv[1], 'rb') as f:
    header = f.read(24)
assert header[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
print('%sx%s' % struct.unpack('>II', header[16:24]))
PY
)"
    [[ "$SIZE" == "$PIXELS" ]] || fail "unexpected reading screenshot size: $SIZE (expected $PIXELS)"
    printf 'written=%s pixels=%s\n' "$FILE" "$SIZE"
  fi
  unset PAIR_URL SECRET PAIR_JSON
done
# The reading surface's running state: a follow-up turn keeps the task row
# running while the finished turn's usage stays accumulated on it, so the
# footer paints the frame's 「运行中 · 已用 49 Token」 instead of a zero. The
# follow-up is typed and sent through the app's own composer, not posted from
# here: the screen sets its running flag from the send it made itself, so a
# prompt delivered from outside streams its answer in but leaves `running`
# false and the footer never paints (measured 2026-12-03). The app is still
# on the seeded conversation from the last appearance.
if [[ "$JOURNEY" == thread ]]; then
  FOLLOW_FLOW="$BUILD_DIR/thread-follow-up.yaml"
  cat >"$FOLLOW_FLOW" <<'YAML'
appId: host.exp.Exponent
---
# The held turn is the shared journey fake's own: it answers with one line and
# no result, so the round stays open while the capture photographs it. Tapping
# Send is what flips the screen's running flag.
- tapOn:
    id: "conversation:composer"
- waitForAnimationToEnd:
    timeout: 5000
- inputText: "[seed] hold"
- waitForAnimationToEnd:
    timeout: 2000
- tapOn:
    id: "conversation:send"
- waitForAnimationToEnd:
    timeout: 8000
YAML
  bounded_run "$MAESTRO_LIMIT" maestro test --device "$SIM_UDID" --debug-output "$BUILD_DIR/maestro" "$FOLLOW_FLOW" >"$BUILD_DIR/maestro-follow-up.log" 2>&1 || fail 'Maestro follow-up journey'
  READY=0
  for ((i=0; i<10; i++)); do
    TASK="$(bounded_run 5 curl -fsS --max-time 3 -H "Authorization: Bearer $KIN_TOKEN" "$BASE/api/tasks/$TASK_ID")"
    read -r STATUS TOKENS <<<"$(python3 -c 'import json,sys; t=json.load(sys.stdin); print(t["status"], (t.get("tokens_in") or 0) + (t.get("tokens_out") or 0))' <<<"$TASK")"
    if [[ "$STATUS" == running && "$TOKENS" -gt 0 ]]; then READY=1; break; fi
    [[ "$STATUS" != failed && "$STATUS" != canceled ]] || fail "running fixture: $STATUS"
    sleep 1
  done
  [[ "$READY" == 1 ]] || fail 'running fixture never reported a working turn with a token count'
  RUN_FLOW="$BUILD_DIR/thread-running.yaml"
  cat >"$RUN_FLOW" <<'YAML'
appId: host.exp.Exponent
---
# The app is already on the seeded conversation when the follow-up turn starts.
# The footer is the transcript's last item, so scroll it into the screenshot;
# the settle wait lets the live appearance switch repaint first.
- waitForAnimationToEnd:
    timeout: 2000
- scrollUntilVisible:
    element:
      id: "conversation:activity"
    direction: DOWN
    timeout: 30000
- assertVisible:
    id: "conversation:activity"
YAML
  for appearance in $SCHEMES; do
    bounded_run 30 xcrun simctl ui "$SIM_UDID" appearance "$appearance"
    bounded_run "$MAESTRO_LIMIT" maestro test --device "$SIM_UDID" --debug-output "$BUILD_DIR/maestro" "$RUN_FLOW" >"$BUILD_DIR/maestro-running.log" 2>&1 || fail 'Maestro running journey'
    FILE="$OUT/$WIDTH-thread-running-$appearance.png"
    bounded_run 15 xcrun simctl io "$SIM_UDID" screenshot "$FILE" >"$BUILD_DIR/screenshot.log" 2>&1
    SIZE="$(python3 - "$FILE" <<'PY'
import struct, sys
with open(sys.argv[1], 'rb') as f:
    header = f.read(24)
assert header[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
print('%sx%s' % struct.unpack('>II', header[16:24]))
PY
)"
    [[ "$SIZE" == "$PIXELS" ]] || fail "unexpected screenshot size: $SIZE (expected $PIXELS)"
    printf 'written=%s pixels=%s\n' "$FILE" "$SIZE"
  done
fi

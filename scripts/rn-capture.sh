#!/usr/bin/env bash
# Local RN evidence only. All state and process logs belong to this invocation.
set -euo pipefail
set +x
umask 077
SLUG= JOURNEY= SCHEME= DEVICE= OUT= DRY=0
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
    *) precondition "arguments: unknown option $1" ;;
  esac
done
[[ "$SLUG" =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || precondition 'slug: use letters, digits, _ or -'
case "$JOURNEY" in list|thread|thread-focus|keyboard) ;; *) precondition 'journey: choose list, thread, thread-focus or keyboard' ;; esac
# The flow's own `timeout:` values are the real deadline; this outer bound only
# catches a wedged Maestro, so it must exceed their sum. thread-focus waits up
# to 746s across its steps (240s composer + 180s card after the landing); the
# keyboard flow's cold conversation bundle needs the same 240s composer bound
# (578s of waits); list and thread fit inside 420s.
case "$JOURNEY" in
  thread-focus) MAESTRO_LIMIT=800 ;;
  keyboard) MAESTRO_LIMIT=600 ;;
  *) MAESTRO_LIMIT=420 ;;
esac
case "$SCHEME" in light|dark|both) ;; *) precondition 'scheme: choose light, dark or both' ;; esac
case "$DEVICE" in
  'iPhone 17e') WIDTH=390; PIXELS=1170x2532 ;;
  'iPad Air 11-inch (M4)') WIDTH=820; PIXELS=1640x2360 ;;
  *) precondition 'device: choose iPhone 17e or iPad Air 11-inch (M4)' ;;
esac
# This first check uses only shell builtins, including with a stripped PATH.
if [[ "$DRY" == 0 && -z "${JAVA_HOME:-}" ]] && ! command -v java >/dev/null; then
  precondition 'java: set JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home'
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
OUT="${OUT:-$ROOT/rsi/state/shots/$SLUG/rn}"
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
  for log in java build daemon seed metro maestro; do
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
    bounded_run 20 xcrun simctl shutdown "$DEVICE" >/dev/null 2>&1 || true
  fi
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
  for appearance in $SCHEMES; do
    printf 'appearance=%s\noutput=%s/%s-%s-%s.png\n' "$appearance" "$OUT" "$WIDTH" "$JOURNEY" "$appearance"
  done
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
export KIN_CLAUDE_BIN="$ROOT/scripts/journeys_fake_agent/claude"
# Every child process tree has its own timeout group, also used on early exit.
bounded_run 180 go build -o "$BUILD_DIR/kin" ./cmd/kin >"$BUILD_DIR/build.log" 2>&1 || fail 'go build'
mkdir -p "$BUILD_DIR/seed-tmp"
export KIN_STATE_DIR="$STATE" KIN_BASE="$BASE" TMPDIR="$BUILD_DIR/seed-tmp"
timeout --kill-after=3 600 "$BUILD_DIR/kin" serve --port "$PORT" >"$BUILD_DIR/daemon.log" 2>&1 &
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
# The standard seed has no long reading answer. Create one before pairing on either device.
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
if ! bounded_run 3 curl -fsS --max-time 2 "http://127.0.0.1:$METRO_PORT/" >/dev/null 2>&1; then
  # npx may use only the already installed package. No downloads or Expo login.
  timeout --kill-after=3 600 bash -c 'cd "$1"; exec npx --no-install expo start --offline --port "$2"' bash "$ROOT/mobile-rn" "$METRO_PORT" >"$BUILD_DIR/metro.log" 2>&1 & # bounds-ok: parent timeout bounds the Metro process tree
  PIDS+=("$!")
fi
wait_http "http://127.0.0.1:$METRO_PORT/" 90
# Refuse another already-booted simulator rather than trampling another lane.
DEVICES="$(bounded_run 10 xcrun simctl list devices booted -j)"
python3 -c 'import json,sys; sys.exit(0 if not any(d["state"] == "Booted" for ds in json.load(sys.stdin)["devices"].values() for d in ds) else 1)' <<<"$DEVICES" || precondition 'simulator: a device is already booted; leave its owner alone'
SIM_ATTEMPTED=1
# A simulator that still carries a previous run's install opens the app on its
# stale stored session: the list route draws "对话列表读不出来" and the pairing
# screen the flow waits for never appears (measured on a dirty iPad Air
# 11-inch (M4), 2026-12-02). The first appearance needs the same clean device
# every later one already gets, not the previous run's leftovers.
bounded_run 60 xcrun simctl erase "$DEVICE"
bounded_run 45 xcrun simctl boot "$DEVICE"
bounded_run 60 xcrun simctl bootstatus "$DEVICE" -b
# A freshly erased simulator settles system apps after bootstatus returns; install
# blocks on that for ~45s on a cold first boot, so a 30s bound fails before Expo Go
# ever lands. Still bounded, and the launch below stays on the same watchdog.
bounded_run 120 xcrun simctl install booted "$EXPO_APP"
# Evidence-only: hide Expo Go's floating dev button, which covers the header's
# new-conversation square at the top right. The first `simctl spawn` after a
# cold boot waits for launchd_sim inside the freshly erased device: measured on
# an erased iPad Air 11-inch (M4) on 2026-12-03, a 10s bound killed the run
# before Maestro ever started. Bound it like the launch below; still bounded.
bounded_run 60 xcrun simctl spawn booted defaults write host.exp.Exponent EXDevMenuShowFloatingActionButton -bool false
# The first launch after a cold boot waits for SpringBoard and the app's own
# first-run setup; a 10s bound fires before Expo Go ever draws, which is the
# clean-install path this harness exists to photograph. Still bounded.
bounded_run 60 xcrun simctl launch booted host.exp.Exponent
mkdir -p "$OUT"
# The landing journey is the only one that needs the seed's target; the other
# flows must not see a half-set pair, so thread it only when it was required.
TARGET_ENV=()
if [[ "$JOURNEY" == thread-focus ]]; then
  export CONVERSATION FOCUS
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
    bounded_run 30 xcrun simctl shutdown "$DEVICE"
    bounded_run 60 xcrun simctl erase "$DEVICE"
    bounded_run 45 xcrun simctl boot "$DEVICE"
    bounded_run 60 xcrun simctl bootstatus "$DEVICE" -b
    bounded_run 120 xcrun simctl install booted "$EXPO_APP"
    bounded_run 60 xcrun simctl spawn booted defaults write host.exp.Exponent EXDevMenuShowFloatingActionButton -bool false
    bounded_run 60 xcrun simctl launch booted host.exp.Exponent
  fi
  FIRST_APPEARANCE=0
  bounded_run 30 xcrun simctl ui booted appearance "$appearance"
  PAIR_JSON="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" -H 'Content-Type: application/json' -d '{"label":"rn-capture"}' "$BASE/api/pairing/sessions")"
  SECRET="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])' <<<"$PAIR_JSON")"
  export PAIR_URL="$(pairing_link "$SECRET")" EXP_URL
  # Reopen /pair so each appearance exercises a fresh one-time pairing.
  # A cold first appearance rebuilds the JS bundle before the pairing screen
  # answers; measured at over a minute on an erased simulator, and 60s inside
  # the flow was not enough on its own. Every wait stays bounded.
  bounded_run "$MAESTRO_LIMIT" maestro test -e PAIR_URL="$PAIR_URL" -e EXP_URL="$EXP_URL" ${TARGET_ENV[@]+"${TARGET_ENV[@]}"} --debug-output "$BUILD_DIR/maestro" "$ROOT/scripts/rn/flows/$JOURNEY.yaml" >"$BUILD_DIR/maestro.log" 2>&1 || fail 'Maestro journey'
  FILE="$OUT/$WIDTH-$JOURNEY-$appearance.png"
  bounded_run 15 xcrun simctl io booted screenshot "$FILE" >"$BUILD_DIR/screenshot.log" 2>&1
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
  unset PAIR_URL SECRET PAIR_JSON
done

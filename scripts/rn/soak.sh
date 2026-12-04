#!/usr/bin/env bash
# One ten-minute soak of the RN conversation stream on a simulator, with the
# node taken away for real.
#
# The Jest soak (#983) proves the event rules with fake timers. This harness
# proves the same rules against a real socket, a real daemon and the shipped
# app: two 20s silent stalls (under `SSE_IDLE_TIMEOUT_MS = 45_000`, so nothing
# may paint), one 90s stall (the stream gives up and retries, one band), and a
# hard restart that must not lose or repeat a message.
#
# The app talks to a logging TCP proxy in front of the daemon. The proxy is the
# only place the reconnect cursor is observable: `mobile-rn/src/thread/stream.ts`
# puts `after_seq` on `/api/events`, and the daemon does not read it yet. Every
# other wait is bounded (AGENTS.md §13), and a phase that cannot be induced is
# recorded as an error, never silently skipped.
#
# Usage:
#   ./scripts/rn/soak.sh                 # the real run, ~11 minutes
#   ./scripts/rn/soak.sh --plan-json     # the phase plan, boots nothing
#   ./scripts/rn/soak.sh --driver-check-only  # the UI-driver pre-flight only
#   ./scripts/rn/soak.sh --out DIR       # screenshots land in DIR (default
#                                        # rsi/state/shots/rn-stream-soak-sim);
#                                        # soak.json lands in rsi/state/
#
# Never touches :7777 or ~/.kin: the daemon, state and logs live in a mktemp
# directory deleted at the end. Screenshots stay under rsi/state (gitignored).
set -euo pipefail
set +x
umask 077

SLUG=rn-stream-soak-sim
DEVICE='iPhone 17e'
OUT=
PLAN=0
DRIVER_CHECK_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --plan-json) PLAN=1; shift ;;
    --driver-check-only) DRIVER_CHECK_ONLY=1; shift ;;
    --out)
      [[ $# -ge 2 ]] || { printf 'PRECONDITION arguments: --out needs a value\n' >&2; exit 2; }
      OUT="$2"; shift 2 ;;
    --device)
      [[ $# -ge 2 ]] || { printf 'PRECONDITION arguments: --device needs a value\n' >&2; exit 2; }
      DEVICE="$2"; shift 2 ;;
    *) printf 'PRECONDITION arguments: unknown option %s\n' "$1" >&2; exit 2 ;;
  esac
done
[[ "$DEVICE" == 'iPhone 17e' ]] || { printf 'PRECONDITION device: only iPhone 17e is wired\n' >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
OUT="${OUT:-$ROOT/rsi/state/shots/$SLUG}"
# The lane's evidence dir holds images only (`.png`/`.aria.txt`/`walk.json`);
# the run's machine-readable verdict lives beside it, not inside it.
SHOTS="$OUT"
SOAK_JSON="$ROOT/rsi/state/$SLUG.soak.json"

# The phase table is the run's contract; `--plan-json` prints it and every
# consumer (the hermetic suite, the PR body) reads the same numbers.
PHASE_NAMES=(baseline blip-1 settle-1 blip-2 settle-2 stall recover-1 restart recover-2)
PHASE_KINDS=(settle blip settle blip settle stall recover restart recover)
PHASE_SECONDS=(150 20 90 20 90 90 90 5 90)
SAMPLE_INTERVAL_S=5
SCREENSHOT_INTERVAL_S=15
# iPhone 17e points; Maestro's element frames are in the same unit.
SCREEN_WIDTH=390
SCREEN_HEIGHT=844
MEMORY_FLOOR_MB=4096
SWAP_FLOOR_MB=512

# Bound one hierarchy poll from the phase table, not from a literal: two hung
# polls plus the gap between them must fit inside half the long stall, or the
# sampler can spend the whole band inside `maestro hierarchy` (measured in
# mobile-rn/EVIDENCE.md「2026-12-03 R-rn-stall-band-soak」: two 45s polls at
# 746.2s and 797.8s covered the 90s stall and no sample landed inside it).
STALL_SECONDS=0
for index in "${!PHASE_KINDS[@]}"; do
  [[ "${PHASE_KINDS[index]}" == stall ]] || continue
  seconds="${PHASE_SECONDS[index]}"
  if (( STALL_SECONDS == 0 || seconds < STALL_SECONDS )); then STALL_SECONDS="$seconds"; fi
done
[[ "$STALL_SECONDS" -gt 0 ]] || {
  printf 'PRECONDITION plan: the phase table has no stall phase\n' >&2; exit 2
}
PROBE_TIMEOUT_S=$(( STALL_SECONDS / 6 ))
# The UI driver is the first thing that can wedge before sampling: on
# 2026-12-04 a freshly erased iPhone 17e spent 290s (04:04) and then 146s
# (04:33) inside Maestro's XCTest-driver startup before exiting
# IOSDriverTimeoutException, so neither run took one sample. One hierarchy
# probe is bound to two stall phases (90 x 2 = 180s): Maestro's own readiness
# timeout reported at 146s, so 180s leaves 34s of headroom over the slowest
# observed failure report, and the 04:04 wedge is still cut ~110s earlier.
# One reset plus the retry fits the 600s Maestro bound the pairing step
# already carries. Each bounded step may overrun by timeout's 3s kill-after
# grace, and the hung-shutdown fallback adds the 10s Simulator kill plus a
# second 20s shutdown: 2 x (180 + 3) + (20 + 3) + (10 + 3) + (20 + 3) +
# (45 + 3) + (60 + 3) = 536s < 600s.
DRIVER_PROBE_TIMEOUT_S=$(( STALL_SECONDS * 2 ))
SCREENSHOT_TIMEOUT_S=15
if (( 2 * PROBE_TIMEOUT_S + SAMPLE_INTERVAL_S >= STALL_SECONDS / 2 )); then
  printf 'PRECONDITION plan: two %ss probes plus a %ss gap must fit inside half the %ss stall\n' \
    "$PROBE_TIMEOUT_S" "$SAMPLE_INTERVAL_S" "$STALL_SECONDS" >&2
  exit 2
fi
# The seeded answer's first line and its final row (the live edge the reading
# pane follows). `scripts/journeys_fake_agent/claude` writes both; the
# classifier judges survival at the top and at the edge, because the top
# scrolls out of the visible tree once the list follows the answer.
TRANSCRIPT_MARKER='Tablet reading fixture'
TRANSCRIPT_LIVE_EDGE_MARKER='Final row: the tablet reading answer ends here'

plan_json() {
  local phases="" total=0 index
  for index in "${!PHASE_NAMES[@]}"; do
    total=$((total + PHASE_SECONDS[index]))
    phases+="${phases:+,}{\"name\":\"${PHASE_NAMES[index]}\",\"kind\":\"${PHASE_KINDS[index]}\",\"seconds\":${PHASE_SECONDS[index]}}"
  done
  printf '{"device":"%s","sample_interval_s":%d,"screenshot_interval_s":%d,' \
    "$DEVICE" "$SAMPLE_INTERVAL_S" "$SCREENSHOT_INTERVAL_S"
  printf '"probe_timeout_s":%d,"screenshot_timeout_s":%d,' \
    "$PROBE_TIMEOUT_S" "$SCREENSHOT_TIMEOUT_S"
  printf '"driver_probe_timeout_s":%d,' "$DRIVER_PROBE_TIMEOUT_S"
  # The post-pairing warm-up reuses the same derived bound: the suite and the
  # PR body read one number for "how long the UI driver may take to answer".
  printf '"warm_timeout_s":%d,' "$DRIVER_PROBE_TIMEOUT_S"
  # The shot goes first when both fall due: a hung probe otherwise delays the
  # one in-stall screenshot and the sample's t_s stops being its capture time.
  printf '"screenshot_before_probe":true,"screen":{"width":%d,"height":%d},' \
    "$SCREEN_WIDTH" "$SCREEN_HEIGHT"
  printf '"memory_floor_mb":%d,"swap_floor_mb":%d,"out":"%s",' \
    "$MEMORY_FLOOR_MB" "$SWAP_FLOOR_MB" "$OUT"
  printf '"transcript_markers":["%s"],"transcript_live_edge_markers":["%s"],' \
    "$TRANSCRIPT_MARKER" "$TRANSCRIPT_LIVE_EDGE_MARKER"
  printf '"phases":[%s],"total_seconds":%d}\n' "$phases" "$total"
}
if [[ "$PLAN" == 1 ]]; then
  plan_json
  exit 0
fi

# Identical to scripts/rn-capture.sh's memory reading: the simulator plus Metro
# plus the daemon needs the headroom, and a run that pushes through a starved
# host produces timing evidence nobody can trust.
precondition() { printf 'PRECONDITION %s\n' "$*" >&2; exit 2; }
bounded_run() {
  local limit="$1" rc=0
  shift
  timeout --kill-after=3 "$limit" "$@" || rc=$?
  if [[ "$rc" == 124 || "$rc" == 137 ]]; then
    printf 'no verdict: command exceeded %ss\n' "$limit" >&2
  fi
  return "$rc"
}
# The simulator belongs to the lane whose pid the slot names; outside a lane
# (a human shell) there is no slot and the host is the human's. Cleanup and the
# standalone driver check share this one rule: a lane that does not own the
# slot never shuts down, boots or kills the device a live run is using.
simulator_owned() {
  [[ -z "${RSI_LANE_PID:-}" || -z "${RSI_SIM_SLOT:-}" ]] && return 0
  [[ "$(cat "$RSI_SIM_SLOT/pid" 2>/dev/null || true)" == "$RSI_LANE_PID" ]]
}
# The standalone check may run when no other lane holds the simulator: a
# missing slot is free (the boot shim will acquire it), a slot naming this lane
# is ours, and a slot naming another owner is theirs.
simulator_free_or_owned() {
  simulator_owned && return 0
  [[ -n "${RSI_LANE_PID:-}" && -n "${RSI_SIM_SLOT:-}" && ! -e "$RSI_SIM_SLOT" ]]
}
# Resolve this soak's device to its UDID before touching it, for the same
# reason the capture does: the literal `booted` target would drive whichever
# simulator happens to be up — possibly a parallel capture's — and "any device
# is booted" would refuse a soak beside an unrelated booted device. While this
# soak owns the device it names the UDID in its lane's lock dir, so a lane
# ending leaves it up (lane_release_host reads live lanes' claims).
soak_resolve_device() {
  local available booted BOOTED_STATE
  available="$(bounded_run 10 xcrun simctl list devices available -j)" || precondition 'simulator: xcrun simctl list devices available failed'
  SOAK_UDID="$(python3 -c 'import json,sys
name = sys.argv[1]
for devices in json.load(sys.stdin)["devices"].values():
    for device in devices:
        if device.get("name") == name and device.get("udid"):
            print(device["udid"])
            sys.exit(0)
sys.exit(3)' "$DEVICE" <<<"$available")" || precondition "simulator: $DEVICE is not an available simulator on this host"
  booted="$(bounded_run 10 xcrun simctl list devices booted -j)" || precondition 'simulator: the booted device list could not be read'
  BOOTED_STATE="$(python3 -c 'import json,sys
udid = sys.argv[1]
print("booted" if any(d.get("udid") == udid for ds in json.load(sys.stdin)["devices"].values() for d in ds) else "free")' "$SOAK_UDID" <<<"$booted")" || precondition 'simulator: the booted device list could not be read'
  if [[ "$BOOTED_STATE" == booted ]]; then
    precondition "simulator: $DEVICE ($SOAK_UDID) is already booted; leave its owner alone"
  fi
  SIM_CLAIM=""
  if [[ -n "${RSI_LANE_LOCK:-}" && -d "$RSI_LANE_LOCK" ]]; then
    SIM_CLAIM="$RSI_LANE_LOCK/sim.$SOAK_UDID"
    : > "$SIM_CLAIM"
  fi
}

# The last line that looks like the driver's own failure, or the last output
# line when it printed no recognisable exception. The precondition quotes it
# verbatim; a summary would hide which service wedged.
driver_error_line() {
  local line
  line="$(grep -E 'IOSDriverTimeoutException|ConnectException|DTServiceHubClient|Exception|[Ee]rror' "$1" 2>/dev/null | tail -1 || true)"
  if [[ -z "$line" ]]; then
    line="$(grep -v '^[[:space:]]*$' "$1" 2>/dev/null | tail -1 || true)"
  fi
  printf '%s' "${line:-the probe produced no output}"
}
driver_probe() {
  bounded_run "$DRIVER_PROBE_TIMEOUT_S" maestro --device "$SOAK_UDID" hierarchy --no-ansi >"$1" 2>&1
}
# One bounded service-hub reset: shutdown, boot, bootstatus. Only a shutdown
# that hangs earns the Simulator app kill; every step has its own bound.
driver_reset() {
  local log="$BUILD_DIR/driver-reset.log" rc=0
  bounded_run 20 xcrun simctl shutdown "$SOAK_UDID" >>"$log" 2>&1 || rc=$?
  # Only a shutdown that hit its bound is the wedge the Simulator app kill
  # recovers from; an immediate error (the device is already down) is not.
  if [[ "$rc" == 124 || "$rc" == 137 ]]; then
    bounded_run 10 killall Simulator >>"$log" 2>&1 || true
    bounded_run 20 xcrun simctl shutdown "$SOAK_UDID" >>"$log" 2>&1 || true
  fi
  SIM_ATTEMPTED=1
  bounded_run 45 xcrun simctl boot "$SOAK_UDID" >>"$log" 2>&1 || return 1
  bounded_run 60 xcrun simctl bootstatus "$SOAK_UDID" -b >>"$log" 2>&1 || return 1
}
# One probe, at most one reset, one retry. A second failure is a precondition
# and the phase table is never started, so a blind run leaves no samples.
driver_preflight() {
  local first="$BUILD_DIR/driver-probe.log"
  local retry="$BUILD_DIR/driver-probe-retry.log"
  if driver_probe "$first"; then return 0; fi
  if grep -q 'is not connected' "$first"; then
    printf 'driver-preflight: device is shut down; booting it once\n' >&2
  else
    printf 'driver-preflight: %s; resetting the simulator once\n' \
      "$(driver_error_line "$first")" >&2
  fi
  driver_reset || precondition "maestro-driver: $(driver_error_line "$first"); the simulator reset failed"
  if driver_probe "$retry"; then return 0; fi
  precondition "maestro-driver: $(driver_error_line "$retry")"
}
# The pre-flight above runs before `simctl erase`, install and launch, so its
# driver is cold again by the time the sampler starts. #1009's real run proved
# the cost: pairing succeeded, then the sampler's first 16 hierarchy probes
# were killed at the 15s sample bound and all 9 baseline samples were blind.
# Warm the sampler's exact command once, after pairing and before the sampler
# starts, under the same phase-derived bound (DRIVER_PROBE_TIMEOUT_S) the
# pre-flight uses. A warm probe that never answers is a precondition, never a
# blind run: no phase may be recorded behind a driver that cannot answer.
driver_warm() {
  local log="$BUILD_DIR/driver-warm.log" start end
  start="$(now_s)"
  if ! bounded_run "$DRIVER_PROBE_TIMEOUT_S" maestro --device "$SOAK_UDID" hierarchy --no-ansi --no-reinstall-driver >"$log" 2>&1; then
    precondition "maestro-warm: $(driver_error_line "$log")"
  fi
  end="$(now_s)"
  printf 'driver-warm: seconds=%s\n' "$(python3 -c "print(round($end - $start, 2))")"
}
redact() {
  sed -E -e 's/(token=)[^[:space:]"<>]+/\1<redacted>/g' \
    -e 's/(Bearer )[A-Za-z0-9._~+/=-]+/\1<redacted>/g'
}
now_s() { python3 -c 'import time; print(time.time())'; }
now_offset() { python3 -c "import time; print(round(time.time() - $RUN_START, 2))"; }
free_port() {
  python3 - <<'PY'
import socket
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    print(sock.getsockname()[1])
PY
}

BUILD_DIR="$(mktemp -d "${TMPDIR:-/tmp}/kin-rn-soak.XXXXXX")"
STATE="$BUILD_DIR/state"
mkdir -p "$STATE" "$SHOTS"
PIDS=()
DAEMON_PID=""
SAMPLER_PID=""
SIM_ATTEMPTED=0
SOAK_UDID=""
SIM_CLAIM=""
RUN_START="$(now_s)"
PHASES_LOG="$BUILD_DIR/phases.jsonl"
SAMPLES_LOG="$BUILD_DIR/samples.jsonl"
REQUESTS_LOG="$BUILD_DIR/stream-requests.jsonl"
PLAN_FILE="$BUILD_DIR/plan.json"

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  for log in daemon proxy metro maestro hierarchy; do
    [[ -f "$BUILD_DIR/$log.log" ]] || continue
    printf -- '--- %s (tail) ---\n' "$log" >&2
    tail -40 "$BUILD_DIR/$log.log" | redact >&2
  done
  exit 1
}

cleanup() {
  local status=$? pid
  [[ -n "$SAMPLER_PID" ]] && touch "$BUILD_DIR/sampling.stop" 2>/dev/null || true
  if [[ -n "$SAMPLER_PID" ]]; then wait "$SAMPLER_PID" 2>/dev/null || true; fi
  # A stopped daemon does not handle TERM; wake it before asking it to leave.
  [[ -n "$DAEMON_PID" ]] && kill -CONT "$DAEMON_PID" 2>/dev/null || true
  for pid in "${PIDS[@]:-}"; do
    [[ -z "$pid" ]] && continue
    kill -TERM "$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]:-}"; do
    [[ -z "$pid" ]] && continue
    wait "$pid" 2>/dev/null || true
  done
  if [[ "$SIM_ATTEMPTED" == 1 ]] && simulator_owned && [[ -n "$SOAK_UDID" ]]; then
    bounded_run 20 xcrun simctl shutdown "$SOAK_UDID" >/dev/null 2>&1 || true
  fi
  # The claim is this run's alone: it ends with the device this trap shut down.
  [[ -z "${SIM_CLAIM:-}" ]] || rm -f "$SIM_CLAIM"
  rm -rf "$BUILD_DIR"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The driver pre-flight doubles as a self-check: it needs no daemon, Metro,
# seed or real simulator, so `--driver-check-only` runs only the probe and its
# one reset/retry and exits before any run precondition below.
if [[ "$DRIVER_CHECK_ONLY" == 1 ]]; then
  export PATH="$ROOT/rsi/runtime/shim:$PATH:$HOME/.maestro/bin"
  for tool in timeout maestro xcrun; do
    command -v "$tool" >/dev/null || precondition "tool: $tool is missing; never installed automatically"
  done
  # The probe can reset the simulator (shutdown, killall, boot). A check is a
  # self-test, not permission to take a device a live lane owns: a foreign slot
  # owner stops the run before the first probe touches anything.
  simulator_free_or_owned || precondition 'simulator: the lane slot is held by another owner; leave its device alone'
  soak_resolve_device
  driver_preflight
  printf 'driver-check: ok\n'
  exit 0
fi

for tool in timeout python3 go curl npx; do
  command -v "$tool" >/dev/null || precondition "tool: $tool is missing; never installed automatically"
done
[[ -d "$ROOT/mobile-rn/node_modules" ]] || precondition 'node_modules: mobile-rn/node_modules is missing'
EXPO_APP="$HOME/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app"
[[ -d "$EXPO_APP" ]] || precondition 'expo-cache: Expo Go 58.0.7 missing from ~/.expo/ios-simulator-app-cache/'
export PATH="$ROOT/rsi/runtime/shim:$PATH:$HOME/.maestro/bin"
command -v maestro >/dev/null || precondition 'maestro: executable is missing'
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
if ! python3 - "$MEM_FREE" "$SWAP_FREE" "$MEMORY_FLOOR_MB" "$SWAP_FLOOR_MB" <<'PY'
import sys
sys.exit(0 if float(sys.argv[1]) >= int(sys.argv[3]) and float(sys.argv[2]) >= int(sys.argv[4]) else 1)
PY
then
  precondition "memory: memory_available_mib=$MEM_FREE swap_free_mib=$SWAP_FREE; require $MEMORY_FLOOR_MB / $SWAP_FLOOR_MB"
fi

PORT="$(free_port)"
PROXY_PORT="$(free_port)"
while [[ "$PROXY_PORT" == "$PORT" ]]; do PROXY_PORT="$(free_port)"; done
BASE="http://127.0.0.1:$PORT"
PROXY_BASE="http://127.0.0.1:$PROXY_PORT"
METRO_PORT="$(free_port)"
while [[ "$METRO_PORT" == "$PORT" || "$METRO_PORT" == "$PROXY_PORT" ]]; do METRO_PORT="$(free_port)"; done
EXP_URL="exp://127.0.0.1:$METRO_PORT"
printf 'daemon=%s proxy=%s state=%s device=%s metro=%s\n' "$BASE" "$PROXY_BASE" "$STATE" "$DEVICE" "$EXP_URL"

# The logging relay. Raw byte forwarding keeps SSE streaming; only the
# client-to-node request lines are parsed, so a chunked or heartbeating
# response is untouched. Every request line is one JSON record with its wall
# clock, which is how the classifier places `after_seq` in a phase.
cat >"$BUILD_DIR/proxy.py" <<'PY'
import asyncio, json, sys, time

LISTEN_PORT, UPSTREAM_PORT, LOG = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
METHODS = (b"GET ", b"POST ", b"PUT ", b"DELETE ", b"PATCH ", b"HEAD ")


def log_request(target):
    with open(LOG, "a") as handle:
        handle.write(json.dumps({"t": time.time(), "target": target}) + "\n")


async def relay(reader, writer, scan):
    buffer = b""
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            if scan:
                buffer += chunk
                while b"\r\n" in buffer:
                    line, buffer = buffer.split(b"\r\n", 1)
                    if line.startswith(METHODS):
                        parts = line.split(b" ")
                        if len(parts) >= 2:
                            log_request(parts[1].decode("latin-1"))
                if len(buffer) > 65536:
                    buffer = buffer[-4096:]
            writer.write(chunk)
            await writer.drain()
    except (ConnectionError, OSError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def handle(client_reader, client_writer):
    try:
        upstream_reader, upstream_writer = await asyncio.open_connection(
            "127.0.0.1", UPSTREAM_PORT
        )
    except OSError:
        client_writer.close()
        return
    await asyncio.gather(
        relay(client_reader, upstream_writer, True),
        relay(upstream_reader, client_writer, False),
    )


async def main():
    server = await asyncio.start_server(handle, "127.0.0.1", LISTEN_PORT)
    async with server:
        await server.serve_forever()


asyncio.run(main())
PY
python3 "$BUILD_DIR/proxy.py" "$PROXY_PORT" "$PORT" "$REQUESTS_LOG" >"$BUILD_DIR/proxy.log" 2>&1 &
PIDS+=("$!")

export PATH="$ROOT/scripts/journeys_fake_agent:$PATH"
export KIN_CLAUDE_BIN="$ROOT/scripts/journeys_fake_agent/claude"
export KIN_STATE_DIR="$STATE" KIN_BASE="$PROXY_BASE" TMPDIR="$BUILD_DIR/seed-tmp"
mkdir -p "$TMPDIR"
bounded_run 180 go build -o "$BUILD_DIR/kin" ./cmd/kin >"$BUILD_DIR/build.log" 2>&1 || fail 'go build'
BIN="$BUILD_DIR/kin"

start_daemon() {
  "$BIN" serve --port "$PORT" >>"$BUILD_DIR/daemon.log" 2>&1 &
  DAEMON_PID=$!
  PIDS+=("$DAEMON_PID")
}
wait_http() {
  local url="$1" limit="$2" until_time=$((SECONDS + $2))
  while (( SECONDS < until_time )); do
    if bounded_run 3 curl -fsS --connect-timeout 1 --max-time 2 "$url" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}
start_daemon
wait_http "$BASE/api/health" 30 || fail 'daemon readiness'
KIN_TOKEN="$(cat "$STATE/token")"
export KIN_TOKEN
bounded_run 120 python3 scripts/journeys_seed.py >"$BUILD_DIR/seed.log" 2>&1 || fail 'journey seed'

# The same long reading fixture scripts/rn-capture.sh creates: the standard
# seed has no long answer, and the transcription marker below is its proof.
TASK_BODY="$(python3 - "$STATE" <<'PYBODY'
import json, sys
print(json.dumps(dict(cwd=sys.argv[1], prompt="[seed] reading", title="[seed] reading",
                     agent="claude-code", permission_mode="yolo", workspace_mode="shared")))
PYBODY
)"
TASK="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" -H 'Content-Type: application/json' -d "$TASK_BODY" "$BASE/api/tasks")" || fail 'reading fixture'
TASK_ID="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])' <<<"$TASK")"
READY=0
for ((i=0; i<30; i++)); do
  TASK="$(bounded_run 5 curl -fsS --max-time 3 -H "Authorization: Bearer $KIN_TOKEN" "$BASE/api/tasks/$TASK_ID")" || fail 'reading fixture read'
  STATUS="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])' <<<"$TASK")"
  if [[ "$STATUS" == succeeded ]]; then READY=1; break; fi
  [[ "$STATUS" != failed && "$STATUS" != canceled ]] || fail "reading fixture: $STATUS"
  sleep 1
done
[[ "$READY" == 1 ]] || fail 'reading fixture did not finish before deadline'

if ! bounded_run 3 curl -fsS --max-time 2 "http://127.0.0.1:$METRO_PORT/" >/dev/null 2>&1; then
  timeout --kill-after=3 1800 bash -c 'cd "$1"; exec npx --no-install expo start --offline --port "$2"' bash "$ROOT/mobile-rn" "$METRO_PORT" >"$BUILD_DIR/metro.log" 2>&1 &
  PIDS+=("$!")
fi
wait_http "http://127.0.0.1:$METRO_PORT/" 90 || fail 'Metro readiness'

soak_resolve_device
SIM_ATTEMPTED=1
bounded_run 60 xcrun simctl erase "$SOAK_UDID"
bounded_run 45 xcrun simctl boot "$SOAK_UDID"
bounded_run 60 xcrun simctl bootstatus "$SOAK_UDID" -b
bounded_run 120 xcrun simctl install "$SOAK_UDID" "$EXPO_APP"
# A dead XCTest driver would otherwise consume the whole pairing step (600s)
# before the first phase; probe it under the phase-derived bound, reset the
# service hub once, retry once, and only then start the run.
driver_preflight
# Expo Go's floating dev button covers the header; hide it before launch.
bounded_run 60 xcrun simctl spawn "$SOAK_UDID" defaults write host.exp.Exponent EXDevMenuShowFloatingActionButton -bool false
bounded_run 60 xcrun simctl launch "$SOAK_UDID" host.exp.Exponent

PAIR_JSON="$(bounded_run 10 curl -fsS --max-time 8 -X POST -H "Authorization: Bearer $KIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"label":"rn-stream-soak"}' "$BASE/api/pairing/sessions")" || fail 'pairing session'
SECRET="$(python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])' <<<"$PAIR_JSON")"
pairing_link() { printf '%s/pair?pairing=1&token=%s' "$PROXY_BASE" "$1"; }
export PAIR_URL="$(pairing_link "$SECRET")" EXP_URL
bounded_run 600 maestro test --device "$SOAK_UDID" -e PAIR_URL="$PAIR_URL" -e EXP_URL="$EXP_URL" \
  --debug-output "$BUILD_DIR/maestro" "$ROOT/scripts/rn/flows/soak.yaml" \
  >"$BUILD_DIR/maestro.log" 2>&1 || fail 'Maestro pairing/reading journey'
# Pairing just drove the UI; the sampler must inherit that warm driver.
driver_warm
printf 'opened=%s marker=%s\n' "$TASK_ID" 'Tablet reading fixture'

task_max_seq() {
  local body
  body="$(bounded_run 10 curl -fsS --max-time 8 -H "Authorization: Bearer $KIN_TOKEN" \
    "$BASE/api/tasks/$TASK_ID/events")" || return 1
  python3 -c 'import json,sys; evs=json.load(sys.stdin); print(max((e["seq"] for e in evs), default=0))' <<<"$body"
}

# The sampler is the only reader of the screen. scripts/rn/soak_sample.py
# bounds each hierarchy poll, kills a hung probe's process group, keeps only
# the texts whose element frame is on screen, and takes the shot before the
# probe when both fall due. It samples against the same plan file every other
# consumer reads.
sampler() {
  python3 -B "$ROOT/scripts/rn/soak_sample.py" \
    --plan "$PLAN_FILE" \
    --probe "maestro --device $SOAK_UDID hierarchy --no-ansi --no-reinstall-driver" \
    --shot "xcrun simctl io $SOAK_UDID screenshot" \
    --log "$SAMPLES_LOG" \
    --stop-file "$BUILD_DIR/sampling.stop" \
    --shots-dir "$SHOTS" \
    --probe-output "$BUILD_DIR/hierarchy.json" \
    --probe-log "$BUILD_DIR/hierarchy.log" \
    --run-start "$RUN_START"
}

record_phase() {
  python3 - "$PHASES_LOG" "$1" "$2" "$3" "$4" "$5" "$6" <<'PY'
import json, sys

path, name, kind, start_s, end_s, expected, error = sys.argv[1:]
entry = {
    "name": name,
    "kind": kind,
    "start_s": float(start_s),
    "end_s": float(end_s),
}
if expected:
    entry["expected_after_seq"] = int(expected)
if error:
    entry["error"] = error
with open(path, "a") as handle:
    handle.write(json.dumps(entry) + "\n")
PY
}

plan_json >"$PLAN_FILE"
sampler &
SAMPLER_PID=$!
# Give the first sample a moment so a blind sampler fails at the control case,
# not at "no samples".
sleep 2

phase_error=""
for index in "${!PHASE_NAMES[@]}"; do
  name="${PHASE_NAMES[index]}"
  kind="${PHASE_KINDS[index]}"
  seconds="${PHASE_SECONDS[index]}"
  phase_error=""
  expected=""
  case "$kind" in
    blip|stall|restart)
      expected="$(task_max_seq)" || {
        expected=""
        phase_error="could not read the task's last seq before $name"
      }
      ;;
  esac
  start_s="$(now_offset)"
  printf 'phase %s kind=%s seconds=%s expected_after_seq=%s\n' \
    "$name" "$kind" "$seconds" "${expected:-none}"
  case "$kind" in
    blip|stall)
      if kill -STOP "$DAEMON_PID" 2>/dev/null; then
        sleep "$seconds"
        kill -CONT "$DAEMON_PID" 2>/dev/null || phase_error="${phase_error:+$phase_error; }could not resume the daemon"
      else
        phase_error="${phase_error:+$phase_error; }could not stop the daemon"
      fi
      ;;
    restart)
      kill -KILL "$DAEMON_PID" 2>/dev/null || phase_error="${phase_error:+$phase_error; }could not kill the daemon"
      sleep 1
      start_daemon
      wait_http "$BASE/api/health" 30 || phase_error="${phase_error:+$phase_error; }the restarted daemon never became healthy"
      ;;
    *)
      sleep "$seconds"
      ;;
  esac
  end_s="$(now_offset)"
  record_phase "$name" "$kind" "$start_s" "$end_s" "$expected" "$phase_error"
  # A shot at every phase boundary, beside the fixed cadence: the transition is
  # the moment a banner would appear, and the sampler may be mid-poll then.
  bounded_run 15 xcrun simctl io "$SOAK_UDID" screenshot \
    "$SHOTS/phase-$(printf '%02d' "$index")-$name.png" >/dev/null 2>&1 \
    || printf 'phase %s: boundary screenshot failed\n' "$name" >&2
  [[ -z "$phase_error" ]] || printf 'phase-error %s: %s\n' "$name" "$phase_error" >&2
done

touch "$BUILD_DIR/sampling.stop"
wait "$SAMPLER_PID" 2>/dev/null || true
SAMPLER_PID=""

# Assemble the one file the classifier reads. The phases are authoritative for
# the windows; samples and requests carry epoch-relative seconds.
python3 - "$SOAK_JSON" "$PHASES_LOG" "$SAMPLES_LOG" "$REQUESTS_LOG" "$RUN_START" "$DEVICE" \
  "$TRANSCRIPT_MARKER" "$TRANSCRIPT_LIVE_EDGE_MARKER" <<'PY'
import json, os, sys

(
    out,
    phases_log,
    samples_log,
    requests_log,
    run_start,
    device,
    marker,
    live_edge_marker,
) = sys.argv[1:]
run_start = float(run_start)


def read_jsonl(path):
    if not os.path.exists(path):
        return []
    entries = []
    with open(path) as handle:
        for line in handle:
            line = line.strip()
            if line:
                entries.append(json.loads(line))
    return entries


phases = read_jsonl(phases_log)
samples = read_jsonl(samples_log)
requests = [
    {"t_s": round(entry["t"] - run_start, 2), "target": entry["target"]}
    for entry in read_jsonl(requests_log)
]
# Only requests the app made; the harness talks to the daemon directly.
payload = {
    "run": {"device": device, "started_at": run_start},
    "phases": phases,
    "samples": samples,
    "stream_requests": requests,
    "transcript_markers": [marker],
    "transcript_live_edge_markers": [live_edge_marker],
}
with open(out, "w") as handle:
    json.dump(payload, handle, ensure_ascii=False, indent=1)
print(f"wrote={out} phases={len(phases)} samples={len(samples)} requests={len(requests)}")
PY

# A failed run still leaves its evidence: the verdict plus the logs it named.
bounded_run 60 python3 -B "$ROOT/scripts/rn/soak.py" "$SOAK_JSON" || {
  status=$?
  printf 'verdict: RED (exit %s)\n' "$status" >&2
  exit "$status"
}
printf 'verdict: green; screenshots=%s soak=%s\n' "$SHOTS" "$SOAK_JSON"

#!/usr/bin/env bash
# Shared heavy build/test mutex across agents and timers.
set -euo pipefail
LOCK_DIR="${OPENKIN_HEAVY_LOCK:-/tmp/openkin-heavy.lock}"
WAIT_SEC="${OPENKIN_HEAVY_WAIT_SEC:-300}"
OWN_LOCK=0
cleanup() { [[ "$OWN_LOCK" == "1" ]] && rm -rf "$LOCK_DIR" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

deadline=$(( $(date +%s) + WAIT_SEC ))
while ! mkdir "$LOCK_DIR" 2>/dev/null; do
  pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
    rm -rf "$LOCK_DIR" 2>/dev/null || true; continue
  fi
  if [[ -d "$LOCK_DIR" && -z "$pid" ]]; then
    sleep 0.2; [[ -f "$LOCK_DIR/pid" ]] || rm -rf "$LOCK_DIR" 2>/dev/null || true
  fi
  if (( $(date +%s) >= deadline )); then
    echo "error: timed out waiting for heavy lock ($LOCK_DIR)" >&2; exit 1
  fi
  sleep 1
done
OWN_LOCK=1
printf '%s\n' "$$" > "$LOCK_DIR/pid"
"$@"

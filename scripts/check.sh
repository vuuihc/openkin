#!/usr/bin/env bash
# Lean OpenKin verification gate.
# Default: fast sprint check (compile + typecheck + RSI runner tests).
# --smoke: default + real daemon startup smoke test.
# --full:  default + full Go/UI/Desktop/RN/Relay test suites + smoke.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MODE="default"
case "${1:-}" in
  "") ;;
  --smoke) MODE="smoke" ;;
  --full) MODE="full" ;;
  *) echo "usage: $0 [--smoke|--full]" >&2; exit 2 ;;
esac

echo "==> Go build"
TMP_BIN="$(mktemp "${TMPDIR:-/tmp}/kin-check.XXXXXX")"
trap 'rm -f "$TMP_BIN"' EXIT
go build -o "$TMP_BIN" ./cmd/kin

echo "==> UI typecheck + build"
(cd "$ROOT/ui" && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/vite build)

if [[ -d "$ROOT/desktop/node_modules" ]]; then
  echo "==> Desktop typecheck"
  (cd "$ROOT/desktop" && ./node_modules/.bin/tsc --noEmit)
else
  echo "warn: desktop/node_modules missing — skipping desktop typecheck" >&2
fi

if [[ -d "$ROOT/mobile-rn/node_modules" ]]; then
  echo "==> Mobile-RN typecheck"
  (cd "$ROOT/mobile-rn" && ./node_modules/.bin/tsc --noEmit)
else
  echo "warn: mobile-rn/node_modules missing — skipping mobile-rn typecheck" >&2
fi

echo "==> RSI runner tests"
python3 -B -m unittest ops/rsi/test_runner.py

if [[ "$MODE" == "smoke" || "$MODE" == "full" ]]; then
  echo "==> Daemon smoke test"
  KIN_SMOKE_REQUIRE_ASSETS=1 "$ROOT/scripts/smoke.sh"
fi

if [[ "$MODE" == "full" ]]; then
  echo "==> Go vet + tests"
  go vet ./...
  go test ./...
  echo "==> UI tests"
  (cd "$ROOT/ui" && ./node_modules/.bin/vitest run)
  echo "==> Relay test + build"
  (cd "$ROOT/relay" && node --test && node --check relay.js)
  if [[ -d "$ROOT/desktop/node_modules" ]]; then
    echo "==> Desktop tests"
    (cd "$ROOT/desktop" && node --test "src/**/*.test.ts")
  fi
  if [[ -d "$ROOT/mobile-rn/node_modules" ]]; then
    echo "==> Mobile-RN tests"
    (cd "$ROOT/mobile-rn" && ./node_modules/.bin/jest --ci)
  fi
fi

echo "OK ($MODE)"

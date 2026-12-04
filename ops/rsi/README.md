# OpenKin RSI v2

Lean mode-driven automation loop replacing the v1 RSI stack.

## Modes (`ops/rsi/config.json`)

- **`sprint`** (default for T3 Code catch-up): `Plan → Execute → ./scripts/check.sh → Land`. Targets ≥60/100 working quality fast on the right skeleton. Skips independent review and full suites.
- **`polish`** (post-feedback): works from `FEEDBACK.md`. Targets ≥90/100 craft with `pstack` refactoring, `./scripts/check.sh --full`, real visual/device checks, and optional review.
- **`off`**: ticks exit immediately at zero cost.

## Commands

```bash
python3 ops/rsi/runner.py status
python3 ops/rsi/runner.py mode sprint   # or polish | off
python3 ops/rsi/runner.py pause "reason"
python3 ops/rsi/runner.py resume
python3 ops/rsi/runner.py tick --dry-run
python3 ops/rsi/runner.py run-once
```

## Guardrails

- Single active runner (`flock` on `/tmp/openkin-rsi-v2.lock`) and shared heavy build mutex (`ops/rsi/heavy.sh`).
- Auto-pauses after 2 consecutive failures (`max_consecutive_failures`).
- Queue items live as `- [ ] ...` checkboxes in `BACKLOG.md` (`sprint`) or `FEEDBACK.md` (`polish`).
- Logs live under `ops/rsi/runs/` (gitignored).

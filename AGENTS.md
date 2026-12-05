# OpenKin Engineering Guide

**Project:** OpenKin · **Product:** Kin (`kin`) · **North Star:** Fast, self-hosted, cross-device console for coding agents — parity with T3 Code first.
**Client Priority:** Mobile-RN iOS app (`mobile-rn/`) first → Desktop Electron (`desktop/` + `ui/`) second.

## Repository Map

- `cmd/` & `internal/` — Go daemon, task engine, adapters, store, Hub/Node, auth
- `ui/` & `web/dist/` — React/TypeScript web console (built via `cd ui && npm run build`; commit `web/dist/index.html`, never `web/dist/assets/`)
- `desktop/` — Electron menu-bar shell supervising `kin`
- `mobile-rn/` — Expo / React Native phone app (`ui/src` shared helpers)
- `relay/` & `api/` — Cloudflare relay worker & `openapi.yaml` contract
- `ops/rsi/` — Mode-driven development loop (`sprint` | `polish` | `off`)
- `PRINCIPLE.md`, `SYSTEM_DESIGN.md`, `docs/adr/` — Product boundaries and ADRs

## Engineering Principles (`pstack`)

1. **Subtract before you add.** Delete dead code, collapse one-caller wrappers, and avoid speculative layers before adding new logic.
2. **Redesign from first principles.** Do not bolt patches onto broken abstractions; reshape cleanly and migrate callers in one wave (no compatibility shims).
3. **Prompt before product machinery.** Prefer an in-session flow or prompt over new tables, state machines, and UI (`PRINCIPLE.md` §5.5).
4. **Preserve unrelated work.** Never reset, overwrite, or reformat changes outside the active task.
5. **Go & UI basics.** Run `gofmt` on edited `.go` files; pass `context.Context`; validate untrusted paths/inputs at boundaries; keep TypeScript strict (`no any`); user-visible strings use `ui` i18n (`en` + `zh`).

## Operating Modes (`ops/rsi/config.json`)

- **`sprint` (default, T3 Code & mobile-first catch-up):** `Locate → Build / Rewrite → ./scripts/check.sh → Land`.
  - Target ≥60/100 working functionality as fast as possible; **direct clean rewrites beat micro-patching around legacy baggage**.
  - Only `./scripts/check.sh` (compile + typecheck + startup smoke) must stay green; update or delete brittle old tests that conflict with a cleaner implementation. Skip upfront audits, independent review, story contracts, mutants, and full test suites.
- **`polish` (post-feedback quality pass):** Work from `ops/rsi/FEEDBACK.md`.
  - Target ≥90/100 via `pstack` refactoring, targeted regression tests (`./scripts/check.sh --full` or package tests), real visual check, and optional single-pass review.

## Red Lines

- Never read, print, or commit secrets (`~/.kin/secrets`, `.env`, `*.key`, `*.p8`, `VOLCENGINE_API_KEY`, keychain entries).
- Never `git push --force` to shared branches or `main`.
- Never destroy live user data (`~/.kin/kin.db`) or break unrelated user services.
- Ask before public releases, infra/schema resets, or destructive external actions.

## Common Commands

```bash
./scripts/check.sh          # Fast sprint gate: build + typecheck + RSI unit tests
./scripts/check.sh --smoke  # Default + boot real daemon smoke test
./scripts/check.sh --full   # Full backend/frontend/desktop/RN/relay test suites + smoke
./scripts/desktop-rebuild.sh # Rebuild UI + kin binary and relaunch local Electron app
python3 ops/rsi/runner.py status
```

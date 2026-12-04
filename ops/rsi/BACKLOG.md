# OpenKin Sprint Backlog (`sprint` mode)

Checked top-to-bottom (`- [ ] ...`). Keep each item small enough for one focused worktree pass.

## Codebase Slimming (`pstack` ~50% Waves)

- [x] Wave 1 (`internal/`): collapse one-caller wrappers, merge thin Go subpackages, trim brittle unit tests, flag unused side-packages for checklist
- [x] Wave 2 (`ui/src/`): consolidate overlapping `components/` & `lib/`, remove retired surface remnants and fragile text-locking tests
- [x] Wave 3 (`mobile-rn/`): slim shared protocol glue and remove redundant visual/contract test shells while keeping core screens green
- [x] Wave 4 (`desktop/` & `scripts/`): simplify Electron shell helpers and keep only essential dev/build/smoke scripts

## T3 Code Feature Catch-Up (F1–F5 Core)

- [ ] F1 instant send continuity: ensure `/new` → `/tasks/:id` transition mounts composer and optimistic user turn with zero skeleton flash
- [ ] F2 mid-run control parity: unified agent/model/permission/cwd pickers plus honest interrupt + follow-up steer controls
- [ ] F3 inline diff review → PR loop: comment on changed diff lines, send comment bundle back to agent, one-button commit/PR status
- [ ] F4 zero-repaint navigation: preserve scroll, draft text, and loaded lists across chat↔chat and project switches
- [ ] F5 phone call-back & Artifacts: deep-link notification directly to approval/question card and fast markdown/HTML artifact reader

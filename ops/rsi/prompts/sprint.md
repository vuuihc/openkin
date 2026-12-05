# Sprint Mode Task Execution (`>= 60/100` Working, Direct & Fast)

Read `AGENTS.md` first (skip long docs or exhaustive codebase audits).

## Rules: Outcome First, No Historical Baggage

- **Start coding fast**: inspect only the entry point and types you need within your first 2-4 tool calls. Do NOT perform exhaustive upfront audits or read test suites before changing code.
- **Rewrite freely**: if an existing screen, component, or state module is tangled with legacy code or awkward abstractions, **rewrite it cleanly from scratch** toward the working target instead of micro-patching around old code.
- **Zero test-hostage-taking**: only `./scripts/check.sh` (or `--smoke` when touching daemon boot/API/console assets) must pass. If an obsolete unit/visual/contract test blocks a cleaner working implementation, **update or delete that brittle test** — never twist the product code to appease legacy tests.
- **Working product > perfection**: implement clean Go / TypeScript following `AGENTS.md` (no secrets leaked, no unrelated edits), verify `./scripts/check.sh` passes, and commit once on this worktree describing what now works.

Do NOT spawn review subagents, self-review passes, story contracts, mutants, or slow full test suites. Finish, verify `./scripts/check.sh`, and commit promptly (aim for <15 min).

## Workflow: `Locate -> Build / Rewrite -> ./scripts/check.sh -> Commit`

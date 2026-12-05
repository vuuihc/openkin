# Sprint Mode Task Execution (`>= 60/100` Working Quality, Maximum Speed)

Read `AGENTS.md` and `SYSTEM_DESIGN.md` first.

## Workflow: `Plan -> Execute -> Check -> Commit`

1. **Plan briefly**: identify the smallest clean change on the right skeleton that completes the task below.
2. **Apply `pstack` subtraction**: delete dead code and collapse redundant wrappers as you go; leave zero compatibility shims.
3. **Execute**: write clear, direct Go / TypeScript following existing patterns (never leak secrets, preserve unrelated work).
4. **Verify**: run `./scripts/check.sh` (or `--smoke` when touching daemon boot/API/console assets). When touching `mobile-rn/`, also run `cd mobile-rn && ./node_modules/.bin/jest --ci --testPathIgnorePatterns=src/release/exportArgs.test.ts` (if screen layout/tokens changed, test visual invariants too). Fix failures immediately.
5. **Commit**: create one clean git commit in this worktree with a concise message describing what works now.

Do NOT write story contracts, mutants, UI inventory entries, or slow full test suites unless directly fixing a regression.

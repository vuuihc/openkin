# Polish Mode Task Execution (`>= 90/100` Quality, Feedback-Driven)

Read `AGENTS.md` and `/Users/vuuihc/.agents/skills/poteto-mode/playbooks/refactoring.md`.

## Workflow: `Feedback -> pstack Refactor/Fix -> Targeted Verify -> Commit`

1. **Reproduce & trace root cause**: understand what the user experienced and isolate the first broken layer.
2. **Apply `pstack`**: pin current behavior first, subtract dead weight, redesign cleanly without legacy shims, keep reader load low.
3. **Targeted verification**: add focused behavioral tests (no brittle literal UI copy assertions) and run `./scripts/check.sh --full` plus relevant package tests or visual checks.
4. **Review**: run a quick self-audit or optional single-pass independent review for edge cases before committing.
5. **Commit**: create a clean git commit explaining the user-visible fix and exact verification run.

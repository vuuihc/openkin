# OpenKin Development Guide

These instructions apply to the entire repository. A more deeply nested
`AGENTS.md` may add or override rules for its subtree.

## Project orientation

- **OpenKin** is the project/brand; **Kin** is the product subject (local agent).
  CLI binary is `kin` (optional alias: `ok`). Data dir remains `~/.kin` unless a
  migration is explicitly planned.
- OpenKin is a Go daemon and CLI with a React/TypeScript console and an Electron
  desktop shell.
- Backend code lives under `cmd/` and `internal/`; console source lives under
  `ui/`; the embedded production console is generated into `web/dist/`.
- Read `PRINCIPLE.md`, `SYSTEM_DESIGN.md`, and relevant ADRs before changing
  product boundaries or persistence models.
- Preserve unrelated working-tree changes. Never reset, overwrite, or silently
  reformat work that is outside the assigned task.
- Prefer existing repo scripts under `scripts/` and Makefile targets over
  inventing ad-hoc shell pipelines. Check `scripts/` and `Makefile` before
  rebuilding, packaging, or restarting local tooling.

## Agent best practices

Industry habits that keep agent-driven changes reviewable and recoverable:

1. **Orient before editing.** Read nearby code, tests, types, and call sites.
   Prefer searching the repo over inventing APIs, paths, or patterns.
2. **Plan, then implement.** For multi-file or cross-layer work, state a short
   plan (goal, files, risks, verification) before writing code. Adjust the plan
   when reality diverges.
3. **Smallest reversible step.** Ship one independently verifiable concern at a
   time (API, storage, UI, docs stay consistent within that concern). Avoid
   speculative abstractions and drive-by cleanups.
3a. **Prompt before product machinery.** For application-layer behavior
   (coaching, wrap-up, memory tidying, cover suggestions), prefer a reviewable
   prompt or in-session flow over hard-coded APIs, tables, state machines, and
   dedicated UI. Hard-code only permission/safety boundaries, durable sources of
   truth, stream/task protocols, and contracts a model cannot reliably guarantee.
   If a feature needs all of schema + REST + special UI to do what a prompt could
   do, stop and simplify. See `PRINCIPLE.md` §5.5 and the technical decision filter.
4. **Tests as the contract.** Add or update tests with behavior changes.
   Reproduce bugs with a failing test when practical; only then fix.
5. **Verify, do not assume.** Run the narrowest relevant checks while iterating,
   then the full applicable suite before handoff. Report any check that could
   not run, with residual risk.
6. **Worktree, gate, then land.** Develop features in a dedicated worktree
   when practical. After checks pass, run the Feature completion gate
   (review with DeepSeek/sonnet by default, escalate only when necessary,
   then commit, integrate/release, desktop rebuild)—do not wait for a reminder. In a Kin-managed workspace exposing
   `mcp__kin__complete_workspace`, let Kin integrate and release; never remove
   the current Kin worktree yourself. Do not commit known-failing work unless
   the user explicitly requests a checkpoint.
7. **Clear commit messages.** Use Conventional Commits that explain *why*, not
   only *what* changed. Prefer:
   - `feat(scope): …` / `fix(scope): …` / `refactor(scope): …` /
     `test(scope): …` / `docs(scope): …` / `chore(scope): …`
   - Subject ≤ ~72 chars, imperative mood (`add`, `fix`, `extract`).
   - Body when non-obvious: motivation, user-visible effect, follow-ups, or
     risks. One logical change per commit; split mixed concerns.
8. **Self-review the diff.** Before committing or declaring done, re-read the
   staged change: correctness, edge cases, secrets, unrelated noise, and
   missing tests or i18n.
9. **Leave the tree intentional.** Prefer a clean working tree at handoff. If
   anything remains uncommitted, list it and why.
10. **Escalate uncertainty.** Ask before destructive ops, public API breaks,
    schema resets, dependency-wide upgrades, network publication, or anything
    that affects external systems. If stuck after a few honest attempts, stop
    and summarize what failed.
11. **Every async answer carries its origin.** Reads, callbacks, pushes and
    background refreshes that can land after the reader moved on carry a
    generation, visit or flow id and are dropped or retargeted when the
    screen, machine or draft that asked is no longer current; test with two
    concurrent flows and one late answer.
12. **New checks enter the gate in the same change.** Every new test suite,
    guard, probe module or workspace package is named by an executing job in
    `scripts/check.sh` (not only a change-detection glob) in the same commit,
    and the gate's own output proves it ran; a suite nobody wires is a green
    light for a regression.
13. **Bound every external wait.** Each dispatched model call, shell command,
    search or fetch runs under an explicit timeout shorter than the watchdog
    that encloses it, kills its process tree on expiry, and reports "no
    verdict" instead of a fabricated one; a path with no bound is a defect
    even if it has never hung.
14. **A delivered item is claimed once.** An item already present in the
    durable delivery record cannot be claimed or re-delivered; the claim and
    the delivery record are the same write, and a deliberate redo needs an
    explicit flag and a note. Queue readers consult that record, never prose
    status notes.
15. **No disposition without reproduction.** A failing walk, gate or check is
    replayed on the same tree with that tree's own tools before it costs an
    attempt; confirmed-red blocks, confirmed-green clears, and a reviewer sees
    per-journey evidence — the confirm walk for the journeys it re-walked and
    the first walk for the ones it did not.
16. **Touch targets follow the pointer, not the width.** A control reachable at ≥768px takes its 44×44 floor from a coarse-pointer check (`useCoarsePointer()` or an equivalent coarse-scoped utility), never from a `max-width` breakpoint or a global floor that stops at 768; new or resized controls are measured at 820×1180 coarse and their coarse branch is pinned by a mutant.
17. **A prose claim names its evidence.** Every prose deliverable (GOAL section, ADR, PLAN, story contract) cites the `path:line` or named section it asserts plus the command or test that backs it; a claim that cannot name its source — including numbers copied from a phased record — is not delivered.
18. **An overlay on a list root yields to the row.** A floating card, strip or pill that covers a list row must yield to that row on the surface where they coexist, and the row must be proven tappable with a real pointer or `elementFromPoint` at 390 and at the coarse ≥768 boundary; the overlay's own presence is not evidence, and a document-wide yield that also clips a sidebar row is not a fix.
19. **A changed value takes its pinned assertions with it.** Renaming a user-visible string, changing a count, a job list or a wired constant updates every literal assertion, mutant anchor and doc line that pins the old value in the same commit: `grep -rn` the old value across tests, `*.mutants.json` and docs before the gate, and the PR body says "old-value assertions updated" or why one stays; it still needs a reproducing regression test (a gate that goes red on an orphaned old-value pin), not written in this change.
20. **A merge result is a new change.** After merging or rebasing onto `origin/main` (including a lane syncing before its push), re-run the gate on the merged tree — tsc, tests, format, inventory baselines and the `web/dist` rebuild — before committing or pushing, and commit only a proven tree; it still needs a reproducing regression test (a push that goes red when the merged tree was not re-checked), not written in this change.
21. **测试必须断言行为，不得只断言元素、宿主或源码文本存在；把生产路径做成 no-op 时测试必须变红。**
22. **浮层可以覆盖正文，但不得压住任何输入、按钮、可选行或穿过它的滚动手势；被盖控件必须真实命中，滚动必须到达底层滚动体。**
23. **同步、fetch 或快进失败就是失败；不得用 `|| true` 吞掉，必须保留真实退出码、打印原因、给出有界超时，只有显式记录的 fallback 才能继续。**
24. **同一分类、清单或判据只保留一份实现，所有调用点必须引用它；修复或绕行前先 grep 全部副本，并用成员完整性测试证明。**
25. **新测试、闸门或守卫必须先在它要拦的真实失败上变红；mutant 或负例要打生产接线和真实输入形态，只测 helper、happy path 或合成样例不算验证。**
26. **承重走查步骤必须与它的契约同 PR 落地；删掉该步时 `--check-spec` 或 mutant 必须变红，否则绿色不算证据。仍需要一个能复现“缺契约的承重走查步骤必须失败”的回归测试，本轮不改代码。**
27. **一次性焦点/滚动标记必须在落点消费，且消费后任何迟到刷新、流式回答或被动 effect 都不得再把焦点抢走；仍需要一个能复现该规则的回归测试，本轮不改代码。**
28. **新开关、marker、路由或协议字段在同一改动里接上唯一生产者（生产者是 prompt 时把原句钉进测试并配 mutant）；只证明消费者认得，不证明系统会用。仍需要一个能复现“消费者已实现而生产接线缺失必须红”的回归测试，本轮不改代码。**
29. **修复验证必须重走失败发生的那条路径：同一前置状态、视口、指针类型与操作顺序先在未修复树上变红，再用同一路径证明修复；只在 happy path、错误视口或跳过原失败格的绿色不算证据。仍需要一条能复现“跳过原失败路径的修复验证必须失败”的回归测试，本轮不改代码。**
30. **固定超时按最大有界输入与最慢链路推算，不按一次本机测量；注释写出算式与测量日期，并用接近上限的端到端用例证明。仍需要一条能复现“按一次实测拍脑袋的超时必须在边界输入下失败”的回归测试，本轮不改代码。**

## Development workflow

1. Inspect `git status`, nearby code, tests, and repository instructions before
   editing.
2. **Prefer a dedicated Git worktree for development.** For feature work (and
   non-trivial fixes), create or attach to an isolated worktree/branch instead
   of editing the primary `main` checkout directly. Keep unrelated in-progress
   work out of the feature tree. Tiny docs-only or single-file chores may stay
   on the current checkout when a worktree would add more friction than value.
3. Break work into the smallest independently verifiable modules. Keep API,
   storage, UI, and documentation changes consistent with one another.
4. Prefer focused changes over broad cleanup. Do not add speculative
   abstractions or dependencies. Do not hard-code application workflows that a
   prompt + existing agent loop can express more simply (see Agent best
   practices §3a and PRINCIPLE §5.5).
5. Add or update tests with behavior changes. Reproduce bugs with a failing
   test when practical.
6. Run the narrowest relevant checks while iterating, then the full applicable
   verification before completion.
7. After a feature/module is complete and its checks pass, run the **Feature
   completion gate** (review with DeepSeek/sonnet by default → escalate only
   when necessary → fix until no blocker/major issues → commit →
   integrate/release → desktop rebuild). In a
   Kin-managed workspace exposing `mcp__kin__complete_workspace`, call it after
   committing and let Kin perform integration and release. Without that tool,
   use the manual merge/remove steps below. Do not skip review or leave
   finished work only on a side branch. Do not commit known failing work unless
   the user explicitly requests a checkpoint.

## External integration UX gates

- Opening settings or other passive views must not read secure-store secrets or
  call third-party APIs implicitly. Use persisted non-sensitive metadata for
  status display; read secrets only after an explicit user action such as
  connect, refresh, deploy, or test.
- Third-party OAuth scopes must be checked against the provider's current
  documentation or a real authorization flow. Add a regression test for the
  exact generated scope string when changing scopes.
- Deployment flows must be idempotent. Test both first-time creation and repeat
  update paths, especially provider-side migrations, unique names, and already
  exists responses.
- UI for multi-step integrations should expose one primary next action at a
  time. Do not present later-step actions as equally prominent before their
  prerequisites are satisfied.

## Go conventions

- Follow standard Go style and run `gofmt` on every changed `.go` file.
- Keep packages cohesive and dependencies directed inward. Prefer existing
  interfaces and helpers over parallel implementations.
- Pass `context.Context` through blocking or remote work and honor
  cancellation. Wrap errors with useful operation context and preserve causes.
- Treat filesystem paths, uploaded content, provider responses, and agent
  output as untrusted input. Validate bounds and containment at boundaries.
- Add table-driven unit tests where they improve coverage and readability.

## UI conventions

- Before changing a surface, read `docs/product/IA.md` (which surface owns
  which concept, and the conversation list's device → project → conversation
  hierarchy) and `docs/product/TASTE.md` (the rules the change is checked
  against). Update the IA row the change touches in the same commit.
- Work from a story, not from a control. `docs/product/stories/PLAN.md` holds
  the whole plan as seven intent-sized stories (continue, start, result, manage,
  settings, notify, routines), each a capability-sized contract (one thing a
  person can finish, 80–170 lines, delivered whole) that names an `IA.md`
  surface and its J1–J7 journeys, declares every surface it must hold on, and carries an acceptance
  table whose test files contain the story id. Start a new one with
  `python3 scripts/stories.py new <AREA> "<title>"` and fill it per
  `docs/product/stories/AUTHORING.md`; it stays `draft` until a person signs it,
  and signing means the readable design page `<ID>.review.html` (a MECE cut,
  then Figma frames for every screen, each with a six-beat user flow, plus
  every state and surface) exists and was read. No product code is written
  before that. One delivery finishes one whole story and
  never mixes two: commit code, tests, the story and `registry.json` together,
  with `KIN-<AREA>-NNN` in the body. Stories are not split into rounds or
  phases; if one will not fit one delivery, cut it by intent into another story.
  `scripts/check.sh` runs `scripts/stories.py` and fails when the registry, the
  contracts and the tests disagree. Escaped defects go to
  `docs/product/LESSONS.md` first; a pattern seen three times graduates into
  `TASTE.md` or this file with a reproducing test. See
  `docs/product/stories/README.md`.
- Keep TypeScript strict and avoid `any` unless an external boundary makes it
  unavoidable and the value is narrowed immediately.
- Reuse existing components, design tokens, API helpers, and Zustand state
  patterns before introducing new ones.
- All user-visible text must use the i18n layer. Update both English and Chinese
  locale files in the same change.
- Preserve keyboard operation, visible focus, semantic controls, loading,
  empty, error, and disconnected states.
- Story approval pages (`docs/product/stories/<ID>.review.html`) are
  **Figma-first and phone-readable**: the Figma frames
  (`<ID>.figma/frames/*.svg`) are the main body, each followed by a six-beat
  user flow (起点 / 动作 / 立刻看到 / 慢·空·失败·断线 / 键盘与焦点 / 离开再回来).
  One column, body text at least 16px, no horizontal page scroll at 390px;
  wide frames scroll only inside their own container. Sticky in-page
  navigation, dark-mode support, no CDN or external assets, decisions with a
  recommendation and trade-off (settled ones marked 已定), and a copyable
  reply template. They must be comfortable to read in Lody on a phone via the
  Browser preview. Include
  `<meta name="kin-review-format" content="figma-flow-v1">`, the phrase
  “用户流程”, and at least one `.svg` frame or Figma link; `scripts/stories.py`
  requires these from `approved` on (`KIN-CONTINUE-001` is the legacy
  exception). See `docs/product/stories/AUTHORING.md` §6.
- A UI source change that affects the shipped console must regenerate
  `web/dist/` with `npm run build` and commit **`web/dist/index.html`** — it is
  tracked, and it is what names the hashed entry chunk.
  **Do not commit `web/dist/assets/`**: `.gitignore` excludes it deliberately,
  because those bundles are rebuilt by `make build` / CI and only the
  placeholder `index.html` needs to exist for `go build` on a fresh clone.
  Committing `index.html` without its assets would point a fresh clone at files
  that are not in the tree, so the two must be kept in step by rebuilding, never
  by committing the bundles.

## Storage and API changes

- Schema changes require an ordered migration, upgrade coverage, and tests for
  both empty and populated databases.
- Preserve backward-compatible reads when practical; document intentional breaks
  in the change and any ADR.
- Keep HTTP handlers thin: parse and validate input, call domain logic, map
  errors to stable status codes and response shapes.
- Prefer additive API evolution. Version or explicitly document breaking
  response and event contract changes.

## Verification

Run the checks that match the blast radius of the change:

```bash
# Go — package under edit
go test ./internal/<package>/...

# Go — broader backend / race when concurrency is involved
go test ./...
go test -race ./internal/<package>/...
go vet ./...

# Console
cd ui
npm run build

# Whole repository convenience target
make test
```

- `./scripts/smoke.sh` boots the real `kin` binary in a throwaway state
  directory: `/api/health`, the embedded console, the authenticated API, one
  routine write, and a restart on the same database. CI runs it as the `smoke`
  job after the console build; it is the gate for a binary that compiles and
  passes unit tests but cannot start. `KIN_SMOKE_REQUIRE_ASSETS=1` makes the
  entry-chunk check strict (CI sets it; a fresh clone's placeholder index has
  no assets).
- Use a focused `go test ./internal/<package> -run <TestName>` during iteration,
  but do not substitute it for the relevant full suite at handoff.
- `./scripts/check.sh` runs, in parallel with one summary, the checks CI does
  not run on every push: changed-package `gofmt`, the probe, API contract and
  coverage, syntax, story and shell suites, and the browser-free UI contracts.
  `--list` prints the 14 job names it would start; `--all` starts all 22,
  adding `go vet`, `go test ./...`, the console suite and `tsc`, the desktop
  suite and typecheck, the inventory ratchet and the added-file lint guard.
  Prefer it to a hand-typed sequence of the commands above, and rely on the
  PR's CI checks for the jobs the default run leaves out.
- `./scripts/mutants.py <manifest.json>` applies each mutant, requires its test
  to fail, restores the file and proves the restore byte for byte. Use it for
  red verification instead of hand-applying replacements.
- For visible UI changes, inspect the built interface at representative desktop
  and narrow widths when browser tooling is available.
- Report any check that could not run, including the reason and residual risk.

## Desktop rebuild

When the user asks to rebuild desktop, or after a UI / daemon change needs a
fresh Electron shell:

- **Always use the repo script.** Run `./scripts/desktop-rebuild.sh` or
  `make desktop-rebuild` from the primary checkout. Do **not** hand-roll the
  sequence (UI embed → `kin` binary → kill daemon/Electron → relaunch) as
  separate ad-hoc commands when this script exists.
- The script already: builds Vite UI into `web/dist`, builds `./kin` with the
  new embed, stops anything on `:7777`, stops this repo's Kin/Electron, then
  launches desktop (`npm run dev`).
- **Cadence.** A console change rebuilds in the round that lands it. Daemon-only
  changes may be batched: land them on `main` and rebuild once every two or
  three rounds, because every rebuild restarts the live `:7777` node. Say in
  the handoff when the running shell is behind `main`.
- Use `make desktop-dev` only when you intentionally want backend + Electron
  without a full UI re-embed cycle (see Makefile comments).
- Use `make desktop-dist` only for packaged `.dmg` under
  `desktop/dist-electron/`.
- Report script failures and residual risk; do not silently fall back to a
  partial manual rebuild unless the script is broken and you are fixing it.

## Feature completion gate

After a **feature or user-visible change set** is implemented and its relevant
checks pass, do **not** stop at self-review. Finish with this gate in order:

1. **Automated review.** Invoke a sub-agent to review the full diff and nearby
   call sites. Default to the current session model or `model: "sonnet"`
   (DeepSeek). Do **not** default to `model: "opus"`, `@claude` Opus-class, or
   Kimi — those spend the company Volcengine key. Escalate to a stronger
   model only when a concrete signal is present: reviewer disagreement, two
   or more failed review/fix rounds, a foundational or cross-cutting
   architecture change (three or more top-level areas, or an ADR-level
   decision), or a build/test failure the current model could not diagnose.
   Then prefer `codex/gpt-6.1-sol` first, Carbon
   (`agy -p --model gemini-4-carbon-high`) for a second independent opinion
   or UI screenshots, and Kimi last if both are unavailable. Ask for
   correctness, regressions, security, missing tests, API/UI contract drift,
   and residual risk. Prefer a structured severity report (`blocker` /
   `major` / `nit`). Follow the review protocol and risk-surface checklist
   in `docs/product/LESSONS.md` (freeze the tree, mutants before review, one
   full report, fix once, verify the delta).
2. **Fix review findings.** Address every `blocker` and `major` item. Re-run
   the relevant tests/build. Request another review pass after material fixes.
   Repeat until the latest review reports **no blocker or major issues**.
   Nits may be fixed in the same pass or deferred with an explicit note in the
   commit body / handoff.
3. **Commit.** Create atomic Conventional Commit(s) for the reviewed work (and
   `web/dist/` when the shipped console changed). Do not commit known-failing
   work. Prefer committing **inside the feature worktree** on its branch.
4. **Integrate into `main`.** In a Kin-managed workspace exposing
   `mcp__kin__complete_workspace`, call that tool and end the turn; Kin owns the
   final snapshot, fast-forward integration, and lifecycle events. Otherwise,
   from the primary repository checkout, integrate the finished branch into
   `main` (fast-forward preferred; merge commit when needed). Do not leave a
   completed feature only on a side branch. Push to `origin` only when the user
   or release process requires it; local `main` must still contain the merge.
5. **Leave the worktree and branch in place.** Do not remove the development
   worktree or delete its branch after integration. The user keeps working on a
   branch after it lands, and a merged branch is cheap to keep; only the user or
   the workspace owner removes it. Kin releases Kin-managed workspaces itself,
   after its durable integration record.
6. **Repackage desktop.** Run `./scripts/desktop-rebuild.sh` (or
   `make desktop-rebuild`) from the primary checkout so the Electron shell
   picks up the new UI embed and `kin` binary. A console change rebuilds in the
   round that lands it; daemon-only changes may be batched into one rebuild
   every two or three rounds, because the rebuild restarts the live node.
   Do not substitute a hand-rolled UI/kin/Electron pipeline for this script.
   Report rebuild failures and residual risk if the script cannot run in the
   current environment.

Scope notes:

- Apply this gate to coherent feature/fix deliveries, not to every tiny
  exploratory edit mid-iteration.
- **Default isolation:** start feature work in a worktree; land on `main` only
  through the integration step above. Kin tears down Kin-managed generations;
  elsewhere leave the worktree and branch in place.
- Docs-only or pure chore changes may skip worktree creation and desktop
  rebuild when no binary or UI embed changed; still commit (and merge to
  `main` when that was the goal).
- If sub-agent review is unavailable, say so explicitly, fall back to a
  thorough self-review checklist, and list residual risk—do not silently skip
  the rest of the gate (commit / integration / release / rebuild).

## Git discipline

- **Done means reviewed, committed, integrated, released, and rebuilt:** when a
  coherent feature is finished and verified, complete the Feature completion
  gate in the same session (review, fix majors, commit,
  integrate/release through `mcp__kin__complete_workspace` when exposed or the
  manual fallback otherwise, and `./scripts/desktop-rebuild.sh` when binary/UI
  changed).
- Use atomic Conventional Commit messages such as `feat(api): ...`,
  `fix(provider): ...`, `test(task): ...`, and `docs: ...`. Subject in
  imperative mood; add a body for non-obvious motivation or tradeoffs.
- One logical change per commit. Do not mix unrelated refactors with feature
  work; do not squash away useful history just to look tidy.
- Stage explicit paths or reviewed hunks. Never use a broad add when caches,
  credentials, logs, databases, or unrelated user files may be present.
- Commit generated `web/dist/index.html` only with the source change that
  produced it or as an immediately adjacent `build(web)` commit. Never commit
  `web/dist/assets/` — see the UI conventions section for why.
- Do not amend commits created by another person or agent. Do not rebase shared
  branches, force-push, or push to a remote unless explicitly requested.
- Prefer developing on a dedicated worktree/branch rather than dirtying the
  primary `main` checkout. Integrate finished feature/task branches into local
  `main` as part of the Feature completion gate. Leave the worktree and merged
  branch in place; Kin releases Kin-managed workspaces itself. Push
  to `origin` only when explicitly requested or required by the release
  process.
- After a UI change lands on `main`, run `./scripts/desktop-rebuild.sh`
  (or `make desktop-rebuild`) from the primary checkout so desktop picks up the
  new embed and binary. Daemon-only changes may be batched into one rebuild
  every two or three rounds — the rebuild restarts the live node. Prefer this
  script over any manual rebuild steps.
- End with a clean working tree when all visible files are in scope. Otherwise,
  list every intentional uncommitted or ignored exception.

## Estimation

Estimate work in units an agent can verify, never in days or weeks. This is an
agent-era rule, not a style preference: with agents, the work is bounded by
decisions and verification, not by typing speed. A wall-clock estimate hides
the variables that actually decide the outcome — open decisions, review
rounds, and rework.

| Quote this | Not this |
|---|---|
| Files touched and net lines, source and tests counted separately | "about two days" |
| Test cases added or changed, and the suites that must be re-run | "a week or so" |
| Independently verifiable behaviors (one per acceptance row) | "two weeks to finish" |
| Blocking unknowns, each named with the answer that unblocks it | "medium risk" |
| Measured product deltas where they apply (CSS/JS bytes, page count, control count) | "a fair amount of work" |

- **Measure before estimating.** When a baseline exists — `git diff --stat`,
  the test suite, `scripts/ui_inventory.py`, the last build's byte counts —
  quote the measurement instead of predicting. If there is no baseline, say so.
- **Count the unknowns as gates.** Three open questions are three decisions,
  not "a day of work"; each one is a chance for the estimate to be wrong.
- **Report the actuals after the round.** The next estimate is only credible if
  the plan doc records what the last one actually cost in files, lines and
  tests.

## Round-based goals (no marathon sessions)

A plan doc is executed in **rounds, one session per round** — never as a single
multi-day `/goal` session. Marathon sessions produce giant transcripts (a
crashed session mid-turn: the 2026-11-05 ACP OOM), invisible progress, and
hours of work lost at once. A round is a G-cluster from the plan's goal
section (e.g. G8/G9, G17, G3), sized by the units in **Estimation** (files,
lines, tests, open decisions), not by hours.

- **One round = one session = one reviewable landing.** The session runs the
  full Feature completion gate for its slice: check → red-verify → review →
  commit → integrate → rebuild when applicable. Progress is measured in
  commits on `main`, not session uptime.
- **Progress lives in the plan doc, not in anyone's memory.** Before a session
  ends — even if interrupted mid-review — update the plan's status section
  (e.g. "现在的位置"): each item green/red/unverified with a pointer to its
  test name, commit, or screenshot. A reader should learn the round's state
  from that table alone in under a minute.
- **Session lifecycle.** Close a session after its round or ~4–6 hours,
  whichever comes first; hand off to the next session with the plan doc (the
  `handoff` skill exists for this). Do not resume work in a session whose
  transcript already survived a crash or a wedge.
- **Waiting work must self-terminate.** Any background task that waits for a
  condition (a process, a URL, a shell appearing) carries a timeout and an
  explicit exit condition; a watcher that matches its own command line and
  never exits is a defect. Waits longer than a few minutes belong in a
  schedule/cron wake-up, not a live poll.
- **Capability-sized diffs review better than fragments.** Batch adjacent
  same-surface fixes into one reviewable PR; use ~1200 lines as the normal
  upper target and split only independent capabilities or technical
  dependencies. Review findings still compound when they land on a
  4000-line branch.

## Documentation and safety

- Keep English and Chinese top-level documentation aligned when changing shared
  product behavior.
- Record durable architecture decisions in `docs/adr/` and executable plans in
  `docs/plans/`; keep temporary run logs under ignored paths.
- Never commit secrets, access tokens, personal data, local databases, build
  caches, or tool transcripts. Redact sensitive values from tests and examples.
- Ask before destructive operations, dependency-wide upgrades, public API
  breaks, schema resets, network publication, or actions that affect external
  systems.

### This repository is public

Secrets are not the only thing that leaks. A hostname, a LAN address, a device
id or an account name published here stays published, and it points at a live
system. Redacting credentials while committing the topology they protect is not
redaction.

Use placeholders in **every** committed file — docs, plans, ADRs, tests,
fixtures, examples, comments, commit messages:

| Instead of | Commit |
|---|---|
| your Hub's domain | `kin.example.com` |
| your LAN addresses | `192.168.1.42`, `192.168.1.10` |
| your NAS / server name | `<nas-host>` |
| your machine's name | `MacBook Pro` |
| device or desktop ids | `node-<node-id>`, `desktop-<desktop-id>` |
| your own account name / email | `owner@example.com` |
| a tunnel URL you actually got | `random-words.trycloudflare.com` |

- Author emails in commit metadata are public forever too. Commit with an
  address you are willing to publish, or a GitHub noreply address.
- Before pushing a batch of docs, plans or fixtures, scan the outgoing range
  for anything that looks like real infrastructure:
  `git log -p <base>..HEAD | grep -nE 'https?://|([0-9]{1,3}\.){3}[0-9]{1,3}|\.trycloudflare\.com|@gmail\.com'`
  and check each hit is a placeholder rather than something you recognise.
- If something real does land, treat it as permanent. Rewriting history is the
  only real fix, it changes every commit SHA from that point on, and the old
  objects can stay fetchable on the host until it garbage-collects. Rotate
  whatever was exposed rather than assuming the rewrite was enough.

## RSI loop

An unattended agent team (director / fixer / reviewer / dogfooder) improves Kin from `rsi/`. Read `rsi/GOAL.md` and `rsi/MANDATE.md` before touching UI structure or process; the loop's branches are `rsi/*` and its merge gate is in `rsi/MANDATE.md`. Live state is local (`rsi/state/`, gitignored).

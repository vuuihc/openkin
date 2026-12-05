# OpenKin Sprint Backlog (`sprint` mode)

Checked top-to-bottom (`- [ ] ...`). Keep each item small enough for one focused worktree pass.

## Codebase Slimming (`pstack` ~50% Waves)

- [x] Wave 1 (`internal/`): collapse one-caller wrappers, merge thin Go subpackages, trim brittle unit tests, flag unused side-packages for checklist
- [x] Wave 2 (`ui/src/`): consolidate overlapping `components/` & `lib/`, remove retired surface remnants and fragile text-locking tests
- [x] Wave 3 (`mobile-rn/`): slim shared protocol glue and remove redundant visual/contract test shells while keeping core screens green
- [x] Wave 4 (`desktop/` & `scripts/`): simplify Electron shell helpers and keep only essential dev/build/smoke scripts

## T3 Code Feature Catch-Up (F1–F5 Core)

- [x] F1 instant send continuity: ensure `/new` → `/tasks/:id` transition mounts composer and optimistic user turn with zero skeleton flash
- [x] F2 mid-run control parity: unified agent/model/permission/cwd pickers plus honest interrupt + follow-up steer controls

## 手机端优先体验升级（Mobile-RN iOS）

- [ ] M1 手机端基础 UI 与布局修复（mobile-rn/）：全面审计并修复列表页、对话页、新建页与审批页在 390pt 竖屏下的间距、安全区、键盘遮挡、长文本/代码/表格溢出及 ≥44pt 触控热区
- [ ] M2 手机端运行中掌控力（mobile-rn/）：在 ConversationView 与 threadModel 补齐运行中打断、停止、队列管理与参数生效提示，与 Web F2 对齐
- [ ] M3 手机端改动文件与 Diff 审阅（mobile-rn/）：在对话页增加本轮改动文件列表与移动端可流畅阅读的 Diff 视图，支持把审阅意见发回给 Agent
- [ ] M4 手机端秒开与回跳体验（mobile-rn/）：优化推送直达审批/提问卡定位、新建对话秒进无骨架闪烁，以及切换对话保留草稿与阅读滚动位置

## 桌面端 Electron 与 Web 控制台追平

- [ ] F3 inline diff review → PR loop: comment on changed diff lines, send comment bundle back to agent, one-button commit/PR status
- [ ] F4 zero-repaint navigation: preserve scroll, draft text, and loaded lists across chat↔chat and project switches
- [ ] F5 phone call-back & Artifacts: deep-link notification directly to approval/question card and fast markdown/HTML artifact reader

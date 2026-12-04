# RN 手机端 parity inventory — 旧 web 为底线，T3 Code 为目标

## 现在的位置

- **主路径未达标**：列表 → 选对话 → 阅读 → 继续问 → 返回/恢复。Ethan 2026-11-29 真机反馈指出：对话页被连续 `Bash 完成` 工具卡刷屏；列表页里相同标题的行难以区分，扫描成本高。
- **底线与目标**：底线是「不比旧 web 手机版难用」；目标是接近 T3 Code 的信息密度、安静程度和连续体验。正式切片或测试文件存在不等于这条路径可用。
- **本清单是派工来源**：只要红色行没有被 open PR、active claim 或已合并证据覆盖，fill/CEO 不得说 `nothing dispatchable` / `no claim` / `无工作可派`。
- **在制品上限 3**：一次最多三条 parity row；按用户影响排序，不用 backlog 数量制造忙碌。第一行 `R-rn-tool-noise-collapse` 已在 2026-11-29 由 CEO 直接派出。

## 主路径门槛

| 步骤 | 最低线（旧 web 不及就算红） | 目标线（T3 方向） | 合格证据 |
|---|---|---|---|
| 列表 → 选对话 | 设备 → 项目 → 对话层次清楚；相同标题也能用时间、状态或摘要区分；一屏能扫到足够多完整行 | 列表安静、密度高、少重复 chrome；当前/待批/失败状态一眼可读 | 390×844 与 820×1180 截图 + 列表模型/渲染测试 |
| 阅读一轮工作 | 正文和最终回答是主角；已完成工具调用不逐张卡刷屏；失败/审批不被隐藏 | 一轮工作默认收成一条紧凑摘要，细节渐进披露 | 390×844 截图 + RN 渲染测试 |
| 继续问 / 打断 | composer 始终可见；发送、排队、停止状态明确；键盘弹出时仍可操作 | 操作步骤不多于旧 web，状态反馈即时且克制 | 390×844 键盘场景证据 + composer 测试 |
| 返回 / 后台恢复 | 返回列表不丢位置；再进对话不跳错位置；后台回来不重复、不丢草稿 | 用户感觉不到应用重载；恢复是连续的 | 返回/后台恢复测试 + walk 报告 |

## 红色行（按用户影响排序）

| 优先级 | Row | 现状症状 | 验收方向 | 状态 |
|---|---|---|---|---|
| P0 | `R-rn-stream-stability` | Ethan 真机使用 build `202612021356` 时网络经常断连；流连接一抖动就暴露「重连/离线」，用户感到主路径不可靠 | 先复现并定位断流点；连接状态与 web 对齐（收到首字节才算 connected），短时自动重连不刷屏，缓冲/代理导致的假死有降级或有界恢复；连续 10 分钟 soak 无断连横幅抖动，事件不丢不重，测试证明第二次连续失败前不出现重连横幅 | evidence: #971 1e9b056f + mobile-rn/src/thread/threadModel.test.ts「R-rn-stream-soak」十模拟分钟（无横幅抖动、事件不丢不重）；2026-12-03 模拟器 10 分钟 soak（iPhone 17e / Expo Go，653.6s：2×20s `kill -STOP` blip 零横幅、90s stall、SIGKILL 同端口同 state 重启；4 次重连均带 `after_seq=8`，答案不丢不重）由 `scripts/rn/soak.py` 分类，`scripts/rn/soak.test.py` 四契约 + `soak.mutants.json` 10/10 红，截图在 `rsi/state/shots/rn-stream-soak-sim/`；finding：90s stall（688–779s）未观测到「正在重连…」横幅（重连发生在 733/744/756/770s）→ 该验收项仍红；2026-12-03 复跑（`866c8991`，含 #987/#990；iPhone 17e / Expo Go，661.0s：2×20s blip 零横幅、90s stall 723.8–813.9s、SIGKILL 重启）仍无可分类横幅：stall 内 4 次重连 764/775/787/801s 均带 `after_seq=8`，stall 结束后的 819.34s 重连同样带 `after_seq=8`；但采样器在 746.2s/797.8s 两次 45s hierarchy 超时，stall 内唯一截图（796.6s）已滚过横幅所在的列表头（`ConversationView.tsx:1245`/`:1370`）→ 该验收项仍红（明细见 mobile-rn/EVIDENCE.md「2026-12-03 R-rn-stall-band-soak」；机制见 followups 2026-12-03 14:30/15:55）；2026-12-04 两次复跑均死在 Maestro XCTest driver：第一次（`e3c53793` 无预检）约 145s 后 `IOSDriverTimeoutException`，第二次（加 driver 预检）180s probe 失败、一次 `shutdown`/`boot`/`bootstatus` 复位后重试仍失败，`PRECONDITION maestro-driver:` 在相位表前退出，两次均无样本、无截图（明细见 mobile-rn/EVIDENCE.md「2026-12-04 R-rn-soak-preflight」）；2026-12-04 R-rn-soak-rerun 同一未缩短 soak（657.6s，iPhone 17e / Expo Go）预检首个 probe 即通过、九个相位完整：90s stall 内 5 次重连均带 `after_seq=8`，790.2–818.7s 四个采样的 `visible_texts` 看到「正在重连…」，截图 `0024-t790.png` 同样可见；但前 16 次 hierarchy 调用（含 9 个 baseline 采样）被 15s 探针上界杀死，基线计数缺失，分类器 `ok:false`「the baseline was blind」→ 该验收项仍红，红在采样器冷启动可见性而非产品；下一步：让采样器在相位表前等到 driver 变热（预检后补一次有界 hierarchy，或首个采样改用 `driver_probe_timeout_s`），再重跑同一 soak 取 baseline；2026-12-04 R-rn-soak-baseline 本分支把 driver 预热放到配对之后、采样器启动之前（`driver_warm`：采样器原命令、有界 180s=`warm_timeout_s`、失败即 `PRECONDITION maestro-warm:`，两用例 + 三 mutant），但本轮真跑被本机唯一模拟器槽挡住：槽由 lane 1（pid 28292，#1012 rework）持有 33 分钟，`xcrun simctl list devices booted -j` 为空、无 maestro/simctl 进程，`lanes.py host-ok` 退出 0，内存 6232 MiB / swap 1220 MiB 均在门槛上；本轮未产生样本与 verdict，`PRECONDITION simulator-slot:` 即此读数；下一步：槽释放后用同一命令（`JAVA_HOME=… bash scripts/rn/soak.sh --out rsi/state/shots/rn-soak-baseline`）重跑未缩短 soak 取 baseline；2026-12-04 R-rn-soak-run 在槽等待至 13:45:10 释放后，首次取得分类为绿的未缩短 soak（`61589637`，iPhone 17e / Expo Go 58.0.7，656.5s，`driver-warm: seconds=21.7`，`python3 -B scripts/rn/soak.py rsi/state/rn-stream-soak-sim.soak.json` 退出 0、`reasons: []`）：2×20s blip 内零横幅采样；90s stall（754.2–844.3s）只出现一个「正在重连…」episode（803.6–837.0s，844.7s 清除），5 个采样（803.6/813.0/820.0/827.8/837.0s）的 `visible_texts` 与截图 `0020-t804.png`/`0021-t828.png` 均可见；82 个采样仅 406.95s 一个采样报错，基线 17 个采样中 16 个有效（marker 基线 2、live-edge 基线 0、按同一棵树的多重度 2 计），全 run 无 marker 计数超过 2、恢复段无既无 marker 又无 live-edge 的采样 → 答案不丢不重；stall 内 4 次重连（792.0/803.0/815.0/829.0s）与恢复段 847.0s、重启后 940.3s 重连均带 `after_seq=8`；本轮关闭该 soak 的三条读法：stall 内恰好一次横幅、blip 静默、答案不丢不重；真机 10 分钟 soak 仍 parked |
| P1 | `R-rn-visual-craft` | Ethan 真机第一印象是「界面难看」；列表首屏的视觉重心、导航控件尺度、搜索/chrome 占比与签名帧和「冷静、密实、可操作」的设计目标不一致 | 以 `mobile-rn/DESIGN.md` 与 KIN-MOBILE-002 签名帧为基准做 full critique；修正导航层级、控件视觉权重、行排版/间距/状态标记与密实度；交付 390/820 明暗截图对照，说明每处修复对应哪条签名设计，不做模板化重画 | partial: #972 b6b4b6aa 列表首屏；390/820 明暗对照已拍 approval 卡与 usage 表，见 rsi/state/shots/rn-visual-craft-surfaces/{390,820}-approvals-{light,dark}.png 与 {390,820}-usage-{light,dark}.png；判读：approval 卡在两宽两色都成立（frame 04：等待态橙边、拒绝描边左/批准唯一实心右、命令 Menlo 等宽）；usage 表在两宽两色都为真实读数（frame 05：本周/30 天/90 天分段、claude-code 行 $0.0029/100%/输入 294·输出 49、Token 343、对话 12，设备读不到 provider 列表时只降级说明不降级数字）；剩余 gap：真机首印象仍待真机复验。1180×820 横屏对照（2360×1640，rsi/state/shots/rn-landscape-craft/rn/）：1180-list-light.png、1180-list-dark.png、1180-thread-light.png、1180-thread-dark.png、1180-thread-running-light.png、1180-thread-running-dark.png、1180-approvals-light.png、1180-approvals-dark.png、1180-usage-light.png、1180-usage-dark.png。逐面判读（基准 mobile-rn/DESIGN.md 与 KIN-MOBILE-002 帧 02–06；签名帧是 390/820，1180 用同一套 token 分栏）：list——帧要求设备→项目→对话三层与状态形状+颜色双编码；截图所见大标题/新建胶囊/全宽搜索、三层分组、待批橙三角+红计数/失败红方块/完成灰点齐全（本屏无运行中行，蓝点未观测），右栏是「在左侧选一条对话」的空读态（未选行时的自身状态）；判定：成立。thread——帧 03 要求蓝色用户气泡、左缘活动脊、折叠工具组、markdown 表与返回+标题状态+用量胶囊头部；截图所见两色均绿脊、「2 个工具调用 · 全部完成」、含表长答案（表末行在 composer 之后，需滚动）；判定：成立。thread-running——帧 03/06 要求运行中蓝点与「运行中 · 已用 49 Token」页脚；截图所见两色头部运行中、页脚 49 Token、发送变 ↑+停止（软键盘随发送留在屏上，属拍摄时序）；判定：运行态成立；列表行仍标「已完成」与右栏运行中不一致，属种子列表快照与本屏自身运行态之别，已记 followup。approvals——帧 04 要求橙边待批卡、拒绝描边在左、批准唯一实心在右、命令等宽；截图所见两色均 Bash/git status --short 与左右动作顺序；判定：成立（深链落地时左栏不高亮对应行）。usage——帧 05 要求本周/30 天/90 天分段、provider 行与四格真实读数、provider 列表缺失时只降级说明；截图所见两色均 30 天选中、claude-code $0.0029、100%·输入 294·输出 49、Token 343、对话 12、缓存命中率 — 与降级说明；判定：成立（— 是数据缺失，非样式） |
| P0 | `R-rn-tool-noise-collapse` | 一轮中的连续 Bash/工具完成卡片把回答挤出屏幕；每张卡只有「完成/详情」 | 连续已完成工具默认折叠成一个紧凑摘要；展开后才看单个工具；running/error 在折叠态仍可见 | evidence: #890 965c45d3 + mobile-rn/EVIDENCE.md「2026-11-30 工具摘要证据」; 390/820 native shots in rsi/state/shots/rn-evidence-closeout/ |
| P0 | `R-rn-list-scan-parity` | 相同标题的对话行难以区分；每行只有 agent/status，缺少帮助选择的上下文 | 相同标题也能用相对时间、项目归属、待批/失败/运行状态或摘要区分；390/820 截图证明密度与层级 | evidence: rsi/state/shots/rn-list-capture-evidence/{390,820}-list-{light,dark}.png @ df11d2b8；读数见 mobile-rn/EVIDENCE.md「2026-11-30 列表扫描证据」 |
| P1 | `R-rn-mainpath-continuity-proof` | 返回、后台恢复、重进对话的连续性已有测试，但缺一张按主路径串起来的真实证据账 | 用 simulator/可行设备走「列表→对话→继续问→返回→恢复」并报告哪一步断；若断裂则拆出修复 row | evidence: #893 667c25ec + mobile-rn/EVIDENCE.md「2026-11-29 主路径走查」 |

## 使用规则

1. fill 每轮先读这里，再判断队列是否为空；Astryx 62/62、测试文件存在或 story 行已排过都不是「无工作」的证据。
2. 一行关闭的唯一证据是 main 上的行为 + 测试/截图，不是本文件的文字。关闭后把状态改为 evidence 链接或 merged SHA。
3. 新真机反馈优先进本清单；只有超出手机主路径的缺陷才进普通 gap-log。
4. CEO 可以调整顺序和切分，但不能把「需要人眼验收」当成不派工：能先把 Mac/simulator 可证的部分做掉，剩余真机项明确 parked。

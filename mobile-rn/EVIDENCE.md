# KIN-MOBILE-001 证据：RN 客户端的代码复核与历史模拟器画面

**结论：2026-11-28 补齐轮有 7 张当前画面（提交 `c853ac1f`）：390 暗色三张
（列表、审批、用量）与 820 审批 / 用量明暗四张。列表暗色行带待批橙色三角与红
`1` pill；审批卡是「批准」实心 +「拒绝」描边；用量 sheet 在两种宽度与两种外观下
都完整（provider 行、占比条、四格数字与降级说明）。同日复拍轮另有 8 张
（`3156ad74`）：390 与 820 的列表、对话各明暗一张；D4 由其中 820 暗色列表关闭。
配对 / 连接页（帧 01）的八张当前画面在 `docs/product/stories/KIN-MOBILE-002.md` 的
「2026-12-02 · 配对 / 连接页（帧 01）」一节（#953，`cb53c186`），本文件不再认领它的验收。
下方 2026-11-26 与 `14918d30` 的表仍是历史，不证明当前画面或真机表现。**

## 2026-12-04 R-rn-thread-runsettings：对话内运行设置的行为证据与模拟器画面

**结论：KIN-CONTINUE-001 §5 的对话内 agent / model / permission 选择器由 Jest
行为测试与 mutants 钉住；模拟器证据由新增的 `run-settings` journey
（`scripts/rn-capture.sh --journey run-settings`，flow 为
`scripts/rn/flows/run-settings.yaml`）拍摄：flow 打开 `[seed] reading` 对话，断言
长答案与其中的 markdown 表格在屏，打开 `conversation:run-settings` sheet，进入
model 第二层再用 × 关回首层，截图停在 sheet 覆盖同一段长答案的阅读面。sheet 打开时
背景不在无障碍树里（RN Modal 的 `accessibilityViewIsModal`），且 820 上 sheet 从
约 y=670pt 起盖住阅读面（2026-12-04 复拍帧实测）、阅读内容刚好装进自己的视口
（实测两次 590pt 上滑后画面逐字节不变），单帧无法同时拍到 sheet 与表格；820 暗色的 gate-5 阅读态由同一轮关掉 sheet
后补拍的 `820-run-settings-reading-dark.png` 给出（5 行表格与末句完整入画），
harness 因此对每次外观写两张帧：`<width>-run-settings-<scheme>.png`（sheet）与
`<width>-run-settings-reading-<scheme>.png`（阅读态）。**

| 项 | 值 |
|---|---|
| 日期 | 2026-12-04 |
| 代码树 | lane 工作树 `rsi/rn-thread-runsettings` |
| 命令 | `cd mobile-rn && npx tsc --noEmit`；`npx jest src/thread/runSettings.test.ts src/screens/Conversation.runSettings.test.tsx src/screens/Start.runSettings.test.tsx src/shared/importContract.test.ts --runInBand`（39 passed）；`python3 scripts/mutants.py` 两个清单（10/10、10/10 red）；`python3 -B scripts/rn-capture.test.py`（capture 契约，含 reading 帧的顺序断言）；`JAVA_HOME=… bash scripts/rn-capture.sh --slug rn-thread-runsettings --journey run-settings --scheme {light,dark} --device 'iPhone 17e'`、`--scheme dark --device 'iPad Air 11-inch (M4)'` 与 `--scheme dark --device 'iPad Air 11-inch (M4)' --landscape`（1180×820）；复审后同一条 iPad 命令重拍 820 暗色，本轮 harness 先写 sheet 帧、关 sheet 后写 reading 帧 |
| 屏幕证据 | `rsi/state/shots/rn-thread-runsettings/390-run-settings-light.png`、`390-run-settings-dark.png`（长答案上方的 sheet 首层）、`820-run-settings-dark.png`（暗色，sheet 覆盖在同一段长答案上；答案开头与 tool 行在屏）、`820-run-settings-reading-dark.png`（暗色，同一轮关掉 sheet 后的阅读面：5 行 Surface / Before / After 表格与末句完整入画）与 `1180-run-settings-dark.png`（横屏 1100-class，sheet 覆盖在分栏阅读面的长答案上）；均未入库；390 与 1180 的帧拍自 harness 改动前，只有 sheet 帧 |
| 不证明 | 第二层选项列表的排版（flow 打开并关回了它，截图停在回到首层之后）、拖拽与返回键关闭、真机表现；固定高度与绝对定位仍由 Jest 断言。也不证明「sheet 与表格同处一帧」可行：sheet 在 820 上从约 y=670pt 起盖住阅读面（复拍帧实测），阅读内容装得进视口（两次 590pt 上滑画面不变），打开中的 Modal 又把背景移出无障碍树，所以 gate 5 的表格像素只能来自关 sheet 后的 reading 帧——这是两层叠放的几何结果，不是排版缺陷 |
## 2026-12-04 R-rn-soak-rerun：相位表完整跑完，90s stall 内四次采样看到「正在重连…」；baseline 前 9 个采样被 15s 探针上界杀死，分类器判红（基线盲）

**结论：在本 lane 工作树（`origin/main` `b40c83e1` 加本 PR 的
`scripts/rn/soak.py` / `soak.test.py` / `soak.mutants.json` 与本节，无产品代码改动）
上执行同一条未缩短的 10 分钟模拟器 soak 一次。driver 预检这次第一个 probe 就通过，
相位表 08:31:24–08:42:22 完整走完（657.6s）；90s stall（08:37:44–08:39:14）内应用
重连 5 次，全部带 `after_seq=8`，从 stall 第 51 秒起无障碍采样连续四次看到
「正在重连…」（790.2 / 800.4 / 808.7 / 818.7s），08:38:34 的截图
（`0024-t790.png`）也显示横幅在答案上方。但采样器前 16 次 hierarchy 调用
（08:31:22–08:35:40）都在 15s 上界内未返回，9 个 disruption 前的 baseline 采样
全部是 error，分类器无法建立答案的基线计数，返回 `ok:false`，原因只有一条：
基线盲。横幅观测是真的；这轮仍不是完整绿色，缺的是 transcript 存活判定所需的
baseline，不是产品行为。分类器原先把这 9 个 error 采样读成「transcript was not
open」，本 PR 改为「the baseline was blind」，并配一个失败先行测试与三个 mutant。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-04 08:25:25 起跑（RUN_START），08:31:22 第一个采样，08:42:19 最后一个，08:42:26 写出 JSON 并判红退出；`duration_s=657.6` |
| 代码树 | lane 工作树，`origin/main` `b40c83e1` 加本 PR 的 `scripts/rn/soak.py` / `soak.test.py` / `soak.mutants.json` 与本节；`go build ./cmd/kin` 由本轮 soak 从该树构建 |
| 设备 | iPhone 17e 模拟器（UDID 未入库），iOS 27.2，`xcrun simctl erase` 后冷启；Expo Go 58.0.7 |
| 命令 | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn/soak.sh --out rsi/state/shots/rn-soak-rerun` |
| 前置 | 起跑前 `python3 rsi/runtime/lanes.py host-ok` 退出 0；无已启动模拟器、无 maestro / `xcrun simctl` 进程；headroom `memory_available_mib=5101`、`swap_free_mib=919.50` |
| driver 预检 | 第一个 probe 成功（`driver-probe.log` 写于 08:28:40），未触发 reset/retry；pairing 与阅读面断言随后完成（`opened=… marker=Tablet reading fixture`） |
| 相位 | baseline 359.1–509.1s（08:31:24–08:33:54）→ blip-1 511.2–531.4 → settle-1 533.2–623.2 → blip-2 625.1–645.2 → settle-2 647.0–737.1 → stall 739.0–829.1（08:37:44–08:39:14）→ recover-1 830.8–920.9 → restart 922.8–925.0 → recover-2 926.6–1016.7；`expected_after_seq=8`，九个相位无 error |
| 横幅 | 一个 `resuming` episode：790.2–818.7s，827.2s 清除；stall 内四个采样的 `visible_texts` 都含「正在重连…」；截图 `rsi/state/shots/rn-soak-rerun/0024-t790.png` 显示横幅在列表头、答案仍在屏上 |
| 采样 | 60 个采样：前 16 个是 `hierarchy failed or timed out`（356.9–615.6s），第一个有效采样 632.7s（08:35:58）；此后每次调用 7–10s 完成。44 个有效采样里，每个都带答案的首行（2 个无障碍节点）或其末行（2 个节点），没有两者都缺的采样；stall 后 13 个采样只剩末行，是列表跟随 live edge 的已知形状（#991） |
| 重连 | stall 内 5 次 `/api/events?after_seq=8`：773.1 / 784.3 / 796.2 / 810.2 / 828.2s；restart 后 924.7s 一次，同样 `after_seq=8`；无 0 或错 seq 的续传 |
| 分类器 | `python3 -B scripts/rn/soak.py rsi/state/rn-stream-soak-sim.soak.json` 退出 1：`{"banner_episodes":[{"cleared_s":827.2,"end_s":818.7,"kinds":["resuming"],"start_s":790.2}],"duration_s":657.6,"ok":false,"phases":{"blips":2,"restarts":1,"stalls":1},"reasons":["the baseline was blind: none of 9 samples before the first disruption saw the transcript"]}` |
| 屏幕证据 | baseline 答案在屏：`0010-t529.png`；stall 横幅：`0024-t790.png`、`0025-t809.png`；恢复后：`0033-t962.png`、`phase-08-recover-2.png`（均在 `rsi/state/shots/rn-soak-rerun/`，未入库） |

**证明什么。** 证明 #1005 的有界 driver 预检在本机这次第一个 probe 就等到 driver，
相位表完整执行、没有停在 pairing；证明 90s stall 会中止 live stream 并重试（stall 内
5 次请求），每次都用 `after_seq=8` 续传；证明「正在重连…」在真实 stall 中被画到屏上
（四个采样 + 截图），且答案在 stall 与 restart 后仍在屏上（每个有效采样都有首行或
末行）。还证明采样器的 15s 探针上界只够覆盖热 driver：同样的 `maestro hierarchy`
调用在 08:35:58 之后 7–10s 返回，在此之前 16 次都没在 15s 内返回，因此 baseline
整段是盲的。分类器修复把这种盲基线命名为 `the baseline was blind`，不再误报
transcript 没打开；失败先行测试与 9a/9b/9c 三个 mutant 证明这条分支真实执行。

**不证明什么。** 不证明答案在 stall/restart 中不丢不重：没有 disruption 前的有效
baseline 计数，分类器按规则跳过这项判定（原始采样看起来没有丢失，但不是判定）。
不证明 blip-1 期间没有横幅（那段全盲）；blip-2 有一个有效采样（632.7s）无横幅，
只能算一个观察点。不证明 restart 的最终判定（样本存在，未参与基线比较）。不证明
真机行为（物理 iPhone 的 10 分钟 soak 仍 parked）。这不是产品红：横幅与答案都在屏上，
红在采样器冷启动阶段的可见性缺口。

## 2026-12-04 R-rn-soak-preflight：两次 soak 都在采样前死在 Maestro 的 XCTest driver；有界预检把它变成一次有界恢复与前置

**结论：在本 lane 工作树（`origin/main` `e3c53793` 加本 PR 的
`scripts/rn/soak.sh` / `soak.test.py` / `soak.mutants.json`，代码提交
`b18d9fb4`，其后仅 driver 错误行兜底的健壮性修复与回归测试）上执行同一条 10 分钟
模拟器 soak 两次，都在采样前死在 Maestro 的 iOS
XCTest driver，没有 `soak.json`、样本或截图。第一次（04:31:23–04:36:15）在
Maestro 的 driver startup 里约 145s 后抛 `IOSDriverTimeoutException`，runner 以
`FAIL: Maestro pairing/reading journey` 退出；本轮给 runner 加了有界预检后，第二次
（04:39:53–04:46:53）的 180s probe 在同一位置失败，执行一次
`simctl shutdown`/`boot`/`bootstatus` 复位并重试，第二次 probe 仍失败，runner 以
`PRECONDITION maestro-driver:` 退出（exit 2），相位表一步未走。预检把失败从 600s
的 pairing 步骤提前到相位表之前，并只给一次有界恢复；它没有改变产品代码，也没有
证明或否定 90s stall 与「正在重连…」。**

| 项 | 值 |
|---|---|
| 日期与时间 | 第一次 2026-12-04 04:31:23 起跑，04:36:15 退出（295s）；第二次 04:39:53 起跑，04:46:53 退出（420s） |
| 代码树 | lane 工作树，`origin/main` `e3c53793` 加代码提交 `b18d9fb4`（driver 预检与三个 mutants）；`go build ./cmd/kin` 由本轮 soak 从该树构建 |
| 设备 | iPhone 17e 模拟器（UDID 未入库），iOS 27.2，每次 `xcrun simctl erase` 后冷启；Expo Go 58.0.7 |
| 命令 | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn/soak.sh --out rsi/state/shots/rn-soak-preflight` |
| 前置 | 两次起跑前 `python3 rsi/runtime/lanes.py host-ok` 退出 0；无已启动模拟器、无 maestro / `xcrun simctl` 进程；headroom 第一次 `memory_available_mib=6436`、`swap_free_mib=932.06`，第二次 `5948`、`1300.38` |
| 运行结果 | 第一次 runner `FAIL: Maestro pairing/reading journey`（exit 1）；第二次 `PRECONDITION maestro-driver: ...`（exit 2）；两次都未生成 `rsi/state/rn-stream-soak-sim.soak.json`，`rsi/state/shots/rn-soak-preflight/` 为空 |
| 失败位置 | Maestro 2.12.1 `xcuitest.installer.LocalXCTestInstaller.start`：`java.net.ConnectException: Failed to connect to /127.0.0.1:64888`、`DTServiceHubClient failed to bless service hub`，最终 `IOSDriverTimeoutException: iOS driver not ready in time`；daemon、日志代理、Metro、种子长回答与配对会话均先就绪，Expo Go 已安装并启动 |
| 预检 | 第二次的 probe 在 `timeout --kill-after=3 180`（相位表 90s stall × 2）下运行，约 159s 后以同一异常失败；随后执行一次 bounded `simctl shutdown`/`boot`/`bootstatus`，重试的 probe 仍失败，runner 在记录任何相位前以 `PRECONDITION maestro-driver:` 退出 |
| 相位 | 未开始。相位表仍是 baseline 150s → blip-1 20s → settle-1 90s → blip-2 20s → settle-2 90s → stall 90s → recover-1 90s → restart 5s → recover-2 90s |
| 横幅 | 无 `banner_episodes`：分类器没有输入文件，`python3 -B scripts/rn/soak.py` 无从运行 |
| 采样 | 0 个样本；sampler 从未启动 |
| 屏幕证据 | 无。第二次失败后 `xcrun simctl io booted screenshot`（未入库，/tmp）显示 Expo Go 停在 Home 与开发服务器列表，设备本身可截图，失败只在 XCTest driver 的 service hub |

**证明什么。** 证明这条 soak 命令在本树、本机连续两次都在 UI driver 起不来时停在
采样之前，且失败原因可读：第一次是没有预检时 runner 的 600s pairing 步骤把 Maestro
的 `IOSDriverTimeoutException` 记成 `FAIL`；第二次是新增预检在相位表之前用有界
probe 捕获同一异常、做了一次 `shutdown`/`boot`/`bootstatus` 复位、重试一次后以
`PRECONDITION maestro-driver:` 退出。预检的 180s 上限由相位表的 90s stall 推导
（`STALL_SECONDS * 2`），比 Maestro 自己 145s 的 readiness timeout 多 35s 余量，
也比 04:04 的 290s 盲等提前约 110s；一次 reset + 重试仍在 runner 原有的 600s
pairing 上限内。hermetic 测试与三个 mutants 证明这条接线（预检、单次复位、重试）
在代码里真实执行，而不是只写在文档里。

**不证明什么。** 不证明 90s stall 是否被诱导、横幅是否绘制、`after_seq` 是否续传、
转录是否存活；不证明产品侧是否存在回归；不证明真机行为（物理 iPhone 的 10 分钟
soak 仍 parked 在 `STATUS.md`）。它不是一次「横幅没画」的读数，而是一次「采样没有
开始」的读数；`R-rn-stream-stability` 的验收项仍红，下一步是在 driver 能启动的主机
状态下重跑同一 soak。

## 2026-12-04 R-rn-stall-band-clean：模拟器首启风暴里 XCTest driver 未就绪，10 分钟 soak 未开始采样

**结论：在本 lane 工作树 `20450329`（`origin/main` `96932ebd` 加本行改动）上执行
同一条 10 分钟模拟器 soak，运行在 Maestro 打开对话之前就失败（exit 1）：全新
`erase` 的 iPhone 17e 上，Maestro 的 iOS XCTest driver 一直连不上
`127.0.0.1:64888`，`xcodebuild` 的安装日志记录
`DTServiceHubClient failed to bless service hub` /
`Connection to Simulator service hub (14769) interrupted`，Maestro 随后以
`IOSDriverTimeoutException: iOS driver not ready in time` 退出。daemon、日志代理、
Metro、种子长回答与配对会话都已就绪，Expo Go 也已安装并启动（仍在 Home 屏）；
失败限于 UI driver。没有 `soak.json`、没有样本、没有截图：90s stall 与
「正在重连…」本轮既未被观测到，也未被否定。归类为模拟器首启风暴，不是产品回归；
下一步是在 driver 能就绪时重跑同一 soak，本轮不改产品代码。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-04 04:04:09 +08 起跑，04:08:59 退出（290s） |
| 代码树 | lane 工作树 HEAD `204503299ebff0f40ebb57e189312ac0fb11b255`（`origin/main` `96932ebd` + 本行改动）；`go build ./cmd/kin` 由本轮 soak 从该树构建 |
| 设备 | iPhone 17e 模拟器（UDID 在本轮 mktemp 日志里，未入库），iOS 27.2，`xcrun simctl erase` 后冷启；Expo Go 58.0.7 |
| 命令 | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn/soak.sh --out rsi/state/shots/rn-stall-band-clean` |
| 前置 | 起跑前 `python3 rsi/runtime/lanes.py host-ok` 退出 0；无已启动模拟器、无 maestro / `xcrun simctl` 进程；headroom `memory_available_mib=5864`、`swap_free_mib=1725.44` |
| 运行结果 | runner 打印 `FAIL: Maestro pairing/reading journey` 并退出 1；`rsi/state/rn-stream-soak-sim.soak.json` 未生成 |
| 失败位置 | Maestro 2.12.1 安装 iOS XCTest driver：04:06:54 起状态检查持续 `java.net.ConnectException: Failed to connect to /127.0.0.1:64888`；04:07:04 `xcodebuild` 记录 `DTServiceHubClient failed to bless service hub for simulator iPhone 17e`、`Connection to Simulator service hub (14769) interrupted. Simulator service hub IS still alive.`（该行来自本轮 mktemp 目录里的 xctest runner 日志，随运行目录删除）；约 04:08:59 抛出 `IOSDriverTimeoutException: iOS driver not ready in time, consider increasing timeout by configuring MAESTRO_DRIVER_STARTUP_TIMEOUT env variable` |
| 相位 | 未开始。runner 只在 Maestro 流程成功后记录 baseline 150s → blip-1 20s → settle-1 90s → blip-2 20s → settle-2 90s → stall 90s → recover-1 90s → restart 5s → recover-2 90s |
| 横幅 | 无 `banner_episodes`：分类器没有输入文件，`python3 -B scripts/rn/soak.py` 无从运行 |
| 采样 | 0 个样本；sampler 从未启动 |
| 屏幕证据 | 无。`rsi/state/shots/rn-stall-band-clean/` 为空；stall 内截图、baseline 截图、恢复后截图均不存在 |
| 设备侧探针 | 04:08:43 的 `xcrun simctl io booted screenshot`（未入库）显示 Expo Go 仍在 Home、开发服务器行在列；设备本身可截图，失败只在 XCTest driver 的 service hub |

**证明什么。** 证明这条 soak 命令在本树、本机、本轮按计划起跑：daemon、日志代理、
Metro、种子长回答与配对会话都已就绪，Expo Go 已安装并启动；失败发生在 Maestro 的
iOS driver 安装阶段，早于任何 UI 操作与采样，因此本轮没有产生任何可分类的
stall / 横幅 / 重连证据。失败由有界步骤在 290s 内报出（Maestro 自身的 driver
startup timeout），没有骑到 50 分钟 watchdog；本轮也没有改动产品代码或 harness。

**不证明什么。** 不证明 90s stall 是否被诱导、横幅是否绘制、`after_seq` 是否续传、
转录是否存活；不证明产品侧是否存在回归；不证明真机行为（物理 iPhone 的 10 分钟
soak 仍 parked 在 `STATUS.md`）。它不是一次「横幅没画」的读数，而是一次「采样没有
开始」的读数。

## 2026-12-04 R-rn-split-list-freshness：分栏里发送后，左侧行与右侧同时读「运行中」

**结论：820 竖屏与 1180 横屏的运行帧里，左栏 `[seed] reading` 行的第二行是
`claude-code · 6 分钟前 · 运行中`，与右侧头部「运行中 · Claude Code」和页脚
「运行中 · 已用 49 Token」一致；发送后列表行不再停在「已完成」。390 竖屏仍是
单栏栈，只有对话页，行为未变。**

| 项 | 值 |
|---|---|
| 代码树 | 截图树为 lane 工作树（`origin/main` `a486e417` + 本 PR 改动；harness、flow 未改） |
| 设备 | iPad Air 11-inch (M4)，iOS 27.2：820×1180 pt（1640×2360 px）、横屏 1180×820 pt（2360×1640 px）；iPhone 17e 390×844 pt（1170×2532 px） |
| 外观 | light；每次运行 erase → boot → 安装 Expo Go → 全新配对 |
| 命令（820） | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn-capture.sh --slug rn-split-list-freshness --journey thread --device 'iPad Air 11-inch (M4)' --scheme light --out rsi/state/shots/rn-split-list-freshness` |
| 命令（1180） | 同上加 `--landscape` |
| 命令（390） | 同上，`--device 'iPhone 17e'` |
| 输出 | `820-thread-running-light.png` 1640×2360、`1180-thread-running-light.png` 2360×1640、`390-thread-running-light.png` 1170×2532（各另有同名阅读帧） |
| 画面读数 | 820/1180：左行 `[seed] reading … 运行中`，右头「运行中 · Claude Code」，页脚「运行中 · 已用 49 Token」；390：头部与页脚同为「运行中」，无左栏 |

**证明什么。** 运行帧由 `scripts/rn-capture.sh:422-431` 的 follow-up 流程产生：
`[seed] hold` 从应用自己的 composer 输入并点 `conversation:send`，假 agent 只回一行、
不发 result，所以回合保持运行；截图前脚本轮询任务行确认 `running` 且 Token 数大于 0
（`:436-443`）。

**不证明什么。** 不证明深色或真机。列表行的「运行中」来自服务端 `/api/tasks` 的重读，
重读由 `onRunChanged` 的 false→true 转换触发；该规则由
`mobile-rn/src/screens/Conversation.activity.test.tsx` 的四个用例和
`Conversation.activity.mutants.json` 的 3 个 mutant 证明，不是截图本身证明的。

## 2026-12-04 R-rn-session-read-capture：390 与 820 阅读态补拍，超时重试仍由测试证明

**结论：`scripts/rn-capture.sh` 的 thread 流程在 iPhone 17e 与 iPad Air 11-inch (M4) 上各拍到浅色阅读态；打开的是已完成的会话——标题、状态、种子长回答都在屏，不是加载骨架，也没有 `加载中…`。390 阅读帧停在回答开头，表格末行由同轮的运行帧拍到；820 阅读帧把 5 行表格与末句完整拍到。超时重试本身仍是测试证明，不是设备证明：harness 无法制造 Keychain 停摆。**

| 项 | 值 |
|---|---|
| 代码树 | 截图树为 `origin/main` `28d64a63`（capture 时工作树干净）；本行只改 `mobile-rn/EVIDENCE.md`，未改产品代码、flow 或 harness |
| 设备 | iPhone 17e，iOS 27.2，390×844 pt（输出 1170×2532 px）；iPad Air 11-inch (M4)，iOS 27.2，820×1180 pt（输出 1640×2360 px） |
| 外观 | light；每次运行都 erase → boot → 安装 Expo Go 58.0.7 → 全新配对 |
| 命令（390） | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn-capture.sh --slug rn-session-read-capture --journey thread --device 'iPhone 17e' --scheme light --out rsi/state/shots/rn-session-read-capture` |
| 命令（820） | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn-capture.sh --slug rn-session-read-capture --journey thread --device 'iPad Air 11-inch (M4)' --scheme light --out rsi/state/shots/rn-session-read-capture` |
| 输出（390） | `written=<out>/390-thread-light.png pixels=1170x2532`、`written=<out>/390-thread-running-light.png pixels=1170x2532`（`<out>` 为命令里的输出目录） |
| 输出（820） | `written=<out>/820-thread-light.png pixels=1640x2360`、`written=<out>/820-thread-running-light.png pixels=1640x2360` |
| 配对腿 | 两台设备的 Maestro 日志都在首次等待里看到 `pair-node-link`（`Run flow when id: pair-node-link is not visible... SKIPPED`），守卫重试没有触发 |

| cell | file | pixels | what it shows |
|---|---|---|---|
| 390 浅色阅读态 | `390-thread-light.png` | 1170×2532 | 圆形返回 + `[seed] reading` 标题 + 绿点「已完成 · Claude Code」+「用量 49」胶囊；蓝色 `[seed] reading` 回合；左缘绿色活动脊与橙点身份行 `Claude Code`；折叠的「2 个工具调用 · 全部完成 · 详情」；长回答开头三段与两条发现列表；底部 composer「跟 Kin 说…」。表格在首屏之下，本帧没有拍到 |
| 390 运行态 | `390-thread-running-light.png` | 1170×2532 | 同一会话滚到回答末尾：表格末段与 `Final row: the tablet reading answer ends here, and this sentence must be fully readable at the bottom of the pane.` 完整入画；`[seed] hold` 蓝色回合、假 agent 的 `Fake turn still working; no result will arrive.`、`运行中 · 已用 49 Token` 页脚与「停止」按钮；键盘展开 |
| 820 浅色阅读态 | `820-thread-light.png` | 1640×2360 | 左列表（`对话` 标题、`+ 新建`、搜索、`state` 分组下的 `[seed] reading` 选中行与折叠的 Alpha/Beta/Gamma）+ 右阅读栏；标题 `[seed] reading`、绿点「已完成 · Claude Code」、`用量 49`；蓝色回合；橙点身份行与折叠的「2 个工具调用 · 全部完成 · 详情」；长回答与 5 行表格（Surface / Before / After）；末句 `Final row: … fully readable at the bottom of the pane.` 完整，composer 在底部。第三列在静止位置只露出部分宽度；`TableBlock` 是横向滚动容器（`mobile-rn/src/screens/ConversationView.table.test.tsx:92` 钉住 `horizontal`），沿用 2026-12-03 的判定，不记缺陷 |
| 820 运行态 | `820-thread-running-light.png` | 1640×2360 | 同一分栏，阅读栏滚到表格与末句；`[seed] hold` 回合、假 agent 回答、`运行中 · 已用 49 Token` 页脚与「停止」；头部状态转为「运行中 · Claude Code」；键盘展开，左列表仍选中同一行 |

**证明什么。** 两个宽度都从一次全新配对进入种子会话：`scripts/rn/flows/thread.yaml:113-120` 的四条断言（`conversation:composer`、`conversation:title`、`.*Tablet reading fixture.*`、`conversation:md:table:4`）在 390 与 820 上都通过（Maestro 每条 `COMPLETED`），画面是已完成会话而不是加载骨架或 `加载中…`；820 阅读帧把 5 行表格与末尾句完整拍进像素，390 运行帧拍到表格末行。

**不证明什么。** 不证明真机表现，也不证明深色或横屏（本行只跑 light 竖屏）；390 阅读帧本身没有拍到表格（表格节点由 flow 断言与同轮运行帧证明）。超时重试没有在设备上触发：harness 无法让 Keychain 停摆，因此「8 秒到点给出重试、重试真的再读一次 Keychain、迟到的答案接管」仍由 `mobile-rn/src/screens/Conversation.session.test.tsx` 的三条用例与 `SESSION_READ_TIMEOUT_MS`（`mobile-rn/src/screens/ConversationScreen.tsx:89`）证明：`KIN-MOBILE-001 R4: a session read that never answers leaves the loading skeleton at the bound and offers one retry`、`KIN-MOBILE-001 R4: retry after a timed-out session read opens the conversation once the read answers`、`KIN-MOBILE-001 R4: retry after a timed-out session read asks the Keychain a second time`。本行不声称在模拟器或真机上验证过超时重试的状态，也没有物理设备声明。

## 2026-12-03 R-rn-band-placement：横幅浮在正文之上，打开滚动按来源结算（stall 内横幅已由 soak 证明）

**结论：代码、测试与 mutant 已落地；第 3 次 10 分钟 soak 在 stall 内观测到恰好一次「正在重连…」并留下截图；整轮分类器仍红于一个与本切片无关的重连重复答案（944s）。**
「正在重连…」不再挂在列表头，也不占用滚动容器的流式高度：
`mobile-rn/src/screens/ConversationView.tsx:1432` 把它渲染成绝对定位的兄弟节点
（`position: "absolute"` 与 `top: headerTotalHeight(insets.top)`，`:1449`），
所以它出现时列表视口与行的流式位置都不变，正文增长与滚动也无法把它带出视口；
它出现时不发任何滚动（测试断言 `scrollToEnd` 零调用）。打开对话的 `follow` 策略新增
`opening` 状态（`mobile-rn/src/thread/follow.ts:50`）：视图在每次重发 `scrollToEnd` 前
把该帧标记为自己发出的（`ConversationView.tsx:1142`、`:1157`），`onScroll` 只在该标记
存在时才把远离末尾的帧当作截断（`follow.ts:80`）；任何读者产生的帧——拖动、键盘、
辅助功能、惯性——没有拖动事件也结束重发，之后增长不再跟随。第二轮的守卫
（`ConversationView.tsx:1086`）把这个标记只交给真正向末尾移动过的帧：
`contentOffset.y > (place.current?.offset ?? 0)`；被截断的 `scrollToEnd` 可能一帧都不发，
读者自己的下一帧没有向末尾移动，因此按读者处理，随后增长不再跟随。拖动入口
（`ConversationView.tsx:1519`）仍同步结束重发。

| 项 | 值 |
|---|---|
| 代码树 | lane 工作树 HEAD `e1f33ca8`（已并入 `origin/main` `8c7e02b1`）；本轮提交见 PR |
| 测试 | `cd mobile-rn && npx jest src/screens/Conversation.reconnectBand.test.tsx src/thread/follow.test.ts src/screens/ConversationView.reading.test.tsx src/screens/ConversationView.readingReturn.test.tsx --runInBand` → 32/32 绿（band 8、follow 6、reading 11、reading-return 7）；`npx tsc --noEmit` 0 错 |
| 红先 | 新视图测试在 `origin/main` 的 `ConversationView.tsx` 上红（横幅回到列表头、没有 programmatic 标记）；`follow.test.ts` 的新用例在 `origin/main` 的 `follow.ts` 上红（`opening` 缺失）；第二轮后 `ConversationView.reading.test.tsx` 在回退视图上红 2 个（clamped 与「不移动的读者帧」，`origin/main` 没有 `opening` 重发）。`origin/main` 上不红的两条（无帧后的 0 偏移读者帧、拖动后向末尾移动的读者帧）由 manifest mutant 证明红，见下 |
| mutant | `follow.mutants.json` 5/5 红（重发、拖动、忽略来路、原有两条）；`Conversation.reconnectBand.mutants.json` 6/6 红（横幅放回列表头；横幅回到流式布局并带 `marginTop`；增长重发不带 programmatic 标记；丢掉 `contentOffset.y >` 守卫两处，分别打两条新视图用例；拖动入口的整块接管被删）；`ConversationView.readingReturn.mutants.json` 9/9 红（两个锚点按新块更新）；`Conversation.glass.mutants.json` 5/5 红（`position` 锚点按新的绝对定位块消歧）；每次恢复逐字节一致 |
| soak | 第 3 次完整跑完（HEAD `e1f33ca8` + 本轮工作树，iPhone 17e 模拟器，`JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn/soak.sh --out rsi/state/shots/rn-band-placement`，`duration_s=659.3`）。stall 内恰好一次 `resuming` episode：810.0s–841.3s，849.8s 清除；层级样本 810.03/820.82/829.64/841.29 含「正在重连…」，截图 `phase-05-stall.png` / `0022-t810.png` 显示横幅压在该长答案（含 markdown 表）上方。分类器 `ok:false`，唯一原因与横幅无关：944s（restart 后的 recover-2）marker 的 live edge 出现 2 次，`a reconnect duplicated the answer` |
| 未验证 | 整轮 `ok:true` 未达成：重连后的答案重复是 `threadModel` / stream 侧的独立缺陷，不属本切片；本切片只认领「stall 内恰好一次 resuming banner + 至少一张含『正在重连…』的截图」，已达成。分类器 JSON 在 `rsi/state/rn-stream-soak-sim.soak.json` |
| 剩余 | 重连重复答案另开 followup：`recover-2` 在 944s 把同一条答案渲染两次。复现：同上 soak 命令，随后 `python3 -B scripts/rn/soak.py rsi/state/rn-stream-soak-sim.soak.json` |

## 2026-12-03 R-rn-stall-band-soak：90s stall 的横幅仍未被观测到

**结论：在 `origin/main` `866c8991`（含 #987 `9b586b9c` 与 #990 本身）上重跑同一条
10 分钟模拟器 soak，分类器仍为红：90s stall 内没有任何可分类的横幅样本。这一轮不能
读成「横幅没有画」：采样器在整个绘制窗口内失明——746.2s 与 797.8s 两次
`maestro hierarchy` 各自用满 45s 上限，738.7s 之后第一次成功读到屏幕已是 849.1s
（相隔 110.4s）。stall 内唯一一张截图（796.6s 抓取）显示阅读页已滚到长回答中段，
而横幅挂在列表头（`mobile-rn/src/screens/ConversationView.tsx:1245` 的
`conversation:reconnect-band`，经 `:1370` 的 `ListHeaderComponent={listHeader}`
随正文滚动），已在视口之上。重连本身是健康的：stall 内 4 次重连
764/775/787/801s 全部带 `after_seq=8`（最后应用的 seq）；stall 结束后的
819.34s 重连同样带 `after_seq=8`，两次 20s blip 零横幅，
SIGKILL 重启后 911.5s 也以 `after_seq=8` 重连，答案尾部仍在屏上。因此
`R-rn-stream-stability` 的「90s stall 观测到『正在重连…』」在模拟器上仍红；这与
`rsi/state/followups.md` 2026-12-03 15:55 的纠正一致：横幅并非天然在屏外——真实滑到
顶部（`follow.pinned=false`）时，390 与 820 在第二次重试都把「正在重连…」留在顶部槽位；
本轮 soak 的列表视觉上就在顶部，却仍被标记为跟随末尾（陈旧的 `follow.pinned`，
`mobile-rn/src/thread/follow.ts:56-63`），横幅插入引起的首次内容增长让
`handleContentSize` 滚到末尾，把列表带离横幅。修复落在 `follow.ts`/`ConversationView`
的 pin 上，不在横幅本身的可见性上。

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-03 16:58:30 +08 起跑（08:58:30 UTC）；相位段 343.99–1001.2s |
| 代码树 | lane 工作树 HEAD `866c899140876eece4424984893124af7b505f0f`，与 `origin/main` 相同；`go build ./cmd/kin` 由本轮 soak 从该树构建 |
| 设备 | iPhone 17e 模拟器（`xcrun simctl erase` 后冷启），Expo Go 58.0.7，Metro 由本轮 soak 独立端口启动 |
| 命令 | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn/soak.sh --out rsi/state/shots/rn-stall-band-soak` |
| 运行结果 | runner 打印 `verdict: RED (exit 1)`；`soak.py` 退出 1 |
| 时长 | `duration_s` 661.0（≥600s 下限）；样本 54 个，其中 2 个 hierarchy 错误 |
| 相位 | baseline 150.2s → blip-1 20.1s → settle-1 90.1s → blip-2 20.2s → settle-2 90.2s → **stall 90.1s（723.77–813.90s）** → recover-1 90.2s → restart 2.2s（SIGKILL 同端口同 state）→ recover-2 90.1s |
| 重连读数 | stall 窗口内 764.2 / 775.22 / 787.23 / 801.21s，stall 结束后 819.34s，全部 `GET /api/events?after_seq=8`；重连同时触发 durable catch-up `GET /api/tasks/<seeded-id>/events?since_seq=8`，观测到于 764.2 / 787.23 / 819.34s（775.22 / 801.21s 没有新的 catch-up，上一次仍在飞）；restart 后 911.54s 也是 `after_seq=8`，并有一次 catch-up；两次 blip 窗口内没有 `/api/events` 请求 |
| 横幅 | `banner_episodes: []`。按 shipped 规则（`threadModel.ts:806-830`：第一次重连安静，重试又失败后的下一次尝试才画）预测的绘制窗口从 775.2s 打开；819.34s 是最后一次重连，它会重画或保持横幅，而不是清除横幅。横幅只在真正收到字节后清除，本轮没有任何样本或请求日志记录清除时刻；819.34s 前没有成功的 hierarchy 样本，849.1s 的下一个成功样本也不能区分横幅是未画、已清除还是滚出视口 |
| 采样器盲区 | 738.7s 是 stall 内最后一个成功样本（离 stall 起点 15s，早于 45s idle 断流）；746.2s、797.8s 两次 `maestro hierarchy` 均在 45s 上限失败；下一次成功 849.1s，已在 recover-1 内 33s |
| marker | 基线计数 2（RN 把同一 Text 暴露为两个节点），738.7s 仍为 2；849.1s 起为 0，但该样本同时含长回答最终行 `Final row: the tablet reading answer ends here…`，只是顶部 marker 滚出视口；全程没有高于基线的重复计数 |
| 屏幕证据 | `0020-t729.png`（抓取 737.5s，stall 内 13.7s，答案顶部，无横幅属预期）；`0021-t746.png`（抓取 796.6s，stall 内 72.8s，阅读页已滚到中段，无可见横幅）；`phase-05-stall.png`（815.7s，stall 结束后 1.8s）；`0022-t798.png`（847.9s，recover-1 内）；`phase-07-restart.png`（911.1s，重启后 1.3s）。均在该轮 `rsi/state/shots/rn-stall-band-soak/`，未入库。注意截图文件名里的 `t` 是 hierarchy 调用开始时刻，文件在 45s 上限结束后才写入，故 `0021-t746` 实际抓取于 796.6s |

分类器的决定性字段（`python3 -B scripts/rn/soak.py rsi/state/rn-stream-soak-sim.soak.json`）：

```json
{
  "banner_episodes": [],
  "duration_s": 661.0,
  "ok": false,
  "phases": {"blips": 2, "restarts": 1, "stalls": 1},
  "reasons": [
    "the long stall produced no banner sample: the harness is blind, so the run is not evidence",
    "marker 'Tablet reading fixture' is missing at 849s after recovery (was 2): a reconnect lost it"
  ]
}
```

两条 reason 的处置：第一条正是本轮结论——盲区覆盖了绘制窗口，运行不是证据；第二条
是视口伪红，849.1s 的样本里长回答最终行仍在屏上、重复计数没有增长，marker 只是滚出
了可见树，不是丢事件。两条都保留在分类器里，不改 harness、不改产品代码。

**证明什么。** 90s stall 被真实诱导（90.1s，`kill -STOP` 冻结点对点）；客户端在 stall
内重试 4 次，每次都以最后应用的 `seq=8` 续传，没有从 0 重放；stall 结束后 819.34s
再次以 `after_seq=8` 续传；两次 20s blip 没有画任何横幅；SIGKILL 重启后以
`after_seq=8` 重连；种子答案的尾部在恢复后仍在屏上（无重复、无可见丢失）。它也证明
模拟器采样链在 stall 的横幅窗口内不可用：746.2s/797.8s 两次 45s 超时，唯一一张
stall 内截图已滚过横幅所在的列表头。

**不证明什么。** 不证明「正在重连…」在 775.2s 后没有画，也不证明它画了——模型规则
预测绘制窗口从 775.2s 打开，但没有一个可见样本落在窗口内；也不证明横幅何时清除，
819.34s 只是最后一次重连并重画或保持横幅，真正的清除需要等到字节到达，而本轮没有
样本或请求日志记录字节到达或清除时刻；不证明滚动位置下横幅是否可见
（机制与修复归属见 followups 2026-12-03 14:30/15:55）；不证明真机行为，物理 iPhone
的 10 分钟 soak 仍 parked 在 `STATUS.md`。回归时运行过的 hermetic 契约
`python3 -B scripts/rn/soak.test.py` 为 8 tests / OK（本次未改 `scripts/rn/`）。

## 2026-12-03 390 键盘场景（R-rn-keyboard-evidence）

**结论：390×844 的「继续问」主路径第一次有键盘证据。`keyboard` journey 在 iPhone
17e 亮色与暗色各拍一张 1170×2532：软件键盘的 QWERTY 键排、`123`、退格与回车都在
画面里，composer 胶囊完整落在键盘上缘之上（输入框里是流程输入的
`keyboard evidence 123`，蓝色「发送」整颗可见），没有一张把 composer 压到键盘下面。
产品代码未改一行；两张都在 `origin/main` `7f3845df` 的树上由
`scripts/rn-capture.sh --journey keyboard` 拍摄。**

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-12-03：亮色 06:40、暗色 07:00 写入（本机 +08；模拟器时钟 17:40 / 18:00） |
| 代码树 | `origin/main` `7f3845df`；`mobile-rn/` 产品代码无改动（本分支只改 harness、流与文档） |
| 方式 | Expo Go 58.0.7 + Metro 离线（临时端口）；一次性 `kin serve`（`mktemp` 状态目录，绑 `127.0.0.1` 临时端口）、`scripts/journeys_fake_agent`、`scripts/journeys_seed.py`（`summary: created 24, existing 0, skipped 2`）与一条 `[seed] reading` 任务；未读 `:7777`、`~/.kin` |
| 内存门槛 | 亮色启动前 available 7622 MiB / swap free 1095.12 MiB；暗色 7107 MiB / 764.81 MiB（门槛 4096 / 512） |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532），iOS 27.2；一次只启动一台，每次先 erase、boot、装 Expo Go |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret，由 Maestro 粘贴并 Enter；secret 不入图、不入库 |
| 命令 | `bash scripts/rn-capture.sh --slug rn-keyboard-evidence --journey keyboard --scheme both --device "iPhone 17e" --out rsi/state/shots/rn-keyboard-evidence`。亮色成功后，第二外观的重新配对停在对话路由 spinner，超过 240s 未出 composer；暗色随后用同一命令的 `--scheme dark` 单独重拍，流与 harness 未改 |
| 截图目录 | `rsi/state/shots/rn-keyboard-evidence/`（本地，不入库；2 张 PNG） |

### 两张画面

| 设备 | 外观 | 文件 | 像素 |
|---|---|---|---|
| iPhone 17e 390×844 | 亮 | `390-keyboard-light.png` | 1170×2532 |
| iPhone 17e 390×844 | 暗 | `390-keyboard-dark.png` | 1170×2532 |

### 读数

两张读数一致，只有外观不同：

- **(a) 软件键盘可见**：底部 QWERTY 键排（Q–P、A–L、Z–M）、左下 `123`、空格、退格与
  回车图标都在画面内；键帽是系统键盘的圆角块，不是硬件键盘或占位图。
- **(b) composer 在键盘之上**：输入胶囊下缘 y=1398 px（亮暗一致），键盘上缘
  y=1546 px（亮）/ y=1548 px（暗），中间约 150 px（≈50 pt）的正文背景可见。胶囊
  没有被键盘覆盖，也没有只露出上半截。
- **(c) 发送可达**：胶囊右侧的蓝色「发送」圆钮整颗在键盘上方，未与键盘或安全区相叠；
  胶囊内是 `keyboard evidence 123`，说明输入焦点就在 composer。会话已完成，正常态是
  「发送」，不是「停止」。
- 标题栏保留 `[seed] reading`、返回、已完成与用量，说明这是真实对话页，不是独立测试页。
- 暗色图的键盘没有候选词条（系统暗色键盘在该状态下不显示候选），键排与 composer 位置
  与亮色一致。

**这组证据证明什么。** 390×844 上 composer 的键盘避让在当前实现里成立：组件配置
（`mobile-rn/src/screens/ConversationView.tsx:1274` 的 `KeyboardAvoidingView`，行号钉在截图树
`7f3845df`；本分支合并 #973 后同一组件在 `:1301`。测试
`mobile-rn/src/screens/Conversation.safearea.test.tsx:98`）在模拟器里渲染为「键盘顶起
composer」，亮暗两种外观都如此；截图是 Maestro 退出后由 `simctl io screenshot` 直接
拍的，键盘仍处于挂载状态。

**不证明什么。** 不证明真机键盘的手感、动画时序、玻璃模糊或第三方键盘（模拟器只跑
系统键盘）；没有拍 820，也没有覆盖硬件键盘连接时的行为；画面读数是像素目测，不是
元素 bounds。真机键盘表现仍留在 parked device 清单上。

## 2026-12-03 820 阅读态与配对腿（R-rn-capture-pair-proof）

**结论：配对腿不再依赖被冷启动吞掉的单次段点击——四份 flow（list / thread / thread-focus /
keyboard）都先等 `id: pair-node-link`，只在表单缺席时用 `when: notVisible` 守卫重点一次
`pair-segment-node`，再按 testID 点输入框；`scripts/rn-capture.test.py` 对每个 journey 断言
这个结构，3 个 flow mutant 与 1 个契约 mutant 钉住它。820 对话阅读态的浅色与深色各拍到一张
1640×2360 的画面，两张都已读图：左侧列表 + 右侧阅读栏，代理身份行（Claude Code）在回答上方，
长回答、5 行表格与末句完整可读。**

| 项 | 值 |
|---|---|
| 代码树 | 截图树：`origin/main` `9cc59af4b7bc538ed4d38c4a6f014ee329b1265d`（#973）+ 本分支的 flow 改动；同步 #979 后 `origin/main` 为 `9f2002cf4010de4f6c607779f1ada4643c8e7be8`，820 画面未重拍（#979 只改 keyboard flow、harness、测试与 EVIDENCE）。本分支未改产品代码 |
| 设备 | iPad Air 11-inch (M4)，iOS 27.2，820×1180 pt（输出 1640×2360 px） |
| 外观 | light + dark，各自一次干净安装（erase → boot → install Expo Go → pair） |
| 命令（深色） | `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home bash scripts/rn-capture.sh --slug rn-capture-pair-proof --journey thread --scheme dark --device 'iPad Air 11-inch (M4)' --out rsi/state/shots/rn-capture-pair-proof`；浅色用同一命令把 `--scheme dark` 换成 `--scheme light`，来自本轮先跑的 `--scheme both` 第一次外观 |
| 输出目录 | `rsi/state/shots/rn-capture-pair-proof/`（只有两张 PNG） |
| 配对腿 | 合并跑的 Maestro 日志：`Assert that (Optional) id: pair-node-link is visible... COMPLETED`、`Run flow when id: pair-node-link is not visible... SKIPPED`、`Tap on id: pair-node-link... COMPLETED`；本轮第一次等到了表单，守卫重试没有触发 |
| 合并跑的限制 | 按简报原命令跑 `--scheme both` 时，浅色外观在 08:23:44 写出 PNG，深色外观在 08:26:18 才开始 Maestro；整轮在 08:28:42 以深色对话读取报「节点没有响应」结束。列表当时已加载，daemon 日志以 `kin: got terminated, shutting down` 收尾，与 `scripts/rn-capture.sh:197` 的 600s daemon 生命期吻合。失败诊断保留在 `rsi/state/shots/rn-capture-both-run-diagnostics/`；daemon 生命期归 `scripts/rn-capture.sh` 的 owner，本行不改 |

| cell | file | pixels | what it shows |
|---|---|---|---|
| 820 浅色 | `820-thread-light.png` | 1640×2360 | 左列表（`[seed] reading` 行、折叠的 Alpha/Beta/Gamma）+ 右阅读栏；标题 `[seed] reading`，蓝色用户回合，绿色竖线旁的身份行 `Claude Code`，长回答与 5 行表格，末句「must be fully readable at the bottom of the pane.」完整，composer 在底部 |
| 820 深色 | `820-thread-dark.png` | 1640×2360 | 同一布局的深色外观：列表与阅读栏分栏、身份行 `Claude Code`、长回答、同一张 5 行表格与末句；表格表面、正文与 composer 都切到深色，无空白或占位态 |

**证明什么。** 深色 cell 证明 820×1180 的阅读态在深色下仍渲染完整的分栏、身份行、长回答与表格末行。

**不证明什么。** 不证明真机体感、横屏或动态字体；也不证明守卫重试真的会触发（本轮第一次就等到了表单，
重试分支由测试与 mutant 证明）。表格第三列在静止位置只露出部分宽度，但 `TableBlock` 是横向滚动容器
（`mobile-rn/src/screens/ConversationView.table.test.tsx:92` 钉住 `horizontal`），不是裁切缺陷，故不记缺陷。

## 2026-12-03 TestFlight upload — build 202612022225（KIN-MOBILE-003 做 1）

**结论：RN 构建 `202612022225` 已从 `origin/main` `e4c1f280` 上传到 App Store Connect，
上传成功；这是第一个同时带上 #971/#974 网络修复、#972 首屏视觉修复与 #976 阅读页
Keychain 卡住修复的 TestFlight 构建。Apple 仍在异步 processing，因此尚不声称可安装，
也还没有任何真机跑过它。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-03 06:25–06:35（本机 +08；2026-12-02 22:25–22:35 UTC） |
| 代码树 | 临时 detached 检出 `origin/main` `e4c1f280a7050901fc31b9ac4dbb8ddaee3e1090`，上传前 `git status` 干净；包含 #971、#972、#974、#975、#976，#973 仍未合入 |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh`（不带 `--archive-only`；App Store Connect API key 认证，密钥与账号不入库） |
| marketing version | `1.0` |
| build number | `202612022225`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| archive | 同一次运行产出 `mobile-rn/ios/build/Kin.xcarchive`（约 171 MB），在上传检出的 gitignore `ios/` 内；未复制到 `~/Library/Developer/Xcode/Archives/`，因此不是 durable archive——入库的产物以已上传的 `.ipa` 为准 |
| main.jsbundle | Release app 内存在，3,182,465 bytes，sha256 `61da9e0e1a8c78269103de9d0c528b5b9d49471019a56e5074f569246c34b37c` |
| 结果 | xcodebuild 打印 `Upload succeeded`、`Uploaded package is processing`、`Uploaded Kin`、`EXPORT SUCCEEDED`；辅助脚本 exit 0 |
| delivery uuid | xcodebuild 未打印，未记录 |
| Apple 处理状态 | 异步 processing，未验证 TestFlight 页面已出现或可安装 |
| 非阻塞警告 | 四个 `Upload Symbols Failed` dSYM 警告（ExpoCameraBarcodeScanning、React、ReactNativeDependencies、hermesvm）；只影响崩溃符号化，不阻塞上传 |
| 授权依据 | `rsi/DECISIONS.md` 2026-12-01 授权：TestFlight 上传由 CEO 判断并走仓库 release flow |
| 未完成 | 没有设备安装它，没有真机配对、阅读、断连恢复或四固定面走查 |

**证明什么。** 上传命令接受了 build `202612022225`，Apple 返回上传成功；这个 build
可以按号指名，并区别于 `202612022103`、`202612021356`、`202612021036`、`202612020902`。
它是目前最新上传构建，Ethan 真机反馈指向的两类修复（视觉与断连/阅读卡住）都在包里。

**不证明什么。** 不证明 Apple 已 processing 完成，不证明 TestFlight 可安装，不证明真机
网络恢复、视觉达标或阅读页不再卡住；这些仍需要实体 iPhone 安装后重走。

## 2026-12-03 R-rn-session-read-stall：阅读页不再等 Keychain 到永远

**结论：配对写入还在落盘时，打开对话的第二次读取可能永远停在加载骨架。现在
`tokenStore.ts` 用「本运行时写入的内存答案」和「单飞读取」回答下一次读取；
`ConversationScreen.tsx` 把读取限制在 `SESSION_READ_TIMEOUT_MS`（8 秒），到点说出
`loadErrorHint` 并给一次重试，迟到的答案仍会接管。重试走 `readSession` 的 `fresh`
选项，绕开已经卡住的单飞 promise，真正再发一次 Keychain 读取。Jest 两个套件 11 例
（本行新增 8 例）与 9 个 mutant 均通过。模拟器截图未拍：`origin/main` 仍无 #975 的
capture harness 修复，留给后续行。**

| 项 | 值 |
|---|---|
| 代码 | 提交 `d30299a4`：`mobile-rn/src/auth/tokenStore.ts`、`mobile-rn/src/screens/ConversationScreen.tsx` |
| 测试 | `mobile-rn/src/auth/tokenStore.test.ts`（本行 4 例）、`mobile-rn/src/screens/Conversation.session.test.tsx`（4 例） |
| 截图 | 未拍（等待 #975 合入后按 390 / 820 thread 流程补拍） |
| 判定 | 代码与测试通过；本轮不认领模拟器画面 |

## 2026-12-02 R-rn-stream-stability：真机「网络经常断连」

**结论：装 TestFlight `202612021356` 后反馈的频繁断连，在代码层复现出四个叠加原因，
并且都已用测试钉住：`connected` 在响应头到达时就发布（并非首字节）、首字节看门狗量的
是响应头、SSE 被代理接受却永远不出字节时无限重试、自动重连的第一次重试立刻画
「正在重连…」。现在 `connected` 只在首字节到达后发布，空闲看门狗对齐 web 的 45s
（心跳 15s），两次「已接受但零字节」判定 SSE 不可用并交给既有的
`GET /api/tasks/:id/events?since_seq=N` 做有界轮询；第一次瞬时重连不画横幅，只有
「重试又失败」后的下一次尝试才画，重连成功（首字节）后立刻撤下。**未做真机验证：
没有在物理 iPhone 或 TestFlight 上重走 Wi-Fi/蜂窝切换，本轮证据止于 Jest 与类型检查。**

复现的失败形态（先写测试，在 `origin/main` 的 `stream.ts` / `threadModel.ts` 上全部变红，
再用本分支实现转绿）：

| 失败形态 | 钉住它的测试 |
|---|---|
| 响应头到达即 `connected`，零字节的代理连接看起来健康 | `R-rn-stream-stability: headers without bytes never report connected and hand over after two attempts`、`…: connected is published only when the first byte arrives` |
| 两次「已接受、零字节」仍继续重试，没有回退通道 | `…: an accepted stream that delivers no bytes twice is non-viable` |
| 重连回调不区分第一次与第 N 次，模型立刻画「正在重连…」 | `KIN-MOBILE-001 §8 慢: a single transient reconnect paints no reconnecting band`、`…: a retry that follows a failed one paints the band, and its first byte drops it` |
| 回退轮询不存在；重连空窗里的 `result` 只能靠一次碰巧的 catch-up | `R-rn-stream-stability: falls back to the durable log without gaps or duplicates`、`…: close drops a late fallback answer`、`…: close cancels the scheduled poll and the captured tick cannot read again`、`…: a rewritten tail during the fallback is adopted and re-read from its start` |

改动的传输行为（`mobile-rn/src/thread/stream.ts`、`mobile-rn/src/thread/threadModel.ts`）：

- `SSE_IDLE_TIMEOUT_MS` 30s → 45s（与 `ui/src/api/client.ts` 的 `STREAM_IDLE_TIMEOUT`
  一致，心跳 15s 允许漏三拍）；首字节看门狗在响应头之后才武装，第一段非空字节才撤销。
- `startTaskStream` 用本次尝试是否收到字节决定 `connected`；`onReconnect` 增加第二个参数
  （本次重连前已失败的重试数），`onUnavailable` 在 `SSE_MAX_BARREN_ATTEMPTS = 2`
  次零字节接受后交给调用方，且不再自报 `offline`（避免与回退通道争同一个横幅）。
- 模型第一次自动重连保持安静，`failedAttempts > 0` 才画 `resuming`；`connected`
  （首字节）或回退接手时撤下。回退用既有 durable 端点，一次只飞一个请求、只在上一答案
  落地后调度下一拍（默认 3s）、`close()` 停止、按 `(event_epoch, seq)` 由同一个
  `mergeEventsBySeq` 去重与排序；回退期间发现更高的 `event_epoch` 会采纳新 epoch 并从
  尾巴开头重读，避免旧游标过滤掉整个新尾巴。

复审补修（2026-12-02 23:30 +08）：独立复审在首轮实现上又指出三处真实风险，
本轮在同一分支窄修并先红后绿：

| 复审指出的失败形态 | 钉住它的测试 |
|---|---|
| 已经传过字节的流断开后，慢但健康的重连 10s 无字节也被计入 barren，被永久降级到轮询 | `R-rn-stream-stability: a silent reconnect after bytes stays a retry, not a barren stream` |
| 回退轮询遇到一次网络失败后，即使后续读恢复，`unreachable` 横幅也不撤，composer 一直关闭 | `R-rn-stream-stability: a failed fallback poll keeps the loop alive and a later read reopens the composer` |
| `close()` 停止轮询的原测试没有证明取消函数被调用，删掉 `stopPolling()` 也不会红 | `R-rn-stream-stability: close cancels the scheduled poll and the captured tick cannot read again` |

对应行为：只有「这条流从未交付过字节」的接受才算 barren；回退读成功后撤下离线/不可达
横幅并在空闲会话继续 flush 队列；`close()` 的取消由调度器间谍钉住。三枚新增 mutant
（barren 误判、成功轮询不撤横幅、close 不停止轮询）经
`python3 scripts/mutants.py /tmp/rn-stream-stability-new-mutants.json --timeout 90`
验证为 `3/3 mutants red; 0 problem(s)`，恢复逐字节一致。复审补修后运行
`cd mobile-rn && npx jest src/thread/stream.test.ts src/thread/threadModel.test.ts --runInBand`
为 2 suites / 72 tests 全绿，`npm run typecheck` exit 0；物理 iPhone 仍未验。

复审第二轮补修（2026-12-03 00:25 +08）：独立复审在修正后的 delta 上又指出一处真实风险：
回退轮询已经接管时，一次失败读会放上 `unreachable` 横幅；此时用户点重试或 app 回前台
触发 `resume()`，旧逻辑只看 SSE slot，不看 polling，于是停掉可工作的轮询、重开一条刚被判
不可用的流。新增 `R-rn-stream-stability: resume during a working fallback keeps the poll alive`
先在旧实现上变红，再把 `resume()` 的健康早退扩展到 polling 通道后转绿：不新开流、不多发
catch-up，已排程的下一拍仍能读取并在成功后撤下横幅。对应 mutant（删除 polling 早退）经
`python3 scripts/mutants.py /tmp/rn-stream-resume-mutant.json --timeout 120` 验证为
`1/1 mutants red; 0 problem(s)`，恢复逐字节一致。第二轮补修后运行
`cd mobile-rn && npx tsc --noEmit` exit 0，`npx jest src/thread --runInBand` 为
7 suites / 94 tests 全绿；物理 iPhone 仍未验。本分支全量 `npx jest --maxWorkers=2`
为 108 suites / 882 tests 全绿（10.1s），前次闸门里 `ListScreen` 搜索用例的红未复现，
按机器高压抖动处理，不改本分支产品代码。

本轮运行过的检查（2026-12-02/03，`mobile-rn/`，Node v22.23.4）：

```bash
cd mobile-rn
npx tsc --noEmit                                        # exit 0
npx jest src/thread --runInBand                         # 7 suites, 94 tests, all pass
npx jest src/thread/stream.test.ts --runInBand          # 16 tests, all pass
npx jest src/thread/threadModel.test.ts --runInBand     # 57 tests, all pass
```

真机上仍未验证：iOS 对 `fetch` 流式响应的实际分块时机、Wi-Fi ↔ 蜂窝切换时
`AbortController` 的回收、以及轮询回退在后台/前台切换下的耗电与延迟。这些需要
装新构建后在物理 iPhone 上走一次「对话中切飞行模式 10 秒再恢复」。

## 2026-12-03 TestFlight upload — build 202612022103（KIN-MOBILE-003 做 1）

**结论：RN 构建 `202612022103` 已从与 `origin/main` `4beb84c0` 逐字节相同的代码树
（含 #971 的流稳定性修复与 #974 的重连横幅重试修复）上传到 App Store Connect，上传
成功；Apple 仍在异步 processing，因此尚不声称可安装，也还没有任何真机跑过它。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-03 05:03:09–05:11:09（本机 +08；2026-12-02 21:03:09–21:10:09 UTC） |
| 代码树 | 上传检出 `main` HEAD `25d5e3ed`（一次本地合并，上传前 `git status` 干净）；上传开始时 `origin/main` 为 `4beb84c0`，`git diff --stat 4beb84c0 25d5e3ed` 为空，因此产出该包的树与 `origin/main` `4beb84c0` 逐字节相同（含 #971 `1e9b056f`、#974 `4beb84c0`；#972/#973/#975/#976 未合入） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh`（不带 `--archive-only`；App Store Connect API key 认证，密钥与账号不入库） |
| marketing version | `1.0` |
| build number | `202612022103`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| archive | 同一次运行产出 `mobile-rn/ios/build/Kin.xcarchive`（约 170 MB），在上传检出的 gitignore `ios/` 内；未复制到 `~/Library/Developer/Xcode/Archives/`，因此不是 durable archive——入库的产物以已上传的 `.ipa` 为准 |
| main.jsbundle | 有（Release 包内嵌，不依赖 Metro），3,179,237 字节，sha256 `0f6bd9d03eedfbd247476f5c41b4243d45201df021ea2e3d1d326fd4a0aac277` |
| 结果 | 上传成功：xcodebuild 打印 `Upload succeeded`、`Uploaded package is processing`、`Uploaded Kin` 与 `EXPORT SUCCEEDED`；helper exit 0 |
| delivery uuid | 未记录（xcodebuild 未打印 delivery 标识） |
| Apple 处理状态 | 异步 processing，尚未在 TestFlight 验证；不声称可安装 |
| 非阻塞警告 | 4 个内嵌框架缺 dSYM：`ExpoCameraBarcodeScanning`、`React`、`ReactNativeDependencies`、`hermesvm`（只影响崩溃符号化，未阻塞上传） |
| 授权依据 | `rsi/DECISIONS.md` 2026-12-01 条：TestFlight 上传是否进行由 CEO 判断；本轮上传由 CEO 执行，不是 loop 执行 |
| 未完成 | 未安装到任何真机，设备未记；四固定面走查属做 2/做 3，需真机，另行记录。本 build 取代 `202612021356` 成为最新已上传 build，也是第一个带 #971/#974 网络修复的上传构建 |

数值取自上传当轮的本机 facts 文件与上传日志；归档与日志都留在 gitignore 路径，未入库。

**证明什么。** 上传命令接受了这个 build，Apple 返回上传成功；build number 可以按
`202612022103` 指名，并与 `202612021356`、`202612021036`、`202612020902` 及未上传的
`202612021246` 区分；产出该包的代码树与 `origin/main` `4beb84c0` 逐字节相同，所以它是
第一个带 #971/#974 网络修复的上传构建。

**不证明什么。** 不证明 TestFlight 页面已出现或可安装（Apple 仍在 processing），
不证明真机安装、配对或四固定面走查；这些仍需实体 iPhone，属 `KIN-MOBILE-003`
做 2/做 3。

## 2026-12-02 TestFlight durable re-archive（#962 之后）

**结论：RN 构建在本机重新产出了签名 archive，并已复制到工作树之外的 Xcode Archives
目录，工作树被回收后仍可按 build `202612021246` 指名。身份与既有方案一致：bundle id
`dev.openkin.ios`、marketing version `1.0`，Release 包内嵌 `main.jsbundle`。代码树为
`5dca0568`（`b793f07d` 的后代；#962 的离线原因修复、#963/#964 的截图与 #966 的
dogfood 复核都在内；#966 只动 `docs/plans/gap-log.md`，产品代码与 `b793f07d` 相同）。
本轮只归档：未导出、未上传，`ios/` 与 archive 都不入库。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 20:46:01–21:15:02（本机；12:46:01–13:15:02 UTC） |
| 代码树 | 分支 `rsi/rn-testflight-durable-archive`，HEAD `5dca056819fba77fa4c7bdd8a401b6e0d0d68e58`（`b793f07d` 的后代，含 #962/#963/#964/#966） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh --archive-only`（未设任何 `KIN_*` 覆盖；build number 由脚本默认的 `date -u +%Y%m%d%H%M` 生成） |
| 工具链 | Xcode 27.2（27B52）、Node v22.23.4、Expo CLI 58.1.22（expo 包 58.0.26，本机 `mobile-rn/node_modules`）；`expo prebuild --clean` 重建 gitignored 的 `ios/` |
| 内存门槛 | 启动前 12:45:32 UTC：`swap_free` 1696.50 MB、`vm_stat` free+speculative+inactive 5496 MiB，两项都过 ≥1500 MB / ≥4096 MB 的门槛；写入日志头的 12:46:00 UTC 读数为 1704.50 MB / 3796 MiB（一分钟内 inactive 页转为 active，`vm_stat` 项低于门槛），archive 仍 exit 0，日志没有内存压力错误 |
| marketing version | `1.0` |
| build number | `202612021246` |
| bundle id | `dev.openkin.ios` |
| archive（工作树） | `mobile-rn/ios/build/Kin.xcarchive`（171 MB；`ios/` 在 gitignore 内，不入库） |
| 持久副本 | `~/Library/Developer/Xcode/Archives/2026-12-02/Kin-202612021246.xcarchive`（171 MB，`ditto` 自工作树 archive；工作树回收后仍在） |
| main.jsbundle | 有：`Products/Applications/Kin.app/main.jsbundle`，3,175,517 字节（持久副本内 sha256 `82794d1445d778fa75e7920aba0cc84abe4383e61ba1bd3641ab419520685059`） |
| 结果 | 成功（exit 0）：xcodebuild 打印 `** ARCHIVE SUCCEEDED **`，最后四行摘要见下 |
| 上传状态 | 未上传：`--archive-only`，等待 CEO 决定 |

归档器打印的身份（省略 team 行与绝对路径前缀）：

```
==> archived: …/mobile-rn/ios/build/Kin.xcarchive
==> bundle:   dev.openkin.ios 1.0 (202612021246)
==> js:       …/Products/Applications/Kin.app/main.jsbundle
==> skipping export and upload (--archive-only)
```

持久副本由 `ditto` 生成；独立复核不依赖工作树，也不依赖脚本自己的判定：

```bash
DEST="$HOME/Library/Developer/Xcode/Archives/2026-12-02/Kin-202612021246.xcarchive"
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$DEST/Products/Applications/Kin.app/Info.plist"
# dev.openkin.ios
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$DEST/Products/Applications/Kin.app/Info.plist"
# 1.0
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$DEST/Products/Applications/Kin.app/Info.plist"
# 202612021246
stat -f '%z bytes' "$DEST/Products/Applications/Kin.app/main.jsbundle"
# 3175517 bytes
du -sh "$DEST"
# 171M
```

签名在持久副本上校验通过：`codesign --verify --deep --strict` exit 0，包内带
`embedded.mobileprovision`（只报结果，不打印身份细节）。

发布脚本的契约套件保持绿色：`cd mobile-rn && npx jest src/release/exportArgs.test.ts`
（8 passed），`npx jest src/shared/appConfig.test.ts`（7 passed，含 `dev.openkin.ios`
的固定断言）。

本轮没有启动模拟器（另一条 lane 正在使用），没有设置 `KIN_ASC_*`，没有导出或上传；
`mobile-rn/package.json` 由脚本在 `expo prebuild` 后还原，归档结束时
`git status --porcelain` 是空的。

**这组证据证明什么。** 当前 `origin/main` 线上的代码树（`5dca0568`，含 #962 的离线原因
修复）在这台 Mac 上产出了签名 archive，且工作树之外的持久副本可按 build number
`202612021246` 指名；它证明签名身份、bundle id、版本与嵌入 JS 都属于这次 cut，并证明
复制后的副本自身带有这些身份字段。

**不证明什么。** 不证明已上传、不证明 TestFlight 出现该 build，也不证明真机安装与四个
固定面的走查；上传是 CEO 判断后的独立步骤，真机走查属 `KIN-MOBILE-003` 做 2/做 3。
archive 与构建日志都留在本机未入库路径，`mobile-rn/ios/` 由 `expo prebuild` 在每次运行时
重建。

## 2026-12-02 TestFlight re-archive（#958/#959 之后）

**结论：RN 构建在本机重新产出了签名 archive，身份与已发布方案一致：bundle id
`dev.openkin.ios`、marketing version `1.0`、build `202612021114`，Release 包内嵌
`main.jsbundle`。archive 取自包含 #959（`cf39b368`，三种网络原因）与 #958
（`19bf618f`，START-003 目标/运行设置）的 `origin/main`；此前上传的 `202612020902`
取自 `cb53c186`，早于这两个修复。本轮仍只归档，不导出、不上传。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 19:14:22–19:20:04（本机；11:14:22–11:20:04 UTC） |
| 代码树 | 分支 `rsi/rn-testflight-rearchive`，archive 时 HEAD `19bf618f5f3e898ae9f859f21922d579747fd859`（与 `origin/main` 同点；本文件随后以仅文档提交落库，该提交是它的子提交） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh --archive-only` |
| 工具链 | Xcode 27.2（27B52）、Node v22.23.4、Expo CLI 58.1.22（本机实测；脚本不打印版本）；`expo prebuild --clean` 重建 gitignored 的 `ios/` |
| 内存门槛 | 启动前（11:14:14 UTC）`swap_free` 1506.75 MB、`vm_stat` free+speculative+inactive 5164 MiB；满足本行 ≥1500 MB / ≥4096 MB 的门槛 |
| marketing version | `1.0` |
| build number | `202612021114`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| archive | `mobile-rn/ios/build/Kin.xcarchive`（174,592 KB，约 171 MB；`ios/` 在 gitignore 内，不入库） |
| main.jsbundle | 有：`Products/Applications/Kin.app/main.jsbundle`，3,175,497 字节 |
| 结果 | 成功（exit 0）：xcodebuild 打印 `** ARCHIVE SUCCEEDED **`，最后四行摘要见下 |
| 上传状态 | 未上传：`--archive-only`，等待 CEO 判断 |

归档器打印的身份（为避免把 team id 写进公开仓库，这里省略 team 行与绝对路径前缀）：

```
==> archived: …/mobile-rn/ios/build/Kin.xcarchive
==> bundle:   dev.openkin.ios 1.0 (202612021114)
==> js:       …/Products/Applications/Kin.app/main.jsbundle
==> skipping export and upload (--archive-only)
```

独立复核，不依赖脚本自己的判定：

```bash
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/Info.plist
# dev.openkin.ios
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/Info.plist
# 1.0
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/Info.plist
# 202612021114
stat -f '%z bytes' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/main.jsbundle
# 3175497 bytes
```

发布脚本的契约套件保持绿色：`cd mobile-rn && npx jest src/release/exportArgs.test.ts`
（8 passed），`npx jest src/shared/appConfig.test.ts`（7 passed，含 `dev.openkin.ios`
的固定断言）。

**这组证据证明什么。** 当前 `origin/main`（含 #959 与 #958）在这台 Mac 上产出了与
Capacitor 已发布方案同 bundle id、同版本方案的签名 archive，Release 包嵌入 JS、不依赖
Metro，可以按 build number `202612021114` 指名；它是下一次上传的候选，包含这两个修复。

**不证明什么。** 不证明已上传、不证明 TestFlight 出现该 build，也不证明真机安装与四个
固定面的走查；上传是 CEO 判断后的独立步骤，真机走查属 `KIN-MOBILE-003` 做 2/做 3。
归档日志与 `ios/` 构建产物都留在本机 gitignore 路径，未入库。

## 2026-12-02 START-003 目标 / 运行设置截图（R-rn-start-shots）

**结论：KIN-START-003 的两张草稿 sheet 在 iPhone 17e 与 iPad Air 11-inch M4 的亮色
模拟器上各有当前画面。目标 sheet 显示在线节点、当前设备与项目、实心「用这个目标」；
运行设置点模型行后按签过的第二层形态盖出模型选项，当前模型标「当前」，标题留在层外。
四张图拍自 `e4287a70` 的代码树；本行只产证据，不改产品代码一行，也不改
`docs/plans/gap-log.md`。**

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-12-02（本机 20:03–20:09；12:03–12:09 UTC；模拟器时钟 07:03–07:09） |
| 复核提交 | 拍摄提交 e4287a70（拍摄时的 `origin/main`，也是本分支基点） |
| 方式 | Expo Go 58.0.7 + Metro 离线（临时端口）。一个一次性本地 Hub + Node：Hub 用 `kin serve --role hub --behind-proxy --domain localhost --port <临时端口>`；节点用 `kin serve --hub http://127.0.0.1:<hub 端口> --token <一次性节点令牌> --port <临时端口> --root <mktemp -d> --allow-yolo`，节点 hello 后 `/api/machines` 列出它在线并带 agents。种子跑在 Hub 上：`scripts/journeys_seed.py` → `summary: created 7, existing 0, skipped 13`；随后 `POST /api/tasks` 建三条 `executing_device_id` 指向节点的 `[seed] start shots Alpha/Beta/Gamma`，读回均 `succeeded`。手机配对的是一次性 Hub 会话，所以草稿的设备组是这个在线节点与它的三个项目。两个 daemon 都在 `mktemp -d` 状态目录、绑 `127.0.0.1` 的临时端口；未启动或读取 `:7777`、`~/.kin` |
| 单机形态 | 同一轮先用单机 daemon 试拍：`/api/machines` 读回 `[]`，手机 `readMachines` 只映射该响应（`mobile-rn/src/start/machines.ts:23`），不像 web `machineList` 那样合成自身行（`ui/src/lib/devices.ts:52`），草稿因此没有在线设备、点不出模型层。本组据此改用 Hub + Node 复现多机拓扑；单机草稿的空设备组不在本组证明范围 |
| 内存门槛 | iPhone 启动前 free+speculative+inactive = 7145 MiB、swap free = 833.19 MiB（低于本文件的 900 MB 门槛），等 120 s 后 6372 MiB / 1025.56 MiB 才启动；iPad 启动前 7882 MiB / 1023.25 MiB。一次只启动一台，换机前 `simctl shutdown` + `simctl erase` |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532）与 iPad Air 11-inch (M4)（820×1180 逻辑，截图 1640×2360），iOS 27.2；亮色 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`）；一次性配对 secret 由 Maestro 粘贴输入，secret 与节点令牌不入图、不入库；截图里没有它们 |
| 截图与层级 | `rsi/state/shots/rn-start-shots/`（本地，不入库；4 张 PNG） |

### 四张画面

| 面 | 设备 | 外观 | 状态 | 文件 | 像素 | 模拟器时钟 |
|---|---|---|---|---|---|---|
| 目标 sheet | iPhone 17e 390×844 | 亮 | 在线节点、当前设备与项目、可应用 | `390-target.png` | 1170×2532 | 07:03 |
| 目标 sheet | iPad Air 11-inch M4 820×1180 | 亮 | 同上 | `820-target.png` | 1640×2360 | 07:08 |
| 运行设置第二层（模型） | iPhone 17e 390×844 | 亮 | 模型选项层盖住行区，当前项标「当前」 | `390-runsheet-model.png` | 1170×2532 | 07:04 |
| 运行设置第二层（模型） | iPad Air 11-inch M4 820×1180 | 亮 | 同上 | `820-runsheet-model.png` | 1640×2360 | 07:09 |

### 读数

- **`390-target.png`**：sheet 有抓手、标题「目标」（`ui/src/i18n/locales/zh.ts:206`）
  与右上 ×。`设备` 小节下只有一行节点：名称、副行「在线」、右侧蓝色「当前」；
  `项目 · <节点名大写>` 小节下列 `[seed] Project Alpha`（带「当前」）、
  `[seed] Project Beta`、`[seed] Project Gamma`，底部说明
  「换目标后，运行设置按这台设备的默认值收敛。」与通栏实心蓝「用这个目标」。
  背景草稿可读：头部「新建对话」、目标行「<节点名> · [seed] Project Alpha」、
  `写点什么…`、`发送成功前不会创建任务；失败时这段字原样保留。`；右上角是 Expo Go
  的悬浮开发菜单按钮（开发壳，不是产品控件）。项目分组标题把节点名转成大写，同一
  名称在设备行保留混合大小写：只是大小写不一致，严重度低（外观），本轮不改。
- **`820-target.png`**：同一条目标 sheet 在 820 宽度下从底部升起，草稿上半屏可见；
  设备行、三个项目行、说明与通栏「用这个目标」与 390 一致，行高与卡片宽度随宽度
  展开，没有截断或换行丢字。
- **`390-runsheet-model.png`**：sheet 标题「Agent · 模型 · 权限」
  （`ui/src/i18n/locales/zh.ts:192`）与 × 留在层外；白色 `模型` 卡片盖住原来三行与
  「完成」（这是 §14/§19 签过的第二层形态，sheet 高度不变）。可见六个选项：
  `auto/deepseek-v4.1-flash[1m]`（底色高亮 + 蓝色「当前」）、`auto/glm-5.2[1m]`、
  `auto/glm-5.3[1m]`、`auto/glm-5.3-flash[1m]`、`auto/kimi-k3[1m]`、
  `auto/minimax-m3[1m]`。最末可见行被卡片下缘裁切，属滚动列表的视口边界；本轮没有
  滚动，第 7 项及以后的可达性不在本组读数内（严重度低，外观；不是缺陷结论）。
- **`820-runsheet-model.png`**：同一层在 820 下是带内边距的白色卡片，卡片下方露出
  一条灰色 sheet 底；六个选项、当前高亮与裁切位置与 390 一致。
- 两张运行设置图里的模型来自节点的 `claude-code` agent（节点 `/api/machines` 里它的
  `models` 有 64 项，画面只截到前六个）；流程先把默认的 `claude-acp` 换成
  `claude-code` 才点模型行，否则该 agent 没有模型可选。四个面的标题、小节、状态词与
  按钮都是中文目录里的值，没有出现未翻译的 key 或原始标识符。

**这组证据证明什么。** 两张新 sheet 不是设计稿占位：它们在 390 与 820、亮色、
真实 Expo Go 里各有一张可读画面，文案与 `zh.ts` 的值逐字一致。目标 sheet 在多机
拓扑下给出在线节点、当前设备与项目、唯一实心「用这个目标」；运行设置按签过的第二层
形态只盖出模型选项、标题留在层外、sheet 高度不变。四张图都拍自 `e4287a70`，与
`KIN-START-003` 交付的 `main` 同点。

**不证明什么。** 只拍了亮色，没有暗色。交互只到「打开目标 sheet」与「换 agent 后
点模型行」：没有点「用这个目标」、没有选模型、没有滚动模型列表，也没有发送，因此
不证明应用后的草稿目标、模型选择落库或发送成功。画面里没有 VoiceOver 朗读顺序，
读数来自重开的 PNG 与流程中的设备断言。设备行与项目分组标题显示的节点名是这台机器
的名字，只在本地 PNG 里；本文件不复制它，PNG 不入库。Expo Go 的悬浮开发菜单按钮
出现在右上角，属开发壳噪声，不当作产品缺陷。

## 2026-12-02 TestFlight archive（KIN-MOBILE-003 做 1）

**结论：RN 构建在本机产出了签名 archive，身份与 Capacitor 已发布的方案一致：bundle id
`dev.openkin.ios`、marketing version `1.0`、build `202612020522`，Release 包内嵌
`main.jsbundle`。本轮只归档，不导出、不上传；从 TestFlight 装机与按 build number 的
四固定面走查属于同一条 `做 1` 的后续步骤，另行记录。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 13:22–13:28（本机；05:22–05:28 UTC） |
| 代码树 | 分支 `rsi/rn-testflight-archive`，HEAD `1c50c073f64c812446fdeb89355bfdde668393c7`（与 `origin/main` 同点） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh --archive-only` |
| 工具链 | Xcode 27.2（27B52）、Node v22.23.4、Expo 58.1.22；`expo prebuild --clean` 重建 gitignored 的 `ios/` |
| marketing version | `1.0` |
| build number | `202612020522`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| archive | `mobile-rn/ios/build/Kin.xcarchive`（约 170 MB；`ios/` 在 gitignore 内，不入库） |
| main.jsbundle | 有：`Products/Applications/Kin.app/main.jsbundle`，3,113,984 字节 |
| 结果 | 成功（exit 0），最后四行摘要见下 |
| 上传状态 | 未上传：`--archive-only`，等待显式授权 |

归档器打印的身份（为避免把 team id 写进公开仓库，这里省略 team 行与绝对路径前缀）：

```
==> archived: …/mobile-rn/ios/build/Kin.xcarchive
==> bundle:   dev.openkin.ios 1.0 (202612020522)
==> js:       …/Products/Applications/Kin.app/main.jsbundle
==> skipping export and upload (--archive-only)
```

独立复核，不依赖脚本自己的判定：

```bash
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/Info.plist
# dev.openkin.ios
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' mobile-rn/ios/build/Kin.xcarchive/Products/Applications/Kin.app/Info.plist
# 202612020522
```

发布脚本的契约套件保持绿色：`cd mobile-rn && npx jest src/release/exportArgs.test.ts`
（8 passed），`npx jest src/shared/appConfig.test.ts`（7 passed，含 `dev.openkin.ios` 的固定断言）。

**这组证据证明什么。** 做 1 的归档一半已在本机完成：与 Capacitor 同 bundle id、同版本方案的
签名 archive 存在，Release 包嵌入 JS、不依赖 Metro，可以按 build number 指名。

**不证明什么。** 不证明已上传、不证明 TestFlight 出现该 build，也不证明真机安装与四个固定面
的走查；这些要等 owner 显式授权上传后按 `KIN-MOBILE-003` 做 1 的剩余步骤记录。归档日志与
`ios/` 构建产物都留在本机 gitignore 路径，未入库。

## 2026-12-02 TestFlight upload（KIN-MOBILE-003 做 1）

**结论：RN 构建 `202612020902` 已从 `origin/main` `cb53c186` 的 mobile 代码树上传到
App Store Connect，上传成功；Apple 仍在异步 processing，因此尚不声称可安装，也还没有
任何真机跑过它。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 17:04–17:13（本机；09:04–09:13 UTC） |
| 代码树 | 主检出 HEAD `b22073db`；上传时 `origin/main` 为 `cb53c186`，`mobile-rn` 与它无差异 |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh`（不带 `--archive-only`；App Store Connect API key 认证，密钥与账号不入库） |
| marketing version | `1.0` |
| build number | `202612020902`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| main.jsbundle | 有（Release 包内嵌，不依赖 Metro） |
| 结果 | 上传成功：xcodebuild 打印 `Upload succeeded` 与 `EXPORT SUCCEEDED` |
| delivery uuid | `50ba4d09-c326-4054-993b-94894184c0ff` |
| Apple 处理状态 | 异步 processing，尚未在 TestFlight 验证；不声称可安装 |
| 非阻塞警告 | 4 个框架缺 dSYM（ExpoCameraBarcodeScanning、React、ReactNativeDependencies、hermesvm），只影响崩溃符号化 |
| 授权依据 | `rsi/DECISIONS.md` 2026-12-01 条：TestFlight 上传是否进行由 CEO 判断，不再逐项请示 Ethan |
| 未完成 | 未安装到任何真机，设备未记；四固定面走查属做 2/做 3，需真机，另行记录 |

数值取自本地上传记录；归档与日志都留在 gitignore 路径，未入库。

**证明什么。** 上传命令接受了这个 build，Apple 返回上传成功；build number 可以按
`202612020902` 指名，与 `202612020522` 的归档记录是两次不同的运行。

**不证明什么。** 不证明 TestFlight 页面已出现或可安装（Apple 仍在 processing），
不证明真机安装、配对或四固定面走查；这些仍是 `KIN-MOBILE-003` 做 1 的剩余步骤。

## 2026-12-02 TestFlight upload — build 202612021036（KIN-MOBILE-003 做 1）

**结论：RN 构建 `202612021036` 已从与 `origin/main` `cf39b368` 无差异的 mobile 代码树
上传到 App Store Connect，上传成功；Apple 仍在异步 processing，因此尚不声称可安装，
也还没有任何真机跑过它。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 18:36–18:43（本机；10:36–10:43 UTC） |
| 代码树 | 主检出当时的 `mobile-rn` 与 `origin/main` `cf39b368` 无差异（含 #959；不含 18:44 才合入的 #958） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh`（不带 `--archive-only`；App Store Connect API key 认证，密钥与账号不入库） |
| marketing version | `1.0` |
| build number | `202612021036`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| main.jsbundle | 有（Release 包内嵌，不依赖 Metro），3,156,234 字节 |
| 结果 | 上传成功：xcodebuild 打印 `Upload succeeded` 与 `EXPORT SUCCEEDED` |
| delivery uuid | 未记录（本轮未保留 facts 文件） |
| Apple 处理状态 | 异步 processing，尚未在 TestFlight 验证；不声称可安装 |
| 非阻塞警告 | 4 个框架缺 dSYM（只影响崩溃符号化；具体框架名本轮未记录） |
| 授权依据 | `rsi/DECISIONS.md` 2026-12-01 条：TestFlight 上传是否进行由 CEO 判断，不再逐项请示 Ethan |
| 未完成 | 未安装到任何真机，设备未记；四固定面走查属做 2/做 3，需真机，另行记录。本 build 早于 #958/#962；更新的 `202612021246` 见上面 durable re-archive 一节（未上传） |

数值取自上传当轮的本机记录；本轮未保留 facts 文件，因此没有 delivery uuid。

**证明什么。** 上传命令接受了这个 build，Apple 返回上传成功；build number 可以按
`202612021036` 指名，并与 `202612020902`、`202612021246` 区分。

**不证明什么。** 不证明 TestFlight 页面已出现或可安装（Apple 仍在 processing），
不证明真机安装、配对或四固定面走查；这些仍是 `KIN-MOBILE-003` 做 1 的剩余步骤。

## 2026-12-02 TestFlight upload — build 202612021356（KIN-MOBILE-003 做 1）

**结论：RN 构建 `202612021356` 已从与 `origin/main` `037a7a6e` 无差异的 RN 源码树上传到
App Store Connect，上传成功；Apple 仍在异步 processing，因此尚不声称可安装，也还没有
任何真机跑过它。**

| 项 | 值 |
|---|---|
| 日期与时间 | 2026-12-02 21:56:12–22:04:15（本机 +08；08:56:12–09:04:15 -0500） |
| 代码树 | 上传机检出 `main` 在 `37dc6d66`：一次本地合并，第二父为 `origin/main` `037a7a6e`；其 `mobile-rn` 与 `origin/main` 只差本轮才补上的 #969 上传记录（`mobile-rn/EVIDENCE.md` 的 30 行），因此产出该包的 RN 源码与 `origin/main` `037a7a6e` 相同（含 #958 `19bf618f`、#962 `5b9e6f4e`、#963 `e4287a70`、#964 `b793f07d`、#965 `f48f3b6c`；#966–#969 都是 docs-only） |
| 命令 | `cd mobile-rn && ./scripts/release-ios.sh`（不带 `--archive-only`；App Store Connect API key 认证，密钥与账号不入库） |
| marketing version | `1.0` |
| build number | `202612021356`（脚本默认 `date -u +%Y%m%d%H%M`，未用 `KIN_BUILD_NUMBER` 覆盖） |
| bundle id | `dev.openkin.ios` |
| archive | 同一次运行产出 `mobile-rn/ios/build/Kin.xcarchive`（170 MB），在 gitignore 的 `ios/` 内；未复制到 `~/Library/Developer/Xcode/Archives/`，因此不是 durable archive——入库的产物以已上传的 `.ipa` 为准 |
| main.jsbundle | 有（archive 内，不依赖 Metro），3,175,510 字节，sha256 `9cf564de13777ad25b9bbb3b88aad7a41b140f6a5380ef70a33978d67c8733ab` |
| 结果 | 上传成功：xcodebuild 打印 `Upload succeeded` 与 `EXPORT SUCCEEDED`，并打印 `Uploaded package is processing` |
| delivery uuid | 未记录（xcodebuild 未打印 delivery 标识，上传日志未留作物件） |
| Apple 处理状态 | 异步 processing，尚未在 TestFlight 验证；不声称可安装 |
| 非阻塞警告 | 4 个内嵌框架缺 dSYM：`ExpoCameraBarcodeScanning`、`React`、`ReactNativeDependencies`、`hermesvm`（只影响崩溃符号化） |
| 授权依据 | `rsi/DECISIONS.md` 2026-12-01 条：TestFlight 上传是否进行由 CEO 判断；本轮上传由 CEO 执行，不是 loop 执行 |
| 未完成 | 未安装到任何真机，设备未记；四固定面走查属做 2/做 3，需真机，另行记录。本 build 取代 `202612021036`（18:36 上传，早于 #958 与 #965）成为最新已上传 build |

数值取自上传当轮的本机 facts 文件（记录了 `rc=0`）；上传日志未保留，因此没有 delivery
uuid。上传日志最后一段只给出上面引用的 xcodebuild 行。

**证明什么。** 上传命令接受了这个 build，Apple 返回上传成功；build number 可以按
`202612021356` 指名，并与 `202612021036`、`202612021246` 等更早的构建区分。

**不证明什么。** 不证明 TestFlight 页面已出现或可安装（Apple 仍在 processing），
不证明真机安装、配对或四固定面走查；这些仍是 `KIN-MOBILE-003` 做 1 的剩余步骤。

## 2026-11-30 四态证据（R-rn-state-evidence）

**结论：KIN-MOBILE-002 §设计 里四个此前没有设备读数的状态，在 iPhone 17e 上各有一张
当前画面，四态都按签过的中文文案渲染，未发现需要另立修复行的缺陷。** 空列表只有
「还没有对话」/「这台机器上还没有对话」，层级里没有新建入口；加载骨架由一条真实的
9 秒慢 `/api/tasks` 传输产生，读屏词是「正在载入对话…」；断线横幅在节点拒绝后出现，
顶部一条「手机没有网络，或节点已离线，请恢复连接后再试」+「重试」，已加载的五条行
仍可读；排队态在运行中的对话里显示「排队中」、原文与「撤回消息」。四张图拍自
`origin/main` `ff3ea4f3` 的代码树；本行只产证据，不改产品代码一行，也不改
`docs/plans/gap-log.md`。

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-11-30（主机日期；模拟器时钟 03:04–03:24） |
| 复核提交 | `ff3ea4f3`（拍摄时的 `origin/main`，也是本分支基点） |
| 方式 | Expo Go 58.0.7 + Metro 离线（8081）；两个一次性 `kin serve`（`mktemp -d` 状态目录，绑 `127.0.0.1` 的临时端口）：A 是全新状态、不跑种子；B 跑 `scripts/journeys_seed.py`（`created 24, existing 0, skipped 2`）并经 `POST /api/tasks` 建 `[seed] reading`（201，`succeeded`）。两个 daemon 都把 `scripts/journeys_fake_agent` 放在 `PATH` 首位并设 `KIN_CLAUDE_BIN`，B 另设 `RSI_FAKE_SLOW_SECS=10`。未启动或读取 `:7777`、`~/.kin` |
| 慢传输与拒绝 | 每个 daemon 前挂一个临时 Python 代理，模式写在 `<tmp>/mode`：`pass` 正常转发；`slow:9` 只对 `/api/tasks` 延迟 9 秒再转发，低于 `LIST_TIMEOUT_MS = 10_000`（`mobile-rn/src/list/listModel.ts:414`），所以读在骨架之后仍会成功；`refuse` 立即回 502。代理只在 `/tmp` 下运行，不入库 |
| 内存门槛 | iPhone 启动前 free+speculative+inactive = 4522 MiB、swap free = 1421.25 MiB；`rsi/state/.land.lock` 不存在；满足本文件的 ≥4096 MB / ≥512 MB |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532），iOS 27.2；亮色；一次只启动这一台 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`），装在同一台模拟器上；每次配对都用 `POST /api/pairing/sessions` 现铸的一次性 secret，链接 `http://127.0.0.1:<proxy>/pair?pairing=1&token=<secret>` 由 Maestro 输入；secret 不入图、不入库 |
| 截图与层级 | `rsi/state/shots/rn-state-evidence/`（本地，不入库；4 张 PNG + 3 份 `.aria.txt`；另有 `390-offline-resuming.png` 记录同一横幅的重连中阶段） |

### 四张画面

| 设备 | 外观 | 状态 | 文件 | 像素 | 模拟器时钟 |
|---|---|---|---|---|---|
| 390×844 | 亮 | 空列表 | `390-empty-light.png` | 1170×2532 | 03:04 |
| 390×844 | 亮 | 加载骨架 | `390-skeleton-light.png` | 1170×2532 | 03:13 |
| 390×844 | 亮 | 断线横幅（已到 offline） | `390-offline-band.png` | 1170×2532 | 03:20 |
| 390×844 | 亮 | 排队 | `390-queued-light.png` | 1170×2532 | 03:24 |

### 读数

| 读数 | 值 |
|---|---|
| 空列表 | `还没有对话` bounds `[155,129][234,148]`；`这台机器上还没有对话` `[125,156][264,173]`；层级里 `新建` 出现 0 次（`grep -c 新建` = 0）；导航头 `对话` 与搜索框 `[93,55][374,99]` 仍在，不是整页空白 |
| 加载骨架 | 冷进程打开项目根后，Maestro 在 21.9 s 读到 `id: list-skeleton`（含打包加载与 9 s 代理延迟），随后 `正在载入对话…`（+143 ms）与 `id: list-skeleton-heading`（+112 ms）；画面是一条标题条 + 三行条，条本身不是可访问停靠点，读屏只读容器标签（`mobile-rn/src/screens/ConversationList.tsx:314`） |
| 断线（重连中） | `list-resume-band` `[0,105][390,149]`；`正在重连…` `[16,118][374,135]`；这一阶段没有重试按钮 |
| 断线（offline） | 同一条 `list-resume-band`；`手机没有网络，或节点已离线，请恢复连接后再试` `[16,110][308,144]`；`重试` `[320,105][374,149]`（54×44 pt）；`此设备` 计数 `11`；Beta 五条行仍在，首行 `[0,237][390,293]`、行高 56 pt、末行到 `[390,517]` |
| 排队 | 头部 `运行中`；队列卡 `排队中` + `排队证据第二条 2026-11-30` + `撤回消息`；composer 的 `跟 Kin 说…`、`发送`、`停止` 同屏。设备断言在行被冲走前读到了 `排队中` 与原文；`撤回消息` 是画面文本，按钮的可访问名由 `chat.withdrawNamed` 给出（`mobile-rn/src/screens/ConversationView.tsx:706`） |

**四种读法。**

- **空列表**：A 状态目录不跑 `journeys_seed.py`，配对链接指向 A 的代理（`pass`）。
  Maestro 等 `list-root`，再读「还没有对话」「这台机器上还没有对话」，并断言
  `.*新建对话.*` 不可见；层级与画面都确认没有新建入口（KIN-MOBILE-001 §2 空）。
- **加载骨架**：B 的代理切到 `slow:9`，冷启动 Expo Go 后打开项目根，列表的首次
  `/api/tasks` 被延迟 9 秒；骨架在 `state.status === "loading" && !hasRows` 时绘制，
  条为装饰、容器一个可访问停靠点。画面取自加载连拍中骨架可见的一帧，配对用的种子行
  随后才出现。
- **断线横幅**：列表先经 `pass` 加载出 Beta 的五条行；代理切 `refuse`（502）后把
  Expo Go 送后台 35 秒再回前台，`createResumeController` 的 13 次有界重试把横幅从
  「正在重连…」走到「手机没有网络，或节点已离线…」+「重试」；两次读数与画面都在，
  已加载行没有被清空（KIN-MOBILE-001 §2 断线、§8）。
- **排队**：打开 B 的 `[seed] reading`，第一条 prompt 带 `[seed] slow` 起一轮 10 秒
  保持（`scripts/journeys_fake_agent/claude:216`，`RSI_FAKE_SLOW_SECS=10`），在头部
  显示 `运行中` 后发第二条；第二条不直接 POST，而是进队列，渲染成一行「排队中」+
  原文 +「撤回消息」。队列行只在这一轮结束前存在：本轮 Maestro 先读到 `排队中` 与
  原文，随后回合在 10 秒到点结束、队列被冲成下一条用户气泡，所以最后一条
  `撤回消息` 的设备断言失败，而 03:24 的连拍帧保留了这个状态；撤回本身由
  `mobile-rn/src/screens/Conversation.test.tsx:606` 的渲染测试钉住，本组没有在设备上
  按撤回。

### 这组证据证明什么

- KIN-MOBILE-002 §设计 的四个状态（空列表、加载骨架、断线横幅、排队）现在都有 390 亮
  的设备读数，不是「测试文件存在」或空占位；每个状态的一句话见上表。
- KIN-MOBILE-001 §2 空：空列表只写状态与来源，不画新建入口；§2 慢：导航头与搜索先
  可用，行区是骨架条，读屏读出「正在载入对话…」；§2 断线：顶部横幅出现时五条已加载
  行仍逐行可读；§5 排队：一条排队消息一行，带「排队中」、原文与「撤回消息」，运行中
  的头部与停止按钮同屏。
- 慢与断线都是由真实传输产生的：骨架来自 9 秒的 `/api/tasks` 延迟，断线来自代理的
  502，不是暂停调试器或本地假状态。

### 不证明什么

- 只有一台模拟器（iPhone 17e）和一个 fake agent 夹具；没有 820 与暗色，也没有真实
  模型回合。
- 没有做 VoiceOver 朗读走查；这里的中文可访问名是 Maestro 对设备层级断言的文本，
  不等于朗读顺序或焦点移动。骨架的三行条、断线横幅的两行换行与排队卡的位置只按画面
  读数，未逐项量 bounds。
- 断线横幅的 13 次重试只观察了起点与最终 offline，没有逐次计时；恢复在线发生在队列
  拍摄之前（队列流程对 `重试` 的可选点击在横幅消失时以 WARNED 结束），本组没有单独
  记录那次恢复的往返时延。排队的「撤回」也没有在设备上按下，见上。
- 这组证据不关闭 KIN-MOBILE-002 的 `approved` 故事以外的任何行，也不把
  `rn-capture.sh` 的 `list` 流扩到这四个状态；harness 的覆盖留给 harness 的后续行。

## 2026-11-30 列表扫描证据（R-rn-list-capture-evidence）

**结论：P0 `R-rn-list-scan-parity` 的截图证据已补齐。** 四张当前画面（390×844 与
820×1180，明暗各一张）拍自 `origin/main` `df11d2b8` 的代码树；每张都能读到设备分区、
三个项目标题、两行式行的「标题 · agent · 相对时间 · 状态」，待批行带橙色三角与红色
计数 pill；820 分栏左列表一屏 11 条完整行（≥10），全部 11 行的相对时间非空。列表
模型/渲染测试已随 #896（`60a5ae40`）合入，本行只产证据，不改产品代码一行。

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-11-30（主机日期；模拟器时钟为 11-29 11:09–11:24） |
| 复核提交 | `df11d2b8`（拍摄时的 `origin/main`；其后 main 前进到 `760fcad5`，只新增 #899 的 `scripts/rn-capture*` 与测试，未改 `mobile-rn` 产品代码） |
| 方式 | Expo Go 58.0.7 + Metro 离线（8081）；一次性 `kin serve --port 64575`（`mktemp -d` 状态目录，绑 `127.0.0.1`）；`scripts/journeys_fake_agent` 在 `PATH` 首位并设 `KIN_CLAUDE_BIN`；`scripts/journeys_seed.py`（`created 24, existing 0, skipped 2`）；另经 `POST /api/tasks` 建 `[seed] reading`（201，`succeeded`）。未启动或读取 `:7777`、`~/.kin` |
| 内存门槛 | iPhone 启动前 free+speculative+inactive = 4784 MiB、swap free = 1702.31 MiB；iPad 启动前（iPhone 已关机）= 7233 MiB、2288.88 MiB；`rsi/state/.land.lock` 不存在；均满足 ≥4096 MB / ≥512 MB |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532）与 iPad Air 11-inch (M4)（820×1180 逻辑，截图 1640×2360），iOS 27.2；一次只启动一台 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`）；两台模拟器都先 `erase`，再安装并由本树 Metro 现打包，不用 Expo Go 的旧缓存会话 |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret；链接 `http://127.0.0.1:64575/pair?pairing=1&token=<secret>` 由 Maestro 输入并 Enter；secret 不入图、不入库 |
| 截图与层级 | `rsi/state/shots/rn-list-capture-evidence/`（本地，不入库；4 张 PNG + 3 份 `.aria.json`） |

### 四张画面

| 设备 | 外观 | 文件 | 像素 | 模拟器时钟 |
|---|---|---|---|---|
| 390×844 | 亮 | `390-list-light.png` | 1170×2532 | 11:09 |
| 390×844 | 暗 | `390-list-dark.png` | 1170×2532 | 11:11 |
| 820×1180 | 亮 | `820-list-light.png` | 1640×2360 | 11:23 |
| 820×1180 | 暗 | `820-list-dark.png` | 1640×2360 | 11:24 |

### 读数

| 读数 | 390×844 | 820×1180 |
|---|---|---|
| 设备分区 | `此设备` + 计数 `11` | `此设备` + 计数 `11` |
| 项目标题 | 3 个（Alpha / Beta / Gamma），全部展开 | 3 个（Alpha / Beta / Gamma），全部展开 |
| 一屏完整行 | 10（Alpha 3 + Beta 5 + Gamma 2；第 11 条在折叠线下未渲染） | 11（Alpha 3 + Beta 5 + Gamma 3，全部在 1180 内） |
| 行高（bounds） | 56 pt | 56–57 pt |
| 相对时间 | 已渲染 10/10 行非空（`8 分钟前`、`18 分钟前`） | 11/11 行非空（`21 分钟前`、`31 分钟前`） |
| 待批标记 | 橙色三角 + 红 `1` / `2` pill（`1 项待你处理`、`2 项待你处理`） | 同左 |
| 分栏 | 单列 | 左列表 304 pt + 右阅读栏；`conversation:md:table:4` 位于 `[331,577][804,829]`，5 行表格与末句可见 |

两张 820 图是 `[seed] reading` 的阅读态分栏：右侧是长回答正文、5 行 GFM 表格与
「Final row」末句，不是空栏或占位页。Expo Go 的开发齿轮浮在右上角空白区，没有压住
任何行或控件。

**关于 #899 的 `scripts/rn-capture.sh`：** 它在本轮拍摄完成后才随 #899 合入
`origin/main`。它的 `list` 流只等待 `list-root` 与 `[seed] reading` 行，不展开
Project Beta / Gamma，因此一屏只有 Alpha 的 3 条行；本行要求 820 一屏 ≥10 条完整行，
所以四张图仍按上一节记录的手工步骤（展开三个项目组后再截图）拍摄，未修改 #899 的
脚本。要让 harness 的 list 流覆盖本行的密度要求，需要在该 flow 里展开其余项目组，
留给 harness 的后续行。

### 这组证据证明什么

- KIN-MOBILE-001 §2 的列表行：标题、agent、相对时间、状态同处一行，设备 → 项目 →
  对话三层在 390 与 820 都成立；相对时间由 #896 恢复后确实是非空字符串。
- KIN-MOBILE-002 R3 的密度要求：820 一屏 11 条完整行（≥10），行高 56–57 pt；待批、
  失败与运行状态用三角、方块与红色计数 pill 在折叠态直接可读。
- 2026-11-29 主路径轮的返回/恢复证据不由本组重复认领；这里只补列表扫描的截图与读数。

**已知观察（非本轮引入）：** 820 阅读栏的 5 行表格在 `[804]` 处裁掉右侧 `After` /
`Owner` 列，与 2026-11-28 `3156ad74` 的 `820-conversation-light.png` 相同；本行只
认领列表扫描证据，未据此另开修复行。

## 2026-11-30 工具摘要证据（R-rn-tool-noise-evidence）

**结论：P0 `R-rn-tool-noise-collapse` 的截图证据已补齐。** 四张当前画面（390×844 亮 / 暗
折叠与亮展开各一张、820×1180 亮折叠一张）拍自 `origin/main` `30896500` 的代码树。390 与
820 的折叠态都只有一条 `6 个工具调用 · 全部完成` 摘要，层级里没有单条工具行；对摘要做一次
真实点击后，同一轮展开为 6 条 `Bash · 完成` 行，右侧按钮由 `详情` 变为 `收起`；回答的 6 行
GFM 表格在摘要下方可见。390 暗色跟随系统外观，820 分栏左侧列表与右侧阅读栏同时成立。折叠
摘要的渲染与可访问名由 `mobile-rn/src/screens/Conversation.toolNoise.test.tsx` 钉住（#890，
`965c45d3`），本行只产截图证据，不改产品代码一行。

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-11-30（主机日期；模拟器时钟 iPhone 13:07–13:22、iPad 13:27，iPad 状态栏日期读作 Sun Nov 29） |
| 复核提交 | `30896500`（拍摄时的 `origin/main`，也是本分支基点） |
| 方式 | Expo Go 58.0.7 + Metro 离线（8081）；一次性 `kin serve --port 64575`（`/tmp` 下一次性状态目录，绑 `127.0.0.1`）；`scripts/journeys_seed.py` 以 fake agent 在 `PATH` 首位运行（`created 7, existing 0, skipped 13`）；另经 `POST /api/tasks` 建 `[seed] tool summary`（201，`succeeded`）。该任务的 prompt 由一个只在 `/tmp` 下运行的临时 fake agent 包装器回答：按仓库 fake agent 的 stream-json 形状输出 6 个 `Bash` `tool_use`、6 个配对 `tool_result` 与含 6 行 GFM 表格的回答；非本夹具的种子 prompt 仍交给 `scripts/journeys_fake_agent/claude`。包装器不入库。未启动或读取 `:7777`、`~/.kin` |
| 内存门槛 | iPhone 启动前 free+speculative+inactive = 4325 MiB、swap free = 1568.62 MiB；iPad 启动前（iPhone 已关机）= 7157 MiB、632.50 MiB；`rsi/state/.land.lock` 不存在；均满足 ≥4096 MB / ≥512 MB |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532）与 iPad Air 11-inch (M4)（820×1180 逻辑，截图 1640×2360），iOS 27.2；一次只启动一台 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`）；两台模拟器都先 `erase`，再由本树 Metro 现打包，不用旧缓存会话 |
| 配对 | `POST /api/pairing/sessions` 每次运行铸一次性 secret；链接 `http://127.0.0.1:64575/pair?pairing=1&token=<secret>` 由 Maestro 先清空输入框再一次输入；secret 不入图、不入库 |
| 截图与层级 | `rsi/state/shots/rn-evidence-closeout/`（本地，不入库；4 张 PNG + 4 份 `*.aria.txt`） |

### 四张画面

| 设备 | 外观 | 状态 | 文件 | 像素 | 模拟器时钟 |
|---|---|---|---|---|---|
| 390×844 | 亮 | 折叠 | `390-tool-collapsed-light.png` | 1170×2532 | 13:07 |
| 390×844 | 暗 | 折叠 | `390-tool-collapsed-dark.png` | 1170×2532 | 13:19 |
| 390×844 | 亮 | 展开（真实点击摘要后） | `390-tool-expanded-light.png` | 1170×2532 | 13:22 |
| 820×1180 | 亮 | 折叠（右阅读栏） | `820-tool-collapsed-light.png` | 1640×2360 | 13:27 |

### 读数

| 读数 | 390 亮折叠 | 390 暗折叠 | 390 亮展开 | 820 亮折叠 |
|---|---|---|---|---|
| 摘要文本（可访问名） | `6 个工具调用 · 全部完成` | 同左 | 同左，右侧按钮为 `收起` | 同左 |
| 折叠摘要数（层级） | 1 | 1 | 1 | 1 |
| 单条工具行数（层级） | 0 | 0 | 6（`toolu_check_0…5`，各 `Bash · 完成`） | 0 |
| 回答表格 | `conversation:md:table:1`；`Check 0–5 / Passed` 六行全可见 | 同左 | 表格在六条工具行下方，首屏见 `Check 0–3`，层级含完整表格 | 同左，六行全在右阅读栏内 |
| 分栏 | 单列 | 单列 | 单列 | 左列表（`此设备` → `state` → `[seed] tool summary`，行内有 agent 与相对时间）+ 右阅读栏 |

### 这组证据证明什么

- 「阅读一轮工作」的默认形态：六条连续已完成的 `Bash` 调用在 390 与 820 都收成一条摘要，
  不是六张工具卡；回答（含表格）是首屏主角，符合主路径门槛的「已完成工具调用不逐张卡刷屏」。
- 渐进披露确实可操作：对摘要做一次真实点击后出现 6 条单调用行，摘要按钮变 `收起`；再收起
  的行为由渲染测试钉住，不在本组原生截图里重复认领。
- 暗色跟随系统：390 暗色与亮色是同一状态、同一层级读数，摘要、表格与 composer 都取暗色 token。
- 820 分栏：左侧列表仍可选中同一行，右侧阅读栏同时显示折叠摘要与完整 6 行表格。

### 不证明什么

- 只有一对模拟器（iPhone 17e / iPad Air 11-inch (M4)）和一个 fake agent 夹具；不是真机，
  也不是真实模型回合。
- 折叠态的 `运行中` / `失败` 由 `mobile-rn/src/screens/Conversation.toolNoise.test.tsx:84-85,169`
  钉住（`6 个工具调用 · 1 个运行中`、`6 个工具调用 · 1 个失败`），本组没有对应的原生截图。
- 未做 VoiceOver 朗读走查；这里的可访问名是 `maestro hierarchy` 读到的文本，不等于朗读顺序、
  焦点移动或真机手感。
- 未拍摄单条工具详情展开后的 input / output 画面；该行为由同一测试文件内的断言覆盖。

## 2026-11-29 主路径走查（R-rn-mainpath-continuity-proof)

**结论：五步全部 PASS，主路径在 iPhone 17e 上没有断点。** 一次性节点 + 种子后，列表出现
设备 → 项目 → 对话三层且 `[seed]` 行可见；`[seed] reading` 打开后标题、正文与底部 composer
都在；follow-up 的用户气泡立刻出现，header 进入「运行中」并显示「思考中…」与「停止」；
返回后同一行仍在、滚动位置与离开前一致；`Home` 送后台再前台是同一个进程（PID 62145 未变），
正文、已读位置与 composer 都在，没有骨架，follow-up 回合只出现一次。本轮不改产品代码，
未发现需要另立修复行的主路径缺陷。

### 环境读数

| 项 | 值 |
|---|---|
| 日期 | 2026-11-29（主机日期；模拟器时钟 07:42–07:52） |
| 方式 | Expo Go + Metro 离线（8081）；一次性 `kin serve --port 57178`（`mktemp -d` 状态目录，绑 `127.0.0.1`）；`scripts/journeys_fake_agent` 在 `PATH` 首位并设 `KIN_CLAUDE_BIN`；`scripts/journeys_seed.py` 种子（`created 24, existing 0, skipped 2`：imported 与 routine-failed 两项跳过）；另经 `POST /api/tasks` 建 `[seed] reading`（201，`succeeded`，id `01M8KN5Y37P90BEV0B1EF7XTGP`）。未启动或读取 `:7777`、`~/.kin` |
| 内存门槛 | 启动前 `vm_stat` 的 free + speculative + inactive = 4249 MiB，`vm.swapusage` free = 1351.56 MiB，`rsi/state/.land.lock` 不存在；满足本文件 4096 MB / 512 MB 的门槛 |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532），iOS 27.2；一次只启动这一台 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`；`simctl listapps` 读回 `CFBundleShortVersionString = "58.0.7"`） |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret；链接 `http://127.0.0.1:57178/pair?pairing=1&token=<secret>` 由 Maestro 一次 `inputText` + Enter 输入；secret 不入图、不入库。`pairing=1` 是必需的：少了它，一次性 secret 会被当成设备令牌（`mobile-rn/src/auth/pairingLink.ts:82`），屏幕报「链接已过期」 |
| 截图与层级 | `rsi/state/shots/rn-mainpath-continuity-proof/`（本地，不入库；12 张 PNG + 9 份 `*.aria.txt`，共 21 个文件） |

### 五步账

| 步 | 用户动作 | 断言（`maestro hierarchy` 可见文本） | 截图 | 判定 |
|---|---|---|---|---|
| 1 列表 | 配对后停在列表 | `此设备` + `11`；`▾ [seed] Project Alpha`、`[seed] Project Beta`、`[seed] Project Gamma`；`row:… :: [seed] reading · claude-code · 已完成` 等 `[seed]` 行 | `01-list.png`、`01b-list-scrolled.png` | PASS |
| 2 打开 | 点 `[seed] reading` | `conversation:title :: [seed] reading`；正文 `Tablet reading fixture: a long answer for the 820x1180 reading pane.`；底部 `conversation:composer :: 跟 Kin 说…` 与 `conversation:send :: 发送`（控件见 `mobile-rn/src/screens/ConversationView.tsx:1163`、`:746`、`:762`） | `02-open.png` | PASS |
| 3 继续问 | composer 输入并发送 `mainpath follow-up 2026-11-29 [seed] slow` | 用户气泡 `mainpath follow-up 2026-11-29 [seed] slow` 立刻出现；header `运行中`；正文区 `思考中…`；发送键变为 `停止` | `03-sent-running.png`；回合结束后 `03b-sent-answered.png` | PASS |
| 4 返回 | 按 `返回`（`conversation:back`，`ConversationView.tsx:1150`） | `row:01M8KN5Y37P90BEV0B1EF7XTGP :: [seed] reading · claude-code · 已完成` 仍在；滚动条 `100%`；reading 行 bounds 离开前 `[0,196][390,252]`、返回后 `[0,196][390,252]`（同一列表滚到顶部时为 `[0,249][390,305]` / `0%`） | `04-back-list.png` | PASS |
| 5 恢复 | Maestro `pressKey: Home` → `xcrun simctl launch <udid> host.exp.Exponent` | 前台前后 `launchctl list` 的 PID 都是 `62145`；`conversation:title`、`conversation:md:p:0`、`conversation:md:p:1`、`conversation:md:table:4` 的 bounds 与后台前逐项相同；无 `conversation-skeleton`；`conversation:turn:1/2/3` 且 follow-up 只出现一次；composer 仍为空 | `05a-before-background.png`、`05b-backgrounded-home.png`、`05c-foreground-immediate.png`、`05d-foreground-settled.png`、`05e-foreground-bottom.png`、`05f-foreground-followup.png` | PASS |

**第 3 步的句子为什么带 `[seed] slow`：** fake agent 的默认分支回复在一秒内结束，第一版走查
（裸句子）只来得及看到已完成的回合；`[seed] slow` 是 fake agent 的保持分支
（`scripts/journeys_fake_agent/claude:210`，保持 `RSI_FAKE_SLOW_SECS`，本机默认 3 秒），追加它
才稳定拍到「运行中」。用户可见的句子仍是 `mainpath follow-up 2026-11-29`，`[seed] slow` 是给
夹具的标记。

**第 4 步的读法：** 先把 Beta / Gamma 展开让列表超过一屏（2 页），再滚到 `100%`，记录 reading
行 bounds；打开、返回后再读一次。返回后 bounds 与滚动条百分比都与离开前相同，说明列表没有
回到顶部（顶部是 `0%`，reading 行在 `[0,249][390,305]`）。

**第 5 步的读法：** `pressKey: Home` 把 Expo Go 送后台（`05b` 是主屏），`xcrun simctl launch`
把它调回前台；`launchctl list` 前后都是 `62145 UIKitApplication:host.exp.Exponent`，所以这是
挂起/恢复而不是冷启动。前台后立刻截图（`05c`）没有骨架，层级里的正文节点与 `05a` 同 bounds；
再滚动到 follow-up 回合（`05f`），`turn:1`、`turn:2`、`turn:3` 各一次，用户那条
`mainpath follow-up 2026-11-29 [seed] slow` 只出现一次。步骤 3 的草稿已随发送清空，前台后
composer 仍是空占位，没有「草稿还在」的情况要记。

### 证据原文

```
# 01-list.aria.txt
此设备
11
▾ [seed] Project Alpha
row:01M8KN5Y37P90BEV0B1EF7XTGP :: [seed] reading · claude-code · 已完成

# 02-open.aria.txt
conversation:title :: [seed] reading
conversation:md:p:0 :: Tablet reading fixture: a long answer for the 820x1180 reading pane.
conversation:composer :: 跟 Kin 说… 跟 Kin 说…
conversation:send :: 发送

# 03-sent-running.png（运行态；Maestro 断言 `.*运行中.*` COMPLETED）
mainpath follow-up 2026-11-29 [seed] slow
运行中
思考中…
停止

# 04-back-list.aria.txt
Vertical scroll bar, 2 pages · 100%
row:01M8KN5Y37P90BEV0B1EF7XTGP :: [seed] reading · claude-code · 已完成 · bounds [0,196][390,252]

# 05c-foreground.aria.txt（与 05a 逐项同 bounds）
conversation:title :: [seed] reading
conversation:md:p:0 :: Tablet reading fixture: a long answer for the 820x1180 reading pane. · bounds [27,-6][374,32]
conversation:md:table:4 · bounds [27,427][374,678]

# 05f-foreground-followup.aria.txt
conversation:turn:1
conversation:turn:2
mainpath follow-up 2026-11-29 [seed] slow
conversation:turn:3
```

## 这次运行

| 项 | 值 |
|---|---|
| 日期 | 2026-11-28（主机日期；模拟器系统时钟为美东 2026-11-27 16:17–16:56） |
| 复核提交 | `cc9c2d78`（`rsi/rn-evidence-capture` 分支 HEAD；本文件是紧随其后的仅文档提交） |
| 方式 | Expo Go + Metro 离线（8081）；一次性 `kin serve --port 58028`（`mktemp -d` 状态目录）；`scripts/journeys_seed.py` 以 fake agent 在 `PATH` 首位运行；Maestro 驱动配对与点击；未启动或读取 `:7777`、`~/.kin` |
| 内存门槛 | 可用约 6367 MiB（`vm_stat` 的 free + speculative + inactive），swap free 1261.81 MiB，`rsi/state/.land.lock` 不存在；满足 ≥4096 MB 与 ≥512 MB |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532）与 iPad Air 11-inch (M4)（820×1180 逻辑，截图 1640×2360），iOS 27.2；一次只启动一台 |
| Expo Go | 58.0.7（`~/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app`），Expo SDK 58 |
| 一次性节点与种子 | `kin serve --port 58028`；种子记录 `created 24, existing 0, skipped 1`；另经 `POST /api/tasks` 建了一条 `[seed] reading`（201，`succeeded`），因为标准种子脚本不建这条阅读夹具 |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret；链接 `http://127.0.0.1:58028/pair?token=<secret>` 由 Maestro 输入，secret 不入图、不入库 |
| 本轮截图目录 | `rsi/state/shots/rn-evidence-capture/`（本地，不入库；9 张 PNG） |
| 390 五张的来源 | 同日早些时候的上一次尝试（模拟器时钟 16:17–16:24）；本次逐张复看像素、外观与画面 |
| 历史截图 | 2026-11-26 两张在 `rsi/state/shots/rn-evidence-refresh/`；`14918d30` 八张在 `rsi/state/shots/rn-sim-evidence/`，均不作当前证据 |

### 2026-11-28 复拍（D4 修复后）

| 项 | 值 |
|---|---|
| 日期 | 2026-11-28（主机日期；模拟器时钟 07:08–07:13） |
| 复拍提交 | `3156ad74`（`rsi/rn-dark-split-pane` 分支 HEAD；产品修复 `b1770fad`，本文件是紧随其后的仅文档提交） |
| 方式 | Expo Go 58.0.7 + Metro 离线（8081）；一次性 `kin serve --port 58029`（`mktemp` 状态目录）；`scripts/journeys_seed.py` 以 fake agent 在 `PATH` 首位运行（`created 24, existing 0, skipped 1`）；另经 `POST /api/tasks` 建 `[seed] reading`（`succeeded`）。Maestro 驱动配对、`exp://127.0.0.1:8081/--/thread/<id>` 深链与滚动；未启动或读取 `:7777`、`~/.kin` |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret，换设备令牌后以 `http://127.0.0.1:58030/pair?token=<device token>` 输入；令牌不入图、不入库 |
| 设备 | iPad Air 11-inch (M4)（820×1180 逻辑，1640×2360）；iPhone 17e（390×844 逻辑，1170×2532）；iOS 27.2；一次只启动一台 |
| 内存 | 复拍前 `mem_avail_mb=4907–6157`、`swap_free_mb=1198–1439`；低于本行 brief 的 6144 / 2048 门槛，按 review 要求复拍并逐张复看像素与外观，模拟器未崩溃 |
| 本轮截图目录 | `rsi/state/shots/rn-dark-split-pane/`（本地，不入库；8 张 PNG） |

### 2026-11-28 补齐（视觉验收剩余格）

| 项 | 值 |
|---|---|
| 日期 | 2026-11-28（主机日期；模拟器时钟为美东 2026-11-27 18:28–18:57） |
| 拍摄提交 | `c853ac1f`（`rsi/rn-evidence-cells` 分支 HEAD；本文件是紧随其后的仅文档提交） |
| 方式 | Expo Go 58.0.7 + Metro 离线（8081）；一次性 `kin serve`（`mktemp -d` 状态目录，绑 `127.0.0.1:0` 选端口）；`scripts/journeys_seed.py` 以 fake agent 在 `PATH` 首位运行（`created 24, existing 0, skipped 1`）；另经 `POST /api/tasks` 建 `[seed] reading` 与两条审批夹具，审批行走 loopback 的 `POST /internal/approvals`。Maestro 驱动配对与点击；未启动或读取 `:7777`、`~/.kin` |
| 配对 | `POST /api/pairing/sessions` 铸一次性 secret；链接带 `pairing=1` 与 token，由 Maestro 一次 `inputText` + Enter 输入；secret 不入图、不入库。第一张链接漏了 `pairing=1`，被当成设备令牌，界面报「链接已过期」；补上后两台设备一次配上 |
| 设备 | iPhone 17e（390×844 逻辑，截图 1170×2532）与 iPad Air 11-inch (M4)（820×1180 逻辑，1640×2360），iOS 27.2；一次只启动一台 |
| 内存门槛 | 启动前 `vm_stat` 的 free + speculative + inactive ≈ 6040 MiB，swap free 1266.62 MiB；满足 ≥4096 MB 与 ≥512 MB |
| 本轮截图目录 | `rsi/state/shots/rn-evidence-cells/`（本地，不入库；7 张 PNG） |

审批夹具的有效期是本轮的新经验：`/internal/approvals` 造的卡在 fake agent 的保持
超时（约 12 分钟）后变为 `expired`（`decided_via: interrupt`），卡片从对话里消失。
390 与 820 的审批画面各用一张新铸的卡拍摄；拍完未再回答它。列表在深链进入对话后
不会立刻刷新，820 的第二张卡是先返回列表、下拉刷新后再点行才对齐选中行与阅读栏。

以下命令来自 2026-11-26 的基线复核，不是本次 820 走查的重跑结果；本行不改产品
代码，只更新证据文档与截图。`--no-install` 使用已有依赖，Jest 串行运行，避免与
其他 lane 争抢 worker。测试名称与代码锚点见「已修」和「已知」。

```bash
npx --no-install jest src/screens/ConversationView.table.test.tsx --ci --runInBand
# Test Suites: 1 passed, 1 total
# Tests:       3 passed, 3 total
npx --no-install jest src/providers/providersModel.test.ts -t "a rejected provider list keeps the usage numbers" --ci --runInBand
# Test Suites: 1 passed, 1 total
# Tests:       20 skipped, 1 passed, 21 total
npx --no-install jest src/list/listModel.test.ts -t "a project record names the heading" --ci --runInBand
# Test Suites: 1 passed, 1 total
# Tests:       22 skipped, 1 passed, 23 total
npx --no-install jest src/screens/Conversation.safearea.test.tsx --ci --runInBand
# Test Suites: 1 passed, 1 total
# Tests:       3 passed, 3 total
npx --no-install tsc --noEmit
# 无输出，退出 0
npx --no-install jest --ci --runInBand
# Test Suites: 46 passed, 46 total
# Tests:       409 passed, 409 total
```

全量 Jest 在断言通过后打印 `Jest did not exit one second after the test run has completed.`，
随后自行退出 0；那一轮未定位未停止的异步操作，不把它记作已解决。

## 截图

### 复拍画面（2026-11-28，`3156ad74`）

| 面 | 设备 | 外观 | 提交 | 文件（仓库相对路径） | 像素 宽×高 | 当前判定 |
|---|---|---|---|---|---|---|
| 列表 | 820 | 亮 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/820-list-light.png` | 1640×2360 | 左列设备 → 项目 → 对话，右侧空阅读栏为亮色主题页背景（暗色的对照） |
| 列表 | 820 | 暗 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/820-list-dark.png` | 1640×2360 | 左右两栏同为暗色；「在左侧选一条对话，在这里阅读。」为浅色字——D4 修复后的复核画面 |
| 对话 | 820 | 亮 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/820-conversation-light.png` | 1640×2360 | `[seed] reading` 长回答、五行 GFM 表格；末行句子 `Final row: … must be fully readable at the bottom of the pane.` 可见 |
| 对话 | 820 | 暗 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/820-conversation-dark.png` | 1640×2360 | 同一条长回答与五行表格，暗色主题，末行句子可见 |
| 列表 | 390 | 亮 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/390-list-light.png` | 1170×2532 | 手机栈列表；设备 → 项目 → 对话行与待输入 / 失败 / 已完成状态 |
| 列表 | 390 | 暗 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/390-list-dark.png` | 1170×2532 | 同上，暗色主题 |
| 对话 | 390 | 亮 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/390-conversation-light.png` | 1170×2532 | `[seed] reading` 长回答；表格首行在首屏底部（390 是滚动阅读，表格完整画面见 820 两图） |
| 对话 | 390 | 暗 | `3156ad74` | `rsi/state/shots/rn-dark-split-pane/390-conversation-dark.png` | 1170×2532 | 同上，暗色主题 |

**宽度说明：** 1100×760 是 Web 控制台的宽度，RN 客户端没有该宽度的画面；
分栏边界在 768（`mobile-rn/src/layout/split.ts`），所以本轮用 820 覆盖分栏两侧、
390 覆盖手机栈。复拍未拍 820 的审批与用量、390 的审批与用量，原因与同日早先一轮
相同（时间优先给 D4 的空阅读栏与阅读态表格）；这些缺口已由下一节的补齐轮覆盖。

### 补齐画面（2026-11-28，`c853ac1f`）

| 面 | 设备 | 外观 | 提交 | 文件（本地，不入库） | 像素 宽×高 | 当前判定 |
|---|---|---|---|---|---|---|
| 列表 | 390 | 暗 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/390-list-dark.png` | 1170×2532 | 设备 → 项目 → 对话行；`[seed] Approve the migration` 有待批橙色三角与红 `1` pill，已完成行是灰点；暗色底、浅色字，无亮色缝隙。大标题压住状态栏时钟——缺陷 D5 |
| 审批 | 390 | 暗 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/390-approvals-dark.png` | 1170×2532 | 待批卡：`需要权限` / `Bash` / `git status --short`；`批准` 是唯一实心蓝按钮，`拒绝` 描边；卡片与对话都是暗色，无文字裁切 |
| 用量 | 390 | 暗 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/390-usage-dark.png` | 1170×2532 | 用量 sheet：本周 / 30 天 / 90 天，30 天选中；claude-code 身份色圆点与占比条、`$0.0029`；费用 / TOKEN / 缓存命中率（`—`，夹具无缓存数）/ 对话四格；provider 降级说明完整 |
| 审批 | 820 | 亮 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/820-approvals-light.png` | 1640×2360 | 分栏；左列选中待批行，右侧阅读栏是同一张待批卡（批准实心 / 拒绝描边）；亮色 |
| 审批 | 820 | 暗 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/820-approvals-dark.png` | 1640×2360 | 暗色；`批准` 二字在实心蓝按钮上可见，`拒绝` 为描边红字；左右两栏、卡片与 composer 都是暗色，D4 的修复保持 |
| 用量 | 820 | 亮 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/820-usage-light.png` | 1640×2360 | 用量 sheet 浮在分栏上，背后是 `[seed] reading` 的读取态（标题与用户气泡可见）；亮色玻璃底 |
| 用量 | 820 | 暗 | `c853ac1f` | `rsi/state/shots/rn-evidence-cells/820-usage-dark.png` | 1640×2360 | 同上，暗色；sheet、分段控件、provider 行与占比条都取暗色 token |

**用量取证（2026-11-28 补拍四张）：** 拍摄提交 b7211158（即拍摄时的分支 HEAD；每次启动模拟器前的主机读数：iPhone 17e `mem_avail_mb=5179`、`swap_free_mb=1342`，iPad Air 11-inch (M4) `mem_avail_mb=6910`、`swap_free_mb=1713`，均满足本文件 4096/512 的取图下限）。四张都是用量 sheet（iOS 27.2，Expo Go 58.0.7 + Metro 离线 8081；一次性节点绑 `127.0.0.1:0`，种子 `created 17, existing 7, skipped 1`，共 24 条；一次只启动一台模拟器；未启动或读取 `:7777`、`~/.kin`），文件在 `rsi/state/shots/rn-usage-shots/`（本地，不入库）：

| 面 | 设备 | 外观 | 提交 | 文件 | 像素 宽×高 | 判定（用量 sheet） |
|---|---|---|---|---|---|---|
| 用量 | iPhone 17e | 亮 | `b7211158` | `390-usage-light.png` | 1170×2532 | 本周 / 30 天 / 90 天分段，30 天选中；claude-code 身份圆点与整条占比条、右对齐 `$0.0025`；caption 读作 `100% · 输入 252 · 输出 42`；四格为费用 `$0.0025` / TOKEN 294 / 缓存命中率 `—` / 对话 11 |
| 用量 | iPhone 17e | 暗 | `b7211158` | `390-usage-dark.png` | 1170×2532 | 同上的分段与数字；sheet、分段、圆点、占比条与四格都取暗色 token，caption 仍读作 `100% · 输入 252 · 输出 42` |
| 用量 | iPad Air 11-inch (M4) | 亮 | `b7211158` | `820-usage-light.png` | 1640×2360 | sheet 浮在分栏上，背后是 `[seed] Morning planning`；本周 / 30 天 / 90 天，30 天选中；claude-code 圆点 + 右对齐 `$0.0025` + 占比条；caption 读作 `100% · 输入 252 · 输出 42` |
| 用量 | iPad Air 11-inch (M4) | 暗 | `b7211158` | `820-usage-dark.png` | 1640×2360 | 同上，暗色；sheet、分段、圆点、占比条、四格与背景分栏都取暗色 token，caption 仍读作 `100% · 输入 252 · 输出 42` |

答案：在拍摄提交 `b7211158` 上，390 与 820、亮与暗四张的 provider 行 caption 都读作 `100% · 输入 252 · 输出 42`，中文字样「输入」「输出」可见，不再是未翻译的用量键；#851 的 caption 修复在像素上成立。

**判定锚点：** 列表 `mobile-rn/src/screens/ConversationList.visual.test.tsx:187`
（状态点形状 + 颜色）、`:212`（待批三角与计数）、`:308`（行与分区头按明暗取 token），
`mobile-rn/src/theme/theme.test.ts:222` / `:233`（列表暗 / 亮）；审批
`mobile-rn/src/screens/Approvals.visual.test.tsx:172`（批准是唯一实心主按钮，拒绝
描边）；用量 `mobile-rn/src/screens/ProviderUsage.visual.test.tsx:130`（身份圆点、
右对齐金额、占比条）、`:254`（明暗两套取自 token）。判定是像素结论，不是这些测试
的通过记录。

### 同日早先的 390 / 820 画面（2026-11-28，`cc9c2d78`；历史）

| 面 | 设备 | 外观 | 提交 | 文件（仓库相对路径） | 像素 宽×高 | 当前判定 |
|---|---|---|---|---|---|---|
| 列表 | 390 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/390-list-light.png` | 1170×2532 | 设备 → 项目 → 对话行；`[seed] Project Beta/Alpha/Gamma` 记录名与待输入 / 失败 / 已完成状态可见 |
| 对话 | 390 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/390-conversation-light.png` | 1170×2532 | `[seed] Phone review`：用户气泡、工具行与 `[seed] reading` 长回答；表格在首屏下方，本图未含表格 |
| 审批 | 390 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/390-approvals-light.png` | 1170×2532 | 需要权限 · Bash · `git status --short` · 批准 / 拒绝；同屏有 fake agent 的 `process exited without result` 失败行 |
| 用量 | 390 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/390-usage-light.png` | 1170×2532 | 本周 / 30 天 / 90 天；`$0.0029`、Token 343、对话 11；provider 列表降级为一行说明，数字保留 |
| 对话 | 390 | 暗 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/390-conversation-dark.png` | 1170×2532 | 暗色主题；`[seed] Phone review` 与同一条 `[seed] reading` 长回答；表格在首屏下方 |
| 列表 | 820 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/820-list-light.png` | 1640×2360 | 左侧设备 → 项目 → 对话列表，右侧「在左侧选一条对话，在这里阅读。」 |
| 对话 | 820 | 亮 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/820-conversation-light.png` | 1640×2360 | `[seed] reading` 长回答与五行 GFM 表格；末行句子 `Final row: … must be fully readable at the bottom of the pane.` 可见 |
| 列表 | 820 | 暗 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/820-list-dark.png` | 1640×2360 | 左侧列表暗色；右侧空阅读栏仍是亮色（缺陷 D4 的修复前证据，见 §已知） |
| 对话 | 820 | 暗 | `cc9c2d78` | `rsi/state/shots/rn-evidence-capture/820-conversation-dark.png` | 1640×2360 | 暗色主题；同一条 `[seed] reading` 长回答与五行表格，末行句子可见 |

**未拍与原因（已更新）：** 820 的审批与用量、390 的列表 / 审批 / 用量暗色已由
2026-11-28 补齐轮（`c853ac1f`）覆盖，见上一节的补齐画面表。仍未拍的只有配对 /
连接页（帧 01）：它的视觉验收归 #825（owner 持有），本文件不认领。1100 宽度属于
Web 控制台，不在 RN 客户端此行范围。820 配对沿用模拟器里已有的设备会话（旧节点
已失效，列表先报「对话列表读不出来」），本轮用 `exp://127.0.0.1:8081/--/pair`
深链回到配对页后重新配对；这是方法，不是缺口。补齐轮的两台设备都先清 Keychain，
再用带 `pairing=1` 的一次性链接配对。

### 上一轮 390 画面（2026-11-26，基线 `6cd5f5cd` 之后；历史）

| 面 | 设备 | 文件 | 文件时间 | 当前判定 |
|---|---|---|---|---|
| 列表 | 390 | `rsi/state/shots/rn-evidence-refresh/390-list.png` | 10:55 | D3 的修复可见：标题为 `[seed] Project Beta` / `[seed] Project Alpha` / `[seed] Project Gamma`，不再是目录名；未认领的 `reading-cwd` 仍按目录名回退 |
| 对话 | 390 | `rsi/state/shots/rn-evidence-refresh/390-conversation.png` | 11:08 | D1 的修复可见：`Surface` / `Before` 表头与行边框按单元格绘制，右侧列在 390 下横向滚动；长回答与 5 行表格仍是同一条 `[seed] reading` 夹具 |

这两张只覆盖 390 的列表与对话，不是完整四面对走查：820 未重拍，审批与用量那一轮
没有新画面。它们证明 390 上 D1/D3 的渲染，不证明 820、真机表现或玻璃体感。

**历史截图表：以下均拍摄于 `14918d30`（目录 `rsi/state/shots/rn-sim-evidence/`，与 2026-11-26 的两张同名不同目录），判定仅描述当时记录；不是 `6cd5f5cd` 的视觉验收。**

| 面 | 设备 | 文件 | 当时判定 | 当时画面 |
|---|---|---|---|---|
| 列表 | 390 | `390-list.png` | 历史通过 | 设备（此设备，11 条）→ 项目（alpha / beta / gamma / reading-cwd）→ 对话行；项目标题尚取目录名，现状见已修 D3 |
| 对话 | 390 | `390-conversation.png` | 历史缺陷 D1 | `[seed] reading` 长回答里的表格以原文竖线出现 |
| 审批 | 390 | `390-approvals.png` | 历史通过 | 顶部待批卡片：需要权限 / Bash / `git status --short` / 批准 · 拒绝；下方历史失败工具行 |
| 用量 | 390 | `390-usage.png` | 历史缺陷 D2 | 本周 / 30 天 / 90 天可见，整张显示「链接无效或已被拒绝 · 重试」 |
| 列表 | 820 | `820-list.png` | 历史通过 | 左侧设备→项目→对话列表，右侧「在左侧选一条对话，在这里阅读。」 |
| 对话 | 820 | `820-conversation.png` | 历史缺陷 D1 | 左侧列表 + 右侧 `[seed] reading` 长回答与原文竖线表格 |
| 审批 | 820 | `820-approvals.png` | 历史通过 | 左侧列表 + 右侧待批卡片（批准 · 拒绝） |
| 用量 | 820 | `820-usage.png` | 历史缺陷 D2 | 左侧列表 + 右侧用量 sheet，同样「链接无效或已被拒绝」 |

原记录里的 820 会话图是长回答与 5 行表格的阅读态，不能用空白分栏或占位页代替；
2026-11-28 的 820 亮色对话已按这条夹具重拍（见上表），那一轮（2026-11-26）只对
390 的表格布局作了视觉判断，820 未拍。

## 缺陷

### 2026-11-29 主路径走查：无新增缺陷

五步都 PASS，不需要另立修复行。走查中看到的两件事按既有记录处理，不是产品缺陷：
Expo Go 的悬浮 dev 按钮会压住 composer 右下角，先把它拖到屏幕中部再发送（§运行经验）；
种子的审批卡在 fake agent 的保持超时后由「待审批」变成「失败」，这是夹具行为（见
2026-11-28 补齐轮的经验），不在主路径上。

### 已修

#### D1 对话把 GFM 表格当普通文本渲染

- 历史症状：`390-conversation.png`、`820-conversation.png` 逐字显示
  `| Surface | Before | After | Owner |` 和 `| --- | --- | --- | --- |`。
- 已合入：#750，`6b1419a2`。`mobile-rn/src/screens/ConversationView.tsx:78` 从
  `./MarkdownBody` 导入 `MessageBody`（KIN-MOBILE-002 R4a 起 block markdown 与表格
  都由它绘制），`:433` 将消息交给它；不是复制 DOM 侧 markdown 组件。
- 回归：`mobile-rn/src/screens/ConversationView.table.test.tsx:89`，
  `KIN-MOBILE-001 R4: an agent answer draws its table and the paragraphs around it`。
  那一轮该套件 3 项通过，覆盖消息表格、邻接工具/meta 行及含竖线的错误文本。
- 边界：代码与回归已核对；390 与 820 都已重拍（2026-11-28），820 亮色图显示
  同一条长回答与五行表格按单元格绘制、`Owner` 列在横向滚动区；仍是模拟器，不是
  真机。

#### D2 用量 sheet 在配对设备上整张失败

- 历史症状：两张用量图都显示「链接无效或已被拒绝 · 重试」。原走查记录是 device
  请求 providers 为 403、usage 为 200，master 两项均为 200；那一轮未重新请求这些端点。
- 已合入：#746，`5bee6ad6`。`mobile-rn/src/providers/providersModel.ts:229`
  在用量成功、provider 列表失败且不是 token 过期时，只降级 provider 区块，保留数字。
  `/api/providers` 仍是 operator-only（`internal/api/api.go:528`），没有放宽权限。
- 回归：`mobile-rn/src/providers/providersModel.test.ts:493`，
  `KIN-MOBILE-001 R6: a rejected provider list keeps the usage numbers (device token)`。
  那一轮该用例通过；断言 ready、保留用量、没有整张错误，并带 provider 局部错误。
- 边界：模型层的 403/200 降级由回归证明；390 与 820、亮与暗的用量图摄于
  `b7211158`（2026-11-28，见 §截图 的「用量取证」表），820 亮色图显示数字保留，
  只多一行「这台设备读不到 provider 列表；用量数字不受影响」；仍是模拟器，不是
  真机。

#### D3 列表项目标题只取工作目录名

- 历史症状：图里是 `alpha` / `beta` / `gamma` / `reading-cwd`，没有使用项目记录的名字。
- 已合入：#758，`2316a815`。`mobile-rn/src/api/transport.ts:49` 声明
  `/api/projects`，`mobile-rn/src/list/listModel.ts:505` 读取记录，`:298` 将各 root
  交给共享分组；有记录的项目按记录命名，多 root 归一组，未认领目录仍显示目录名。
- 回归：`mobile-rn/src/list/listModel.test.ts:716`，
  `KIN-MOBILE-001 R3: a project record names the heading and all its roots file under it`。
  该用例在 2026-11-26 通过；2026-11-28 的 390 与 820 列表图都显示记录名
  `[seed] Project …`（820 列表见 §截图 的 `820-list-light.png`）。

## 已知（不要再报）

- **D5 · 列表头部绘制在 iOS 状态栏下方（2026-11-28 发现；本轮修复）。**
  原证据：`rsi/state/shots/rn-evidence-cells/390-list-dark.png`（390 暗色）与 PR #848
  的两张 820 亮色分栏图。状态栏的时钟与电池压在「会话」大标题上；820 分栏的左列和
  冷启动骨架也从屏幕 y=0 起画。对话页没有这个缺陷——它早已读设备顶部 inset
  （`mobile-rn/src/screens/ConversationView.tsx:776` 读 provider，`:1077` 把
  `headerTopInset(insets.top)` 叠加到头部样式），所以只有列表错。
- 读法与修复：列表的 `navBar` 只有 `paddingVertical: 6`，从未读 inset。现在
  `mobile-rn/src/screens/ConversationList.tsx:328` 以
  `useContext(SafeAreaInsetsContext) ?? NO_INSETS` 读设备 insets（无 provider 回落为
  0，不抛），`:448` 把同一个 `headerTopInset(insets.top)` 叠加到 nav 的样式数组。
  inset 由列表自己读，`ListScreen` 与 `SplitListLayout` 渲染的是同一个组件，所以 390
  栈、820 左列、骨架与空/错状态共用一套算术，分栏不再加第二个 inset；没有新公式、
  颜色字面量或依赖，搜索框与行不变。
- 回归：`mobile-rn/src/screens/ConversationList.safearea.test.tsx:102`（top 59 →
  paddingTop 67）、`:110`（top 0 → 12，控制组）、`:118`（无 provider → 12，不抛）、
  `:126`（nav 先于 scroller，nav 起于 inset，且 nav 与 scroller 均为普通流、非
  absolute）、`:158`（冷启动骨架同为 67）、
  `:168`（820 分栏同为 67，分栏根 paddingTop 0）；六个用例名都含
  `KIN-MOBILE-001 R3`。首轮该套件 6/6 通过，`npx jest --ci --runInBand` 全套
  75 套件 604 项通过，`npx tsc --noEmit` 无输出；rework 轮（评审要求把「首行在
  inset 头部之下」从 padding 求和改为普通流不变量）重跑该套件 6/6、
  `npx tsc --noEmit` 无输出，全套留给合并门。
- 变异：`mobile-rn/src/screens/ConversationList.safearea.mutants.json` 五个（nav 去
  inset、helper 丢 8pt 空气、去无 provider 兜底、强制 top=0、nav 改 absolute 漂浮在
  scroller 之上）；
  `python3 scripts/mutants.py mobile-rn/src/screens/ConversationList.safearea.mutants.json`
  本轮输出 `5/5 mutants red; 0 problem(s)`。
- 取图：2026-11-28 补拍四张（拍摄提交 `41ee84da`，即拍摄时的分支 HEAD；每次启动
  模拟器前的主机读数：iPhone 17e `mem_avail_mb=4350`、`swap_free_mb=995`，iPad Air
  11-inch (M4) `mem_avail_mb=6699`、`swap_free_mb=1518`，均满足本文件 4096/512 的取图
  下限）。四张都是列表根画面（iOS 27.2，Expo Go 58.0.7 + Metro 离线 8081；一次性节点
  绑 `127.0.0.1:0`，种子 `created 24, existing 0, skipped 1`；一次只启动一台模拟器；
  未启动或读取 `:7777`、`~/.kin`），文件在 `rsi/state/shots/rn-d5-shots/`（本地，不入库）：

  | 面 | 设备 | 外观 | 提交 | 文件 | 像素 宽×高 | 判定（标题顶 / 状态栏底） |
  |---|---|---|---|---|---|---|
  | 列表（390 栈） | iPhone 17e | 暗 | `41ee84da` | `390-list-dark.png` | 1170×2532 | 标题顶 196px / 65.3pt；时钟与电池底 98px / 32.7pt；相距 98px / 32.7pt，无重叠 |
  | 列表（390 栈） | iPhone 17e | 亮 | `41ee84da` | `390-list-light.png` | 1170×2532 | 标题顶 196px / 65.3pt；时钟与电池底 98px / 32.7pt；相距 98px / 32.7pt，无重叠 |
  | 列表（820 分栏左列） | iPad Air 11-inch (M4) | 暗 | `41ee84da` | `820-list-dark.png` | 1640×2360 | 左列标题顶 101px / 50.5pt；状态栏文字底 47px / 23.5pt；相距 54px / 27pt，nav 内容起于 inset 之下 |
  | 列表（820 分栏左列） | iPad Air 11-inch (M4) | 亮 | `41ee84da` | `820-list-light.png` | 1640×2360 | 左列标题顶 101px / 50.5pt；状态栏文字底 47px / 23.5pt；相距 54px / 27pt，nav 内容起于 inset 之下 |

  答案：在拍摄提交 `41ee84da` 上，390 与 820、亮与暗四张里，列表大标题都从状态栏下方
  开始，状态栏的时钟/电池与标题不重叠；暗色列表行带待批橙色三角与红 `1` pill。D5 的
  修复在像素上成立。
- **D4 · 820 空阅读栏在暗色下仍是亮色（2026-11-28 发现；同日复拍复核为已修复）。**
  原证据：`rsi/state/shots/rn-evidence-capture/820-list-dark.png`（iPad Air 11-inch
  (M4)，暗色，修复前）。左侧列表已暗，右侧「在左侧选一条对话，在这里阅读。」的空栏
  保持亮色背景与深色文字；亮 → 暗切换后复现，排除单次重绘。选中一条对话后右侧阅读栏
  在暗色下正常（`820-conversation-dark.png`），因为 `ConversationView` 自己画了容器
  （`mobile-rn/src/screens/ConversationView.tsx:1358` 的 `container`，在 `:1071` 使用）。
- 读法与修复：`SplitListLayout` 的根节点原本只有 `flex: 1`，空栏没有任何一层画背景，
  于是露出导航屏的白色。现在根节点用调色板画主题页背景
  （`mobile-rn/src/layout/SplitListLayout.tsx:113` 的 `backgroundColor: colors.bg`），
  亮暗两套外观都由 `useTheme()` 决定，没有颜色字面量。
- 回归：`mobile-rn/src/layout/SplitListLayout.dark.test.tsx:67`
  （暗色空栏；同时钉住空栏与对话容器不自画背景）、`:88`（亮色跟随）、
  `:96`（选中对话仍暗 + 767 手机栈几何不变），
  三个用例名都含 `KIN-MOBILE-001 R3`；对应的四个变体在
  `mobile-rn/src/layout/splitPane.mutants.json`（暗色空栏两个，亮色与选中对话各一个）。
  本轮结果：`npx --no-install jest src/layout/SplitListLayout.dark.test.tsx` 3 项通过；
  `python3 scripts/mutants.py mobile-rn/src/layout/splitPane.mutants.json`
  `4/4 mutants red; 0 problem(s)`。
- 复拍与观察结果：`rsi/state/shots/rn-dark-split-pane/820-list-dark.png`（iPad Air
  11-inch (M4)，暗色，1640×2360，提交 `3156ad74`）里左右两栏同为暗色，空阅读栏
  的句子为浅色；同目录 `820-list-light.png` 是亮色对照，两栏同为亮色；
  `820-conversation-{light,dark}.png` 是选中 `[seed] reading` 后的阅读态。之前那台
  主机 `mem_avail_mb=5088–5554`、`swap_free_mb=885` 未启动模拟器；本轮读数
  `4907–6157` / `1198–1439` 仍低于本行 brief 的 6144 / 2048，改为按 review 要求
  复拍并逐张复看，未出现内存压力崩溃。D4 由此关闭。
- **键盘避让代码已落地，真机未验。** #733，`445dffab`；
  `mobile-rn/src/screens/ConversationView.tsx:772` 用 `KeyboardAvoidingView` 包住正文与
  composer。`mobile-rn/src/screens/Conversation.safearea.test.tsx:98` 的
  `KIN-MOBILE-001 R4: the composer sits above the keyboard` 复核时通过，所在套件 3 项通过。
  这证明组件配置，不证明真机键盘动画、遮挡或玻璃 blur 体感；这些仍需人验，不记作 done。
- 推送注册尚未接入；`mobile-rn/package.json` 没有 `expo-notifications`，
  `mobile-rn/src/push/route.ts` 是点开通知后的路由逻辑，不是注册与投递的真机证据。
  （2026-12-03 复核：已被 main 推翻，见下节 R-rn-evidence-truth。）
- **玻璃层已接入 2026-11-26 基线之后。** `mobile-rn/package.json:15` 有 `"expo-blur": "58.0.6"`；
  `mobile-rn/src/native/GlassSurface.tsx:26` 从 `expo-blur` 引入 `BlurView`，`:77-90` 渲染该面
  （`glass.test.ts:16` 钉住普通手机走 blur，不是平白卡片）。两处调用点都用它：
  用量 **sheet** 在 `mobile-rn/src/screens/ProviderUsageSheet.tsx:176`（#768，`f80acc50`），
  对话头部在 `mobile-rn/src/screens/ConversationView.tsx:963`（#785，`8dda1e69`）；对应
  `ProviderUsageSheet.glass.test.tsx:159`、`Conversation.glass.test.tsx:162`。
  这证明代码与测试，不证明真机玻璃 blur 的手感——真机体感仍未验，不记作 done。
- `2026-11-27 · 复核：玻璃层已落地（#768 用量 sheet、#785 对话头部）；真机体感仍未验。`
- 扫码未实现；`mobile-rn/app/pair.tsx` 当前配对表单只有链接输入与提交，当时没有扫码验收。（2026-12-03 复核：已被 main 推翻，见下节 R-rn-evidence-truth。）
- 手机上还没有「新建对话」入口；`docs/product/stories/KIN-MOBILE-001.md` §2
  的空态行与 §「变更记录」将该入口留给另立的 start 故事，不把列表图当入口交付。
  （2026-12-03 复核：已被 main 推翻，见下节 R-rn-evidence-truth。）

### 2026-12-03 · R-rn-evidence-truth：三条已被 main 推翻的陈述

**结论：上面 2026-11-26 的三句「已知」——推送注册尚未接入、扫码未实现、手机没有
「新建对话」入口——在 `origin/main` `dbeb5952` 上都不再成立。本节只追加复核，不删改
旧行：旧句按当时的事实保留，作为历史；当前状态以本节为准。三条都只证明代码路径与
客户端测试已接入，不把「已接入」写成「真机已投递 / 已扫码」。**

- **推送注册：旧句「推送注册尚未接入」→ 已接入。**
  - 现状：`mobile-rn/package.json:22` 钉住 `"expo-notifications": "58.1.9"`；
    `mobile-rn/src/api/transport.ts:188` 定义
    `pushDevicesPath = "/api/push/devices"`；`mobile-rn/src/push/register.ts:641`
    用该路径 `POST` 注册；`mobile-rn/src/push/askGate.tsx:131` 在列表页的询问门里
    调用 `registration.register({ session })`，门由 `mobile-rn/app/list.tsx:21` 引入。
    客户端测试是 `mobile-rn/src/push/register.test.ts`、`wire.test.ts`、`ask.test.tsx`。
  - 落地：#933 `a13bb8e1`（配对后注册设备）、#937 `641d6bf9`（点通知落到对话与指定
    卡片）；#981 `4971e398` 把 KIN-NOTIFY-001 的手机面从 Capacitor shell 改为 RN
    客户端，本节的推送现状以 RN 客户端为准。
  - 仍未证明：真实 APNs 投递仍没有凭据，也没有一台物理 iPhone 上的送达记录；这里
    只到「注册路径已由客户端接线、有测试钉住」，不是「通知已送到」。
- **扫码配对：旧句「扫码未实现」→ 已实现。**
  - 现状：`mobile-rn/app/pair.tsx:618` 的次要按钮 `router.push("/scan")`；路由
    `mobile-rn/app/scan.tsx:8` 引入并在 `:102` 渲染
    `mobile-rn/src/screens/ScanSheet.tsx`（该 sheet `:3` 从 `expo-camera` 引入
    `CameraView`，`:115` 渲染相机）；`mobile-rn/package.json:16` 钉住
    `"expo-camera": "58.0.14"`；测试是
    `mobile-rn/src/screens/ScanSheet.test.tsx`、`mobile-rn/src/auth/pairingScan.test.ts`，
    `mobile-rn/app/scan.test.tsx` 钉住 `pair.tsx:618` 到 `/scan` 的路由。
  - 落地：#935 `642473e5`（配对页接入节点打印的二维码；上方粘贴框仍是回退）。
  - 仍未证明：还没有一次真实摄像头读数（真机对真实屏幕或纸张扫码）的记录；测试钉的
    是权限、路由、解析与失败态，不是镜头。
- **新建对话入口：旧句「手机上还没有『新建对话』入口」→ 已有。**
  - 现状：`mobile-rn/src/screens/ConversationList.tsx:639` 是列表头新建按钮的
    `styles.startEntry`（按钮从 `:629` 起，`:642` 的 `testID="list-start"`），入口
    指向 `mobile-rn/src/screens/StartScreen.tsx`；故事 `KIN-START-002` 在
    `docs/product/stories/registry.json:861` 为 `covered`；测试是
    `mobile-rn/src/screens/Start.entry.test.tsx`、`Start.send.test.tsx`。
  - 落地：#944 `5f8b9935`。
  - 已证明（2026-12-03，`rsi/rn-start-keyboard-avoidance` 分支）：草稿面的软键盘有读数了。
    `mobile-rn/src/screens/StartScreen.tsx:308` 的根是 `KeyboardAvoidingView`
    （`:309` iOS 为 `padding`、`else` 为 `height`；`:310` `keyboardVerticalOffset={0}`；
    Android 分支只有代码路径，模拟器上未验证），
    输入区（`:365`）与底行（`:390` 运行设置、`:408` 发送）同在这一个框里。
    `mobile-rn/src/screens/Start.keyboard.test.tsx` 的两条
    `KIN-START-002 §3: the prompt and send ride inside one keyboard-avoiding box`、
    `KIN-START-002 §3: a wide keyboard fits, so the box wraps the footer too`
    钉住同框与参数；`mobile-rn/src/screens/Start.keyboard.mutants.json` 的三条 mutant
    （换成普通 `View`、底行移出框、offset 改 12）都被这两条测试判红。
    模拟器读数（2026-12-03；列表 → 新建 → 点输入区 → 打字，键盘未收起）：
    390×844（iPhone 17e）：`rsi/state/shots/rn-start-keyboard-avoidance/before/390-keyboard.png`
    里键盘压住运行设置与发送；`after/390-keyboard.png` 在修复提交 `c4c93ad6` 之后、
    本分支 HEAD 上重拍，运行设置与发送在键盘上方。
    820×1180（iPad Air 11-inch (M4) 竖屏）：`before/820-keyboard.png` 里底行被键盘压住，
    `after/820-keyboard.png` 里底行在键盘上方。
    1180×820（同机横屏，只按宽度档检查；`mobile-rn/app.json:7` 锁竖屏，不是发布配置下的
    手机姿态）：`before/1180-keyboard.png` 里底行同样被键盘压住，
    `after/1180-keyboard.png` 里底行在键盘上方。
    旧句「草稿面的软键盘没有读数」到此作废。仍未证明：真机与第三方输入法下的键盘高度未验。

## 运行经验（给下一个人）

- **先量内存再决定是否启动模拟器。** 2026-11-26 那一轮空闲约 69 MiB，swap 已用 7200.50M，
  完整四面对走查跳过，只保存了 390 的两张当前画面；820 未重拍，保留历史日期、
  提交和判定，测试通过不改写旧图。
- 按 `README.md` 一次只走一个设备：先 iPhone 17e 390×844，关闭后再走
  iPad Air 11-inch (M4) 820×1180；不要同时启动两个模拟器。
- 沿用历史走查的隔离方式：临时 `KIN_STATE_DIR`、绑定 `127.0.0.1:0` 选择端口，
  `scripts/journeys_fake_agent` 放 `PATH` 首位并设 `KIN_CLAUDE_BIN`，再运行
  `scripts/journeys_seed.py`。不使用正在工作的节点；配对链接必须带 `&pairing=1`。
- **Expo Go 的悬浮 dev 按钮会盖住「用量」入口**，这是历史走查在两个宽度上的经验。
  先把按钮拖到屏幕中部，再点 `conversation:usage`；不是产品控件的遮挡结论。
- 配对框用 **一次 `inputText` + `pressKey: Enter`**，避免分段输入或点击坐标提交。
  单行框会横向滚动，尾部可见不表示整串缺失；用 `maestro hierarchy` 的 `value` 核对。
  Enter 的代码入口是 `mobile-rn/app/pair.tsx` 的 `onSubmitEditing`。
- 「用量」的可访问名是「打开用量详情」，文本选择器匹配完整串，或用
  testID `conversation:usage`。
- 2026-11-28 的新经验：配对框上方的提示文字与输入框共享可访问名
  「粘贴节点打印的链接」，按文本点会点到提示而不是输入框；用只属于输入框的占位符
  「粘贴配对链接」定位。已有设备会话指向已删的一次性节点时，列表只显示
  「对话列表读不出来 · 重试」，不会自动回配对页；用
  `xcrun simctl openurl booted "exp://127.0.0.1:8081/--/pair"` 深链过去。
  820 空阅读栏的暗色缺陷见 §已知 D4（复拍后已关闭），不是截图错误。
- 2026-11-28 复拍的新经验：**别用兄弟 worktree 的 `node_modules` 软链跑 Metro。**
  软链下 Expo 的动态 `import("expo-secure-store")` 生成的分包 URL 会变成
  `http://127.0.0.1:8081/../../<别的-worktree>/...`，Expo Go 取不到，配对在写
  Keychain 时抛错、界面停在「链接无效或已被拒绝」。在 `mobile-rn/` 里做一次真目录
  `npm install --no-package-lock --no-audit --no-fund` 后同一操作成功。另一个坑：
  配对输入框会保留上一次文本，重试前先 `simctl terminate` 再打开，或
  `xcrun simctl keychain <udid> reset` 清掉旧会话；本轮的干净配对是重置 Keychain
  后一次输入设备令牌链接完成的。
- 2026-11-29 主路径走查的新经验：**fake agent 的默认分支立即回复**，要拍「运行中」就在句子
  里带 `[seed] slow`（`scripts/journeys_fake_agent/claude:210`），并让 Maestro 先断言
  `.*运行中.*`、紧接着 `xcrun simctl io booted screenshot`；`maestro hierarchy` 比截图慢，
  运行态以截图 + Maestro 断言为准，层级留给回合结束后的结构证据。
- Expo Go 的悬浮 dev 按钮会盖住 composer 的发送区；先 `swipe` 从 `91%,87%` 拖到屏幕中部，
  再点输入框与 `发送`。
- 后台 → 前台用 `pressKey: Home` + `xcrun simctl launch <udid> host.exp.Exponent`：
  `launchctl list` 里的 PID 不变就是挂起/恢复，不是冷启动。`simctl terminate` 才是冷启动，
  不要混用来证明第 5 步。
- 列表位置要可测：先展开折叠的项目让列表超过一屏，记录 `Vertical scroll bar` 百分比与目标
  行的 bounds，再打开、返回对比；只证明「行还在」不足以证明列表没有回到顶部。
- 配对链接必须带 `pairing=1`；少了它，一次性 secret 会被当成设备令牌
  （`mobile-rn/src/auth/pairingLink.ts:82`），屏幕报「链接已过期」。
- 2026-12-03 的配对测量：冷启动第一次 bundle 时，单次 `tapOn id: pair-segment-node` 会
  `COMPLETED` 但被吞掉，屏幕仍停在 Hub 表单（07:52 的诊断 `maestro-step-011` 就是这一帧）。
  四份 flow（含 #979 的 keyboard）现在等 `id: pair-node-link`（30s，optional），缺席时用
  `when: notVisible` 守卫再点一次段，然后按 testID 点输入框并沿用 `waitForAnimationToEnd` +
  `eraseText: 200`。
- 同一轮测量：`--scheme both` 的双外观合并跑会撞上 `scripts/rn-capture.sh:197` 的 600s
  daemon 生命期——第二次外观在列表加载后开始报节点不可达。要一次跑完双外观，需要 owner
  放宽或按外观分段；本轮按 `--scheme light` / `--scheme dark` 各跑一次，各自 exit 0。

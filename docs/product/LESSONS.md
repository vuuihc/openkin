# 教训台账（LESSONS）

规则不是开会想出来的，是从"又被修了一次"的地方长出来的。做法抄自 Magpie 的
`LESSONS.md`（本地参考副本 `~/Workspace/works/magpie/LESSONS.md`）：每条先记事实和证据，
同一模式累计到第三次才升级成通用规则。

## 什么时候写

- 每次交付自审、review、dogfood、用户反馈里发现的缺陷。
- 只写"本来可以拦住但没拦住"的，不写一次性的手滑。

## 格式

```
## YYYY-MM-DD · <一句话规则>
seen: <第几次出现>

发生了什么：
为什么没拦住：
规则：
证据：<commit>
```

## 怎么升级

- `seen` 到 3 → 写进 `TASTE.md` 的编号规则或 `AGENTS.md` 的硬规定，并补一个能复现的测试。
- 没满三次的 → 写进相关故事的 `Do not`，不升级。

---

## 2026-10-30 · 点击在 jsdom 里到不了按钮
seen: 1

发生了什么：`SwipeReveal` 在 `pointerdown` 就 capture 指针，tap 的 `click` 被重定向到包装层，
行打不开，pin / archive / delete 全都不响。DOM 结构对，组件测试全绿。

为什么没拦住：jsdom 不重定向点击，只有真浏览器会。测试测的是"元素在"，不是"点得到"。

规则：任何"手指点一下"的行为，除了组件测试，必须在真浏览器里点一次；故事的验收表里写一条
`/browse` 检查，写清点什么、看到什么。

证据：`f3c43ba9`

## 2026-10-30 · 快捷键属于最靠近它的那个面
seen: 6

发生了什么：① `ChatStream` 把 ⌘F 绑在 window 上，抢在 Monaco 前面（`c0f1fa57`）；
② 文件面板盖住对话后，对话仍然占着 ⌘F，焦点跑进看不见的输入框（`239a2dab`）；
③ 菜单、第二层、文件面板盖住对话时，对话仍响应 j/k/a/d（`d9026cd5`）；
④ 页面同时挂着多条缓存的对话，⌘F 按"文档里第一个 pane"判断归属，被隐藏的那条抢走键
（`d9026cd5`）。

2026-11-30 再次出现：权限 sheet layer portal 后，Tab 回到宿主 sheet，Escape 的 DOM containment 判定够不到该层；`5d6c8358` 把 owning sheet 计入键盘可达范围。

2026-12-02 再次出现：KIN-START-003 的运行设置第二层打开后，×、拖拽与 Android back 仍先关宿主 sheet，而不是先消费最上层；`19bf618f` 让第一层关闭动作先由第二层消费，第二次才关 sheet，并把被消费的拖拽弹回原位。

为什么没拦住：两处都只测了"能打开"，没测"盖住时不该打开"；④还把"存在"当成了"当前"。

规则：覆盖层出现时，被盖住的面的快捷键、焦点、滚动全部让位；快捷键归属看光标在哪一层，
不看文档里谁先出现；测试同时断言该开的开、该关的关，而不是只测前者。

证据：`c0f1fa57`、`239a2dab`、`d9026cd5`

## 2026-10-30 · 给用户看的错误只能是提供方自己的话
seen: 1

发生了什么：提供方网关挂了，任务里存下 300 字节 Cloudflare HTML 错误页。这段文本写进对话、
推到手机、分享给别人的页面，却什么也没说明。

为什么没拦住：只看状态码和 hint，没有断言错误文本本身的内容。

规则：写进对话、推送、分享的文本必须是提供方可读的消息；HTML 页面一律丢弃，只取 `<title>`
兜底；测试用真实 HTML 错误页做输入。

证据：`fff2c11d`

## 2026-10-31 · 一次性焦点标记要在落点消费
seen: 3

发生了什么：从会话返回列表时，为了把焦点放回原来那一行，页面在每次列表更新时重放标记。
标记被聚焦后没有清掉，之后任何一次打字或实时更新都会把光标从搜索框抢回那一行
（KIN-CONTINUE-001 五轮复审）。
2026-11-20 再次出现：快速打开在两处重置高亮——答案到达时一次，被动 effect 里按答案对象又重置一次；后一次晚一帧生效，在这期间按下的方向键把高亮移回第一行，Enter 打开的不是高亮文件（`9567f6ba`）。修复删掉迟到的 effect；第一条回归测试因 `findByText`/`fireEvent` 被 act 包裹、迟到 effect 总在按键前 flush 而无法变红，最终用 MutationObserver 在“已绘制、effect 未 flush”的窗口注入方向键才复现。

2026-11-30 再次出现：通知 `?focus=` 先把读屏焦点送到审批卡，随后 transcript 到达触发 ConversationView 的标题入场移动，把焦点从通知点名的卡抢走；`3c30ffda` 让 reveal 等线程/title settled 后再消费。

为什么没拦住：测试只证明"返回后焦点在那一行"，没测"落点之后不再抢"。

规则：一次性的焦点/滚动标记，聚焦成功当场消费；测试必须包含"落点之后再触发一次更新，焦点不动"。

证据：`d9026cd5`

## 2026-10-31 · 弹出层的焦点要等它真的挂载
seen: 1

发生了什么：运行设置、权限菜单、小选择器三处都在打开那一帧的 effect 里找选项并聚焦，
但浮层是测量之后才 portal 出来的，effect 跑时 DOM 里还没有选项，焦点留在触发按钮上
（KIN-CONTINUE-001 四、五轮复审）。

为什么没拦住：三处各写了一遍同样的 effect，测试都在"打开后"断言，没覆盖挂载时序。

规则：portal 浮层的焦点 effect 以"测量到的 anchor 存在"为 key，不以 `open` 为 key；
三处各有回归测试。

证据：`d9026cd5`（`SheetSelect.dom.test.tsx`、`PermissionModePicker.dom.test.tsx`、
`RunConfigSheet.dom.test.tsx`）

## 2026-10-31 · 测试只证明元素在，不证明行为发生
seen: 5

发生了什么：① 手机小选择器的测试只断言 `ion-action-sheet` 宿主存在，而 Ionic 关着也挂宿主，
点击完全没反应测试也是绿的（`d9026cd5`）；② 返回行、覆盖层快捷键也出现同类浅断言，
复审逐个打回（`d9026cd5`）。
2026-11-11 再次出现：AGENTS 页复审发现重连测试是空断言，同轮还修掉 `history.back` 串测与“首次额度等待无测试”；那一轮最终以 93 例、38/38 mutant 红收尾，但空断言在复审前一直是绿的（`9f14406c`）。
2026-11-28 再次出现：#854 复盘当天 7 条返工，4 条是同源——对生产脚本文本的断言在删除文本时会红，但把生产路径做成 no-op 时仍绿；#850 的 intent 持久化断言与 #849 的第一行 safe-area 用例都命中这个洞。修法把“删除或做成 no-op 都必须红”写进 worker/cloud/reviewer 契约（`2aee7464`）。
2026-11-29 再次出现：#880 初版只直接调用 `land_success_tail` 测退休钩子，删掉 `merge.sh --one` 生产分支里的调用仍绿；补走生产 verifier 的用例并让删除该调用的 mutant 变红后才收敛（`e9964513`）。

为什么没拦住：把"渲染出来了"当成了"发生了"。

规则：交互测试断言状态变化（`aria-expanded`、焦点位置、选项出现），不断言宿主或容器存在；
送审前先用 mutant 证明测试会红。

证据：`d9026cd5`

## 2026-11-04 · 验收探针只能把本次受邀回合自己的输出算作证据
seen: 1

发生了什么：W4 的 step 4 用探针 prompt 的回显就能满足 live text 断言，按片段做的过滤又被拆开的回显
绕过，第四轮复审才发现（`f2fe9bfd`）。W4b 的 step 5 连续四轮各被找出一个新的伪通过口：审批列表读不
出来也记 skip，没有 tool 证据的回合也记 skip，上一回合的 tool_use 也能顶替，空基线让整份日志都像本回合
（`f4eb8774`、`891a7beb`、`0d01b702`、`f21c297c`）。五次复审、mutant 从 15 加到 28 才收敛。

为什么没拦住：判 pass/skip 时只看"有没有出现某个信号"，没有先问"这个信号是不是这次邀请产生的"；
基线不可读、为空、身份重复时又选了 skip 而不是失败。

规则：验收探针判一步通过前，先把探针自己的输入（prompt 回显）、历史回合和上一次基线从证据里剔除；
只接受基线之后、属于本次受邀回合的输出；基线不可读、为空或身份重复时失败，不跳过；每个伪通过口
配一个负向用例和一个 mutant。

证据：`f2fe9bfd`、`f4eb8774`、`891a7beb`、`0d01b702`、`f21c297c`（2026-11-02）

## 2026-11-04 · 改到 iOS 壳层就在合并前编译一次 Release
seen: 1

发生了什么：`cf556915` 新增的 `KinPushState` / `KinNativePushPlugin`（397 行 Swift）把
`Result<String, String>` 当 `Result.Failure` 用；Swift 要求 Failure 满足 `Error`，这个 target 根本
编译不过。第二天 `92027ed7` 才包出 `KinPushError`，并注明用 Release archive 加导出 IPA 验证；
main 上的 iOS 壳层有半天多不能编译。

为什么没拦住：同一次提交的 Go 测试、Vitest、`tsc` 都不编译 Swift；`scripts/check.sh` 和 CI 也没有
iOS 构建这一步，绿色 gate 只证明了别的平台。

规则：改动 `mobile/ios/`（或任何原生壳层）时，合并前至少跑一次该平台的 Release 编译/归档；JS、Go
与单元测试不能替代平台构建；提交正文写出实际跑过的构建命令与产物。

证据：`92027ed7`（2026-11-04，修复 `cf556915`，2026-11-03）

## 2026-11-04 · 新模块要在同一个提交里进 gate 的模块清单
seen: 4

发生了什么：W4 新增 `probe/kin-probe-w4` 后，`scripts/check.sh` 的 probe job 仍只跑
`probe/kin-probe`；`4893e668` 把变更检测放宽到任意 `probe/*`，但执行清单还是写死的两个模块。
W4b 新增 `probe/kin-probe-w4b` 后同样漏掉，`213a5683` 才补上第三个。W4b 报告自己也写着
check.sh 的 probe 阶段只覆盖两个旧模块，新模块的 gofmt/vet/race 是手工跑的。
2026-11-17 再次出现：`job_shell_test` 只跑 install-hub、format-changed 与合并生成物解析三条，node-stamp 判据、review 分层、sendback fixlist、开放 PR 背压与越界测试分类器都没有 gate——回归悄悄落上 main，下一次 fill pulse 卡住或拒掉有效 claim（`33e478e7`）。
2026-11-18 再次出现：`scripts/journeys_walk_test.py` 能证明 J3 中途契约，却没有任何 check.sh job 点名，于是一条把 prompt 等待退回标题等待的 spec 让所有 gate 保持绿色（`2838fc82`）；ux walker 的用例同样未接线，#251 的修复没有任何东西防止它回退（`42ce293f`）。
2026-11-23 再次出现：#651 新增 `rsi/runtime/ux/*.test.mjs` 后，lane 的 mutant seam 把它算作 loop code，但 manifest 没有条目，第二个提交才补上（`dc48f45d`）；#635 给 check.sh 接线 `test-merge-slot-priority.sh` 时同样需要一条 manifest 条目，否则接线行被删也仍可由 test-wiring.sh 独自变红（`c194d846`）。

为什么没拦住：nested Go module 不在根 `go test ./...` 里；改 `changed_probe_files` 只决定"要不要跑"，
不决定"跑哪些"。gate 绿了，但新模块一次都没跑。检查与测试的接线同样是手写清单，新套件加进来时既不报错也不变红。

规则：新增 nested module、独立 probe 目录或新 workspace 包时，在同一个提交里把它加进
`scripts/check.sh` 的执行清单（不是只改变更检测的 glob），并让 gate 的输出能看出它跑过。

证据：`4893e668`、`213a5683`（2026-11-02）

## 2026-11-05 · 新增凭证表要在同一个提交里进导出排除清单
seen: 2

发生了什么：导出按“排除清单”工作，清单外的表整表写成 JSONL。`auth_sessions`、`user_identities`、
`bootstrap_tokens`（2026-10-22，`f4366b82`）、`invite_tokens`（2026-10-26，`bd7f010c`）、
`login_tokens`（2026-11-03，`a9a2fabe`）陆续落库，却都没进 `excludedExportTables`；备份因此带着
可重放的会话 hash、密码 hash 和未花掉的一次性 token。2026-11-04 新增 `login_codes`（`5a00281d`）
时又漏了一次，14 分钟后才由 `f446fcae` 把六张表一起补上并加红测。旧测试只断言当时已知的
`device_credentials` 和 `push_devices`，新长出来的凭证表从未进入断言，清单漏项时一直是绿的。
2026-11-05 再次出现：restore 只清快照表，目标库自己的 login/device/pairing 凭证未被清掉；旧测试只断言源库的 `auth_sessions` 没被带过来（`726eb318`）。

为什么没拦住：导出是“默认导出、按表排除”，排除清单是一条需要人记得更新的旁路；测试又只覆盖
一个已知凭证表，新表加入时既不报错也不变红。凭证表是随账号、邀请、登录链接逐步长出来的，每次
改动都像局部功能，没人回头看导出。这和第 9 条 gate 模块清单是同一个形状：新增的东西不登记，
旁路仍然全绿。

规则：任何新表只要存 token、hash、secret 或一次性凭证，在同一个提交里加入
`excludedExportTables`，并让导出测试遍历所有这类表（或按表清单断言），不只断言某一个例子；
评审导出改动时先问“这张表被备份带走后能不能直接认证或兑换”。

证据：`f446fcae`（2026-11-04，修复 `f4366b82`、`bd7f010c`、`a9a2fabe`、`5a00281d` 引入的泄漏）

## 2026-11-05 · 绑定密钥只存服务端，不让它经过浏览器或提供方往返
seen: 1

发生了什么：G9 的设备绑定把 `device_key` 拼在提供方授权 URL 上，指望提供方在回调里原样带回；回调 URL 于是带着“证明这台设备发起流程”的值穿过系统浏览器。任何看到回跳地址的人都能在 app 兑换前拿它去兑换，绑定形同虚设。`726eb318` 把 key 记进服务端 pending 流程，成功回调只带一次性 code，错误回调才带 key 用于归属。

为什么没拦住：代码注释把“提供方会回显”当成了“流程由这台设备发起”，测试覆盖了完整往返、设备绑定和重放拒绝，却没有断言“回调 URL 里没有绑定值”；功能测试证明绑定能用，没证明绑定值不可见。

规则：绑定值在发起时写进服务端 pending 状态，只出现在 start URL；成功回调只带一次性 code；测试要断言回调 URL 不含绑定值，并用一个带别人 key 的回调证明兑换失败。

证据：`726eb318`（2026-11-05，修复 `5a00281d`，2026-11-04）

## 2026-11-05 · 改原生壳层配置后，在模拟器里冷启动走一次真实路径
seen: 1

发生了什么：G8 把运行时 Hub URL 写进 `capacitor.config.ts`，却把 `allowNavigation: ["*"]` 放在顶层；Capacitor 只读 `server.allowNavigation`，顶层这个键被静默忽略，运行时 Hub 根本加载不出来。`834cef3f` 把导航策略收进 `KinHubConfigPlugin.shouldOverrideLoad`，只允许已保存的 Hub 源、构建期源和内置 console，并补上 http 确认与 `NSAllowsLocalNetworking`。

为什么没拦住：顶层 `allowNavigation` 是合法 TypeScript，`tsc`、构建和单测都不会报错；测试测的是 `setHubUrl` 被调用，不是 webview 真的导航到了那个源。把“配置写下了”当成“框架读到了”。

规则：改 `mobile/capacitor.config.ts`、原生插件或任何壳层配置后，必须在模拟器里冷启动，输入或深链一个运行时 Hub URL，确认 webview 真的导航过去、返回键和外部链接也按预期走；编译和 `tsc` 通过不算验证。

证据：`834cef3f`（2026-11-05，修复 `5a00281d`，2026-11-04）

## 2026-11-05 · 异步回调按发起流程归属，不属于本流程的回调不能结束它
seen: 7

发生了什么：手机登录用一个全局 pending 流程轮询 `kin://auth-callback`。旧逻辑把任何回调都当成“某个流程结束了”，于是第二个并发登录的错误回调清掉了仍在等自己浏览器的那个流程，界面只剩一个不会再回来的等待。`a2a61343` 改成按 `device_key` 归属：别人的错误回调消费掉但本流程继续轮询，无归属的成功只由唯一 pending 流程认领。
2026-11-11 再次出现：AGENTS 页二至四轮复审连续补代际——迟到的接入回答不提交、所有读共用代际、接入读也取代际、smoke 刷新失败与陈旧回答都要换代际，陈旧回答不得判“本机不再报告”；PROJECT 封面的加载与重连也用请求代际挡住迟到读（`9f14406c`、`53667935`）。
2026-11-14 再次出现：手机单面化复审又连补三轮迟到回答的归属——fork、artifact、删除与 recipe 的回答先按发起时的视图/任务绑定，再把 history key 与 visit 计数写进 screen identity；recipe 与导入会话在落地时重新确认当前屏幕；设置页的慢保存也会落到读者已经改过的字段上（`13db5b1a`、`596c0bcc`、`0dfef1c9`）。
2026-11-15 再次出现：routines 页的 load、older-page 与 read-history 每个请求都要自带代际，否则 A→B→A 切换机器、查询刷新或第二次翻页的迟到回答会覆盖新状态、把旧游标接到新搜索上（`88de1938`）。
2026-11-18 再次出现（同一不变量的进程版）：评审结论只是对某个 SHA 的回答。rework lane 在 merge lane 评审期间推进 head 后，旧的 gate/review 结论仍被用来发 sendback，把已经含修复的 head 弹回去，PR #231/#242 各损失一次 attempt 与 10–20 分钟；`620e94a1` 改为先读 live head，与受审 SHA 不同就只落记录、不计 attempt。
2026-11-24 再次出现（RN 手机端重做同一不变量）：线程模型的复审发现 post-rewrite 缺口被按旧 epoch 修补、`start()` 重试后不重开 SSE、并发 send 插队（`82409ace`，#698）；流的 epoch 守卫初值是 -1，把 `event_epoch: 0` 的首个事件当成被改写的尾部，从快照续读时已回放的 `seq <= afterSeq` 被重复交付（`b79c0511`，#693）；用量读取经「当前 ref」找发布者，迟到的回答会被重定向到更新的一次屏幕运行，随后按 AGENTS §11 改成读取时捕获发布者（`a3a5ae2d`，#706）。

2026-11-30 再次出现：820 分栏切换对话时，pending snapshot 仍属于上一个 task，焦点 id 被误判“没有等待对象”并提前消费；`3c30ffda` 让 approvals 快照带上读取时的 taskId，异 task 回答不得结算本次 reveal。

为什么没拦住：测试一次只跑一个流程，没覆盖“两个流程同时在等”的时序；代码注释还把“任何回调都结束一个流程”写成了刻意设计，评审时看起来像是合理的清理。

规则：异步回调必须带发起时生成的流程 id，只结束 id 相同的流程；不属于本流程的回调可以消费但不能清当前状态；测试至少覆盖两个并发流程，其中一个失败不影响另一个。

证据：`a2a61343`（2026-11-05，修复 `5a00281d`，2026-11-04）

## 2026-11-07 · 连接断了不等于工作结束
seen: 1

发生了什么：Node 与 Hub 的 WebSocket 抖动一次，在途 turn 被三条路径同时杀死：Hub 立刻让被顶替连接上的每个 turn 失败，Node 因 dispatch context 来自 socket 而取消 agent，断线后写入的帧被直接丢弃。在手机 → Hub → Mac 这种经常抖动的链路上，用户看到 “device ... disconnected mid-turn”，而 agent 还在跑，已经写出的半段 transcript 也接不上（`2d9d7ec4`）。16 天前 `ac342468` 把 turn 绑在派发它的连接上，这个结局就写死了。

为什么没拦住：既有测试只覆盖“连接正常时 turn 能跑完”，没有一条在 turn 进行中拔掉 socket；`connections.go` 的注释还把“turn 的生命周期来自连接”写成刻意设计，评审时读起来自洽。三条杀死路径任何一条单独存在都足以丢一次运行，但没有一条被断言过。

规则：断线只把在途工作标成 orphan，给一个有界的重连宽限（默认 5 分钟，`KIN_NODE_RECONNECT_GRACE` 可调，2026-11-09 从 60s 上调：两例失败都是链路几分钟才恢复、宽限先到期的断线）；重连第一帧 `turn.resume` 列出本机还持有的 turn，认领的迁到新连接，没列出的立刻失败，宽限到期仍未认领的才结束。断线期间的帧进有界 outbox，重连后先 resume、再重放、再排空；重复的 start ack 是幂等 no-op；outbox 溢出时用真实原因结束受影响的 turn，不无声丢弃。必须有一个真拔 websocket、进程仍活着的端到端测试，断言任务仍成功且 transcript 连续。

证据：`2d9d7ec4`（2026-11-07，修复 `ac342468`，2026-10-22）

## 2026-11-07 · 长任务的 ctx 必须由守护进程持有
seen: 1

发生了什么：`internal/server/node.go` 的 `OnFrame: func(ctx context.Context, frame worker.Frame)` 用同名参数遮住了外层的守护进程 ctx，`executor.Handle(ctx, frame)` 实际拿到的是连接 ctx；控制通道一断，agent 就被 cancel，turn 跟着结束（`2d9d7ec4`）。同一个提交把 e2e harness 从 `OnFrame: executor.Handle` 改成包一层、显式传守护进程 ctx：方法值会把连接 ctx 原样递进执行器，与出 bug 的生产接线恰好一致，修复后又会自己取消 agent，让“拔 socket”的测试红在 harness 上。

为什么没拦住：两个 ctx 类型相同，同名遮蔽完全合法，编译器没有信号；`go vet` 的 shadow 分析默认不在检查集里；测试替身用方法值装配，复制了生产里那个错误的接线，而不是走生产的组合根，于是它既抓不到 bug，也验证不了修复。

规则：长任务的取消信号只从守护进程的 ctx 来，用显式名字（`daemonCtx`/`runCtx`）传，回调参数不叫 `ctx`；e2e 测试必须调用生产组合根里的同一段闭包，不用方法值另抄一份等价装配；用“连接断开、进程还在”的测试证明 agent 没被取消。

证据：`2d9d7ec4`（2026-11-07）

## 2026-11-07 · 浮层按实测视口摆放，390px 下逐个验证
seen: 1

发生了什么：dogfooding 记下三处控制台缺口，其中两处是浮层几何：同一个输入框工具栏里的 Agent、模型、权限模式选择器展开方向不一致，窄屏下面板贴边或被裁；消息上的分享入口气泡向左展开，超出视口后右侧内容看不全也点不到（`a9662bde`，issue #1、#3）。到 HEAD 为止两处都还没修。

为什么没拦住：jsdom 不做布局，现有 DOM 测试只断言面板出现、焦点落位，仓库里没有一条按 390px 视口断言几何的用例；同一工具栏的浮层还分属两套测量实现——`SearchSelect` 在 640px 以下换成 `Sheet`，`PermissionModePicker` 始终弹一个 288px 的 `useAnchoredPanel` 浮层，两套各自设翻转阈值、宽度上限和最大高度，宽屏下看不出差别。

规则：同一区域的浮层只允许一套 placement：按实测视口空间决定向上或向下，左右夹到视口内，最大高度取可用空间；窄屏该换 Sheet 就统一换，不让同一工具栏一半 Sheet 一半浮层。新增浮层复用现有测量逻辑；交付前在 390px 宽的真浏览器里逐个打开，确认内容完整可见、可点、可关闭且无横向滚动。

证据：`a9662bde`（2026-11-07）

## 2026-11-09 · YOLO 会话的首轮不能是只读 plan 轮
seen: 2

发生了什么：控制台里 `permission_mode=yolo` 的会话仍频繁弹「需要权限」。本机数据
显示任务首轮被标成 `source_read_only`：lazy 工作区策略把 `auto` 的第一轮固定为只读，
Claude Code adapter 先判只读、再判权限模式，于是以 `--permission-mode plan` 加审批桥
启动；plan 收尾的 `ExitPlanMode` 被审批桥转成 `tool_use` 卡。yolo 承诺的「跳过所有
权限提示」在首轮就不成立，gap-log 会话里还叠了一张 `AskUserQuestion`（`64032786`）。
2026-11-10 再次出现：yolo 会话的只读 plan/review worker 仍挂 `--permission-prompt-tool`，
plan 收尾的 `ExitPlanMode` 每轮变成一张 `tool_use` 审批卡；只读分支改为在 yolo 下不挂
审批桥，并补了三种权限模式的参数断言（`c84d9da0`）。

为什么没拦住：权限模式被当成「选哪一档审批」，工作区访问被当成另一条正交的轴；两条
轴在 adapter 里以 if 顺序相遇，只读分支先返回。测试各自覆盖了「lazy 首轮是只读」和
「yolo 传 `--dangerously-skip-permissions`」，但没有一条同时断言
`permission_mode=yolo` + `workspace_mode=auto` 的首轮 `RunMeta`，所以两种说法在
组合处互相矛盾时没有信号。

规则：权限模式决定「会不会问人」，工作区访问决定「能不能写」；两者冲突时按「这个
模式承诺了什么」裁决——yolo 会话的第一轮不能进入会发问的只读探针，worker/review
等只读轮也不挂审批桥（只读边界仍由 plan + `--disallowedTools` 守住），而由
orchestration 显式标记的只读轮仍覆盖 yolo。新增任何一种「权限模式 × 工作区策略」
组合，都要有一条从 `Create` 到首轮 adapter spec 的端到端断言。

证据：`64032786`（2026-11-09）

## 2026-11-10 · iPad 是桌面宽度、手指和无 Shift 软键盘，三种形态各验证一遍
seen: 6

发生了什么：iPad 上连着暴露三处形态错配（`5ff1d874` 记录了前两处）。① 侧栏第一下
点击被 iOS 的 hover 模拟吃掉，项目行三个只在 hover 出现的按钮根本够不到；触摸形态
全绑在 `max-md` / `md:hidden` 上，≥768px 的 iPad 拿到桌面布局和鼠标态（`2d73fad0`）。
② 全屏后最上面一行压进状态栏：顶部安全区只在手机分支有人承担，桌面两栏都没有；
`75881410` 当初只把手机侧改成“每个 inset 只花一次”（`669c3d4b`）。③ 软键盘没有
Shift，`Shift+Enter` 换行在 iPad 上不可达，长消息只能一口气写完，第一次停顿就发出去
半句（`caef7f2e`）。三处分别改为按 `pointer: coarse` 判断触摸形态、`md` 以上由壳层
根节点统一承担一次顶部安全区、Enter 在所有键盘上换行而发送交给按钮或
`⌘/Ctrl+Enter`。
2026-11-17 再次出现：新对话的运行设置用 `sm:` 断点回答“拇指下的 44px”，768px 宽的 iPad 拿到桌面尺寸——正面 28px、面板行约 32px、派发触发器 42x28、routine 开关 26x26；`77ede76f` 改用 `useCoarsePointer()`，触摸在任何宽度都保持 44px，并加一条源码测试阻止 `sm:` 收缩回归。同一天的 `e98d6b24` 又把项目封面的入口 chip 从 27.9px 抬到 44px（`min-h-11` 对非替换 inline 盒无效）。
2026-11-22 再次出现：820×1180 的 iPad 竖屏仍是桌面壳层，全局 44px 地板停在 767.98，`/new` 封面 chip 量到 75×27.9、列表列的六个控件 32–36 高、消息操作行 40.5×44（高够宽不够）；`f938f290`（#595）、`76f047fc`（#607）、`f5fa2097`（#608）分别用 `.touch-floor` 与 `useCoarsePointer()` 把粗指针下的控件补到 44×44，细指针与 390 的数字不变，每条 coarse 分支各配 mutant。
2026-11-24 再次出现：共享 `Menu` 的搜索清除与行把 44px 地板挂在 `max-sm:` 上，820×1180 粗指针下量到行 36px、清除键 28×28（`e26ce2ce`，#685）；同一天 dogfood 又在 820 粗指针下量到 routines 筛选 chip 24 高、设置分区标签 40 高，两者的地板都绑在宽度上（`.touch-lg` 止于 767.98、`sm:min-h-10`），#692 改读 `useCoarsePointer()`，并在随后给单字符 chip 补上 `min-w-11`（`266ea80d`，缺口先由 #691 登记 `1a8a326c`）。
2026-11-25 再次出现：composer 的用量 chip 在 1600px 侧栏以下的所有宽度都画出来，768–1599 点开的却是 `md:hidden` 的底部 sheet，且断点 effect 在同一提交里把它关掉——820×1180 实点后没有 dialog、`aria-expanded` 回到 false；`bed4f956`（#731）在 md 以上改用 Sheet 的 dialog 形态并 stub `matchMedia` 钉住平板打开态。
2026-11-29 再次出现：KIN-RESULT-004 草稿漏掉 820×1180 粗指针验收、把原生播放器控件当成当然 44px；同日 cwd copy tag 用 `sm:min-h-0` 在 ≥640px 取消 44px 地板，820 粗指核实测 16.5px，改由 `useCoarsePointer()` 决定（`647dd81b`、`0dbdb7a2`）。

为什么没拦住：宽度断点被当成了输入形态的代理——`touch-*` 和 44pt 地板写在
`max-width` 里，iPad 宽度 ≥768 同时拿到“桌面样式”和“手指”两个互斥前提；安全区
不变量只对手机验证过，没有按宽度列出“谁承担顶部 inset”；快捷键测试只覆盖有 Shift
的硬件键盘。三处都是真机使用暴露的，没有一条测试在真视口或真软键盘上跑过。

规则：宽度、指针类型、键盘能力分开判断；每个布局不变量（尤其安全区）列出它在
390px、≥768px 鼠标、≥768px 手指三种形态下由谁承担，并各验证一次。触摸形态按
`pointer: coarse` 判断，不拿 `max-width` 代替；安全区在每种宽度只能有一个承担者；
移动端关键操作不能只挂在修饰键上，必须有按钮路径。交付前在 iPad 模拟器横竖屏和
390px 各走一遍。

证据：`2d73fad0`、`caef7f2e`（2026-11-09）、`669c3d4b`（2026-11-10；`75881410`
是手机侧的上一版）

## 2026-11-09 · 超时预算按有界输入的上限和链路推算，不按一次本机测量
seen: 3

发生了什么：`queryTimeout` 给 `agent.sessions` / `agent.history` 沿用 15s，注释写明
这是“测量而非估算”：一台机器的三个 provider 目录共 1,975 个文件、1.7 GB，全量列举
1.8s，是预算的八分之一。同一台机器后来是约 800 个 provider 文件、2.4 GB，光走
目录就约 8s，768 KiB 的答案帧再走慢链路，手机每次同步都在 15.00s 收到 504；Hub 的
`agent_sessions` 一直为空，手机列表什么都看不到。`a99a6a3d` 把这两个方法单独提到
45s，并在提交里写出三个 provider 的实测数。
2026-11-23 再次出现：#647 的共享面走查用 30 分钟固定上限，而 #610 的一次健康走查已经用了 29.5 分钟、222 屏；上限把健康走查杀掉，merge lane 记 “no verdict”，下一次又花一个 30 分钟重槽才学到同一件事。修法把上限改成 2700s（最长实测的 1.5 倍），并要求 ux-walk.sh 的上限与 merge.sh 的外层 backstop 同步；用例读两个默认值，任一低于 2700 或二者不一致就红（`1b657e0b`）。
2026-12-03 再次出现：#989 的 RN capture 初版把冷启动后的 simctl spawn/launch 上限设为 60s，host load 405 的真实冷启动把它打死；同一交付改为 180s，并在源码注释里写下 2026-12-03 冷启动实测依据（`c4ecd456`）。三个日期（2026-11-09、2026-11-23、2026-12-03）已满，升级为 AGENTS.md 第 30 条。

为什么没拦住：把“一次本机测量”当成了“有界输入的上限”，只算目录遍历，没算答案帧在
移动链路上的传输；注释还把“目录有文件数上限，所以工作量有界”写成了预算足够的理由
——有界不等于落在预算内。测试只断言方法名对应哪个常量，没有一条用大目录或慢链路
证明预算够用。

规则：固定超时只用于输入有硬上限且链路已知的调用；否则按“最大有界输入 + 最慢链路”
推算，并在注释里写出算式和测量日期。新增或调整预算时，用一个接近上限的目录和一条
慢链路跑一次端到端，断言不会在预算边缘失败；不要用一台机器的一次测量当上限。

证据：`a99a6a3d`（2026-11-09）

## 2026-11-10 · 两路 feed 合并同一实体时用稳定身份键，不用 cwd 或标题
seen: 1

发生了什么：手机列表把 Kin 任务和导入的 provider 会话按 cwd 合进同一个项目桶，同一条
手机发起的对话因此出现两行：任务行带状态、固定、归档，导入行是同一会话的目录副本。
两路其实都带身份——任务有 `session_ref` + `session_ref_device_id`，导入行有
`external_ref` + `device_id`，ADR 0022 D7 也已把 device+agent+ref 定为会话身份——但
合桶代码没有比较它们；实测第一页 50 条导入行里有 9 条与同页任务重复（`e0599e8f`）。
修法是在合并点用（device, ref）去重，任务行优先，并把 `session_ref_device_id` 补进
OpenAPI schema。

为什么没拦住：cwd 是分组键，不是身份键；两路 feed 各自有测试，但没有一条同时构造
“同一会话的任务行 + 导入行”并断言只出一行。标题被刻意排除在身份之外是对的，但代码
连 ref 都没用上。

规则：合并两个描述同一实体的 feed 时，先用文档/ADR 里已定的稳定身份键（这里是
device+agent+ref）去重，cwd 只用于分组，标题永不参与判同；保留哪一行按“哪一行带着
用户要做的动作”定。测试必须同时喂两路、构造同一条实体，断言只出现一行，并单独断言
没有对应任务的导入行仍然出现。

证据：`e0599e8f`（2026-11-10；gap-log `213cfbb3` 记录于 2026-11-09）

## 2026-11-09 · 同一个到期时间存两处时，续期要在同一响应里重发
seen: 1

发生了什么：`a3b8d5a3` 给会话加了滑动续期：每次认证把 `auth_sessions.expires_at`
往后推（每小时最多一次，180 天上限）并写回数据库。但浏览器的 `kin_session` cookie
仍带着登录时的到期时间，认证中间件从不重发；每天使用的控制台在登录约 30 天后仍要求
重新输入密码。`8f50cd6c` 让 store 报告本次是否续期，principal 带上新到期
时间，中间件在同一次响应里重发 cookie；滑动窗口内未续期时不发 `Set-Cookie`。

为什么没拦住：续期测试断言了数据库行的 `expires_at` 变了，没有断言响应头里的 cookie
也换了；两处到期时间没有一条测试同时读。功能测试证明“会话会续”，没证明“浏览器拿到
了续后的日期”。

规则：同一个到期时间或凭证存在两处（数据库行与 cookie、token 与缓存）时，续期必须
在同一响应里重发下游副本，并让“没有续期就不发”也有断言；测试同时读存储和客户端副本，
断言两者一致。加滑动/续期类功能时，先列出所有持有该值的地方。

证据：`8f50cd6c`（2026-11-09，修复 `a3b8d5a3`，2026-11-05）

## 2026-11-09 · 新 gate、测试和守卫先在它该拦的失败上红一次
seen: 6

发生了什么：三处绿灯都没有证明它们声称的事。① `6a513336` 的 smoke 重启检查在重启前
先删掉刚写的 routine，空数据库也能通过；复审指出后改成保留该行、重启后读回。②
`b8f75f18` 的 `conn_test` 用“写一个大于任何 socket 缓冲区的 4 MiB 帧”制造写阻塞，
Linux 的自调发送缓冲区装得下，写完成了，测试只在 CI 红；同一提交还发现 CI 的
`git init` 默认分支是 `master`，workspace 测试只在 runner 上失败。③ `caef7f2e` 的
设计守卫用引号配对扫描源码，`Composer.tsx` 里一条含 `"` 的正则让它从那一行起错位，
一处“抬升卡片又画 hairline”的违规在守卫眼皮下存在了很久，直到无关改动把配对移回
正轨才被报出来。

2026-11-29 再次出现：#882 的 J3 discard contract 初版先后漏掉单语言片段、未限定 transcript 的 selector 与兄弟段落三种旁路；补上真实 `--check-spec` 负例和对应 mutant 后，这些形态才会变红（`0cc50548`）。

2026-11-30 再次出现：#922 初版只测 sha fallback，删掉 diff-keyed PASS guard 的 dh 分支没有测试变红；评审后补真实 worktree/diff-key 用例和第七个 mutant（`ff3ea4f3`）。

2026-12-01 再次出现：#946 收窄 KIN-START-002 时，新守卫初版对整份合同断言「默认目标」与「目标与运行设置编辑」，而移出范围的那条说明同样满足这两句，把 §2 或 §4 退回选择器文案守卫仍绿；第二个提交改为只截 §2 到 §5 之间的正文断言，六种局部回退逐一变红（`589ef02a`）。
2026-12-03 再次出现：#989 的 landscape capture 测试初版只断言 `--dry-run` 输出，删掉生产旋转块仍全绿；同批还漏了 grouped row 焦点裁剪的 manifest 条目，删除该裁剪不走任何 mutant。补上 runtime fixture、逐 journey 的旋转/截图顺序断言与对应 mutant 后才打到生产接线（`c4ecd456`）。

为什么没拦住：三处都把“脚本跑完了/测试是绿的”当成“它验证了”。smoke 的重启检查没有
在“不持久化”的故障上先红一次；`conn_test` 的前提依赖内核缓冲区大小而不是显式构造；
守卫用自己的手写扫描器读 TypeScript，遇到正则、JSX 文本就会静默错位。CI 还把全量
Prettier 放在最前面，55 个历史文件一直红，后面的 lint/tsc/测试从未在 PR 上跑过。

规则：新写的 gate、测试或守卫，先在它要拦的那个失败上红一次（mutant/负向用例/临时
删掉实现），再让它变绿；测试前提用显式构造（直接持有写锁、固定默认分支），不依赖
宿主的内核缓冲区、git 配置或历史深度；读源码的守卫用语言解析器（TypeScript AST），
不写引号配对扫描。CI 的每一步都要能在当前树上变绿，历史遗留的全量失败不能挡在后续
检查前面。

证据：`6a513336`、`b8f75f18`（2026-11-08）、`caef7f2e`（2026-11-09）
2026-11-24 再次出现：#684 的 renamed-copy 第二阶段，每个 fixture 都缺 `ui/node_modules`，所有用例都停在 `RENAME_COPY_NA`，「失败测试 → 拦住 push」的映射只被一次未提交的手工运行证明过；随后补两个桩 vitest 用例（红→`RENAME_COPY_RED` 退出 1，绿→`RENAME_COPY_OK` 退出 0）和一个翻转 rc=0 映射的 mutant，同时发现 `npx` 在缺本地二进制时会去联网下载，改为直接检查并运行 `ui/node_modules/.bin/vitest`（`7f38588e`）。#706 的用量弹层挂载没有卸载行，删掉清理里的 cancel，所有套件仍绿，补 RTL 用例与删行 mutant 后才红（`a3a5ae2d`）。

## 2026-11-10 · 读一页历史的成本要在最大的真实目录上按页测量
seen: 2

发生了什么：导入会话的历史每翻一页，Hub 都把整台机器的目录重扫一遍——先 `Inspect`
按会话找到文件，再读这一页。一台机器有 736 个目录文件、2.3 GB 时单页约 5 s。手机
打开大会话先叠两页（尾页 + 前一页），十几秒里只有空屏；第二页迟到时读者已经滑走，
看到的是最早的内容而不是最后一片。目录在导入时早就记下了文件路径（`source_uri`），
读路径却从未用它。`255f1520` 把行里的路径作为带校验的提示传给 catalog（在根内、
不在 subagents/tool-results、解析符号链接后仍然如此、常规文件且未超大小上限、文件
自己声明的 ref 与行一致），任何一条不满足就回落发现；单页降到约 0.5 s。
2026-11-10 再次出现：源路径提示落地后只在 12MB 会话上量到 0.56s，最大的 125MB
转写每页仍要整文件重扫 6.8s，手机仍要等；`dec1f83b` 改为从文件尾按窗口读，单页降到
0.10s（本机）/0.19–0.26s（Hub）。

为什么没拦住：导入会话的测试只断言"一页内容正确"，没有一条在真实大目录上量过单页
耗时；列举接口有过 15s/45s 的超时教训，但没人把同一个目录成本乘上"每页一次"——
读路径的预算被当成列举接口已经解决过的问题。前端初始加载固定发两页，成本翻倍后
才由真机使用暴露。

规则：任何"每次请求都要重新定位数据"的读路径，先在最大的真实数据集上按页测量端到端
（本机 + 慢链路），再决定一次读几页；上游已经知道的位置（路径、ID）要作为带校验的
提示下传，校验失败只多一次发现，不会读错。测试除内容正确外，还要有一条钉住"有提示
时不再全量发现"。

证据：`255f1520`（2026-11-10）

## 2026-11-10 · 跨机链路按可达路径选择，不把一个固定 URL 当成唯一入口
seen: 1

发生了什么：手机打开大会话要 18–45 秒，根因不只在数据量：Mac 节点把 Hub 控制通道
连到了公网 Cloudflare 隧道，同一局域网内一个 152 字节的 worker 回答要 1.1–5.0 秒、
300KB 级历史页 18–45 秒，而走局域网 Hub 的同一回答是 21ms、历史页约 0.2 秒；从这台
Mac 到 Cloudflare 的 TLS 握手要 5–12 秒。节点改连局域网地址后同一回答降到 21ms，但
离开该网络就离线；链路仍是一个固定 URL，选定一次，没有发现、健康检查或回落
（`349a8212`）。同一天晚上 NAS 的 cloudflared 丢光四条 QUIC 连接，手机入口收到
Cloudflare 1033 七分钟，说明手机入口和节点链路共用同一个 NAS 上的 Cloudflare Tunnel
出口，故障域是同一个（`8a43cdfb`）。

为什么没拦住：部署时只问"这个 URL 能不能连上"，没问"它是不是这台机器最短的可达
路径"；链路只有一个固定地址，健康判断只能看 WebSocket 是否打开；验收里的单页耗时
都是本机测的，公网隧道是用户报慢之后才量到的；手机入口和节点链路被当成两条独立
链路，实际共享同一个出口。

规则：节点连 Hub 用有序候选（同网/LAN 优先，公网回落），重连时重新选择；健康信号
不能只是"socket 打开了"，要发一次真实请求；节点离开所有可达网络时显示离线而不是
慢；在真实路径（公网隧道）上测一次端到端延迟，不只在本机/LAN 测；手机入口与节点
链路共享的故障域要单独列出并验证。

证据：`349a8212`、`8a43cdfb`（2026-11-10）

## 2026-11-11 · 一个 URL 参数只归一个功能所有，一次性深链按值应用
seen: 1

发生了什么：把手机列表和 Mac 侧栏合成 `SessionList` 时，列表的搜索沿用旧的 `?q=`，
和 `/new?q=` 的新对话预填共用同一个 `q`；`?find=` 是转写内查找的种子，由对话页消费
后删除。侧栏列表挂在 `/new` 上，每次搜索或筛选都会写 URL；`NewChatPage` 的深链
effect 又依赖 `params` 对象（每次 location 写入都换身份），于是侧栏写搜索参数时把
已经改过的提示词/目录打回深链值，草稿被重置。复审还发现从详情返回时列表的搜索/
状态/范围被清空。修法：列表独占 `?search=`/`?status=`/`?scope=`，`?q=`/`?cwd=` 只
属于新对话，深链 effect 依赖参数值而不是 `params`，列表状态跨导航保留；新增接线
测试，12 个 mutant 全红（`da85dee9`）。

为什么没拦住：URL 被当成无主的全局黑板，谁都能写；`useSearchParams()` 的 `params`
对象在每次 location 写入后换身份，依赖它等于依赖"任何 URL 变化"；测试只覆盖单个
功能自己的参数，没有同时构造"列表写参数 + 另一个功能读参数"的场景。

规则：每个 URL 参数只归一个功能所有，并在代码注释和测试里写清归属；一次性深链的
effect 依赖参数值（`params.get("q")`）而不是 `params` 对象，只在值变化时应用；列表
自己的搜索/筛选/范围存在自己的参数里并跨导航保留。测试同时构造两个功能的写入，
断言互不改变。

证据：`da85dee9`（2026-11-11）

## 2026-11-11 · 后台刷新、重连和失败回执不能覆盖用户正在写的内容
seen: 2

发生了什么：PROJECT 封面的 `load()` 在每次重连时重跑，无条件用服务端值重写 One-Pager 草稿并把 409 的乐观锁基线移到最新版本；正在编辑的摘要会被静默替换，保存时又拿新基线，别人的修改不再触发冲突（`53667935`）。同一天 START 的创建失败或拒绝把输入卡清空，提示词和草稿一起消失，只能重写；提交前改为把文本与草稿放回输入框（`4902489a`）。
2026-11-14 再次出现：设置页的普通保存只采纳请求带上的字段，并且只在读者此后没有输入时才生效；重连合并与 relay 跳转只填“草稿仍等于上次服务端快照”的字段；`?q=` 预填改读内存草稿，草稿写失败也不能把已编辑的输入框当成空的再覆盖一次（`0dfef1c9`、`01b674a4`）。

为什么没拦住：测试覆盖了“加载成功”和“保存 409”，没有一条在“编辑器打开着”时触发重连、刷新或创建失败；重连复用了初次加载的函数，而那个函数拥有草稿和基线；阻断态写了“不清空提示词”，但“已经点下开始之后失败”这条异步路径没有同一条不变量。

规则：后台刷新、重连和失败回执只能更新用户没有在写的字段；编辑器打开时，草稿与乐观锁基线不因刷新移动；创建或保存失败要把原文与草稿放回输入框，页面上留下可重试的路径。测试至少覆盖“编辑中来一次重连/刷新/失败，文本与基线不变”。

证据：`53667935`、`4902489a`（2026-11-11）

## 2026-11-11 · 判断“上面还开着一层”要看那一层自己的状态，不用 role 或宿主推断
seen: 1

发生了什么：START 的手机底部面板里，项目列表带 `role="listbox"`；`Sheet` 的 Escape 判定把面板内任何 `[role="dialog"]` / `[role="listbox"]` 当成“上面还开着一层”，于是直接返回，面板再也关不掉（`4902489a`）。修法是内容列表只在桌面锚定面板里带 listbox 语义，手机面板里不带。同一个“用代理判断层”的形状在 KIN-CONTINUE-001 复审里出现过：关着的 Ionic 宿主被当成覆盖层。

为什么没拦住：`Sheet` 的 Escape 逻辑是为真正的内层（团队派发 dialog、分支筛选 listbox、文件夹浏览器）写的，用 DOM 里有没有那个 role 代表“层开着”；内容列表和可关闭的层在 DOM 上无法区分。已有测试只覆盖“面板里没有内层”的 Escape。

规则：覆盖层栈按每层自己的 open 状态或显式注册表判断，不用 role、宿主节点或“文档里有没有某个元素”推断；内容列表不要带 `role="listbox"`，除非它真的是一个可关闭的层；每个“层里再开层”和“层里只有内容”的 Escape 各有一条测试。

证据：`4902489a`（2026-11-11）

## 2026-11-11 · 重画评审页的帧要换文件名，按 1100 与 390 打开页面本身
seen: 1

发生了什么：START 重画四张帧时沿用了旧文件名，浏览器缓存仍可能渲染上一版的两栏布局；评审页在桌面宽度又把 1100 宽的帧裁成左半，看起来正像旧布局。`5e70d328` 把四张帧改成带 `-composer` 后缀的新名字，并把 Mac 帧缩到卡片宽度，页面显示的才是新构图（修复 `77b7e8e4` 当天引入）。

为什么没拦住：文件名被当成稳定标签，不是缓存键；重画后没有人按目标宽度打开评审页本身；页面只为手机做了宽帧滚动，桌面宽度直接裁切。

规则：替换评审页里的 SVG、截图或任何静态资源时换一个带版本或内容指纹的文件名，旧名不复用；改完在 1100 与 390 两个宽度打开页面本身，确认看到的是新图且整幅可见（宽图在容器内缩放，或只在自己的容器里滚动）。

证据：`5e70d328`（2026-11-11，修复 `77b7e8e4`，2026-11-11）

## 2026-11-15 · CI 会跑的格式检查必须先出现在本地 gate
seen: 2

发生了什么：新对话交接功能通过本地 gate 和独立评审后，CI 的 changed-file Prettier 仍失败；`79429776` 追加纯格式化提交，随后重新走 gate 和 delta review。`3f6fafee` 把 changed-file Prettier 补进本地 gate。
2026-11-26 再次出现：#778 由 NAS 交付，Mac 侧交接自检只跑 `ui` 的 tsc、库存与 vitest，看不到 `mobile-rn/`；`app/pair.tsx` 引用未声明的 `pairView`/`setBrowserOpened`、约十个测试 fixture 缺 `kind` 也照样开了 PR，只有 CI 的 mobile-rn 作业变红，返工提交才补上（`bea7329e`）。

为什么没拦住：本地 gate 与 CI 的检查集合不同；把“功能检查和评审通过”误当成了“交付检查全部通过”。

规则：CI 对变更文件执行的格式、语法或守卫检查，本地 gate 必须有同一条或等价的实际命令；格式修复也要验证 delta，不能沿用修复前的 PASS。

证据：`79429776`、`3f6fafee`，[PR #54](https://github.com/vuuihc/openkin/pull/54)、[PR #55](https://github.com/vuuihc/openkin/pull/55)

## 2026-11-15 · 串行检查的退出码要逐个传递，不能由最后一条覆盖
seen: 1

发生了什么：库存检查 job 先跑 `.test.py` 再跑 `.py`，函数返回最后一条的状态；守卫测试失败时，后面的检查通过仍能给出成功。`1f630884` 给前一条测试命令加 `|| return 1`，最后的 `.py` 状态自然成为函数结果；测试提取并执行生产 job 的实际 shell 片段，覆盖失败/成功的组合。

为什么没拦住：检查脚本和 CI 的失败传播方式不同，原测试没有注入“第一条失败、第二条成功”的退出码来证明 job 会失败。

规则：一个 job 里多条独立检查各自传播失败；用测试执行生产脚本本身，注入每种退出码组合，不能复制一段看起来相同的逻辑。

证据：`1f630884`，[PR #55](https://github.com/vuuihc/openkin/pull/55)

## 2026-11-15 · AST 与 ESLint 守卫要验证语言绑定和真实配置语义
seen: 2

发生了什么：新增的 portal 与数字层级 lint 仍漏掉 named-default import、`z-[+9999]` 和正数 variant；facade/test/generated 的排除配置混有 `linterOptions`，直接跑 ESLint 时不是全局 ignore。`568d7117` 补齐词法绑定、正数与 variant 匹配、独立 global ignores，并加四条红测；`1ddca115` 压缩文档后重新通过 delta review。

为什么没拦住：初测只覆盖常见 import 和负数/普通数字；用自定义 runner 判断排除路径，没有直接执行真实 ESLint 配置。

规则：AST 规则按 import 词法绑定匹配调用，数值覆盖符号与 variant；排除路径必须通过真实 linter 配置验证。每个旁路一条负向测试和 mutant，不能只证明常见写法会被拦。

证据：`568d7117`、`1ddca115`，[PR #56](https://github.com/vuuihc/openkin/pull/56#issuecomment-6886170695)
2026-11-24 再次出现：RN 的 import-closure 守卫按标识符名扫 `window`，把 `usage.ts` 里同名的属性签名、参数和属性赋值误报成浏览器全局；#697 改成「按值使用才算全局、被本地声明绑定的引用按绑定解析」，随后又发现方法/访问器名被当成词法绑定，`{ window() { return window; } }` 会藏住真实的全局读取，改成只有函数声明与函数表达式绑定自己的名字，并补第四个 mutant（`dda89ae6`）。
## 2026-11-13 · 以路径为键的界面状态必须带机器维度，归属未证实按远端处理
seen: 1

发生了什么：手机侧的项目桶、归档、置顶、最近与封面都以 cwd 为键，没有机器维度。同一路径的远端副本会跟随本机的归档/置顶/最近，还能打开、置顶、归档本机的项目记录；`73ab5d2c` 把 deviceId 穿过手机项目桶，远端副本显式禁用封面与本机写操作，`df4384c5` 把归档、置顶与最近收进拥有该路径的机器。远端归档副本仍会借用本机的 Restore/封面/归档行，未证明归属的设备被当成本机；`98815739` 改为独立桶、未证明即远端。同一形状还出现在 routines：页面开在“另一台机器”上时，本机仍持有的旧 routine 完全不可见，列表看起来是完整的，`c113c7e7` 才补上“本机还有 N 条”的提示。

为什么没拦住：cwd 既是分组键又被当成了实体身份，界面状态没有“哪台机器”这一维；空值与未证明的归属默认落到本机而不是默认远端；“列表完整”没有被当成需要证明的断言，跨机缺失只能靠用户发现。

规则：以路径为键的界面状态（归档、置顶、最近、封面、写操作）一律带 device 维度，读写只作用于拥有该路径的机器；归属未证实或未知时按远端处理，禁用本机写操作而不是借用；列表要能说明“本机还有多少条”或明确标注只显示当前机器；测试同时构造“同路径的两台机器”，断言一端的编辑不影响另一端。

证据：`73ab5d2c`（2026-11-13）、`df4384c5`、`98815739`、`c113c7e7`（2026-11-14）

## 2026-11-13 · 发布流水线在第一个真 tag 之前先整条跑通一次
seen: 1

发生了什么：v0.4.0 是发布工作流第一次真正执行，三个问题接连暴露：默认 workflow token 只读，两个 job 把 GITHUB_TOKEN 交给 action-gh-release，产物全部构建完才在创建 release 时收到 403（`84fb75e4` 补 `contents: write`）；macos-14 runner 已被 GitHub 下线，desktop-mac job 在启动前被取消，那一次 release 只发出了 CLI 二进制（`7148c0ea` 换 macos-15）；CLI 二进制走 `make release` 时没有 ldflags，版本号不是 tag 版本（`c63d66df` 之后才补 `-X main.version`）。三处都是“产物缺失或版本错”，代码与单测全绿。

为什么没拦住：本地 gate（`scripts/check.sh`、`go test`、`npm run build`、smoke）都不执行 workflow，发布链路的第一次运行就是真发版；YAML 读起来自洽，而 runner 下线与 token 默认权限都是仓库外部状态，评审时无法从 diff 看出来。

规则：改发布/打包工作流后，先用预发布 tag（或 `workflow_dispatch`）把整条链跑通一次，逐个 job 确认真的产出并上传；本地产物用同一条 `make` 目标构建，核对 `--version` 与 tag 一致；把“CI 不跑 workflow”当成已知盲区写进提交正文，不把 YAML 读通当成发布可用。

证据：`84fb75e4`、`7148c0ea`（2026-11-13）、`c63d66df`（2026-11-14）

## 2026-11-14 · 列表响应按列表要用的字段投影，并在真实数据量上对着链路上限断言
seen: 1

发生了什么：routines 页一次取 80 条运行，行里却带着每条约 17 KiB 的完整 prompt，答案约 1.2 MB；节点回答 Hub 的 relay 上限是 655,360 字节，整个页面只剩一句“答案超过上限”，routine 一条都没出现。`8a341cc9` 把 prompt 从 run feed 移走、留给单条详情（`GET /api/tasks/{id}`），并用 80 条 17 KiB 的种子断言 feed 在 relay 上限内、详情仍取得到 brief。第二天同一页面的 definitions 列表仍带完整 prompt（3 条定义 + 80 条运行 ≈ 1.2 MB），手机依旧只看到机器的那句尺寸说明；`987d5788` 才给所有显式分页读加 summary 投影（保留 title/status/summary，清空 prompt、dispatch、workspace mode），完整 prompt 只留在库里和 `GET /api/routines/{id}`，并给 worker 请求体加上 160 KiB 上限。

为什么没拦住：第一次只修了“运行列表”这一处实例，没有枚举同一实体还会经过哪些列表与读路径；两条列表各有测试，但测试数据都是小 prompt，没有一条把真实数据量（条数 × 单条大小）对上链路的字节上限断言；列表载荷没有被当成契约的一部分，“详情能取到全文”被当成了列表可以随便带。

规则：列表接口按该列表要用的字段投影，完整正文只留在详情读里；发现一处超限时，先把同一实体的所有列表与读路径列出来（feed、definitions、分页读、relay 转发），逐个用真实数据量对着链路上限断言；测试种子按真实上限构造（条数 × 单条大小），不要用几条小数据证明“能显示”。

证据：`8a341cc9`（2026-11-14）、`987d5788`（2026-11-15）

## 2026-11-15 · 合并或变基的结果当成一次新改动，提交前重跑 gate
seen: 5

发生了什么：把本地 main 合到 origin/main（对方已落 Astryx 重构 #67/#68/#70/#77/#78）之后，合并树连着补了三个提交才回到可用：`69de811d` 删掉 `NewChatPage.tsx` 里合并后已无人使用的 `phonePush`、`displayUserPrompt` 两个 import，把 `scripts/ui-inventory-baseline.json` 的 `raw_button` 299→300、`push_toast` 132→134 上调（该文件自己写着计数只许降、上调要写明原因，而这次提交正文为空），并把 `routineHistoryWiring.test.ts` 里钉死单行源码的断言改成格式化后的多行写法；`1c540c9f` 对合并后的文件整体跑 Prettier（12 个文件、约 4000 行改动，两个 locale 文件各 3600+ 行）；`c41037b2` 再重建 `web/dist/index.html`。合并提交的正文只写了“reconciles …”，没有任何验证记录。
2026-11-22 再次出现：release 的冗余合并分支先 merge + commit、再证明结果；证明失败时未证明的合并提交已经留在本地 main，下一次 release 因 origin/main 已是祖先而跳过集成与证明，把整棵树直接发到 node 与 Hub。`11ad6921`（#609）改为 `--no-commit` 合并、在暂存树上证明，失败就 abort 且 HEAD 与工作树不动，只提交已证明的树。
2026-11-25 再次出现：lane 的首读骨架提交早于 main 的 #747（`ThreadState.title` 改成必填），合入 origin/main 之后 `tsc --noEmit` 才红在测试 helper 的 state fixture 上，只能再补一个提交给 fixture 加 title（`b13c5b1c`，#752）。三个日期（2026-11-15、2026-11-22、2026-11-25）已满，升级为 AGENTS.md 第 20 条。
2026-11-26 再次出现：三个 PR 都在合入 origin/main 之后才补正合并树上的值——#761 的库存基线在合并前量，`role_status`、`rounded_border_surface` 两行比合并树宽松一格，第二个提交才重量（`6cd5f5cd`）；#759 的 `chat.queued` 引用在合并后从 zh.ts:394 挪到 409（`6b8e77e9`）；#770 贴的 jest 计数在合入 #766 后从 408 变成 409（`314a5830`）。

2026-11-30 再次出现：#921 合并 origin/main 时把已有的 mobile-parity row-coverage mutant 覆盖掉，manifest 静默少一条；`dd6b319a` 在同一 PR 恢复并重新数清 7/7。

为什么没拦住：合并被当成“把两边放在一起”的机械动作，而不是一次会产生新代码的改动；冲突解决只求能提交，合并树没有重跑 tsc、测试与格式检查，库存 ratchet 反而在空正文提交里被放宽；生成物（`web/dist/index.html`）也等到第三个提交才跟上。

规则：合并或变基之后，把合并树当成一次新的改动重跑完整 gate（tsc、测试、格式、库存基线、`web/dist` 重建）再提交；冲突解决里被删掉或改名的一侧，逐个检查未使用 import 与调用点；库存 ratchet 若必须上调，在提交正文写出是哪次合并带来的计数与原因，不放进空正文的 reconciliation 提交。

证据：`69de811d`、`1c540c9f`、`c41037b2`（2026-11-15）

## 2026-11-16 · 合入必须改变树
seen: 1

发生了什么：01:59 到 07:39 之间，同一个 `rsi/design-system-gallery` 分支被反复投递，开了 13 个 PR（#96–#108）。只有 #96 有内容（4 个文件、+669/−6），#97–#108 每个都是 0 个文件、空提交，仍被合并进 `main`，一共 12 个空提交。`git show --stat 610f2e35` 无文件行，`git diff --stat 07e9b3b7 55d47074` 为空，`gh pr view 97 --json changedFiles` 为 0。

为什么没拦住：合并门只看 gate / 独立 review / CI，没有断言“这个 PR 真的改了东西”。空 diff 的 PR 在所有检查上都必然通过，于是它比真交付更容易合入；对 `main` 来说这是纯噪声，对队列来说每个空 PR 还占约 10 分钟的合并周期。

规则：合并前必须证明树会变——`gh pr view <n> --json changedFiles` > 0，或 `git diff --stat origin/main...HEAD` 非空；为空的 PR 直接关闭并在 `merged.log` 之外留一行原因，不 squash-merge。合并动作是唯一的收口，不能指望投递端永远不重复。

证据：#96（`07e9b3b7`，669 行）对比 #97–#108（0 行），`rsi/state/merged.log` 02:34–07:39

## 2026-11-16 · 同一份交付只投递一次，认领随落库一起释放
seen: 8

发生了什么：`state/cloud/design-system-gallery.json` 在 #96 合入后没有被释放，#97–#108 的重复投递就是这么来的。同一时期还有一类同源错误：`slices.py ready` 在 lane 退出后就把仍有开放 PR 的切片重新列为 ready（15:22 记录：N2/T1/L1/P1/Q3a 同时被列为 ready 而它们都有 live PR）。
2026-11-19 再次出现：squash merge 不会把分支提交带进 main，`git diff origin/main...rsi/<slug>` 在 PR 合入后仍非空；残留的 `state/sendback/<slug>.md` 让 `lane.sh` autofill 为已经在 main 上的工作认领了一个幽灵 rework lane（lane 3 `cancelled: stale sendback`），损失一个 worker 轮次与一个 merge-lane 槽，merge.sh 也在该文件存在时拒绝已修好的 PR；`6ea5b433` 在合入成功时把 sendback 归档到 `state/sendback/done/`，autofill 先读 PR 状态再决定是否认领。
2026-11-20 再次出现：认领端仍不读落库记录——一个通知文案条目在 PR 合入并发版数小时后还写着“queued for reproduction”，只靠人工重读产品代码才拦住一次对已完成工作的付费重做，提交正文记 “Prose notes failed four times in one day”（`43ed7134`）。`lanes.py claim` 与 `cloud-claim` 现在先读 `$STATE/merged.log`，已在其中的条目以 exit 9 拒绝并点名 PR 与 sha，只有 `--redeliver` 允许有意重做，`--mode rework` 跳过（rework 的 PR 本来就开着）。
2026-11-20 再次出现（同一形状的另一端）：验证失败可能在 PR 关闭后几分钟才结束，写 sendback 的地方没有重读 PR 状态，已关闭/已合并的 PR 仍被排进 rework——#451 在 06:28Z 关闭，06:29:30Z 的 rework 产出 #453（同一行文档的第三份），吃掉一个 gate 槽与一个 lane 轮次（`83aa0cda`）。`sendback()`/`sendback_mech()` 现在先读 live PR 状态，MERGED/CLOSED 只归档到 `sendback/done/` 并留一行 needs-ceo，不加 attempt，也不再写 phantom scorecard 行。
2026-11-23 再次出现：#633 的返工已经推成 `1bd56a7d`，但 merge lane 还没归档 sendback；autofill 取到 head、看到 diff 就认领，worker 重改一段已修好的文字（sendback 12:05 写出，lane 在 49 秒时被停）。autofill 现在比较 head 提交时间与 sendback mtime，head 严格更新就把 sendback 归档到 `sendback/done/<slug>-stale-head-*.md` 并继续本轮；不可读输入 fail open，平局不算陈旧（`a158c248`）。
2026-11-25 再次出现：#727 交付的用量缓存文案改动 main 上已由 `d7df42c3` 做过，复核后第二个提交才把 gap-log 的交付归属改回 `d7df42c3`、本 PR 只保留回归钉（`409c41db`）。
2026-11-28 再次出现：delivery record 的恢复 drain 只拿 `.dispatch.lock`，live verifier 记录合入时拿 `.land.lock`，两边可同时通过 duplicate check 再重复 append；同一 PR 的 `intent-before-merge` 又只 grep 源码文本，no-op persist 也保持绿色。#850 让 drain 与 verifier 共用 `.land.lock`，并用生产函数证明 intent 在 `gh pr merge` 前已经落盘、写失败绝不合并（`d56de243`）。
2026-12-01 再次出现：#937 的推送点按在认领键写库失败后仍然导航，投递发生了而认领没有落库；返工让写失败时不导航，并用拒写存储的用例钉住（`641d6bf9`）。

为什么没拦住：“已交付”只写在 `merged.log` 里，投递端（cloud/NAS ingest、scheduler）在决定要不要再干一次时不读它；认领的释放挂在合并流程之外，合入成功并不必然触发。

规则：一个条目进 `merged.log` 的那一步同时释放它的 claim；任何 re-delivery 在推送前先比较自己与 `origin/main` 的树，树相同就不推、不开 PR（这不是靠人肉记得）。调度器把“有开放 PR 或有效 claim”当成 in-flight，而不是“lane 退出即 ready”。

证据：`rsi/state/merged.log` 02:34–07:39；`rsi/state/cloud/`（`design-system-gallery.json` 缺失、其余 4 个 claim 的 `pr` 均为 null）

## 2026-11-16 · 循环脚本安装要么整份要么不装
seen: 2

发生了什么：21:15 的安装把 `gate.sh` 换成了会 `source rsi/runtime/node-stamp.sh` 的版本，却没有把这个文件写进控制树（它在 `origin/main` 上，而控制树落后 27 个提交且带着刻意的本地改动，ff-only 永远不会触发）。后果是每个 gate 都在 `node-stamp` 上失败：#93 T2 因此被退回两次（两次 review 都已 PASS），#80 F3 被自动 block（review 在 `e4469b20` 上是 PASS），并把 `consec_blocked` 推到 NO_MERGE。
2026-11-18 再次出现：上面第 (3) 条推荐的 temp + `mv` 原子替换把文件模式丢成 644；`ux-gate.sh` 用程序名调用 `dispatch.sh`，下一次 UX 评审以 exit 126 死掉，merge lane 记的是“ux reviewer unavailable”（代码本身没问题），#238 因此丢掉一个 cooldown 周期。`1ff7749b` 在 `common.sh` 里修复可执行位并在 stderr 点名文件，另加一条自愈测试。

为什么没拦住：安装脚本按“改了哪几个文件”复制，而不是按“运行需要哪些文件”校验；`bash -n` 只能证明语法，证明不了被 source 的文件存在；失败被当成 PR 的质量问题，没人先问“gate 自己是不是坏了”。

规则：安装任何 live 循环脚本时，(1) 先列出它 source/调用到的全部目标并断言存在，(2) 跑 `bash -n` / `python -m py_compile`，(3) 用 temp + `mv` 原子替换（就地重写会让正在读它的 bash 报语法错），(4) 装完立刻在空 state 目录里跑一次最小路径。gate 失败时先分清“gate 坏了”和“代码坏了”，再决定是否计一次 sendback。（2026-11-18 补充：temp + `mv` 会把文件模式丢成 644，替换 `.sh` 后要显式断言可执行位，不能只信内容写对了。）

证据：`rsi/state/needs-ceo.md` 00:20 / 00:26 / 00:29；`rsi/runtime/node-stamp.sh` 从 `origin/main` 恢复

## 2026-11-16 · gate 日志要留下失败测试的名字
seen: 1

发生了什么：`gate.sh` 的 `step()` 只把每个步骤日志的最后 25 行写进 gate log，而 Vitest 把 `FAIL src/… > name` 打印在汇总上方几百行。于是 `outside-tests.py` 永远解析不到失败测试，F3 的 1 秒 DOM 超时（两个 verifier 并发、load ≈16，单跑 85 ms 通过）被算成一次质量 sendback，成为它的第 4 次 block。

为什么没拦住：日志被当成“给人看的尾巴”，而它同时是分类器的输入；截断发生在其唯一消费者之前，且没有任何断言证明“解析器能在真实日志上工作”。

规则：凡是会被机器再读一遍的日志，在截断之前先 grep 出机器需要的标识（失败测试全名、`Failed Tests` 头、`Test Files` 汇总），再附上 tail；分类器要在一条真实失败日志上验证过，而不是在合成样本上。

证据：`rsi/runtime/gate.sh` `step()`（2026-11-16 00:28 修复）；验证输出 `MECHANICAL: … outside PR footprint`

## 2026-11-16 · 判断证据缺失要列目录，不要猜文件名
seen: 1

发生了什么：#69 P1 的四张截图（`before-390x844.png`、`after-390x844.png`、`before-1100x760.png`、`after-1100x760.png`）就在 `state/shots/project-detail-sections/`，PR 正文也写了文件名，但 review 探了一个硬编码列表（`390.png`、`mobile-390.png`…），找不到就给出 `VERDICT: FAIL — major: screenshots could not be located`。#80 的走查图在 `shots/<slug>/journeys/`，同一漏洞会让它烧掉最后一次机会。

为什么没拦住：review 侧把“我没找到”当成了“不存在”，而目录约定写在工具里、没写进评审规则；PR 正文在 3,500 字符处被截断，文件名恰好不在前段。

规则：判断截图/证据缺失前先 `ls -R <state>/shots/<slug>/`，并按 `journeys/<journey>-<viewport>-<n>-<step>.png` 的命名去找；至少要打开一张 390 和一张 1100 再下结论。找不到目录才叫缺失。

证据：`rsi/roles/reviewer.md`（2026-11-15 21:22 抗体）；#69 评论与 `state/shots/project-detail-sections/`

## 2026-11-16 · 空转要留原因和解封条件
seen: 1

发生了什么：`rsi/state/last_fill` 停在 01:25:48，到 07:40 之间的 18 个 pulse 一个 worker 都没派。`runs/launchd-pulse.log` 每 20 分钟只重复三行：`no idle lane and no cloud brief pending`、`host pressure (swap free 1.5 GB)`、以及一条 `REFUSED: declare specific files/dirs (too broad or empty: ['Dockerfile','Kin','Main','Window','LICENSE','Makefile',…])`——最后这条说明还有一处把目录清单当成 claim 路径的解析错误。

为什么没拦住：没有派工被当成“正常无事可做”，而不是一种需要计数、需要解释的状态；同一行日志重复 18 次没有任何升级机制，也没有人（或看门狗）注意到整整一夜没有新工作。

规则：一次 pulse 没派工，必须在 STATUS 写一行“卡在哪个 guard + 下一个解封条件”；连续空转单独计数（像 watchdog timeout 一样），到阈值就升级成可见事件。每夜报告要把“pulse 数 / 实际派工数”并列，不能只报合并数。

证据：`rsi/state/last_fill`（01:25:48）、`rsi/runtime/runs/launchd-pulse.log`

## 2026-11-17 · 限流与额度只看结构化错误，不读正文
seen: 2

发生了什么：01:04 的 Hydrogen-medium 评审本身 `SUCCESS` 且返回 `UX_VERDICT: PASS`，正文里提到 “quota-wait indicators”，`dispatch.sh` 的 `note_agy_limit()` 因此写下 45 分钟的 `state/agy-limited-until`，把随后的 UX 评审全部改道 Kimi（当日 ¥57.82 / ¥80），直到 01:41 人工清除（`478bd4be`）。
2026-11-19 再次出现（同一形状换了状态）：压缩是否完成原先靠匹配英文标题，失败的一次被读成“context compacted”；`1444792c` 让 `session.compaction` 事件携带 `compaction_id`、`status` 与 summary，控制台按 `completed` / `in_progress` / `failed|cancelled` 落定，只有旧适配器才回退到标题匹配。

为什么没拦住：限额判断用 `grep -i quota` 扫整段模型输出，而模型输出是自然语言——既会引用被评审产品里的词，也会写解释性文字；“`status=SUCCESS` 与限额互斥”这一事实没有被先用上。

规则：限流、额度、封禁只从进程退出码、结构化错误字段或 provider 明确的状态行判断；正文只能作为线索，不能作为写状态文件的依据。写入 `*-limited-until` 前先断言该次调用不是 `SUCCESS`，并为“成功文本包含 quota”写一条回归用例。

证据：`478bd4be`（#151）；`rsi/state/escalations.jsonl` 2026-11-17 01:04

## 2026-11-17 · 测量必须在 `origin/main` 的导出树上做
seen: 2

发生了什么：① 06:16 的计划项“重新收紧 inventory 基线”来自控制树 `rsi-ceo` 的读数（`use_anchored_panel` 22），同一时刻 `origin/main` 导出树上是 5，脚本输出 `UI_INVENTORY_OK`，该计划项在 06:36 被关闭；② 今晚 DREAM 在控制树运行 `ratchet.py check` 得到 `use_anchored_panel 22 > baseline 19` + `RATCHET_FAIL`，而在 `origin/main` 导出树（`git archive`）上同一条命令是 `UI_INVENTORY_OK (18 metrics within baseline)` + `RATCHET_PASS`。

为什么没拦住：控制树落后 `origin/main` 约 100 个提交，且带着循环自身的未提交改动；“在仓库里跑脚本”看起来等价于“在交付树上跑脚本”，但两者不是一棵树。失败的读数又被当成产品回归，而不是先怀疑测量树。

规则：任何 inventory / ratchet / 覆盖率 / 行数测量，先在 `git archive origin/main | tar -x -C <tmp>` 的导出树上运行，并在结论里写测量 SHA；控制树上的 FAIL 不作为证据，只作为“控制树过期”的信号。

证据：`ecb3485a`（06:36 记录）、`5ae52e54`（今晚 `origin/main` 导出树 `RATCHET_PASS`）

## 2026-11-17 · 只读评审者的搜索要限定在 state 目录，且每次等待都有超时
seen: 7

发生了什么：G4 (#163) 的独立复审两次挂起，都是评审者在 `$HOME` 下执行 `find ... -name merged.log`（macOS 容器 / worktree 让这次遍历极慢）；第一次杀进程后复审再次复现，直到把 `$STATE` 的实际路径写进评审简报、并禁止跨 `$HOME` / `/Users` 的 `find`，`#163` 才在 07:36 以 `5ae52e54` 合入。
2026-11-18 再次出现：Bash 工具的默认 55 分钟超时比 50 分钟的 worker 看门狗还长，`lanes.py status` 只打印 `ACTIVE age=39m`；一条嵌套 heredoc 吞掉闭合括号后挂在 stdin 上 2,400 秒，一个 worker 轮次就这样被吃掉，期间看起来一直“健康”（`920eb53c` 把默认值降到 10 分钟、上限 30 分钟，并让状态打印 silent 分钟数）。
2026-11-19 再次出现：`run_codex` 是唯一没有 `DISPATCH_MAX_SECS` 的派发路径，merge.sh 等评审也没有自己的 deadline；2026-11-15 两次静默的 codex exec 评审占住两个 verifier 槽整整一小时（`e10d9cb4` 用与 claude/agy 相同的看门狗包住 codex，超时后走 reviewer-alt 回退，不伪造结论）。
2026-11-20 再次出现（产品侧）：一次性链接兑换在 `bootProbe` 之前运行且没有自己的 deadline，Hub 接受 `POST /api/auth/login-link` 后永不回答时启动画面永远停在 splash，`#431` 的 1500 ms 账号探针超时没有机会执行；`4d08ce5f` 给兑换加了命名 deadline，超时后打开控制台并说明“链接没有完成”，迟到成功再补一次探测。
2026-11-24 再次出现：#694 给 lane 的 `git push` 加有界重试，第一版重试环里的 `push` 与 `ls-remote` 都没有超时，传输卡住时 lane.sh 会连同锁与槽位一起挂住；merge lane 评审后把两个网络调用都包进 `with_timeout`（`RSI_PUSH_TIMEOUT_SECS`，默认 120）并补用例与 mutant（`9af7fe20`）。
2026-12-01 再次出现（产品侧）：#937 根布局接点按监听时，读系统响应有超时，`secureStoreBackend` 与 `expoPushNotifications` 两个原生模块的加载却没有界，平台不应答就停在半接线状态；返工套上与注册相同的 10 s 上限，卸载后的迟到应答丢弃（`641d6bf9`）。

为什么没拦住：评审简报只给了 `$STATE` 这个环境变量名，没有给出可直接 `ls` 的绝对路径，评审者按“找文件”的直觉搜索整个 home；watchdog 只看到“评审未返回”，分不清是模型慢还是子进程卡住。

规则：给只读评审者的简报必须写明 `$STATE` 的实际绝对路径和已知文件清单，并禁止在 `$HOME` / `/Users` 上跑 `find`；任何外部命令都要有超时，超时先杀进程树再判定“无结论”，不累计成质量 sendback。（2026-11-18 补充：外层看门狗不能代替内层超时——每一层等待都要有自己的界，且严格小于包住它的那一层；没有界的路径本身就是缺陷，哪怕它还没挂过。）

证据：`5ae52e54`；`rsi/runtime/merge.sh`（`$RB`）；`rsi/roles/reviewer.md`

## 2026-11-17 · 同一份共享文件一轮只能有一个写者
seen: 2

发生了什么：① `scripts/ui-inventory-baseline.json` 同时被多个迁移切片修改，`#145` / `#152` 的 rework 都因该文件与 `web/dist/index.html` 冲突而多走一轮（04:05 / 04:13 记录）；② `ui/src/i18n/locales/{en,zh}.ts` 被两条并行车道同时编辑，本轮起改为“locale 每轮一个写者”，未拿到写者的切片复用现有 key（22:40 记录）。

为什么没拦住：每个切片单独看都合理（迁移本来就会降低计数，加文案本来就要改 locale），但合并门按 PR 独立验证，冲突在 `main` 前进后才出现；生成文件与共享文案没有“认领”概念。

规则：共享生成物与共享文案文件按轮次指定唯一写者；其他切片只读、复用现有 key，并在 PR 正文引用自己测到的增减；发生冲突时由 merge lane 在同步后的树上重跑生成命令，不接受手工编辑的生成物。

证据：`7c8ff82e`（#145）、`4c8a21e9`（#152）；`rsi/state/decisions-pending.md` 2026-11-16 22:40 / 2026-11-17 00:12

## 2026-11-17 · 一个字段有多个展示副本时，改名要逐面接线并验证实时重绘
seen: 2

发生了什么：`a1bc4c37` 给会话加了从行菜单改名，写进 local-title store，列表能画新名字。`5deceff9` 随即发现打开的会话标题、审批卡、项目封面最近一行和两个删除提示仍各自拼 `task.title || prompt`，改名后一直是旧名（刷新也不变）；同一提交里还追加了“每个 tab strip 都要随改名重绘”。修法收敛到 `taskDisplayTitle` 加 `subscribeTaskTitles`。第二天 `6c8fca74` 又得修封面的最近一行：它只在 activity feed 落地时读一次改名表，从侧栏改名不会重绘，要离开再回来才更新。

2026-12-02 再次出现：#959 给网络失败分出 offline/unreachable 后，配对页与主对话横幅先接线，死流横幅、审批 dock 和用量页仍把所有失败说成节点问题，评审后才在 `cf39b368` 里补齐；搜索仍沿用合并文案，`5b9e6f4e` 才读同一个 error 分类。

为什么没拦住：每个展示面各复制一份取名表达式，“every surface” 的验收只覆盖“挂载时能读到新值”，没覆盖“页面已经挂着时改名要立刻重绘”；封面的行来自缓存与 feed，是同一字段的第二个写入点，没有被算作展示副本。

规则：新增可编辑字段时先列出它的全部展示副本（列表、标题、卡片、封面、删除提示、tab、通知），统一到一个取名函数；长驻展示面订阅变更，不能只在挂载或拉取时读一次；测试至少覆盖“页面挂着时改名，每个可见副本立即变”，缓存行也要用同一函数重写。

证据：`a1bc4c37`（2026-11-17）、`5deceff9`（2026-11-17）、`6c8fca74`（2026-11-18）

## 2026-11-18 · 截断用户或 PR 文本要按字符边界，不按字节
seen: 1

发生了什么：`head -c N` 按原始字节切 PR 正文与 diff，含 CJK 的正文会在第 3000 字节处切开一个 3 字节字符；评审 prompt 带上无效 UTF-8 后，每次工具调用都以 `HookArgsCommon.last_user_input contains invalid UTF-8` 失败，强评审依次回落到 hydrogen/carbon/kimi 并全部返回 blocked 哨兵——为一个没人真正评审过的 PR 派了 rework lane。PR #238（4997 字节中英混排正文）与 #208 在同一晚中招。`46cfbcd1` 把三处截断都改为 `iconv -f UTF-8 -t UTF-8 -c`。

为什么没拦住：截断写出来像纯字节操作，样本又都是英文；失败在模型侧表现为工具错误，被读成“reviewer 不可用”，没有一条含 CJK 的用例真正走到截断点。

规则：任何对用户、PR 或模型文本的截断都按字符边界（语言层切片或 `iconv -c`），并在截断后断言结果仍是合法 UTF-8；测试用中英混排正文覆盖“正好切在多字节字符中间”的位置；评审侧遇到工具级错误先怀疑输入编码，不直接记成 reviewer 不可用。

证据：`46cfbcd1`（2026-11-18）

## 2026-11-18 · 浮层盖住列表根页时，用真实指针点一次种子行
seen: 3

发生了什么：390×844 的四个 tab 根页上，浮动的 `ApprovalCard` 盖住会话行；`elementFromPoint` 在种子上返回面板的「打开任务」按钮，列表行根本点不开（needs-ceo 02:10）。`#252` 把根页改成一条 ≥44px 的「等待处理」横条，完整卡片留在被推入的对话里。
2026-11-19 再次出现：同一个浮动审批卡（fixed z-40，同 z 下靠后的 DOM 顺序胜出）盖住了打开中的面板——390 下面板全宽，文件正文被盖掉一半；1100 下卡片落在面板列上。`5ef981de` 让 `PanelSurface` 把可见面板数登记进 `panelPresence`，有面板时卡片只留一行横条；返工又补了三处：隐藏面板不得登记（会话宿主会保留已访问会话的挂载）、横条按列面板宽度让位、测量取最高的 docked 区域并在面板消失时丢掉过期 band。
2026-11-23 再次出现：#660 的手机欢迎条盖住会话列表最后一行；#661 先让「等待处理」pill 对 `[data-session-row]` 让位，返工又把让位收窄到手机 tab 根——全局让位会扫到 768–771px 侧栏行的右缘；第三次提交用 768×844 真实走查重新量了几何（行 x96–332、pill x360–744，28px 间隙），不再引用返工报告里的 364/360（`b7858145`、`4bb92c19`）。

为什么没拦住：J7 走查用 focus+Enter 打开行，键盘绕过了命中测试；DOM 测试只证明卡片存在，没有断言被盖住的行仍然可点。

规则：覆盖在列表根页上的浮层，必须在 390 宽用真实指针点一次被盖住的行（或 `elementFromPoint` 断言它返回行本身），并把「行可点」写成验收表的一行；只证明浮层存在不算通过。

证据：`04cac378`（#252）；`rsi/state/needs-ceo.md` 2026-11-18 02:10

## 2026-11-18 · `--no-build` 走查先校验 `index.html` 与 `assets/` 同源
seen: 2

发生了什么：`web/dist/index.html` 指向 `index-CsUU5Pwd.js`，而 `web/dist/assets/` 里是 `index-8W_FasJ4.js`；走查打开空白页，报出约 20 个 J3 硬失败，正好落在修 J3 的 PR 上。同一类假红在此前让 #251 白走两次。
2026-11-19 再次出现：`ux-walk.sh` 只要 `web/dist/assets` 存在就跳过构建，于是“index.html 来自一次构建、assets 来自另一次”的 worktree 仍然提供空白控制台，Chromium 对入口 chunk 404，所有 journey 硬失败，UX gate 把一个与 PR 无关的原因记在 PR 头上；`04fa6370` 把 `dist_ready` 改为“assets 存在且 index.html 里每个本地 `/assets/` 引用都在磁盘上”，不一致时直接重建。

为什么没拦住：runner 信任 `index.html`，不检查它命名的资源是否存在；上一次构建与后一次 dist 更新不同步是正常状态，静默地变成了产品缺陷。

规则：任何复用已有 `web/dist` 的走查或冒烟，在启动前校验 `index.html` 里的每个 `assets/*.js|css` 都存在，缺一个就报 unavailable 并提示重建；正反两例放进套件。

证据：`4a2bd127`（#268）；`rsi/state/needs-ceo.md` 2026-11-18 05:50

## 2026-11-18 · 仓库自带的冒烟要自己 pin 它需要的环境变量
seen: 2

发生了什么：`scripts/journeys-smoke.sh` 从未导出 `RSI_FAKE_SLOW_SECS`，J3 的排队步骤在 3 秒窗口里全部失败，#264 因此被返工一轮。
2026-11-26 再次出现：check.sh 在 lane worker 里跑 test-sim-slot，worker 导出的 `RSI_LANE_PID`/`RSI_LANE_N`/`RSI_SIM_SLOT` 被套件继承，“lane 外”用例反而拿到临时槽位而失败，第三个提交才在套件里 unset 这些变量（`4104bd1b`）。

为什么没拦住：单测与本地走查各自 export 了变量，仓库自己的 smoke 没有跑过一次完整 J3；缺变量时表现为产品超时，不是配置错误。

规则：冒烟脚本自己 export 所需变量，或断言默认值存在；新增依赖时间窗的步骤时，在同一 PR 里让 smoke 跑一次完整旅程，并把变量写进脚本头部。

证据：`5a4f97df`（#264）；`scripts/journeys-smoke.sh`

## 2026-11-18 · 新增可执行脚本必须以 100755 进 git
seen: 2

发生了什么：#254 的两个新测试脚本在工作区可执行，但提交为 644；fresh checkout 直接失败，评审因此给了 blocker。
2026-11-26 再次出现：#769 的 `rsi/runtime/shim/xcrun` 以 100644 提交（仓库 `core.fileMode=false`，+x 没进索引），worker 按 PATH 查找会跳过不可执行文件，模拟器槽位守卫根本不触发；第二个提交才改 mode，并让 test-sim-slot 断言 100755、按 PATH 解析 `xcrun`（`4104bd1b`）。

为什么没拦住：只在当前工作区跑过，没有在干净检出上执行；`core.fileMode` 的本地配置会掩盖 mode 差异。

规则：新脚本用 `git add --chmod=+x`，测试断言 `git ls-files -s <path>` 的 mode 是 100755；只测当前工作区不算验证。

证据：`9d34c20e`（#254）；`rsi/state/needs-ceo.md` 2026-11-18 03:20

## 2026-11-18 · 同步/快进失败不得吞掉
seen: 4

发生了什么：`sync_control_tree` 把 `merge --ff-only` 的错误送进 `/dev/null`，活动控制树停在 main 之前 5–6 个提交，合并与闸门连续跑了旧脚本；根因是一个未跟踪的旧草稿会被合入覆盖。
同一天再次出现：`release.sh` 里 `git fetch -q origin main && git rev-parse origin/main` 遇到一次 github SSL 错误，返回空 SHA；脚本仍打印 `releasing  to node=1 hub=1`，用当时的 HEAD 重建并重启了 live 节点，直到 Hub 步骤的 `git archive ""` 才失败，并把没有 SHA 的 `node=` 写进 `state/last_release`。`b8828d55` 在重建任何东西之前拒绝空 SHA 与非十六进制 SHA，并点名失败的 fetch。
2026-11-20 再次出现：一行未提交的 `rsi/DECISIONS.md` 把控制树钉在 `origin/main` 之后 17 个提交整整六小时（08:20–14:30），期间每个 gate、walker 与 `GOAL.md` 都来自旧树；pulse 只在 stderr 打一行 PINNED，`run.sh --status` 什么也不显示（`12814263`）。修法是同步只采纳“纯 EOF 追加”的 DECISIONS 尾巴到 `state/decisions-pending.md` 再恢复文件（`04fd5718`），并让 `--status` 打印 derived 的 `at origin/main` / `PINNED …` / `unpublished` 行；空的 behind/ahead 对也不能落进“已同步”的假健康。
2026-11-28 再次出现：`install-nas.sh` 的远端 fetch 以 `|| true; echo HAVE_BARE` 收尾；NAS 到 GitHub 的 fetch 既可以无界卡住，失败后也仍报 `HAVE_BARE`，Mac 侧 bundle fallback 因此不跑，安装会继续用 stale bare repo。#857 给 fetch/clone 加 `bounded_run`，让失败/超时显式非零，打印原因后才走 bundle fallback（`11b2980f`）。

为什么没拦住：失败路径静默，`run.sh --sync-check` 不打印 SHA 也退出 0；「未跟踪文件」被当成无害噪音。

规则：快进失败必须打印原因并 pin 住冲突路径；未跟踪文件只在字节与 main 一致时采纳，否则显式列名；同步后打印实际 SHA。

证据：`b4ee0d5b`（#263）；`rsi/state/needs-ceo.md` 2026-11-18 04:55

## 2026-11-18 · 把一次失败计进 rework 之前，先在同一棵树上确认它能复现
seen: 7

发生了什么：一条 J9 滚动失败曾让 PR #296 被计 9 分钟与 $0.89，而三次独立走查都无法复现；`8e23d244` 因此加了 confirm：只重走失败行点名的 journey，一次，同一棵树，flaked 记进 sendback 与 `scores.json`，复现的仍然阻塞。同一天 `9d03f1b5` 发现确认器只认 `<journey>/<viewport>: …` 行，而截图检查把硬失败写成 `<step>: blank page`（step 里已经含 journey，如 `J11-phone-03-switch-back`）；J11 的确认重走零硬失败，PR #330 仍被计一个 rework 轮次——同一类假红又来一次。
2026-11-19 再次出现：gate 等 `state/.gate.lock` 超时（1800 s）本是循环自己的争用，却被记成“gate failed: gate lock timeout”算在分支头上——一个 rework lane、三次尝试之一、一个 worker 去改没人证明有错的代码（`c8e66893`，#387）；同一天确认重走在同一棵树上 `reproduced=0, flaked>0`，评审者拿到的仍是首次走查的 flaked 截图，PR #389 据此被打 density=2 feedback=2 并 block（`c22dc001`）。两处都改成“没有复现证据就不计费”：超时转 SKIP/exit 0 并留一次 needs-ceo 标记；确认侧把 flakes 列为非证据、只在确认目录或 `walk.json` 上 ground，必要时 exit 2 而不是 sendback。
2026-11-20 再次出现：gate 用六条 J6/mac 行把 #435 退回，而在同一棵树上用该树自己的 walker 重放是 1 绿 5 红、同一份启动代码在 08:15 还是绿的；根因是 walker 在 `/api/agents` 未返回时就数选项，跟 PR 改动无关（`4d08ce5f` 记录、`46af34ad` 修复）。
2026-11-20 再次出现：确认重走复现为零（`reproduced=0`），评审者却只拿到 confirm 目录，首走已走绿的 J1/J11/J12 变得不可见，五条评分轴被一条 journey 定成 mean 2.0、PR #467 被退回（`359a1a69`）；证据改成按 journey 取并集后，flaked journey 的首走截图与所有首走 hardFail 行仍不算证据。
2026-11-25 再次出现：#712 因 `ui/src/design/tailwind.test.ts` 被退回 rework（3 次中的第 2 次），真因是主机 load ~370、gate 日志里有 `[vitest-pool]: Failed to start forks worker`，同时还有十个无关文件失败；`9f2812cf`（#723）把带 pool 报错的日志判为机械性失败、重跑一次。
2026-11-25 再次出现：合并 gate 里 mobile-rn 的 jest 与 21 个 job 同机并跑，5 s 默认单测超时在负载下到期而同一棵树单独跑全绿，当天三份 merge 日志（lessons-20261124、journeys-seed-j1j5j7、fill-story-rows）因此被退回；`7a3f56a1`（#736）把 `jest.testTimeout` 设为 20000 并用 mutant 钉住。

2026-11-30 再次出现：#906 的 docs-only gate 在高负载下只超时，却被按 QUALITY 计返工；`b5fab7ac` 把精确归一化 timeout 行改判为机械重跑。

为什么没拦住：确认器按想象中的日志格式写解析，没有拿真实的失败行样本验证；“能确认”被实现成“能解析一种前缀”，其余形态静默落回计费路径；负向用例只覆盖了能被解析的那一种。

规则：任何“先确认再计费”的判据，上线前把真实日志里的每一种失败行形态各跑一遍；解析不了的形态要显式列出并 fail closed，不能静默按旧路径计费；每新增一种证据格式，同时补一条“这种格式能否被确认”的用例。

证据：`8e23d244`（#302）、`9d03f1b5`（#332）（2026-11-18）

## 2026-11-19 · 改到受版本控制的文件或生成物时，恢复要挂满退出与信号路径
seen: 1

发生了什么：`--walk-once` 备份受版本控制的 `web/dist/index.html`，却只从 EXIT trap 恢复；watchdog 的 TERM、关闭终端的 HUP、Ctrl-C 的 INT 都会跳过它，mutant 入口留在树里并指向一个被 gitignore 的 chunk，进程还以原始 -15/-1/-2 而不是 143/129/130 退出。`25dc3d81` 把清理抽成 `restore_dist`、备份改成 temp + mv，并把恢复挂到 EXIT/TERM/HUP/INT，用 `--trap-check` 回放信号窗口。同一天 `e1b0aa13` 补上“看门狗终止 runner 时恢复 mutant”，否则被杀的变异体会留在文件里。

为什么没拦住：只测了正常退出，全绿；信号路径既没有测试也没有统一清理入口，每个工具各写自己的 trap，把 EXIT 当成“总会执行”。

规则：任何会改动受版本控制文件的工具，先做原子备份（temp + mv），把恢复同时挂在 EXIT 与 TERM/HUP/INT；测试用信号回放窗口，断言文件逐字节恢复、临时目录为空、退出码是 128+signal；只测正常退出不算验证。

证据：`25dc3d81`（#344）、`e1b0aa13`（#338）（2026-11-19）

## 2026-11-19 · 调度与健康判据读瞬时状态，不读累积计数或代理指标
seen: 1

发生了什么：备用 lane 的门槛用 `swap used` 判断内存压力，而 macOS 在压力过去后仍保留已换出的页——它是累积高水位。2026-11-19 机器读到 2,706 MB used，同时 `kern.memorystatus_vm_pressure_level` 是 1（正常）、可回收约 5.9 GB；从上一晚起每一条第二 lane 的 claim 都被拒。`1505de69` 改为按 warning 及以上的 VM pressure 与真实 swap-free headroom（< 512 MB）判断，`lanes.py status` 同时打印 `vm_pressure` 与 `swap_free_mb`。

为什么没拦住：指标名字读起来就是“内存压力”，没人验证它是不是瞬时值；拒绝是静默的（只是不派工），日志分不清“真压力大”和“读错了量”。

规则：调度与健康判据只读瞬时状态（pressure level、真实 headroom），累积计数器与代理值只用于展示；上线前在一个“历史高水位但当前正常”的样本上验证不会误拒；拒绝时打印用的是哪个读数。

证据：`1505de69`（#350，2026-11-19）

## 2026-11-19 · 扫描目录要容忍条目在列举与读取之间消失
seen: 1

发生了什么：`autofill` 用 `os.path.getmtime` 给 `state/sendback/*.md` 排序，而 `merge.sh` 同时把已落地的 sendback 归档进 `sendback/done/`。一个文件在 glob 与 stat 之间消失就抛 FileNotFoundError，python 非零退出，`done < <(sendbacks_by_age)` 进程替换什么也不产出，这一轮便宣称没有 rework——所有排队 sendback 都丢了一个 pulse，不只是消失的那一个（`efab74f2`）。

为什么没拦住：排序假设列举到的路径在 stat 时仍然存在；进程替换把子进程失败折叠成空输出，而下游把“空”读成“没有工作”，两者无法区分。

规则：扫描—排序—读取的批处理逐条 stat，ENOENT 只跳过该条，其余条目照常输出且整轮退出 0；扫描失败与扫描为空必须可区分（打印 scanned/failed 计数），并用确定性 seam 覆盖“列举之后被移走”的条目。

证据：`efab74f2`（#402）（2026-11-19）

## 2026-11-20 · 变体工具类要在编译产物里断言有规则，安全区用注入值量
seen: 1

发生了什么：`pt-safe` 是 `@layer utilities` 里的普通类，不是 Tailwind 的 `@utility`，所以 `md:pt-safe`（壳层根）与 `max-md:pt-safe`（三个早退状态、重连横条）都不产出任何 CSS；768–1023 的 iPad 段与 restoring / load error / not found 三个状态渲染在状态栏下面，而所有类名字符串测试都是绿的（构建产物里 `.md\:pt-safe`/`.max-md\:pt-safe` 从 0 条选择器变成各 1 条）。`40b7c77e` 另外证明：无头 Chrome 报 `env(safe-area-inset-top)=0`，之前几次都复现不了；CDP 注入 59px 后才看到面板首行从 y=0 起、44×44 关闭按钮在状态栏下不可点（注入后 header top 0→59，关闭按钮 y=67..111）。`f3a2258d` 把 `pt-safe` 改成顶层 `@utility`，`topInset` 套件编译真实样式表与真实配置，对树里用到的每个 `*pt-safe` token 断言生成规则；复核还抓出注释里“md 以上由 `md:pt-safe` 花掉 inset”的假不变量，改成实测事实并让守卫拒绝任何 `pt-safe` 变体。

为什么没拦住：测试断言类名在不在 JSX 里，没有断言构建后的 CSS 有对应选择器；自定义类放在 `@layer utilities` 对裸类名有效，对变体静默失效。安全区在无头环境恒为 0，“没看到问题”被当成“没有问题”。

规则：任何经变体（`md:`、`max-md:` 或任意断点）使用的自定义工具类，必须在构建后的 CSS 里断言目标选择器存在，类名断言不算验证；安全区/刘海这类环境值用 CDP 注入真实数值（如 top=59、bottom=34）再量首个可交互元素的位置与命中，并证明关闭/返回控件可达。

证据：`f3a2258d`（#414）、`40b7c77e`（#412）（2026-11-20）

## 2026-11-20 · 测试要等它断言的事件，不用睡眠或读一次赌时序
seen: 2

发生了什么：同一批里四处：`TestNodeChannelRecordsDeviceAndAgents` 在 `awaitDevice` 返回后立刻读 `conns.Connected`，而注册行先写、socket 后挂，2026-11-20 两次 CI 假红（#473 13:27Z、#483 16:15Z，`83ce5d9a`）；`TestAWorkspaceFailureReportsThePromptsItCouldNotDeliver` 等到 `StatusFailed` 就读一次事件，而报告在 `finishRun` 之后写，本机 1/30、CI 2/2 假红（`879150d4`）；J6 走查在 `/api/agents` 回答前数选项，负载下 0.6–1.6 s 的目录让两条计数读到 0，六条下游行为未改的 PR 行变红（`46af34ad`）；排队 prompt 测试靠 80 ms 运行时长赌 adapter 已启动（`a102ac14`）。随后 `a8b74835` 把“不用 sleep 当同步、改过的 Go 测试跑 `-count=5 -race`”写进 worker/reviewer 契约。
2026-11-26 再次出现：claim 重试钳制用例用 `[ "$elapsed" -lt 10 ]` 计时整个交接，负载下诚实地超过 10 s 就假红；第一次返工改读 lane 自己的 attempt 记录，但 12 s 看门狗仍会把慢交接杀掉判红，且把任何非零退出都报成超时，第二个提交才把看门狗放到 60 s 并拆开两种裁决（`5988486c`，#765）。

为什么没拦住：这些断言都在“状态翻转”之后读一次，而产品保证的只是“最终会出现”，不是“翻转时已经在”；测试没有等它真正断言的那个信号（channel 挂上、报告落地、目录到达、adapter 启动），窗口小的时候本机偶发，负载一上来就必现。

规则：测试只等它断言的那个事件（有界 helper：channel 连接、报告出现、目录包含目标项、启动信号），不用 sleep 或短运行时长当同步；等待要有超时并说明等的是什么；改并发/调度相关测试后跑 `-count=5 -race`；评审把“依赖调度顺序的绿”当 major，并要求指出它靠什么变红。

证据：`83ce5d9a`、`879150d4`、`46af34ad`、`a102ac14`（2026-11-20）、`a8b74835`（2026-11-21）

## 2026-11-20 · 读取失败不是空结果，不可读必须 fail closed 或显示失败态
seen: 2

发生了什么：三处把“读不到”折叠成“没有”：红线路径清单缺失或不可读时 `grep` 退出 2 被当成“没有红线路径”，CORS/依赖/迁移/认证 PR 会被放行（`379a123e`）；`--status` 的 behind/ahead 空对通过合并的十六进制守卫，打印 `at origin/main (<sha>)` 的假健康（`12814263`）；设置页的默认 agent 目录读失败时只渲染一个启用状态的 Auto 单选项并永远停在那里，可能用一个从未到达的目录覆盖已存默认值（`370a20af`）。
2026-11-29 再次出现：#880 初版只匹配 `gh` 输出里的 `MERGED`，`gh` 非零退出或超时也可能被当成已合并证明；修复把退出码纳入裁决并给读取加独立上限（`e9964513`）。

为什么没拦住：空、缺失、不可读、尚未返回在代码里都变成同一个假值（空字符串、空列表、默认项）；这些路径没有“失败”分支，测试也只覆盖成功读取。

规则：每次读取显式区分 loading / ready / failed / empty；gate 类判据不可读时 fail closed（HOLD/报错），UI 显示失败态与一个重试动作并保留上次好数据，选择器在 loading 时禁用；测试覆盖“文件缺失/不可读/请求失败”的负例。（与 2026-11-19「扫描目录要容忍条目在列举与读取之间消失」同源：失败不能折叠成空。）

证据：`379a123e`（2026-11-21）、`12814263`、`370a20af`（2026-11-20）

## 2026-11-20 · 同一判据只留一份实现，复制出来的副本会各自长洞
seen: 4

发生了什么：压缩交接记录的分类规则在实时解析与磁盘导入里各写一份，ACP 修复（#405）只补了一处，另一处仍把 20 KB 的提供方段落当成用户或 Kin 说的话显示在时间线里（`e91065e6`）；红线路径清单在三个调用点各抄一份，新增 `cors.go`/`secure.go` 时哪份都没登记，权限边界 PR 可以被验证并自动合入（`379a123e`）。
2026-11-23 再次出现：#656 的会话列表 key 表与 `phoneNavigation.ts` 的 `LIST_STATE_KEYS` 各写一份，后者漏掉 `?project=`，返回链接丢掉筛选；修法把 key 表收敛成一份并加一条“清单含全部成员”的断言（`79a77832`）。
2026-11-29 再次出现：#881 的 Codex worker 家族排除只接在 reviewer-alt，escalation 与 agy-limited UX reviewer 仍可能选同族模型复审同族 worker；修复把同一份排除判据应用到所有强评审入口（`4ce135a8`）。

2026-11-30 再次出现：评审 stamp 与结果路径各自截取 verdict，prompt echo 里较早的 FAIL 压过最终 PASS；`fe33f91a` 才把“取最后一次 verdict”的判据收回共享实现。

为什么没拦住：判据按“用得到的地方”复制，修复时只改眼前那份；两份实现没有共享测试，改了一处另一处仍然全绿。

规则：一个分类/清单/判据只保留一份实现（函数、常量或数据文件），所有调用点引用它；复制过的清单在合并前收敛成一份并加一条“清单含全部成员”的断言；修其中一处时先 grep 同名规则的所有副本。

证据：`e91065e6`（2026-11-20）、`379a123e`（2026-11-21）

## 2026-11-20 · 调度意图要在 claim 处机械执行，所有入口回答同一问题
seen: 2

发生了什么：三处同形：director 提示词写着“把 lane 留给 autofill”，但散文输给时钟——merge 在 09:03/09:05 写下两个 sendback，director 在 09:06 把两条 lane 都认领给新切片，autofill 只能打印 “no idle lane for rework”，两个开放 PR 多等 40 分钟（`1ce227f7`）；`lanes.py idle` 在冷启动时只在已有 worker 的路径上查备用 lane 门槛，于是它打印两条 lane、`claim` 随后以 “spare lane held” 拒绝，白烧一个派工槽（`0da63a2b`）；pulse 在到达 `lane.sh autofill` 之前就因八分钟 `last_fill` debounce 退出，模型无关的 rework 被一起延迟，拒绝到下一次验证 p50 11 分钟、p90 31 分钟，最近 24 个合入 PR 有 20 个需要 rework（`2e962351`）。
2026-11-23 再次出现：#643 的 `uxcooldown` 由 merge.sh 写出，却没有任何读回，同一 PR 每轮都被重新派给 verifier；修法让 dispatch 循环、slot_yield 候选集与批量成形共用 `ux_cooldown_skip()`，并在注释里写明“一个入口不是另一个的守卫”（`1bd8e4a4`）。#635 把 slot 规则收进 `slot_claim()`，dispatcher 与 `--slot-select-check` 共用，并把 yield 候选集改成复用 dispatcher 自己的 pre-slot 判据，避免被稍后跳过的大 PR 顶掉小 PR 的最后一个槽（`c194d846`）。

为什么没拦住：调度不变量写在提示词、日志或两个各自实现的判据里，没有一个共同的机械入口；节流把确定性步骤和模型步骤绑在一起；两个入口对同一状态给出不同答案时没有测试。

规则：每条调度不变量（未认领返工优先、保留最后一条 lane、节流只抑制模型步骤）由一个纯函数/判据实现，`idle`、`claim`、`autofill`、debounce 共用它；节流只作用于它要抑制的那一步，确定性步骤照常执行；测试断言两个入口对同一状态给出同一答案，并覆盖冷启动与“已有活跃 lane”两种路径。

证据：`1ce227f7`、`0da63a2b`、`2e962351`（2026-11-20）

## 2026-11-21 · 按“第一个”选元素或资源会被新增项打破，按身份选并断言
seen: 2

发生了什么：`#482` 把 `boot-guard.js` 放到 `<head>` 的第一个 module script 之后，两处“取第一个”同时失效：控制台版本监视把 guard 当成入口 chunk，`checkConsoleVersion()` 永远返回 skipped，陈旧控制台自动重载被静默关掉（`57abd128`）；smoke 的严格资源检查取第一个 `/assets/*.js`，1.8 kB 的 guard 返回 200，缺失的 1.9 MB 入口 chunk 仍然通过，gate 对一个起不来的控制台保持绿色（`ed9c707f`）。

2026-11-30 再次出现：dogfood F5 的 CSS selector 取 `.first()`，点中隐藏的浮动审批副本而不是可见 focused card；`1cafa47b` 改成枚举匹配并按可见性/身份选择。

为什么没拦住：两处都把“文档里的第一个”当成“我要的那个”，而新增一个更靠前的元素不会让任何测试变红；入口 chunk 的身份是可推导的（`index-<hash>.js` 前缀、Vite manifest），代码却用了位置。

规则：从 DOM 或构建产物里挑资源时按身份选（前缀、属性、manifest 条目），不按“第一个”；新增会改变顺序的元素或脚本时，先找遍所有 first-of-type 消费者；选择器本身要有源码级断言，另加一条“前面多一个同类元素仍选对”的用例。

证据：`57abd128`、`ed9c707f`（2026-11-21）

## 2026-11-21 · 同一设置有多份发货副本时，守卫要读全部副本并把不一致当失败
seen: 1

发生了什么：NAS worker 容器的 `ANTHROPIC_DEFAULT_OPUS_MODEL` 是 `kimi-k3.1-pro`，而 Mac 与 box 车道都把 opus 解析到 DeepSeek；ROUTING.md（CEO 2026-11-17）规定 worker/rework/director/fill/planner/dream 都不得落到 Kimi，只有 advisor 用显式 `--model` 才允许。六天没人发现，因为这个值只在请求 opus 类时生效、Kimi 支出一直是 ¥0，也没有测试读这个文件。`350f562a`（#548）一个 PR 修了三轮才收敛：先改 `nas/compose/claude-settings.json`；随后发现 `nas-lane.sh` 每次启动都用 `nas/nas-side/claude-settings.json` 覆盖 `$HOME/.claude/settings.json`，nas-side 永远赢；再发现两份文件里还有 `modelOverrides` 把 `claude-opus-5-5` 映射到 Kimi，只读 env 的守卫看不到；最后发现 `nas-lane.sh` 还会 source `/opt/rsi/claude-env.sh`，第三份副本也能决定映射。守卫现在读三个主机共五个 pin，任一写成 Kimi、主机之间不一致或 pin 缺失都失败，并为 NAS 的三份副本各配了 mutant。

为什么没拦住：同一个生效值在发货链路上有多份副本，谁生效由启动时的拷贝与 source 顺序决定，而不是由“最新改的那份”决定；守卫只读了 Mac 与 box 的副本，NAS 的没读，于是“改了一处”与“全部一致”都不是绿色能区分的。值不在任何测试里出现，六天里所有 gate 都对它无话可说。

规则：一个设置在发货链路上有多份副本（不同主机、不同配置文件、env 与 overrides）时，先按启动脚本的拷贝与 source 顺序找出真正生效的那份，把全部副本列成清单；守卫读取全部副本，把“与约定值不一致”“副本之间不一致”“副本缺失”都判失败，每份副本至少一个 mutant 证明它会红；只改其中一份不算修完。

证据：`350f562a`（#548，2026-11-21）

## 2026-11-21 · 删除要有清单闸门，合并会把删掉的东西带回来
seen: 1

发生了什么：2026-11-10 的审计删掉了旧的 `/inbox`、`/approvals` 两个面和背后的辅助文件；后来一次合并把八个文件（1,090 行）带了回来，所有检查保持全绿，因为没有任何东西盯着“已被删除的路径不该再存在”。路由仍重定向到 `/sessions`，死代码就这样留在树里。`b4bc72f7`（#547）重新删除，并补上缺失的闸门：`scripts/removed-surfaces.txt` 记录八个被删路径，`scripts/check-removed-surfaces.py` 在任一文件、目录或符号链接重新出现时失败，清单缺失、为空或格式不对时 fail closed；`check-removed-surfaces.test.py` 先证明检查器会失败，`check.sh` 每次跑这个 job，merge deny-list 也点名这些脚本，移动后要重新过 gate。

为什么没拦住：删除是一次性动作，没有留下任何持久记录；合并会把旧分支的整棵树带回来，而“文件存在”对所有现存检查来说都是正常状态。人们记得“新增要接线”，没有对应的“删除要留清单”。

规则：删除一个面、模块或一批文件时，在同一个提交里把路径写进一份受版本控制的删除清单，并让 gate 每次检查这些路径不再以文件、目录或符号链接存在；检查器本身要有“清单坏掉必须红”的测试，清单脚本进 merge deny-list，防止被移动后失去覆盖。清单只增不删；确需恢复的路径先从清单移除并在提交正文写明理由。

证据：`b4bc72f7`（#547，2026-11-21）

## 2026-11-21 · 可能重叠的定时轮次要在动作前拿锁，锁要辨死活主并在每条退出路径释放
seen: 2

发生了什么：两个 CEO patrol 可以相隔几十秒都通过 release-check，彼此都没看到锁，于是都可能重启 live 节点并改写 `state/last_release`；2026-11-21 实际观察到重叠（18:10 那轮还在写，18:55 那轮已经开始）。`9868c8a0`（#544）让 `release.sh` 在 gate 之前取 `state/.release.lock`（mkdir + pid）：活着的 pid 直接以 exit 0 拒绝并说明“nothing shipped”；死 pid 视为崩溃残留并清除；EXIT trap 在成功、HOLD 与中止时都删锁，Hub 阶段的 trap 改为链上这个清理而不是替换它；dry run 不取锁。`test-release.sh` 覆盖持锁跳过、陈旧 pid 清除、HOLD、成功与中止都不留锁。
2026-11-28 再次出现：CEO 手动启动 `ingest-nas.sh` 后 16 秒，20 分钟 pulse 又启动同一 slug 的第二个 ingest；两个进程都 fetch/claim 同一份 NAS 结果并进入 full Vitest + tsc 的自检路径，重复进程组被人手工终止。#853 在第一次远端 fetch 前取 `state/nas/.ingest.lock`，活 pid 跳过、死 pid 原子回收，EXIT trap 同时释放 ingest 与 slug 锁（`051101ac`）。

为什么没拦住：调度按“上一轮应该已经结束”假设串行，没有任何机械互斥；“通过 gate”与“可以动 live 状态”被当成同一件事，而 gate 本身不是原子区。清理只挂在正常路径上时，一次中止就会留下永久锁。

规则：任何会改共享 live 状态（重启节点、写发布记录）的定时轮次，先在动作前取一把带 pid 的锁；活 pid 拒绝并以成功码退出（“这轮什么都没做”），死 pid 视为残留并清除；锁的释放在 EXIT 与所有早退/HOLD/中止路径上都执行，外层 trap 只链上清理、不替换它；干跑不取锁。测试覆盖持锁、陈旧锁、成功、HOLD、中止五条路径，并断言结束时锁不存在。

证据：`9868c8a0`（#544，2026-11-21）

## 2026-11-21 · 排除项要精确到真正要排除的身份，前缀会连坐同族
seen: 2

发生了什么：merge lane 的选择器跳过所有以 `rsi/dream-` 开头的 head，本意只是跳过 DREAM 自己的文档分支 `rsi/dream-<date>`（历史上两种拼法 `rsi/dream-2026-11-19`、`rsi/dream-20261121`）。PR #535（head `rsi/dream-phone-line`，DREAM 夜报的电话行）带着绿色 CI、`mergeStateStatus=CLEAN` 在队列里躺了 2.5 小时，`cycles.log` 一条记录都没有——它不是排队，是不可见；与 #392 的 `rsi/ceo-ok-marker` 同一形状。`2d98f69e`（#540）把排除收窄到两种日期拼法，放在唯一的共享判据里；三个用例分别固定“两种日期分支仍跳过”和“`rsi/dream-phone-line` 被选中”，三个新 mutant 加上两个既有 mutant 全红，`shared-predicate-wired` 还拒绝任一读取方重新内联 `rsi/dream-` 前缀。
2026-12-01 再次出现：`stamp_review` 把宽匹配 `*volcengine*` 排在强评审模型之前，同样经火山网关的 Kimi 强评审被记成 DeepSeek 结论；#941 把强评审分支提到前面（`f02e016f`）。

为什么没拦住：排除规则按“这个族看起来都像 DREAM 的”来写，而不是按 DREAM 分支的真实身份；被误排除的 PR 不进任何队列、不产生日志，绿色 CI 与干净的 merge 状态反而让它看起来一切正常。

规则：选择/排除规则要按对象真正要匹配的身份写（精确前缀加日期形态），不用一个更宽的族前缀；排除清单必须同时有“该排除的仍被排除”和“同族但不同身份的会被选中”两类用例，每个读取方引用同一份判据，并有一条接线断言拒绝重新内联；被排除的对象要在日志里可见（原因与计数），静默跳过视为缺陷。

证据：`2d98f69e`（#540，2026-11-21）

## 2026-11-22 · 可选步骤的“不在”要等一个有界宽限，瞬时零计数只能记未定
seen: 1

发生了什么：J14/mac 与 J14/phone 的“展开全部”折叠在列表还在渲染时 locator count 为 0，走查当场把它记成 skipped——“这个控件不在这里”；下一步随后为一行已经出现的行等了 15 秒。绿色走查少跑了步骤，是一份假声明（Watch 62）。`72d78646`（#606）给两个可选入口（click|hover|fill|enabled|focus 与 send）加了一个 1500 ms 的有界宽限：轮询 `count()`/`first().isVisible()`、每次探测都 catch，返回 visible / hidden / absent 与实测耗时，日志记下耗时；visible 落回正常步骤，required 步骤仍立即失败，matched-but-invisible 仍判“不在本页”。六个 hermetic 用例、一个真实 Chrome fixture（折叠在 1200 ms 后出现）与八个 mutant 全红。

为什么没拦住：可选步骤的“没有”被实现成一次计数为零；页面绘制与 locator 查询之间没有等待，绿色把“还没画出来”写成“不存在”。

规则：任何把“不存在/不在本页”写成结论的探针，先在一个有界宽限内轮询它断言的事件（可见、计数 > 0），并记录实测耗时；宽限用尽才记 absent，absent 与 hidden 要分开；required 路径不享受宽限；用“延迟出现”的真实 fixture 与 mutant 证明每条分支。

证据：`72d78646`（#606，2026-11-23）

## 2026-11-22 · 失败判定要把命令的真实输出留在盘上，首次证据不被后来的绿色覆盖
seen: 1

发生了什么：lane 拒绝 handoff 一个已完成的分支时，把 verdict 压成一句被截断的 note，读者分不清真红、慢命令还是截断，只能手工重跑 lane 的 seam；2026-11-23 一次交付被拖了约 40 分钟，同样的取证连续做了三天。`44cb4ac9`（#602）让 `claim_check.py` 的不匹配路径带上命令退出码与有界尾部输出，`lane.sh` 在 finish failed 前把完整 verdict 写到 `state/lanes/<n>.claim.txt` 并在 note 里点名；只有失败分支写，后来的绿色 handoff 不会覆盖第一次的证据。四个 hermetic 用例（保留真实输出、限制在 16 KiB、绿色重跑不改首次证据、源码钉）加一个删掉写入的 mutant。

为什么没拦住：verdict 被当成给人看的一句话，而不是可复查的证据；截断发生在唯一消费者之前，也没有任何地方保存原始输出。

规则：任何失败/拒绝判定都把命令的退出码与有界尾部输出写到盘上，note 只带路径与摘要；只在失败分支写，后一次成功不得覆盖第一次的证据；测试覆盖“真实输出保留”“超长有界截断”“绿色重跑不改写”“删掉写入必须红”。（与 2026-11-16「gate 日志要留下失败测试的名字」同源：要再读的判定先留下原始标识。）

证据：`44cb4ac9`（#602，2026-11-23）

---

## 升级记录

| 规则 | seen | 去处 |
|---|---|---|
| 快捷键属于最靠近它的那个面 | 6 | 已升级为 `TASTE.md` 规则 16；2026-11-30 `5d6c8358` 再次命中（portal 后 owning sheet 不计入 Escape 可达范围）；2026-12-02 `19bf618f` 再次命中（第二层开着时 ×/拖拽/Android back 未先消费最上层） |
| 点击在 jsdom 里到不了按钮 | 1 | 未升级；已写进 KIN-CONTINUE-001 / KIN-START-001 的验收表 |
| 给用户看的错误只能是提供方自己的话 | 1 | 未升级；已写进 KIN-CONTINUE-001 的 Do not |
| 一次性焦点标记要在落点消费 | 3 | AGENTS.md「Agent best practices」第 27 条；2026-10-31、2026-11-20、2026-11-30 三个日期已满；`9567f6ba` 已删掉迟到的重置 effect，`3c30ffda` 已让通知 reveal 等线程 settled 后再消费；仍需一条能复现“落点后迟到更新不得抢焦点”的回归测试，本轮不改代码 |
| 弹出层的焦点要等它真的挂载 | 1 | 未升级；三处已有回归测试 |
| 测试只证明元素在，不证明行为发生 | 5 | AGENTS.md「Agent best practices」第 21 条；2026-10-31、2026-11-11、2026-11-28 三个日期已满；`2aee7464` 已把 no-op 判据写进 worker/cloud/reviewer 契约；仍需一条能复现“生产路径 no-op 时行为测试必须红”的通用回归测试，本轮不改代码 |
| 验收探针只能把本次受邀回合自己的输出算作证据 | 1 | 未升级；28 个 mutant 在 `probe/kin-probe-w4b/mutants.json` |
| 改到 iOS 壳层就在合并前编译一次 Release | 1 | 未升级；下次改 `mobile/ios/` 时按此执行 |
| 新模块要在同一个提交里进 gate 的模块清单 | 4 | AGENTS.md「Agent best practices」第 12 条；`test-wiring.sh` 已能枚举未接线的 `*_test.py`；#651 的新 UX 测试文件与 #635 的 check.sh 接线各补了 mutant manifest 条目；仍需一条能复现“未接线套件必须红”的回归测试，本轮不改代码 |
| 新增凭证表要在同一个提交里进导出排除清单 | 2 | 未升级；restore 已补 `credentialFreeTables` 与逐表红测，下一次新增凭证表仍按同一清单办 |
| 绑定密钥只存服务端，不让它经过浏览器或提供方往返 | 1 | 未升级；`726eb318` 已把 key 收进服务端 pending 状态，下一次新增回调参数先问“它在谁手里” |
| 改原生壳层配置后，在模拟器里冷启动走一次真实路径 | 1 | 未升级；下一次改 `mobile/` 时在模拟器冷启动并走一次运行时 URL |
| 异步回调按发起流程归属，不属于本流程的回调不能结束它 | 7 | AGENTS.md「Agent best practices」第 11 条；`620e94a1` 已把 sendback 绑定到受审 SHA；仍需一个能复现该规则的回归测试（两个并发流程 + 一个迟到回答），本轮不改代码；RN 线程模型与用量读取的同类缺口已由 `82409ace`/`b79c0511`/`a3a5ae2d` 修好并各配红测；2026-11-30 `3c30ffda` 再次命中（异 task 的 pending snapshot 不得结算本 task 的 reveal） |
| 连接断了不等于工作结束 | 1 | 未升级；ADR 0022 已补重连宽限（现 5 分钟）与 `turn.resume`，下一次改控制通道先跑拔 socket 的端到端测试 |
| 长任务的 ctx 必须由守护进程持有 | 1 | 未升级；`internal/server/node.go` 已显式命名 `frameCtx`，下一次加长任务回调按此自查 |
| 浮层按实测视口摆放，390px 下逐个验证 | 1 | 未升级；先修 issue #1/#3，再补一条 390px 的几何测试 |
| YOLO 会话的首轮不能是只读 plan 轮 | 2 | 未升级；首轮已补 Create→首轮的端到端断言，worker 轮已按同一裁决修好并补红测（`c84d9da0`）；下一次新增权限模式×工作区组合先写这条测试 |
| iPad 是桌面宽度、手指和无 Shift 软键盘，三种形态各验证一遍 | 6 | AGENTS.md「Agent best practices」第 16 条；`77ede76f` 已改按 `pointer: coarse`，`f938f290`/`76f047fc`/`f5fa2097` 把 820 粗指针下的封面 chip、列表列与消息操作补到 44×44 并各配 mutant；仍需一条能复现“≥768 粗指针控件必须 44×44”的回归测试，本轮不改代码；2026-11-24 `e26ce2ce`（#685 Menu 的 `max-sm:` 地板）与 `266ea80d`（#692 routines chip 与设置标签）已改读 `useCoarsePointer()` 并各配 mutant，同类控件仍要按 820 粗指针逐个量；2026-11-25 `bed4f956`（#731 用量 sheet 在 768–1599 被 `md:hidden` 吃掉）已在 md 以上改用 dialog 形态。 |
| 超时预算按有界输入的上限和链路推算，不按一次本机测量 | 3 | AGENTS.md「Agent best practices」第 30 条；2026-11-09、2026-11-23、2026-12-03 三个日期已满；仍需一条能复现“超时预算未按上限输入与最慢链路推算必须失败”的回归测试，本轮不改代码；`queryTimeout` 已按 provider 实测重算，#647 已把共享面走查上限改成 2700s，#989 已把冷启动 simctl 上限抬到 180s |
| 两路 feed 合并同一实体时用稳定身份键，不用 cwd 或标题 | 1 | 未升级；`phoneSessionBuckets` 已按 (device, ref) 去重，下一次合并 feed 先找 ADR 身份键 |
| 同一个到期时间存两处时，续期要在同一响应里重发 | 1 | 未升级；cookie 已随续期重发，下一次加滑动过期先列出所有副本 |
| 新 gate、测试和守卫先在它该拦的失败上红一次 | 6 | AGENTS.md「Agent best practices」第 25 条；2026-11-09、2026-11-24、2026-11-29 三个日期已满；仍需一条能复现“新闸门/测试未先在真实失败上变红就必须失败”的回归测试，本轮不改代码；`7f38588e`/`a3a5ae2d` 已补对应用例；2026-11-30 `ff3ea4f3` 再次命中（diff-keyed guard 初版没有会红的生产形用例）；2026-12-01 `589ef02a` 再次命中（整份合同上的断言让局部回退保持绿）；2026-12-03 `c4ecd456` 再次命中（landscape 只测 dry-run、焦点裁剪缺 mutant） |
| 读一页历史的成本要在最大的真实目录上按页测量 | 2 | 未升级；`dec1f83b` 已把 125MB 尾页从 6.8s 降到 0.10s，下一次读路径改动先量最大文件与公网链路 |
| 跨机链路按可达路径选择，不把一个固定 URL 当成唯一入口 | 1 | 未升级；`349a8212` 已把节点改到局域网并记录候选方案，下一次做 Hub 连接轮次先实现有序候选与真实路径测量 |
| 一个 URL 参数只归一个功能所有，一次性深链按值应用 | 1 | 未升级；`SessionList` 已独占 `search/status/scope`，`/new` 的深链已按值应用；下一次新增 URL 状态先列参数归属 |
| 后台刷新、重连和失败回执不能覆盖用户正在写的内容 | 2 | 未升级；`0dfef1c9` 已在设置页补“保存只采纳请求带上的字段”，下一次新增后台读/保存先写“编辑中来一次，文本与基线不变”的测试 |
| 判断“上面还开着一层”要看那一层自己的状态，不用 role 或宿主推断 | 1 | 未升级；下一次给 `Sheet` 加内容列表先补“只开这一层时 Escape 能关”的测试 |
| 重画评审页的帧要换文件名，按 1100 与 390 打开页面本身 | 1 | 未升级；下一次替换帧或截图先换名，再在两个宽度看整页 |
| CI 会跑的格式检查必须先出现在本地 gate | 2 | 未升级；`3f6fafee` 已补 changed-file Prettier；2026-11-26 `bea7329e` 再次命中（NAS 交接自检不跑 CI 已有的 mobile-rn tsc+jest） |
| 串行检查的退出码要逐个传递，不能由最后一条覆盖 | 1 | 未升级；`1f630884` 已执行生产 job 的失败组合 |
| AST 与 ESLint 守卫要验证语言绑定和真实配置语义 | 2 | 未升级；`568d7117` 已补四条红测，下一次新规则先列旁路；`dda89ae6` 已让 RN 的 DOM 扫描按绑定解析，并配四个 mutant，下一次写标识符扫描先列「同名但非全局」的旁路。 |
| 合入必须改变树 | 1 | 未升级；`merge.sh` 需补 changedFiles > 0 断言，空 PR 关闭不合 |
| 同一份交付只投递一次，认领随落库一起释放 | 8 | AGENTS.md「Agent best practices」第 14 条；`43ed7134` 已让 `claim`/`cloud-claim` 先读 `merged.log`，`83aa0cda` 已让写 sendback 前重读 live PR 状态；#633 已让 autofill 归档 head 更新的 stale sendback；2026-11-28 `d56de243` 已补 drain/verifier 共享锁与 intent 写失败不得合并的生产路径回归；仍需一条能复现“已落库条目再次被认领必须拒绝”的端到端回归测试，本轮不改代码；2026-12-01 `641d6bf9` 再次命中（认领写库失败仍投递） |
| 循环脚本安装要么整份要么不装 | 2 | 未升级；`node-stamp.sh` 已按整份恢复，`1ff7749b` 已在 `common.sh` 自愈可执行位；下一次安装脚本先断言存在性、语法与可执行位 |
| gate 日志要留下失败测试的名字 | 1 | 未升级；`gate.sh` `step()` 已保留 FAIL 标识，下一次改日志先验分类器 |
| 判断证据缺失要列目录，不要猜文件名 | 1 | 未升级；`rsi/roles/reviewer.md` 已写抗体 |
| 空转要留原因和解封条件 | 1 | 未升级；`launchd-pulse.log` 连续 18 次空转，待补计数与 STATUS 行 |
| 以路径为键的界面状态必须带机器维度，归属未证实按远端处理 | 1 | 未升级；手机项目桶已带 deviceId，下一次新增按路径读写的状态先问“哪台机器”，并写同路径双机测试 |
| 发布流水线在第一个真 tag 之前先整条跑通一次 | 1 | 未升级；下一次改 `.github/workflows/` 先用预发布 tag 或 `workflow_dispatch` 跑通，并核对 `--version` 与 tag 一致 |
| 列表响应按列表要用的字段投影，并在真实数据量上对着链路上限断言 | 1 | 未升级；`987d5788` 已给 routines 分页读加 summary 投影，下一次新增列表先把同一实体的所有读路径列出来并对 relay 上限断言 |
| 合并或变基的结果当成一次新改动，提交前重跑 gate | 5 | AGENTS.md「Agent best practices」第 20 条；2026-11-15、2026-11-22、2026-11-25 三个日期已满；`11ad6921` 已让 release 合并先证明再提交，`b13c5b1c` 补了合入 #747 后的 fixture；仍需一条能复现“合并树未重跑 tsc/测试就不得推送”的回归测试，本轮不改代码；2026-11-30 `dd6b319a` 再次命中（merge resolution 覆盖掉既有 mutant 条目） |
| 限流与额度只看结构化错误，不读正文 | 2 | 未升级；`note_agy_limit()` 只认结构化错误，`1444792c` 已让压缩状态按协议字段落定，回归用例在 `rsi/runtime/tests/`；下一个状态先问“有没有结构化字段” |
| 走查选择器静默丢参数时，绿色不是证据 | 1 | 未升级；#429 `70e07458` 已 fail closed，下一次改选择器先跑空选择负例 |
| 等待面必须有一个说人话的终点 | 2 | 未升级；#423/#424 已补终态页与静态页测试，`10e695fb` 已让手动启动态的中英文都要求 reload；下一次新增等待面先写失败状态 |
| 忙标志不能顺手拒绝可排队的下一条消息 | 3 | 未升级；#430 `cc3f47aa` 已落地并带「收尾中发送→收尾后投递」测试，`0fd6239b` 已补编排回合的 settle 路径；第三次仍只跨 2 个日期，满 3 个日期再升级 |
| 类名字符串测试证明不了生成的规则 | 2 | 未升级；#414 `f3a2258d` 已带 390px 断言，下一次改 utility 先在构建产物里数规则 |
| 测量必须在 `origin/main` 的导出树上做 | 2 | 未升级；DREAM 夜报与 planner 卡已写抗体，下一次测量前先 `git archive` |
| 只读评审者的搜索要限定在 state 目录 | 7 | AGENTS.md「Agent best practices」第 13 条；`merge.sh` 的 `$RB` 与 codex 看门狗已就位，`4d08ce5f` 给产品侧链接兑换补了命名 deadline；仍需一条能复现“无界等待必然被信号终止”的回归测试，本轮不改代码；`9af7fe20` 已把 lane 推送重试的 push 与 ls-remote 包进 `with_timeout`；2026-12-01 `641d6bf9` 再次命中（产品侧原生模块加载无界） |
| 同一份共享文件一轮只能有一个写者 | 2 | 未升级；baseline / locale 的单写者规则已进 DECISIONS，第三次时进 AGENTS.md |
| 一个字段有多个展示副本时，改名要逐面接线并验证实时重绘 | 2 | 未升级；`taskDisplayTitle` 已收敛取名表达式，下一次新增可编辑字段先列展示副本并写“挂着时改名立即重绘”的测试；2026-12-02 `cf39b368`/`5b9e6f4e` 再次命中（新增 offline/unreachable 状态后，死流横幅、审批 dock、用量页与搜索等副本未同步接线） |
| 截断用户或 PR 文本要按字符边界，不按字节 | 1 | 未升级；三处截断已改 `iconv -c`，下一次切文本先加一条中英混排的边界用例 |
| 浮层盖住列表根页时，用真实指针点一次种子行 | 3 | AGENTS.md「Agent best practices」第 18 条；`panelPresence` 已让浮动卡在有面板时只留横条，并覆盖隐藏面板与列面板两种形态；#661 把让位收窄到手机 tab 根并用 768 走查重新量几何；仍需一条能复现“浮层不得盖住列表行、让位不得误伤侧栏”的回归测试，本轮不改代码 |
| `--no-build` 走查先校验 `index.html` 与 `assets/` 同源 | 2 | 未升级；`04fa6370` 已让可构建路径在不一致时重建，下一次复用 dist 前先断言入口 chunk 存在 |
| 仓库自带的冒烟要自己 pin 它需要的环境变量 | 2 | 未升级；`RSI_FAKE_SLOW_SECS` 已进 smoke，下一次加时间窗步骤先补 export 与完整旅程；2026-11-26 `4104bd1b` 再次命中（套件继承了 lane 的环境变量），套件已自行 unset |
| 新增可执行脚本必须以 100755 进 git | 2 | 未升级；#254 的脚本已修正，下一次新脚本用 `--chmod=+x` 并断言 `ls-files -s`；2026-11-26 `4104bd1b`（xcrun shim）再次命中，已让测试断言 git mode 并按 PATH 调用 |
| 同步/快进失败不得吞掉 | 4 | AGENTS.md「Agent best practices」第 23 条；2026-11-18、2026-11-20、2026-11-28 三个日期已满；`11b2980f` 已让 NAS fetch/clone 有界并拒绝吞失败；仍需一条能复现“同步失败不得被 `|| true` 吞掉”的回归测试，本轮不改代码 |
| 把一次失败计进 rework 之前，先在同一棵树上确认它能复现 | 7 | AGENTS.md「Agent best practices」第 15 条；`c8e66893`/`c22dc001`/`359a1a69` 已分别修超时计费、确认证据与绿 journey 证据并集；2026-11-25 `9f2812cf`/`7a3f56a1` 再次命中；2026-11-30 `b5fab7ac` 再次命中（负载导致的 timeout-only gate 不得按 QUALITY 计返工）；仍需一条能复现“未复现的失败不得计费”的端到端回归测试，本轮不改代码 |
| 改到受版本控制的文件或生成物时，恢复要挂满退出与信号路径 | 1 | 未升级；`25dc3d81` 已挂 EXIT/TERM/HUP/INT 并有信号回放用例，下一次写临时改动受控文件的工具先复用 `restore_dist` |
| 调度与健康判据读瞬时状态，不读累积计数或代理指标 | 1 | 未升级；`1505de69` 已改读 VM pressure 与真实 headroom，下一次加门槛先在“历史高水位、当前正常”的样本上验证不误拒 |
| 散文承诺要写清它断言的那一行 | 16 | AGENTS.md「Agent best practices」第 17 条；2026-11-19、2026-11-21、2026-11-22、2026-11-23 四个日期已满；`2b78ee75`/`a0bf8ccb` 已分别修正发布行与切换延迟；#636/#640/#661、2026-11-25 `7bc11ed6`/`617dde1c`/`8127cf1c`、2026-11-26 `388fd107` 再次命中；2026-11-30 `506d79c2` 再次命中（证据行号随邻座移动过期）；仍需一条能复现“散文声明必须带 path:line + 命令”的回归测试，本轮不改代码；2026-12-01 `dcbccdaf` 再次命中（删除计划漏列仍在读旧目录的脚本、文档与测试）；2026-12-02 `b793f07d` 再次命中（证据行写不存在的 900 MB 门槛并混用 MiB/MB） |
| 扫描目录要容忍条目在列举与读取之间消失 | 1 | 未升级；`efab74f2` 已逐条 stat 并加 `_sendback-order` stdin seam，下一次写批处理先区分“扫描失败”和“扫描为空” |
| 变体工具类要在编译产物里断言有规则，安全区用注入值量 | 1 | 未升级；`@utility pt-safe` 已让变体产出规则，`topInset` 套件编译真实样式表覆盖每个 `*pt-safe` token；下一次新增自定义工具类先在构建产物里断言变体选择器 |
| 测试要等它断言的事件，不用睡眠或读一次赌时序 | 2 | 未升级；`a8b74835` 已把“不用 sleep、`-count=5 -race`”写进 worker/reviewer 契约；下一次改并发测试先指出它等的是哪个信号；2026-11-26 `5988486c` 再次命中（秒表裁决→改读 attempt 记录，看门狗与裁决分离） |
| 读取失败不是空结果，不可读必须 fail closed 或显示失败态 | 2 | 未升级；`379a123e`/`12814263`/`370a20af` 已分别补 fail-closed、derived 状态行与 loading/ready/failed 三态；下一次新增读路径先写缺失/不可读负例 |
| 同一判据只留一份实现，复制出来的副本会各自长洞 | 4 | AGENTS.md「Agent best practices」第 24 条；2026-11-20、2026-11-23、2026-11-29 三个日期已满；仍需一条能复现“调用点绕过共享判据必须失败”的回归测试，本轮不改代码；`e91065e6`/`379a123e`/#656 已收敛对应副本；2026-11-30 `fe33f91a` 再次命中（verdict 截取判据多份副本） |
| 调度意图要在 claim 处机械执行，所有入口回答同一问题 | 2 | 未升级；`1ce227f7`/`0da63a2b` 已让 claim 与 idle 用同一门槛、`2e962351` 已把 debounce 与 autofill 解耦；#643 已让三处共用 `ux_cooldown_skip()`，#635 已收进 `slot_claim()`；下一次加调度规则先写两个入口同答的测试 |
| 按“第一个”选元素或资源会被新增项打破，按身份选并断言 | 2 | 未升级；`57abd128` 已按入口 chunk 前缀选择、`ed9c707f` 已改为枚举全部 assets；2026-11-30 `1cafa47b` 再次命中（CSS `.first()` 选中隐藏副本），下一次加脚本/资源先查 first-of-type 消费者 |
| 同一设置有多份发货副本时，守卫要读全部副本并把不一致当失败 | 1 | 未升级；`350f562a` 已让守卫读三个主机五个 pin 并为 NAS 的三份副本各配 mutant；下一次改发货配置先按启动顺序列副本清单 |
| 删除要有清单闸门，合并会把删掉的东西带回来 | 1 | 未升级；`b4bc72f7` 已建 `removed-surfaces.txt`、fail-closed 检查器与进 gate 的红测；下一次删除面或模块先写清单 |
| 可能重叠的定时轮次要在动作前拿锁，锁要辨死活主并在每条退出路径释放 | 2 | 未升级；`9868c8a0` 已让 `release.sh` 在 gate 前取 pid 锁；2026-11-28 `051101ac` 再次命中（NAS ingest 与 pulse 重叠），已补 ingest 锁和四条并发/陈旧/活锁用例 |
| 排除项要精确到真正要排除的身份，前缀会连坐同族 | 2 | 未升级；`2d98f69e` 已把排除收窄到两种日期拼法并加三个 mutant；下一次写选择器先补“同族不同身份被选中”的用例；2026-12-01 `f02e016f` 再次命中（宽匹配 `*volcengine*` 连坐 Kimi 强评审） |
| 可选步骤的“不在”要等一个有界宽限，瞬时零计数只能记未定 | 1 | 未升级；`72d78646` 已给两个可选入口加 1500 ms 宽限并配八个 mutant；下一次写走查/探针先补“延迟出现”的 fixture |
| 失败判定要把命令的真实输出留在盘上，首次证据不被后来的绿色覆盖 | 1 | 未升级；`44cb4ac9` 已把 claim check 的退出码与有界尾部写入 `state/lanes/<n>.claim.txt` 并有四个负例；下一次写失败 note 先留原始输出 |
| 比较命令输出前先剥掉颜色和空白，再按片段逐条要求 | 1 | 未升级；#657 已归一化 ANSI/空白并按竖线逐段匹配，三个负例与三个 mutant 已红；下一次改 claim 比较先跑颜色与拼接用例 |
| 重复出现的同类控件要逐处修，契约要遍历每一处 | 1 | 未升级；#644 已把 J4 九次按压全部加上等待与图标瞄准，契约逐处遍历并配 mutant；下一次改重复控件先数实例 |
| 滚动位置在滚动事件里保存，卸载时不要回读容器 | 1 | 未升级；#650 已把位置存进 ref，两个 DOM 用例在旧树上红；下一次改列表恢复先列 tab 返回与浏览器 Back 两条路径 |
| 修好已登记缺陷的 PR 要在同一个 PR 里关闭那条例目 | 2 | 未升级；#638 已把 gap-log 守卫接进 merge.sh（10 用例、8 mutant）；下一次修 gap-log 条目先在同 PR 移动；`deee67da` 补移 #675 的条目，下一次分支早于条目登记时由修复者在同 PR 里补移或写 `Gap-log: none:`。 |
| 弹层复用仓库已有的层栈与槽位，别自造原生 modal | 1 | 未升级；#646/#630 已用 Sheet 的桌面 dialog 模式与 header 槽，DOM 用例与 mutant 已红；下一次加弹层先查层栈与滚动体 |
| 改文案或接线时，钉住旧值的断言也属于这次改动 | 14 | AGENTS.md「Agent best practices」第 19 条；2026-11-21、2026-11-23、2026-11-24 三个日期已满；`e18701b0`/`b1902b31`/`25e24186`/`9af7fe20`、2026-11-25 `7c5f81f7`/`a61194a8`、2026-11-26 `102ad7ce`/`bea7329e` 再次命中；2026-11-30 `389ed50a`/`3ea7ba7d`/`3c30ffda` 再次命中（接线移动后 mutant 锚点失配）；仍需一条能复现“改值后孤立的旧值断言必须红”的回归测试，本轮不改代码；2026-12-01 `d8da2223` 再次命中（合同里的依赖 pin 计数落后两个提交）；2026-12-02 `2e8acedb`/`cf39b368` 再次命中（covered 状态与 mutant 锚点落后）；2026-12-03 `c4ecd456` 再次命中（新增同文本行让短 mutant 锚点匹配两处） |
| 瞬时传输失败不能让已通过的一轮作废 | 1 | 未升级；`9af7fe20` 已让 lane 有界重试、重试前对账远端并把终态记成 `delivered-unpushed`，下一次给不可重放的投递加重试先写“服务端已接受但连接断了”的用例 |
| 整串参数要拆开或拒绝，不得原样记成一条永不匹配的路径 | 1 | 未升级；`8a901c2f` 已让 claim/cloud-claim 按空白拆分并对非路径词元退出码 2，下一次加声明范围的入口先写“一个带空格的整串”的负例 |
| 为过行数闸门而拆出的切片，被甩出的部分要按名收回 | 1 | 未升级；`0c0b8c0c`/`b79c0511`/`82409ace` 已把被折掉的证明与模块收回，下一次拆切片先在 followups 里写被甩部分的文件名与收回 PR |
| 读者是否在跟随，读记录下来的意图，不读实时距离 | 1 | 未升级；`25e24186` 已改读 `stickToBottomRef` 并带「底栏让出 40px 无滚动」的红测，下一次改依赖距离的提示先问“布局无滚动变化时它还对吗” |
| 移动测量边界时，测量器里的每一份旧值也要同改 | 1 | 未升级；9c 拆出 9c1，让仪器与产品同 PR 修改并保持 mutant 红；下一次改边界先列仪器里的所有拷贝 |
| 只在「缺陷不会发生的那条路」上写的测试，绿着也证明不了修复 | 3 | AGENTS.md「Agent best practices」第 29 条；2026-11-23、2026-11-25、2026-12-02 三个日期已满；`93320cd5` 与 `0675704a` 都在 review 后补了失败分支的用例；2026-12-02 `5dca0568` 再次命中（复走未覆盖最初失败的 820 coarse glyph 格）；仍需一条能复现“跳过原失败路径的修复验证必须失败”的回归测试，本轮不改代码 |
| 会让每次重试都必然失败的判据或残留状态，要自带出路 | 1 | 未升级；`f4c5244e` 已让 docs scope 遇到被测试引用的文档时降级为 full，`01310718` 已复用 0 提交的残留分支；下一次写 fail-closed 判据先写“作者能做什么让它变绿”的用例 |
| 清理挂在 EXIT trap 上时，成功路径解除 trap 前要先显式清理 | 1 | 未升级；`fac30e62` 已抽出 `lane_release_host` 并在成功路径的 `finish done` 之前调用，case 10 与 mutant 钉住顺序；下一次加 trap 清理先给成功路径写一条用例 |
| 浮层压住输入控件等于不可达，正文可盖 | 3 | AGENTS.md「Agent best practices」第 22 条；2026-11-25、2026-11-26、2026-11-28 三个日期已满；`41ee84da` 已让排队控件进入 hit-row 让位并补 390 真实指针/守护顺序用例；仍需一条能复现“浮层不得压住任何可交互控件”的通用回归测试，本轮不改代码 |
| 工作已验证但 PR 不存在等于没交付 | 2 | 未升级；#738（`28e4326b`）与 #752（`b13c5b1c`）两次；下一次 `gh pr create` 失败写 `state/lanes/<slug>.pr-missing` |
| 签故事前先量平台的事件载荷，键盘类验收格要带证据 | 2 | 未升级；row 36 改写 KIN-MOBILE-001 §5 的 Enter 格并记一行 DECISIONS；2026-11-26 `c7061e26`/`6437b04d` 再次命中（签入了产品或该面不存在的能力） |
| 按路径裁剪检查范围时，范围从「谁读这个文件」推导 | 2 | 未升级；`1effe5a3` 已把 `rsi/runtime/ux` 整棵树判为 code，并让 rsi/markdown 与默认分支都询问 `named_by_rn_test`；下一次改分类器先列每个作业的间接输入 |
| 行数上限要在产出方量，不要等最后一道门 | 1 | 未升级；PR #788 新增 `rsi/runtime/diff-size.sh` 供 lane/NAS 推送前量（未合入）；下一次加有上限的度量先给产出方同一份实现 |
| 带秘密的流程里不加调试日志，临时日志不得进提交 | 2 | 未升级；`314a5830` 已撤掉 `PAIR_DEBUG`；下一次兜底提交前先逐文件看 diff；2026-12-01 `5b01b03c` 再次命中（兜底提交带进打印会话 origin 的 `[diag]` 日志） |
| 同步工作树后验证下一步要用的分支 | 1 | 未升级；`63142f50` 的 NAS 同步用例同时断言 HEAD、分支指向和旧提交仍可达 |
| 稀缺不可逆资产默认冻结，单次动用要逐项批准 | 1 | 未升级；#855 已把冻结红线写进四份 CEO 控制副本并加复制漂移检查；下一次涉及外部稀缺资产先写书面边界与单次批准 |
| 合同写出的格式就是闸门必须吃的格式 | 1 | 未升级；#852 已让 screenshots 门读取合同写出的标题段；下一次改合同格式先把它原样加进解析器夹具 |
| 共享文案 key 要按每个客户端的真实 catalog 扫一遍 | 1 | 未升级；#851 已新增 RN 全量 key/catalog 扫描；下一次新增 t key 先跑真实 adapter 与双语言解析 |
| 浮层不能吞掉穿过它的滚动手势 | 1 | 未升级；#861 已让等待处理 strip 转发 pan/wheel 并覆盖 tap/横向/嵌套滚动链；下一次加固定 chrome 先测从 chrome 上起步的滚动 |
| 版本控制路径分类要用机器格式，重命名和引用路径都要进夹具 | 1 | 未升级；#865 已补 `--no-renames` 与非引用路径夹具；下一次写 git 路径分类器先加 rename/Unicode/删除边界 |
| 删除前先完成全部保留证明 | 1 | 未升级；#880 已把 remote-ancestry 证明移到删除前，并让拒绝保留 worktree 与 branch；下一次写清理/删除路径先列不可逆点 |
| 新开关要接入唯一生产者 | 4 | AGENTS.md「Agent best practices」第 28 条；2026-11-29、2026-11-30、2026-12-01 三个日期已满；`76ee84f3` 已把 `Worker route: codex` 写进 fill prompt，`8ed68b2a` 已把离线信号接进 approvals model，`641d6bf9` 已给推送点按路由接上调用方并钉住根布局挂载；仍需一条能复现“消费者已实现而生产接线缺失必须红”的回归测试，本轮不改代码；2026-12-02 `19bf618f`/`cf39b368` 再次命中（handoff 与 offline reason 的生产接线缺失） |
| 正式 backlog 合完不等于产品主路径可用 | 1 | 未升级；#889 已把 mobile parity inventory 接成 fill 输入；下一次报“无工作可派”先核红色体验行 |
| 离开屏幕的播放器要随可见性暂停或卸载 | 1 | 未升级；#879 已让 WorkspacePanel 按 active 卸载媒体并释放 blob URL；下一次在缓存宿主里加媒体/订阅先测 active=false |
| 复审独立性的来源记录只能按最强来源保留 | 1 | 未升级；#881 已保留已有 Codex worker 记录并把家族排除扩到所有强评审；下一次写 provenance 先测 fallback 覆盖 |
| 走查步骤没有契约，就能在全绿时被删掉 | 4 | AGENTS.md「Agent best practices」第 26 条；2026-11-19、2026-11-23、2026-11-30 三个日期已满；`bc78881f` 再次命中（展开项目没有契约时截图证据少于操作者以为的范围）；仍需一条能复现“缺契约的承重走查步骤必须失败”的回归测试，本轮不改代码 |
| 机制行不得抢在可派产品行前面 | 1 | 未升级；#920 已删除自动 Codex worker route 并把机制行压到产品行之后；下一次报循环健康先看用户验收面变化 |
| 缺席不是终态，结束与已处理要显式投影 | 1 | 未升级；#927/#929 已分别投影 decided approval 与已完成 header；下一次做 active/pending UI 先补完成后离开再回来的测试 |
| 记录文件只能有一个写者 | 2 | 未升级；`641d6bf9` 已把 `kin.push` 的写者收敛成一条串行读改写路径并钉住竞态；下一次给持久记录加写者，先让它走同一条路径 |
| 改评审帧后用 getBBox 量文字，不越出卡片与画布 | 1 | 未升级；`dcbccdaf`、`589ef02a` 已按实测换行或改短；下一次改帧先跑同一测量 |
| 持续变化的状态要订阅源，不按挂载时快照读 | 1 | 未升级；#958 已把 start handoff 改成订阅源并补生产写入；下一次读取会随后台状态变化的 UI 先写“打开后来一次状态变化”的测试 |
| 冷设备取证先清掉系统一次性蒙层再输入 | 1 | 未升级；#989 已在 flow 里加可选 Continue/继续 清理与 mutant；下一次写冷设备输入 flow 先列一次性系统蒙层 |

## 2026-11-19 · 走查步骤没有契约，就能在全绿时被删掉
seen: 4

发生了什么：#342 给 J14 与 J9/J11 加了 31 步走查（7 个文件，没有一个测试），`--check-spec`
既没有 J14 用例，也不检查 J9/J11 的 composer 节点；把「手机③层」「组件身份」这些断言删掉，
`check.sh` 与走查都还是绿的。J1 的手机 approve/deny 与 J6 的保存→重载→`/new` 同样没有契约。
2026-11-23 再次出现：#644 的 paths 表 sessions 行没有点名 J4，#584 重写 J4 第一步时没有任何走查覆盖——下一次 sessions PR 只选 J1 J2 J5 J8 J11 J12 J14，而同一分支的 state/shots 里带着 86 条 J4/mac、86 条 J4/mac-wide 失败（`7ca7f63a`）；#634 则相反，UI PR 的 `web/dist/index.html` 与 `IA.md` 没有表行，未匹配规则选中全部 17 条 journey，走查在 `RSI_WALK_MAX_S` 被杀、无裁决（`32a52229`）。修法让 sessions 行点名 J4、按噪声路径排除生成物/测试/文档/循环管道，未映射的 ui 面继续 fail-closed 到全部，并拒绝只有噪声的列表。

2026-11-30 再次出现：RN list capture flow 的项目展开没有契约，Beta/Gamma 折叠时截图只能拍到 Alpha 而流程仍绿；`bc78881f` 才补两段 guarded expansion、二次通过合同与 flow/parser mutant。

为什么没拦住：走查步骤与它的契约被当成两份工作；契约只钉了旧 journey 的句子。

规则：新增或修改一个 load-bearing 走查步骤时，同一个 PR 里必须有 `--check-spec` 负例（删掉该步
必须变红）和至少一个 mutant；契约按步骤名断言，不按整段 HTML。

证据：`2a6eaa9e`、`3c2d4a5c`

## 2026-11-19 · 散文承诺要写清它断言的那一行
seen: 16

发生了什么：一天里三次：GOAL 说「打开 PR 面板不花 GitHub 调用」而测试钉着首看查询；`PLAN.md`
手写「4 covered / 10 approved」而注册表是 2/14；ADR 把 `migrate()` 的盖章顺序和 node→Hub 载体
写错。三次都是复核花一整轮之后才抓到。
2026-11-19 再次出现：STATUS 的发布行是复制来的而不是从树里读的——连续两次 fill（14:09、14:56）写着“release-check 13:16 GO, next patrol ships it”，而 `a2e645b1` 已在 13:31 发版，实时 gate 读到 unshipped 4 < 5（`2b78ee75`）。修复要求 fill §1 先跑 `release-check.sh`，把 baseline/unshipped/verdict 连同 `gate_at=` 写进 `state/last_release`，且不得改写 `node=`/`hub=`/`released_at=`。
2026-11-21 再次出现：DREAM 夜报的必填电话行既不在提示词也不在角色卡里，循环自己的笔记却声称已报告，夜报可以整行省略；`2845c394`（#538）把义务写进合同、绑定两份已提交的基线，数字带测量日期照抄，缺文档或数字必须写成 `phone: unmeasured (<原因>)`，并用读同一份文件的套件守住。
2026-11-21 再次出现：方向文档复审一次退回五处与自身来源矛盾的散文——阶段日期写成 11-23（CEO 记录是 11-28）、故事写成“已签”（登记处是 draft）、Done means 丢了本阶段的一句话目标、把已停项挪进下一阶段、ADR 引用 `rsi/GOAL.md` 行号被自己的插入挤走；`b6ca930f`（#546）把长期引用改成点名段落，不再钉行号。
2026-11-22 再次出现：切换延迟计划把退役腿的 post-cut p50 写成 pre-cut 的 61.9，并把“本文所有数字”的出处说明扩到两条仍在使用的腿；`a0bf8ccb`（#603）按 P12 记录改成 63.9，并只把说明限定在 mac-area-to-area。
2026-11-23 再次出现：#636 的第一版正文把一条没有已发货生产者的兜底写成“修复了上报的点击”，复核后改记为 latent hardening 并保留 followup（`c7a37b2a`）；#640 的 claim 行号被 lane 自己的 format 提交整体移位（240/256/277→235/251/272），契约改为先 `format-changed.sh --write --commit` 再写正文（`69f07489`）；#661 的返工报告用 364/360 描述 768 几何，真实走查量到行 x96–332、pill x360–744，第三次提交按实测改正（`4bb92c19`）。
2026-11-25 再次出现：#725 的模拟器文档暗示 App Store 与 `run:ios` 两条兜底都跑过，实际模拟器里已有缓存的 Expo Go、两条都没执行，第二个提交才改成如实写“未执行”（`7bc11ed6`）；KIN-AGENTS-002 的草稿合同仍写评审页与 Figma 帧“由 part b 交付、尚不存在”，而它们已在 #629 `b0d46372` 落地（`617dde1c`，#710）；#726 的结算记录先声称六条验收行全部有证据，820「展开另一个项目」一句其实没有任何来源，第二个提交才改为五条完整、一条带缺口（`8127cf1c`）。
2026-11-26 再次出现：KIN-NOTIFY-001 的契约仍承诺 R0b-3 已删掉的通知设置面板、点名一个不可能存在的测试文件，返工时评审又找出四处引用错位（IA.md:77、notify.go:525、登出删除登记的测试名、locales.test.ts），第二个提交才逐条改正（`388fd107`，#776）。
2026-11-29 再次出现：#876 的 GOAL/IA 仍把已交付工作写成待派、把未写的后续当成草稿；#878 草稿也一度承诺远端工作区可重试/下载，而真实 raw/download 路径恒 501（`f2936c9b`、`647dd81b`）。

2026-11-30 再次出现：RN 四态证据引用的常量/组件正确但行号已被邻座改动挪走，`506d79c2` 的后续提交只能重指当前定义。

2026-12-01 再次出现：#943 起草的 KIN-MOBILE-003 退场计划写删 `mobile/` 只会弄坏共享导出库，实际 `release-ios.sh:72` 还从 Capacitor 工程读 `DEVELOPMENT_TEAM`，`README.md:69/:90` 与 `exportArgs.test.ts:27/:287-298` 也指向它；同一 PR 的后续提交才逐条补进合同与评审页（`dcbccdaf`）。

2026-12-02 再次出现：#964 的 START-003 截图证据把 swap free 833.19 MiB 写成低于“本文件的 900 MB 门槛”，但该文件其它走查沿用的门槛是 512 MB，且没有任何一节定义过 900 MB；同一段混用 MiB/MB，故事表又把 MiB 读数写成 MB（`b793f07d`）。

为什么没拦住：brief 和 PR 体只要求「写清楚」，没要求指出这句话对应的 `path:line` 与今天的证据。

规则：凡是散文型交付（GOAL 段、ADR、PLAN.md、故事合同），brief 必须点名它断言的那一行，
PR 体带 `Claim check: <path:line> → <command or test>`；写不出这一行就不算交付。

证据：`961cf749`

## 2026-11-19 · 累计快照不是单次成本
seen: 1

发生了什么：`escalations.jsonl` 的 `kimi_cny`/`total` 是当天的预算累计快照，不是这次评审的开销；
周报的「每次评审 / 每元抓到多少缺陷」如果直接拿它算，越晚的评审越贵，数字没有意义。

为什么没拦住：字段名看起来像成本，记录本身没有单次价格。

规则：按评审计价时只用 usage ledger 里落在该评审 `[ts, outcome_ts]` 窗口内的行；没有 ledger
就是 `unmeasured`，不是 ¥0.00；累计字段只能用于当天总额。

证据：`c00f66fe`、#360

## 2026-11-19 · 按步骤名归属失败行，再决定要不要返工
seen: 2

发生了什么：UX gate 把 `J11-phone-03-switch-back` 这类带步骤名的截图行当成「无法归属」，确认
重走只重跑 `<journey>/<viewport>` 行，于是 `reproduced=0 flaked=79`、0 个硬失败仍被当成红，
开出一条返工车道（#330）；#331 在 22:30 收到同样的假红。

为什么没拦住：确认器的匹配范围比失败行窄，失败行的标签比它的选择器更具体。

规则：任何 fail 行先按完整步骤名或 `J<n>-` 前缀选中并重走；只有确实无法归属时才退回
viewport 级；确认重走没有复现就不开返工。

证据：`9d03f1b5`

## 2026-11-19 · 只在无缓存路径上证明过的加载态不算证明
seen: 3

发生了什么：从对话列表进入 `/tasks/<id>` 时，列表行让 `fallbackTask` 恒为真，`TaskDetailPage`
的无行冷进入分支不再执行；唯一的等待行在 `visibility: hidden` 的滚动容器里，手机上正文区整片
空白，且页面上没有任何 `role="status"`。同一处的冷进入品牌块还是 `bg-kin-blue`，与开机页和
应用图标的中性 K 块不是同一个身份。#43 加过 spinner，#44/#61 改过冷进入品牌块，三次都只在
jsdom 的「无列表行」路径上验证。

为什么没拦住：测试直接渲染 `TaskDetailPage` 并只跑 `open()`（不传 `fallbackTask`）那一支；
产品真实入口由 `TaskSessionHost` 传入列表行，从没进过测试。断言也只看「元素存在」，没断言
「它在可见的、命名的等待面里」。

规则：加载态只在无缓存路径上验证过就不算验证；测试必须持有真实入口的数据（列表行 /
`fallbackTask`），并断言正文区存在可见且命名的等待面。

证据：分支 `rsi/entry-wait`；`TaskDetailPage.entryWait.dom.test.tsx`、
`TaskDetailPage.coldLoad.dom.test.tsx`、`BrandMark.dom.test.tsx`；`rsi/state/shots/entry-wait/`
的 390×844 / 1100×760 真 daemon 前后截图。

## 2026-11-19 · 一次走查的红不是缺陷，5 次独立复现才是
seen: 2

发生了什么：2026-11-19T16:05 的一次 Mac J9 走查里，`scroll-kept` 在
`[seed] Morning planning` → `[seed] Failed migration` → 切回之后落在 2618，要求 320±48，
看上去像 `TaskDetailPage` 的对话切换丢了滚动位置；同批确认重走 1 次没有复现（`flaked=1`）。
随后在 `origin/main 0407766f` 上用同一套隔离 daemon（每次全新临时状态目录，fake agent）
连走 5 次，5 次都停在 320：

| 运行 | SHA | 结果 | scroller max | shell 节点 |
|---|---|---|---|---|
| 1 | `0407766f` | scroll-kept 320（want 320±48） | 1066 | 同一元素 |
| 2 | `0407766f` | scroll-kept 320（want 320±48） | 1064 | 同一元素 |
| 3 | `0407766f` | scroll-kept 320（want 320±48） | 1065 | 同一元素 |
| 4 | `0407766f` | scroll-kept 320（want 320±48） | 1065 | 同一元素 |
| 5 | `0407766f` | scroll-kept 320（want 320±48） | 1071 | 同一元素 |

为什么没拦住：一次红加一次未复现，两个样本都太小，分不清「真缺陷偶发」与「走查抖动」；
怀疑只留在 follow-up 里，下一个人还得从头再走一遍。

规则：一次走查的红不算缺陷，直到 5 次独立复现给出结论；5 次全绿就把运行表和 SHA 记进台账、
关闭怀疑，不让它在下一次 fill 里复活。改动只允许是这条证据，不改产品代码，也不放宽 48px
容差或删掉 `scroll-kept` 步骤。

证据：ux-walk.sh J9 run 1 · SHA 0407766f · PASS scroll-kept 320 (max 1066), shell same element
证据：ux-walk.sh J9 run 2 · SHA 0407766f · PASS scroll-kept 320 (max 1064), shell same element
证据：ux-walk.sh J9 run 3 · SHA 0407766f · PASS scroll-kept 320 (max 1065), shell same element
证据：ux-walk.sh J9 run 4 · SHA 0407766f · PASS scroll-kept 320 (max 1065), shell same element
证据：ux-walk.sh J9 run 5 · SHA 0407766f · PASS scroll-kept 320 (max 1071), shell same element

2026-11-23 再次出现：同一份 390 走查把「例行任务列表返回后丢失滚动」写成缺陷。那次走查的读数是程序化写入，
Back 与 tab 两条路径的 0 都被当成复现；同一任务里写完立即点击的时序没有测。当日用真实手势重测同一份代码，
Back 600→600、页脚 tab 900→900，没有丢。假前提进了 #623，花掉一轮返工；#624 钉的恢复行为本来就被
`ui/src/pages/RoutinesPage.scroll.dom.test.tsx:267/296/314/356` 覆盖。读数来源要写清楚：
`rsi/runtime/ux/walk.mjs:4473` 在程序化滚动后只等 300 ms，而保存靠 `scroll` 监听器
（`ui/src/pages/RoutinesPage.tsx:313-317`）；同一任务里点击导致监听器未执行只是待验证的解释。规则加一句：
写「因为 X」必须给出一个能把 X 与其它解释分开的观测，程序化读数不能当真实手势读数用。

证据：#623（返工 `a9a135c3`）· #624 · 角色规则 `6ac6ad30` · 收件记录 `1bd56a7d`。
当日同码真实手势重测 Back 600→600、页脚 tab 900→900（原始读数在本地返工记录里，未进仓库）。

## 2026-11-20 · 走查选择器静默丢参数时，绿色不是证据
seen: 1

发生了什么：`ux-walk.sh` 只读第三个位置参数，`ux-walk.sh J9 J11` 实际只走 J9；`walk.mjs`
对未知 journey id 静默过滤，`--journeys J9,J99` 走 0 条 journey 也 exit 0。两次都会打印一次
绿色走查，而它证明的比操作者以为的少。

为什么没拦住：选择参数没有任何测试；`--check-spec` 只钉 journey 内部的步骤，不钉「选了哪些
journey」。删掉一个 id 或写错一个逗号，闸门仍然绿。

规则：journey 选择必须合并全部位置参数，并对未知/空选择 fail closed；一次走查实际跑的
journey 集合要与命令里点名的集合逐项相等，少一条就是假证据。改动要带一个「选择为空必须
非零退出」的负例。

证据：#429 `70e07458`；`rsi/runtime/ux-walk.sh:101` 的 `select_args`、
`rsi/runtime/ux/walk.mjs --check-spec`。

## 2026-11-20 · 等待面必须有一个说人话的终点
seen: 2

发生了什么：守护进程重试 20×15 s 后放弃，`main.ts` 只写一行日志，`desktop/boot.html` 的方块
和动画永远留在屏幕上；同一启动面用的还是 11-19 被 owner 明确否掉的 K 品牌块。用户看到的是
「一直在启动」，没有任何原因或动作。

为什么没拦住：启动面是 console 之外的静态文件，产品测试只覆盖 console；「放弃」分支没有
任何 DOM/截图断言，11-19 的否决也只进了决策，没有变成测试。

规则：每个等待面都要有终态——一句人话的原因 + 一个可执行动作；加载器不能无限播放。静态页
也要有一个能断言终态的测试或 390/1100 截图，owner 的否决要落成测试而不是只落成文字。
2026-11-21 再次出现：手动启动状态只在自动重试已经用完之后出现，中文行却仍写“网络有点慢，正在重试”，承诺一个已经不在运行的动作；英文行已经要求 reload。`10e695fb` 改成与英文一致的“请重新加载”，并把提示与按钮文案在两种语言里都钉进测试。

证据：#423 `ad009bef`（iOS spinner）、#424 `3c825df9`（`desktop/boot-failed.html` +
`desktop/src/boot-failed-page.test.ts` 的 `failed` phase）。

## 2026-11-20 · 忙标志不能顺手拒绝可排队的下一条消息
seen: 3

发生了什么：`FollowUpWith` 在 `workspaceCommitting` 置位时拒绝每一条 follow-up，但这个标志
是为了挡住 cancel/中断；回合边界的 drain 本来会在收尾后投递。CI 在 `9a64408a` 上红在
`TestQueuedPromptsAreDeliveredOnePerTurnInOrder`（`conflict: workspace finalization is in progress`），
同一个测试 11-16 也失败过一次。

为什么没拦住：测试只覆盖收尾结束后的队列投递，没有覆盖「收尾进行中再发一条」；拒绝路径被
当成并发保护，而不是产品契约。

规则：一个为破坏性动作设置的忙标志，不得同时拒绝可排队的动作；接受之后必须证明投递
（`clearWorkspaceCompletion` 前后的窗口也要覆盖）。修复不许只删 `if`。
2026-11-20 再次出现：#430 留下的那一种情形——多 agent 回合正在收尾 workspace 时 `FollowUpWith` 仍拒绝——是编排路径只 arm 了 commit 标志、没有 arm settle hook；`0fd6239b` 让编排回合的每个结束分支走与 adapter 相同的 drain/report 收尾，测试从“拒绝”改为“接受后必须投递”，并覆盖失败、取消与复活。

证据：`internal/task/approvals.go:464`、`internal/task/engine.go:3047/3228`；PR #430
（写作时在合并门返工）。

## 2026-11-20 · 类名字符串测试证明不了生成的规则
seen: 2

发生了什么：`max-md:pt-safe` 写在三个页面上，`pt-safe` 却是 `@layer utilities` 里的普通类，
Tailwind 从不生成 `md:`/`max-md:` 变体；构建出的 CSS 里 `.pt-safe` 只有 1 条，两个变体 0 条。
手机面板顶部安全区一直没生效，而 `topInset.test.ts` 是绿的。
2026-11-29 再次出现：#879 的 820 粗指针 44px 地板初版只用 class token 证明；补上真实 Chrome + Tailwind 编译产物测量后，删掉有效地板的 mutant 才以 41.03px 变红（`99df43f8`）。

为什么没拦住：测试断言的是 className 字符串存在，没有断言产物里存在对应规则；「变体能不能
生成」是构建器行为，不是源码字符串能证明的。

规则：涉及构建器生成物的断言必须跑一次真实构建并检查产物（或等价的编译期 API）；类名测试
只能证明「写了这个字符串」，不能证明「规则存在」。新 utility 先在构建产物里数一遍。

证据：#414 `f3a2258d`、#412 `40b7c77e`；`ui/src/index.css`、
`ui/src/components/layout/topInset.test.ts`。

## 2026-11-21 · 改文案或接线时，钉住旧值的断言也属于这次改动
seen: 14

发生了什么：一夜两次同一形状。① #504 改了 `FloatingApproval.tsx` 的 `stripOnly` 组合，
却把 `ui/src/pages/floatingApprovalWiring.test.ts:72` 的旧正则留在原地，gate 先红在
「PR 足迹之外」，返工才补上新断言；② #506 把 `task.notFound` 改成「对话不存在」，
`ui/src/pages/TaskSessionHost.handoff.dom.test.tsx:317` 仍断言 `Task not found`——它不在
PR 改的 8 个文件里，CI `build` 在 head `1849750d` 上 1 failed / 3713 passed。
2026-11-23 再次出现：#645 把 check.sh 默认从 22 个 job 收到 14 个后，CI-run 清单仍断言未缩进的 `start ui-inventory`，AGENTS.md 与 job 注释也还写着旧默认（`5d6a9680`）；#659 的四个 mutant 仍指向 #654 已删掉的行（`mutants.py` 报 `pattern occurs 0 times`），只能改钉到幸存的共享 `$UX_SPEC_PATHS` 行（`c13a9dca`）；#656 的三套用例仍断言已退役的 `/projects/:id` 地址（`79a77832`）。
2026-11-24 再次出现：#665 把项目控件改名为「只看这个项目」并删掉 `/projects/:id`，`Sidebar` 里四条 `getByRole` 断言仍找旧标签、第五条还在点已不再打开封面的标题，另有四份故事契约仍列着已删除的 `ProjectDetailPage` 等路径，先红了 CI 和一轮合并 gate 才在同一 PR 里补上（`e18701b0`）；#676 删页面套件后 removed-surfaces 记录涨到 23 条，钉着旧总数的 mutant 锚点对不上文件（`b1902b31`），#683 再删一页涨到 24 条，同一个计数 mutant 又得重指一次（`25e24186`）；#694 把 `push -q -u` 换成 `git_push_retry` 后，四套 harness 还钉着已删除的字面量，返工才改成定位新调用（`9af7fe20`）。三个日期（2026-11-21、2026-11-23、2026-11-24）已满，升级为 AGENTS.md 第 19 条。
2026-11-25 再次出现：KIN-CONTINUE-007 把工作方式面板换成一行折叠披露后，两个项目封面 mutant 锚点仍指向已不存在的 clamp 预览与标题 span，只能另起提交改钉（`7c5f81f7`，#705）；粗指针地板已改到 1023.98px，`.touch-floor` 注释、SheetSelect 测试注释、TASTE 规则 21 与故事现状仍写着 767.98px，靠一个后续 PR 统一改正（`a61194a8`，#712）。
2026-11-26 再次出现：#773 把表格判据抽进共享 `ui/src/lib/markdownTable.ts` 后，三个 R-rn-table-block mutant 仍锚在被删的 `tableBlock.ts` 行上，最后一个提交才改指（`102ad7ce`）；#778 给 projects 的 `apiFetch` 加了 `session` 参数，manifest 的旧文本不再匹配 `listModel.ts`，`mutate()` 无法应用，也要单独补一个提交重新锚定（`bea7329e`）。
2026-11-27 再次出现：设置页把导入入口拆到独立分组后，导入 mutant 仍指向旧分组；RN 用量表新增 R6 验收文件后，跨端签名测试仍钉住旧文件清单，两处都在同一 PR 的后续提交才补齐（`61ba5ef6`、`a5508fd4`）。
2026-11-29 再次出现：#871 把丢弃提示改成本地化文案后，J3 的 stop proof 仍等 retired English sentence，走到 Stop 的走查必然假红；#882 才把 walker、preflight 与 contract 一起改读 shipped copy（`0cc50548`）。

2026-11-30 再次出现：#918 第一版把 RN gate 移到共享 node-stamp 后，两个 pinning 文件仍指已删除的 stamping block，mutant 锚点变成 0 次命中且新 lane 仍可能共享 node_modules（`389ed50a`）。
2026-11-30 再次出现：#932 接入服务端搜索后，两个列表 mutant 仍锚在旧 `visibleGroups`/refresh 行；同 PR 只能重新锚定（`3ea7ba7d`）。
2026-11-30 再次出现：#934 的 focus seam 改变路由与审批卡根节点后，phone-route 和 failed-decision mutant 锚点同时失效，仍靠后续提交重锚（`3c30ffda`）。
2026-12-01 再次出现：`c9971068`（11-27）与 `642473e5`（11-30）把 ADR 0036 依赖表从 16 个 pin 加到 19、20 个并改了 ADR 里的数词，KIN-MOBILE-001 合同的「16 个 exact pin」一直没改，#947 加到 21 个时才改正（`d8da2223`）。

2026-12-02 再次出现：#953 的视觉交付落地后，registry、合同状态与覆盖账仍钉着 approved，直到 #960 这个收尾 PR 才一起翻到 covered 并登记验收测试（`2e8acedb`）；#959 加宽 `createThread` 调用后，approval-dock mutant 锚点也不再匹配，只能在同 PR 重锚（`cf39b368`）。
2026-12-03 再次出现：#989 给 ConversationView 增加第二个 `state.tokensUsed != null` 后，activity mutant 的短锚点一次匹配两处，mutants.py 直接拒绝运行；同一交付把锚点收窄到 `shouldShowActivity` 的 return guard（`c4ecd456`）。

为什么没拦住：两条 lane 的验收与独立复核都没有把「旧字符串/旧接线的每一处字面断言」
当成本次 diff 的一部分（#506 的复核给了 PASS）。gate 的 outside-footprint 分类按目录
判断，#504 的失败因此被当成环境噪声，掩盖了它其实是本 PR 的陈旧断言。

规则：改一个用户可见字符串、或改一个被测试钉住的接线常量时，先 `grep -rn` 旧值在测试里
的每一处字面断言，把它们与源码改动放进同一个提交；PR 体写一句「旧值的断言已全部更新 /
保留的理由」。复核把它当 blocker 检查项，不按目录判断是否在足迹内。

证据：#504（gate 07:24 返工）、#506（CI run 44836711841，head `1849750d`）。

## 2026-11-21 · 被打断的一轮要在记录里留下痕迹，toast 不算
seen: 1

发生了什么：F2 走查里用「打断本轮并立即发送」停掉一轮后，屏幕上只有一次 toast，对话记录
里没有任何「已打断」标记；刷新或重新进入，transcript 只剩「用户气泡 → 用户气泡 → 最后
一条的回复」，看起来像 agent 没回（`rsi/state/dogfood/dogfood-20261121-f1f5.md`）。
#505 `4f8829ce` 在投影层补了一条 meta 行。

为什么没拦住：交付时把「打断有即时反馈」当成了完整验收，没有测「离开再回来」这一面；
DOM 测试只覆盖 toast 出现，没有覆盖重载后的投影。

规则：任何改变一轮结局的用户动作（打断、取消、拒绝）都要在持久记录里留下可读痕迹，
并有一条「刷新/重进后仍在」的断言；瞬时提示只能作为补充。

证据：#503 `a96d8610`（走查记录）、#505 `4f8829ce`（修复）。

## 2026-11-21 · 通知与深链要断言「目标内容出现并聚焦」，不是「路径对」
seen: 1

发生了什么：真机验收 KIN-NOTIFY-001，点批准通知能进应用，却进不到那条对话里被点名的卡片。
通知写的是 `/tasks/<id>?focus=<item>`（`internal/notify/notify.go` 的 `pendingLink`），
`parseNotificationRoute` 只对 `/inbox` 保留 `?focus=`，任务对话的 query 被整个丢掉，
`TaskDetailPage.tsx:1286` 的揭示逻辑因此从不触发；`notificationRoute.test.ts` 只断言过不带
focus 的 `/tasks/<id>`，所以一直绿。

为什么没拦住：单测把「路径解析正确」当成了「点按到达」，没有一条用例从通知 URL 走到「卡片可见
并获得焦点」；真机验收一直挂着未做，机制里也没有任何自动检查覆盖「点按后的落点内容」。

规则：通知、深链、推送的验收，最低断言是「目标内容在视口内且焦点在它上面」，再补「不认识的
query 仍被丢弃」「同一条再点不重复跳转」「返回回到列表」。只断言路径等于字符串的测试，不算
这条链路的测试。

证据：`rsi/notify-tap-focus`；`ui/src/lib/notificationRoute.ts`、`ui/src/pages/TaskDetailPage.tsx:1286`。

## 评审复盘与协议

KIN-CONTINUE-001 审了五轮才过。事实：77 个文件、+5025/−1335（源码 +2836、测试 +2099），
后端只有约 40 行——耗时不在后端，也不在"删列表"。五轮各自发现的是新问题，不是同一个改五遍：
① 行为缺口（切走留白、覆盖层抢快捷键、过期当拒绝）；② 判定错误（关着的 Ionic 宿主被当成覆盖层、
引擎自动拒绝被说成"在这里决定"）；③ 契约漂移（Mac 归档地址、冷启动恢复、第二层 Tab/返回、渠道文案）；
④ 焦点竞态（返回行标记不消费、⌘F 按第一个 pane 判断）；⑤ 只验 delta，1.4 分钟结束。

它慢在四个可改的地方：

1. **按全量 diff 通读，没有按风险面清单逐项过。** 5k 行一次通读只能覆盖一部分，剩下的下一轮才撞见。
2. **修完一小批就重审全量。** 不是"一次修完，再只验 delta"。
3. **测试太浅，复审在替测试干活。** 手机面板测试证明"宿主在"，不证明"打开了"。
4. **送审时树是动的。** 未暂存、`web/dist` 过期，复审要花精力分辨"审的是什么"。

### 协议（下一条故事照做，目标 2–3 轮）

1. **送审前**：按下面的风险面清单自查一遍；每条新行为跑一个 mutant，证明测试会红；
   全量 stage；重建 `web/dist`；告诉复审者"工作树只读，只出报告不改代码"。
2. **第 1 轮**：全量 diff + 相关调用点，一次性列出全部发现，按 blocker/major/nit 分级。
3. **一次修完**（含 nit）→ **第 2 轮只验 delta** 和对应不变量，不再重读全量。
4. 第 2 轮若冒出"改前就存在"的 major，先补风险面清单，不算流程失败。

### 风险面清单（按故事取用）

键盘归属（⌘F/Esc/方向键/j/k/a/d）· 焦点（挂载时序、返回行、弹层内）· 历史（push/back/关闭/深链）·
两种宽度一致性 · 空/慢/错/断线 · i18n 双语言 · 生成物（`web/dist/index.html` 与 chunk）·
无障碍名字与状态（`aria-expanded`、`aria-checked`）。

### 复审指令模板

> 审查这份 diff 与相关调用点。按风险面清单逐项过：<清单>。一次性列出全部发现，按
> blocker/major/nit 分级，不改代码；指出哪些测试会在行为回退时变红。工作树只读。

## 2026-11-22 · 跑不起来的闸门不是红闸门
seen: 3

发生了什么：01:21 与 02:12 的两份返工单（`sendback/done/contract-story-012159.md`、
`approval-strip-reading-021235.md`）带着 20 多行 `cp: … No space left on device`，却被记成
`GATE_RESULT=FAIL: check` 并按 PR 返工计数；`df` 当时显示约 18 GB 可用，失败的是闸门自己的
一次拷贝。
2026-11-23 再次出现：PR #640 的 check.sh 在 15m24s 被 SIGTERM，两个 start() job 还在跑，步骤日志有 11 行 ok、没有失败测试，gate.sh 仍打印 `FAIL: check`；返工没有找到可修的东西，分支却记了一轮。#648 让 gate.sh 在 `local` 重置前读步骤退出码，报 `GATE_RESULT=NO_VERDICT: <step> killed by signal N`、exit 3，merge.sh 直接重试而不写返工单；红测试仍走 exit 1，不能被这条臂放过（`95db84d0`）。

为什么没拦住：闸门只区分「通过 / 不通过」，不区分「没跑成」；`df` 阈值也不是证据，写满可以由
一次大拷贝造成。

规则：每一步先判断自己是否真的运行过；没运行就报 `GATE_RESULT=NO_VERDICT`，合并车道重试而
不写返工单、不烧 attempt。磁盘余量用探针写判断，不看 `df`。

证据：#559 `93afa039`（`rsi/runtime/gate.sh` 的 no-verdict 探针写 + 步骤日志 ENOSPC 扫描）。

## 2026-11-22 · 门读的是远端正文，lane 证明的却是本地文件
seen: 6

发生了什么：24 小时内 6 轮 `mech-claim·rsi` 里有 5 轮是同一句话：lane 的 `*.pr-body.md` 有
`Claim check:`，活的 PR 正文没有；`merge.sh` 读 `gh pr view --json body`，于是每次都在最后
一步把一条已经做完的 PR 打回。

为什么没拦住：lane 只校验自己写的文件（`rsi/runtime/lane.sh:531` 把 `$STATUS_NOTE_FILE` 交给
claim check），门读的是另一个副本；「我写过了」与「门读到了」之间没有断言。

规则：交付的证据必须是门实际读的那份产物。本地正文、截图清单、gate 日志在推送后要回读一次
（`gh pr view --json body` / 远端 head），不一致就不算 handoff。

证据：#554 `0b4ef3ce`（lane 在推送前回读活的 PR 正文）。

## 2026-11-22 · 活动状态目录搬家后，名字仍是契约
seen: 1

发生了什么：2026-11-22 00:34 前后控制树被移到 `rsi-contract-story`，而 `RSI_STATE` 与五个
launchd plist 仍指向 `rsi-ceo`；`launchd-merge.log` 报 `merge.sh: No such file or directory`，
`slices.py` 读到 0/62、`facts` 看不到任何合并，循环看起来像「什么都没发生」。

为什么没拦住：路径被当成实现细节，没有任何一处断言「状态目录存在且非空」；建出来的空骨架让
每个工具都能启动。

规则：活动状态目录是契约。搬树时先改指向（或留一个指向新树的 symlink），再跑一次
`lanes.py facts` / `slices.py status` 证明读写落在同一棵树；空骨架比报错更危险，因为它让所有
检查静默通过。

证据：`rsi/state/decisions-pending.md` 2026-11-22 00:40；修复后 `62/62`、`merged_today=2`。

## 2026-11-23 · 看不见的行不等于点不到
seen: 1

发生了什么：820 粗指针下，助手消息的「消息操作」行 `opacity: 0` 但 `pointer-events: auto`；
`elementFromPoint` 在重试按钮中心返回它的 span，一次真实触摸直接启动了新一轮执行
（dogfood `20261122-20`）。

为什么没拦住：验收只看「不可见」，没有断言「不可点」；390 的同一行有
`max-sm:pointer-events-none`，1100 悬停会先显形，所以只有 820 触屏这一个组合暴露。

规则：隐藏的动作行必须同时不可见、不可点、不可聚焦；触摸路径的验收用 `elementFromPoint`
加一次真实 tap，断言「只显露、不执行」。

证据：#593 `d7d29e32`（先加断言）、#608 `f5fa2097`（按卡片宽度抬到 44px）。

## 2026-11-23 · 只在「缺陷不会发生的那条路」上写的测试，绿着也证明不了修复
seen: 3

发生了什么：#605 的「新进展」药丸修复：第一版测试只覆盖「从底部发送」，而发送本身会在任何人
滚动前花掉 pin，所以未修复的树也全绿；review 发现后改成「布局恢复仍欠 pin」的那条路径，才在
旧树上红。
2026-11-25 再次出现：#713 菜单翻边修复的唯一测量用例内容都比下方空间高，永远走“换另一侧”分支；review 发现“保留首选侧”分支整段删掉套件仍绿，第二个提交才补上内容放得下的用例（`0675704a`）。

2026-12-02 再次出现：12:38 的 dogfood 复走给四个已修条目补了证据，却漏掉最初失败的 820 coarse 评论 glyph 格、还跳过另外五格；`5dca0568` 按原视口与指针类型复走后才关闭。三个日期（2026-11-23、2026-11-25、2026-12-02）已满，升级为 AGENTS.md 第 29 条。

为什么没拦住：测试作者把「能复现症状的操作」写成了「最常见的操作」，而缺陷只在 pin 仍欠着、
且布局恢复占住读者行时出现。

规则：竞态缺陷的测试必须先摆出失败分支的前置状态，并在未修复的树上跑一次、看到它红；只测
happy path 的测试不许作为修复证据。

证据：#605 `93320cd5`（`ui/src/pages/TaskDetailPage.newActivityPin.dom.test.tsx`）。

## 2026-11-23 · 记录文件只能有一个写者
seen: 2

发生了什么：07:02 一次开始于发布之前的 fill 轮，在发布进行中把 `state/last_release` 追加成自己
的闸门读数；节点与 Hub 实际发了 `0f36c813`，账本却写着 `364b7ce9`，人工在 07:09 修回。
2026-12-01 再次出现：手机的 `kin.push` 记录被注册、清除、点按认领三处各拿异步操作之前读到的快照整条覆盖，注册或清除能抹掉点按认领，点按也能抹掉刚登记的 origin/rowId；#937 收敛成一条串行读改写路径，并用挂起写的用例钉住（`641d6bf9`）。

为什么没拦住：两条路径都「读到再写」，没有谁在写前回读对方；发布脚本只在自己写完后比对，
发现不一致时已经发了一半。

规则：一个记录文件只有一个写者；派生读数写到自己的文件（`state/release-gate`），写前回读
对方并在构建前证明，不一致就 abort。

证据：07:04 的 `ABORT hub` 行（`rsi/state/releases.log`）、M-9 行 `R-release-record-single-writer`。

## 2026-11-23 · 规则里引用的数字要跟着布局常量一起改
seen: 1

发生了什么：TASTE 21 用 248px 列宽的实测支撑「44px 地板会把项目名压到 0px」，而
`ui/tailwind.config.ts:191` 早已把列宽改成 304px；按旧数字写的结论会继续指挥下一次返工。

为什么没拦住：规则只写了结论和数字，没写数字对应的常量与重跑命令；改常量的 PR 不需要碰
TASTE。

规则：一条带数字的规则必须点名它测的常量与重跑命令；改常量的 PR 在同一提交里重跑并更新
引用它的规则。

证据：#614（重测 304px）、`rsi/runtime/ux/measure-list-shell.mjs`。

## 2026-11-23 · 比较命令输出前先剥掉颜色和空白，再按片段逐条要求
seen: 1

发生了什么：七天内 15 次 lane/merge claim 都死在同一个形状：正文写 `Test Files  2 passed (2) | Tests  49 passed (49)`，两个事实都真实打印过，但 vitest 在单词内部写了 SGR 转义，人看到的那行永远不会以原字节出现；hand-off 正文又把两条打印行用 ` | ` 连成一条，整行匹配不允许。每次假 FAIL 都丢掉一份做完的交付：lane 重新派发又从同一份 brief 开始，不知道工作已经完成。2026-11-23 实测 15 次/7 天，约 2 次/天，每次丢掉 50–70 分钟的一轮。修法先对两边做呈现归一化（去掉 ANSI CSI/OSC、折叠空白），整行仍不中才按 `|` 拆片段并要求每一段都出现；单片段不走拆路，编造的片段仍然失败；严格整行匹配仍是第一次尝试。三个用例钉住颜色、拼接与编造片段，三个 mutant 让 20/20 全红。

为什么没拦住：claim check 把人眼渲染后的文本当成命令写下的字节，比较前没有归一化这一步；它也只允许精确整行，而 hand-off 正文本来就会把两条打印行连起来。测试只覆盖了无颜色、单行的输出。

规则：把命令输出当断言对象时，先对两边做呈现归一化（去 ANSI/OSC、折叠空白）再比较；整行不中才按 `|` 拆片段、要求每一段都出现，单片段不得走拆路，编造片段仍须失败；用颜色、拼接、编造三个负例及对应 mutant 钉住。

证据：`1c1f8e8d`（#657；15 次/7 天，约 2 次/天）

## 2026-11-23 · 重复出现的同类控件要逐处修，契约要遍历每一处
seen: 1

发生了什么：#644 的 J4 在一份 spec 里有九次项目标题按压。第一次修复只给第一次按压加了 readiness wait，契约也只检查第一次；第二、三次提交分别把 Alpha、Beta/Gamma 的按压改到标题前图标，J4-only 走查证明 Alpha 通过后仍留下 24 条 hard fail（每个桌面视口 12 条），从 Gamma、Beta 的 `click … Timeout 3000ms exceeded` 开始。第四次提交才给九次按压都加上等待与前图标瞄准，契约改为遍历每一个 heading press 并要求各自紧邻的 wait，另加两个 mutant 分别删掉后面的 wait、回退 Beta 的瞄准。在此之前，回退后八处瞄准或删掉任意一个后续 wait，所有测试与 mutant 仍然全绿。

为什么没拦住：修复按“第一个实例”写，测试也只钉第一个；同一份脚本里同名控件出现九次，后八次既没有断言也没有 mutant，回退不会变红。第一版还把“列表仍在绘制”当成原因，截图显示行早已绘制、按压落在悬停条上，文档随后按证据改写。

规则：修一个在脚本里重复出现的控件前先数清实例，每一处都给同样的等待与瞄准；契约用循环遍历每一处并逐处配 mutant；只钉第一处的测试不算修复，回退其余实例仍须变红。

证据：`7ca7f63a`（#644；`state/shots/loop-guards-j4` 走查 60 屏、0 hard failure）

## 2026-11-23 · 滚动位置在滚动事件里保存，卸载时不要回读容器
seen: 1

发生了什么：390×844 的手机会话列表在卸载清理里重新读 `scrollTop` 来记录位置。路由切换会在 passive cleanup 之前把容器摘下或折叠，回读只看到钳制后的 0，于是把读者滚到的位置覆盖掉；点击会话行 120 ms 后 `sessionStorage['kin.listScroll']` 已经是 "0"，增长重试没有东西可恢复，列表从顶部打开（dogfood 读数 400 → 0）。#642 已经给钳制后的恢复加了内容增长重试，但只覆盖“行高稳定后增长”的一条路径，浏览器 Back 仍然丢。#650 把滚动监听器最后看到的位置存进 ref，卸载时写这个值，成功恢复后再把同一个值种回 ref，使回写成为 no-op；两个 DOM 用例（卸载前被钳制、节流尾部）在 origin/main 上都红，第二个 mutant 恢复节点回读后也变红。

为什么没拦住：保存动作挂在卸载清理上，读的是当时的 DOM，而布局已经把容器钳到 0；测试只覆盖“行高增长后重试恢复”，没有覆盖“路由变化触发卸载时容器已被钳制”。tab 返回与浏览器 Back 是两条路径，前一条修好不代表后一条。

规则：用户滚动位置在 `scroll` 监听器里写进 ref 或存储；卸载清理只写这个已记录值，绝不重新读容器（它可能已被卸载或钳成 0）；tab 返回与浏览器 Back 各自走一次，并各配一条在旧树上会红的测试。

证据：`d937cc10`（#642）、`c51aa250`（#649）、`5a9aaf03`（#650）

## 2026-11-23 · 修好已登记缺陷的 PR 要在同一个 PR 里关闭那条例目
seen: 2

发生了什么：两天里 #611、#615、#632 三个修复 PR 落地时，各自 `## Open` 里的 gap-log 条目还开着，每个都要再花一个 docs-only PR 去移动它；每小时巡检直接读 `## Open`，修好的条目留在那里就会把做完的活重新派一次。`docs/plans/gap-log.md:25-27` 本来就写着“同一个 PR 移动”的规则，但没有任何执行点。#638 让 `rsi/runtime/gap_log_check.py` 拥有这条规则：PR diff 碰到某条 `## Open` 引用的路径时，要么声明该条目自己的文本（条目已移入 `## 已修`，且 gap-log 在 diff 里），要么写至少 20 字的 `Gap-log: none: <reason>`；merge.sh 在 reviewer 之前机械执行，不满足就退回。解析按标题锚定——文件头部散文同时提到两个标题，直接 `split('## Open')` 会切错区域（#611 的 brief 就踩过）。十条用例、八个 mutant、fill.md 的派发半边与 MANDATE 第 7 项一起落地。
2026-11-24 再次出现（守卫看不见的变体）：#675（`ee772863`）修好 routines 审批条的覆盖，但它开分支时 #674（`052bba66`）登记的条目还不存在，门读到的基线里没有这一条，于是放行了一份不再成立的豁免；条目留在 `## Open`，要再花一个 docs-only PR 才移到 `## 已修`，而下一轮 dogfood 以 `## Open` 为空作门（`deee67da`，#678）。同日 #692 在同一个 PR 里关闭了两条 820 粗指针的缺口（`266ea80d`），说明机制本身可行，缺的是对「分支早于条目登记」的识别。

为什么没拦住：规则只写在文档里，没有执行点；巡检只读 `## Open`，一个已修条目留在那里就变成新的待办。按字符串切标题还会被文件自己的说明文字骗过。

规则：修补一个已登记条目的 PR，必须在同一个 diff 里把该条目移入 `## 已修` 并引用落地提交；不能移动的写 `Gap-log: none: <20 字以上理由>`；守卫按标题锚定解析，并在合并门前机械执行。

证据：`8803abb8`（#638）；#632 的条目移动 `97020b18`

## 2026-11-23 · 弹层复用仓库已有的层栈与槽位，别自造原生 modal
seen: 1

发生了什么：#646 的 Mac 文件夹编辑器第一版用了原生 `<dialog>`，它把自身之外的一切变成 inert；新增行的机器菜单与文件夹浏览器 portal 到 `document.body`，于是渲染出来却点不到、聚焦不了，只有内联路径输入框能用。修法改用共享 Sheet 的桌面 `dialog` 模式，两种指针留在同一个非模态层栈里，由它仲裁嵌套 sheet、portal 层与焦点；测试断言 surface 是 Sheet（祖先里没有原生 dialog）并钉住居中的桌面形状，manifest mutant 破坏这条缝；真实控制台 1100×760 验证菜单能开、点击能落、dirty-close 仍然拒绝。同一家族的 #630 把 imported-session sheet 的 agent/status 行与关闭键放进 Sheet 的可滚动 body，滚一段 transcript 就把唯一的关闭控件带出屏幕；修法是给 Sheet 加 title 与 body 之间的可选 header 槽，行与关闭键留在滚动体之外，DOM 用例钉住它们在 `[data-sheet-body]` 外，mutant 把 header 移回 body 就红。

为什么没拦住：新面自己造了一层（原生 dialog、滚动体里的 header），没有复用仓库已经仲裁层叠、portal 与焦点的 Sheet；测试只证明内容渲染出来，没有在真实指针下点一次 portal 出去的菜单，也没有断言关闭控件在滚动体之外。

规则：新弹层用仓库已有的 Sheet 与层栈：桌面面用同一个非模态层，不引入原生 modal dialog；标题与关闭键放在滚动体之外的 header 槽；测试断言 surface 是 Sheet（祖先无原生 dialog）、关闭键在 `[data-sheet-body]` 外，并在真实指针下点一次 portal 出去的菜单。

证据：`d1ebed6f`（#646）、`db28ee30`（#630）

## 2026-11-24 · 复走自己新造的行不是裁决
seen: 1

发生了什么：#656 第三次 UX 退回的唯一幸存行是 `J9/mac: scroll-kept 2201 vs 320`，而全量首走
从未产生过它（`confirm.json` `reproduced=0 flaked=85`，五个视觉轴均 4.0）；PR 因此花掉最后一次
尝试，产品代码差点为走查噪声改道。

为什么没拦住：confirm 走查的行被当成与全量首走同级的证据，一次采样即可定罪；而「复走只该确认
首走见过的红」这条前提没有被任何代码检查。

规则：confirm-only 行必须第二次采样同样为红才可定罪；采不到第二样本就 fail closed（记录
`no verdict`），不得转成 FAIL。

证据：`rsi/runtime/ux-gate.sh:118-122`、#662 `7fa70112`、#656 attempt 3 的 `confirm.json`。

## 2026-11-24 · 程序化滚动不是读数
seen: 1

发生了什么：dogfood `20261124-05` 的 C1 首轮报「400 → 0」，看起来像 #650 的手机列表返回失效；
复查发现点击助手里的 `scrollIntoViewIfNeeded` 自己把列表滚到 0，应用随后正确恢复了 0
（`readings6.json` B0/B1/B2 均 `sivTop 0`）。所有不含该程序化滚动的真实手势试次都精确返回
420 / 517 / 434，包括 footer tab 路径，所以 #650 成立、首轮读数撤回。

为什么没拦住：harness 没有记录辅助函数是否滚动过列表，读数与手势来源混在同一个数字里。

规则：滚动类读数必须来自用户手势（wheel/touch），并记录辅助函数是否改过 `scrollTop`；由
`scrollIntoView` 造成的位置变化不算产品读数。

证据：`rsi/state/dogfood/20261124-05.md` §C1、`readings-c1-probe.json`、#650 `5a9aaf03`。

## 2026-11-24 · 「唯一入口」要随底层行长出自己的入口而复核
seen: 1

发生了什么：390×844、列表滚到底时，最后一条会话行中心 y=630 落在浮动「等待处理」条带
y 610–662 内；条带没有关闭控件，8 个真实 wheel 偏移都没有可命中点，点行打开的是等待审批的
另一条对话。2026-11-18 否决「相交就隐藏」的理由是「条带是唯一入口」，但行本身此后已带待批
计数与橙点。

为什么没拦住：命中测试只覆盖了决策卡（`FloatingApproval.tsx:223` 让位于 `[data-kin-hit-row]`
与 `[data-kin-reading]`），条带只测 `[data-kin-reading]`（`:254`）；会话行没有
`data-kin-hit-row`。

规则：任何自称「唯一入口」的浮层，必须在底层行获得自己的入口后重新做一次最大滚动位置的
`elementFromPoint`；被覆盖的行要么可命中，要么浮层让位。

证据：dogfood `20261124-05` 的 `readings9.json` + `phone-p10-imported-bottom.png`、#661
`4bb92c19`。

## 2026-11-24 · 按 title/文本点击的测试要先证明它点的是画出来的那个
seen: 1

发生了什么：390 的文件面板里 `button[title="notes.md"]` 有 5 份 DOM 副本，其中 4 份在负坐标或
被覆盖；820/1100 同样有 5–7 份。一次「点不到」的读数其实是点在了隐藏副本上，换成唯一可命中的
那条全宽行后，三个宽度都在 1 秒内打开 diff。

为什么没拦住：选择器只断言存在，不断言可见与命中；`getByTitle` 默认接受隐藏元素。

规则：点击类断言的定位器必须先 `elementFromPoint` 命中自身（或用可访问名 + 可见性过滤），
否则测试证明的是 DOM 里有这个节点，不是人能点到它。

证据：dogfood `20261124-05` §C5/§F3 与 `readings7.json`。

## 2026-11-24 · 故事里的验收数字要带种子
seen: 1

发生了什么：已签的 `KIN-CONTINUE-007` 写「一屏 8 条完整对话行」，dogfood 用同一默认折叠在
820 量到 **10** 条（Alpha 2 + Beta 5 + Gamma 3）；差异来自种子集的 Gamma 条数（1 vs 3），
不是回归。

为什么没拦住：故事把种子相关的数字写成绝对验收，读者无法判断 8 是缺陷还是种子差异。

规则：涉及条数/行高的验收数字必须写明种子或 fixture；换种子重测只能判「种子差异」，除非同一
种子复现。

证据：`docs/product/stories/KIN-CONTINUE-007.md`「现在」一节、dogfood `20261124-05`
`readings.json` `C4-820-scan`。

## 2026-11-24 · 瞬时传输失败不能让已通过的一轮作废
seen: 1

发生了什么：lane 过完全部检查、提交之后，一次 `git push` 遇到 TLS 抖动，整轮交付就丢了：提交正文记录的 #84（2026-11-15）与 #693（2026-11-24）各发生一次，每次都要有人去找那个提交、手工推分支、手工开 PR。更糟的是失败还会计入 `count_fail`，把一次网络抖动当成 runner 故障喂给熔断器。

为什么没拦住：推送写成单次 `push -q -u`，没有重试，也没有“服务端已接受但连接先断了”这条路径；失败的终态只有“lane 失败”，分不出“工作没做完”和“工作做完了只是没送达”。

规则：不可重放的投递（push、开 PR）先有界重试（次数与间隔可覆盖），每次失败后对账远端 head：已落地就不再重复；最终失败记为独立终态（`delivered-unpushed` 加本地 SHA 与恢复指令），不计入 runner 失败；重试环里的每个网络调用都有自己的超时。

证据：`9af7fe20`（#694；八个用例、含“已落地的推送不重复”与有界超时用例）

## 2026-11-24 · 整串参数要拆开或拒绝，不得原样记成一条永不匹配的路径
seen: 1

发生了什么：调用方把 `"$PATHS"` 当一个带引号的参数传给 `lanes.py claim`，argv 里只有一个词，claim 把整串记成一条永远匹配不到文件的路径；`--worker-contract-check` 随即把每个被改的文件都判为足迹之外，行 3 `delete-pagesb2c-del` 失去 claim，空转了一个 fill 周期（followup 1832，2026-11-24 07:36）。

为什么没拦住：入口只校验“非空、不过宽”，没有校验“每个词元本身像一条路径”；一个永不匹配的 claim 看上去和一个很窄的 claim 一样合法。

规则：声明范围的命令对每个 `--paths` 参数按空白拆分；整段文本本身是真实文件或目录时保持原子（带空格的已跟踪路径有四个）；拆出非路径词元时退出码 2 并引用该词元与整段参数，不得悄悄记成更窄的范围。

证据：`8a901c2f`（#690；claim 与 cloud-claim 两条入口、六个 mutant）

## 2026-11-24 · 为过行数闸门而拆出的切片，被甩出的部分要按名收回
seen: 1

发生了什么：RN 的切片要过合并线的行数上限，拆分时把本该跟着已合并代码走的东西甩了出去，之后靠“restore”PR 一条条补回：R2a 删掉了 `pairingLink.test.ts`、把 `transport.test.ts` 砍到只剩两个边界，代码合了、证明没合，直到 #677 才补回（`0c0b8c0c`）；R4a 的任务事件流模块在 #693 才恢复（`b79c0511`）；#698 被合并线量到 1049 行、超过 1000 的上限，只好把重试 `start()` 的修复连同测试单独停放，并在 lane followups 里记一笔待恢复（`82409ace`）。

为什么没拦住：行数上限只数改动行，不问“被甩的是代码还是它的证明”；拆分后没有地方强制登记被甩出的文件名与收回 PR，下一片是否带回它全靠记忆。

规则：为过行数上限而拆分，只能按意图或文件拆，不能把已合并代码的测试甩出去；被停放的部分必须在 followups 里写明文件名、来源提交与负责收回的行，收回的 PR 引用该行。

证据：`0c0b8c0c`（#677）、`b79c0511`（#693）、`82409ace`（#698）

## 2026-11-24 · 读者是否在跟随，读记录下来的意图，不读实时距离
seen: 1

发生了什么：「新进展」药丸判断读者有没有看到末尾时，读的是实时的“离末尾多远”。J16 的 820×1180 走查把读者停在末尾上方 140px，随后到达的回复被记成“已看到”：底栏是 transcript `clientHeight` 的一部分，底栏让出一行（药丸落下、等待条收起）就会让距离缩小而读者根本没滚动，96px 的“已追上”判断因此答了“追上了”（`25e24186`，#683）。

为什么没拦住：#605 当时的修复和测试只覆盖了“滚动造成的距离变化”，没有摆出“布局无滚动地改变距离”这个前置状态，距离判据也没有被读者真实意图替换。

规则：任何“读者是否还在跟随”的判断读读者自己的滚动或本页选择的落点所记录的意图（`stickToBottomRef`），不读实时距离；测试要摆出“底栏让出 40px 且没有滚动”的状态，并在旧判据上看到它红；放得下视口的 transcript 不发提示。

证据：`25e24186`（#683；`TaskDetailPage.newActivityPin` 的回归用例在恢复实时距离判据后变红）；先前 #605 `93320cd5`

## 2026-11-25 · 移动测量边界时，测量器里的每一份旧值也要同改
seen: 1

发生了什么：拆 9c 时发现 `rsi/runtime/ux/measure-list-shell.mjs` 在 `:69`、`:125`、`:291`
把 767.98 硬编码成自己的边界（`:19`、`:65` 的注释也各有一份）。若只把 `.touch-lg` 粗指针臂移到
1023.98 而不改仪器，它在 820 会打印 `floor-now: off`，并在自己的 `--self-test` 上失败——同一份
「边界」在产品和仪器里各有一份拷贝，仪器量的是旧世界。

为什么没拦住：仪器现有的 `--self-test` 只证明脚本能跑完，不证明它测的边界等于产品当次的边界；
边界值不是从产品读出来的。

规则：改任何被测量的边界（断点、最小值、条数）时，同一个 PR 改掉测量器里的每一份拷贝，并让
`--self-test` 或 mutant 证明「产品边界 == 仪器边界」；否则仪器的绿灯只是旧边界的绿灯。

证据：`rsi/state/STATUS.md` 2026-11-25 07:26「The 9c split and the instrument defect it
exposed」；`rsi/runtime/ux/measure-list-shell.mjs:19/:65/:69/:125/:291`。

## 2026-11-25 · 会让每次重试都必然失败的判据或残留状态，要自带出路
seen: 1

发生了什么：#722（`0634a37b`）给合并 gate 加了 docs scope：只改 markdown 的 PR 只跑 stories、ux-spec-refs 与 doc-refs，而 doc-refs 在 ui/Go/Python 测试引用了改动文档时 fail closed。`scope_of` 却从不降级，这样的 PR 每次 gate 都必红、rework lane 怎么改也改不绿，mobile-contract-settle lane 因此被退回三次；`f4c5244e`（#749）让 `scope_of` 在测试引用改动路径或文件名时直接降级为 full，check.sh 的 fail-closed 留作兜底。同一天另一形状：`worktree add -b` 半途失败会留下一个 0 提交、没有 worktree 的 `rsi/<slug>` 分支，此后每次派发都死在“分支已存在”，lane 2 在 rn-gate-timeout 上一直红（`01310718`，#735 改为复用该空分支并快进到 origin/main）。

为什么没拦住：两处都只测了“判据会拦”和“正常路径能过”，没测“拦下之后下一轮怎样才能过”；fail closed 被当成终点，而不是“把调用方引到能跑的那条路”。

规则：写 fail-closed 判据或可能半途失败的步骤时，同一个 PR 里写清并测试出路：被拦的输入下一轮会走哪条能变绿的路径（降级到完整检查、复用残留状态、或显式 needs-ceo），并用一条“连续两轮同一输入”的用例证明第二轮不会再以同样原因失败；作者无法通过改代码修好的失败不得计进 rework。

证据：`0634a37b`（#722）→ `f4c5244e`（#749）；`01310718`（#735）（2026-11-25）

## 2026-11-25 · 清理挂在 EXIT trap 上时，成功路径解除 trap 前要先显式清理
seen: 1

发生了什么：#724（`47261f5f`）把 lane 的 cwd 扫尾与模拟器关机放进 `lane.sh` 的 EXIT trap，但成功路径先 `rm -rf "$LK"; trap - EXIT` 再退出，trap 根本不跑——每条开了 PR 的 lane 都把 worker 启动的模拟器和 setsid 子进程留在机器上；当天两台遗留模拟器让主机 load 在 100–600 持续一个多小时，压力门关着、四个返工停摆。`fac30e62`（#745）抽出 `lane_release_host`，在成功路径 `finish done` 之前显式调用；第二个提交又把调用挪到 `finish done` 之前，否则 lane 已报空闲而清理还在跑，merge 可能在同一 worktree 起验证进程又被清理杀掉。

为什么没拦住：#724 的 hermetic 套件只模拟了被看门狗杀掉的那条路，成功路径上 trap 被解除这件事没有任何用例；“EXIT trap 总会执行”被当成事实，而同一脚本里就有 `trap - EXIT`。

规则：把清理挂在 trap 上时，先 grep 同一脚本里所有 `trap -`/`exit` 前的解除点；解除 trap 的成功路径必须显式调用同一个清理函数，且在“标记完成/释放锁”之前调用；测试同时覆盖被杀路径与成功路径，并用 mutant 钉住清理与完成标记的先后。

证据：`47261f5f`（#724）→ `fac30e62`（#745）（2026-11-25）

## 2026-11-26 · 浮层压住输入控件等于不可达——正文可盖，输入不可盖
seen: 3

发生了什么：2026-11-25-22 的 390 dogfood 里，回答问题的「其他」自定义输入框被浮动批准条压住：预设选项 44px、点中心命中自己，输入框却点不到；同一个 820 下输入框可点。`01c7ceb4`（#737）把它登记进 `docs/plans/gap-log.md`，行 35 修复中（`rsi/state/briefs/phone-question-field.md`）。
2026-11-26 再次出现：#757 第一版只在 768 以下让浮动批准条让位，并给问题卡打了一次性的 `phone` 标记；UX gate 的 820 iPad 读数显示展开的决策卡仍盖住第二张问题卡的输入框焦点环并截掉「提交」按钮底部，最后一个提交才让它在所有宽度对每个 hit row 让位（`fcf23678`）。
2026-11-28 再次出现：390 下浮动「等待处理」条与「需要权限」卡盖住排队消息的「上移」按钮；按钮中心与上下四分位的 `elementFromPoint` 都不命中按钮，真实 CDP 触摸也不改变 daemon 的队列顺序。#859 给排队 pill 补 `data-kin-hit-row`，并让 transcript 在手机宽度付出浮动面高度的 clearance（`41ee84da`）。

为什么没拦住：让位判据的锚点是 `data-kin-hit-row`（列表行）与 `data-kin-reading`（正文），输入框两个都没有（`ui/src/components/cards/FloatingApproval.tsx:262` 的 `covers(...)`）；既有回归用例只证明行和正文可点。2026-11-22 的取舍（`rsi/DECISIONS.md:166`）只说了「正文可被覆盖」，没有区分输入框。

规则：浮动卡片/条带在任何宽度压住一个可交互控件（输入、按钮、可选行）时，必须让位或在同一屏内可关闭；只有正文段落可以被覆盖。证明用真实指针或 `elementFromPoint` 在 390 与粗指针 ≥768 各点一次被盖控件本身，覆盖者的存在不算证据。

证据：`rsi/state/dogfood/20261125-22.md`（F2 回答问题 · 390）、`docs/plans/gap-log.md`（#737 `01c7ceb4` 登记）、`rsi/state/briefs/phone-question-field.md`。

## 2026-11-26 · 工作已验证但 PR 不存在，等于没交付
seen: 2

发生了什么：① 2026-11-25 23:52，一条 lane 的 `gh pr create` 连续三次 502；分支 `28e4326b` 已推送、9 文件 +693/−20、64/64 jest、18/18 mutant 红，但合并车道只看得到 open PR，19 分钟后才由 CEO 用 REST 补开 #738。② 2026-11-26 05:0x，row 31 跑了 52 分钟、测试与 mutant 全绿后死在模拟器步骤，因缺 PR body 被 red-first 判失败，240 行已验证代码滞留到 06:24 才由后续 lane 转成 #752（`b13c5b1c`）。

为什么没拦住：lane 的完成判据是「提交 + 推送」，PR 创建被当成收尾动作；它失败时没有留下合并车道能读的记录，`lanes.py status` 也只显示 lane 结束。

规则：PR body 是 lane 的第一件产物，不是最后一件；`gh pr create` 失败时写 `state/lanes/<slug>.pr-missing`（含 branch、sha、body 路径），并让 `lanes.py status` 与合并车道能据此接管；body 或证据未完成不算 done。

证据：PR #738（`28e4326b`）、`rsi/state/lanes/rn-list-restore.pr-body.md`、PR #752（`b13c5b1c`）、`rsi/state/followups.md` 2026-11-26 条目。

## 2026-11-26 · 签故事前先量平台的事件载荷，键盘类验收格要有该平台的证据
seen: 2

发生了什么：KIN-MOBILE-001 §5 的「Enter 发送、Shift+Enter 换行（外接键盘）」签进了故事（`docs/product/stories/KIN-MOBILE-001.md:102`），直到 row 36 才量到：RN 0.88.1（`mobile-rn/package.json:21`）的 `TextInputKeyPressEventData` 只带 `key`、`target`、`eventCount`，没有 shift/meta（`mobile-rn/node_modules/react-native/Libraries/Components/TextInput/TextInput.flow.js:99-105`），而多行框的 `submitBehavior` 默认 `newline`（同目录 `TextInput.js:449-469`）——Return 不可能同时发送与换行。已签的父规则是手机用发送键（`docs/product/stories/KIN-START-001.md:45`）、Mac 用 ⌘Enter（`docs/product/stories/KIN-CONTRACT-001.md:67`）。
2026-11-26 再次出现：KIN-MOBILE-001 §8 已签的「未读数与待批计数以服务端为准」承诺了产品没有的按会话未读——唯一的未读是 routine 徽标（`internal/api/api.go:582`），store/api 里没有任何已读标记，RN 也没有 routines 面，只能事后改措辞并记 DECISIONS（`c7061e26`，#774）；同日 RN 空列表的提示指向一个手机上不存在的「新建对话」入口（`6437b04d`，#766）。

为什么没拦住：故事评审读的是意图文案，没有一条要求「这个格子的行为在该框架的事件载荷里存在」；框架的能力边界从未被抄进契约，直到一条 lane 要动手时才撞上。

规则：任何承诺按键、手势或系统事件的验收格，签名时附上该平台事件载荷的 `path:line`（字段列表）与一个最小验证；载荷不支持的组合改成该平台已实现的动作，或明确写成「仅 web」。发现已签的格里不可能的行为，按 row 36 的方式改措辞并记一行 DECISIONS，不硬造实现。

证据：`docs/product/stories/KIN-MOBILE-001.md:102`、`mobile-rn/package.json:21`、`TextInput.flow.js:99-105` / `TextInput.js:449-469`（RN 0.88.1 安装树）、`rsi/state/STATUS.md` 行 36。

## 2026-11-26 · 按路径裁剪检查范围时，范围从「谁读这个文件」推导，不从文件所在目录推导
seen: 2

发生了什么：#763 给 CI 加了按 diff 裁剪的 changes 分类器，首版有两处把会被测试读到的文件判成了「无需检查」：`rsi/runtime/ux/journeys/*.json` 由 `scripts/journeys_seed_test.py` 经 `rsi/runtime/ux/spec.py` 读取，却没有任何套件写出它的路径，于是改旅程被当成文档、跳过了它唯一的执行者 journeys 作业；`docs/adr/0036-*.md` 和 `scripts/check.sh` 分别被 `mobile-rn` 的 `importContract.test.ts`、`checkJob.test.ts` 点名，但对应分支从不问 mobile-rn 的套件，新的 mobile-rn 作业恰好在它钉住的那些 diff 上被跳过。评审返工的第二个提交才补上（`1effe5a3`）。
2026-11-29 再次出现：#879 改到共享 api client 与 media helper 时最初没有正确映射到受影响 journeys，stop/cancel 红行无法归因或被迫全数定罪；修复把共享 client 保守映射到所有受影响 journey（`99df43f8`）。

为什么没拦住：分类器的 10 个用例都按「目录 → 作业」举例，没有一例是「文件在 docs/rsi 目录里，但被某个测试间接读取」；判据只匹配测试源码里写出的路径或文件名，经由加载器间接读取的文件不在其中。

规则：按路径给检查定范围时，先列出每个作业的输入文件（包括被加载器、glob、fixture 间接读取的），再判断一个改动能否跳过它；分类器的用例必须包括「看似文档、实为测试输入」的路径，分不清的归 code（fail closed）。

证据：`1effe5a3`（#763，返工提交 `fix(ci): classify the ux tree as code and let mobile-rn tests scope rn`）

## 2026-11-26 · 行数上限要在产出方量，不要等最后一道门
seen: 1

发生了什么：Hub 登录（#778）由 NAS 一次性交付了 token store、Hub 认证、带 cookie 的传输、配对页接线、下游 session 透传和中英文案，合并车道量到超过 1000 行的上限；巡检按「一项完整能力、近一半是测试与 mutant」给了 `size-ok` 豁免，最终压扁合并为 35 个文件、+1605/−98（`bea7329e`）。worker 收到的只有一句「约 800 行」的文字提示，lane 和 NAS 都没有量行数的命令，超限要到合并车道才第一次被量到——此时 gate 槽位、评审和一轮返工都已经付出去了。

为什么没拦住：上限只在 `rsi/runtime/merge.sh` 里计算；产出端没有同一算法的工具，也没有「超限不推送、不开 PR」的判据；豁免由巡检自批，没有要求先拆。

规则：任何有上限的度量，产出方（lane、NAS worker、交接自检）用与最后一道门同一份实现在推送前量，超限就不开 PR、写 followups 拆分；豁免只能是 CEO 显式写入、注明为何不能拆，不由巡检自动生成。

证据：`bea7329e`（#778）；`rsi/state/merge/rn-hub-signin.size-ok`；修复见 PR #788（`rsi/runtime/diff-size.sh`，未合入）

## 2026-11-26 · 带秘密的流程里不加调试日志，临时日志不得进提交
seen: 2

发生了什么：RN 证据刷新的 lane 为排查配对，在 `mobile-rn/app/pair.tsx` 的配对 catch 里加了一条 `PAIR_DEBUG` 的 `console.error`，输出这个携带配对 token 的流程的错误详情；它被「提交剩余改动」的兜底提交一起带进分支（`e31969c6`），还让一个纯文档的 diff 变成了代码 diff，后续提交才把 catch 恢复成与 origin/main 逐字节一致（`314a5830`，#770）。
2026-12-01 再次出现：#939 分支上的兜底提交 `1d302cb7` 带进 5 条 `[diag]` console.log，在线程路由和对话 effect 里打印已存会话的 origin 与捕获到的错误串；分支上另起 `7468879d` 删掉后才合入（`5b01b03c`）。

为什么没拦住：兜底提交「commit remaining edits」不区分有意改动和排查残留；没有任何检查对 secret-bearing 文件里新增的 `console.*` 报警，自审只看了文档部分。

规则：在配对、登录、token 交换等携带秘密的代码里不加调试日志；确需排查时只打印不含秘密的阶段名，并在提交前 `git diff origin/main -- <文件>` 确认已撤掉；兜底的「提交剩余改动」前先逐文件看 diff，发现排查残留就丢弃，不提交。

证据：`e31969c6` → `314a5830`（#770，`fix(mobile-rn): drop the pairing catch debug log`）

## 2026-11-27 · 云端作业的基线量作业自己的记录，不量 brief 的自述
seen: 1

发生了什么：NAS 上从 11-24 15:54 起的每个作业都建在 `ee7728631d` 上，而当时已发布 bundle 的头是 `e9ea9d8b`（#793，01:49 合入）；20 份 `status.json` 里 19 份一致，不是偶发。作业按 brief 里的基线自述「跑在 main 上」，直到巡检在 04:33 直接读作业记录才发现——期间所有云端交付都是在一个三天前的树上长出来的。

为什么没拦住：`nas-lane.sh` 只认自己 checkout 出来的树；没有任何一步把作业实际建在其上的 SHA 与已发布 bundle 的头做比较，`status.json` 里的 SHA 也没有消费者。

规则：云端作业的基线以作业自己的记录为准——每次分发把「作业实际建在其上的 SHA」与「已发布产物记录的头」各写一行，两者不等就不派；巡检读 `status.json` 的 SHA，不读 brief 的自述。

证据：`ee7728631d`（19/20 `status.json`）；修复 PR #799（`rsi/runtime/nas/nas-side/nas-base.sh`，未合入）

## 2026-11-27 · 引行号否认一个能力的句子，会随邻座 PR 一起过期
seen: 1

发生了什么：`rsi/DECISIONS.md:194` 用「对话头今天只画返回与用量（`mobile-rn/src/screens/ConversationView.tsx:600-632`）」把 RN 的标题判成不存在。该区间在 `1e9d0b47` 上是离线/重试块；#753 `d33326fb`（11-26 07:25，比这条决定早 27 分钟合入）已经在 `:661` 渲染 `testID="conversation:title"`，今天在 `4d0856bc:1006`（`accessibilityRole="header"` 在 `:1002`）。合同因此连续两轮把已发布的事实写成缺口。

为什么没拦住：句子引的是行号区间，不是一条会因为能力存在而变红的测试；邻座 PR 改了同一个文件后，没有任何一步重读被引用的区间，评审也只核对了「有 path:line」。

规则：合同或 DECISIONS 里否认某个能力的句子，必须点名「能力若存在就会红的那条测试」，不能只引行号；同一文件有 PR 合入时，重读并复量该句。

证据：`d33326fb`（#753）、`4d0856bc:1006`；修复 PR #801（`docs/product/stories/KIN-MOBILE-001.md` + `rsi/DECISIONS.md`，未合入）

## 2026-11-27 · 一次只读一格的合同复查不是复查
seen: 1

发生了什么：03:16 的 §2d 复查结论是「KIN-MOBILE-001 没有非真机缺口」，但它只读了 §5 的「撤回」格，没读同一节的「慢」格；「慢：发送按钮转圈但草稿仍可编辑」（`docs/product/stories/KIN-MOBILE-001.md:101`）在 `cf62febe` 上确实没有转圈——`ActivityIndicator` 在 `ConversationView.tsx` 里一次都没出现。缺口又活了 3 小时，直到 05:20 重读才发现，由 #800 `4d0856bc` 补上。

为什么没拦住：复查记录只写了结论，没写「读了哪几格、每格判什么」；一个格子通过就被当成整节通过。

规则：合同复查逐格列出「读了哪一格、结论是什么」；只读一格就下「没有缺口」不算复查，报告里也不许写成整节通过。

证据：`4d0856bc`（#800）、`docs/product/stories/KIN-MOBILE-001.md:101`


## 2026-11-27 · 同步工作树后验证下一步要用的分支
seen: 1

发生了什么：NAS 接收流程修复了干净工作树位于较新主线时无法导入的问题，但第一版用分离 HEAD 检出交付提交。下一轮返工会在分离 HEAD 上提交，而推送脚本推的是原分支，导致返工无法交付（`63142f50`）。

为什么没拦住：第一版用例只证明 HEAD 到了包里的提交且可以发布，没有验证后续返工使用的分支也指向该提交。

规则：同步交付提交后，同时断言 HEAD 的提交和所附着的分支，并验证旧提交仍可达。后续会继续在该工作树提交时，验收至少覆盖一次按分支推送的路径。

证据：`63142f50`（#804，正文记录两轮修复及分支附着断言）

## 2026-11-28 · 换皮要覆盖「不是屏幕的容器」，暗色要有一张空态证据
seen: 1

发生了什么：#821 `8fc29211` 把 RN 各屏改成通过主题 token 上色，但分栏容器 `mobile-rn/src/layout/SplitListLayout.tsx` 不画自己的底色——820 暗色下左边列表是暗的、右边空阅读栏还是白底配深色文字，切一次亮暗可复现，不是旧帧。它不在 #821 的验收里，直到 #842 的证据刷新拍到 820 暗色空栏才记成 D4；#845 `c853ac1f` 在分栏根上补 `colors.bg`（`SplitListLayout.tsx:113`），加 `SplitListLayout.dark.test.tsx` 三个暗/亮用例与 `splitPane.mutants.json` 4/4 红。

为什么没拦住：#821 的验收按「屏幕」清单逐屏走，布局容器不是屏幕，没有一条测试或截图覆盖「暗色 + 空态」；当时的暗色截图只拍了有内容的阅读态。

规则：换皮类改动要枚举所有可见容器（屏幕、分栏、根容器），并在暗色下对每个面拍一次空态；验收清单按目录树列，不按已知屏幕列表列。

证据：`8fc29211`（#821）、`e9ad0423`（#842 的 D4）、`c853ac1f`（#845）；`rsi/state/sendback/done/rn-dark-split-pane-071715.md:15`

## 2026-11-28 · 守卫的可见面清单按目录树枚举，未列出的目录默认算可见
seen: 1

发生了什么：#843 `55a2837c` 把「手机可见改动必须带当前头截图或写诚实缺口」写进合并门，但 `rsi/runtime/screenshots-obligation.sh:31` 的 `RN_VIS` 只列 `mobile-rn/(src/screens|src/native|app)/**/*.tsx`；#845 `c853ac1f` 只改 `src/layout/` 与 `EVIDENCE.md`，正好是清单不问的一类可见改动，最后是独立评审在 `rn-dark-split-pane-071715.md:15` 退回要求补当前头截图，不是机械义务行拦下的。

为什么没拦住：清单是手写目录的枚举，缺一个目录就等于缺一类面；门只问「有没有截图或豁免」，不问「这个文件该不该被问」。新增目录时没有人会被提醒去改守卫。

规则：守卫的可见面清单按目录树枚举（`mobile-rn/(src|app)/**/*.tsx` 去掉 tests/specs/mutants），未列出的目录默认算可见（fail closed）；新增目录不需要再改守卫。

证据：`55a2837c`（#843）、`c853ac1f`（#845）；修复 row 97（`rsi/runtime/screenshots-obligation.sh` + 其测试与 mutant，NAS 在跑）

## 2026-11-28 · 稀缺不可逆资产默认冻结，单次动用要逐项批准
seen: 1

发生了什么：Codex Full reset 是能把周用量归零的稀缺资产。2026-11-27 自动巡检把 4 张全部用完：只有 11/30 那张在周用量 97% 时合规；12/1 那张在周用量仍有 53% 时因为 5h 窗口满被用掉，12/12 与最后一张又在周用量 13%/31% 时消耗，并越过用户所说的 12/2 到期边界。用户指出后复盘，#855 把冻结规则写进 MANDATE、director、fill 与 pulse-serial（`f5ebe630`）。

为什么没拦住：授权只停在散文里，「快用尽」「最早到期」没有机器可检查的截止日与数值阈值；执行者把可自然恢复的 5h 压力误当成需要重置周用量的理由，也没有单次批准、收益重验与最后一张保护。

规则：reset、付费替换、抽奖、点数、credits 等稀缺不可逆资产默认冻结；每一次动用都要有用户对该次的明确批准、书面边界、执行前实时余量/到期日/用量/未完成任务的重验，并记录前后读数；最后一份永不自动动用；到期不制造需求，短窗口额度不足时优先等待、排期、降级或换模型。

证据：`f5ebe630`（#855；事故复盘 `rsi/state/INCIDENT-20261127-codex-full-reset.md`）

## 2026-11-28 · 合同写出的格式就是闸门必须吃的格式
seen: 1

发生了什么：worker 合同要求写 `## Screenshots` 段，`rsi/rn-usage-i18n` 也按这个格式诚实地写了 `none: <内存/交换不足的原因>`；截图义务门却只识别同一行里的 `Screenshots:`，完全读不到标题下面的段落，把一条按合同写好的 PR 打回，白烧一轮 sendback。#852 让闸门读取该标题段，并补 empty/short/link/invisibility 五个正反夹具（`bdd26c56`）。

为什么没拦住：合同与解析器各自演进，测试喂的是解析器方便的 inline 形式，不是合同真正要求作者写出的标题段；两边都“看起来有 Screenshots”，但字节形态不同。

规则：合同、模板或 worker brief 里写出的每种输入格式，都必须原样变成闸门夹具；改合同格式与改解析器必须在同一个 PR，正反例各一条。作者按合同写出来却被机器拒收，先修机器，不让作者猜第二套格式。

证据：`bdd26c56`（#852）

## 2026-11-28 · 共享文案 key 要按每个客户端的真实 catalog 扫一遍
seen: 1

发生了什么：RN 用量页的 caption 打成 `progress.input 1.0k · progress.output 500`，因为共享 catalog 里的真实 key 是 `chat.progress.input` / `chat.progress.output`；RN adapter 在 miss 时原样返回 key，用户看到的就是程序内部路径。扫描全量字面量 `t("…")` 后发现整个手机客户端正好有两个 missing key。#851 把调用改到正确 key，并新增扫描 `mobile-rn/src` 与 `mobile-rn/app`、同时解析 zh/en 的 `i18n.keys.test.ts`（`5f8a8331`）。

为什么没拦住：相关组件测试用 identity `t`，key 错了也原样通过；两个客户端共享文案但没有一条检查把“代码里引用的 key”与“每个 catalog 里存在的 key”对齐。

规则：新增或改文案 key 时，在同一个改动里扫描该客户端全部字面量 `t("…")`，证明它在 zh/en 两份 catalog 都能解析；至少一条用户可见文本穿过真实 adapter，禁止用 identity mock 证明文案正确。key fallback 能画到屏幕上时，missing key 必须按用户可见缺陷处理。

证据：`5f8a8331`（#851）

## 2026-11-28 · 浮层不能吞掉穿过它的滚动手势
seen: 1

发生了什么：390 手机控制台的「等待处理」strip 是 `position: fixed`；手指或 wheel 从 strip 上起步时，浏览器把手势命中给它，底下的对话或设置滚动体收不到 pan，条带所在位置变成一条滚动死区。#861 让垂直 pan 越过 8px slop 后转发给 `elementsFromPoint` 找到的底层滚动链，wheel 按 pixel/line/page 归一化，子滚动器到底后把余量交给祖先，sub-slop 仍是 tap、横向手势不受影响（`907fe28a`）。

为什么没拦住：既有测试只证明 strip 能点、能打开任务，没有人在 strip 本身上发起一次滚动；`touch-action` 与浏览器取消 pointer stream 的行为也没有进入验收。

规则：固定浮层覆盖可滚动内容时，验收必须包含“从浮层上起步的垂直 pan/wheel 会滚动底层内容”；同时证明轻点仍是轻点、横向手势不被改造、嵌套滚动器到底后余量继续上传递。只测浮层自己的点击，不算证明它可共存。

证据：`907fe28a`（#861）

## 2026-11-28 · 版本控制路径分类要用机器格式，重命名和引用路径都要进夹具
seen: 1

发生了什么：#865 第一版让 release gate 按路径判断“是否用户可见”，独立复审抓到两个边界：git 默认的 rename detection 会把“ shipped 文件移动进 docs/”显示成只有 docs 目的地，删掉 shipped 路径这件事被隐藏；Unicode 路径又被 git C-quote 成八进制转义字符串，绕过 `docs/` 与 `.md` 后缀排除，纯文档也会触发节点重启。同一 PR 返工后用 `--no-renames` 与非引用路径格式补上两类夹具（`3304278b`）。

为什么没拦住：分类器把 git 给人看的输出当成稳定机器格式；夹具只有普通 ASCII 路径，没有 rename、删除、Unicode、空格或引号路径。

规则：任何按 git 路径分类的判据都使用机器格式（如 `--no-renames`、NUL 分隔或显式 decode），并把 rename、Unicode/空格/引号、删除与“shipped → docs”移动写进夹具；解析不了或身份不明时 fail closed/按可见处理，不能让编码形式改变发布或放行结论。

证据：`3304278b`（#865）

## 2026-11-29 · 发送时被禁用的输入框，重新可用后要把焦点还给读者
seen: 1

发生了什么：820×1180 触屏（iPad 竖屏）上，在回答末尾用 composer 发出一条追问后消息入流、composer 清空，但焦点落在 `BODY`：一次真实键盘 Meta+Enter 的轨迹是 t=1379 textarea → t=1387 `disabled` → t=1449 `blur` 到 `BODY` → t=1466 重新可用，此后到 t=2666 每 100 ms 采样都是 `BODY`；在 44×44 发送按钮中心做真实 CDP 触摸发送，1.5 s 后同样停在 `BODY`。原因是发送期间 textarea 被 `disabled={disabled || busy || stopping}` 禁用（`ui/src/components/chat/Composer.tsx:1212`），浏览器在禁用时把焦点移走，发送结束重新启用后没有任何代码放回（`submit()` 只清空草稿）；而 P16 的 done-means 3 要求「composer 清空并保持焦点」（`rsi/GOAL.md:47`）。

为什么没拦住：DOM 测试断言的是消息入流与草稿清空，没有一条读 `document.activeElement`；这条路径只有走查能看见。

规则：发送期间会被禁用的输入控件，必须在重新启用的下一帧把焦点还给读者——且只在这次发送由 composer 自己发起、读者没有在发送期间移开焦点时；触摸按钮与键盘两条发送路径各一条断言，另加一条「读者已移开则不抢回」。

证据：`rsi/state/shots/dogfood-20261129-01/probe-820-focus.json`（不入库）；修复 #870 `8138bd4c`，测试 `ui/src/components/chat/Composer.focus.dom.test.tsx`。

## 2026-11-29 · daemon 拼好的句子经投影层直接渲染，就会绕开本地化
seen: 1

发生了什么：390×844 中文界面里，运行中排队一条追问后按「停止」，任务确实在 363 ms 离开 running，排队消息被有意丢弃（`/api/tasks/:id/prompts` 从 1 条变 `[]`），但转录用红色错误块显示英文原句 `1 queued prompt(s) discarded with the canceled task`；这句由 daemon 拼好（`internal/store/pending_prompts.go:460-463`），投影层只保留整句（`ui/src/components/chat/transcriptProjection.ts:1278`），中文界面没有副本，还把对话叫 task（TASTE 2）。

为什么没拦住：已有测试钉住的是「排队消息不能静默消失」（`ui/src/components/chat/transcriptProjection.test.ts:3921`），只断言错误事件存在，不断言读者看到的语言与样式；错误通道的本地化映射 `friendlyErrorLabel` 只认取消噪声与超时（`ui/src/lib/friendlyError.ts:17-27`）。

规则：daemon 发来的句子要在投影层被当作数据（计数/类型），用带计数的 i18n 键渲染成普通说明行；测试必须钉住中文与英文两种读者可见文案，并断言英文原句不出现——只断言「有报告」不算。

证据：`rsi/state/shots/dogfood-20261129-01/probe-f2.json`（不入库）；修复 #871 `95d1625a`，新键 `chat.discardedPrompt` / `chat.discardedPrompts`。

## 2026-11-29 · 删除前先完成全部保留证明
seen: 1

发生了什么：#880 的 lane 退休第一版先删 worktree，再检查本地 branch tip 是否已经推到远端；如果 lane 有未推送提交，worktree 已没、branch 还在，恢复成本全部由人承担。复审发现后才把 remote-ancestry 证明移到任何删除之前，并要求拒绝时两个对象都保留。

为什么没拦住：删除被写成了收尾清理，而不是不可逆点；第一组测试证明的是“能退休”，没有证明“拒绝时什么都不删”。

规则：删除 worktree、branch、数据或外部资源前，先完成全部“必须保留”的证明（已合并、已推送、树干净、身份匹配）；任一证明失败或不可读，两个对象都原样保留。测试必须有一条 refusal 路径断言删除没有发生，不能只测成功清理。

证据：`e9964513`（#880）

## 2026-11-29 · 新开关要接入唯一生产者
seen: 4

发生了什么：#881 已实现 `Worker route: codex` 的 resolver、dispatch 和评审排除，但 fill prompt 从没告诉 director 什么时候写这个 marker；清晰实现 brief 仍全部落在 DeepSeek。#886 只补了一行 prompt 契约和一个删除该指令会变红的 mutant，路由才真正可用。

2026-11-30 再次出现：RN approval card 和 offline sentence 都已实现，但 production 从没把 thread banner 接进 `setOnline`，断线时提交仍可按；`8ed68b2a` 才把唯一连接源接到 approvals model。

2026-12-01 再次出现：#720 `531f327c` 交付了推送点按的落点判定 `mobile-rn/src/push/route.ts` 和它的单测，应用里没有任何调用方，点横幅什么都不发生；#937 才让 `wire.ts` 读系统响应并导航、由根布局挂载（`641d6bf9`）。

2026-12-02 再次出现：#958 的 start handoff 只在按 + 时写一次，列表后续的加载、失败与重试状态没有生产写入，打开的草稿停在挂载时状态；#959 的 offline reason 也没接进启动读、Hub 登录与默认 probe 路径。`19bf618f`、`cf39b368` 分别补上真实生产者和接线。

为什么没拦住：resolver 和 dispatch 的测试都证明“输入有 marker 时会走对”，没有任何测试问“唯一负责产出 brief 的 prompt 会不会发出 marker”。在 prompt 驱动的系统里，prompt 也是生产接线。

规则：新增 flag、marker、路由或协议字段时，在同一个改动里接入唯一生产者；如果生产者是 prompt，就把 prompt 原句钉进测试并配 mutant。只证明消费者能识别，不证明系统会使用。

证据：`76ee84f3`（#886；被补接的实现 `4ce135a8`）

## 2026-11-29 · 正式 backlog 合完不等于产品主路径可用
seen: 1

发生了什么：Astryx 62/62 和测试文件存在让 fill 多次判断“无工作可派”，但 Ethan 的真机反馈显示 RN 主路径仍低于旧 web/T3：连续工具卡刷屏、相同标题难以区分。#889 新增 mobile parity inventory，把红色体验行作为 fill 输入，并禁止在未说明覆盖情况时报告 `nothing dispatchable`。

为什么没拦住：fill 把正式切片、story 文件和测试文件的存在当成完成；没有一个长期清单回答“用户主路径是否已经达到旧 web 底线、离 T3 还差什么”。

规则：报“无工作可派”前，先对照正式 story、长期 parity inventory 和最近真机反馈；红色体验行未被 open PR、active claim 或 main 上证据覆盖就必须派工。测试文件存在、backlog 计数完成或某行过去派过，都不是用户体验合格的证据。

证据：`1eb1b8bf`（#889；inventory `docs/plans/2026-11-29-mobile-parity-inventory.md`）

## 2026-11-29 · 离开屏幕的播放器要随可见性暂停或卸载
seen: 1

发生了什么：#879 的媒体播放器已经能播放，但会话宿主会把访问过的会话隐藏而不是卸载；读者切走后，隐藏面板里的 video/audio 继续播放，屏幕上却没有任何可暂停的控件。修复让 WorkspacePanel 接收会话 `active`，离场时卸载 MediaPreview，清源、暂停并 revoke blob URL。

为什么没拦住：打开、切换、深链和返回都有测试，唯独没有摆出仓库真实的“隐藏但保持挂载”宿主；组件看起来已卸载，实际仍在后台活着。

规则：任何会发声、播放、持续订阅或持有昂贵资源的组件，只要放在 hide-not-unmount 的宿主里，就必须随可见性暂停、断开或卸载；测试覆盖 `active=false`/离屏路径，并证明资源被释放。只在当前页里测播放，不算证明离场安全。

证据：`99df43f8`（#879）

## 2026-11-29 · 复审独立性的来源记录只能按最强来源保留
seen: 1

发生了什么：#881 记录每条 lane 的 `worker-model` 用来避免同族模型复审同族 worker，但一次 DeepSeek rework 会覆盖原有的 Codex 记录；随后 reviewer-alt 以为作者是 DeepSeek，反而可能选 Codex 复审一份 Codex 写出的 PR。修复让已有 Codex 记录不被后续 DeepSeek worker 覆盖。

为什么没拦住：状态文件被理解成“最近一次 worker 是谁”，而它实际是评审独立性所依赖的 provenance；覆盖看起来更新、更准确，却把最关键的源头信息抹掉。

规则：凡是用于回避、审计或独立性判断的来源记录，只能追加或按最强/最高风险来源保留；后续 fallback、rework 或低成本路径不得覆盖它。测试必须包含“先 Codex 后 DeepSeek，仍不得选 Codex 复审”的顺序。

证据：`4ce135a8`（#881）

## 2026-11-30 · 返工单没写 pre-push 门，lane 会在同一个 manifest 检查上反复死
seen: 1

发生了什么：#905 的 lane 在 05:22 与 06:18 两次以同一个 `MUTANT_EVIDENCE_MISSING` 失败：分支新增了 `scripts/rn-capture-local.sh`（210 行、除 `.git` 外零引用），而 `scripts/rn-capture.mutants.json` 没有它的条目。`rsi/runtime/lane.sh` 的证据检查对任何没有 manifest 的 loop 代码 fail closed，所以无论 flow 修得多对都推不上去；诊断花掉两轮 worker 之后才写进 sendback。

为什么没拦住：sendback 只列 fix list，lane 的五道 pre-push 门与它们的通过 token 没有写进单子；worker 无法从修复内容推出“新增 loop 代码要配 manifest”。

规则：每份 sendback 的头部列出该 lane 的五道 pre-push 门与通过 token；若修复会新增、重命名或删除 loop 代码，单子必须点名 manifest 文件与一条会变红的 mutant。现有的守护只覆盖指令生成：`test_sendback_names_the_pre_push_gates` 断言生成的 sendback 逐行带五条 `lane.sh` 命令与各自的通过 token（整块位于 Raw report 之上），`test_preflight_names_only_gates_that_lane_sh_uses` 断言单子点到的每个门都是 `lane.sh` 真实使用的（改名不会留下过期建议）。它们不创建未登记脚本来拒绝派工——派工前拒绝尚无实现。

证据：#912（`rsi/loop-rework-preflight`，**仍在返工、未合入**；`rsi/runtime/merge.sh` 的 `write_sendback` + `rsi/runtime/tests/test-sendback-provenance.sh` 的上述两个用例）；#905 的两次失败见 `rsi/state/sendback/rn-capture-dense-list.md:100`。

## 2026-11-30 · 产品判断要先点名支撑它的代码
seen: 1

发生了什么：11-29 19:42 的决定说「搜索压平层级、行失去项目上下文」，据此排队了 `R-rn-list-search-project`；21:46 在 `d74122eb` 实测 `filterGroups` 保留每个有命中的项目展开（`mobile-rn/src/list/listModel.ts:237-268`），`ConversationList.tsx:280-293` 仍渲染项目标题，前提为假，行被撤回。

为什么没拦住：决定行只写结论，没有点 `path:line`；fill 直接采信并写了队列行，直到下一轮按代码复核才发现。这是 AGENTS 规则 17 在决定行上的同形缺口。

规则：任何以「代码现在是 X」为前提的产品或队列决定，必须在同一行写出 `文件:行号` 与让它成立的测试；点不出来就不立行。撤回时保留原行并注明前提为假，不静默改写。

证据：`rsi/state/archive/2026-11-30-decisions-pending.md:110`（19:42 原决定）与 `:127`（21:46 反转）；`mobile-rn/src/list/listModel.ts:237-268`、`mobile-rn/src/screens/ConversationList.tsx:280-293`。

## 2026-11-30 · 机制行不得抢在可派产品行前面
seen: 1

发生了什么：自动 Codex worker route 先长出 resolver、prompt marker、provenance 与评审排除，尚未证明产品收益就继续消耗修补轮次；fill prompt 还允许机制行在可派产品行旁边占 lane。11-28 到 11-30 的合并多数流向循环机制和桌面/证据工作，RN 修复停在 main，没有新的 TestFlight 构建，手机上看不到变化。`0aface9d` 删除自动 worker route，并把机制行压到产品行之后。

为什么没拦住：循环把“PR 流动”和机制正确性当成了替代指标，没有一道门槛问“今天用户验收面看到什么”；fill prompt 本身给了机制行抢占产品的合法入口。

规则：机制/流程行只有在没有可派产品行，或故障本身阻塞产品、合并、发布、数据安全时才允许占 lane；评价循环先看到达用户验收面的变化，不看机制 PR 数量。机制优化不得把自己当成最高优先级。

证据：`0aface9d`（#920）

## 2026-11-30 · 缺席不是终态，结束与已处理要显式投影
seen: 1

发生了什么：#927 前，审批一旦被处理就从 pending 列表消失，transcript 仍长期写着「需要你的审批」，因为 UI 只读待处理集合、没有从事件里投影 decided 终态（`8cc0483b`）；#929 前，对话头只画「运行中」，流结束后 slot 变空，已完成与未运行都无从区分（`1300e297`）。

为什么没拦住：测试与实现都围绕 active/pending 状态建模，把“不在 pending/running 里”误当成没有信息；离开再回来与流结束后的终态没有成为一等投影。

规则：用户可见状态机必须把终态作为事实源的一部分显式投影；不能用某条记录从 active 列表消失来推断结束。任何待处理/运行中 UI 都要补“完成后离开再回来”的测试，断言已处理、已完成或失败各读作自己的终态。

证据：`8cc0483b`（#927）、`1300e297`（#929）

## 2026-12-01 · 手机可见改动的证据缺口要写出是哪一种缺口
seen: 1

发生了什么：#937 的 PR body 在截图义务处写 “not visible”，合并车道以 `hold-screenshots` 送回（attempt 1），要求写出具体缺口（模拟器内存地板 / 设备不可用 / 截图待补）。7 日返工账本里 `hold-screenshots·rsi` 已有 4 轮，最近一次 2026-12-01 08:28。

为什么没拦住：截图义务检查只问“有没有截图或 `Screenshots: none:` 理由”，不检查理由是否可核对；“not visible”读起来像一个理由，却没有说出任何条件，读者无法判断它何时能补，也无法区分“拍不到”和“没拍”。

规则：手机可见改动没有截图时，body 必须点名缺口种类与解除条件（如 `simulator floor: avail 4.8 GB < 6.1 GB`、`device unavailable: physical iPhone with owner`、`capture pending: <命令>`）；“not visible”/“看不到”不是缺口，合并车道机械退回。

证据：`rsi/state/merge/rn-push-wire.err`（合并车道原文）；`rsi/state/sendback/done/rn-push-wire-083337.md`（attempt 1）；`rsi/state/rework-attrib.md` 的 `hold-screenshots·rsi` ×4（last 12-01 08:28）。

## 2026-12-01 · 用“版本太新 / 没有数据源”停住一行前，先点名量的是哪一条
seen: 1

发生了什么：同一天两条决定以量错对象停住了已签字的行。18:38 说 SDK 58 的 `expo-camera` pin 晚于 2026-11-17，实际看的是 `latest` dist-tag 的新主版本——`npm view expo-camera time` 的 SDK-58 线止于 58.0.14（published 2026-10-28），18:47 改回可做。15:52 说活动 Token 行“没有数据源”，只看了 `ThreadState` 与装载快照，漏了 daemon 已在 `/api/events` 推送的 `task_update` 帧（`Task.tokens_in/out`，`ui/src/api/contract.ts:67-68`、`:193`），19:37 在 `mobile-rn/src/thread/threadModel.ts:235` 读到同一个 task 行后改回 READY。

为什么没拦住：决定行只写结论，没有点名量的是哪个包线、哪个字段、哪次命令输出；后续 fill 直接采信，直到下一轮按代码复核才发现。它与 2026-11-30「产品判断要先点名支撑它的代码」同形，只是这里的支撑是一次测量而不是一行代码。

规则：任何以“版本太新 / 没有数据源 / 不可用”停住一行的决定，必须在同一行写出所量的那一条（`npm view <pkg> time` 的哪条 dist-tag 线、哪个字段与文件、哪次命令输出）；点不出来就不停行，先量。撤回时保留原行并注明量错了什么。

证据：`rsi/state/archive/2026-12-01-decisions-pending.md`（18:38 与 18:47、15:52 与 19:37 各行）；`npm view expo-camera time`；`ui/src/api/contract.ts:67-68`、`:193`；`mobile-rn/src/thread/threadModel.ts:235`。

## 2026-12-01 · 改评审帧后用 getBBox 量文字，不越出卡片与画布
seen: 1

发生了什么：同一天两个故事的评审帧文字越界。#943 的 KIN-MOBILE-003 状态板有几行文字压过卡片边框；#946 改写 KIN-START-002 的手机帧时，一句 12px 说明从 x=28 起实测宽 431px，右缘落在 459，390 宽画布裁掉最后 69px。两处都由同一 PR 的后续提交换行或改短（`dcbccdaf`、`589ef02a`）。

为什么没拦住：SVG 的文字节点不会自动换行，越界既不报错也不让签字守卫变红；守卫不跑 DOM，只核对合同、注册表、评审页与帧引用，不量帧内几何。

规则：新增或改动评审帧后，在无头浏览器里对每个文字节点取 `getBBox`，右缘与下缘不得超出所在卡片和画布；超出就换行或改短，并把量到的数字写进提交正文。

证据：`dcbccdaf`（#943）、`589ef02a`（#946）

## 2026-12-02 · 证据行只能引用已经落盘的文件
seen: 1

发生了什么：#944 的返工把「820 / 1180×820 的前后截图」写进 `docs/product/stories/KIN-START-002.md:148` 的证据，实际只有两张 390×844 after 图；08:37 的复审逐条 `ls` 后以 major 打回（`state/merge/rn-start-entry.review.txt.new`），同一行引用的 `:921` 行号也已失效（真实注释在 `:915-917`）。

为什么没拦住：返工按 brief 里“应拍的五个文件名”写证据，没有在写之前列目录核对；合并门的截图义务只问“有没有截图或缺口理由”，不会替作者验证路径存在，于是一个不存在的路径可以一路走到复审。

规则：PR 正文与合同里的每一行证据只引用已经落盘的文件；写之前对该目录跑 `ls -R`，把实际文件与证据行逐个对齐。拍不到时写缺口种类与解除条件（`simulator floor: …`、`device unavailable: …`、`capture pending: <命令>`），不得用预期文件名占位。行号引用同样在 HEAD 上重读，失效就改。

证据：`rsi/state/merge/rn-start-entry.review.txt.new`、`rsi/state/merge/rn-start-entry.strong.txt`（VERDICT: FAIL）；`docs/product/stories/KIN-START-002.md:148`；`rsi/state/sendback/rn-capture-flows.md`（同夜的第二条纯证据返工）。

## 2026-12-02 · 持续变化的状态要订阅源，不按挂载时快照读
seen: 1

发生了什么：#958 第一版在 Start route 渲染时取一次列表 handoff 快照；sheet 在读取中途打开后，回答到达也不从「加载中」前进，重试失败不出现，直接进 `/start` 时甚至会一直 loading。返工把 handoff 改成可订阅 store，`StartScreen` 用 `useSyncExternalStore` 读，并让列表每次状态变化都 publish（`19bf618f`）。

为什么没拦住：测试按打开前已经写好的 handoff 渲染，没有摆出「sheet 已打开，后台读取随后变化」；生产端也只验证 + 入口的一次写入，没覆盖直接路由与重试路径。

规则：读取会随后台任务、网络或列表状态变化的 UI，不能把源数据拷贝成挂载时快照；要么订阅 store/事件源，要么在每次状态变化后显式写入同一份可读源。测试至少覆盖「打开后发生一次 loading→ready/failed 变化」与「打开后重试」，并证明迟到更新落在当前读者上。

证据：`19bf618f`（#958）

## 2026-12-03 · 永不 settle 的安全存储读取要有截止时间与单飞
seen: 1

发生了什么：手机阅读面在冷启动时对 Keychain 的第二次读取永不返回，屏幕可以无限停在骨架/等待态，用户看到的是「打不开会话」。#975 的 820 证据先拍到这个空白等待，产品侧 #976 才把根因修掉：写过的 session 先由内存回答、同一 backend 同时只允许一个读、读有 8 s 上限并允许一次 `fresh` 重试，写入/登出用 generation 让在途读失效（`mobile-rn/src/auth/tokenStore.ts:144-199`、`mobile-rn/src/screens/ConversationScreen.tsx:89`、`:294-295`）。

为什么没拦住：既有测试只覆盖读取成功、返回 null 与抛错三种终态，没有覆盖「Promise 永不 settle」；这个 native 卡读只能在 Jest 里注入，模拟器截图只能证明它发生了，不能防它复发（`mobile-rn/EVIDENCE.md`「2026-12-03 R-rn-session-read-stall」一节：「模拟器截图未拍」）。

规则：任何在用户可见路径上 await 的安全存储/网络读取都要有截止时间、同一资源的单飞与一次可用的重试；测试必须注入一个永不 settle 的读，断言页面进入带重试的错误态而不是无限 loading，并断言写入后新值立即生效。

证据：#976 `e4c1f280`（7 文件 +682/−15，8 条行为测试与 9 个 mutant）；`mobile-rn/src/auth/tokenStore.test.ts`、`mobile-rn/src/screens/Conversation.session.test.tsx`。

## 2026-12-03 · 一个控制存在不等于它有效：重试必须证明它改变了下一次读取
seen: 1

发生了什么：断线横幅上的「重试」是一个死按钮：`resume()` 在 fallback poll 还挂着时提前返回，按下去不会发起任何读取，横幅也不消失。#974 把「失败的 fallback 不算活着」写进分支判断，并在按下时取消已排的 tick、立即读取；用户看到的是按下即有反应（`mobile-rn/src/thread/threadModel.ts:396-402`、`:651-655`）。

为什么没拦住：旧测试只断言横幅出现、按钮可见与可点，没有断言按下后的读取次数与竞态；按钮的「存在」被当成了「有效」。

规则：重试/刷新类控件的测试必须断言下一次读取真实发生（计数 1→2）、第二次按下不并发多读、已排的定时器被取消；只断言按钮可见、可用或用例快照不算证明。

证据：#974 `4beb84c0`（4 文件 +177/−17）；`mobile-rn/src/thread/threadModel.test.ts` 的「the retry during a failed fallback poll reads at once」与「a retry while a fallback read is in flight」；3 个对应 mutant。

## 2026-12-03 · 证据截图要点名它拍的是哪个提交；把 base 钉在 PR head 会拍旧树
seen: 1

发生了什么：keyboard capture 的 lane 分支停在 #975、不含 #976；第一次 dark capture 拍的是旧树，CEO 在 07:00 发现并备份证据后要求 lane 同步 `origin/main`；两张 390 截图仍拍在 `7f3845df` 的树上，合并后的树没有重拍，证据段如实记下了拍摄提交（`mobile-rn/EVIDENCE.md:18-19`；`rsi/state/needs-ceo.md` 2026-12-03 07:00 `[顾问/CEO/capture]` 行与 07:02「未取消 lane」行；归档的 06:18/07:10 keyboard 认领行见 `rsi/state/archive/2026-12-03-decisions-pending.md`）。

为什么没拦住：brief 把 base 写成一个具体 PR 的 head（#975），lane 照做；lane 在拍摄前没有同步 `origin/main`，证据段如实记下了拍摄提交 `7f3845df`（`mobile-rn/EVIDENCE.md:18-19`），但记下提交不能在拍摄前拦住旧树截图。

规则：capture/证据 brief 必须要求在拍摄前同步 `origin/main`，证据段必须记录拍到的 `origin/main` SHA；把 base 钉在某个 PR head 上的 brief 视为已过期，不得据此收证据。

证据：#979 的 `mobile-rn/EVIDENCE.md` 与 `scripts/rn-capture.sh`（390 keyboard light/dark 两张，记录拍摄树）；`rsi/state/needs-ceo.md` 2026-12-03 07:00 `[顾问/CEO/capture]` 行。

## 2026-12-03 · 冷设备取证先清掉系统一次性蒙层再输入
seen: 1

发生了什么：RN capture 在干净模拟器上输入配对链接时，iOS 首次键盘教程盖在输入区上，链接前几个字符丢失，冷设备证据到不了列表；#989 在同一批 flow 里先可选地点掉 Continue/继续，再输入配对链接（`c4ecd456`）。

为什么没拦住：flow 假设第一焦点一定属于目标输入框，没有把「首次启动的系统教程/权限/提示」当成真实设备状态；既有 fixture 都在已回答过教程的设备上跑。

规则：凡是在冷设备或新抹除的模拟器上输入、深链或扫码，flow 必须先处理可预测的一次性系统蒙层（教程、权限、继续/完成），再断言焦点与输入结果；可选清理步骤也要配 mutant，删掉后冷设备路径必须失败。

证据：`c4ecd456`（#989）

## 2026-12-04 · 零采样的判读不是判读
seen: 1

发生了什么：#1003（`R-rn-stall-band-clean`）合并了一个 red 判读，但那一轮 10 分钟 soak 一个样本也没有产生——Maestro XCTest driver 没能 bless service hub，预检在采样前就失败；读者看到的却是「没有 band」的结论。

为什么没拦住：runner 在首个采样前 exit 1，复审把这次 harness 失败读成了产品「red」；`scripts/rn/soak.sh` 的 `fail 'Maestro pairing/reading journey'`（采样器在它之后才启动）没有把 pre-sampling exit 与真实判读分开。

规则：首个样本前退出的 soak/采样运行只能记为 `no verdict`（harness failure），该行保持 unverified，不得写成红或绿；进入采样后的判读必须自带样本数、采样窗口与采样器健康。

证据：#1003 `e3c53793`（1 文件 +40）；`rsi/state/STATUS.md` 行 7；#1005 的预检返工。

## 2026-12-04 · 采样窗口必须短于它要判的事件
seen: 1

发生了什么：soak 的探针是 45s + 1s sleep + 45s，共 91s，而它要判的断线停顿是 90s；这个盲区只在 #991 被实测过一次——746.2s 与 797.8s 的探针各睡满 45s，下一个样本已到 849.1s，因此两个连续卡死探针可以覆盖一整段 90s 停顿；#994 的 soak 实际观测到了 band。#997 把采样改成有界并在事件窗口内判定（`28d64a63`）。

为什么没拦住：#991 那次实测的盲区没有被当成必须修复的采样缺陷；探针时长按一次本机测量拍，没有按最大有界输入推算，也没有把算式写进代码或注释，测试只覆盖探针能跑，不覆盖「事件发生时探针正在 sleep」。

规则：采样/探测窗口必须按它要判的事件长度推算并写出算式与测量日期（AGENTS §30）；窗口 ≥ 事件窗口是缺陷，不是运气。测试要覆盖事件恰好落在窗口边界的情形。

证据：#997 `28d64a63`（6 文件 +703/−98）；`scripts/rn/soak.py`；#1003 的零采样。

## 2026-12-04 · 发布可见性按真正的出货面算
seen: 1

发生了什么：#992 之前，node+Hub 的 `unshipped` 把只改 `mobile-rn/**` 的合并算作可见，06:04 的一次 release 因此白重启了 live node 和 Hub；RN 客户端实际走 TestFlight，不由 node embed 出货。#992 把 `mobile-rn/` 归为非 shipped（`42328c5b`）。

为什么没拦住：可见路径清单按「代码仓库」而不是「出货介质」列；#992 之前没有这些用例，#992 新增了把只改 RN 的合并跑过 `release-check.sh` 与 `pace.py` 并断言 `unshipped=0` 的测试和两个 mutant。

规则：发布门的可见性必须按每个目标（node、Hub、TestFlight）的真实出货面列，并用一条只改非出货面的合并证明它不会触发 release；未知路径 fail closed 计为可见。

证据：#992 `42328c5b`（6 文件 +98/−17）；`rsi/DECISIONS.md` 2026-12-03 18:55；`rsi/runtime/release-check.sh`。

## 2026-12-04 · 只在 helper 上证明的守卫生效不了
seen: 1

发生了什么：#1004（`R-loop-gate-load-replay`）连续 5 轮 gate/review 未过；最后一轮的具体形态是单 PR 路径把一个不存在的 replay log 传给分类器，生产接线从未真正运行，而 helper 级用例是绿的。

为什么没拦住：用例直接调用分类器并传入手工构造的 log；没有一条用例从真实入口（`merge.sh` 的 gate 步）走一遍，因此「生产路径是 no-op」不会变红。

规则：机制护栏必须在生产调用点证明：从真实入口跑一次，并加一条把生产接线改成 no-op 就必红的回归用例（AGENTS §21/§25/§28）。helper 级绿灯不算交付。

证据：#1004（CLOSED，分支 `rsi/loop-gate-load-replay` 保留）；`rsi/state/merge/loop-gate-load-replay.combined.txt`；`rsi/DECISIONS.md` 2026-12-04 06:42。

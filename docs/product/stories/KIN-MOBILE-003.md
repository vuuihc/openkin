# KIN-MOBILE-003 · 手机装的是自己的包：TestFlight 安装与 Capacitor 壳退场

状态：approved
优先级：P0
旅程：J6
归属面：`IA.md`「设置与环境」
面：手机

## 谁、什么时候、为什么

当我每天在 iPhone 上打开 Kin，我想我装的是项目自己发布的那个包（TestFlight 上的 Kin），而不是一个借来的 Expo Go 壳，以便我 dogfood 的东西、我记的证据和 owner 手里那一份是同一个可回滚的构建。

当四个固定面已经在 RN 上 parity、Capacitor 壳只剩一份共享导出库还被发布脚本引用，我想按顺序把壳退场，以便仓库里只剩一个手机客户端，而不是两套都像能用。

## 现在

- `KIN-MOBILE-001` 把 `mobile/` 的删除推给「四个面 parity 后的独立 cutover 故事」，并禁止在它存在之前删除或修改：`docs/product/stories/KIN-MOBILE-001.md:42`「删除 `mobile/` Capacitor 壳 → 四个面 parity 后的独立 cutover 故事；本条不删。」、`:156`「不许在 cutover 故事之前删除或修改 `mobile/`。」。今天没有这条故事。
- RN 已经是 TestFlight 的 Kin：`mobile-rn/README.md:55`「Ship to TestFlight」说同一个 bundle id、team 与版本方案，tester 收到的是对已有 app 的更新。
- 但发布脚本仍从 Capacitor 树里取共享导出库与 team id：`mobile-rn/scripts/release-ios.sh:39` 是 `source "$SCRIPT_DIR/../../mobile/scripts/lib/export-args.sh"`，`mobile-rn/scripts/release-ios.sh:72` 的 `CAPACITOR_PBXPROJ` 指向 `../mobile/ios/App/App.xcodeproj/project.pbxproj`、`:73` 从中读 `DEVELOPMENT_TEAM`；`mobile-rn/src/release/exportArgs.test.ts:26` 把库路径写死、`mobile-rn/src/release/exportArgs.test.ts:27` 的 `RELEASE_SCRIPT` 指向 Capacitor 发布脚本、`:287`-`:298` 断言它 source 该库，`exportArgs.mutants.json` 的五条锚点同样指它；`mobile-rn/README.md:69` 写 team id 从 `../mobile/ios/App/App.xcodeproj` 读，`mobile-rn/README.md:90` 写库在 `../mobile/scripts/lib/export-args.sh`。删除 `mobile/` 而不先搬库并换掉 team id 来源，上传路径会断。
- `mobile/` 还在，rollback 也还在：`mobile-rn/README.md:104`「`mobile/` still exists and is not deleted here, but it is no longer the」到 `:106`「until it expires — that is the rollback if the RN build misbehaves.」。Capacitor 构建到期前仍是可安装的回退。
- 手机 dogfood 与截图证据仍走 Expo Go 模拟器：`mobile-rn/README.md:110`「Expo Go is the shortest path: it needs no generated `ios/` directory」。没有人按 build number 记录过真机 TestFlight 的走查。

## 范围

- 做（一次 cutover，两段有序；第二段不得早于第一段）：
  1. 安装段：`./scripts/release-ios.sh --archive-only` 只产 archive（不出 Mac），上传由 owner 显式授权后执行；从 TestFlight 把 build 装到真机 iPhone，完成配对/登录，把 build number 与设备记进 `mobile-rn/EVIDENCE.md`。
  2. 走查段：在装好的 build 上走四个固定面——列表 → 读 → 接着问/批准 → 用量——按 build number 记录，形状对齐 `mobile-rn/EVIDENCE.md` 的 2026-11-29 主路径证明。任一面失败就停下，转成修复行，不写 waiver。
  3. 证据切换：dogfood 的手机证据从 TestFlight build 出，按 build number 标识；Expo Go 只留作模拟器截图路径（`mobile-rn/README.md:110`），直到出现基于 TestFlight 的截图路径。说明哪份证据来自哪个 build。
  4. 退场 Capacitor 源（只在走查通过后）：把 `mobile/scripts/lib/export-args.sh` 移到 `mobile-rn/scripts/lib/export-args.sh`；改 `mobile-rn/scripts/release-ios.sh:39` 与 `:72`（`CAPACITOR_PBXPROJ` 读 `DEVELOPMENT_TEAM` 的来源）、`mobile-rn/src/release/exportArgs.test.ts:26`-`:27` 与 `:287`-`:298` 的断言、`exportArgs.mutants.json`；删 `mobile/`；改 `mobile-rn/README.md:69`、`:90` 与 `:104` 到 `:106`；把删除前的 commit SHA 记进证据（不打 tag——MANDATE 不许循环打 tag）。
  5. 回滚：Capacitor build 在 TestFlight 到期前保持可安装，是文档化的回退；走查通过后，RN build 就是手机上的 Kin。
- 不做（各自去处）：
  - 推送/APNs 原生能力：`KIN-NOTIFY-001`。
  - web 手机壳：`KIN-CONTINUE-005`（owner 暂停）。
  - 四个面的行为与皮肤：`KIN-MOBILE-001`、`KIN-MOBILE-002`，本条不改。
  - 循环自己执行上传：MANDATE 禁止；上传是 owner 的动作。
  - 新依赖、新端点、schema 或存储键：不做。
  - 桌面壳升级：`KIN-SETTINGS-002`，它是 Mac 的对应物，不是本条。

## 每一步的预期

### 1. 定义：在 TestFlight 里认出 Kin 的 build
| 项 | 预期 |
|---|---|
| 起点 | owner 的 iPhone 上有 TestFlight；Kin 的 app record 已有至少一个 build（RN 或 Capacitor）。 |
| 动作 | 打开 TestFlight 的 Kin 页面，读版本与 build number；确认它比当前安装的新。 |
| 立刻看到 | 页面顶部是 Kin 的图标与名字，下面一行版本（marketing version）与 build number；「安装」/「更新」按钮在拇指可达处。 |
| 慢 / 空 / 失败 / 断线 | 慢：显示「正在载入」而不是空页；空：没有可安装 build 时写「没有可安装的构建」，并指向 `mobile-rn/README.md:55` 的发布步骤；失败：TestFlight 登录过期时只要求重新登录，不显示假 build；断线：保留已列出的 build，安装按钮禁用并说明。 |
| 键盘与焦点 | 读屏先读 app 名，再读版本与 build；「安装」是按钮角色；外接键盘 Tab 到按钮，Enter 触发。 |
| 离开再回来 | 回到 TestFlight 仍显示同一个 build 与安装状态；不重复安装已装的同一 build。 |

### 2. 定位：上传由谁做、在什么授权之后
| 项 | 预期 |
|---|---|
| 起点 | 归档已在本机完成；`mobile-rn/README.md:55` 的上传需要 Apple 账号或 App Store Connect API key。 |
| 动作 | 循环只准备 archive 并报告路径、bundle id、版本与 build number；owner 明确说「可以上传」后才由 owner 执行上传。 |
| 立刻看到 | 授权前：记录「archive 已就绪，等待 owner 授权上传」，不出现上传命令的成功/失败。授权后：owner 执行上传，TestFlight 出现同一 build number。 |
| 慢 / 空 / 失败 / 断线 | 慢：归档只显示阶段与已用时间，不假装上传；空：没有授权就没有上传记录，证据里写「未上传」；失败：归档失败保留完整日志并停下，不重试上传；断线：上传失败是 owner 侧结果，本条只记录原因与下一次可用 build number。 |
| 键盘与焦点 | 终端步骤：命令把 archive 路径与 build number 打在最后几行；没有需要键盘操作的界面。 |
| 离开再回来 | 授权状态与 build number 记在 `mobile-rn/EVIDENCE.md`，不靠会话记忆；重启终端不改变已上传的 build。 |

### 3. 准备：首次打开装好的 app 并配对
| 项 | 预期 |
|---|---|
| 起点 | 刚从 TestFlight 装好 Kin，第一次打开；没有 token，屏幕是配对/登录页。 |
| 动作 | 扫描二维码或粘贴配对链接，完成登录；需要时确认局域网 http 的「不安全」提示（`KIN-MOBILE-002` R2）。 |
| 立刻看到 | 配对成功后直接落到对话列表；token 不出现在 URL 或屏幕上；页脚或证据注记能看到当前 build number。 |
| 慢 / 空 / 失败 / 断线 | 慢：按钮转圈并写「正在连接这台设备」；空：没有 token 时只显示配对入口；失败：区分「链接过期」「设备离线」「网络不可达」并保留重试；断线：说明 token 已保存，恢复后自动重试。 |
| 键盘与焦点 | 粘贴框可聚焦，键盘弹出时配对按钮不被遮住；Enter 提交；失败后焦点回输入框并读出错误。 |
| 离开再回来 | token 存进 Keychain；杀掉 app 再开仍已登录；过期 token 不静默重试。 |

### 4. 确认：在装好的 build 上走四个固定面
| 项 | 预期 |
|---|---|
| 起点 | 已配对，落在列表；build number 已知。 |
| 动作 | 按顺序走：列表找到一条对话 → 打开读完一段 → 接着问或批准一次 → 打开用量 sheet。 |
| 立刻看到 | 每一步与 `KIN-MOBILE-001`/`002` 已签的面一致；走查表按 build number 记下每一步的通过/失败与截图名。 |
| 慢 / 空 / 失败 / 断线 | 慢：骨架条按已签状态；空：沿用各面已签空态；失败：任一面失败就停止走查，开一条修复行并把 build 标为未通过；断线：顶部横幅、已读内容保留，恢复后继续同一面。 |
| 键盘与焦点 | 外接键盘按已签顺序走一遍：列表行 → 对话 → composer → 审批 → 用量；焦点不被流式回答抢走。 |
| 离开再回来 | 后台回来保留阅读位置与草稿；走查可以从停下的那一面继续，不从头再来。 |

### 5. 执行：把手机证据切到 TestFlight build
| 项 | 预期 |
|---|---|
| 起点 | 走查通过；`mobile-rn/EVIDENCE.md` 里已有 Expo Go 模拟器证据。 |
| 动作 | 新增一段证据，按 build number 与设备记录真机画面与走查结果；旧的 Expo Go 证据保留并标明来源。 |
| 立刻看到 | 每条手机证据都能回答「来自哪个 build、哪台设备」；dogfood 结论引用 TestFlight build，不引用 Expo Go。 |
| 慢 / 空 / 失败 / 断线 | 慢：证据表先写 build number 与设备，图后补；空：没有真机图时写「未拍」，不拿模拟器图冒充；失败：走查失败的那一面不写进通过表；断线：断线截图单独标注，不并进顺利路径。 |
| 键盘与焦点 | 文档步骤：表格列固定为设备、外观、build、提交、文件、像素、判定；没有界面焦点。 |
| 离开再回来 | 证据以 build number 为锚，重装同一 build 不产生第二条通过记录。 |

### 6. 监控：过期与回滚
| 项 | 预期 |
|---|---|
| 起点 | Capacitor build 仍在 TestFlight 且未过期；RN build 已通过走查。 |
| 动作 | 读 TestFlight 的到期日；需要回滚时安装 Capacitor build。 |
| 立刻看到 | 文档写清两个 build 的角色：RN 是手机 Kin，Capacitor 是到期前的回退；到期日与删除前 SHA 在同一节。 |
| 慢 / 空 / 失败 / 断线 | 慢：到期临近仍可安装旧 build；空：Capacitor build 已过期时只保留 SHA 与源码删除记录，不承诺可回滚到安装包；失败：RN build 出问题时回到 Capacitor build 并在证据里记原因；断线：与回滚无关，按各面断线状态处理。 |
| 键盘与焦点 | 终端与 TestFlight 操作；没有应用内控件。 |
| 离开再回来 | 回滚决定记进证据；不因为重装而删除已记录的 SHA。 |

### 7. 修改：按顺序退场 Capacitor 源
| 项 | 预期 |
|---|---|
| 起点 | 走查通过；`mobile/` 仍在，发布脚本仍 source 它的库（`mobile-rn/scripts/release-ios.sh:39`）。 |
| 动作 | 按序：移 `mobile/scripts/lib/export-args.sh` 到 `mobile-rn/scripts/lib/export-args.sh` → 改 `mobile-rn/scripts/release-ios.sh:39` 与 `:72`（team id 来源）→ 改 `mobile-rn/src/release/exportArgs.test.ts:26`-`:27`、`:287`-`:298` 与 `exportArgs.mutants.json` 的锚点 → 改 `mobile-rn/README.md:69` 与 `:90` → 删 `mobile/` → 跑套件到绿 → 记删除前 SHA。 |
| 立刻看到 | 每一步单独可验证：移动后库还在；改脚本后 source 解析到新路径；改套件后 `exportArgs` 绿；删目录后套件与 `mobile-rn` 闸门仍绿；README `:104` 不再说「still exists」。 |
| 慢 / 空 / 失败 / 断线 | 慢：分步提交，每步可单独回退；空：没有 `mobile/` 时新路径必须已存在，否则停；失败：任一步红就停在那一步，不继续删；断线：不适用（本地文件操作）。 |
| 键盘与焦点 | 终端步骤；测试命令与退出码是唯一反馈。 |
| 离开再回来 | 删除前 SHA 与最后绿的套件输出写进证据；分支重进不改变已删状态。 |

### 8. 收尾：仓库里只剩一个手机客户端
| 项 | 预期 |
|---|---|
| 起点 | `mobile/` 已删；`mobile-rn/` 是唯一手机客户端。 |
| 动作 | 读 README 的发布段与证据段；确认没有路径再指向 `mobile/`。 |
| 立刻看到 | `rg -n 'mobile/' mobile-rn/scripts mobile-rn/src/release mobile-rn/README.md` 不再命中 Capacitor 路径（历史叙事行由交付时清理）；证据段只讲 RN build。 |
| 慢 / 空 / 失败 / 断线 | 慢：不适用；空：没有遗留引用时才算收尾；失败：还有引用就回到第 7 步；断线：不适用。 |
| 键盘与焦点 | 终端 `rg` 与测试命令。 |
| 离开再回来 | 交付后的读者从 README 与证据能独立回答「手机装的是哪个包、怎么回滚」。 |

没有「监控上传进度」这一步，因为上传由 owner 在 TestFlight/Transporter 侧完成，循环不发布外部系统；本条只记录授权、build number 与结果。

## 各面差异

| 面 | 这一面怎么呈现 | 为什么不同 |
|---|---|---|
| 手机 | TestFlight 页面、首次打开配对、四固定面走查、build number 与设备记录；所有用户可见动作都在 iPhone 上 | 安装、配对与走查只有真机成立；模拟器 Expo Go 不能证明 TestFlight 包 |

Mac 在这一条没有用户面：archive 与上传是终端步骤（`mobile-rn/scripts/release-ios.sh`），没有要画的界面；本条不为它发明一个 Mac 屏。

## 设计

设计稿：`KIN-MOBILE-003.review.html`（Figma 帧为主体，每屏六段用户流程）与 `KIN-MOBILE-003.figma/frames/`（4 张 SVG 源帧：01 TestFlight 安装、02 首次打开与配对、03 状态板、04 删除顺序板）。

必须画到的状态：可安装、等待 owner 授权上传、上传失败、安装后配对失败、走查失败转修复行、Capacitor build 回滚、删除前检查。

## Do not

- 不在四固定面走查通过前删除或修改 `mobile/`（`docs/product/stories/KIN-MOBILE-001.md:156`）。
- 不在 owner 明确授权前上传任何 build；循环只产 archive。
- 不新增依赖、端点、schema、存储键或事件；不改四个面的行为与皮肤。
- 不在本条打 git tag、不改 `gap-log.md`、不动 `rsi/`。
- 不在帧、证据或文案里放真实主机名、设备 id、账号或 token。
- 不把 Expo Go 的模拟器截图当成 TestFlight build 的证据。

## 验收

| 层级 | 位置 | Given / When / Then |
|---|---|---|
| 签字守卫 | `ui/src/lib/surfacesContract.KIN-MOBILE-003.test.ts`（本 PR 创建） | Given 合同与 registry When 读状态 Then 一致且是可达状态之一；Given 审阅页 When 找帧 Then 至少 4 张且都在磁盘；Given 现在一节 When 读每条引用 Then 引用的行号处文字仍在 |
| cutover 收尾 | `mobile-rn/src/gate/cutover.test.ts`（计划） | Given 交付后的树 When 扫 `mobile/` Then 没有路径再引用它；Given `mobile-rn/scripts/release-ios.sh` When 解析 source Then 指向 `mobile-rn/scripts/lib/export-args.sh` 且文件存在；Given README When 读发布段 Then 不再说「still exists」 |
| 上传套件改靶 | `mobile-rn/src/release/exportArgs.test.ts`（计划·改） | Given 搬家后的库 When 跑套件 Then 每条认证用例仍红/绿分明；Given mutants 锚点 When 应用 Then 套件变红并还原字节一致 |
| 文档行 | `mobile-rn/src/release/cutoverDocs.test.ts`（计划） | Given `mobile-rn/README.md` 与证据 When 读发布/回滚行 Then build number、到期日与删除前 SHA 都在 |

测试文件里必须出现 `KIN-MOBILE-003`。`mobile-rn/` 下的三个测试文件由交付 PR 创建或改靶，本 PR 只创建签字守卫并登记它；在上述交付发生之前，`mobile-rn/` 的验收行保持计划状态。

## 证据

- 之前：RN 已是 TestFlight 的 Kin（`mobile-rn/README.md:55`），但手机 dogfood 仍走 Expo Go 模拟器（`:110`）；发布脚本仍从 `mobile/` 取库（`mobile-rn/scripts/release-ios.sh:39`）；`mobile/` 还在，rollback 也还在（`:104` 到 `:106`）。今天没有任何 build number 级的真机走查。
- 之后（交付时补）：
  - owner 跑 `./scripts/release-ios.sh --archive-only` 的输出（archive 路径、bundle id、版本、build number）。
  - owner 授权后上传的 build number，与 TestFlight 里同一 build 的到期日。
  - 真机 iPhone 上四个固定面的走查表：按 build number 记每一步通过/失败与截图名。
  - 删除 `mobile/` 前的 commit SHA，以及删除后 `mobile-rn` 套件与闸门的绿输出。
- 本 PR 的证据：`ui/src/lib/surfacesContract.KIN-MOBILE-003.test.ts` 的红 → 绿输出；审阅页 390×844 与 820×1180 两张截图。
- 人做的行（不是 agent 测试）：上传、真机安装、四固定面走查，全部以上面 owner-run 记录为准。

## 变更记录

- 2026-12-01 创建（draft）。D0 把本条放在 J6「设置与环境」：`docs/product/stories/PLAN.md:19` 的意图表把「桌面壳升级」放在这一格，本条是它的手机对应物（安装/升级手机 app），不是设置页。签字由 CEO 另做；签字前不写 `mobile-rn/` 或 `mobile/` 代码。
- 2026-12-01 · CEO 受托签字 approved：D0–D5 全部按推荐通过，依据本页 KIN-MOBILE-003.review.html 的六条决定与推荐；执行 PR 为 R-rn-testflight-sign。

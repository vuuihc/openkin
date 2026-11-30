# KIN-RESULT-004 · 在工作区里播放生成的音频与视频

状态：covered
优先级：P0
旅程：J4
归属面：`IA.md`「对话详情 → 文件工作区」
面：Mac、手机

## 谁、什么时候、为什么

当 agent 在工作区里生成了录音、配乐或一段短视频，我想在打开的文件面板里直接播放、确认内容，以便不必先把它下载到本机、再换一个播放器打开。当这个浏览器放不了它时，我还想立刻看到原因和仍然可做的事，而不是只看到一句「二进制文件」。

## 现在

音视频媒体都落到「下载」：`ui/src/components/workspace/workspacePreview.ts:27` 的 `BINARY_EXTENSIONS` 收了 mp3、m4a、mp4、mov、webm、wav、flac、ogg 八种，`previewKind`（同文件 `:94-99`）因此把它们判成 `binary`，面板只画 `DownloadPreview`（`FilePreview.tsx:162`），没有播放器。图片是另一条路：`ImagePreview`（`FilePreview.tsx:94`）按字节读出后用 `<img>` 画。守护进程也只给图片 inline：`rawFileType`（`internal/api/workspace_generations.go:923`）对非图片统一回 `application/octet-stream` 且 `drawable=false`，响应头还带 `attachment`（同文件 `:880`），所以把 `<video src>` 直接指向现有字节路由不会播。预览读取有 4 MiB 硬上限：`rawFileLimit = PathListStdoutLimit`（`internal/workspace/diff.go:27`），后者是 `4 * 1024 * 1024`（`internal/workspace/git.go:22`）；只有 live 文件的下载能流式绕过上限（`workspace_generations.go:906`），base/final 快照的下载仍受上限（同文件 `:344`）。工作区在另一台机器时，`handleReadSourceFile` 对 `raw` 和 `download` 都在读字节之前直接回 501（`workspace_generations.go:636-641`），只有文本读取走 worker；所以远程媒体今天既不能预览也不能下载。

上面每条都可在当前分支复核，旧 parity 报告的「rich preview」结论未直接沿用：

```bash
grep -n "mp3\|export function previewKind" ui/src/components/workspace/workspacePreview.ts
grep -n "rawFileLimit" internal/workspace/diff.go
grep -n "raw preview and download" internal/api/workspace_generations.go
```

第一条输出 `59:  "mp3",` 与 `94:export function previewKind`，第二条输出 `27:` 开头的 `rawFileLimit = PathListStdoutLimit`，第三条输出 `641:` 开头的远程拒绝。

## 范围

- 做：在现有文件面板里，把扩展名属于本故事白名单的音频/视频读成字节、用浏览器原生播放器播放；白名单是 mp4、mov、webm、mp3、m4a、wav、ogg、flac，即当前被判成「二进制」的那一组。
- 做：打开即读、读完不自动播放；加载（4 MiB 字节上限 + 15 秒读取期限）、空文件、超过 4 MiB 预览上限、浏览器解不了这种格式、本机读取失败、读取超时、工作区在另一台机器（本版不支持）、播放前文件被删，各有自己的文字和下一步。
- 做：本机工作区里，现有下载与桌面壳「在系统中打开」作为回退；工作区在另一台机器时守护进程对预览和下载一律回 501（`internal/api/workspace_generations.go:636-641`），所以这一状态只给返回，不给重试或下载。返回文件列表/关闭面板/切换文件时暂停并释放，焦点与 URL 沿用 `KIN-RESULT-002`。
- 不做：PDF——保持下载。理由和去处见 `KIN-RESULT-004.review.html` 的 D3；自建安全渲染要引入新依赖，属另一条故事。
- 不做：Office（docx/xlsx/pptx）、压缩包、可执行文件、字体；它们继续走 `binary` 下载（`KIN-RESULT-001` 的「二进制文件，无法预览」）。
- 不做：图片预览（`ImagePreview` 已存在）、HTML 预览/源码（`KIN-RESULT-002`）、diff 与行级评论（`KIN-RESULT-001` / `KIN-RESULT-003`）。
- 不做：转码、剪辑、波形、字幕、播放列表、封面提取、倍速面板；不做通用文件管理器、上传或录音。
- 不做：新增媒体/流式/Range 后端接口，不改 `rawFileType` 或文件读取协议。超过 4 MiB 的播放能力若要扩大，另开故事并单独审后端边界。

## 每一步的预期

Job map：定义与定位合成第 1 步；准备与确认合成第 2 步；执行与监控合成第 3 步；修改与收尾合成第 4 步。没有单独的监控屏，因为慢/空/失败/断线就是第 2、3 步里的状态句；也没有「修改文件」这一步，这一版只读，不转码、不剪辑，也不保存播放位置或音量。

### 1. 定义与定位：在文件列表里找到那段媒体

| 项 | 预期 |
|---|---|
| 起点 | Mac 双栏或手机「对话 / 文件列表 / 文件详情」三态中的列表，当前 source 工作区；列表里有 agent 刚生成的文件 |
| 动作 | 按现有搜索/滚动找到文件，点一行媒体文件；点的是目录或文本文件时行为不变 |
| 立刻看到 | 该行选中、详情打开；列表本身不新增徽标，详情头部先出现文件名、大小和「文件」「对话」两个返回 |
| 慢 / 空 / 失败 / 断线 | 列表读取失败、空列表、断线仍按 `KIN-RESULT-002` 的文件列表合同；元数据未知时不猜时长，只显示文件名与大小 |
| 键盘与焦点 | 沿用列表：Mac ↑/↓ 移动、Enter 打开，焦点在行上；手机点按行，行高 ≥44px |
| 离开再回来 | 列表滚动、搜索词与选中行按现有行为保留；本故事不新增列表状态 |

### 2. 准备与确认：先读字节，再决定能不能播放

| 项 | 预期 |
|---|---|
| 起点 | 媒体详情刚打开，或详情里换到另一个媒体文件 |
| 动作 | 不做额外动作；读取自动开始。头部可返回文件列表，也可直接下载 |
| 立刻看到 | 正文先显示「正在读取…」和文件大小；读完后出现浏览器原生播放器，处于暂停、第 0 秒，绝不自动播放 |
| 慢 / 空 / 失败 / 断线 | 慢：保留「正在读取…」，返回/关闭不等它；读取有 15 秒期限（客户端 `AbortController`，与 4 MiB 字节上限是两件事），超时说「读取超时，工作区没有响应」并给「重试」和下载。空文件：说「这个文件是空的（0 字节），没有可播放的内容」并给下载。超过 4 MiB：说「超过 4 MB 预览上限，没有在页面里播放」并给下载（live 文件流式下载仍可成功）。本机读取失败：显示守护进程的原因并给「重试」和下载，不可请求的路径不给假重试。工作区在另一台机器：预览和下载都被守护进程拒绝（501），说「文件在另一台机器的工作区，本版不能在页面里预览或下载」，只给返回「文件」「对话」，不给重试或下载。浏览器解不了这种容器/编码：说「这个浏览器无法播放 .webm（或这种编码）」，只给下载/在系统中打开，不给重试 |
| 键盘与焦点 | 进入详情焦点落在返回（`KIN-RESULT-002`）；Tab 依次到播放器原生控件、下载、桌面壳的「在系统中打开」；Esc 回列表并回到原行 |
| 离开再回来 | 刷新按 source URL 重读同一文件；播放器从 0 开始且暂停；换文件时先暂停旧媒体并释放它的 object URL |

### 3. 执行与监控：播放、暂停、拖动

| 项 | 预期 |
|---|---|
| 起点 | 播放器已出现，文件仍在当前工作区 |
| 动作 | 用原生控件播放/暂停、拖进度、调音量；视频可进系统全屏 |
| 立刻看到 | 控件立即响应；视频保持比例、不撑破面板，音频是一条原生控件条；面板头部仍能看到文件名与大小 |
| 慢 / 空 / 失败 / 断线 | 字节已在内存后断线不打断播放；播放中文件被删除不影响已载入内容，但离开再回来会读到「文件已不在工作区」并给下载尝试。解码中途失败按「这种格式放不了」处理，不循环重试。下载失败在按钮下说明，不假装已保存 |
| 键盘与焦点 | 播放器聚焦时 Space/方向键归播放器；输入框聚焦时 Kin 的全局快捷键不抢；Esc 不在全屏时回列表，全屏由系统先处理 |
| 离开再回来 | 关闭面板、切文件、切对话都会暂停并释放；本版不保存播放位置，重开从 0 开始 |

### 4. 修改与收尾：回到列表或对话，再回来

| 项 | 预期 |
|---|---|
| 起点 | 正在播放，或刚看完停在末帧 |
| 动作 | 点「文件」回列表、点「对话」/关闭面板回对话、系统 Back，或刷新；也可以从 Files 或消息里的路径再打开 |
| 立刻看到 | 返回与关闭立即生效，不等媒体；对话草稿、流式回答和文件工作区都不中断；声音随面板关闭停止 |
| 慢 / 空 / 失败 / 断线 | 离线、无权限或工作区不可达时仍可返回对话；下载失败只在下载按钮下说原因 |
| 键盘与焦点 | 回列表恢复原行、滚动与焦点；关闭回 Files 触发器，冷启动回页面 Files 按钮（`KIN-RESULT-002`） |
| 离开再回来 | source URL 恢复同一文件且仍不自动播放；播放位置、音量不恢复；下载保存的是工作区里的原名 |

## 各面差异

| 面 | 这一面怎么呈现 | 为什么不同 |
|---|---|---|
| Mac | 文件列表与详情双栏，播放器在右栏内；原生控件带全屏；本机工作区额外给「在系统中打开」 | 大屏保留文件上下文，桌面壳能交给系统播放器 |
| 手机 | 详情占满一屏，视频按宽度等比、音频一条；返回「文件」和关闭「对话」仍 ≥44px；下载走系统保存，没有「在系统中打开」 | 一屏一件事；手机没有可交给的桌面应用，系统全屏由播放器自己提供 |
| 平板（820×1180，粗指针） | 文件面板是全宽覆盖层；容器 ≥640px 时左右双栏，窄于它时先文件后详情（`WorkspacePanel.tsx:201`）；本面板自己的返回、下载、在系统中打开命中区 ≥44×44，由粗指针作用域（`useCoarsePointer()` 或等价工具）保证 | 粗指针会落在 ≥768px，不能靠 `max-width` 兜底；原生播放器控件由平台绘制，尺寸不由本故事量 |
| 各面 | 同一扩展名白名单、同一 4 MiB 上限、同一 15 秒期限、同一组状态句与非承诺 | 能不能播由浏览器决定，不因设备改写承诺；远程工作区在各面同样不支持预览与下载 |

## 设计

设计稿：`KIN-RESULT-004.figma/frames/`（4 张 SVG 帧：手机视频、手机音频、Mac 双栏、状态板）与 `KIN-RESULT-004.review.html`。

必须画到的状态：默认（视频/音频）、加载、空文件、超过预览上限、浏览器不支持该格式、本机读取失败、读取超时、远程工作区不支持、文件已删、断线；另画播放中与返回后的焦点。审阅页先给 MECE 切法与「现在 → 之后」，每帧后跟固定六段用户流程，最后是需要拍板的 D2–D4。

已定的边界（D1）：不新增后端媒体路由，预览走现有字节读取并接受 4 MiB 上限；这是本故事能在一次交付里完成的唯一诚实版本。

## Do not

- 不新增媒体/流式/Range 接口，不改 `rawFileType`、文件读取协议或 4 MiB 上限；不把 `<video src>` / `<audio src>` 指向守护进程 origin。
- 不做 PDF、Office、压缩包、字幕、转码、剪辑、波形、封面提取、播放列表或自定义播放器皮肤；播放用浏览器原生控件。
- 不自动播放，不在面板关闭或切走后继续出声，不持久化播放位置/音量。
- 不绕过类型判断：媒体类型由白名单扩展名决定，未知扩展名不进播放器；文件名按不可信文本显示。
- 不改 `KIN-RESULT-002` 的导航、深链、返回与 HTML 预览，不改 diff/评论与 `TaskSessionHost` 缓存语义。
- 不把媒体预览当成后端或权限边界的扩大：工作区权限、机器归属与现有文件读取完全不变。

## 验收

| 层级 | 位置 | Given / When / Then |
|---|---|---|
| 单元 | `ui/src/lib/mediaPreview.test.ts`（拟建） | Given 八个白名单扩展名、大小写、路径与未知扩展名 When 判定类型与 4 MiB 边界 Then 媒体/二进制/文本分流正确，MIME 只来自白名单，0 字节、恰好 4 MiB 与 4 MiB+1 的边界不多读 |
| 组件 | `ui/src/components/workspace/MediaPreview.dom.test.tsx`（拟建） | Given 正常 mp4/音频、0 字节、超过上限、解码失败、本机读取失败、读取超时、远程工作区、下载失败 When 打开/重试/下载 Then 每种状态各有文字与正确下一步；解码失败、远程工作区、超限都不给假重试，远程工作区连下载也不给，只给返回；播放器默认暂停在第 0 秒 |
| 面板 | `ui/src/components/workspace/WorkspacePanel.media.dom.test.tsx`（拟建） | Given 从列表打开媒体、切换文件、返回列表、关闭面板、刷新深链 When 操作 Then 只有一个播放器、切走即暂停并释放 object URL、焦点回原行、URL 恢复同一文件且不自动播放 |
| 平板 | `ui/src/components/workspace/WorkspacePanel.media.dom.test.tsx`（拟建） | Given 820×1180 粗指针 When 打开媒体详情并点返回、下载、在系统中打开 Then 面板以全宽覆盖层双栏成立，本面板控件按粗指针实测命中区 ≥44×44；粗指针分支由本故事新增的 `*.mutants.json` 一条 mutant 钉住（去掉粗指针作用域时该测试变红），不用 `max-width` 兜底 |
| 回归 | `ui/src/components/workspace/workspacePreview.test.ts`、`WorkspacePanel.preview.dom.test.tsx` | Given 现有图片/表格/文本/HTML/二进制 When 打开 Then 原分流与下载行为不变，新类型不吞掉旧类型 |
| 真浏览器 | 390×844 / 820×1180（粗指针）/ 1100×760，测试生成的小样本 | Given 短视频、短音频、超上限文件、会被当前 webview 拒绝的 webm/ogg When 打开、播放、返回、刷新 Then 各状态与焦点可见，页面不整体横滚；820 粗指针下面板双栏且本面板控件 ≥44×44，Mac 双栏成立 |

拟建路径不代表覆盖；draft 的 registry tests 为空。批准后先建立带 `KIN-RESULT-004` 的失败测试并登记实际文件，再实现。真机走查与截图是交付证据，本轮的 4 张 SVG 只是设计源。

## 证据

- 现状代码：`workspacePreview.ts:27`（媒体在 binary 集合）、`workspacePreview.ts:94-99`（`previewKind`）、`FilePreview.tsx:162`（下载面）、`workspace_generations.go:923`（非图片 octet-stream）、`workspace_generations.go:880`（attachment）、`internal/workspace/diff.go:27` 与 `internal/workspace/git.go:22`（4 MiB）。
- 远程与超时：`internal/api/workspace_generations.go:636-641`（`RunsElsewhere` 时 raw 与 download 一律 501）；`ui/src/api/client.ts:349-358`（`fetchFileBytes` 用裸 `fetch`，没有期限，15 秒要新加）；`ui/src/components/workspace/FilePreview.tsx:34-38`（下载按钮已把远程拒绝交给守护进程的消息，但它仍是个会失败的按钮）。
- 粗指针：`ui/src/components/workspace/WorkspacePanel.tsx:201`（`SPLIT_MIN_WIDTH = 640`，按面板容器宽而不是视口）；`ui/src/components/workspace/WorkspacePanel.preview.dom.test.tsx:376`（820×1180 粗指针实测面板 756px、双栏成立）。
- 需求来源：`docs/plans/2026-11-02-lody-parity-gap-report.md:39` 把「富预览」列为 S2，并注明「预览格式与侧栏组织是主要差距」；本轮按当前代码重验，不沿用它的旧结论。
- 设计：`KIN-RESULT-004.figma/frames/`（4 张）与 `KIN-RESULT-004.review.html`。
- 交付后：媒体分流、播放器与文案已在 `ui/src/lib/mediaPreview.ts`、`workspacePreview.ts`、`WorkspacePanel.tsx`、`MediaPreview.tsx` 实现，测试随代码落地；`registry.json` 为 `approved`，登记 3 个测试文件。
- 2026-11-29 播放实测（真浏览器；临时守护进程 + 假 agent；390×844 触摸 / 820×1180 粗指针 / 1100×760）：3.0 秒 H.264 视频（72,267 字节）与 3.0 秒 440 Hz PCM WAV（264,644 字节）各点一次真实指针播放。六个组合（三宽 × 视频/音频）初始都暂停在第 0 秒、不自动播放；点原生控件后 `currentTime` 从 0 前进到 0.555–0.845 秒，再隔 700ms 读到 1.267–1.550 秒；暂停后两次相隔 700ms 的读数冻结在同一值（如 1.309 秒）；点原生进度条后跳到 2.191–2.304 秒；`duration` 3.0、`readyState` 4、无解码错误，三宽都无页面横滚。把 `clip.mp4` 写成非容器字节时只出现「这个浏览器无法播放 .mp4（或这种编码）」且播放器为 0；恢复原字节后同一地址重新读成播放器并真实前进（0→0.609 秒）。生产接线：`MediaPreview.tsx:56-94` 读字节并在清理时 `pause()`、`removeAttribute("src")`、`revokeObjectURL`，`:168-190` 画原生 `<video>`/`<audio>`，媒体分流在 `workspacePreview.ts:84-89`。产物在本地 `rsi/state/shots/result-media-playback-proof/`（19 张截图 + 同名 `.aria.txt` + `walk.json`）。
- 2026-11-29 离开与返回实测：390 与 1100 下真实「返回文件」「关闭文件面板」各一次，1100 下再从列表切到另一条对话；每次旧 `HTMLMediaElement` 都变为暂停、`src` 属性为 `null`、它自己的 object URL 出现在 `revokeObjectURL` 记录里（清理在 `MediaPreview.tsx:84-93`），关闭后焦点回「文件」触发器，390 与 1100 的草稿都保留。820 双栏下先点 `clip2.mp4`（请求延迟 2.5 秒）再点 `track.wav`：迟到的 `clip2` 字节没有生成播放器，唯一新 blob 是 264,644 字节的 WAV，页面保持 `track.wav` 暂停在第 0 秒。播放到约 0.9 秒后 reload，同一文件名 `clip.mp4` 重新打开为暂停第 0 秒，600ms 后仍是 0。
- 2026-11-29 820×1180 粗指针实测：文件面板全宽 756px、左右双栏（列表 320px、播放器 430px），背后是一条带 5 行 GFM 表格的长回答（DOM 中 1 个 `table`、6 行）；「下载」与「关闭文件面板」实测 44×44，`elementFromPoint` 命中按钮本身，真实触摸关闭后焦点回到「文件」，触摸下载得到建议文件名 `clip.mp4`；页面无横滚。该宽度的真实播放状态截图是 `820x1180-video-playing-table-behind.png`。
- 2026-11-29 返回焦点修复复测：在地址写入前保存原行，下一帧仅在它仍连接且属于当前列表时恢复焦点（`WorkspacePanel.tsx:1008-1019`、`:1034-1036`）。临时守护进程的真实 Chrome 中，390×844 与 1100×760 的「返回文件」各 12/12 次回到 `notes.md` 原行；390 键盘 Tab / Shift+Tab / Enter 返回后原行有可见焦点环。1100 的检查器容器仍为窄栏，实际绘制返回按钮（`WorkspacePanel.tsx:1222`）；820×1180 粗指针是双栏，列表始终可见、无返回按钮。逐次焦点与截图见 `rsi/state/shots/workspace-back-focus/walk.json`；本轮修复前的浏览器抽样同为各 12/12，未重现间歇失焦，但 `KIN-RESULT-004: back to the list returns focus to the row after the page writes the list address` 在原实现上确实失败，丢弃捕获行与延后到帧内捕获的 mutant 均被检出。复核命令：`python3 scripts/mutants.py ui/src/components/workspace/WorkspacePanel.media.dom.test.tsx.mutants.json`。未验证：真机 iOS/Android（本机 Chrome 的 390/820 触摸模拟不等于手机浏览器）、系统全屏与系统保存对话框、实际可听声音（只测时间前进与解码错误）；远程工作区与读取超时等状态仍由既有组件测试覆盖，本轮未重测。

## 变更记录

- 2026-11-29 创建为「看结果」意图下的独立故事：只扩展现有文件工作区的预览分流，新增音视频播放与诚实的回退；PDF 与后端流式读取明确留给后续故事。
- 2026-11-29 返工（独立审阅）：把远程工作区的永久不支持（501，无重试/下载）与本机瞬时读取失败分开；写明 15 秒读取期限，不再用 4 MB 字节上限暗示时间有界；补 820×1180 粗指针平板布局与 44×44 命中区验收及其 mutant。
- 2026-11-29 交付：八种白名单扩展名从 `binary` 移入新的 `media` 分支，由 `fetchFileBytes` 读取字节后交给浏览器原生 `<video>`/`<audio>`，默认暂停在第 0 秒；加载、空文件、超过 4 MB、解码失败、本机读取失败、15 秒超时、远程工作区各有文字与唯一可行下一步；`MediaPreview.mutants.json` 钉住 820 粗指针 44×44。
- 2026-11-29 实测补记：真浏览器下播放/暂停/拖动、离开释放、刷新归零与 820 粗指针均通过；返回列表后的焦点有 12 次中 3 次的竞态（落到「目录树」标签），记为未通过单元并留待 `KIN-RESULT-002` 的焦点合同处理，本轮不改产品代码。
- 2026-11-29 返回焦点修复：保留地址写入前的原行，补齐地址到达、无地址写入与原行消失的 DOM 用例；390 与 1100 真实返回各 12/12 命中原行，820 粗指针保留双栏与长回答表格截图，依据见上方复测记录及 `WorkspacePanel.media.dom.test.tsx.mutants.json`。
- 2026-11-29 复核并转 `covered`：五行验收按 `main` 重新推导——单元 `ui/src/lib/mediaPreview.test.ts`（八个扩展名、大小写/路径、MIME 只来自白名单、0/恰好 4 MiB/4 MiB+1 边界与失败分流）、组件 `MediaPreview.dom.test.tsx`（可播放、空文件、超限、解码失败、本机失败、15 秒超时、远程工作区各状态与默认暂停）、面板 `WorkspacePanel.media.dom.test.tsx`（唯一播放器、切文件/离开即暂停并释放、返回原行焦点、深链归零）、平板同文件的 820 粗指针 44×44 类断言及 `MediaPreview.mutants.json`、回归 `workspacePreview.test.ts` 与 `WorkspacePanel.preview.dom.test.tsx` 均绿；源码钉住 `workspacePreview.ts` 的 `media` 分支与 `MediaPreview.tsx` 的 `<video>`/`<audio>`、清理时 `pause()` 与 `revokeObjectURL`；真浏览器三宽播放实测与返回焦点修复 `a4ace9b6`（#888）见上方证据。本次在无 `node_modules` 的 NAS 上未执行 vitest，套件由 Mac 复核。

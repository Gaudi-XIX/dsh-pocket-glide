# Pocket 四页统一设计落地：实测记录（2026-12-26 六 18:03:41）

## 环境、依据与边界

- 仓：`D:\defws\dsh-pocket-glide`，就地修改 `main` 工作树；父 commit `093e3567`，本记录随本次改动一同本地提交，不 push、不 tag、不热刷、不重启宿主。
- 原型唯一依据：`tmp/sync-card-prototype-20261226.html`（浅色/深色两套 token、品牌位 + 台词位 + 圆角卡片 + 底部信息栏、固定两行同步页、四态会话内同步、重启告别页）。
- **操作边界（用户中途明确追加）**：全程不启动/激活可见浏览器、GUI 窗口、桌面应用或可见终端，不调用 CUA，不抢占前台。因此本次**没有在可见窗口里肉眼验收**；所有页面由无头 Edge 经 CDP 实际渲染并截成 PNG，再用命令行对 PNG 做颜色直方图与 ASCII 亮度投影检查。头像是 `tmp/redesign-20261226/*.png`（27 张，390×844）、读数原文 `pages-report.json` / `boot-report.json`、`gallery.html`（仅落盘，未在 GUI 打开）。无头截图与临时探针脚本按约定已删，只留产物。
- 改动落点：`lib/pages.js`（设计 token/壳与页面 CSS、PIN 配对页、重连 PIN 页、/bye、聊天四态静态遮罩与状态机、冷启动两行读数与放行、旧阶梯删除）与 `lib/bridge.js`（`renderByePage` 传入 `iconDataUri`）。旧 `ladderScript()`、`botToPocketRows()`、`syncOverlayHtml` 及旧阶段文案已删；`test/boot-ladder-row-timing.test.js` 只测已删除的 `ladderRun`/`botToPocketRows`，整文件移除。

## 壳字节（`node tools/shell-bytes.mjs --json`）

| 语言 | css | js | total | budget | headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| zh | 51964 | 280984 | **332948** | 341000 | **8052** |
| en | 51964 | 280888 | **332852** | 341000 | **8148** |

总字节 ≤ 333000、两语言余量 ≥ 8000 均满足。页面专用的 `PK_PAGE_EXTRA`/PIN/bye 模板不计入壳字节。收尾时删掉了页面 `PK_TOKENS_EXTRA` 里没有任何引用的 `--faint`；它只在 `PK_PAGE_CSS`，不改变壳字节读数。

## 自动化测试（串行全量，PowerShell）

命令：`pwsh -NoProfile -Command 'Set-Location "D:\defws\dsh-pocket-glide"; node --test --test-concurrency=1 --test-reporter=tap test/*.test.js *> tmp\redesign-full-tap3.log; exit $LASTEXITCODE'`

| 时点 | tests | pass | fail | skipped | duration_ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 改前基线（父 093e3567） | 2703 | 2698 | 3 | 2 | — |
| 收尾全量 | **2698** | **2694** | **2** | **2** | 179248.0396 |

收尾仅剩 2 条红，均为改前既有、与本单无关的 asar 环境漂移（`test/dsh-client-connection-fallback.test.js` 的「真 asar 与现网副本（缺失时 skip）」套件）：

- `:293` 真 asar 内官方包版本 `0.3.0-rc.5` ≠ 现网 profile 已装副本 `0.3.0-rc.2`。
- `:307` 真 asar 解出文件 `package.json` 的 sha256 与现网副本不一致（`d0aaf21c…` vs `fb3f3b14…`）。

基线第三条红 `test/boot-preload-bot-hidden.test.js:162`「判据 8」不是产品回归：该档用 `lineAt()` 只切到行尾，`absorbTail` 在源码里跨多行，导致拼接出的 `new Function` 语法错（`Identifier 'hit' has already been declared`）。收尾把该测试夹具改为按花括号配平取完整函数，产品判据一字未放宽，该档 `3/3 pass`。用例总数 2703 → 2698 是删掉 5 条只测旧阶梯的用例，不是跳过或删掉现役判据。

定向回归最终均绿：`pocket-sync-page-stages`、`transcript-slot`、`harness-shipped-markup-parity`、`card4-single-source`、`sync-overlay-bounded`、`sync-overlay-injection`、`message-blocks`、`nav-reload`、`stream-watermark`、`pin-submit-success-state`、`pages-render-fixes`、`nonce`、`boot-landing`、`reconnect-icon`、`pin-field-width`、`tails-delta-watermark-pages`、`tails-landing-row-clock`、`first-frame-verdict`、`boot-preload-bot-hidden`。测试改为钉新契约：静态四态 DOM、`setChatSyncState` 只切 hidden/标题/is-error、重试不写 `#messages`、`tS/tSay` 两行口径、无阶梯；保留原行为强度（单飞、超时链、身份、状态切换、读序、样式 token）。

## 无头页面验收：四页 18 态（真实 renderer + 内联脚本）

方法：本地 HTTP 服务起 `lib/pages.js` 的真实输出（不替身），无头 Edge CDP 以 390×844 载入、切 `prefers-color-scheme`、在真实 DOM 上触发 ready/error/loading/slow/stale 等状态，读取 `getBoundingClientRect`/`getComputedStyle` 并截图。`pages-report.json`：`shots` 18、`errors` 0、`consoleErrs` 0、`probeErr` 空。覆盖：PIN 配对页 ready/error × light/dark（4）、重连 PIN 页 ready/error × light/dark（4）、/bye × light/dark（2）、聊天遮罩 loading/slow/error/stale × light/dark（8）。

### 公共几何（全部 18 态一致，视口 390×844）

| 元件 | x | y | w×h | 备注 |
| --- | ---: | ---: | --- | --- |
| 品牌位 `.pk-brand` | 0 | 68 | 390×30 | 有图标才渲染 `<img>`，无图标只剩 `Pocket` wordmark |
| 台词位 `.pk-quote` | 26 | 114 | 338×144 | 22px 斜体衬线，行高 1.5 |
| 卡片 `.pk-sheet` | 20 | 286 | 350×530 | bottom=816，圆角 32，内距 26/24/24 |
| 信息栏 `.pk-rail` | 45 | 607 | 300×184 | bottom=791，圆角 22，内距 16/18 |

所有态：rail `scrollW/clientW=298/298`、`scrollH/clientH=182/182`；sheet `528/528`；`bodyScrollW=390=innerWidth`。无横向溢出、无栏内纵向溢出。

### PIN 配对页与重连 PIN 页（8 态，两页逐项同值）

- 标题「输入连接密码」：中心偏差 0；输入框/提交按钮/提示 note 中心偏差均 0。输入框 28px 字、字距 7.28px、高 56px、`type=password` `inputmode=numeric` `maxlength=12`，渲染 `pattern` 为 `\d{6,12}` 且 `checkValidity()` 为真。
- 提交按钮：15px/650，高 52px，圆角 16px，底色 `--ink`、字色 `--on`（浅色 `rgb(24,25,28)` 底 + 白字；深色 `rgb(244,245,248)` 底 + `rgb(20,21,26)` 字，均为反色对）。
- 提示句：「输入电脑端 Pocket 显示的连接密码。」（13px/21.45px，居中）。错误态「连接密码不正确。」13px/600/21.45px；告警图标 16px + 间距 8px 与文字成组，**组中心偏差 0**；`errTextDelta=12` 只是文字盒相对整栏中心让图标所占的 12px，非版面偏移。
- 错误态 rail 挂 `is-error`：浅色底 `rgb(255,242,241)`、字 `rgb(198,47,60)`；深色底 `rgba(255,120,130,0.094)`（叠在深色卡片上截图实采 `#2d2229`）、字 `rgb(255,155,161)`。
- 标题 24px/32.4px/650；浅色 token：pk 底 `rgb(237,241,249)`、sheet `#fff`、rail `rgb(237,242,250)`、标题 `rgb(24,25,28)`、台词 `rgb(40,53,99)`、提示 `rgb(101,109,126)`；深色：pk `rgb(14,15,20)`、sheet `rgb(24,26,33)`、rail `rgb(32,35,44)`、标题 `rgb(244,245,248)`、台词 `rgb(221,227,255)`、提示 `rgb(156,163,181)`。
- 配对页按钮 `id=submit`、重连页按钮 `id=pinSubmit`；本轮把等待转圈规则写成 `#pinSubmit.is-waiting::after,#submit.is-waiting::after` 并保留 `@keyframes spin` 与减动效停转，D5b 结构断言两页都过。

### /bye（light/dark，2 态）

- 四行台词 `in case i don't see you / good afternoon / good evening / and good night` 各为独立行，中心偏差均 −0.01px（亚像素）；「正在重启」中心偏差 0。
- 底部信息栏两条新句：「宿主重启成功后将推送消息。」「<b>任意回复</b>获得本轮公网地址。」`<b>` 字重 650；两条中心偏差均为 0，正文 13px/21.45px。浅色提示字 `rgb(63,72,91)`、深色 `rgb(213,217,227)`。
- 页面文本不含 `DSH Pocket`，也不含旧的「宿主正在重启 / 微信会收到一条推送」三句；浅/深色底、卡、栏、台词、标题颜色与 token 一致，无溢出。

### 聊天四态遮罩（light/dark × loading/slow/error/stale，8 态）

| 态 | 可见面板 | 标题（中心偏差均 0） | 信息栏 | 排版读数 |
| --- | --- | --- | --- | --- |
| loading | 仅 `loading` | 正在同步最新消息 | 正常底 | 13px/600/19.5px 单行；转圈组中心偏差 0（浅色字 `rgb(24,25,28)`，深色 `rgb(244,245,248)`） |
| slow | 仅 `slow` | 正在同步最新消息（不变） | 正常底 | 「网络较慢，仍在同步最新消息…」13px/600/19.5px **单行**；组中心偏差 −0.01px |
| error | 仅 `error` | 没能同步最新消息 | `is-error` | 「最新消息没能同步出来」13px/600/21.45px 单行 + 图标；组中心偏差 0；字色浅 `rgb(198,47,60)` / 深 `rgb(255,155,161)` |
| stale | 仅 `stale` | 没能同步最新消息 | `is-error` | 「连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。」两行；组中心偏差 −0.04px；同错误色 |

- 重试按钮（error/stale）文字「重试」：`{x:161.5, y:695.72, w:67, h:40}`（error）/ `y:706.44`（stale 两行把按钮下推 10.72px）；按钮中心偏差 0、文字中心偏差 0、`pointer-events:auto`。error 与 stale 各只有一个 `[data-reload="1"]`，挂在信息栏内；`.pk-btn--sm` 高 40px、13.5px。
- 错误 rail 底色：浅色 `#fff2f1`、深色截图合成 `#2d2229`；rail 滚宽高 `298/298 × 182/182`，无溢出。截图重新采集时先隐藏了 fixture 里的 `#bootOverlay`，最终图的错误栏颜色统计确实出现 `#fff2f1` / `#2d2229`。

### 截图颜色直方图（CLI 核对，节选）

`img-inspect.mjs stats 72` 读 PNG 全像素（每张 390×844）。可与无头 DOM 读数交叉印证：

| 截图 | 占比最高的实色 |
| --- | --- |
| pin-ready-light / pin-error-light | `#edf1f9` 32.9%、`#ffffff` 28.4%、`#edf2fa` 15.9% / `#fff2f1` 15.6% |
| pin-ready-dark / pin-error-dark | `#0e0f14` 31.5%、`#181a21` 28.4%、`#20232c` 15.9% / `#2d2229` 15.6% |
| chat-loading/slow-light；chat-error/stale-light | `#ffffff` 37.9–38.1%、`#edf2fa` 15.8–16.1% / `#fff2f1` 14.8–15.2% |
| chat-loading/slow-dark；chat-error/stale-dark | `#181a21` 37.8–38.1%、`#20232c` 15.9–16.1% / `#2d2229` 14.8–15.2% |
| bye-light / bye-dark | `#ffffff` 38.4%、`#edf1f9` 32.1%、`#edf2fa` 15.6% / `#181a21` 38.4%、`#0e0f14` 30.7%、`#20232c` 15.6% |
| sync-first/list/mid40/full（两色） | 同为 `#ffffff` 38.2% + `#edf2fa` 15.8% 左右 / `#181a21` 38.2% + `#20232c` 15.8% 左右 |

ASCII 亮度投影逐张核对结构：品牌/台词/卡片/信息栏四段在垂直方向分段清楚，卡片内标题/输入/按钮/信息栏居中，无整块错位或空白。同步页截图中两行位于卡片内 rail，不压到标题或品牌。

**注意**：`sync-after-release-light.png` 是探针收卡后截到的 fixture 空白主页（`#ffffff` 占 99.7%），只用于证明遮罩已收起，**不代表真实主页外观**；主页 UI 不在本单范围。

## 冷启动同步页逐帧验收（真实出货卡段 + 假桥/假时钟/假 DOM）

方法：从 `renderMobilePage` 真实输出取 `#bootOverlay` 的 DOM/CSS 与内联脚本，在无头 Edge 里跑真实 `gL/gKick/gP/gR/tStat/tSay`，只替身桥、时钟、网络；`requestVisibleTails` 的 fill 用一个**永不 resolve 的 Promise 挂在 `tJobs`**，证明放行不依赖补齐。`boot-report.json`：`errors` 0、`probeErr` 空、`auto.frames` 145 帧（约 25ms 采样）、`shots` 9 张。

### auto（自动推进，挂起 fill）

| 帧时刻 | 行 1「同步对话列表」 | 行 2「同步最新消息」 | 遮罩 |
| ---: | --- | --- | --- |
| t=31ms（首帧） | `— / —`，active | `— / —`，pending | 显示 |
| t=57ms | `84 / 84`，done | `10 / 84`，active | 显示 |
| t=332ms | `84 / 84`，done | `40 / 84`，active | 显示 |
| t=857ms | `84 / 84`，done | `70 / 84`，active | 显示 |
| t=1232ms | `84 / 84`，done | `84 / 84`，done | **隐藏** |

共 5 种不同帧，无第三行、无占位回退、无跳号回退；放行事件 `release.t=1218ms`，`hidden=true`，两行都写满 `84 / 84` 且带 `is-done`。放行后 `state={hidden:true,totalSet:true,total:84,readyN:84,force:true,listDone:true,listN:84,listD:84,readyGate:true,jobs:1,rr:3,seedIdx:84}`——`jobs:1` 即挂起的 fill 仍在，遮罩已收。beacon：`bootRelease{trigger:'ladder',visible:84,fresh:84,terminal:0,missing:0,ms:1187, ws 同值,bot 全 0}`。

### manual（手动停在三态；light/dark）

| 态 | 行 1 | 行 2 | light 字色 / dark 字色 |
| --- | --- | --- | --- |
| list | `84 / 84` done，删除线 | `10 / 84` active，600 | done `rgb(101,109,126)`，active `rgb(24,25,28)` / done `rgb(156,163,181)`，active `rgb(244,245,248)` |
| mid40 | `84 / 84` done | `40 / 84` active | 同上 |
| full | `84 / 84` done | `84 / 84` done | 两行均为 done 字色 |

- 几何两色一致：行顶 667.5 / 699；行高 31.5；行左 64、右 326（宽 262）；标签左边距 22；计数右边距 0。标签 13px/19.5px 单行；计数 12px/18px 单行、`tabular-nums`、右对齐、透明度 .8。
- done 行：`text-decoration:line-through`、父级 `.boot-step.is-done{opacity:.6}`；active 行：字色 `--ink`、字重 600、转圈 `box-sizing:border-box` 17×17、右距 5、轨道 `--ln`、高亮 `--br`，`@keyframes spin` 真在转（规则与关键帧均在壳/页 CSS）。
- 卡片几何与 PIN 域一致（brand/quote/sheet/rail 同上）；浅色标题 `rgb(24,25,28)`、sheet `#fff`、台词 `rgb(40,53,99)`、pk `rgb(237,241,249)`；深色标题 `rgb(244,245,248)`、sheet `rgb(24,26,33)`、台词 `rgb(221,227,255)`、pk `rgb(14,15,20)`。

## 行为契约与实现落点（对应测试）

- **聊天四态**：`#syncOverlay` 是文档里的静态四态（`data-chat-panel=loading|slow|error|stale`），出生 `hidden`；`showSyncOverlay` 只 `hidden=false` + `setChatSyncState('loading')`；15s `transcriptSlotLabel('slow')` 原地换信息栏；20s `transcriptSlotLabel('retry')` 按隧道/普通失败切 `stale|error`、rail `is-error`、`odSet('timeout_retry')`，遮罩保持显示；`retryTranscriptLoad()` 清暂态错误、visible 时回 `loading`、`armSkeletonWatchdog(activeSession);loadHistory(true,true)` 重走同一条 5s×4 链；`[data-reload]` 在遮罩栏与旧委托分支都走它。不再向 `#messages` 写 `loading-failed` 重试块。
- **冷启动两行**：`bootPocketRows` 固定两行「同步对话列表」「同步最新消息」，占位统一 `— / —`；`tSay` 名单到齐写 `listN/listD`，分子只从 `tStat` 的 `r`（f+e 就绪 id）入集合只增，首次 listDone 时 `total=blk.v` 一次定死，`ready=force?total:Math.min(total,readyIds.size)`；`tS.on=0` 后 late fill 不上屏；`gD` 收卡前刷新行钟/未读、停表、`tS.on=0`、上报 bootRelease；放行只认 `gR`。`ladderScript`/`ovLadder`/旧阶段文案已删。
- **PIN 两页与 /bye**：共用 `PK_PAGE_CSS` 与壳 token；重连 PIN 页与配对页的 hint 同句；/bye 四行台词 + 两条新 cold-return 提示；`renderByePage(locale, icon)` 有图标用传入 data URI，无图标只留文本 wordmark，不出现 `/brand-logo`。

## 未覆盖与风险（照实）

1. **没有可见窗口/真机肉眼验收**：按用户要求未用 CUA、未开可见窗口；证据来自无头 Edge 截图 + CLI 像素直方图/ASCII 投影 + DOM 量测。真实 iOS Safari / Android Chrome 的字体回退、刘海安全区、软键盘顶起、触控手感与真实网络时延未验证。
2. **探针时钟不是现网性能**：boot 的 31–1232ms 是受控假时钟读数，只证明帧序、行数、占位、分母定死与放行不被挂起 fill 卡住；不能当现网首屏耗时。
3. **截图时点**：27 张图与读数采于收尾前；之后做了不改变版式的收尾——PIN 转圈规则补上配对页 `#submit` 选择器、删除未引用的页面 `--faint`。因此配对页「等待中转圈」只有源码/测试断言（D5b、pin-submit 等），没有单独等待态截图；其余已测静态态的尺寸、颜色未变。
   验收后另订正一处文案：会话同步遮罩 loading/slow 的标题与 loading 信息栏，原型原文是「正在同步最新消息」，初版误用了第二行步骤名「同步最新消息」（`transitionCopy.chatSyncing` 独立一条，冷启动两行不变）；`chat-loading`/`chat-slow` 截图未重拍，该订正由 `sync-overlay-injection`、`transcript-slot`、`harness-shipped-markup-parity`、`stream-watermark` 等断言钉住。
4. **既有 asar 两条红仍在**：是现网已装副本 `0.3.0-rc.2` 与本机 asar `0.3.0-rc.5` 的环境漂移，本单未改相关文件，也未用 skip/放宽绕过。
5. **探针脚本已按临时产物清理**：可复跑的是 `node tools/shell-bytes.mjs --json` 与全量测试；无头探针的原始读数与 27 张 PNG 留在 `tmp/redesign-20261226/`（未跟踪、未提交），脚本不在仓内。
6. **fixture 局限**：boot 探针的桥是假的，`sync-after-release-light.png` 的空白主页只是 fixture 占位；真实桥的 `bootRelease`/尾包形状由 `test/sync-flow-ready`、`test/tails-*`、`test/boot-*` 等覆盖，本次未在真实宿主里端到端打开过 Pocket。

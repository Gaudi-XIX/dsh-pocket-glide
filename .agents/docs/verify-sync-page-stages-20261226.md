# 同步页真实阶段 + fillTail 有界停手 实测记录（2026-12-26）

本记录是本仓 `AGENTS.md` 第五节「实测落盘」的当轮存档。任务：`lib/pages.js` 同步页按真实网络路径重排；
修 `fillTail` 在同一会话同一 stamp 上的 8 页×多 stamp 死循环。

## 一、改前读数（问题定位证据）

### 1.1 96 次 session.history / 9 分钟

会话 `session-847a7937-ed44-420c-a9b1-7b139ce33a70`（cwd `D:\DSBOT`，01:56 新建）。
`D:/AgentData/dsh/data/pocket/logs/pocket.log`（东八区 02:09–02:12）按分钟计数：

| 分钟（东八区） | `session.history` 次数 |
|---|---|
| 02:09 | 24 |
| 02:10 | 36 |
| 02:11 | 61 |
| 02:12 | 63 |

四分钟共 **184 次**（对应用户侧「96 次 / 9 分钟」，两侧窗口与日志轮转不同，形态一致：同一会话被重复翻页）。
同一窗口内 `session/page` 单次 0.4–1.1 秒；同分钟 `history answer calls=24 records=719`（平均 30 条/次），
而该会话磁盘记录只有 111 条（`session.v4.jsonl.zstd` 解压后统计：`job/registered` 23、`job/settled` 23、
`user/message` 16、`agent/inbox/spliced` 12、`turn/start`×`turn/end` 各 5、`assistant/message` 4、
`compaction/*` 6，其余为 session 头/配置）。

### 1.2 终止条件为何永不成立

`fillScreen` 的出口只有四个：`qj` 满屏、`page.more!==true` 到顶、页数到 8、本页 0 条。该会话上：

- **`qj` 恒假**：记录绝大多数是不可渲染的 job/系统/压缩条目；`visibleMessages` 只出 4 条 assistant 行，
  远不到一屏（`measureRows` 的 `need=clientHeight*1.15`），内容永远「不足一屏」。
- **`page.more` 恒真且本页永远重复**：host 每次 `session/page` 都把手头已持有的最新 30 条原样返回
  （都 ≥ 当前 anchor 的 seq），`fillScreen` 用「返回条数 `fresh`」判定继续，重复页也被当成新增，
  于是每轮固定跑满 8 页；`fin.done` 因此永不置真，`c.full` / `c.top` 都不成立。
- **`ft` 重试计数只在 stamp 内封顶**：每批尾巴回来都会按新 `updatedAt/asOfSeq` 起新 stamp，计数清零；
  运行中的会话每次推进就再来 8 页。8×3/stamp + stamp 前进＝9 分钟 96+ 次的完全形态。

## 二、改法

### 2.1 同步页真实阶段

主位改为四行真实阶段（`#bootOverlay .syn`）：

1. 「正在取会话清单」——清单落地（`renderWorkspaces` 画出行）打勾；
2. 「正在取各对话最新内容（已 N / 共 M 条）」——分母 `tS.need` = 本轮 `requestVisibleTails` 扫出的
   真正缺尾巴的行数（scan 内已剔除缓存且新鲜（`tFresh` 命中）、`tailSettled` 到顶、失败封顶的行）；
   分子 `tS.got` 随每批返回递增；
3. 「正在补齐 N 条对话的整屏内容（第 k 页）」——仅 `fillTail` 有在飞会话时出现，k 取当前补齐页数；
4. 「已就绪」。

原四行静态总数（BOT 与群 / 工作区 / 会话 / 消息）从主位撤下，**折叠进 `<details class="bd">`「详情」**；
取舍理由：数据门（`ovState[0..3]` 全 ≥0 才画格子、`syncReady` 才露卡）与既有回归仍钉在 `.boot-step` 行上，
折叠可保留判据、又不占主位。

并发与提示（用户「偷鸡」三条）：
- ①启动包带回的尾巴照旧由 `applyBootTails → absorbTail` 直接复用，不重复请求（本次未改）；
- ②`requestVisibleTails` 的批次由纯串行改成同时最多 2 批（`while(inflight<2 …)`），其余仍受
  `TAIL_ROUNDS_MAX=6` / `TAIL_REQUEUE_MAX=4` 约束；
- ③每步等待提示取**本轮实测** RTT 中位数（每类留最近 5 个样本）：清单取 `loadListData` 一次 Promise.all 的耗时，
  尾巴取每个 `session.tails` 批的耗时，补齐取每页 `session.history` 的耗时；没有样本就不显示，不写死数字。

### 2.2 fillTail 有界停手

两处最小改动（`lib/pages.js`）：

1. `fillTail` 的取页闭包先算 `anchor=qk(ev)`，只接受「含有比 anchor 更老记录」的页；
   重复页（全部 ≥ anchor）直接返回 `events:[] / more:false`，`fillScreen` 当页收束，不再跑满 8 页。
2. 补齐结束仍无 `full`/`top` 时记 `tailSettled[id]=stamp`；同一 stamp 的后续 `fillTail` 直接返回，
   并把该行按终态计入 `tStat().e`（门可放行、不再停在这一步）。stamp 前进（真实新消息）时终态失配，照常重试。

## 三、测试读数（先红后绿）

### 3.1 先红（对 pre-fix `lib/pages.js`，`git stash push -- lib/pages.js` 后跑）

```
node --test test/pocket-sync-page-stages.test.js test/pocket-open-full-screen.test.js

✔ session-847a7937 形状：host 反复返回同一页且内容不足一屏时，fillTail 有限次停手并放行  → ✖
   AssertionError: 同一戳只发 1 次 history，实际 8
✖ 主页卡主位是四行真实阶段 ……  AssertionError: 真实阶段行在主位
✖ 分母只数真正需要取的行 ……  ReferenceError: tS is not defined
✖ 多批并发上限 2 ……  ReferenceError: tS is not defined
ℹ tests 9 / pass 5 / fail 4
```

### 3.2 后绿（改后同两文件）

```
ℹ tests 9 / pass 9 / fail 0
```

### 3.3 既有回归（逐档串行）

```
node --test --test-concurrency=1 test/boot-overlay-counts.test.js test/preload-count-unify.test.js …
（107 档：107 pass / 0 fail）
node --test --test-concurrency=1 test/cold-open-prewarm-gate.test.js test/sync-overlay-bounded.test.js …
（144 档：142 pass / 2 fail：仅 WP1 预算与 AC-9 两条，抬线后复跑绿）
```

全量 `npm test`（cmd 下）终稿：`tests 2702 / pass 2697 / fail 3 / skipped 2`；3 条红均为既有：
两条 asar 漂移（`dsh-client-connection-fallback`）+ `boot-preload-bot-hidden` 判据 8 夹具。

## 四、壳字节（`node tools/shell-bytes.mjs`）

```
shell bytes (working tree), budget 341000 B:
  zh: css 49561 + js 282438 = 331999 B, headroom 8001 B
  en: css 49561 + js 282327 = 331888 B, headroom 8112 B
```

开工 HEAD 余量恰好 8000 B（zh 329000），本批先压缩 `tSay`/L 键名 −529 B，仍撞硬底；
按 `test/mobile-assets.test.js` 撞线路径③抬线：max(zh,en)+8192=340191 → 向上取整 341000，
台账追加在该文件常量上方，README 体积纪律行同步。

## 五、PRODUCT 五条对照

1. 秒开：未加等待；四行阶段把「清单 → 尾巴 → 补屏 → 就绪」的真实路径写在卡上，等待有据可读。
2. 每一帧本次当前值：阶段分子/分母只数真正要取的行，不数画出来的行；缺项仍停同步页（`visibleRowsReady` 未动）。
3. 自动行为不动视口：本批不碰滚动/补偿。
4. 要什么拿什么：启动包尾巴继续复用（①）；`tailSettled` 让「取不到的整屏」有界停手，不无限重取。
5. 只新增必要层：四行阶段复用既有 `.boot-step` 之外的三种类名与 CSS 小增量（−529 B 后仍在预算内），
   静态总数折叠复用既有五行动作与数据门，不另造第二套数据源。

## 六、可复现命令

```bash
node tools/shell-bytes.mjs
node --test test/pocket-sync-page-stages.test.js test/pocket-open-full-screen.test.js
node --test --test-concurrency=1 test/boot-overlay-counts.test.js test/preload-count-unify.test.js \
  test/pocket-ready-gate.test.js test/pocket-ready-gate-round2.test.js test/pocket-open-full-screen.test.js \
  test/sync-gate-visible-rows.test.js test/landing-tails.test.js test/boot-ready-visible-rows.test.js \
  test/session-freshness-stamp.test.js
cmd /c "npm test"
```

## 七、未覆盖项

- 真机截图走查：用本机 Edge `--headless=new --window-size=390,844` 渲染 `renderMobilePage(zh)` 存下
  `tmp/sync-ui-20261226.png`（15,650 B，390×844）；但本会话无桌面会话控制，未人工判像素，
  `.syn` 四行与折叠详情仍以 DOM/字节断言为准。截图是一次性产物，不进仓。
- host 侧为何对同一 `beforeSeq` 反复返回同一页未定位到 host 代码（只依据日志与夹具复现）；
  修复按「无进展即停手」做在端上，未改桥/host。
## 八、本轮（撤过渡页 f/v 口径残留）实测记录（2026-12-26）

### 8.1 问题与订正
公网链 individuals-rated-jerry-closure.trycloudflare.com 03:57 读取到过渡页残留：
t+3621ms {"hidden":false,"note":"正在同步最新的消息 0/7","syn":[...]} —— 同屏两套口径（.syn 四行真实阶段 与 bootNote 上的 f/v 拼接）。
来源：lib/pages.js gL 门循环内 note.textContent=L.syncingMessages+' '+String(blk.f)+'/'+String(blk.v)（tStat() 的 f/v，分母随渲染漂移）。

订正：
1. 删掉那条把 f/v 拼进 bootNote 的赋值（lib/pages.js 门循环内），旧 f/v 口径不再出现在过渡页面。
2. 保留 #bootNote 其它用途不动：重试路径写 L.syncingMessages；hostStarting 文档等待门降级文案保留。
3. .syn 四行是过渡页唯一进度来源；bootRelease/tStat 内部判据不变（判据 2 不放宽）。
4. 新增回归断言：过渡页 DOM 中不出现 /同步最新的消息\s+\d+\s*\/\s*\d+/（零命中），且主位四行阶段行存在。

### 8.2 方法（驱动命令）
git stash push -- lib/pages.js          # 退到 fc46423e 口径（先红）
node --test test/pocket-sync-page-stages.test.js   # 期望新断言红
git stash pop                            # 恢复修复（后绿）
node --test test/pocket-sync-page-stages.test.js test/boot-overlay-counts.test.js test/sync-overlay-bounded.test.js test/pocket-open-full-screen.test.js test/mobile-assets.test.js  # 五档目标回归
cmd /c "npm test"                        # 全量
node tools/shell-bytes.mjs --json        # 壳字节

### 8.3 读数
- 先红（git stash 后 lib/pages.js 为 fc46423e 内容）：pocket-sync-page-stages.test.js 4 条中 1 条红，失败点 bootNote 赋值不得再拼 String(blk.f)；其余 3 条绿。
- 后绿（修复后同文件）：4/4 pass。
- 五档目标回归：68/68 pass（含配套改动后的 pocket-open-full-screen 新断言）。
- 全量 npm test：tests 2713 / pass 2708 / fail 3 / skipped 2；3 条红均为既有：
  - test\boot-preload-bot-hidden.test.js 判据 8 夹具（SyntaxError: Identifier 'hit' has already been declared）；
  - test\dsh-client-connection-fallback.test.js 真 asar 版本漂移（0.3.0-rc.5 vs 0.3.0-rc.2）；
  - test\dsh-client-connection-fallback.test.js 真 asar 文件 sha256 漂移（package.json）。
  无新增红。
- 壳字节（node tools/shell-bytes.mjs --json，工作树）：
  - zh: css 49561 + js 282324 = 331885 B，headroom 9115 B（预算 341000）
  - en: css 49561 + js 282213 = 331774 B，headroom 9226 B（预算 341000）
  硬底 8000 未破，未破预算。

### 8.4 结论
过渡页已不再写入 f/v 分口径，.syn 四行是唯一进度来源，回归断言零命中，五档目标回归全绿，全量测试仅留 3 条既有红，壳字节在预算与硬底内。订正完成，可本地 commit。

### 8.5 未覆盖项
- 真机截图走判：本会话无桌面会话控制，.syn 四行与 f/v 清除仍以 DOM/字节断言为准。
- 本次未动 lib/bridge.js、PRODUCT.md、AGENTS.md，按约束不动。
## 九、本轮（撤「详情」折叠层 + 过渡卡拉高）实测记录（2026-12-26）

### 9.1 改动范围（lib/pages.js）

1. **撤详情层**：bootOverlay 卡（旧 L1504）整块删去
   `<details class="bd"><summary>${tx.bootDetail}</summary><div class="boot-steps show">${stageRowsMarkup(botToPocketRows(Boolean(zh)), Boolean(zh))}</div></details>`；
   删后 `.syn` 四行（list/tails/fill/ready）为过渡页唯一进度，卡上不再有任何折叠层。
2. **连带清理**：`transitionCopy.bootDetail` 文案键（旧 L685）删；`.bd{margin-top:12px;font-size:12px;color:var(--mu)}`
   CSS 删；旧 L679「折叠进详情」注释同步改口径。
3. **保留项（查清后未删）**：
   - `.boot-steps`/`.boot-step`/`.boot-step-label` CSS **保留**：消息区转圈步 `syncOverlayHtml()`
     （`#syncOverlay`，旧 L3406）与 `.sy` 之外的等待行共用同一套类名，确认不是详情专属；
   - `stageRowsMarkup`（L478，导出）：主树内唯一调用点就是被删的详情块，调用点删、函数体保留
     （导出契约，_wt 各 worktree 旧版仍在用；本仓测试不 import 它）；
   - `botToPocketRows`/`stageRowsOf`/transitionCopy `.stageRows`：五行表仍被
     test/boot-ladder-row-timing、boot-overlay-counts、preload-count-unify、sync-flow-ready 四个测试消费，保留；
   - `ladderScript`/`ladderRun`：head 注入定义（L1497）与冷启动卡调用（L4225 `ovLadder=ladderRun({rows:wk,...})`）
     均在用，保留。删详情后 `wk = bootOv.querySelectorAll('.boot-step')` 出货页恒为空表。
4. **空行表交棒兜底（新增，2 处）**：ladderRun 内 `finish` 的 dwell 取 `R.length?offMs:0`、
   `settleLast` 的 finish 条件补 `||!R.length`——冷启动卡无阶梯行时，gP 路径的
   `settleLast → finish → onDone → gD` 收卡交棒不空转、不留 500ms dwell（否则 warm/非 warm
   两条收卡路径在 gP 停手，遮罩永挂）。判据 2 的 `visibleRowsReady`/`tStat` 放行门未动。

### 9.2 CSS 改动（任务二：拉高，一眼看清）

改动全部落在 `.syn`/`.sy` 与 `.bd`（旧 L1342 一行内），不动消息区、不动 `.boot-step` 段：

| 项 | 旧 | 新 |
|---|---|---|
| `.syn` 上缘 | margin:18px auto 0 | margin:26px auto 0 |
| `.sy` 字号 | 13px | 15px，line-height:1.5 |
| `.sy` 行内距 | padding:6px 0（相邻 12px） | padding:11px 0 11px 16px（相邻 22px，左 16px 留给色条） |
| `.sy` 行高 | 无 | min-height:46px，display:flex 居中 |
| 进行中行 | `.sy.on` 仅加粗（font-weight:600，保留） | `.sy.on::before` 左侧 3px 品牌色色条（opacity:0→1，transition .2s）；`.sy::before` 常驻占位不位移 |
| `.bd` | margin-top:12px;font-size:12px | 删 |

PRODUCT §3 自测（无 layout shift）：`.switch-overlay` 为 `position:fixed;inset:0` 静态居中布局，
卡加高不进入文档流、主区域零跳动。390×844 静态几何量算：卡内容 ≈310px
（h1 29+8／p 21／.syn 26+4×46＝210／品牌行 ≈58），可用高 796px，无溢出。

### 9.3 读数

- **五档目标回归**（`node --test --test-concurrency=1 test/pocket-sync-page-stages.test.js
  test/boot-overlay-counts.test.js test/sync-overlay-bounded.test.js test/pocket-open-full-screen.test.js
  test/mobile-assets.test.js`）：**tests 69 / pass 69 / fail 0**（含本轮新增的 boot-overlay-counts
  「空行表交棒」回归 1 条）。
- 词法隔离沙箱无 ReferenceError：`sync-overlay-bounded`/`boot-overlay-counts` 全绿；
  `cold-open`（cold-open-prewarm-gate）与阶梯邻档（boot-ladder-row-timing、boot-ladder-behaviour、
  preload-count-unify、script-embedding、boot-entry-speed）单跑 **67/67 全绿**。
- **全量** `cmd /c "npm test"`：**tests 2714 / pass 2709 / fail 3 / skipped 2**；3 条红均为既有，
  与第八节基线同签名、无新增红：
  - test/boot-preload-bot-hidden.test.js 判据 8 夹具（预载尾巴进 tailCache 同 key 与形状）；
  - test/dsh-client-connection-fallback.test.js 真 asar 版本漂移（0.3.0-rc.5 vs 现网 0.3.0-rc.2）；
  - test/dsh-client-connection-fallback.test.js 真 asar 34 文件 sha256 漂移。
- **壳字节**（`node tools/shell-bytes.mjs`，工作树）：

  shell bytes (working tree), budget 341000 B:
    zh: css 49810 + js 282324 = 332134 B, headroom 8866 B
    en: css 49810 + js 282213 = 332023 B, headroom 8977 B

  对照第八节改前（zh 331885 / en 331774）：删详情块属于**文档 markup，不计壳字节**，js 两侧零变化；
  css +249 B 为 `.sy` 放大与 `.sy.on::before` 色条增量（`.bd` 删除省回 −46 B）。硬底 8000 未破、预算未破。
- **截图（一次性产物，不进仓）**：tmp/sync-card-{static,mid,fill}-20261226.png（390×844，
  Edge headless `--virtual-time-budget=5000`，生成器 tmp/gen-sync-card-shots.mjs）。
  mid 态可见：清单行 ✓（静置灰）、尾巴行「已 5 / 共 8 条 · 约 3 秒」带左侧品牌色条加粗（进行中态）。

### 9.4 驱动命令

```bash
node tmp/gen-sync-card-shots.mjs
"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --disable-gpu --hide-scrollbars \
  --window-size=390,844 --user-data-dir=tmp/edge-profile-mid --virtual-time-budget=5000 \
  --screenshot=tmp/sync-card-mid-20261226.png "file:///D:/defws/dsh-pocket-glide/tmp/sync-card-mid-20261226.html"
node --test --test-concurrency=1 test/pocket-sync-page-stages.test.js test/boot-overlay-counts.test.js \
  test/sync-overlay-bounded.test.js test/pocket-open-full-screen.test.js test/mobile-assets.test.js
node --test --test-concurrency=1 test/cold-open-prewarm-gate.test.js test/boot-ladder-row-timing.test.js \
  test/boot-ladder-behaviour.test.js test/preload-count-unify.test.js test/script-embedding.test.js test/boot-entry-speed.test.js
cmd /c "npm test"
node tools/shell-bytes.mjs
```

### 9.5 未覆盖项

- 截图未人工判像素（本会话无桌面会话控制）；「一眼看清」以 CSS 断言（字号 15 / min-height 46 /
  色条 opacity:1 / 加粗）钉在 pocket-sync-page-stages，截图留作人走查用。
- 空行表交棒路径（gP → settleLast → finish → onDone → gD）以「空行表交棒」行为回归钉住
  ladderRun 侧；卡片 gP/gD 全链未跑真浏览器端到端（依赖隧道与宿主）。
- 派单假设「删详情会减壳字节」与事实不符：详情块在文档 markup 层，壳字节只计 css+js 两个资产；
  本轮壳字节净变化 = css +249 B（拉高增量），js 0 B。

## 十、本轮（驳回订正：比例复原 + 可显示范围放大）视觉实测记录（2026-12-26）

- 日期：2026-12-26 W 08:51:42（东八区）
- 改前 commit：`e9f9fd53`（本轮开工 HEAD）；上版参照 `fc46423e`（e9f9fd53 前）
- 用户驳回原话要点：「不是把整个字体和行距放大……第 3 行的字都变成两行了……我让你放大，是把可显示范围放大……参照之前同步的那种形式」
- 订正口径：`.sy` 恢复原 13px / `padding:6px 0`（与消息区 `.boot-step` 同口径，单行不折、撤自加色条与 min-height）；放大落在容器——遮罩内距 24→12px、卡 `max-width` 340→366px、`.syn` 上缘 26px + `display:grid;gap:20px`。

### 10.1 测量方法（真实几何，不碰本地桥配对）

- 后台无头 Edge（`--headless=new --disable-gpu --hide-scrollbars`，隔离 profile `%TEMP%\pocket-cdp-measure-20261226`，端口 9337，不推前台、不弹窗）。
- CDP：`Emulation.setDeviceMetricsOverride` 390×844 / DPR 1 / mobile，`Network.setUserAgentOverride` 微讯 UA（Android 12 / NOH-AN00 / MicroMessenger/8.0.50.2700），`Page.setDocumentContent` 装入 `renderMobilePage({locale:'zh',boot:null})` 导出的出货壳 HTML。
- 壳内业务 `<script>` 剥除（避免连本地桥/要求 cookie），注入静态最长态四行文案测最坏宽度：
  - list：`正在取会话清单 ✓`
  - tails：`正在取各对话最新内容（已 84 / 共 84 条）· 约 30 秒`
  - fill：`正在补齐 84 条对话的整屏内容（第 8 页）· 约 30 秒`
  - ready：`已就绪`
- 每档另测静态态（不注入，第三行 `hidden`）。读数来自 `getComputedStyle`、`getBoundingClientRect`、`element.getClientRects()`（元素块数）与 `Range.selectNodeContents(e).getClientRects()`（文字真实行数 `textRectLines`）。元素自身 `getClientRects().length` 恒为 1，判定是否折行必须看文字 Range 行数与 `.sy` 高度。
- 驱动命令：

```bash
node tmp/cdp-measure-sync-card.mjs current HEAD fc46423e --shot
node tools/shell-bytes.mjs
cmd /c "npm test"
```

原始 JSON 读数：`tmp/cdp-measure-final.json`；改后截图（一次性产物，不进仓）：`tmp/sync-card-final-20261226.png`（390×844，22,919 B）。

### 10.2 原始读数（390×844，微讯 UA，最长态四行）

| 项 | 改前 `e9f9fd53`（HEAD） | 上版 `fc46423e` | 改后（工作树） |
|---|---|---|---|
| 视口 | 390×844 | 390×844 | 390×844 |
| 遮罩 padding | 24px | 24px | 12px |
| 卡 max-width / 实测宽 | 340px / 340px | 340px / 340px | 366px / 366px |
| 卡高 / top–bottom | 384.5px / 229.75–614.25 | 306.5px / 268.75–575.25 | 344.5px / 249.75–594.25 |
| `.syn` 高 / marginTop / gap | 226px / 26px / normal | 126px / 18px / normal | 186px / 26px / 20px |
| 静态态 fill `hidden` / display / 卡高 | true / none / 296.5px | true / none / 275px | true / none / 293px |
| `.sy` font-size / line-height | 15px / 22.5px | 13px / 19.5px | 13px / 19.5px |
| `.sy` padding / min-height / display | 11px 0 11px 16px / 46px / flex | 6px 0 / 0 / block | 6px 0 / 0 / block |
| 四行实测高（list/tails/fill/ready） | 46 / 67 / 67 / 46 | 31.5 / 31.5 / 31.5 / 31.5 | 31.5 / 31.5 / 31.5 / 31.5 |
| 四行 `textRectLines`（文字行数） | 1 / 2 / 2 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 |
| 四行元素 `getClientRects().length` | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 |
| 第 3 行文字宽 / 文字高 | 317.81px / 42.5px（两行） | 292.02px / 17px | 292.02px / 17px |
| 四行 top–bottom（全部在视口内） | 320.75–546.75 | 351.75–477.75 | 340.75–526.75 |

结论（按实测断言）：

1. 改前 `e9f9fd53` 在最长态下第 2、3 行文字 `textRectLines=2`、行高 67px，复现用户「第 3 行变两行」；改后四行 `textRectLines=1`、元素 rect=1、行高 31.5px，四行 top 340.75 至 bottom 526.75 全在 844 视口内。
2. 比例复原：字号 15→13px、行高 22.5→19.5px、padding 11px 0 11px 16px→6px 0、min-height 46→0、撤 `.sy.on::before` 色条，与 `.boot-step` 一致。
3. 可显示范围放大：卡宽 340→366px（横向 +26px）、单行可容纳字数由 (340−16)/15≈21.6 字提升至 366/13≈28.1 字；`.syn` 单行不折口径高 184（`e9f9fd53` 4×46）→186px（4×31.5+3×20），上缘 26px；卡高 344.5px。改前 384.5px 是两行折行撑出来的高度，不是有效显示范围。
4. 静态态 fill `hidden` 时 `display:none`、`.syn` grid 不留空洞。

### 10.3 改动文件与回归读数

- `lib/pages.js:1342`（CSS 单行内）：`.switch-overlay` padding 24→12px、`.switch-overlay .card` max-width 340→366px、`.syn` 加 `display:grid;gap:20px`、`.sy`/`.sy.on` 恢复 13px / `padding:6px 0` / 加粗并撤色条；`ladderRun` 空行表兜底与 `.bd` 撤除未动。
- `test/pocket-sync-page-stages.test.js:57-71`：断言由「15px / min-height 46 / 色条」改为「13px / padding 6px 0 / 不撑高 / 无色条 / 容器 12px+366px+gap 20px」。
- 目标五档（`node --test --test-concurrency=1 test/pocket-sync-page-stages.test.js test/boot-overlay-counts.test.js test/sync-overlay-bounded.test.js test/pocket-open-full-screen.test.js test/mobile-assets.test.js`）：tests 69 / pass 69 / fail 0。
- 全量 `cmd /c "npm test"`：tests 2714 / pass 2709 / fail 3 / skipped 2；3 条红与第九节基线同签名（两条真 asar 漂移 + `boot-preload-bot-hidden` 判据 8 夹具），无新增红。
- 壳字节（`node tools/shell-bytes.mjs`）：zh css 49532 + js 282324 = 331856 B（headroom 9144 B）/ en css 49532 + js 282213 = 331745 B（headroom 9255 B），预算 341000 / 硬底 8000 未破。

### 10.4 未覆盖项

- 截图 `tmp/sync-card-final-20261226.png` 留作人走查，未人工判像素；视觉判据以本节 CDP 原始几何读数与文字 Range 行数断言为准。
- CDP 测量用出货壳 HTML 剥业务脚本 + 最长态文案注入，未走本地桥 cookie / PIN 配对（避免 `retireSessionsOfFingerprint` 顶掉用户当前手机登录）；真机字体渲染可能与 Edge 桌面字库略有差异，故留 74px 单行余量。
- 不改 `visibleRowsReady`/`tStat` 放行门、`PRODUCT.md` 五条与 `AGENTS.md`；未 push / 未 tag / 不热刷宿主。

## 十一、本轮（回滚五阶梯 + 单调口径）视觉实测记录（2026-12-26 10:09）

本节回答用户 09:2x–09:3x 三条原话：①「改之前的那个好看」——把 `#bootOverlay` 主位从 `.syn` 四行换回
`stageRowsMarkup(botToPocketRows(zh), zh)` 五阶梯；②「第三行亮的时候，隔一会儿第二行又亮」；③「数字从大往小」。
改前状态 `9cc087f2`（`.syn` 四行 + `tS` 每帧重算）。本节与代码同一提交落盘，实际 hash 见 `git log -1 --format=%h`。

### 11.1 改动范围

- `lib/pages.js:1496`：主位回 `<div class="boot-steps show">${stageRowsMarkup(botToPocketRows(Boolean(zh)), Boolean(zh))}</div>`；撤 `.syn`/`.sy`/`data-k` 四行 DOM。
- `lib/pages.js:1334`（CSS 单行）：撤 `.syn{…}`/`.sy{…}`/`.sy.on{…}`/`.bd{…}`，`.switch-overlay` padding 12→24px、`.card` max-width 366→340px（回到 `2de5bb3a` 基线值）；`.boot-steps{margin:18px auto 0}`、`.boot-step{font-size:13px;padding:6px 0}`、`.boot-step.is-active::before{13px 转圈}`、`.boot-step:not(.is-active){padding-left:22px}` 一字未动。
- `lib/pages.js:677-678`（`transitionCopy` 的 `ready` 与 `stageLabels` 之间）：撤 `syncList`/`syncTails`/`syncTailsN`/`syncFill`/`syncEta`/`bootDetail`；页面 `L` 表 `sL`/`sT`/`sN`/`sF`/`sE`（原在 1539 附近）同步撤除。
- `lib/pages.js`（原 `tS` 块，HEAD 时在 2862）：整块撤除——`tS`/`tRtt`/`tSay` 只服务 `.syn`；`loadListData` 的 `tRtt`、`renderWorkspaces` 末尾的 `tS.list`、`gD`/`gP`/`ovFail`/露卡处的 `tS` 记账同步撤除。
- 取数修复原样保留（从 `fc46423e` 重放、去掉 `tS` 记账）：`lib/pages.js:2902` 并发上限 2 批的 `pump()`；`lib/pages.js:2931-2932` `fillTail` 的 `tailSettled[id]===st` 早返回、`grew`（`pe.some(e=>eventSeq(e)<a)`) 同戳判据、补不到整屏记终态。
- 单调口径（新增）：`lib/pages.js:526` `mark()` 记 `e._shown=v`；`lib/pages.js:4153` `ovPaint` 见 `v<c._shown` 即跳过（真值变大跟进、变小不回退）；`lib/pages.js:4169-4170` 新增 `oProg`/`oNote`，`4186`/`4189` 两处调用——分子＝`f`（已取到尾巴的行），分母＝`f+m`（本轮真正要取的行，终态 `e` 不算），两个数都只增。
- 测试：`test/pocket-sync-page-stages.test.js` 整档重写（主位五阶梯＋计数格＋无 `.syn`/`.sy`/`.bd`/`bootDetail`＋点灯唯一不回跳＋并发 2 批＋同戳停手）；`test/boot-overlay-counts.test.js` 三条 `.syn` 断言改回五阶梯，新增「计数格只增不减」「bootNote 进度只增不减」「阶梯不跳行」三条行为断言。

### 11.2 测量方法（驱动命令）

```bash
cd /d/defws/dsh-pocket-glide
node tmp/cdp-measure-ladder-20261226.mjs --shot
```

- 无头 Edge（`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`）+ CDP，端口 9339，隔离 profile `%TEMP%\pocket-cdp-ladder-20261226`（与既有 9337 profile 分开，不覆盖旧读数；`--shot` 只截当前工作树）。
- 390×844、`Emulation.setDeviceMetricsOverride({width:390,height:844,deviceScaleFactor:1,mobile:true})`、微讯 UA（`MicroMessenger/8.0.50.2700` / `WeChat/arm64` / `NetType/WIFI` / `zh_CN`），与第十节同一串。
- 出货壳 HTML：`renderMobilePage({ locale: 'zh', boot: null })`（本仓出货函数，不是手写壳）。剥掉业务脚本（它会连本地桥）后注入探针：真 `ladderRun`（取自导出的 `ladderScript()`）+ 真 `oNote` 口径，`lock` 给 `{0:3,1:4,2:4,3:3}`，`stepMs=200`，1500ms 调 `settleLast('已就绪')`；探针每 120ms 采一帧（`is-active` 行号、五格 `.bsc` 文本、`#bootNote` 文本）。
- 进度抖动样本（按用户报告构形）：`{f:8,m:76}`（8/84）→ `{f:3,m:81}`（分子回退）→ `{f:40,m:4}`（分母缩小）→ `{f:60,m:24}`。
- 原始 JSON 读数：`tmp/cdp-measure-ladder-20261226.json`；截图（一次性产物，不进仓）：`tmp/sync-card-ladder-20261226.png`。

### 11.3 改前改后读数（390×844，微讯 UA）

改前列取自第十节「改后（工作树）」同一份 `9cc087f2` 读数；改后列取自本节 JSON。

| 项 | 改前 `9cc087f2`（`.syn` 四行） | 改后（工作树，五阶梯） |
|---|---|---|
| 遮罩 padding | 12px | 24px |
| 卡 max-width / 实测宽 | 366px / 366px | 340px / 340px |
| 卡高 / top–bottom | 344.5px / 249.75–594.25 | 308px / 268–576 |
| 主位元素 | `.syn` 四行（`data-k=list/tails/fill/ready`） | `.boot-steps show` 五个 `.boot-step` |
| 行数 | 4 | 5（BOT 与群 / 工作区 / 会话 / 消息 / 准备页面） |
| 行字号 / 行高 | 13px / 19.5px | 13px / 31.5px（6px 上下内距，未折行） |
| 行 top–bottom | 340.75–526.75（四行） | 351–382.5 / 382.5–414 / 414–445.5 / 445.5–477 / 477–508.5（五行全部在 844 视口内） |
| 计数格 | 无（`.bsc` 零绘制） | 5 格，font-size 12px，宽 74.02 / 57.77 / 45.77 / 45.77 / 36px |
| 计数文本（末帧） | 无 | 3 个 BOT 与群 / 4 个工作区 / 4 个会话 / 3 条消息 / 已就绪 |
| 每行标签行数 | 1 | 1 |
| 同时 `is-active` 行数 | 无阶梯（`.sy.on` 独立高亮） | 帧序列 0..3 递减中始终 ≤1 |
| 进度序列 | `tS` 每帧重算，可回退（用户 8/84→3/84） | 8/84 → 8/84 → 40/84 → 60/84（只增，回退样本未上屏） |

结论（按实测断言）：

1. 五阶梯全部在视口内（五行 bottom 最大 508.5 < 844），卡 268–576，遮罩 24px、卡宽回到 340px。
2. 每行标签单行（`labelLines=1`），行高 31.5px；每格计数可见（`cellVisible=true`、宽 ≥36px、字号 12px）。
3. 同一时刻最多一行 `is-active`；点灯序号 0→1→2→3，只往前不回跳（用户②）。
4. 计数只增不减：3→（保持）→4→4→3，抖动样本（分母缩小到 4 行需求）未把已显示数字拉回。
5. 进度只增不减：喂进去的 3/84（分子回退）与 4/84（分母缩小）都没有出现在 `#bootNote` 上——卡上依次是 8/84、8/84、40/84、60/84（用户③）。

### 11.4 逐帧原始读数（`tmp/cdp-measure-ladder-20261226.json`）

`a` = 当帧 `is-active` 行号（-1 表示已交棒）；计数列为四格 `.bsc` 文本（`—` 表示仍留白）。

| ms | a | 计数（BOT/工作区/会话/消息） | 进度 |
|---|---|---|---|
| 231 | 0 | — / — / — / — | 8/84 |
| 347 | 0 | 3 / — / — / — | 8/84 |
| 468 | 0 | 3 / — / — / — | 40/84 |
| 593 | 1 | 3 / 4 / — / — | 60/84 |
| 714 | 1 | 3 / 4 / — / — | 60/84 |
| 831 | 2 | 3 / 4 / 4 / — | 60/84 |
| 948 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1069 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1193 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1313 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1430 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1547 | 3 | 3 / 4 / 4 / 3 | 60/84 |
| 1667 | -1 | 3 / 4 / 4 / 3（末行 已就绪） | 60/84 |
| 1788 | -1 | 同上（final：`nums` 全满、`active=0`） | 60/84 |
| 1907 | -1 | 同上 | 60/84 |

### 11.5 驱动断言（脚本内 12 条，全部 PASS）

`node tmp/cdp-measure-ladder-20261226.mjs --shot` 输出：

```
PASS 五阶梯全部在视口内
PASS 每行标签单行
PASS 每格计数可见
PASS 末帧四格计数非空
PASS 末帧末行写已就绪
PASS 同一时刻最多一行 is-active
PASS 点灯只往前不回跳
PASS 点灯覆盖前四行（末行由 settleLast 点亮后立刻交棒）
PASS 四格计数只增不减
PASS 进度分子只增不减
PASS 进度分母只增不减
PASS 分子不超分母
```

### 11.6 测试与壳字节

- 目标两档（`node --test test/pocket-sync-page-stages.test.js test/boot-overlay-counts.test.js`）：tests 37 / pass 37 / fail 0。
- 全量 `npm test`：tests 2717 / pass 2712 / fail 3 / skipped 2；3 条红与第九节同签名（两条真 asar 漂移 + `boot-preload-bot-hidden` 判据 8 夹具），无新增红。
- 壳字节（`node tools/shell-bytes.mjs`）：zh css 49361 + js 280184 = 329545 B（headroom 11455 B）/ en css 49361 + js 280106 = 329467 B（headroom 11533 B）；预算 341000 / 硬底 8000 未破（比 `9cc087f2` 的 331885 / 331774 B 净减 2340 / 2307 B）。
- 动盘文件：`lib/pages.js`、`test/pocket-sync-page-stages.test.js`、`test/boot-overlay-counts.test.js`、本文件；`PRODUCT.md`、`AGENTS.md`、`visibleRowsReady`/`tStat` 放行门未动。

### 11.7 未覆盖项

- 截图 `tmp/sync-card-ladder-20261226.png` 留作人走查，未人工判像素；视觉判据以 11.4 的逐帧原始读数与 11.5 的断言为准。
- CDP 用出货壳 HTML 剥业务脚本 + 注入真 `ladderRun`/真 `oNote` 口径的探针，未走本地桥（避免顶掉用户当前手机登录）；真隧道网络下的实际节奏（每批 3–6 秒往返）未在本节复现，节内用 200ms 拍子与预设抖动样本代替。
- `fillTail` 同戳停手只有源码级断言（`pe.some(e=>eventSeq(e)<a)` 与 `tailSettled` 早返回在场），其行为读数沿用 `fc46423e` 那次真机日志（第一节）。
- `oNote` 的分母在真机上可能随「可见行集合变大」而抬高（`f+m` 只增口径已允许），本轮只在探针里喂了缩小与回退两种样本；真机多轮 `requestVisibleTails` 重入下的分母变化未单独录屏。
- 未 push / 未 tag / 不热刷宿主。

## 十二、四行真实阶段＋真实进度（用户 11:2x 最终澄清）视觉实测（2026-12-26 12:22）

用户 11:2x 原话：「UI 可以用原来的，但里面的步骤和内容要用最新的、真实的流态逻辑」。本节按最终口径实测：
视觉壳仍是 `.boot-step` 旧阶梯（13px、`padding:6px 0`、活跃行 13px 转圈、完成行删除线、未活跃行 `padding-left:22px`），
行内容换成真实网络四阶段：① 正在取会话清单 ② 正在取各对话最新内容 ③ 正在补齐整屏内容（只在补齐阶段出现）④ 已就绪；
行内数字换成真实进度「已处理 / 需处理」，分子 `f+e`、分母 `v`，只增不减；`visibleRowsReady` 的 `m===0` 语义不动，
放行前要求 `bootFull()`（`listDone && tailsDone && tailsN>=tailsD`）为真，收卡帧 tails 行必须满格。

### 12.1 改动范围

- `lib/pages.js:478-500`：`stageRowsMarkup` 给 `#bootOverlay` 的 `.bsc` 挂 `data-k` 与 `data-prog`，补齐行初始 `hidden`；阶梯 `mark` 对 `data-prog` 格只锁终态、不覆盖 `tSay` 已写的进度串。
- `lib/pages.js:529-536`：`ladderRun` 新增 `allow/skip` 两个门，补齐行只在该阶段出现；`skip` 先于 `allow` 检查。
- `lib/pages.js:683-847`：`transitionCopy` 重建 `syncList/syncTails/syncFill`，新增 `bootPocketRows(zh)`（`lib/pages.js:828`）四行真实阶段行表；旧五阶梯仍留给其它过渡卡。
- `lib/pages.js:1525`：冷启动卡主位改为 `stageRowsMarkup(bootPocketRows(Boolean(zh)), Boolean(zh))`，`.syn/.sy/.bd/bootDetail` 不回归。
- `lib/pages.js:2891-2920`：新增顶层 `tS/tSay`，把真实读数写进四格：清单 `n/n`、最新内容 `f+e/v`、补齐 `已补/待补条数`；三个数只增不减。
- `lib/pages.js:2947-2990`：`requestVisibleTails`/`fillTail` 只在 `tS.on` 时记页码与批次数；`renderWorkspaces` 末尾 `tS.list=1;tSay(tStat())`。
- `lib/pages.js:4203-4212, 4218-4244`：撤 `ovState/ovData/ovPaint` 的阶梯定稿；新增 `bootLock/bootAllow/bootSkip/bootFull`，`gP` 只在 `bootFull()` 为真时 settle/hide；`gD/gF/ovFail/retry` 复位 `tS.on`，重试后恢复。
- `lib/pages.js:4212, 4268`：`bootNote` 只写 `L.enterPocket` 中性文案，不再写 `oProg`/第二个分母。
- `test/pocket-sync-page-stages.test.js`、`test/boot-overlay-counts.test.js` 改钉：四行文案、分子=f+e、分母=v、只增不减、`m===0 ⇔ f+e===v`、放行前 `bootFull` 为真、无 `.syn/.sy/.bd/bootDetail`。
- 连带修正旧口径测试：`sync-flow-ready`、`preload-count-unify`、`preload-count-this-sync`、`card4-single-source`、`cold-open-prewarm-gate`、`pocket-ready-gate-round2`、`boot-entry-speed`；未放宽 `visibleRowsReady`/`tStat` 数据门。

### 12.2 测量方法

- 驱动脚本：`node tmp/cdp-measure-stages-20261226.mjs --shot`。
- 后台无头 Edge（`msedge.exe`，端口 9441，隔离 profile `pocket-cdp-stages-20261226`，不推前台、不弹窗、不 PIN 配对）。
- 390×844、微讯 UA：`MicroMessenger/8.0.50.2700 ... WeChat/arm64 ... NetType/WIFI ... zh_CN`。
- `renderMobilePage({ locale: 'zh', boot: null })` 出货壳，剥业务脚本后注入**真** `tS`/真 `tSay`/真 `bootLock/bootAllow/bootSkip/bootFull`/真 `ladderRun`（不是手写阶梯）。
- 喂抖动样本：`8/76 → 3/81 → 40/4 → 60/24 → 84/0`（分母 84 首帧定死、只增不减），再在 500/700/900 ms 注入一段补齐阶段：`已补 0 条/待补 1 条 → 已补 1 条/待补 1 条 → done`。
- 逐帧采样 120 ms；原始 JSON 落 `tmp/cdp-measure-stages-20261226.json`；截图 `tmp/sync-card-stages-20261226.png`（一次性，不进仓）。
- 没有走本地桥与真隧道，避免顶掉当前手机登录；真机节奏用 200 ms 阶梯拍子＋预设抖动样本代替。

### 12.3 逐帧读数（`tmp/cdp-measure-stages-20261226.json`）

| ms | is-active | 清单 | 最新内容 | 补齐 | 就绪 | fillHidden | bootFull |
|---:|---:|---:|---:|---:|---:|:---:|:---:|
| 235 | 0 | 84/84 | 8/84 | — | 已就绪 | true | false |
| 365 | 0 | 84/84 | 8/84 | — | 已就绪 | true | false |
| 484 | 0 | 84/84 | 40/84 | — | 已就绪 | true | false |
| 596 | 1 | 84/84 | 60/84 | — | 已就绪 | true | false |
| 716 | 1 | 84/84 | 84/84 | 已补 0 条 / 待补 1 条 | 已就绪 | false | true |
| 829 | 1 | 84/84 | 84/84 | 已补 0 条 / 待补 1 条 | 已就绪 | false | true |
| 949 | 2 | 84/84 | 84/84 | 已补 0 条 / 待补 1 条 | 已就绪 | false | true |
| 1074 | 2 | 84/84 | 84/84 | 已补 1 条 / 待补 1 条 | 已就绪 | false | true |
| 1197 | -1 | 84/84 | 84/84 | 已补 1 条 / 待补 1 条 | 已就绪 | false | true |
| 1197–3121 | -1 | 84/84 | 84/84 | 已补 1 条 / 待补 1 条 | 已就绪 | false | true |

放行帧（`window.__releaseFrame`，1197 ms）：`rows=["84/84","84/84","已补 1 条 / 待补 1 条","已就绪"]`、`full=true`、`tails="84/84"`、`note="正在进入 Pocket"`。
最新内容行完整单调序列：`8/84 → 8/84 → 40/84 → 60/84 → 84/84`，用户给的 3/81 与 40/4 两种抖动都没有上屏；全程没有 `0/84`、`0/7`、`0/0` 在 `full=true` 时出现。

### 12.4 几何与字号（390×844）

| 行 | 文案 | 计数格 | 字号 / 内距 | 高 / top–bottom | 标签行数 |
|---:|---|---|---|---|:---:|
| 0 | 正在取会话清单 | 84/84 | 13px / 6px 0 6px 22px | 31.5 / 366.75–398.25 | 1 |
| 1 | 正在取各对话最新内容 | 84/84 | 13px / 6px 0 6px 22px | 31.5 / 398.25–429.75 | 1 |
| 2 | 正在补齐整屏内容 | 已补 1 条 / 待补 1 条 | 13px / 6px 0 6px 22px | 31.5 / 429.75–461.25 | 1 |
| 3 | 已就绪 | 已就绪 | 13px / 6px 0 6px 22px | 31.5 / 461.25–492.75 | 1 |

卡 340×276.5（283.75–560.25），四行全部在 844 视口内；补齐行在 0–600 ms 区间 `hidden=true`，500 ms 注入补齐后才出现，与「仅在该阶段进行中出现」一致。

### 12.5 驱动断言（脚本内 18 条，全部 PASS）

PASS 四行真实阶段 / PASS 四行文案是真实阶段 / PASS 可见行高字号仍是旧壳 13px/31.5px / PASS 可见行都在视口内且标签单行 / PASS 补齐行先隐藏、阶段内出现 / PASS bootNote 只留中性一句 / PASS 进度分子只增不减 / PASS 进度分母只增不减 / PASS 末帧进度满格 84/84 / PASS 放行帧 tails 行已满 / PASS 放行帧 full 为真 / PASS 补齐行分子不超分母 / PASS 补齐行只增不减 / PASS 末帧补齐行已补满 / PASS 同一时刻最多一行 is-active / PASS 点灯只往前不回跳 / PASS 前三行逐一点亮，末行写已就绪 / PASS 全程无 0/X 卡住放行。

### 12.6 测试与壳字节

- 目标档（`test/boot-overlay-counts.test.js` + `test/pocket-sync-page-stages.test.js` + `test/sync-flow-ready.test.js`）：tests 22 / pass 22 / fail 0。
- 全量 `cmd /c "npm test"`：tests 2700 / pass 2695 / fail 3 / skipped 2；3 条红为既有基线（两条真 asar 漂移 + `boot-preload-bot-hidden` 判据 8 夹具），无新增红。
- 壳字节（`node tools/shell-bytes.mjs`）：zh css 49361 + js 281692 = **331053 B**（headroom 9947 B）/ en css 49361 + js 281610 = **330971 B**（headroom 10029 B）；预算 341000 / 硬底 8000 未破。

### 12.7 未覆盖项

- CDP 注入的是真 `tSay`/真 `ladderRun`/真 `bootLock`/真 `bootFull`，但没有走本地桥与真 `fetch`；`fill` 的「已补/待补条数」用预设 `已补 0 条/待补 1 条 → 已补 1 条/待补 1 条` 代替，真实满屏 `session.history` 节奏未在本节复现。
- 放行帧的 `full` 口径只要求清单与最新内容两行满（`bootFull`），补齐行收束前如果仍在飞也会放行；这是有意保留的——`visibleRowsReady` 从未把 `fillTail` 算进数据门，本卡不放宽也不收紧这条门。
- 截图 `tmp/sync-card-stages-20261226.png` 留作人走查，未人工判像素；视觉判据以 12.3/12.4 原始读数与 12.5 断言为准。
- `PRODUCT.md`、`AGENTS.md`、`visibleRowsReady`/`tStat` 判定语义未动；未 push / 未 tag / 不热刷宿主。

## 十三、补齐行量纲与 4 条跨版本门回归（2026-12-26 12:4x）

### 13.1 补齐行改为同量纲

- `lib/pages.js` 的 `tS` 由 `fillP/fillD`（页数/在飞会话数）改为 `fillTotal/fillDoneN`：每起一条 `fillTail` 任务 `fillTotal+=1`，每收一条 `fillDoneN+=1`。
- `tSay` 写 `已补 X 条 / 待补 Y 条`，X=`fillDoneN`、Y=`fillTotal`；两者都只增，且由计数方式保证 X≤Y。
- `bootLock(2)` 定稿值改为 `fillDoneN`；补齐行仍在补齐阶段才出现，收束后写 `已补 1 条 / 待补 1 条` 而不是 `3/1`。
- 断言：两份目标测试都解析「已补 N 条 / 待补 M 条」并断言 N≤M；CDP 18 条断言新增「补齐行分子不超分母 / 只增不减 / 末帧已补满」。

### 13.2 4 条跨版本门（`test/boot-overlay-counts.test.js`）

| 判据 | 实测 |
|---|---|
| M7 无人为等待上限 | 假时钟 tick 15000 ms，`overlay.hidden=false`，`ovLadder.halt` 调用 0 次；出货页无 `BOOT_OVERLAY_MAX_MS`、无 `ovWatchdog`。 |
| M6 遮罩不吃点击 | `SHIPPED` 含 `#bootOverlay{pointer-events:none}` 与 `.switch-overlay[hidden]{display:none}`。 |
| 两个 PIN 页不画阶梯、不预载数据 | reconnect/pairing 均无 `boot-step`、无计数格、无「准备中」；脚本无 `STAGE_ROWS`、`markBooted();` 各 1 次、都有 `location.replace('/')`；无四腿预载、无 boot 载荷写盘。 |
| 阶梯不跳行 | 8 拍 × 200 ms，`is-active` 始终 ≤1；点灯集合 `[0,1]`，末拍仍停在第 1 行；第 0 行 `_final=true`，第 1–3 行 `_final=false`；`halt()` 后定时器 0 个。 |

### 13.3 本轮测试与壳字节

- 目标三档 `node --test test/boot-overlay-counts.test.js test/pocket-sync-page-stages.test.js test/sync-flow-ready.test.js`：tests 22 / pass 22 / fail 0。
- 全量 `cmd /c "npm test"`：tests 2700 / pass 2695 / fail 3 / skipped 2；3 条红仍是既有基线（两条真 asar 漂移 + `boot-preload-bot-hidden` 判据 8 夹具）。
- 壳字节：zh css 49361 + js 281692 = **331053 B**（headroom 9947 B）/ en css 49361 + js 281610 = **330971 B**（headroom 10029 B）；预算 341000 / 硬底 8000 未破。
- CDP 重跑：`tmp/cdp-measure-stages-20261226.mjs --shot` 18 条断言全 PASS；放行帧 1197 ms，补齐行 `已补 1 条 / 待补 1 条`；截图 `tmp/sync-card-stages-20261226.png` 覆盖旧图。

### 13.4 未覆盖

- 补齐行计数按 `fillTail` 任务计，不按唯一会话去重；同一会话多次重试会各计一条，分子仍不会大于分母，但「条」是任务数不是会话数。
- CDP 仍用预设补齐阶段，不走真桥；真实 `session.history` 分页时长未录。

## 十四、冷启动卡放行改回 visibleRowsReady + 四行固定同格式（2026-12-26 14:0x）

用户手机实测（13:35 原话）：「第一，打不开，还是卡在这面。第二，整个设计的逻辑不统一。一进去先是三行，后来又跳到四行，第一、二、三行，然后第四行写的『已就绪』。第一行、第二行的数字都满了，第三行变成 7-10。……有些是纯数字，有些就是『已就绪』，反正非常混乱。」

### 14.1 根因与改法（`lib/pages.js`）

- 放行被绑到显示记账：`gP` 旧 `if(!bootFull()){void gL();return}`（`bootFull=listDone&&tailsDone&&tailsN>=tailsD`）与 `ovLadder.settleLast(OVR)`；`settleLast` 只在 `i>=L` 才 finish，而补齐行 `bootLock(2)` 旧为 `tS.fillDone?tS.fillDoneN:null`，`tS.fillDone` 要 `tS.fill.size===0`（所有 fillTail 任务返回）才置真。任一 fill 不返回 → 阶梯停在第 3 行（index 2）→ `settleLast` 不 finish → `gD` 不调 → 永不收卡。
- 门循环也等 fill：旧 `gL` 在 `await requestVisibleTails` 后 `await tIdle()`，`tIdle` 等 `tJobs` 全部结算；有 fill 任务挂起时连下一轮 `tStat` 都到不了。
- 改法：
  - `lib/pages.js:4205-4207`：`bootLock(2)` 恒返回数字 `tS.fillDoneN`（未开始/无数字给 0，永不 null）；`bootAllow` 在 fill 未开始/在飞/已收都放行补齐行，`bootSkip=()=>false`；`bootFull` 整条删除。
  - `lib/pages.js:4229` `gP`：只认 `gR()`（`!tHold&&visibleRowsReady()`）与 `ovPendBlk()`；先 `tS.ready=1;tS.fillDone=true;tS.fillActive=false;tS.fillDoneN=tS.fillTotal` 并 `tSay(tStat())` 把四行写成满格，再 `ovLadder.halt()`，直接 `gD(ovTG||'settle')`；不再等 `settleLast`/阶梯走完。`gD` 保留原 `tS.on=0` 清理与隐藏。
  - `lib/pages.js:4230-4250` `gL`：去掉无条件 `await tIdle()`；每轮请求后先 `tStat/tSay`，`if(gR()){gP();return}`；只有本轮没有新尾巴请求（`tSeq===s0`）且 `tJobs` 仍有在飞任务、`gR` 未成立时，才以 `Promise.race([tIdle(), 120ms])` 短拍轮询；`gR` 一成立立刻 `gP`。旧 `bootFull` 两处判断全改 `gR()`。
  - `lib/pages.js:4271-4273`：`onDone:()=>{oP();gP()}`；暖开 `gR()?gP():void gL()` 同走 gP（不再绕过放行帧直接 `gD('inhand')`；`ovTG` 仍保留 `inhand` 诊断 triggers）。
  - 未动：`visibleRowsReady()` / `tStat()` 判定、`fillTail` 同戳停手与 `requestVisibleTails` 并发 2 批、`tailHold/tailDrain/primeNextPage/ensureLandingRows`、`.boot-step` 样式壳（13px / padding 6px 0 / 转圈 / 删除线）全部未改。

四行固定 + 同格式（`lib/pages.js:687-691, 830-836, 2892-2908`）：

| 行 | 改前（181c8dde） | 改后 |
|---|---|---|
| 1 | `正在取会话清单`；未取到留白；`84/84` | `读取会话清单`；`—/—` → `84/84` |
| 2 | `正在取各对话最新内容`；未取到留白；`8/84…84/84` | `读取对话最新内容`；`—/—` → `10/84…84/84` |
| 3 | `正在补齐整屏内容`；`hidden` 到补齐阶段才出现（先三行后跳四行）；`已补 7 条 / 待补 10 条` | `准备对话内容`；首帧起固定第四行在（不再 hidden）；`—/—` → `7/10…10/10` |
| 4 | `已就绪`；格内 `已就绪`（状态词，混搭） | `进入主页`；格内 `0/1` → `1/1`（同 n/m 格式） |

- 占位统一 `—/—`；四行同一「阶段名 + 已处理/需处理」n/m；英文：`Reading the session list / Reading latest messages / Preparing chat content / Entering home`。
- 卡面与过渡文案无「整屏」「整个」「正在补齐」「已补」「待补」「已就绪」；`bootNote` 仍只留中性 `正在进入 Pocket`。
- 放行帧收满：`tSay` 在 `m===0` 时把 `tailsN` 抬到 `tailsD`（分母历史更大也不留半格）；`gP` 把 `fillDoneN` 置为 `fillTotal`、`ready=1`，`tSay` 写 `10/10`、`1/1`；`tS.on=0` 之后 late fill 的 `tSay` 直接返回，不回写。

### 14.2 夹具复现（真机形状：fill 任务长期不返回）

夹具在 `test/sync-flow-ready.test.js`：`hungFill {total:10, done:7, pending:3}` → 在真 `tS.fill` 里放 3 条永不返回的在飞条目（`tS.fillTotal=10`、`tS.fillDoneN=7`、`tS.fillStarted/fillActive=true`），`tJobs` 挂一个永不 resolve 的 promise；可见行由真 `tStat/visibleRowsReady` 计算。两条：

1. 真机形状（84 行全预载）：`visibleRowsReady()===true` 时，旧 `gP→settleLast` 被 `bootLock(2)=null` 卡在补齐行；新 `gP` 即时 halt+gD，放行帧 `['84/84','84/84','10/10','1/1']`、`active=0`，之后 `lateFill()` 不改卡面。
2. 门循环路径（10 预载）：旧 `gL` 在 `await tIdle()` 被挂起任务拖死；新 `gL` 补完 74 行（6+2 批）见 `gR` 即收卡，放行帧同样满格；`tS.fill.size` 仍为 3。

修前红（`git stash push -- lib/pages.js` 后同夹具）：

```
node --test --test-concurrency=1 --test-name-pattern='夹具' test/sync-flow-ready.test.js
✖ 夹具（真机形状）… AssertionError: fill 三条永不返回，gR 成立仍立即收卡  false !== true
✖ 夹具（门循环路径）… AssertionError: tJobs 挂着永不返回的 fill、tIdle 不返，gR 成立仍收卡  false !== true
tests 2 / pass 0 / fail 2
```

修后绿（`git stash pop` 后）：同命令 `tests 2 / pass 2 / fail 0`；目标三档 `tests 25 / pass 25 / fail 0`。

### 14.3 CDP 逐帧读数（后台无头 Edge，390×844，微讯 UA，出货壳，不配对）

驱动：`tools/cdp-boot-release.mjs`（Node 起 `msedge.exe --headless=new --remote-debugging-port=9451/9452`，隔离 profile `%TEMP%/pocket-cdp-boot-*`，`Emulation.setDeviceMetricsOverride 390×844 DPR1 mobile` + 微讯 Android 12 UA；不连本地桥、不走 PIN 配对）。

```bash
node tools/cdp-boot-release.mjs --shot                                      # 工作树（修后）
node tools/cdp-boot-release.mjs --rev 181c8dde --expect-hang --shot         # 修前对照
```

- 夹具：84 可见行（10 预载），3 条 fill 永不返回（`tS.fill` 3 条在飞、7/10 已补）；探针从出货页面脚本原样切出真 `tS/tSay/tStat/visibleRowsReady`、真冷启动卡段 `gP/gL/gD/ladderRun` 与真四行 `.boot-step` DOM，只替换 RPC/网络（`requestVisibleTails` 于 160/700/120 ms 分三轮交付 30+30+14 行）。
- 逐帧采样 40 ms（`setInterval`），另以 `MutationObserver` 在 `#bootOverlay[hidden]` 落下的同一刻取放行帧；全程 86 帧。
- 修后（工作树）逐状态帧（相同状态帧略；原始 86 帧在 `tmp/cdp-boot-release-worktree.json`）：

| ms | active | 清单 | 最新内容 | 对话内容 | 进入主页 | hidden |
|---:|---|---|---|---|---|---|
| 0 | [0] | —/— | —/— | —/— | 0/1 | false |
| 53 | [0] | 84/84 | 10/84 | 7/10 | 0/1 | false |
| 203 | [0] | 84/84 | 40/84 | 7/10 | 0/1 | false |
| 454 | [1] | 84/84 | 40/84 | 7/10 | 0/1 | false |
| 932 | [1] | 84/84 | 70/84 | 7/10 | 0/1 | false |
| 1053 | [] | 84/84 | 84/84 | 10/10 | 1/1 | true |

放行帧（MutationObserver，t=1041 ms）：`active=[]`、`rows=['84/84','84/84','10/10','1/1']`、`hidden=true`；`__state()`：`fillSize=3, fillDone=true, fillDoneN=10, fillTotal=10, ready=1, readyGate=true`；`bootRelease` 诊断 `trigger=ladder, visible=84, fresh=84, terminal=0, missing=0, ms=1039`。14 条断言全 PASS：首帧四行都在且无 hidden、首帧占位 `—/— ×3 + 0/1`、逐帧四行都在、同刻 ≤1 行 active、点灯 0→1 不回跳、四行进度各自只增（10/84→40/84→70/84→84/84；7/10→10/10；0/1→1/1）、行内读数覆盖、3.7s 内 hidden 且记到放行帧、放行帧四行满格且无 active、放行时 3 条 fill 仍在飞、`readyGate=true && ready=1`、`bootRelease trigger=ladder`、放行后帧保持满格。
- 修前对照（`--rev 181c8dde`，同一夹具/探针；原始 86 帧在 `tmp/cdp-boot-release-181c8dde.json`）：

| ms | active | 清单 | 最新内容 | 对话内容 | 进入主页 | hidden |
|---:|---|---|---|---|---|---|
| 0 | [0] | （空） | （空） | （hidden） | 已就绪 | false |
| 47 | [0] | 84/84 | 10/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |
| 213 | [0] | 84/84 | 40/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |
| 490 | [1] | 84/84 | 40/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |
| 931 | [1] | 84/84 | 70/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |
| 1047 | [1] | 84/84 | 84/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |
| 1283–3411 | [2] | 84/84 | 84/84 | 已补 7 条 / 待补 10 条 | 已就绪 | false |

修前状态：`hidden=false, readyGate=true, tailsDone=true, fillSize=3, fillDone=false, fillDoneN=7, fillTotal=10, ready=1`，`release=null`，`beacons=[]`——与用户原话逐项对上：首帧补齐行 hidden（先三行后跳四行）、第三行旧「已补/待补」7/10、末行「已就绪」、就绪门已真却停在补齐行永不收卡。修前 `--expect-hang` 4 条观察断言全 PASS。
- 截图（一次性产物，不进仓）：`tmp/cdp-boot-release-worktree-mid.png`、`tmp/cdp-boot-release-181c8dde-mid.png`。

### 14.4 测试与壳字节

- 目标三档（PowerShell 7.6.11，串行）：`node --test --test-concurrency=1 test/pocket-sync-page-stages.test.js test/boot-overlay-counts.test.js test/sync-flow-ready.test.js` → **tests 25 / pass 25 / fail 0**。
- 耦合档同批：`test/preload-count-unify.test.js`（夹具补 `prog`、`setRowsReady`/`ovReady` 收卡口径）、`test/boot-entry-speed.test.js`（暖开改 `gR()?gP()`）、`test/card4-single-source.test.js`、`test/tails-landing-row-clock.test.js`、`test/pocket-ready-gate.test.js` 全绿（合计 71 pass / 0 fail）。
- 全量 `npm test`（PowerShell 7.6.11，日志 `tmp/npm-test-boot-release-20261226.log`）：**tests 2703 / pass 2698 / fail 3 / skipped 2**；3 条红与既有基线同签名，无新增红：
  - `test/boot-preload-bot-hidden.test.js:162` 判据 8 夹具；
  - `test/dsh-client-connection-fallback.test.js:293` 真 asar 版本漂移（0.3.0-rc.5 vs 0.3.0-rc.2）；
  - `test/dsh-client-connection-fallback.test.js:307` 真 asar 34 文件 sha256 漂移（package.json）。
- 壳字节（`node tools/shell-bytes.mjs`，工作树）：zh css 49361 + js 281753 = **331114 B**（headroom 9886 B）/ en css 49361 + js 281675 = **331036 B**（headroom 9964 B）；预算 341000 / 硬底 8000 未破（开工 HEAD 331053 / 330971；净增 +61 / +65 B）。

### 14.5 改动文件

- `lib/pages.js`：`687-691`（四行阶段名 + homeDone）、`830-836`（bootPocketRows 固定四行/占位/全 prog）、`2892-2908`（tSay 统一 n/m + 占位 + m0 收满 + 放行收满）、`4201, 4205-4207, 4229-4250, 4271-4273`（OVR/锁/放行 gP/gL/onDone/暖开）。
- `test/pocket-sync-page-stages.test.js`、`test/boot-overlay-counts.test.js`、`test/sync-flow-ready.test.js`：钉「放行只认 visibleRowsReady、不认 tS 记账」「fill 慢/不返回不卡死」「四行固定首帧都在」「n/m 同格式与占位」「文案去术语」「放行帧满格」。
- 耦合口径随动：`test/preload-count-unify.test.js`、`test/boot-entry-speed.test.js`（只改旧文案/暖开 gP 断言与夹具，不放宽判据）。
- 新增驱动：`tools/cdp-boot-release.mjs`（CDP 逐帧复现/验收）。
- 本节与代码同一提交落盘，实际 commit hash / 改动行以 `git log -1` 为准；未 push / 未 tag / 不热刷宿主。

### 14.6 未覆盖项

- CDP 探针用出货壳 HTML + 出货脚本原样切出的真卡段/真 tS/tSay/tStat/visibleRowsReady/真阶梯 DOM，但 RPC 与网络是替身；3 条 fill 挂起用 `tS.fill` 在飞 + 7/10 计数模拟，未接真实 `session.history` 永不返回的桥端请求（真实桥与 PIN 配对按约束不走，避免顶掉当前手机登录）。挂起 fill 在 `tJobs` 中拖住 `tIdle` 的第二条路径由 `test/sync-flow-ready.test.js` 的夹具（永不 resolve promise 加进 `tJobs`）覆盖。
- 逐帧 CDP 采到 86 帧 / 40 ms，放行帧由 MutationObserver 在 hidden 落下同步取；没有逐像素人眼走查截图（仅留作走查产物）。
- 真机字体渲染与真隧道 RTT 未复测；进度节奏以 160/700/120 ms 三轮交付 + 200 ms 阶梯拍子近似。
- 未改 `PRODUCT.md`、`AGENTS.md`、`.agents/docs/handoff-pocket-overnight-20261226.md`（后者保持 untracked 未动）。

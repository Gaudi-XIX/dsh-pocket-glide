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



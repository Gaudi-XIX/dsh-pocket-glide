# 打开即有内容时 BOT 会话的跨 part 探测与闸门收口（2026-12-08）

> 变更卡：`2026-12-08-fix-pocket-earlier-gate-on-open`（apply 阶段落盘）
> 施工树：`F:/defws/dsh-pocket-glide`，开工 HEAD `7d1b9b8`，red-first 基线 `f8e1669`
> 落盘时间：2026-12-08（东八）

## 一、现象

用户实测：打开一个**已经有消息**的 BOT 会话，底部按钮直接显示「已经是最早的消息了」并处于 disabled；
实际情况是该会话有多个 part，上一 part 还有历史消息。于是：

- 用户看不到「加载更多消息」，点不动，跨 part 的历史等于不可达；
- 只有**空会话**或**一屏装不下**的会话才会走到探测，症状恰好出在最常见的「打开就有一屏内容」路径上。

用户追加的硬边界原话（m00054）：「这个明显是 BOT 独有的啊。Product 规则里面已经很明确了，BOT 独有的一定要是 BOT 独有的东西啊。」
即：跨 part 的「更早消息」只允许在 BOT 会话路径上触发，普通工作区会话不得因本卡新增任何 `bot.earlier`。

## 二、成因（九环链，均实读 `lib/pages.js` @ HEAD `7d1b9b8`）

| # | 环 | 位置（开工 HEAD 行号） | 事实 |
|---|---|---|---|
| 1 | 打开会话无条件起 earlier 段 | `lib/pages.js:3387` `startEarlierParts()` | 任何会话（含普通工作区会话）都会调 |
| 2 | `startEarlierParts` 只复位不探测 | `lib/pages.js:2546` | 体内只有 `void ensureTranscriptFilled()`，不碰 `earlierCursor` |
| 3 | 第一道早退：屏已满 | `lib/pages.js:2582` `if(historyFillsScreen())return` | 「打开即有一屏内容」→ 直接返回 |
| 4 | 第三道早退：有内容且未初始化 | 同函数 `if(!olderHasMore&&transcriptHasContent()&&!(earlierCursor&&!earlierDone)&&!earlierPages.length)return` | 有内容 + cursor 未建 → 返回 |
| 5 | 唯一探测点在第二段 while | `lib/pages.js:2586` 附近 | 且其前有 `if(box&&box.scrollHeight>box.clientHeight+4)break`（填满屏就 break） |
| 6 | 结果：`earlierCursor` 恒 `null` | `lib/pages.js:1865` 声明 | 探测永不执行 |
| 7 | 按钮判定失真 | `lib/pages.js:2522` `const earlierMore=!!earlierCursor&&!earlierDone` | `earlierMore=false` |
| 8 | `canAsk`/文案/disabled 随之失真 | 同函数 `canAsk=olderHasMore||(!transcriptHasContent()&&!olderExhausted)||earlierMore||streamTrimmed` | 有内容 + older 到底 ⇒ `canAsk=false`、`disabled`、label=`L.olderStart` |
| 9 | 点击被 disabled 拦下 | 点击分发 `if(older&&!older.disabled)` | `requestMore` / `fetchEarlierPage` 到不了 |

root cause 一句话：**探测挂在「填满屏」几何条件上**，而用户报告的场景恰好是「屏已填满」，
于是唯一的探测点永不求值。

## 三、宿主与桥的形状（工程事实三条，均已实读）

1. 单页消息上限：`F:/AgentData/dsh/data/profiles/desktop/node_modules/ds-bot/src/host/parts.js:5478`
   `const EARLIER_PAGE = 60`；两处调用点 `:5731`、`:5763` 都以 `maxMessages: EARLIER_PAGE` 取页。
   不支持「只取 cursor、不取消息」的窄探法 ⇒ 一次探测必然带回一页（≤60 条）消息。
2. 非 BOT 会话的行为：`ds-bot/src/host/parts.js:5794` `async function earlierPage(sessionId, cursor, deliverables = false)`；
   对非 BOT 会话不抛错，返回空页形状（`:5803` / `:5816` 的 `{ items: [], cursor: null, ... }`）。
   即：普通会话误入 `bot.earlier` 不会收到宿主错误，而是**空页 + 无 provenance**，页侧因 provenance 缺失
   `console.warn` 拒收（`lib/pages.js:2540` 三条守卫）——**不会弹聊天错误条**。
3. 桥侧无归属校验：`lib/bridge.js:10100` `if (method === 'bot.earlier')` 段只校验 `sessionId` 是非空字符串与
   `cursor` 形状（`:2386` 的 `earlierCursor` 校验），**不判会话是否属于 BOT**；
   `lib/bridge.js:10115` `this.log('info', `bot.earlier sessionId=... cursor=...`)` 是取证锚日志。

## 四、动态读数（red-first 侧证据）

探针 `%TEMP%\earlier-gate-probe.mjs`（仓外临时脚本，收工删除）：从 zh 壳 js 用 `extractFunction`（同
`test/earlier-parts.test.js:24-37`）抽 `ensureTranscriptFilled`，`new Function('world','with(world){ async '+src+' return ensureTranscriptFilled}')`
执行；命令 `node "%TEMP%\earlier-gate-probe.mjs"`，exit 0。实测输出（HEAD 7d1b9b8 壳）：

```
{"label":"A screen full","calls":[]}
{"label":"B content + older exhausted","calls":[]}
{"label":"C has older parts","calls":["fetchOlderPage","fetchEarlierPage"]}
{"label":"D empty session","calls":["fetchOlderPage","fetchEarlierPage"]}
```

- A（屏已满）与 B（有内容 + older 到底）都不调 `fetchEarlierPage` —— B 正是本卡症状；
- D（空会话）会调 `fetchEarlierPage` ⇒ **普通工作区会话静态可达 `bot.earlier`**（本卡闸门收口的依据）。

探针两处踩坑（复跑须知）：①`extractFunction` 从 `function name(` 起切，**丢掉前面的 `async`**，
直接编译报 `SyntaxError: Unexpected identifier 'fetchOlderPage'`，必须手动补 `async `；
②world 里 `transcriptHasContent` 必须读可变状态，否则 older 腿多跑一轮、输出多一个调用。

## 五、既有违规 vs 本卡范围

- **既有违规（不属本卡，登记在此）**：桥 `bot.earlier` 不判 BOT 归属（`lib/bridge.js:10100` 段）、
  页侧 `fetchEarlierPage` 无归属闸（开工 HEAD `lib/pages.js:2540`）⇒ 普通工作区会话打开时静态可达该接口。
- **日志取证结论口径：静态可达、未观察到实际发生。** `F:/AgentData/dsh/data/pocket/logs/pocket.log.1` 全文只有 2 条：

  ```
  pocket.log.1:361: {"t":"2026-12-07T22:40:40.151Z","level":"info","message":"bot.earlier sessionId=session-a89144a4-6635-4a60-bc7d-43b202ad57a9 cursor=null"}
  pocket.log.1:409: {"t":"2026-12-07T22:44:23.883Z","level":"info","message":"bot.earlier sessionId=session-d6f9144f-a6e1-4ec9-b73d-a0f7e4864476 cursor=null"}
  ```

  两个 id 在 `F:/AgentData/dsh/data/bot/state.json` 各命中 1 个 Bot（仓库 / 治理），都是 BOT 会话；
  滚动中的 `pocket.log` 在 2026-12-08 12:17 实查为 **0 条** `bot.earlier sessionId=`。
- 因此本卡只在**请求点**加闸收口，不扩大范围去改桥、不改按钮渲染（保住 `test/transcript-order.test.js` 的四道门字面锁）。

## 六、改法（H1–H6，全部落在 `lib/pages.js`）

| hunk | 落点（终态行号） | 内容 |
|---|---|---|
| H1 | `:1865` 声明尾 | 追加 `earlierBotOwned=false,earlierProbePage=null,earlierProbePromise=null` |
| H2 | `:2549` | 新增 `function earlierBotSession(session)`：调页侧现成 `sessionOwnership()`（`:235`），`kind ∈ {bot,part}` 放行；缺符号时 fail-closed |
| H3 | `:2554` | 新增 `async function probeEarlierParts()`：一次 `rpc('bot.earlier',{sessionId:session,cursor:null})`；回包先校验 `activeSession`/`gen`；三条 provenance 守卫各自 `warn` + `earlierDone=true`；成功只写 `earlierProbePage={sid,items,cursor,provenance}`、`earlierCursor`、`earlierDone`、`renderOlderButton()`，**不上屏**；失败只 `console.warn`，**不 showError、不重试** |
| H4 | `:2555` | `startEarlierParts()` 体内先算 `earlierBotOwned=earlierBotSession(activeSession)`，保留 `void ensureTranscriptFilled()`，再 `if(earlierBotOwned)void probeEarlierParts()` |
| H5 | `:2556` | `resetEarlierParts()` 在 `earlierGen++` 后追加三个复位 |
| H6 | `:2540` | `fetchEarlierPage()` 首行后加 `if(!earlierBotOwned||!earlierBotSession(activeSession))return false`；try 内先 `await earlierProbePromise` 串行化，再消费暂存页（首次点击 **0 次 RPC**），否则走原 `rpc('bot.earlier',{sessionId:sid,cursor:earlierCursor})`（字面保留） |

H7（明令不改）：`olderButtonHtml`（`:2522`）、`requestMore`（`:2615`）、`paintEarlierFeed`（`:2543`）一行未动；
补位沿用既有 `settleOlderShift` / `paintEarlierFeed` 幂等件，**未新写滚动补偿**。
探测成功后 `earlierCursor` 非空 ⇒ 既有 `earlierMore` 为真 ⇒ 按钮可点、文案 `L.olderMore`「加载更多消息」，
不需要动按钮代码。

## 七、验证读数

| 项 | 命令 | 读数 |
|---|---|---|
| 语法/装载 | `node --check lib/pages.js` | SYNTAX_OK |
| 新增测试单跑 | `node --test --test-concurrency=1 test/earlier-gate-on-open.test.js` | tests 7 / pass 7 / fail 0 |
| 目标集（含壳预算） | `node --test --test-concurrency=1 test/mobile-assets.test.js test/earlier-gate-on-open.test.js test/earlier-parts.test.js test/earlier-part-continuity.test.js test/cross-bot-attribution.test.js test/asset-anchor-uniqueness.test.js test/message-blocks.test.js` | tests 99 / pass 99 / fail 0 / skipped 0，duration 1 425.7 ms，exit 0 |
| 全量 | `npm test`（PowerShell；`node --test` 直跑会扫进 `_wt/` 与 `tmp/` 的历史副本，见下） | tests 2 381 / pass 2 377 / fail 2 / skipped 2，exit 1；**两条红均为既有、非本卡** |
| 变更面 | `git diff --numstat -- lib/pages.js` | 13 增 / 4 删 |
| 结构不变量 | `grep -c 'function probeEarlierParts' lib/pages.js` 等 | 探测函数 1、`rpc('bot.earlier',{sessionId:sid,cursor:earlierCursor})` 1、`if(earlierBotOwned)void probeEarlierParts()` 1、`startEarlierParts(` 定义 1 + 调用 1 |

两条既有红（不归本卡，按 `docs/SOP-并发全量跑红的分诊与复跑.md` 记注放行）：

1. `test/boot-preload-bot-hidden.test.js`（整文件）——仓内既有，开工 HEAD `7d1b9b8` 同一全量基线即红；本卡未触碰该文件。
2. `test/host-shape-contract.test.js:92`「the Bot page view keeps reading the fields ds-bot actually sends」——
   仓外 ds-bot `parts.js` 源文本形状漂移（断言期望 `/questions: publicCards\(state\.questions\)/`）；本卡未触碰该文件。

**跑法坑（实拍）**：在仓根直接 `node --test` 会把 `_wt/*` 工作树副本与 `tmp/*` 历史副本一起跑，实测一次报出几十条与
本卡无关的红（`_wt/anchor-drift/test-real-webserver.mjs`、`_wt/asset-budget/test-real-webserver.mjs` 等）。
全量必须走本仓 `package.json` 的 `npm test`（只跑 `test/`），且必须在 PowerShell/cmd 下跑。

AC 对照要点（新增测试逐条落）：AC1 打开即多 part ⇒ 探测后按钮非 disabled、含「加载更多消息」、`bot.earlier` 计数 1 且 `cursor=null`；
AC2 首次点击计数**仍为 1**（消费暂存页）、`earlierPages` +1、`partShown` 增该 part；AC3 单 part ⇒ disabled +「已经是最早的消息了」；
AC4 BOT 空会话 ⇒ 与 HEAD 一致（可点 `L.olderMore`、点击走 `loadOlder`），探测仍 1 次；AC5 普通会话（有内容 / 空各一例）⇒ 计数 0、
`fetchEarlierPage()===false`，复位后仍 0；AC6 探测 1 次请求、回 60 条时 `earlierPages.length===0`（不上屏）；
AC7 `programmaticScroll`/`readTranscriptAnchor` 各 ≥1、`box.scrollTop` 按高差补偿、锚点差 ≤2px；
AC8 rpc 抛错 ⇒ 无 `showError`、`earlierBusy===false`、终态 disabled +「已经是最早的消息了」、重试计数仍 1。

## 八、壳体积提额（例外审批，本卡唯一非代码改动）

| 项 | 值 |
|---|---|
| 旧线上限 | `ASSET_BUDGET_BYTES = 328_000`（2026-12-06 列表标题按需那笔定的） |
| 开工 HEAD 实测 | zh 319 999（css 50 303 + js 269 696）/ en 319 985（js 269 682）⇒ 余量仅 8 001 / 8 015 |
| 本卡终态实测 | zh 322 222（css 50 303 + js 271 919）/ en 322 208（js 271 905），**净增 +2 223 B**（`probeEarlierParts` 本体 1 279 B） |
| 新上限 | `ASSET_BUDGET_BYTES = 331_000`；公式 max(zh,en) 322 222 + 8 192 = 330 414 → 向上取整到千位 ⇒ 331 000，余量 8 778 / 8 792（硬底 `ASSET_MIN_HEADROOM_BYTES = 8_000` 未动） |
| 为什么瘦不下来 | 本卡增量＝探测函数 + 三处接线的最小实现；三条 provenance 守卫按既有文案逐字复制（`test/earlier-part-continuity.test.js:27-29` 锁文案，抽取风险大于 3 行重复），注释已被 `stripAssetComments` 剥掉、不计出货字节 ⇒ 再瘦只能删功能语义 |
| 回退成本 | 单行常量 `git revert`；不涉协议、不涉数据 |
| 审批人出处 | **LEAD 会话**（用户派单常设授权「不许向用户弹审批卡、按 flow 全轨道自跑到 ship」）；回执见 `test/mobile-assets.test.js` 台账注释、本卡 `apply-summary.md` 与 `handoff/apply-implementer-1.md` |

同步面：`README.md` 的体积纪律行同批改为「331,000 B、最低余量 8,000 B（正本＝`test/mobile-assets.test.js` 的两个常量）」。

## 九、回滚方式

`lib/pages.js` 单文件、符合 `git diff` 的 6 个 hunk，`git checkout -- lib/pages.js` 即可整批回退；
测试侧删除 `test/earlier-gate-on-open.test.js` 并回退 `test/earlier-parts.test.js` / `test/earlier-part-continuity.test.js` /
`test/cross-bot-attribution.test.js` / `test/message-blocks.test.js` / `test/asset-anchor-uniqueness.test.js` 的补桩行；
壳预算提额回退＝把 `test/mobile-assets.test.js` 的常量改回 328 000（本卡增量会撞线，故回退须连 `lib/pages.js` 一起回）。
无 schema、无数据迁移、无桥协议变更；页面壳随 `shellBuild()` 摘要变化，下次开页自动装载。

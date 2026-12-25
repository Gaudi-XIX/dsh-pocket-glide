# UI 判据：Pocket 会话时间体系统一（过程卡时钟、运行中用时、更早行时钟）

- 日期：2026-12-24
- 项目：`D:\defws\dsh-pocket-glide`
- 状态：已过独立审查（一审【退回修改】→ 二审【退回修改】3 条必改 → 三审【通过】）且已实现验收通过（2026-12-25，本地 commit `60ac0b06`，未 push 未重启；三审三条建议已纳入判据 2 与判据 7。报告：review-ui-pocket-time-system-20261224.md）
- 视觉契约：沿用现有 [PRODUCT.md](../../PRODUCT.md)、[DESIGN.md](../../DESIGN.md)，不新增视觉样式体系与设置项；时钟复用既有 `.msg-tail` / `.msg-clock` 语汇，运行状态复用既有 `.turn-status`。
- 关联判据：[ui-sync-overlay-bounded-20261224.md](ui-sync-overlay-bounded-20261224.md)、[ui-sync-flow-ready-20261224.md](ui-sync-flow-ready-20261224.md)（同步与收卡口径，与本单正交，本单不改取数路径）。

## 用户原话（2026-12-24 20:57）

「目前所有的"中间思考"和"工具"都收拢在最开头，后面每一段都会显示一个时间，正在运行的也会有一个时间。但是这个时间显示很多时候是没有的，并且整体表现很混乱。有时候完全没有时间，有时候只有前面显示"深度思考中"但没有时间。」

（2026-10-22 历史口径，`CHANGELOG.md:421-427`：用户要求手机与桌面一致——运行中「深度求索中，用时 X」、回合结束尾戳带用时。本单按这一既定口径恢复，不需要用户再拍板方向。）

## 事实基线（main `971f5ba4`，东八区，代码+真实日志均可证）

### 一、现行渲染规则（`lib/pages.js`）

- **回复段有钟**：`visibleMessages` 把每条 `assistant/message` 的宿主 `time` 写进 `node.messageTime`（`lib/pages.js:1214`）；`renderMessageTail`（`lib/pages.js:2142`）对 `message.messageTime && !message.streaming` 输出 `.msg-tail > .msg-clock`。格式三档：今日 `HH:mm`、同年 `M月D日 HH:mm`、跨年 `YYYY年M月D日 HH:mm`（`formatMessageClock`，`lib/pages.js:2141`）。
- **过程折叠卡零时间**：`renderMessage`（`lib/pages.js:2137-2139`）对 `message.turnProcess` 行只画 `processCardHtml`（`lib/pages.js:2126`），不调 `renderMessageTail`；`<details class="thinking">` 的 summary 与 body 内无任何时间节点。
- **运行状态无用时**：`statusLabel()`（`lib/pages.js:2505`）只回 `L.deepDiving`（`lib/pages.js:1706`「深度求索中」）。`L.deepDivingFor`、`durHour/durMin/durSec`、`formatElapsed`、`runningElapsedMs`、`startTurnStatusTimer/stopTurnStatusTimer`、`turnElapsedHostStart/turnElapsedShown` 已在 2026-11-30 提交 `0b13261b`（三卡合并，含 ui-pocket-message-tail-trim）整批移除；`1s` 状态计时器随之删除（现 `syncTurnStatus` 只在状态变化时改文本，`lib/pages.js:2507`）。
- **更早行无钟**：`earlierRowMessage`（`lib/pages.js:2513`）构造 user/answer 行时不带 `messageTime`，仅 divider 用 `item.time`。宿主 `displayItems` 的 user/answer 项**带宿主 `time`**（ds-bot `src/host/parts.js:7558` `const item = { time: time ?? reply.time ?? event.time }`；`:7607` user 项、`:7611-7613` answer 项同理——此三处行号属**旁证级**：本机无 ds-bot src 源码可直核；旁证＝`lib/bridge.js:11240` 注释明写该源文件、`test/earlier-parts.test.js` 夹具 kind/字段与之一致。判据 4 有缺失护栏、验收走假桥，不承重于宿主行号），桥侧 `bot.earlier` 原样透传（`lib/bridge.js:11238-11262`），数据在、页面丢弃。
- **乐观气泡与流式气泡无钟**：`messagesWithOptimistic` 的本地气泡没有宿主戳；流式中 `renderMessageTail` 见 `streaming` 即不画。这是既有约定（流式无终值），不是缺陷。

### 二、数据源实测（真实会话 `session-2ec2ca1c…`，662 帧 1264 条记录；以下数字为抽样佐证，不承重——判据与验收不依赖这些统计，过程卡 blocks 带 `_time` 已由源码确证）

- 全部记录带 `time`+`seq`（user 63 / assistant 100 / turn 10+9 / tool 198+198 / step 103）；桥侧转发保留 `time`（`lib/projections.js` `compactPhoneRecord` 只删 bulk 键）。
- 用 `lib/pages.js` 的真实 `visibleMessages` 跑全量投影：99 行中 15 个过程卡**全部**无 `messageTime`，69 个回复段、15 个用户气泡**全部**有钟。过程卡每块带宿主 `_time`（如 turn 4 卡 11:59:21→12:31:09）。
- 回合结构：一个回合的过程块散布在多条 `assistant/message`（每 step 一条），渲染聚合成一张卡；卡片末块 `_time` 是该段最后一个 step 的事件时间。turn 4：32 步、71 次工具、跨度 1961 秒。

### 三、桌面对照（口径参照，非本单改动对象）

桌面正常完成的回合显示「已完成，用时 X」（1 秒下限）；运行中 `RunningStatus` 无 startTime 时退回纯「深度求索中」。手机 2026-10-22 版本与桌面一致（「深度求索中，用时{duration}」，`formatElapsed` 桌面三段式），2026-11-30 移除后只剩裸文案。

### 四、混乱的机制解释（已证）

用户看到的「每段一个时间」＝各回复段的段尾钟（数据源是每条 assistant/message 的时间，多 step 段落各取各的）；「前面没有时间」＝过程折叠卡整类不输出时间；「运行中有一个时间（电脑端）但这里没有」＝用时显示被移除。三类叠加即「有时候没有、有时候只有深度思考中没有时间」的观感。

## 判据（可机械核对）

1. **过程折叠卡补时钟（核心一）**：每张过程折叠卡（`processCardHtml` 产出的 `<details class="thinking">`）在 summary 行内加一节时间，取该卡全部块的宿主 `_time` 的 min 与 max：
   - **状态注记（2026-12-26 对齐）**：判据 1 已按 2026-12-25 02:12 用户裁定撤回，见文末「范围收窄」；`processCardHtml` summary 不再输出 `.msg-clock`，删除 `.thinking summary .msg-clock` CSS 与相关测试。原文保留作历史留痕，不再作为现行验收依据。
   - min=max（单步卡）：单点 `HH:mm`。
   - min≠max（跨步卡）：同日 `HH:mm–HH:mm`（en `HH:mm-HH:mm`）。
   - 跨日：两端按 `formatMessageClock` 三档规则各带日期（两端档位不同时各自带，格式如 `M月D日 HH:mm–M月D日 HH:mm`）；跨年同理带年。
   - 空数据不画：卡内无任何有效 `_time`（非正整数）时不出时间节点，与 `.msg-tail`「无时间无节点」同规。
   - 视觉：复用 `.msg-clock` 类语汇（11px、muted、tabular-nums——注意：`.msg-clock` 盘上**无自有 CSS 规则**，这三属性现挂在 `.msg-tail` 上，summary 自身是 14px/var(--ik)；summary 内落位必须由判据 8 的完整落位规则给足三属性，不得继承 summary 字号字色），置于 summary 行末（flex 末位，是 `<summary>` 内最后一个元素；现末尾的 `activity-chevron`（`flex:none`，非绝对定位）将位于时钟左侧，实现时勿再调换），不换行、不撑破既有 `.thinking summary` 布局（min-height:34px 不变）；不新增图标、颜色、徽标。
   - 数据通路：`processCardHtml(blocks,…)` 的 blocks 已带 `_time`（真实日志投影实测），页内计算，不新增 RPC、不改 `lib/projections.js`。

2. **运行状态恢复用时（核心二）**：恢复 2026-10-22 口径（与桌面一致）：
   - `L.deepDivingFor: zh ? '深度求索中，用时{duration} ···' : 'Deep diving, {duration} ···'`（照 `0b13261b^` **旧值原样恢复，含尾部 ` ···`**，不是新文案）、`durHour/durMin/durSec`（zh `小时/分/秒`，en `h ` / `m ` / `s` 前两带尾随空格照旧）、`formatElapsed`、`runningElapsedMs`、`startTurnStatusTimer/stopTurnStatusTimer`、`turnElapsedHostStart/turnElapsedShown` 按 `0b13261b^:lib/pages.js` 原实现语义恢复（旧 `statusLabel` 体内局部变量名就是 `timer`：`const spent=runningElapsedMs(),timer=spent>0?L.deepDivingFor.replace('{duration}',formatElapsed(spent)):''`）。
   - 起点只借宿主戳：`noteTurnBoundary` 在 turn/start 时 `turnElapsedHostStart=eventTimeOf(entry)`；`runningElapsedMs = hostNowAt() − turnElapsedHostStart`，带只增不减护栏（`turnElapsedShown`），整页重建/回主页再进不回拨（沿用宿主钟跨度口径，`CHANGELOG.md:398、402-406`；禁手机墙钟与宿主绝对时间相减是既有纪律）。
   - `formatElapsed`：zh `0秒/9秒/1分0秒/1分20秒/1小时0分0秒/1小时5分30秒`，负数归零（`0b13261b^` A11b 七档边界照搬）。1 秒下限：显示用时 `Math.max(1000, span)`。放置位置照 `0b13261b^` 旧位（`renderMessageTail` 之前，旧 L2149）：若插到 `renderMessageTail` 与 `syncPromptUi` 之间，`test/turn-footer-meta.test.js` 的 tail 切片（L330-331）将含 `Elapsed` 而红。
   - 无宿主钟读数（`hostClockAt<=0` 或起点缺失）时退回裸 `L.deepDiving`，不显示 `0秒`（与桌面 RunningStatus 无 startTime 的退回一致）。
   - 计时器：恢复 1s `setInterval` 只改 `.turn-status` 文本节点，回合结束/行不存在即停；不新增第二个计时器。
   - 优先级不变：stopPending → `L.stopping`；retry → `L.retryError` + 计时后缀（`0b13261b^` 原语义：retryError 后拼 timer）。
   - 边界清零：turn/end、`expireAwaitingTurn`、`finishTurnConfirm` 处按 `0b13261b^` 原语义清 `turnElapsedHostStart/turnElapsedShown`，新回合不继承旧用时。

3. **回复段钟不动**：`renderMessageTail` 现行为与三档格式保持原样，既有 `test/turn-footer-meta.test.js` 断言全绿。

4. **更早行补钟**：`earlierRowMessage` 的 user/answer 分支把宿主 `item.time` 传入 `messageTime`，由既有 `renderMessageTail` 画钟（三档格式）；`item.time` 缺失或非正整数时不画；divider 行为不变。不改 `bot.earlier` 桥路与宿主。

5. **不补钟的两处（明确不做）**：流式气泡（无终值）与乐观气泡（无宿主戳）不补时间节点——补了即违反「每一帧显示的都是本次取回的当前值」（PRODUCT 第 2 条）。

6. **时间一致性**：所有新画时间一律取宿主事件时间戳，禁手机墙钟参与计算；显示格式统一三档。

7. **退役符号守卫与测试沙箱同步（逐条点名，只许更严）**：
   - **`test/turn-footer-meta.test.js` 守卫块（实测 L313-339）**：`test(` L313、`const retired = [` L314、退役清单 L314-319、`const tail = between(` L330、tail 断言 L331、`const status = between(` L332、反向循环 L333-335（五符号 `['Elapsed','timer','durHour','durMin','durSec']`）、正向键循环 L336-338。
     - **继续退役**（清单保留）：`usage-pill/turnUsage/turnElapsedByTurn/numberThousand/numberMillion/formatTokens/normalizeUsage`。
     - **移出清单改正向断言**：`deepDivingFor/durHour/durMin/durSec/formatElapsed/runningElapsedMs/startTurnStatusTimer/stopTurnStatusTimer/turnElapsedHostStart/turnElapsedShown`（符号存在且 `statusLabel` 按 priority 拼接）。
     - **反向循环 L333-335 整体替换**为「无宿主钟读数时 `statusLabel() === L.deepDiving`」反向钉 + 正向断言（有钟时带用时、retry 拼后缀）；**不得保留** `!status.includes('Elapsed'|'timer'|'durHour'|'durMin'|'durSec')` 任何一条——旧 `statusLabel` 函数体含局部变量 `timer`（`const spent=runningElapsedMs(),timer=…`、`+timer`、`return timer||L.deepDiving`），保留 `timer` 反向断言即红；`dur*` 本就不在 statusLabel 体内而在 `formatElapsed` 内。tail 断言 L331（`!tail.includes('usage') && !tail.includes('Elapsed')`）与 `.msg-tail` 只画时刻不冲突，保留。「只许更严」＝退役的继续退役、恢复的钉正向、无用时不画，不含机械保留必然互斥的旧反向断言；改前改后原文逐条列入回执。
   - **`test/pages-process-render.test.js` statusSandbox（无条件打红面）**：恢复后 `statusLabel` 调 `runningElapsedMs()/formatElapsed()`；现沙箱 names（L401）仅 `['statusLabel','statusLineHtml','noteLlmRetry','pad2','syncTurnStatusLabel','hostNowAt']`，state（L403）无 `turnElapsedHostStart/turnElapsedShown`。同批按 `0b13261b^:test/pages-process-render.test.js:440-462` 形状恢复：names 增 `formatElapsed/runningElapsedMs`、state 增 `turnElapsedHostStart:0,turnElapsedShown:0` 及 let 绑定与驱动钩子（照旧形状）；L424-425 裸文案断言在 `hostClockAt=0` 下仍绿可保留，并补「有钟时带用时」正向钉（验收 2 覆盖行为）；正向钉顺带钉 `set('clock',…)` 驱动钩子（验证计时 tick 链路）。
   - **`test/stop-pending.test.js` buildStatusSandbox 具体化**：现 L47-80 只提取 `statusLabel/statusLineHtml/syncTurnStatus`，`L` 仅三键、无 elapsed 状态；须同批按 `0b13261b^:test/stop-pending.test.js:45-90` 形状补：`let turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null`、`const runningElapsedMs=()=>turnElapsedShown`、`L.deepDivingFor/durHour/durMin/durSec`、`formatElapsed`、`startTurnStatusTimer/stopTurnStatusTimer/syncTurnStatusLabel` stub，否则同样 ReferenceError。
   - **机械自查扩为两类**：①符号名引用面 `grep -rl "turnElapsedHostStart" test/`；②**提取执行面** `grep -n 'statusLabel\|renderMessageTail\|processCardHtml' test/` 逐个确认提取型沙箱的 names/state/stub 与恢复后函数体匹配（防只按符号名 grep 扫不到 `new Function` 提取型沙箱）。惰性引用面同步：`pages-scroll-anchors`/`reentry-paint-diff`/`stream-watermark` 的沙箱 stub（恢复后从死变活，`()=>{}` 可接住应绿）；`pages-question-freeze-sources` paintSandbox 形参表（约 L255-260）缺 `statusLineHtml`——若实现把 status 拼装恢复进 `paintMessages` 须同批补形参，不碰 `paintMessages` 则无碍（回执必须声明走了哪条路径）；`visible-interleave` L37（只提取 6 个函数，无碍）；`pages-steer-timeline` CLOCK-1 标题「the elapsed clock is gone」恢复后失真属叙述级（可顺手改标题，CLOCK-2 钉 `turnElapsedByTurn` 不动）。改后全量 `npm test` 兜底。

8. **视觉零新增**：不新增 CSS 类（时间节点复用 `.msg-clock` 语汇；summary 行内落位允许新增**一条**既有风格的落位规则：`.thinking summary .msg-clock` 的声明集合含 `margin-left:auto`、`font-size:11px`、`color:var(--muted)`、`font-variant-numeric:tabular-nums` 四条——这是判据 1 视觉要求的唯一落点；验收机械核对点按**声明/属性集合**核对（不依赖书写顺序，例如先写 `font-size` 后写 `margin-left:auto` 同样通过），建议按上面顺序书写便于人读；属性全为 `.msg-tail` 现值，不算新视觉体系）、不新增图标/颜色/进度条/设置项/文案 key（`deepDivingFor/dur*` 是恢复旧 key，不算新增）。

9. **预算（贴底警告）**：不抬 `ASSET_BUDGET_BYTES=337000`（2026-12-26 对齐后的现值）、`ASSET_MIN_HEADROOM_BYTES=8000`（`test/mobile-assets.test.js:1252,1264`；硬底余量 8000 不得下调，抬线须走 WP1 路径③留台账）。当时（2026-12-25 commit `60ac0b06`）实测 zh 余 **8000** / en 余 **8033**，恰好贴硬底。页侧毛增估算 ≈0.8–1.0 KB（判据 1 ≈120-180 B、判据 2 ≈600-700 B、判据 4 ≈50-70 B），必须净瘦同量级：量化判据＝**净出字节数 ≥ 本单页侧新增实测值**（回执给实测净增/净减数）；注释剥离已无余量，瘦身走死代码与冗余压缩（`compactShippedJs`，`lib/pages.js:1067`，是现成入口）。**瘦身与加码必须同批落地**（预算断言测终态，zh 恰 0 富余，任何单边落地即红）；确实无法平衡时停下来单独报用户拍板，不得默默抬预算。

10. **性能边界**：1s 计时器只写 `.turn-status` 的 `textContent`（文本不变时不写），不触发整屏重绘；过程卡时钟在 `processCardHtml` 渲染期算好，不为跳字另开渲染路径。

## 验收场景（假桥/假时钟/假 DOM）

1. **过程卡时钟**：夹具回合含 3 step（assistant/message + tool/call/result，块时间 11:59:21→12:31:09）→ summary 行尾有单一时间节点、文本 `11:59–12:31`；单步卡（11:53:03）→ `11:53`；全部块无 `_time` 的卡 → 无时间节点。跨日夹具 → 两端各带日期；跨年夹具 → 两端带年。summary 布局断言：`.msg-clock` 是 `<summary>` 内最后一个元素、不产生第二行。
2. **运行用时**：注入 turn/start（宿主起点 T0）→ `noteHostClock(T0+12000)` + 推进假时钟 1s tick → 状态行 `深度求索中，用时12秒 ···`（旧文案原样，含尾部 ` ···`）；65s → `1分5秒`（不补前导零）；1h05m30s → `1小时5分30秒`；940ms → `1秒`（1 秒下限）；stopPending → `正在停止…`（无用时）；retry → `模型报错，正在重试 n/m` + 计时后缀（旧实现原样拼接 `L.deepDivingFor` 文本）；宿主钟未到 → 裸 `深度求索中`；整页重建重喂同批事件 → 用时不回拨；turn/end → 状态行移除、计时器停止（假时钟推进不再改文本）。
3. **回复段钟不回归**：既有 turn-footer-meta 全套断言原样通过。
4. **更早行钟**：`bot.earlier` 假回包 user/answer 带 `time` → 行尾 `.msg-clock` 三档格式；无 `time` → 不画；divider 不变。
5. **守卫改写**：改写后的退役符号守卫在**旧代码**（`0b13261b^` 的 statusLabel/tail 实现）上跑应红（证明它守得住新形状），在新代码上绿。
6. **预算与全量**：`node tools/shell-bytes.mjs` zh/en 余量 ≥8000；`ASSET_BUDGET_BYTES`/`ASSET_MIN_HEADROOM_BYTES` 未改；目标测试 + 全量 `npm test` 通过（已知 2 条环境漂移失败按现口径豁免并列明）。

## 不做什么

- 不改取数路径、同步遮罩、收卡门、通知、工作区折叠、排序（已过审判据各管各的）。
- 不补流式/乐观气泡时钟；不新增设置项；不改桌面端；不改宿主与 `lib/projections.js`。
- 不抬壳字节预算；不引入手机墙钟。

## 验收结论（2026-12-25，Pixel 独立复核）

- commit `60ac0b06`（父 `971f5ba4`），28 文件 `+460/−94`；已跟踪树干净，仅 `?? .agents/`，未 push、未重启宿主。
- 目标面 16 文件实跑 `295 tests / 295 pass / 0 fail`（含新增 `test/pocket-time-system.test.js` 12 项与改写后的 `turn-footer-meta` 守卫）。
- 全量 `npm test` 实跑 `2675 tests / 2671 pass / 2 fail / 2 skipped`；2 红均为已知环境漂移 `test/dsh-client-connection-fallback.test.js:293,:307`（asar `0.3.0-rc.5` vs profile `0.3.0-rc.2`），无新增失败。
- `node tools/shell-bytes.mjs`：zh `323868 B` 余 **8132** / en `323790 B` 余 **8210**（当时预算 332000 / 硬底 8000，均为 2026-12-25 commit `60ac0b06` 的历史读数；2026-12-26 对齐后的预算现值见判据 9）；实现方实测毛增峰值 zh +2600 / en +2582，净瘦 zh −2732 / en −2759，同批平衡。
- 核心实现逐项核上：`processCardHtml` summary 末位 `.msg-clock`（chevron 在左，块 `_time` min/max 三档）、`formatElapsed` 位于 `renderMessageTail` 之前、`deepDivingFor`/`dur*` 旧值含尾部 ` ···`、`runningElapsedMs` 只增护栏 + 1 秒出口下限、1s 计时器只改 `.turn-status` 文本、`earlierRowMessage` user/answer 传 `messageTime`、CSS 仅新增 `.thinking summary .msg-clock` 四条声明。
- AC-5 守卫：改后在旧代码资产上红、新资产绿（实现方实测 19 pass/1 fail 与 20/20；独立核旧 `0b13261b^:lib/pages.js:2011` 出口为 `return turnElapsedShown`，无 1 秒下限，守卫新增的 `Math.max(1000,turnElapsedShown)` 形状钉确有区分力）。
- 生效条件：宿主重启后手机重开页面拿新壳；真机核验三处——过程折叠卡带时间区间、运行中「深度求索中，用时 X」、更早行带钟。

## 范围收窄（2026-12-25 02:12 用户真机裁定）

- 用户原话：「在工具的"思考的智慧框"后面，还讲了一个时间，这个不需要吧？没有这种搞法。实际上，我只要求在最下面有显示一个"正在探索中"的时间表什么的，就是那玩意儿」。
- **判据 1（过程折叠卡时钟）撤回**：`processCardHtml` summary 不再输出 `.msg-clock`；删除 `.thinking summary .msg-clock` CSS 与相关测试。属 Pixel 扩大范围，不是用户要求。
- 判据 2（运行中「深度求索中，用时 X」）与判据 4（更早行时钟）保留；运行计时首帧即现的缺口见 [ui-pocket-ready-gate-20261225.md](ui-pocket-ready-gate-20261225.md) 判据 3。

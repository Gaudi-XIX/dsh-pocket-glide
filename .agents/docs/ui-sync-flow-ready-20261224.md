# UI 判据：Pocket 进页同步流程与「主页已就绪」的真实口径

- 日期：2026-12-24
- 项目：`D:\defws\dsh-pocket-glide`
- 状态：已过独立审查（2026-12-24 三审【通过】，无必改项；1 条非阻塞建议已记入）
- 视觉契约：沿用现有 [PRODUCT.md](../../PRODUCT.md)、[DESIGN.md](../../DESIGN.md)，不新增视觉样式、文案体系与设置项。
- 关联判据：[ui-sync-overlay-bounded-20261224.md](ui-sync-overlay-bounded-20261224.md)（已过审；只管 `openSession` 之后的会话内遮罩，不套用于主页收卡前）。

## 用户原话（2026-12-24 09:56 左右）

「我刚刚点进来就发现一个问题：点击链接进入 Pocket 时，中间的同步页一秒钟就闪过去了。如果是因为确实同步完了就算了，但这里有两个问题：

第一，就算是同步完了，也应该有一个同步消息的流程。我前面几个工作区和 BOT 肯定是同步得很快，但同步新消息时也应该闪一下吧？我不是说强制停留 500ms 或什么，但它应该有一个同步消息的流程。

第二，实际效果是，我点进去以后，又弹出来一个“正在同步消息”的窗口和对话。如果前面已经同步好了、出得那么快，那后面就不应该再出现这个同步消息的提示。」

## 事实基线

### 一、日志实测（`D:\AgentData\dsh\data\pocket\logs\pocket.log`，东八区）

- 09:56:15.612 `doc url=/?revalidate=1 bytes=21550 boot=syncing ledger=198 build=6 prewarm=no`：本次进页文档是无内嵌 boot 载荷的 `boot=syncing` 形态。
- 09:56:15.790 `prewarm trigger=doc list=183ms`；09:56:16.553 `boot bytes=168881 ms=45`：页面随后请求了 `/api/boot?fast=1`（缓存轮询面，`lib/bridge.js:8439-8440`）。
- 09:56:17.501 `first frame … rows=84 verdict=painted mode=none ms=3293 … ready=complete boot=no … card=pending`：文档到首帧 **1.889 秒**；**首帧时卡片仍 `card=pending`，实际收卡时刻没有日志记录**，与用户看到同步卡一闪而过的观感一致。
- 09:56:19.696 `bot.earlier sessionId=session-f052a240-763d-477f-9299-e07450926d74`（设计会话被打开）。
- 09:56:21.208 的 kbprobe 行含 `pt@6348|5|0|5|17`：客户端 perf 6348ms 时 `#messages` 的 `.message` 数由 0 变 5（此前 `pt` 样本 post=0，不能区分实际绘制与测量绘制）。
- 09:57:39.359 `client diag entry tl f=3415 t=85301.59999990463 b=0 c=45/84`：进页约 85 秒时的读数。`c` 只数 `tailCache.get(id).filled`（`lib/pages.js:3105`），**不判 `tailArmedAt/tailReadyAt === rowStampOf(s)`，也不是收卡瞬间**。它只能证明 09:57:39 时 84 行中 45 行有 filled 包、至少 39 行无包；不能倒推出主页放行时缺多少行，也不能证明被点会话的 `poolHit/poolFresh` 或走了哪条分支。

### 二、代码可证（main `1faf0c44`；同步链与运行中 `7358ac52` 相同）

- 冷开预载名额 `BOOT_PRELOAD_CAP = 10`（`lib/pages.js:333`）；桥 `BOOT_PRELOAD_TAILS = BOOT_PRELOAD_CAP`（`lib/bridge.js:225`），`bootTailIds = bootPreloadIds({... cap: BOOT_PRELOAD_TAILS})`（`lib/bridge.js:9810`）。
- `stageSummary.messages` 与 `syncReady` 只对 `bootTailIds` 结算（`lib/bridge.js:9907-9915`）：`tailsIncomplete = bootTailIds.some(...)`、`preloadMessageCount(tails, !tailsIncomplete)`。所以「已就绪」只保证这批 ≤10 个会话的预载完整。
- 收卡门 `visibleRowsReady()` 只判 `tailCover`（本次 boot 预载集合）；集合外的屏上可见行由 `requestVisibleTails` 落地后后台补齐、**永不阻塞卡**，点开时 `poolFresh` 为假就走全屏过渡页现拉（`lib/pages.js:2871-2880`、`2842-2870`、`3342-3345`、`3356-3359`）。
- 现网抓取上限：`TAIL_BATCH_MAX=10`（每批 10 个）、`TAIL_ROUNDS_MAX=6`（一次调用最多 6 轮 = 60 个）、`TAIL_REQUEUE_MAX=4`、`TAIL_RETRY_MAX=3`（`lib/pages.js:2838-2840`、`2805`）。重试耗尽的 `page-failed/agent-busy/timeout` 与确定性终态 `no-cursor/subagent/unknown` 一样记入 `tailSettled`（`:2865-2868`），`visibleRowsReady()` 见 `tailSettled` 即放行（`:2879`）。
- 客户端尾巴缓存上限 `TAIL_CACHE_MAX=64`（`lib/pages.js:2801`），小于本次屏上 84 行；超出时驱逐不在 `tailCover`（≤10）里的最旧包（`:2800` 注释写明覆盖集才例外保留）。
- 主页卡（`#bootOverlay`）现有出口：`ovInHand` 热开缓存命中直接 `bootOv.hidden=true`（`:4102`）；`ovLadder.onDone` 直接 `hidden=true`（`:4108`）；`bootPollTick` 的 `ovFull(sm)` 真分支 `applyBootData(b); … ovEnter()`（`:4135`；`ovEnter` 于 `:4161` 直接 `hidden=true`）；`ovFull` 假分支也会走到不检查尾巴的 `ovPendingSettle()`（`:4138` → `:4165`）；`ovFail` 只收卡（`:4159`）。
- 主页卡计时器只有 `ovSlowTimer=setTimeout(ovSlowMark,RPC_TIMEOUT_MS)`（`:4122`，`RPC_TIMEOUT_MS=12000`，`:1797`），`ovSlowMark` 只把 `#bootNote` 换成 `L.slowSyncing`（`:4086`）；**没有重试块**。旧注释（`:4051-4054`）写明不设「到点强行收卡」上界，只有网络层自己报错才算出错。
- 外层 catch 的真实范围（`:4202`）：`catch(e){if(!(e&&(e.timeout||e.transport||e.disconnected))){if(ovFailOut)ovFailOut();showError('listError',e)}}`——`ovFail` 只在**非** `timeout/transport/disconnected` 的数据层异常时调用；`showError` 只写文本（`:1973`），没有按钮或重试处理。连接类失败被当作「还没等到」，不收卡，由轮询自动再试。
- 交互边界：CSS `#bootOverlay{pointer-events:none}`（`:1312`），`.older-row` 样式（`:1332`）没有自带 `pointer-events:auto`；`[data-reload]` 点击委托只绑在 `$('messages').onclick`（`:3723`），`#bootOverlay` 没有重试监听器。
- 5/15/20 秒自链 `armSkeletonWatchdog` / `transcriptSlotLabel` 只在 `openSession` 中启动，作用于 `activeSession` 对应的 `#messages` / `#syncOverlay`，`showTranscriptRetry` 也要求 `activeSession`（`:3296`、`:3300`、`:3351`、`:3389-3391`）；收卡之前没有 `activeSession`，这条链不会运行。

### 三、结论（分清已证与未证）

- **已证（代码）**：主页收卡只保证 ≤10 个预载会话的尾巴；屏上其余可见行不参与收卡门，落地后靠后台逐批补；点开没有新鲜包的会话会走全屏「正在同步最新的消息」遮罩。
- **已证（日志）**：09:56 文档到首帧 1.889 秒，首帧时 `card=pending`；实际收卡时刻没有记录。09:57:39 时 84 行中 45 行 `filled`、至少 39 行无包（85.3 秒时的 filled 计数，不是新鲜度，也不是收卡瞬间）。
- **未证**：09:56 放行瞬间的新鲜尾巴数、被点会话的 `poolHit/poolFresh`、第二次遮罩具体走了哪条分支——现网没有 `openDecision` 等客户端判定记录。本判据不把机制推断写成实测事实；实现须补判据 7 的可观测记录，供改后核对。

## 判据（可机械核对）

1. **同步页的「消息」是真步骤，不是装饰**：进页同步页（四步卡）的消息同步与就绪，只在「本次主页将要显示的所有会话的一屏消息」真正就位后才算完成。不得只凭名单/摘要到达、或只凭 ≤10 个预载批次完成就收卡放行。不得设固定停留时长或人为拖卡（不设 500ms 等下限），停留时间只由真实同步进度决定；真同步完可以 1 秒内收卡，没同步完就得留在卡上。
2. **收卡门＝屏上所有可点会话都有新鲜尾巴或明确终态**：主页首次显示（`#bootOverlay` 收起）前，`titleRowsOnScreen()` 的每个可见会话必须满足：`tailCache` 有 `filled` 包且 `tailArmedAt` / `tailReadyAt` 与当前 `rowStampOf(summary)` 一致；或桥明确终态 `no-cursor` / `subagent` / `unknown`（终态行不要求持有包，也不计入「可直出消息」）。`page-failed` / `agent-busy` / `timeout` 等失败即使达到重试上限也**不算就绪**，不得再借 `tailSettled` 获得放行豁免。收卡门必须驱动现有 `requestVisibleTails` 持续补齐：保留 `TAIL_BATCH_MAX=10`、`TAIL_ROUNDS_MAX=6` 的**单次调用**上限，一轮返回后仍有缺行就再次进入，直到全部收敛或进入判据 4 的 B 类失败态。同一会话 id 在任一时刻不重复在途（沿用 `tailPending` 去重）；不要求全局至多一个在途批次（现网 `renderWorkspaces` 可连续起两批；若实现要加全局串行锁须列入回执）。允许改的客户端容量常量：`TAIL_CACHE_MAX` 改为足够大的**纯数字常量**（84 行夹具下 ≥84，建议 ≥128 留余量；保持 `const TAIL_CACHE_MAX=<数字>` 字面格式，少动既有按字面量正则抽取它的测试与沙箱注入；若改用动态表达式，须同批更新抽取测试并列回执）。不得改 `BOOT_PRELOAD_CAP=10`、`BOOT_PAYLOAD_CAP_BYTES=300000`、`ASSET_BUDGET_BYTES=337000`（2026-12-26 对齐后的现值；硬底余量 8000 不得下调，抬线须走 WP1 路径③留台账）来规避。失败计数沿用 `TAIL_RETRY_MAX=3`（每行每行戳独立计数，行戳变即清零重来）。不得放宽 `tailReadyAt === rowStampOf` 的新鲜度门槛，不拿旧包、空包或假 0 顶数。
3. **收卡后落地即直开**：主页出现后，点开任意可见会话：现役直进门槛为 `poolFull` 且 `screenFull(visibleMessages(windowEvents()))||tailTopProven(id,poolStamp)`（`lib/pages.js:3441-3443`，`poolFull = poolFresh && (!tvp()||tv.full===poolStamp)`），满足时 `paintInstantSession()` 直接出消息，0 次 `session.tails` / `session.history` RPC，不出现 `#syncOverlay`「正在同步最新的消息」，原因码 `fresh_painted`；未满屏时 `reason=pack_not_full`，`primeNextPage` 在 `poolFull&&!painted` 窄分支首帧后至多非阻塞补一页并锁滚动，`painted` 门槛未放宽。落地后若某会话行戳因新消息前进，由既有列表/事件轮询经 `requestVisibleTails` 的后台腿把该行尾巴刷新到新行戳；用户恰好在其刷新完成前点开时，沿用既有单飞请求原地补齐，不得重新盖上「正在同步最新的消息」全屏遮罩（会话内既有骨架等待态仍受 `ui-sync-overlay-bounded-20261224.md` 约束）。
4. **主页卡失败态单列（唯一真值表）**：主页收卡前不套会话内 5/15/20 自链。失败类别、卡片可见性、展示、重试动作与代码出口按下表唯一取值：

| 类别 | 触发 / 现网现场 | `#bootOverlay` | 用户看到 | 重试 / 恢复 | 允许收卡？ |
| --- | --- | --- | --- | --- | --- |
| A 纯慢或连接类在等 | 请求在飞；或主引导外层 catch 捕获 `timeout/transport/disconnected`（`:4202` 排除条件为真，不调 `ovFailOut`） | 保持可见 | 既有四格 + 12 秒后 `#bootNote` 换 `L.slowSyncing`；不弹重试按钮 | 既有轮询自动再试 | 否，直到新门全部就绪正常收卡 |
| B 逐行尾包非终态失败耗尽 | `requestVisibleTails` 某行无新鲜包且非确定性终态（`page-failed` / `agent-busy` / `timeout`，或该行所在 `session.tails` 批次 RPC 失败）累计达 `TAIL_RETRY_MAX=3` | 保持可见，停在卡内失败态 | 卡内（`#bootOverlay .card`）唯一 `.loading-failed`（普通 `L.loadFailed`；隧道失效 `L.tunnelGone`）+ 可点「重试」按钮（`L.retry`）；不写末行「已就绪」；主页不露出 | 点按钮 → 清该行失败计数与失败标记 → 重新进入收卡门；失败态期间停止自动空转 | 否，直到重试补齐后按新门收卡 |
| C 顶层数据层异常（非连接类） | 主引导外层 catch 捕获非 `timeout/transport/disconnected` 异常 → 既有 `ovFailOut()` + `showError('listError', e)`（`:4202`、`:4159`、`:1973`） | 按既有 fail-closed 收起 | `#listError` 既有错误文本；无重试按钮，不新增 | 既有列表轮询自动恢复 | 是（唯一例外；属「列表/引导数据构建失败」，不是「尾巴未齐」，不得宣称已就绪） |
| D 正常就绪 | 判据 2 全部满足 | 收卡隐藏 | 主页 | — | 是 |
| E 逐行确定性终态 | `no-cursor` / `subagent` / `unknown` | 计入就绪，不要求包 | — | — | 计入就绪 |

- 纯慢不设「到点强行收卡」上界、不弹「等够了」；只有 B 类明确耗尽失败给卡内重试按钮。B 类失败行不得写入 `tailSettled` 取得放行豁免；点重试只清失败行（或全部失败计数）并重新进入收卡门。
- 本条取代旧注释（`:4051-4054`）中「单行尾巴多次失败仍无限等」的部分；A、C 沿用现网语义。会话内 `#syncOverlay` 的 5/15/20 有界阶梯仍只管 `openSession` 之后，不搬到主页卡。
5. **所有收卡出口统一受新门约束**：下列现网直接收卡出口都必须通过判据 2 的新门才允许隐藏 `#bootOverlay`：① `ovInHand` 热开缓存命中（`:4102`）；② `ovLadder.onDone`（`:4108`）；③ `bootPollTick` 的 `ovFull` 真分支 `applyBootData → ovEnter`（`:4135`、`:4161`）；④ `bootPollTick` 的 `ovFull` 假分支 `ovPendingSettle`（`:4138`、`:4165`）；⑤ `bootResettle` / `ovSettle`。按判据 4 的真值表，唯一允许不经「全部就绪」而收起卡片的是 C 类顶层数据层异常（既有 `ovFail` fail-closed，收起后必须显示 `#listError` 既有错误文本，不得把未就绪主页说成已就绪）。A 类连接失败与 B 类逐行尾巴失败都不得收起卡片；B 类走卡内失败态 + 可点重试。不得把「摘要齐」「`ovNumbers` 齐」「`pendingIds` 不阻塞」当作收卡充分条件。
6. **视觉与交互边界**：沿用现有四步卡（含末行就绪文案）、`.loading-failed` 与 `.older-row` 视觉，不新增步骤名、徽标、图标、颜色、进度条、百分比或设置项。等待期间四格只显示桥 `stageSummary` 的既有真值（本次预载口径：bots / workspaces / sessions / messages，不把第四格改成全屏填充总数或自造进度）；已拿到的真值一帧同屏落格（2026-12-05 判据），不逐格点亮；未拿到的格留白、不写假 0；收卡前不写末行「已就绪」，收卡时按现网阶梯写就绪并收卡（≤400ms，2026-12-06 口径）。
   - **卡内重试必须真能点到**：`#bootOverlay` 现网是 `pointer-events:none`（`:1312`）。B 类失败态显示期间，只对卡内重试按钮（及其必要包含块）放开 `pointer-events:auto`，让真实触摸/点击可命中；卡片其余区域与前层保持透传，不把整页底下变成可误触；离开失败态或收卡后恢复原样。
   - **点击委托**：由 `#bootOverlay` 作用域内的委托监听（`e.target.closest('[data-boot-retry]')`）接收，执行「清失败计数/失败标记 → 重新进入收卡门」；不复用只绑在 `$('messages')` 上的 `[data-reload]` 委托（`:3723`）。
   - **位置**：`.loading-failed` 与重试按钮必须渲染在 `#bootOverlay .card` 内，不得写进隐藏的 `#messages`。
7. **可观测性**：沿用 `ui-sync-overlay-bounded-20261224.md` 判据 6 的 `openDecision`（sessionId、poolHit/poolFresh/poolStamp/tailReadyAt、包内事件数、reason/outcome），并新增收卡记录（如 `bootRelease`：触发出口、可见行数、新鲜包数、终态数、缺包数、收卡耗时）；`entry tl` 的 `c` 口径补上新鲜度（或用新字段）以便事后核对。诊断不改用户可见文案。
8. **预算边界（两本账分开）**：壳资产预算不抬（`ASSET_BUDGET_BYTES=337000`，2026-12-26 对齐后的现值；`ASSET_MIN_HEADROOM_BYTES=8000`，`test/mobile-assets.test.js:1252,1264`；硬底余量 8000 不得下调，抬线须走 WP1 路径③留台账）；boot 载荷上限 `BOOT_PAYLOAD_CAP_BYTES=300000`（`lib/bridge.js:1469`）与 `BOOT_PRELOAD_CAP=10` 不改，壳字节有余量不能当作可动 boot 载荷的依据。可改的仅客户端容量/计数常量（`TAIL_CACHE_MAX` 等）与收卡流程；改动后须实测壳字节 zh/en 余量仍 ≥8000。

## 验收场景（假桥 / 假时钟）

夹具：84 个可见会话均为非空、非终态、确有消息的普通会话；终态行另用单独夹具。

1. 冷开 84 行，桥只预载 10 行尾巴、其余 74 行需 `requestVisibleTails` 补齐：10 行就绪时主页不得出现；同步页保持可见，四格显示 `stageSummary` 真值（夹具给出确定数值并断言），末行未写「已就绪」；收卡门循环驱动补取，首次调用 6 轮 60 个后再进入补完剩余 14 个；84 行全部新鲜后收卡出现主页（假桥计数：74 个缺行都被请求过；同一 `sessionId` 任一时刻不重复在途，允许不同 id 不同批次并行；`tailCache` 始终容得下 84 个新鲜包，`TAIL_CACHE_MAX` 为纯数字常量 ≥84 或已同步更新抽取测试）。断言等待期间无百分比或新增进度元素。
2. 收卡后逐一点开 84 行：每行零 RPC、无 `#syncOverlay`、直接出消息、`reason=fresh_painted`。终态夹具（`no-cursor/subagent/unknown`）：计入就绪门但不要求 `filled` 包，点开走既有空白/终态路径，不要求 `fresh_painted`、不弹「正在同步最新的消息」。
3. 落地后某会话收到新消息（行戳前进）：后台经 `requestVisibleTails` 刷新到新行戳；刷新完成前点开该会话，不出现「正在同步最新的消息」全屏遮罩（可用会话内既有骨架等待态，受已过审有界失败态约束）；完成后点开直出消息。
4. 各收卡出口：a) `/api/boot?fast=1` 返回 `ovFull` 真（`syncReady=true`、`messages` 为数字，来自 10 个预载尾巴）且只给 10/84 尾巴 → 现网 `:4135 → ovEnter` 会收卡；新门必须拦住，直到 84 行就绪才收。b) fast 返回 `ovFull` 假（`syncReady=false` / `messages=null`）→ 现网 `:4138 → ovPendingSettle` 会收卡；新门必须拦住，直到 84 行就绪才收。c) 热开缓存命中 `ovInHand` 为真但缓存只有 10/84 尾巴（`:4102`）→ 同样等 84 行补齐才收卡；注入 84 行齐全 → 收卡。d) `ovLadder.onDone`（`:4108`）在 10/84 时不得触发收卡，只在判据 2 新门通过后收卡。e) C 类顶层数据异常（非 `timeout/transport/disconnected`）→ 外层 catch 走 `:4202 → ovFail`（`:4159`）→ `#bootOverlay` 收起且 `#listError` 有既有错误文本、无重试按钮；同时断言 `timeout/transport/disconnected` 不调用 `ovFailOut`，`#bootOverlay` 保持可见。
5. 失败类别按判据 4 真值表逐格验：
   a) **A 类纯慢 / 连接类**：`session.tails` 永不返回且不发 error，或外层 catch 抛 `timeout/transport/disconnected` → 假时钟过 12 秒 `#bootNote` 换 `L.slowSyncing`；更久仍不收卡、不显示卡内失败/重试按钮、不放行主页；既有轮询在自动再试（假桥计数增加）；连接类异常不得触发 `ovFail` 收卡。
   b) **B 类逐行失败**：一行在假桥持续返回 `page-failed`（或 `agent-busy` / `timeout` / 该行所在批次 RPC 失败）→ 累计失败达 `TAIL_RETRY_MAX=3` 时 `#bootOverlay` 仍可见；卡内 `#bootOverlay .card` 出现唯一 `.loading-failed`（`L.loadFailed`）与重试按钮（`[data-boot-retry]`，文案 `L.retry`）；不得写进隐藏的 `#messages`；失败行不得进 `tailSettled` 放行；主页不露出；失败态期间无自动重试请求。重试必须经真实可交互路径断言：该按钮计算样式 `pointer-events` 非 `none`（含父层 `#bootOverlay` 为 `none` 时的覆盖规则），用 click 事件从按钮冒泡到 `#bootOverlay` 委托触发——不能只直调内部函数；点击后清失败计数并重进收卡门，假桥此次成功补齐 → 84 行就绪后才收卡；收卡或离开失败态后按钮不再可命中（恢复父层透传）。隧道失效时文案为 `L.tunnelGone` + `L.retry`。
   c) **C 类顶层数据异常**：非 `timeout/transport/disconnected` 的数据异常走既有 `ovFail` → `#bootOverlay` 收起，`#listError` 显示既有错误文本，无新增重试按钮；不得宣称已就绪。
6. 真同步完的小数据集（全部尾巴立即可得）：允许 1 秒内收卡，不加任何固定延时——证明没有人为下限。
7. 目标测试与全量 `npm test` 通过；壳字节 zh/en 余量均 ≥8000；`ASSET_BUDGET_BYTES=337000`（2026-12-26 对齐后的现值；硬底余量 8000 不得下调，抬线须走 WP1 路径③留台账）、`BOOT_PAYLOAD_CAP_BYTES=300000`、`BOOT_PRELOAD_CAP=10` 均未改；boot 首发包字节不增（新门不加字段），若增须说明来源；`openDecision` 与 `bootRelease` 诊断输出的断言通过。

## 不做什么

- 不把会话内 5/15/20 阶梯套到主页卡；不给主页卡设「到点强行收卡」或固定停留时长；不演假步骤。
- 不给 A 类网络连接失败加无意义的重试按钮（沿用既有自动轮询恢复）；不把 `[data-reload]` 委托复用给 `#bootOverlay`；不放开整页 `pointer-events` 让底下可误触。
- 不放宽水印校验、不拿旧缓存顶屏、不拿空包/假 0 顶数。
- 不靠抬 `BOOT_PAYLOAD_CAP_BYTES` / `BOOT_PRELOAD_CAP` / `ASSET_BUDGET_BYTES` 解决；不改宿主安装包。
- 不新增第二套尾巴缓存/预载通道；不改通知、工作区默认折叠、排序、未分组与 BOT 区域行为。

## 独立审查

报告：`D:\defws\dsh-pocket-glide\.agents\docs\review-ui-sync-flow-ready-20261224.md`。

- 一审（2026-12-24，`session-706e6f1e-6c6e-4142-9413-baac58379f31`）：【退回修改】，4 条必改 + 3 条建议。前次修订：删去会话内 5/15/20 自链套主页卡；事实基线分「日志实测 / 代码可证 / 结论」；列出全部收卡出口；写死现网上限与 `TAIL_CACHE_MAX=64<84` 缺口；夹具与四格显示口径补齐。
- 二审（2026-12-24，同一会话）：【退回修改】，3 条必改 + 2 条建议。本次修订：
  - 必改 1（纳入判据 4、5、验收 4e、5a、5c）：新增「类别 → 卡片可见性 → 展示/重试 → 代码出口 → 是否允许收卡」唯一真值表 A–E；`ovFail` 只限非 `timeout/transport/disconnected` 的顶层数据层异常（C 类，按旧路收起并显示 `#listError` 文本、无按钮）；A 类连接失败留卡自动再试；B 类逐行尾巴失败留卡并走卡内重试；B/A 都不得收卡。删去此前「网络失败也可经 ovFail 收起」的矛盾表述。
  - 必改 2（纳入判据 4B、6 与验收 5b）：B 类失败态期间仅对卡内重试按钮（及必要包含块）放开 `pointer-events:auto`，退出失败态/收卡后恢复；由 `#bootOverlay` 作用域委托 `closest('[data-boot-retry]')` 接收点击；`.loading-failed` 与按钮必须渲染在 `#bootOverlay .card` 内；验收用真实 click 冒泡 + 计算样式 `pointer-events` 非 `none` 断言，禁止只直调函数。
  - 必改 3（纳入事实基线一、结论三）：删去「已证」栏的「1.889 秒收卡」，改为「文档到首帧 1.889 秒、彼时 card=pending；实际收卡时刻未记录」；不再用首帧证明收卡时长。
  - 建议 1（纳入判据 2、验收 1）：「单飞」改写成按 `sessionId` 任一时刻不重复在途，不要求全局至多一个批次；若要全局串行锁须列入回执。
  - 建议 2（纳入判据 2、验收 1）：`TAIL_CACHE_MAX` 优先改为足够大的纯数字常量（≥84，建议 ≥128）保持既有字面量正则抽取；若用动态表达式须同批更新抽取测试并列入回执。
- 三审（2026-12-24，同一会话）：【通过】，无必改项；1 条非阻塞建议：落地后可用真机补一次 B 类失败态重试点击冒烟，额外确认真实浏览器继承与命中行为，不构成放行条件（假 DOM 的计算样式与 click 冒泡断言已足够卡住该缺陷）。

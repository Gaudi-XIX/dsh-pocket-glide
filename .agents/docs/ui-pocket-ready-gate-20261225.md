# UI 判据：Pocket「进去即就绪」——过渡页收卡门、点入满屏、运行计时首帧（2026-12-25）

- 日期：2026-12-25
- 项目：`D:\defws\dsh-pocket-glide`
- 状态：已实现验收通过（2026-12-25 03:3x，本地 commit `4241a98f`，未 push 未重启；判据 1/2 按 02:19 用户「按板块单独来」修订后实现）
- 关联：[ui-sync-flow-ready-20261224.md](ui-sync-flow-ready-20261224.md)（收卡门判据 2 的既有口径，本单修其运行时失效）、[ui-pocket-time-system-20261224.md](ui-pocket-time-system-20261224.md)（判据 1 撤回，判据 2/4 保留）

## 用户原话

- 02:10「我一直说就是过渡页，过渡页，你过渡消息至少应该把这4条跳完吧？每次就在这第一行，就直接进主页了。进了主页以后，点对话也有提示"正在同步最新的消息"，那你何必呢？」
- 02:12「你看，他点进去的时候是这样子的，隔了一两秒钟它才跳出来」（运行计时晚出现）
- 02:13「点进去以后，并没有把一屏的消息加载完，才进到这个会话页面。我们一直的逻辑很简单：如果这些东西没准备好，你就不要点进去。」
- 过程卡时钟：「在工具的"思考的智慧框"后面，还讲了一个时间，这个不需要吧？没有这种搞法。实际上，我只要求在最下面有显示一个"正在探索中"的时间表什么的，就是那玩意儿」
- 02:19 用户纠正（收卡门分板块）：「工作区里把DSBOT都不显示了（不仅仅是不同步）……DSBOT是一个独立的区域……因为DSBOT本质上还是工作区里的对话，所以先从普通工作区里不显示掉，然后走单独的。我们判断那个预载范围不也是分了两个板块吗？你这个收卡也应该按照每个板块单独来，不要耦合啊我再三提醒」

## 事实基线（运行态实测，2026-12-25 02:05–02:13 东八区，`D:\AgentData\dsh\data\pocket\logs\pocket.log`）

- 新壳已装载：18:05:13Z `asset /app.js bytes=273415 h=0d54d960f808`（与本地 `mobilePageAssets({locale:'zh'})` 现算一致）。
- 收卡门空转：18:10:29Z / 18:10:40Z / 18:11:31Z 三次 `bootRelease` 均 `visible:0,fresh:0,terminal:0,missing:0`（trigger settle / settle / ladder）。
- 收卡后点会话仍弹同步遮罩：18:10:32Z、18:10:43Z `openDecision` 设计会话 `poolFresh:false, reason:"stale_stamp", outcome:"painted_after_fetch"`；18:10:39Z `entry tl ... c=0/8`（8 行可见、0 行有 filled 包）。
- 代码：`tStat()`（`lib/pages.js:2851`）遍历 `titleRowsOnScreen()` 时跳过 `noSyncIds.has(id)` 的行；`titleRowsOnScreen()`（`:3121`）只算 `expandedWsIds` 里的卡。用户设置 `workspacePrefs.hidden` 含 DS Bot 工作区 `e82b4128-6d03-41a9-9537-d1b7553ac30a`（BOT 会话所在，普通工作区里不显示、走单独 BOT 板块）与 `__ungrouped__`，`noSync` 含 DS Bot、work-session `b96c1cd7-6961-4bc3-9b9e-2e5a54b1a653`、`__ungrouped__` → 全部 BOT 行被 `noSyncIds` 跳过，不计入收卡门；主页首屏可见的正是 BOT 行 → `visible=0` → `visibleRowsReady()`（`tStat().m===0`）恒真 → 收卡门形同虚设。**根因是收卡门把普通工作区的 hidden/noSync 过滤套到了 BOT 板块上**；预载范围 `bootPreloadIds`（`:345`）本来就分两板块：BOT 板块（主 BOT 全量 + 房间/其他按 cap，`teamSessionIds` 豁免 hidden）与普通工作区板块（置顶 ∪ 24h 窗内最新行，受 hidden/noSync 约束），收卡门没有照这个分区走。
- 测试盲区：`test/sync-flow-ready.test.js:109` 把 `titleRowsOnScreen` 桩成 `()=>SUMMARY_ROWS`，真实 `titleRowsOnScreen/applyBootData/expandedWsIds/noSyncIds` 路径未测。
- 点入不满屏：`openSession` 先画 tail pack（可能只有最后一两条），再由 `ensureTranscriptFilled` 向上补，期间显示「正在加载更早的消息…」；收卡门只要求「有新鲜包」，不要求「够一屏」。
- 运行计时晚 1–2 秒：`paintInstantHistory`（`:3286`）调 `updateRunning(events)` 只从事件里的 `turn/start` 推 `agentRunning`；tail pack/首帧事件窗口不含当前 `turn/start` 时 `agentRunning=false`，要等后续 `session/page` 轮询带回 `turn/start` 才出现状态行。

## 判据（可机械核对）

1. **收卡门按板块分别计算，不跨板块套用设置**：页面分两个板块——BOT 板块（`bot:bot` / `bot:room` 卡）与普通工作区板块（含未分组）。两板块各自用自己板块的可见行集合与预载范围（与 `bootPreloadIds` 同一分区：BOT 板块 = 主 BOT 全量 + 房间/其他按 cap；普通工作区板块 = 置顶 ∪ 24h 窗内最新行，受 hidden/noSync 约束）。BOT 行的可见性与就绪只由 BOT 板块规则决定，**不得**受普通工作区的 hidden/noSync 设置影响（DS Bot 工作区在普通工作区里隐藏是板块隔离，不是 noSync 跳过）；普通工作区行仍按普通工作区规则，noSync 行不预载、不计入该板块收卡门。收卡门 = 各板块分别就绪的合取：任一板块有可见行未就绪就不放行；不得把两板块的行混在一个集合里用同一套过滤。`bootRelease` 诊断按板块分别报 visible/fresh/terminal/missing（或等价字段）；任一板块有可点行而该板块 visible=0 不得放行。收卡前每行须有新鲜尾巴（`tailArmedAt/tailReadyAt===rowStampOf`）或明确终态（`no-cursor/subagent/unknown`）。
2. **收卡门要求「够一屏」（按板块分别判定）**：每行尾巴必须能填满一屏或已到最早，否则继续补取，不释放主页（`visibleRowsReady`，`lib/pages.js:2856`；冷开铺行由 `ensureLandingRows` `:3052` 自愈）。现役口径：`qj`（`:2579`）判「严格超过一屏」，供 `fillScreen` 停手；收卡门与点入直进判定由 `screenFull`（`:2583`，取 `measureRows` 同一 `clientHeight×1.15` 阈值的等号 `measuredTotal>=measuredNeed`）或 `tailTopProven`（`:2584`，已到最早）承担，`poolFull`（`:3441`）与 `painted`（`:3443` 要求 `screenFull||tailTopProven`）沿用该门槛。点开任一可见行必须首帧满屏、无「正在加载更早的消息…」转圈、无「正在同步最新的消息」遮罩。`primeNextPage`（`:2942-2970`、`:3445`）仅在 `poolFull&&!painted` 窄分支触发：首帧不被补页挡住，rAF 后非阻塞补一页（一次打开至多一页），到达时仍在原页、仍未满屏且读者未滚动才落屏并锁滚动位置，`painted` 门槛未放宽。`8543fff3` 的 `tailHold/tailDrain`（`:2923-2925`）复用同一满屏口径：点入期间跨会话补页入队不发请求，满屏后串行排空。
3. **运行计时首帧即现**：点开正在运行的会话，首帧（与消息同帧）必须显示「深度求索中，用时 X ···」；`agentRunning` 与起点取自行状态（`row.running`/`descendantRunning`）或包内 turn 状态，不等后续轮询。
4. **过程卡时钟撤回**：`processCardHtml` 的 summary 不再输出 `.msg-clock`；删除 `.thinking summary .msg-clock` CSS 与相关测试；保留运行计时（判据 2）与更早行时钟（判据 4）。
5. **测试必须走真实路径**：`titleRowsOnScreen/applyBootData/noSyncIds/expandedWsIds` 不得桩掉；覆盖「用户同款设置（DS Bot 工作区 hidden+noSync + 8 BOT 行）冷开 → BOT 板块 visible=8、未补齐不放行」「普通工作区板块独立判定、其 noSync 行不拖累 BOT 板块」「任一板块 visible=0 且有可点行不放行」「满屏门槛」「运行中会话首帧带用时」。

## 验收场景（假桥 / 假时钟 / 假 DOM）

1. 用户同款设置：DS Bot 工作区在 hidden+noSync、8 个 BOT 行可见、尾巴只预载 0–2 行 → BOT 板块 `visible=8`、`missing>0`、主页不出现；补齐后收卡，`bootRelease` 的 BOT 板块 `visible=8`。普通工作区板块另用自己夹具独立验：其 noSync 行不计入、不拖累 BOT 板块；两板块任一未就绪都不放行。
2. 收卡后逐一点开 8 行：首帧满屏（无「正在加载更早的消息…」）、无 `#syncOverlay`、`poolFresh:true`。
3. 运行中会话（行 `running:true` 或包内含未闭合 turn）：点开首帧即出现 `.turn-status` 且文本含「深度求索中，用时」。
4. 过程卡：`processCardHtml` 输出不含 `.msg-clock`；CSS 无 `.thinking summary .msg-clock`；运行计时与更早行时钟测试仍绿。
5. 目标测试 + 全量 `npm test` 通过（2 条已知环境漂移豁免）；壳字节 zh/en 余量 ≥8000，不抬预算。

## 不做什么

- 不抬 `ASSET_BUDGET_BYTES` / `BOOT_PAYLOAD_CAP_BYTES` / `BOOT_PRELOAD_CAP`；不新增第二套缓存。
- 不恢复过程卡时钟；不改桌面端、不改宿主安装包。

## 验收结论（2026-12-25，Pixel 独立复核）

- commit `4241a98f`（父 `60ac0b06`），14 文件 `+536/−119`（pages.js +30/−31，新增 test/pocket-ready-gate.test.js 459 行）；已跟踪树干净，仅 `?? .agents/`，未 push、未重启宿主。
- 判据 1（分板块收卡）：`tStat()` 按 bot/ws 分别统计 visible/fresh/terminal/missing；`titleRowsOnScreen(bot)` 支持板块过滤，`noSyncIds` 只作用于普通工作区板块；`applyBootData` 展开集合改为 `if(w.botSection||!noSyncWsIds.has(id))`——BOT 卡不再被 noSync 收起；`bootRelease` 诊断带 `bot/ws` 分板块四格。
- 判据 2（满屏门槛）：`fillTail` 完成时对满屏或到最早的包记 `full=tailReadyAt`；`tStat` 在视口在场时要求 `h.full===st` 才算就绪；`poolFresh` 增加 `full` 条件，未满屏点开先补齐再上屏，不先画旧内容；新吸收的包不带 stale `full`（重新证明）。
- 判据 3（计时首帧）：`updateRunning` 读当前行 `running/descendantRunning` 与 `updatedAt`（`rw?.updatedAt>hostLatest` 时并入宿主钟），无 `turn/start` 事件也能首帧建起点显示用时；`runningElapsedMs` 同戳下限 `Math.max(1000,…)` 保持。
- 判据 4（过程卡时钟撤回）：`processSpanCode` 删除（grep 0 命中）、`.thinking summary .msg-clock` CSS 删除（grep 0 命中）；运行计时与更早行时钟保留。
- 读数（我重跑）：目标 10 文件 `142 tests / 142 pass / 0 fail`；全量 `2673 tests / 2669 pass / 2 fail / 2 skipped`（2 红为已知环境漂移 asar rc.5 vs rc.2）；壳字节 zh 余 **8023** / en 余 **8101**（≥8000，预算未改）。
- 新测试走真实 `titleRowsOnScreen/applyBootData/noSyncIds/expandedWsIds/tStat/requestVisibleTails/fillTail/openSession` 路径，覆盖用户同款设置（DS Bot 工作区 hidden+noSync + 8 BOT 行）BOT 板块 visible=8 未补齐不放行、普通工作区独立判定互不拖累、满屏门槛、分板块 bootRelease、首帧满屏无遮罩、运行中首帧「深度求索中，用时」。
- 生效条件：宿主重启后手机重开页面拿新壳。

## 真机回归（2026-12-25 07:56 重启后首开 07:58，`pocket.log` UTC 23:58:27Z 起）

- 装载已证：`asset /app.js bytes=273888 h=ac9b8fa15e23`、css `h=8715725aab8c`，与本地 `4241a98f` 现算一致；`doc url=/ ... boot=embedded visible=98 preload=8/8 requested=8`。
- 回归现场：**无任何 `bootRelease` 信标**（旧壳每次开页都有）；`entry tl ... c=0/8`（8 行可见、0 行有 filled 包——boot 尾包没落 `tailCache`）；4 个 BOT 会话（路由/治理/运维/设计）的 `session.history` 以约 1 秒一轮重复拉取 ≥90 秒，直到用户离开页面——收卡门没放行，补取在原地无限续走。
- 成因（代码可证）：`absorbTail` 每次吸收都先 `pack=trimTo(pack)`——把包裁回**恰好一屏**；`fillTail` 的满屏证明要求 `qj(...)` 为真，而 `qj` 判的是内容**严格超过**一屏（`measureRows(...) < messages.length`）。恰好一屏的包永远差一点 → `qj` 恒假；`fin.done` 只在拉到会话开头才真 → `full` 永远置不上 → 门永不放行、每轮扫描再起 `fillTail` → 无限循环。boot 尾包吸收走同一道证明，吸收后 `tailCache` 为空，即 `c=0/8`。
- 判据补条（随回归修复一并实现）：满屏裁定取自**本次拉取的实际结果**（`fillScreen` 因 `qj` 提前收束，或 `page.more!==true` 到顶、`acc.done`），记在包裁剪碰不到的位置（如 `tailCache` 条目独立字段），不得在「每次吸收都裁回一屏」的缓存上反复重证；裁剪保留量给 `qj` 留出可判真的余量（裁到一屏的包不得再被当作「必须重新证明满屏」的输入）；boot 尾包吸收后 `tailCache` 必须有包（`entry tl c` ≥ 预载数）。验收场景：裁回恰好一屏的包 + 会话还有更早内容 → 门照常放行；会话短于一屏 → 到顶放行；真机读数：`bootRelease` 出现、`entry tl c=8/8`、无 `session.history` 秒级重复流。

## 回归修复验收（2026-12-25，Pixel 独立复核）

- commit `da536614`（父 `4241a98f`），2 文件 `+141/−5`（`lib/pages.js` +7/−2，`test/pocket-ready-gate.test.js` +134/−3）；已跟踪树干净，仅 `?? .agents/`；未 push、未重启、未改桥侧与桌面端。
- `absorbTail`：不带 `seq` 的再吸收沿用已盖的 `tailArmedAt`（`const p=tailArmedAt[id];if(p>0)stamp=p;else{按事件 seq 回退}`），不再用事件 seq 重算把 armed 打出 `rowStampOf(asOfSeq)` 空间；`fillTail` 的 `force` 现场重建显式传 `seq:force?st:0`。
- `fillTail`：满屏裁定改判在吸收前未裁剪的积累 `ev` 上——`fin.done`（`page.more!==true` 到顶或 `acc.done`）或 `qj(visibleMessages(ev),box)`；结果写条目独立字段 `full`；`c.full===st` 后 `fillTail` 早退、`scan` 不再起补取。
- 新测试 3 条：①裁回恰好一屏的包 + 会话还有更早内容 → `c.full===asOfSeq`、`tailArmedAt.b0===asOfSeq`、`visibleRowsReady()===true`，放行后再扫 `tSeq` 不变不重拉；②会话短于一屏到顶 → `c.full===asOfSeq`、放行；③boot 尾包吸收后 `tailCache.size===4`、各 `filled===true && pack.length>0`、`armed/ready===asOfSeq`、`entry tl c=4/11`，补取一轮后仍 `4/11`。
- 读数（我重跑）：目标 5 文件 `38 tests / 38 pass / 0 fail`；全量 `2676 tests / 2672 pass / 2 fail / 2 skipped`（2 红为已知环境漂移 asar rc.5 vs rc.2）；壳字节 zh 余 **8035** / en 余 **8113**（较基线各净瘦 12 B，预算未改）。
- 生效条件：宿主重启后手机重开拿新壳（运行态应见 `/app.js bytes=273876`、新 sha12）。重启后核：`bootRelease` 出现且带 `bot/ws` 分板块四格、`entry tl c=8/8`、无 `session.history` 秒级重复流。

## 真机回归 2（2026-12-25 09:02 重启后，`da536614` 已装载）

- 装载已证：`asset /app.js bytes=273876 h=c46eb81ebab3`（与本地 `da536614` 现算一致）、css `h=8715725aab8c`。
- **场景 A（09:03:30 开页，`prewarm=yes`，`doc bytes=284769 sess=103 team=0`）**：`bootRelease` 出现且带 `bot/ws` 分板块字段——但 `visible:0,fresh:0,terminal:0,missing:0`，`bot` 与 `ws` 四格全 0，`trigger:"settle"`，`ms:216`；同一页 `first frame ... rows=8 verdict=painted ms=6051 team=0`，`entry tl ... c=0/0`。即**收卡门在列表尚未画出任何一行时就以 visible=0 放行**（216ms 放行、首行 6s 才出现），之后点会话虽 `poolFresh:true/fresh_painted`，但过渡页一闪而过、主页先空约 6 秒——用户 02:11 报的原病还在。且该次 boot 的 team 为空（BOT 板块未进 payload），BOT 行是在后续 fast boot 才出现的，收卡门当时并未把 BOT 板块计入。
- **场景 B（08:59:00 开页，宿主刚起：`doc bytes=208596 sess=0`，`boot bytes=187268 ms=118` 晚到）**：**无任何 `bootRelease`**；`entry tl ... c=0/8`；7 个会话（2ec2ca1c/5e6a6ab5/f052a240/05009c59/3f4f428a/16ea5b6f/b4109f87）`session.history` 连续 42 秒约 2.6 次/秒（共 122 次，每会话 6–25 次）直到页面隐藏——收卡门未放行、`fillTail` 凑屏不收敛。`fin.done` 未置真（会话长、hasMore 一直为真）且 `qj(...)` 未判真（或抛错被 measureRows 吞成 messages.length）。沙箱里 `measureRows/qj` 用桩，未覆盖真实布局。
- 判据补条（随本轮修复实现）：
  1. **未画出行不得放行**：`visibleRowsReady()/gR()` 必须以「列表已实际画出（`renderWorkspaces` 跑过且行数>0，或 payload 确实无行）」为前提；空 DOM 不是就绪。boot payload 缺 team/BOT 板块而应有 BOT 时，须等 fast boot 补齐再判；`team=0` 不得被当成「BOT 板块无需收卡」。
  2. **凑屏必须真收敛**：`fillTail` 的 `full` 判定在真机布局下必须可达（`qj` 依赖 `measureRows` 真测高，出错时 `measureRows` 返回 `messages.length` 会让 `qj` 恒假且静默）；对同一行同一戳的 `fillTail` 重试要有界（不出现 42 秒无休止 `session.history`），且每轮 `session.tails` 吸收后不无条件起 `fillTail`。
  3. 真机验收读数：`bootRelease` 出现时 `visible>0` 且等于屏上可点行数（含 BOT 板块）；`entry tl c` 等于已预载行数；无 42 秒级 `session.history` 重复流；放行时列表已画出，不再先空后补。

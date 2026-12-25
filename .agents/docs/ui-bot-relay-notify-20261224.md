# Pocket 完成推送判据：BOT 间工作回合不得算作回给用户

- 项目：`D:\defws\dsh-pocket-glide`
- 提出与验收：设计（Pixel），2026-12-24
- 基线：main `7b54eaeb92440a6aba44a220774659381e9f776d`（父 `12462596` + `f9b2ea67`）。运行中宿主 PID 10328，2026-12-24 13:22:36 启动，装载 main `12462596`；2026-12-24 14:10 起 main 为 `7b54eaeb`，两次提交的 `lib/bridge.js` 无差异。
- 状态：一审【通过】（独立只读审查 `review-ui-bot-relay-notify-20261224.md`，2026-12-24 15:24；无必改项，3 条非阻塞建议已并入本稿）。其后按用户 2026-12-24 追问补入 §3.3 的 DSBOT 独立约束与 §4.1 第 8 条（属用户 2026-11-25 既有立规的落地约束与验收补充，一审未覆盖这两段）。

## 一、用户报告

> 发现了一个BUG。就是BOT之间的对话完成，也会触发消息。这个你看好不好做，不好做就无所谓。

结论：是缺陷，可窄修。只用改 `lib/bridge.js` 的 Bot 回合门判定与对应测试，不碰页面、不碰预算。

## 二、已证事实（盘上可复核）

### 2.1 实际误发一条：14:38:27「运维」

`D:\AgentData\dsh\data\pocket\logs\pocket.log`（UTC，+8h 为东八区）：

- L280 `2026-12-24T06:38:27.508Z` `harness call … endpoint=session/list`；紧邻 `list read ids=1 host=1 rows=1 ms=330 bytes=1137`（事件路径判前收窄读一行）。
- L282 `06:38:27.536Z` `session/page`（本次 7 ms）。
- L283 `06:38:27.550Z` `session/page`（本次 13 ms）。
- L284 `06:38:27.987Z` `notify sent: clawbot ok message_id=7541754148628382344`。

会话归档 `D:\AgentData\dsh\data\sessions\--D-DSBOT--\session-28138957-5374-4c56-97d1-a0fe9ecfa38b\session.v4.jsonl.zstd`，标题「运维」，标准预设，delegationDepth 0：

- T4：turn/start seq 746、turn/end seq 782；其中 seq 760 是一条真实操作员输入：`user/message`，`surfaceOp=append`，`source.kind='user'`、`clientTimeZone='Asia/Shanghai'`。
- T5：turn/start seq 785（2026-12-24 14:24:59）、turn/end seq 987（14:38:26，`reason.kind=completed`）。触发输入是 seq 795：`user/message`，`source.kind='bot'`、`senderName='路由'`，正文以 `[Work #W170 from 路由 · reply closes work; call ask_back if blocked]` 开头。
- T5 整轮没有任何 `source.kind='user'` 且带 `clientTimeZone` 的 `user/message`。
- T5 按宿主口径计入消息数的 append `user/message` + `assistant/message` 共 32 条（其中 `user/message` 8 条，含 bot 触发与记忆/系统类注入；`assistant/message` 24 条）。

随后 14:39:14.419–.429（UTC `06:39:14.419–.429`，`pocket.log` L286–L289）路由会话（`session-480474e7-…`）因收到运维的 `[Work #W170 completed by 运维 …]` 完成回执而结束一轮，日志为 `notify skipped (bot turn did not reach the user): session-480474e7-e80a-4ef1-bfc3-0d38a1648d92`，没有推送。

同一日志里另外两次 `notify sent`（`06:37:12.727Z` message_id `7541753832331786760`、`06:48:23.761Z` message_id `7541756647561102088`）紧跟 `tunnel revived`，对应 `lib/bridge.js:4123-4132` 的隧道地址更新推送，不是完成通知。

### 2.2 代码路径

- 事件路径 `handleNotifySample`（`lib/bridge.js:4506-4553`）：判到 fire 后先 `fetchNotifyRow(sessionId)` 取新行，`fireCompletion`（`:4350-4384`）——Bot 会话进入 `botTurnReachedUser(item)`（`:4375`）；返回严格 `false` 才跳过，`true` 或 `null` 推送「已完成」或「出错了」。
- `botTurnReachedUser`（`lib/bridge.js:4915-4971`）：取 `throughSeq = item.projections.asOfSeq`；首请求 `{ address, throughSeq, maxMessages: TAIL_PAGE_MESSAGES, turnWindow: { minMessages: 1, minTurns: 1 } }`（`:4934-4936`，`TAIL_PAGE_MESSAGES = 24` 在 `:216`）；之后用 `beforeSeq` 向前翻（不再带 `turnWindow`）。
- 当前循环顺序（`:4948-4960`）：先对**整页**调用 `turnReachedUser(records)`（导出纯函数 `:823-837`：任一 `user/message` 的 `source.kind==='user'` 且 `clientTimeZone` 去空白非空即真），命中立刻 `return true`；没命中才扫描本页有没有 `turn/start`，有就 `reachedTurnStart=true` 退出，没有就继续往前翻。
- `:4929` 固定 `MAX_PAGES = 8`；`:4962` 以 `records.length < TAIL_PAGE_MESSAGES` 当作「本页太短、本轮已到头」。

### 2.3 宿主 `session/page` 的真实分页口径

读自运行安装的 `D:\DSH\resources\app.asar` 成员 `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` 的 `paginate(events, beforeSeq, maxMessages, throughSeq, turnWindow)`：

- 从 `end-1` 向旧扫；遇 `turn/start` 时先 `turns++`，只有在 `count >= turnWindow.minMessages && turns >= turnWindow.minTurns` 才把 `cut` 定在这个 `turn/start` 并停；
- 计数的消息只算 `MESSAGE_TYPES`（`user/message`、`assistant/message`）且 `isAppendSurfaceEvent`（`surfaceOp === 'append'`）；`count >= maxMessages` 时立刻把 `cut` 定在 `groupStart` 并停。
- 因此当本轮 append 消息数多于 `maxMessages` 时，**`maxMessages` 先截断**，第一页可以切在本轮中间、页内没有 `turn/start`；`turnWindow` 只在没被 `maxMessages` 截断时才会对齐到本轮起点。
- 回包 `records` 由 `pageRecords(events)` 包成 `{ type:'event', event }`，`event` 是耐久的 append 事件。

### 2.4 用真实归档按宿主 `paginate` 重放（确定性复现）

把 2.1 的归档解压重建为按 seq 索引的事件表，套用 2.3 的 `paginate`：

- 第 1 页：`throughSeq=987, maxMessages=24, turnWindow={minMessages:1,minTurns:1}` → `cut=820`，计数 24 条、`turns=0`，返回 168 条事件 seq 820..987（`assistant/message` 23 条 + `user/message` 1 条 + 工具/job/step 等）。页内无 `turn/start`，也没有合格操作员消息 → `turnReachedUser` 为假，`sawTurnStart` 为假，游标取最早 seq 820。
- 第 2 页：`throughSeq=987, maxMessages=24, beforeSeq=820`（不带 `turnWindow`）→ `cut=705`，计数 24 条，返回 115 条事件 seq 705..819。这一页同时包含：T4 的 `user/message` seq 760（`kind='user'`、`clientTimeZone='Asia/Shanghai'`）、T4 的 `turn/end` seq 782、T5 的 `turn/start` seq 785。
- 旧代码 `:4948` 先对整页做 `turnReachedUser`：命中 seq 760 立刻返回 `true`，根本没走到 T5 的边界判断 → `fireCompletion` 推送。这与日志里恰好两次 `session/page`、随后 0.4 秒 `notify sent` 完全吻合。

路由会话能跳过，是因为它的最后一段 Bot 触发回合较短：首请求在数到 24 条消息前先遇本轮 `turn/start`，被截到本轮起点，页内没有更早轮次的操作员消息，`turnReachedUser` 为假，随后 `sawTurnStart` 为真 → `false`。

### 2.5 同日真实回合对照（只读模拟）

读数来自活动目录，以下为 2026-12-24 15:10 前后（东八区）首次取证；15:20 前后审查独立复算仅计 `reason.kind === 'completed'` 得同方向结果。对象为 `D:\AgentData\dsh\data\sessions\**\session.v4.jsonl.zstd` 中归档 mtime ≥ 2026-12-24 13:00 的会话，取其内结束时间 ≥ 13:00 的轮次，用同一份宿主 `paginate` 重放旧门与新边界规则，并与「本轮 `turn/start` 之后确实存在 `kind='user'` 且带 `clientTimeZone` 的 `user/message`」对照。目录是活动的，读数含读数时刻前已落盘的全部轮次（各 `turn/end` 原因均计）：

- 全部 `turn/end` 共 55 轮：旧门返回 `true` 21 轮；按现行口径应为 `true` 的 19 轮；新边界规则返回 `true` 正好 19 轮。
- 只计 `reason.kind === 'completed'` 的 49 轮（审查独立复算）：旧门 `true` 16 轮；现行口径应 `true` 14 轮；新边界规则 `true` 14 轮。
- 两种口径下，旧门比现行口径多放的均为同样 2 轮纯 BOT 回合：① 运维 T5（14:24:59→14:38:26，`kind='bot'/路由`，`completed`，实际已推送）；② 路由旧段 `session-894965a5-…` T27（13:43:31→13:50:02，触发为 `kind='bot'/You` 的 `[Retry after a failed turn]`；`completed`；日志中未见这次推送的实际发送记录）。新边界规则下这两轮均变 `false`。
- 该模拟只评「回合门」的真假，不判断工作区白名单、手机在前台静音、判官计时与事件路径是否触达推送。

### 2.6 根因

1. `botTurnReachedUser` 翻页向前找本轮起点时，翻到的旧页可以整段落在上一轮；判定却先对整页问「有没有操作员说过话」，把上一轮的操作员消息当成这一轮回给用户的证据。
2. 同一个函数还有同类残余：固定 `MAX_PAGES=8` 且把「页数用尽仍未到本轮起点」落进 `null`（fail-open 照推）；超长纯 Bot 轮（append 消息数达到约 `24×8`）会再走成误推。另外用 `records.length < 24` 判断「页短」把事件数当成了消息数（宿主一页可带 100+ 条工具事件）。

## 三、修复判据（实现必须满足）

### 3.1 唯一口径

- 被判定的一轮 = `throughSeq` 所覆盖的最后一轮，即 seq ≤ `throughSeq` 的记录中**seq 最大的 `turn/start`** 及其后直到 `throughSeq` 的记录。
- 只有本轮内出现过真实操作员输入才算「回给用户」：`user/message` 且 `data.source.kind === 'user'` 且 `data.source.clientTimeZone` 是字符串、去空白非空。与 `turnReachedUser(records)` 现有单个事件的判据一致，不放宽、不收紧。
- 更早轮次的输入一律不计；`kind='bot'` 的派单/回执/转交/重试续跑（`[Retry after a failed turn]`）、`ds-bot-*` 记忆注入、`runtime-context`/`time-context`/`tool-jobs` 等均继续不计。

### 3.2 翻页与边界

- 首请求形状不变：`{ address, throughSeq, maxMessages: 24, turnWindow: { minMessages: 1, minTurns: 1 } }`；后续请求 `{ address, throughSeq, maxMessages: 24, beforeSeq: <上一页最早 seq> }`。`throughSeq` 缺失/非法或 `sessionId` 缺失仍返回 `null`。
- 每读一页，从新到旧找本页**seq 最大的 `turn/start`**（即回包记录从后往前遇到的第一个）：
  - 找到：它就是本轮起点。只对位于它之后（不含该 `turn/start`）的记录应用 `turnReachedUser`；找到合格 `user/message` → `true`；没有 → 立即 `false`，不再往前翻。该页边界之前的记录，哪怕含上一轮的真实操作员消息，一律不计。
  - 没找到：本页全部记录都还在本轮内，整页按 3.1 判；没命中就用本页最早 seq 继续往前翻。
- 结束条件：命中（`true`）；见到本轮 `turn/start` 判完（`false`）；读到历史起点仍无边界也没命中——仅当宿主说 `hasMore === false` 或最早 seq ≤ 0，且整轮记录均已读到——才返回 `false`。
- 取消固定 `MAX_PAGES` 造成的「轮中途 null 照推」：继续翻页直到见到本轮起点、读到历史起点或读取失败。防死循环：下一页游标必须严格小于上一页游标，否则停并按读取失败处理。
- 读取失败返回 `null`：抛错、`ok !== true`、`value.records` 非数组、空数组、或游标不前进，均不能判 `false`，也不能凭部分已读页判 `true`／`false`；只要尚未得出结论就返回 `null`（`fireCompletion` 只在严格 `=== false` 时跳过，故仍 fail-open 照推一次）。不把 fail-open 改成静默丢弃。其中「`records: []` 返回 `null`」与「游标不前进立即 `null`」是把旧行为收紧：旧实现对空数组记 `anyReadSuccess=true` 后因 `oldest<=0` 落到 `false`，游标卡住则耗尽 8 次后落 `null`；按本判据统一，需在 §4.1 第 6 条锁定回归。
- 不依赖 `records.length < 24` 之类的「页短」启发式判定到头；宿主回包是事件流，一页事件数不等于计数消息数。
- `turnReachedUser(records)` 纯函数可保持原样；边界裁剪由 `botTurnReachedUser` 负责。

### 3.3 不改的内容

- 只改 `lib/bridge.js`（`botTurnReachedUser` 一带）与测试；不改 `lib/pages.js`、`lib/index.js`、`lib/constants.js`，不新增依赖、不新增日志字段、不改文案与 UI，不涉及壳字节预算。
- **DSBOT 独立约束（用户 2026-11-25 立规，`D:\defws\AGENTS.md:49`）**：本次是 DSBOT 专属能力的修复，只在 Bot 专属命名门 `botTurnReachedUser` 内改；它在生产代码里的唯一调用点是 `fireCompletion` 的 `if (isBot)` 分支（`lib/bridge.js:4374-4378`），`isBot` 来自行上的 `projections.values.botName`。不得在普通会话的列表、渲染、读写或通知主干新增 DSBOT 判定、RPC、字段或请求；不改 `isBot` 识别、roster、`botNamesForSessions`、`stampBotNames`。DSBOT 不在（行上没有 `botName` 戳）时，本改动不执行、不发任何额外请求、不报错，普通会话完成通知与改动前完全一致。将来拆除 DSBOT 时，本改动随 `botTurnReachedUser` 及其 `isBot` 调用点一起摘除，不在普通会话链路留任何残线。
- 完成通知以外的三条推送（提问「待回答」、重试风暴「卡在重试」、隧道地址更新）语义不变；判官计时、事件驱动路径、工作区/隐藏/未分组/归档/无标题门、错误行报「出错了」均不变。
- 不碰宿主 `app.asar`、不调宿主参数；不在本次决定 `[Retry after a failed turn]` 这类程序化续跑回合今后是否该另立通知口径（现状按 3.1 不计，属既有口径）。

### 3.4 残留，已知不扩大范围

- 读取失败时仍 fail-open（沿用既有取舍：宁可推也不静默吞）。极端情况下服务端分页读失败仍可能误推纯 BOT 轮，这是已登记残留，不是这次要消除的确定性缺陷。
- 判的是 `item.projections.asOfSeq` 指向的最后一轮。事件路径判前会 `fetchNotifyRow` 取新行；若宿主行投影滞后到上一轮且仍未更新，可能仍判到旧轮。本次不改行新鲜度链路，实测未出现；如需处理另立。
- 取消固定 `MAX_PAGES` 的代价：翻页次数随本轮长度线性增长，约 `ceil(本轮 append 消息数 / 24)` 次 `session/page` RPC（宿主一页还可能夹带大量工具事件，单页字节可观）。这仅发生在完成通知触发时、不在手机首屏路径；无固定截断是为了不在轮中途把超长纯 BOT 轮当 `null` 放行。验收第 4 条需记录超长轮的实际页数/耗时读数。

## 四、验收

实现会话完成后需交回：实际 diff 文件清单、新增/修改的测试名、目标测试与全量 `npm test` 的真实读数、工作树状态。

### 4.1 必须新增的回归测试（假桥 + 假时钟 + 假 DOM 不限；至少覆盖）

1. **真实形状的跨页误判（核心回归）**：上一轮有合格操作员输入；当前轮为纯 BOT 触发（`kind='bot'`，无合格输入）且有 ≥25 条 append 消息。宿主分页按真实 `paginate` 规则执行：首请求在 24 条消息处切在本轮中间（返回页无 `turn/start`），第二页同时含上一轮的操作员消息与本轮 `turn/start`。断言 `botTurnReachedUser` 返回 `false`，经 `fireCompletion`/`settle` 不发送推送并记 `notify skipped (bot turn did not reach the user)`。该用例在旧实现下应得到 `true`（实现者可先在旧代码上验证再改）。
2. **同形状的真人回合**：同样的跨页结构，但本轮 `turn/start` 之后有合格操作员输入 → 返回 `true`，完成推送照发一次。
3. **同页跨边界**：单页内同时含上一轮合格操作员消息、上一轮 `turn/end`、本轮 `turn/start` 与本轮纯 BOT 记录 → `false`；若本轮边界后另有合格输入 → `true`。
4. **超长纯 BOT 轮**：本轮 append 消息数超过旧上限 `24×8`（如 200 条以上）且只有 `kind='bot'` 触发、上一轮有操作员消息 → `false`（不是 `null`、不推送）；同样长度的真人触发轮 → `true`。验证没有固定页数在轮中途把结果变成 `null` 照推。用例/回执记录所用假桥或回放中的 `session/page` 调用页数（或耗时）读数，作为线性代价的实测记录。
5. **零消息轮**：本轮只有 `turn/start`…`turn/end` 与工具/系统事件、无任何 append 消息，上一轮有操作员消息 → `false`。
6. **fail-open 保持**：`ok:false`、抛错、无 `records`、`records: []`、游标不前进时返回 `null`（不得 `false`），`fireCompletion` 照推且不记 skipped；多页中某页读失败不得拿已读部分下结论。其中空数组、游标不前进是相对旧实现的收紧项，需独立断言锁定。
7. 既有 `test/notify-bot-reply.test.js` 等通知测试全部保留并通过；若旧断言与新口径冲突，逐条说明原因，不得静默删断言。
8. **DSBOT 独立/可选挂载回归**：不提供 dsbot roster（行上无 `botName` 戳）时，普通会话的完成通知照常推送一次，且 `botTurnReachedUser` 不被调用、不产生 `session/page` 等额外请求、不报错。`lib/bridge.js` 的 diff 只落在 `botTurnReachedUser` 函数体内（允许其内部局部 helper），不得改 `fireCompletion` 的 `isBot` 判定、`turnReachedUser` 纯函数语义或任何通用分支；`test/notify-bot-reply.test.js` 既有普通会话用例（无 botName 行）须照样通过。

### 4.2 命令与实测

- 目标套件：至少覆盖 `test/notify-bot-reply.test.js`、`test/notify-page-presence.test.js`、`test/notify-judge.test.js`、`test/notify-event-driven.test.js`、`test/notify.test.js`、`test/session-list-share.test.js` 及新增测试；报告 tests/pass/fail/skip。
- 全量 `npm test`（PowerShell，`D:\defws\dsh-pocket-glide`）。已知环境漂移：`test/dsh-client-connection-fallback.test.js:293`、`:307` 两条因本机宿主 asar `0.3.0-rc.5` 与现网 profile `0.3.0-rc.2` 不一致而红，main 基线同样红，不作为本单失败，但如实列出；其他失败不得有。
- `git status`：提交只含 `lib/bridge.js` 与测试；`.agents/` 判据文档不提交、不改。

### 4.3 上线后核验（重启后由验收方执行）

- 重启后看 `pocket.log`：下一次纯 BOT 派单/回执轮结束时出现 `notify skipped (bot turn did not reach the user): <sessionId>`，同时段无对应 `notify sent`；真人触发回合结束时 `notify sent` 照旧。
- 以 `pocket.log` 的 `notify sent`/`skipped` 时间与 `sessions` 归档的 `turn/end`、`user/message.source` 对照判定，不凭主观是否收到。

## 五、审查入口

- 审查报告：`D:\defws\dsh-pocket-glide\.agents\docs\review-ui-bot-relay-notify-20261224.md`
- 审查范围：本判据的方向、事实与可执行性。承重事实按第二节列出的文件自行核对。

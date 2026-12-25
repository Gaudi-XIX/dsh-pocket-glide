# 审查报告：Pocket 完成推送判据：BOT 间工作回合不得算作回给用户

## 一、复述

这份判据针对用户报告的「BOT 之间的对话完成也会触发消息」，先把问题收窄为完成通知的 Bot 回合门，不碰页面、预算、宿主或其余三条推送。它主张的根因是：旧 `botTurnReachedUser` 在向前翻到本轮起点所在页时，先对整页调用 `turnReachedUser`，因此把同一页里上一轮的操作员消息误认作本轮回给用户的证据；同时列出固定 8 页、按事件数小于 24 判页尾两个同函数残余。方案是把判定限定为 `throughSeq` 覆盖的最后一轮，逐页只认该轮 `turn/start` 之后的合格 `user/message`，继续向前翻到边界或历史起点，取消固定页数，读取失败仍返回 `null` 由调用方 fail-open；验收要求真实分页形状的跨页、同页、超长轮、零消息轮与失败路径回归，并列明目标套件、全量测试、已知环境红项和上线后日志核验。

本次审的是判据文档，不是实现 diff，故只适用第一层意图、事实门禁，不追加第二层代码特化门禁，也不替代实现后的测试验收。承重事实已独立回读：

- **实际误发与时间线成立。** `D:\AgentData\dsh\data\pocket\logs\pocket.log:284` 逐字为 `notify sent: clawbot ok message_id=7541754148628382344`；紧邻的 `:280` 是 `endpoint=session/list`，`:281` 是 `list read ids=1 host=1 rows=1 ms=330 bytes=1137`，`:282`、`:283` 均是 `endpoint=session/page`。`:289` 另有 `notify skipped (bot turn did not reach the user): session-480474e7-e80a-4ef1-bfc3-0d38a1648d92`。UTC `06:38:27.987Z` 换算东八区为 `14:38:27.987`，与所报时刻吻合。
- **「运维」T4/T5 的归档原件成立。** 只读解压 `D:\AgentData\dsh\data\sessions\--D-DSBOT--\session-28138957-5374-4c56-97d1-a0fe9ecfa38b\session.v4.jsonl.zstd` 后（以下行号为解压后 1-based，事件 seq 保留在原文），第 762 行 seq 760 为 `user/message`，其 `data.source` 含 `"kind":"user"` 及 `"clientTimeZone":"Asia/Shanghai"`，`surfaceOp` 为 `"append"`；第 784、988 行分别是 `{"type":"turn/end","seq":782,...}`、`{"type":"turn/end","seq":987,"time":1798094306938,"data":{"turn":5,"reason":{"kind":"completed"}}}`；第 787 行是 `{"type":"turn/start","seq":785,"time":1798093499894,"data":{"turn":5}}`，第 797 行 seq 795 的 `user/message` 含 `"senderName":"路由"`、`"kind":"bot"`、`"form":"relay"`，正文开头逐字为 `[Work #W170 from 路由 · reply closes work; call ask_back if blocked]`。穷举 T5 的 8 条 `user/message`，来源为 `ds-bot-memory-recall`、`bot`、`runtime-context`、`ptc-mode`、`skill-catalog`、`time-context`、`dsh-mnemon`，没有 `kind='user'` 且带 `clientTimeZone` 的操作员消息；append 消息计数为 `user/message` 8、`assistant/message` 24，共 32。
- **旧门行为与所引行号成立。** `D:\defws\dsh-pocket-glide\lib\bridge.js:4948` 为 `if (turnReachedUser(records)) return true`，确实位于寻找 `turn/start` 的扫描 `:4951-4960` 之前；`:4929` 为 `const MAX_PAGES = 8`；`:4962` 为 `if (oldest <= 0 || page.value?.hasMore === false || records.length < TAIL_PAGE_MESSAGES) {`，随即在 `:4963-4964` 记作已到起点。`:216` 为 `const TAIL_PAGE_MESSAGES = 24`，`:833` 要求 `typeof source.clientTimeZone !== 'string' || source.clientTimeZone.trim().length === 0` 时跳过。`:4375` 仅在 `(await this.botTurnReachedUser(item)) === false` 时记 skipped 并返回，`null` 或 `true` 确实会继续推送。
- **宿主分页原件成立。** 从 `D:\DSH\resources\app.asar` 的成员 `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` 只读解码，`:1270-1275` 的 `turn/start` 分支只有 `count >= turnWindow.minMessages && turns >= turnWindow.minTurns` 才把 `cut` 定在轮起点；`:1277` 以 `MESSAGE_TYPES$1.has(event.type)` 与 `isAppendSurfaceEvent(event)` 过滤后才 `count++`，`:1284-1286` 为 `if (count >= maxMessages) { cut = SessionLogOffset(groupStart); break; }`。因此 `turnWindow` 不会在 `maxMessages` 已经命中后把页首重新对齐到本轮起点。`:1310-1312` 的 `pageRecords` 只是 `events.map(entryFor)`，而 `:1299-1303` 的 `entryFor` 返回 `{type:"event", event}`；`:1255-1261` 与 `:1291` 也确认返回事件流与 `hasMore: cut > 0`。
- **确定性复现成立。** 把上述归档按 seq 建表并逐行套用宿主 `paginate`：首请求得到 `cut=820`、168 条事件、24 条计数消息、`turns=0`、页内无合格操作员消息；第二页 `beforeSeq=820` 得到 `cut=705`、115 条事件、24 条计数消息，同时包含 T4 的合格输入 seq 760 与 T5 的 `turn/start` seq 785。旧门因此在第二页返回 `true` 并推送；按判据的边界规则只取 seq 785 之后记录，返回 `false`。这与日志的两次 `session/page`、随后 `notify sent` 及路由会话的 `notify skipped` 互相印证。

## 二、判定

【通过】

## 三、核心理由

用户报告的误发有真实发送日志与归档回合对应，根因由现役代码和宿主分页原件同时证实，拟定的边界规则直击「把上一轮操作员输入当成当前轮证据」这一根因，范围、残留与机械验收均已闭合，无阻塞放行的必改项。

## 四、发现清单

### 必改项（阻塞放行）

无。

### 建议项（不阻塞）

1. [位置: `D:\defws\dsh-pocket-glide\.agents\docs\ui-bot-relay-notify-20261224.md:64-68`] 活动归档的绝对计数缺少读数时刻与终止原因口径。原文写 `共 55 轮`、`旧门返回 true 21 轮；按现行口径应为 true 的 19 轮`、`新边界规则返回 true 的正好 19 轮`。审查时只读复算，仅计 `reason.kind === 'completed'` 得 49 轮，旧门 `true` 16 轮、现行口径应 `true` 14 轮、新边界规则 `true` 14 轮；多出的仍恰是被审件所指的运维 T5 与路由 `session-894965a5-…` T27 两轮，关键定性和新旧规则的判别力可复现。该目录的归档与轮次是活动的，审查期间仍有新回合结束，故不把不一致当作捏造；建议补记 as-of 时刻、说明是否把 `aborted/error/interrupted` 的 `turn/end` 也算「已完成」，或改用固定样本的读数。
2. [位置: `D:\defws\dsh-pocket-glide\.agents\docs\ui-bot-relay-notify-20261224.md:92`] 「读取失败照旧 `null`」把一处行为收紧说成了保持原样。原文列举 `抛错、ok !== true、value.records 非数组、空数组、或游标不前进`，但现役 `lib/bridge.js:4945-4946` 对 `records: []` 会先记 `anyReadSuccess = true`，随后 `:4962-4970` 因 `oldest <= 0` 置 `reachedTurnStart = true` 并返回 `false`，并非 `null`；游标卡住也只是耗尽 8 次后落到 `null`。§4.1 第 6 条已明确要求这些情形返回 `null`，所以实现口径不冲突，但建议把「照旧」改成「读取失败返回 `null`；其中空数组、游标不前进由旧行为收紧，需锁定回归」，免得被理解为兼容旧测试。
3. [位置: `D:\defws\dsh-pocket-glide\.agents\docs\ui-bot-relay-notify-20261224.md:91`、`:116`] 取消固定 `MAX_PAGES` 后，翻页次数随纯 BOT 轮的长度线性增长；验收目前只给到 `如 200 条以上`，能证明越过旧 `24×8` 上限，但未记录极长轮的调用量或耗时。建议在不恢复固定截断的前提下补一条页数/调用数或耗时读数，并在 §3.4 的残留与代价里写明最坏情况；这是运行成本透明度建议，不影响放行。

# bot-part-aggregation-20261206：BOT 与 part 的聚合口径

作者：apply implementer（change `2026-12-06-fix-pocket-bot-part-continuity`），2026-12-06。
配合 `docs/ui-pocket-part-continuity-20261206.md`（现象与 V1/V2 视觉判据）与 change 的 `design.md`（R1–R7 / D1–D8）。

## BOT 与 part 的聚合口径

DS Bot 把一个 BOT 的长期对话切成多个 session（part）。宿主 `session.list` 每个 part 各占一行，行上带
`projections.values.botName`。页面要的是「一个 BOT 一行」，所以 `lib/pages.js` 的 `mergeBotParts`
把同 `botName` 的行并成一条，并只让存活行携带下列四个聚合键：

| 键 | 含义 | 写入规则 |
| --- | --- | --- |
| `partSessionIds` | 该 BOT 在 `session.list` 里出现的全部 part sessionId | 升序去重 |
| `botLastMessageAt` | 全部 part 里「已知消息钟」的最大值 | 无任一 part 已知时为 `0` |
| `botClockKnown` | 是否存在至少一个已知消息钟 | 布尔 |
| `botUpdatedAt` | 存活行自身的 `updatedAt` | 原值，不被覆盖 |

「已知消息钟」的来源只有一处：`absorbTail` 拿到 `session.tails` 的 `lastMessageAt` 时写模块级
`partClock`（`Map<sessionId,{at,known}>`）。渲染前由 `withPartClocks` 把钟合进 `sessionSummaries`
的行，只新增 `partLastMessageAt`/`partClockKnown`，**不覆盖宿主 `updatedAt`**。取不到 tail 的 part
就是「未知」，未知不回退成 0，走 legacy 判据。

### 可达域（D8 / C1 作用域）

BOT 行的「所有 part」＝宿主 `session.list` 列出的该 BOT 行集合，不是 `bot.team` 列出的全部段。
`bot.team` 在现网能列出 142 段，但其中只有 `session.list` 里那些行有 `session.tails` 数据源；
其余段取不到 tail，聚合里按未知处理，实现也不按 142 段声称覆盖。

### 行时间与排序（R6，逐格）

`botRowClock(row)` 只在行带 `partSessionIds` 且 `botClockKnown===true` 时给值，四格：

1. 有已知钟且 `botLastMessageAt > 0` → 用它（`lastMessageAtOf`/`sortAtOf` 直接返回）；
2. 有已知钟但最大值为 `0` → 返回 `0`，压掉 `updatedAt`，不让空 part 的更新时间冒充「刚有消息」；
3. 无已知钟 → `null`，回退 legacy `max(lastMessageAtOf, updatedAt)`；
4. 非 BOT 行（无 `partSessionIds`）→ 原逻辑逐字不变。

### 未读（R6 未读侧）

`isSessionUnread`/`isNoticeUnread` 对 BOT 行逐 part 比较：每个 part 用它自己的消息钟与它在
`UNREAD_OPEN_KEY` 账本里的 `openedAt` 比，任一 part 未读则整行未读；`openedAt` 仍按 sessionId 存，
没有新增持久化键。任取不到钟的 part 不参与判定。

### 预载（R3）

`botStage` 的 `put()` 分支在该行带 `partSessionIds` 时，把这些 id 一并 push 进 `ids.main`（去重）；
`bootPreloadIds` 本体与 cap / 24h 窗口判据不动，主 BOT 仍不占 cap。不变量：预载 id ⊆ `session.list`
行 ∪ `bot.team` 主段。

### 首帧与翻页（R4 / R5）

- 跨 BOT 隔离只剩三条 provenance 守卫（无 provenance / provenance-miss / 名单外整批拒收），
  同 BOT 姊妹 part 的 item 因此放行；隔离职责在「名单成员判定」这一条，不在「每条 item 的 sessionId 必须等于当前 part」。
- 当前 part 无可用 pack 时，`paintInstantSession` 从行 `partSessionIds` 里取 `partLastMessageAt`
  最大的姊妹 part（并列按 sessionId 字典序）再查 `tailCache`；画入的 seq 记进 `instantPrior`，
  后续 `fetchEarlierPage` 在 concat 前过滤同一 seq，避免首帧与翻页各画一遍。
- `openSession` 的 painted 判据不放松：仍要求 `#messages` 里真有 `.message`。

### 已读清除（R7）

`partShown` 只登记「真的进过 feed」的 part：①首帧画入的姊妹包；②`fetchEarlierPage` 接受页里带
`sessionId` 的 item；③当前 part 自身。底部帧打点对 `partShown` 每个 id 复用同一个
`noteSessionOpened` 与同一个 `readerAway` 门、同一单调 max；未进 feed 的 part 不登记、不打点，
所以「别的 part 的消息」不会把整行误清成已读。`resetEarlierParts` 同时清 `partShown` 与 `instantPrior`。

## 装载状态（截至 2026-12-06 14:04）

源码已改，**运行态仍是宿主缓存的旧壳**：活网桥 `GET /sw.js` 首行常量仍是
`const V='pocket-2596dda59e16'`，磁盘按 `mobilePageAssets({locale:'zh'})` 现算的摘要
（css+\0+js 的 sha256 前 12 位）为 `de4482bab10c`，两值不等 ⇒ 本次改动**未装载**，
待宿主重启后复验。改动前后的量测用离线 harness 同桩对照，读数见 change 的
`evidence/after-rpc-harness-*.json` 与 `evidence/before-*`。

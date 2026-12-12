# pocket 判屏与归属闸（架构面）

> 承载：屏高由哪一侧判、BOT 独有能力的归属闸落在哪一侧。读数与时点值不写在这里（见 `docs/pocket-perf.md`）。
> 出处：change `2026-12-12-merge-doc-pocket-docs-copy` 的 T2.1 / T2.2；成员卡 `2026-12-11-docs-pocket-shell-bytes-code-only` 与 `2026-12-08-doc-pocket-dsbot-ownership-gate` 的证据锚（`planning-context.md` 的 `materialized:evidence-anchor` 块）。
> 文中行号均为 2026-12-12 本机实测（`ops_grep lib/pages.js`、`lib/bridge.js`），符号名带行号即锚，行号漂移时以符号名重新定位。

## 判屏：屏高只在页侧判，桥不返回屏高估计

判屏只有一处，在页内脚本里，随文档下发到手机浏览器执行。两个函数承担全部职责：

- `fillScreen`（`lib/pages.js:2565`）：`async function fillScreen(load,merge,box)`，最多 8 轮；每轮先问 `qj(acc,box)` 这屏占满没有，没满就 `await load(acc)` 再取一页，取不到页、条数不增（`acc.length===was`）或页不再有更早（`page.more!==true`）即停。要几页由页侧按真实视口决定。
- `trimTo`（`lib/pages.js:2566`）：`function trimTo(pack)`，先用 `measureRows` 量出这屏能放几行，再把包裁到刚好放得下——`n>=rows.length?pack:pack.slice(rows.length-n)`。

量屏的两处读数都在页侧：`qj`（`lib/pages.js:2598`）量 `$('messages').clientHeight`（取不到时退 `window.innerHeight`）；`measureRows`（`lib/pages.js:2564`）按 `box.clientHeight*1.15` 折行数。

调用点也只有两处，都只调 `fillScreen`、不自己算屏高：`ensureTranscriptFilled`（`lib/pages.js:2599`）与 `run`（`lib/pages.js:2953`）。

桥侧不返回屏高估计：`bot.earlier` 的入参只有 `sessionId` 与 `cursor` 两个字段（`lib/bridge.js:10110`–`10115`），不接收视口尺寸；返回的是显示条目页加「还有更早」的意思（页侧用 `page.more` 读，`lib/pages.js:2565`），没有任何 height / viewport 字段。所以桥既拿不到、也不需要知道手机屏有多高。

可复用判据：**判断屏幕是否占满、还要不要续页、尾屏怎么裁，只在页侧 `fillScreen` + `trimTo`**。新增这类逻辑时量屏高必须在页侧，不要给桥加屏高参数，也不要在桥侧估算。

## 归属闸：页侧判定入口 + 桥附 provenance，桥侧不发归属拒绝

闸门由两个页侧函数构成：

- `sessionOwnership`（`lib/pages.js:235`）：`export function sessionOwnership(input)`，纯函数，按 `{sessionId, team, summaries}` 判这条会话属于谁（`kind`）。它随页内脚本一起下发——`lib/pages.js:1526` 处直接 `sessionOwnership.toString()` 内联进页。
- `earlierBotSession`（`lib/pages.js:2556`）：包一层判定，内部调 `sessionOwnership({sessionId, team, summaries})`，只认 `kind` 为 BOT 的那一种。

闸门生效的位置：`startEarlierParts`（`lib/pages.js:2562`）在开屏时算一次 `earlierBotOwned = earlierBotSession(activeSession)`；`fetchEarlierPage`（`lib/pages.js:2552`）第一句就是 `if(!earlierBotOwned||!earlierBotSession(activeSession))return false` —— 不是 BOT 会话，更早分段的请求根本不发。

页侧还有第二层守卫，防跨 BOT 串号（2026-11-25）：`fetchEarlierPage`（`lib/pages.js:2552`）拿到 `bot.earlier` 的返回后，按桥附带的 `provenance.partSessionIds`（该 BOT 名下全部会话号）做三道整批拒收——没有 provenance、请求号不在名单里、或批内出现名单外的 `sessionId`，一律 `return false`（页内注释原文见 `lib/pages.js:2552`）；`probeEarlierParts`（`lib/pages.js:2561`）的三条同款守卫，探测批同样要能证明归属。

桥侧 `bot.earlier` 不发归属拒绝，只附 provenance：处理器（`lib/bridge.js:10104`–`10130`）只校验 `sessionId` 是非空字符串（`:10111`）、`cursor` 合法（`:10114`），然后 `invokeBotEndpoint('earlier', { sessionId, cursor })`（`:10120`）；全程没有调用 `sessionOwnership`，也没有任何等价判定。它做的唯一归属相关动作是在返回里挂 provenance——`botProvenanceForSession(sessionId)` 写进 `value.provenance`（`lib/bridge.js:10126`–`10127`），旁边注释明写「the page rejects any earlier batch whose value carries no partSessionIds」（`:10121`–`10123`）。所以桥侧无归属校验属既有违规，不是可依赖的既有保证。

可复用判据：**BOT 独有能力的归属判定入口在页侧 `sessionOwnership` + `earlierBotSession`；页侧另有基于桥 provenance 的拒收守卫（`lib/pages.js:2552`）；桥侧 `bot.earlier` 不发归属拒绝、只附 provenance，无归属校验属既有违规。新增 BOT 独有能力时必须在页侧自己加闸（判定入口，必要时再加 provenance 类守卫），不得默认桥侧有闸。**

## 现行名与已删名

- `fillScreen` 是唯一现行名（`lib/pages.js:2565`，调用点 `:2599`、`:2953`）。
- `fitTailToScreen` 已随符号删除，`lib/` 下 0 命中。`test/boot-handoff-stream.test.js:111` 的注释残名已在本卡 T4.1 改成 `fillScreen` 表述，目标写域内 0 命中；`test/layout-fit.test.js:6` 的注释与 `:44` 的 legacy 正则仍留字面量（本卡写域外，保留）。
- `lib/pages.js:2878` 是 `absorbTail`，与判屏、归属四个符号都无关，不要当锚引用。

## 锚表（2026-12-12 实测）

| 符号 | 实测行号 | 作用 |
|---|---|---|
| `sessionOwnership` | `lib/pages.js:235` | 归属判定纯函数，随页内脚本内联下发（`:1526`） |
| `earlierBotSession` | `lib/pages.js:2556` | 包一层，判是否 BOT 会话 |
| `earlierBotOwned` 计算点 | `lib/pages.js:2562` | 开屏时算一次归属 |
| `fetchEarlierPage` 闸 | `lib/pages.js:2552` | 归属判定 + 三道 provenance 整批拒收 |
| `fillScreen` | `lib/pages.js:2565` | 判屏续页，最多 8 轮 |
| `trimTo` | `lib/pages.js:2566` | 尾屏裁到尾页放得下 |
| `qj` / `measureRows` | `lib/pages.js:2598` / `:2564` | 页侧量屏高 |
| `stripAssetComments` | `lib/pages.js:1139` | 壳字节计量口径的剥注释函数（读数见 `docs/pocket-perf.md`） |
| provenance 守卫 | `lib/pages.js:2552` / `:2561` | 防跨 BOT 串号，名单外整批拒收 |
| `bot.earlier` 处理器 | `lib/bridge.js:10104`–`10130` | 只校验参数 + 附 provenance，不发归属拒绝 |

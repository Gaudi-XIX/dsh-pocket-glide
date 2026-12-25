# UI 判据：Pocket 会话同步遮罩的有界失败态

- 日期：2026-12-24
- 项目：`D:\defws\dsh-pocket-glide`
- 状态：已过独立审查（2026-12-24 二审【通过】，无必改项；2 条建议已纳入口径）
- 视觉契约：沿用现有 [PRODUCT.md](../../PRODUCT.md)、[DESIGN.md](../../DESIGN.md)，不新增视觉样式、文案体系与设置项。

## 用户原话与事实基线

原话（08:48）：「并且刚刚还出现了，你看按道理讲绝对不会出现这种问题的吧？就是点击对话了，还提示同步消息，按理讲就不应该有这种事情了」

只读取证回执（`session-bd544b5a-8d43-43a8-aa55-37007aaccf3d`）已证：

- 08:29:22 是 SPA 内的会话遮罩 `#syncOverlay`，由 `showSyncOverlayFor(id)` 触发（`lib/pages.js:3290-3294`），不是整页 `boot=syncing`；08:26:54–08:37:33 之间没有第二次文档加载或首帧诊断。
- 触发条件在 `lib/pages.js:3340-3359`：只有 `poolFresh && !sessionBlank && paintInstantSession()` 且 `#messages` 内确有 `.message` 才 `painted=true`；随后 `if(painted||sessionBlank)hideSyncOverlay();else showSyncOverlayFor(id)`（`:3345`），而 `showSyncOverlayFor(id)` 只在 `activeSession===id&&transcriptOwner!==id` 时显示（`:3294`）。否则先显示遮罩，再等 `session.tails` / `fillTail`。服务端日志无法证明当时 `poolHit/poolFresh`，只能确定没有走直接绘制。
- 遮罩一直不收，是宿主长尾：08:29:40 `session/prompt` 耗尽 30 秒传输超时（`lib/bridge.js:12610-12639`），08:30:11–12 多条 `session/list`、`session.history` 30 秒超时，同时另有 1.9 秒与 14.857 秒的成功读取；事故前后 `list read` 有 27.653／33.235 秒。旧 Cloudflare 隧道 `prepare-otherwise-winter-lesson.trycloudflare.com` 同时有 15 秒探活超时，不能单独解释宿主侧耗时。
- 现网已有 5/15/20 秒阶梯（`lib/pages.js:1798-1799`、`3297-3300`、`3389-3391`），但它只改 `#messages` 里的 `.boot-step-label` 与重试块，不触及 `#syncOverlay`；遮罩文案一直停在 `L.syncingMessages`（`lib/pages.js:1770`、`3289`），用户看不到阶梯与重试入口。
- 更早的退出路径：`armSkeletonWatchdog` 发现 `#messages` 已有 `.message:not(.earlier-msg)` 就 `return`（`lib/pages.js:3391`）；`transcriptSlotLabel` 在 `transcriptHasContent()` 时直接 return（`:3300`）；`openSession` 的 `finally` 只在 `entryToken===kr` 时 `hideSyncOverlay()`（`:3379`）；`paintMessages` 写 `#messages` 时把 `transcriptOwner` 置为 `activeSession`（`:2530`）。四者叠加存在「已有消息但遮罩仍在」的时序缺口（一审必改项），下列判据把它列为必须闭合的不变量。

## 判据（可机械核对）

1. **快路径不变、不放宽**：现役直进门槛为 `poolFull` 且 `screenFull(visibleMessages(windowEvents()))||tailTopProven(id,poolStamp)`（`lib/pages.js:3441-3443`），即 `poolHit && poolFresh && (!tvp()||tv.full===poolStamp)` 且 `!sessionBlank && paintInstantSession()` 产生 `.message` 并证满屏或到最早时，点开到出消息零 RPC、不出现 `#syncOverlay`，原因码 `fresh_painted`。`poolFresh` 真而 `poolFull` 假（新鲜包尚未证满屏）时 `reason=pack_not_full`；`primeNextPage` 仅在 `poolFull&&!painted` 窄分支首帧后至多非阻塞补一页并锁滚动位置（一次打开至多一页），不放宽 `painted` 门槛。不得放宽 `tailReadyAt[id] === rowStampOf(summary)`（`lib/pages.js:3440`）与满屏门槛换秒开，也不得把旧包/旧值先画上屏（用户 2026-12-09 判据：凡影响用户所见所感的旧值不许上屏）。
2. **遮罩与内容状态一致（无条件不变量）**：`#messages` 一旦出现可见消息（`.message:not(.earlier-msg)`）或 `transcriptHasContent()` 为真，`#syncOverlay` 必须立即收起（`hidden===true`），不等任何计时器、不受 `entryToken===kr` 重入门限制、不依赖 `transcriptOwner!==id` 守卫。落地要求：收起动作挂在每次消息绘制成功后的统一点（如 `paintMessages` 写入 `#messages` 之后、`paintInstantSession` / `paintInstantHistory` 成功之后），不只手挂在 `openSession` 的 `finally`；`armSkeletonWatchdog` 因已有内容提前 return 前同样确保遮罩已收起；`showSyncOverlay()` / `showSyncOverlayFor(id)` 显示前同样以 `transcriptHasContent()`（且 `#messages` 无 `.message:not(.earlier-msg)`）为门，已有内容时不得重显遮罩。重入时序（入口 `:3345` 已显示遮罩 → 消息先上屏、`transcriptOwner` 变 `id` → 会话重入使 `kr` 递增 → 旧入口 `finally` 因 `entryToken!==kr` 跳过 `hideSyncOverlay` → 新入口 `showSyncOverlayFor(id)` 因 `transcriptOwner===id` 不重画也不收起 → watchdog 与阶梯因内容已存在 return）下，遮罩必须已收起。
3. **等待阶梯作用于遮罩本身（只在无内容时推进）**：复用 `armSkeletonWatchdog` 的 5/15/20 秒自链（`lib/pages.js:1798-1799`、`3389-3391`），不另开计时器。`#messages` 仍无可见消息时：15 秒（`attempt===2`）把 `#syncOverlay` 的 `.boot-step-label` 同步换成 `L.slowSyncing`；20 秒（`attempt>=3`）收起 `#syncOverlay`，露出 `#messages` 中已由 `transcriptSlotLabel` 写入的 `.loading-failed` 与「重试」按钮（`L.loadFailed` / `L.tunnelGone` + `L.retry`）。一旦 `#messages` 有内容，按第 2 条立即收遮罩，15/20 秒阶梯不得再覆盖消息。超时只用于呈现既有「请重试」档，不替用户决定「等够了」；点重试沿用现网 `[data-reload]` 路径（`lib/pages.js:3716`：清错、`armSkeletonWatchdog(activeSession)`、`loadHistory(true,true)`），不重新盖 `#syncOverlay`，除非再次进入会话入口。
4. **不无限等待、不无限重试（上限沿用现网常量，写死并断言）**：
   - 自续上限：`armSkeletonWatchdog` 的 `if(attempt>3)return`（`lib/pages.js:3389`），即 5/10/15/20 秒四个拍点，20 秒出重试块后不再自续；
   - 单会话取数单飞：`fillTail` 用 `jn` Map 按会话 id 复用同一在跑 Promise（`lib/pages.js:2902-2906`）；`loadHistory` 用 `hJob` / `hKey` 复用同一在跑 job（`:3399`）；不得新增绕过这两者的并发取数；
   - RPC 超时：`RPC_TIMEOUT_MS=12000`、`RPC_SLOW_TIMEOUT_MS=180000`（`lib/pages.js:1797`），不改；
   - 隧道地址失效时沿用既有 `L.tunnelGone` 原因与出路文案，不用普通「消息没能加载出来」顶替。
5. **视觉零新增**：不新增徽标、图标、颜色、进度条、新文案或设置项；过渡层与失败态全部复用现有 `.boot-steps`、`.loading-failed`、`.older-row` 样式与既有文案。
6. **可观测性（原因码封闭枚举）**：在现有客户端诊断里加一次 `openDecision` 记录，至少含 sessionId、`poolHit/poolFresh/poolFull/poolStamp/tailReadyAt`、包内事件数、绘制结果；`reason` 只取五个值之一（2026-12-26 对齐：现役 `lib/pages.js:3444` 因 `99b6a58` 拆 `poolFresh`/`poolFull` 而补入 `pack_not_full`；`openDecision` 另记 `poolFull`）：`fresh_painted`（`poolFull && !sessionBlank && paintInstantSession()` 产生 `.message`，现另要求 `screenFull||tailTopProven`）、`no_pool`（`!poolHit`）、`stale_stamp`（`poolHit` 但 `poolFresh` 假：`poolStamp<=0` 或 `tailReadyAt[id]!==poolStamp`）、`pack_not_full`（`poolFresh` 真但 `poolFull` 假：新鲜包尚未证满屏）、`blank_pack`（`poolFull` 真但 `sessionBlank` 或未画出 `.message`）；`outcome` 只取三个值之一：`painted_first`、`painted_after_fetch`、`timeout_retry`（20 秒重试块出现）。桥对宿主的调用记录 `received/forwardStart/firstByte/end/queueMs/abort` 及同一 traceId。诊断不改用户可见文案。
7. **预算不变**：不抬 `ASSET_BUDGET_BYTES`（2026-12-26 对齐后的现值 337000；`test/mobile-assets.test.js:1252,1264`；硬底余量 8000 不得下调，抬线须走 WP1 路径③留台账）。

## 验收场景（假桥注入）

1. `poolFull && (screenFull(visibleMessages(windowEvents()))||tailTopProven(id,poolStamp))` 且包内确有可见消息：点击到出现消息零 RPC，`#syncOverlay` 始终 `hidden===true`，`reason=fresh_painted`、`outcome=painted_first`。若 `poolFresh` 真而 `poolFull` 假，判 `reason=pack_not_full` 且首帧不被补页挡住、至多一页非阻塞补齐，不判快路径失败。
2. 无命中、stamp 失配、包内仅系统记录：分别只落 `reason=no_pool`、`stale_stamp`、`blank_pack`，各只有一个值；不出现旧内容。经补齐上屏时断言 `outcome=painted_after_fetch` 且 `#syncOverlay` 已收起。
3. **消息上屏后重入**：注入首屏消息上屏（`#messages` 已有 `.message`）后立即触发同一会话重入（使 `kr` 递增），断言 `#syncOverlay.hidden===true`、`transcriptOwner===id`；再推进假时钟到 15 秒、20 秒，断言阶梯没有把 `.boot-step-label` / `.loading-failed` 写进 `#messages`、消息节点未被覆盖。另注入 `transcriptHasContent()` 已为真且 `transcriptOwner!==id` 时调用 `showSyncOverlayFor(id)` 的分支，断言遮罩仍保持 `hidden===true`（不被重显）。
4. `session.tails` / `session.history` 永不返回且无内容：假时钟 15 秒时 `#syncOverlay` 内 `.boot-step-label` 变为 `L.slowSyncing`；20 秒时 `#syncOverlay.hidden===true` 且 `#messages` 出现唯一 `.loading-failed` 与 `[data-reload]` 重试按钮；`outcome=timeout_retry`；点重试后 `session.history` 同时未决数仍 ≤ 1、不重盖 `#syncOverlay`——旧 job 已结束时恰好发出 1 次新请求，未结束时复用同一 job（不新增请求）。全过程中假桥计数：`session.history` 同时未决数 ≤ 1，骨架自续不超过 4 个拍点（20 秒后停）。
5. 隧道地址失效：20 秒失败态文案为 `L.tunnelGone` + `L.retry`。
6. 目标测试：新增用例（同步遮罩 / 打开判定）+ 既有 `test/transcript-slot.test.js`、`test/mobile-assets.test.js` 通过；`npm test` 全量通过；壳字节 zh/en 余量均 ≥ 8000，预算常量不变。

## 不做什么

- 不放宽水印校验、不用旧缓存顶屏、不新增缓存层级。
- 不把修法只绑在 `openSession` 的 `finally` 或 watchdog 20 秒拍点上；不另开计时器。
- 不把宿主长尾当成页面问题一笔带过：页面修完只证明「用户不再被无限遮罩困住」，宿主 30 秒超时的内部堵点当前拿不准，另查，不声称已修。
- 不改通知、工作区默认折叠、排序等其它行为。

## 独立审查

报告：`D:\defws\dsh-pocket-glide\.agents\docs\review-ui-sync-overlay-bounded-20261224.md`。

- 一审（2026-12-24，`session-29b2f3a9-1154-41e5-b26b-7b55bea80f99`）：【退回修改】，1 条必改、3 条建议。
  - 必改（已纳入判据 2、3 与验收 3）：原判据 2 把收遮罩绑在 watchdog 跑满 20 秒；现网 `armSkeletonWatchdog` 见已有内容提前 return（`lib/pages.js:3391`）、`transcriptSlotLabel` 见内容直接 return（`:3300`）、`openSession` 的 `finally` 受 `entryToken===kr` 限制（`:3379`）、`showSyncOverlayFor` 受 `transcriptOwner!==id` 限制（`:3294`），存在「消息已上屏但遮罩永久残留」时序。已改为无条件不变量并加注入场景 3。
  - 建议 1（已纳入判据 4、验收 4、6）：写死上限与落点（`attempt>3`、`jn` Map、`hJob/hKey`、`RPC_TIMEOUT_MS` / `RPC_SLOW_TIMEOUT_MS`），点名目标测试与 `npm test`。
  - 建议 2（已纳入判据 6）：原因码封闭为 `fresh_painted` / `no_pool` / `stale_stamp` / `blank_pack`，结果封闭为 `painted_first` / `painted_after_fetch` / `timeout_retry`。
- **状态注记（2026-12-26 对齐）**：原因码封闭枚举已由 99b6a58 扩为五值（补 `pack_not_full`），直进门槛由 `poolFresh` 收紧为 `poolFull` 且 `screenFull||tailTopProven`，见本文件判据 1 与 `ui-pocket-ready-gate-20261225.md` 判据 2。本段为一审当时留痕，保留作历史。
  - 建议 3（已纳入事实基线与判据 3）：补准 `:3345` 的 `if(painted||sessionBlank)hideSyncOverlay();else showSyncOverlayFor(id)` 与 `:3294` 守卫；删去「除非用户点重试重新盖遮罩」，改为点重试走现网 `[data-reload]`、不重盖遮罩。
- 二审（2026-12-24，同一会话）：【通过】，无必改项；2 条非阻塞建议已纳入判据 2 与验收 2、3、4：① 判据 2 增加显示入口同样以 `transcriptHasContent()` 为门（`showSyncOverlay` / `showSyncOverlayFor` 不得在已有内容时重显），验收 3 覆盖该分支；② 验收 4 改为分支条件式断言（旧 job 未结束时重试复用同一 job、不新增请求），验收 2 补 `outcome=painted_after_fetch` 断言。

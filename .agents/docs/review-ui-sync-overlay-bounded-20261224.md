# 审查报告：UI 判据：Pocket 会话同步遮罩的有界失败态（二审）

## 一、复述

修订稿保留一审方向：快路径不放宽水印校验、`#syncOverlay` 复用 `armSkeletonWatchdog` 5/15/20 秒自链、视觉零新增、预算不变、不声称宿主 30 秒长尾已修。相对一审新增：判据 2 改为无条件不变量（`#messages` 一旦出现 `.message:not(.earlier-msg)` 或 `transcriptHasContent()` 为真即收起 `#syncOverlay`，不等计时器、不受 `entryToken===kr` 限制、不依赖 `transcriptOwner!==id`），验收场景 3 注入「消息上屏后重入」；判据 4 写死 `attempt>3`（5/10/15/20 四个拍点）、`fillTail` 的 `jn` Map、`loadHistory` 的 `hJob/hKey`、`RPC_TIMEOUT_MS=12000` / `RPC_SLOW_TIMEOUT_MS=180000`；判据 6 封闭原因码四值与结果三值，验收 2 逐类绑定；事实基线与判据 3 补准 `:3345`/`:3294`，改为点重试走 `[data-reload]`、不重盖遮罩。
状态注记（2026-12-26 对齐）：原因码现为五值（补 pack_not_full）、直进门槛现为 poolFull 且 screenFull||tailTopProven，见 ui-sync-overlay-bounded-20261224.md 与 ui-pocket-ready-gate-20261225.md；本段为一审当时留痕。

## 二、判定

【通过】

## 三、核心理由

一审必改项（遮罩与内容状态不一致的重入时序缺口）已以无条件不变量加验收场景 3 的可机械断言闭合，三条建议全部采纳且新增引用（`lib/pages.js:1797`、`:2902-2906`、`:3398-3399`、`:3716`）逐字核实属实；两层门禁无剩余阻塞项，仅留 2 条非阻塞建议。

## 四、发现清单

### 必改项（阻塞放行）

无。

一审必改项闭合核对：
- 被审件 line 23 判据 2 已改为「`#messages` 一旦出现可见消息（`.message:not(.earlier-msg)`）或 `transcriptHasContent()` 为真，`#syncOverlay` 必须立即收起（`hidden===true`），不等任何计时器、不受 `entryToken===kr` 重入门限制、不依赖 `transcriptOwner!==id` 守卫」，并点名落地统一点与 `armSkeletonWatchdog` 提前 return 前的收口。
- 被审件 line 38 验收场景 3 给出可机械断言：消息上屏后立即同会话重入使 `kr` 递增，断言 `#syncOverlay.hidden===true`、`transcriptOwner===id`，再推进假时钟到 15/20 秒断言阶梯不写 `.boot-step-label` / `.loading-failed` 进 `#messages`、消息节点未被覆盖。
- 缺口所依据的现网原文仍成立：`lib/pages.js:3391` 提前 return 守卫、`:3300` `transcriptHasContent()` 返回、`:3379` `if(entryToken===kr){...}` 门、`:2530` `transcriptOwner=activeSession`、`:3294` `showSyncOverlayFor` 守卫、`:3345` `if(painted||sessionBlank)hideSyncOverlay();else showSyncOverlayFor(id)`。

### 建议项（不阻塞）

1. [位置: `D:\defws\dsh-pocket-glide\.agents\docs\ui-sync-overlay-bounded-20261224.md:39`；对照 `D:\defws\dsh-pocket-glide\lib\pages.js:3398-3399`] 验收 4「点重试只触发一次重试请求」与判据 4 的单飞口径在慢档边界措辞相抵。`lib/pages.js:3399` 逐字原文：`async function loadHistory(initial,force){const key=activeSession;if(!key)return;if(hJob&&hKey===key)return hJob;const job=hJob=lhJob(initial,force);hKey=key;job.then(()=>{if(hJob===job)hJob=null});return job}`。若 20 秒时旧 `session.history` 仍在跑（慢档 `RPC_SLOW_TIMEOUT_MS=180000`），点重试的 `loadHistory(true,true)` 直接返回同一在跑 job、不发新请求。建议改写断言为：「点重试后 `session.history` 同时未决数仍 ≤ 1、不重盖 `#syncOverlay`；旧 job 已结束时恰好发出 1 次新请求，未结束时复用同一 job」。
2. [位置: `D:\defws\dsh-pocket-glide\.agents\docs\ui-sync-overlay-bounded-20261224.md:23,31`；对照 `D:\defws\dsh-pocket-glide\lib\pages.js:3294`] 判据 2 的落地要求只点名「消息绘制成功后的统一点」，而重入时 `showSyncOverlayFor(id)`（逐字原文 `function showSyncOverlayFor(id){if(activeSession===id&&transcriptOwner!==id)showSyncOverlay()}`）仍可能在 `transcriptHasContent()` 已为真、`transcriptOwner!==id` 时重新显示遮罩且其后没有新的绘制来收。建议在落地要求补一句「`showSyncOverlay()` / `showSyncOverlayFor(id)` 显示前同样以 `transcriptHasContent()` 为门」，并让验收 3 覆盖该分支。另判据 6 已定义 `outcome=painted_after_fetch`，验收场景未直接断言，可在验收 2 补一条。

### 二审新增引用逐字核对

- `lib/pages.js:1797` 逐字原文 `const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000,STREAM_DOWN_GRACE_MS=8000,STREAM_DOWN_COOLDOWN_MS=300000,STREAM_DOWN_STABLE_MS=20000;`——判据 4 读数属实。
- `lib/pages.js:2902` 逐字原文 `const jn=new Map();`；`:2903` 逐字原文 `function fillTail(id,force){if(!id)return Promise.resolve();const hit=tailCache.get(id);if(!force&&hit&&hit.filled)return Promise.resolve();const running=jn.get(id);if(running)return running;`；`:2906` 逐字原文 `run.then(()=>{if(jn.get(id)===run)jn.delete(id)});jn.set(id,run);return run}`——判据 4「`jn` Map 按会话 id 复用同一在跑 Promise（`lib/pages.js:2902-2906`）」属实。
- `lib/pages.js:3398` 逐字原文 `let hJob=null,hKey=null;`；`:3399` 含 `if(hJob&&hKey===key)return hJob;`——判据 4「`loadHistory` 用 `hJob` / `hKey` 复用同一在跑 job（`:3399`）」属实（声明在 3398）。
- `lib/pages.js:3716` 逐字片段 `if(e.target.closest('[data-reload]')){clearTransientError('chatError');importantErrorActive=false;lastTranscriptErr=null;armSkeletonWatchdog(activeSession);void loadHistory(true,true)}`——判据 3「点重试沿用现网 `[data-reload]` 路径……不重新盖 `#syncOverlay`，除非再次进入会话入口」属实。
- 判据 6 四值覆盖 `lib/pages.js:3340-3344` 原文：`const poolHit=!!(tv&&tv.filled&&Array.isArray(tv.pack)&&tv.pack.length);`、`const poolStamp=rowStampOf(summary);`、`const poolFresh=poolHit&&poolStamp>0&&Number(tailReadyAt[id]||0)===poolStamp;// 单一池口径：水印盖在行戳上才直进；陈旧包不先画旧内容，走全屏过渡补齐后上屏`、`let painted=poolFresh&&!sessionBlank&&paintInstantSession()&&!!$('messages').querySelector('.message');`——`no_pool`（`!poolHit`）、`stale_stamp`（`poolHit` 且 `poolStamp<=0` 或 `tailReadyAt[id]!==poolStamp`）、`blank_pack`（`poolFresh` 真但 `sessionBlank` 或未画出 `.message`）、`fresh_painted`（其余强条件全真）互斥且穷尽，无归属空洞。
- 「旧值不许上屏」（`:3342` 注释）与「不替用户决定等够了」（`:1798-1802` 注释）口径仍不冲：判据 2 的立即收遮罩只在已合法上屏的内容或 `transcriptHasContent()` 为真时解除视觉遮挡，不引旧值上屏；判据 3 保留「超时只用于呈现既有「请重试」档，不替用户决定「等够了」」。

## 五、审查不到位反思

按 `attention-verifier` §三.3 与 `references/self-maintenance.md`「一、沉淀」，二审单列（审查者只读，落盘由发起方执行）：

1. 模式名：`singleflight-retry-assertion-boundary`
   - 触发条件：被审判据同时要求「单会话取数单飞（复用同一在跑 job）」与「点重试只触发一次重试请求／发出一次新请求」这类计数断言，却不检查单飞短路命中时新请求数为 0 的分支。
   - 正确动作：核验收断言时逐条走被审件自己引用的单飞、缓存、短路分支，确认断言在短路命中的分支下仍成立，否则要求把断言写成分支条件式。
   - 来源：本次二审建议项 1（验收 4「点重试只触发一次重试请求」对照 `lib/pages.js:3399` 的 `if(hJob&&hKey===key)return hJob;`）。
2. 模式名：`visibility-invariant-display-entry-uncovered`
   - 触发条件：判据写「某状态为真时必须隐藏/收起」，落地要求只点名既有收口点（如绘制成功后），没有约束显示入口（如重入时的 `showSyncOverlayFor(id)`）同样以该状态为门。
   - 正确动作：审状态不变量时成对盘点所有显示入口与隐藏收口点，要求显示入口以同一条件为门，并把「未绘制但重入显示」列入验收注入分支。
   - 来源：本次二审建议项 2（判据 2 落地要求未覆盖 `lib/pages.js:3294` 在 `transcriptHasContent()` 为真时的重显路径）；一审已要求「显示前/绘制后互为不变量」，但只写了绘制后收口一侧。

# Pocket 完成/新消息通知未推送 — 只读排查诊断

- 排查时间：2026-12-26 W 09:49 起｜性质：只读，未改码/未重启/未动登录/未发测试推送
- 排查会话：`session-5429f9df`（read-only，无法自落盘，报告正文由派方 开发 代落本文件）
- 时间口径：正文东八区 `YYYY-MM-DD W HH:MM:SS`；日志原始行照抄 JSON 里的 UTC `t`

## 0. 结论

12-24 修复已装载且生效。本次漏推**不是前台抑制、不是 clawbot 额度、不是修复未生效**。真因在**完成检测（judge）静默漏检**：漏在 judge 不 fire 之前，不在拦截之后。用户直觉对了一半——不是「系统还当我前台」，而是「系统根本没把这回合当完成」。

## 1. 取证范围

| 项 | 值 |
| --- | --- |
| 宿主进程 | `DeepSeek Harness` PID **11700**（监听 127.0.0.1:56311，即本 GUI） |
| 宿主启动时间 | `2026-12-25 W 19:14:10` |
| 插件装载 | `link:D:/defws/dsh-pocket-glide`（符号链接、零构建，改盘即改运行体） |
| 日志窗口 | `2026-12-26 W 02:02:13` → `09:49:05`（`pocket.log.3/.2/.1/pocket.log`，约 7h47m） |
| 会话事件源 | `sessions\<ws>\<sessionId>\session.v4.jsonl.zstd`（zstd 解压逐条读） |
| 通知配置 | `mobile-bridge-settings.json`：`channel: clawbot`、`enabled: true`、`clawbot.quotaUsed: 8` |

12-24 那次「额度耗尽丢约 30 条」不在本次日志窗口内，只作记忆线索，未作证据。

## 2. 逐条判定

### 2.1 推送通道：链路与升降点

一条通知的完整路径（行号取 `lib/bridge.js` 现役 HEAD）：

1. **判定** `judgeSessionCompletion()` `bridge.js:921`；阈值 `NOTIFY_JUDGE_THRESHOLDS` `bridge.js:666-675`（`graceMs 10_000` / `quietMs 90_000` / `minBusyMs 20_000` / `staleMs 30min`）。`fire: true` 才继续。
2. **发车** `fireCompletion()` `bridge.js:4367-4401`，五闸：`untitled` `4370`；`archived` `4378`；`hidden workspace`/`ungrouped`（仅非 Bot）`4383`/`4387`；`bot turn did not reach the user`（仅 Bot）`4392`，判据 `botTurnReachedUser()` `4932` → `turnReachedUser()` `823-837`（要求 `source.kind==='user'` **且** `clientTimeZone` 非空）。
3. **闸门** `sendNotice()` `4182-4207`：`notifyReady()` 不就静默 `return false`；`clawbotQuotaSpent` → 静默 `return false` `4189`；`now - phoneLiveAt() < MOBILE_LIVE_FRESH_MS` → 打 `notify suppressed: phone page is live` `4194-4196`。
4. **投递** `notifySend()` `lib/notify.js:113`，clawbot 分支 `notify.js:162-202` → `sendTextMessage()` `lib/clawbot.js:195` → `POST /ilink/bot/sendmessage`。成功打 `notify sent: clawbot ok message_id=…`（`197-201`）。

**触发方式**：自 2026-12-23 事件驱动改造后**无周期轮询兜底**（`bridge.js:677-683`、`3268-3271`）。完成边缘靠 `$events` 经 mux 载体到 `consumeMuxEnvelope()` `13560` → `onNotifyEvent()` `4434`；全表对账只在武装与载体重连时跑一次（`startNotifyWatcher()` `3906-3913`）。

### 2.2 前台抑制 —— 不是本次原因

判据**不是** `mobile-opened-at.json`，也不看「最近活跃」：

- `phoneLiveAt()` `4091-4093`：`pageVisible === true ? pageActiveAt : 0`，页面没显式报 visible 就返回 0。
- `notePageActivity()` `4078-4083`：只有 `pageVisible === true` 时**非探针**请求才续命；`/api/mobile-probe`、`/api/opened-at`、`/api/page-visibility` 被显式排除——挡的正是「切走后后台探针还在到达」。
- 硬过期 `MOBILE_LIVE_FRESH_MS = 30_000`（`lib/constants.js:345`）；`notePageVisibility()` `4063-4069` 收到 hidden 立即置 false。

**用户担心的误判在现役代码里不存在**：`mobile-opened-at.json` 是「设备×会话」浏览记录（`savedAt = 1798249713521` = `2026-12-26 W 09:48:33`），只供浏览顺序，**不参与推送判定**；判据读内存 `pageVisible`，且 30 秒硬过期，停住也不会被当在前台。

实测：窗口内 28 条 `page visibility`，visible↔hidden 成对；**只有 1 次**抑制 `{"t":"2026-12-26T00:03:40.286Z","message":"notify suppressed: phone page is live (开发)"}`（= `08:03:40`，且是「待回答」提问通知）。12 条漏推全部没有 suppress 记录。

### 2.3 clawbot 额度 —— 不是本次原因

- 窗口内 15 条 `notify sent: clawbot ok`，全带 `message_id`。例：`{"t":"2026-12-26T00:22:25.378Z","message":"notify sent: clawbot ok message_id=7542384290270768136"}`
- `prepare failed` / `ret=-2` / `quota spent` / `notify send failed`：**0 条**。
- `2026-12-26 W 02:57:36` 有入站续期 `clawbot context_token updated and persisted`（`refillClawbotQuota()` `4042-4046`）。
- `quotaUsed = 8`（上限 10，`clawbotQuotaTail()` `4005-4013`）；02:57:36 续期后到 09:49 恰好又发 8 条，对得上。

**风险提醒（非本次根因）**：8/10，剩 2 条。第 10 条捎「额度用完，在微信回一句就续上」，第 11 条服务端回 `ret=-2 prepare failed` → `markClawbotQuotaSpent()` `4049-4053` 把后续全挂起直到下次入站。

### 2.4 修复是否装载 —— 已装载（两条独立铁证）

- 修复提交 `2a92595a`（`2026-12-24 09:36:00`）；`git merge-base --is-ancestor 2a92595a HEAD` 通过（HEAD `9cc087f2`）。
- 宿主 PID 11700 启动 `2026-12-25 W 19:14:10`，晚于该提交。
- 符号链接直连仓库、零构建：`profiles/desktop/package.json:12` → `"dsh-pocket-glide": "link:D:/defws/dsh-pocket-glide"`，`node_modules/dsh-pocket-glide -> D:\defws\dsh-pocket-glide`。**没有安装副本。**
- **运行时铁证**：日志有 `page visibility visible/hidden`，该串由 `bridge.js:4065` 打出，全仓仅 `2a92595a` 引入（`git log -S "api/page-visibility"` 只此一笔）。原始行：`{"t":"2026-12-26T01:25:16.150Z","level":"info","message":"page visibility visible"}`
- 工作树：`lib/bridge.js` git 干净（HEAD 版即装载版）；`lib/pages.js` 有未提交改动，但属页面渲染，与推送无关。
- `/sw.js` `7403-7408` 每次现生成 `renderServiceWorker()` 且 `cache-control: no-store` → 无「SW 挂旧代码」问题。

**12-24 的修复确实生效。** 它修的是「页面存活误判」那一半；漏推根因在另一半（完成检测），不在它修的范围内。

### 2.5 日志取证：真正的漏点

回合结束时刻 vs 日志 notify 行配对（容差 −2s ~ +20s）：

| 回合结束 | 会话 | 结果 |
| --- | --- | --- |
| 02:04:31 | 847a7937 | **零记录** |
| 02:04:36 | 9855d944 | **零记录** |
| 02:12:19 | 9855d944 | sent `7542291153854571272` |
| 02:12:51 | 847a7937 | sent `7542291289913609608` |
| 02:17:13 | 9855d944 | sent `7542292389370773256` |
| 02:19:45 | b64210a6 | sent `7542293025369812360` |
| 02:48:29 | 31b5e0af | sent `7542300257767554184` |
| 02:49:08 | 9855d944 | sent `7542300418652728072` |
| 02:51:52 | 9855d944 | sent `7542301105511876360` |
| 08:03:09 | 7d8bb2d3 | **零记录** |
| 08:03:36 | 9855d944 | `notify suppressed: phone page is live (开发)` |
| 08:09:12 | 7d8bb2d3 | **零记录** |
| 08:22:24 | 9855d944 | sent `7542384290270768136` |
| 08:24:04 | 9855d944 | sent `7542384709885738376` |
| 08:26:21 | 7d8bb2d3 | **零记录** |
| 08:32:52 | 31b5e0af | **零记录** |
| 08:35:21 | 9855d944 | **零记录** |
| 08:38:20 | 9855d944 | **零记录** |
| 08:39:30 | 31b5e0af | sent `7542388594339662216` |
| 09:16:08 | 9855d944 | **零记录** |
| 09:26:47 | 9855d944 | **零记录** |
| 09:38:02 | 9855d944 | **零记录** |
| 09:40:20 | 9855d944 | **零记录** |

**合计：23 个真人回合 → 10 条真发出、1 条前台抑制、12 条零记录。漏率 12/23。**

配对可信度验证：判据本身是对的——17 条 `bot turn did not reach the user` 逐条核对回合触发源，**没有一条**带 `clientTimeZone`（全是 `[Dispatch receipt …]`、`kind='bot'` 交接、批次 checkpoint）。同一会话 `31b5e0af` 里界线清楚：

```
seq=28  02:47:23 kind='user' tz='Asia/Shanghai' len=38   :: '我要去睡觉了。你的目标就是…'
seq=45  02:51:29 kind='user' tz=None            len=1797 :: '[Dispatch receipt · D44 取消 bidding-content-filler 图位占位]…'
seq=199 08:31:07 kind='user' tz='Asia/Shanghai' len=125
seq=229 08:37:37 kind='user' tz='Asia/Shanghai' len=49
```

**关键排除：不是全局停机。** 漏与成在同一时段交错（08:22:24 成、08:09:12 漏；08:39:30 成、08:35:21/08:38:20 漏；09:16–09:40 四连漏而进程仍正常处理）。通道没断，是**逐个回合丢**。

载体侧读数（有解释力但不单独成立）：

```
{"t":"2026-12-26T04:33:40Z","level":"info","message":"mux carrier down sessions=0"}
{"t":"2026-12-26T08:27:51Z","level":"info","message":"mux carrier up sessions=0"}
{"t":"2026-12-26T08:27:51Z","level":"info","message":"notify: event carrier ready clientId=c0fe42cc-..."}
{"t":"2026-12-26T08:32:52Z","level":"info","message":"notify: host event stream live (first=api-session/status)"}
```

`04:33:40` 到 `08:27:51` 整整 **3 小时 54 分没有事件载体**，那段 `$events` 不进、回合边缘不可见——02:04 与 08:03/08:09 落在这里。但载体恢复后（08:32:52 起 stream live）仍继续漏 08:35/08:38/09:16/09:26/09:38/09:40，所以载体断供只解释一部分。

## 3. 根因结论

**主因（已定案）**：完成检测阶段静默漏检。判据是「零日志」这个硬特征——所有闸门都会留痕，12 条一条都没有，说明 `judgeSessionCompletion` 没返回 `fire: true`。

**具体机制（候选中，代码位置确定，日志不足以二选一，标「拿不准」）**：

- **A｜载体断供无兜底**：12-23 改造取消了周期 tick（`677-683`），对账只在武装/载体重连跑（`3906-3913`）。04:33:40–08:27:51 掉线期间整段边缘不可见。
- **B｜页面活着就清空判据状态**：`onNotifyEvent()` `4439-4452`，只要 `phoneLiveAt()` 还在 30s 内就清空 `notifyJudgeStates` 与定时器。关页后只靠「下一条事件」重建 baseline，而 baseline 写的是 `notified: !sample.running`（`932`）——**第一条事件若已是 idle，这条完成直接被记成「已通知」**。用户「打开→发一条→退出」正好踩在这个形状上。
- **C｜quiet 时钟被协议流量推着走**：`quiet` 用宿主行 `updatedAt`（`sessionActivityAt()` `850-860`）。Bot 会话里派单回执、`agent/inbox/spliced`、job 结算持续抬高 `lastActivityAt`；`longBusy` 又需持续 `≥minBusy` 的第二次 running 采样才武装（`950`）。短回合 + 持续协议流量 → `quietMs 90s` 永远追不上。

三者共同指向同一个可观测缺口：**judge 不 fire 时不打任何日志**，线上无法分开。这是最要紧的可操作结论。

## 4. 修法建议（本次不改码）

1. **先加观测**（最小改动、零行为风险）：`fire:false` 且 `prev.active === true`（本该结算却没结算）时打一条 info，带 `sessionId` 与 `prev/next` 关键字段。没有这行，B/C 永远分不开。
2. **载体断供兜底**：`mux carrier down` 超 N 秒退回低频对账（现在只在 ready/live 对账）。
3. **baseline 修正**：关页后首条事件是 idle、而 `notifyRunning` 记该会话曾为 running 时，按「刚完成」而非 `notified: true`（对 `922-934` 与 `4523-4536` 改）。正好对准用户真实使用形状。
4. **可选（口径问题，需产品判断）**：quiet 时钟只认用户可见活动，不认派单回执与 `agent/inbox/spliced`。可挡 C，但会改变既有判据强度，需用户同意。

## 5. 待用户决定

- **要不要改码**：1–4 都在事件驱动这套既定设计内，12-23 改造是当时拍板方向，改哪条、改到什么程度需用户定。改码由派单方另开工作会话，本次不动。
- **宿主重启**：**不需要**。12-24 修复已装载已在跑。
- **clawbot 额度**：**本次不需要续**（8/10），但只剩 2 条，很快顶到 `ret=-2` 并被 `clawbotQuotaSpent` 整体挂起。建议顺手在微信回一句续额，与本次根因无关。
- **未覆盖项**：
  - iLink 侧「回 200 + `message_id` 但微信端不显示」的静默丢弃无法只读验证，`lib/clawbot.js:186-216` 自记此坑（`item_type` vs `type` 历史实验），验证须真发推送＝对外动作。
  - 页面 `/api/page-visibility` 上报丢失率无日志可测。
  - 12-24 「额度耗尽丢约 30 条」不在本次日志窗口，未作证据。
  - 12 条漏推对应的 `notifyJudgeStates` 内存态不落盘，无法回放，故 B/C 不能定案。

## 6. 证据位置

- `lib/bridge.js:666-675 / 823-837 / 921 / 3896-3990 / 3990-4207 / 4357-4401 / 4434-4469 / 4932-4981 / 7396-7408 / 13560`
- `lib/constants.js:345`；`lib/notify.js:113-202`；`lib/clawbot.js:186-216`
- `D:\AgentData\dsh\data\pocket\logs\pocket.log*`；`D:\AgentData\dsh\data\pocket\mobile-bridge-settings.json`；`D:\AgentData\dsh\data\pocket\mobile-opened-at.json`
- `D:\AgentData\dsh\data\profiles\desktop\package.json:12`；`D:\AgentData\dsh\data\sessions\--D-DSBOT--\session-*\session.v4.jsonl.zstd`
## 7. 本轮修复实测（2026-12-26 工作会话）

- 施工：main 检出、HEAD `8333b412` 起改；不 push / 不 tag / 不热刷宿主、不重启宿主。
- 改码范围：`lib/bridge.js`、`lib/constants.js`、`test/notify-event-driven.test.js`（同步一条既有用例的拍点）、新增 `test/notify-completion-miss-20261226.test.js`。
- 不碰：`lib/pages.js`（五阶梯 UI 收口在 `8333b412`）；`botTurnReachedUser()`、`fireCompletion()` 五闸、`sendNotice()` 前台/额度闸一字未改。

### 7.1 修法（3 条改码 + quiet 时钟不改）

**① judge 观测（零行为风险）**。`judgeSessionCompletion` 保持纯函数；在两处判完调用 `noteNotifyJudgeOutcome()`（`bridge.js:4689`）：仅当「上一拍 `active === true`、这一拍 `fire === false`」打一条 info，字段 `session=` / `running=…->…` / `updatedAt=` / `lastActivityAt=` / `quiet=…ms` / `quietOk=` / `graceOk=` / `longBusy=` / `baseline=` / `hostKnown=`。拆分口径：有这行＝翻转到了 judge 但被安静时钟压住（C 类）；没这行而该回合没推送＝边缘没到 judge（A）或首见 idle 被 baseline 吞（B）。
真机 grep 用：`notify judge held:`；夹具实测原样一行：

```
notify judge held: session=s1 running=true->false updatedAt=1002000 lastActivityAt=1002000 quiet=0ms quietOk=false graceOk=false longBusy=false baseline=true hostKnown=true
```

**② 载体断供兜底（A）**。阈值常量 `lib/constants.js:345 NOTIFY_CARRIER_DOWN_FALLBACK_MS = 60_000`（断供多久退回低频）、`:350 NOTIFY_CARRIER_DOWN_RECONCILE_MS = 60_000`（低频对账间隔），取值理由写在常量注释里。接线：`noteMuxState`（`bridge.js:3452`）→ `noteNotifyCarrierState()`（`:3998`）记断供起点；`startNotifyWatcher()` 在载体初始连接窗口也走同一个计时（`:3949`，还没连上不等于断供，超阈值才算）；到点 `runNotifyCarrierFallback()`（`:4044`）复用 `requestNotifyReconcile`（在途折叠 + 失败退避）请求一次整表对账；载体恢复 `stopNotifyCarrierFallback()`（`:4078`）清计时并打 `notify: carrier back, event-driven edges resumed`；`stopNotifyWatcher()` 一并清。只在载体确实断供时付 60s 一次的整表读，在线时为 0。

**③ baseline 修正（B）**。`judgeSessionCompletion` 的 baseline 分支（`bridge.js:929`）：`prev === undefined && sample.wasRunning === true && running === false` 时，把它当成「关页期间结束的回合」按翻转结算（复用既有 grace/quiet/stale），`notified` 保持 `false`；没有已知 running 的首见 idle 仍是原 baseline（`notified: true`，不推）。两个调用点给 `wasRunning`：事件路径 `handleNotifySample`（`:4722-4723`，`notifyRunning` 有记且首条就是 idle）；对账路径 `pollNotifyRunning`（`:4469` 在 `indexNotifyRow` 覆盖前取 `knownRunning`，`:4476` 判 `wasRunning`）。停在提问上的冻结分支不带 `wasRunning`，避免在「等回答」窗口造出可结算完成态。

**④ quiet 时钟（C）：本轮不改，理由与证据如下**。
- 机制可复现（judge 级，纯函数序列）：翻转后每 40s 一条 `activity` 推高 `updatedAt`，10 拍永不 fire；读数 `{"protoFires":[],"protoLast":{"active":false,"notified":false,"lastActivityAt":430000}}`。
- 生产归因不可分：桥只收到 `api-session/activity(sessionId, updatedAt)`（`onNotifyEvent` `:4479-4487`），payload 没有事件类型；「派单回执 / `agent/inbox/spliced` / job 结算」与「助手输出 / 工具结果」在桥侧是同一个 `updatedAt` 前移。报告 §3 已把 C 标「拿不准」，7h47m 日志也取不到逐会话 `updatedAt` 回放。
- 无损修法不存在：同一条 activity 若在 settle 之后到达，`freshActivity` 会把 `notified` 重新打开，90s 安静后就是第二条推送——同夹具读数 `afterSettleFires=[91000,182000]`。生产日志 10 条真发出、无可观测重复，与「协议写持续产生 activity」的形状不符。任何「idle 活动不算 quiet」的代理都会一并削弱既有判据（`notify-judge.test.js:105`「activity observed only through updatedAt re-arms」锚点），且解决不了上面的重复路径。
- 结论：等 ① 的 `notify judge held` 真机读数（`quietOk=false` 且 `updatedAt`/`lastActivityAt` 在翻转后继续前移）定案。下一轮若要修，需要宿主在 activity 事件里带事件类型（或给出「最后一条真人可见活动」的读数）；否则只能做「回读 `session/page` 把这轮事件分类」的昂贵代理。

### 7.2 改前 / 改后读数（同一夹具）

夹具形状照用户真实用法：页面 visible → 用户发一条（status running，页面活着只记 running）→ 页面 hidden → 回合结束（关页后**首条**事件就是 status idle）→ +90s 安静。临时探针跑完即删（`test/_probe-notify-miss.mjs`、`test/_probe-quiet-clock.mjs`，绝对路径已打印在工作回执）。

| 场景 | 改前（HEAD `8333b412` 的 bridge.js） | 改后 |
| --- | --- | --- |
| 事件路径：首条 idle 的判状态 | `edge.active=true, notified=false`（被当成「还在 running」的 baseline，翻转后无可结算状态） | `edge.active=false, notified=false`（按翻转结算） |
| 事件路径：+91s 跑定时器 | `sent=0`，0 条观测行 | `sent=1`（走到 `notifyFetchImpl`），观测行 1 条 |
| 对账路径：载体重连看到的 idle 行 | `notified=true`（报告 §3-B 的原形，完成被记成已通知） | `notified=false`，+90s 补推 1 条 |
| 载体兜底 | `notifyCarrierDownAt=undefined`（无此机制） | 断供 +55s 0 读 → +61s 启用 `reconcile fallback every 60s` 读第 1 次 → +60s 读第 2 次 → 断供期间 idle 行按翻转补推 1 条 → 恢复打 `carrier back`、停兜底，再跑 0 读，事件边缘照旧推第 2 条 |

改前探针原样读数：`{"edge":{"active":true,"notified":false},"sent":0,"held":[]}`
改后探针原样读数：`{"edge":{"active":false,"notified":false},"sent":1,"held":["notify judge held: session=s1 running=true->false updatedAt=1002000 lastActivityAt=1002000 quiet=0ms quietOk=false graceOk=false longBusy=false baseline=true hostKnown=true"]}`

### 7.3 测试读数

- notify 定向（`node --test --test-concurrency=1 test/notify*.test.js`）：改前 **92 passed / 0 fail**；改后 **98 passed / 0 fail**（新增 6 条）。
- 全量 `npm test`：**2723 tests / 2718 pass / 3 fail / 2 skipped**。3 条与既有红完全一致，无新增红：
  1. `test/boot-preload-bot-hidden.test.js:162` 判据 8（夹具 `SyntaxError: Identifier 'hit' has already been declared`）；
  2. `test/dsh-client-connection-fallback.test.js:293` 真 asar 版本 `0.3.0-rc.5` ≠ 现网副本 `0.3.0-rc.2`；
  3. 同文件 `:307` 真 asar 34 文件 sha256 与现网副本不齐。
- 既有用例同步 1 条：`test/notify-event-driven.test.js` 跨会话用例（A 关页后 idle 应推一次）原来靠「假装还在 running」的 baseline 在 minBusy 拍点推；改成翻转结算后，拍点改为安静时钟（`T.quietMs`）。断言不变：A 推一次、B 不推、A 的 running 不污染 B。
- 新增 `test/notify-completion-miss-20261226.test.js` 6 条：用户真实形状（含观测行断言）、载体重连对账、无已知 running 仍 baseline、running 中助手/工具活动不误判、真实前台仍抑制、载体断供兜底与恢复。
- 未放宽（原样绿）：`turnReachedUser()`（`bridge.js:826`，要求 `kind==='user'` 且 `clientTimeZone` 非空）、`fireCompletion()` 五闸（`:4522`）、`sendNotice()` 前台/额度闸（`:4317`）；`notify-bot-reply` 一组全绿。

### 7.4 壳字节

- `node tools/shell-bytes.mjs`：改前 zh 329545 / en 329467（headroom 11455 / 11533）；改后同值。bridge 改动不进壳，预算 341000 与硬底 8000 均未破。

### 7.5 未覆盖 / 留给下一轮

- C（quiet 时钟）未改，理由见 7.1-④；需真机 `notify judge held` 读数定案。
- 载体兜底只在假时钟夹具验证；真机「断供 60s 节奏」与真实重连 `ready` 帧叠加的行为未实测（本单不热刷宿主）。
- iLink 侧「回 200 + `message_id` 但微信端不显示」的静默丢弃、页面 visibility 上报丢失率仍无法只读验证。
- 12-24 「额度耗尽丢约 30 条」仍不在日志窗口，未作证据。


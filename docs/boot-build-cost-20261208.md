# 冷开 build 成本：分段归属与改后读数（2026-12-08）

调研时间：2026-12-08 09:00–10:30（本机，Windows 11 + bundled node，仓 `dsh-pocket-glide`）
数据基准：`pocket.log` 覆盖 2026-12-07 18:34 → 2026-12-08 01:23（501,120 B / 1365 行），
加上本进程内 bench（真 `lib/bridge.js` + 假宿主）。上游基线读数见 `docs/entry-metrics-20261208.md`。

## 一、改前读数与分段归属

上一张测量卡的无头基线：导航→文档发出 **1974 ms**（占 90.8%），文档→首帧 224 ms，首帧→标题 83 ms。
本卡只压第一段。

分段方法：`pocket.log` 的 `entry doc t= bytes=` 行给出 build 总时长，行内首条
`history answer calls=` 桶冲刷行给出「tail 采集 + 组装」那一段的起点，两者相减即 pre-tail 段。

| 时点 | build 总 | pre-tail | tail+组装 |
|---|---|---|---|
| 00:07:41 | 364 ms | 122 ms | 242 ms |
| 00:45:26 | 357 ms | 130 ms | 227 ms |
| 00:22:34 | 1233 ms | 892 ms | 341 ms |
| 00:32:05 | 1576 ms | 1282 ms | 294 ms |
| 22:38:41 | 1713 ms | 1354 ms | 359 ms |

结论：**tail 采集与组装稳定在 227–359 ms，方差 100% 落在 pre-tail 段**。

进程内 bench（`buildMobileBoot({docFast:true})`，只把 `invokeHarness`/`invokeBotEndpoint`
换成本地睡眠桩，其余是仓库里的真代码）把 pre-tail 段再拆开：

| bot 端点延迟 | build | 其中 refreshBotWorkspaceId | 其中 botRoster |
|---|---|---|---|
| 120 ms | 179–182 ms | 132–135 ms | ~0 ms |
| 900 ms | 928–944 ms | 902–913 ms | ~0 ms |
| 挂起（不答） | **32 034–32 043 ms** | 2 001–2 016 ms | **30 002–30 014 ms** |

成因因此是两处常量而不是「整段都慢」：`refreshBotWorkspaceId` 的探测预算
`BOT_WORKSPACE_PROBE_TIMEOUT_MS`=2 s，`botRoster` 用的是默认
`BOT_ENDPOINT_TIMEOUT_MS`=30 s，两条 `/api/bot` 往返**串行**挂在文档腿上，且都在
`landingSummary` 之前。线上日志里同一条腿的痕迹：2026-12-07T19:01:52
`bot endpoint transport failed endpoint=state: The operation was aborted due to timeout`。

另一条与 determinstic 结论无关但需排除的嫌疑：「重复 JSON.stringify 237 KB 载荷」实测
0–1 ms（bench `serMs`，`capBootPayload` 只在超上限的循环里重复序列化，正常路径一次），
不值得为它改削包路径。

## 二、改法（只动文档腿的 Bot 往返）

1. `buildMobileBoot` 在 `Promise.all([ws, session.list, settings])` **之前**起跑两条 Bot 往返
   （`startBootBotLegs`），await 位置一处不动——「`awaitingSessionIds()` 必须读 refresh 之后的值」
   这条顺序约束原样保留。
2. 文档腿给这两条腿一个预算 `POCKET_DOC_BOOT_BOT_BUDGET_MS`=250 ms，走
   `invokeBotEndpoint` 的 `timeoutMs`（refresh 取 `Math.min(2 s, 250)`）。超预算落进两条腿
   **今天就有**的失败分支：refresh 沿用 kept id（与等满 2 s 后同一取值），roster 交回陈 view。
3. refresh 没拿到 state 时，文档腿不再补一次 roster 探测：今天那条 30 s 探测超时后
   `_botTeamValue` 仍是陈的，这里直接交回同一份陈值，只早不晚。
4. 别的路径（RPC `bot.team`、200 ms 轮询腿、预热腿）一行不动。

## 三、改后读数

同一 bench、同一 fixture、同一台机器（改前＝`git show 1449e978:lib/bridge.js` 解到
临时目录后跑，改后＝工作树）：

| bot 端点延迟 | 改前 build | 改后 build |
|---|---|---|
| 120 ms（健康） | 179–182 ms | 156–160 ms |
| 900 ms（慢） | 928–944 ms | 272–287 ms |
| 挂起（不答） | 32 034–32 043 ms | 256–273 ms |

改后 pre-tail 段的**上界**由预算决定：≤250 ms（两条腿并行，roster 只在 refresh 成功时才发）。
把 M1 里稳定的 tail+组装段（227–359 ms）加回来，文档腿 build 的预期区间是
**≈480–710 ms**，落在本卡 ≤800 ms 的目标内。

改后真实宿主端到端读数**尚未取**，原因：装载新代码必须重启 DeepSeek Harness，而重启会掐断
本工作会话（派单已注明属用户动作）。复现命令见第六节。

## 四、缓存/复用：为什么没做

proposal 里的方案 A（整包 boot 载荷复用）**废弃**，方案 C（削减重复序列化）**实测无收益**
（0–1 ms）。理由：bench 证明该段成本全部来自两条有界即可消除的串行往返；并行 + 250 ms 预算
已把最坏情况从 32 s / 实测 1.35 s 压到 250 ms 一档，再叠一层整包缓存要新增签名与失效判据
（session list 行集、settings、locale、bot workspace id 四路），风险与「零行为变化」的红线冲突，
收益不叠加。

失效/降级条件（＝改后行为，均已由测试钉住）：

- `refreshBotWorkspaceId` 超预算或失败 → 沿用 `botWorkspaceCache` 里的 kept id，TTL 从现在起算
  （与今天 2 s 超时后完全一致），只 warn 一次。
- `botRoster` 超预算或失败 → 交回 `_botTeamValue` 的现值（通常是陈的 view），`team` 照常随包走。
- 两条腿的任何降级都**不改行集**：置顶、24h 内有动静、每卡至少一行、预载覆盖数全部由
  `bootPreloadIds` 从 `landing.rows` 选出，本卡没有碰这条链。

## 五、测试

新增 `test/boot-doc-bot-budget.test.js`（3 条）：

1. `the document leg gives both /api/bot reads the budget, and waits no longer than it`——
   宿主不答时文档腿仍在 1.5 s 内收敛，且只有一次 250 ms 探测（refresh 失败后不补 roster 探测）。
2. `a healthy host gets the same payload on the document leg as on the awaited leg`——
   快路径下 `{docFast:true}` 与默认 `buildMobileBoot()` 的载荷 `deepEqual`（零语义漂移）。
3. `the document leg still ships every visible row`——`sess.items` 行数不变、每个可见行都仍被预载
   （`tails` 键集 == 行集）、`team` 视图照常随包。

全量红线读数见卡内 `verification-report.md`。

## 六、复现命令

改前/改后对照（bench，不碰宿主）：

```powershell
cd F:\defws
# 改前基线：从 HEAD 解一份 lib 到临时目录
Remove-Item -Recurse -Force _baseline_lib -ErrorAction SilentlyContinue
New-Item -ItemType Directory _baseline_lib | Out-Null
Copy-Item dsh-pocket-glide\lib\*.js _baseline_lib\
Set-Location dsh-pocket-glide; git show 1449e978:lib/bridge.js | Set-Content ..\_baseline_lib\bridge.js; Set-Location ..
# bench 脚本（一次性探针，本卡的实现见卡目录 apply 记录；核心是 Object.create(LanMobileBridge.prototype)
# + 覆写 invokeHarness/invokeBotEndpoint 为本地睡眠桩，然后 bridge.buildMobileBoot({docFast:true})）
$env:BASELINE='1'; node _bench_boot_cost.mjs   # 改前
Remove-Item Env:BASELINE; node _bench_boot_cost.mjs   # 改后
```

真机/真宿主端到端（需重启宿主装载新代码，属用户动作）：

```powershell
# 1) 重启 DeepSeek Harness（tools/dsh-restart-now.ps1 为别的线在改，勿动；按常规方式重启）
# 2) 手机/无头端打开一次冷开文档，然后读桥日志里的文档行
Get-Content F:\AgentData\dsh\data\pocket\logs\pocket.log -Tail 200 | Select-String 'entry doc t='
```

判据：`entry doc` 行的 `build=` ≤800 ms；同批 `history answer` 行给出 tail 段，两段相加应与
`build=` 对得上。

## 七、未决

- 改后真实宿主读数待重启后取（用户动作）；本报告给出的是同口径 bench + 线上改前基线的组合。
- bench 的桩化 harness 产出的载荷只有 327–444 B（真实现网 237 KB），因此**组装/序列化段的绝对
  成本没有在 bench 里重现**；该段按 M1 的实测（tail+组装 227–359 ms）并入预期区间，报告未把它
  单独算小。
- 若后续发现 `refreshBotWorkspaceId` 在健康宿主上也需要数百 ms，可再把预算从 250 ms 调到
  400 ms 一档——本卡不改，留给有真机读数的一张卡。

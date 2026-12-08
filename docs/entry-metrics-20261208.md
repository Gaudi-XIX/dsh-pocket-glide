# 进页分段读数基线（entry metrics）

调研/测量时间：2026-12-08 07:4x（东八区），数据基准：现网运行中的 pocket 桥（pid 13256，127.0.0.1:43127）+ 真实宿主数据（`F:\AgentData\dsh\data`），页面用无头 Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）以 412×915 手机视口 + 手机 UA 加载。

本文件是「进得快」的**测量底座基线**，不含任何优化。口径、读数、复现方式与瓶颈判断都在这里；后续优化批拿它当对照。

## 一、口径

| 段 | 口径 | 落点 |
|---|---|---|
| 导航→文档到达 | `performance.timeOrigin` → `responseStart` | navigation timing（页面内可 eval） |
| 其中桥侧 build | `buildMobileBoot` 重算 boot 载荷（`paintRows`+`bootPreloadIds`+`collectSessionTails`） | pocket.log `doc url=... build=<ms>` |
| 文档到达→首帧上屏 | 页面时钟：`responseStart` → 首帧（旧文档无 `f=`，用 settle 的 `ms=`；新文档直接取 `f=`） | `first frame` beacon 的 `f=` |
| 首帧→标题补齐 | `entry tl` 的 `t−f`，同时给批数 `b` 与覆盖 `c/n` | `/__diag` 的 `entry tl` 行 |
| 预载覆盖 | `filled/规则内行数`（规则内＝`bootPreloadIds` 不设 cap 的全集），另给 `requested`（字节 cap 裁剪后仍带在包里的尾巴条数；`filled` 同样按裁剪后的包算） | pocket.log `entry doc ... preload=n/N requested=m` |
| 总进页 | 导航起算 → 标题补齐（用户从点按/输入 URL 等到列表带标题） | 上两段相加 |

明确不采用「文档发出起算」当总进页：桥侧 build 占绝对大头，从文档发出起算会把最贵的一段藏掉。两个数都给，读者能自己加。

## 二、基线读数（2026-12-08，桌面网络，真机数据）

页面导航 epoch `1796687297892`，`performance.timeOrigin=1796687297899`，`responseStart=2002`、`responseEnd=2003`、`domInteractive=2222`、`loadEventEnd=2223`、`first-contentful-paint=2072`（单位 ms，均自导航起算）。

| 段 | 读数 | 依据 |
|---|---|---|
| 导航→文档到达 | **2002 ms** | `responseStart` |
| 其中桥侧 build | **1974 ms** | `doc url=/ bytes=239439 boot=embedded ledger=64 build=1974 prewarm=no` |
| 文档到达→首帧上屏 | **89 ms**（页面时钟 2091−2002）；桥日志两端差 224 ms，含 beacon 投递时延（跨时钟实测差约 110 ms） | `client diag {"tag":"first frame",...,"ms=2091"}` |
| 首帧→标题补齐 | **83 ms，1 批**（`items=12 found=12 ms=1` 的 RPC 本身 1 ms） | `23:48:20.100` → `23:48:20.183Z` 两行日志差 |
| 预载覆盖 | **8/8 规则内**（payload `tails` 8 个 id 全部 filled；屏上 10 行，另 2 行不满足规则/超 cap） | `window.__POCKET_BOOT__.tails` |
| 总进页（导航→标题齐） | **≈2174 ms**（2091+83） | 上两段 |

同一次冷开的三行原始日志（pocket.log，逐字）：

```
2026-12-07T23:48:19.876Z info  doc url=/ bytes=239439 boot=embedded ledger=64 build=1974 prewarm=no
2026-12-07T23:48:20.100Z warn  client diag {"tag":"first frame","detail":"rows=10 verdict=painted mode=embedded ms=2091 hit=inRow sess=10 team=5 ready=loading boot=yes scripts=inline,...}
2026-12-07T23:48:20.183Z info  session.titles items=12 found=12 ms=1
```

## 三、占比与瓶颈

以总进页 2174 ms 为分母：

| 段 | ms | 占比 |
|---|---|---|
| 桥侧 build（boot 载荷重算） | 1974 | **90.8%** |
| 传输+解析+首帧渲染（含 28 ms 网络与解析、89 ms 页面渲染） | ≈117 | 5.4% |
| 标题补齐（1 批） | 83 | 3.8% |

**判断：瓶颈在桥侧，不在页面。** 每次冷开重算 boot 载荷吃掉九成时间（`paintRows`+`bootPreloadIds`+`collectSessionTails` 全量 tail 预载都在 build 内），页面渲染与标题补齐加起来不到 10%。「进得快」任何有意义的优化都必须打 build 那 1974 ms；在页面上省几十毫秒是噪声。

## 四、新读数的验收读数（同一份真实 payload 回放新代码）

现网桥跑的是旧代码（本卡改动要重启宿主才装载，重启会掐断本次会话），所以用**真实 payload + 新文档**回放验证新读数端到端：

- 取现网文档里的 `window.__POCKET_BOOT__` JSON，喂给 `renderMobilePage({ locale:'zh', boot, bootState:'embedded', probeEnabled:true })`（`lib/pages.js` 导出），本地 43139 服出，无头 Edge 加载，抓 `/__diag`。
- 收到的 beacon（逐字）：

```
{"tag":"first frame","detail":"rows=10 verdict=painted mode=embedded ms=128 hit=inRow r=41 f=178 sess=10 team=5 ready=loading boot=yes scripts=inline,...}
entry tl f=178 t=179.30000000447035 b=0 c=8/10
```

  `r=41`（文档到达）、`f=178`（首帧）、`b=0`（这份 payload 已带标题，无需补批）、`c=8/10`（屏上 10 行里 8 行有预载内容）。
- 桥侧 `entry doc` 行（运行中的桥是旧代码，取不到现场行）由 `test/entry-metrics.test.js` 真执行 `entryBootLog()` 取证：`entry doc t=<ms> bytes=<n> shape=embedded visible=12 preload=5/7 requested=7`。

## 五、复现命令

页面侧（无头 Edge + CDP，临时脚本用完即删）：启动 `msedge --headless=new --remote-debugging-port=9522`，`Target.createTarget` 打开 `http://127.0.0.1:43127/`，`Network.setCookie` 设 `dsh_mobile=<配对 token>`（token 取自 `F:\AgentData\dsh\data\pocket\mobile-sessions.json` 的 `sessions[*][0]`，**用完即弃、不落盘**），`Emulation.setDeviceMetricsOverride` 412×915 + 手机 UA，`Runtime.evaluate` 取 `performance.getEntriesByType('navigation')[0]` 与 `window.__POCKET_BOOT__`。

日志侧（任意 shell）：

```bash
grep -E 'doc url=|client diag|entry doc|entry tl|session.titles' F:/AgentData/dsh/data/pocket/logs/pocket.log | tail -20
```

读数计算公式：`总进页 = (entry tl.t − 导航 timeOrigin) ≈ 首帧 f + (t−f)`；`预载覆盖 = filled/rule`（`entry doc` 的 `preload=` 字段）。

壳字节：`node tools/shell-bytes.mjs --json`。

## 六、待真机

真机段（手机网络 + cloudflared 隧道）**只能由用户点一次**，本报告的数字全部是桌面网络读数，**不得当作真机数据**：

- [ ] 待真机：手机冷开 Pocket（隧道地址），取同一组读数（`entry doc` / `f=` / `entry tl`），与本文基线对照；重点看桥侧 build 在手机网络下是否放大。

## 七、本批新增的读数落点（供后续批引用）

| 字段 | 位置 | 含义 |
|---|---|---|
| ` r=<responseStart> f=<首帧>` | `first frame` beacon detail 尾部 | 文档到达、首帧上屏（页面时钟） |
| `entry tl f= t= b= c=n/N` | `/__diag` | 标题补齐耗时、批数、屏上行的预载覆盖 |
| `entry doc t= bytes= shape= visible= preload=n/N requested=m` | pocket.log（info） | 桥侧冷开一行：文档大小、首屏行数、规则内预载覆盖、cap 裁剪后包内尾巴条数 |

## 八、读数口径的已知局限（引用时别当绝对真值）

- `entry doc` 的 `requested`/`filled` 都是**字节 cap 裁剪后**实算的：条目被丢弃会同时压低两个数，但 `rule` 仍是规则全集，`requested<rule` 就是裁剪或 cap 发生的信号。
- `entry doc` 只在**本轮 build 出这份文档**（或预取那份 payload）时落行；handoff 文档不落行（它的 payload 是 `/api/boot` 提前塞的，读数会张冠李戴）。
- `entry tl` 的 `c=n/N` 里 N 是**当时屏上有机有 sessionId 的行数**，不是规则全集；与 `entry doc` 的 `visible` 同源但取样时刻不同。
- `titleMissing()` 只看前 `TITLE_BATCH_MAX=12` 行：13 行以后仍缺标题也会被判「补齐完成」，`b` 的批数口径同此边界。
- `entry tl` 的 `t−f` 是**首帧到补齐**的页面时钟差；若标题在首帧时已齐，`eT` 在首帧帧末尾就发，`b=0`，此时 `t−f` 只有几十毫秒不代表「没有补齐过程」。

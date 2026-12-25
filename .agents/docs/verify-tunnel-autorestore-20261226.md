# 验证记录：隧道开关持久化 + 启动自动恢复（2026-12-26）

- 日期：2026-12-26（东八区）
- 仓库：`D:\defws\dsh-pocket-glide`（分支 main，改前基线 `fc46423e`）
- 本单提交：`git log -1 --format=%H -- .agents/docs/verify-tunnel-autorestore-20261226.md`（代码、测试与本文件同一提交）
- 环境：Windows / MSYS bash，`node v24.15.0`，`node --test --test-concurrency=1`（与 `npm test` 同一脚本口径）
- 结论：开关状态已持久化（`tunnel.enabled`），桥启动后按该字段异步自动铸一条新链；改前同一批测试 8 红 2 绿，改后 10/10 绿；全量 `npm test` 2712 例中 2707 绿 / 3 红 / 2 跳过，3 红与改前 HEAD 全量完全同名单，无新增红。

## 一、现象与改动点（事实核对）

| 项目 | 改前 | 改后 |
| --- | --- | --- |
| `mobile-bridge-settings.json` 的 `tunnel` | `{token, hostname}`，不存开/关 | `{token, hostname, enabled}` |
| 桥重启 / 换端口后的隧道 | 断开，需微信入站或桌面配对页重新铸 | `enabled === true` 时 `start()` 末尾异步自动铸一条 |
| 开/关写盘点 | 无 | `toggleTunnel` 内（HTTP 入口与进程内入口共用） |
| 读盘/自动恢复点 | 无 | `readTunnelConfig()` 读 `enabled`；`restoreTunnelOnBoot()` 在 `start()` 末尾调用 |

未新增 HTTP 路由，未改 `POST /desktop/tunnel/toggle` 的 `rejectUnlessDesktop` 鉴权；未动 `lib/pages.js`、`PRODUCT.md`、`AGENTS.md`。

写入点（`lib/bridge.js`）：

- `toggleTunnel(false)` 关闭分支成功后写 `false`（单飞等待 + 停掉实例之后）。
- `toggleTunnel(true)` 成功分支（`await launch` 成功、`tunnelActive = true` 之后）写 `true`。
- `toggleTunnel(true)` 复用分支（已有活隧道）写 `true`；启动自动恢复若遇上已起来的链就走这里，不重复铸。
- 启动失败分支不写（失败没有隧道，不能让下一次重启去恢复一条从没起来的链）。

读取点（`lib/bridge.js`）：`readTunnelConfig()` 增加 `enabled: section?.enabled === true`；`restoreTunnelOnBoot()` 只在严格 `true` 时调 `toggleTunnel(true)`，`false` 与缺字段都保持关闭。`tunnelConfigView()` 未加字段，桌面读回shape 不变。

异步与幂等：`restoreTunnelOnBoot()` 在 `start()` 末尾同步触发、不等 `toggleTunnel`；`toggleTunnel` 的 `tunnelLaunch` 单飞闸原样复用（已在跑则返回在飞快照，活隧道直接复用）；`tunnelBootRestoreStarted` 只锁「本桥只做一次决定」，不另造第二把闸。失败用两臂 `then` 收口：不产生 unhandled rejection、不阻塞 ready 行、不循环重试，只留一条 `tunnel restore on boot failed error=…` 日志。成功留 `tunnel restored on boot url=…`，推送走 `toggleTunnel` 原有的 `announceTunnelUrl()`（`sendNotice`，与既有隧道换址推送同一条路）。

## 二、方法

先写测试（`test/tunnel-autorestore.test.js`，10 例）、在未改动的 lib 上跑出红，再改 `lib/settings-store.js` 与 `lib/bridge.js`，同一命令跑绿；随后跑目标档与全量，并在 HEAD 上跑一次全量做基线（`git stash push -- lib/bridge.js lib/settings-store.js`，跑完 `git stash pop`，`git diff --stat` 回到 `bridge.js 106+` / `settings-store.js 20+`）。

驱动命令（均在仓库根执行）：

```bash
# 新测试档（改前红 / 改后绿）
node --test --test-concurrency=1 --test-timeout=20000 test/tunnel-autorestore.test.js
# 目标档
node --test --test-concurrency=1 test/tunnel-autorestore.test.js test/tunnel.test.js test/mobile-assets.test.js test/pocket-sync-page-stages.test.js
# 全量（与 npm test 同一口径：node --test --test-concurrency=1 test/*.test.js）
node --test --test-concurrency=1 test/*.test.js
# 改前基线（写测试档在树上、lib 暂存）：
git stash push -m 'autorestore-impl' -- lib/bridge.js lib/settings-store.js
node --test --test-concurrency=1 test/*.test.js
git stash pop
# 壳字节
node tools/shell-bytes.mjs
```

注：`npm test` 在本机 bash 管道下不回收子进程输出（命令返回但读不到读数），因此全量用 `npm test` 的等价命令 `node --test --test-concurrency=1 test/*.test.js` 取得读数；两处差异只在调用方式，不在参与文件。

## 三、原始读数

### 1. 改前（HEAD `fc46423e`，lib 未改，测试档已在树上）

```
✖ settings: tunnel.enabled round-trips, merges without wiping token/hostname, ignores non-booleans (2.7718ms)
✖ settings: a hand-edited enabled value reads as off, never as a switch-on (2.3424ms)
✖ boot: a stored enabled=true mints one chain, and start() does not wait for it (162.7647ms)
✔ boot: a stored enabled=false stays dark (169.3182ms)
✔ boot: a document that never named the field stays dark (169.4097ms)
✖ boot: a restore that cannot launch neither rejects start() nor retries in a loop (5087.9576ms)
✖ boot: the restore shares the single-flight latch — a switch while it runs mints nothing (86.7709ms)
✖ toggle endpoint: on writes enabled=true, off writes enabled=false (72.002ms)
✖ restart: a tunnel switched on through the endpoint comes back by itself on the next bridge (78.7793ms)
✖ in-process launch (WeChat inbound path) records the switch too (70.8947ms)
ℹ tests 10 / pass 2 / fail 8 / skipped 0 / duration_ms 6059.4859
```

读法：`enabled` 在改前根本不存在（`store.load().tunnel.enabled === undefined`），存了也不会被读回，因此「存着开、重启不起来」这条在改前就是红的；两条负向守卫（`false` / 缺字段不开）改前就绿，用来防回退，不是本单新增行为。

改前全量（同一次 stash 周期，2712 例）：`pass 2699 / fail 11 / skipped 2`，11 红 = 本单 8 条 + 既有 3 条（见下）。

### 2. 改后（本单实现）

```
✔ settings: tunnel.enabled round-trips, merges without wiping token/hostname, ignores non-booleans (14.6847ms)
✔ settings: a hand-edited enabled value reads as off, never as a switch-on (2.004ms)
✔ boot: a stored enabled=true mints one chain, and start() does not wait for it (169.8919ms)
✔ boot: a stored enabled=false stays dark (166.6782ms)
✔ boot: a document that never named the field stays dark (170.4294ms)
✔ boot: a restore that cannot launch neither rejects start() nor retries in a loop (243.8588ms)
✔ boot: the restore shares the single-flight latch — a switch while it runs mints nothing (110.4068ms)
✔ toggle endpoint: on writes enabled=true, off writes enabled=false (90.2013ms)
✔ restart: a tunnel switched on through the endpoint comes back by itself on the next bridge (172.485ms)
✔ in-process launch (WeChat inbound path) records the switch too (78.3717ms)
ℹ tests 10 / pass 10 / fail 0 / skipped 0 / duration_ms 1380.9181
```

目标档（新测试档 + `tunnel` + `mobile-assets` + `pocket-sync-page-stages`）：`tests 122 / pass 121 / fail 0 / skipped 1 / duration_ms 12307.5099`。

改后全量（2712 例）：`tests 2712 / pass 2707 / fail 3 / skipped 2 / duration_ms 169148.5368`。

仅有的 3 红（与改前 HEAD 全量同名单，均为既有红，非本单引入）：

```
✖ 判据 8：预载尾巴进 paintInstantSession 读取的 tailCache 同一 key 与形状，首屏可画且不自动拉 earlier (9.0612ms)
✖ 真 asar 内官方包可读，版本与现网 profile 已装副本同源 (83.7682ms)
✖ 真 asar 解出的 34 个文件与现网副本 sha256 全等 (88.0972ms)
```

### 3. 一次性实测（真实桥实例 + 真实设置文件，非测试断言）

临时脚本在数据目录里写 `{tunnel:{enabled:true}}`，用注入 seam 起真实桥（端口 OS 分配），`start()` 返回时 `tunnelLoading:true`、`tunnelActive:false`，随后链起来：

```
seam called 1
started {"running":true,"connected":false,"port":59943,…,"tunnelActive":false,"tunnelLoading":true…} calls= 1
active true url https://boot-restored.trycloudflare.com
info tunnel restored on boot url=https://boot-restored.trycloudflare.com
file: "tunnel": { "token": "", "hostname": "", "enabled": true }
stopped
```

### 4. 壳字节（未动页面资产，复核余量）

```
shell bytes (working tree), budget 341000 B:
  zh: css 49561 + js 282438 = 331999 B, headroom 9001 B
  en: css 49561 + js 282327 = 331888 B, headroom 9112 B
```

## 四、结论与未覆盖

结论：开关的写入点收敛在 `toggleTunnel` 一处（HTTP 关闭/开启、微信入站、liveness 重建、自动恢复全部经过它，文件始终等于最后一次完成的开/关）；`start()` 末尾异步恢复，只认严格 `true`，缺字段与 `false` 保持关闭；单飞与错误收口复用既有机制，改前 8 红改后 10 绿，全量无新增红，壳字节未动。

未覆盖 / 需要知道的两点：

- 启动恢复失败后**没有**自动重试梯：既有 liveness + auto-revive（`scheduleTunnelAutoRevive`）只覆盖「隧道起来后又自己死」，启动那一刻从没起来的情况不会进入那条梯子。实际兜底是下一次微信入站（`ensureTunnelForInbound` → `toggleTunnel(true)`）与桌面开关；本单按派单要求没有另加重试，只留警告日志。
- 未做真机/真 cloudflared 与真宿主重启验证（本单禁重启宿主，测试全部用注入的 `createCloudflareTunnel` seam）；`tunnel.enabled` 在真机上首次生效需要一次真实的开（桌面开关或微信入站）。

## 五、提交

- 代码、测试与本文件同一提交：`lib/bridge.js`、`lib/settings-store.js`、`test/tunnel-autorestore.test.js`、`.agents/docs/verify-tunnel-autorestore-20261226.md`。
- 改前基线 `fc46423e`（另一单的 `lib/pages.js` 同步页提交，本单未动）。
- 本地提交，未 push、未 tag、未重启宿主。

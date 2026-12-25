# 点入期间隧道优先给当前首屏：实测记录（2026-12-26 六 01:18:00）

## 环境与基线

- 仓：`D:\defws\dsh-pocket-glide`，基线 commit `3f6f2526`（`AGENTS.md 第五节收敛为项目落点细则，判据正本移全局`），父 `37ff61ea`。
- 环境：Windows / MSYS Bash + PowerShell 7.6.11 `pwsh -NoProfile -Command "npm test"`（`npm test`＝`node --test --test-concurrency=1 test/*.test.js`，仓房规禁 Git-bash 直跑）。
- 任务来源：`.agents/docs/pocket-entry-latency-breakdown-20261225.md` §0、§6；run5 点入后 20 s 内 12 次 `session.history`、525,756 B，其中 7 次 224,711 B（42.7%）属其他会话预取/补页；run4 首字节等到 6.178 s。

## 改前基线（当轮实测，commit 3f6f2526）

| 项 | 读数 |
| --- | --- |
| 全量 `npm test` | `tests 2695 / pass 2690 / fail 3 / skipped 2 / duration_ms 173009.1874` |
| 既有 3 条红 | `判据 8：预载尾巴进 paintInstantSession 读取的 tailCache 同一 key 与形状，首屏可画且不自动拉 earlier`；`真 asar 内官方包可读，版本与现网 profile 已装副本同源`；`真 asar 解出的 34 个文件与现网副本 sha256 全等`（两条 asar 漂移 + 判据 8 夹具，照实标注） |
| 壳字节 | zh `css 49361 + js 278886 = 328247`（余量 `8753`）；en `css 49361 + js 278808 = 328169`（余量 `8831`）；预算 `337000`，硬底 `8000` |

## 先红后绿（新回归 `test/pocket-entry-tunnel-priority.test.js`）

改前红（`node --test test/pocket-entry-tunnel-priority.test.js`，`tests 3 / pass 0 / fail 3`）：

- `点入 A 期间所有 session.history 属于 A；A 满屏后 B/C 逐个恢复并完成`：`AssertionError: A 满屏前不得再发任何 session.history`（`3 !== 1`，B/C 各多发一次续页）。
- `首屏由 tailTopProven 证明时同样放行被推迟的补页`：`AssertionError: A 未满屏前不放 B`。
- `离开会话（activeSession 清空）时排空不丢弃`：`AssertionError: A 期间 B 的续页被推迟`。

改后绿（`node --test --test-timeout=10000 test/pocket-entry-tunnel-priority.test.js`，`tests 3 / pass 3 / fail 0 / duration_ms 186.5795`）：

- `✔ 点入 A 期间所有 session.history 属于 A；A 满屏后 B/C 逐个恢复并完成 (6.7446ms)`
- `✔ 首屏由 tailTopProven 证明时同样放行被推迟的补页 (3.4664ms)`
- `✔ 离开会话（activeSession 清空）时排空不丢弃 (1.5458ms)`

## 改后读数（10 档定向回归）

命令：`node --test --test-concurrency=1 test/pocket-open-full-screen.test.js test/pocket-prefetch-lock-scroll.test.js test/pocket-ready-gate.test.js test/pocket-ready-gate-round2.test.js test/boot-overlay-counts.test.js test/sync-overlay-bounded.test.js test/boot-entry-speed.test.js test/cold-open-prewarm-gate.test.js test/mobile-assets.test.js test/pocket-entry-tunnel-priority.test.js`

`tests 115 / pass 115 / fail 0 / cancelled 0 / skipped 0 / duration_ms 4639.6092`。

## 改后读数（全量 `npm test`）

`tests 2698 / pass 2693 / fail 3 / skipped 2 / duration_ms 170071.5363`（较基线 +3 条新用例，3 条既有红未增未减）：

- `判据 8：预载尾巴进 paintInstantSession 读取的 tailCache 同一 key 与形状，首屏可画且不自动拉 earlier`
- `真 asar 内官方包可读，版本与现网 profile 已装副本同源`
- `真 asar 解出的 34 个文件与现网副本 sha256 全等`

中途一次红已修：把放行钩子插在 `showSessionList` 的 `activeSession=null` 后或 `startListPoll()` 后，撞到 `subagent-panel`／`landing-tails`／`nav-reload` 的连续源码串断言；最终落在 `startListPoll()` 开头，三条全绿。

## 改后壳字节

| 语言 | css | js | total | 预算 337000 余量 |
| --- | --- | --- | --- | --- |
| zh | 49361 | 279639 | 329000 | 8000（等于硬底，未抬线） |
| en | 49361 | 279561 | 328922 | 8078 |

对照基线 zh +753 B / en +753 B：门控与排空累计净增 753 B；WP1 路径①（收紧实现与串行队列，未删判据、未抬预算/硬底）后余量回到 8000/8078，均无台账抬线。

## 复现命令

```bash
cd /d/defws/dsh-pocket-glide
pwsh -NoProfile -Command "npm test"
pwsh -NoProfile -Command "node --test test/pocket-entry-tunnel-priority.test.js"
node -e 'import("./lib/pages.js").then(m=>{for(const l of ["zh","en"]){const a=m.mobilePageAssets({locale:l});const c=Buffer.byteLength(a.css),j=Buffer.byteLength(a.js);console.log(l,"css",c,"js",j,"total",c+j,"headroom",337000-c-j)}})'
```

## 结论

- 跨会话 `session.history` 收敛到 `lib/pages.js:2919` 的 `olderPage` 单一闸口，复用 `activeSession` 与判据 2 的 `screenFull`/`tailTopProven` 口径；点入到首屏满屏之间只入队不发请求，满屏后 `tailDrain` 一次只放一个、逐个排空，放行触发点为 `hideSyncOverlay`（每次上屏）与 `startListPoll`（返回列表）。
- 当前会话自身 `primeNextPage`／`fetchOlderPage`／`loadHistory`、判据 2、PRODUCT 五条、壳字节预算与硬底均未动。
- 公网隧道上的端到端延迟复测不在本单覆盖范围（由派单方做）；本单为本地与夹具实测。
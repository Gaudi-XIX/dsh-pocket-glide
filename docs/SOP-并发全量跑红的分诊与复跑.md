# SOP：并发全量跑红的分诊与复跑

> 落位日期：2026-11-27
> 适用仓：`dsh-pocket-glide`
> 来源：reflux 种子「测试套件并发 flake」（`archive/2026-11-20-fix-pocket-unread-dot-false-clear/reflux.md:87`）
> 一句话：**先用「同树同命令复跑」把一次性红和真 bug 分开，再判归属；没有复跑证据的红不算红。**

## 一、为什么要有这一条

本仓全量跑红过一次两次不算稀奇，但**一次红落在哪个桶里**决定后面花多少 token。历史上同一种噪音被记了三回（工作区台账 2026-11-04 `:57`、`:65`、`:75`），每次都要人再判一遍；频率升到「每卡至少一轮全量重跑」后成本可计，才从「记无卡」上修为建卡。

## 二、现盘基线（2026-11-27 实测，别当常量引用）

| 事实 | 读数 | 命令 |
|---|---|---|
| 全量测试已串行化 | `package.json` 的 `test` = `node --test --test-concurrency=1 test/*.test.js` | `grep '"test"' package.json` |
| 等端口不再硬编码 | 桥一律 `port: 0`（OS 分配） | `test/helpers.js:100`、断言 `:121` |
| Windows 端口回收已有对策 | `httpFetch` 对 `ECONNRESET` 重试（回收端口的 stale socket） | `test/helpers.js:26-38` |
| 临时目录已隔离 | `mkdtemp(tmpdir(), 'pocket-…-')` | `test/notify-bot-reply.test.js:42`、`:477` |
| 种子点名的三例现状 | `test/ensure-cloudflared.test.js` **已不在树**；`test/mobile-probe.test.js`（130 行）、`test/notify-bot-reply.test.js`（603 行）在树 | `ls test/*.test.js` |

本轮实测（worktree `_wt-flywheel-testsuite-flake`，基线 `6f66fc4`，PowerShell）：

```
> node --test test/mobile-probe.test.js test/notify-bot-reply.test.js
ℹ tests 19  ℹ pass 19  ℹ fail 0  ℹ duration_ms 6434.84
```

⇒ 种子记录的那三例里，**一例的文件已不存在**，另两例在现盘单跑稳定绿。

## 三、分诊三步（按顺序，别跳）

### 第 1 步：同树同命令复跑

同一个 worktree、同一条命令，跑两遍：

```powershell
node --test test/<目标文件>.test.js
node --test test/<目标文件>.test.js
```

- 两遍结果**不同**（一遍绿一遍红，或红在别的用例）⇒ **flake（flip-flop）**，进第 2 步。
- 两遍**一致红**、失败断言相同 ⇒ **真 bug**，按失败断言定位，不进第 2 步。
- 两遍全绿 ⇒ 该次红是**一次性红**，判据见第 3 步。

### 第 2 步：flake 归属三档（按现盘对策逐条排除）

| 档 | 触发条件 | 现盘对策 | 还要做什么 |
|---|---|---|---|
| ① 同机多线共用同树 | 同目录有别的线在跑测试/构建 | 无机械对策（本仓多线并行是常态） | 换到独立 worktree 复跑；仍红才算本卡的 |
| ② 端口/临时目录争用 | 失败栈落在 `ECONNRESET`/`EADDRINUSE`/临时目录 | `port: 0` + `mkdtemp` + `httpFetch` 重试 | 若仍复现，才是新缺口 |
| ③ 墙钟门限 | 失败断言是固定毫秒数 | 无统一对策 | 记 stub：门限值属设计判据，不许为消红放宽 |

### 第 3 步：一次性红的判据与记账

一次性红要算数，必须同时给出：**复跑命令 + 两遍结果 + 跑了哪个 worktree**。缺任一项，按「未取证」处理，不许写进任何报告当结论。

记账口径（改 reflux 里怎么写）：

- 一次性红、复跑全绿、归属可解释 ⇒ `[× no-change: <归属档 + 复跑证据>]`。
- 同树 flip-flop 连续两张卡出现 ⇒ 建 stub（这个频率已经是机制缺口，不是噪声）。
- 任何情况下**不许**为了消红放宽断言阈值或加 `retry` 掩盖——那是把 flake 变成沉默。

## 四、不许做的事

- 不许用「再加一遍全部」当复跑：并发多份整库并行会自己制造档 ① 的红，把 flake 喂大。
- 不许把全量 `npm test` 与单文件 `node --test test/<file>.test.js` 并发跑：真桥是单例，并发即假红。已实测一次：并发首跑 `tests 2473 / pass 2470 / fail 1`，唯一红 `test/slash-menu.test.js` 400 ms；同树串行复跑 `tests 2480 / pass 2478 / fail 0`（2026-12-21，出处父卡 `2026-12-21-bugfix-pocket-webroute-admission/reflux.md`；绝对值随套件增长漂移，只认「总数少 7 + 恰一条 400 ms 红」的形态）。判红先只数命令行含本仓测试文件的 node 进程：`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'test[\\/].*\.test\.js' }`，>1 先停掉另起的测试命令再串行复跑，复跑绿按并发假红记账；不要按全系统 node 进程数判并发。详见仓 `AGENTS.md` §一「并发禁令」。
- 不许按 `git status` 判树脏（`core.autocrlf=true` 会把换行翻转报成 M，实测一次 125 条假 M）——判脏用 `git diff --name-only`。
- 不许把 Git-bash 下的红当红：本仓测试须在 PowerShell / cmd 下跑（MSYS 下 `test/tunnel.test.js` 有 2 条假红）。
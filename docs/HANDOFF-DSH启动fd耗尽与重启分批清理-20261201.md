# HANDOFF — DSH 启动 fd 耗尽根因 + 重启期投影缓存分批清理（2026-12-01）

> 取证时间：2026-12-01 07:30–10:50（Asia/Shanghai）。
> 环境基准：DSH Desktop `0.2.2-rc.5`，Electron 44.7.0，node 24.21.0，win32 x64；
> 数据根 `F:\AgentData\dsh\data`（`DSH_HOME`）。实例规模（**2026-12-01 14:03 复测**；
> 宿主在跑，数字持续漂移，引用须带时点）：`data/sessions` 递归 11,038 个文件（13:2x 为
> 11,024）；缓存备份目录 `session_projcache.bak-20261201-0820` 10,517 个文件 = 10,513 个
> `*.json` + 4 个 `.tmp`，257,015,099 B ≈ 245.1 MiB；活缓存 `session_projcache/sessions`
> 108 个 `*.json`（13:2x 为 94）；`memory` 45,303 个文件。
>
> 本 handoff 有两个用途：
> ① 交给仓库管理 Agent，向官方提报（官方仓 **Issues 关闭**，只有 Discussions）。
>    现况复测（2026-12-01 13:2x 在线检索）：Discussions 搜 `EMFILE` **15** 条、
>    `too many open files` **57** 条、`loadAll` **7** 条——**有同类公开报告**；同题 open 帖
>    4 条：`#9609`（2026-10-13，per-record storage loads every record file at once →
>    EMFILE，14k files）、`#13078`、`#13593`、`#9653`。⇒ 提报**并入既有 `#9609` 讨论、
>    不另开新帖**；本稿只留档不发（对外动作待用户拍板）。
> ② 记录已经落到 pocket 重启链路里的「投影缓存分批清理」实现，供后续维护。

---

## 一、结论（根因）

DSH 启动时，官方 `@deepseek-ai/dsh-storage-json` 的 per-record 后端 `loadAll`
把表目录下**所有**记录文档用 `Promise.all(files.map(readFile))` 一次性并发读入，
没有并发上限。`storages/session_projcache/sessions` 攒到 10,513 个 `*.json`（当时平铺
在该目录下；现原样保存为 `session_projcache.bak-20261201-0820`，共 10,517 个文件 =
10,513 个 `*.json` + 4 个 `.tmp`，2026-12-01 14:03 复测）时，宿主
进程会在启动阶段同时持有约 8,200 个文件句柄，顶穿 Windows 单进程 8192 的 CRT fd
上限，随后任意一次 `open` 失败即致命：

- `EMFILE: too many open files, open 'F:\AgentData\dsh\data\.credentials.yaml.lock'`
  ⇒ `connection`（required 插件）激活失败 ⇒ `startup failed: 1 required plugin did not activate`；
- 或 stdio 管道读被同一轮句柄耗尽拖死 ⇒ `dsh: fatal uncaught exception: Error: read EBADF`
  + `PostQueuedCompletionStatus: (6) 句柄无效`。

这解释了此前的全部现象：窗口不出现（boot 未完成、`ready` 未发出）、
“只有任务栏小图标”、以及同一配置下时好时坏（取决于突发的文件开打是否撞上
凭据写/管道读）。**MCP（windows-mcp）与 mnemon 均无关**：MCP 直连 `initialize`
立即返回合法响应；临时移除 mnemon 后仍能复现 EMFILE。

## 二、证据链

1. 崩溃日志（`%APPDATA%\@deepseek-ai\dsh-desktop\logs\crash-*-host.log`）：
   `connection` 失败栈落在 `dsh-atomic-write` 的凭据锁 `open` 上；
   另一次宿主在启动期直接 `read EBADF`。
2. 句柄采样（独立复跑宿主，100 ms 采样）：`HandleCount` 在启动 3–5 s 内冲到
   **8,486**，约 0.5 s 后回落到 ~300；峰值时线程数不变（17–20），排除线程泄漏。
3. 峰值句柄枚举（`NtQuerySystemInformation(SystemExtendedHandleInformation)`
   + `DuplicateHandle` + `GetFileType`）：匹配到 **8,253 个 `File` 类型句柄**；
   抽样 60 个磁盘句柄中 52 个指向
   `F:\AgentData\dsh\data\storages\session_projcache\sessions\*.json`。
4. 官方源码（安装包内 `app.asar`，与 GitHub `master` 及 `dsh-v0.2.3-alpha.2`
   同形）：`dsh-storage-json/src/per-record-unit.ts` 的 `loadTableRecords`：
   ```ts
   const files = await readdir(dir, { withFileTypes: true })
   const loaded = await Promise.all(files.map(async (file) => { ... await readRecord(...) }))
   ```
   无并发限制。
5. 装载来源：`@deepseek-ai/dsh-base/cordis.patch.yml` 第 182 行 `storage-json`、
   第 196 行 `session-projection-cache`——属 base 基础包，不是市场插件。

## 三、官方现状（截至 2026-12-01）

- 仓库：`github.com/deepseek-ai/deepseek-harness`（公开；`has_issues: false`，
  只有 Discussions）。
- 公开检索（2026-12-01 13:2x 在线复测）：Discussions 搜 `EMFILE` **15** 条、
  `too many open files` **57** 条、`loadAll` **7** 条——**有同类公开报告**。本行原断言
  公开检索查不到同题报告，已按实测推翻并改写。同题 open 帖 4 条：`#9609`（2026-10-13，
  3 评论）、`#13078`、`#13593`、`#9653`；⇒ 提报口径：**并入既有 `#9609` 讨论、不另开新帖**
  （对外动作待用户拍板）。
- 代码：`master` 与 tag `dsh-v0.2.3-alpha.2` 的 `per-record-unit.ts` **仍是**
  无上限 `Promise.all`（安装包 `app.asar` 与 GitHub 两处源码逐字同形，见 §二 证据 4）。
  另：「该包提交历史只有发布提交与一次批量写/删除恢复修复」一句**未取证**——本卡未逐条
  核该包提交历史，不据此断言。
- 版本线：npm `next = 0.2.2-rc.5`（本机），`alpha = 0.2.3-alpha.3`（2026-11-28
  发布）；alpha 线同一段代码未变 ⇒ **升级不能解决**。

## 四、给仓库 Agent 的提报稿（**只留档不发**；若发，并入 `#9609` 回帖）

标题建议：
`per-record JSON loadAll opens every record at once — startup fails with EMFILE once a table exceeds ~8k records`

正文（英文，按官方仓库风格）：

```markdown
### Environment
- @deepseek-ai/dsh-desktop 0.2.2-rc.5 (Electron 44.7.0, node 24.21.0, win32 x64)
- @deepseek-ai/dsh-storage-json 0.2.2-rc.5
- Also reproduced on master / dsh-v0.2.3-alpha.2 source.

### Symptom
Startup intermittently fails when a `per-record` JSON domain grows large.
`crash-*-host.log` reports the required `connection` plugin failing with
`EMFILE: too many open files, open '<data>/.credentials.yaml.lock'`
(`dsh-atomic-write` lock), or the host dies with
`read EBADF` / `PostQueuedCompletionStatus: (6)` before sending `ready`.
The window never appears; retrying sometimes works, sometimes not.

### Evidence
- Handle count of the host process peaks at ~8,486 during boot (Windows CRT fd
  limit is 8192) and drops back to ~300 within a second.
- A handle dump at the peak matched 8,253 `File` handles; sampled disk handles
  all pointed at `storages/session_projcache/sessions/*.json` (10,513 `*.json`
  records, ~245 MB at the time; the directory is preserved verbatim as
  `session_projcache.bak-20261201-0820`, 10,517 files = 10,513 `*.json` +
  4 `.tmp`).
- Similar reports already exist: the closest open thread is #9609 (2026-10-13),
  plus #13078, #13593 and #9653.
- `packages/storage/storage-json/src/per-record-unit.ts`,
  `loadTableRecords()`: `Promise.all(files.map(async (file) => readRecord(...)))`
  opens every record document concurrently. With >8k records the process hits
  the fd ceiling; any concurrent `open` (credentials, stdio pipe) then fails.

### Reproduction
1. Mount any per-record JSON domain whose table has >8,000 records
   (e.g. many sessions' projection cache).
2. Start the desktop host. Boot fails or hangs intermittently; the failure
   point is whichever `open` lands inside the burst.

### Suggested fix
Bound the per-table load concurrency (e.g. 64–128 in-flight `readFile`s), or
page `loadAll` by directory chunks. `loadAll` already swallows per-record read
errors as "absent", so a bounded pool changes no semantics. A warning when a
table exceeds a few thousand records would also help operators.

### Workaround in use
At restart (host stopped) we prune `session_projcache` to the most recently
updated 100 records in batches of 100, moving the rest to a sibling backup
directory. This keeps startup reads far below the fd ceiling; it is a
workaround, not a fix.

### Where to post
This report overlaps #9609 (`per-record storage loads every record file at
once` → EMFILE, 14k files). It is meant as a follow-up reply in that thread --
please do not open a new discussion for it.
```

> 提报位置：**并入既有讨论 `#9609` 回帖**
> <https://github.com/deepseek-ai/deepseek-harness/discussions/9609>，**不另开新帖**
> （同题 open 帖已有 `#9609` / `#13078` / `#13593` / `#9653`，另开即重复提报；Issues 关闭，
> 不要走 `.../issues/new`）。可附崩溃栈与句柄枚举脚本输出。
> 本稿**只留档、不发**：是否发、以什么形态发，待用户拍板。

## 五、本机已做处置（2026-12-01）

1. 把 `F:\AgentData\dsh\data\storages\session_projcache` 整体改名到
   `session_projcache.bak-20261201-0820`（不删除；10,517 个文件 = 10,513 个 `*.json` +
   4 个 `.tmp`，257,015,099 B ≈ 245.1 MiB；2026-12-01 14:03 复测）。
   该目录是派生缓存（源码注释 `never an authority`、写路径 fail-soft），
   丢掉只会让会话首次冷读多回放一段日志，**不丢会话消息**。
2. 清掉两个卡启动的残留锁（均为崩溃后死进程留下的 0 字节/死 pid 文件）：
   - `data\.credentials.yaml.lock`
   - `data\bot\state.lock`（pid 118840 已死；ds-bot 未自动接管，会卡住 boot 不出窗）
3. profile 未留下实验改动：临时移除 `dsh-mnemon` 的测试已还原（bundles 26 项）。

## 六、第二个用途：重启链路的投影缓存分批清理（已实现）

### 行为

`tools/dsh-revive.ps1`（远程/计划任务重启的执行体）在「DSH 已关闭且进程清零」
之后、拉起桌面端之前，调用新增的 `tools/dsh-projcache-prune.mjs`：

- 读 `<DSH_HOME>/storages/session_projcache/sessions` 下所有 `*.json` 的 mtime；
- 按 mtime 倒序保留最近 **100** 个（`--keep` 可调）；
- 其余文档按 **100** 个一批（`--batch` 可调）`rename` 到固定备份目录
  `<DSH_HOME>/storages/session_projcache.bak-pruned/sessions`。同名覆盖只保证
  **同名件不重复占位**，不构成磁盘上界：该目录是历史被搬走文件名的**并集**，随
  活跃会话总量单调增长、删除会话也不回收（旧名留在备份里），需人工或定期任务清空；
- 只搬 `*.json`，目录里的 `.deleting` 等残留不碰；
- `-Rehearse`、`-SkipProjCachePrune` 时跳过；
- 宿主仍有残留进程时跳过（不在运行中搬它的缓存）；
- 任何失败只写 `%TEMP%\dsh-restart.log` 告警，**不阻止拉起**。

### 依据与边界

- 上限依据：Windows 单进程 fd 上限 8192；保留 100 个时启动期并发读不到 100 个文件，
  远低于阈值。历史实测峰值 8,253 个文件句柄。
- 只动派生缓存，不动 `sessions` 本体；备份可原样搬回（`Move-Item` 回
  `session_projcache/sessions`）。
- 回退语义：备份目录是**同名覆盖**（见本节上一条），所以搬回拿到的是「**最近一次被搬走
  的那份**」，不是任意历史版本——同名件若已被下一次重启覆盖，搬回的是更晚的那份。
  对本卡用途（派生缓存）无影响，但不能当版本历史用。
- 这是**绕过**：缓存会随会话打开重新增长。若用户长期不重启，仍可能在某次冷启动
  重新接近阈值；届时应再次检查条数（或提高重启频率）。
- 官方修复（有界并发）落地后，本步骤可以退役，脚本保留也无害（缓存少时直接跳过）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `tools/dsh-projcache-prune.mjs` | 新增：分批清理实现 + 可测试导出 + CLI；`--data-root` 缺值/空串/纯空白 fail-fast（stderr 提示，exit 2，不回落真实 `DSH_HOME`） |
| `tools/dsh-revive.ps1` | 关宿主后、拉起前调用清理；新增 `-SkipProjCachePrune`；失败 fail-soft |
| `test/projcache-prune.test.js` | 新增 15 项契约测试（保留集/批次/备份/dry-run/非 json 残留/缺目录/参数/`--data-root` 缺值与空串拒跑 ×2 层/未知参数四形态拒跑/`--keep` 与 `--batch` 非正整数拒跑/rename 全败 fail-loud exit 1/部分失败仍 exit 0/`resolveDataRoot` 回落） |

### 验证

```powershell
# 单测
node --test --test-concurrency=1 test/projcache-prune.test.js   # 15 pass

# --data-root 守卫（fail-fast，不触真实数据根）
node tools/dsh-projcache-prune.mjs --data-root        # → stderr 含 --data-root，exit 2
node tools/dsh-projcache-prune.mjs --data-root ''     # → stderr 含 --data-root，exit 2

# 临时数据根冒烟（不碰真实缓存）
$env:DSH_HOME = '<temp>'
node tools/dsh-projcache-prune.mjs --keep 2 --batch 2
# → 保留最近 2 个，其余 3 个分 2 批进 session_projcache.bak-pruned/sessions

# revive 语法与演练（DryRun 不关进程、不搬文件）
powershell -File tools/dsh-revive.ps1 -DryRun
```

真实重启后，检查 `%TEMP%\dsh-restart.log` 里的
`投影缓存清理结果：...` 一行，以及
`<DSH_HOME>\storages\session_projcache\sessions` 的剩余条数（应为 100 左右）。

## 七、未决与后续

- 是否把「缓存条数巡检」从重启时扩展到定时任务（例如每 N 天检查一次，超过 5,000
  就分批压回 100）——待用户决定。
- 官方修复跟进：如 Discussions 有回应，把结论回填本文件并在 pocket 侧决定是否
  退役清理步骤。
- 本 handoff 只记录 pocket 侧改动；**未提交 git**（按用户惯例，由用户统一提交）。

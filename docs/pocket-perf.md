# pocket 冷开腿与壳字节（读数量法）

> 承载：冷开腿有界预算并行化的形态、三档 `/api/bot` 时延实测、壳字节计量口径、规则测试计数口径。架构面（判屏/归属闸）见 `docs/pocket-arch.md`。
> 出处：change `2026-12-12-merge-doc-pocket-docs-copy` 的 T3.1 / T3.2；每个读数行内标原始出处。行号均为 2026-12-12 本机实测。

## 冷开腿：两条串行宿主往返改成有界预算并行

形态四条 + `await` 位置不动这条等价性前提，共五条，可复用于其它首屏/冷开路径（reference 层条目在 `C:\Users\toast\.agents\skills\reference\engineering\engineering.md`，本卡 T5.1）：

- **两条串行宿主往返 → 单次起跑**：`startBootBotLegs(budgetMs)` 在 build 起跑时调一次（`lib/bridge.js:8530`），立刻返回 `workspaceId` / `roster` / `promise` / `settled` 四个句柄（定义见 `lib/bridge.js:8896`–`8930`），调用方不在起点 await。
- **并行**：这两条腿与同批 `list` / `settings` 一起放进 `Promise.all` 起跑（`lib/bridge.js:8533`），彼此没有数据依赖。
- **有界预算**：`POCKET_DOC_BOOT_BOT_BUDGET_MS` = 2 000 ms（`lib/bridge.js:1402`，等于 `BOT_WORKSPACE_PROBE_TIMEOUT_MS`，`lib/bridge.js:1393`）；roster 读本身也按同一预算 race 兜底（`lib/bridge.js:8912`、`:8880`–`8885`）。
- **失败沿用 kept 值**：超时或读失败时保留上次缓存 `id`、`view` 置 `null`、`ready=false`，留 `botPending` 交页侧补位（`lib/bridge.js:8914`–`8926`）；60 s TTL 内缓存命中则直接 `ready`、零额外往返（`lib/bridge.js:8899`–`8908`）。取值只早不晚，与改前超时后的取值同一份。
- **`await` 位置不动**：`workspaceId`（refresh 腿）的 await 仍在 `hiddenId` 之前（`lib/bridge.js:8607`–`8611`），roster 腿的 await 仍在 `landingSummary` 之前（`lib/bridge.js:8614`）；`awaiting` 必须在 `refreshBotWorkspaceId` 之后读（顺序约束原文见 `lib/bridge.js:8615`–`8618` 注释）——这条一行都没动。

## 三档 `/api/bot` 时延读数（改前 / 改后）

测法：进程内 bench，真 `lib/bridge.js`（`Object.create(LanMobileBridge.prototype)`）+ 零延迟 `invokeHarness` 桩，把 `/api/bot` 时延设成 120 ms / 900 ms / 挂起三档（出处：`F:\defws\.agents\flow\changes\archive\2026-12-08-fix-pocket-boot-build-cost\reflux.md:16`）。

- 120 ms 档，改前：179–182 ms
- 900 ms 档，改前：928–944 ms
- 挂起档，改前：32 034–32 043 ms
- 120 ms 档，改后：156–160 ms
- 900 ms 档，改后：272–287 ms
- 挂起档，改后：256–273 ms

（以上六个读数同一出处：`reflux.md:16`，父卡 `2026-12-08-fix-pocket-boot-build-cost` 的 reflux。）

- 挂起档那 32 s 不是抖动：同一读数行记明它是 `refresh` 2 001 ms + `botRoster` 30 002 ms，直接解释线上 1974 ms 的分布上界（出处：`reflux.md:16`）。
- 改后三档落进同一量级（156–287 ms），不再随宿主单次往返时延线性叠加——900 ms 档改后仍低于 300 ms，说明两条往返已从串行排队变成并行起跑后按预算收敛（出处同上）。
- 另一次同机采样（不同样本）记在 `lib/bridge.js:1396`–`1398` 的注释里：153–180 / 915–960 / 32 029–32 054 ms。口径与本表相同、样本不同，两处并存不矛盾；引用读数时以本节为准、并写明是哪一次。

## 壳字节口径：只量出货代码，注释不抵账

- 口径：壳字节只从剥离注释后的出货代码里量，剥注释的函数是 `stripAssetComments`（`lib/pages.js:1139`）；三个调用点：`lib/pages.js:1067`（css）、`:1068`（js）、`:1491`（行内脚本）。
- 直接后果：注释不进壳字节 ⇒ **删注释不减壳字节，删注释不抵账**；想压壳只能压出货代码本身。
- 读数（`tools/shell-bytes.mjs` 口径，worktree 与 `--rev 1449e978` 逐字段相同）：zh total 319999 / budget 328000 / headroom 8001；en total 319985 / headroom 8015（出处：`reflux.md:19`）。
- 那次 6 处 hunk 全在桥侧服务端逻辑、没进壳模板字符串，所以壳预算余量不变（出处：`reflux.md:19`）。
- 复算命令：`node tools/shell-bytes.mjs --json`（worktree）与 `node tools/shell-bytes.mjs --rev <sha> --json`（对照），在 `F:\defws\dsh-pocket-glide` 下跑（出处：`reflux.md:19`）。

## 测试计数口径：13 格

- `test/repo-hygiene.test.js` 的规则格数以 `^test(` 计数：**13 格**（2026-12-12 `ops_grep` count 复跑 = 13，文件 `test/repo-hygiene.test.js`）。
- 净 +7 = 16+4−13：三支新档 16 格 + 已改文件净增 4 − 删除 13（出处：成员卡 `2026-12-11-docs-pocket-test-count-copy/planning-context.md` 的证据锚；本卡 `tasks.md` T3.2）。
- 上游三处旧文案写作 3 格 / 12 格，与实测 13 格不符。本文件是校正后口径的载体，不追改归档卡正文（避免伪造当时自报读数；裁定见本卡 `design.md` 的 Design Decisions 表）。
- 复算命令：`grep -cE '^test\(' test/repo-hygiene.test.js`，在 `F:\defws\dsh-pocket-glide` 下跑。

## 引用锚与读数出处

| 对象 | 锚 / 出处 | 作用 |
|---|---|---|
| `POCKET_DOC_BOOT_BOT_BUDGET_MS` | `lib/bridge.js:1402` | 冷开两条 bot 腿的预算，2 000 ms |
| `startBootBotLegs` | `lib/bridge.js:8896`–`8930` | 单次起跑 + 并行 + 预算 + kept 值 |
| 起跑点 | `lib/bridge.js:8530` | build 里调一次，起点不 await |
| `await` 位置 | `lib/bridge.js:8607`–`8618` | 顺序约束，一行未动 |
| `stripAssetComments` | `lib/pages.js:1139` | 壳字节只量出货代码 |
| 三档时延 | `archive/2026-12-08-fix-pocket-boot-build-cost/reflux.md:16` | 改前 / 改后读数 |
| 壳字节读数 | `archive/2026-12-08-fix-pocket-boot-build-cost/reflux.md:19` | zh / en 的 total、budget、headroom |
| 规则格数 | `test/repo-hygiene.test.js` | `^test(` = 13 格 |

# Pocket 标题回归真机验收判定：不通过（2026-12-07）

## 判据来源
卡 `2026-12-06-fix-pocket-title-and-sync-overlay` 的 `design.md`：
- 回归 1 现场＝「主 BOT 卡展开，首行真名，其下约 11 行『未命名会话』」（design.md:21、38）。
- V1 判据＝首页真名，含 BOT 分段归属行（design.md:92）；C1＝标题批请求不再整批判死（design.md:79）。

## 本次真机读数（2026-12-07 20:51，宿主隧道 shipment-foot-etc-refurbished.trycloudflare.com）
- 用户截图 `Screenshot_20261207_205112_com.tencent.mm.jpg`（sha256 321ef83d…）：主 BOT 展开，首行「路由」真名（20:19 · maggie-gateway/group/pool），其下约 11 行仍「未命名会话」，虚线圈未读标记。
- 首行「路由」＝ `lib/pages.js:258` `botStage` 兜底（design.md:38 已认定），非本次修复目标；目标 11 行未变。

## 装载核验（壳确为修复版，排除缓存旧壳）
- 截图时刻 12:51:16 UTC 日志 `asset /app.js … h=571a5ae5885b cache=sw`；工作树现算 `mobilePageAssets({locale:'zh'}).js` 的 sha256 前 12＝`571a5ae5885b`，一致。
- 网桥 `/sw.js` 的 `V=pocket-aafbbe011c7d`＝工作树 shellBuild，一致。
- 结论：手机拿到的是修复版壳，旧壳缓存的借口不成立。

## 批请求与兜底读数
- 12-07 全天日志 `method=session.titles` 记录 0 条；12-06 该请求 15 条全 `__bridge/invalid-arguments`。C1 的观测面（本次真机复验时段）无失败记录，但也无成功记录可证。
- 会话目录 `F:\AgentData\dsh\data\sessions` 下抽 4 个日志里出现的 session id，均存在 `session-<id>/session.v4.jsonl.zstd`（c' 兜底要找的文件形状），即兜底有可达的文件。
- 首帧 `rows=0 verdict=painted hit=none`（12:51:17 UTC），与「首绘被批请求推迟」的现象一致。

## 判定
**不通过。** 修复版壳已装机，但回归 1 的 11 行标题仍未出真名，V1 未达。C4（桥侧无路径读真名）是否在真机生效无法从日志单独确认，但终态现象已足以否决。

## 打回要求（给 LEAD 会话 session-dce07d4c…）
1. 先回答「壳是修复版、批请求未报错，为什么 11 行仍是未命名」：是页侧 `titleRowsOnScreen()` 未把这些 ph 行收进批、还是桥侧 c' 兜底 stat 未命中、还是批请求根本没在真机发出（日志 0 条）。用本次日志与真机现象定位，不要只看单测绿。
2. 修到 11 行在真机出真名、首帧不再 `rows=0 hit=none`，再进 ship。
3. 本判定不替代 LEAD 的代码级成因报告与方案；流程仍走 flow 轨道。

## 落盘人
设计（Pixel），2026-12-07 21:46 东八区。

## 第二轮本地自验（2026-12-07 22:36，设计自跑，不替代真机复验）

第一轮真机不通过后，LEAD 会话按 `handoff/code-cause-report-20261207.md` 改了页侧与桥侧。本轮不占用用户重启，用无头浏览器按真机同款数据形状 + 工作树当前字节做本地端到端自验。

### 标题修复：通过（本地路径）
- 数据：11 个 BOT part 会话，每个日志首帧 message、次帧 `session/title` 真名「真名-1…11」；boot 把 11 个 id 放在 BOT 行的 `partSessionIds`（真机同款形状）。
- 读数：首帧 `rows=12 verdict=painted mode=embedded ms=130 hit=inRow`；主卡 12 行＝首行「路由」+ 真名-1…11；`unnamed=0`。
- RPC：`session.titles` 一次带 11 个仅 `{sessionId}` 的 item；桥日志 `session.titles items=11 found=11 ms=10`。对比第一轮真机日志 0 条／12-06 15 条 invalid-arguments，批请求页侧真发出、桥侧真命中。
- 字节：浏览器实际加载 `app.js?l=zh&h=58ce4c21c274`，等于工作树 `mobilePageAssets({locale:'zh'}).js` 的 sha256 前 12 位；`bytes=269559`。排除验错版本。

### 遮罩修复：通过（本地路径）
- boot 带 `tails['bot-main']`（2 条预载消息）时点开「路由」，80/300/700/1500/3100ms 五次采样 `#syncOverlay.hidden` 全为 `true`，「正在同步最新的消息」未出现。
- 代码侧：`showSyncOverlay()` 调用点只剩定义 `lib/pages.js:3320` 与 600ms 定时器回调 `lib/pages.js:3326`；`SYNC_OVERLAY_DELAY_MS=600`（`lib/pages.js:3323`，≥真机首帧 231ms 的 2 倍）。

### 测试：自己复跑，104/104 通过
`node --test test/first-frame-verdict.test.js test/landing-bot-cards.test.js test/listing-titles-on-demand.test.js test/nav-reload.test.js test/reentry-sync-reconcile.test.js test/session-titles.test.js test/sync-gate-visible-rows.test.js test/boot-ready-visible-rows.test.js` → tests 104 / pass 104 / fail 0 / duration_ms 1225。不信 LEAD 自报，本轮亲自跑。

### 未覆盖与放行条件
- 本地 fake 桥用同款数据形状，不是用户手机的真会话 id 与 SW 缓存态；真机 11 行是否出真名、进页是否还弹遮罩，仍需用户重启后按本判据复看。
- 未放行 commit / push / ship：工作树仍 9 个 M（`lib/bridge.js`、`lib/pages.js`、6 个 test、`tools/dsh-restart-now.ps1`）+ 一批 LEAD 临时未跟踪件；真机复验通过、临时件处置后再进 ship。
- 本轮临时探针 `F:/tmp/ui-probe-20261207`（13 个文件，11 个造数 zstd + 2 个 .mjs）已当场删除。

## 重启后真机首验读数（2026-12-08 01:04 宿主重启，PID 13256 启动 01:04:56）
- 桥 `127.0.0.1:43127` 监听 `0.0.0.0`，根路径 200；宿主监听 43127 与 GUI 64115 同为 PID 13256。
- **新代码已装载并生效**：重启后 01:07:39–01:07:54 桥日志出现 5 次 `session.titles items=12 found=12`（耗时 360–928ms）。对比第一轮真机「0 条」、12-06「15 条全 invalid-arguments」，这是修复的直接证据——批请求在真机发出、桥侧全部命中。
- 手机页在重启后仍活动（`kbprobe device=…` 持续到 01:14，`notify suppressed: phone page is live (路由)`），说明链路在重启后已重连。
- 本次无公网隧道（`cloudflared` 无进程、`mobile-bridge-settings.json` 的 `tunnel` 为空、日志无 tunnel 记录）；手机走 LAN `http://192.168.1.42:43127/`（实测根路径 200）。
- 仍待真人确认：手机主 BOT 卡 11 行是否视觉出真名、点开「路由」是否还弹「正在同步最新的消息」。这两项只有用户真机可见，未并入已通过。

## 第三轮：设计用真实手机会话自测真机页面（2026-12-08 01:26，判定不通过）

用户问「你为啥又不能自己测试了」后，不再把真机确认推给用户。取 `F:\AgentData\dsh\data\pocket\mobile-sessions.json` 里活跃手机会话的 token，用无头 Edge 加 `dsh_mobile` cookie 打开真实桥 `http://127.0.0.1:43127/`（同一份页面字节、同一份宿主数据），读真实 DOM。

### 标题修复：不通过
- 页面实际加载 `app.js?l=zh&h=58ce4c21c274`，与工作树当前字节一致（新代码确已装载）。
- 主 BOT 卡 `data-ws="bot:main"` 共 **73 行**，其中 **48 行显示「未命名会话」**；非 BOT 卡各行全部有真名。
- RPC 只有 **2 次** `session.titles`；每次 `titleMissing()` 最多收 `TITLE_BATCH_MAX=12` 个，`ensureTitles()` 发完一批就 `renderWorkspaces()`，没有循环补批。2 × 12 = 24 行拿到标题，其余 48 行永远 untitled。
- 与本地 fake 通过的原因：本地造数只有 11 行，一批 12 就够；真机 73 行超过单批上限，缺陷暴露。第一轮汇报的「逐批 continue」没有落进当前源码。

### 遮罩修复：通过（真实页面）
- 点开「路由」行后 100/350/750/1650/3450ms 五次采样 `#syncOverlay.hidden` 全为 `true`，「正在同步最新的消息」全程未出现；消息区 3→5→6 条正常上屏。
- 与本地读数一致，V3/V4 在真实页面成立。

### 临时件
- `F:/tmp/pocket-live-20261208/`（`probe.mjs`、`cards.mjs`、`out.json`、`cards.json`、`rows.txt`、`err.txt`）用完当场删除。

## 第四轮口径变更（2026-12-08 01:45，用户拍板）：BOT 单板块、每 BOT 一行

用户原话（paraphrase）：「不再分什么主 BOT 和其他 BOT，就直接是一行 BOT，所有的 BOT 都在一起……标题就叫 BOT，所有的 BOT 都在这一个板块里面，整个代码里面不再区分主 BOT 和其他 BOT。」

### 设计判据（本节即本轮验收口径）
- 主页只有一个 BOT 板块，标题「BOT」；群聊板块（rooms）不变，仍单独一块。
- 每个 BOT 恰好 1 行，路由也在其中；旧 part 不单独成行，点进该行后往上翻，走会话内已有的 `bot.earlier`（`lib/pages.js:2533`）。
- 行内「路由」标记保留，但只作行内标记，不再参与板块分组。
- 未读与时钟仍按该 BOT 全部 part 计算（`isNoticeUnread` lib/pages.js:2701、`botRowClock` lib/pages.js:2792 不动）。
- 隐藏 BOT 统一折叠在 BOT 板块内，不再只对「其他 BOT」卡生效。
- 代码里不再出现 main/other 的板块分组：`botStage` 的 ids、labels、zones、EMPTY_LABELS、BOT_ZONE_LABELS 一并合并为 bot/room 两组。

### 受影响代码与测试
`lib/pages.js:258` botStage、`lib/pages.js:1564-1567` labels、`lib/pages.js:2992` 隐藏折叠、`lib/pages.js:4275` EMPTY_LABELS、`lib/pages.js:4287` stageZones、`lib/bridge.js:1354` paintRows zones、`lib/bridge.js:2163` BOT_ZONE_LABELS；测试 landing-bot-cards、bot-part-clock、botpage-warm-counts、cross-bot-attribution、boot-preload-bot-hidden、card4-single-source、host-shape-contract。

### 验收读数
BOT 板块数=1、标题文本「BOT」、每个 BOT 行数=1、无「主 BOT」「其他 BOT」字样、session.titles 批数、点进路由后翻页条数。

本变更并入卡 `2026-12-06-fix-pocket-title-and-sync-overlay`，不另立卡。

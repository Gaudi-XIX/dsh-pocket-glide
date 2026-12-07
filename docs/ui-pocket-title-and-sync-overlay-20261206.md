# ui-pocket-title-and-sync-overlay-20261206：首页显示真名、进页不露同步遮罩

作者：设计（Pixel），2026-12-06。判据落盘件，配合 change `F:\defws\.agents\flow\changes\2026-12-06-fix-pocket-title-and-sync-overlay`。

## 1 用户看到的现象（2026-12-06 17:23，微信内真机）

- 首页「主 BOT」卡展开：第一行「路由 16:59 · agy/gemini-4-hydrogen」是真名，下面约 11 行全是「未命名会话」，行左侧虚线圈、右侧图钉。
- 点进「路由」：整页转圈 +「正在同步最新的消息」，之后才出内容。

## 2 该长什么样

- 首页每一条可见会话行（含归入 BOT 的分段行）都显示真名；只有会话本身从没起过标题，才允许显示兜底「未命名会话」。
- 标题跟首屏同批到，不许先显示「未命名会话」再跳成真名。
- 点进任一会话（含 BOT 分段行），第一屏直接出消息气泡，不露「正在同步最新的消息」遮罩。
- 只有真有同步耗时（本次尾巴未齐、无缓存命中、新消息未到）才允许短暂露遮罩；什么算「取不到」由 change 的 tasks 写明。

## 3 实测数字（真机经隧道 reseller-alumni-fellow-detector.trycloudflare.com；本地网桥 127.0.0.1:43127）

两侧 sw.js 摘要同为 `pocket-1ee336b6c85b`（分别 curl `http://127.0.0.1:43127/sw.js` 与隧道 `/sw.js`，sha256 `11f3d28da2c0cb25f556fe5aedf2cf11d10834969fd5aa1b36f48dcc3b9a1bc2`），证明新代码已上线；真机 app.js sha `b73c774f054a`（pocket.log 行 624/626/667/687/692 的 `h=b73c774f054a`）。17:23–17:28 的 first frame 脚本 URL 是隧道域名，不是 43127——43127 是本地网桥，真机经隧道访问。

| 读数 | 值 | 出处 |
| --- | --- | --- |
| 首页「未命名会话」 | 约 11 行（仅存真机截图，normalized 路径 `F:\AgentData\dsh\data\attachments\v1\objects\66\66d8faf2bbee059d35217d6186dea5d3b6674894acb3293e786d944f19443f26`） | 截图 Screenshot_20261206_172253_com.tencent.mm.jpg |
| `session.titles` 被拒 | 17:23–17:30 共 7 行 `__bridge/invalid-arguments` | pocket.log 行 628/631/633/636/674/675/685 |
| 真机复现错误串 | `items[].workspacePath must be a non-empty string.` | 带真机 cookie 打 /api/rpc；校验在 bridge.js `readArgumentText` |
| 进页首帧 | `rows=0 verdict=painted hit=none boot=yes`（17:23:14） | pocket.log 行 626 |
| 过渡卡 | `boot=syncing prewarm=no`（17:28:23） | pocket.log 行 669 |

## 4 验收判据（视觉侧硬判据）

- **V1 首页真名**：首页每一条可见行（含 BOT 分段归属行）显示会话真名；除会话本身无标题外，出现「未命名会话」即不通过。
- **V2 标题同批**：标题与首屏同批到达，不出现「未命名会话」→ 真名的二次跳变。
- **V3 进页不露遮罩**：点任一会话行到出现最后一条消息之间，不出现「正在同步最新的消息」；出现即不通过。
- **V4 遮罩例外**：V3 的唯一例外是本次确需等待同步（尾巴未齐且无缓存命中且新消息未到），判定口径须写进 tasks，未写明即不通过。

工程侧验收判据（C 系列）由 change 的 propose 阶段产出，本文件不写。代码级成因与方案三件套由 flow 内部产出，本文件只记录现象、该长什么样与视觉硬判据。

## 5 工程侧 C 判据（apply 期补记）

正本在 change `F:\defws\.agents\flow\changes\2026-12-06-fix-pocket-title-and-sync-overlay\design.md` 的 ④；此处只留索引与机械复跑命令（V1–V4 原文见上节，不改）。按上一节「C 系列本文件不写」的口径：判据权威只认 design ④，下表是索引与复跑命令，不是第二正本。

| 编号 | 判据 | 机械复跑 |
| --- | --- | --- |
| C1 | 首页标题批请求不再被整批判死 | 真机复验时段 `grep -c 'method=session.titles' pocket.log` > 0 且 `grep -c 'method=session.titles.*invalid-arguments' pocket.log` = 0 |
| C2 | 桥侧把空串按「未提供」吞掉，且不放宽超长路径校验 | `node --test test/session-titles.test.js`：空串/缺键/兜底命中/兜底未命中四条绿，既有 2000 字符 path 期望 `/workspacePath/` 报错仍绿 |
| C3 | 页侧不再发空串路径（负向守卫） | `grep -nF "workspacePath:typeof s.cwd==='string'?s.cwd:''" lib/pages.js` 与 `grep -nF "workspacePath:''" lib/pages.js` 均 0 命中；`grep -cF 'workspacePath:' lib/pages.js` ≥ 1（证明仍有行带真路径） |
| C4 | 无路径时仍读到真名；查不到时不造名字 | 只给 `sessionId` 命中 `session.v4.jsonl.zstd` 的 title；不存在的 id 返回 `title:null` 且整批 ok |
| C5 | 旧「同步 show」串归零，新延迟入口唯一 | 旧串 `if(painted||sessionBlank)hideSyncOverlay();else showSyncOverlay();` 0 命中；`grep -cF 'armSyncOverlay(' lib/pages.js` ≥ 2；`node --test test/nav-reload.test.js` 与 `node --test test/reentry-sync-reconcile.test.js` 更新后全绿 |
| C6 | V4 例外可判定：只有定时器能点亮遮罩 | `grep -cF 'showSyncOverlay()' lib/pages.js` = 2（定义处 + `armSyncOverlay` 内回调），逐条裁决；`hideSyncOverlay()` 调用点不减 |
| C7 | 首帧行数回升（V2 观测项） | 真机复验段 `first frame` 末行 `rows=` ≥ 1 且 `hit=inRow`；壳摘要与 `GET /sw.js` 的 `V=pocket-<digest>` 一致 |
| C8 | 全量回归：本卡归属红 0 条 | `node --test --test-concurrency=1 test/*.test.js` 的 `ℹ fail` ＝仓外基线红数 |

V1–V4 与 C 系列的映射见 design ⑤：V1→C1/C2/C4，V2→C1/C7，V3→C5/C6，V4→C6。


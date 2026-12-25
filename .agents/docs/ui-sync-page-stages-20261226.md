# 判据：同步页按真实网络路径显示（2026-12-26）

首页冷启动卡 `#bootOverlay` 的主位不再是四个静态总数，而是真实取数路径：

1. 行一 `data-k="list"`：「正在取会话清单」，清单落地打勾 `✓`；
2. 行二 `data-k="tails"`：「正在取各对话最新内容（已 N / 共 M 条）」——分母只数真正缺尾巴的行，
   `tFresh` 命中 / `tailSettled` 到顶 / 失败封顶的行不计；分子随每批返回递增；
3. 行三 `data-k="fill"`（初始 hidden）：仅 `fillTail` 有在飞会话时出现：「正在补齐 N 条对话的整屏内容（第 k 页）」；
4. 行四 `data-k="ready"`：`L.ready`（已就绪）。

判定要点：

- **打勾**＝该步数据到手（`tS.list` / `tS.doned`），不是定时器到点；
- **约 N 秒** 只在本轮有该步骤实测 RTT 样本时出现（每类最近 5 个样本取中位数），无样本不显示；
- 四个静态总数（BOT 与群 / 工作区 / 会话 / 消息）只在折叠的 `<details class="bd">`「详情」里，
  主位不可见；数据门（`ovState[0..3]`）与 `syncReady` 口径原样保留；
- 判据 2 的实质不动：`visibleRowsReady`（`tStat().m===0` 且已画出行或空集）仍是唯一放行门；
  `tS` 只影响卡面文字，不参与放行判断。

对应实现：`lib/pages.js` 的 `tS`/`tRtt`/`tSay`、`requestVisibleTails`、`fillTail`、卡段 `gD/gP/ovFail`。
回归：`test/pocket-sync-page-stages.test.js`（四行口径、分母、并发 2 批、RTT 提示）；
预算与折叠后的静态行仍由 `test/boot-overlay-counts.test.js` / `test/sync-flow-ready.test.js` 钉住。
实测读数见 `.agents/docs/verify-sync-page-stages-20261226.md`。

## 兄弟判据

- `ui-sync-flow-ready-20261224.md`：收卡门（首帧满屏才直进）；本卡未改该门，只改卡面。
- `ui-sync-overlay-bounded-20261224.md`：同步遮罩有界；本卡未改遮罩生命周期。

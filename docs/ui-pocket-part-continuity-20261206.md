# ui-pocket-part-continuity-20261206：BOT 分段后首页与进页该长什么样

作者：设计（Pixel），2026-12-06。判据落盘件，配合 change `F:\defws\.agents\flow\changes\2026-12-06-fix-pocket-bot-part-continuity\planning-context.md`。

## 1 用户看到的现象（2026-12-06 10:23–10:24）

- 首页：设计 BOT 行只有「设计／时间／`magpie-gateway/group/pool`」，没有红点，没有最后一条消息的任何痕迹；其他 BOT 行同样只有名字＋时间＋模型徽标。
- 点进去：先露「正在加载消息」，随后会话里只有他 10:24 发的那句与我的回复，**10:12 那条回复不见了**；顶部「加载更多消息」点了没反应。

## 2 该长什么样

- 首页一行＝一个 BOT 的**全部对话**：未读看整条对话的最新一条消息，不看最新那个分段。空分段（只有交接单）不单独点亮、不给更新时间的假读数。
- 进页：有预载就不该再露一次「正在加载消息」；第一屏就该是他最后看到的位置往前推，接着往上翻能一路翻到这条对话的第一句——中间不出现「这个分段之前没有了」的断层。
- 分段是 DS Bot 的内部行为，用户界面上不露出「几个会话」的痕迹。

## 3 实测数字（本机活网桥）

| 场景 | 实测 |
| --- | --- |
| 进 idle BOT 会话（tail 可用） | 首帧 105 ms（路由）/ 87 ms（仓库）出内容，不露加载卡 |
| 进当前分段（tail=pending 或 seed 无 tail） | 104 ms 露「正在加载消息」，再出内容 |
| 「加载更多消息」点击 | 无反应；`bot.earlier` 返回的 2 条里 1 条 `sessionId` 属旧分段 → 整批被 `pages.js:2525` 拒收 |
| 设计 BOT 在 `session.list` 里的行 | 3 行（a8764a7c / e059222a / 4e6ad887），都 `blank:false`、都带 `botName=设计`；首页只留最新一行 |

证据截图（改动前）：`F:\defws\.agents\flow\changes\2026-12-06-fix-pocket-bot-part-continuity\evidence\before-home.png`（首页）、`before-more-click.png`（点开「加载更多消息」之后的会话）、`before-after-click.png`（点击后仍无旧消息）。

## 4 验收口径

见同 change 的 planning-context.md §4 的 C1–C5；视觉侧只补两条硬判据：

- **V1 首页**：BOT 行的红点与时间，必须与「进这条对话第一屏能看到的最新一条消息」一致；两者错开即不通过。
- **V2 进页**：从点行到出现最后一条消息，中间不得出现「正在加载消息」；出现即不通过（tail 取不到的错误态除外，需在 tasks.md 写明何时算取不到）。

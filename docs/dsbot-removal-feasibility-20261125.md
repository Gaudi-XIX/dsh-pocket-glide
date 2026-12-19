# Pocket 内 dsbot 内容撤除可行性调研（2026-11-25）

> 调研时间：2026-11-25 22:50（代码基准：dsh-pocket-glide HEAD 8b42490）。用户需求：随时可能停用 dsbot，届时 Pocket 里的 dsbot 内容必须能**迅速整块撤除**；dsbot 内容与普通对话形态不得耦合。

## 一、现状耦合面盘点（grep 实测）

- 标识符计数：`botSection|botSessions|botStage|bot:main|botTeamPrefetch|sessionOwnership` 在 lib\pages.js 命中 19 处、lib\bridge.js 命中 31 处。
- 耦合形态是**命名函数 + 调用点**，不是散布式：
  - `botStage()`（lib\pages.js:258）——三张 Bot 卡（bot:main / bot:other / bot:room）的唯一生成点；
  - `botTeamPrefetchContext()`（lib\bridge.js:1832、:8404）——桥侧团队预取与未剥离时间戳；
  - `sessionOwnership()`（lib\pages.js:233-235，串号卡 839c7f7 引入）——每行归属标注；
  - 桥通道：`bot.team` RPC、`bot.earlier` RPC（含 provenance 三重门）、boot.team、landing.zones 的 BOT 三区；
  - 渲染位：主页三张 Bot 卡与 Bot 会话行（botTag 标注）、会话页标题栏 ownLabel。
- 普通对话主干（会话列表、读写、PIN、隧道、四格过渡卡的工作区腿）与上述标识符无交叉，dsbot 内容全部走独立命名通道。

## 二、撤除预演（停用 dsbot 时动什么）

1. **UI 板块**：三张 Bot 卡由 `botStage(team,…)` 出卡，`team` 为空/缺失时 cards=[]、整块不渲染（现成行为，2026-11-21 可行性调研已确认）——撤除即摘掉 `botStage` 调用点与 bot 卡渲染分支，不碰工作区卡。
2. **桥通道**：摘 `bot.team`/`bot.earlier` RPC 路由与 `botTeamPrefetchContext`；boot/landing 载荷里的 team、zones.main/other/room 字段一并停发。
3. **归属层**：`sessionOwnership` 的 bot 分支收敛（unknown 归未分组桶），普通会话判类不受影响。
4. **判据连带**：预载卡 d82d2b6（BOT 会话进预载）、第三格卡 8b42490（wsRows 台账）、判据 C（earlier 不自动拉）等验收判据都锚在 BOT 通路上，撤除时这些判据须一并重钉；第三格 wsRows 台账天然支持 BOT 行摘除后回落纯工作区行。

## 三、结论

- dsbot 在 Pocket 里**已经是独立板块形态**（独立出卡函数、独立 RPC、独立渲染分支），撤除=摘有限个命名调用点，不动普通对话主干——满足「迅速整块撤除」要求。
- 硬约束（已入工作区规则）：dsbot 相关功能必须维持可选挂载形态——dsbot 不在时整块不渲染、不占位、不报错、不发请求；代码集中在命名函数与调用点，禁止向普通会话链路散布。撤除成本不得随功能增长而上升。
- 2026-11-21 的「DS Bot 单独板块」可行性调研结论（mnemon document b7f804c1）与本调研互为补充：那次定形态，这次盘撤除面。

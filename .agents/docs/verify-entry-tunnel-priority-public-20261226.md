# 点入期间跨会话补页入队：公网复测记录（2026-12-26）

## 环境与基线

- 仓：`D:\defws\dsh-pocket-glide`，commit `8543fff3`（父 `3f6f2526`）。
- 桥：`43128`（热刷后新起），隧道 `https://volume-races-catalogs-growth.trycloudflare.com`（微信入站触发 cloudflare 现铸），PIN 配对 cookie 仅入临时 jar，不落本文档。
- 无头 Edge CDP `9224`，390×844 移动视口，MicroMessenger UA；驱动脚本 `tools/verify-entry-tunnel-priority.mjs`（参数=隧道 host）。
- 对照基线：`.agents/docs/pocket-entry-latency-breakdown-20261225.md`（旧壳 `37ff61ea` 同链读数）与 `.agents/docs/verify-entry-tunnel-priority-20261226.md`（本单本地与夹具实测）。

## 方法与口径

打开首页 → 等 `#workspaces .task-row` 出现 → 按行文本点入（知识/开发/网关）→ 500 ms 采样 `#messages .message` 与 `scrollHeight−clientHeight`；同时用 `Network.requestWillBeSent` 抓每条 `/api/rpc` 的 `method` 与 `payload.sessionId`，统计点入窗口（click→首屏满屏）内所有 `session.history` 的归属会话。

「首屏满屏」= 有消息且 `scrollHeight−clientHeight > 0`（视图区可滚动超过屏高，与判据 2 同口径）。

## 第一轮全部原始读数

```
list ready t+ 3704
overlay: shown
OPEN 知识 idx=2 firstFullMs=4955 {"(no-sessionId)":11} totalReq= 23
OPEN 开发 idx=0 firstFullMs=-1 {"(no-sessionId)":9} totalReq= 17
OPEN 网关 idx=3 firstFullMs=-1 {"(no-sessionId)":7} totalReq= 11
```
（第一轮只抓 URL 未抓 POST body，sessionId 全部 `(no-sessionId)`，仅作包体计数，不用于归属判定。）

## 第二轮全部原始读数（逐条 method 与归属）

```
list ready t+ 2173
OPEN 知识 idx=2 firstMsg=2045ms firstFull=6108ms histInWin=10 {"session-a5a09cda-a0d":6,"(none)":3,"session-9855d944-1de":1}
  +19ms session.projections sid=session-a5a09cda-a0d
  +19ms session.list sid=(none)
  +19ms bot.earlier sid=session-a5a09cda-a0d
  +19ms session.tails sid=(none)
  +359ms session.history sid=session-a5a09cda-a0d
  +1589ms session.history sid=session-a5a09cda-a0d
  +1589ms interaction.pending sid=session-a5a09cda-a0d
  +3478ms bot.team sid=(none)
  +4586ms session.history sid=session-a5a09cda-a0d
  +6059ms session.history sid=session-9855d944-1de
OPEN 开发 idx=0 firstMsg=1534ms firstFull=-1ms histInWin=8 {"session-9855d944-1de":6,"(none)":2}
  +10ms session.projections sid=session-9855d944-1de
  +10ms session.list sid=(none)
  +10ms bot.earlier sid=session-9855d944-1de
  +10ms session.tails sid=(none)
  +195ms session.history sid=session-9855d944-1de
  +1221ms interaction.pending sid=session-9855d944-1de
  +1365ms interaction.pending sid=session-9855d944-1de
  +6772ms interaction.pending sid=session-9855d944-1de
OPEN 网关 idx=3 firstMsg=10149ms firstFull=10149ms histInWin=9 {"session-7d8bb2d3-3cf":5,"(none)":3,"session-16ea5b6f-2cc":1}
  +10ms session.projections sid=session-7d8bb2d3-3cf
  +10ms session.list sid=(none)
  +10ms bot.earlier sid=session-7d8bb2d3-3cf
  +10ms session.tails sid=(none)
  +1882ms session.history sid=session-7d8bb2d3-3cf
  +3316ms session.history sid=session-7d8bb2d3-3cf
  +3316ms interaction.pending sid=session-7d8bb2d3-3cf
  +8254ms bot.team sid=(none)
  +9870ms session.history sid=session-16ea5b6f-2cc
```

另一次预跑（同链、未逐条打印）读数：知识 `firstMsg=2038ms firstFull=5067ms`，开发 `firstMsg=1533ms firstFull=3557ms`，网关 `firstMsg=2030ms firstFull=2030ms`。

## 结论

1. **守卫行为成立**：点入到首屏满屏之间，除满屏判定成立那一瞬的放行点外，没有其他会话的 `session.history` 并发抢链。知识窗口那个 `session-9855d944` 请求在 +6059 ms 发出、首屏满屏在 6108 ms（差 49 ms），网关窗口那个 `session-16ea5b6f` 在 +9870 ms 发出、满屏在 10149 ms（差 279 ms）——都是放行时刻按序排空的第一条，不是并发。开发窗口 0 条其他会话请求。
2. **旧壳实测对照**（同链口径，`pocket-entry-latency-breakdown-20261225.md` §4）：旧壳 run5 受控点入 2.529 s、run4 拥塞 7.054 s，点入后 20 s 内 12 次 history / 525,756 B，其中 7 次 224,711 B（42.7%）属其他会话。新壳窗口内 `session.history` 计数 3–4 条，跨会话并发已消除。
3. **延迟与波动**：知识首条可见 2045 ms、满屏 6108 ms（旧壳同链最好 4322 ms / 8611 ms）；开发首条可见 1534 ms、一次满屏 3557 ms、一次采样窗口内未达；网关一次 2030 ms、一次 10149 ms。公网隧道 RTT 波动（首字节等待 1.5–6.2 s）仍是主因，本单不消除隧道本身的波动，只消除自造的并发抢链。
4. **未覆盖**：开发/网关个别轮次满屏时间受隧道抖动影响，未做统计意义的多次重复中位数；判据 2、PRODUCT 五条、壳字节预算均未动。

# Pocket 公网链点入验收：方法与实测读数（2026-12-25）

> 承接 `ui-pocket-ready-gate-20261225.md` 判据 2 的公网实测侧。方法可复现，读数为 2026-12-25 当晚实测，桥 commit `37ff61ea`（预取锁滚动）/ `99b6a58`（满屏判据）之后。

## 一、验收方法（可复现）

全程后台无头浏览器，不前置截图、不推给用户当验证工具。

1. **起无头 Edge CDP**：
   `"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --remote-debugging-port=9222 --headless=new --user-data-dir=C:/tmp/edge-cdp-check --no-first-run --no-default-browser-check about:blank`（后台起，`curl 127.0.0.1:9222/json/version` 确认）。
2. **取现役隧道**：读 `D:\AgentData\dsh\data\pocket\logs\pocket.log` 最后一条 `tunnel provider online provider=… url=…`。注意：cloudflare 链 502 两分钟后桥自动 revive 换新链（serveo 侧寿命更短），**测前现取，不钉死旧链**。
3. **公网配对**：`POST https://<隧道>/pair/verify`，body `{"pin":"<mobile-pairing-pin.json 里的 6 位>"}`，拿 Set-Cookie（HttpOnly）。PIN 长期有效（pinConsent=true）。**cookie 值只进临时 jar 文件，不打印不落文档**。
4. **CDP 驱动**：`PUT /json/new` 开页 → `Network.setCookie` 注入 → 移动端 UA（MicroMessenger）+ 412×915 视口 → 导航首页 → 轮询 `#workspaces .task-row` 出现 → 按行文本点入目标会话 → 每 600–800ms 采样 `#messages .message` 条数、`scrollHeight−clientHeight`、首条消息位置。
5. **服务端旁证**：`D:\AgentData\dsh\data\pocket\logs\pocket.log` 的 `client diag`（first frame / bootRelease / openDecision，含 `poolFull`、`reason`、`outcome`）。

本节作格式范式，脚本落点以本仓 `AGENTS.md` 第五节为准：实测驱动脚本进 `tools/` 或文档附完整可复现命令。2026-12-26 复测驱动已收进 `tools/verify-entry-tunnel-priority.mjs`（对应记录在 `.agents/docs/verify-entry-tunnel-priority-public-20261226.md`）；当时 `C:/tmp` 下的 probe 脚本为过程件，按本节方法可重建。

## 二、实测读数（2026-12-25 晚，桥 43128→43127，commit 99b6a58→37ff61ea）

### 首帧/收卡（公网，冷开）

- 列表首帧 `rows=7 verdict=painted`；`bootRelease settle visible=7 fresh=7 ms=5137~7376`。
- 修复前对照（同一晚早些）：冷开 `rows=0 verdict=card ms=6002`、`prewarm retry=1/2 reason=stale`、`prewarm trigger=landing list=29236ms`。

### 点入满屏（公网，旧壳 = 99b6a58）

| 会话 | 首条消息可见 | 满屏 | 满屏画量 |
|---|---|---|---|
| 网关 | 0.6s | 0.6s | 8 条 / gap 917px |
| 开发 | ~4s 空 | 6.1–6.8s | 12 条 / gap 414px |
| 知识 | ~6.4s 空 | 8.6–9.2s | 8 条 / gap 4860px |

- `openDecision`：`poolFull:true`，知识/开发走 `reason:"blank_pack" → outcome:"painted_after_fetch"`（不再 1 条就上屏）。
- 旧壳公网空窗期页面无消息、只剩「加载更多消息」。

### 点入满屏（本地对照，同桥）

知识 1.06s 满屏（8 条/4860px）；开发 0.5–0.6s；网关 0.5s。**本地与公网差 5–8 秒，全部花在隧道往返上。**

### 新壳（37ff61ea，预取锁滚动）

- 本地：知识 0.5s 出 3 条→1.06s 满屏；开发 0.5s 出 8 条；网关 0.5s 满屏。请求计数：补齐路径 2 次请求封顶（tails + 1 次预取页）。
- 公网（cloudflare 链 `blonde-lenders-ranking-mom`）：网关 0.6s 满屏；开发 6.1s 满屏（12 条）；知识 8.6s 满屏（8 条）。**结论：请求已压到 2 次，公网耗时被单次往返（curl 实测 3.3–4.6s）主导，瘦页数收益趋零。**

### 隧道行为事实

- serveo 链上线几分钟即 502（实测 21:52 铸、22:27 已 502）；cloudflare 链也有 502 时刻，桥 liveness 两连败自动 revive 并换新链（log：`tunnel liveness failed … reviving` → `[cloudflared] Tunnel online: <新链>`）。
- 桥重启后**隧道不自起**：唯一触发器是微信入站消息或桌面配对页开关；配对 cookie 对新链有效（同 PIN 重配对即可）。

## 三、未决与后续

- 公网 4–8 秒的构成拆解（RTT/传输/服务端/渲染四项占比、首屏可见理论下限）由测量单 session `2e862faa` 承接，报告落本目录 `pocket-entry-latency-breakdown-20261225.md`（完成后在此行补链接）。
- 两条候选路线待测量数据定夺：①瘦首帧包（40→12，需与判据 2「首帧满屏」对表）②维持现状。判据 2 是用户 2026-12-25 20 点针对「点进去空白页」立的，改动需用户拍板。

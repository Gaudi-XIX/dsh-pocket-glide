# 配对凭证到期死局：修复验收（2026-12-03）

验收对象：commit `53ebed1`（fix(pocket): repair pairing expiry recovery），作者＝LEAD 工作会话，本地未 push。
验收人：设计（Pixel）。判据来源：`F:\DSBOT\docs\ui-pocket-pair-expired-20261203.md`。
结论：**通过**，四条必改全部落地，三条不许动全部守住；尚欠一次宿主重启与一次用户手动配对。

## 我核了什么（不信自报，全部自己跑）

- 工作树：`git status` 无已跟踪改动，commit 只含 13 文件（`lib/constants.js` 6 行、`lib/pages.js` 62 行、3 个新测试、10 个既有测试档），无无关重构。
- 定向测试：`node --test test/pairing-confirm-budget.test.js test/pairing-expiry-copy.test.js test/desktop-expiry-reminder.test.js` → 9/9 pass。
- 全量测试：`node --test --test-concurrency=1 test/*.test.js` → 2291 tests / 2288 pass / **1 fail** / 2 skipped，与开发自报一致。
- 那条红：`test/boot-preload-bot-hidden.test.js` 读 `../../.agents/flow/changes/archive/2026-11-25-fix-pocket-preload-bot-sessions/handoff/*.json`，该目录在盘上已不存在（归档卡丢失，且不在 git 里），与本次改动无关，属既有环境缺口。
- 独立渲染机检（我自己写的一次性 `node -e`，未落盘）：桌面配对页 HTML 中 `id="pendingPairings"` 位于 `class="mode-panel"` 之后、`id="connection"` 之前；`id="expiryBanner"` 同在 `#connection` 之前；`data-action="pair-approve"` 存在；7 天横幅文案在页内。移动端两页（重连页、PIN 页）均定义并可调用 `showPairWaitHint`，`#pairWaitHint` 元素存在；`fail()` 的重扫链接由 `opts.allowRescan` 控制。

## 逐条对照判据

| 判据 | 结果 | 证据 |
| --- | --- | --- |
| 1 手机等待文案写明真实动作 | 通过 | `lib/pages.js:4247` 新增 `showPairWaitHint`；`:4389`/`:4836` 输 PIN 后立即显示「请到电脑上打开 Pocket 配对页，点『允许』；手机保持此页不要退出。」；按钮文案改「等待电脑端确认…」 |
| 2 服务端 TTL 与客户端等待预算一致 | 通过 | `lib/constants.js:405` `PAIR_CONFIRM_TTL_MS = 180_000`；`lib/pages.js:4242` `PAIR_CONFIRM_MAX_WAIT_MS=${PAIR_CONFIRM_TTL_MS - PAIR_POLL_AFTER_MS}`＝178000，同一常量派生，不再各说各话 |
| 3 超时/被拒不再引导重新扫码 | 通过 | 新增 `confirmExpired`；`confirmDenied` 改写；两者都指向电脑点「允许」。`fail(msg,{allowRescan:...})` 只在 `unavailable`/`netFailed` 时才追加重扫链接，确认类失败不给 |
| 4 桌面待确认请求任意页签首屏可见 + 到期续期入口 | 通过 | 待确认卡上移到页头（`mode-panel` 后、`#connection` 前）；新增 7 天到期横幅（`renderExpiryBanner`，数据来自 `poll()` 的 `j.connectedDevices`）；设备卡加「还剩 N 天到期」徽标 |
| 不许动：30 天绝对期限 | 守住 | `MOBILE_COOKIE_TTL_MS` 无差分 |
| 不许动：design #4a 桌面确认门 | 守住 | 确认门保留，只是变可达、可懂 |
| 不许动：不做无关重构 | 守住 | diff 全在配对与设备面板域 |

## 还没做成的

- **生效需要重启宿主**：`PAIR_CONFIRM_TTL_MS` 在 bridge 进程启动时导入，改后须重启（`F:\defws\scripts\dsh-restart-now.ps1`，只能用户跑）。`lib/pages.js` 由 `mobilePageAssets()` 每请求现读，文案已即时生效。
- **真机配对未走**：我这侧没有手机，装不上。用户需在电脑打开 Pocket 配对页，手机输 PIN `000061`，电脑点「允许」。
- **截图走查**：开发在 stub `/desktop` 390×844 下做过；我核的是结构、顺序、CSS 与独立渲染输出，未另出截图（本仓无 playwright 依赖）。

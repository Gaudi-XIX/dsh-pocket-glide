# 冷启动 / 会话内同步页 K/N 与共用两行实测记录（2026-12-30）

- 对象：`lib/pages.js` 的 `transitionCopy` / `bootPocketRows` / `bootStepsMarkup` / `bootRows` / `chatSyncRows` / `syncOverlayHtml` / `setChatSyncState` / `showSyncOverlay` / `tS` / `bootKn` / `tSay` 与重试清账；放行门 `visibleRowsReady()` / `tSyncNow()` 未改。
- 覆盖两单：①冷启动 `#bootOverlay` 第一行「已同步 K/N 个对话」；②会话内 `#syncOverlay` 复用同一套两行骨架与行状态、复用同一枚 Logo DOM。
- 实测环境：Windows，PowerShell `npm test`，无头 Microsoft Edge 159（CDP，390×844 @2x），草稿目录 `D:/work-session/_drafts/20261230-pocket-sync-kn/`。

## 1. 壳字节（`mobilePageAssets({locale})` 的 css+js）

| 时点 | zh（css + js） | en（css + js） | 预算 345,000 余量 zh / en |
|---|---|---|---|
| 改动前（80d42264，此前记录） | 336,724 | 336,656 | 8,276 / 8,344 |
| 单A收口（此前记录） | 336,984 | 336,920 | 8,016 / 8,080 |
| 两单合并最终（现行文件） | 336,964（css 48,117 + js 288,847） | 336,903（css 48,117 + js 288,786） | **8,036 / 8,097** |

`ASSET_BUDGET_BYTES = 345_000`、`ASSET_MIN_HEADROOM_BYTES = 8_000` 未动。最终余量靠：删共享构造器里运行时无人读的 `data-k` 副本、去掉重试按钮未使用的 `type="button"`、以及此前压缩旧账本注释 / 撤 `L.received` 死键 / 复用 `bootKn`。`chatSyncRows` 从尾段 helper 区间挪到同步遮罩函数族旁（同作用域、按名抽取不变，字节不变）。

## 2. 测试读数

- 同步相关 21 文件串行：`tests 267 / pass 267 / fail 0`（含 `test/mobile-assets.test.js` 预算断言）。
- 全量 `npm test`（PowerShell 串行）：`tests 2791 / pass 2784 / fail 2 / skipped 5`。两条红为既有基线 `test/host-shape-contract.test.js`（`the Bot page view keeps reading the fields ds-bot actually sends` 与 `the pinned contract snapshot matches the installed ds-bot`），系 ds-bot alpha fixture 漂移（pinned 0.4.15 vs installed 0.5.0-alpha.2），与本单无关，未改 `test/fixtures/ds-bot-host-shape.json`。完整日志：`D:/work-session/_drafts/20261230-pocket-sync-kn/npm-test.log`。

## 3. 冷启动无头 UI 读数

入口：`renderMobilePage({locale, boot: JSON.stringify(payload)})` 真出货文档，由本地 Node HTTP 服务供页；驱动脚本 `D:/work-session/_drafts/20261230-pocket-sync-kn/ui-accept.mjs`。

| 状态 | 行1（cls / tail） | 行2（cls / tail） | 行 y / 高 | 字号 / 行高 | 溢出 |
|---|---|---|---|---|---|
| 名单落地前 | `is-active` / `—` | `boot-step`（未点亮）/ `—` | 451.3 / 482.8，各 31.5 | 行 13px / 19.5px，尾 12px | 无 |
| 进行中（N=12，K=7） | `is-active` / `已同步 7/12 个对话` | `is-active` / `已同步 16 条消息` | 451.3 / 482.8，各 31.5 | 同上 | 无 |
| 完成（N=12） | `is-done` / `已同步 12/12 个对话` | `is-done` / `已同步 30 条消息` | 451.3 / 482.8，各 31.5 | 同上 | 无 |

卡 x=25、宽 340、高 117，三态一致；两行纵坐标全程不跳；进行中两行同刻 active，完成一起 is-done，稳定约 350ms dwell 后隐藏卡。en 长数（N=120）此前实测 `Synced 120/120 conversations` + `Synced 300 messages`，无折行。

## 4. 会话内同步页无头 UI 读数（`#syncOverlay`）

驱动脚本 `D:/work-session/_drafts/20261230-pocket-sync-kn/ui-overlay-accept.mjs`：先等 `#bootOverlay.hidden`，再调真 `showSyncOverlay` / `setChatSyncState` / `chatSyncRows`。

| 状态 | 行1（cls / tail） | 行2（cls / tail） | 附加面板 | 卡 x/w/h | 行 y / 高 | 溢出 |
|---|---|---|---|---|---|---|
| loading | `is-active` / `—` | `is-active` / `—` | 无 | 25/340/117 | 451.3 / 482.8，各 31.5 | 无 |
| 进行中（单会话 X=2） | `is-active` / `—` | `is-active` / `已同步 2 条消息` | 无 | 25/340/117 | 451.3 / 482.8 | 无 |
| 慢速 | `is-active` / `—` | `is-active` / `已同步 2 条消息` | slow 可见 | 25/340/138 | 440.8 / 472.3 | 无 |
| 失败 | `is-active` / `—` | `is-active` / `已同步 2 条消息` | error 可见（含重试） | 25/340/204.5 | 407.5 / 439 | 无 |
| 完成 | `is-done` / `已同步 1/1 个对话` | `is-done` / `已同步 2 条消息` | 无 | 25/340/117 | 451.3 / 482.8 | 无 |

slow/error 时卡整体上移、行间距 31.5 与字号 13px/19.5px 不变、无折行溢出。

### Logo 复用

- `/app-icon?ui=1` 请求：开机 2 次（header + 冷启动 brand 并行），反复 `hideSyncOverlay()/showSyncOverlay()` 3 次后仍 2 次，`iconRequestsAddedByOverlay = 0`。
- DOM：`#syncOverlay` 内 `img` 1 枚、`#bootOverlay` 内 0 枚；`brandReused = true`、`brandStillSame = true`。显示时把 `#bootOverlay` 唯一 `.brand` 节点整体 `insertBefore` 搬进 `#syncOverlay`，不二次请求/解码；`syncOverlayHtml` 源码不含 `transitionBrandRow`。

## 5. 截图与几何产物

- 冷启动：`shot-loading.png`、`shot-syncing.png`、`shot-done.png`、`shot-after-release.png`、`shot-en-done-120.png`
- 会话内：`shot-chat-loading.png`、`shot-chat-syncing.png`、`shot-chat-slow.png`、`shot-chat-error.png`、`shot-chat-done.png`
- 原始几何：`ui-geometry.json`（冷启动）、`ui-overlay-geometry.json`（会话内 + Logo 请求计数）
- 全量日志：`npm-test.log`
- 目录：`D:/work-session/_drafts/20261230-pocket-sync-kn/`

看图结论与限制：截图暗底亮字；以 PNG 像素解码字符灰度图逐张走查，可见首帧仅行1 亮、进行中两行同亮且左右列对齐、完成态两行变暗带删除线，无折行/挤压/重叠/裁切。**限制**：本机 CUA 对 `dllhost`/`DeepSeek Harness` 的 `getApp` 审批超时且 Edge 窗口 `getScreenshot` 报 `WINDOW_CHANGED`，未能在图像查看器中肉眼直看原 PNG，按房规标注该直看项受限；像素图与几何读数已覆盖排版与状态验收。

## 6. 生效路径与风险

改动在 `lib/pages.js`（壳资产），需下次重启宿主/重载手机页才下发到手机；本次未重启宿主、未改 `D:/DSH`、未 push。

已知语义点：`chatSyncRows` 以 `ready`（`bootLatestReady`）同时决定行1/行2 的 done，故会话内「syncing」档在真实会话已就绪时表现为两行 is-done，随后由 `contentUp` 收卡；这是真实就绪结果，不是提前置完成。slow/error 下两行仍反映真实行状态。

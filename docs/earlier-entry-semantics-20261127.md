# 「往更早」单一入口交接口径

> 坐标基准：`dsh-pocket-glide` HEAD `6f66fc4`（全部行号按该基线现盘 `grep -n` 实测；若后续改动导致行号漂移，用第七节的内容锚重定位）。
> 本文档是会话页「往更早」的常驻交接口径：单一入口语义、门公式、重画钩子、终态判据、反例与复核命令。

## 一、口径一句话

任何时刻**至多一个可点入口**的「往更早」：本轮（older 链）没翻完时只有本轮按钮，本轮翻到底后本轮按钮转成 disabled 状态行、跨轮 earlier 行才出现并成为唯一可点入口。裁决者是门函数 `earlierEntryReady()`，两个入口的出现权由它独占；单入口不靠隐藏或禁用某个按钮实现，是靠门把跨轮入口推迟到本轮终态之后。

## 二、门：earlierEntryReady()

门体（`lib/pages.js:2553`，逐字）：

```
function earlierEntryReady(){return !olderHasMore&&!olderBusy&&!olderRunBusy&&(transcriptHasContent()||olderExhausted)}
```

五个输入各自的声明/置位点（`olderHasMore`＝本轮 older 链是否还有下一页）：

| 输入 | 含义 | 写点 |
|---|---|---|
| `olderHasMore` | 本轮 older 链是否还有下一页 | `:2569`（`fetchOlderPage` 拉取后按 `value.hasMore===true` 置）、`:3084`（`applyHistory` 两分支之一）、`:1847`（初值 `false`）、`:3072`（close 重置） |
| `olderBusy` | 单次 `fetchOlderPage` 在飞 | `:2567`（进 try 前置 true）、`:2569` finally 置 false |
| `olderRunBusy` | `loadOlder` 整轮下拉链在飞 | `:2582`（置 true）、`:2584` finally 置 false |
| `transcriptHasContent()` | 屏上是否有内容（定义 `:1864`，读 `streamEvents`/`olderEvents`） | 写点：`:3110`（流式快照 merge）、`:2569`（olderEvents 追加）、`:3072`（重置） |
| `olderExhausted` | 本轮 older 链已翻到底 | `:2569`（`if(!olderHasMore)olderExhausted=true`）、`:1847`（初值） |

第四项里的 `(transcriptHasContent()||olderExhausted)` 是冷开窄窗口的空轮保护：首屏还没内容、older 链也还没翻过时，两个入口都不出现，避免空屏上同时亮出两行。

门为真/为假枚举：

- **门为真**＝`olderBusy=false` 且 `olderRunBusy=false` 且屏上有内容，且（`olderHasMore=true` 或 `olderExhausted=true`）。两种局面：①本轮没翻完（`olderHasMore=true`）——本轮按钮由 `canAsk` 独立裁决为可点，earlier 行也放行，但 earlier 行的存在以本轮收尾后的重画钩子为准（见第三节）；②本轮翻到底（`olderHasMore=false` 且 `olderExhausted=true`）——earlier 行成为唯一可点入口。
- **门为假**＝`olderBusy`/`olderRunBusy` 任一为真（拉取在飞，earlier 行收起避免误点）；或 `olderHasMore=false` 且 `olderExhausted=false`（本轮下拉还没走到头，跨轮入口不该出现）；或屏上无内容且 `olderExhausted=false`（冷开空轮保护）。

门不含 `fillBusy`：其释放点 `finally{fillBusy=false}` 被 `test/pages-state-reset.test.js:533` 与 `test/stream-watermark.test.js:460` 字面锁死，取它进门就要动测试；且 `fillBusy` 只覆盖 transcript 回填一个瞬时动作，不参与入口裁决。

## 三、三处重画钩子（门值写点后必重画）

三处钩子（上一卡 `abae274` 新增）逐字：

| 行号 | 位置 | 语句 |
|---|---|---|
| `:2569` | `fetchOlderPage` 的 `finally` | `try{paintEarlierFeed()}catch(e){showError('chatError',e)}` |
| `:2584` | `loadOlder` 的 `finally` | `try{paintEarlierFeed()}catch(e){showError('chatError',e)}` |
| `:3088` | `applyHistory` 尾部 | `try{paintEarlierFeed()}catch(e){showError('chatError',e)}` |

- `:2569`（`fetchOlderPage` 的 `finally`）：本轮向下翻完一页，`olderHasMore` 可能刚翻转成假，门值在此刻定形，须立即重画。
- `:2584`（`loadOlder` 的 `finally`）：下拉链收尾，`olderRunBusy` 由真转假，门重新放行，须立即重画。
- `:3088`（`applyHistory` 尾部）：历史轮询与流式快照两条路径都经过这里。`applyHistory` 定义在 `:3073`，调用方为 `:3110`（流式快照帧）与 `:3337`（历史轮询帧），两条路径都会走到尾部钩子。

三行与各 `finally` 里既有的 `try{renderOlderButton()}catch(e){showError('chatError',e)}` 同构。全文该钩子行恰好 3 处（`grep -cF` = 3）。

## 四、全部 paintEarlierFeed 调用点（6 次 / 5 行）

全景：5 行 6 次调用；定义在 `:2533`（不计入调用）。

| 行号 | 归属 | 说明 |
|---|---|---|
| `:2530`×2 | `fetchEarlierPage` | 置 `earlierBusy=true` 后调 `paintEarlierFeed()` 画一次；`finally` 里清锁后再调一次 |
| `:2536` | `startEarlierParts` | 打开会话只初始化与调 `paintEarlierFeed()` 画一次，不发起拉取 |
| `:2569` | `fetchOlderPage` 的 `finally` | 调 `paintEarlierFeed()`；钩子（上一卡新增） |
| `:2584` | `loadOlder` 的 `finally` | 调 `paintEarlierFeed()`；钩子（上一卡新增） |
| `:3088` | `applyHistory` 尾部 | 调 `paintEarlierFeed()`；钩子（上一卡新增） |

「三处钩子」专指 `:2569/:2584/:3088` 这三个上一卡新增的门值写点；`:2530`/`:2536` 是既有调用点，不是钩子。计数解释：`grep -o 'paintEarlierFeed(' lib/pages.js | wc -l` = 7，即 6 次调用 + `:2533` 定义 1 处。

## 五、终态同屏：disabled 行不算入口

「可点入口」判据＝带 `data-older="1"` / `data-earlier="1"` 且无 `disabled` 属性。disabled 行留在屏上属视觉状态行，不计入口；「同屏出现几行」与「有几个可点入口」是两回事。

- 本轮按钮（`lib/pages.js:2511`）：`disabled` 由 `(busy||!canAsk?' disabled':'')` 决定，`canAsk=olderHasMore||(!transcriptHasContent()&&!olderExhausted)`。
- earlier 行（`lib/pages.js:2528`）：先过门 `if(earlierDone||!earlierEntryReady())return'';`，`disabled` 只由 `(busy?' disabled':'')` 决定。
- 点击分发（`lib/pages.js:3646`）双守卫：`if(older&&!older.disabled){void loadOlder();return}` / `if(more&&!more.disabled){void fetchEarlierPage();return}`——disabled 行点了不进任何分支。

终态取值推演：`olderHasMore=false` 且屏上有内容 ⇒ `canAsk=false` ⇒ 本轮按钮带 `disabled` 属性仍画在屏上，label 走 `L.olderStart`；另一侧终态 `earlierBusy=false` ⇒ earlier 行可点。终态同屏两行、恰好一个可点入口。

## 六、反例：两个并列入口会怎样

abae274 之前 `earlierMoreRowHtml` 只看 `earlierDone`（可核：`git show abae274~1:lib/pages.js`，`if(earlierDone)return''` 恰 1 处），本轮到底后两行同时 enabled，后果四条：

1. 两条不同通道同时可选：`data-older` → `loadOlder` 补本轮 `session.history`；`data-earlier` → `fetchEarlierPage` 拉跨轮 `bot.earlier`。语义歧义。
2. 两套互不加锁的 busy（`olderBusy`/`olderRunBusy` 与 `earlierBusy`）⇒ 并发拉取、重复插入。
3. 两处各自做高度补偿（`:2533` 的 `scrollTop` 增量补偿 + 整屏重画拼接）⇒ 视线上跳。
4. 整屏重画 `:2550` 把 `earlierPartsHtml()` 与本轮按钮依次拼在消息上方 ⇒ 用户看到两个「往更早」。

判据落地：门把「出现权」收敛到 `earlierEntryReady()`，`test/earlier-parts.test.js` 已按此锁定（引用测试名，不复制断言正文）。

## 七、复核命令与既有文档对照

全部命令在 `F:/defws/dsh-pocket-glide`（或同基线 worktree）下实跑：

```bash
grep -n 'earlierEntryReady' lib/pages.js          # :2528 接门、:2553 定义
grep -o 'paintEarlierFeed(' lib/pages.js | wc -l   # 7（6 调用 + :2533 定义）
grep -nF "<钩子行串，逐字见第三节表格>" lib/pages.js
                                                   # 3 行：2569 / 2584 / 3088
grep -cF 'data-older="1"' lib/pages.js             # 1
grep -cF 'data-earlier="1"' lib/pages.js           # 1
grep -cF 'if(older&&!older.disabled)' lib/pages.js # 1
grep -cF 'if(more&&!more.disabled)' lib/pages.js   # 1
grep -nF 'box.innerHTML=earlierPartsHtml()+' lib/pages.js  # 1 行（:2550）
grep -rln earlierEntryReady docs/ | wc -l          # 本文档落地前 0 → 落地后 1
grep -n '两条并列入口\|两个入口\|两个按钮' docs/GUI-CHECKLIST.md 'docs/HANDOFF-手机页跳跃-loadOlder连补重画-20261024.md'  # 0 行（exit 1）
git show abae274~1:lib/pages.js | grep -cF "if(earlierDone)return''"  # 1（反例形态）
```

坐标说明：行号基准 `6f66fc4`；漂移时用三条内容锚重定位——门体串（第二节代码块全文）、钩子行串（第三节表格语句列）、属性串 `data-earlier="1"`。

既有文档对照（本卡判定为不改）：

| 位置 | 内容 | 判定 |
|---|---|---|
| `docs/GUI-CHECKLIST.md:77`（场景 10 ④） | 下拉提示的两种终局文案 | 终态未提同屏还会多一行 earlier 入口——不完整但不相抵 |
| `docs/GUI-CHECKLIST.md:98`（场景 30） | 跳顶走查 | 与单一入口不矛盾 |
| `docs/GUI-CHECKLIST.md:110`（场景 42） | 走查场景 | 与单一入口不矛盾 |
| `docs/HANDOFF-手机页跳跃-loadOlder连补重画-20261024.md:92` | 拼接顺序 | 与单一入口不矛盾 |
| `docs/HANDOFF-手机页跳跃-loadOlder连补重画-20261024.md:356` | earlier 区独立重画 | 与单一入口不矛盾 |

两份旧文档断言均仍成立、不构成相抵；终态屏现在多一行 `data-earlier="1"`，常驻口径以本文档为准。

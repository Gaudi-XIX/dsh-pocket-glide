# workspace.list 载荷判据：只发分类结果，不发分类名单（2026-12-14）

本机实测（交付仓 HEAD `50244e7e` + change `2026-12-12-perf-pocket-ws-payload-slim` 的改动，Windows 11 +
bundled node，真 `lib/bridge.js` + canonical 夹具）。复算命令与逐字读数见
`test/ws-payload-slim.test.js`（`node --test test/ws-payload-slim.test.js`）。

## 一、判据

```text
workspace.list 回包 = { items, pinnedSessionIds, [ungroupedSessionIds], [archivedUnclaimedIds],
                        [hiddenWsDeclared], [idListsDeferred] }
不得再出现 archivedSessionIds / hiddenSessionIds
```

- **两张全量 id 表不再上线**。它们是静态内容（只在归档/屏蔽变化时变），页面上一共有三处用途
  （未分组桶、pending-created 去重、过渡页预载排除），全是分类用途，没有一处需要「名单」本身。
- **桶由桥算、页面不自算**。`ungroupedSessionIds` 由桥侧用页侧同一份 `unclaimedSessionIds`
  （`lib/pages.js` 导出，页面与桥共用同一份函数体）在「本趟点名的行集 − 可见工作区成员 −
  Bot 卡成员 − 隐藏工作区成员 − 已归档」上算出。页面拿到数组就照画：**0 条是有效读数（不画卡），
  不是「未知」**。
- **分类不可用时只发 `idListsDeferred: true`**，三件都不发，页侧保持旧状态（fail-closed）。
  发空数组会把「未知」读成「没有」——那是 2026-10-28 Truth-Guard 抓过的 fail-open 窗口。
- **`hiddenWsDeclared` 只表示「有一个工作区被屏蔽」，不含成员**。页侧过渡页的隐藏名单由
  「未归属 − 桶」在页侧还原（桶已排隐藏与已归档行，差集对预载排除是超集、方向安全）。
- **`this.workspaceSnapshot` 内部状态一字不动**：出货面只造新对象，`workspace/follow` 还要往里折。

## 二、读数（同一份数据、同一口径）

| 项 | 改造前 | 改造后 |
|---|---|---|
| `workspace.list` 回包 | 429,602 B | **42,683 B**（−386,919 B / −90.1%） |
| 其中 archivedSessionIds | 335,357 B（5,782 条） | 0（键下线） |
| 其中 hiddenSessionIds | 53,593 B（957 条） | 0（键下线） |
| 其中 items | 40,533 B | 40,533 B（不变） |
| boot 首发包 | 390,974 B | 390,974 B（差值 0，boot 侧零改动） |

夹具 = 现网规模的 catalogue 3,695 行（3,660 工作区成员 + 30 条真未归属 + 5 条归档在册），
两张名单用真机 id 量级（44×`x` 后缀）。propose 期同口径读数 429,598 B / 426,165 B，前者差 4 B
（夹具标题字节），后者的 ws 半边与 design 描述不自洽——归因见 change 卡的
`tests/ws-payload-before.txt`。

## 三、守卫与回退

- 守卫：`test/ws-payload-slim.test.js`（字节、两腿桶同集合、三件取值、内部快照零改写、
  坏数据/旧格式四形态、pending-created 每趟都跑）；`test/boot-id-lists-deferred.test.js` 的 B 段已翻转。
- 回退路径：页面侧 `serverUngroupedIds` 非数组 ⇒ 旧推导路径（`unclaimedSessionIds` +
  `hiddenWsListed` 早退）；桥侧分类不可用 ⇒ `idListsDeferred`。两个方向都按「字段缺席走旧路径」实现。
- 已知代价（design D3/D4 决定）：过渡页隐藏名单改为页侧推导；pending-created 归档臂只有
  「归档 ∩ 未归属」可见，已归档且不在 catalogue 的手机侧占位行留到下一次进页（不写数据、不画不存在的行）。

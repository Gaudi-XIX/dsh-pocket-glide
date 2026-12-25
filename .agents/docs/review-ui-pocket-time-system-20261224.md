# 审查报告（三审）：UI 判据「Pocket 会话时间体系统一」

- 轮次：三审（续投原审查会话，只喂修订稿，重核改动相邻面）
- 被审件：`.agents/docs/ui-pocket-time-system-20261224.md`（修订稿 94 行，revision `229344da…`）
- 一审【退回修改】1 必改 + 5 建议 → 二审【退回修改】3 必改 → 本稿九处修订

## 一、复述

判据要解决手机页时间混乱：过程折叠卡整类无时间、运行中状态没有用时、更早行没有钟。做法是三件——过程卡 summary 行尾补宿主 `_time` min–max 时钟、按 2026-10-22 既有口径恢复「深度求索中，用时 X」与 1s 计时器、更早行把宿主 `item.time` 接进既有 `renderMessageTail`——并把退役符号守卫与测试沙箱按「退役的继续退役、恢复的改正向断言」同步改写，全程不抬壳字节预算（zh 余恰 8000 贴硬底）。

## 二、判定

【通过】

## 三、核心理由

二审三条必改全部按闭合形态落文并与盘上事实逐字相符：守卫行号 L313-339 与 grep 锚点一致；`timer` 反向断言错误结论已删除、五符号反向循环整体替换并写明旧 `statusLabel` 局部变量 `timer` 与 `dur*` 在 `formatElapsed` 内的事实；pages-process-render statusSandbox 与 stop-pending 沙箱的恢复形状按 `0b13261b^` 旧实现逐项点名；判据 2 字面恢复旧值原样（含 ` ···` 与 en 单位尾随空格）；判据 8 改为声明/属性集合核对；判据 1 注明 chevron 顺位；状态行如实写「待三审」。无阻塞性必改项。

## 四、发现清单

### 必改项（阻塞放行）

无。

### 建议项（不阻塞）

1. [判据 2/7 位置提示] `formatElapsed` 在 `0b13261b^` 的旧位置是 L2149，位于 `renderMessageTail`（L2152）**之前**；照旧位置恢复则 tail 切片（`between('function renderMessageTail(', 'function syncPromptUi(')`）只含 composer 注释、L331 绿。若实现把 `formatElapsed` 插到 `renderMessageTail` 与 `syncPromptUi` 之间，切片会含 `'Elapsed'` 使 L331 红。建议判据 2 或 7 注明「`formatElapsed` 按旧位置放在 `renderMessageTail` 之前」。
2. [状态行 L5] 三审通过后把「独立审查进行中…待续投三审」更新为「已过独立审查（三审【通过】）」。
3. [判据 7 L71] 「补『有钟时带用时』正向钉」可顺带钉 `sandbox.set('clock', {start, now, local})` 驱动钩子（旧形状 L457 的 `set('clock',…)`），与 `0b13261b^` 旧测试「the status row beats with the elapsed clock」同款。

## 五、三审修订面逐条核对

- ① 守卫行号 L67：`test(` L313、`const retired = [` L314、清单 L314-319、`const tail = between(` L330、tail 断言 L331、`const status = between(` L332、反向循环 L333-335、正向键循环 L336-338——与 grep -n 锚点逐项一致 ✓。
- ② L70：反向循环整体替换为「无宿主钟读数时 `statusLabel() === L.deepDiving`」反向钉 + 正向断言；明示不得保留任何 `!status.includes('Elapsed'|'timer'|'durHour'|'durMin'|'durSec')`；写明旧 `statusLabel` 局部变量 `timer`（`const spent=runningElapsedMs(),timer=…`、`+timer`、`return timer||L.deepDiving`）与 `dur*` 在 `formatElapsed` 内；tail 断言 L331 保留（旧/现切片均只含 composer 注释，无 `Elapsed`）✓。
- ③ L71：pages-process-render statusSandbox 现 names L401、state L403 属实；`0b13261b^:test/pages-process-render.test.js:440-462` 旧形状确含 names `formatElapsed/runningElapsedMs`、state `turnElapsedHostStart:0,turnElapsedShown:0`、let 绑定（`turnElapsedHostStart=state.turnElapsedHostStart,turnElapsedShown=state.turnElapsedShown`）与 `set('clock',{start,now,local})` 驱动钩子；L424-425 裸文案断言在 `hostClockAt=0` 下仍绿（`runningElapsedMs` 见 `turnElapsedHostStart<=0` 返回 0 → 裸 `L.deepDiving`）✓。
- ④ L72：stop-pending 现 L47-80 只提取 `statusLabel/statusLineHtml/syncTurnStatus`、`L` 仅三键、无 elapsed 状态属实；`0b13261b^:test/stop-pending.test.js:45-90` 旧形状确含 `let turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null`、`const runningElapsedMs=()=>turnElapsedShown`、`L.deepDivingFor/durHour/durMin/durSec`、`formatElapsed` stub、`startTurnStatusTimer/stopTurnStatusTimer/syncTurnStatusLabel` stub ✓。
- ⑤ L73：机械自查扩为两类（符号名引用面 `grep -rl "turnElapsedHostStart" test/`；提取执行面 `grep -n 'statusLabel\|renderMessageTail\|processCardHtml' test/` 逐个确认 names/state/stub）；惰性引用面五处同步保留 ✓。
- ⑥ L50/L84：`deepDivingFor` 旧值原样含尾部 ` ···`（zh `'深度求索中，用时{duration} ···'`、en `'Deep diving, {duration} ···'`）；`durHour/durMin/durSec` en `'h '`/`'m '`/`'s'` 前两带尾随空格；验收 2 `深度求索中，用时12秒 ···`、65s→`1分5秒`（旧 `formatElapsed`：`if(sec>=60)out+=min+L.durMin;out+=rest+L.durSec` 不补零）、1h05m30s→`1小时5分30秒`、940ms→`1秒`、retry 原样拼 `L.deepDivingFor` 文本——与 `0b13261b^:lib/pages.js:1687-1690、2149、2511` 逐字一致 ✓。
- ⑦ L75：判据 8 改为声明/属性集合核对（四条：`margin-left:auto`、`font-size:11px`、`color:var(--muted)`、`font-variant-numeric:tabular-nums`），不依赖书写顺序 ✓。
- ⑧ L46：判据 1 注明 `activity-chevron`（`flex:none`，非绝对定位）位于时钟左侧、时钟为 `<summary>` 内最后一个元素 ✓。
- ⑨ L5：状态行改为「独立审查进行中…待续投三审」✓。

## 六、审查不到位反思（第三轮）

二审已列两条模式并落盘由发起方执行：`sed-eyeball-line-count`（行号靠 sed 目测误数，改 grep -n 锚点）、`symbol-grep-blind-to-extract-sandbox`（提取执行型沙箱不在符号名 grep 命中面）。三审新增一条轻量模式：

- **模式名**：`between-slice-guard-vs-restored-placement`
  - 触发条件：守卫用 `between('function A(', 'function B(')` 切片做子串否定断言，而恢复的旧函数名恰好含被禁子串（如 `formatElapsed` 含 `Elapsed`），且恢复位置落在 A、B 之间。
  - 正确动作：恢复旧函数前先查它是否落在任何 `between` 切片内；按旧位置恢复（`formatElapsed` 在 `renderMessageTail` 之前），或在判据里钉住放置位置。
  - 来源：本次三审——二审仅断言 tail L331 保留，未点明 `formatElapsed` 位置依赖；三审补为建议 1。

## 七、核验范围

本轮重核：修订稿全文 94 行；`0b13261b^:lib/pages.js` 的 `durHour/durMin/durSec/deepDivingFor` 字面（L1687-1690）、`formatElapsed`（L2149）、`renderMessageTail`（L2152）、`syncPromptUi`（L2160）、`statusLabel`（L2511）；`0b13261b^:test/pages-process-render.test.js:440-462` 旧沙箱形状；`0b13261b^:test/stop-pending.test.js:45-90` 旧沙箱形状；现 `lib/pages.js:2143-2149` 与旧 `2152-2160` tail 切片内容。未重跑：全量测试、预算实测（一审已实测 zh 8000 / en 8033）、真实日志解压。

# 审查报告：Pocket 进页同步流程与「主页已就绪」的真实口径（三审）

## 一、复述

本稿现以 `titleRowsOnScreen()` 全部可见会话持有新鲜尾巴或明确终态作为主页 `#bootOverlay` 收卡条件，由收卡门循环驱动既有批量尾巴通道，并分别约束正常收卡出口、主页失败真值表、重试可点性、可观测性及两本预算账。相较二审，新增 A–E 唯一真值表，B 类逐行失败留卡并给出可命中的卡内重试路径，C 类只在非连接类顶层数据异常时沿用 `ovFail`；事实结论也已把首帧与收卡时刻分开。

## 二、判定

【通过】

## 三、核心理由

前两轮全部阻塞项已闭合，未发现新的放行级缺陷：失败后果不再冲突，重试按钮的命中链与事件落点已写入约束和验收，实测与推断边界一致；第一层 `intent`、`truth` 与第二层 `ponytail`、`karpathy-guidelines` 均无阻塞项。

## 四、发现清单

### 必改项（阻塞放行）

无。

### 建议项（不阻塞）

1. **[位置：被审件:82] 验收已具备机械断言；落地后可用真机补一次 B 类重试点击冒烟。** 假 DOM 中“计算样式 `pointer-events` 非 `none` + 从按钮冒泡触发委托”已能卡住二审指出的缺陷；真机冒烟只用于额外确认真实浏览器的继承与命中行为，不构成新的放行条件。

### 复审核销记录

1. **失败态冲突已消除。** 被审件:56-60 的 A–E 表明确：A 类 `timeout/transport/disconnected` 保持可见、不调 `ovFailOut`；B 类逐行耗尽保持可见并卡内重试；只有 C 类非连接顶层数据异常允许按旧路收起且仅显示 `#listError` 文本、无按钮、不得称已就绪。与 `lib/pages.js:4202` 原文「`}catch(e){if(!(e&&(e.timeout||e.transport||e.disconnected))){if(ovFailOut)ovFailOut();showError('listError',e)}}`」及 `:4159`「`...bootOv.hidden=true;`」一致；判据 5（被审件:64）只把 C 列为例外，验收 4e、5a、5c 按表分别断言，二审必改 1 已闭合。

2. **重试可点性已形成完整边界。** 现网 `lib/pages.js:1312` 仍为 `#bootOverlay{pointer-events:none}`，`:3723` 的 `[data-reload]` 仍只绑 `$('messages')`；被审件:66-68 针对 B 类失败态限定只对卡内重试按钮及必要包含块放开 `pointer-events:auto`、父层仍 `none`、离开失败态或收卡后恢复，并指定 `#bootOverlay` 作用域委托 `closest('[data-boot-retry]')`，禁止复用 `[data-reload]`、禁止写入隐藏 `#messages`。验收 5b（:82）要求计算样式非 `none`、从按钮真实 click 冒泡触发、禁止直调内部函数，并断言按钮位于 `#bootOverlay .card`、退出后不再可命中。二审必改 2 已闭合。

3. **事实基线已统一降级。** `pocket.log:478` 原文仍为「`...rows=84 verdict=painted mode=none ms=3293 ... ready=complete boot=no ... card=pending`」；被审件:23 已写「文档到首帧 1.889 秒；首帧时卡片仍 `card=pending`，实际收卡时刻没有日志记录」，:44 的已证（日志）只保留首帧 1.889 秒/`card=pending` 与 85.3 秒时 45/84 `filled`，:45 将放行瞬间缺失数、`poolHit/poolFresh` 与第二次遮罩分支列为未证。二审必改 3 已闭合。

4. **两条建议与相邻面已纳入。** 被审件:50 把“单飞”限定为同一 `sessionId` 任一时刻不重复在途，不要求全局单批；`TAIL_CACHE_MAX` 首选 ≥84（建议 ≥128）的纯数字常量以保留正则抽取，动态表达式须同批更新测试并留回执；验收 1（:76）同步改写。判据 1/3/6 继续分别守住无固定停留、旧包不上屏、已过审会话内遮罩不混入主页卡；判据 7、8 保留 `openDecision/bootRelease` 证据与壳资产、boot 载荷两本账。版本锚点经盘上核对：`.git/refs/heads/main` 为 `1faf0c44a26da98c6d81661b6a72f07b7f80a3d9`。

[DISPATCH DONE]

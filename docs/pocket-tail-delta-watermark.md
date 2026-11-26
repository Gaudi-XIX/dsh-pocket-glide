# 增量尾巴包协议（session.tails have / delta / base）

> 调研/撰写时间：2026-11-26。落地 change：`fix-pocket-tails-delta-watermark`。面向 `dsh-pocket-glide` 的手机尾巴包链路。

## 1. 为什么需要增量

尾巴包（`session.tails` RPC）原先每次都下发整包 `events`。会话无新消息时这整包是重复字节。本协议让手机把自己已缓存的尾巴包水位随请求上报，桥侧据此只下发水位之后的事件，减少重复下发；手机侧把增量拼回本地基底，得到与整包一致的结果。

首趟 PIN、目录腿不在本协议范围。第四格（会话消息数）的口径不变，见 §5。

## 2. 线上形状

请求侧（手机 → 桥），三处 `session.tails` 调用点都带 `have`：

```
{ sessions: [...], have: { <sessionId>: { s, n, f, u } }, ... }
```

`have` 是可选对象。没有 `have`、没有该会话条目、或条目形状不合法时，该会话走整包，行为与本协议上线前逐字一致。

- `s`：本地尾巴包中最大的合法 `seq`（整数，切点水位）
- `n`：本地尾巴包事件数（整数，`0 < n <= 40`，40 即 `TAIL_MAX_RECORDS`）
- `f`：本地尾巴包中最小的合法 `seq`（整数，`f <= s`）
- `u`：本地 `tailArmedAt[id]`（数值），**只作诊断，不参与切点**

响应侧（桥 → 手机），通过校验的会话从整包：

```
{ updatedAt, events, hasMore }
```

削成增量：

```
{ updatedAt, delta, hasMore, base: { s, n, f } }
```

- `delta = events.filter(e => e.event.seq > s)`，即水位之后的事件；**空 delta 合法**
- `base` 回显校验通过的 `s/n/f`，供手机核对
- `error` / `timeout` marker 原样保留，不参与削包

## 3. 桥侧校验与回退条件

桥侧 `deltaTailsForHave(tails, have)` 逐会话判断。任一条不满足，**该会话保持整包**，count 不变：

1. `have` 不是对象 → 整包
2. 该会话没有 have 条目，或条目不是对象 → 整包
3. `s`、`n`、`f` 任一不是 `Number.isSafeInteger` → 整包
4. `n <= 0` 或 `n > 40`（`TAIL_MAX_RECORDS`）→ 整包
5. `f > s` → 整包
6. `s` 不出现在本次该会话 `events` 的合法 seq 集合里 → 整包

事件取 seq 的口径与 `lib/pages.js` 的 `eventSeq` 相同：

```
function eventSeq(entry){const e=entry&&(entry.event||entry);const s=e&&e.seq;return typeof s==='number'?s:-1}
```

桥侧没有导出该函数，就地写了同名同式的小函数，不改 `pages.js` 的导出面。切点用 `seq`，不用 `updatedAt`。

## 4. 桥无状态前提

桥侧**不保存**任何按设备/会话的水印账本。`have` 由手机 localStorage 持有并随每次请求上报，桥只做一次性的形状校验和按 `s` 过滤。同一 `have` 重复请求得到同一 `delta`（幂等），桥不需要知道手机是否真的收到了上一次响应。

这条前提是回退安全性的基础：手机上报的水印只来自它自己本地 `tailCache` 的 pack，桥不会凭空提高水位；一旦本地基底丢失（localStorage 被清、容量驱逐），手机就没有合法 `have`，桥自然回退整包，不会丢消息。

## 5. 第四格（会话消息数）为什么不缩

第四格统计的是「这次同步下发的会话消息行数，缓存命中也算」（用户 2026-11-25 10:10 口径）。这个数必须由本次取到的**全量** `tails` 计算：桥侧在削包之前先跑 `preloadMessageCount(tails, complete)`，`stage:{messages}` 与 `value.messages` 同值，`complete` 语义不变；削包只改 `tails` 里各会话的事件列表，不改 `messages`。

削包前后同数由 `test/tails-delta-watermark.test.js` 的专例钉住。把第四格改成按 `delta` 计算会把「手机已缓存、缓存命中也算」的行漏掉，直接违反口径，所以第四格绝不随尾巴包一起缩。

## 6. 手机侧落点

- localStorage key：`dsh_pocket_tail_base`，形状 `Record<id,{text,time,pack,filled:true,u:number}>`，容量 `TAIL_BASE_MAX=12`，按插入顺序驱逐。
- `loadTailBase()` 启动恢复进 `tailCache` + `tailArmedAt`；`saveTailBase(id,entry)` 写回并按上限驱逐。
- `absorbTail(id,hit,stamp)` 统一吸收：整包走 `extractTail(hit.events)` / `tailPack(hit.events)`；增量走 `tailPack(local.pack.concat(hit.delta))` 重算再 `extractTail`。两条路径写同一个 key、同一种形状 `{text,time,pack,filled:true}`。
- `tailHave(ids)` 从 `tailCache` 的 pack 现算 `s/n/f/u`；没有合法 seq 的会话不写 have。

同 fixture 下，整包路径与增量路径合并后的 pack 深相等，由 `test/tails-delta-watermark-pages.test.js` 钉住。

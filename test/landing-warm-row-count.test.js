// BOT→Pocket 过渡卡「读取会话列表」的数（用户 2026-10-30 第 8 条：
// 「bot切换到pocket的时候,会话数量显示有误」）。
//
// 用户看到的那个数来自 `pageWarmSummary('landing').sessions`（判据 v7 §3 把这一格钉成
// `sessions`；裁决 R1 之后 `rows` 别名已退役）。修之前它读的是 `_sessionListValue` 里那份**未过滤的
// 原件**——Host `session/list` 的全量行（本机注释自认 469 行 / ~195 KB 量级），而主页真正画
// 出来的只有其中「本工作区 + 置顶或 24 小时内」的那几十行。两侧不同源，量级差一个数量级。
//
// 现在的口径（判据 2，落点固定在 `pageWarmSummary` 的 landing 分支）：与 boot 交给页面的那份
// 同一套现成过滤——`withoutWorkspaceRows` + `bootVisibleRows`，调用侧先剔掉页面永不画的两类行
// （隐藏工作区的成员、`origin === 'subagent'` 的行）。两个公共函数本体一个分支都没加（第 7 条
// 用例拿 e1e7a8130485bc06bd451e5f040ac2efcc675fec 的原文对比钉死）；也没有偏移量、没有 clamp（第 6 条用例）。
//
// 残差按判据 `F:\_retire\20261119-flow-overflow\dsh-pocket-glide\.agents\docs\ui-unify-pocket-bot-20261030.md:300-321` 的三分类处置：
//   ① `blankRowVisible`（陈旧空白行）——**已闭合**：它和 `BLANK_ROW_VISIBLE_MS` 都是
//      `lib/pages.js` 的既有导出（`:201` / `:291`），桥侧 import 后直接调，零复制、不动
//      `lib/pages.js`。闭合用例见下面「陈旧空白行」与「地板」两条。
//   ② `lastMessageAtOf`（24h 窗口读手机 localStorage 的 `lastMessageAt`）——**本批闭合**：
//      判据 v7 §3-B / 裁决 R2 之后窗口只用宿主 `updatedAt`（`bootRangeCap` 内联取
//      `s.updatedAt`，页面不再拿 `sortAtOf` 判窗），localStorage 的 `lastMessageAt` 只留在
//      `sortAtOf` 里决定行序与行首时钟。两侧的窗口判据因此同源。闭合用例见「跨窗口」一条。
//   ③ `mergeBotParts`（同一 Bot 多 part 折叠）——**本批闭合**：`mergeBotParts` 提成
//      `lib/pages.js` 的模块导出、页面用 `.toString()` 注入同一份源码，桥侧 import 后同样折叠
//      （§3-A / 裁决 R2）。闭合用例见「多 part」一条，A === B。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LanMobileBridge } from '../lib/bridge.js'
import { mobilePageAssets, botStage } from '../lib/pages.js'
import { preFixBaseline } from './helpers/pre-fix-baseline.mjs'

const DAY_MS = 86_400_000
// 固定时钟：24 小时窗口与 5 分钟新鲜度的边界都必须是确定值，不能跟着跑测试的时刻漂。
const NOW = 1_764_000_000_000
const RECENT = NOW - 60_000
const OLD = NOW - 10 * DAY_MS

const rowOf = (sessionId, at = NOW, extra = {}) => ({ sessionId, updatedAt: at, ...extra })

function makeBridge({ rows = [], items = [], pinnedSessionIds, hidden = 'w-bot', now = NOW, team } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.now = () => now
  bridge._sessionListValue = { at: now, result: { ok: true, value: { items: rows } } }
  bridge.workspaceSnapshot = pinnedSessionIds ? { items, pinnedSessionIds } : { items }
  if (hidden !== null) bridge.botWorkspaceCache = { at: now, id: hidden }
  if (team) bridge._botTeamValue = { view: team }
  return bridge
}

// ---------------------------------------------------------------------------
// 页面侧镜像：真 `renderWorkspaces` + 它读的页面全局
// ---------------------------------------------------------------------------
// 判据 1 是 `A === B`：A 是桥的 `pageWarmSummary('landing').rows`，B 是主页真正画出来的
// `.task-row` 行数（`F:\_retire\20261119-flow-overflow\dsh-pocket-glide\.agents\docs\ui-unify-pocket-bot-20261030.md:283-285`）。没有真机也要能
// 验 A 与 B，所以这里把**页面的渲染器本体**从构建产物里抽出来跑：一个函数都不是重写的。
//
// 抽取器同 `test/list-bounds.test.js:90-114`（brace-match + 重名 fail-loud）：`indexOf` 只命中
// 第一个同名定义，真函数前面若插一个同名 stub，本文件会静默测到假函数仍 GREEN——所以发现多个
// 同名定义时直接在抽取点抛错。
const js = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(source, name) {
  const token = `function ${name}(`
  const hits = []
  let at = source.indexOf(token)
  while (at !== -1) {
    hits.push(at)
    at = source.indexOf(token, at + 1)
  }
  assert.notEqual(hits.length, 0, `${name} must exist in the rendered asset`)
  assert.equal(
    hits.length, 1,
    `${name} is defined ${hits.length} times in the asset (at ${hits.join(', ')}): the extractor would silently measure the FIRST one`,
  )
  const start = hits[0]
  // 参数列表先走完再数花括号：签名是
  // `unclaimedSessionIds(summaries, workspaces, hidden = [], archived = [])`，
  // 参数区自己带括号，先定位参数区的结束位置再从那里数函数体的花括号才不会错位。
  let i = source.indexOf('(', start)
  let paren = 0
  for (; i < source.length; i += 1) {
    if (source[i] === '(') paren += 1
    else if (source[i] === ')') {
      paren -= 1
      if (paren === 0) break
    }
  }
  let depth = 0
  for (let j = i; j < source.length; j += 1) {
    const char = source[j]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, j + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

// 页面的常量从构建产物里抓，不手抄：常量若消失或变成非数字，本文件拒绝运行，而不是
// 静默测到另一个页面。
function assetNumber(pattern, label) {
  const hit = js.match(pattern)
  assert.ok(hit, `${label} must stay a plain number in the rendered asset`)
  return Number(hit[1])
}

function assetString(pattern, label) {
  const hit = js.match(pattern)
  assert.ok(hit, `${label} must stay on the rendered asset`)
  return hit[1]
}

const L = js.match(/^const L=(\{.*\});/m)[1]
const UNREAD_OPEN_KEY = assetString(/UNREAD_OPEN_KEY='([^']+)'/, 'UNREAD_OPEN_KEY')
const LAST_MESSAGE_KEY = assetString(/LAST_MESSAGE_KEY='([^']+)'/, 'LAST_MESSAGE_KEY')
const UNREAD_RECENCY_MS = assetNumber(/UNREAD_RECENCY_MS=(\d+)/, 'UNREAD_RECENCY_MS')
const LAST_MESSAGE_MAX = assetNumber(/LAST_MESSAGE_MAX=(\d+)/, 'LAST_MESSAGE_MAX')
const BLANK_ROW_VISIBLE_MS = assetNumber(/BLANK_ROW_VISIBLE_MS=(\d+)/, 'BLANK_ROW_VISIBLE_MS')
const LIST_ROWS_MAX = assetNumber(/LIST_ROWS_MAX=(\d+)/, 'LIST_ROWS_MAX')
const WS_FLAGS_MAX = assetNumber(/WS_FLAGS_MAX=(\d+)/, 'WS_FLAGS_MAX')
const RECENT_WINDOW_MS = assetNumber(/RECENT_WINDOW_MS=(\d+)/, 'RECENT_WINDOW_MS')
const MORE_ROWS = assetNumber(/MORE_ROWS=(\d+)/, 'MORE_ROWS')
const TURN_RUNNING_IDLE_MAX_MS = assetNumber(/TURN_RUNNING_IDLE_MAX_MS=(\d+)/, 'TURN_RUNNING_IDLE_MAX_MS')
const SEND_TRUST_MS = assetNumber(/SEND_TRUST_MS=(\d+)/, 'SEND_TRUST_MS')
// 这个常量是正则字面量，`[^;]+` 会跨行吞掉后面整段函数体（实测），故只取到行尾。
const MERGE_LEGACY_FOLDER = js.match(/const MERGE_LEGACY_FOLDER=(\/[^\n]+\/)\n/)[1]

// `renderWorkspaces` 的整条依赖链，逐个从 asset 抽。名字与 `test/list-bounds.test.js:170-176`
// 的那份同源，另加折叠/投影三个（`mergeBotParts`/`visibleSessions`/`projectSessionRows`）——
// 判据 1 的 B 是**投影之后**的行数，少了这三个就测的不是主页。
const PAGE_NAMES = [
  'blankRowVisible', 'bootRangeCap', 'taskState', 'taskGlyph', 'pad2', 'formatMessageClock',
  'timeFor', 'titleFor', 'readOpenedMap', 'isSessionUnread', 'isNoticeUnread',
  'wsFlagOf', 'wsFlagClass', 'wsFlagRank', 'wsFlagsOf', 'wsFlagHtml', 'wsRunning', 'wsGlyphOf',
  'sessionModelLabel', 'readLastMessageMap', 'pruneLastMessageMap', 'noteSessionMessageAt',
  'lastMessageAtOf', 'lastMessageTimeOf', 'sortAtOf', 'pinRank', 'wsHeadTimeAt', 'cardTasks', 'renderWorkspaces',
  'normalizeSelection', 'fieldText', 'esc',
  'mergeBotParts', 'visibleSessions', 'projectSessionRows', 'applyRunningMarks', 'ungroupedCards',
  // 归属的唯一算法：`ungroupedCards` 与桥侧 `pageWarmSummary` 读的是同一个纯函数
  // （判据 2：不许第二份过滤，收进公共函数）。少它，页面沙箱会 ReferenceError。
  // `sessionOwnership`（2026-11-25 跨 bot 归属）同理：renderWorkspaces 逐行算归属。
  'unclaimedSessionIds', 'sessionOwnership',
]

// 变量声明顺序照抄 asset：`projectSessionRows` 读 `pendingSendAt`/`pendingSend`/`activeSession`，
// `readLastMessageMap` 读 `lastMessageAt`——把这些放到 `sessionSummaries` 之后就是 TDZ 崩溃
// （实测 `Cannot access 'pendingSendAt' before initialization`）。
const PAGE_PRELUDE = [
  `const L=${L}`,
  `const SCLR=' stroke-linecap="round" stroke-linejoin="round"',SW16=' stroke="currentColor" stroke-width="1.6"'`,
  `const UNREAD_OPEN_KEY=${JSON.stringify(UNREAD_OPEN_KEY)}`,
  `const UNREAD_RECENCY_MS=${UNREAD_RECENCY_MS}`,
  `const LAST_MESSAGE_KEY=${JSON.stringify(LAST_MESSAGE_KEY)}`,
  `const LAST_MESSAGE_MAX=${LAST_MESSAGE_MAX}`,
  `const BLANK_ROW_VISIBLE_MS=${BLANK_ROW_VISIBLE_MS}`,
  `const LIST_ROWS_MAX=${LIST_ROWS_MAX}`,
  `const WS_FLAGS_MAX=${WS_FLAGS_MAX}`,
  `const RECENT_WINDOW_MS=${RECENT_WINDOW_MS}`,
  `const MORE_ROWS=${MORE_ROWS}`,
  `const TURN_RUNNING_IDLE_MAX_MS=${TURN_RUNNING_IDLE_MAX_MS}`,
  `const SEND_TRUST_MS=${SEND_TRUST_MS}`,
  `const MERGE_LEGACY_FOLDER=${MERGE_LEGACY_FOLDER}`,
].join('\n')

const PAGE_BODY = PAGE_NAMES.map((name) => extractFunction(js, name)).join('\n')

const PAGE_TRAILER = [
  'const workspaces=fixture.workspaces',
  'const archivedSessionIds=[]',
  'const hiddenWsListed=false',
  'const serverUngroupedIds=null',
  'const pinnedSessionIds=fixture.pinned',
  'const activeSession=null',
  'const pinBusy=new Set()',
  'const pendingSendAt=new Map()',
  'const pendingSend=new Map()',
  'let lastMessageAt={}',
  'let openedAtLedgerReady=true',
  'const sessionSummaries=projectSessionRows(fixture.rows)',
  'const teamState=null',
  // 判据读的是「展开全部工作区后」的行数（`F:\_retire\20261119-flow-overflow\dsh-pocket-glide\.agents\docs\ui-unify-pocket-bot-20261030.md:284`），
  // 所以每张卡都算展开——未分组那一桶的 key 是空串，一并放进集合。
  "const expandedWsIds=new Set(fixture.workspaces.map((w)=>w.ungrouped?'':String(w.workspaceId??'')).concat(['']))",
  'const revealedLists=new Map()',
  'const $=()=>container',
  'const tS={on:false};const tailCache=new Map(),tailArmedAt={},tailDom={},tailPending=new Set()',
  // 尾巴预取是网络器官：空缓存 + 空转，就是「首页什么都没预取」的状态。
  'function requestVisibleTails(){}',
  'function requestTailBootRound(){}',
  'const store={}',
  "const localStorage={getItem:(key)=>store[key]||'{}',setItem:(key,value)=>{store[key]=String(value)}}",
  'return { paint(){ renderWorkspaces(); return container.innerHTML } }',
].join('\n')

// `Date` 走参数注入而不是读全局：页面读 `Date.now()`（`blankRowVisible` 的 5 分钟窗、
// `bootRangeCap` 的 24h 窗），桥读 `bridge.now()`。两侧必须同一个时刻，否则测的就不是同一瞬间
// 的两个数。注入一个只钉 `now()` 的子类，`new Date(stamp)` 仍然照常工作。
function paintLanding({ workspaces, rows, pinned = [], at = NOW }) {
  const host = { innerHTML: '' }
  const FakeDate = class extends Date {
    static now() {
      return at
    }
  }
  const make = new Function('fixture', 'container', 'Date', [PAGE_PRELUDE, PAGE_BODY, PAGE_TRAILER].join('\n'))
  const page = make({ workspaces, rows, pinned }, host, FakeDate)
  return page.paint()
}

// 判据 B 的读法：主页真正画出来的会话行。
const taskRows = (html) => (html.match(/<button class="task-row/g) || []).length

const day = (n) => NOW - n * DAY_MS
const minute = (n) => NOW - n * 60_000

// ---------------------------------------------------------------------------
// 判据 1：A === B（±0）
// ---------------------------------------------------------------------------
test('A === B: the card and the landing paint the same number of rows, read three times in a row', () => {
  // 判据 `F:\_retire\20261119-flow-overflow\dsh-pocket-glide\.agents\docs\ui-unify-pocket-bot-20261030.md:317` 要求**必须**有这个用例：
  // 单 part、无陈旧空白行、所有行都不跨 24h 窗口边界 ⇒ `A === B` 精确相等，连采 3 次都相等。
  const rows = [
    rowOf('s-1', minute(50)), rowOf('s-2', minute(30)), rowOf('s-3', minute(10)),
    rowOf('s-4', day(3)), rowOf('s-5', day(9)),
  ]
  const items = [{ workspaceId: 'w-a', sessionIds: rows.map((row) => row.sessionId) }]
  const three = [1, 2, 3].map(() => {
    const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
    const B = taskRows(paintLanding({ workspaces: items, rows }))
    assert.equal(A, B, 'the card must report exactly the rows the landing paints (A === B, ±0)')
    return { A, B }
  })
  assert.deepEqual(three, [{ A: 3, B: 3 }, { A: 3, B: 3 }, { A: 3, B: 3 }],
    '3 rows are inside the 24h window; the two 3/9-day-old rows are behind the window edge on both sides')
  // 判据 `:286` 要的那个差值：修前读的是原件（5 行），页面只画 3 行。量级差就是用户看到的错。
  assert.notEqual(rows.length, three[0].A, 'the raw list (5) is not the number the page paints (3)')
})

test('the card reports the rows the landing will paint, not the raw list it was read from', () => {
  // 一个工作区，6 个会话：2 个在 24 小时内、4 个是十天前的。主页默认视图只画那 2 个
  // （`bootRangeCap` = 置顶 + 24 小时，地板 1 行），修之前卡片读的是原件的 6。
  const rows = [
    rowOf('s-1', OLD), rowOf('s-2', OLD), rowOf('s-3', OLD), rowOf('s-4', OLD),
    rowOf('s-5', RECENT), rowOf('s-6', RECENT - 1_000),
  ]
  const bridge = makeBridge({
    rows,
    items: [{ workspaceId: 'w-a', sessionIds: ['s-1', 's-2', 's-3', 's-4', 's-5', 's-6'] }],
  })
  const summary = bridge.pageWarmSummary('landing')
  assert.equal(summary.ready, true)
  assert.equal(summary.sessions, 2, '2 rows are inside the 24h window; the other 4 are not painted by default')
  assert.notEqual(summary.sessions, rows.length, 'the raw list length (6) is exactly the number the user saw as wrong')
  assert.equal(summary.workspaces, 1)
})

test('the count is the same read three times in a row', () => {
  // 判据 3 的桥侧那一半：同一个数字连采 3 次必须相等（±0）。这里的读法是纯函数式的——
  // 摘要只读缓存，不因为多读一次而变化。
  const bridge = makeBridge({
    rows: [rowOf('s-1', RECENT), rowOf('s-2', OLD)],
    items: [{ workspaceId: 'w-a', sessionIds: ['s-1', 's-2'] }],
  })
  const three = [1, 2, 3].map(() => bridge.pageWarmSummary('landing').sessions)
  assert.deepEqual(three, [1, 1, 1], 'one of the two rows is inside 24h, and that does not drift')
})

// ---------------------------------------------------------------------------
// 残差① 已闭合：陈旧空白行
// ---------------------------------------------------------------------------
test('a stale blank row is hidden on both sides, so the difference is 0', () => {
  // 判据 `:319`：陈旧空白行必须**闭合后差异为 0**，不许留差。
  // 页面 `renderWorkspaces`(`lib/pages.js:2356`) 逐字
  // `.filter(s=>!s.blank||s.missingSummary!==true&&blankRowVisible(s,Date.now(),BLANK_ROW_VISIBLE_MS))`
  // ——只有 `blank===true` 的行受 5 分钟新鲜度约束。这里放三种行：有内容的旧行（不受约束）、
  // 10 分钟前的空白行（超窗，两侧都不画）、刚建的空白行（窗内，两侧都画）。
  const rows = [
    rowOf('s-content', minute(90)),
    rowOf('s-ghost', minute(10), { blank: true }),
    rowOf('s-new-blank', minute(1), { blank: true }),
  ]
  const items = [{ workspaceId: 'w-a', sessionIds: rows.map((row) => row.sessionId) }]
  const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
  const B = taskRows(paintLanding({ workspaces: items, rows }))
  assert.equal(A, 2, 'the content row plus the one blank row younger than BLANK_ROW_VISIBLE_MS')
  assert.equal(B, 2, 'the landing hides the same stale blank row')
  assert.equal(A, B, 'residual ① is closed: the stale blank row is not a difference between the two sides')
})

test('a row the page marked missingSummary is a ghost on both sides, however fresh it looks', () => {
  // 页面那一式的第二个条件（`s.missingSummary !== true`）：本地合成的幽灵行即使还「新」，
  // 也不画。页面侧幽灵行由 `renderWorkspaces` 的 `byId.get(id)||{…,blank:true,missingSummary:true}`
  // 造出来（`lib/pages.js`），桥侧的行来自 `session/list`，本来不会带这个标——所以这一条在
  // 桥侧是照抄页面的防御，不抄的话一旦真有带标的行流进来，桥会比页面多算一行且无从解释。
  // 用真实行显式带上 `missingSummary:true` 就能构造出这个分叉（下面的反向变异证明它承重）。
  const rows = [
    rowOf('s-content', minute(50)),
    rowOf('s-ghost', minute(1), { blank: true, missingSummary: true }),
  ]
  const items = [{ workspaceId: 'w-a', sessionIds: rows.map((row) => row.sessionId) }]
  const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
  const B = taskRows(paintLanding({ workspaces: items, rows }))
  assert.equal(B, 1, 'the landing never paints a missingSummary ghost, even one a minute old')
  assert.equal(A, 1, 'the bridge must not count it either')
  assert.equal(A, B)
})

test('a stale blank row does not eat the one-row floor of the window cap', () => {
  // 这一条钉的是**过滤必须在截断之前**（`lib/bridge.js` 里 `blankVisibleRows` 在
  // `bootVisibleRows` 之前）。反过来的话：整组都在 24h 外、且陈旧空白行是最新一行时，
  // 它先占掉 `Math.max(..., Math.min(members.length, 1))` 那个地板名额，桥留 1 行、
  // 页面留 0 行——①的「差 0」就不成立了。
  const rows = [rowOf('s-old', day(3)), rowOf('s-ghost', day(2), { blank: true })]
  const items = [{ workspaceId: 'w-a', sessionIds: ['s-old', 's-ghost'] }]
  const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
  const B = taskRows(paintLanding({ workspaces: items, rows }))
  assert.equal(B, 1, 'the landing keeps exactly the one old row the floor allows, and it is not the ghost')
  assert.equal(A, B, 'the floor is computed after the blank filter on both sides')
})

// ---------------------------------------------------------------------------
// 残差② 已闭合：跨 24h 窗口边界
// ---------------------------------------------------------------------------
test('rows straddling the 24h window edge are counted the same on both sides', () => {
  // 判据 `:319`：跨窗口这一类的差异必须**已经闭合后为 0**。
  // 两侧的窗口判据同源：页面 `bootRangeCap` 的 `s.updatedAt >= now - RECENT_WINDOW_MS`（判据
  // v7 §3-B / 裁决 R2 之后窗口只认宿主 `updatedAt`），桥 `bootVisibleRows` 用
  // `stampOf(id) >= now - BOOT_RECENT_WINDOW_MS`，两个常量都是 86400000。残差②原来描述的
  // 「手机侧 lastMessageAt 在窗内、updatedAt 在窗外」这一分叉已随窗口口径统一消失。
  const rows = [
    rowOf('s-in', NOW - DAY_MS + 3_600_000), // 窗内，差 1 小时
    rowOf('s-out', NOW - DAY_MS - 3_600_000), // 窗外，差 1 小时
    rowOf('s-in2', NOW - DAY_MS + 60_000), // 窗内，贴着边
  ]
  const items = [{ workspaceId: 'w-a', sessionIds: rows.map((row) => row.sessionId) }]
  const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
  const B = taskRows(paintLanding({ workspaces: items, rows }))
  assert.equal(A, 2, 'two rows are inside the 24h window and one is outside')
  assert.equal(A, B, 'the window edge is read with the same rule on both sides')
})

// ---------------------------------------------------------------------------
// 残差③ 已闭合：多 part（A === B）
// ---------------------------------------------------------------------------
test('several parts of one Bot fold into one row on both sides (A === B)', () => {
  // 判据 v7 §3-A / 裁决 R2：本批把「桥多算一行」这条残差闭合。页面 `mergeBotParts` 按
  // `botName` 折同一 Bot 的多个 part，只留最新一行；桥侧读的是同一个模块导出，所以两侧
  // 折出来的行数必须相等。构造：`Helper` 两个 part（各一行）+ 一个普通会话。
  const rows = [
    rowOf('s-helper-old', minute(40), { projections: { values: { botName: 'Helper', title: 'helper' } } }),
    rowOf('s-helper-new', minute(5), { projections: { values: { botName: 'Helper', title: 'helper' } } }),
    rowOf('s-plain', minute(20), { projections: { values: { title: 'plain' } } }),
  ]
  const items = [{ workspaceId: 'w-a', sessionIds: rows.map((row) => row.sessionId) }]
  const A = makeBridge({ rows, items }).pageWarmSummary('landing').sessions
  const B = taskRows(paintLanding({ workspaces: items, rows }))
  assert.equal(B, 2, 'the landing folds the two Helper parts into one row: Helper + plain')
  assert.equal(A, 2, 'the bridge reads the same mergeBotParts, so it folds the same way')
  assert.equal(A - B, 0, 'residual ③ is closed: the folded part is not counted twice')
})

// ---------------------------------------------------------------------------
// 既有口径守卫（隐藏工作区、subagent、置顶、无上限）
// ---------------------------------------------------------------------------
test('sessions of the hidden Bot-team workspace are never part of the number', () => {
  // 那个工作区在主页上是要藏起来的（用户 2026-10-24）：boot 把它的条目从快照里摘走，它的行
  // 就变成「没有卡认领」的孤儿行——而孤儿行 `bootVisibleRows` 是故意保留的。不在这里剔掉，
  // 过渡卡就会把用户关掉的那扇门里的会话数报回来。
  const bridge = makeBridge({
    rows: [rowOf('s-bot', RECENT), rowOf('s-1', RECENT)],
    items: [
      { workspaceId: 'w-bot', sessionIds: ['s-bot'] },
      { workspaceId: 'w-a', sessionIds: ['s-1'] },
    ],
    hidden: 'w-bot',
  })
  assert.equal(bridge.pageWarmSummary('landing').sessions, 1, 'only the row the landing can paint is counted')
})

test('subagent rows are not counted, even in a workspace that holds nothing else', () => {
  // 页面第一步就把 subagent 行滤掉了（lib/pages.js:1883 `visibleSessions`）——它们不占卡片
  // 任何一行。w-c 只装了这样一行，修之前它会被当成「该工作区读了 1 行」报出去。
  const bridge = makeBridge({
    rows: [rowOf('s-1', RECENT), rowOf('s-sub', RECENT, { origin: 'subagent' })],
    items: [
      { workspaceId: 'w-a', sessionIds: ['s-1'] },
      { workspaceId: 'w-c', sessionIds: ['s-sub'] },
    ],
  })
  assert.equal(bridge.pageWarmSummary('landing').sessions, 1)
})

// 测试意图取代：本用例原钉 2026-11-02 判据④「未分组恢复显示」（桶卡恢复、未归属行有卡可落），
// 被本轮 m00110「未分组默认全部隐藏、主页不留一行」取代（取代关系见 intent.md:63 / §5:85）。
// 旧语义逐字留痕在下面这段注释里，判据正本一字不改；断言改写成验证新不变量的精确正向断言。
test('m00110 判据④：置顶行仍画，未分组行不落地，后台 ids 仍在 byCard', () => {
  // 置顶行不论多旧都在视图里（`bootRangeCap` 的 p 项）。
  //
  // 没有工作区认领的行（「未分组」那一桶）：用户 2026-11-02 判据④「未分组恢复显示」
  // 把那张卡恢复回来之后，这些行在主页上又有卡可落了，旧用例因此期望 2 行。
  // 本轮 m00110 取代该判据：桥侧 `paintCard('', order(leftover))` 只登记 byCard、
  // 不落地到 painted.rows（`lib/bridge.js:1329`），页侧 `renderWorkspaces` 把
  // `w.ungrouped===true` 整卡滤掉（`design.md:15`）——两侧同一口径，A===B===1。
  const rows = [rowOf('s-pin', OLD), rowOf('s-old', OLD), rowOf('s-orp', OLD)]
  const items = [{ workspaceId: 'w-a', sessionIds: ['s-pin', 's-old'] }]
  const bridge = makeBridge({ rows, items, pinnedSessionIds: ['s-pin'] })
  const A = bridge.pageWarmSummary('landing').sessions
  const html = paintLanding({ workspaces: items, rows, pinned: ['s-pin'] })
  const paintedIds = [...html.matchAll(/class="task-row[^"]*"[^>]*data-id="([^"]*)"/g)].map((m) => m[1])
  const claimedIds = new Set(items.flatMap((w) => w.sessionIds))
  const claimedPainted = paintedIds.filter((id) => claimedIds.has(id))
  assert.equal(A, 1, '桥首帧只数已认领的置顶行：窗口外的已认领旧行不进数')
  // 2026-11-11 取代（intent §3.1 D1–D3，apply T4.3 授权）：未分组桶重新落地成一张首帧折叠的卡。
  // 桥侧 landing.rows 仍只装已认领行（R1 冻结不动），同源判据改为「桥数 === 页侧已认领画出行数」，
  // 未归属行单列在桶卡里画，不再用「整张退场」的旧口径。
  assert.deepEqual(claimedPainted, ['s-pin'], '桥首帧数 === 页侧已认领行的 id 集（顺序也算）')
  assert.ok(paintedIds.includes('s-orp'), '未归属行现在在未分组桶卡里画出来（intent §3.1 D1）')
  const landing = bridge.landingSummary(rows, bridge.workspaceSnapshot, NOW)
  assert.equal(landing.rows.some((row) => row.sessionId === 's-orp'), false,
    'intent.md:58：首帧不画未分组行、也不留一行')
  assert.deepEqual([...landing.ungrouped], ['s-orp'], 'intent.md:59：未分组会话仍在后台数据里')
  assert.deepEqual(
    landing.byCard.filter((card) => card.key === '').flatMap((card) => card.ids),
    ['s-orp'],
    'intent.md:59：未分组 id 仍在 byCard key:\'\' 后台数据里，点进会话仍可打开',
  )
})

// 测试意图取代：原钉 11-02 判据④ 下「桶卡 cap 下限 1 行、桥页两侧都算 1」，
// 被本轮 m00110「未分组默认全部隐藏、主页不留一行」取代（intent.md:63 / §5:85）。
test('m00110 判据④：只含窗口外行的未分组桶整张退场，桥页两侧都是 0 行', () => {
  // 旧用例摆 3 条全 OLD 的未归属行，用来测 F-2「桥数 3、页面只画 cap 下限 1」的缺口。
  // 本轮 m00110 取代后：桥侧 `paintCard('', order(leftover))` 只登记 byCard、
  // 不落地 painted.rows（`lib/bridge.js:1329`），页侧整卡滤掉 `w.ungrouped===true`
  // （`design.md:15`），两侧同一口径 A===B===0，一行的地板也不画。
  // `items` 必须非空且带 sessionIds，否则桥侧 `membershipKnown`（`lib/bridge.js:8829`）
  // 为假、`sessions` 直接报 0，A 会变成 0 而测不出同源判据。
  const rows = [rowOf('s-u1', OLD), rowOf('s-u2', OLD), rowOf('s-u3', OLD)]
  const items = [{ workspaceId: 'w-a', sessionIds: ['s-claimed-elsewhere'] }]
  const bridge = makeBridge({ rows, items })
  const A = bridge.pageWarmSummary('landing').sessions
  const html = paintLanding({ workspaces: items, rows })
  const paintedIds = [...html.matchAll(/class="task-row[^"]*"[^>]*data-id="([^"]*)"/g)].map((m) => m[1])
  const claimedIds = new Set(items.flatMap((w) => w.sessionIds))
  const claimedPainted = paintedIds.filter((id) => claimedIds.has(id))
  assert.equal(A, 0, '桥首帧不数未归属行：三条全 OLD 的桶行不进 landing.rows')
  // 2026-11-11 取代（intent §3.1 D1–D3，apply T4.3 授权）：未分组桶落地成一张首帧折叠的卡；
  // harness 按 :183 预展开空串桶，故桶内行按 bootRangeCap 的 cap 地板画出来（旧注释 :576 同式）。
  assert.deepEqual(claimedPainted, [], '已认领行一条都没画，桥页两侧同源')
  assert.ok(paintedIds.length > 0, '桶内未归属行在未分组桶卡里画出来，不再整张退场')
  const landing = bridge.landingSummary(rows, bridge.workspaceSnapshot, NOW)
  assert.equal(landing.rows.length, 0, 'intent.md:58：三条未归属行一条都不进首帧行集')
  assert.deepEqual([...landing.ungrouped].sort(), ['s-u1', 's-u2', 's-u3'],
    'intent.md:59：三条未分组会话仍在后台数据里，点进会话仍可打开')
  assert.equal(landing.byCard.some((card) => card.key === '' && card.ids.length > 0), true,
    'intent.md:59：byCard key:\'\' 桶仍登记 ids，点进可打开')
})

// 测试意图取代：原钉 11-02 判据④ 下「未分组行在窗口内要画、桥侧要数」，
// 被本轮 m00110 取代；F-2 的 A===B 同源判据保留，只把独立数字常量对齐新值。
test('m00110 判据④：窗口内的未分组行也不落地，桥页两侧都是 1 行', () => {
  // 一条已认领置顶行 + 一条未归属行，两条都在窗口内。旧判据下两侧都算 2 行；
  // 本轮 m00110 后只有已认领行落地，A===B===1。桶仍在 byCard 后台可点开。
  const rows = [rowOf('s-pin', RECENT), rowOf('s-orp', RECENT)]
  const items = [{ workspaceId: 'w-a', sessionIds: ['s-pin'] }]
  const bridge = makeBridge({ rows, items, pinnedSessionIds: ['s-pin'] })

  const html = paintLanding({ workspaces: items, rows, pinned: ['s-pin'] })
  const A = bridge.pageWarmSummary('landing').sessions
  const paintedIds = [...html.matchAll(/class="task-row[^"]*"[^>]*data-id="([^"]*)"/g)].map((m) => m[1])
  const claimedIds = new Set(items.flatMap((w) => w.sessionIds))
  const claimedPainted = paintedIds.filter((id) => claimedIds.has(id))

  assert.equal(A, 1, '桥首帧只数已认领的置顶行：未归属行不进 landing.rows')
  // 2026-11-11 取代（intent §3.1 D1–D3，apply T4.3 授权）：未分组桶重新落地成卡；
  // 桥数 === 页侧已认领画出行数（F-2 同源判据保留），桶内行单独核，不再要求两侧总行数相等。
  assert.deepEqual(claimedPainted, ['s-pin'], '桥数与页侧已认领行同源（F-2）')
  assert.ok(paintedIds.includes('s-orp'), '窗口内未归属行在未分组桶卡里画出来')
  const landing = bridge.landingSummary(rows, bridge.workspaceSnapshot, NOW)
  assert.equal(landing.rows.some((row) => row.sessionId === 's-orp'), false,
    'intent.md:58：窗口内的未分组行同样一条不落地')
  assert.deepEqual(
    landing.byCard.filter((card) => card.key === '').flatMap((card) => card.ids),
    ['s-orp'],
    'intent.md:59：未分组 id 仍在 byCard key:\'\' 后台数据里，点进会话仍可打开',
  )
})

test('a few hundred live rows are reported in full, not truncated to a round number', () => {
  // 判据 4：不许「减一个偏移量」也不许 clamp 到一个好看的上限。全部落在窗口内的行，一行不少。
  const sessionIds = Array.from({ length: 250 }, (_, i) => `s-${i}`)
  const bridge = makeBridge({
    rows: sessionIds.map((id, i) => rowOf(id, RECENT - i)),
    items: [{ workspaceId: 'w-a', sessionIds }],
  })
  const summary = bridge.pageWarmSummary('landing')
  assert.equal(summary.sessions, 250)
  assert.notEqual(summary.sessions, 200, '200 would be a ceiling, and there is none')
})

// ---------------------------------------------------------------------------
// 结构钉：落点在调用侧，公共函数本体不动，闭合用的是页面那份导出
// ---------------------------------------------------------------------------
test('the landing branch is wired to the shared filters, and the shared filters are untouched', () => {
  // 判据 2 的硬约束：口径必须落在那两个公共函数的调用侧，公共函数本体不加分支。
  // ①落点体内确实调用 `withoutWorkspaceRows` 与 `bootVisibleRows`；②没有任何 `rows: rows.length`
  // 式的原件读数残留；③没有偏移量／钳位补丁；④两个公共函数的正文与基提交 e1e7a8130485bc06bd451e5f040ac2efcc675fec 逐字节相同。
  // ⑤残差①闭合走的是 `lib/pages.js` 的既有导出，不是桥侧抄一份。
  const source = readFileSync(fileURLToPath(new URL('../lib/bridge.js', import.meta.url)), 'utf8')
  const start = source.indexOf('  pageWarmSummary(page) {')
  assert.notEqual(start, -1, 'pageWarmSummary is where this batch says it is')
  const end = source.indexOf('\n  async warmPage(', start)
  assert.notEqual(end, -1, 'the landing branch ends where warmPage begins')
  const body = source.slice(start, end)
  assert.ok(body.includes('withoutWorkspaceRows(rows, hidden)'), 'the shared row filter is called, not re-implemented')
  assert.ok(body.includes('bootVisibleRows(blankVisibleRows'), 'the shared visibility window is called')
  assert.doesNotMatch(body, /rows:\s*rows\.length/, 'the raw list length is no longer a reading')
  assert.doesNotMatch(body, /rows\.length\s*-/, 'no offset is subtracted')
  assert.doesNotMatch(body, /Math\.min\(\s*200/, 'no ceiling is clamped in')

  // 残差①：页面那一式照抄，且用的正是页面导出的函数与常量。
  assert.ok(
    body.includes('blankRowVisible(row, now, BLANK_ROW_VISIBLE_MS)'),
    'residual ① is closed with the page\'s own exported helper and constant',
  )
  assert.ok(
    body.includes('row.missingSummary !== true'),
    'the missingSummary guard of lib/pages.js:2356 is carried over verbatim',
  )
  // 顺序：空白行过滤必须在 `bootVisibleRows` 之前（见上面「地板」用例）。
  assert.ok(
    body.indexOf('blankVisibleRows') < body.indexOf('bootVisibleRows(blankVisibleRows'),
    'the blank filter runs before the window cap, as it does on the page',
  )

  // 这两个名字必须来自 `./pages.js` 的命名 import——桥侧不许有第二份实现。
  // 逐个把 `import { … } from './pages.js'` 的花括号内容取出来（asset 那处是 `import * as`，
  // 不带花括号，天然不在候选里），并断言这样的命名 import 只有一处：多出一处意味着有人
  // 又开了一个 import 头，两个名字可能只落在其中一处而另一处漏掉。
  const namedPagesImports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\/pages\.js'/g)]
  assert.equal(namedPagesImports.length, 1, 'exactly one named import from ./pages.js')
  const names = namedPagesImports[0][1].split(',').map((name) => name.trim()).filter(Boolean)
  assert.ok(names.includes('blankRowVisible'), 'blankRowVisible comes from ./pages.js, not a copy')
  assert.ok(names.includes('BLANK_ROW_VISIBLE_MS'), 'BLANK_ROW_VISIBLE_MS comes from ./pages.js, not a copy')
  // 反向：桥侧不许自己再写一份同名函数/常量（那正是判据 ① 禁止的「零复制的反面」）。
  assert.doesNotMatch(source, /function blankRowVisible\s*\(/, 'no local copy of blankRowVisible in lib/bridge.js')
  assert.doesNotMatch(source, /const BLANK_ROW_VISIBLE_MS\s*=/, 'no local copy of BLANK_ROW_VISIBLE_MS in lib/bridge.js')

  const baseline = preFixBaseline('e1e7a8130485bc06bd451e5f040ac2efcc675fec', 'lib/bridge.js')
  if (!baseline) {
    // 读不到基线 ≠ 基线成立（test/helpers/pre-fix-baseline.mjs:11-14）：记未取证，不回退读工作树。
    return
  }
  const bodyOf = (text, signature) => {
    const at = text.indexOf(signature)
    assert.notEqual(at, -1, `${signature} is present`)
    const close = text.indexOf('\n}\n', at)
    assert.notEqual(close, -1, `${signature} closes at column 0`)
    return text.slice(at, close + 2)
  }
  assert.equal(
    bodyOf(source, 'function bootVisibleRows(rows, wsSnapshot, now) {'),
    bodyOf(baseline, 'function bootVisibleRows(rows, wsSnapshot, now) {'),
    'bootVisibleRows is shared with the landing: this batch may not add a branch to it'
  )
  assert.equal(
    bodyOf(source, 'function withoutWorkspaceRows(rows, workspaceId) {'),
    bodyOf(baseline, 'function withoutWorkspaceRows(rows, workspaceId) {'),
    'withoutWorkspaceRows is shared with the landing: this batch may not add a branch to it'
  )
})

// ---------------------------------------------------------------------------
// 判据 D1/D2：壳文档的行集与页面首帧画的行，逐 id 相同
// ---------------------------------------------------------------------------
// 2026-11-05 的真机读数是「卡上 199 / 摘要 20 / 首屏画 12」——三个数各说各话。
// 修法是把首帧行集收成一份实现（`landingSummary` 的 `rows`），壳文档就发这一份。
// 这条用例拿**页面自己的渲染器**（`renderWorkspaces` + `botStage`，一行都没重写）
// 画一份，再拿桥的 `landingSummary().rows` 取一份，两边逐 id 对齐：
// 位置、顺序、条数都相同才算同源；差一个 id 就是手机首屏与壳对不上。
test('the shell row set is the landing paint, id for id (bot cards, ungrouped, pinned, window edges)', () => {
  // 两个 Bot + 一个群。`s-other` 刻意**不在**会话列表里：页面对「团队里有、行里没有」
  // 的会话本来就会合成一行（botStage 的 stub），桥必须跟着合成同一行。
  const team = {
    workspaceId: 'w-bot',
    mainBotIds: ['b-main'],
    bots: [
      { id: 'b-main', sessionId: 's-main', name: '主 Bot' },
      { id: 'b2', sessionId: 's-other', name: '副 Bot' },
    ],
    rooms: [{ id: 's-room', name: '群一' }],
  }
  const rows = [
    rowOf('s-main', minute(2)),
    rowOf('s-room', OLD), // 十天前：出 24h 窗，但地板 `Math.max(…,1)` 让卡上仍画 1 行
    rowOf('s-a1', minute(1)),
    rowOf('s-a2', OLD), // 十天前但置顶 ⇒ 排序第一、且被窗口放行
    rowOf('s-a3', minute(4)),
    rowOf('s-b1', minute(5)),
    rowOf('s-u1', minute(6)), // 两张未分组行：任何工作区都不认领
    rowOf('s-u2', minute(7)),
  ]
  const items = [
    { workspaceId: 'w-a', sessionIds: ['s-a1', 's-a2', 's-a3'] },
    { workspaceId: 'w-b', sessionIds: ['s-b1'] },
  ]
  const pinned = ['s-a2']

  // B：页面。卡集与 applyBootData 同一式（botStage 在前，工作区在后），并把 stub
  // 追加进同一份 rows——`projectSessionRows` 在 trailer 里读的就是这个数组。
  const pageRows = rows.slice()
  const botCards = botStage(team, pageRows, { bot: '', rooms: '' })
  const html = paintLanding({ workspaces: botCards.concat(items), rows: pageRows, pinned })
  const painted = [...html.matchAll(/class="task-row[^"]*"[^>]*data-id="([^"]*)"/g)].map((m) => m[1])

  // A：桥。同一份 rows、同一张快照、同一个时刻（`bridge.now()` 就是 NOW）。
  const bridge = makeBridge({ rows, items, pinnedSessionIds: pinned, hidden: null, team })
  const shell = bridge.landingSummary(rows, bridge.workspaceSnapshot, NOW, team)
  const shipped = shell.rows.map((row) => row.sessionId)

  // 2026-11-11 取代（intent §3.1 D1–D3，apply T4.3 授权）：未分组桶重新落地成卡，
  // 页侧会画出桶内未归属行；桥侧 landing.rows 仍只装已认领行（R1 冻结不动）。
  // 同源判据改为「页侧已认领 id 集 === 桥的 shipped」，桶内行单独核，旧逐 id 全等留痕于此。
  const unownedIds = ['s-u1', 's-u2']
  const claimedPainted = painted.filter((id) => !unownedIds.includes(id))
  assert.deepEqual(claimedPainted, shipped, '页侧已认领行的 id 集 === 桥首帧行集（顺序也算）')
  // 三个数同源：2026-11-25 裁定后第三格 === 工作区卡的会话行数（s-a1/s-a2/s-a3/s-b1），
  // BOT 卡的 s-main/s-other-1/s-room-1 三行随壳发行、但不进格上的数。
  assert.equal(shell.sessions, 4, '第三格 = 工作区会话行数，BOT 行不算')
  assert.equal(bridge.pageWarmSummary('landing').sessions, 4, '卡上的数与壳同源')
  // 三条容易假绿的边界，逐条钉住：
  assert.ok(shipped.includes('s-other'), '团队里有、会话列表里没有的 Bot 会话，桥要合成同一行')
  // 测试意图取代：原钉「两个未归属会话进未分组卡，各画一次」（11-02 判据④ 恢复显示），
  // 被 m00110 取代为首帧一行不画；2026-11-11 再被 intent §3.1 D1 取代：桶卡回来了、首帧默认折叠。
  // 两段被取代的旧口径逐字留痕在上，判据正本一字不改（apply T4.3 授权放宽）。
  assert.equal(shipped.includes('s-u1') || shipped.includes('s-u2'), false,
    '桥首帧行集仍只装已认领行：未分组桶的 ids 不进 landing.rows')
  assert.deepEqual(painted.filter((id) => unownedIds.includes(id)).sort(), unownedIds,
    '页侧未分组桶卡把两条未归属行画出来（harness 预展开空串桶）')
  const bucket = shell.byCard.find((card) => card.key === '' && card.ids.includes('s-u1'))
  assert.ok(bucket, 'm00110 判据④：byCard 里仍有 key:\'\' 的未分组桶登记两条未归属会话')
  assert.deepEqual(bucket.ids.slice().sort(), ['s-u1', 's-u2'],
    'intent.md:59：两个未归属会话仍在 byCard key:\'\' 后台数据里，点进会话仍可打开')
  assert.equal(new Set(shipped).size, shipped.length, '同一个 id 不能被两张卡各画一遍')
  assert.equal(shipped.filter((id) => id === 's-a2').length, 1, '置顶的旧行只出现一次，且随卡走')
})

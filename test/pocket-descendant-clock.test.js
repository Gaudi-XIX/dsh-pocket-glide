// 主页行时钟要看见子代理树的最近活动（2026-12-29）。
//
// 宿主 `updatedAt` 是逐会话量：父会话交还控制权后行就停在旧时间，子代理在跑、
// 甚至刚干完，主页父行仍显示父会话自己的旧时间、卡内排序不动、工作区头时间不动。
// `lib/projections.js` 的 `applyDescendantRunning` 现在把整棵子树的最近活动写进
// `descendantUpdatedAt`；本文件钉的是页面侧的消费者（sortAtOf / timeFor /
// wsHeadTimeAt / isNoticeUnread / cardTasks）、24 小时窗口（bootRangeCap），
// 以及冷开文档走同一份聚合。
//
// 房规同 test/landing-bot-cards.test.js：被测对象是出货壳里的真函数，从
// `mobilePageAssets()` 的 js 里按大括号配平抽出来，塞进 `new Function` 沙箱跑；
// 本文件不重写任何分支逻辑。0 壳字节（test/** 不进 page asset）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets, bootRangeCap, RECENT_WINDOW_MS } from '../lib/pages.js'
import { LanMobileBridge } from '../lib/bridge.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

// ---------------------------------------------------------------- 切片原语

function extractFunction(source, name) {
  const token = `function ${name}(`
  const hits = []
  let at = source.indexOf(token)
  while (at !== -1) {
    hits.push(at)
    at = source.indexOf(token, at + 1)
  }
  assert.notEqual(hits.length, 0, `${name} must exist in the rendered asset`)
  assert.equal(hits.length, 1, `${name} is defined ${hits.length} times: the extractor would take the first`)
  let depth = 0
  for (let i = source.indexOf('{', hits[0]); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(hits[0], i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function assetNumber(pattern, label) {
  const hit = js.match(pattern)
  assert.ok(hit, `${label} must stay a plain number in the rendered asset`)
  return Number(hit[1])
}

const L = js.match(/^const L=(\{.*\});/m)[1]
const UNREAD_RECENCY_MS = assetNumber(/UNREAD_RECENCY_MS=(\d+)/, 'UNREAD_RECENCY_MS')
const BLANK_ROW_VISIBLE_MS = assetNumber(/BLANK_ROW_VISIBLE_MS=(\d+)/, 'BLANK_ROW_VISIBLE_MS')

const PAGE_NAMES = [
  'pad2', 'formatMessageClock', 'botRowClock', 'lastMessageAtOf', 'sortAtOf', 'timeFor',
  'wsHeadTimeAt', 'readOpenedMap', 'isNoticeUnread', 'sessionOwnership', 'pinRank',
  'blankRowVisible', 'cardTasks',
]
const PAGE_PRELUDE = [
  `const L=${L}`,
  `const UNREAD_RECENCY_MS=${UNREAD_RECENCY_MS}`,
  `const BLANK_ROW_VISIBLE_MS=${BLANK_ROW_VISIBLE_MS}`,
].join('\n')
const PAGE_BODY = PAGE_NAMES.map((name) => extractFunction(js, name)).join('\n')
const PAGE_TRAILER = [
  'let openedAtLedgerReady=true',
  'let lastMessageAt={}',
  'const sessionTitleCache=new Map()',
  'const teamState=null',
  'const sessionSummaries=[]',
  'const pinnedSessionIds=[]',
  'const store={}',
  "const localStorage={getItem:(k)=>store[k]||'{}',setItem:(k,v)=>{store[k]=String(v)}}",
  'return {sortAtOf,timeFor,wsHeadTimeAt,isNoticeUnread,cardTasks,formatMessageClock}',
].join('\n')

const NOW = Date.parse('2026-12-29T12:00:00+08:00')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function pageSandbox() {
  const FakeDate = class extends Date {
    static now() {
      return NOW
    }
  }
  const make = new Function('Date', [PAGE_PRELUDE, PAGE_BODY, PAGE_TRAILER].join('\n'))
  return make(FakeDate)
}

const page = pageSandbox()

// A parent row as the bridge now ships it: the host's own stamp is old, the
// subtree's newest activity is newer, and neither one is the other.
const parentRow = (over = {}) => ({ sessionId: 'parent', updatedAt: NOW - 3 * DAY, descendantUpdatedAt: NOW - 1 * HOUR, ...over })

// ------------------------------------------------------------ row clock

test('C1 sortAtOf takes the newer of the row stamps and the descendants activity', () => {
  assert.equal(page.sortAtOf(parentRow()), NOW - 1 * HOUR, 'a working/finished child dates the parent row')
  assert.equal(page.sortAtOf(parentRow({ updatedAt: NOW - 60_000 })), NOW - 60_000, 'never dials a row back below its own stamp')
  // A BOT part clock (botRowClock) is the row's real last-message time; it is a
  // floor too, and the descendant clock still wins when it is newer.
  const bot = { sessionId: 'b', partSessionIds: ['b'], botClockKnown: true, botLastMessageAt: NOW - 2 * HOUR, updatedAt: NOW - 5 * DAY, descendantUpdatedAt: NOW - 1 * HOUR }
  assert.equal(page.sortAtOf(bot), NOW - 1 * HOUR, 'the part clock and the descendant clock take max, not either alone')
})

test('C2 timeFor stamps the descendant clock, not the stale parent updatedAt', () => {
  assert.equal(page.timeFor(parentRow()), page.formatMessageClock(NOW - 1 * HOUR), 'the row time is the subtree activity')
  assert.equal(page.timeFor({ sessionId: 'x', updatedAt: NOW - 3 * DAY, missingSummary: true }), '', 'a missing summary still paints no clock')
})

test('C3 the workspace head inherits the newest row clock, descendants included', () => {
  const tasks = [
    parentRow(),
    { sessionId: 'newer-own', updatedAt: NOW - 2 * HOUR },
    { sessionId: 'older', updatedAt: NOW - 4 * DAY },
  ]
  assert.equal(page.wsHeadTimeAt(tasks), NOW - HOUR, 'the head takes the newest time in the card, pin/order ignored')
})

// ------------------------------------------------------------ unread

test('C4 unread/recency reads the same clock: descendant activity counts as new', () => {
  // Read when the parent last spoke (NOW - 3d is older than the ledger stamp):
  // without the descendant field this row reads as already-read.
  assert.equal(page.isNoticeUnread(parentRow(), NOW - 2 * DAY, null), true, 'a child that just worked makes the row unread')
  assert.equal(page.isNoticeUnread(parentRow(), NOW - 30 * 60_000, null), false, 'opened after the activity ⇒ quiet again')
  assert.equal(page.isNoticeUnread({ sessionId: 'p', updatedAt: NOW - 3 * DAY }, NOW - 2 * DAY, null), false, 'the fixture really is read without the field')
})

// ------------------------------------------------------------ same-card sorting

test('C5 cardTasks orders a descendant-active row above a row whose own stamp is newer', () => {
  const byId = new Map([
    ['parent', parentRow()],
    ['own-newer', { sessionId: 'own-newer', updatedAt: NOW - 2 * HOUR }],
  ])
  const tasks = page.cardTasks({ workspaceId: 'w', sessionIds: ['parent', 'own-newer'] }, byId)
  assert.deepEqual(tasks.map((row) => row.sessionId), ['parent', 'own-newer'], 'the newer activity is the newer row, as the row clock says')
})

// ------------------------------------------------------------ 24h window

test('C6 bootRangeCap counts a row whose window time is its descendant activity', () => {
  const tasks = [
    parentRow(),
    { sessionId: 'own-recent', updatedAt: NOW - 2 * HOUR },
    { sessionId: 'own-old', updatedAt: NOW - 4 * DAY },
  ]
  assert.equal(bootRangeCap(tasks, NOW, new Set()), 2, 'the descendant-active row is inside the window: it is one of the rows the card paints')
  const withoutField = tasks.map((row) => ({ ...row, descendantUpdatedAt: undefined }))
  assert.equal(bootRangeCap(withoutField, NOW, new Set()), 1, 'without the aggregate the old parent falls out of the window')
  assert.equal(RECENT_WINDOW_MS, 24 * HOUR, 'the window this file measures against is the shipped 24h one')
})

// ------------------------------------------------------------ cold-open document

function makeBridge({ items, workspaceIds = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.noteSavings = () => {}
  const ids = workspaceIds ?? items.map((item) => item.sessionId)
  bridge.workspaceSnapshot = { items: [{ workspaceId: 'w1', title: 'DSH', path: 'F:/x', sessionIds: ids }], pinnedSessionIds: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.mobileAssetBodies = () => ({ urls: {} })
  return bridge
}

test('C7 the cold-open document ships the same aggregate the session.list RPC ships', async () => {
  const items = [
    { sessionId: 'parent', updatedAt: NOW - 3 * DAY, blank: false },
    { sessionId: 'child', parentSessionId: 'parent', origin: 'subagent', updatedAt: NOW - HOUR, running: true, blank: false },
  ]
  const boot = await makeBridge({ items }).buildMobileBoot()
  assert.deepEqual(boot.sess.items.map((row) => row.sessionId), ['parent'], 'the subagent row is not painted; its parent is')
  const row = boot.sess.items[0]
  assert.equal(row.updatedAt, NOW - 3 * DAY, 'the host parent stamp is carried verbatim')
  assert.equal(row.descendantUpdatedAt, NOW - HOUR, 'the subtree activity rides the document too')
  assert.equal(row.descendantRunning, true, 'and so does the T10 running aggregate')
})

test('C8 buildMobileBoot and the session.list handler aggregate before compaction (single source)', () => {
  assert.match(bridgeSource, /compactSessionRows\(applyDescendantRunning\(stamped\)\)/, 'the cold-open document aggregates the catalogue before it compacts')
  assert.match(bridgeSource, /applyDescendantRunning\(result\.value\.items\)/, 'the session.list answer reads the same aggregate from the same function')
})

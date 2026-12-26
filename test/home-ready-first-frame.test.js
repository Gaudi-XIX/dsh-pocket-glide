// §7.1 「主页上的值对不对」级断言（user 2026-12-11 硬约束：三条症状各自要有值级 AC，
// 不许拿「请求返回成功」当通过）。本档为每条症状各钉一格，断言落在**渲染输入/渲染输出的值**上：
//
//   症状 1 首帧 BOT 板：给定 boot 载荷（team 非空、botPending=false）⇒ 真实的 botStage 投影出的
//          分区与行数等于 team 的真值行数，卡片读数的显示门（ovSummary）非 null；
//          反向格 botPending=true ⇒ ovSummary 必须 null（剥空后不得显示读数）。
//   症状 2 主页行时间：给定会话行真值（updatedAt）⇒ 渲染文本 timeFor(row) 等于由该真值算出的
//          时钟串（非空、不是 0），且行按 sortAtOf 的降序位置与真值顺序一致。
//   症状 3 点开已池化会话：给定已池化 tail 包 ⇒ openSession 走 painted 分支、不调过渡遮罩、
//          不额外发 session.history；同参连发两次只发一次请求（loadHistory 在飞表）。
//
// 被测对象全是出货真函数：botStage / ovSummary 显示门 / timeFor 族 / openSession / loadHistory，
// 从 mobilePageAssets() 的 js 资产切片或按名导入；替身只补 DOM 与网络器官。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, botStage, sessionOwnership } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })

/** 切一个函数（含 async 前缀），大括号配平；重名即拒。 */
function extractFunction(source, name) {
  const token = 'function ' + name + '('
  const hits = []
  let at = source.indexOf(token)
  while (at !== -1) {
    hits.push(at)
    at = source.indexOf(token, at + 1)
  }
  assert.notEqual(hits.length, 0, name + ' must exist in the shipped asset')
  assert.equal(hits.length, 1, name + ' must be defined exactly once, found ' + hits.length)
  const asyncAt = source.lastIndexOf('async ', hits[0])
  const start = asyncAt !== -1 && asyncAt + 6 === hits[0] ? asyncAt : hits[0]
  let depth = 0
  for (let i = source.indexOf('{', hits[0]); i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail('unbalanced braces after ' + name)
}

/** 从『const X=(function () { … })();』里切出可求值表达式（括号配平，含尾部调用括号）。 */
function sliceCallExpression(source, declaration) {
  const at = source.indexOf(declaration)
  assert.notEqual(at, -1, declaration + ' must be present in the shipped asset')
  const start = source.indexOf('(', at + declaration.length)
  const BT = '\u0060'
  let depth = 0
  let quote = ''
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === BT) { quote = ch; continue }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 3)
    }
  }
  assert.fail('unbalanced parens after ' + declaration)
}

// ---------------------------------------------------------------- 症状 1：首帧 BOT 板

/** team 真值：两个 bot（一个 hidden）+ 一个群聊。真值行数＝可见 bot 1 + 群聊 1。 */
function bootTeam() {
  return {
    bots: [
      { id: 'mb', sessionId: 'session-a', name: '主 Bot', role: 'main', working: true, updatedAt: 1700 },
      { id: 'hb', sessionId: 'session-h', name: '隐藏 Bot', hidden: true },
    ],
    rooms: [{ id: 'room-1', name: '群聊一', running: true, updatedAt: 1600 }],
    mainBotIds: ['mb'],
  }
}

const L = { bot: 'BOT', rooms: '群聊', tagMain: '主', tagNoModel: '无模型' }

test('symptom-1 a boot payload with a real team paints both boards with the team s own row counts', () => {
  const summaries = []
  const cards = botStage(bootTeam(), summaries, L)
  assert.equal(cards.length, 2, 'a real team yields exactly two sections: bots and rooms')
  assert.equal(cards[0].title, L.bot)
  assert.deepEqual(cards[0].sessionIds, ['session-a'], 'the bot board carries one visible bot (the hidden one is not a row)')
  assert.equal(cards[0].hiddenBots.length, 1, 'the hidden bot rides along as metadata, not as a row')
  assert.deepEqual(cards[1].sessionIds, ['room-1'], 'the room board carries the one room')
  const byId = new Map(summaries.map((row) => [row.sessionId, row]))
  assert.equal(byId.get('session-a').botTag, L.tagMain, 'the row s tag is derived from mainBotIds, not invented')
  assert.equal(byId.get('session-a').running, true, 'working=true reaches the row as running')
  assert.equal(byId.get('room-1').running, true)
  assert.equal(byId.get('session-a').updatedAt, 1700, 'the row keeps the host s own updatedAt')
  assert.equal(byId.get('room-1').updatedAt, 1600)
})

test('symptom-1 the card read-out gate is open on a ready summary and closed while bots are pending', () => {
  const expression = sliceCallExpression(js, 'const ovSummary=')
  const gate = new Function('botPending', 'boot', 'return ' + expression)
  const stageSummary = { ready: true, syncReady: true, workspaces: 1, sessions: 4, bots: 2, botSessions: 2, rooms: 1, messages: 9 }
  const shown = gate(false, { stageSummary })
  assert.notEqual(shown, null, 'with bots in hand the six-number gate opens and the card shows real read-outs')
  assert.equal(shown.bots, 2)
  assert.equal(shown.rooms, 1)
  assert.equal(gate(true, { stageSummary }), null, 'while the BOT leg is pending the read-out must stay null, never a fake zero')
  assert.equal(gate(false, { stageSummary: { ready: false } }), null, 'a not-ready summary is not shown either')
})

// ---------------------------------------------------------------- 症状 2：主页行时间

function clockbox() {
  const src = [
    'const L=new Proxy({},{get:()=>""})',
    extractFunction(js, 'pad2'),
    extractFunction(js, 'formatMessageClock'),
    extractFunction(js, 'botRowClock'),
    extractFunction(js, 'lastMessageAtOf'),
    extractFunction(js, 'sortAtOf'),
    extractFunction(js, 'timeFor'),
    'return { timeFor, sortAtOf, botRowClock, formatMessageClock, pad2 }',
  ].join('\n')
  const lastMessageAt = {}
  const factory = new Function('lastMessageAt', src)
  return { ...factory(lastMessageAt), lastMessageAt }
}

test('symptom-2 the row clock text equals the clock derived from the row s own updatedAt', () => {
  const box = clockbox()
  const stamp = 1786500000000
  const row = { sessionId: 's-1', updatedAt: stamp, projections: { values: {} } }
  const text = box.timeFor(row)
  assert.equal(text, box.formatMessageClock(stamp), 'the text is the formatter s own output for the host timestamp')
  assert.notEqual(text, '', 'a row with a real updatedAt never renders an empty clock')
  assert.notEqual(text, '0', 'the void value never reaches the screen as 0')
})

test('symptom-2 rows with a zero bot clock land in the sort position their updatedAt earns', () => {
  const box = clockbox()
  const rows = [
    { sessionId: 'a', updatedAt: 100, projections: { values: {} } },
    { sessionId: 'b', updatedAt: 400, projections: { values: {} } },
    { sessionId: 'c', updatedAt: 300, projections: { values: {} } },
  ]
  // BOT 行的钟已知但为 0（botClockKnown=true 且 botLastMessageAt=0）⇒ 不能把钟钉成 0。
  for (const row of rows) {
    row.partSessionIds = ['p']
    row.botClockKnown = true
    row.botLastMessageAt = 0
  }
  assert.equal(box.botRowClock(rows[0]), null, 'a zero bot clock is not a clock')
  const order = rows.slice().sort((x, y) => box.sortAtOf(y) - box.sortAtOf(x)).map((row) => row.sessionId)
  assert.deepEqual(order, ['b', 'c', 'a'], 'the newest updatedAt sits on top')
  assert.equal(box.timeFor(rows[0]), box.formatMessageClock(100), 'the clock text follows the same value the sort used')
})

// ---------------------------------------------------------------- 症状 3：点开已池化会话

/**
 * 装一个只补页面器官的 openSession 沙箱：free 标识符走 Proxy，未声明的返回 noop。
 * painted 分支的判定仍是出货 openSession 自己的那几行（池命中 + 水印 + 画得出节点）。
 */
function makeOpenSession(options) {
  const body = extractFunction(js, 'openSession')
  const calls = { loadHistory: [], fillTail: [], openRealtime: [], paintInstantSession: 0, hideSyncOverlay: 0, showSyncOverlayFor: [] }
  const noop = () => {}
  const element = () => ({
    innerHTML: String(),
    textContent: '',
    hidden: false,
    classList: { add: noop, remove: noop, toggle: noop },
    querySelector: (sel) => (sel === '.message' && options.messageOnScreen ? {} : null),
  })
  const state = {
    Promise, Date, Math, JSON, Number, String, Array, Object, Set, Map, Boolean,
    Error, RegExp, setTimeout, clearTimeout, parseInt, parseFloat, isNaN,
    activeSession: null,
    openSeq: 0,
    tailArmedAt: options.freshPacket ? { s1: 11 } : {},
    tailReadyAt: options.freshPacket ? { s1: 11 } : {},
    tailPending: new Set(),
    sessionSummaries: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 11 }],
    sessionOwnership,
    teamState: null,
    sessionCache: new Map(),
    tailCache: options.freshPacket ? new Map([['s1', { filled: true, full: 11, pack: [{ event: 'message', text: 'hi' }] }]]) : new Map(),
    qj: () => true,
    screenFull: () => true,
    transcriptFilled: () => true,
    tailTopProven: () => false,
    streamConnected: false,
    streamSnapshotReady: Promise.resolve(true),
    openPrefetch: null,
    agentRunning: false,
    turnRunningOpen: false,
    subagentView: null,
    subagentRowsByParent: new Map(),
    L: { untitled: 'Untitled', subagentReadonly: '', syncingMessages: 'syncing' },
    history: { pushState: noop, replaceState: noop },
    document: { body: { classList: { add: noop, remove: noop, toggle: noop }, dataset: {} } },
    $: element,
    fillTail: (id) => { calls.fillTail.push(id); return Promise.resolve() },
    loadHistory: async (...args) => { calls.loadHistory.push(args) },
    openRealtime: (id) => { calls.openRealtime.push(id) },
    agentPresetOf: () => null,
    paintInstantSession: () => { calls.paintInstantSession += 1; return options.paintSession === true },
    hideSyncOverlay: () => { calls.hideSyncOverlay += 1 },
    showSyncOverlayFor: (id) => { calls.showSyncOverlayFor.push(id) },
    rowStampOf: (row) => {
      const n = Number(row && row.projections && row.projections.asOfSeq)
      if (Number.isSafeInteger(n) && n > 0) return n
      const u = Number(row && row.updatedAt)
      return Number.isSafeInteger(u) && u > 0 ? u : 0
    },
    resetOptimisticMessages: noop,
    kr: 0,
    streamRevision: 0,
    windowEvents: () => [],
    streamProjections: {},
    SESSION_CACHE_FRESH_MS: 1500,
  }
  const proxy = new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : noop),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const openSession = new Function('scope', 'with(scope){' + extractFunction(js, 'tFresh') + ';const openSession=' + body + ';return openSession}')(proxy)
  return { openSession, calls, state }
}

test('symptom-3 a pooled packet paints straight through: no transition overlay, no extra history fetch', async () => {
  const { openSession, calls, state } = makeOpenSession({ freshPacket: true, paintSession: true, messageOnScreen: true })
  await openSession('s1', 'one')
  assert.equal(calls.paintInstantSession, 1, 'the pooled packet is painted on this frame')
  assert.ok(calls.hideSyncOverlay >= 1, 'the overlay is taken down because the screen already has the messages')
  assert.deepEqual(calls.showSyncOverlayFor, [], 'the syncing-messages overlay is never shown for a pooled packet')
  assert.deepEqual(calls.loadHistory, [], 'a painted first frame asks the host for nothing')
  assert.deepEqual(calls.openRealtime, ['s1'], 'the live stream still arms on the same frame')
  assert.equal(state.activeSession, 's1')
})

test('symptom-3 the same session opened twice fires one history read, not two', async () => {
  const wrapper = extractFunction(js, 'loadHistory')
  const fetches = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const box = { activeSession: 's1', hJob: null, hKey: null }
  box.lhJob = (initial, force) => {
    fetches.push([initial, force])
    return gate
  }
  const proxy = new Proxy(box, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : undefined),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const loadHistory = new Function('scope', 'with(scope){const loadHistory=' + wrapper + ';return loadHistory}')(proxy)
  const first = loadHistory(true)
  const second = loadHistory(true, true)
  assert.equal(fetches.length, 1, 'two entry points, one in-flight read')
  assert.equal(typeof second.then, 'function', 'the second caller joins the flight instead of starting one')
  release('done')
  await first
  await loadHistory(true)
  assert.equal(fetches.length, 2, 'once the flight lands the next read goes out')
})

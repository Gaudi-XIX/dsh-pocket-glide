/**
 * 2026-12-23 会话重开增量刷新（reopen-delta）
 *
 * 成因：openSession 里 poolFresh 只认「tailReadyAt[id] === rowStampOf(summary)」。
 * Bot 还在跑时 asOfSeq 推进 ⇒ stamp 不匹配 ⇒ poolFresh 假 ⇒ fillTail(id, poolHit)
 * 且 fillTail 因 force=poolHit 丢掉旧包、从 head 全量分页（session.history）。
 * 增量协议（session.tails have + absorbTail 的 delta/base 合并）已存在，但只在主页
 * 预载用，打开路径没用。
 *
 * 修复：缓存命中但 stamp 不匹配时，先带 have 发 1 次 session.tails；
 *   - delta+base → absorbTail 并进旧包；
 *   - 整包（无 delta）→ absorbTail 按整包替换；
 *   - 失败/超时 → 2026-12-26 起打开对话不再等满屏：不退回 fillTail 全量重载，手头缓存照画。
 * 增量未回来前不先画旧包（仍显示同步过渡层）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, name + ' must exist in the rendered asset')
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') { depth--; if (depth === 0) return source.slice(start, i + 1) }
  }
  throw new Error('unbalanced braces after ' + name)
}
const numberAt = (re, why) => { const m = js.match(re); assert.ok(m, why); return Number(m[1]) }

const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
})
const asstMsg = (text, time, seq) => ({
  event: { type: 'assistant/message', seq, time, data: { message: { content: [{ type: 'text', text }] } } }
})

function buildSandbox(opts = {}) {
  const helpers = [
    extractFunction(js, 'contentBlocks'),
    extractFunction(js, 'eventSeq'),
    extractFunction(js, 'rowStampOf'),
    extractFunction(js, 'tFresh'),
    extractFunction(js, 'extractTail'),
    extractFunction(js, 'tailPack'),
    extractFunction(js, 'mergeEntries'),
    extractFunction(js, 'tailHave'),
    extractFunction(js, 'absorbTail'),
    extractFunction(js, 'prefetchSession'),
  ].join('\n')
  const openSessionBody = extractFunction(js, 'openSession')

  const calls = { history: [], tails: [], fillTail: [], openRealtime: [], showOverlay: 0, hideOverlay: 0, paint: 0 }
  const noop = () => {}
  const EMPTY = ''
  const $ = () => ({ innerHTML: EMPTY, textContent: '', hidden: false, classList: { add: noop, remove: noop, toggle: noop }, querySelector: (sel) => (sel === '.message' && opts.messageOnScreen ? {} : null) })

  const tailCache = new Map(), tailArmedAt = {}, tailReadyAt = {}, tailPending = new Set(), tailFailed = {}, tailSettled = {}, tailCover = new Set()
  const state = {
    Promise, Date, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp,
    setTimeout: (fn) => { try { fn() } catch {} return 0 }, clearTimeout: noop,
    parseInt, parseFloat, isNaN, console,
    TAIL_TEXT_LIMIT: numberAt(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT'),
    TAIL_PACK_MAX: numberAt(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX'),
    TAIL_CACHE_MAX: numberAt(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX'),
    tailCache, tailArmedAt, tailReadyAt, tailPending, tailFailed, tailSettled, tailCover,
    activeSession: opts.activeSession ?? null,
    openSeq: 0,
    subagentView: opts.subagentView || null,
    sessionSummaries: opts.rows || [],
    sessionCache: new Map(),
    openPrefetch: opts.openPrefetch || null,
    streamConnected: false,
    streamSnapshotReady: Promise.resolve(opts.streamSnapshotReady !== false),
    agentRunning: false, turnRunningOpen: false,
    subagentRowsByParent: new Map(),
    tHold: false, tGate: false, tStat: () => ({ x: 0 }),
    kr: 0, streamRevision: 0, streamProjections: {}, SESSION_CACHE_FRESH_MS: 1500,
    L: { untitled: 'Untitled', subagentReadonly: '', syncingMessages: 'syncing' },
    history: { pushState: noop, replaceState: noop },
    document: { body: { classList: { add: noop, remove: noop, toggle: noop }, dataset: {} } },
    teamState: opts.teamState || null,
    sessionOwnership: () => ({ kind: 'ok' }),
    $: $,
    rpc: async (method, payload) => {
      if (method === 'session.history') { calls.history.push(payload); return opts.historyReply ? opts.historyReply(payload) : { events: [], hasMore: false } }
      if (method === 'session.tails') { calls.tails.push(payload); if (opts.tailsThrow) throw opts.tailsThrow; return opts.tailsReply ? opts.tailsReply(payload) : { tails: {} } }
      return opts.rpcReply ? opts.rpcReply(method, payload) : {}
    },
    fillTail: (id, force) => { calls.fillTail.push({ id, force }); return opts.fillTailPromise ?? Promise.resolve() },
    paintInstantSession: () => { calls.paint++; return opts.paintSession ?? false },
    qj: () => true,
    screenFull: () => true,
    transcriptFilled: () => true,
    tailTopProven: () => false,
    showSyncOverlayFor: () => { calls.showOverlay++ },
    hideSyncOverlay: () => { calls.hideOverlay++ },
    openRealtime: (id) => { calls.openRealtime.push(id) },
    loadHistory: async () => { calls.history.push({ __loadHistory: true }) },
    ensureTranscriptFilled: noop,
    resetOptimisticMessages: noop, resumeSend: noop, syncPendingQuestion: noop, aj: noop,
    stopSubagentTicker: noop, renderSubagentBar: noop, closeSessionSettings: noop,
    resetEarlierParts: noop, closeSessionStream: noop, clearTranscript: noop,
    startEarlierParts: noop, armSkeletonWatchdog: noop, markStreamSnapshot: noop, schedulePoll: noop,
    fetchProjectionsNow: () => Promise.resolve(), refreshSubagentRowsIfNeeded: noop, transcriptSlotLabel: noop,
    transcriptHasContent: () => false, windowEvents: () => [], agentPresetOf: () => null,
    // 本夹具不量真 DOM 布局：满屏判据的两种来源都由 state 的 screenFull 替身直接给真。
    visibleMessages: (events) => (Array.isArray(events) ? events : []),
    paintInstantHistory: noop,
    noteSessionMessageAt: noop, partClock: { set: noop }, syncRowClock: noop, refreshUnreadBadges: noop,
    saveTailBase: noop, tailBaseHas: () => false,
    trimTo: (pack) => pack,
    partShown: { add: noop },
    lastTranscriptErr: null, sessionBlank: false, currentPreset: null, lastHistoryKey: '',
    composerDrafts: [], subagentCatalog: null, subagentExpanded: false, pendingQuestion: null,
    followStream: true, transcriptOwner: null, poll: null,
    hJob: null, hKey: null,
  }

  const proxy = new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : noop),
    set: (target, key, value) => { target[key] = value; return true },
  })

  const fn = new Function('scope', `with(scope){
    ${helpers}
    const openSession = async ${openSessionBody};
    return { openSession, prefetchSession };
  }`)
  const api = fn(proxy)

  return { box: { ...api, tailCache, tailArmedAt, tailReadyAt, state: proxy }, calls }
}

const seedCache = (box, id, events, stamp) => {
  const pack = events.slice()
  box.tailCache.set(id, { filled: true, full: stamp, pack, text: 'seed', time: 0 })
  box.tailArmedAt[id] = stamp
  box.tailReadyAt[id] = stamp
}

test('a) 无变化重开：0 次 session.history、0 次 session.tails，直接命中缓存上屏', async () => {
  const oldPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2)]
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 10 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
  })
  seedCache(box, 's1', oldPack, 10)

  // prefetch（指针按下）也不应发读
  box.prefetchSession('s1')
  await Promise.resolve()

  await box.openSession('s1', 'one')

  assert.deepEqual(calls.history, [], 'no session.history')
  assert.deepEqual(calls.tails, [], 'no session.tails')
  assert.deepEqual(calls.fillTail, [], 'no fillTail')
  assert.ok(calls.paint >= 1, 'painted from cache')
  assert.equal(calls.showOverlay, 0, 'no sync overlay for fresh packet')
})

test('b) 多 1 条事件只发 1 次 tails、0 次 history，且合并后旧消息 + 新消息都在', async () => {
  const oldPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2)]
  const newEv = asstMsg('new-3', 300, 3)
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
    tailsReply: () => ({ tails: { s1: { seq: 11, updatedAt: 10, lastMessageAt: 300, delta: [newEv], base: { s: 2, n: 2, f: 1 } } } }),
  })
  seedCache(box, 's1', oldPack, 10)

  await box.openSession('s1', 'one')

  assert.equal(calls.tails.length, 1, 'exactly 1 tails call')
  assert.deepEqual(calls.tails[0].sessions, ['s1'])
  assert.equal(calls.tails[0].have.s1.s, 2, 'have carries old max seq')
  assert.deepEqual(calls.history, [], 'no session.history')
  assert.deepEqual(calls.fillTail, [], 'no fillTail full reload')

  const merged = box.tailCache.get('s1').pack
  const texts = merged.map(e => e.event.data.message.content[0].text)
  assert.deepEqual(texts, ['old-1', 'old-2', 'new-3'], 'old + new messages present')
  assert.equal(box.tailReadyAt.s1, 11, 'ready stamp advanced to new seq')
})

test('c) 桥回整包时按整包替换，不走 history 分页', async () => {
  const oldPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2)]
  const fullPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2), asstMsg('new-3', 300, 3)]
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
    tailsReply: () => ({ tails: { s1: { seq: 11, updatedAt: 10, lastMessageAt: 300, events: fullPack } } }),
  })
  seedCache(box, 's1', oldPack, 10)

  await box.openSession('s1', 'one')

  assert.equal(calls.tails.length, 1, 'exactly 1 tails call')
  assert.deepEqual(calls.history, [], 'no session.history')
  assert.deepEqual(calls.fillTail, [], 'no fillTail full reload')

  const merged = box.tailCache.get('s1').pack
  const texts = merged.map(e => e.event.data.message.content[0].text)
  assert.deepEqual(texts, ['old-1', 'old-2', 'new-3'], 'full pack replaced cache')
  assert.equal(box.tailReadyAt.s1, 11)
})

test('d) tails 失败不再退回 fillTail 全量路径：手头最新一批照画', async () => {
  const oldPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2)]
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
    tailsThrow: new Error('timeout'),
  })
  seedCache(box, 's1', oldPack, 10)

  await box.openSession('s1', 'one')

  assert.equal(calls.tails.length, 1, 'tried tails once')
  assert.equal(calls.fillTail.length, 0, 'no fillTail full reload: opening no longer waits for a full screen')
  assert.deepEqual(calls.history, [], 'no session.history pagination either')
  assert.ok(calls.paint >= 1, 'still paints the latest batch already in hand')
})

test('d2) tails 返回 error 也不再退回 fillTail 全量路径：手头最新一批照画', async () => {
  const oldPack = [userMsg('old-1', 100, 1)]
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
    tailsReply: () => ({ tails: { s1: { error: 'timeout' } } }),
  })
  seedCache(box, 's1', oldPack, 10)

  await box.openSession('s1', 'one')

  assert.equal(calls.tails.length, 1)
  assert.equal(calls.fillTail.length, 0, 'error response does not fall back to a fillTail full reload')
  assert.deepEqual(calls.history, [], 'no session.history pagination either')
  assert.ok(calls.paint >= 1, 'still paints the latest batch already in hand')
})

test('行戳变了先画缓存再后台取增量（不弹同步遮罩、不退回 fillTail）', async () => {
  const oldPack = [userMsg('old-1', 100, 1), asstMsg('old-2', 200, 2)]
  let resolveTails
  const tailsPromise = new Promise(r => { resolveTails = r })
  const { box, calls } = buildSandbox({
    rows: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 10 }],
    paintSession: true,
    messageOnScreen: true,
    tailsReply: () => tailsPromise,
  })
  seedCache(box, 's1', oldPack, 10)

  const p = box.openSession('s1', 'one')
  // 缓存有消息：先画旧包、隐藏同步遮罩，后台再发一次 session.tails
  assert.equal(calls.paint, 1, 'cached pack paints before delta arrives')
  assert.equal(calls.showOverlay, 0, 'sync overlay is never shown')
  assert.equal(calls.tails.length, 1, 'background session.tails issued')
  assert.deepEqual(calls.fillTail, [], 'no fillTail started while waiting for delta')

  resolveTails({ tails: { s1: { seq: 11, updatedAt: 10, lastMessageAt: 300, delta: [asstMsg('new-3', 300, 3)], base: { s: 2, n: 2, f: 1 } } } })
  await p
  await Promise.resolve()
  await Promise.resolve()

  assert.ok(calls.paint >= 2, 'painted again after delta arrived')
  assert.deepEqual(calls.fillTail, [], 'still no fillTail')
  assert.deepEqual(calls.history, [], 'no history')
})

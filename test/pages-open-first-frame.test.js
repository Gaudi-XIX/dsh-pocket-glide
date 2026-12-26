// G2/G3 — 会话首帧不再串等 fillTail；snapshot 与 pointerdown prefetch 竞速。
// WHITE-BOX: 从出货 js 里抽出 openSession，用 Proxy 兜住页面级自由变量，
// 让两路等待分别挂起，看首帧函数是否先行返回 / 是否消费 prefetch。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets, sessionOwnership } from '../lib/pages.js'

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function makeOpenSession(options = {}) {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const body = extractFunction(js, 'openSession')
  const calls = { loadHistory: [], fillTail: [], openRealtime: [], ensureTranscriptFilled: [] }
  const noop = () => {}
  const element = () => ({
    innerHTML: '',
    textContent: '',
    hidden: false,
    classList: { add: noop, remove: noop, toggle: noop },
    querySelector: (sel) => (sel === '.message' && options.messageOnScreen ? {} : null),
  })
  const state = {
    // `with(scope)` intercepts every free identifier, including globals.
    Promise, Date, Math, JSON, Number, String, Array, Object, Set, Map, Boolean,
    Error, RegExp, setTimeout, clearTimeout, parseInt, parseFloat, isNaN,
    activeSession: null,
    openSeq: 0,
    tailArmedAt: options.freshPacket ? { s1: 11 } : {},
    tailReadyAt: options.freshPacket ? { s1: 11 } : {},
    tailPending: new Set(),
    sessionSummaries: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 11 }],
    // 归属纯函数是页面作用域里的真身（2026-11-25 跨 bot 归属）：不喂进来，Proxy 会给
    // 一个 noop，openSession 的守卫读到 undefined.kind 直接抛。
    sessionOwnership,
    teamState: null,
    sessionCache: new Map(),
    tailCache: options.freshPacket ? new Map([['s1', { filled: true, full: 11, pack: [{ event: 'message', text: 'hi' }] }]]) : new Map(),
    // 沙箱不量真布局：freshPacket 夹具表示「包已实证满屏」（qj 为真），
    // 未满屏路径由 pocket-open-full-screen.test.js 用真量 high 押。
    qj: () => true,
    screenFull: () => true,
    transcriptFilled: () => true,
    tailTopProven: () => false,
    streamConnected: false,
    streamSnapshotReady: options.streamSnapshotReady ?? Promise.resolve(true),
    openPrefetch: options.openPrefetch ?? null,
    agentRunning: false,
    turnRunningOpen: false,
    subagentView: null,
    subagentRowsByParent: new Map(),
    L: { untitled: 'Untitled', subagentReadonly: '', syncingMessages: 'syncing' },
    history: { pushState: noop, replaceState: noop },
    document: { body: { classList: { add: noop, remove: noop, toggle: noop }, dataset: {} } },
    $: element,
    fillTail: (id) => {
      calls.fillTail.push(id)
      return options.fillTailPromise ?? Promise.resolve()
    },
    loadHistory: async (...args) => {
      calls.loadHistory.push(args)
    },
    openRealtime: (id) => {
      calls.openRealtime.push(id)
    },
    // Records the fill trigger and the entry token at the moment it fires. kr is
    // the guard inside ensureTranscriptFilled; a call made while kr is non-zero is
    // the no-op this whole fix is about.
    ensureTranscriptFilled: () => {
      calls.ensureTranscriptFilled.push({ kr: state.kr, session: state.activeSession })
    },
    agentPresetOf: () => null,
    paintInstantSession: () => options.paintSession ?? false,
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
    set: (target, key, value) => {
      target[key] = value
      return true
    },
  })
  const openSession = new Function('scope', `with(scope){${extractFunction(js, 'tFresh')};const openSession=async ${body};return openSession}`)(proxy)
  return { openSession, calls, state }
}

test('G2 a fresh packet enters directly; a hung fillTail is not on its path', async () => {
  // T4 同步闸：新鲜包（tailReadyAt 水印盖住行戳、包里有可画消息）点开即画，
  // 整段 await 补齐被跳过——fillTail 连发都不发，hung 的 promise 更不可能拖住首帧。
  // 陈旧包的「await 补齐后才上屏」由 test/session-freshness-stamp.test.js 钉。
  const hanging = new Promise(() => {})
  const { openSession, calls, state } = makeOpenSession({
    fillTailPromise: hanging,
    freshPacket: true,
    paintSession: true,
    messageOnScreen: true,
  })
  await Promise.race([
    openSession('s1', 'one').then(() => 'returned'),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 150)),
  ]).then((verdict) => assert.equal(verdict, 'returned', 'a fresh packet never awaits fillTail'))
  assert.deepEqual(calls.fillTail, [], 'fresh packet does not start a top-up fillTail at all')
  assert.deepEqual(calls.openRealtime, ['s1'], 'the live stream is armed on this same frame')
  assert.equal(state.activeSession, 's1')
})

test('G3 a resolved pointerdown prefetch settles the snapshot wait and is consumed once', async () => {
  const pending = new Promise(() => {})
  const prefetch = { sessionId: 's1', at: Date.now(), promise: Promise.resolve({ ok: true, value: { events: [] } }) }
  const { openSession, calls } = makeOpenSession({ streamSnapshotReady: pending, openPrefetch: prefetch })
  await Promise.race([
    openSession('s1', 'one').then(() => 'returned'),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 150)),
  ]).then((verdict) => assert.equal(verdict, 'returned', 'the prefetch wins the race against a silent stream'))
  assert.equal(calls.loadHistory.length, 1, 'the same prefetch is consumed by exactly one history load')
  assert.deepEqual(calls.loadHistory[0], [true])
})

test('a warm-pack open still runs one top-up fill, after the entry token is released', async () => {
  // The bug: `void ensureTranscriptFilled()` lived inside the try, before the
  // finally dropped kr, so `if(fillBusy||!activeSession||kr)return` swallowed it.
  // The warm pack (painted=true) skips fillTail and loadHistory, so nothing else
  // ever filled a pack shorter than 1.15 screens. The fix moves it after kr=0.
  const { openSession, calls } = makeOpenSession({
    freshPacket: true,
    paintSession: true,
    messageOnScreen: true,
  })
  await openSession('s1', 'one')
  assert.equal(calls.ensureTranscriptFilled.length, 1, 'exactly one top-up fill runs on a warm-pack open')
  assert.equal(calls.ensureTranscriptFilled[0].kr, 0, 'the entry token is released (kr===0) before the fill runs')
  assert.equal(calls.ensureTranscriptFilled[0].session, 's1', 'and it runs against the session that was opened')
})

test('fillScreen keeps pulling pages until 1.15-screen worth is on hand, or the record head is reached', async () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const body = extractFunction(js, 'fillScreen')
  // qj is the real "does the transcript still fit inside 1.15 screens" predicate
  // (measureRows compares rows against clientHeight*1.15); here it is a record
  // count so the loop's paging is what we can observe without a DOM.
  const drive = (filledAt, pageSpecs) => {
    const fillScreen = new Function('qj', 'return async ' + body)((acc) => acc.length >= filledAt)
    const seen = []
    let acc = []
    let i = 0
    // First call merge(null) seeds the accumulator; later calls append a page's records.
    const merge = (page) => {
      if (page === null) {
        acc = []
        return acc
      }
      if (page && Array.isArray(page.records)) acc = acc.concat(page.records)
      return acc
    }
    const load = async (current) => {
      seen.push(current.length)
      const spec = pageSpecs[i]
      i += 1
      return spec ? { records: new Array(spec.n).fill(0), more: spec.more } : null
    }
    return fillScreen(load, merge, { clientHeight: 0 }).then((finalAcc) => ({ finalAcc, seen }))
  }
  // Filled before the head: stops the moment 6 records are on hand, does not pull page 3/4.
  const filled = await drive(6, [{ n: 3, more: true }, { n: 3, more: true }, { n: 3, more: true }, { n: 3, more: true }])
  assert.equal(filled.finalAcc.length, 6, 'stops as soon as the transcript is tall enough')
  assert.deepEqual(filled.seen, [0, 3], 'it pulled just the two pages it needed, not the whole history')
  // Never filled: pulls every page until the record head (more:false).
  const head = await drive(999, [{ n: 2, more: true }, { n: 2, more: true }, { n: 2, more: false }])
  assert.equal(head.finalAcc.length, 6, 'the head page is reached and merged')
  assert.deepEqual(head.seen, [0, 2, 4], 'it keeps pulling to the head instead of giving up early')
})

test('G2/G3 shipped shape guard: entry paints the newest batch and hides the overlay; the old fillTail await is gone', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.equal(js.includes('const f=fillTail(id,poolHit&&!t);'), false, '打开对话不再 await fillTail 凑满屏（交底 2026-12-26 §四）')
  assert.equal(js.includes('Promise.race(openPrefetch?.sessionId===id?[f,openPrefetch.promise]:[f])'), false, '旧的补齐竞速等待已退役')
  assert.equal(js.includes("let painted=poolHit&&!sessionBlank&&paintInstantSession()&&!!$('messages').querySelector('.message')"), true, '新鲜缓存有消息立即画')
  assert.equal(js.includes('if(painted)odSet(od.reason);'), true, 'openDecision 记 painted_first / painted_from_cache')
  assert.equal(js.includes('Promise.race([streamSnapshotReady,openPrefetch?.promise])'), true, 'prefetch races the snapshot')
})

test('C5 shipped page state declares jr and clears it on session reset', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.equal(js.includes('jr=new Set()'), true, 'the shipped page runtime declares its own marker set')
  assert.equal(js.includes('jr.clear()'), true, 'the shipped reset clears the marker set')
  assert.equal(js.includes('jr.has('), true, 'the shipped sorter reads the marker')
  assert.equal(js.includes('jr.add('), true, 'the shipped retirement writes the marker')
  const src = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
  const at = src.indexOf('function resetOptimisticMessages()')
  assert.notEqual(at, -1, 'resetOptimisticMessages must exist in lib/pages.js')
  const body = src.slice(at, src.indexOf('\n', at))
  assert.match(body, /jr\.clear\(\)/, 'the source reset clears jr instead of relying on a sandbox declaration')
})

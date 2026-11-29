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
  const calls = { loadHistory: [], fillTail: [], openRealtime: [] }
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
    tailArmedAt: {},
    tailReadyAt: options.freshPacket ? { s1: 11 } : {},
    sessionSummaries: [{ sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 11 }],
    // 归属纯函数是页面作用域里的真身（2026-11-25 跨 bot 归属）：不喂进来，Proxy 会给
    // 一个 noop，openSession 的守卫读到 undefined.kind 直接抛。
    sessionOwnership,
    teamState: null,
    sessionCache: new Map(),
    tailCache: options.freshPacket ? new Map([['s1', { filled: true, pack: [{ event: 'message', text: 'hi' }] }]]) : new Map(),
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
  const openSession = new Function('scope', `with(scope){const openSession=async ${body};return openSession}`)(proxy)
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

test('G2/G3 shipped shape guard: fresh-skip await path and the race are both spelled out', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.equal(js.includes('const fill=fillTail(id,poolHit);'), true, 'stale packets await a named fillTail promise')
  assert.equal(js.includes('await Promise.race(prefetch?[fill,prefetch]:[fill]);'), true, 'top-up awaits fill/prefetch winner')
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

// 点入期间让隧道给当前首屏（2026-12-26）：跨会话的 olderPage（tailDrain 队列）在点入至
// 首屏满屏（screenFull 或 tailTopProven）之间不得发 session.history；满屏后按序逐个排空。
// 走出货页真函数：olderPage / tailDrain / fillScreen / screenFull / tailTopProven / qj /
// absorbTail / hideSyncOverlay / hideOverlayIfContent；只替身 IO、DOM 几何与时钟。
// fillTail/jt 已退役（2026-12-27）：直接调 olderPage(id,anchor) 驱动 tailDrain 队列。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const js = mobilePageAssets({ locale: 'zh' }).js
const NOW = new Date(2026, 11, 26, 0, 30, 0).getTime()
const msg = (text, seq) => ({ event: { type: 'user/message', seq, time: NOW, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } } })

function extractFunction(source, name) {
  let start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the shipped asset`)
  if (source.slice(start - 6, start) === 'async ') start -= 6
  let i = start + (source.slice(start, start + 6) === 'async ' ? 6 : 0) + `function ${name}(`.length
  let paren = 1, quote = ''
  while (i < source.length) {
    const ch = source[i]
    if (quote) { if (ch === '\\') { i += 2; continue } if (ch === quote) quote = '' }
    else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') paren += 1
    else if (ch === ')') { paren -= 1; if (paren === 0) break }
    i += 1
  }
  i += 1
  assert.equal(source[i], '{', `${name} body must follow its paren list`)
  let depth = 0, bodyQuote = ''
  const regexAllowedAfter = new Set(['=', '(', ',', ':', '[', '!', '&', '|', '?', '{', ';', '+'])
  for (; i < source.length; i += 1) {
    const ch = source[i]
    if (bodyQuote) { if (ch === '\\') { i += 1; continue } if (ch === bodyQuote) bodyQuote = ''; continue }
    if (ch === '/' && regexAllowedAfter.has(source[i - 1])) {
      i += 1
      let inClass = false
      for (; i < source.length; i += 1) {
        const inner = source[i]
        if (inner === '\\') { i += 1; continue }
        if (inner === '[') inClass = true
        else if (inner === ']') inClass = false
        else if (inner === '/' && !inClass) break
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { bodyQuote = ch; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1) }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function makeHarness() {
  const historyCalls = []
  const pendingHistory = []
  const rows = [
    { sessionId: 'A', updatedAt: NOW, projections: { asOfSeq: 10, values: { title: 'A' } }, blank: false },
    { sessionId: 'B', updatedAt: NOW, projections: { asOfSeq: 20, values: { title: 'B' } }, blank: false },
    { sessionId: 'C', updatedAt: NOW, projections: { asOfSeq: 30, values: { title: 'C' } }, blank: false },
  ]
  const rowStampOf = (r) => r?.projections?.asOfSeq || 0
  const box = { innerHTML: String(), clientHeight: 400, scrollHeight: 0, scrollTop: 0, querySelector(sel) { return sel === '.message' && this.innerHTML.includes('class="message"') ? {} : null }, querySelectorAll() { return [] } }
  const overlay = { hidden: false }
  const probeDiv = (body) => ({
    style: { cssText: '' }, parentNode: null, children: [],
    set innerHTML(v) {
      const n = (String(v).match(/class='message'/g) || String(v).match(/class=\\"message/g) || []).length
      this.children = Array.from({ length: n }, () => ({ getBoundingClientRect: () => ({ height: 60 }) }))
    },
    appendChild(p) { p.parentNode = body; body.appendChild(p) },
    remove() { if (this.parentNode) this.parentNode.removeChild(this) },
  })
  const document = {
    body: { children: [], appendChild(el) { this.children.push(el) }, removeChild(el) { this.children = this.children.filter((x) => x !== el) } },
    documentElement: {},
    createElement() { return probeDiv(this.body) },
    querySelector: () => null,
  }
  const $ = (id) => (id === 'messages' ? box : id === 'syncOverlay' ? overlay : null)
  const FakeDate = class extends Date { static now() { return NOW } }
  const state = {
    Promise, Date: FakeDate, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp,
    parseInt, parseFloat, isNaN, console, innerHeight: 400, document, $, window: { innerHeight: 400 },
    sessionSummaries: rows, tailCache: new Map(), tailArmedAt: { A: 10, B: 20, C: 30 }, tailReadyAt: { A: 10, B: 20, C: 30 }, tailPending: new Set(),
    tailFailed: {}, tailSettled: {}, tJobs: new Set(), tSeq: 0, tHold: false, tGate: false, tNet: false,
    lr: -1, bwp: false, measuredTotal: -1, measuredNeed: -1,
    activeSession: null, kr: 0, subagentView: null, olderEvents: [], streamEvents: [], streamProjections: {},
    streamConnected: false, streamRevision: 0, sessionBlank: false, followStream: true, skipAnchorOnce: false,
    pr: null, transcriptAnchor: null, agentRunning: false, pendingQuestion: null, lastHistoryKey: '',
    currentTodos: [], todoExpanded: false, od: null, transcriptOwner: null, partShown: { add() {} },
    TAIL_RETRY_MAX: 3, TAIL_CACHE_MAX: 128, TAIL_PACK_MAX: 40, TAIL_TEXT_LIMIT: 120,
    RPC_TIMEOUT_MS: 12000, RPC_SLOW_TIMEOUT_MS: 180000, L: {},
    eventSeq: (e) => Number(e?.event?.seq ?? -1),
    rowStampOf,
    localStorage: { getItem: () => null, setItem() {} },
    partClock: { set() {} },
    noteSessionMessageAt() {}, syncRowClock() {}, refreshUnreadBadges() {},
    tailBaseHas: () => false, saveTailBase() {},
    contentBlocks: (c) => (Array.isArray(c) ? c.map((b) => ({ kind: b?.type, text: b?.text })) : []),
    visibleMessages: (events) => (Array.isArray(events) ? events.slice() : []),
    mergeEntries: (events) => { const seen = new Set(), out = []; for (const e of events || []) { const s = Number(e?.event?.seq ?? -1); if (s >= 0) { if (seen.has(s)) continue; seen.add(s) } out.push(e) } return out },
    paintMessages(b, messages) { b.innerHTML = messages.map(() => '<div class="message">x</div>').join(''); state.hideOverlayIfContent() },
    transcriptHasContent() { return box.innerHTML.includes('class="message"') },
    paintInstantHistory(events) { state.paintMessages(box, state.visibleMessages(events)) },
    paintInstantSession() { const c = state.tailCache.get(state.activeSession); if (!c?.pack?.length) return false; state.paintInstantHistory(c.pack); return true },
    windowEvents() { const c = state.tailCache.get(state.activeSession); return c ? c.pack : [] },
    rpc(method, payload) {
      assert.equal(method, 'session.history')
      historyCalls.push(payload.sessionId)
      return new Promise((resolve, reject) => pendingHistory.push({ sessionId: payload.sessionId, resolve, reject }))
    },
  }
  const names = [
    'esc', 'eventSeq', 'extractTail', 'tailPack', 'trimTo', 'measureRows', 'fillScreen', 'qj',
    'screenFull', 'tailTopProven', 'qk', 'tFail', 'tFresh', 'absorbTail', 'olderPage',
    'hideSyncOverlay', 'contentUp', 'hideOverlayIfContent',
  ]
  const helpers = js.slice(js.indexOf('function tMode(on)'), js.indexOf('const TAIL_BASE_KEY='))
  const gateAt = js.indexOf('let tailDefer=')
  const gateEnd = js.indexOf('function olderPage(')
  const gate = gateAt >= 0 && gateEnd > gateAt ? js.slice(gateAt, gateEnd) : ''
  const source = names.map((name) => extractFunction(js, name)).join('\n')
  const body = [helpers, gate, source, 'return { olderPage, screenFull, tailTopProven, qj, hideSyncOverlay, hideOverlayIfContent, tailCache, absorbTail }'].join('\n')
  const proxy = new Proxy(state, { has: () => true, get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true } })
  const api = new Function('scope', `with(scope){${body}}`)(proxy)
  state.hideOverlayIfContent = (...args) => api.hideOverlayIfContent(...args)
  return {
    api, state, box, overlay, historyCalls, pendingHistory,
    resolve(i, value) { pendingHistory[i].resolve(value) },
    settle: async (n = 40) => { for (let i = 0; i < n; i += 1) await Promise.resolve() },
  }
}

test('点入 A 期间所有 session.history 属于 A；A 满屏后 B/C 逐个恢复并完成', async () => {
  const h = makeHarness()
  // 落地页预载：B、C 的首页 olderPage 先发出（点击前已在飞）
  const b1 = h.api.olderPage('B', -1)
  const c1 = h.api.olderPage('C', -1)
  await h.settle(4)
  assert.deepEqual(h.historyCalls, ['B', 'C'], '点击前 B/C 各自已发首页请求')
  const beforeClick = h.historyCalls.length

  // 点入 A：activeSession 落位，A 的首页发出；此时 A 首屏尚未满屏
  h.state.activeSession = 'A'
  const a1 = h.api.olderPage('A', -1)
  await h.settle(4)
  assert.equal(h.historyCalls.length, beforeClick + 1, '点入后窗口内只发 A 的首页')
  assert.equal(h.historyCalls[h.historyCalls.length - 1], 'A')

  // B/C 首页返回且 hasMore=true：它们的续页 olderPage 在 A 未满屏时排队，不抢 A 的隧道
  h.resolve(0, { events: [msg('b1', 19)], hasMore: true })
  h.resolve(1, { events: [msg('c1', 29)], hasMore: true })
  await h.settle(12)
  const b2 = h.api.olderPage('B', 19)
  const c2 = h.api.olderPage('C', 29)
  await h.settle(12)
  const duringEntry = h.historyCalls.slice(beforeClick)
  assert.equal(duringEntry.length, 1, 'A 满屏前不得再发任何 session.history')
  assert.equal(duringEntry.every((id) => id === 'A'), true, `A 满屏前窗口内全部属于 A，实际 ${JSON.stringify(duringEntry)}`)

  // A 首屏满屏（一页 10 条 × 60px = 600 ≥ 400×1.15）→ hideSyncOverlay 触发放行
  const aPage = Array.from({ length: 10 }, (_, i) => msg('a' + i, 10 - i))
  h.resolve(beforeClick, { events: aPage, hasMore: true })
  await h.settle(4)
  h.api.absorbTail('A', { events: aPage, seq: 10, lastMessageAt: NOW })
  assert.equal(h.api.screenFull(h.state.visibleMessages(h.state.windowEvents())), true, 'A 首屏已满屏')
  h.api.hideSyncOverlay()
  await h.settle(20)
  const afterFull = h.historyCalls.slice(beforeClick + 1)
  assert.equal(afterFull[0], 'B', '满屏后先放 B，一次只放一个')
  assert.equal(afterFull.includes('C'), false, 'B 未完成时不并发放 C')

  // B 排空后放 C
  h.resolve(h.historyCalls.length - 1, { events: [msg('b2', 18)], hasMore: false })
  await h.settle(20)
  await b2
  const cIdx = h.historyCalls.lastIndexOf('C')
  assert.ok(cIdx > 0, 'B 排空后 C 恢复发出')
  h.resolve(cIdx, { events: [msg('c2', 28)], hasMore: false })
  await h.settle(20)
  await c2
  assert.deepEqual(h.historyCalls, ['B', 'C', 'A', 'B', 'C'], '最终按 B → C 的顺序排空')
})

test('首屏由 tailTopProven 证明时同样放行被推迟的补页', async () => {
  const h = makeHarness()
  const b1 = h.api.olderPage('B', -1)
  await h.settle(4)
  h.state.activeSession = 'A'
  const a1 = h.api.olderPage('A', -1)
  await h.settle(4)
  h.resolve(0, { events: [msg('b1', 19)], hasMore: true })
  await h.settle(12)
  const b2 = h.api.olderPage('B', 19)
  await h.settle(12)
  assert.equal(h.historyCalls.slice(1).every((id) => id === 'A'), true, 'A 未满屏前不放 B')
  // A 的 tailTopProven 成立（c.top === stamp），不等 screenFull
  h.api.tailCache.set('A', { filled: true, top: 10, pack: [msg('a1', 10)] })
  h.api.hideSyncOverlay()
  await h.settle(12)
  assert.equal(h.historyCalls.includes('B'), true, 'tailTopProven 成立后 B 恢复')
  h.resolve(h.historyCalls.lastIndexOf('B'), { events: [msg('b2', 18)], hasMore: false })
  await h.settle(20)
  await b2
  h.resolve(h.historyCalls.lastIndexOf('A'), { events: [msg('a1', 9)], hasMore: false })
  await h.settle(20)
  await a1
})

test('离开会话（activeSession 清空）时排空不丢弃', async () => {
  const h = makeHarness()
  const b1 = h.api.olderPage('B', -1)
  await h.settle(4)
  h.state.activeSession = 'A'
  h.resolve(0, { events: [msg('b1', 19)], hasMore: true })
  await h.settle(12)
  const b2 = h.api.olderPage('B', 19)
  await h.settle(12)
  assert.equal(h.historyCalls.length, 1, 'A 期间 B 的续页被推迟')
  h.state.activeSession = null
  h.api.hideSyncOverlay()
  await h.settle(12)
  assert.equal(h.historyCalls.length, 2, '离开会话后 B 的续页恢复发出')
  h.resolve(1, { events: [msg('b2', 18)], hasMore: false })
  await h.settle(20)
  await b2
})

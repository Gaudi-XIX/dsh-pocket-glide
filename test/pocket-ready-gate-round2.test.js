// 2026-12-25 真机回归 2（da536614）源头修复验收：未画出行不放行 / 凑屏收敛。
// 走真 applyBootData / botStage / titleRowsOnScreen / renderWorkspaces / tStat /
// visibleRowsReady / absorbTail / requestVisibleTails / fillScreen /
// measureRows / qj；只替身 IO、DOM 几何与时钟。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const NOW = new Date(2026, 11, 25, 9, 3, 30).getTime()
const DS_BOT_WS = 'e82b4128-6d03-41a9-9537-d1b7553ac30a'

function extractFunction(source, name) {
  const at = source.indexOf(`function ${name}(`)
  assert.notEqual(at, -1, `${name} must exist in the shipped asset`)
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') {
      d--
      if (d === 0) return source.slice(at, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}
const extractConstArrow = (source, name) => {
  const start = source.indexOf(`const ${name}=`)
  assert.notEqual(start, -1, name)
  const brace = source.indexOf('{', start)
  let d = 0
  for (let i = brace; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') {
      d--
      if (d === 0) return source.slice(start, i + 1) + ';'
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}
const bootGateSource = (() => {
  const a = js.indexOf('const gR=')
  const b = js.indexOf('const ovFail=', a)
  assert.ok(a > 0 && b > a, 'shipped gR..gKick boot gate block must exist')
  return js.slice(a, b)
})()
const num = (re, why) => {
  const m = js.match(re)
  assert.ok(m, why)
  return Number(m[1])
}
const tailHelpers = () => {
  const a = js.indexOf('let tGate='), b = js.indexOf('const TAIL_BASE_KEY=', a)
  assert.ok(a > 0 && b > a, 'tail gate helpers must ship')
  return js.slice(a, b)
}
const userMsg = (text, seq, time = NOW - 1000) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
})
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

function makeHarness(options = {}) {
  const bots = Array.from({ length: options.botCount ?? 8 }, (_, i) => ({
    id: i === 0 ? 'main' : `bot${i}`,
    sessionId: `b${i}`,
    name: `BOT ${i}`,
    role: i === 0 ? 'main' : '',
    model: 'deepseek/chat',
    working: i === 0,
    updatedAt: NOW - i * 1000,
  }))
  const botRows = bots.map((bot, i) => ({
    sessionId: bot.sessionId,
    updatedAt: NOW - i * 1000,
    projections: { asOfSeq: 5 + i, values: { title: `BOT ${i}` } },
    blank: false,
  }))
  const normalRows = Array.from({ length: options.normalCount ?? 0 }, (_, i) => ({
    sessionId: `n${i}`,
    updatedAt: NOW - 20000 - i * 1000,
    projections: { asOfSeq: 20 + i, values: { title: `普通 ${i}` } },
    blank: false,
  }))
  const rows = [...botRows, ...normalRows]
  const ghostIds = Array.from({ length: options.placeholderCount ?? 0 }, (_, i) => `ghost-${i + 1}`)
  const stampOf = (id) => rows.find((r) => r.sessionId === id)?.projections.asOfSeq || 0
  const wsItems = [
    { workspaceId: DS_BOT_WS, title: 'DS Bot', hidden: true, sessionIds: bots.map((b) => b.sessionId) },
    ...((normalRows.length || ghostIds.length) ? [{ workspaceId: 'ws-normal', title: '普通工作区', sessionIds: [...normalRows.map((r) => r.sessionId), ...ghostIds] }] : []),
  ]
  const team = { bots, rooms: [], mainBotIds: ['main'] }
  const stageSummary = { ready: true, syncReady: true, workspaces: 1, sessions: rows.length, messages: rows.length, bots: bots.length, botSessions: bots.length, rooms: 0 }
  const pendingBoot = {
    mode: 'lan',
    ws: { items: wsItems, ungroupedSessionIds: [] },
    sess: { items: rows, partial: false, pendingIds: [] },
    team: null,
    botPending: true,
    noSyncIds: [...bots.map((b) => b.sessionId)],
    noSyncWsIds: [DS_BOT_WS],
    stageSummary: { ...stageSummary, bots: null, botSessions: null, rooms: null, syncReady: false },
    tails: {},
  }
  const tailHit = (id, count = 1) => {
    const st = stampOf(id)
    return {
      updatedAt: NOW,
      seq: st,
      lastMessageAt: NOW,
      events: Array.from({ length: count }, (_, k) => userMsg(`${id}-tail-${k}`, Math.max(1, st - count + 1 + k))),
    }
  }
  const fastBoot = {
    ...pendingBoot,
    team,
    botPending: false,
    stageSummary,
    tails: Object.fromEntries(rows.map((r) => [r.sessionId, tailHit(r.sessionId)])),
  }

  const workspacesHost = {
    innerHTML: String(),
    get rowCount() { return (this.innerHTML.match(/class="task-row/g) || []).length },
    get rowIds() { return [...this.innerHTML.matchAll(/data-action="open" data-id="([^"]+)" data-bot="([^"]*)"/g)].map((m) => m[1]) },
    querySelectorAll() { return [] },
  }
  const messagesBox = { clientHeight: 400, scrollHeight: 0, scrollTop: 0 }
  const bootTails = []
  const makeBootSlot = (key) => {
    const tail = { _v: '—', parentNode: null }
    Object.defineProperty(tail, 'textContent', { get() { return this._v }, set(v) { this._v = String(v); bootTails.push({ key, v: String(v) }) } })
    const row = { _active: false, _done: false, querySelector: (sel) => (sel === '.boot-tail' ? tail : null), classList: { toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on }, contains: (name) => (name === 'is-active' ? row._active : row._done) } }
    tail.parentNode = row
    return { key, row, tail }
  }
  const bootRows = ['list', 'latest'].map(makeBootSlot)
  const bootOverlay = { hidden: false, addEventListener() {}, querySelector: () => null, querySelectorAll: (sel) => (sel === '.boot-step' ? bootRows.map((r) => r.row) : []) }
  const bootFail = { hidden: true, innerHTML: String() }
  const bootNote = { textContent: '' }
  const beacons = []
  const historyCalls = []
  const tailsCalls = []
  let historyHasMore = options.historyHasMore ?? true
  let failHistory = options.failHistory ?? false

  const probeDiv = (body) => ({
    style: { cssText: '' },
    parentNode: null,
    children: [],
    set innerHTML(v) {
      const n = (String(v).match(/class="message/g) || []).length
      this.children = Array.from({ length: n }, () => ({ getBoundingClientRect: () => ({ height: 60 }) }))
    },
    appendChild(p) { p.parentNode = body; body.appendChild(p) },
    remove() { if (this.parentNode) this.parentNode.removeChild(this) },
  })
  const documentStub = {
    body: {
      children: [],
      appendChild(el) { this.children.push(el) },
      removeChild(el) { this.children = this.children.filter((x) => x !== el) },
      classList: { add() {}, remove() {}, toggle() {} },
      dataset: {},
    },
    documentElement: {},
    createElement() { return probeDiv(this.body) },
    querySelector() { return null },
    querySelectorAll() { return [] },
    hidden: false,
  }
  const $ = (id) => (id === 'workspaces' ? workspacesHost : id === 'messages' ? messagesBox : id === 'bootOverlay' ? bootOverlay : id === 'bootFail' ? bootFail : id === 'bootNote' ? bootNote : null)
  const FakeDate = class extends Date { static now() { return NOW } }
  const timerQueue = new Map()
  let timerSeq = 0, timerNow = 0
  const setTimeoutStub = (fn, ms) => { const id = ++timerSeq; timerQueue.set(id, { at: timerNow + Number(ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => { timerQueue.delete(id) }
  const tick = (ms = 0) => { const end = timerNow + Number(ms || 0); for (let guard = 0; guard < 10000; guard += 1) { let next = null; for (const [id, t] of timerQueue) if (t.at <= end && (next === null || t.at < timerQueue.get(next).at)) next = id; if (next === null) break; const t = timerQueue.get(next); timerQueue.delete(next); timerNow = Math.max(timerNow, t.at); t.fn() } timerNow = end }

  const state = {
    Promise, Date: FakeDate, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp, Symbol,
    parseInt, parseFloat, isNaN, console,
    setTimeout: setTimeoutStub, clearTimeout: clearTimeoutStub, setInterval: () => 1, clearInterval: () => {},
    window: { innerHeight: 400 }, document: documentStub, innerHeight: 400,
    navigator: { sendBeacon(url, body) { try { beacons.push(JSON.parse(body)) } catch { beacons.push(String(body)) } return true } },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    performance: { now: () => 0 },
    history: { pushState() {}, replaceState() {} },
    L, $, SCLR: '', SW16: '',
    RECENT_WINDOW_MS: 24 * 60 * 60 * 1000,
    BLANK_ROW_VISIBLE_MS: 5 * 60 * 1000,
    WS_FLAGS_MAX: 3,
    MORE_ROWS: 10,
    TAIL_TEXT_LIMIT: num(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT'),
    TITLE_BATCH_MAX: num(/const TITLE_BATCH_MAX=(\d+);/, 'TITLE_BATCH_MAX'),
    TAIL_PACK_MAX: num(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX'),
    TAIL_CACHE_MAX: num(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX'),
    TAIL_RETRY_MAX: num(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX'),
    TAIL_BATCH_MAX: num(/const TAIL_BATCH_MAX=(\d+);/, 'TAIL_BATCH_MAX'),
    TAIL_ROUNDS_MAX: num(/const TAIL_ROUNDS_MAX=(\d+);/, 'TAIL_ROUNDS_MAX'),
    TAIL_REQUEUE_MAX: num(/const TAIL_REQUEUE_MAX=(\d+);/, 'TAIL_REQUEUE_MAX'),
    sessionSummaries: [],
    workspaces: [],
    expandedWsIds: new Set(),
    revealedLists: new Map(),
    noSyncIds: new Set(),
    noSyncWsIds: new Set(),
    ih: false,
    ovPendIds: [],
    archivedSessionIds: [],
    serverUngroupedIds: null,
    hiddenWsListed: false,
    pendingCreatedSessions: [],
    pinnedSessionIds: [],
    subagentRowsByParent: new Map(),
    bootListPartial: false,
    teamState: null,
    bootSettings: null,
    openedAtLedgerReady: true,
    pinBusy: new Set(),
    activeSession: null,
    tailCache: new Map(),
    tailArmedAt: {},
    tailReadyAt: {},
    tailPending: new Set(),
    tailFailed: {},
    tailSettled: {},
    tJobs: new Set(),
    tSeq: 0,
    tHold: false,
    tGate: false,
    qy: true, qp: false, ovBZ: false, ovRelT: 0, ovTG: '', ovT0: NOW, ovLadder: null, bootOv: bootOverlay,
    tNet: false,
    lr: -1,
    bwp: false,
    connectionMode: 'lan',
    lastMessageAt: {},
    jr: new Set(),
    sessionTitleCache: new Map(),
    // 仅替身装饰与 IO；所有判定/统计/裁剪/量高函数从出货资产切真身。
    applyPendingCreatedSessions: (_w, p) => p,
    splitSubagentRows: () => new Map(),
    projectSessionRows: (items) => items,
    renderSubagentBar() {},
    syncPendingQuestion() {},
    applyBootTails: (t) => state._applyBootTails(t),
    saveTailBase() {},
    tailBaseHas: () => false,
    syncRowClock() {},
    refreshUnreadBadges() {},
    noteSessionMessageAt(id, at) { if (at > 0) state.lastMessageAt[id] = at },
    partClock: { set() {} },
    paintInstantSession() {},
    requestTailBootRound() {},
    taskGlyph: () => '',
    formatMessageClock: () => '',
    readOpenedMap: () => ({}),
    isSessionUnread: () => false,
    wsFlagsOf: () => [],
    wsFlagHtml: () => '',
    wsGlyphOf: () => null,
    titleFor: (s) => s?.projections?.values?.title || '未命名',
    timeFor: () => '',
    sessionModelLabel: () => '',
    tvp: () => 400,
    olderPage: (id, anchor) => state.rpc('session.history', { sessionId: id, maxMessages: 30, ...(anchor < 0 ? {} : { beforeSeq: anchor }) }),
    rpc: async (method, payload) => {
      if (method === 'session.tails') {
        tailsCalls.push(payload.sessions.slice())
        // 桥的 have 契约：手机已有这段尾巴时只回 delta（这里模型化为空 delta），
        // 不再把同一行整包重发——否则夹具会用旧包替掉补屏后的包。
        return { tails: Object.fromEntries(payload.sessions.map((id) => {
          const hit = state.tailsFor(id)
          const have = payload.have && payload.have[id]
          if (have) return [id, { updatedAt: hit.updatedAt, seq: hit.seq, lastMessageAt: hit.lastMessageAt, delta: [], base: { s: have.s, n: have.n, f: have.f } }]
          return [id, hit]
        })) }
      }
      if (method === 'session.history') {
        historyCalls.push(payload.sessionId)
        if (failHistory) throw new Error('history failed')
        const base = options.historySeqBase ?? 200
        const count = options.historyPageSize ?? 12
        const oldest = historyCalls.filter((x) => x === payload.sessionId).length
        const seqs = Array.from({ length: count }, (_, k) => Math.max(1, base - (oldest - 1) * count - k))
        return { events: seqs.map((s) => userMsg(`${payload.sessionId}-${s}`, s)), hasMore: historyHasMore, more: historyHasMore }
      }
      return {}
    },
    tailsFor: (id) => tailHit(id),
    paintMessages(box, messages) {
      if (options.throwMeasure === true && box.style && box.style.cssText) throw new Error('layout measure failed')
      box.innerHTML = messages.map(() => '<div class="message">x</div>').join('')
    },
  }
  const names = [
    'esc', 'taskState', 'blankRowVisible', 'sessionOwnership', 'bootRangeCap', 'pinRank',
    'cardTasks', 'titleRowsOnScreen', 'ungroupedCards', 'botStage', 'applyBootData',
    'contentBlocks', 'eventSeq', 'rowStampOf', 'lastMessageAtOf', 'lastMessageTimeOf',
    'sortAtOf', 'turnKeyOf', 'stepKey', 'orderUserBubblesByTime', 'isMessageRow', 'messageKeys', 'extractTail', 'visibleMessages', 'mergeEntries', 'tailPack', 'qk',
    'tailHave', 'measureRows', 'trimTo', 'fillScreen', 'qj', 'renderWorkspaces',
    'absorbTail', 'applyBootTails', 'requestVisibleTails',
  ]
  const body = [
    ...names.map((name) => (name === 'fillScreen' ? 'async ' : '') + extractFunction(js, name)),
    tailHelpers(),
    bootGateSource,
    `return { applyBootData, botStage, titleRowsOnScreen, renderWorkspaces, tStat, visibleRowsReady, requestVisibleTails, measureRows, qj, trimTo, absorbTail, tailCache, tailArmedAt, tailReadyAt, tailFailed, expandedWsIds, noSyncIds, gK, gR, gP, gD, gL, gKick, tSay, bootVisibleIds, tCan, cardTasks, tS, setPainted:(n)=>{lr=n}, getState:()=>state }`,
  ].join('\n')
  const proxy = new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const api = new Function('scope', `with(scope){${body}}`)(proxy)
  api.state = state
  return { api, state, bots, botRows, normalRows, rows, pendingBoot, fastBoot, tailHit, stampOf,
    workspacesHost, messagesBox, beacons, historyCalls, tailsCalls, tick, bootRows, bootTails, bootOverlay, bootFail, bootNote,
    setHistoryHasMore: (v) => { historyHasMore = v },
    setFailHistory: (v) => { failHistory = v },
    setTailsFor: (fn) => { state.tailsFor = fn },
  }
}

test('场景 A：prewarm 缺 team/BOT 时，空 DOM 与 team=0 都不放行；fast boot 补齐并真画出行后才收卡', async () => {
  const h = makeHarness()
  const { api, pendingBoot, fastBoot, workspacesHost, beacons } = h
  // 首份文档载荷：botPending=true / team=null / tails 空，列表尚未画出。
  api.applyBootData(pendingBoot)
  assert.equal(api.visibleRowsReady(), false, 'team 未到（文档 team=0）且未画出行，门绝不放行')
  assert.equal(workspacesHost.rowCount, 0)
  api.renderWorkspaces()
  assert.equal(workspacesHost.rowCount, 0, 'BOT 板块未进 payload，列表仍无一行')
  assert.equal(api.visibleRowsReady(), false, '空 DOM 不是就绪')
  assert.equal(beacons.length, 0, '未发任何 bootRelease')

  // fast boot 到达：带 team 与 BOT 尾巴；页侧补画列表。
  api.applyBootData(fastBoot)
  assert.ok(api.state.expandedWsIds.has('bot:bot'), 'BOT 卡展开（ih 不被 pending 载荷烧掉）')
  api.renderWorkspaces()
  await settle()
  assert.deepEqual(workspacesHost.rowIds, ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'])
  assert.equal(workspacesHost.rowCount, 8)
  let st = api.tStat()
  assert.deepEqual(st.bot, { v: 8, f: 8, e: 0, m: 0 }, 'BOT 8 行新鲜且满屏裁定通过')
  assert.equal(st.v, 8, 'visible 等于屏上可点 BOT 行数')
  assert.equal(api.visibleRowsReady(), true, '画出且补齐后放行')

  api.gK('settle', st)
  const rel = beacons.find((b) => b && b.tag === 'bootRelease')
  assert.ok(rel, 'bootRelease 出现')
  assert.ok(rel.detail.visible > 0 && rel.detail.visible === workspacesHost.rowCount, 'visible > 0 且等于屏上可点行数')
  assert.deepEqual(rel.detail.bot, { visible: 8, fresh: 8, terminal: 0, missing: 0 })
  assert.match(js, /if\(t\|\|b\.botPending==0\)\{applyBootData\(b\);boot=b;.*tSay\(\)\}/, 'fast boot 带 BOT 名册或 botPending 已落定就先吸收并刷新真实阶段读数，不因尾巴未齐把 bwp 钉死')
  assert.match(js, /if\(t&&sm&&ovFull\(sm\)\)\{ovEnter\(\);return\}/, '完整摘要才直接进入收卡门')
  assert.match(js, /typeof renderWorkspaces==='function'&&typeof workspaces!=='undefined'&&workspaces\.length\)renderWorkspaces\(\)/,
    'fast boot 补位后立刻真画列表，不再等 6 秒标题腿')
})

test('场景 A 补条：BOT 行画出但未补齐时仍不放行，补齐后 visible 与 DOM 行数一致', async () => {
  const h = makeHarness()
  const { api, pendingBoot, fastBoot, workspacesHost } = h
  api.applyBootData(pendingBoot)
  api.renderWorkspaces()
  assert.equal(api.visibleRowsReady(), false)
  const noTails = { ...fastBoot, tails: {} }
  api.applyBootData(noTails)
  api.renderWorkspaces()
  assert.equal(workspacesHost.rowCount, 8)
  assert.equal(api.tStat().bot.m, 8, '8 行都缺尾巴')
  assert.equal(api.visibleRowsReady(), false, '已画出行但缺尾巴仍不放行')
  await api.requestVisibleTails(workspacesHost)
  await settle()
  assert.equal(api.visibleRowsReady(), true, '补齐后放行')
  assert.equal(api.tStat().v, workspacesHost.rowCount, 'visible 等于屏上可点行数')
})

test('场景 B：请求尾巴即到即就绪，不再自动凑屏；session.history 零请求、不再空转', async () => {
  const h = makeHarness({ botCount: 8, normalCount: 0, historyHasMore: true, historyPageSize: 12 })
  const { api, fastBoot, workspacesHost, historyCalls } = h
  // 冷开晚到 boot：payload 带行，但 tails 为空（entry tl c=0/8）。
  api.applyBootData({ ...fastBoot, tails: {} })
  api.renderWorkspaces()
  assert.equal(workspacesHost.rowCount, 8)
  assert.equal(api.tailCache.size, 0, '初始 tailCache 为空')
  assert.equal(api.visibleRowsReady(), false)

  await api.requestVisibleTails(workspacesHost)
  await settle()
  assert.equal(api.visibleRowsReady(), true, '最新一批到齐即就绪（不要求满屏）')
  assert.equal(api.tailCache.size, 8)
  for (const id of workspacesHost.rowIds) {
    assert.equal(api.tailCache.get(id).filled, true, `${id}: 最新批已 filled`)
    assert.equal(api.tailArmedAt[id], h.stampOf(id), `${id}: armed 盖上行戳`)
    assert.equal(api.tailReadyAt[id], h.stampOf(id), `${id}: ready 盖上行戳`)
  }
  assert.equal(historyCalls.length, 0, 'requestVisibleTails 不再自动凑屏：零 session.history')
  // 再扫多轮：不再起补取，也不会有 session.history。
  for (let i = 0; i < 5; i++) {
    await api.requestVisibleTails(workspacesHost)
    await settle()
  }
  assert.equal(historyCalls.length, 0, '多轮扫描仍无 session.history')
  assert.equal(api.visibleRowsReady(), true)
})

test('真机布局量高失败（measureRows 抛错）不静默：返回 -1，qj 回落仍收敛且重试有界', async () => {
  const originalWarn = console.warn
  const warnings = []
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const h = makeHarness({ throwMeasure: true, historyHasMore: true })
    const { api, fastBoot, workspacesHost, historyCalls } = h
    api.applyBootData({ ...fastBoot, tails: {} })
    api.renderWorkspaces()
    const msgs = Array.from({ length: 12 }, (_, i) => userMsg('x', i + 1))
    assert.equal(api.measureRows(() => { throw new Error('boom') }, msgs, { clientHeight: 400 }), -1,
      '量高出错返回 -1（不再把 messages.length 当「不满屏」静默吞掉）')
    assert.ok(warnings.some((w) => w.includes('measureRows')), '量高失败有告警，不静默')
    assert.equal(api.qj(msgs), true, 'qj 在量高不可用时仍能按屏高回落到满屏结论')
    await api.requestVisibleTails(workspacesHost)
    await settle()
    assert.equal(api.visibleRowsReady(), true, '量高失败仍收敛，门放行')
    assert.ok(historyCalls.length <= 16, `session.history 有界（${historyCalls.length} 次）`)
  } finally {
    console.warn = originalWarn
  }
})

test('session.tails 吸收后不再起 session.history：空页答案直接就绪；已新鲜行不重拉', async () => {
  const h = makeHarness({ botCount: 1 })
  const { api, fastBoot, historyCalls } = h
  api.applyBootData({ ...fastBoot, tails: {} })
  const st = h.stampOf('b0')
  // 空页答案：absorbTail 直接盖 full；requestVisibleTails 吸收后不应起 session.history。
  h.setTailsFor(() => ({ updatedAt: NOW, seq: st, events: [], lastMessageAt: 0 }))
  api.renderWorkspaces()
  await api.requestVisibleTails(h.workspacesHost)
  await settle()
  assert.equal(historyCalls.length, 0, '空页已到顶，不无条件起 session.history')
  assert.equal(api.tailCache.get('b0').full, st)
  assert.equal(api.visibleRowsReady(), true)

  // 已 full 的行再扫描：沿用已证明的满屏裁定，不重拉 session.history。
  const h2 = makeHarness({ botCount: 1 })
  h2.api.applyBootData(h2.fastBoot)
  const st2 = h2.stampOf('b0')
  h2.api.tailCache.get('b0').full = st2
  const before = h2.historyCalls.length
  h2.setTailsFor(() => ({ updatedAt: NOW, seq: st2, events: h2.api.tailCache.get('b0').pack, lastMessageAt: NOW }))
  h2.api.renderWorkspaces()
  await h2.api.requestVisibleTails(h2.workspacesHost)
  await settle()
  assert.equal(h2.historyCalls.length, before, '已 full 的行再吸收不重证满屏')
})

test('BOT 行没有 asOfSeq 时，session.tails 的 seq 不得盖成行戳', async () => {
  const h = makeHarness({ botCount: 8, normalCount: 0 })
  for (const row of h.botRows) delete row.projections.asOfSeq
  h.api.applyBootData({ ...h.fastBoot, tails: {} })
  h.api.renderWorkspaces()
  // 桥的尾巴 seq 是事件序号；行上没有 asOfSeq 时收卡水位是 updatedAt。
  h.setTailsFor((id) => h.fastBoot.tails[id])
  await h.api.requestVisibleTails(h.workspacesHost)
  await settle()
  assert.equal(h.api.visibleRowsReady(), true, '水位改用行 updatedAt 后应放行')
  for (const row of h.botRows) {
    assert.equal(h.api.tailArmedAt[row.sessionId], row.updatedAt, `${row.sessionId} armed 必须等于行 updatedAt，不得被 seq 盖掉`)
    assert.equal(h.api.tailReadyAt[row.sessionId], row.updatedAt, `${row.sessionId} ready 必须等于行 updatedAt`)
  }
})

// 2026-12-27 真机回归（pocket.log 02:47 本地）：行集不一致把两行同步页永久卡在「正在同步最新消息」。
// 现场：2 行真实新鲜行 + 5 行没有行戳的占位行；bootVisibleIds 只算 2 行（行2 的 N 涨到 11 并完成），
// tStat 却把 5 个占位当缺尾巴（entry tl c=2/7），visibleRowsReady 永不成立，没有 bootRelease、没有尾巴 RPC。
// 本档走真 applyBootData / titleRowsOnScreen / cardTasks / renderWorkspaces / tStat / visibleRowsReady /
// requestVisibleTails / absorbTail / bootVisibleIds / tSay，以及真 boot 门 gL→gP→350ms→gD→gK。
test('真机回归：2 真实行 + 5 无戳占位行，真实行到齐即放行，行2 显示已取回 11 条消息，bootRelease 触发', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 2, placeholderCount: 5 })
  const { api, state, workspacesHost, beacons, tailsCalls } = h
  api.applyBootData({ ...h.fastBoot, tails: {} })
  // 页面第一次画出行后会立刻起一轮尾巴预取；先把这轮的尾巴答案与首帧计数备好。
  state.tailsFor = (id) => h.tailHit(id, id === 'n0' ? 9 : 2)
  api.tS.on = 1
  state.bootOv.hidden = false
  state.lr = 2
  h.messagesBox.clientHeight = 600
  api.renderWorkspaces()
  assert.deepEqual(workspacesHost.rowIds, ['n0', 'n1'], '屏上 .task-row 只有 2 个真实行；5 个占位不渲染')
  const rows = api.titleRowsOnScreen(false)
  assert.equal(rows.length, 7, 'titleRowsOnScreen 仍保留 5 个 noTitle 占位供收窄读带回真实摘要')
  assert.equal(rows.filter((s) => s.noTitle).length, 5)
  assert.deepEqual(api.bootVisibleIds(), ['n0', 'n1'], '自动同步只认有行戳的真实行')
  const before = api.tStat()
  assert.deepEqual({ v: before.v, f: before.f, m: before.m }, { v: 2, f: 0, m: 2 }, '占位行不计入 v/m；只算 2 个真实行缺尾巴')
  assert.deepEqual(before.ws, { v: 2, f: 0, e: 0, m: 2 })
  assert.equal(api.visibleRowsReady(), false, '真实行未到齐仍不放行')

  // 两个真实行各带最新批：先到 9 条，再到 2 条，合计 11。占位行不应收到 session.tails。
  await settle()
  assert.deepEqual(tailsCalls, [['n0', 'n1']], '只向 2 个真实行发尾巴请求；不发 ghost-1..5')
  const st = api.tStat()
  assert.deepEqual(st.ws, { v: 2, f: 2, e: 0, m: 0 }, '真实行到齐：可见 2、鲜 2、缺 0')
  assert.equal(st.v, 2)
  assert.equal(st.f, 2)
  assert.equal(st.m, 0)
  assert.equal(api.visibleRowsReady(), true, '占位行不再挡门')
  assert.equal(h.bootRows[0].row._done, true, '行1完成')
  assert.equal(h.bootRows[1].row._done, true, '行2完成')
  assert.equal(h.bootRows[1].tail.textContent, '已取回 11 条消息', '行2完成态为已取回 11 条消息')
  assert.equal(api.tS.row2Done, true)
  assert.equal(api.tS.latestN, 11)
  assert.equal(api.tS.frozenN, 11)
  const latestHistory = h.bootTails.filter((e) => e.key === 'latest').map((e) => e.v)
  assert.ok(latestHistory.includes('已取回 9 条消息'), '第一份真实批到账先报 9 条（现场闪一次的读数）')
  assert.ok(latestHistory.includes('已取回 11 条消息'), '第二份到齐后冻结 11 条')

  // 真 boot 门：gL 见 gR 成立 → gP 先 tSay → 350ms 停留 → gD 收卡并 gK 发 bootRelease。
  await api.gL()
  assert.equal(state.bootOv.hidden, false, '行2完成后先停留 350ms')
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 0, '停留期间还没发 bootRelease')
  h.tick(349)
  assert.equal(state.bootOv.hidden, false, '349ms 仍停留')
  h.tick(1)
  assert.equal(state.bootOv.hidden, true, '350ms 停留后收卡')
  const rel = beacons.filter((b) => b && b.tag === 'bootRelease')
  assert.equal(rel.length, 1, '收卡触发一次 bootRelease')
  assert.equal(rel[0].detail.trigger, 'settle')
  assert.deepEqual({ visible: rel[0].detail.visible, fresh: rel[0].detail.fresh, terminal: rel[0].detail.terminal, missing: rel[0].detail.missing }, { visible: 2, fresh: 2, terminal: 0, missing: 0 })
  assert.deepEqual(rel[0].detail.ws, { visible: 2, fresh: 2, terminal: 0, missing: 0 }, 'bootRelease 的 ws 账本只含 2 个真实行、缺 0')
  assert.deepEqual(rel[0].detail.bot, { visible: 0, fresh: 0, terminal: 0, missing: 0 })
  assert.equal(api.tS.on, 0, '收卡后停止两行写入')
})

test('占位行按既有契约区分渲染与同步：无戳 BOT 行可点可读但不计门不发尾巴；非 BOT noTitle 占位不渲染', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 2, placeholderCount: 5 })
  const { api, state, workspacesHost, tailsCalls } = h
  // 真实形状：team 里有一个尚无摘要的 BOT；botStage 会为它合成 updatedAt:0 的可点行（标题回退 Bot 名）。
  h.fastBoot.team.bots.push({ id: 'design', name: '设计 BOT', sessionId: 'b-missing', working: false })
  api.applyBootData({ ...h.fastBoot, tails: {} })
  const botCard = state.workspaces.find((w) => w.botSection === 'bot')
  assert.ok(botCard, 'BOT 卡存在')
  state.sessionSummaries.push({ sessionId: 'b-real', updatedAt: NOW - 5000, projections: { asOfSeq: 7, values: { title: '真实 BOT' } }, blank: false })
  botCard.sessionIds.push('b-real')
  state.tailsFor = (id) => (id === 'b-real' ? { updatedAt: NOW, seq: 7, lastMessageAt: NOW, events: [userMsg('b-real-tail', 7)] } : h.tailHit(id, 1))
  api.renderWorkspaces()
  assert.ok(workspacesHost.rowIds.includes('b-missing'), '无摘要 BOT 占位仍画成可点行（既有契约，不是空行/死行）')
  assert.ok(workspacesHost.rowIds.includes('b-real'), '有戳真实 BOT 行正常渲染')
  assert.ok(workspacesHost.innerHTML.includes('设计 BOT'), '无摘要 BOT 行有可读标题（回退 Bot 名），不是没有摘要的空行')
  assert.ok(workspacesHost.rowIds.includes('n0') && workspacesHost.rowIds.includes('n1'), '普通工作区真实行正常渲染')
  assert.equal(workspacesHost.rowIds.filter((id) => id.startsWith('ghost-')).length, 0, '非 BOT 的 noTitle 占位行不渲染')
  const before = api.tStat()
  assert.deepEqual(before.bot, { v: 1, f: 0, e: 0, m: 1 }, 'BOT 账本只算有戳的 b-real；无戳 BOT 占位不计')
  assert.deepEqual(before.ws, { v: 2, f: 0, e: 0, m: 2 })
  assert.deepEqual(api.bootVisibleIds().slice().sort(), ['b-real', 'n0', 'n1'], '自动同步名单不含无戳 BOT 占位与 ghost')

  // 首绘后的那一轮尾巴请求只发 3 个有戳真实行；b-missing / ghost-* 均不得出现。
  await settle()
  assert.equal(tailsCalls.length, 1)
  assert.deepEqual(tailsCalls[0].slice().sort(), ['b-real', 'n0', 'n1'], '尾巴请求只发有戳真实行')
  assert.equal(tailsCalls.flat().some((id) => id === 'b-missing' || id.startsWith('ghost-')), false, '无戳 BOT 占位/ghost 零尾巴请求')
  const after = api.tStat()
  assert.deepEqual(after.bot, { v: 1, f: 1, e: 0, m: 0 }, 'b-real 到齐后 BOT 账本就绪；无戳占位始终不计')
  assert.deepEqual(after.ws, { v: 2, f: 2, e: 0, m: 0 })
  assert.equal(api.visibleRowsReady(), true, '有戳真实行到齐即放行，不被无戳 BOT 占位或 ghost 挡住')
})

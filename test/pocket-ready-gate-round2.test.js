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
const KNL = (k, n) => L.receivedKn.replace('{k}', String(k)).replace('{n}', String(n))
const DS_BOT_WS = 'e82b4128-6d03-41a9-9537-d1b7553ac30a'

function extractFunction(source, name) {
  const at = source.indexOf(`function ${name}(`)
  assert.notEqual(at, -1, `${name} must exist in the shipped asset`)
  let i = source.indexOf('(', at), paren = 0, quote = ''
  for (; i < source.length; i++) {
    const ch = source[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue }
    if (ch === "'") quote = ch; else if (ch === '"') quote = ch
    else if (ch === '(') paren++; else if (ch === ')') { paren--; if (paren === 0) break }
  }
  let d = 0; quote = ''
  for (i++; i < source.length; i++) {
    const ch = source[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue }
    if (ch === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i < 0) break; continue }
    if (ch === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i + 2) + 1; continue }
    if (ch === '/' && '=(,:[!&|?{;+'.includes(source[i - 1])) { i++; let cls = false; for (; i < source.length; i++) { const c2 = source[i]; if (c2 === '\\') i++; else if (c2 === '[') cls = true; else if (c2 === ']') cls = false; else if (c2 === '/' && !cls) break } continue }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '{') d++; else if (ch === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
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
  const paints = []
  const messagesBox = { clientHeight: 400, scrollHeight: 0, scrollTop: 0, innerHTML: String(), __last: null, style: {}, addEventListener() {},
    querySelector(sel) { return sel === '.message' && this.innerHTML.includes('class="message') ? {} : null } }
  const bootTails = []
  const makeBootSlot = (key) => {
    const tail = { _v: '—', parentNode: null }
    Object.defineProperty(tail, 'textContent', { get() { return this._v }, set(v) { this._v = String(v); bootTails.push({ key, v: String(v) }) } })
    const row = { _active: false, _done: false, _opacity: 0.4, querySelector: (sel) => (sel === '.boot-tail' ? tail : null), classList: { toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on; row._opacity = row._active ? 1 : row._done ? 0.6 : 0.4 }, contains: (name) => (name === 'is-active' ? row._active : row._done) } }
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
  let overlayShows = 0, overlayHides = 0
  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = {}; this.closed = false; FakeEventSource.instances.push(this) }
    addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn) }
    emit(type, payload) { for (const fn of this.listeners[type] || []) fn({ data: JSON.stringify(payload) }) }
    close() { this.closed = true }
  }
  FakeEventSource.instances = []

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
  const genericEls = new Map()
  const genericEl = (id) => { if (!genericEls.has(id)) genericEls.set(id, { id, hidden: false, textContent: String(), innerHTML: String(), dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} }, querySelector() { return null }, querySelectorAll() { return [] }, setAttribute() {}, addEventListener() {} }); return genericEls.get(id) }
  const $ = (id) => (id === 'workspaces' ? workspacesHost : id === 'messages' ? messagesBox : id === 'bootOverlay' ? bootOverlay : id === 'bootFail' ? bootFail : id === 'bootNote' ? bootNote : genericEl(id))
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
    requestTailBootRound() {},
    optimisticPrompts: [],
    approvalDone: new Set(),
    olderEvents: [],
    streamConnected: false,
    streamProjections: null,
    streamEvents: [],
    streamRevision: 0,
    streamWatermarks: new Map(),
    sessionStream: null,
    tokenStream: null,
    pendingQuestion: null,
    followStream: true,
    currentPreset: null,
    composerDrafts: [],
    subagentCatalog: null,
    subagentExpanded: false,
    subagentView: null,
    transcriptOwner: null,
    poll: null,
    openPrefetch: null,
    streamSnapshotReady: Promise.resolve(false),
    streamRenderFrame: null,
    streamNeedsFullPaint: false,
    olderHasMore: false,
    olderExhausted: false,
    streamTrimmed: false,
    turnOpenState: new Map(),
    pendingSyncTimer: null,
    projectionsSyncTimer: null,
    streamDownGraceTimer: null,
    lastTranscriptErr: null,
    hJob: null,
    hKey: null,
    openSeq: 0,
    kr: 0,
    od: null,
    STREAM_EVENTS_CAP: num(/const STREAM_EVENTS_CAP=(\d+)/, 'STREAM_EVENTS_CAP'),
    EventSource: FakeEventSource,
    requestAnimationFrame(fn) { fn(); return null },
    cancelAnimationFrame() {},
    streamWatermark: () => -1,
    subagentQuery: () => '',
    armStreamSnapshot() {},
    noteStreamRecovery() {},
    markStreamSnapshot() {},
    armStreamStaleWatch() {},
    applyLiveStatus() {},
    schedulePendingSync() {},
    scheduleProjectionsSync() {},
    showError() {},
    notifyStreamDown() {},
    loadHistory: async () => {},
    fetchProjectionsNow: () => Promise.resolve(),
    refreshSubagentRowsIfNeeded() {},
    startEarlierParts() {},
    armSkeletonWatchdog() {},
    schedulePoll() {},
    ensureTranscriptFilled() {},
    renderOlderButton() {},
    paintEarlierFeed() {},
    syncSettingsControls() {},
    showSessionModel() {},
    modelSelectionOf: () => null,
    updateRunning() {},
    updateTodos() {},
    updateGoal() {},
    updateQueue() {},
    updateSubagents() {},
    resetEarlierParts() {},
    closeSessionSettings() {},
    clearTranscript() { messagesBox.innerHTML = String(); messagesBox.__last = null },
    resetOptimisticMessages() {},
    resumeSend() {},
    aj() {},
    stopSubagentTicker() {},
    agentPresetOf: () => null,
    rt() {},
    closePlus() {},
    resumeOnReturn: async () => {},
    startListPoll() {},
    hideSyncOverlay() { overlayHides += 1 },
    showSyncOverlayFor() { overlayShows += 1 },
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
      if (box === messagesBox) { box.__last = messages.slice(); paints.push(messages.slice()) }
      box.innerHTML = messages.map(() => '<div class="message">x</div>').join('')
    },
  }
  const names = [
    'esc', 'taskState', 'blankRowVisible', 'sessionOwnership', 'bootRangeCap', 'pinRank',
    'cardTasks', 'titleRowsOnScreen', 'ungroupedCards', 'botStage', 'applyBootData',
    'contentBlocks', 'eventSeq', 'rowStampOf', 'lastMessageAtOf', 'lastMessageTimeOf',
    'sortAtOf', 'turnKeyOf', 'stepKey', 'orderUserBubblesByTime', 'isMessageRow', 'messageKeys', 'extractTail', 'visibleMessages', 'mergeEntries', 'tailPack', 'qk',
    'tailHave', 'measureRows', 'trimTo', 'fillScreen', 'qj', 'renderWorkspaces', 'tFresh', 'messagesWithOptimistic', 'windowEvents', 'kT', 'applyHistory', 'paintInstantSession', 'paintInstantHistory', 'odSet', 'openSessionStream', 'closeSessionStream', 'showSessionList', 'openRealtime', 'openSession', 'transcriptHasContent', 'applyStreamEventFrame', 'flushStreamRender', 'queueStreamRender',
    'absorbTail', 'applyBootTails', 'requestVisibleTails',
  ]
  const body = [
    ...names.map((name) => (name === 'fillScreen' || name === 'openSession' ? 'async ' : '') + extractFunction(js, name)),
    tailHelpers(),
    bootGateSource,
    `return { setBlocker:(k,v)=>{if(k==='bwp')bwp=v;else if(k==='tHold')tHold=v;else if(k==='bootListPartial')bootListPartial=v;else if(k==='tListDeferred')tListDeferred=v;else if(k==='ovPendIds'){ovPendIds.length=0;ovPendIds.push(...v)}return v}, applyBootData, botStage, titleRowsOnScreen, renderWorkspaces, tStat, visibleRowsReady, requestVisibleTails, measureRows, qj, trimTo, absorbTail, tailCache, tailArmedAt, tailReadyAt, tailFailed, expandedWsIds, noSyncIds, gK, gR, gP, gD, gL, gKick, tSay, bootVisibleIds, tCan, cardTasks, tS, tFresh, applyHistory, openSession, showSessionList, paints, overlayCalls:()=>({show:overlayShows,hide:overlayHides}), sources:()=>FakeEventSource.instances, resetPaints:()=>{paints.length=0}, setPainted:(n)=>{lr=n}, getState:()=>state }`,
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
    paints, overlayCalls: () => ({ show: overlayShows, hide: overlayHides }), eventSources: FakeEventSource.instances,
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
test('真机回归：2 真实行 + 5 无戳占位行，真实行到齐即放行，行2 显示已同步 11 条消息，bootRelease 触发', async () => {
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
  assert.equal(h.bootRows[0].row._done, false, '行1进行中（等行2 定稿才一起完成）')
  assert.equal(h.bootRows[0].row._active, true, '行1仍 active')
  assert.equal(h.bootRows[0].tail.textContent, KNL(2, 2), '行1 报 K/N，K 已到 2/2')
  assert.equal(h.bootRows[1].row._done, false, '行2刚齐还未稳定，不立即承诺完成')
  assert.equal(h.bootRows[1].row._active, true, '行2仍是同一条 active 行')
  assert.equal(h.bootRows[1].tail.textContent, '已同步 11 条消息', '进行中实时读数已到 11')
  assert.equal(api.tS.row2Done, false)
  assert.equal(api.tS.latestN, 11)
  assert.equal(api.tS.frozenN, null)
  const latestHistory = h.bootTails.filter((e) => e.key === 'latest').map((e) => e.v)
  assert.ok(latestHistory.includes('已同步 9 条消息'), '第一份真实批到账先报 9 条')
  assert.ok(latestHistory.includes('已同步 11 条消息'), '第二份到齐后报 11 条')

  // 真 boot 门：gL 见 gR 成立；行2 先稳定定稿 350ms，再 dwell 350ms → gD 复核收卡并 gK 发 bootRelease。
  await api.gL()
  assert.equal(state.bootOv.hidden, false, '行2未定稿不收卡')
  h.tick(349)
  assert.equal(api.tS.row2Done, false, '349ms 仍未定稿')
  assert.equal(state.bootOv.hidden, false)
  h.tick(1)
  assert.equal(api.tS.row2Done, true, '稳定 350ms 后行2定稿')
  assert.equal(h.bootRows[1].row._done, true, '行2完成态写回 DOM')
  assert.equal(h.bootRows[0].row._done, true, '行1与行2同刻完成')
  assert.equal(h.bootRows[0].tail.textContent, KNL(2, 2), '行1完成写 N/N')
  assert.equal(h.bootRows[1].row._active, false, '定稿后离开 active')
  assert.equal(api.tS.frozenN, 11)
  assert.equal(h.bootRows[1].tail.textContent, '已同步 11 条消息', '完成态读数为 11')
  assert.equal(state.bootOv.hidden, false, '定稿后再停留 350ms dwell')
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 0, '停留期间还没发 bootRelease')
  h.tick(349)
  assert.equal(state.bootOv.hidden, false, 'dwell 349ms 仍停留')
  h.tick(1)
  assert.equal(state.bootOv.hidden, true, 'dwell 满 350ms 复核后收卡')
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
test('缓存回写：进过的最新对话回主页重进，首帧完整；旧包缺最新消息不算 fresh', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 1 })
  const { api, state, tailsCalls } = h
  const STAMP = 12305
  const OLD = NOW - 4 * 3600 * 1000
  const oldPack = Array.from({ length: 22 }, (_, k) => userMsg('旧-' + (k + 1), k + 1, OLD + k * 1000))
  const newest = userMsg('最新一句话', STAMP, NOW - 60000)
  const fullPack = oldPack.concat([newest])
  const row = h.rows[0]
  assert.ok(row && row.sessionId === 'n0', 'normalCount=1 的真实行存在')
  row.projections.asOfSeq = STAMP
  row.updatedAt = NOW - 60000
  api.applyBootData({ ...h.fastBoot, tails: {} })
  // 首绘自动腿：桥按现场形状回旧包（缺最新 user）但 stamp=行戳——poolFresh 误绿的原料。
  // 桥真实形状：updatedAt 取自同一行（=行 updatedAt 新值），但包内最新消息仍是 4 小时前的旧回复。
  state.tailsFor = () => ({ updatedAt: NOW - 60000, seq: STAMP, lastMessageAt: OLD + 21000, events: oldPack })
  api.renderWorkspaces()
  await settle()
  assert.deepEqual(tailsCalls, [['n0']], '主页自动尾巴腿只发这一行')
  const cached = api.tailCache.get('n0')
  assert.ok(cached && cached.filled && cached.pack.length > 0, '旧尾巴包进入 tailCache（量高按屏裁过）')
  assert.ok(!api.tFresh('n0', STAMP), '旧包确认时刻早于行 updatedAt，tFresh 拒绝把它当新鲜')

  // 进会话：history 快照补最新后 applyHistory 的 kT 把整包回写 tailCache。
  state.streamEvents = oldPack.slice()
  state.activeSession = 'n0'
  await api.applyHistory({ events: fullPack, projections: {}, hasMore: false }, null, true)
  const back = api.tailCache.get('n0')
  assert.ok(back.pack.some((e) => e.event.seq === STAMP), 'history 到账后最新消息回写 tailCache')
  assert.ok(api.tFresh('n0', STAMP), '回写后 tFresh 认这份包为新鲜')
  const fresh = api.tFresh('n0', STAMP)
  assert.ok(fresh && fresh.pack.some((e) => e.event.data.message.content[0].text === '最新一句话'), '重进首帧的原料包含最新消息')
})

test('paintInstantSession 新鲜路径不再画旧包：包确认时刻早于行 updatedAt ⇒ poolFresh 假', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 1 })
  const { api, state } = h
  const STAMP = 12305
  // 旧回复只比新行戳早 10 分钟：桥仍给新 updatedAt，靠「包未盖到行戳且最新消息距行戳超过 1 分钟」判旧。
  const OLD = NOW - 10 * 60 * 1000
  const oldPack = [userMsg('旧-1', 1, OLD), userMsg('旧-2', 2, OLD + 1000)]
  const row = h.rows[0]
  assert.ok(row && row.sessionId === 'n0', 'normalCount=1 的真实行存在')
  row.projections.asOfSeq = STAMP
  row.updatedAt = NOW - 60000
  api.applyBootData({ ...h.fastBoot, tails: {} })
  state.tailsFor = () => ({ updatedAt: NOW - 60000, seq: STAMP, lastMessageAt: OLD + 1000, events: oldPack })
  api.renderWorkspaces()
  await settle()
  assert.ok(!api.tFresh('n0', STAMP), '缺最新消息的旧包不得自称 fresh')
})

const msgText = (m) => ((m && m.blocks) || []).map((b) => b.text || '').join('')
const LATEST_TEXT = '07:57 的最新消息'
async function openOldThenLeave(h) {
  const { api, state, beacons } = h
  const STAMP = 12305, OLD = NOW - 4 * 3600 * 1000
  const oldPack = Array.from({ length: 22 }, (_, k) => userMsg('旧-' + (k + 1), k + 1, OLD + k * 1000))
  const newest = userMsg(LATEST_TEXT, STAMP, NOW - 60000)
  const row = h.rows[0]
  row.projections.asOfSeq = STAMP
  row.updatedAt = NOW - 60000
  api.applyBootData({ ...h.fastBoot, tails: {} })
  // 桥真实形状：updatedAt 取自行（新），包内最新消息仍是 4 小时前的旧回复——现场 22 条旧包 + 新戳。
  state.tailsFor = () => ({ updatedAt: NOW - 60000, seq: STAMP, lastMessageAt: OLD + 21000, events: oldPack })
  api.renderWorkspaces()
  await settle()
  assert.ok(!api.tFresh('n0', STAMP), '旧包即使带新 updatedAt/行戳，也因最新消息太旧不得自称 fresh')
  const od0 = beacons.filter((b) => b && b.tag === 'openDecision').length
  await api.openSession('n0', '网关')
  await settle()
  const od = beacons.filter((b) => b && b.tag === 'openDecision').slice(od0)
  assert.equal(od.length, 1, '首开只发一条 openDecision')
  assert.equal(od[0].detail.reason, 'painted_from_cache', '缺最新消息的旧包首开不得标 painted_first')
  assert.equal(od[0].detail.painted, true, '旧缓存仍立即上屏，不弹同步遮罩')
  assert.equal(h.overlayCalls().show, 0, '首开未弹同步遮罩')
  assert.ok(h.messagesBox.__last.some((m) => msgText(m).includes('旧-')), '首开先画旧缓存')
  assert.ok(!h.messagesBox.__last.some((m) => msgText(m).includes(LATEST_TEXT)), '首开首帧尚无最新消息（现场）')
  return { STAMP, OLD, oldPack, newest, od }
}
async function leaveAndReopen(h, STAMP) {
  const { api, state, beacons, messagesBox } = h
  await api.showSessionList()
  assert.equal(state.activeSession, null, '回主页 activeSession 已清')
  assert.equal(state.streamEvents.length, 0, '回主页确实清了 streamEvents（现场前提）')
  assert.equal(state.olderEvents.length, 0, 'olderEvents 也清空')
  assert.ok(api.tailCache.get('n0').pack.some((e) => e.event.seq === STAMP), '回主页后唯一原料 tailCache 已含最新消息')
  const paintStart = h.paints.length, tailStart = h.tailsCalls.length, overlayStart = h.overlayCalls().show
  const od0 = beacons.filter((b) => b && b.tag === 'openDecision').length
  await api.openSession('n0', '网关')
  await settle()
  const od = beacons.filter((b) => b && b.tag === 'openDecision').slice(od0)
  assert.equal(od.length, 1, '重进只发一条 openDecision')
  assert.equal(od[0].detail.reason, 'painted_first', '回写后的缓存才是 painted_first')
  assert.equal(od[0].detail.poolFresh, true, '重进 poolFresh 真')
  const newPaints = h.paints.slice(paintStart)
  assert.ok(newPaints.length >= 1, '重进确有首帧绘制')
  assert.ok(newPaints.every((msgs) => msgs.some((m) => msgText(m).includes(LATEST_TEXT))), '重进后每一次绘制都含最新消息，不出现旧→新替换/缺气泡')
  assert.ok(newPaints[0].some((m) => msgText(m).includes('旧-')), '重进首帧同时有旧消息')
  assert.ok(messagesBox.__last.some((m) => msgText(m).includes(LATEST_TEXT)), '重进后 DOM 含最新消息')
  assert.equal(h.overlayCalls().show, overlayStart, '重进零遮罩：showSyncOverlayFor 零新增')
  assert.equal(h.tailsCalls.length, tailStart, '重进不再发 session.tails（缓存即完整）')
}

test('回主页重进（history 补到）：首开旧包不标 painted_first，最新到账回写缓存，重进首帧完整且零遮罩', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 1 })
  const { STAMP, newest } = await openOldThenLeave(h)
  await new Promise((r) => setTimeout(r, 600))
  await h.api.applyHistory({ events: [newest], projections: {}, hasMore: false }, null, false)
  await settle()
  assert.ok(h.api.tailCache.get('n0').pack.some((e) => e.event.seq === STAMP), '0.5–1s 补到的最新消息进入 tailCache')
  assert.ok(h.api.tFresh('n0', STAMP), '回写后 tFresh 认新鲜')
  assert.ok(h.messagesBox.__last.some((m) => msgText(m).includes(LATEST_TEXT)), 'history 到账后对话已显示最新消息')
  await leaveAndReopen(h, STAMP)
})

test('回主页重进（stream snapshot 补到）：补到进缓存，重进首帧完整、零等待、零遮罩', async () => {
  const h = makeHarness({ botCount: 0, normalCount: 1 })
  const { STAMP, newest } = await openOldThenLeave(h)
  const src = h.eventSources[h.eventSources.length - 1]
  assert.ok(src && !src.closed, '首开已连上实时 stream')
  await new Promise((r) => setTimeout(r, 600))
  src.emit('snapshot', { records: [newest], projections: {}, hasMore: false })
  await settle()
  assert.ok(h.api.tailCache.get('n0').pack.some((e) => e.event.seq === STAMP), 'stream snapshot 补到的最新消息进入 tailCache')
  assert.ok(h.api.tFresh('n0', STAMP), '回写后 tFresh 认新鲜')
  assert.ok(h.messagesBox.__last.some((m) => msgText(m).includes(LATEST_TEXT)), 'stream 到账后对话已显示最新消息')
  await leaveAndReopen(h, STAMP)
})
// ── 单一不变量：同步页列出的两个任务＝放行门等的全部条件；任何隐藏阻塞必须在行上显形 ──
const rowSnap = (h, i) => ({ cls: h.bootRows[i].row._active ? 'is-active' : h.bootRows[i].row._done ? 'is-done' : 'idle', text: h.bootRows[i].tail.textContent, opacity: h.bootRows[i].row._opacity })
async function syncingHarness(blockers = {}) {
  const h = makeHarness({ botCount: 0, normalCount: 2 })
  const { api, state } = h
  api.applyBootData({ ...h.fastBoot, tails: {} })
  for (const [k, v] of Object.entries(blockers)) api.setBlocker(k, v)
  state.tailsFor = (id) => h.tailHit(id, id === 'n0' ? 6 : 3)
  api.tS.on = 1
  state.bootOv.hidden = false
  api.renderWorkspaces()
  await settle()
  return h
}

test('同步页不变量：BOT 资料 bwp 未落定 → 行1 不划完成，不以双完成卡在门外；解除后稳定定稿再 dwell 收卡', async () => {
  const h = await syncingHarness({ bwp: true })
  const { api, state, beacons } = h
  assert.deepEqual(api.tStat().ws, { v: 2, f: 2, e: 0, m: 0 }, '尾巴其实都到齐了')
  assert.equal(api.visibleRowsReady(), false, 'bwp 未落定时真实门不放行')
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: '—', opacity: 1 }, '行1 未完成、亮着，不划杠')
  assert.deepEqual(rowSnap(h, 1), { cls: 'idle', text: '—', opacity: 0.4 }, '行2 尚未点亮')
  assert.equal(api.tS.row2Done, false, '不得宣称行2完成')
  h.tick(10000)
  assert.equal(state.bootOv.hidden, false, '双完成外观不存在，也没有假放行')
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 0, '门外不触发 bootRelease')
  api.setBlocker('bwp', false)
  api.renderWorkspaces()
  await settle()
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: KNL(2, 2), opacity: 1 }, '资料落定后行1 仍在进行中、报 K/N')
  assert.deepEqual(rowSnap(h, 1), { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }, '名单落地即点亮行2，两行同刻 active')
  assert.equal(state.bootOv.hidden, false, '刚全成先稳定，不立即收卡')
  h.tick(349)
  assert.equal(api.tS.row2Done, false, '349ms 未定稿')
  h.tick(1)
  assert.deepEqual(rowSnap(h, 1), { cls: 'is-done', text: '已同步 9 条消息', opacity: 0.6 }, '稳定 350ms 后行2 定稿')
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-done', text: KNL(2, 2), opacity: 0.6 }, '行1与行2一起定稿写 N/N')
  assert.equal(api.tS.frozenN, 9)
  assert.equal(state.bootOv.hidden, false, '定稿后仍有 350ms dwell')
  h.tick(349)
  assert.equal(state.bootOv.hidden, false, 'dwell 未满不收')
  h.tick(1)
  assert.equal(state.bootOv.hidden, true, '复核当前门后收卡')
  const rel = beacons.filter((b) => b && b.tag === 'bootRelease')
  assert.equal(rel.length, 1)
  assert.equal(rel[0].detail.trigger, 'settle')
  assert.deepEqual({ visible: rel[0].detail.visible, fresh: rel[0].detail.fresh, terminal: rel[0].detail.terminal, missing: rel[0].detail.missing }, { visible: 2, fresh: 2, terminal: 0, missing: 0 })
})

test('同步页不变量：待创建会话未现身、名单仅部分到达 → 行1 未完成不冒充；补齐两件后才放行', async () => {
  const h = await syncingHarness({ ovPendIds: ['p-new'], bootListPartial: true })
  const { api, state, beacons } = h
  assert.equal(api.tStat().m, 0, '尾巴已齐，门只等名单')
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: '—', opacity: 1 }, '待创建会话未现身→行1 仍亮着')
  assert.equal(rowSnap(h, 1).cls, 'idle', '行2 不预跳')
  api.setBlocker('ovPendIds', [])
  api.tSay()
  await settle()
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: '—', opacity: 1 }, '仅解除待创建会话、名单仍部分→行1 仍未完成')
  h.tick(5000)
  assert.equal(state.bootOv.hidden, false)
  assert.equal(api.tS.row2Done, false)
  api.setBlocker('bootListPartial', false)
  api.tSay()
  await settle()
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: KNL(2, 2), opacity: 1 }, '名单补齐后行1 进入进行中、报 K/N')
  assert.equal(rowSnap(h, 1).cls, 'is-active', '行2 同刻进行中')
  h.tick(350)
  assert.equal(api.tS.row2Done, true)
  h.tick(350)
  assert.equal(state.bootOv.hidden, true)
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 1)
})

test('同步页不变量：失败 hold 显示为行2 未完成；两行已定稿并排好收卡后条件回退→撤回完成并取消收卡，再稳定才收', async () => {
  const h = await syncingHarness()
  const { api, state, beacons } = h
  assert.equal(api.tStat().m, 0, '尾巴其实齐了')
  // 失败 hold 是运行中条件：到齐后一旦 hold 亮起，不得继续显示完成态/悄悄收卡。
  api.setBlocker('tHold', true)
  api.tSay()
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: KNL(2, 2), opacity: 1 }, '行1 进行中、报 K/N')
  assert.deepEqual(rowSnap(h, 1), { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }, '失败 hold 不藏在完成杠后：行2 仍亮着写实时 X')
  assert.equal(api.visibleRowsReady(), false)
  h.tick(10000)
  assert.equal(state.bootOv.hidden, false, 'hold 未解除绝不假放行')
  assert.equal(api.tS.row2Done, false)
  api.setBlocker('tHold', false)
  api.tSay()
  h.tick(350)
  assert.deepEqual(rowSnap(h, 1), { cls: 'is-done', text: '已同步 9 条消息', opacity: 0.6 }, '解除 hold 并稳定 350ms 后行2 定稿')
  assert.equal(api.tS.row2Done, true)
  assert.equal(state.bootOv.hidden, false, '已排好 350ms dwell')
  // 刚排收卡但还没到点，隐藏条件回退：到点的收卡器必须复核并撤手。
  api.setBlocker('tHold', true)
  h.tick(350)
  assert.equal(state.bootOv.hidden, false, '条件回退后到点不收卡')
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 0, 'bootRelease 零次')
  assert.equal(api.tS.row2Done, false, '完成承诺撤回')
  assert.deepEqual(rowSnap(h, 1), { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }, '行2 回到未完成亮态，不冒充双完成')
  assert.deepEqual(rowSnap(h, 0), { cls: 'is-active', text: KNL(2, 2), opacity: 1 }, '行1 同刻回到进行中，N/N 不回退')
  api.setBlocker('tHold', false)
  api.tSay()
  h.tick(350)
  assert.equal(api.tS.row2Done, true, '再次稳定才重新定稿')
  assert.equal(state.bootOv.hidden, false)
  h.tick(349)
  assert.equal(state.bootOv.hidden, false)
  h.tick(1)
  assert.equal(state.bootOv.hidden, true, '恢复稳定后才收卡')
  assert.equal(beacons.filter((b) => b && b.tag === 'bootRelease').length, 1, '只放行一次')
})

// Pocket 点入不等满屏 + 冷开铺内容两条老问题（2026-12-25）。
// 走真 applyBootData / titleRowsOnScreen / tStat / absorbTail / fillScreen /
// measureRows / qj / visibleMessages / openSession / ensureLandingRows；只替身 IO、DOM 几何与时钟。
// fillTail 已退役（2026-12-27）：不再测「进入前凑满屏」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const NOW = new Date(2026, 11, 25, 19, 30, 0).getTime()
const DS_BOT_WS = 'e82b4128-6d03-41a9-9537-d1b7553ac30a'

function extractFunction(source, name) {
  const at = source.indexOf(`function ${name}(`)
  assert.notEqual(at, -1, `${name} must exist in the shipped asset`)
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error(`unbalanced braces after ${name}`)
}
const num = (re, why) => { const m = js.match(re); assert.ok(m, why); return Number(m[1]) }
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
const userMsg = (text, seq, time = NOW - 2000) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
})
const toolMsg = (seq, time = NOW - 1500) => ({ event: { type: 'tool/result', seq, time, data: { name: 'read', ok: true } } })
const asstMsg = (text, seq, time = NOW - 1000) => ({
  event: { type: 'assistant/message', seq, time, data: { message: { content: [{ type: 'text', text }] } } },
})

function makeHarness(options = {}) {
  const row = {
    sessionId: 's1',
    updatedAt: NOW,
    projections: { asOfSeq: 5, values: { title: '运行中的会话' } },
    running: options.running === true,
    blank: false,
  }
  const rows = [row]
  const stampOf = (id) => rows.find((r) => r.sessionId === id)?.projections.asOfSeq || 0
  const boot = {
    mode: 'lan',
    ws: { items: [{ workspaceId: 'ws-1', title: '工作区', sessionIds: ['s1'] }], ungroupedSessionIds: [] },
    sess: { items: rows, partial: false, pendingIds: [] },
    team: null,
    noSyncIds: [],
    noSyncWsIds: [],
    tails: options.bootTails || {},
  }
  const workspacesHost = {
    innerHTML: String(),
    get rowCount() { return (this.innerHTML.match(/class=\"task-row/g) || []).length },
    querySelector(sel) { if (sel === '.task-row') return this.rowCount ? {} : null; return null },
    querySelectorAll() { return [] },
  }
  const messagesBox = {
    clientHeight: 400, scrollHeight: 0, scrollTop: 0, _painted: false, innerHTML: String(),
    querySelector(sel) { return sel === '.message' && this._painted ? {} : null },
    querySelectorAll() { return [] },
  }
  const beacons = []
  const historyCalls = []
  const calls = { openRealtime: [], hideOverlay: 0, showOverlay: 0 }
  let historyPages = options.historyPages || []
  let historyIndex = 0
  const probeDiv = (body) => ({
    style: { cssText: '' }, parentNode: null, children: [],
    set innerHTML(v) {
      const n = (String(v).match(/class='message'/g) || String(v).match(/class=\"message/g) || []).length
      this.children = Array.from({ length: n }, () => ({ getBoundingClientRect: () => ({ height: 60 }) }))
    },
    appendChild(p) { p.parentNode = body; body.appendChild(p) },
    remove() { if (this.parentNode) this.parentNode.removeChild(this) },
  })
  const documentStub = {
    body: { children: [], appendChild(el) { this.children.push(el) }, removeChild(el) { this.children = this.children.filter((x) => x !== el) }, classList: { add() {}, remove() {}, toggle() {} }, dataset: {} },
    documentElement: {},
    createElement() { return probeDiv(this.body) },
    querySelector: () => null,
    hidden: false,
  }
  const genericEl = () => ({ innerHTML: String(), textContent: '', hidden: false, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, querySelector: () => null, querySelectorAll: () => [] })
  const $ = (id) => (id === 'workspaces' ? workspacesHost : id === 'messages' ? messagesBox : genericEl())
  const FakeDate = class extends Date { static now() { return NOW } }
  const state = {
    Promise, Date: FakeDate, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp,
    parseInt, parseFloat, isNaN, console, innerHeight: 400,
    setTimeout: (fn) => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    window: { innerHeight: 400 }, document: documentStub,
    navigator: { sendBeacon(url, body) { try { beacons.push(JSON.parse(body)) } catch { beacons.push(String(body)) } return true } },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    performance: { now: () => 0 },
    history: { pushState() {}, replaceState() {} },
    L, $, SCLR: '', SW16: '',
    RECENT_WINDOW_MS: 24 * 60 * 60 * 1000, BLANK_ROW_VISIBLE_MS: 5 * 60 * 1000, WS_FLAGS_MAX: 3, MORE_ROWS: 10,
    TAIL_TEXT_LIMIT: num(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT'),
    TITLE_BATCH_MAX: num(/const TITLE_BATCH_MAX=(\d+);/, 'TITLE_BATCH_MAX'),
    TAIL_PACK_MAX: num(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX'),
    TAIL_CACHE_MAX: num(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX'),
    TAIL_RETRY_MAX: num(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX'),
    TAIL_BATCH_MAX: num(/const TAIL_BATCH_MAX=(\d+);/, 'TAIL_BATCH_MAX'),
    TAIL_ROUNDS_MAX: num(/const TAIL_ROUNDS_MAX=(\d+);/, 'TAIL_ROUNDS_MAX'),
    TAIL_REQUEUE_MAX: num(/const TAIL_REQUEUE_MAX=(\d+);/, 'TAIL_REQUEUE_MAX'),
    sessionSummaries: [], workspaces: [], expandedWsIds: new Set(), revealedLists: new Map(),
    noSyncIds: new Set(), noSyncWsIds: new Set(), ih: false, ovPendIds: [], archivedSessionIds: [],
    serverUngroupedIds: null, hiddenWsListed: false, pendingCreatedSessions: [], pinnedSessionIds: [],
    subagentRowsByParent: new Map(), bootListPartial: false, teamState: null, bootSettings: null,
    openedAtLedgerReady: true, pinBusy: new Set(), activeSession: null,
    tailCache: new Map(), tailArmedAt: {}, tailReadyAt: {}, tailPending: new Set(), tailFailed: {}, tailSettled: {},
    tJobs: new Set(), tSeq: 0, tHold: false, tGate: false, tNet: false, lr: -1, bwp: false,
    connectionMode: 'lan', lastMessageAt: {}, jr: new Set(), sessionTitleCache: new Map(), landingHealDone: false,
    applyPendingCreatedSessions: (_w, p) => p, splitSubagentRows: () => new Map(), projectSessionRows: (items) => items,
    renderSubagentBar() {}, syncPendingQuestion() {}, saveTailBase() {}, tailBaseHas: () => false,
    syncRowClock() {}, refreshUnreadBadges() {}, noteSessionMessageAt(id, at) { if (at > 0) state.lastMessageAt[id] = at },
    partClock: { set() {} }, requestTailBootRound() {}, taskGlyph: () => '', formatMessageClock: () => '',
    readOpenedMap: () => ({}), isSessionUnread: () => false, wsFlagsOf: () => [], wsFlagHtml: () => '',
    wsGlyphOf: () => null, titleFor: (s) => s?.projections?.values?.title || '未命名', timeFor: () => '',
    sessionModelLabel: () => '',
    tp: () => 400,
    olderPage: (id, anchor) => state.rpc('session.history', { sessionId: id, maxMessages: 30, ...(anchor < 0 ? {} : { beforeSeq: anchor }) }),
    rpc: async (method, payload) => {
      if (method === 'session.tails') {
        return { tails: Object.fromEntries(payload.sessions.map((id) => [id, { updatedAt: NOW, seq: stampOf(id), lastMessageAt: NOW, events: [asstMsg('tail', stampOf(id))] }])) }
      }
      if (method === 'session.history') {
        historyCalls.push(payload.sessionId)
        const pages = historyPages
        const idx = historyIndex
        historyIndex += 1
        const events = idx < pages.length ? pages[idx] : []
        return { events, hasMore: idx < pages.length - 1, more: idx < pages.length - 1 }
      }
      return {}
    },
    paintMessages(box, messages) { box.innerHTML = messages.map(() => '<div class="message">x</div>').join(''); state.hideOverlayIfContent() },
    paintInstantHistory() {}, updateRunning() {}, updateTodos() {}, updateGoal() {}, updateQueue() {}, updateSubagents() {},
    syncSettingsControls() {}, showSessionModel() {}, modelSelectionOf: () => null,
    messagesWithOptimistic: (d) => d.slice(),
    transcriptHasContent() { return !!messagesBox._painted },
    contentUp() { return !!messagesBox._painted },
    hideOverlayIfContent() { if (messagesBox._painted) { state.hideSyncOverlay(); state.odSet('painted_after_fetch') } },
    windowEvents() { const c = state.tailCache.get(state.activeSession); return c ? c.pack : [] },
    paintInstantSession() { const c = state.tailCache.get(state.activeSession); if (!c || !c.pack || !c.pack.length) return false; messagesBox._painted = true; return true },
    openRealtime(id) { calls.openRealtime.push(id) },
    fetchProjectionsNow: () => Promise.resolve(), refreshSubagentRowsIfNeeded() {}, startEarlierParts() {},
    armSkeletonWatchdog() {}, schedulePoll() {}, resetEarlierParts() {}, closeSessionStream() {}, clearTranscript() {},
    closeSessionSettings() {}, stopSubagentTicker() {}, resumeSend() {}, aj() {}, odSet(outcome) { const d = state.od; if (!d || d.outcome) return; d.outcome = outcome; beacons.push({ tag: 'openDecision', detail: d }) },
    hideSyncOverlay() { calls.hideOverlay += 1 }, showSyncOverlayFor(id) { calls.showOverlay += 1 },
    syncPromptUi() {}, resetOptimisticMessages() {}, agentPresetOf: () => null,
    sessionOwnership: () => ({ kind: 'ok' }),
    streamSnapshotReady: Promise.resolve(true), openPrefetch: null, streamConnected: false, streamRevision: 0, streamProjections: {},
    SESSION_CACHE_FRESH_MS: 1500, sessionBlank: false, followStream: true, currentPreset: null, lastHistoryKey: '',
    composerDrafts: [], subagentCatalog: null, subagentExpanded: false, partShown: { add() {} }, kr: 0, openSeq: 0, od: null,
    subagentView: null, lastTranscriptErr: null, pendingQuestion: null, subagentNote: null,
  }
  const names = [
    'esc', 'taskState', 'blankRowVisible', 'sessionOwnership', 'bootRangeCap', 'pinRank', 'cardTasks',
    'titleRowsOnScreen', 'ungroupedCards', 'botStage', 'applyBootData', 'contentBlocks', 'eventSeq', 'rowStampOf',
    'lastMessageAtOf', 'lastMessageTimeOf', 'sortAtOf', 'turnKeyOf', 'stepKey', 'orderUserBubblesByTime',
    'extractTail', 'visibleMessages', 'mergeEntries', 'tailPack', 'qk', 'tailHave', 'measureRows', 'trimTo',
    'fillScreen', 'qj', 'renderWorkspaces', 'absorbTail', 'applyBootTails', 'requestVisibleTails',
    'transcriptFilled', 'tailTopProven', 'screenFull', 'ensureTranscriptFilled', 'olderButtonHtml', 'openSession',
  ]
  const helpers = js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY='))
  const source = names.map((name) => {
    const fn = extractFunction(js, name)
    return (name === 'openSession' || name === 'ensureTranscriptFilled' || name === 'fillScreen' ? 'async ' : '') + fn
  }).join('\n')
  const fullBody = [source, helpers, 'return { applyBootData, renderWorkspaces, tStat, visibleRowsReady, requestVisibleTails, measureRows, qj, screenFull, absorbTail, openSession, titleRowsOnScreen, transcriptFilled, tailTopProven, visibleMessages, tailCache, tailArmedAt, tailReadyAt, state }'].join('\n')
  const proxy = new Proxy(state, { has: () => true, get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true } })
  const api = new Function('scope', `with(scope){${fullBody}}`)(proxy)
  return { api, state, row, boot, messagesBox, workspacesHost, beacons, historyCalls, calls, stampOf,
    setHistoryPages(pages) { historyPages = pages; historyIndex = 0 },
    getHistoryIndex: () => historyIndex,
  }
}

test('点入不等满屏：fresh 包只画得出 1 条也直接画最新批并收 #syncOverlay，不再凑屏', async () => {
  const h = makeHarness()
  h.api.applyBootData(h.boot)
  h.state.sessionSummaries = h.boot.sess.items
  // 一份「水印新鲜但包只够一条」的池：旧实现要补齐到一屏才 painted。
  h.api.tailCache.set('s1', { filled: true, full: 5, pack: [userMsg('一圈工具调用', 5)] })
  h.api.tailArmedAt.s1 = 5
  h.api.tailReadyAt.s1 = 5
  h.setHistoryPages([
    [toolMsg(4), toolMsg(3)],
    [userMsg('更早的问题', 2), asstMsg('答 1', 1), asstMsg('答 2', 0), asstMsg('答 3', -1), asstMsg('答 4', -2), asstMsg('答 5', -3), asstMsg('答 6', -4), asstMsg('答 7', -5), asstMsg('答 8', -6)],
  ])
  await h.api.openSession('s1', '会话', false, false)
  const od = h.state.od
  assert.equal(od.poolHit, true)
  assert.equal(od.poolFresh, true, '水印落在行戳上')
  assert.equal(h.messagesBox._painted, true, '最新批已达上屏（不要求满屏）')
  assert.ok(h.calls.hideOverlay >= 1, 'paintInstantSession 画出消息即 hideSyncOverlay')
  assert.equal(h.historyCalls.length, 0, '不再为凑满屏拉更早 session.history')
})

test('覆盖式重吸收：丢弃已证明 seqs 的替换包撤掉 full；覆盖式再吸收沿用 full', async () => {
  const h = makeHarness({ bootTails: { s1: { updatedAt: NOW, seq: 5, lastMessageAt: NOW, events: [userMsg('尾巴', 4)] } } })
  h.api.applyBootData(h.boot)
  const c = h.api.tailCache.get('s1')
  c.full = 5 // 前置：这一行已实证满屏（full 盖在行戳 5 上）
  // 覆盖式：把同一行已证明的那段包重发（不丢已证明的旧 seq）→ full 沿用。
  h.api.absorbTail('s1', { updatedAt: NOW, seq: 5, events: h.api.tailCache.get('s1').pack })
  assert.equal(h.api.tailCache.get('s1').full, 5, '覆盖式再吸收沿用已证明的满屏裁定')
  // 替换式：只剩一条更早的记录（丢掉已证明 seqs）→ full 撤销，必须重新证。
  h.api.absorbTail('s1', { updatedAt: NOW, seq: 5, events: [asstMsg('只剩一条', 1)] })
  assert.equal(h.api.tailCache.get('s1').full, undefined, '替换式收包不再继承旧满屏水印')
})

test('冷开自愈：载荷有行却一行没画出来 → ensureLandingRows 重放并画出来；已画行不重放', () => {
  const heal = extractFunction(js, 'ensureLandingRows')
  const overlayWs = { innerHTML: String(), _rows: 0, querySelector(sel) { return sel === '.task-row' && this._rows > 0 ? {} : null }, querySelectorAll() { return this._rows > 0 ? [{}] : [] } }
  const applied = []
  const runs = { applyBootData: 0, renderWorkspaces: 0 }
  const doc = { querySelector: () => null }
  const boot = { ws: { items: [{ workspaceId: 'ws', sessionIds: ['s1'] }] }, sess: { items: [{ sessionId: 's1' }] } }
  const scope = {
    lr: -1, listFull: false, landingHealDone: false, window: { __POCKET_BOOT__: boot }, sessionStorage: { getItem: () => null },
    $: (id) => (id === 'workspaces' ? overlayWs : null), document: doc,
    applyBootData(b) { applied.push(b); runs.applyBootData += 1 }, renderWorkspaces() { overlayWs._rows = 1; runs.renderWorkspaces += 1 },
    navigator: { sendBeacon(url, body) { applied.push(JSON.parse(body)) } },
  }
  const fn = new Function('scope', `with(scope){${heal};return { ensureLandingRows, seen: () => ({ lr, landingHealDone }) }}`)(scope)
  const first = fn.ensureLandingRows()
  assert.equal(first, true, '载荷有行且屏上 0 行时重放画出')
  assert.equal(runs.applyBootData, 1)
  assert.equal(runs.renderWorkspaces, 1)
  assert.equal(overlayWs._rows, 1)
  assert.equal(fn.seen().landingHealDone, true, '一次自愈只重放一遍，不刷屏')
  // 已画出行的情形：直接放行，不重放。
  const scope2 = { ...scope, lr: 1, landingHealDone: false }
  const fn2 = new Function('scope', `with(scope){${heal};return { ensureLandingRows }}`)(scope2)
  assert.equal(fn2.ensureLandingRows(), false)
  assert.equal(runs.applyBootData, 1, '已画出行不重放 applyBootData')
})

test('冷开过渡页：补齐期间卡上持续写铺行数进度，未画出行时自愈重画', () => {
  assert.match(js, /if\(lr<0\)ensureLandingRows\(\);/,
    '门循环在未画出行时自愈')
  assert.ok(!js.includes('String(blk.f)'), '补齐期间不再把 f/v 拼进 bootNote')
  assert.ok(!js.includes('String(blk.v)'), 'bootNote 不再写 f/v 分口径')
  assert.match(js, /tag:'bootRows',detail:'rows='\+rows\+' heal=1'/, '自愈留读数')
})

test('完整列表已落地后 ensureLandingRows 不再重放旧 inline boot，避免旧 partial 快照把列表压回去', () => {
  const heal = extractFunction(js, 'ensureLandingRows')
  const applied = []
  const overlayWs = { innerHTML: String(), _rows: 0, querySelector() { return null }, querySelectorAll() { return [] } }
  const boot = { ws: { items: [{ workspaceId: 'ws', sessionIds: ['s1'] }] }, sess: { items: [{ sessionId: 's1' }], partial: true } }
  const scope = {
    lr: -1, listFull: true, landingHealDone: false,
    window: { __POCKET_BOOT__: boot }, sessionStorage: { getItem: () => null },
    $: () => overlayWs, document: { querySelector: () => null },
    applyBootData(b) { applied.push(b) }, renderWorkspaces() {},
    navigator: { sendBeacon() {} },
  }
  const fn = new Function('scope', `with(scope){${heal};return { ensureLandingRows, seen: () => ({ lr, landingHealDone }) }}`)(scope)
  assert.equal(fn.ensureLandingRows(), false, '已有完整权威表，旧 boot 自愈入口不动作')
  assert.equal(applied.length, 0, '不得重放旧快照')
  assert.equal(fn.seen().landingHealDone, false, '不消耗一次性自愈标记')
})

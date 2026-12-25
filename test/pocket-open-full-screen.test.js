// Pocket 点入满屏 + 冷开铺内容两条老问题（2026-12-25）。
// 走真 applyBootData / titleRowsOnScreen / tStat / absorbTail / fillScreen / fillTail /
// measureRows / qj / visibleMessages / openSession / ensureLandingRows；只替身 IO、DOM 几何与时钟。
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
  let realFillTail = null
  const calls = { fillTail: [], openRealtime: [], hideOverlay: 0, showOverlay: 0 }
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
    jn: new Map(), tJobs: new Set(), tSeq: 0, tHold: false, tGate: false, tNet: false, lr: -1, bwp: false, ft: {},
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
    fillTail(id, force) { calls.fillTail.push({ id, force }); return realFillTail(id, force) },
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
    'fillScreen', 'qj', 'renderWorkspaces', 'absorbTail', 'applyBootTails', 'requestVisibleTails', 'fillTail',
    'transcriptFilled', 'tailTopProven', 'screenFull', 'ensureTranscriptFilled', 'olderButtonHtml', 'openSession',
  ]
  const helpers = js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY='))
  const source = names.map((name) => {
    const fn = extractFunction(js, name)
    return (name === 'openSession' || name === 'ensureTranscriptFilled' || name === 'fillScreen' ? 'async ' : '') + fn
  }).join('\n')
  const fullBody = [source, helpers, 'return { applyBootData, renderWorkspaces, tStat, visibleRowsReady, requestVisibleTails, fillTail, measureRows, qj, screenFull, absorbTail, openSession, titleRowsOnScreen, transcriptFilled, tailTopProven, visibleMessages, tailCache, tailArmedAt, tailReadyAt, state }'].join('\n')
  const proxy = new Proxy(state, { has: () => true, get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true } })
  const api = new Function('scope', `with(scope){${fullBody}}`)(proxy)
  realFillTail = api.fillTail
  return { api, state, row, boot, messagesBox, workspacesHost, beacons, historyCalls, calls, stampOf,
    setHistoryPages(pages) { historyPages = pages; historyIndex = 0 },
    getHistoryIndex: () => historyIndex,
  }
}

test('冷开补屏：一页没新增可见行不算「到顶」，继续拉到满屏才盖 full（问题二源头）', async () => {
  const h = makeHarness({ bootTails: { s1: { updatedAt: NOW, seq: 5, lastMessageAt: NOW, events: [userMsg('一圈工具调用', 5)] } } })
  // 第一页只有工具记录（visibleMessages 不增），第二页才有正文——旧判据在第一页就判 done 盖 full。
  // 第一页只有工具记录（visibleMessages 不增），第二页才把一屏正文补出来。
  h.setHistoryPages([
    [toolMsg(4), toolMsg(3)],
    [userMsg('更早的问题', 2), asstMsg('答 1', 1), asstMsg('答 2', 0), asstMsg('答 3', -1), asstMsg('答 4', -2), asstMsg('答 5', -3), asstMsg('答 6', -4), asstMsg('答 7', -5), asstMsg('答 8', -6)],
  ])
  h.api.applyBootData(h.boot)
  h.api.renderWorkspaces()
  await h.api.fillTail('s1')
  const c = h.api.tailCache.get('s1')
  assert.equal(c.full, 5, '满屏裁定盖上行戳')
  assert.equal(c.pack.length > 1, true, '包里带上了后续页的记录')
  const visible = h.api.visibleMessages(c.pack)
  assert.equal(visible.some((m) => JSON.stringify(m).includes('答 8')), true, '第二页正文进了包（旧判据在第一页无新增时就停下）')
  assert.equal(h.historyCalls.length, 2, '两页才凑满：第一页无新增不判到顶')
  assert.ok(visible.length > 1, '补齐后的包不止一条可见消息（旧判据只留第一页）')
})

test('点入满屏判据：fresh 但包只画得出 1 条 → 不直进，补齐到一屏后才 painted', async () => {
  const h = makeHarness()
  h.api.applyBootData(h.boot)
  h.state.sessionSummaries = h.boot.sess.items
  // 伪造一份「水印新鲜但包只够一条」的旧池（旧实现会拿它直接 painted_first）。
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
  assert.equal(od.poolFull, true, '水印落在行戳上')
  assert.equal(od.painted, false, '只画 1 条不许算 painted')
  assert.equal(od.reason, 'blank_pack')
  assert.ok(h.historyCalls.length >= 1, '不满屏就走补齐（真 fillTail 拉了更早记录）')
  assert.equal(od.outcome, 'painted_after_fetch', '补齐上屏后记为 painted_after_fetch')
  assert.equal(h.messagesBox._painted, true, '补齐后确实上屏')
  assert.ok(h.beacons.some((b) => b.tag === 'openDecision' && b.detail.outcome === 'painted_after_fetch'))
})

test('覆盖式重吸收：丢弃已证明 seqs 的替换包撤掉 full；覆盖式再吸收沿用 full 不重拉', async () => {
  const h = makeHarness({ bootTails: { s1: { updatedAt: NOW, seq: 5, lastMessageAt: NOW, events: [userMsg('尾巴', 4)] } } })
  h.api.applyBootData(h.boot)
  h.setHistoryPages([[userMsg('更早的问题', 2), asstMsg('更早的回答', 1)]])
  await h.api.fillTail('s1')
  const c = h.api.tailCache.get('s1')
  assert.equal(c.full, 5)
  const historyBefore = h.historyCalls.length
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
    lr: -1, landingHealDone: false, window: { __POCKET_BOOT__: boot }, sessionStorage: { getItem: () => null },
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

test('session-847a7937 形状：host 反复返回同一页且内容不足一屏时，fillTail 有限次停手并放行', async () => {
  const h = makeHarness({ bootTails: { s1: { updatedAt: NOW, seq: 5, lastMessageAt: NOW, events: [toolMsg(5), toolMsg(4)] } } })
  // 该会话的记录几乎全是 job/系统投喂，可见行始终不足一屏（qj 恒假）；host 的 session/page
  // 又总把手里已有的那一页原样返回且 hasMore 恒真——旧循环两条出口（满屏/到顶）都不成立，
  // 每轮固定 8 次 session.history（实测 9 分钟 96 次）。
  h.setHistoryPages(Array.from({ length: 8 }, () => [toolMsg(5), toolMsg(4)]))
  h.api.applyBootData(h.boot)
  h.api.renderWorkspaces()
  await h.api.fillTail('s1')
  assert.equal(h.historyCalls.length <= 1, true, `同一戳只发 1 次 history，实际 ${h.historyCalls.length}`)
  const c = h.api.tailCache.get('s1')
  assert.ok(c && (c.top === 5 || h.state.tailSettled.s1 === 5), '停手时记到顶或 tailSettled')
  assert.equal(h.api.visibleRowsReady(), true, '终态就绪后收卡门不再停在这一步')
  const asked = h.historyCalls.length
  await h.api.fillTail('s1')
  assert.equal(h.historyCalls.length, asked, '同一 stamp 不会再来一轮')
})
// 2026-12-25 收卡门按板块验收：BOT 卡与普通工作区各自量自己的可见行。
// 这里走真实 titleRowsOnScreen / applyBootData / noSyncIds / expandedWsIds /
// tStat / requestVisibleTails / fillTail / openSession；只替身 IO、DOM 布局与时钟。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the shipped asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function extractConstArrow(source, name) {
  const start = source.indexOf(`const ${name}=`)
  assert.notEqual(start, -1, `${name} must exist in the shipped asset`)
  const brace = source.indexOf('{', start)
  let depth = 0
  for (let i = brace; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1) + ';'
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

const numberAt = (re, why) => {
  const m = js.match(re)
  assert.ok(m, why)
  return Number(m[1])
}

const NOW = new Date(2026, 11, 25, 3, 0, 0).getTime()
const DS_BOT_WS = 'e82b4128-6d03-41a9-9537-d1b7553ac30a'
const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
})
const turnStart = (time, seq) => ({ event: { type: 'turn/start', seq, time, data: { turn: 't1' } } })

function makeHarness() {
  const bots = Array.from({ length: 8 }, (_, i) => ({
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
    projections: { asOfSeq: i === 1 ? 7 : 5, values: { title: `BOT ${i}` } },
    blank: false,
  }))
  const normalRows = [
    { sessionId: 'n1', updatedAt: NOW - 20_000, projections: { asOfSeq: 5, values: { title: '普通一' } }, blank: false },
    { sessionId: 'n2', updatedAt: NOW - 21_000, projections: { asOfSeq: 2, values: { title: '普通二' } }, blank: false },
    { sessionId: 'n3', updatedAt: NOW - 22_000, projections: { asOfSeq: 5, values: { title: '不同步' } }, blank: false },
  ]
  const rows = [...botRows, ...normalRows]
  const stampOf = (id) => {
    const row = rows.find((r) => r.sessionId === id)
    return row ? row.projections.asOfSeq : 0
  }
  const eventsFor = (id) => {
    if (id === 'n2') return [1, 2].map((k) => userMsg(`${id}-${k}`, NOW - 1000 + k, k))
    if (id === 'b1') return [...[1, 2, 3, 4, 5, 6].map((k) => userMsg(`${id}-${k}`, NOW - 1000 + k, k)), turnStart(NOW, 7)]
    return [1, 2, 3, 4, 5].map((k) => userMsg(`${id}-${k}`, NOW - 1000 + k, k))
  }
  const hitFor = (id, events) => ({ updatedAt: NOW, seq: stampOf(id), events, lastMessageAt: NOW })
  const preload = {
    b0: hitFor('b0', eventsFor('b0').slice(-1)),
    b1: hitFor('b1', eventsFor('b1').slice(-2)),
    n1: hitFor('n1', eventsFor('n1')),
    n2: hitFor('n2', eventsFor('n2')),
  }
  const historyPages = {
    b0: [[3, 4], [1, 2]],
    b1: [[3, 4, 5], [1, 2]],
    b2: [[3, 4], [1, 2]],
    b3: [[3, 4], [1, 2]],
    b4: [[3, 4], [1, 2]],
    b5: [[3, 4], [1, 2]],
    b6: [[3, 4], [1, 2]],
    b7: [[3, 4], [1, 2]],
  }
  const historyIndex = {}
  const askedTails = []
  const beacons = []
  const calls = { showOverlay: 0, hideOverlay: 0, loadHistory: [], openRealtime: [], olderFetches: 0 }
  const line = { textContent: '', dataset: {}, classList: { toggle() {} } }
  const messagesBox = {
    innerHTML: String(), textContent: '', hidden: false, clientHeight: 400, scrollHeight: 0, scrollTop: 0, _painted: false,
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector(sel) {
      if (sel === '.message') return this._painted ? {} : null
      if (sel === '.turn-status') return line
      return null
    },
    querySelectorAll() { return [] },
    insertAdjacentHTML() {},
  }
  const genericEl = () => ({ innerHTML: String(), textContent: '', hidden: false, classList: { add() {}, remove() {}, toggle() {} }, querySelector() { return null }, querySelectorAll() { return [] } })
  const $ = (id) => (id === 'messages' ? messagesBox : genericEl())
  const FakeDate = class extends Date { static now() { return NOW } }
  const state = {
    Promise, Date: FakeDate, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp,
    parseInt, parseFloat, isNaN, console,
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    window: { innerHeight: 400 }, document: { body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} } },
    navigator: { sendBeacon(url, body) { beacons.push(JSON.parse(body)); return true } },
    history: { pushState() {}, replaceState() {} },
    L, $, line, messagesBox,
    TAIL_TEXT_LIMIT: numberAt(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT'),
    TAIL_PACK_MAX: numberAt(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX'),
    TAIL_CACHE_MAX: numberAt(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX'),
    TAIL_RETRY_MAX: numberAt(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX'),
    TAIL_BATCH_MAX: numberAt(/const TAIL_BATCH_MAX=(\d+);/, 'TAIL_BATCH_MAX'),
    TAIL_ROUNDS_MAX: numberAt(/const TAIL_ROUNDS_MAX=(\d+);/, 'TAIL_ROUNDS_MAX'),
    TAIL_REQUEUE_MAX: numberAt(/const TAIL_REQUEUE_MAX=(\d+);/, 'TAIL_REQUEUE_MAX'),
    AWAITING_TURN_MAX_MS: numberAt(/AWAITING_TURN_MAX_MS=(\d+)/, 'AWAITING_TURN_MAX_MS'),
    TURN_RUNNING_IDLE_MAX_MS: numberAt(/TURN_RUNNING_IDLE_MAX_MS=(\d+)/, 'TURN_RUNNING_IDLE_MAX_MS'),
    RECENT_WINDOW_MS: 24 * 60 * 60 * 1000,
    BLANK_ROW_VISIBLE_MS: 5 * 60 * 1000,
    sessionSummaries: rows,
    workspaces: [],
    expandedWsIds: new Set(),
    revealedLists: new Map(),
    noSyncIds: new Set(),
    noSyncWsIds: new Set(),
    ih: false,
    ovPendIds: [],
    archivedSessionIds: [],
    serverUngroupedIds: [],
    hiddenWsListed: false,
    pendingCreatedSessions: [],
    pinnedSessionIds: [],
    subagentRowsByParent: new Map(),
    bootListPartial: false,
    teamState: null,
    bootSettings: null,
    busyEnter: 'queue',
    performanceUsage: 'detailed',
    connectionMode: 'lan',
    tNet: false,
    tGate: false,
    tHold: false,
    tSeq: 0,
    tJobs: new Set(),
    jn: new Map(),
    tailCache: new Map(),
    tailArmedAt: {},
    tailReadyAt: {},
    tailPending: new Set(),
    tailFailed: {},
    tailSettled: {},
    tailCover: new Set(),
    tailRound: Promise.resolve(),
    lastMessageAt: {},
    jr: new Set(),
    sessionTitleCache: new Map(),
    activeSession: null,
    openSeq: 0,
    kr: 0,
    od: null,
    streamConnected: false,
    streamSnapshotReady: Promise.resolve(true),
    openPrefetch: null,
    streamProjections: {},
    streamRevision: 0,
    SESSION_CACHE_FRESH_MS: 1500,
    agentRunning: false,
    turnRunningOpen: false,
    turnRunningSeq: -1,
    turnRunningSeenSeq: -1,
    turnRunningTimer: null,
    turnRunningConfirming: false,
    awaitingTurnSeq: null,
    awaitingTurnTimer: null,
    pendingQuestion: null,
    stopPending: false,
    hostClockAt: 0,
    hostClockLocalAt: 0,
    turnElapsedHostStart: 0,
    turnElapsedShown: 0,
    turnElapsedTurn: null,
    turnRetry: null,
    turnRetryMax: new Map(),
    turnElapsedByTurn: new Map(),
    turnStatusTimer: null,
    subagentView: null,
    lastTranscriptErr: null,
    sessionBlank: false,
    followStream: true,
    currentPreset: null,
    lastHistoryKey: '',
    composerDrafts: [],
    subagentCatalog: null,
    subagentExpanded: false,
    partShown: { add() {} },
    partClock: { set() {} },
    fillBusy: false,
    olderHasMore: false,
    olderEvents: [],
    olderBusy: false,
    olderRunBusy: false,
    earlierCursor: null,
    earlierDone: true,
    olderExhausted: false,
    streamTrimmed: false,
    ovT0: NOW - 500,
    setListFingerprint() {},
    setConnectionMode(mode) { state.connectionMode = mode },
    applyPendingCreatedSessions() { return [] },
    splitSubagentRows() { return new Map() },
    projectSessionRows(items) { return items },
    renderSubagentBar() {},
    syncPendingQuestion() {},
    noteSessionMessageAt(id, at) { if (at > 0) state.lastMessageAt[id] = at },
    saveTailBase() {},
    tailBaseHas() { return false },
    trimTo(pack) { return pack },
    syncRowClock() {},
    refreshUnreadBadges() {},
    sessionOwnership() { return { kind: 'ok' } },
    agentPresetOf() { return null },
    blankRowVisible() { return true },
    botRowClock() { return null },
    esc(value) { return String(value == null ? '' : value) },
    measureRows(render, messages) { return Math.min(messages.length, 4) },
    paintMessages() {},
    messagesWithOptimistic(messages) { return messages },
    windowEvents() { const c = state.tailCache.get(state.activeSession); return c ? c.pack : [] },
    transcriptHasContent() { return true },
    fetchOlderPage: async () => { calls.olderFetches++; return false },
    fetchEarlierPage: async () => { calls.olderFetches++; return false },
    olderPage: async (id) => {
      const pages = historyPages[id] || []
      const idx = historyIndex[id] || 0
      historyIndex[id] = idx + 1
      const seqs = pages[idx] || []
      return { events: seqs.map((k) => userMsg(`${id}-${k}`, NOW - 1000 + k, k)), hasMore: idx < pages.length - 1 }
    },
    rpc: async (method, payload) => {
      if (method === 'session.tails') {
        askedTails.push(payload.sessions.slice())
        const tails = {}
        for (const id of payload.sessions) {
          const events = eventsFor(id)
          tails[id] = { updatedAt: NOW, seq: stampOf(id), events: [events[events.length - 1]], lastMessageAt: NOW }
        }
        return { tails }
      }
      return {}
    },
    loadHistory: async (...args) => { calls.loadHistory.push(args) },
    openRealtime: (id) => { calls.openRealtime.push(id) },
    fetchProjectionsNow: async () => {},
    refreshSubagentRowsIfNeeded() {},
    startEarlierParts() {},
    armSkeletonWatchdog() {},
    schedulePoll() {},
    paintInstantHistory() {},
    resetEarlierParts() {},
    closeSessionStream() {},
    clearTranscript() {},
    closeSessionSettings() {},
    stopSubagentTicker() {},
    resumeSend() {},
    syncPendingQuestion() {},
    aj() {},
    odSet() {},
    hideSyncOverlay() { calls.hideOverlay++ },
    showSyncOverlayFor() { calls.showOverlay++ },
    syncPromptUi() {},
    resetOptimisticMessages() {
      state.agentRunning = false
      state.turnRunningOpen = false
      state.turnRunningSeq = -1
      state.turnRunningSeenSeq = -1
      state.awaitingTurnSeq = null
      state.stopPending = false
      state.turnElapsedHostStart = 0
      state.turnElapsedShown = 0
      state.turnElapsedTurn = null
      state.turnRetry = null
    },
  }
  const proxy = new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const names = [
    'eventSeq', 'eventTimeOf', 'noteHostClock', 'hostNowAt', 'hostSpanSince', 'runningElapsedMs', 'formatElapsed', 'pad2',
    'statusLabel', 'noteTurnBoundary', 'updateRunning', 'clearAwaitingTurn', 'armAwaitingTurn', 'expireAwaitingTurn',
    'clearTurnRunningWatch', 'expireTurnRunning', 'confirmTurnRunning', 'finishTurnConfirm', 'watchTurnRunning',
    'contentBlocks', 'turnKeyOf', 'stepKey', 'orderUserBubblesByTime', 'rowStampOf', 'lastMessageAtOf', 'sortAtOf', 'pinRank', 'cardTasks', 'ungroupedCards', 'titleRowsOnScreen',
    'bootRangeCap', 'botStage', 'applyBootData', 'extractTail', 'tailPack', 'mergeEntries', 'tailHave', 'absorbTail', 'applyBootTails',
    'requestVisibleTails', 'fillTail', 'jt', 'visibleRowsReady', 'olderButtonHtml', 'ensureTranscriptFilled', 'openSession',
  ]
  const body = [
    ...names.map((name) => (name === 'openSession' || name === 'ensureTranscriptFilled' ? 'async ' : '') + extractFunction(js, name)),
    'async ' + extractFunction(js, 'fillScreen'),
    extractFunction(js, 'qj'),
    extractFunction(js, 'qk'),
    extractFunction(js, 'visibleMessages'),
    js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY=')),
    extractConstArrow(js, 'gK'),
    `function paintInstantSession(){
      const c=tailCache.get(activeSession),pack=c&&c.pack||[];
      updateRunning(pack);
      if(pack.length){messagesBox._painted=true;return true}
      return false
    }`,
    `function syncTurnStatus(){
      const box=$('messages'),ln=box?box.querySelector('.turn-status'):null;
      if(ln)ln.textContent=agentRunning?statusLabel():'';
    }`,
    `return { applyBootData, jt, requestVisibleTails, tIdle, tStat, visibleRowsReady, openSession, olderButtonHtml, gK, qj, visibleMessages, tailCache, tailArmedAt, tailReadyAt, expandedWsIds, noSyncIds, noSyncWsIds, titleRowsOnScreen, getState:()=>state }`,
  ].join('\n')
  const api = new Function('scope', `with(scope){${body}}`)(proxy)
  const boot = {
    mode: 'lan',
    ws: {
      items: [
        { workspaceId: 'ws-normal', title: '普通工作区', sessionIds: ['n1', 'n2', 'n3'] },
        { workspaceId: DS_BOT_WS, title: 'DS Bot', hidden: true, sessionIds: bots.map((b) => b.sessionId) },
      ],
      ungroupedSessionIds: [],
    },
    sess: { items: rows, partial: false, pendingIds: [] },
    team: { bots, rooms: [], mainBotIds: ['main'] },
    noSyncIds: [...bots.map((b) => b.sessionId), 'n3'],
    noSyncWsIds: [DS_BOT_WS],
    tails: preload,
  }
  return { api, state, boot, askedTails, beacons, calls, line, messagesBox, stampOf }
}

test('BOT 板块独立量屏：noSync 不豁免 BOT 行，未满屏/缺行不放行，补齐后收卡并按板块上报', async () => {
  const h = makeHarness()
  const { api, state, boot, askedTails, beacons, calls, line, messagesBox } = h
  api.applyBootData(boot)

  // 真实 applyBootData 写出的展开集合与 noSync 集合：BOT 卡展开，DS Bot 普通工作区不展开。
  assert.ok(state.expandedWsIds.has('bot:bot'), 'BOT 卡必须展开')
  assert.ok(state.expandedWsIds.has('ws-normal'), '普通工作区展开')
  assert.ok(!state.expandedWsIds.has(DS_BOT_WS), 'noSync 的 DS Bot 工作区不展开')
  assert.ok(state.noSyncIds.has('b0') && state.noSyncIds.has('n3'), 'noSync 集合由真实 applyBootData 写入')
  assert.deepEqual(api.titleRowsOnScreen(true).map((r) => r.sessionId), ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'], '真实 titleRowsOnScreen(true) 只返回 BOT 行')
  assert.deepEqual(api.titleRowsOnScreen(false).map((r) => r.sessionId), ['n1', 'n2', 'n3'], '真实 titleRowsOnScreen(false) 只返回普通工作区行')

  // 预载包只有 4 条且都未满屏：fresh 但未满屏不算 ready。
  let st = api.tStat()
  assert.deepEqual(st.bot, { v: 8, f: 0, e: 0, m: 8 }, 'BOT 8 行全部可见，预载未满屏不算 fresh')
  assert.deepEqual(st.ws, { v: 2, f: 0, e: 0, m: 2 }, '普通工作区 noSync 行 n3 不计入')
  assert.equal(api.visibleRowsReady(), false, 'BOT 未就绪时整门不放行')

  // 启动时 jt 只补已预载的 4 条：n1 满屏、n2 到最早、b0/b1 补满；b2..b7 仍缺。
  await api.jt()
  st = api.tStat()
  assert.deepEqual(st.bot, { v: 8, f: 2, e: 0, m: 6 }, 'BOT 只预载 2 行，仍有 6 行缺')
  assert.deepEqual(st.ws, { v: 2, f: 2, e: 0, m: 0 }, '普通工作区两行已就绪，不被 BOT 拖累')
  assert.equal(api.visibleRowsReady(), false, '任一板块未就绪都不放行')
  assert.equal(api.tailCache.get('n1').full, 5, '满屏包盖 full')
  assert.equal(api.tailCache.get('n2').full, 2, '到最早一页也盖 full')
  assert.equal(api.tailCache.get('b0').full, 5)
  assert.equal(api.tailCache.get('b1').full, 7)

  // 收卡门循环：只补 BOT 缺的 6 行，不碰 noSync 的 n3，也不重复拉已就绪行。
  let rounds = 0
  while (!api.visibleRowsReady() && rounds < 8) {
    const before = state.tSeq
    await api.requestVisibleTails({ querySelectorAll: () => [] })
    await api.tIdle()
    rounds++
    if (state.tSeq === before) break
  }
  assert.equal(api.visibleRowsReady(), true, '补齐后收卡')
  assert.equal(rounds, 1, '一轮补齐 6 行')
  assert.deepEqual(askedTails.flat().sort(), ['b2', 'b3', 'b4', 'b5', 'b6', 'b7'], '只拉 BOT 缺行，不拉 noSync n3')
  st = api.tStat()
  assert.deepEqual(st.bot, { v: 8, f: 8, e: 0, m: 0 })
  assert.deepEqual(st.ws, { v: 2, f: 2, e: 0, m: 0 })
  assert.equal(st.v, 10)
  assert.equal(st.f, 10)
  assert.equal(st.m, 0)

  // 真实 gK 的 bootRelease 诊断分板块报四格。
  api.gK('ladder', st)
  const release = beacons.find((b) => b.tag === 'bootRelease')
  assert.ok(release, 'bootRelease beacon emitted')
  assert.deepEqual(release.detail.bot, { visible: 8, fresh: 8, terminal: 0, missing: 0 })
  assert.deepEqual(release.detail.ws, { visible: 2, fresh: 2, terminal: 0, missing: 0 })
  assert.equal(release.detail.visible, 10)
  assert.equal(release.detail.missing, 0)

  // 收卡后 8 行任一点开：poolFresh 直进首帧，包已满屏，无 syncOverlay、无更早消息转圈。
  for (let i = 0; i < 8; i++) {
    const id = `b${i}`
    const hidesBefore = calls.hideOverlay
    await api.openSession(id, `BOT ${i}`, false, false)
    await Promise.resolve()
    await Promise.resolve()
    const od = state.od
    assert.equal(od.poolFresh, true, `${id}: poolFresh true`)
    assert.equal(od.painted, true, `${id}: first frame painted`)
    assert.equal(od.reason, 'fresh_painted', `${id}: fresh first paint`)
    assert.ok(od.packEvents >= 5, `${id}: pack carries a full screen`)
    assert.equal(api.qj(api.visibleMessages(api.tailCache.get(id).pack), messagesBox), true, `${id}: qj true`)
    assert.equal(calls.showOverlay, 0, `${id}: no syncOverlay`)
    assert.ok(calls.hideOverlay > hidesBefore, `${id}: overlay hidden on paint`)
    assert.equal(calls.loadHistory.length, 0, `${id}: no history wait on first frame`)
    assert.equal(api.olderButtonHtml(), '', `${id}: no loading-older spinner`)
    if (i === 0 || i === 1) {
      assert.ok(line.textContent.includes('深度求索中，用时'), `${id}: running status shows elapsed phrase on first frame (${line.textContent})`)
      assert.ok(line.textContent.includes('1秒'), `${id}: known start floors to 1s (${line.textContent})`)
    } else {
      assert.equal(line.textContent, '', `${id}: idle row has no running status`)
    }
  }
  assert.equal(calls.olderFetches, 0, '满屏首帧不再触发补拉更早消息')
})

test('只有 BOT 行可见、普通工作区可见行为 0 时：BOT 未就绪仍不放行', async () => {
  const h = makeHarness()
  const { api, state, boot } = h
  // 普通工作区只留 noSync 行；BOT 8 行全部 noSync 且只预载 0 行。
  boot.ws.items = [
    { workspaceId: 'ws-normal', title: '普通工作区', sessionIds: ['n3'] },
    { workspaceId: DS_BOT_WS, title: 'DS Bot', hidden: true, sessionIds: boot.team.bots.map((b) => b.sessionId) },
  ]
  boot.sess.items = boot.sess.items.filter((r) => r.sessionId !== 'n1' && r.sessionId !== 'n2')
  boot.tails = {}
  api.applyBootData(boot)
  const st = api.tStat()
  assert.equal(st.ws.v, 0, '普通工作区可见行为 0')
  assert.equal(st.ws.m, 0, '普通工作区没有可点行，不欠账')
  assert.equal(st.bot.v, 8, 'BOT 板块仍量到 8 行')
  assert.equal(st.bot.m, 8, 'BOT 8 行全缺')
  assert.equal(api.visibleRowsReady(), false, '不能因普通工作区 visible=0 就放行')
  assert.equal(api.titleRowsOnScreen(true).length, 8)
  assert.equal(api.titleRowsOnScreen(false).filter((r) => !state.noSyncIds.has(r.sessionId)).length, 0)
})

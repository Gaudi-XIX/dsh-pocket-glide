// 2026-12-25 真机回归 2（da536614）源头修复验收：未画出行不放行 / 凑屏收敛。
// 走真 applyBootData / botStage / titleRowsOnScreen / renderWorkspaces / tStat /
// visibleRowsReady / absorbTail / requestVisibleTails / fillTail / fillScreen /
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
  const stampOf = (id) => rows.find((r) => r.sessionId === id)?.projections.asOfSeq || 0
  const wsItems = [
    { workspaceId: DS_BOT_WS, title: 'DS Bot', hidden: true, sessionIds: bots.map((b) => b.sessionId) },
    ...(normalRows.length ? [{ workspaceId: 'ws-normal', title: '普通工作区', sessionIds: normalRows.map((r) => r.sessionId) }] : []),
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
    hidden: false,
  }
  const $ = (id) => (id === 'workspaces' ? workspacesHost : id === 'messages' ? messagesBox : null)
  const FakeDate = class extends Date { static now() { return NOW } }

  const state = {
    Promise, Date: FakeDate, Math, JSON, Number, String, Array, Object, Set, Map, Boolean, Error, RegExp,
    parseInt, parseFloat, isNaN, console,
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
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
    jn: new Map(),
    tJobs: new Set(),
    tSeq: 0,
    tHold: false,
    tGate: false,
    tNet: false,
    lr: -1,
    bwp: false,
    ft: {},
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
    'sortAtOf', 'turnKeyOf', 'stepKey', 'orderUserBubblesByTime', 'extractTail', 'visibleMessages', 'mergeEntries', 'tailPack', 'qk',
    'tailHave', 'measureRows', 'trimTo', 'fillScreen', 'qj', 'renderWorkspaces',
    'absorbTail', 'applyBootTails', 'requestVisibleTails', 'fillTail',
  ]
  const body = [
    ...names.map((name) => (name === 'fillScreen' ? 'async ' : '') + extractFunction(js, name)),
    tailHelpers(),
    extractConstArrow(js, 'gK'),
    `return { applyBootData, botStage, titleRowsOnScreen, renderWorkspaces, tStat, visibleRowsReady, requestVisibleTails, fillTail, measureRows, qj, trimTo, absorbTail, tailCache, tailArmedAt, tailReadyAt, tailFailed, expandedWsIds, noSyncIds, gK, setPainted:(n)=>{lr=n}, getState:()=>state }`,
  ].join('\n')
  const proxy = new Proxy(state, {
    has: () => true,
    get: (target, key) => (key in target ? target[key] : () => {}),
    set: (target, key, value) => { target[key] = value; return true },
  })
  const api = new Function('scope', `with(scope){${body}}`)(proxy)
  api.state = state
  return { api, state, bots, botRows, normalRows, rows, pendingBoot, fastBoot, tailHit, stampOf,
    workspacesHost, messagesBox, beacons, historyCalls, tailsCalls,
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
  assert.match(js, /if\(t\|\|b\.botPending==0\)\{applyBootData\(b\);boot=b;.*tSay\(tStat\(\)\)\}/, 'fast boot 带 BOT 名册或 botPending 已落定就先吸收并刷新真实阶段读数，不因尾巴未齐把 bwp 钉死')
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

test('场景 B：真布局量高下 fillTail 收敛，session.history 有界；不再 42 秒空转', async () => {
  const h = makeHarness({ botCount: 8, normalCount: 0, historyHasMore: true, historyPageSize: 12 })
  const { api, fastBoot, workspacesHost, historyCalls } = h
  // 冷开晚到 boot：payload 带行，但 tails 为空（entry tl c=0/8）。
  api.applyBootData({ ...fastBoot, tails: {} })
  api.renderWorkspaces()
  assert.equal(workspacesHost.rowCount, 8)
  assert.equal(api.tailCache.size, 0, '初始 tailCache 为空')
  assert.equal(api.visibleRowsReady(), false)

  // 多项拼屏：一行尾巴触发真 measureRows/qj；旧判据靠 qj 真测高收束。
  await api.requestVisibleTails(workspacesHost)
  await settle()
  assert.equal(api.visibleRowsReady(), true, '真测高下凑屏收敛')
  assert.equal(api.tailCache.size, 8)
  for (const id of workspacesHost.rowIds) {
    assert.equal(api.tailCache.get(id).full, h.stampOf(id), `${id}: full 盖上行戳`)
  }
  const firstRound = historyCalls.length
  assert.ok(firstRound > 0 && firstRound <= 16, `session.history 有界（${firstRound} 次，8 行 × ≤2 页）`)
  const perRow = new Map()
  for (const id of historyCalls) perRow.set(id, (perRow.get(id) || 0) + 1)
  for (const [id, n] of perRow) assert.ok(n <= 2, `${id} 只拉 ${n} 页就满屏`)

  // 再扫多轮：已 full 的行不重拉 session.history，也不再起 fillTail。
  for (let i = 0; i < 5; i++) {
    await api.requestVisibleTails(workspacesHost)
    await settle()
  }
  assert.equal(historyCalls.length, firstRound, '放行后 session.history 不再增长')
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

test('fillTail 重试有界：qj 恒假时同一行同一戳最多 TAIL_RETRY_MAX 轮，不出现无休止 session.history', async () => {
  const h = makeHarness({ botCount: 1, historyHasMore: true, historyPageSize: 12 })
  const { api, fastBoot, workspacesHost, historyCalls } = h
  api.applyBootData({ ...fastBoot, tails: {} })
  api.renderWorkspaces()
  // 模拟旧「measureRows=messages.length ⇒ qj 恒假」的极端情形。
  stateMeasureNeverFull(api)
  for (let i = 0; i < 10; i++) await api.fillTail('b0')
  const cap = num(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX')
  assert.ok(historyCalls.length <= 8 * cap, `session.history 封顶 8×${cap}（实测 ${historyCalls.length}）`)
  const after = historyCalls.length
  await api.fillTail('b0')
  assert.equal(historyCalls.length, after, '到上限后同一行同一戳不再起补取')
})

test('session.tails 吸收后不无条件起 fillTail：已带 full 或空页答案不触发 session.history', async () => {
  const h = makeHarness({ botCount: 1 })
  const { api, fastBoot, historyCalls } = h
  api.applyBootData({ ...fastBoot, tails: {} })
  const st = h.stampOf('b0')
  // 空页答案：absorbTail 直接盖 full；session.tails 吸收后不应再起 fillTail。
  h.setTailsFor(() => ({ updatedAt: NOW, seq: st, events: [], lastMessageAt: 0 }))
  api.renderWorkspaces()
  await api.requestVisibleTails(h.workspacesHost)
  await settle()
  assert.equal(historyCalls.length, 0, '空页已到顶，不无条件起 fillTail')
  assert.equal(api.tailCache.get('b0').full, st)
  assert.equal(api.visibleRowsReady(), true)

  // 带 full 的再吸收：沿用已证明的满屏裁定，仍不触发 session.history。
  const h2 = makeHarness({ botCount: 1 })
  h2.api.applyBootData(h2.fastBoot)
  const st2 = h2.stampOf('b0')
  await h2.api.fillTail('b0')
  assert.equal(h2.api.tailCache.get('b0').full, st2, 'fillTail 先实证满屏')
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
    assert.equal(h.api.tailCache.get(row.sessionId).full, row.updatedAt, `${row.sessionId} full 必须等于行戳`)
  }
})

function stateMeasureNeverFull(api) {
  // 只让沙箱里的 measureRows 返回 messages.length（模拟量高失败被吞成「恰好不满屏」）；
  // 判定函数 fillTail / qj / fillScreen 仍是出货真身。
  api.state.measureRows = (_render, messages) => messages.length
}

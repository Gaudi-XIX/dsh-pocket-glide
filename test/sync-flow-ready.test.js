// 收卡门验收（2026-12-24 ui-sync-flow-ready；2026-12-30 K/N 口径）：真出货卡段 + 真尾巴模块函数 + 假桥/假时钟/假 DOM。
// 冷启动卡只有两行 .boot-step：行1「同步对话列表→已同步 K/N 个对话」、行2「同步最新消息→已同步 X 条消息」。
// 放行只认 visibleRowsReady（gR）：每个 bootVisible 行都有最新批（tFresh 不要求 full 或 tailSettled）即完成，
// gR 成立后约 350ms dwell 收卡；不再有四行 n/m、fillTotal、阶梯满格。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage, bootPocketRows, bootStepsMarkup } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(SHIPPED.match(/^const L=(\{.*\});/m)[1])
const KNL = (k, n) => L.receivedKn.replace('{k}', String(k)).replace('{n}', String(n))

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in shipped asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1) }
  }
  throw new Error(`unbalanced ${name}`)
}
function tailHelpers(js) {
  const a = js.indexOf('let tGate='), b = js.indexOf('const TAIL_BASE_KEY=', a)
  assert.ok(a > 0 && b > a, 'tail gate helpers must ship')
  return js.slice(a, b)
}
function cardSource() {
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((s) => s.includes("const bootOv=$('bootOverlay')"))
  const a = block.indexOf("const bootOv=$('bootOverlay')")
  const b = block.indexOf('if(handoff){applyBootData(boot)', a)
  assert.ok(a > 0 && b > a, 'boot card slice anchors')
  return block.slice(a, b).replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
}
const ev = (id, row) => ({ event: { type: 'user/message', seq: row.projections.asOfSeq, time: row.updatedAt, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'msg-' + id }] } } } })
const hitOf = (row) => ({ updatedAt: row.updatedAt, seq: row.projections.asOfSeq, events: [ev(row.sessionId, row)], lastMessageAt: row.updatedAt })
const hitN = (row, n) => ({ updatedAt: row.updatedAt, seq: row.projections.asOfSeq, events: Array.from({ length: n }, (_, i) => ({ event: { type: 'user/message', seq: row.projections.asOfSeq - n + 1 + i, time: row.updatedAt, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'msg-' + i }] } } } })), lastMessageAt: row.updatedAt })
const makeRows = (n = 84) => Array.from({ length: n }, (_, i) => ({ sessionId: 's' + i, updatedAt: 1000 + i, projections: { values: { title: '会话 ' + i }, asOfSeq: 100 + i }, blank: false }))

// Real list writer + real gate/tail functions in one scope: lets a delayed fast snapshot race a full list.
function realApplySupport() {
  return [
    `let archivedSessionIds=[],hiddenWsListed=false,pendingCreatedSessions=[],pinnedSessionIds=[],teamState=null,ih=false,bootSettings=null,busyEnter='queue',performanceUsage='detailed',subagentView=null,pendingQuestion=null,subagentRowsByParent=[],listFingerprint='';`,
    `const noSyncWsIds=new Set();var handoffBoot=null;function fillListFromServer(){return new Promise(()=>{})}async function pt(){}function readOpenedMap(){return {}}function scheduleOpenedMapSync(){}function pullOpenedMapRemote(){return Promise.resolve()}function setListFingerprint(v){listFingerprint=v||''}function setConnectionMode(){}function splitSubagentRows(){return []}function projectSessionRows(items){return items||[]}function renderSubagentBar(){}function syncPendingQuestion(){}function renderWorkspaces(){}function applyPendingCreatedSessions(w,p){return p||[]}function unclaimedSessionIds(){return []}`,
    extractFunction(SHIPPED, 'botStage'),
    extractFunction(SHIPPED, 'applyBootData').replace('function applyBootData(b)', 'function realAB(b)'),
    `var applyBootData=realAB;`,
  ].join('\n')
}

function makePage(options = {}) {
  const rows = options.rows || makeRows()
  const timers = new Map(); let seq = 0, now = 0, timerError = null
  const setTimeoutStub = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 5000; guard++) {
      let next = null
      for (const [id, t] of timers) if (t.at <= end && (next === null || t.at < timers.get(next).at)) next = id
      if (next === null) break
      const t = timers.get(next); timers.delete(next); now = Math.max(now, t.at)
      try { t.fn() } catch (e) { timerError = e; throw e }
    }
    now = end
  }
  // 假 DOM：两行固定卡 + 可冒泡点击 + 失败块按钮
  const specs = bootPocketRows(true)
  const bootTails = []
  const steps = specs.map((spec) => {
    const cell = { _v: '—', get textContent() { return this._v }, set textContent(v) { this._v = String(v); bootTails.push({ key: spec.key, v: this._v }) } }
    const row = { _active: spec.key === 'list', _done: false, _opacity: spec.key === 'list' ? 1 : 0.4, querySelector: (s) => (s === '.boot-tail' ? cell : null), classList: { toggle(n, on) { if (n === 'is-active') row._active = !!on; else if (n === 'is-done') row._done = !!on; row._opacity = row._active ? 1 : row._done ? 0.6 : 0.4 }, contains: (n) => (n === 'is-active' ? row._active : row._done) } }
    cell.parentNode = row
    return { spec, row, cell }
  })
  const beacons = []
  const navigator = { sendBeacon(url, body) { beacons.push(JSON.parse(body)); return true } }
  const makeButton = (div) => ({
    tagName: 'BUTTON', parentNode: div, textContent: L.retry,
    style: { pointerEvents: 'auto' }, dataset: { bootRetry: '1' },
    closest(sel) { return sel === '[data-boot-retry]' ? this : null },
  })
  const makeDiv = () => {
    const div = { className: '', _html: String(), parentNode: null, children: [], appendChild(el) { el.parentNode = div; div.children.push(el) }, querySelector(sel) { if (sel === '[data-boot-retry]') return div.children.find((c) => c.tagName === 'BUTTON') || null; if (sel === '.loading-failed') return div; return null }, querySelectorAll(sel) { return sel === '[data-boot-retry]' ? div.children.filter((c) => c.tagName === 'BUTTON') : [] } }
    Object.defineProperty(div, 'innerHTML', { get() { return div._html }, set(v) { div._html = String(v); div.children = []; if (div._html.includes('data-boot-retry')) div.children.push(makeButton(div)) } })
    return div
  }
  const card = { parentNode: null, children: [], appendChild(el) { el.parentNode = card; card.children.push(el) }, removeChild(el) { card.children = card.children.filter((c) => c !== el); el.parentNode = null } }
  const releaseFrames = []
  let overlayHidden = false
  const overlay = {
    get hidden() { return overlayHidden },
    set hidden(v) { overlayHidden = !!v; if (overlayHidden) releaseFrames.push({ rows: steps.map((s) => s.cell.textContent), active: steps.filter((s) => s.row._active).length }) },
    listeners: [], addEventListener(type, fn) { if (type === 'click') overlay.listeners.push(fn) },
    querySelector(sel) { if (sel === '.card') return card; const m = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return m ? (steps.find((s) => s.spec.key === m[1]) || {}).cell || null : null },
    querySelectorAll(sel) { return sel === '.boot-step' ? steps.map((s) => s.row) : [] },
  }
  card.parentNode = overlay
  const bootNote = { textContent: '' }, listError = { textContent: '' }
  const bootFail = makeDiv(); bootFail.hidden = true; bootFail.className = 'boot-fail'; bootFail.parentNode = card
  const rowEls = rows.map((r) => ({ getAttribute: () => r.sessionId, querySelector: () => null }))
  const messagesEl = { innerHTML: String(), querySelector: () => null, classList: { add() {}, remove() {}, toggle() {} } }
  const workspacesEl = { innerHTML: String(), querySelectorAll: () => rowEls }
  const byId = new Map([['bootOverlay', overlay], ['bootNote', bootNote], ['listError', listError], ['messages', messagesEl], ['workspaces', workspacesEl], ['bootFail', bootFail]])
  const $ = (id) => byId.get(id) || null
  const doc = {
    getElementById: $, createElement: () => makeDiv(), body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} },
    querySelectorAll: (sel) => (sel === '#workspaces .task-row[data-id]' ? rowEls : []),
    querySelector: () => null, hidden: false, addEventListener() {},
  }
  const sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
  const preloaded = new Set(options.preloadIds || rows.slice(0, 10).map((r) => r.sessionId))
  const preloadTails = {}
  for (const id of preloaded) preloadTails[id] = (options.preloadHits && options.preloadHits[id]) || hitOf(rows.find((r) => r.sessionId === id))
  const calls = []
  const tailHandler = options.tailHandler || (async (method, payload) => {
    const tails = {}
    for (const id of payload.sessions) {
      const row = rows.find((r) => r.sessionId === id)
      tails[id] = options.failIds && options.failIds.has(id) ? { error: options.failError || 'page-failed' } : hitOf(row)
    }
    return { tails }
  })
  const rpc = (method, payload) => { if (method !== 'session.tails') return Promise.resolve(null); calls.push(payload.sessions.slice()); return tailHandler(method, payload, calls.length) }
  let pollArms = 0
  const startListPoll = () => { pollArms += 1 }
  const visibleRows = rows
  const summary = options.stageSummary || { ready: true, syncReady: true, workspaces: 3, sessions: rows.length, messages: 10, bots: 2, botSessions: 4, rooms: 1 }
  const boot = options.bootPayload === undefined ? { ws: { items: [] }, sess: { items: rows, partial: false, pendingIds: [] }, team: { bots: [], rooms: [], mainBotIds: [] }, stageSummary: summary } : options.bootPayload
  const fnBody = [
    "var ovPendIds=[],bootListPartial=false;const jr=new Set();",
    `const TAIL_CACHE_MAX=128,TAIL_TEXT_LIMIT=160,TAIL_PACK_MAX=8,TAIL_RETRY_MAX=3,TAIL_BATCH_MAX=10,TAIL_ROUNDS_MAX=6,TAIL_REQUEUE_MAX=4;`,
    `let connectionMode=${JSON.stringify(options.connectionMode || 'lan')};`,
    `const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailPending=new Set(),tailFailed={},tailSettled={},lastMessageAt={};let sessionSummaries=SUMMARY_ROWS;`,
    `let activeSession=null,tailRound=Promise.resolve(),workspaces=[{workspaceId:'w',sessionIds:SUMMARY_ROWS.map(r=>r.sessionId)}],serverUngroupedIds=null;const noSyncIds=new Set(),expandedWsIds=new Set(['w']),revealedLists=new Map();const ungroupedCards=()=>workspaces,cardTasks=(w,byId)=>w.sessionIds.map(id=>byId.get(id)).filter(Boolean),pinRank=()=>0,bootRangeCap=t=>t.length;`,
    extractFunction(SHIPPED, 'titleRowsOnScreen'),
    `const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at},saveTailBase=()=>{},tailBaseHas=()=>false,trimTo=p=>p;`,
    extractFunction(SHIPPED, 'contentBlocks'),
    extractFunction(SHIPPED, 'rowStampOf'), extractFunction(SHIPPED, 'lastMessageAtOf'), extractFunction(SHIPPED, 'eventSeq'),
    extractFunction(SHIPPED, 'visibleMessages'), extractFunction(SHIPPED, 'isMessageRow'), extractFunction(SHIPPED, 'messageKeys'),
    extractFunction(SHIPPED, 'turnKeyOf'), extractFunction(SHIPPED, 'stepKey'), extractFunction(SHIPPED, 'orderUserBubblesByTime'),
    extractFunction(SHIPPED, 'extractTail'), extractFunction(SHIPPED, 'tailPack'), extractFunction(SHIPPED, 'tailHave'),
    extractFunction(SHIPPED, 'absorbTail'), extractFunction(SHIPPED, 'applyBootTails'), extractFunction(SHIPPED, 'requestVisibleTails'),
    tailHelpers(SHIPPED),
    options.realApply ? realApplySupport() : '',
    `applyBootTails(PRELOAD);lr=SUMMARY_ROWS.length;`,
    cardSource(),
    `return {ovFail,tS,ovSettle,bootMark,gKick,gD,applyBootData,tSay,absorbTail,tailCache,tailArmedAt,tailReadyAt,tailPending,tailFailed,tailSettled,requestVisibleTails,visibleRowsReady,tStat,listState:()=>({rows:sessionSummaries.length,partial:bootListPartial,deferred:tListDeferred,full:listFull,bwp,pend:ovPendIds.length,team:teamState,workspaces:workspaces.length})};`,
  ].join('\n')
  const make = new Function(
    'ROWSDATA', 'PRELOAD', 'SUMMARY_ROWS', '$', 'setTimeout', 'clearTimeout', 'sessionStorage', 'document', 'navigator',
    'window', 'takeHandoffBoot', 'cachedBoot', 'requestVisibleTails', 'showError', 'RPC_TIMEOUT_MS', 'startListPoll', 'L', 'fetch', 'applyBootData', 'syncRowClock', 'refreshUnreadBadges', 'rpc',
    fnBody
  )
  const api = make(
    rows, preloadTails, rows, $, setTimeoutStub, clearTimeoutStub, sessionStorage, doc, navigator,
    { __POCKET_BOOT__: options.windowBoot === undefined ? boot : options.windowBoot, addEventListener() {} },
    () => options.handoffBoot || null, options.cachedBoot || null, null, (id, err) => { const el = $(id); if (el) el.textContent = String(err && err.message || err) },
    12000, startListPoll, L, options.fetch || (async () => ({ ok: true, json: async () => ({ ws: { items: [] }, sess: { items: rows }, team: { bots: [], rooms: [], mainBotIds: [] }, stageSummary: options.fastSummary || summary }) })),
    () => {}, () => {}, () => {}, rpc
  )
  return { ...api, api, tick, timers, stop: () => timers.clear(), rows, calls, beacons, overlay, bootNote, listError, steps, card, messagesEl, bootFail, releaseFrames, bootTails, get pollArms() { return pollArms }, get failureDiv() { return bootFail.hidden ? null : bootFail }, dispatchClick(target) { let node = target; while (node) { for (const fn of node.listeners || []) fn({ target }); node = node.parentNode } } }
}

const micro = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
const start = async (h) => {
  h.bootMark()
  void h.ovSettle()
  await micro()
}

test('冷开 84 行：两行固定首帧都在；10 预载不够，补 60+14 全新鲜后 gR 成立、350ms dwell 收卡', async () => {
  const h = makePage()
  try {
    assert.equal(h.overlay.hidden, false, '卡出生可见')
    assert.equal(h.steps.length, 2, '主位固定两行')
    assert.deepEqual(h.steps.map((s) => s.spec.key), ['list', 'latest'], '两行：同步对话列表 / 同步最新消息')
    assert.deepEqual(h.steps.map((s) => s.cell.textContent), [KNL(10, 84), '已同步 10 条消息'], '首帧：行1 10/84；行2 进行中已同步 10 条消息')
    assert.equal(h.steps[0].row._done, false, '行 1 进行中')
    assert.equal(h.steps[1].row._active, true, '行 2 is-active')
    assert.equal(h.steps.filter((s) => s.row._active).length, 2, '名单落地后两行同刻 is-active')
    const staticMarkup = bootStepsMarkup([L.bootList, L.bootLatest], (s) => s)
    assert.equal((staticMarkup.match(/class="boot-step[ "]/g) || []).length, 2, '静态骨架也是两行 .boot-step')
    assert.equal((staticMarkup.match(/is-active/g) || []).length, 1, '静态首帧只有行 1 is-active')
    assert.equal((staticMarkup.match(/>—</g) || []).length, 2, '静态首帧两行都是 —')
    assert.ok(staticMarkup.includes('同步对话列表') && staticMarkup.includes('同步最新消息'))
    await start(h)
    await micro(80)
    const asked = h.calls.flat()
    assert.equal(h.calls.length, 8, '首次 6 批 + 再次进入 2 批：6×10 后补 14')
    assert.deepEqual(h.calls.slice(0, 6).map((b) => b.length), [10, 10, 10, 10, 10, 10], '单次调用保留 6×10 上限')
    assert.deepEqual(h.calls.slice(6).map((b) => b.length), [10, 4], '第二轮补完剩余 14')
    assert.equal(new Set(asked).size, 74, '74 个缺行都请求过且无重复')
    assert.equal(asked.some((id) => ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'].includes(id)), false, '10 个已预载行不重拉')
    assert.equal(h.tailCache.size, 84, '缓存容下全部 84 个新鲜包')
    assert.deepEqual(h.tStat(), { v: 84, f: 84, e: 0, m: 0, x: 0, tunnel: false, bot: { v: 0, f: 0, e: 0, m: 0 }, ws: { v: 84, f: 84, e: 0, m: 0 } }, '全部新鲜 → m=0')
    assert.equal(h.overlay.hidden, false, '完成后先留约 350ms dwell，不立即收卡')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定 350ms 定稿，再留 350ms dwell 尚未收卡')
    assert.equal(h.steps.every((s) => s.row._done), true, '稳定定稿时两行都已完成')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, 'gR 成立并稳定 → dwell 后收卡')
    assert.equal(h.releaseFrames.length, 1, '只放行一次')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(84, 84), L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行同格式、无 active')
    assert.equal(h.steps.every((s) => s.row._done), true, '两行都 is-done（旧版删除线，无对勾）')
    const rel = h.beacons.find((b) => b.tag === 'bootRelease')
    assert.ok(rel, '收卡必须上报 bootRelease')
    assert.equal(rel.detail.trigger, 'ladder')
    assert.deepEqual({ v: rel.detail.visible, f: rel.detail.fresh, e: rel.detail.terminal, m: rel.detail.missing }, { v: 84, f: 84, e: 0, m: 0 })
    assert.equal(typeof rel.detail.ms, 'number')
    for (let i = 0; i < 84; i++) {
      const id = 's' + i
      assert.equal(h.tailCache.get(id).filled, true, id + ' filled')
      assert.equal(h.tailArmedAt[id], 100 + i, id + ' armed 行戳')
      assert.equal(h.tailReadyAt[id], 100 + i, id + ' ready 行戳')
    }
    h.tick(1000)
    assert.equal(h.overlay.hidden, true, '收卡后不回弹')
  } finally { h.stop() }
})

test('热开缓存命中（ovInHand 真）但只有 10/84 尾巴：一样补到 84 才收卡，trigger=inhand，放行帧两行', async () => {
  const rows = makeRows()
  const summary = { ready: true, syncReady: true, workspaces: 3, sessions: 84, messages: 10, bots: 2, botSessions: 4, rooms: 1 }
  const cached = { ws: { items: [] }, sess: { items: rows, partial: false, pendingIds: [] }, team: { bots: [], rooms: [], mainBotIds: [] }, stageSummary: summary, botPending: false }
  const h = makePage({ rows, windowBoot: null, cachedBoot: cached })
  try {
    assert.equal(h.overlay.hidden, false, '暖开不直接藏卡')
    await micro(80)
    assert.equal(new Set(h.calls.flat()).size, 74, '暖开同样由门补齐 74 个缺行')
    assert.equal(h.tStat().m, 0)
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, '全新鲜并稳定后 dwell 收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(84, 84), L.receivedN.replace('{n}', '84')], active: 0 }, '暖开放行帧同样两行')
    const rel = h.beacons.find((b) => b.tag === 'bootRelease')
    assert.equal(rel.detail.trigger, 'inhand', '统一门保留暖开来源作为诊断触发出口')
    assert.equal(rel.detail.fresh, 84)
  } finally { h.stop() }
})

test('逐行非终态失败累计 3 次：卡内出现唯一 #bootFail 失败块+重试按钮，失败行不进 tailSettled；点击重试到 84 行即收卡并移除失败块', async () => {
  const failIds = new Set(['s20'])
  const h = makePage({ failIds })
  try {
    await start(h)
    await micro(60)
    assert.equal(h.overlay.hidden, false, '失败态留卡不放行主页')
    const div = h.failureDiv
    assert.ok(div, '失败块渲染在 #bootOverlay .card 内')
    assert.equal(div.parentNode, h.card)
    assert.equal(div.className, 'boot-fail')
    assert.match(div.innerHTML, new RegExp(L.loadFailed))
    const button = div.children.find((c) => c.tagName === 'BUTTON')
    assert.ok(button, '有重试按钮')
    assert.equal(button.textContent, L.retry)
    assert.equal(button.style.pointerEvents, 'auto', '按钮自身放开 pointer-events')
    assert.ok(div.innerHTML.includes('style="pointer-events:auto"'), '重试按钮自带 pointer-events:auto')
    assert.match(SHIPPED, /#bootOverlay\{touch-action:none\}/, '冷启动遮罩仍是盖满屏的 switch-overlay，touch-action:none')
    assert.match(SHIPPED, /\.switch-overlay\{[^}]*flex-direction:column;align-items:center;justify-content:center;gap:18px/, '冷启动遮罩沿用三段纵向排布')
    assert.equal(h.tailSettled.s20, undefined, '非终态失败绝不写进 tailSettled')
    assert.equal(h.tStat().x, 1, '该行达到失败上限')
    assert.ok(h.calls.length >= 3)
    const countAtFail = h.calls.length
    await micro(20)
    h.tick(10000)
    assert.equal(h.calls.length, countAtFail, '失败态期间停止自动重试')
    assert.equal(h.overlay.hidden, false)
    assert.equal(h.messagesEl.innerHTML, '', '不把失败块写进隐藏的 #messages')
    // 真实冒泡点击：button -> #bootFail -> .card -> #bootOverlay 委托
    failIds.delete('s20')
    h.dispatchClick(button)
    await micro(80)
    assert.ok(h.calls.length > countAtFail, '点重试后重新进入收卡门并请求缺行')
    assert.equal(h.tailSettled.s7, undefined)
    assert.equal(h.tStat().m, 0, '重试成功后才凑齐')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '重试后先稳定定稿')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, '84 行就绪并稳定 → dwell 后收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(84, 84), L.receivedN.replace('{n}', '84')], active: 0 }, '重试放行帧两行')
    assert.equal(h.failureDiv, null, '离开失败态后失败块被移除，按钮不可再命中')
    h.tick(1000)
    assert.equal(h.overlay.hidden, true)
  } finally { h.stop() }
})


test('隧道失效的逐行失败展示 L.tunnelGone + L.retry', async () => {
  const h = makePage({ failIds: new Set(['s20']), failError: { transport: true }, connectionMode: 'tunnel' })
  try {
    await start(h)
    await micro(60)
    assert.equal(h.overlay.hidden, false)
    assert.ok(h.failureDiv)
    assert.ok(h.failureDiv.innerHTML.includes(L.tunnelGone), '隧道失效用专项文案')
    assert.ok(h.failureDiv.innerHTML.includes(L.retry))
    assert.equal(h.failureDiv.innerHTML.includes(L.loadFailed), false)
    assert.equal(h.tStat().tunnel, true, '统计里记录隧道失效')
  } finally { h.stop() }
})

test('A 类纯慢：12 秒只换中性文案，卡不收、无失败块，失败行零假终态', async () => {
  const h = makePage({ tailHandler: () => new Promise(() => {}) })
  try {
    await start(h)
    await micro(20)
    assert.ok(h.calls.length > 0, '已发出尾巴请求')
    assert.equal(h.overlay.hidden, false)
    h.tick(12000)
    assert.equal(h.bootNote.textContent, L.slowSyncing, '12 秒到点只换中性一句 slowSyncing')
    assert.equal(h.overlay.hidden, false, '慢不是失败，继续留卡')
    assert.equal(h.failureDiv, null, 'A 类没有重试按钮')
    assert.equal(Object.keys(h.tailSettled).length, 0, '不写任何假终态')
    assert.equal(h.pollArms, 1, '既有轮询已挂上，交给它自动再试')
  } finally { h.stop() }
})

test('C 类顶层数据失败：ovFail 走既有 fail-closed 收起且不写已就绪、无重试按钮', () => {
  const h = makePage()
  try {
    h.ovFail()
    assert.equal(h.overlay.hidden, true)
    assert.equal(h.tS.row2Done, false, '不得宣称已就绪')
    assert.equal(h.tS.on, 0, '收卡门已停')
    assert.equal(h.failureDiv, null, '不新增 B 类重试块')
    assert.equal(h.beacons.find((b) => b.tag === 'bootRelease').detail.trigger, 'fail')
  } finally { h.stop() }
})

test('小数据集真同步完：首帧即收卡（不等阶梯拍子），不额外发起尾巴请求', async () => {
  const rows = makeRows(3)
  const h = makePage({ rows, preloadIds: rows.map((r) => r.sessionId) })
  try {
    assert.equal(h.overlay.hidden, false, 'ovSettle 前卡未收（门还没被触发）')
    await start(h)
    await micro(20)
    assert.equal(h.calls.length, 0, '全部预载就绪时门不补拉')
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, 'gR 成立并稳定 → dwell 后收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(3, 3), L.receivedN.replace('{n}', '3')], active: 0 }, '放行帧两行同格式')
    h.tick(1000)
    assert.equal(h.overlay.hidden, true, '无后续重开')
  } finally { h.stop() }
})

test('夹具：84 行全预载即全部新鲜 → gR 成立、350ms dwell 收卡；放行帧两行', async () => {
  const rows = makeRows()
  const h = makePage({ rows, preloadIds: rows.map((r) => r.sessionId) })
  try {
    assert.equal(h.visibleRowsReady(), true, '可见行真就绪（tStat.m===0）')
    assert.equal(h.tStat().m, 0)
    await start(h)
    await micro(20)
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, 'gR 成立并稳定 → dwell 后收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(84, 84), L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行')
    const rel = h.beacons.find((b) => b.tag === 'bootRelease')
    assert.equal(rel.detail.trigger, 'ladder')
    h.tick(5000)
    assert.equal(h.overlay.hidden, true, '收卡后不重开')
  } finally { h.stop() }
})

test('夹具（门循环路径）：10 预载 → 补完 74 行即收卡，不等 tIdle/fill', async () => {
  const h = makePage()
  try {
    assert.equal(h.overlay.hidden, false, '数据未齐先留卡')
    const initial = h.steps.map((s) => s.cell.textContent)
    await start(h)
    await micro(80)
    assert.equal(h.calls.length, 8, '门照常补完 6+2 批')
    assert.deepEqual(initial, [KNL(10, 84), '已同步 10 条消息'], '首帧：行1 10/84；行2 进行中已同步 10 条消息')
    assert.equal(h.tStat().m, 0)
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, 'gR 成立并稳定 → dwell 后收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(84, 84), L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行')
    h.tick(5000)
    assert.equal(h.overlay.hidden, true)
  } finally { h.stop() }
})

test('落地后行戳前进：后台 requestVisibleTails 刷新到新戳；在飞期间打开会话的 stale 分支不再盖全屏遮罩', async () => {
  const rows = makeRows()
  let release
  const hold = new Promise((r) => { release = r })
  let held = false
  const h = makePage({
    rows,
    preloadIds: rows.map((r) => r.sessionId),
    tailHandler: async (method, payload) => {
      const tails = {}
      for (const id of payload.sessions) {
        if (id === 's0' && !held) { held = true; await hold }
        tails[id] = hitOf(rows.find((r) => r.sessionId === id))
      }
      return { tails }
    },
  })
  try {
    await start(h)
    await micro(20)
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true)
    rows[0].updatedAt = 5000
    rows[0].projections.asOfSeq = 600
    assert.equal(h.visibleRowsReady(), false, '行戳前进后旧包失配，门不再声称全部就绪')
    const pending = h.requestVisibleTails({ querySelectorAll: () => [] })
    await micro(10)
    assert.equal(h.tailPending.has('s0'), true, '后台刷新在飞')
    assert.equal(h.tailReadyAt.s0, 100, '刷新完成前 ready 仍是旧戳')
    assert.ok(SHIPPED.includes('if(painted||sessionBlank||tailPending.has(id))hideSyncOverlay();else showSyncOverlayFor(id);'), '同 id 后台刷新在飞时 openSession 原地等待，不盖全屏遮罩；其余入口仍按既有遮罩规则')
    release()
    await pending
    await micro(10)
    assert.equal(h.overlay.hidden, true, '后台刷新不重开主页卡')
    assert.equal(h.tailReadyAt.s0, 600, '完成后盖上新行戳')
    assert.equal(h.visibleRowsReady(), true)
  } finally { h.stop() }
})


test('行2 全生命周期：出生→点亮→N 9→11→稳定定稿→收卡；只前进一次，无回退、无二次点亮、无二次划线、无重复定稿读数', async () => {
  const rows = makeRows(3)
  let releaseS2
  const s2hold = new Promise((r) => { releaseS2 = r })
  const tailHandler = async (method, payload) => {
    const tails = {}
    for (const id of payload.sessions) {
      if (id === 's2') await s2hold
      const row = rows.find((r) => r.sessionId === id)
      tails[id] = hitN(row, id === 's0' ? 6 : id === 's1' ? 3 : 2)
    }
    return { tails }
  }
  const h = makePage({ rows, preloadIds: ['s0', 's1'], preloadHits: { s0: hitN(rows[0], 6), s1: hitN(rows[1], 3) }, tailHandler })
  const snap = () => h.steps.map((s) => ({ cls: s.row._active ? 'is-active' : s.row._done ? 'is-done' : 'idle', text: s.cell.textContent, opacity: s.row._opacity }))
  const rowLine = (sn) => ({ cls: sn[1].cls, text: sn[1].text, opacity: sn[1].opacity })
  const elsAtBirth = h.steps.map((s) => ({ row: s.row, cell: s.cell }))
  const snaps = []
  const record = (tag) => { const sn = snap(); snaps.push({ tag, row1: { ...sn[0] }, row2: { ...sn[1] }, hidden: h.overlay.hidden }); return sn }
  try {
    // 静态首帧（行1 is-active、行2 暗占位）由既有首帧测试钉住；这里记录脚本初始化后、首轮尾巴落定前的运行态出生点。
    assert.deepEqual(snap(), [{ cls: 'is-active', text: KNL(2, 3), opacity: 1 }, { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }], '运行态出生：N=3、预载 2 个会话就绪写 2/3，行2 首次点亮写 9')
    record('birth')
    await start(h)
    await micro(40)
    let sn = record('first-batch-9')
    assert.deepEqual(sn[0], { cls: 'is-active', text: KNL(2, 3), opacity: 1 }, '行1 保持进行中（s2 未到，K=2/3）')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }, '第一批到：仍是同一条 active 行，N 从 — 变 9')
    assert.equal(h.overlay.hidden, false, 's2 未到，不全成不收卡')
    for (const ms of [300, 300, 300, 5000]) h.tick(ms)
    sn = record('held-at-9')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已同步 9 条消息', opacity: 1 }, '拿着 9 等 s2：不回暗、不预先划完成、不冻结半截读数')
    assert.equal(h.overlay.hidden, false, '多轮计时也不把半齐当全成')
    assert.equal(h.releaseFrames.length, 0)
    releaseS2()
    await micro(80)
    sn = record('second-batch-11')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已同步 11 条消息', opacity: 1 }, '第二批 s2 到：同一 active 行原地把 N 9→11')
    assert.equal(h.overlay.hidden, false, '刚齐不立即划完成')
    h.tick(349)
    sn = record('confirm-349')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已同步 11 条消息', opacity: 1 }, '349ms 稳确认期间仍是同一条 active')
    assert.equal(h.overlay.hidden, false)
    h.tick(1)
    sn = record('confirmed-350')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已同步 11 条消息', opacity: 0.6 }, '稳定 350ms 后行2 定稿一次')
    assert.equal(h.overlay.hidden, false, '定稿后仍有收卡前 dwell')
    h.tick(349)
    sn = record('dwell-349')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已同步 11 条消息', opacity: 0.6 }, 'dwell 期间不回 active、不再划线')
    assert.equal(h.overlay.hidden, false)
    h.tick(1)
    sn = record('hidden-700')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已同步 11 条消息', opacity: 0.6 }, '收卡帧仍是定稿完成态')
    assert.deepEqual(sn[0], { cls: 'is-done', text: KNL(3, 3), opacity: 0.6 })
    assert.equal(h.overlay.hidden, true, '稳定定稿 + dwell 合计 700ms 后收卡')
    assert.equal(h.releaseFrames.length, 1)
    assert.deepEqual(h.releaseFrames[0], { rows: [KNL(3, 3), '已同步 11 条消息'], active: 0 }, '放行帧唯一：两行完成、零 active')
    h.tick(5000)
    sn = record('after-release')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已同步 11 条消息', opacity: 0.6 }, '收卡后不再写、不再动状态')
    assert.equal(h.releaseFrames.length, 1)
    // 行元素自出生到收卡始终是同一对节点，绝不重建行。
    assert.deepEqual(h.steps.map((s) => ({ row: s.row, cell: s.cell })), elsAtBirth, '行/文本节点身份不变')
    // 行2 运行轨迹：只点亮一次并连续 active（N —→9→11），再 done 连续到终；done 后再无 active。
    const r2 = snaps.map((x) => x.row2)
    const classes = r2.map((x) => x.cls)
    assert.deepEqual([...new Set(classes)].join('>'), 'is-active>is-done', '行2 类别只走一遍')
    assert.equal(classes.filter((c) => c === 'is-idle' || c === 'idle').length, 0, '运行态出生即点亮，不先暗一下再亮')
    const firstActive = classes.indexOf('is-active'), firstDone = classes.indexOf('is-done')
    assert.ok(firstActive === 0 && firstDone > firstActive, '从出生起就亮，先点亮后定稿，无二次点亮')
    assert.ok(classes.slice(firstActive, firstDone).every((c) => c === 'is-active'), '点亮期间连续 active，无中途熄灭')
    assert.ok(classes.slice(firstDone).every((c) => c === 'is-done'), '定稿后永远是 done，不回 active')
    assert.deepEqual(r2.map((x) => x.opacity), [1, 1, 1, 1, 1, 0.6, 0.6, 0.6, 0.6], '不透明度只前进：1→.6，一次变化后来回闪')
    // N 读数：active 时先 9 后 11，定稿冻结 11；完成读数只落一次，11 不重复写。
    const numeric = r2.map((x) => Number((x.text.match(/(\d+)/) || [])[1] || 0)).filter((n) => n > 0)
    assert.deepEqual(numeric, [9, 9, 9, 11, 11, 11, 11, 11, 11], 'N 只增：9→11→冻结 11，无回落')
    assert.equal(h.api.tS.latestN, 11)
    assert.equal(h.api.tS.frozenN, 11)
    const writes = h.bootTails.filter((e) => e.key === 'latest').map((e) => e.v)
    assert.deepEqual(writes, ['已同步 9 条消息', '已同步 11 条消息'], '行2 文本仅两次写入：9 到 11；完成/收卡不重复改写')
    // 行1：出生起与行2 同刻 active，K 从 2 涨到 3，定稿后 done 并写 N/N，此后不回头。
    const r1 = snaps.map((x) => x.row1)
    assert.deepEqual(r1.map((x) => x.cls), ['is-active', 'is-active', 'is-active', 'is-active', 'is-active', 'is-done', 'is-done', 'is-done', 'is-done'])
    assert.deepEqual(r1.map((x) => x.opacity), [1, 1, 1, 1, 1, 0.6, 0.6, 0.6, 0.6])
    assert.deepEqual(r1.map((x) => x.text), [KNL(2, 3), KNL(2, 3), KNL(2, 3), KNL(3, 3), KNL(3, 3), KNL(3, 3), KNL(3, 3), KNL(3, 3), KNL(3, 3)], 'K 只增：2→3，定稿写 3/3')
    assert.equal(snaps.findIndex((x) => x.hidden), snaps.length - 2, '直到收卡帧才首次 hidden，之前全程可见')
    assert.equal(snaps[snaps.length - 1].hidden, true)
  } finally { h.stop() }
})

// ---------------------------------------------------------------------------
// 公网真实冷启动竞态回归：完整表先落，迟到的 /api/boot?fast=1 partial/deferred 旧快照后到。
// 2026-12-27 real-public-round6 / probe-state-0831-3：fast boot 的 sess.partial=true、
// ws.idListsDeferred=true、items=7、team 完整、botPending=false；它晚到覆盖 245→7 后，
// row2Done/frozenN 被清、两行回退，ovPendIds 44 与 7 行不相容令 listed 永久 false。
// 这里跑真 applyBootData + 真 tail/gate 卡段：旧快照必须被丢弃，不得回退、不得污染 pending。
// ---------------------------------------------------------------------------
const TEAM0 = { bots: [], rooms: [], mainBotIds: [] }
const SUMMARY0 = { ready: true, syncReady: true, workspaces: 1, sessions: 84, messages: 10, bots: 0, botSessions: 0, rooms: 0 }
const fullWorkspace = (rows) => ({ workspaceId: 'w', title: 'WS', path: 'W', sessionIds: rows.map((r) => r.sessionId) })
const partialBoot = (rows, n) => ({
  ws: { items: [{ workspaceId: 'w', title: 'WS', path: 'W', sessionIds: rows.slice(0, n).map((r) => r.sessionId) }], idListsDeferred: true },
  sess: { items: [], partial: true, pendingIds: rows.slice(0, 44).map((r) => r.sessionId) },
  team: TEAM0, botPending: false, stageSummary: SUMMARY0, tails: {},
})
const fastSnapshot = (rows, n) => ({
  ws: { items: [{ workspaceId: 'w', title: 'WS', path: 'W', sessionIds: rows.slice(0, n).map((r) => r.sessionId) }], idListsDeferred: true },
  sess: { items: rows.slice(0, n), partial: true, pendingIds: rows.slice(0, 44).map((r) => r.sessionId) },
  team: TEAM0, botPending: false, stageSummary: { ...SUMMARY0, messages: 6 }, tails: {},
})
const fullSnapshot = (rows) => ({
  ws: { items: [fullWorkspace(rows)], idListsDeferred: false },
  sess: { items: rows, partial: false },
  team: TEAM0, stageSummary: SUMMARY0, tails: {},
})

test('race-1 完整 84 行先落、迟到的 fast partial/deferred 7 行后到：表、两行、pending 都不回退，只收卡一次', async () => {
  const rows = makeRows()
  let releaseFast
  const gate = new Promise((resolve) => { releaseFast = resolve })
  let fastCalls = 0
  const h = makePage({ rows, realApply: true, bootPayload: partialBoot(rows, 7), fetch: () => { fastCalls += 1; return gate } })
  try {
    // 真卡段在 harness 里切到收卡门为止；启动尾巴的 applyBootData(boot) 手工补上：内联首帧先落 partial/deferred。
    h.api.applyBootData(partialBoot(rows, 7)); h.api.tSay()
    await micro(20)
    assert.equal(fastCalls, 0, '一拍尚未触发')
    h.tick(0)
    await micro(10)
    assert.equal(fastCalls, 1, '唯一一次 /api/boot?fast=1 已发出且在等回包')
    // 完整启动数据先到（同 fillListFromServer 的全量回包）：此时列表与 ovPendIds 已互相兼容。
    h.api.applyBootData(fullSnapshot(rows))
    assert.deepEqual(h.api.listState().rows, 84)
    assert.equal(h.api.listState().partial, false)
    assert.equal(h.api.listState().deferred, false)
    assert.equal(h.api.listState().full, true)
    assert.equal(h.api.listState().pend, 44, '首帧的待创建名单随满表一起落地')
    // 门开始补尾巴；真实 tStat 显示 84 行全新鲜后，350ms 稳定期把行2定稿、冻结 N=84。
    await start(h)
    await micro(100)
    assert.equal(h.api.tStat().m, 0, '84 行尾巴全新鲜')
    h.tick(350)
    assert.equal(h.api.tS.row1Done, true)
    assert.equal(h.api.tS.row2Done, true, '行2已定稿')
    assert.equal(h.api.tS.frozenN, 84)
    assert.deepEqual(h.steps.map((s) => s.cell.textContent), [KNL(84, 84), L.receivedN.replace('{n}', '84')], '两行已完成同格式')
    const beforeTails = h.bootTails.slice()
    // 公网失败现场：慢的 fast boot 此刻才回包，内容仍是旧的 7 行 partial/deferred 快照。
    releaseFast({ ok: true, json: async () => fastSnapshot(rows, 7) })
    await micro(40)
    const after = h.api.listState()
    assert.equal(after.rows, 84, '迟到 fast 绝不能把 245/84 行压回 7 行')
    assert.equal(after.partial, false, '不能把完整列表标回 partial')
    assert.equal(after.deferred, false, '不能把 idListsDeferred 标回 true')
    assert.equal(after.full, true, '完整列表权威锁保持')
    assert.equal(after.bwp, false)
    assert.equal(after.pend, 44, '旧快照不得改写 pending 名单')
    assert.equal(h.api.tS.row1Done, true, '行1保持完成')
    assert.equal(h.api.tS.row2Done, true, '行2定稿不回退')
    assert.equal(h.api.tS.frozenN, 84, '冻结读数不被清空')
    assert.deepEqual(h.steps.map((s) => s.cell.textContent), [KNL(84, 84), L.receivedN.replace('{n}', '84')], '两行文本不回落为 —')
    assert.deepEqual(h.bootTails, beforeTails, '迟到快照不产生任何行文本改写（无回退闪烁）')
    assert.equal(h.overlay.hidden, false, '仍在第二段 dwell，不因旧包提前收卡')
    assert.equal(h.beacons.filter((b) => b.tag === 'bootRelease').length, 0)
    h.tick(350)
    assert.equal(h.overlay.hidden, true, '真实就绪 + 稳定后收卡')
    assert.equal(h.releaseFrames.length, 1, '只放行一次')
    const rel = h.beacons.filter((b) => b.tag === 'bootRelease')
    assert.equal(rel.length, 1, '恰好一次 bootRelease')
    assert.deepEqual({ visible: rel[0].detail.visible, fresh: rel[0].detail.fresh, terminal: rel[0].detail.terminal, missing: rel[0].detail.missing }, { visible: 84, fresh: 84, terminal: 0, missing: 0 })
  } finally { h.stop() }
})

test('race-2 fast 旧快照先到（尚未 full）可暂存；完整表随后到仍能升级并真实收卡一次', async () => {
  const rows = makeRows()
  const h = makePage({ rows, realApply: true, bootPayload: partialBoot(rows, 7), fetch: async () => ({ ok: true, json: async () => fastSnapshot(rows, 7) }) })
  try {
    h.api.applyBootData(partialBoot(rows, 7)); h.api.tSay()
    await micro(20)
    h.tick(0)
    await micro(40)
    assert.equal(h.api.listState().rows, 7, '未拿到完整表前，fast 的 7 行允许先上屏')
    assert.equal(h.api.listState().partial, true)
    assert.equal(h.api.listState().deferred, true)
    assert.equal(h.api.listState().full, false, '不完整的 fast 不占权威锁')
    assert.equal(h.api.visibleRowsReady(), false, '7 行缺 37 个 pending 会话，门必须仍关着')
    h.api.applyBootData(fullSnapshot(rows))
    assert.equal(h.api.listState().rows, 84, '真正完整的全量回包随后把表补齐')
    assert.equal(h.api.listState().full, true)
    assert.equal(h.api.listState().pend, 44)
    await start(h)
    await micro(100)
    h.tick(350)
    h.tick(350)
    assert.equal(h.overlay.hidden, true)
    assert.equal(h.releaseFrames.length, 1, '真实就绪后仅一次放行')
    assert.equal(h.beacons.filter((b) => b.tag === 'bootRelease').length, 1)
  } finally { h.stop() }
})

test('race-3 full 缺 BOT（bwp 仍 true）时，迟到 fast 只补 BOT，不拿 partial 7 行覆盖完整表', async () => {
  const rows = makeRows()
  let releaseFast
  const gate = new Promise((resolve) => { releaseFast = resolve })
  const h = makePage({ rows, realApply: true, bootPayload: partialBoot(rows, 7), fetch: () => gate })
  try {
    h.api.applyBootData(partialBoot(rows, 7)); h.api.tSay()
    await micro(20)
    h.tick(0)
    await micro(10)
    // 完整表落地但 BOT 尚未到（full 回包缺 team 且 bwp=true）：列表锁已立，BOT 仍缺。
    h.api.applyBootData({ ...fullSnapshot(rows), team: undefined, botPending: true })
    assert.equal(h.api.listState().rows, 84)
    assert.equal(h.api.listState().full, true)
    assert.equal(h.api.listState().bwp, true)
    releaseFast({ ok: true, json: async () => ({ ...fastSnapshot(rows, 7), botPending: false }) })
    await micro(40)
    const after = h.api.listState()
    assert.equal(after.rows, 84, 'BOT 补缺只走 team/bwp 支路，不得覆盖 full 表')
    assert.equal(after.partial, false)
    assert.equal(after.deferred, false)
    assert.equal(after.full, true)
    assert.equal(after.bwp, false, '确缺的 BOT 状态由带 team 的 fast 清掉')
    assert.ok(after.team && typeof after.team === 'object', 'team 资料落地')
  } finally { h.stop() }
})

test('race-4 旧行戳尾巴请求回的终态/失败不得记到新行戳上（迟到响应守卫）', async () => {
  const rows = makeRows()
  let releaseBatch
  const h = makePage({
    rows,
    tailHandler: (method, payload) => {
      const tails = Object.fromEntries(payload.sessions.map((id) => [id, id === 's10' ? { error: 'no-cursor' } : hitOf(rows.find((r) => r.sessionId === id))]))
      if (payload.sessions.includes('s10')) return new Promise((resolve) => { releaseBatch = () => resolve({ tails }) })
      return Promise.resolve({ tails })
    },
  })
  try {
    await start(h)
    await micro(20)
    assert.equal(typeof releaseBatch, 'function', '含 s10 的旧批次仍在飞')
    const oldStamp = rows.find((r) => r.sessionId === 's10').projections.asOfSeq
    rows.find((r) => r.sessionId === 's10').projections.asOfSeq = oldStamp + 1
    releaseBatch()
    await micro(40)
    assert.equal(h.api.tailSettled.s10, undefined, '旧请求的 no-cursor 不能把新行戳标成已到顶')
    assert.equal(h.api.tailCache.has('s10'), false, '旧终态不产包')
    assert.ok(h.api.tStat().m > 0, '新行戳仍缺新鲜尾巴，门不因此误放行')
  } finally { h.stop() }
})

// ---------------------------------------------------------------------------
// round8／e95a410f 公网新回归：尾巴水位跨域比较。
// 现场 e95a410f-innet-10：首帧行还没有 asOfSeq，初始尾巴把 armed/ready 写成 updatedAt（时间戳域）；
// 完整列表落地后行有了 asOfSeq，rowStampOf/tFresh 改看序号。旧守卫直接拿新 seq 与旧时间戳比大小，
// 把桥返回的 delta:[]、base.s=当前 asOfSeq、seq=当前 asOfSeq 全部当旧包拒绝；tStat 恒 f1 m6 / f0 m7，
// 同一 have 每 ~410ms 重发，行2永不定稿。修复后域切换必须允许重绑到新序号，同域旧 seq 仍拒。
// ---------------------------------------------------------------------------
const TAIL_SEQS = [13362, 4317, 3957, 952, 234, 2208, 1742]
const stampEv = (id, seq, time) => ({ event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'msg-' + id }] } } } })

test('race-5 时间戳域 armed 遇行升级为 asOfSeq：delta:[] base.s=当前序号 允许重绑，tFresh 成立并只收卡一次；同域旧 seq 仍拒', async () => {
  const T0 = 1798333395278
  const rows = TAIL_SEQS.map((seq, i) => ({
    sessionId: 'r' + i, updatedAt: T0 + i * 1000000 + i, blank: false,
    projections: { values: { title: '会话 ' + i } }, // 首帧尚无 asOfSeq
  }))
  const lmAt = rows.map((r) => r.updatedAt + 500)
  const preloadHits = Object.fromEntries(rows.map((r, i) => [r.sessionId, {
    updatedAt: r.updatedAt, seq: TAIL_SEQS[i], lastMessageAt: lmAt[i], hasMore: true,
    events: [stampEv(r.sessionId, TAIL_SEQS[i], lmAt[i])],
  }]))
  const calls = []
  const h = makePage({
    rows, preloadHits,
    tailHandler: (method, payload) => {
      calls.push(payload.sessions.slice())
      if (calls.length > 6) return new Promise(() => {}) // 旧守卫死循环时止住，避免测试挂死
      const tails = {}
      for (const id of payload.sessions) {
        const i = rows.findIndex((r) => r.sessionId === id)
        // 现场回包带顶层 seq；第一行故意只给 base.s 当前序号，验证桥确认的两种字段都能重绑。
        tails[id] = { updatedAt: rows[i].updatedAt, ...(i === 0 ? {} : { seq: TAIL_SEQS[i] }), lastMessageAt: lmAt[i], delta: [], hasMore: true, base: { s: TAIL_SEQS[i], n: 1, f: TAIL_SEQS[i] } }
      }
      return Promise.resolve({ tails })
    },
  })
  try {
    // 1) 首帧：行没有 asOfSeq，预载尾巴吸收后 armed/ready 落在时间戳域，初始读数全新鲜。
    assert.deepEqual(rows.map((r) => h.tailArmedAt[r.sessionId]), rows.map((r) => r.updatedAt), '初始 armed = updatedAt（时间戳域）')
    assert.deepEqual(rows.map((r) => h.tailReadyAt[r.sessionId]), rows.map((r) => r.updatedAt))
    assert.deepEqual({ v: h.tStat().v, f: h.tStat().f, m: h.tStat().m }, { v: 7, f: 7, m: 0 })
    // 2) 完整列表落地：同一批行现在带 asOfSeq（序号域），旧时间戳 armed 不再等于 rowStampOf。
    rows.forEach((r, i) => { r.projections.asOfSeq = TAIL_SEQS[i] })
    assert.deepEqual({ v: h.tStat().v, f: h.tStat().f, m: h.tStat().m }, { v: 7, f: 0, m: 7 }, '行戳换域后必须重新取尾巴，旧包不能冒充新鲜')
    // 3) 门补一轮：桥确认客户端已持当前 asOfSeq（seq=当前值、delta=[]、base.s=当前值）。
    await start(h)
    await micro(120)
    assert.ok(calls.length >= 1)
    assert.deepEqual(calls[0].slice().sort(), rows.map((r) => r.sessionId).sort(), '一轮取齐 7 行')
    assert.deepEqual(rows.map((r) => h.tailArmedAt[r.sessionId]), TAIL_SEQS, 'armed 重绑为 asOfSeq 序号域')
    assert.deepEqual(rows.map((r) => h.tailReadyAt[r.sessionId]), TAIL_SEQS, 'ready 同域重绑')
    assert.deepEqual({ v: h.tStat().v, f: h.tStat().f, m: h.tStat().m }, { v: 7, f: 7, m: 0 }, '桥确认已持当前序号后 f=m=7')
    assert.equal(h.tStat().x, 0)
    assert.deepEqual(rows.map((r) => h.api.tailCache.get(r.sessionId).at), rows.map((r) => r.updatedAt), 'at 来自桥回包 hit.updatedAt，且等于当前行 updatedAt，不靠放宽 at 守卫')
    assert.deepEqual(rows.map((r) => h.api.tailCache.get(r.sessionId).lmAt), lmAt, 'lastMessageAt 随桥确认更新')
    assert.ok(h.tStat().m === 0, '旧消息的 at<row.updatedAt 仍会被 tFresh 拒绝（守卫未放宽）')
    assert.deepEqual(calls.map((b) => b.length), [7], '收到桥确认后本轮即全新鲜，不再重复发同一 have')
    // 4) 行2 稳定 350ms 定稿并冻结 N，随后 350ms dwell 只收卡一次。
    h.tick(350)
    assert.equal(h.api.tS.row1Done, true)
    assert.equal(h.api.tS.row2Done, true, '行2定稿，不因水位域切换卡死')
    assert.equal(h.api.tS.frozenN, 7)
    assert.equal(h.overlay.hidden, false)
    h.tick(350)
    assert.equal(h.overlay.hidden, true)
    assert.equal(h.releaseFrames.length, 1, '恰好一次放行')
    assert.equal(h.beacons.filter((b) => b.tag === 'bootRelease').length, 1, '恰好一次 bootRelease')
    // 5) 同一序号域内，较旧的 seq 迟到包仍必须被拒，缓存对象/armed/ready/门都不回退。
    const fresh = h.api.tailCache.get('r0')
    const beforeArmed = h.tailArmedAt.r0
    const applied = h.api.absorbTail('r0', { updatedAt: rows[0].updatedAt, seq: TAIL_SEQS[0] - 1, lastMessageAt: lmAt[0], events: [stampEv('r0', TAIL_SEQS[0] - 1, lmAt[0])] })
    assert.equal(applied, 0, '同域旧 seq 仍拒')
    assert.equal(h.api.tailCache.get('r0'), fresh, '新鲜缓存对象不被旧包覆盖')
    assert.equal(h.tailArmedAt.r0, beforeArmed)
    assert.equal(h.tailReadyAt.r0, TAIL_SEQS[0])
    assert.deepEqual({ v: h.tStat().v, f: h.tStat().f, m: h.tStat().m }, { v: 7, f: 7, m: 0 }, '守卫生效后仍保持真实就绪')
  } finally { h.stop() }
})

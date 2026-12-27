// 收卡门验收（2026-12-24 ui-sync-flow-ready；2026-12-26 两行卡口径）：真出货卡段 + 真尾巴模块函数 + 假桥/假时钟/假 DOM。
// 冷启动卡只有两行 .boot-step：行1「同步对话列表→已取回」、行2「同步最新消息→已取回 N 条消息」。
// 放行只认 visibleRowsReady（gR）：每个 bootVisible 行都有最新批（tFresh 不要求 full 或 tailSettled）即完成，
// gR 成立后约 350ms dwell 收卡；不再有四行 n/m、fillTotal、阶梯满格。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage, bootPocketRows, bootStepsMarkup } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(SHIPPED.match(/^const L=(\{.*\});/m)[1])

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
    `const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailPending=new Set(),tailFailed={},tailSettled={},sessionSummaries=SUMMARY_ROWS,lastMessageAt={};`,
    `let activeSession=null,tailRound=Promise.resolve();const noSyncIds=new Set(),serverUngroupedIds=[],expandedWsIds=new Set(['w']),revealedLists=new Map(),workspaces=[{workspaceId:'w',sessionIds:SUMMARY_ROWS.map(r=>r.sessionId)}];const ungroupedCards=()=>workspaces,cardTasks=(w,byId)=>w.sessionIds.map(id=>byId.get(id)).filter(Boolean),pinRank=()=>0,bootRangeCap=t=>t.length;`,
    extractFunction(SHIPPED, 'titleRowsOnScreen'),
    `const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at},saveTailBase=()=>{},tailBaseHas=()=>false,trimTo=p=>p;`,
    extractFunction(SHIPPED, 'contentBlocks'),
    extractFunction(SHIPPED, 'rowStampOf'), extractFunction(SHIPPED, 'lastMessageAtOf'), extractFunction(SHIPPED, 'eventSeq'),
    extractFunction(SHIPPED, 'visibleMessages'), extractFunction(SHIPPED, 'isMessageRow'), extractFunction(SHIPPED, 'messageKeys'),
    extractFunction(SHIPPED, 'turnKeyOf'), extractFunction(SHIPPED, 'stepKey'), extractFunction(SHIPPED, 'orderUserBubblesByTime'),
    extractFunction(SHIPPED, 'extractTail'), extractFunction(SHIPPED, 'tailPack'), extractFunction(SHIPPED, 'tailHave'),
    extractFunction(SHIPPED, 'absorbTail'), extractFunction(SHIPPED, 'applyBootTails'), extractFunction(SHIPPED, 'requestVisibleTails'),
    tailHelpers(SHIPPED),
    `applyBootTails(PRELOAD);lr=SUMMARY_ROWS.length;`,
    cardSource(),
    `return {ovFail,tS,ovSettle,bootMark,gKick,gD,tailCache,tailArmedAt,tailReadyAt,tailPending,tailFailed,tailSettled,requestVisibleTails,visibleRowsReady,tStat};`,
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
    12000, startListPoll, L, async () => ({ ok: true, json: async () => ({ ws: { items: [] }, sess: { items: rows }, team: { bots: [], rooms: [], mainBotIds: [] }, stageSummary: options.fastSummary || summary }) }),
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
    assert.deepEqual(h.steps.map((s) => s.cell.textContent), ['已取回', '已取回 10 条消息'], '首帧：行1 已取回；行2 进行中已取回 10 条消息')
    assert.equal(h.steps[0].row._done, true, '行 1 完成')
    assert.equal(h.steps[1].row._active, true, '行 2 唯一 is-active')
    assert.equal(h.steps.filter((s) => s.row._active).length, 1, '同一刻最多一行 is-active')
    const staticMarkup = bootStepsMarkup(true)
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
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行同格式、无 active')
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
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '84')], active: 0 }, '暖开放行帧同样两行')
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
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '84')], active: 0 }, '重试放行帧两行')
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
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '3')], active: 0 }, '放行帧两行同格式')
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
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行')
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
    assert.deepEqual(initial, ['已取回', '已取回 10 条消息'], '首帧：行1 已取回；行2 进行中已取回 10 条消息')
    assert.equal(h.tStat().m, 0)
    assert.equal(h.overlay.hidden, false, '完成后先留 350ms dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, false, '稳定定稿后仍在 dwell')
    h.tick(350)
    assert.equal(h.overlay.hidden, true, 'gR 成立并稳定 → dwell 后收卡')
    assert.deepEqual(h.releaseFrames[0], { rows: [L.received, L.receivedN.replace('{n}', '84')], active: 0 }, '放行帧两行')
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
    assert.deepEqual(snap(), [{ cls: 'is-done', text: '已取回', opacity: 0.6 }, { cls: 'is-active', text: '已取回 9 条消息', opacity: 1 }], '运行态出生：第一批预载 9 条已到，行1 已取回，行2 首次点亮写 9')
    record('birth')
    await start(h)
    await micro(40)
    let sn = record('first-batch-9')
    assert.deepEqual(sn[0], { cls: 'is-done', text: '已取回', opacity: 0.6 }, '行1 保持完成')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已取回 9 条消息', opacity: 1 }, '第一批到：仍是同一条 active 行，N 从 — 变 9')
    assert.equal(h.overlay.hidden, false, 's2 未到，不全成不收卡')
    for (const ms of [300, 300, 300, 5000]) h.tick(ms)
    sn = record('held-at-9')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已取回 9 条消息', opacity: 1 }, '拿着 9 等 s2：不回暗、不预先划完成、不冻结半截读数')
    assert.equal(h.overlay.hidden, false, '多轮计时也不把半齐当全成')
    assert.equal(h.releaseFrames.length, 0)
    releaseS2()
    await micro(80)
    sn = record('second-batch-11')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已取回 11 条消息', opacity: 1 }, '第二批 s2 到：同一 active 行原地把 N 9→11')
    assert.equal(h.overlay.hidden, false, '刚齐不立即划完成')
    h.tick(349)
    sn = record('confirm-349')
    assert.deepEqual(rowLine(sn), { cls: 'is-active', text: '已取回 11 条消息', opacity: 1 }, '349ms 稳确认期间仍是同一条 active')
    assert.equal(h.overlay.hidden, false)
    h.tick(1)
    sn = record('confirmed-350')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已取回 11 条消息', opacity: 0.6 }, '稳定 350ms 后行2 定稿一次')
    assert.equal(h.overlay.hidden, false, '定稿后仍有收卡前 dwell')
    h.tick(349)
    sn = record('dwell-349')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已取回 11 条消息', opacity: 0.6 }, 'dwell 期间不回 active、不再划线')
    assert.equal(h.overlay.hidden, false)
    h.tick(1)
    sn = record('hidden-700')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已取回 11 条消息', opacity: 0.6 }, '收卡帧仍是定稿完成态')
    assert.deepEqual(sn[0], { cls: 'is-done', text: '已取回', opacity: 0.6 })
    assert.equal(h.overlay.hidden, true, '稳定定稿 + dwell 合计 700ms 后收卡')
    assert.equal(h.releaseFrames.length, 1)
    assert.deepEqual(h.releaseFrames[0], { rows: ['已取回', '已取回 11 条消息'], active: 0 }, '放行帧唯一：两行完成、零 active')
    h.tick(5000)
    sn = record('after-release')
    assert.deepEqual(rowLine(sn), { cls: 'is-done', text: '已取回 11 条消息', opacity: 0.6 }, '收卡后不再写、不再动状态')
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
    assert.deepEqual(writes, ['已取回 9 条消息', '已取回 11 条消息'], '行2 文本仅两次写入：9 到 11；完成/收卡不重复改写')
    // 行1 运行态出生已完成（静态首帧亮态见首帧测试），此后始终完成不回头。
    const r1 = snaps.map((x) => x.row1)
    assert.deepEqual(r1.map((x) => x.cls), ['is-done', 'is-done', 'is-done', 'is-done', 'is-done', 'is-done', 'is-done', 'is-done', 'is-done'])
    assert.deepEqual(r1.map((x) => x.opacity), [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6, 0.6])
    assert.equal(snaps.findIndex((x) => x.hidden), snaps.length - 2, '直到收卡帧才首次 hidden，之前全程可见')
    assert.equal(snaps[snaps.length - 1].hidden, true)
  } finally { h.stop() }
})

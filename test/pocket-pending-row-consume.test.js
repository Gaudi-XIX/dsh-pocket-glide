// 2026-12-10 本卡（fix-pocket-pages-pending-row-consume）：桥侧算出的缺项账本今天过不了 JSON
// （sess.pending enumerable:false），页侧于是「读到什么都收卡」——宿主行回来了但缺 updatedAt 时
// 页面把这张过渡卡当成功收掉，缺行要等下一趟才补，补进来位置还不同（跳行）。
// 本文件钉两半：桥侧每趟 boot 都发可枚举的 sess.pendingIds（无缺项 []），页侧按条目核对后才收卡。
// tasks.md T3.1 的四组断言逐条落在这里。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'
import { mobilePageAssets } from '../lib/pages.js'
import { preFixBaseline } from './helpers/pre-fix-baseline.mjs'

const { js } = mobilePageAssets({ locale: 'zh' })

// ---- 桥侧 ------------------------------------------------------------------

function makeBridge({ workspaceSessions, rowsFor }) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.iconDataUri = null
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.botQuestionSeen = new Set()
  bridge.workspaceSnapshot = { items: [{ workspaceId: 'ws-a', sessionIds: workspaceSessions }] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async (force, options) => {
    const run = options && options.scope ? options.scope.runId : undefined
    const src = { run, at: Date.now(), origin: 'host' }
    return { ok: true, src, value: { items: rowsFor(src) } }
  }
  bridge.sessionListPeek = bridge.cachedSessionList
  bridge.invokeHarness = async () => ({ ok: false, error: 'not stubbed' })
  bridge.invokeBotEndpoint = async () => ({ ok: false, error: 'not stubbed' })
  return bridge
}

test('bridge: every boot payload carries an enumerable pendingIds — [] when nothing is missing', async () => {
  const bridge = makeBridge({ workspaceSessions: [], rowsFor: () => [] })
  const payload = await bridge.buildMobileBoot({ docFast: true })
  assert.ok(Object.keys(payload.sess).includes('pendingIds'), 'the key is enumerable so it survives JSON')
  assert.deepEqual(payload.sess.pendingIds, [], 'a clean trip sends [], not a missing key')
  const wire = JSON.parse(JSON.stringify(payload))
  assert.deepEqual(wire.sess.pendingIds, [], 'a clean trip still ships the empty ledger')
  assert.equal('runId' in wire.sess, false, 'runId stays in-process')
  assert.equal('pending' in wire.sess, false, 'the detailed pending stays in-process')
})

test('bridge: a row withheld for a missing field lands in pendingIds, deduped', async () => {
  const at = Date.now()
  const bridge = makeBridge({
    workspaceSessions: ['complete', 'incomplete'],
    // 'incomplete' 的宿主行回来了但缺 updatedAt —— 正是 BOOT_ROW_NEED 剔掉的那一行。
    rowsFor: (src) => [
      { sessionId: 'complete', updatedAt: at, projections: { asOfSeq: 1 }, src },
      { sessionId: 'incomplete', running: true, projections: { asOfSeq: 1 }, src },
    ],
  })
  // 置顶行不过 24h 窗口（bootRangeCap:371 对 pinned 直接计数），于是留在首帧行集里被审核剔掉。
  bridge.workspaceSnapshot.pinnedSessionIds = ['incomplete']
  const payload = await bridge.buildMobileBoot({ docFast: true })
  assert.deepEqual(payload.sess.items.map((row) => row.sessionId), ['complete'], 'the incomplete row is withheld')
  assert.deepEqual(payload.sess.pendingIds, ['incomplete'], 'the withheld id is the ledger the page reads')
  const wire = JSON.parse(JSON.stringify(payload))
  assert.deepEqual(wire.sess.pendingIds, ['incomplete'], 'the ledger reaches the wire')
  assert.equal('pending' in wire.sess, false, 'the detailed pending does not')

  const dupe = makeBridge({ workspaceSessions: [], rowsFor: () => [] })
  dupe.bootAudit = () => ({ items: [], missing: [
    { sessionId: 'dup', field: 'updatedAt' },
    { sessionId: 'dup', field: 'projections' },
  ] })
  const dupePayload = await dupe.buildMobileBoot({ docFast: true })
  assert.deepEqual(dupePayload.sess.pendingIds, ['dup'], 'the ledger is deduped by sessionId')
})

// ---- 页侧 ------------------------------------------------------------------

// 页面脚本是单一模板字面量，helper 与两条复流判据都是单行 const；按锚点整行切出来跑真身。
function shippedLine(anchor) {
  const at = js.indexOf(anchor)
  assert.notEqual(at, -1, anchor + ' must be in the shipped script')
  return js.slice(at, js.indexOf('\n', at))
}

const HELPER = shippedLine('const ovPendBlk=')
const ENTER = shippedLine('const ovEnter=')
const SETTLE = shippedLine('const ovPendingSettle=')
const PICK_LEG_START = 'const p=typeof ovPendBlk'
const PICK_LEG_END = 'const ovReady='

function sliceBetween(startAnchor, endAnchor) {
  const at = js.indexOf(startAnchor)
  assert.notEqual(at, -1, startAnchor + ' must be in the shipped script')
  const end = js.indexOf(endAnchor, at)
  assert.notEqual(end, -1, endAnchor + ' must follow it')
  return js.slice(at, end)
}

const row = (sessionId) => ({ sessionId, updatedAt: 1000 })

// 两条复流判据（ovEnter / ovPendingSettle）的沙箱：只注入它们读到的同作用域变量。
function gateSandbox({ ids, rows, qp = true }) {
  const body = [
    'var bootOv={hidden:false};',
    'var bootPollTimer=null;',
    'var bootPollStop=function(){bootPollTimer=null};',
    'var ovStopSlow=function(){};',
    'var ovLadder=null;',
    'var qp=' + qp + ';',
    'var ovPendIds=' + JSON.stringify(ids) + ';',
    'var sessionSummaries=' + JSON.stringify(rows) + ';',
    HELPER,
    ENTER,
    SETTLE,
    'return {ovPendBlk:ovPendBlk,ovEnter:ovEnter,ovPendingSettle:ovPendingSettle,' +
      'setIds:function(v){ovPendIds=v},setQp:function(v){qp=v},hidden:function(){return bootOv.hidden}};',
  ].join('\n')
  return new Function('document', body)({ querySelectorAll: () => [] })
}

test('page: the settle/enter gates hold the card while a pending id has no row', () => {
  for (const settle of [true, false]) {
    const page = gateSandbox({ ids: ['missing'], rows: [row('present')] })
    const gate = settle ? page.ovPendingSettle : page.ovEnter
    gate()
    assert.equal(page.hidden(), false, (settle ? 'ovPendingSettle' : 'ovEnter') + ' must not dismiss a card with a missing row')
    page.setIds([])
    gate()
    assert.equal(page.hidden(), true, 'the same gate opens once the ledger is empty')
  }
  const withRows = gateSandbox({ ids: ['missing'], rows: [row('missing')] })
  withRows.ovPendingSettle()
  assert.equal(withRows.hidden(), true, 'a row that is present settles the trip')
})

test('page: an empty ledger (the [] payload) dismisses the card and a payload without rows blocks it', () => {
  const page = gateSandbox({ ids: [], rows: [] })
  assert.equal(page.ovPendBlk({ sess: { pendingIds: [], items: [] } }), false, '[] means nothing is owed')
  assert.equal(page.ovPendBlk({ sess: { pendingIds: ['x'], items: [row('x')] } }), false, 'the payload rows are the ones that count')
  assert.equal(page.ovPendBlk({ sess: { pendingIds: ['x'], items: [] } }), true, 'a payload ledger with no matching row blocks')
  page.ovPendingSettle()
  assert.equal(page.hidden(), true, 'the [] payload is a real exit')
})

test('page: only an array payload replaces the ledger — a notModified answer keeps it', () => {
  const decls = [
    'let archivedSessionIds=[],hiddenWsListed=false,serverUngroupedIds=null,pendingCreatedSessions=[];',
    'let sessionSummaries=[],workspaces=[],pinnedSessionIds=[],bootListPartial=false,subagentRowsByParent=[];',
    'let bootSettings=null,busyEnter="queue",performanceUsage="detailed",teamState=null,ih=false;',
    'let activeSession=null,subagentView=null,pendingQuestion=null,ovPendIds=[];',
    'const expandedWsIds=new Set();',
    'const noSyncWsIds=new Set();',
    'const L={ungrouped:"Ungrouped"};',
    'function botStage(){return []}',
    'function setListFingerprint(){}',
    'function setConnectionMode(){}',
    'function splitSubagentRows(){return []}',
    'function projectSessionRows(items){return items||[]}',
    'function renderSubagentBar(){}',
    'function syncPendingQuestion(){}',
    'function applyBootTails(){}',
    'function applyPendingCreatedSessions(){return []}',
  ].join('\n')
  const extract = (name) => {
    const at = js.indexOf('function ' + name + '(')
    assert.notEqual(at, -1, name + ' must be in the shipped script')
    let depth = 0
    for (let i = js.indexOf('{', at); i < js.length; i += 1) {
      if (js[i] === '{') depth += 1
      else if (js[i] === '}') {
        depth -= 1
        if (depth === 0) return js.slice(at, i + 1)
      }
    }
    throw new Error('unbalanced braces after ' + name)
  }
  const body = decls + '\n' + extract('applyBootData') + '\n' +
    'return {applyBootData:function(b){applyBootData(b)},ids:function(){return ovPendIds}};'
  const page = new Function(body)()

  page.applyBootData({ sess: { pendingIds: ['a'] } })
  assert.deepEqual(page.ids(), ['a'], 'an array payload replaces the ledger wholesale')
  page.applyBootData({ sess: { notModified: true } })
  assert.deepEqual(page.ids(), ['a'], 'a notModified answer carries no key and must not zero the ledger')
  page.applyBootData({ sess: { pendingIds: [] } })
  assert.deepEqual(page.ids(), [], 'only the [] payload clears it')
  const source = ['b', 'c']
  page.applyBootData({ sess: { pendingIds: source } })
  source.push('late')
  assert.deepEqual(page.ids(), ['b', 'c'], 'the ledger is a copy, not the caller array')
})

const LEG_HEAD = [
  'var bootOv={hidden:false};',
  'var bootPollTimer=null,bootPollStop=function(){bootPollTimer=null};',
  'var ovStopSlow=function(){},ovSlowMark=function(){},ovSlowTimer=null,RPC_TIMEOUT_MS=12000;',
  'var ovLadder=null,qy=false,qp=false,ovState=[-1,-1,-1,-1,-1],wk=[{},{},{},{},{}];',
  'var ovData=function(){},ovPaint=function(){},ovNumbers=function(){return true},bootSummary=null;',
  'var ladderRun=function(){return {halt:function(){},settleLast:function(){}}};',
  'var setTimeout=function(){return 1},clearTimeout=function(){};',
  'var fetch=function(){return new Promise(function(){})};',
  'var window={addEventListener:function(){},__POCKET_BOOT_STATE__:"syncing"};',
  'var document={querySelectorAll:function(){return []}};',
  'var $=function(){return null};',
  'var L={syncingMessages:"",hostStarting:"",slowSyncing:"",coldReturn:[]};',
  'var syncRowClock=function(){},refreshUnreadBadges=function(){};',
].join('\n')

function legSandbox({ ids, rows, ovSummary, cachedBoot, inHand }) {
  const body = [
    LEG_HEAD,
    'var ovPendIds=' + JSON.stringify(ids) + ';',
    'var sessionSummaries=' + JSON.stringify(rows) + ';',
    HELPER,
    'var ovSummary=' + JSON.stringify(ovSummary) + ';',
    'var boot={};',
    'var cachedBoot=' + JSON.stringify(cachedBoot) + ';',
    'var ovInHand=function(){return ' + (inHand === true) + '};',
    sliceBetween(PICK_LEG_START, PICK_LEG_END),
    'return {qy:function(){return qy},qp:function(){return qp},hidden:function(){return bootOv.hidden}};',
  ].join('\n')
  return new Function('document', 'window', 'fetch', body)({ querySelectorAll: () => [] }, { addEventListener() {}, __POCKET_BOOT_STATE__: 'syncing' }, () => new Promise(() => {}))
}

const FULL = { ready: true, workspaces: 1, sessions: 2, messages: 3, bots: 1, botSessions: 1, rooms: 0, syncReady: true }

test('page: a pending trip never enters the one-shot ladder leg (qy) — it waits on the reflowing leg (qp)', () => {
  const pending = legSandbox({ ids: ['missing'], rows: [row('present')], ovSummary: FULL, cachedBoot: null, inHand: false })
  assert.equal(pending.qy(), false, 'the ladder leg is one shot: onDone cannot be re-run, so it must be skipped')
  assert.equal(pending.qp(), true, 'a pending trip falls to the leg that has its own fast reconcile')
  assert.equal(pending.hidden(), false, 'and the card stays up')

  const warmOpen = legSandbox({ ids: ['missing'], rows: [row('present')], ovSummary: FULL, cachedBoot: FULL, inHand: true })
  assert.equal(warmOpen.hidden(), false, 'a warm open with a pending id does not dismiss the card')
  assert.equal(warmOpen.qp(), true, 'it falls to the reflowing leg instead')

  const settled = legSandbox({ ids: ['missing'], rows: [row('missing')], ovSummary: FULL, cachedBoot: null, inHand: false })
  assert.equal(settled.qy(), true, 'rows in hand take the ladder leg')
  assert.equal(settled.qp(), false, 'and not the waiting leg')

  const clean = legSandbox({ ids: [], rows: [], ovSummary: FULL, cachedBoot: FULL, inHand: true })
  assert.equal(clean.hidden(), true, 'the warm-open dismiss is untouched when nothing is owed')
})

test('red-first: the immutable pre-fix commit dismisses the card, the shipped script does not', (t) => {
  const BASE_SHA = '2471985'
  const beforePages = preFixBaseline(BASE_SHA, 'lib/pages.js')
  const beforeBridge = preFixBaseline(BASE_SHA, 'lib/bridge.js')
  if (!beforePages || !beforeBridge) return t.skip('baseline ' + BASE_SHA + ' is not in this history')
  assert.equal(beforeBridge.includes("'pendingIds'"), false, 'the baseline bridge has no wire ledger')
  assert.equal(beforePages.includes('ovPendIds'), false, 'the baseline page has no ledger to check')
  const at = beforePages.indexOf('const ovPendingSettle=')
  assert.notEqual(at, -1, 'the baseline settle gate is present')
  const oldSettle = beforePages.slice(at, beforePages.indexOf('\n', at))
  const body = [
    'var bootOv={hidden:false},bootPollTimer=null,ovLadder=null,qp=true;',
    'var bootPollStop=function(){bootPollTimer=null},ovStopSlow=function(){};',
    oldSettle,
    'ovPendingSettle();return {hidden:function(){return bootOv.hidden}};',
  ].join('\n')
  const oldPage = new Function('document', body)({ querySelectorAll: () => [] })
  assert.equal(oldPage.hidden(), true, 'red: ' + BASE_SHA + ' settles an unfilled ledger')
  const shipped = gateSandbox({ ids: ['missing'], rows: [] })
  shipped.ovPendingSettle()
  assert.equal(shipped.hidden(), false, 'green: the shipped gate holds the same ledger')
})

test('page: without the helper in scope both reflow gates behave exactly as before', () => {
  const body = [
    'var bootOv={hidden:false},bootPollTimer=null,ovLadder=null,qp=true;',
    'var bootPollStop=function(){},ovStopSlow=function(){};',
    ENTER,
    SETTLE,
    'return {ovEnter:ovEnter,ovPendingSettle:ovPendingSettle,hidden:function(){return bootOv.hidden}};',
  ].join('\n')
  const page = new Function('document', body)({ querySelectorAll: () => [] })
  page.ovEnter()
  assert.equal(page.hidden(), true, 'the typeof fallback keeps the old enter path')
  page.ovEnter()
  page.ovPendingSettle()
  assert.equal(page.hidden(), true, 'and the old settle path')
})

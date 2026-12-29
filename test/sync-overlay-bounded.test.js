// 会话内同步遮罩 #syncOverlay 的有界失败态与打开判定诊断（判据 2026-12-24）。
// 页面脚本是模板字面量里的纯文本，照本仓惯例从出货 js 切出真函数，在受控假 DOM、
// 假计时器与假桥上执行；断言读的是真函数的行为，不是另写一份替身。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const js = mobilePageAssets({ locale: 'zh' }).js
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])

function extractFunction(source, name) {
  let start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  if (source.slice(start - 6, start) === 'async ') start -= 6
  let i = start + (source.slice(start, start + 6) === 'async ' ? 6 : 0) + `function ${name}(`.length
  let paren = 1
  let quote = ''
  while (i < source.length) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') { i += 2; continue }
      if (ch === quote) quote = ''
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '(') paren += 1
    else if (ch === ')') {
      paren -= 1
      if (paren === 0) break
    }
    i += 1
  }
  i += 1
  assert.equal(source[i], '{', `${name}'s body must start after its paren list`)
  let depth = 0
  let bodyQuote = ''
  const regexAllowedAfter = new Set(['=', '(', ',', ':', '[', '!', '&', '|', '?', '{', ';', '+'])
  for (; i < source.length; i += 1) {
    const ch = source[i]
    if (bodyQuote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === bodyQuote) bodyQuote = ''
      continue
    }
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
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`${name}: unbalanced body`)
}

const RELOAD_START = 'function retryTranscriptLoad(){'
const RELOAD_END = 'armSkeletonWatchdog(activeSession);void loadHistory(true,true)}'
const reloadAt = js.indexOf(RELOAD_START)
const reloadEndAt = js.indexOf(RELOAD_END, reloadAt)
assert.notEqual(reloadAt, -1, 'the retryTranscriptLoad body must exist')
assert.notEqual(reloadEndAt, -1, 'the retryTranscriptLoad body must keep its shipped tail')
const RELOAD_BRANCH = js.slice(reloadAt, reloadEndAt + RELOAD_END.length)
assert.ok(RELOAD_BRANCH.includes("clearTransientError('chatError');importantErrorActive=false;lastTranscriptErr=null;"))

const msg = (text, seq) => ({ seq, role: 'user', blocks: [{ kind: 'text', text }], text })

class FakeEl {
  constructor(id) {
    this.id = id
    this._html = String()
    this._hidden = false
    this.everShown = false
    this.textContent = ''
    this.scrollTop = 0
    this.scrollHeight = 120
    this.scrollWidth = 0
    this.clientHeight = 400
    this.clientWidth = 400
    this.dataset = {}
    this.style = { setProperty() {} }
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false }
  }
  get innerHTML() { return this._html }
  set innerHTML(value) {
    this._html = String(value)
    this._panels = {}
    for (const m of this._html.matchAll(/<div data-chat-panel="(\w+)"( hidden)?>/g)) this._panels[m[1]] = !!m[2]
  }
  get hidden() { return this._hidden }
  set hidden(value) {
    this._hidden = Boolean(value)
    if (!this._hidden && this.trackShow) this.everShown = true
  }
  querySelector(selector) { return queryFake(this, selector) }
  querySelectorAll(selector) {
    if (selector !== '[data-chat-panel]') return []
    const el = this
    return Object.keys(el._panels || {}).map((name) => ({
      getAttribute: (k) => (k === 'data-chat-panel' ? name : null),
      get hidden() { return el._panels[name] },
      set hidden(v) { el._panels[name] = Boolean(v) },
    }))
  }
  addEventListener() {}
  removeEventListener() {}
  getBoundingClientRect() { return { top: 0, bottom: 0 } }
  contains() { return false }
}

function hasMessageNode(el) {
  const tags = el._html.match(/<div[^>]*class="[^"]*"[^>]*>/g) || []
  return tags.some((tag) => /\bmessage\b/.test(tag) && !/earlier-msg/.test(tag))
}

function queryFake(el, selector) {
  if (selector === '#chatSyncTitle') {
    const m = el._html.match(/<h1 id="chatSyncTitle">([^<]*)<\/h1>/)
    if (!m) return null
    return {
      get textContent() { return (el._html.match(/<h1 id="chatSyncTitle">([^<]*)<\/h1>/) || [])[1] || '' },
      set textContent(v) { el._html = el._html.replace(/<h1 id="chatSyncTitle">[^<]*<\/h1>/, '<h1 id="chatSyncTitle">' + String(v) + '</h1>') },
    }
  }
  if (selector === '.message:not(.earlier-msg)' || selector === '.message') {
    return hasMessageNode(el) ? { node: true } : null
  }
  if (selector === '.boot-step-label') {
    const m = el._html.match(/<span class="boot-step-label">([^<]*)<\/span>/)
    if (!m) return null
    return {
      get textContent() {
        const now = el._html.match(/<span class="boot-step-label">([^<]*)<\/span>/)
        return now ? now[1] : ''
      },
      set textContent(value) {
        el._html = el._html.replace(
          /<span class="boot-step-label">[^<]*<\/span>/,
          `<span class="boot-step-label">${String(value)}</span>`,
        )
      },
    }
  }
  if (selector === '.loading-failed') return el._html.includes('class="loading-failed"') ? { node: true } : null
  if (selector === '[data-reload]') return el._html.includes('data-reload=') ? { node: true } : null
  if (selector === '.older-row') return el._html.includes('class="older-row"') ? { node: true } : null
  return null
}

function fakeTimers() {
  const list = []
  const delays = []
  let now = 0
  let seq = 0
  const setTimeout = (fn, ms = 0) => {
    seq += 1
    list.push({ id: seq, at: now + ms, fn, done: false, cancelled: false })
    delays.push(ms)
    return seq
  }
  const clearTimeout = (id) => {
    const timer = list.find((entry) => entry.id === id)
    if (timer) timer.cancelled = true
  }
  const advance = (ms) => {
    const target = now + ms
    for (;;) {
      const due = list
        .filter((timer) => !timer.done && !timer.cancelled && timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      due.done = true
      now = due.at
      due.fn()
    }
    now = target
  }
  return {
    setTimeout,
    clearTimeout,
    advance,
    pending: () => list.filter((t) => !t.done && !t.cancelled).length,
    delays,
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

function createBridge(options = {}) {
  const calls = []
  const historyEntries = []
  const tailEntries = []
  const pendingHistory = new Set()
  const pendingTails = new Set()
  let maxPendingHistory = 0
  let maxPendingTails = 0

  function deferred() {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }

  function tracked(entry, raw, pending, kind) {
    const p = raw.then(
      (value) => { pending.delete(entry); return value },
      (error) => { pending.delete(entry); throw error },
    )
    entry.promise = p
    pending.add(entry)
    if (kind === 'history' && pending.size > maxPendingHistory) maxPendingHistory = pending.size
    if (kind === 'tails' && pending.size > maxPendingTails) maxPendingTails = pending.size
    return p
  }

  function rpc(method, payload = {}) {
    calls.push({ method, payload: JSON.parse(JSON.stringify(payload)) })
    if (method === 'session.history') {
      const entry = { payload, deferred: deferred() }
      historyEntries.push(entry)
      return tracked(entry, entry.deferred.promise, pendingHistory, 'history')
    }
    if (method === 'session.tails') {
      if (options.tailsPending) {
        const entry = { payload, deferred: deferred() }
        tailEntries.push(entry)
        return tracked(entry, entry.deferred.promise, pendingTails, 'tails')
      }
      return Promise.resolve({ tails: {} })
    }
    if (method === 'interaction.pending') return Promise.resolve(null)
    if (method === 'bot.team') return Promise.resolve(null)
    return Promise.resolve(null)
  }

  return {
    rpc,
    calls,
    historyEntries,
    tailEntries,
    pendingHistory,
    pendingTails,
    get maxPendingHistory() { return maxPendingHistory },
    get maxPendingTails() { return maxPendingTails },
    totalCalls: () => calls.length,
    callsOf: (method) => calls.filter((c) => c.method === method),
    resolveHistory(index, value) { historyEntries[index].deferred.resolve(value) },
    rejectHistory(index, error) { historyEntries[index].deferred.reject(error) },
    resolveTails(index, value) { tailEntries[index].deferred.resolve(value) },
  }
}

const REAL_FUNCTIONS = [
  'esc', 'eventSeq', 'mergeEntries', 'windowEvents', 'rowStampOf',
  'transcriptHasContent', 'contentUp', 'odSet',
  'bootStepsMarkup', 'syncOverlayHtml', 'setChatSyncState', 'showSyncOverlay', 'hideSyncOverlay', 'hideOverlayIfContent', 'showSyncOverlayFor',
  'clearTranscript', 'showTranscriptRetry', 'retryTranscriptLoad', 'transcriptSlotLabel',
  'paintMessages', 'paintInstantHistory', 'paintInstantSession',
  'clearSkeletonWatchdog', 'armSkeletonWatchdog',
  'openSession', 'loadHistory', 'lhJob', 'tFresh',
].map((name) => extractFunction(js, name)).join('\n')

const SANDBOX_SRC = `
  const $ = (id) => els[id] || null
  const chatSyncRows=()=>{}
  const startTurnStatusTimer=()=>{},stopTurnStatusTimer=()=>{}
  let activeSession=null, poll=null, streamConnected=false, streamEvents=[], olderEvents=[], streamProjections={}
  let streamRevision=0, streamSnapshotReady=opts.streamSnapshotReady||Promise.resolve(true)
  let openPrefetch=null, openSeq=0, kr=0, transcriptOwner=null, od=null
  let lastTranscriptErr=null, importantErrorActive=false, lastHistoryKey=''
  let sessionBlank=true, agentRunning=false, pendingQuestion=null, currentTodos=[], todoExpanded=false
  let followStream=true, skipAnchorOnce=false, pr=null, transcriptAnchor=null
  let sessionSummaries=[], tailCache=new Map(), tailArmedAt={}, tailReadyAt={}
  let tailPending=new Set(), tailFailed={}, tailSettled={}, tailCover=new Set()
  let teamState=null, teamReadAt=Date.now(), idlePollMs=3000
  let subagentView=null, subagentCatalog=null, subagentExpanded=false, composerDrafts=[]
  let currentPreset=null, olderHasMore=false, olderBusy=false, olderRunBusy=false, olderExhausted=false, streamTrimmed=false
  let hJob=null, hKey=null, connectionMode=opts.connectionMode||'lan', clearCalls=0
  let cg=null
  const STREAM_EVENTS_CAP=2000,HISTORY_POLL_IDLE_MS=3000,HISTORY_POLL_IDLE_CAP_MS=5000
  const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000
  const L=${JSON.stringify(L)}
  const history={pushState(){},replaceState(){}}
  const partShown={add(){}}
  function sessionOwnership(){return {kind:'ok'}}
  function agentPresetOf(){return null}
  function stopListPoll(){}
  function closeSessionStream(){}
  function resetEarlierParts(){}
  function closeSessionSettings(){}
  function resetOptimisticMessages(){}
  function resumeSend(){}
  function syncPendingQuestion(){}
  function aj(){}
  function stopSubagentTicker(){}
  function renderSubagentBar(){}
  function fetchProjectionsNow(){return Promise.resolve()}
  function openRealtime(){}
  function refreshSubagentRowsIfNeeded(){}
  function startEarlierParts(){}
  function ensureTranscriptFilled(){}
  function schedulePoll(){}
  function markStreamSnapshot(){}
  function clearTransientError(){clearCalls+=1}
  function isNearBottom(){return true}
  function tailScrollTop(){return 0}
  function programmaticScroll(){}
  function probeMark(){}
  function settleTailStick(){}
  function syncScrollAnchors(){}
  function noteSessionOpened(){}
  function olderButtonHtml(){return ''}
  function earlierPartsHtml(){return ''}
  function renderMessage(m){const text=(m.blocks||[]).map((b)=>b.text||'').join('');return '<div class="message '+m.role+'">'+esc(text)+'</div>'}
  function visibleMessages(events){return events.filter((e)=>e&&typeof e.role==='string').map((e)=>({role:e.role,blocks:e.blocks||[{kind:'text',text:e.text||''}],_seq:e.seq}))}
  function messagesWithOptimistic(d){return d.slice()}
  function updateRunning(){}
  function tvp(){return false}
  function updateTodos(){}
  function updateGoal(){}
  function updateQueue(){}
  function updateSubagents(){}
  function syncSettingsControls(){}
  function showSessionModel(){}
  function modelSelectionOf(){return null}
  // 本夹具只验遮罩与打开判定；满屏判据（qj 实量）与到最早证明由
  // test/pocket-open-full-screen.test.js 用真 measureRows 押。
  function transcriptFilled(){return true}
  function screenFull(){return true}
  function tailTopProven(){return true}
  function absorbTail(){return 0}
  function tailHave(){return []}
  function rpc(method,payload){return bridge.rpc(method,payload)}
  function applyHistory(value,pending,initial){if(pending!==undefined)syncPendingQuestion(pending);const events=Array.isArray(value&&value.events)?value.events:[];if(events.length)streamEvents=mergeEntries(streamEvents.concat(events));if(activeSession)paintInstantHistory(windowEvents(),streamProjections)}
  ${REAL_FUNCTIONS}
  function clickReload(e){retryTranscriptLoad()}
  function seed(cfg={}){
    sessionSummaries=cfg.summaries||[]
    tailCache.clear()
    for(const [id,entry] of cfg.tailCache||[])tailCache.set(id,entry)
    for(const key of Object.keys(tailReadyAt))delete tailReadyAt[key]
    for(const key of Object.keys(tailArmedAt))delete tailArmedAt[key]
    Object.assign(tailReadyAt,cfg.tailReadyAt||{})
    Object.assign(tailArmedAt,cfg.tailReadyAt||{})
    if(cfg.connectionMode)connectionMode=cfg.connectionMode
    if(cfg.streamEvents)streamEvents=cfg.streamEvents
  }
  return {
    L, openSession, paintMessages, showSyncOverlayFor, showSyncOverlay, hideSyncOverlay,
    contentUp, transcriptHasContent, transcriptSlotLabel, armSkeletonWatchdog, clearSkeletonWatchdog,
    loadHistory, clickReload, seed, els, bridge,
    setTranscriptOwner(v){transcriptOwner=v},
    setStreamEvents(v){streamEvents=v},
    getState(){return {activeSession,transcriptOwner,streamEvents,sessionBlank,kr,hJob,hKey,lastTranscriptErr,streamRevision,clearCalls}},
  }
`

function createSandbox(options = {}) {
  const timers = fakeTimers()
  const beacons = []
  const bridge = createBridge(options.bridge)
  const els = {
    messages: new FakeEl('messages'),
    syncOverlay: new FakeEl('syncOverlay'),
    sessionsView: new FakeEl('sessionsView'),
    chatView: new FakeEl('chatView'),
    subagentNote: new FakeEl('subagentNote'),
  }
  els.syncOverlay.hidden = true
  els.syncOverlay.trackShow = true
  const document = {
    hidden: false,
    body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} },
  }
  const navigator = {
    sendBeacon(url, body) {
      beacons.push({ url, body: String(body) })
      return true
    },
  }
  const factory = new Function('els', 'document', 'navigator', 'setTimeout', 'clearTimeout', 'bridge', 'opts', SANDBOX_SRC)
  const api = factory(els, document, navigator, timers.setTimeout, timers.clearTimeout, bridge, options)
  api.timers = timers
  api.beacons = beacons
  api.openDecisions = () => beacons
    .map((b) => { try { return JSON.parse(b.body) } catch { return null } })
    .filter((b) => b && b.tag === 'openDecision')
    .map((b) => b.detail)
  return api
}

const SUMMARY = { sessionId: 's1', blank: false, projections: { asOfSeq: 11 }, updatedAt: 11 }
const visiblePanel = (sb) => Object.entries(sb.els.syncOverlay._panels || {}).find(([, hidden]) => !hidden)?.[0]

test('验收1 快路径：新鲜包直达，零 RPC、遮罩始终隐藏，reason=painted_first outcome=painted_first', async () => {
  const sb = createSandbox()
  sb.seed({
    summaries: [SUMMARY],
    tailCache: [['s1', { filled: true, pack: [msg('首屏直达', 11)] }]],
    tailReadyAt: { s1: 11 },
  })
  await sb.openSession('s1', 'one')
  await flushMicrotasks()
  const state = sb.getState()
  assert.equal(state.activeSession, 's1')
  assert.equal(state.transcriptOwner, 's1')
  assert.match(sb.els.messages.innerHTML, /首屏直达/, 'the pooled packet is painted on the first frame')
  assert.equal(sb.els.syncOverlay.hidden, true, '#syncOverlay stays hidden')
  assert.equal(sb.els.syncOverlay.everShown, false, 'the overlay is never revealed on the fast path')
  assert.equal(sb.els.syncOverlay.innerHTML, '', 'the overlay copy is never injected')
  assert.equal(sb.bridge.totalCalls(), 0, 'zero RPCs: no session.tails, no session.history, no interaction.pending')
  const records = sb.openDecisions()
  assert.equal(records.length, 1, 'one openDecision record')
  assert.deepEqual(records[0], {
    sessionId: 's1',
    poolHit: true,
    poolFresh: true,
    poolStamp: 11,
    tailReadyAt: 11,
    packEvents: 1,
    painted: true,
    reason: 'painted_first',
    outcome: 'painted_first',
  })
})

async function runOpenCase({ poolHit, pack, tailReadyAt }) {
  const sb = createSandbox()
  sb.seed({
    summaries: [SUMMARY],
    tailCache: poolHit ? [['s1', { filled: true, pack }]] : [],
    tailReadyAt,
  })
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  await opened
  await flushMicrotasks()
  return sb
}

test('验收2 无命中：不拉 history 不补齐；遮罩显示过并收起，无 openDecision', async () => {
  const sb = await runOpenCase({ poolHit: false, pack: [], tailReadyAt: {} })
  assert.equal(sb.bridge.pendingHistory.size, 0, '打开对话不再为凑屏拉 session.history')
  assert.equal(sb.bridge.callsOf('session.history').length, 0, '零 session.history')
  assert.equal(sb.bridge.callsOf('session.tails').length, 0, 'no pool hit means no tail delta call')
  assert.equal(sb.els.syncOverlay.everShown, true, 'an unpainted entry shows the overlay while waiting')
  assert.equal(sb.els.syncOverlay.hidden, true, 'the overlay is hidden as soon as content lands')
  assert.equal(sb.openDecisions().length, 0, '没画出消息就没有 openDecision')
})

test('验收2 stamp 失配：先画缓存再后台更新，不弹同步遮罩；reason=painted_from_cache', async () => {
  const sb = await runOpenCase({ poolHit: true, pack: [msg('旧包内容', 5)], tailReadyAt: { s1: 10 } })
  assert.match(sb.els.messages.innerHTML, /旧包内容/, '缓存旧包先画上屏，不等增量')
  assert.equal(sb.els.syncOverlay.hidden, true, 'the overlay stays hidden')
  assert.equal(sb.els.syncOverlay.everShown, false, '缓存有消息就不弹统一同步页')
  assert.equal(sb.bridge.callsOf('session.history').length, 0, '不再为凑屏拉 session.history')
  assert.equal(sb.bridge.callsOf('session.tails').length, 1, '后台发一次 session.tails 更新最新批')
  const records = sb.openDecisions()
  assert.equal(records.length, 1, 'one openDecision record')
  const record = records[0]
  assert.equal(record.reason, 'painted_from_cache')
  assert.equal(record.outcome, 'painted_from_cache')
  assert.equal(record.painted, true)
  assert.equal(record.poolHit, true)
  assert.equal(record.poolFresh, false)
  assert.equal(record.poolStamp, 11)
  assert.equal(record.tailReadyAt, 10)
  assert.equal(record.packEvents, 1)
})

test('验收2 包内仅系统记录：画不出消息、无 openDecision；不拉 history，遮罩收起', async () => {
  const sb = await runOpenCase({ poolHit: true, pack: [{ seq: 9, system: true }], tailReadyAt: { s1: 11 } })
  assert.equal(sb.els.messages.querySelector('.message:not(.earlier-msg)'), null, '系统记录画不出消息')
  assert.equal(sb.bridge.callsOf('session.history').length, 0, '不再为凑屏拉 session.history')
  assert.equal(sb.els.syncOverlay.hidden, true, 'the overlay is hidden')
  assert.equal(sb.openDecisions().length, 0, '没画出消息就没有 openDecision')
  assert.equal(sb.bridge.callsOf('session.tails').length, 1, 'poolHit 时仍会发一次 session.tails 取增量')
})

test('验收3 上屏后同会话重入：遮罩已收起，15/20 秒阶梯不覆盖消息', async () => {
  const sb = createSandbox({ bridge: { tailsPending: true }, streamSnapshotReady: new Promise(() => {}) })
  sb.seed({
    summaries: [SUMMARY],
    tailCache: [['s1', { filled: true, pack: [msg('陈旧包', 5)] }]],
    tailReadyAt: { s1: 10 },
  })
  const first = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, true, 'stale cached pack paints immediately')
  assert.match(sb.els.messages.innerHTML, /陈旧包/, 'cached content lands while tails hang')

  sb.paintMessages(sb.els.messages, [{ role: 'user', blocks: [{ kind: 'text', text: '首屏消息' }] }], { sticky: false, sideEffects: true })
  assert.equal(sb.els.syncOverlay.hidden, true, 'the paint itself takes the overlay down immediately')
  assert.equal(sb.getState().transcriptOwner, 's1')
  let paintedHtml = sb.els.messages.innerHTML
  assert.match(paintedHtml, /首屏消息/)

  const second = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, true, 're-entry never re-covers painted content')
  assert.equal(sb.getState().transcriptOwner, 's1')
  assert.match(sb.els.messages.innerHTML, /首屏消息|陈旧包/, 're-entry keeps cached content on screen')
  paintedHtml = sb.els.messages.innerHTML

  sb.timers.advance(15000)
  await flushMicrotasks()
  sb.timers.advance(5000)
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, true, 'the ladder never reopens the overlay')
  assert.equal(sb.els.messages.innerHTML, paintedHtml, '15s/20s ladder never overwrites painted messages')
  assert.equal(sb.els.messages.innerHTML.includes('loading-failed'), false, 'no retry block over content')
  assert.equal(sb.els.messages.innerHTML.includes('boot-step-label'), false, 'no wait label written into #messages')
  assert.equal(sb.timers.pending(), 0, 'the watchdog stops on the first beat after content is present')
  // Both opens are still awaiting the never-returning tail delta; release nothing, they own no timers.
  void first
  void second
})

test('验收3 transcriptHasContent 为真且 owner 不同：showSyncOverlayFor 不重显遮罩', async () => {
  const sb = createSandbox()
  sb.seed({ summaries: [SUMMARY], tailCache: [], tailReadyAt: {} })
  sb.setTranscriptOwner('other-session')
  sb.setStreamEvents([msg('已有内容', 30)])
  sb.els.syncOverlay.innerHTML = String()
  sb.els.syncOverlay.hidden = true
  // activeSession is set by the shipped openSession entry; content is already present when it runs.
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.transcriptHasContent(), true)
  void opened
  sb.setTranscriptOwner('other-session')
  sb.els.syncOverlay.hidden = true
  sb.els.syncOverlay.innerHTML = String()
  sb.showSyncOverlayFor('s1')
  assert.equal(sb.els.syncOverlay.hidden, true, 'content present: showSyncOverlayFor must not re-show the overlay')
  assert.equal(sb.els.syncOverlay.innerHTML, '', 'the overlay copy is not injected either')
})

async function runTimeoutCase(options = {}) {
  const sb = createSandbox({ bridge: { tailsPending: true }, connectionMode: options.connectionMode || 'lan', streamSnapshotReady: new Promise(() => {}) })
  sb.seed({ summaries: [SUMMARY], tailCache: [], tailReadyAt: {} })
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, 'no usable cache: the unified overlay shows while loading')
  assert.equal(sb.bridge.historyEntries.length, 1, 'no-cache open issues the one history job at once')
  assert.equal(sb.bridge.pendingHistory.size, 1)

  sb.timers.advance(5000)
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, 1, 'the 5s watchdog beat reuses the single in-flight job')
  assert.equal(sb.bridge.pendingHistory.size, 1)
  if (options.failHistory) {
    sb.bridge.rejectHistory(0, Object.assign(new Error('tunnel down'), { transport: true, disconnected: true }))
    await flushMicrotasks()
    assert.equal(sb.bridge.pendingHistory.size, 0)
  }
  sb.timers.advance(10000)
  await flushMicrotasks()
  if (!options.failHistory) assert.equal(sb.els.syncOverlay.hidden, false, 'still waiting at 15s')
  assert.equal(visiblePanel(sb), 'slow', '15s shows the slow panel in place')
  assert.ok(sb.els.syncOverlay.innerHTML.includes(L.slowSyncing), 'the slow panel carries the unified slow copy')
  assert.equal(sb.els.messages.innerHTML.includes('loading-failed'), false, 'no retry block before 20s')

  sb.timers.advance(5000)
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, '20s keeps the unified overlay in its failure/stale state')
  assert.equal(visiblePanel(sb), options.failHistory ? 'stale' : 'error', 'the matching state panel is shown')
  const html = sb.els.syncOverlay.innerHTML
  assert.ok(html.includes(L.chatFailTitle), 'the failure title is the unified heading')
  assert.ok(html.includes(options.failHistory ? L.chatStale : L.chatFail), 'the failure copy matches the failure class')
  assert.ok(html.includes(L.retry))
  if (options.failHistory) {
    assert.equal(visiblePanel(sb) === 'error', false, 'tunnel failure uses the stale-address panel')
  }
  assert.equal(sb.timers.pending(), 0, 'the ladder does not renew after the 20s beat')
  assert.equal(sb.timers.delays.filter((d) => d === 5000).length, 4, 'exactly four 5s beats (5/10/15/20)')
  const records = sb.openDecisions()
  assert.equal(records.length, 1, 'one openDecision record after the retry block appears')
  assert.equal(records[0].outcome, 'timeout_retry')
  assert.equal(records[0].reason, 'no_pool')
  assert.equal(records[0].painted, false)
  assert.equal(records[0].sessionId, 's1')
  assert.equal(records[0].poolHit, false)
  assert.equal(records[0].poolFresh, false)
  assert.equal(records[0].poolStamp, 11)
  assert.equal(records[0].tailReadyAt, 0)
  assert.equal(records[0].packEvents, 0)
  assert.equal(sb.bridge.maxPendingHistory <= 1, true, 'session.history never has more than one request in flight')
  return { sb, opened, html }
}

function retryEvent() {
  return { target: { closest: (selector) => (selector === '[data-reload]' ? {} : null) } }
}

test('验收4 永不返回：20s 在统一遮罩给失败态与重试，点重试复用旧 job / 旧 job 结束后恰好发 1 次新请求', async () => {
  const { sb, html } = await runTimeoutCase()
  assert.equal(sb.bridge.pendingHistory.size, 1, 'old history job is still pending')
  assert.equal(sb.bridge.maxPendingHistory, 1)
  const requestsBefore = sb.bridge.historyEntries.length
  sb.clickReload(retryEvent())
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, requestsBefore, 'retry while the old job runs reuses it: no new request')
  assert.equal(sb.bridge.pendingHistory.size, 1, 'pending session.history stays at 1')
  assert.equal(sb.els.syncOverlay.hidden, false, 'retry stays in the unified overlay')
  assert.equal(visiblePanel(sb), undefined, 'retry hides all extra panels and returns to the shared two-row waiting state')
  assert.ok(sb.els.syncOverlay.innerHTML.includes(L.bootList) && sb.els.syncOverlay.innerHTML.includes(L.bootLatest), 'the two-row rail carries the waiting state')
  assert.equal(sb.timers.pending(), 1, 'retry re-arms the same watchdog chain')
  assert.equal(sb.getState().lastTranscriptErr, null, 'the retry branch clears the stored transcript error')
  assert.equal(sb.getState().clearCalls, 1, 'the retry branch clears the transient chat error')
  assert.ok(html.includes(L.chatFail))

  sb.bridge.rejectHistory(0, Object.assign(new Error('old job ended'), { timeout: true }))
  await flushMicrotasks()
  assert.equal(sb.bridge.pendingHistory.size, 0, 'old job settled')
  assert.equal(sb.getState().hJob, null, 'loadHistory released its single-flight job')
  sb.clickReload(retryEvent())
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, requestsBefore + 1, 'once the old job ended, retry issues exactly one new request')
  assert.equal(sb.bridge.pendingHistory.size, 1, 'pending session.history stays at 1')
  assert.equal(sb.bridge.maxPendingHistory, 1, 'never more than one pending across the whole scenario')
  assert.equal(sb.els.syncOverlay.hidden, true, 'the second retry does not re-cover the transcript')
  assert.equal(sb.getState().clearCalls, 2, 'each retry tap runs the shipped clear step')
  assert.equal(sb.timers.pending(), 1, 'the second retry also re-arms exactly one watchdog')
})

test('验收5 地址失效：20s 用统一 L.chatStale + L.retry', async () => {
  const { sb } = await runTimeoutCase({ connectionMode: 'tunnel', failHistory: true })
  const html = sb.els.syncOverlay.innerHTML
  assert.ok(html.includes(L.chatStale), 'a dead tunnel explains how to get a fresh address')
  assert.ok(html.includes(L.retry), 'with the same retry affordance')
  assert.equal(sb.openDecisions()[0].outcome, 'timeout_retry')
})


test('判据4 常量与单飞落点写死：RPC 超时常量不变，hJob 单飞未被绕过', () => {
  assert.ok(js.includes('const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000,'), 'RPC timeout constants unchanged')
  assert.ok(js.includes('if(hJob&&hKey===key)return hJob;'), 'loadHistory reuses the running job')
  const watchdog = js.slice(js.indexOf('function armSkeletonWatchdog('), js.indexOf('function schedulePoll()'))
  assert.ok(watchdog.includes('if(attempt>3)return;'), 'watchdog caps itself at four beats')
  assert.equal((watchdog.match(/transcriptSlotLabel\(/g) || []).length, 2, 'no extra timer or ladder call added to the watchdog')
})

test('切换 BOT 回来：A 缓存包在且行戳未变 → 直接画，不弹遮罩、不再发 session.tails', async () => {
  const A = { sessionId: 'a', blank: false, projections: { asOfSeq: 11 }, updatedAt: 11 }
  const B = { sessionId: 'b', blank: false, projections: { asOfSeq: 22 }, updatedAt: 22 }
  const sb = createSandbox()
  sb.seed({
    summaries: [A, B],
    tailCache: [['a', { filled: true, pack: [msg('A 的消息', 11)] }], ['b', { filled: true, pack: [msg('B 的消息', 22)] }]],
    tailReadyAt: { a: 11, b: 22 },
  })
  await sb.openSession('a', 'A')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.everShown, false, 'A 第一次打开不弹遮罩')
  assert.equal(sb.bridge.totalCalls(), 0, 'A 新鲜缓存：零 RPC')
  await sb.openSession('b', 'B')
  await flushMicrotasks()
  assert.match(sb.els.messages.innerHTML, /B 的消息/)
  assert.equal(sb.els.syncOverlay.everShown, false, '切到 B 也不弹遮罩')
  await sb.openSession('a', 'A')
  await flushMicrotasks()
  assert.match(sb.els.messages.innerHTML, /A 的消息/, '切回 A 直接画缓存')
  assert.equal(sb.els.syncOverlay.everShown, false, '切回 A 不再重弹同步页')
  assert.equal(sb.bridge.callsOf('session.tails').length, 0, '行戳未变 → 不再发 session.tails')
  assert.equal(sb.bridge.totalCalls(), 0, '整趟往返零 RPC')
  const aRecords = sb.openDecisions().filter((r) => r.sessionId === 'a')
  assert.equal(aRecords.length, 2, '两次打开 A 都记 openDecision')
  assert.deepEqual(aRecords.map((r) => r.reason), ['painted_first', 'painted_first'])
})

test('切换回来行戳变了：先画缓存再后台更新，不弹遮罩', async () => {
  const A2 = { sessionId: 'a', blank: false, projections: { asOfSeq: 12 }, updatedAt: 12 }
  const B = { sessionId: 'b', blank: false, projections: { asOfSeq: 22 }, updatedAt: 22 }
  const sb = createSandbox()
  sb.seed({ summaries: [A2, B], tailCache: [['b', { filled: true, pack: [msg('B 的消息', 22)] }]], tailReadyAt: { b: 22 } })
  await sb.openSession('b', 'B')
  await flushMicrotasks()
  sb.seed({ summaries: [A2, B], tailCache: [['a', { filled: true, pack: [msg('A 旧缓存', 11)] }], ['b', { filled: true, pack: [msg('B 的消息', 22)] }]], tailReadyAt: { a: 11, b: 22 } })
  await sb.openSession('a', 'A')
  await flushMicrotasks()
  assert.match(sb.els.messages.innerHTML, /A 旧缓存/, '行戳变了也先画缓存')
  assert.equal(sb.els.syncOverlay.everShown, false, '不弹全屏同步遮罩')
  assert.equal(sb.bridge.callsOf('session.tails').length, 1, '后台发一次 session.tails 更新')
  const rec = sb.openDecisions().filter((r) => r.sessionId === 'a')[0]
  assert.equal(rec.reason, 'painted_from_cache')
  assert.equal(rec.outcome, 'painted_from_cache')
})

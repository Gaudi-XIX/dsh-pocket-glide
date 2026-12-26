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

const RELOAD_START = "if(e.target.closest('[data-reload]')){"
const RELOAD_END = 'retryTranscriptLoad();return}'
const reloadAt = js.indexOf(RELOAD_START)
const reloadEndAt = js.indexOf(RELOAD_END, reloadAt)
assert.notEqual(reloadAt, -1, 'the [data-reload] branch must exist')
assert.notEqual(reloadEndAt, -1, 'the [data-reload] branch must delegate to retryTranscriptLoad')
const RELOAD_BRANCH = js.slice(reloadAt, reloadEndAt + RELOAD_END.length)
assert.ok(RELOAD_BRANCH.includes('retryTranscriptLoad();return}'), 'the reload tap delegates to the shared retry path')
assert.ok(js.includes("$('syncOverlay').onclick=e=>{if(e.target.closest&&e.target.closest('[data-reload]'))retryTranscriptLoad()}"), 'the overlay rail retry button is wired to the same retry path')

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
    if (id === 'syncOverlay') {
      this._title = { textContent: '' }
      this._rail = { classes: new Set(), classList: { toggle: (name, on) => { if (on) this._rail.classes.add(name); else this._rail.classes.delete(name) }, contains: (name) => this._rail.classes.has(name) } }
      this._panels = ['loading', 'slow', 'error', 'stale'].map((state) => ({ hidden: state !== 'loading', getAttribute: () => state }))
    }
  }
  visiblePanels() { return this._panels ? this._panels.filter((p) => !p.hidden).map((p) => p.getAttribute('data-chat-panel')) : [] }
  railIsError() { return !!(this._rail && this._rail.classes.has('is-error')) }
  get innerHTML() { return this._html }
  set innerHTML(value) { this._html = String(value) }
  get hidden() { return this._hidden }
  set hidden(value) {
    this._hidden = Boolean(value)
    if (!this._hidden && this.trackShow) this.everShown = true
  }
  querySelector(selector) {
    if (this.id === 'syncOverlay') {
      if (selector === '#chatSyncTitle') return this._title
      if (selector === '#chatSyncRail') return this._rail
    }
    return queryFake(this, selector)
  }
  querySelectorAll(selector) { return this.id === 'syncOverlay' && selector === '[data-chat-panel]' ? this._panels : [] }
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
  'setChatSyncState', 'showSyncOverlay', 'hideSyncOverlay', 'hideOverlayIfContent', 'showSyncOverlayFor',
  'clearTranscript', 'showTranscriptRetry', 'retryTranscriptLoad', 'transcriptSlotLabel',
  'paintMessages', 'paintInstantHistory', 'paintInstantSession',
  'clearSkeletonWatchdog', 'armSkeletonWatchdog',
  'openSession', 'loadHistory', 'lhJob',
].map((name) => extractFunction(js, name)).join('\n')

const SANDBOX_SRC = `
  const $ = (id) => els[id] || null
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
  function fillTail(id){const p=rpc('session.history',{sessionId:id,maxMessages:30});return p.then((v)=>{if(v&&Array.isArray(v.events))tailCache.set(id,{filled:true,pack:v.events});return id})}
  function applyHistory(value,pending,initial){if(pending!==undefined)syncPendingQuestion(pending);const events=Array.isArray(value&&value.events)?value.events:[];if(events.length)streamEvents=mergeEntries(streamEvents.concat(events));if(activeSession)paintInstantHistory(windowEvents(),streamProjections)}
  ${REAL_FUNCTIONS}
  function clickReload(e){${RELOAD_BRANCH}}
  function seed(cfg={}){
    sessionSummaries=cfg.summaries||[]
    tailCache.clear()
    for(const [id,entry] of cfg.tailCache||[])tailCache.set(id,entry)
    for(const key of Object.keys(tailReadyAt))delete tailReadyAt[key]
    Object.assign(tailReadyAt,cfg.tailReadyAt||{})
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

test('验收1 快路径：新鲜包直达，零 RPC、遮罩始终隐藏，reason=fresh_painted outcome=painted_first', async () => {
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
  assert.equal(sb.els.syncOverlay._title.textContent, '', 'the overlay title is never written on the fast path')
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
    poolFull: true,
    painted: true,
    reason: 'fresh_painted',
    outcome: 'painted_first',
  })
})

async function runAfterFetchCase({ poolHit, pack, tailReadyAt, expectedReason, oldText }) {
  const sb = createSandbox()
  sb.seed({
    summaries: [SUMMARY],
    tailCache: poolHit ? [['s1', { filled: true, pack }]] : [],
    tailReadyAt,
  })
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.bridge.pendingHistory.size, 1, 'the fill requests one session.history')
  assert.equal(sb.bridge.maxPendingHistory, 1, 'never more than one history request in flight')
  if (oldText) {
    assert.equal(sb.els.messages.innerHTML.includes(oldText), false, 'a stale pack is never painted first')
  }
  assert.equal(sb.els.messages.querySelector('.message:not(.earlier-msg)'), null, 'no message before the fill lands')
  assert.equal(sb.openDecisions().length, 0, 'outcome is reported only once the fetch settles')
  sb.bridge.resolveHistory(0, { events: [msg('补齐后上屏', 20)] })
  await flushMicrotasks()
  await opened
  await flushMicrotasks()
  assert.match(sb.els.messages.innerHTML, /补齐后上屏/)
  assert.equal(sb.els.syncOverlay.hidden, true, 'the overlay is hidden as soon as content lands')
  const records = sb.openDecisions()
  assert.equal(records.length, 1, 'one openDecision record')
  assert.equal(records[0].reason, expectedReason, 'the closed reason code is the only one reported')
  assert.equal(records[0].outcome, 'painted_after_fetch')
  assert.equal(records[0].painted, true)
  assert.equal(records[0].sessionId, 's1')
  return { sb, record: records[0] }
}

test('验收2 无命中：reason=no_pool，补齐上屏后 outcome=painted_after_fetch 且遮罩收起', async () => {
  const { sb, record } = await runAfterFetchCase({
    poolHit: false,
    pack: [],
    tailReadyAt: {},
    expectedReason: 'no_pool',
  })
  assert.equal(record.poolHit, false)
  assert.equal(record.poolFresh, false)
  assert.equal(record.packEvents, 0)
  assert.equal(sb.els.syncOverlay.everShown, true, 'an unpainted entry shows the overlay while waiting')
  assert.equal(sb.bridge.callsOf('session.tails').length, 0, 'no pool hit means no tail delta call')
})

test('验收2 stamp 失配：reason=stale_stamp，不画旧包，补齐后遮罩收起', async () => {
  const { record } = await runAfterFetchCase({
    poolHit: true,
    pack: [msg('旧包内容', 5)],
    tailReadyAt: { s1: 10 },
    expectedReason: 'stale_stamp',
    oldText: '旧包内容',
  })
  assert.equal(record.poolHit, true)
  assert.equal(record.poolFresh, false)
  assert.equal(record.poolStamp, 11)
  assert.equal(record.tailReadyAt, 10)
  assert.equal(record.packEvents, 1)
})

test('验收2 包内仅系统记录：reason=blank_pack，补齐上屏后 outcome=painted_after_fetch', async () => {
  const { record } = await runAfterFetchCase({
    poolHit: true,
    pack: [{ seq: 9, system: true }],
    tailReadyAt: { s1: 11 },
    expectedReason: 'blank_pack',
  })
  assert.equal(record.poolHit, true)
  assert.equal(record.poolFresh, true)
  assert.equal(record.packEvents, 1)
})

test('验收3 上屏后同会话重入使 kr 递增：遮罩已收起，15/20 秒阶梯不覆盖消息', async () => {
  const sb = createSandbox({ bridge: { tailsPending: true } })
  sb.seed({
    summaries: [SUMMARY],
    tailCache: [['s1', { filled: true, pack: [msg('陈旧包', 5)] }]],
    tailReadyAt: { s1: 10 },
  })
  const first = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, 'the unpainted entry reveals the overlay')
  assert.equal(sb.els.syncOverlay._title.textContent, L.syncingMessages, 'the static overlay gets the neutral syncing title')
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), ['loading'], 'the loading panel is the visible one')

  sb.paintMessages(sb.els.messages, [{ role: 'user', blocks: [{ kind: 'text', text: '首屏消息' }] }], { sticky: false, sideEffects: true })
  assert.equal(sb.els.syncOverlay.hidden, true, 'the paint itself takes the overlay down immediately')
  assert.equal(sb.getState().transcriptOwner, 's1')
  const paintedHtml = sb.els.messages.innerHTML
  assert.match(paintedHtml, /首屏消息/)

  const second = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.ok(sb.getState().kr >= 2, 'the same-session re-entry bumps kr')
  assert.equal(sb.els.syncOverlay.hidden, true, 're-entry never re-covers painted content')
  assert.equal(sb.getState().transcriptOwner, 's1')
  assert.equal(sb.els.messages.innerHTML, paintedHtml, 're-entry leaves the painted messages untouched')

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
  sb.els.syncOverlay._title.textContent = ''
  sb.els.syncOverlay.hidden = true
  // activeSession is set by the shipped openSession entry; content is already present when it runs.
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.transcriptHasContent(), true)
  void opened
  sb.setTranscriptOwner('other-session')
  sb.els.syncOverlay.hidden = true
  sb.els.syncOverlay._title.textContent = ''
  sb.showSyncOverlayFor('s1')
  assert.equal(sb.els.syncOverlay.hidden, true, 'content present: showSyncOverlayFor must not re-show the overlay')
  assert.equal(sb.els.syncOverlay._title.textContent, '', 'the overlay title is not written either')
})

async function runTimeoutCase(options = {}) {
  const sb = createSandbox({ bridge: { tailsPending: true }, connectionMode: options.connectionMode || 'lan' })
  sb.seed({
    summaries: [SUMMARY],
    tailCache: [['s1', { filled: true, pack: [msg('陈旧包', 5)] }]],
    tailReadyAt: { s1: 10 },
  })
  const opened = sb.openSession('s1', 'one')
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, 'the entry shows the overlay while the tail delta hangs')
  assert.equal(sb.bridge.historyEntries.length, 0, `openSession has not issued session.history yet: ${JSON.stringify(sb.bridge.calls)} tailPending=${sb.bridge.pendingTails.size} kr=${sb.getState().kr}`)

  sb.timers.advance(5000)
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, 1, 'the 5s watchdog beat starts the one history job')
  assert.equal(sb.bridge.pendingHistory.size, 1)
  if (options.failHistory) {
    sb.bridge.rejectHistory(0, Object.assign(new Error('tunnel down'), { transport: true, disconnected: true }))
    await flushMicrotasks()
    assert.equal(sb.bridge.pendingHistory.size, 0)
  }
  sb.timers.advance(10000)
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, 'still waiting at 15s')
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), ['slow'], '15s swaps the rail to the slow label in place')
  assert.equal(sb.els.syncOverlay._title.textContent, L.syncingMessages, 'slow keeps the neutral title')
  assert.equal(sb.els.syncOverlay.railIsError(), false, 'slow is not an error')
  assert.equal(sb.els.messages.innerHTML.includes('loading-failed'), false, 'no retry block before 20s')

  sb.timers.advance(5000)
  await flushMicrotasks()
  assert.equal(sb.els.syncOverlay.hidden, false, '20s keeps the overlay up with the error/stale state')
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), [options.failHistory ? 'stale' : 'error'], '20s shows the error or tunnel-stale panel')
  assert.equal(sb.els.syncOverlay._title.textContent, L.chatFailTitle, 'title becomes the failure title')
  assert.equal(sb.els.syncOverlay.railIsError(), true, 'rail turns into the danger surface')
  const html = sb.els.messages.innerHTML
  assert.equal(html, '', 'no retry block is written into #messages any more')
  assert.equal(sb.timers.pending(), 0, 'the ladder does not renew after the 20s beat')
  assert.equal(sb.timers.delays.filter((d) => d === 5000).length, 4, 'exactly four 5s beats (5/10/15/20)')
  const records = sb.openDecisions()
  assert.equal(records.length, 1, 'one openDecision record after the error/stale state appears')
  assert.equal(records[0].outcome, 'timeout_retry')
  assert.equal(records[0].reason, 'stale_stamp')
  assert.equal(records[0].painted, false)
  assert.equal(records[0].sessionId, 's1')
  assert.equal(records[0].poolHit, true)
  assert.equal(records[0].poolFresh, false)
  assert.equal(records[0].poolStamp, 11)
  assert.equal(records[0].tailReadyAt, 10)
  assert.equal(records[0].packEvents, 1)
  assert.equal(sb.bridge.maxPendingHistory <= 1, true, 'session.history never has more than one request in flight')
  return { sb, opened, html }
}

function retryEvent() {
  return { target: { closest: (selector) => (selector === '[data-reload]' ? {} : null) } }
}

test('验收4 永不返回：20s 收起遮罩露唯一重试块，点重试复用旧 job / 旧 job 结束后恰好发 1 次新请求', async () => {
  const { sb, html } = await runTimeoutCase()
  assert.equal(sb.bridge.pendingHistory.size, 1, 'old history job is still pending')
  assert.equal(sb.bridge.maxPendingHistory, 1)
  const requestsBefore = sb.bridge.historyEntries.length
  sb.clickReload(retryEvent())
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, requestsBefore, 'retry while the old job runs reuses it: no new request')
  assert.equal(sb.bridge.pendingHistory.size, 1, 'pending session.history stays at 1')
  assert.equal(sb.els.syncOverlay.hidden, false, 'retry keeps the overlay up and returns it to loading')
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), ['loading'], 'retry shows the loading panel again')
  assert.equal(sb.els.syncOverlay._title.textContent, L.syncingMessages, 'retry resets the title to the neutral syncing copy')
  assert.equal(sb.els.syncOverlay.railIsError(), false, 'retry clears the rail error surface')
  assert.equal(sb.els.messages.innerHTML, '', 'retry never writes a retry block into the transcript')
  assert.equal(sb.timers.pending(), 1, 'retry re-arms the same watchdog chain')
  assert.equal(sb.getState().lastTranscriptErr, null, 'the retry branch clears the stored transcript error')
  assert.equal(sb.getState().clearCalls, 1, 'the retry branch clears the transient chat error')
  assert.equal(html, '', 'the transcript stayed empty through the timeout')

  sb.bridge.rejectHistory(0, Object.assign(new Error('old job ended'), { timeout: true }))
  await flushMicrotasks()
  assert.equal(sb.bridge.pendingHistory.size, 0, 'old job settled')
  assert.equal(sb.getState().hJob, null, 'loadHistory released its single-flight job')
  sb.clickReload(retryEvent())
  await flushMicrotasks()
  assert.equal(sb.bridge.historyEntries.length, requestsBefore + 1, 'once the old job ended, retry issues exactly one new request')
  assert.equal(sb.bridge.pendingHistory.size, 1, 'pending session.history stays at 1')
  assert.equal(sb.bridge.maxPendingHistory, 1, 'never more than one pending across the whole scenario')
  assert.equal(sb.els.syncOverlay.hidden, false, 'the second retry keeps the overlay in loading')
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), ['loading'], 'still the loading panel')
  assert.equal(sb.getState().clearCalls, 2, 'each retry tap runs the shipped clear step')
  assert.equal(sb.timers.pending(), 1, 'the second retry also re-arms exactly one watchdog')
})

test('验收5 隧道地址失效：20s 失败态切到 stale 面板（L.chatStale + L.retry），不写 #messages', async () => {
  const { sb } = await runTimeoutCase({ connectionMode: 'tunnel', failHistory: true })
  assert.deepEqual(sb.els.syncOverlay.visiblePanels(), ['stale'], 'a dead tunnel shows the stale panel')
  assert.equal(sb.els.syncOverlay._title.textContent, L.chatFailTitle)
  assert.equal(sb.els.syncOverlay.railIsError(), true)
  assert.equal(sb.els.messages.innerHTML, '', 'no transcript retry block')
  assert.match(L.chatStale, /连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。/, 'stale copy names the expired address and where to get a new one')
  assert.equal(L.retry, '重试')
  assert.equal(sb.openDecisions()[0].outcome, 'timeout_retry')
})

test('判据4 常量与单飞落点写死：RPC 超时常量不变，jn/hJob 单飞未被绕过', () => {
  assert.ok(js.includes('const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000,'), 'RPC timeout constants unchanged')
  assert.ok(js.includes('const jn=new Map();'), 'fillTail still uses the jn single-flight map')
  assert.ok(js.includes('const running=jn.get(id);if(running)return running;'), 'fillTail reuses the running promise')
  assert.ok(js.includes('if(hJob&&hKey===key)return hJob;'), 'loadHistory reuses the running job')
  const watchdog = js.slice(js.indexOf('function armSkeletonWatchdog('), js.indexOf('function schedulePoll()'))
  assert.ok(watchdog.includes('if(attempt>3)return;'), 'watchdog caps itself at four beats')
  assert.equal((watchdog.match(/transcriptSlotLabel\(/g) || []).length, 2, 'no extra timer or ladder call added to the watchdog')
})

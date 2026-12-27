// Pocket「不同步」工作区默认折叠：页面侧首帧、切换与重置边界。
//
// 判据（ui-nosync-default-folded-20261224.md）：
//   首帧即收起（初始 expandedWsIds 不含 W1、首屏 DOM 无 W1 .task-row）；
//   正常同步 W2 仍展开；点箭头可展开/收起；页内补全、轮询、从聊天返回
//   不重置手动展开态；刷新/新开才回到默认；取消勾选后新开恢复展开；
//   hidden 无卡；空工作区不靠行反推。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const js = mobilePageAssets({ locale: 'zh' }).js
const NOW = Date.now()
const W1 = 'w1'
const W2 = 'w2'
const W3 = 'w3'
const W_EMPTY = 'wEmpty'

const row = (sessionId, title) => ({
  sessionId,
  updatedAt: NOW - 1000,
  projections: { values: { title } },
})

const WS_ITEMS = [
  { workspaceId: W1, title: 'W1', path: 'F:/w1', sessionIds: ['s1'], sessionTotal: 1 },
  { workspaceId: W2, title: 'W2', path: 'F:/w2', sessionIds: ['s2'], sessionTotal: 1 },
  { workspaceId: W_EMPTY, title: 'Empty', path: 'F:/empty', sessionIds: [], sessionTotal: 0 },
]
const ROWS = [row('s1', 'W1 chat'), row('s2', 'W2 chat')]

function bootPayload(overrides = {}) {
  return {
    ws: { items: WS_ITEMS },
    sess: { items: ROWS, partial: true },
    team: { bots: [], rooms: [], mainBotIds: [] },
    noSyncWsIds: [W1, W_EMPTY],
    ...overrides,
  }
}

function extractFunction(source, name) {
  const token = 'function ' + name + '('
  const at = source.indexOf(token)
  assert.notEqual(at, -1, name + ' must be defined in the shipped asset')
  let depth = 0
  for (let i = source.indexOf('{', at); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(at, i + 1)
    }
  }
  throw new Error('unbalanced braces after ' + name)
}

// 真页脚本 + 最小 DOM/RPC 替身（与 pocket-landing-single-source.test.js 同范式）。
function makeSandbox(opts = {}) {
  const frames = []
  const rpcCalls = []
  const els = new Map()
  const winListeners = new Map()
  const docListeners = new Map()
  const track = (map) => (type, fn) => {
    if (!map.has(type)) map.set(type, [])
    map.get(type).push(fn)
  }
  const emit = (map, type, event) => {
    for (const fn of map.get(type) ?? []) fn(event)
  }
  const makeEl = (id) => {
    const el = {
      id, textContent: '', hidden: false, value: '', checked: false, dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {},
      focus() {}, blur() {}, scrollIntoView() {},
      querySelector: () => null, querySelectorAll: () => [],
      closest: () => null, contains: () => false, insertAdjacentHTML() {},
      getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, width: 0, height: 0 }),
      setSelectionRange() {},
      style: new Proxy(
        { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
        { set: () => true, get: (t, k) => (k in t ? t[k] : '') },
      ),
    }
    if (id === 'workspaces') {
      let html = ''
      Object.defineProperty(el, 'innerHTML', {
        get: () => html,
        set: (v) => { html = String(v); frames.push(String(v)) },
      })
    }
    return el
  }
  const $ = (id) => (typeof id === 'string' ? (els.get(id) ?? els.set(id, makeEl(id)).get(id)) : null)
  const storage = () => {
    const m = new Map()
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => { m.set(k, String(v)) },
      removeItem: (k) => m.delete(k),
      clear: () => m.clear(),
      key: (i) => [...m.keys()][i] ?? null,
      get length() { return m.size },
    }
  }
  const rpcPayloads = {
    'workspace.list': { items: opts.wsItems ?? WS_ITEMS },
    'session.list': { items: ROWS, partial: false },
    'bot.team': { bots: [], rooms: [], mainBotIds: [] },
    'session.titles': { items: [] },
    ...(opts.rpcPayloads ?? {}),
  }
  const fetchStub = async (url, options) => {
    const u = String(url)
    if (u === '/api/rpc' && options && options.method === 'POST') {
      const body = JSON.parse(String(options.body))
      rpcCalls.push(body.method)
      return { ok: true, status: 200, json: async () => ({ ok: true, value: rpcPayloads[body.method] ?? null }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, value: {} }) }
  }
  const location = {
    search: '', hash: '', pathname: '/', href: 'http://127.0.0.1:9896/',
    origin: 'http://127.0.0.1:9896', replace() {}, assign() {}, reload() {},
  }
  const navigator = {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    platform: 'iPhone', maxTouchPoints: 5, language: 'zh-CN', onLine: true,
    serviceWorker: { register: async () => { throw new Error('no sw in sandbox') } },
    clipboard: { writeText: async () => {} },
  }
  const timers = []
  const schedule = (fn) => { timers.push(fn); return timers.length }
  const window = {
    addEventListener: track(winListeners), removeEventListener() {},
    location, navigator,
    history: { replaceState() {}, pushState() {}, back() {}, length: 2 },
    localStorage: storage(), sessionStorage: storage(),
    innerWidth: 390, innerHeight: 800,
    visualViewport: { addEventListener() {}, height: 800, offsetTop: 0 },
    requestAnimationFrame: schedule, cancelAnimationFrame() {},
    setTimeout: schedule, clearTimeout() {}, setInterval: schedule, clearInterval() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    dispatchEvent: () => true,
  }
  if (opts.embeddedBoot) window.__POCKET_BOOT__ = opts.embeddedBoot
  if (opts.cachedBoot) window.sessionStorage.setItem('dsh_pocket_boot_cache', JSON.stringify(opts.cachedBoot))
  const document = {
    getElementById: $,
    createElement: (tag) => makeEl('el-' + tag),
    createTextNode: () => ({}),
    documentElement: makeEl('html'), body: makeEl('body'), head: makeEl('head'),
    addEventListener: track(docListeners), removeEventListener() {},
    hidden: false, visibilityState: 'visible',
    querySelector: () => null, querySelectorAll: () => [],
    activeElement: null, title: '',
  }
  const flush = async (n = 24) => {
    for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve))
  }
  const run = async () => {
    globalThis.__fB = Promise.resolve(null)
    let syncError = null
    try {
      new Function(
        'document', 'window', 'location', 'navigator', 'localStorage', 'sessionStorage',
        'history', 'fetch', 'requestAnimationFrame', 'cancelAnimationFrame',
        'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
        'CSS', 'performance', 'Intl', 'matchMedia', 'getComputedStyle',
        'WebSocket', 'Event', 'CustomEvent', 'visualViewport',
        'innerWidth', 'innerHeight', 'alert', 'confirm',
        js,
      )(
        document, window, location, navigator, window.localStorage, window.sessionStorage,
        window.history, fetchStub, window.requestAnimationFrame, window.cancelAnimationFrame,
        window.setTimeout, window.clearTimeout, window.setInterval, window.clearInterval,
        { supports: () => false }, { now: () => 1000, timeOrigin: 0 }, Intl,
        window.matchMedia, window.getComputedStyle,
        function WS() { this.close = () => {}; this.addEventListener = () => {}; this.send = () => {} },
        class E {}, class E {}, window.visualViewport,
        390, 800, () => {}, () => false,
      )
    } catch (error) {
      syncError = error
    }
    await flush()
    return { syncError }
  }
  const lastFrame = () => frames[frames.length - 1] ?? ''
  const clickWorkspace = (wsId, action = 'toggle') => {
    const handler = $('workspaces').onclick
    assert.equal(typeof handler, 'function', 'workspace click handler must be wired')
    handler({
      target: {
        closest(sel) {
          if (sel === '.ws-card') return { dataset: { ws: wsId } }
          if (sel === 'button[data-action]') return { dataset: { action } }
          return null
        },
      },
      stopPropagation() {},
    })
  }
  return {
    window, document, run, flush,
    count: (method) => rpcCalls.filter((m) => m === method).length,
    frames, lastFrame, clickWorkspace,
    emitWindow: (type, event) => emit(winListeners, type, event),
    emitDocument: (type, event) => emit(docListeners, type, event),
  }
}

function cardHtml(html, id) {
  const at = html.indexOf(`data-ws="${id}"`)
  assert.notEqual(at, -1, `card ${id} must be painted`)
  return html.slice(html.lastIndexOf('<article', at), html.indexOf('</article>', at))
}

function taskRowIds(card) {
  return [...card.matchAll(/class="task-row[^"]*"[^>]*data-id="([^"]+)"/g)].map((m) => m[1])
}

test('first frame: W1 (no-sync) is collapsed with no .task-row; W2 stays expanded', async () => {
  const sb = makeSandbox({ embeddedBoot: bootPayload() })
  const { syncError } = await sb.run()
  assert.equal(syncError, null, 'page boot must not throw')
  assert.ok(sb.frames.length >= 1, 'first workspace frame must paint')
  const first = sb.frames[0]
  const w1 = cardHtml(first, W1)
  const w2 = cardHtml(first, W2)
  assert.match(w1, /class="ws-card"/, 'W1 card starts without expanded class')
  assert.match(w1, /aria-expanded="false"/, 'W1 toggle reports collapsed')
  assert.deepEqual(taskRowIds(w1), [], 'first frame has no W1 .task-row')
  assert.ok(!w1.includes('data-id="s1"'), 'W1 session row is absent from the first frame')
  assert.match(w2, /class="ws-card expanded"/, 'W2 starts expanded')
  assert.match(w2, /aria-expanded="true"/)
  assert.deepEqual(taskRowIds(w2), ['s2'], 'W2 session row is visible')
  for (const frame of sb.frames) {
    assert.match(cardHtml(frame, W1), /aria-expanded="false"/, 'W1 never flashes expanded in any frame')
    assert.deepEqual(taskRowIds(cardHtml(frame, W1)), [], 'W1 rows never appear by default')
  }
})

test('manual toggle expands W1 with its row, collapses again, and page refresh/return keeps the manual state', async () => {
  const sb = makeSandbox({ embeddedBoot: bootPayload() })
  const { syncError } = await sb.run()
  assert.equal(syncError, null)

  sb.clickWorkspace(W1, 'toggle')
  await sb.flush()
  let w1 = cardHtml(sb.lastFrame(), W1)
  assert.match(w1, /class="ws-card expanded"/, 'arrow expands W1')
  assert.match(w1, /aria-expanded="true"/)
  assert.deepEqual(taskRowIds(w1), ['s1'], 'expanded W1 shows its session row')

  // In-page list completion/poll path: workspace.list/session.list answers go through
  // applyBootData without a noSyncWsIds field and must not reset the manual expansion.
  sb.emitWindow('popstate', { view: 'sessions' })
  await sb.flush(40)
  assert.ok(sb.count('workspace.list') >= 1, 'return-to-home refresh actually ran the list leg')
  w1 = cardHtml(sb.lastFrame(), W1)
  assert.match(w1, /class="ws-card expanded"/, 'returning from chat keeps manually expanded W1')
  assert.deepEqual(taskRowIds(w1), ['s1'])

  // Background resume path (same list refresh used by visibility return / polling).
  sb.document.hidden = true
  sb.emitDocument('visibilitychange')
  sb.document.hidden = false
  sb.emitDocument('visibilitychange')
  await sb.flush(40)
  w1 = cardHtml(sb.lastFrame(), W1)
  assert.match(w1, /class="ws-card expanded"/, 'in-page refresh keeps manually expanded W1')
  assert.deepEqual(taskRowIds(w1), ['s1'])

  sb.clickWorkspace(W1, 'toggle')
  await sb.flush()
  w1 = cardHtml(sb.lastFrame(), W1)
  assert.match(w1, /class="ws-card"/, 'second arrow tap collapses W1 again')
  assert.match(w1, /aria-expanded="false"/)
  assert.deepEqual(taskRowIds(w1), [])
})

test('refresh / new open returns W1 to collapsed, including the cached first-screen copy', async () => {
  const first = makeSandbox({ embeddedBoot: bootPayload() })
  const { syncError } = await first.run()
  assert.equal(syncError, null)
  first.clickWorkspace(W1, 'toggle')
  await first.flush()
  assert.match(cardHtml(first.lastFrame(), W1), /class="ws-card expanded"/)

  const cachedRaw = first.window.sessionStorage.getItem('dsh_pocket_boot_cache')
  assert.ok(cachedRaw, 'boot cache was written')
  const cached = JSON.parse(cachedRaw)
  assert.deepEqual(cached.noSyncWsIds, [W1, W_EMPTY], 'cached first-screen copy carries workspace no-sync ids')

  const reloaded = makeSandbox({ cachedBoot: cached })
  const reloadedResult = await reloaded.run()
  assert.equal(reloadedResult.syncError, null)
  let w1 = cardHtml(reloaded.frames[0], W1)
  assert.match(w1, /aria-expanded="false"/, 'refresh starts collapsed again')
  assert.deepEqual(taskRowIds(w1), [])

  const reopened = makeSandbox({ embeddedBoot: bootPayload() })
  const reopenedResult = await reopened.run()
  assert.equal(reopenedResult.syncError, null)
  w1 = cardHtml(reopened.frames[0], W1)
  assert.match(w1, /aria-expanded="false"/, 'new open starts collapsed again')
  assert.deepEqual(taskRowIds(w1), [])
})

test('unchecking no-sync makes W1 expanded on next open; empty workspace folds by id; hidden has no card', async () => {
  const unchecked = makeSandbox({ embeddedBoot: bootPayload({ noSyncWsIds: [] }) })
  const { syncError } = await unchecked.run()
  assert.equal(syncError, null)
  const first = unchecked.frames[0]
  for (const id of [W1, W2]) {
    const card = cardHtml(first, id)
    assert.match(card, /class="ws-card expanded"/, `${id} defaults to expanded once W1 is unchecked`)
    assert.equal(taskRowIds(card).length, 1)
  }
  assert.match(cardHtml(first, W_EMPTY), /class="ws-card expanded"/, 'an empty synced workspace expands like any other')

  // W1 checked again with the same row-less empty workspace: empty workspace id in
  // noSyncWsIds folds it even though it has no session rows to infer from.
  const checked = makeSandbox({ embeddedBoot: bootPayload({ noSyncWsIds: [W1, W_EMPTY] }) })
  await checked.run()
  const frame = checked.frames[0]
  assert.match(cardHtml(frame, W1), /aria-expanded="false"/, 'rechecked W1 folds again')
  assert.match(cardHtml(frame, W_EMPTY), /class="ws-card"/, 'empty workspace starts folded without rows')
  assert.match(cardHtml(frame, W_EMPTY), /aria-expanded="false"/)
  assert.equal(frame.includes(`data-ws="${W3}"`), false, 'hidden workspace W3 has no card')
})

test('applyBootData initial set excludes workspace-level no-sync ids and initializes only once', () => {
  const extract = (name) => extractFunction(js, name)
  const decls = [
    'let archivedSessionIds=[],hiddenWsListed=false,serverUngroupedIds=null,pendingCreatedSessions=[];',
    'let sessionSummaries=[],workspaces=[],pinnedSessionIds=[],bootListPartial=false,listFull=false,subagentRowsByParent=[];',
    'let bootSettings=null,busyEnter="queue",performanceUsage="detailed",teamState=null,ih=false;',
    'let activeSession=null,subagentView=null,pendingQuestion=null,ovPendIds=[];',
    'let expandedWsIds=new Set(),noSyncWsIds=new Set(),noSyncIds=new Set();',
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
  const body = decls + '\n' + extract('applyBootData') + '\n' +
    'return { applyBootData(b){applyBootData(b)}, ids(){return [...expandedWsIds]}, ih(){return ih}, expand(id){expandedWsIds.add(id)} };'
  const page = new Function(body)()
  const ws = { items: [
    { workspaceId: W1, sessionIds: ['s1'] },
    { workspaceId: W2, sessionIds: ['s2'] },
    { workspaceId: W_EMPTY, sessionIds: [] },
  ] }
  page.applyBootData({ ws, sess: { items: [] }, team: [], noSyncWsIds: [W1, W_EMPTY] })
  assert.deepEqual(page.ids(), [W2], 'initial expandedWsIds contains W2 only')
  assert.equal(page.ih(), true, 'first payload with team marks initialization complete')

  page.expand(W1)
  page.applyBootData({ ws, sess: { items: [] }, team: [] })
  assert.ok(page.ids().includes(W1), 'later list payload without noSyncWsIds keeps manual expansion')
  assert.ok(page.ids().includes(W2))

  const fresh = new Function(body)()
  fresh.applyBootData({ ws, sess: { items: [] }, team: [], noSyncWsIds: [] })
  assert.deepEqual(fresh.ids().sort(), [W1, W2, W_EMPTY].sort(), 'empty workspace-level list expands normal workspaces')
})

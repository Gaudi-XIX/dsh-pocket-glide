// 壳重进「落地即点」门控（2026-11-24）：跑出货页里的真源码，不另造一份逻辑。
// 切三段：shell 分支的 bootGate 安装块、paintInstantSession/waitRowHtml、
// openSession 全文。世界对象用 with + Proxy 兜底所有无关依赖，只把观察点写实。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const SCRIPT = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1])
  .find((source) => source.includes('async function openSession('))
assert.ok(SCRIPT, '出货页里找不到 openSession 所在的脚本块')

function slice(startMarker, endMarker) {
  const at = SCRIPT.indexOf(startMarker)
  assert.ok(at >= 0, `找不到源码段起点：${startMarker}`)
  const end = SCRIPT.indexOf(endMarker, at)
  assert.ok(end > at, `找不到源码段终点：${endMarker}`)
  return SCRIPT.slice(at, end)
}

const SHELL_SRC = slice("if(window.__POCKET_BOOT_STATE__==='shell'){", 'try{sessionStorage.setItem')
const PAINT_SRC = slice('function paintInstantSession(){', 'function showTranscriptRetry(')
const LIST_SRC = slice('async function showSessionList(){', 'function paintInstantHistory(')
const OPEN_SRC = slice('async function openSession(', 'function handleHistory(')
// 三段都必须来自同一份出货源码；门控锚点缺失时后面的行为测试就失去了意义。
for (const anchor of ['bootGate=new Promise(', 'reentryLegs.then(done,done)', 'const gate=bootGate', 'openSeq+=1']) {
  assert.ok(SCRIPT.includes(anchor), `出货脚本缺少门控锚点：${anchor}`)
}

// with 作用域里任何未显式喂入的标识符都拿到这个惰性替身：
// 可调用、可取属性，让与门控无关的既有副作用安全空转。
const generic = new Proxy(function () {}, {
  get(target, prop) { return prop === Symbol.unscopables ? undefined : generic },
  apply() { return generic },
  construct() { return generic },
})

function harness() {
  const state = {
    bodyEntered: false,
    entries: [],
    paintHits: 0,
    escCalls: [],
    htmlWrites: [],
    realtimeOpens: [],
    projectionFetches: [],
  }
  const elements = new Map()
  const makeEl = () => {
    const el = {
      hidden: false,
      textContent: '',
      classList: { add() {}, remove() {}, toggle() {} },
      querySelector(selector) { return selector === '.message' ? { tag: 'message' } : null },
      focus() {},
    }
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._html || '' },
      set(value) { state.htmlWrites.push(String(value)); this._html = value },
    })
    return el
  }
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl())
    return elements.get(id)
  }
  const world = {
    // 门控状态与 shell 条件
    window: { __POCKET_BOOT_STATE__: 'shell' },
    bootGate: null,
    openSeq: 0,
    bootListPartial: true,
    boot: { ws: {}, sess: {}, team: null },
    fillListFromServer: () => Promise.resolve(null),
    reentryTails: () => Promise.resolve(null),
    // openSession 的观察点
    activeSession: null,
    streamConnected: false,
    poll: null,
    sessionCache: new Map(),
    tailCache: new Map([['s1', { pack: [{ role: 'assistant', content: 'tail' }], filled: true }]]),
    sessionSummaries: [{ sessionId: 's1', blank: false, projections: {} }],
    history: {
      pushState(entry) { state.bodyEntered = true; state.entries.push(entry) },
      replaceState(entry) { state.bodyEntered = true; state.entries.push(entry) },
    },
    document: { hidden: false, body: { classList: { add() {}, remove() {}, toggle() {} } } },
    $,
    L: { syncingMessages: 'syncing', untitled: 'untitled', subagentReadonly: '' },
    esc(value) { state.escCalls.push(String(value)); return String(value) },
    paintInstantHistory() { state.paintHits += 1 },
    windowEvents: () => [{ role: 'assistant', content: 'tail' }],
    streamEvents: [],
    olderEvents: [],
    olderHasMore: false,
    olderExhausted: false,
    streamProjections: {},
    mergeEntries: (list) => list,
    subagentRowsByParent: new Map(),
    agentRunning: false,
    turnRunningOpen: false,
    agentPresetOf: () => null,
    kr: 0,
    SESSION_CACHE_FRESH_MS: 1000,
    streamSnapshotReady: Promise.resolve(true),
    openPrefetch: null,
    openRealtime(id) { state.realtimeOpens.push(id) },
    fetchProjectionsNow(id) { state.projectionFetches.push(id) },
    // 内置对象显式给出，避免 with 把它们也吞进惰性替身。
    Promise, Date, JSON, Math, Array, Object, Map, Set, String, Number, Boolean,
    Error, setTimeout, clearTimeout, console,
  }
  const proxy = new Proxy(world, {
    has() { return true },
    get(target, prop) {
      if (prop === Symbol.unscopables) return undefined
      return prop in target ? target[prop] : generic
    },
    set(target, prop, value) { target[prop] = value; return true },
  })
  const api = new Function('world', `with(world){\n${PAINT_SRC}\n${LIST_SRC}\n${OPEN_SRC}\nfunction installShell(){${SHELL_SRC}}\nreturn {openSession,showSessionList,paintInstantSession,waitRowHtml,installShell};}`)(proxy)
  return { state, world, api }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('S1 shell 重进：尾巴腿落地前点击不进 openSession，落地后不再画 syncingMessages', async () => {
  const h = harness()
  let land
  h.world.fillListFromServer = () => new Promise((resolve) => { land = resolve })
  h.api.installShell()
  assert.ok(h.world.bootGate instanceof Promise, 'shell + handoff 分支同步建门')

  const click = h.api.openSession('s1', 'S1')
  await tick()
  assert.equal(h.state.bodyEntered, false, '尾巴腿未落地：点击没有进入 openSession 主体')
  assert.equal(h.state.paintHits, 0, '门未开时不画')
  assert.equal(h.state.escCalls.length, 0, '门未开时不画 syncingMessages')

  land()
  await h.world.bootGate
  await click
  assert.equal(h.state.bodyEntered, true, '落地后点击进入主体')
  assert.ok(h.state.paintHits >= 1, 'paintInstantSession() 命中 tailCache.pack')
  assert.equal(h.state.escCalls.length, 0, 'waitRowHtml() 未被调用')
  assert.deepEqual(h.state.htmlWrites, [], '没有写入 syncingMessages 占位')
})

test('S2 非壳文档不创建 bootGate，reject 分支也放行', async () => {
  const plain = harness()
  plain.world.window.__POCKET_BOOT_STATE__ = 'none'
  plain.api.installShell()
  assert.equal(plain.world.bootGate, null, '非壳文档不创建门')
  await plain.api.openSession('s1', 'plain')
  assert.equal(plain.state.bodyEntered, true, '非壳立即可点，行为不变')

  const failed = harness()
  failed.world.fillListFromServer = () => Promise.reject(new Error('leg down'))
  failed.api.installShell()
  assert.ok(failed.world.bootGate instanceof Promise, 'shell 分支仍然建门')
  await failed.world.bootGate
  await failed.api.openSession('s1', 'rejected')
  assert.equal(failed.state.bodyEntered, true, 'reentryLegs reject 也放行，不把点击卡死')
})

test('S3 连续点击 A/B：尾巴腿落地后只有 B 进主体，A 被作废', async () => {
  const h = harness()
  let land
  h.world.fillListFromServer = () => new Promise((resolve) => { land = resolve })
  h.api.installShell()
  assert.ok(h.world.bootGate instanceof Promise, 'shell 分支同步建门')

  const clickA = h.api.openSession('sA', 'A')
  await tick()
  assert.equal(h.state.bodyEntered, false, 'A 挂起：门未落地不进主体')
  assert.deepEqual(h.state.entries, [], 'A 挂起：没有 pushState')

  const clickB = h.api.openSession('s1', 'B')
  await tick()
  assert.equal(h.state.bodyEntered, false, 'B 也挂起：门未落地不进主体')

  land()
  await h.world.bootGate
  await Promise.all([clickA, clickB])

  // 行为终点：作废的是 A 这次打开本身，不是「某处令牌自增过」的字符锚。
  assert.equal(h.state.entries.length, 1, '只有后一次点击 B 进主体，A 作废')
  assert.equal(h.state.entries[0].sessionId, 's1', '进主体的是 B')
  assert.deepEqual(h.state.realtimeOpens, ['s1'], 'A 未开 realtime')
  assert.deepEqual(h.state.projectionFetches, ['s1'], 'A 未拉 projections')
  assert.ok(h.state.paintHits >= 1, 'B 命中 tailCache 包并画消息')
})

test('S4 挂起期间返回列表：showSessionList 推进令牌使 A 作废', async () => {
  const h = harness()
  let land
  h.world.fillListFromServer = () => new Promise((resolve) => { land = resolve })
  h.api.installShell()

  const clickA = h.api.openSession('sA', 'A')
  await tick()
  assert.equal(h.state.bodyEntered, false, 'A 挂起')

  const seqBefore = h.world.openSeq
  await h.api.showSessionList()
  assert.equal(h.world.openSeq, seqBefore + 1, '返回列表推进模块级令牌')
  assert.equal(h.world.sessionCache.__s, h.world.openSeq, '__s 镜像与模块令牌同步')

  land()
  await h.world.bootGate
  await clickA

  assert.equal(h.state.bodyEntered, false, '返回列表后 A 作废，不进主体')
  assert.deepEqual(h.state.entries, [], 'A 未 pushState')
  assert.deepEqual(h.state.realtimeOpens, [], 'A 未开 realtime')
  assert.deepEqual(h.state.projectionFetches, [], 'A 未拉 projections')
  assert.equal(h.state.paintHits, 0, 'A 未画消息')
})

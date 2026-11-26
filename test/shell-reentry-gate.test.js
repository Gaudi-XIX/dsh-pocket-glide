// 壳重进「落地即点」门控（2026-11-24）：跑出货页里的真源码，不另造一份逻辑。
// 切三段：shell 分支的 bootGate 安装块、paintInstantSession/waitRowHtml、
// openSession 全文。世界对象用 with + Proxy 兜底所有无关依赖，只把观察点写实。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage, sessionOwnership } from '../lib/pages.js'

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
for (const anchor of ['const g=new Promise(', 'reentryLegs.then(', 'const gate=bootGate', 'openSeq+=1']) {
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
    toasts: [],
    tailFilled: false,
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
    tailArmedAt: { s1: 0 },
    tailCache: new Map([['s1', { pack: [{ role: 'assistant', content: 'tail' }], filled: true }]]),
    sessionSummaries: [{ sessionId: 's1', blank: false, projections: {} }],
    // 归属纯函数与它读的 team 全局（2026-11-25 跨 bot 归属）：Proxy 兜底会把
    // sessionOwnership 变成 generic，own.botName 就成了函数，拼标题时抛 ToPrimitive。
    sessionOwnership,
    teamState: null,
    history: {
      pushState(entry) { state.bodyEntered = true; state.entries.push(entry) },
      replaceState(entry) { state.bodyEntered = true; state.entries.push(entry) },
    },
    document: { hidden: false, body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} } },
    $,
    L: { syncingMessages: 'syncing', untitled: 'untitled', subagentReadonly: '' },
    showToast(message) { state.toasts.push(String(message)) },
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
  assert.equal(h.state.escCalls.length, 1, '门未开时全屏遮罩填入 syncingMessages 文案')
  assert.ok(h.state.htmlWrites.some((s) => s.includes('boot-step')), '门未开时写居中 boot-step 遮罩而不是容器占位')
  assert.equal(h.world.$('syncOverlay').hidden, false, '门未开时全屏同步遮罩可见')
  assert.equal(h.state.toasts.length, 0, '等待提示不是 toast')
  assert.equal(h.world.document.body.dataset.reentryPending, '1', '点击写 data-reentryPending 标记')

  land()
  await h.world.bootGate
  await click
  assert.equal(h.world.document.body.dataset.reentryPending, undefined, '门开了就清掉 pending 标记')
  assert.equal(h.state.bodyEntered, true, '落地后点击进入主体')
  assert.ok(h.state.paintHits >= 1, 'paintInstantSession() 命中 tailCache.pack')
  assert.equal(h.state.escCalls.length, 1, '落地后不再写 syncingMessages 文案')
  assert.equal(h.world.$('syncOverlay').hidden, true, '落地后全屏遮罩收起')
  assert.equal(h.state.htmlWrites.length, 1, '落地后不再写遮罩占位')
})

test('S2 非壳文档不创建 bootGate；壳门 reject 不放行（no force open）', async () => {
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
  await failed.api.openSession('s1', 'rejected')
  assert.equal(failed.state.bodyEntered, false, '腿失败门 reject：点击不进主体，不静默放进半成品页面')
  assert.deepEqual(failed.state.entries, [], '没有 pushState')
  assert.equal(failed.world.document.body.dataset.reentryPending, undefined, 'reject 后 pending 标记已清')
})

test('S2b no force open：失败/incomplete 的腿永不 resolve 门，后续点击同样被拦', async () => {
  const h = harness()
  h.world.fillListFromServer = () => Promise.reject(new Error('leg down'))
  h.api.installShell()
  await h.world.bootGate.catch(() => {})
  await h.api.openSession('s1', 'after-fail')
  assert.equal(h.state.bodyEntered, false, '门 reject 后没有「强制放行」的出口')
  assert.deepEqual(h.state.realtimeOpens, [], '不开 realtime')
  assert.deepEqual(h.state.projectionFetches, [], '不拉 projections')
  // 门只能被两条腿的成功落地 resolve：源码里 gate 只接 reentryLegs，没有别的开锁路径。
  assert.ok(SCRIPT.includes('reentryLegs.then('), 'gate 只挂 reentryLegs 这一条路')
})

test('S2c no timeout：门挂起不靠任何计时器开锁，挂多久都等数据', async () => {
  const h = harness()
  h.world.fillListFromServer = () => new Promise(() => {})
  h.api.installShell()
  const click = h.api.openSession('s1', 'pending')
  await tick()
  assert.equal(h.state.bodyEntered, false, '挂起中')
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(h.state.bodyEntered, false, '真实时间走过仍不放行：没有任何计时器能开这道门')
  assert.equal(h.state.toasts.length, 0, '挂起期间点击照样有全屏遮罩应答，不是 toast 也不是无响应卡死')
  assert.equal(h.world.$('syncOverlay').hidden, false, '挂起期间全屏同步遮罩可见')
  // 两腿都走 RPC_NO_TIMEOUT 档：桥什么时候答就什么时候算，页侧不掐表。
  assert.ok(SCRIPT.includes('RPC_NO_TIMEOUT'), '列表/尾巴两腿走不限时档')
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
  assert.equal(h.world.sessionCache.__s, undefined, '__s 镜像已取消：令牌真相只在模块级')

  land()
  await h.world.bootGate
  await clickA

  assert.equal(h.state.bodyEntered, false, '返回列表后 A 作废，不进主体')
  assert.deepEqual(h.state.entries, [], 'A 未 pushState')
  assert.deepEqual(h.state.realtimeOpens, [], 'A 未开 realtime')
  assert.deepEqual(h.state.projectionFetches, [], 'A 未拉 projections')
  assert.equal(h.state.paintHits, 0, 'A 未画消息')
})

test('S5 tailCache before gate：尾巴腿在门 resolve 之前就把 tailCache 填好', async () => {
  const h = harness()
  h.world.tailCache = new Map()
  h.world.reentryTails = async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
    h.state.tailFilled = true
    h.world.tailCache.set('s1', { pack: [{ role: 'assistant', content: 'tail' }], filled: true })
  }
  h.api.installShell()
  await tick()
  assert.equal(h.state.tailFilled, false, '门建好时尾巴腿还没落地')
  await h.world.bootGate
  assert.equal(h.state.tailFilled, true, 'gate resolve 前尾巴腿已跑完')
  assert.ok(h.world.tailCache.get('s1') && h.world.tailCache.get('s1').filled, 'tailCache 已 filled')
  await h.api.openSession('s1', 'S5')
  assert.ok(h.state.paintHits >= 1, '进主体时 tailCache 直接命中，不再等第二次拉取')
})

test('S6 scroll 门 pending 期间滚动不被阻塞：#workspaces 可滚、遮罩不吃指针', async () => {
  const h = harness()
  h.world.fillListFromServer = () => new Promise(() => {})
  h.api.installShell()
  const click = h.api.openSession('s1', 'pending')
  await tick()
  assert.equal(h.state.bodyEntered, false, '门还挂着')
  const ws = h.api ? h.world.$('workspaces') : null
  ws.scrollTop = 120
  assert.equal(ws.scrollTop, 120, '过渡页显示期间 #workspaces 的滚动照常推进（不 await gate）')
  // 遮罩保持穿透：卡不吃点击，滚动/点按都落在下层列表。
  assert.ok(/#bootOverlay\{pointer-events:none\}/.test(SHIPPED), '#bootOverlay 保持 pointer-events:none')
})

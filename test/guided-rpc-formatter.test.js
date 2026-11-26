// Regression lock (2026-10-21): the guided pages' rpc() built its boot-ladder
// formatter as a bare string (`zh?v+' 个工作区':v+' ws'`) instead of an arrow
// function, so every rpc() call threw `ReferenceError: v is not defined` before
// the request ever left the page. Both the reconnect page and the PIN page then
// dead-ended on "暂时无法连接桌面端" / "页面没打开成功" no matter how healthy the
// bridge was. The break shipped in e19957d and stayed invisible because a phone
// with a live session never renders these pages — only a phone that just lost its
// session does, which is exactly the moment reconnection has to work.
// This runs the generated page script (the same text the phone receives) against
// a stub DOM and asserts the request really goes out.
//
// 2026-11-19：引导页的计数器官族（paintStageSums / countUp / sumsReady / stageSums /
// ROW_UNIT / stepCountEl / gateLadder …）已整体删除，数字只剩桥侧 preloadMessageCount
// 一个口径。本文件因此只留 rpc() 请求面与「两页不画阶梯」的守门断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootRangeCap, renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

function stubElement(extra = {}) {
  return {
    textContent: '',
    className: '',
    hidden: false,
    disabled: false,
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    focus() {},
    remove() {},
    ...extra
  }
}

function extractScript(render) {
  const match = render.match(/<script[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(match, 'page script missing')
  return match[1]
}

function buildHarness({
  html,
  workspaces = [{ name: 'w1' }, { name: 'w2' }],
  sessions = [
    { sessionId: 's1', updatedAt: Date.now() },
    { sessionId: 's2', updatedAt: Date.now() }
  ],
  pinned = [],
  tailStage = null,
  tailMessages = 0
} = {}) {
  const script = extractScript(html)
  const requests = []
  const fetchStub = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    requests.push({ url, body })
    if (body?.method === 'session.tails') {
      // 尾包腿的真回包形状（lib/bridge.js 的 session.tails 分支）：value 带 tails 与
      // messages，`stage` 才是 rpc() 那一跳要喂的格子。默认不给 stage（桥侧没下发），
      // 只有要看守 quiet 开关的用例才传 tailStage。
      const reply = { ok: true, value: { tails: { s1: { events: [] } }, messages: tailMessages } }
      if (typeof tailStage === 'number') reply.stage = { messages: tailStage }
      return { url: `http://bridge${url}`, status: 200, ok: true, async json() { return reply } }
    }
    const value =
      body?.method === 'workspace.list'
        ? { items: workspaces, pinnedSessionIds: pinned }
        : body?.method === 'session.list'
          ? { items: sessions }
          : {}
    return { url: `http://bridge${url}`, status: 200, ok: true, async json() { return { ok: true, value } } }
  }
  const scope = {
    document: {
      getElementById: () => stubElement(),
      querySelector: () => stubElement(),
      addEventListener() {},
      body: stubElement()
    },
    navigator: { serviceWorker: undefined, sendBeacon() { return true } },
    window: { addEventListener() {} },
    fetch: fetchStub,
    matchMedia: () => ({ matches: true }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    sessionStorage: { setItem() {}, getItem: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    location: { pathname: '/disconnected', hostname: 'bridge', href: 'http://bridge/disconnected', replace() {} },
    history: { replaceState() {} },
    setTimeout,
    clearTimeout,
    addEventListener() {},
    URL,
    JSON,
    Object,
    Array,
    Number,
    Math,
    Date,
    String,
    Boolean,
    Promise,
    Error,
    tailHave: () => ({}),
  }
  const names = Object.keys(scope)
  const factory = new Function(...names, `${script}\nreturn { rpc, bgTails }`)
  return { api: factory(...names.map((name) => scope[name])), requests, script }
}

test('reconnect page: rpc() sends the request instead of throwing', async () => {
  const { api, requests } = buildHarness({ html: renderMobileReconnectPage('zh', 'tunnel', {}) })
  const value = await api.rpc('workspace.list')
  const workspaceCalls = requests.filter((r) => r.body.method === 'workspace.list')
  assert.equal(workspaceCalls.length, 1, 'rpc() must reach the bridge')
  assert.equal(workspaceCalls[0].url, '/api/rpc')
  assert.equal(value.items.length, 2)
})

test('reconnect page: rpc() hands back the session list it read', async () => {
  const { api, requests } = buildHarness({ html: renderMobileReconnectPage('zh', 'tunnel', {}) })
  const value = await api.rpc('session.list', { limit: 10 })
  assert.equal(requests.filter((r) => r.body.method === 'session.list').length, 1)
  assert.equal(value.items.length, 2)
})

test('reconnect page: rpc() keeps the pinned ids the bridge hands back', async () => {
  const { api } = buildHarness({
    html: renderMobileReconnectPage('zh', 'tunnel', {}),
    pinned: ['pinned-1']
  })
  const value = await api.rpc('workspace.list')
  assert.deepEqual(value.pinnedSessionIds, ['pinned-1'])
})

test('reconnect page: only the 24-hour window and the pins reach the session count', async () => {
  // 用户 2026-10-27：「冷启动时显示的会话数量有问题，上面显示 1000 多，这肯定是有问题的。
  // 它应该只显示我们规则里的 24 小时 + 置顶的数量」。这台机器攒了 6835 个历史会话，
  // items.length 读到 6835，而首页只会显示置顶与一天之内更新过的那几行。
  const now = Date.now()
  const stale = now - 3 * 24 * 60 * 60 * 1000
  const tasks = [
    { sessionId: 'old1', updatedAt: stale },
    { sessionId: 'old2', updatedAt: stale },
    { sessionId: 'pinned-old', updatedAt: stale },
    { sessionId: 'fresh1', updatedAt: now - 60_000 },
    { sessionId: 'fresh2', updatedAt: now - 120_000 }
  ]
  assert.equal(
    bootRangeCap(tasks, now, new Set(['pinned-old'])),
    3,
    'two fresh rows plus one pinned row, not the five the catalogue holds'
  )
})

test('reconnect page: an all-stale catalogue still counts one row', async () => {
  // 与主页 bootRangeCap 同一个地板：窗口里一行都没有时首页仍会显示至少一行，
  // 阶梯就该数 1，读者看到的数字要等于他接下来真看到的行数。
  const stale = Date.now() - 30 * 24 * 60 * 60 * 1000
  const tasks = [
    { sessionId: 'a', updatedAt: stale },
    { sessionId: 'b', updatedAt: stale }
  ]
  assert.equal(bootRangeCap(tasks, Date.now(), new Set()), 1, 'nothing inside the window still leaves the one row the landing paints')
})

test('reconnect page: subagent rows stay out of the session count', async () => {
  // 主页把这些行交给子代理栏（splitSubagentRows），它们不在会话列表里；
  // 阶梯数的是「首页会显示的行」。
  const now = Date.now()
  const tasks = [
    { sessionId: 'main1', updatedAt: now },
    { sessionId: 'sub1', origin: 'subagent', updatedAt: now },
    { sessionId: 'sub2', origin: 'subagent', updatedAt: now }
  ].filter((row) => row.origin !== 'subagent')
  assert.equal(bootRangeCap(tasks, now, new Set()), 1, 'subagent rows never reach the landing count')
})

test('reconnect page: english locale rpc() reaches the bridge the same way', async () => {
  const { api, requests } = buildHarness({ html: renderMobileReconnectPage('en', 'tunnel', {}) })
  const value = await api.rpc('workspace.list')
  assert.equal(requests.filter((r) => r.body.method === 'workspace.list').length, 1)
  assert.equal(value.items.length, 2)
})

test('PIN page: rpc() sends the request the PIN submit needs', async () => {
  const { api, requests } = buildHarness({ html: renderPairingPinPage('zh') })
  await api.rpc('session.list', { limit: 10 })
  assert.equal(requests.filter((r) => r.body.method === 'session.list').length, 1)
})

test('the in-flight odometer is gone, so no row can show a numbers-only fake', () => {
  // countCrawl used to move each row on every animation frame from the instant the
  // request left. Three rows started in the same tick, so all three read the same
  // number, and that number was elapsed time rather than a count (user 2026-10-21:
  // "数字都是一样的，并且数字明显是错的"). Nothing may bring it back.
  for (const html of [renderMobileReconnectPage('zh', 'tunnel', {}), renderPairingPinPage('zh')]) {
    const script = extractScript(html)
    assert.equal(script.includes('countCrawl('), false, 'no countCrawl() call site may remain')
    assert.equal(script.includes('function countCrawl('), false, 'the odometer organ itself is deleted')
  }
})

test('no guided page ships a count-up organ any more', () => {
  // 2026-11-19：页侧第二套画数器官整族删除。数字只在桥侧算一次（preloadMessageCount），
  // 页面只消费 boot 载荷里的 stageSummary，不再自己补间、不再自己数。
  for (const html of [renderMobileReconnectPage('zh', 'tunnel', {}), renderPairingPinPage('zh')]) {
    const script = extractScript(html)
    for (const organ of [
      'function countUp(',
      'function paintStageSums(',
      'function stepCountEl(',
      'function releaseCount(',
      'function paintCount(',
      'function setCount(',
      'const ROW_UNIT=',
      'const stageSums=',
      'let ladderGated=',
      'function gateLadder('
    ]) {
      assert.equal(script.includes(organ), false, `${organ} must not come back`)
    }
  }
})

// ---------------------------------------------------------------------------
// 尾包腿的执行级守卫（打回单 2，2026-11-09）
//
// session.tails 的 stage 是请求集合里的局部子集和，不是全量真值：任何一腿把它画上
// 卡，卡上数字就不等于点进去真画出来的量。四格只认 /api/boot 的 stageSummary。
// 下面两条走**真** `bgTails(quiet)` → 真 `rpc()` 一跳，分别取 quiet 开／关两种调用。
//
// 尾包腿的真回包形状与真 fetch 都走 buildHarness 的 tailStage 选项（见上）。

/** 三趟阶梯读落地（出货页同一条门），尾包腿这时才交得出非空集合。 */
async function settleStageReads(api) {
  await api.rpc('workspace.list')
  await api.rpc('session.list')
  await api.rpc('bot.team')
}

/**
 * 尾包腿用得上的夹具：两个会话被工作区认领——不认领的话 unclaimedSessionIds()
 * 会把它们整个划进 ungrouped，bootPreloadIds() 交回空集合，尾包腿根本不发；
 * `tailStage` 让桥侧回包带上 `stage`，quiet 开关就守在这一跳上。
 */
function tailLegHarness() {
  return buildHarness({
    html: renderPairingPinPage('zh'),
    workspaces: [{ name: 'w1', sessionIds: ['s1', 's2'] }],
    tailStage: 40,
    tailMessages: 40
  })
}

test('PIN page: the real tail leg stays quiet — one hop, and no counted cell', async () => {
  const { api, requests, script } = tailLegHarness()
  await settleStageReads(api)
  const pack = await api.bgTails(true)
  assert.equal(pack.messages, 40, 'the real bgTails did go out and come back')
  assert.equal(
    requests.filter((r) => r.body.method === 'session.tails').length,
    1,
    'and it went out through the real rpc wrapper, not a stub'
  )
  assert.equal(script.includes('stageSummary'), false, 'the tail leg has no card field to paint into')
})

test('PIN page: the real tail leg never becomes a counted cell, quiet or not', async () => {
  const { api, requests, script } = tailLegHarness()
  await settleStageReads(api)
  await api.bgTails()
  assert.equal(requests.filter((r) => r.body.method === 'session.tails').length, 1, 'the real tail request still goes out')
  assert.equal(script.includes('stage.messages'), false, 'the tail leg reading must never reach a page-side counter')
  assert.equal(script.includes('value.messages'), false, 'nor through the value bag')
})

test('APPLY: neither guide page paints a ladder, yet both still connect and hand off', () => {
  const count = (s, needle) => s.split(needle).length - 1
  // 两页都不画阶梯。D4 后两页都不再预取四腿：PIN 提交只验 PIN 与跳转，
  // 所以「读还在、载荷还在」两页都不成立。
  const reconnect = extractScript(renderMobileReconnectPage('zh', 'lan', {}))
  assert.equal(reconnect.includes('STAGE_ROWS'), false, 'reconnect: no row table')
  assert.equal(reconnect.includes('gateLadder();'), false, 'reconnect: no ladder gate call')
  assert.equal(reconnect.includes("withRetry(()=>rpc('workspace.list'))"), false, 'reconnect: no four-read preload (D4)')
  assert.equal(reconnect.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), false, 'reconnect: no boot payload preload (D4)')
  assert.equal(count(reconnect, 'markBooted();'), 1, 'reconnect: hand-off marked once')
  const pairing = extractScript(renderPairingPinPage('zh'))
  assert.equal(pairing.includes('STAGE_ROWS'), false, 'pairing: no row table')
  assert.equal(pairing.includes('gateLadder();'), false, 'pairing: no ladder gate call')
  assert.equal(pairing.includes("withRetry(()=>rpc('workspace.list'))"), false, 'pairing: no four-read preload (R1)')
  assert.equal(pairing.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), false, 'pairing: no boot payload preload (R1)')
  assert.ok(pairing.includes('verifyPin('), 'pairing: still verifies the PIN')
  assert.ok(pairing.includes("location.replace('/')"), 'pairing: still hands off to the landing page')
  assert.equal(count(pairing, 'markBooted();'), 1, 'pairing: hand-off marked once')
})
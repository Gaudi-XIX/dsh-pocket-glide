// Regression assertions for change 2026-11-18-bugfix-pocket-glide-reentry-reconcile-freshness.
//
// 痛点①点链接重进主页会话状态不更新。根因链：shell 重进补拉走
// session.list(force=false) → 60s 地板返陈旧目录 → 用陈旧目录算指纹 →
// notModified=true → 页面跳过 sessionSummaries 重建。
// 修法只有一处：shell 重进那一趟带 reentry:true，桥侧据此走
// cachedSessionList(true) 真读；其余调用点、地板、指纹、notModified 全不动。
//
// 本文件用执行级断言（真实 forwardRpc / 真实地板逻辑）而非字符层 grep 守行为：
//   T3-1 reentry:true → cachedSessionList(true)；其余字面值仍 false
//   T3-2 非重进读仍命中 60s 地板
//   T3-3 真目录未变仍回 notModified（force 读之后判定不变）
//   T3-4 force 读不写 floor（不推迟下一次页读）
//   T3-5 页面只有壳分路带 reentry:true，补拉/轮询/返回前台均不带
//   T3-6 尾巴开关键缺失契约逐字不变
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LanMobileBridge } from '../lib/bridge.js'

const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')
const pageSource = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')

const count = (hay, needle) => hay.split(needle).length - 1
function slice(hay, start, end) {
  const a = hay.indexOf(start)
  assert.notEqual(a, -1, 'start anchor missing: ' + start)
  const b = hay.indexOf(end, a + start.length)
  assert.notEqual(b, -1, 'end anchor missing: ' + end)
  return hay.slice(a, b + end.length)
}
const rows = (n) => Array.from({ length: n }, (_, i) => ({ sessionId: 's' + i, updatedAt: 1000 + i }))

// 桩 A：把 cachedSessionList 换成 spy，只验证路由到了哪个 force 值。
function makeSpyBridge(seen, items = rows(3)) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.cachedSessionList = async (force) => {
    seen.push(force)
    return { ok: true, value: { items: items.map((i) => ({ ...i })) } }
  }
  return bridge
}

// 桩 B：保留真实 cachedSessionList/fetchSessionList，只桩 Host，走真实地板逻辑。
// 形态取自 test/session-list-floor.test.js 的 makeBridge。
function makeFloorBridge(calls, items = rows(3)) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.noteSavings = () => {}
  bridge._calls = calls
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'session/list') return { ok: true, value: { items: items.map((i) => ({ ...i })) } }
    return { ok: true, value: {} }
  }
  return bridge
}
const listCalls = (bridge) => bridge._calls.filter((e) => e === 'session/list').length
// 过 10s TTL 但不过 60s 地板，逼非 force 读落到 fetchSessionList 的地板判定。
const expireTtl = (bridge) => { bridge._sessionListCache.at = Date.now() - 20000 }

// --- T3-1 reentry 标记驱动 force --------------------------------------------

test('T3-1 reentry:true routes session.list to cachedSessionList(true); every other value stays false', async () => {
  const seen = []
  const bridge = makeSpyBridge(seen)
  await bridge.forwardRpc('session.list', { reentry: true })
  await bridge.forwardRpc('session.list', { reentry: false })
  await bridge.forwardRpc('session.list', {})
  await bridge.forwardRpc('session.list', { reentry: 'true' })
  assert.deepEqual(seen, [true, false, false, false], 'only the literal boolean true forces')
})

// --- T3-2 非重进仍吃地板 -----------------------------------------------------

test('T3-2 a non-reentry read still hits the 60s floor', async () => {
  const calls = []
  const bridge = makeFloorBridge(calls)
  await bridge.forwardRpc('session.list', {})
  assert.equal(listCalls(bridge), 1, 'first non-reentry read pays the Host')
  assert.ok(typeof bridge._sessionListFloorAt === 'number', 'the read set the floor')
  expireTtl(bridge)
  await bridge.forwardRpc('session.list', {})
  assert.equal(listCalls(bridge), 1, 'second non-reentry read is floored — no new Host round trip')
})

// --- T3-3 真目录未变仍 notModified ------------------------------------------

test('T3-3 a real unchanged catalogue still answers notModified under reentry', async () => {
  const calls = []
  const bridge = makeFloorBridge(calls, rows(6))
  const first = await bridge.forwardRpc('session.list', { reentry: true })
  assert.equal(first.ok, true)
  assert.match(first.value.fingerprint, /^[A-Za-z0-9_-]{10}$/, 'a stamp came back from the real read')
  const second = await bridge.forwardRpc('session.list', { reentry: true, fingerprint: first.value.fingerprint })
  assert.deepEqual(second.value, { notModified: true, fingerprint: first.value.fingerprint }, 'same real rows still short-circuit the payload')
  assert.equal(listCalls(bridge), 2, 'both reentry trips paid the Host; only the payload was saved')
})

// --- T3-4 force 读不写 floor -------------------------------------------------

test('T3-4 a reentry force read refreshes rows but never moves the floor', async () => {
  const calls = []
  const bridge = makeFloorBridge(calls)
  await bridge.forwardRpc('session.list', {})
  const floor = bridge._sessionListFloorAt
  assert.ok(typeof floor === 'number', 'a non-force read owns the floor')
  expireTtl(bridge)
  await bridge.forwardRpc('session.list', { reentry: true })
  assert.equal(listCalls(bridge), 2, 'force bypassed the floor and really read')
  assert.equal(bridge._sessionListFloorAt, floor, 'force did not defer the next page read')
  expireTtl(bridge)
  await bridge.forwardRpc('session.list', {})
  assert.equal(listCalls(bridge), 2, 'the next non-reentry read is still inside its own minute')
})

// --- T3-5 统一形状后没有标记的壳重进补拉腿 --------------------------------
// 收卡门/重进尾巴腿退役后，页面唯一的补拉点是 bootListPartial 那处裸调用；
// reentry:true 的标记调用随壳分路一起消失。桥侧 session.list 的 reentry 选项
// 仍保留（判据 6 不回退既有口径），但页面这一侧不再有第二趟并发腿。
test('T3-5 the page has no marked reentry leg; the two unmarked top-ups stay', () => {
  // 2026-12-04（fix-pocket-boot-payload-slim）：第二条补拉腿进场——首发包不再带
  // 归档/隐藏 id 名单（ws.idListsDeferred），handoff 文档进主页后要补一趟
  // fillListFromServer 把名单与全量行集拿回。两处都是裸调用，仍无 reentry 标记。
  assert.equal(count(pageSource, 'fillListFromServer('), 3, 'one definition plus two unmarked call sites')
  assert.equal(count(pageSource, 'opts&&opts.reentry===true'), 1, 'the guard lives in fillListFromServer only')
  assert.equal(count(pageSource, 'reentry:true'), 0, 'no marked call remains after the shell arm retired')
  assert.equal(count(pageSource, 'void fillListFromServer().then('), 2, 'partial-boot top-up + deferred id-list pull, both unmarked with a post-fill recheck')
  assert.equal(count(pageSource, 'else if(boot&&boot.ws&&boot.ws.idListsDeferred===true)void fillListFromServer().then('), 1,
    'the deferred id-list pull is the second leg and only fires when the boot said the lists are deferred')
  assert.equal(count(pageSource, "if(window.__POCKET_BOOT_STATE__==='shell')"), 0, 'the shell arm is gone')
})

// --- T3-6 尾巴开关键随统一形状一起退役 ------------------------------------
test('T3-6 no tails-off shape survives: every boot carries the tail pack', () => {
  assert.equal(count(bridgeSource, ['const with', 'Tails = options.tails !== false'].join('')), 0, 'the shell gate is gone')
  assert.equal(count(bridgeSource, ['...(with', 'Tails ? { tails } : {})'].join('')), 0, 'tails is unconditional now')
  assert.equal(count(bridgeSource, 'BOOT_PAYLOAD_CAP_BYTES = 300_000'), 1, 'one cap remains for every document')
})

// --- T3-7 重进后的列表状态 = 本次强制刷新结果 --------------------------------
// 进主页那一刻的列表（未读/排序/数量）必须等于 reentry 强制刷新拿回的目录，
// 不是 floor 里的陈旧目录：先把 3 行旧目录灌进缓存与地板，Host 换成 5 行新
// 目录（新会话、顺序反转），再走一次 reentry:true，读回的行集必须是新目录。

test('reentry list state equals the forced-refresh result, not the floored cache', async () => {
  const staleRows = rows(3)
  const freshRows = [
    { sessionId: 's-new', updatedAt: 3000, running: true },
    { sessionId: 's2', updatedAt: 1002 },
    { sessionId: 's1', updatedAt: 1001 },
    { sessionId: 's0', updatedAt: 1000 },
    { sessionId: 's-older', updatedAt: 900 },
  ]
  const calls = []
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge._calls = calls
  bridge._hostRows = staleRows
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'session/list') return { ok: true, value: { items: bridge._hostRows.map((i) => ({ ...i })) } }
    return { ok: true, value: {} }
  }

  // 非重进读把陈旧目录灌进缓存与地板。
  const stale = await bridge.forwardRpc('session.list', {})
  assert.equal(stale.ok, true)
  assert.equal(stale.value.items.length, 3, 'the stale catalogue is cached first')
  assert.deepEqual(stale.value.items.map((i) => i.sessionId), ['s0', 's1', 's2'], 'stale order')
  expireTtl(bridge)

  // Host 换新目录；重进这一趟必须把新目录原样带回来。
  bridge._hostRows = freshRows
  const fresh = await bridge.forwardRpc('session.list', { reentry: true })
  assert.equal(fresh.ok, true)
  const got = fresh.value.items
  assert.equal(got.length, freshRows.length, '数量等于本次强制刷新结果')
  assert.deepEqual(got.map((i) => i.sessionId), freshRows.map((i) => i.sessionId), '排序等于本次强制刷新结果的行序')
  assert.equal(got.find((i) => i.sessionId === 's-new').running, true, '新会话的运行态原样透传（进主页即看到）')
  assert.equal(listCalls(bridge), 2, 'the reentry read really paid the Host')
})

// App-shell cache must be able to paint the list on its own (change
// 2026-11-05-bugfix-pocket-reentry-shell-cache-deadlock, J3 option ①).
//
// The live failure: closing the PWA clears sessionStorage, and the NEXT open was
// answered from a cached shell that carried only the seven-number stageSummary —
// no workspace or session rows at all. The page therefore had no `ws`/`sess`, fell
// into `await loadListData()`, and that is the five-leg path that did not deliver
// under the tunnel. The fix is that the document the worker caches ships the same
// rows the landing paints (still without the tails bundle), so `takeHandoffBoot`
// finds a real payload and the first frame is the list.
//
// Proven in two halves, because neither half alone is the contract:
//   1. the REAL bridge really answers `/?revalidate=1` with rows in the document
//      (and still with neither tails nor the embedded payload's bytes);
//   2. the REAL service worker script really puts that document into `/__shell__`,
//      so the next cold open reads rows out of the cache.
// House pattern as in pages-scroll-anchors: the worker runs for real through
// `new Function` against a stubbed Cache/fetch world — no browser needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderServiceWorker, botStage } from '../lib/pages.js'
import { startBridge, httpFetch } from './helpers.js'

const ROSTER_MAIN = { id: 'b-main', name: '主 Bot' }
const ROSTER_OTHERS = [{ id: 'b2', name: '副 Bot' }]
const ROSTER_ROOMS = [{ id: 'r1', name: '群一' }]
const ROSTER_SESSIONS = ['s-main', 's-other-1', 's-room-1']
const ROSTER_ROWS = ROSTER_SESSIONS.map((sessionId) => ({ sessionId, updatedAt: Date.now() - 60_000, projections: { asOfSeq: 10 } }))
const ROSTER_VALUE = {
  workspaceId: 'w-bot',
  mainBotIds: [ROSTER_MAIN.id],
  bots: [ROSTER_MAIN, ...ROSTER_OTHERS],
  rooms: ROSTER_ROOMS,
}

function embeddedBoot(html) {
  const match = html.match(/window\.__POCKET_BOOT__=([\s\S]*?)<\/script>/)
  return match ? JSON.parse(match[1]) : null
}

/** 与 session-tails.test.js 的 userRecord 同形：一页一条用户消息。 */
function pageRecord() {
  return { seq: 1, event: { type: 'user/message', time: Date.now() - 60_000, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] }, stream: 'x', header: 'h', meta: 'm' } } }
}

/** 真桥：假 harness 供会话行 + roster state，快照给工作区卡。 */
async function readyBridge() {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) =>
        pathname === '/api/session/list' ? { ok: true, value: { items: ROSTER_ROWS } }
        : pathname === '/api/session/events' ? { ok: true, value: { records: [pageRecord()], hasMore: false } }
        : undefined,
      botRespond: (endpoint) => (endpoint === 'state' ? { ok: true, value: ROSTER_VALUE } : undefined),
    },
  })
  t.bridge.workspaceSnapshot = {
    items: [{ workspaceId: 'w-mine', name: 'Mine', paths: [], sessionIds: ROSTER_SESSIONS }],
    pinnedSessionIds: [],
  }
  const cookie = await t.pairMobile()
  // 走一趟普通文档：`_sessionListValue` / `_landingMessages` 是那一趟落进缓存的 held 值。
  await httpFetch(t.base + '/', { headers: { cookie } })
  t.bridge._botTeamValue = undefined
  t.bridge.botWorkspaceCache = undefined
  t.bridge.botRosterFlight = null
  return { t, cookie }
}

test('J3 the revalidated document ships the rows the landing paints, with tails', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const shellRes = await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })
    assert.equal(shellRes.status, 200)
    assert.equal(shellRes.headers.get('x-pocket-cache'), 'app', '文档仍是 app-shell 缓存候选')
    const shell = await shellRes.text()
    const boot = embeddedBoot(shell)
    assert.ok(boot, '七数门全绿 ⇒ 文档里必须有 boot')
    // 这两格就是「首帧能不能画出列表」的全部条件（pages.js:3654 handoff 判据）。
    assert.equal(typeof boot.ws, 'object', '工作区行集随文档下发')
    assert.equal(typeof boot.sess, 'object', '会话行集随文档下发')
    assert.ok(Array.isArray(boot.sess.items), 'sess.items 是页面直接铺的行数组')
    assert.ok(boot.sess.items.length > 0, '行集非空——空数组等于没修')
    assert.equal('tails' in boot, true, '统一形状后尾巴包随任何文档下发（SW 缓存命中即有数据）')
    assert.equal(typeof boot.stageSummary, 'object', '七键摘要仍在，加载卡不改形状')
    assert.equal(boot.stageSummary.ready, true)
    // T5.2：embedded 文档腿与 /api/boot 腿同走一次 buildMobileBoot，
    // syncReady 与 messages 出自同一批 tails；两入口同字段才不会出现两套就绪口径。
    assert.equal(typeof boot.stageSummary.syncReady, 'boolean', 'embedded leg carries the same syncReady readiness flag')

    // 体积：文档必须落在 cap + 骨架的新 400 KB 档内，否则 J2「重进不该更慢」失守。
    const embedded = await (await httpFetch(t.base + '/', { headers: { cookie } })).text()
    assert.ok(shell.length <= 400_000, `文档 ${shell.length} B 必须落在 400 KB 档（K2），受 cap 300 KB 约束`)
    assert.ok(embedded.length <= 400_000, `导航文档 ${embedded.length} B 也必须落在 400 KB 档`)
    // K5：行集的三个数只有一个来源（`paintRows`），文档自己就得自证这一点。
    // 2026-11-25 裁定：第三格只数工作区会话行，BOT 卡行不算——sess.items 里多出的
    // BOT stub 行（如 r1）不进格上的数，故不再要求 sessions === 行集总数。
    const shellWsIds = boot.ws.items.flatMap((item) => item.sessionIds || [])
    assert.equal(boot.stageSummary.sessions, shellWsIds.length, 'sessions === 工作区卡上的行数（BOT 行不算）')
  } finally {
    await t.stop()
  }
})

test('J3 every document marked x-pocket-cache: app carries rows (no payload-less shell)', async () => {
  const { t, cookie } = await readyBridge()
  try {
    for (const path of ['/', '/?revalidate=1']) {
      const res = await httpFetch(t.base + path, { headers: { cookie } })
      if (res.headers.get('x-pocket-cache') !== 'app') continue
      const boot = embeddedBoot(await res.text())
      assert.ok(boot, `${path}: 带缓存标记就必须有 boot`)
      assert.equal(typeof boot.ws, 'object', `${path}: 带标记的文档不许缺 ws`)
      assert.equal(typeof boot.sess, 'object', `${path}: 带标记的文档不许缺 sess`)
    }
  } finally {
    await t.stop()
  }
})

// --- the shipped rows are the painted rows, one source ----------------------

test('K5 the shell ships exactly the rows its cards paint — no id twice, no id missing', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const boot = embeddedBoot(await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text())
    const ids = boot.sess.items.map((row) => row.sessionId)
    assert.equal(new Set(ids).size, ids.length, 'sess.items 里一个 id 只出现一次')
    const shellWsIds2 = boot.ws.items.flatMap((item) => item.sessionIds || [])
    assert.equal(ids.length - shellWsIds2.length,
      ids.filter((id) => !shellWsIds2.includes(id)).length,
      '行集总数 − 工作区行 = 非工作区行（BOT stub 行仍在首帧行集里，只是不进第三格）')
    assert.equal(boot.stageSummary.sessions, shellWsIds2.length, 'sessions === 工作区卡上的行数（2026-11-25：BOT 行不算会话）')

    const wsIds = boot.ws.items.flatMap((item) => item.sessionIds || [])
    for (const item of boot.ws.items) {
      assert.ok(Array.isArray(item.sessionIds), `${item.workspaceId}: 卡片带 sessionIds`)
      assert.ok(item.sessionIds.length <= item.sessionTotal, `${item.workspaceId}: 留着的 id 不超过原成员数`)
      assert.ok(item.sessionIds.every((id) => ids.includes(id)), `${item.workspaceId}: 卡上的 id 必须都在行集里`)
    }
    // BOT 三区的 id 由 `team` 推出来（页面用同一个 `botStage`），工作区卡不许再列一遍。
    const botIds = botStage(boot.team, [], { mainBot: '', otherBots: '', rooms: '' })
      .flatMap((card) => card.sessionIds || [])
    const overlap = botIds.filter((id) => wsIds.includes(id))
    assert.deepEqual(overlap, [], `BOT 会话只在 BOT 卡里出现一次：${overlap.join(', ')}`)
    const ungrouped = ids.filter((id) => !wsIds.includes(id) && !botIds.includes(id))
    assert.equal(wsIds.length + botIds.length + ungrouped.length, ids.length,
      '每张卡画的行数 + 未分组 = 行集总数（卡片数字与画出来的行同源）')
    assert.ok(ungrouped.length <= ids.length, '未分组只是行集里的一桶，不会另生行')
  } finally {
    await t.stop()
  }
})

// --- the worker really stores it -------------------------------------------

function swHarness({ respond, fireTimers = false } = {}) {
  const listeners = {}
  const store = new Map()
  const cachesStub = {
    async open(name) {
      let bucket = store.get(name)
      if (!bucket) { bucket = new Map(); store.set(name, bucket) }
      return {
        async put(key, res) { bucket.set(String(key), res) },
        async match(key) { return bucket.get(String(key)) },
      }
    },
    async keys() { return [...store.keys()] },
    async delete(name) { return store.delete(name) },
  }
  const selfStub = {
    location: { origin: 'https://pocket.test' },
    addEventListener: (type, fn) => { listeners[type] = fn },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  }
  const fetchStub = async (input) => respond(String(input))
  // `fireTimers` 让 SHELL_WAIT_MS 那道闸真的落下（默认只记录、不触发）：只有让它落下来，
  // 才能测「导航等了 10s 放弃之后，晚到的答案还写不写缓存」这件事。
  const setTimeoutStub = fireTimers
    ? (fn, ms) => { queueMicrotask(() => { try { fn() } catch {} }); return ms }
    : (fn, ms) => ms
  new Function('self', 'caches', 'Response', 'fetch', 'URL', 'setTimeout', renderServiceWorker())(
    selfStub, cachesStub, Response, fetchStub, URL, setTimeoutStub,
  )
  let answered = null
  const dispatch = async (request, { wait = true } = {}) => {
    answered = null
    const waitings = []
    await listeners.fetch({
      request,
      respondWith: (p) => { answered = p },
      waitUntil: (p) => { waitings.push(Promise.resolve(p).catch(() => {})) },
    })
    if (wait) await Promise.all(waitings)
    return answered ? await answered : undefined
  }
  return { install: async () => { await listeners.install({ waitUntil: (p) => p }) }, dispatch, store }
}

test('J3 the worker writes that shell into /__shell__, so a cold open reads rows from cache', async () => {
  const html = '<html><script>window.__POCKET_BOOT__={"ws":{"items":[]},"sess":{"items":[{"sessionId":"s1"}]}}</script></html>'
  const sw = swHarness({
    respond: () => new Response(html, { status: 200, headers: { 'x-pocket-cache': 'app', 'content-type': 'text/html' } }),
  })
  await sw.install()
  const first = await sw.dispatch({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/' })
  assert.equal(await first.text(), html, '网络活着时给出这一份')
  const bucket = sw.store.get('pocket-v3')
  // The worker keys the shell by the bare path constant it ships (`/__shell__`),
  // not by an absolute URL — that is the same key `cache.match(SHELL)` reads.
  const stored = bucket && bucket.get('/__shell__')
  assert.ok(stored, '带 x-pocket-cache: app 的文档被写进 /__shell__')
  assert.match(await stored.text(), /"sess":\{"items":\[\{"sessionId"/, '缓存里的正文带行集，关掉重进能画')
})

// --- 缓存优先 / 写缓存解耦 / 空壳不是壳（K1 K3 K4）-------------------------

const nav = () => ({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/' })
const rowShell = (id = 's1') =>
  `<html><script>window.__POCKET_BOOT__={"ws":{"items":[]},"sess":{"items":[{"sessionId":"${id}"}]}}</script></html>`

test('K1 a stored row shell answers the re-entry without waiting on the network', { timeout: 5000 }, async () => {
  const html = rowShell()
  // 网络这一侧永不给答案：导航要是真去等它，这条会挂住——故本 test 自带 5000 ms 上限，
  // 回归时由它判成一条明确的超时红，而不是挂死整套 npm test；仍不用 500 ms 墙钟伪装「等到网络」。
  const network = { settled: false }
  const neverAnswers = new Promise(() => {}).catch(() => {}).finally(() => { network.settled = true })
  const sw = swHarness({ respond: () => neverAnswers })
  sw.store.set('pocket-v3', new Map([
    ['/__shell__', new Response(html, { status: 200, headers: { 'content-type': 'text/html', 'x-pocket-shell-at': String(Date.now()) } })],
  ]))
  await sw.install()
  // `wait: false` 是这一条的全部：waitUntil 里那次复验永远不会回来，而导航已经拿到答案。
  const answer = await sw.dispatch(nav(), { wait: false })
  assert.equal(await answer.text(), html, '缓存里的行集就是答案，不等这一次网络')
  assert.equal(network.settled, false, '判据是「respond 从未 settle」，不是「500 ms 内返回」')
})

test('K3 an answer that arrives after the navigation gave up still lands in the cache', async () => {
  const html = rowShell('s-late')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const sw = swHarness({
    fireTimers: true,
    respond: () => gate.then(() => new Response(html, {
      status: 200, headers: { 'x-pocket-cache': 'app', 'content-type': 'text/html' },
    })),
  })
  await sw.install()
  const first = await sw.dispatch(nav())
  assert.match(await first.text(), /网络不可用/, '10 秒闸落下来 ⇒ 这一趟退到离线页')
  assert.equal(sw.store.get('pocket-v3').has('/__shell__'), false, '闸落下时缓存里还没有壳')

  release()
  // 落盘与导航解耦 ⇒ 不睡固定墙钟。按轮次让出事件循环直到壳落盘，上限 50 轮，
  // 超限就是「落盘没有发生」，断言会直接指出真因。SW 内部定时器由 harness 的
  // setTimeout 桩（fireTimers: true）在注册时自己推进，这里没有待推的定时器。
  let stored
  for (let round = 0; round < 50 && !stored; round += 1) {
    stored = sw.store.get('pocket-v3').get('/__shell__')
    if (!stored) await new Promise((resolve) => setImmediate(resolve))
  }
  assert.ok(stored, '晚到的答案照样写盘：写缓存与导航等不等解耦（三连重进靠它收敛）')
  assert.match(await stored.text(), /s-late/)
})

test('K4 an empty shell already in the cache is not a document: refetch, then the offline page', async () => {
  // 2026-11-05 那次死锁留下的正是这种壳：只有七键摘要，一行都画不出来。
  const empty = '<html><script>window.__POCKET_BOOT__={"stageSummary":{"ready":true,"sessions":20}}</script></html>'
  const sw = swHarness({ respond: () => { throw new TypeError('network down') } })
  sw.store.set('pocket-v3', new Map([
    ['/__shell__', new Response(empty, { status: 200, headers: { 'content-type': 'text/html', 'x-pocket-shell-at': String(Date.now()) } })],
  ]))
  await sw.install()
  const body = await (await sw.dispatch(nav())).text()
  assert.match(body, /网络不可用/, '空壳不算壳：现取失败就退离线页，不拿空壳顶替')
  assert.doesNotMatch(body, /"stageSummary"/, '画不出列表的空壳不会被当成答案交出去')
})

// --- M2 壳龄契约：壳自证写入时刻，消费方读证据不读时间 ------------------------
const shellAt = (html, at) => new Response(html, {
  status: 200,
  headers: { 'content-type': 'text/html', 'x-pocket-shell-at': String(at) },
})

test('M2 a shell written inside the age window still answers the re-entry', async () => {
  const html = rowShell('s-fresh')
  const sw = swHarness({ respond: () => { throw new TypeError('network down') } })
  sw.store.set('pocket-v3', new Map([['/__shell__', shellAt(html, Date.now() - 1000)]]))
  await sw.install()
  const body = await (await sw.dispatch(nav())).text()
  assert.equal(body, html, '窗内的壳照常命中，不因为加了龄期判据就退回网络')
})

test('M2 a shell older than the window is a miss: network first, offline page when it fails', async () => {
  const html = rowShell('s-ancient')
  const sw = swHarness({ respond: () => { throw new TypeError('network down') } })
  sw.store.set('pocket-v3', new Map([['/__shell__', shellAt(html, Date.now() - 61000)]]))
  await sw.install()
  const body = await (await sw.dispatch(nav())).text()
  assert.match(body, /网络不可用/, '超窗壳不得顶替：现取失败就退离线页')
  assert.doesNotMatch(body, /s-ancient/, '上一份快照的行集不许当首帧交出去')
})

test('M2 a shell with no readable age header is a miss (old worker wrote it)', async () => {
  const html = rowShell('s-nohead')
  const sw = swHarness({ respond: () => { throw new TypeError('network down') } })
  sw.store.set('pocket-v3', new Map([['/__shell__', new Response(html, {
    status: 200, headers: { 'content-type': 'text/html' },
  })]]))
  await sw.install()
  const body = await (await sw.dispatch(nav())).text()
  assert.match(body, /网络不可用/, '旧 worker 写的无头壳无法自证龄期 ⇒ 按 miss 处理')
  assert.doesNotMatch(body, /s-nohead/, '不能把无头壳当答案')
})
// --- M2 壳龄覆盖旁路：节流分支与 navigate 旁路不许裸 match -------------------

test('M2 the throttle branch does not hand back an over-age shell on a cold open', async () => {
  // 可达路径：一次 revalidate 拿到不带 x-pocket-cache: app 的文档 ⇒ storeShell 空转，
  // 但 lastRevalidateAt 照设（写盘成败不参与）；紧接着 60 s 内冷开。
  let phase = 'doc'
  const sw = swHarness({
    respond: () => { if (phase === 'doc') return new Response('<html><body>NET-A</body></html>', { status: 200, headers: { 'content-type': 'text/html' } }); throw new TypeError('network down') },
  })
  sw.store.set('pocket-v3', new Map([['/__shell__', shellAt(rowShell('s-ancient'), Date.now() - 61000)]]))
  await sw.install()
  await sw.dispatch({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/?revalidate=1' })
  phase = 'down'
  const body = await (await sw.dispatch(nav())).text()
  assert.match(body, /网络不可用/, '节流分支超窗即 miss：现取失败就退离线页')
  assert.doesNotMatch(body, /s-ancient/, '节流窗内也不许把上一份快照当首帧交出去')
})

test('M2 the throttle branch still answers with a shell inside the age window', async () => {
  let phase = 'app'
  const sw = swHarness({
    respond: () => {
      if (phase === 'app') return new Response(rowShell('s-fresh'), { status: 200, headers: { 'x-pocket-cache': 'app', 'content-type': 'text/html' } })
      throw new TypeError('network down')
    },
  })
  await sw.install()
  await sw.dispatch({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/?revalidate=1' })
  phase = 'down'
  const body = await (await sw.dispatch({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/?revalidate=1' })).text()
  assert.match(body, /s-fresh/, '窗内的壳照旧直接交回：加龄期判据不许退化成恒 miss')
})

test('M2 the navigate bypass does not hand back an over-age shell', async () => {
  const sw = swHarness({ respond: () => { throw new TypeError('network down') } })
  sw.store.set('pocket-v3', new Map([['/__shell__', shellAt(rowShell('s-ancient'), Date.now() - 61000)]]))
  await sw.install()
  const body = await (await sw.dispatch({ method: 'GET', mode: 'navigate', url: 'https://pocket.test/sessions' })).text()
  assert.match(body, /网络不可用/, 'navigate 旁路超窗即 miss：现取失败就退离线页')
  assert.doesNotMatch(body, /s-ancient/, '旁路不许把上一份快照当首帧交出去')
})

test('K2 a heavy row set stays under the document cap and the three numbers still agree', async () => {
  const bigRows = []
  for (let i = 0; i < 60; i += 1) {
    bigRows.push({
      sessionId: `h-${String(i).padStart(2, '0')}`,
      updatedAt: Date.now() - 60_000,
      projections: {
        values: {
          title: `重行 ${i}`,
          // 每条 ~1.6 KB：60 条远超旧壳 45 KB 裁行线，本卡后由
          // capBootPayload 的 tails 预算兜住（判据 5：上限 300 KB，不复活 1.1 MB 老账）。
          todos: Array.from({ length: 8 }, () => ({ text: 'x'.repeat(200), status: 'open' })),
        },
      },
    })
  }
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) =>
        pathname === '/api/session/list' ? { ok: true, value: { items: bigRows } } : undefined,
      // 七数门要求 bots/botSessions/rooms 都是数字：没有 roster 时壳根本不会带 boot，
      // 那样这条用例测的就不是预算护栏了（K4 已经单独钉住「空壳不算壳」）。
      botRespond: (endpoint) => (endpoint === 'state' ? { ok: true, value: ROSTER_VALUE } : undefined),
    },
  })
  try {
    t.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'w-a', name: 'A', paths: [], sessionIds: bigRows.map((row) => row.sessionId) }],
      pinnedSessionIds: [],
    }
    const cookie = await t.pairMobile()
    await httpFetch(t.base + '/', { headers: { cookie } })
    const shell = await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text()
    const boot = embeddedBoot(shell)
    assert.ok(boot, `重行集文档里没有 boot：${shell.slice(0, 300)}`)
    const bootBytes = Buffer.byteLength(JSON.stringify(boot))
    assert.ok(shell.length <= 400_000, `文档 ${shell.length} B 必须 ≤ 400 000（骨架 + cap，K2 新档）`)
    assert.ok(bootBytes <= 300_000 + 32_768, `boot ${bootBytes} B 必须落在 cap 300 KB + 尾包余量内`)
    assert.equal(boot.stageSummary.sessions, boot.ws.items.flatMap((item) => item.sessionIds || []).length,
      'sessions 与工作区卡上的行数仍同数（2026-11-25：BOT 行不算会话）')
    assert.ok(boot.sess.items.length >= bigRows.length,
      '统一形状后没有第二套裁行逻辑，重行集全保留（+BOT stub），体积交给 cap 300 KB')
    assert.ok(boot.ws.items.every((item) => item.sessionIds.length <= boot.sess.items.length), '卡上的 id 都在行集里')
  } finally {
    await t.stop()
  }
})

// --- 完整文档的 stale id 清单仍随文发行（M1/M2/M3；统一形状后壳与导航同档）----
//
// 真机（2026-11-06 00:50，HEAD 9d9c858）：旧壳的 boot 44,540 B 里
// `ws.archivedSessionIds` 401 条占 18,848 B、`ws.hiddenSessionIds` 364 条占 17,109 B，
// 合计 35,957 B —— 旧壳裁行逻辑把两份清单当"不画行的开销"裁掉，逼出空卡。
// 本卡统一形状后这两份清单恒随完整文档下发（页面靠它分「隐藏工作区」与「真无归属」），
// 体积由 capBootPayload 300 KB 统一兜住，不再靠裁字段省空间。

/** 真机比例的夹具：~1.4 KB 的行 × 24 + 6,000 条无行陈旧 id + 4 张卡。 */
function heavyListFixture() {
  const botIds = ROSTER_SESSIONS // 3 条 BOT 会话，由 team 卡承载
  const wsIds = []
  for (let w = 0; w < 3; w += 1) {
    for (let i = 0; i < 7; i += 1) wsIds.push(`w${w}-s${i}`)
  }
  const rows = [...botIds, ...wsIds].map((sessionId) => ({
    sessionId,
    updatedAt: Date.now() - 60_000,
    projections: {
      asOfSeq: 10,
      values: {
        // ~1.4 KB / 行：24 行约 34 KB，落在 45,000 内 —— 但两份清单一进壳就必超。
        todos: Array.from({ length: 7 }, () => ({ text: 'y'.repeat(200), status: 'open' })),
      },
    },
  }))
  const stale = Array.from({ length: 6_000 }, (_, i) => `stale-${String(i).padStart(5, '0')}-xxxxxxxx`)
  const snapshot = {
    items: [0, 1, 2].map((w) => ({
      workspaceId: `w${w}`,
      title: `WS ${w}`,
      path: `F:\ws${w}`,
      // 卡上的成员里只有 7 条有行，其余是「有成员无行」的常态（真机 243/67/20/7）。
      sessionIds: [...Array.from({ length: 40 }, (_, i) => `w${w}-none${i}`), ...wsIds.slice(w * 7, w * 7 + 7)],
    })),
    pinnedSessionIds: [],
    archivedSessionIds: stale,
  }
  return { rows, snapshot, stale, botIds, wsIds }
}

async function heavyListBridge() {
  const fixture = heavyListFixture()
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) =>
        pathname === '/api/session/list' ? { ok: true, value: { items: fixture.rows } }
        : pathname === '/api/session/events' ? { ok: true, value: { records: [pageRecord()], hasMore: false } }
        : undefined,
      botRespond: (endpoint) => (endpoint === 'state' ? { ok: true, value: ROSTER_VALUE } : undefined),
    },
  })
  t.bridge.workspaceSnapshot = fixture.snapshot
  const cookie = await t.pairMobile()
  await httpFetch(t.base + '/', { headers: { cookie } })
  return { t, cookie, fixture }
}

const shellBootOf = async (t, cookie) =>
  embeddedBoot(await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text())

test('M1 no document ships the id lists: the boot payload defers them and the snapshot stays whole', async () => {
  const { t, cookie, fixture } = await heavyListBridge()
  try {
    const boot = await shellBootOf(t, cookie)
    assert.ok(boot, '七数门全绿 ⇒ 文档必须带 boot')
    assert.equal('archivedSessionIds' in boot.ws, false, '首发包不再带全量 archivedSessionIds')
    assert.equal('hiddenSessionIds' in boot.ws, false, '首发包不再带 hiddenSessionIds')
    assert.equal(boot.ws.idListsDeferred, true, '名单按设计推迟：页面靠 workspace.list 按需取回')
    const bootJson = JSON.stringify(boot)
    assert.equal(bootJson.includes(fixture.stale[0]), false, '6,000 条陈旧 id 一条都不在文档里')
    assert.ok(Array.isArray(boot.ws.pinnedSessionIds), '置顶清单照旧随文档发行（卡序要用）')
    // 造文档不得回写桥内存里那份共享快照（capBootPayload 只裁 tails，不裁 ws）。
    assert.equal(t.bridge.workspaceSnapshot.archivedSessionIds.length, fixture.stale.length,
      '造文档不回写共享快照')
    // 导航文档与 revalidate 同档同标记：两处都走同一个 buildMobileBoot。
    const embedded = embeddedBoot(await (await httpFetch(t.base + '/', { headers: { cookie } })).text())
    assert.equal(embedded.ws.idListsDeferred, true, '导航文档同样推迟名单')
    assert.equal('archivedSessionIds' in embedded.ws, false, '导航文档也不带名单')
  } finally {
    await t.stop()
  }
})

test('M2/M3 every document keeps every card row: cards paint, three numbers stay one', async () => {
  const { t, cookie, fixture } = await heavyListBridge()
  try {
    const boot = await shellBootOf(t, cookie)
    const shellBytes = await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text()
      .then((text) => text.length)
    assert.ok(shellBytes <= 400_000, `文档 ${shellBytes} B 必须 ≤ 400,000（骨架 + cap）`)
    const bootBytes = Buffer.byteLength(JSON.stringify(boot), 'utf8')
    assert.ok(bootBytes <= 300_000 + 32_768, `boot ${bootBytes} B 必须落在 cap 300 KB + 尾包余量内`)

    // 测试意图取代：M2 原钉「壳一条都没被裁、24 行全在」；本轮 m00110 判据④ 让
    // 未被任何工作区卡认领的行（这里是 roster 合成的 3 条 BOT 会话）不落地首帧，
    // 旧「一条不缺」语义作废。桥侧 byCard key:'' 仍登记它们，后台可点开（intent.md:59）。
    const ids = boot.sess.items.map((row) => row.sessionId)
    const missing = fixture.rows.map((row) => row.sessionId).filter((id) => !ids.includes(id))
    assert.deepEqual(missing, ['s-main', 's-other-1', 's-room-1'],
      '意图取代：这 3 条 BOT roster 行无工作区认领，按 m00110 判据④ 不落地首帧')
    assert.equal(ids.filter((id) => ['s-main', 's-other-1', 's-room-1'].includes(id)).length, 0,
      'intent.md:58：主页不留一行未分组行')
    assert.equal(new Set(ids).size, ids.length, '一个 id 只出现一次')
    // 每张有行的工作区卡都必须非空（真机改前：34 行里只发行 6 条 BOT，4 张卡全 [0,0,0,0]）。
    for (const item of boot.ws.items) {
      assert.ok(item.sessionIds.length > 0, `${item.workspaceId}: 卡上有行`)
      assert.ok(item.sessionIds.every((id) => ids.includes(id)), `${item.workspaceId}: 卡上的 id 都在行集里`)
      assert.ok(item.sessionIds.length <= item.sessionTotal, `${item.workspaceId}: 行数不超过原成员数`)
    }
    // M3：三个数一个来源 —— 行集、摘要、卡上画出来的行。2026-11-25 裁定后
    // sessions === 工作区卡上的行数（BOT stub 行随壳发行、但不进第三格）。
    const wsIds3 = boot.ws.items.flatMap((item) => item.sessionIds || [])
    assert.equal(boot.stageSummary.sessions, wsIds3.length, 'stageSummary.sessions === 工作区卡上的行数')
    assert.equal(boot.stageSummary.workspaces, boot.ws.items.length, '工作区数取本次读数')
    const botIds = botStage(boot.team, [], { mainBot: '', otherBots: '', rooms: '' })
      .flatMap((card) => card.sessionIds || [])
    const wsIds = boot.ws.items.flatMap((item) => item.sessionIds || [])
    const ungrouped = ids.filter((id) => !wsIds.includes(id) && !botIds.includes(id))
    assert.equal(wsIds.length + botIds.length + ungrouped.length, ids.length,
      '每张卡画的行数 + 未分组 = 行集总数')
    assert.equal('archivedSessionIds' in boot.ws, false,
      '清单不随文档发行：首帧行集由桥侧滤好，名单按需读带回')
    assert.equal(boot.ws.idListsDeferred, true, '名单推迟的标记在')
  } finally {
    await t.stop()
  }
})

test('M3 the shell summary counts this document and shares the single messages source', async () => {
  // `pageWarmSummary('landing')` 缓存的是上一次文档的读数。若整份沿用旧读数，
  // 真机曾留下 items=6 / sessions=29 的错配。这条把「sessions 只可能等于本次行集」钉住。
  // fix-pocket-landing-card4-single-source 后 messages 只有一条填法：桥侧
  // buildMobileBoot 尾部一次算好，所有文档同源同数。
  const { t, cookie } = await readyBridge()
  try {
    const boot = await shellBootOf(t, cookie)
    assert.equal(boot.stageSummary.sessions, boot.ws.items.flatMap((item) => item.sessionIds || []).length,
      'sessions === 工作区卡上的行数（2026-11-25：BOT 行不算会话）')
    assert.equal(boot.stageSummary.ready, true)
    const embedded = await t.bridge.buildMobileBoot()
    assert.equal(boot.stageSummary.messages, embedded.stageSummary.messages,
      '壳与 embedded 的第四格同源同数（单一填法，判据①②）')
    // 再渲染一次：同一唯一口径，读数不因再渲染一次而变化。
    const again = await t.bridge.buildMobileBoot()
    assert.ok(again, '二次渲染照常发货')
    assert.equal(again.stageSummary.messages, boot.stageSummary.messages, '第二次渲染仍是同一来源读数')
    // 形状已统一：调用方无需也不能再传尾巴开关 / 旧读数，裸调用即完整文档。
    const fresh = await t.bridge.buildMobileBoot()
    assert.equal(fresh.stageSummary.messages, embedded.stageSummary.messages,
      '裸调用只发本次算出的数，没有第二套装配逻辑')
  } finally {
    await t.stop()
  }
})

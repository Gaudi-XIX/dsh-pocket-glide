// 2026-12-01 cold-open prewarm gate（flow 卡 2026-12-01-fix-pocket-cold-open-prewarm-gate）。
// 覆盖 design §7 的 AC1a/AC1b/AC1c/AC2a/AC2b/AC2c/AC3 与 §8 的负向守卫。
// 常量出处：POCKET_DOC_WAIT_MS=20_000 / POCKET_CLIENT_BOOT_POLL_MS=3_000 /
// POCKET_CLIENT_POLL_MAX=40 / POCKET_COLD_PREWARM_BUDGET_MS=120_000，均见 lib/constants.js
// 及其注释里的 pocket.log 2026-12-01 04:14 读数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { LanMobileBridge } from '../lib/bridge.js'
import { POCKET_CLIENT_BOOT_POLL_MS, POCKET_CLIENT_POLL_MAX, POCKET_COLD_PREWARM_BUDGET_MS, POCKET_PREWARM_RETRY_DELAYS_MS } from '../lib/constants.js'
import { startBridge, httpFetch } from './helpers.js'

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const bridgeSource = readFileSync(join(REPO, 'lib', 'bridge.js'), 'utf8')
const pagesSource = readFileSync(join(REPO, 'lib', 'pages.js'), 'utf8')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const abortErr = () => Object.assign(new Error('harness transport failed endpoint=session/list'), { code: 'ABORT_ERR' })

/** Direct-proto bridge，同 test/session-list-floor.test.js 的形状。 */
function makeBridge() {
  const bridge = Object.create(LanMobileBridge.prototype)
  const calls = []
  bridge.logs = []
  bridge.log = (level, message) => bridge.logs.push(level + ' ' + message)
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'session/list') return { ok: true, value: { items: [{ sessionId: 'fresh', updatedAt: 1 }] } }
    return { ok: true, value: {} }
  }
  return { bridge, calls }
}

/** 从发行 bootstrap 源里按大括号配平切出 D4 轮询块。 */
function extractSyncingPollBlock(source) {
  const start = source.indexOf('if(bootOv&&!bootOv.hidden){')
  assert.ok(start >= 0, 'the D4 polling block is in the shipped bootstrap')
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail('unbalanced braces in the polling block')
}

/**
 * 切出 D4 轮询 timer 的声明与清理函数：这两项住在收卡腿看得见的那层作用域里
 * （lib/pages.js 的 ovSettle / ovPendingSettle / ovFail 都调 bootPollStop，页面卸载钩子也调），
 * 轮询块本身不再声明它们。
 */
function extractOuterPollTimer(source) {
  const start = source.indexOf('var bootPollTimer=null;')
  assert.ok(start >= 0, 'the D4 poll timer state is declared outside the polling block')
  const stopAt = source.indexOf('bootPollTimer=null}};', start)
  assert.ok(stopAt > start, 'the D4 poll timer stop function is in the shipped bootstrap')
  return source.slice(start, source.indexOf('\n', stopAt))
}

/** 切出三条收卡腿：fail-closed（ovFail）、pending 收卡（ovPendingSettle）与总腿（ovSettle）。 */
function extractSettleLegs(source) {
  const legs = {}
  for (const name of ['ovFail', 'ovPendingSettle', 'ovEnter']) {
    const at = source.indexOf('const ' + name + '=')
    assert.ok(at >= 0, name + ' is in the shipped bootstrap')
    legs[name] = source.slice(at, source.indexOf('\n', at))
  }
  const settleAt = source.indexOf('let ovBoot=true;const ovSettle=async()=>')
  assert.ok(settleAt >= 0, 'ovSettle is in the shipped bootstrap')
  legs.ovSettle = source.slice(settleAt, source.indexOf('\n', settleAt))
  return legs
}

/**
 * 把 D4 轮询块（和可选的三条收卡腿）一起跑起来：轮询块与收卡腿共用同一个
 * bootPollTimer，所以本页侧 timer 的三处清理（收卡 / 页面卸载 / 达到
 * POCKET_CLIENT_POLL_MAX）都能被这一支夹具观测到。
 */
function runPollBlock(fixtures, options = {}) {
  const timers = []
  const pagehide = []
  let seq = 0
  const scope = {
    window: {
      __POCKET_BOOT_STATE__: 'syncing',
      addEventListener(type, fn) { if (type === 'pagehide') pagehide.push(fn) },
    },
    fetch: fixtures.fetch,
    setTimeout: (fn, ms) => { const id = ++seq; timers.push({ id, fn, at: ms }); return id },
    clearTimeout: (id) => { const at = timers.findIndex((entry) => entry.id === id); if (at >= 0) timers.splice(at, 1) },
    applyBootData: fixtures.applyBootData,
    bootOv: fixtures.bootOv,
    L: { coldReturn: ['one', 'two'], hostStarting: '宿主正在启动，正在同步会话清单…（会自动继续）' },
    $: (id) => (id === 'bootNote' ? fixtures.note : null),
  }
  const raw = extractSyncingPollBlock(pagesSource)
  // 节奏与次数只许一个真值来源：源码必须插值 lib/constants.js（2026-12-02 LEAD 复核），
  // 执行时才把两个数代回块内——块文本本身不许再出现裸的 3000/40。
  assert.match(raw, /\$\{POCKET_CLIENT_BOOT_POLL_MS\}/, 'poll interval must interpolate the shared constant')
  assert.match(raw, /\$\{POCKET_CLIENT_POLL_MAX\}/, 'poll budget must interpolate the shared constant')
  const block = raw
    .replaceAll('${POCKET_CLIENT_BOOT_POLL_MS}', String(POCKET_CLIENT_BOOT_POLL_MS))
    .replaceAll('${POCKET_CLIENT_POLL_MAX}', String(POCKET_CLIENT_POLL_MAX))
  const outer = extractOuterPollTimer(pagesSource)
  const withLegs = options.withLegs === true
  const legs = withLegs ? extractSettleLegs(pagesSource) : null
  // 收卡腿那一支要真跑 ovSettle / ovPendingSettle / ovFail，所以它们与轮询块共用一个函数体；
  // ovSettle 也不能再当参数传（同名 const 会与参数重名）。
  const prelude = withLegs
    ? 'var qy=false,qp=' + (options.qp === false ? 'false' : 'true')
      + ';\nvar ovLadder=null;\nconst ovStopSlow=()=>{};\nconst bootDrawn=Promise.resolve();\n'
    // ovReady 用替身：这一支要验的是「ovSettle 自己清 timer」，与末格阶梯写什么无关
    // （真 ovReady 那行带着 ${scriptJson(tx.ready)} 插值，搬不进 new Function）。
      + 'const ovReady=()=>{bootOv.hidden=true};\n'
    : ''
  const tail = withLegs
    ? legs.ovFail + '\n' + legs.ovPendingSettle + '\n' + legs.ovEnter + '\n' + legs.ovSettle + '\nreturn {ovFail,ovPendingSettle,ovEnter,ovSettle};\n'
    : ''
  const body = prelude + outer + '\n' + block + '\n' + tail
  const names = ['window', 'fetch', 'setTimeout', 'clearTimeout', 'applyBootData']
  if (!withLegs) names.push('ovSettle')
  names.push('bootOv', 'L', '$')
  const args = [scope.window, scope.fetch, scope.setTimeout, scope.clearTimeout, scope.applyBootData]
  if (!withLegs) args.push(fixtures.ovSettle)
  args.push(scope.bootOv, scope.L, scope.$)
  const run = new Function(...names, body)
  const api = run(...args)
  return { timers, pagehide, ...api }
}

test('AC1a a slow Host list no longer holds the document — the card polls instead', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    const cookie = await t.pairMobile()
    // 与 test/handoff-boot-dedup.test.js:48 seedWorkspaces 同式：空 workspace 快照会先
    // 挡在 buildMobileBoot 的 wsResult 门上（这个快照在产线上由宿主下发）。
    t.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'ws-mine', name: 'Mine', paths: [], sessionIds: ['s-big'] }],
      pinnedSessionIds: [],
    }
    // 测试编排（产线不发生）：清掉 start() 预热已带来的成果与一次性 stash，让这趟文档
    // 从冷态起算——首读失败、第二趟读在 POCKET_DOC_WAIT_MS 之内落地。
    // 触到的三个内部字段都是「只清不写」的编排开关，不是公开契约（lib/bridge.js:2782-2812
    // 的字段文档块登记了它们，桥外无人写）：
    //   _sessionListValue —— 必须清：留着它，stale 分支（cachedSessionList 的 staleOk:true）
    //     会拿预热那份旧清单冒充就绪，文档根本不会等那趟慢读。
    //   _sessionListCache —— 必须清：留着它，10s TTL 窗口会把预热那趟读直接答给这趟文档，
    //     等待门连门都进不去。
    //   _prewarmRun —— 必须清（且只在 AC1a 清）：预热环跑完后留下的是一个**已兑现**的
    //     promise；等待门把它当 waiter，Promise.race 立刻兑现并直接判定「没有可用清单」，
    //     那趟慢读永远等不到（AC1b 与 503 那条不需要清：它们的结局与预热环在不在场无关）。
    // 先等预热那趟读落地：它的 promise.then 会回写 _sessionListValue（lib/bridge.js:8877），
    // 不等就清，它会在清完之后把旧答案反手写回——那份旧答案对等待门是「新鲜」的
    // （at >= since），等门会立刻放行它，载荷就永远缺了那趟慢读的结果。
    if (t.bridge._prewarmRun) await t.bridge._prewarmRun
    t.bridge._sessionListValue = undefined
    t.bridge._sessionListCache = undefined
    t.bridge._prewarmRun = undefined
    t.bridge.takePairedBoot = async () => null
    let listReads = 0
    t.bridge.invokeHarness = async (endpoint) => {
      if (endpoint === 'session/list') {
        listReads++
        if (listReads === 1) throw abortErr()
        await sleep(150)
        // 假宿主清单只有几行；digest 走 sess 展开进载荷（capBootPayload 只裁 tails），
        // 把文档顶过 100_000 B —— 断言的是「载荷整包进文档」，不是清单行数。
        return { ok: true, value: { items: [{ sessionId: 's-big', updatedAt: Date.now() }], digest: 'x'.repeat(120000) } }
      }
      return { ok: true, value: {} }
    }
    const response = await httpFetch(t.base + '/', { headers: { cookie } })
    assert.equal(response.status, 200)
    const body = await response.text()
    // 判据 E2c：文档不再为清单等 20 s。慢读没落地时立刻落 syncing 形状，页面自己显示进度。
    assert.ok(body.length < 100000, 'the document arrives without waiting for the slow payload, bytes=' + body.length)
    assert.match(body, /__POCKET_BOOT_STATE__="syncing"/, 'syncing shape reaches the phone first')
    assert.doesNotMatch(body, /window\.__POCKET_BOOT__=/, 'no fat payload embedded')
    const build = /build=(\d+)/.exec(t.logs.map((l) => l.message ?? l).join(' '))
    assert.ok(build && Number(build[1]) < 1000, 'the document build is not dominated by the catalogue read')
  } finally { await t.stop() }
})

test('AC1b a Host that never answers degrades to the visible syncing document', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    const cookie = await t.pairMobile()
    // 测试编排（产线不发生）：同 AC1a，清掉预热成果与 stash，宿主此后永不应答。
    // 只清两处内部字段（理由同 AC1a 的注释）：_sessionListValue 留着会让 stale 分支拿旧
    // 清单冒充就绪；_sessionListCache 留着会命中 10s TTL 窗口。_prewarmRun 在这条不需要清——
    // 降级结局（boot=syncing）与预热环在不在场无关，不清它就少触一个内部字段。
    if (t.bridge._prewarmRun) await t.bridge._prewarmRun
    t.bridge._sessionListValue = undefined
    t.bridge._sessionListCache = undefined
    t.bridge.takePairedBoot = async () => null
    t.bridge.invokeHarness = async () => { throw abortErr() }
    const response = await httpFetch(t.base + '/', { headers: { cookie } })
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /__POCKET_BOOT_STATE__="syncing"/, 'the document names the syncing shape')
    assert.match(body, /宿主正在启动，正在同步会话清单/, 'the visible syncing copy ships in the document')
    assert.doesNotMatch(body, /<div id="bootOverlay"[^>]*hidden/, '#bootOverlay is NOT hidden')
    assert.ok(body.length < 100000, 'no payload rides this document')
    assert.match(t.logs.map((line) => line.message ?? line).join('\n'), /boot=syncing/, 'the log names the syncing shape')
  } finally { await t.stop() }
})

test('AC1c the page poll self-heals: one full /api/boot payload settles the card', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const applied = []
  let settled = false
  const ovSettle = async () => { settled = true; bootOv.hidden = true }
  const fixtures = {
    fetch: async () => ({ ok: true, json: async () => ({ ws: { items: [] }, sess: { items: [] } }) }),
    applyBootData: (b) => applied.push(b),
    ovSettle, bootOv, note,
  }
  const hostCopy = '宿主正在启动，正在同步会话清单…（会自动继续）'
  fixtures.L = { coldReturn: ['one', 'two'], hostStarting: hostCopy }
  const { timers } = runPollBlock(fixtures)
  assert.equal(timers.length, 1, 'the first poll tick is scheduled at POCKET_CLIENT_BOOT_POLL_MS')
  assert.equal(timers[0].at, POCKET_CLIENT_BOOT_POLL_MS)
  const tick = timers.shift()
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(applied.length, 1, 'the payload reached applyBootData')
  assert.equal(settled, true, 'ovSettle collapsed the card')
  assert.equal(bootOv.hidden, true)
  assert.equal(note.textContent, hostCopy, 'the syncing copy opens on the card')
})

test('AC1c-b exhausting the poll writes the cold-return copy and stops', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const applied = []
  const fixtures = {
    fetch: async () => ({ ok: true, json: async () => null }),
    applyBootData: (b) => applied.push(b),
    ovSettle: async () => {}, bootOv, note,
  }
  const { timers } = runPollBlock(fixtures)
  for (let i = 0; i < POCKET_CLIENT_POLL_MAX; i++) {
    const tick = timers.shift()
    assert.equal(tick.at, POCKET_CLIENT_BOOT_POLL_MS, 'each retry waits one poll interval')
    await tick.fn()
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.equal(timers.length, 0, 'the poll is bounded by POCKET_CLIENT_POLL_MAX — no timer left')
  assert.equal(applied.length, 0, 'nothing to apply — the Host never answered')
  assert.match(note.innerHTML, /one/, 'the cold-return copy landed on the card')
})

test('AC1c-c every settle leg and the page unload hook clear the poll timer', async () => {
  // 每一段用自己的卡与计数器：上一段收卡后 bootOv.hidden 变 true，那会让下一段的
  // 收卡腿早退（ovPendingSettle 的第一行就是 `if(!qp||bootOv.hidden)return`）。
  let fetches = 0
  const fresh = () => {
    const note = {}
    const bootOv = { hidden: false }
    return {
      note, bootOv,
      fixtures: {
        fetch: async () => { fetches++; return { ok: true, json: async () => null } },
        applyBootData: () => {},
        ovSettle: async () => {}, bootOv, note,
      },
    }
  }

  // 卸载腿：文档开始离开时，待醒的那一个 timer 必须落地（design §13 定案 2 的第二处）。
  const unloading = fresh()
  const unloadingRun = runPollBlock(unloading.fixtures, { withLegs: true })
  assert.equal(unloadingRun.timers.length, 1, 'the first poll tick is scheduled')
  assert.equal(unloadingRun.pagehide.length, 1, 'the syncing document registers one page unload hook')
  unloadingRun.pagehide[0]()
  assert.equal(unloadingRun.timers.length, 0, 'the page unload hook clears the pending poll timer')

  // 收卡总腿（2026-12-04 验收改口径）：ovSettle 不再清轮询 timer。那条清理在启动同一
  // tick 就执行，会把刚挂上的 200ms 定时器一起清掉，页面因此 0 次 /api/boot。停止职责
  // 只归收卡腿（ovEnter／ovPendingSettle／ovFail）与页面卸载。
  const settling = fresh()
  const settlingRun = runPollBlock(settling.fixtures, { withLegs: true, qp: false })
  const tick = settlingRun.timers.shift()
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settlingRun.timers.length, 1, 'the poll rescheduled itself after the Host stayed silent')
  await settlingRun.ovSettle()
  assert.equal(settlingRun.timers.length, 1, 'ovSettle must not clear the pending poll timer')
  assert.equal(settling.bootOv.hidden, true, 'the card collapsed')

  // 进主页那条腿（全门到达）：它自己清。
  const entering = fresh()
  const enteringRun = runPollBlock(entering.fixtures, { withLegs: true })
  assert.equal(enteringRun.timers.length, 1, 'the entry leg starts from a scheduled tick')
  enteringRun.ovEnter()
  assert.equal(enteringRun.timers.length, 0, 'ovEnter clears the pending poll timer')

  // 收卡之后醒过来的那一趟不许再发 /api/boot——多打一次就是多一次宿主读。
  const fetchesBefore = fetches
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, fetchesBefore, 'a settled card must not trigger another /api/boot')

  // pending 收卡腿（数据真就位那条）：它自己也要清。
  const pending = fresh()
  const pendingRun = runPollBlock(pending.fixtures, { withLegs: true })
  assert.equal(pendingRun.timers.length, 1, 'the pending leg starts from a scheduled tick')
  pendingRun.ovPendingSettle()
  assert.equal(pendingRun.timers.length, 0, 'ovPendingSettle clears the pending poll timer')

  // fail-closed 腿（数据层失败）同样要清：它也是收卡路。
  const failing = fresh()
  const failingRun = runPollBlock(failing.fixtures, { withLegs: true })
  assert.equal(failingRun.timers.length, 1, 'the failing leg starts from a scheduled tick')
  failingRun.ovFail()
  assert.equal(failingRun.timers.length, 0, 'ovFail clears the pending poll timer')
})


test('AC2a start() prewarms once at host-ready', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    await t.pairMobile()
    assert.notEqual(t.bridge._prewarmAt, undefined, 'the prewarm ran')
    await t.bridge._prewarmRun
    assert.match(t.logs.map((l) => l.message ?? l).join('\n'), /prewarm trigger=host-ready list=\d+ms/, 'the success line names the trigger')
  } finally { await t.stop() }
})

test('AC2b a cold host retries with backoff and logs the retry ladder', async () => {
  const { bridge, calls } = makeBridge()
  let listReads = 0
  const original = bridge.invokeHarness
  bridge.invokeHarness = async (endpoint) => {
    if (endpoint === 'session/list') {
      listReads++
      if (listReads <= 2) throw abortErr()
    }
    return original(endpoint)
  }
  bridge.prewarmDelay = async () => {}
  bridge.prewarmMobileBoot('host-ready')
  await bridge._prewarmRun
  const log = bridge.logs.join('\n')
  assert.match(log, /prewarm retry=1 trigger=host-ready reason=timeout/, 'first retry logged with a reason')
  assert.match(log, /prewarm retry=2 trigger=host-ready reason=timeout/, 'second retry logged')
  assert.match(log, /prewarm trigger=host-ready list=\d+ms/, 'the ladder ends in success')
  assert.ok(calls.length >= 3, 'settings and catalogue rode the same attempts')
})

test('AC2c past the budget the loop gives up and stops logging retries', async () => {
  const { bridge } = makeBridge()
  let fakeNow = Date.now()
  bridge.now = () => fakeNow
  bridge.invokeHarness = async (endpoint) => {
    if (endpoint === 'session/list') throw abortErr()
    return { ok: true, value: {} }
  }
  bridge.prewarmDelay = async () => { fakeNow += 60000 }
  bridge.prewarmMobileBoot('host-ready')
  await bridge._prewarmRun
  const log = bridge.logs.join('\n')
  assert.match(log, new RegExp('prewarm giveup trigger=host-ready retries=\\d+ budget=' + POCKET_COLD_PREWARM_BUDGET_MS + 'ms'), 'the give-up line carries the budget')
  assert.doesNotMatch(log, /prewarm trigger=host-ready list=/, 'no fake success')
  assert.ok(log.match(/prewarm retry=/g).length <= POCKET_PREWARM_RETRY_DELAYS_MS.length, 'retries stay inside the backoff table length')
})

test('AC3 the hot path pays nothing: a ttl-hit read does not move the catalogue stamp', async () => {
  // trafficLogEveryMs:0 —— 'list read …' 是每退役一个计量桶出一行（lib/bridge.js:8965-8982），
  // 默认 60s 一行，测试里要让这一个桶当场退役才看得到那一行（见 test/step2-traffic-log.test.js:68）。
  const t = await startBridge({ harness: 'fake', bridgeOptions: { trafficLogEveryMs: 0 } })
  try {
    const cookie = await t.pairMobile()
    // 与 test/handoff-boot-dedup.test.js seedWorkspaces 同式：空 workspace 快照
    // 会先挡在 buildMobileBoot 的 wsResult 门上，嵌不进载荷（产线上这个快照来自宿主）。
    t.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'ws-mine', name: 'Mine', paths: [], sessionIds: ['s1'] }],
      pinnedSessionIds: [],
    }
    // 一次性 stash 会绕开真读（prewarm=no 且没有 list read 行）——AC3 要量的是缓存面，
    // 所以让每趟文档都走 buildMobileBoot 的真读：第一趟 miss，第二趟落在 10s ttl 窗口里。
    t.bridge.takePairedBoot = async () => null
    const first = await httpFetch(t.base + '/', { headers: { cookie } })
    const body = await first.text()
    // 假 harness 的清单只有几行，载荷本身很小——这里判「嵌进了载荷」，不判字节数
    // （345,078 字节的量级来自 32,865 行的真机清单，见 planning-context.md 证据段）。
    assert.match(body, /window\.__POCKET_BOOT__=/, 'first open embeds the payload')
    assert.doesNotMatch(body, /__POCKET_BOOT_STATE__="syncing"/, 'first open is not the syncing shell')
    const before = t.bridge._sessionListValue.at
    const second = await httpFetch(t.base + '/', { headers: { cookie } })
    await second.text()
    assert.equal(t.bridge._sessionListValue.at, before, 'a ttl-hit does not restamp the catalogue')
    assert.match(t.logs.map((line) => line.message ?? line).join('\n'), /list read ttl-hit=/, 'the hot read is metered as a ttl-hit; logs=' + JSON.stringify(t.logs.map((l) => l.message ?? l)))
  } finally { await t.stop() }
})

test('guard: /api/boot stays 503 when the list never lands (waitMs: 0 face)', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    const cookie = await t.pairMobile()
    // 测试编排（产线不发生）：只清两处内部字段（理由同 AC1a 的注释）——_sessionListValue
    // 留着会让 stale 分支拿旧清单冒充就绪，_sessionListCache 留着会命中 10s TTL 窗口。
    // 这条用例问的是「JSON 面等不等」（waitMs:0 ⇒ 503），预热环在不在场与答案无关。
    t.bridge._sessionListValue = undefined
    t.bridge._sessionListCache = undefined
    t.bridge.invokeHarness = async () => { throw abortErr() }
    // 没有 workspace 快照，buildMobileBoot 会在 lib/bridge.js:8263 早退，走不到 8264 的等待门。
    t.bridge.workspaceSnapshot = { items: [] }
    // 清单读要真失败：桥自己的 10s TTL 缓存与 60s floor 会不碰传输就答出预热留下的旧清单
    // （lib/bridge.js:8821 与 :8869），只补丁 invokeHarness 拦不住这一路。
    t.bridge.cachedSessionList = async () => ({ ok: false })
    // 区分力守卫（本卡）：waitMs:0 的契约是「不等待」——buildMobileBoot 只允许在
    // waitMs>0 分支内进 waitForSessionList（lib/bridge.js:8264 门）。实例级记录补丁
    // 让「有人把 waitMs:0 改回等待形态」当场变红，不需要真实等待 20s。
    let waitCalls = 0
    t.bridge.waitForSessionList = async () => {
      waitCalls++
      throw new Error('guard: waitMs:0 must never wait on the session list')
    }
    const response = await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    assert.equal(response.status, 503, 'the JSON face never waits and never pretends')
    assert.equal(waitCalls, 0, 'waitMs:0 must not reach waitForSessionList; it must never wait')
    const parsed = await response.json()
    assert.equal(parsed.error, 'Boot unavailable.')
  } finally { await t.stop() }
})

test('guard: staleOk:true has exactly two owners', () => {
  assert.equal(bridgeSource.split('\n').filter((l) => l.includes('staleOk: true')).length, 2,
    'only buildMobileBoot and prewarmMobileBoot may stand in with stale rows')
})

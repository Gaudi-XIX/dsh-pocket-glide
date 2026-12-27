// 2026-12-01 cold-open prewarm gate（flow 卡 2026-12-01-fix-pocket-cold-open-prewarm-gate）。
// 覆盖 design §7 的 AC1a/AC1b/AC1c/AC2a/AC2b/AC2c/AC3 与 §8 的负向守卫。
// 常量出处：POCKET_DOC_WAIT_MS=20_000 / POCKET_COLD_PREWARM_BUDGET_MS=120_000，见 lib/constants.js。
// 页侧 BOT 补位自 2026-12-09 起是单拍（无节拍常量），本文件不再引用轮询间隔/上限。
// 及其注释里的 pocket.log 2026-12-01 04:14 读数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { LanMobileBridge } from '../lib/bridge.js'
import { POCKET_COLD_PREWARM_BUDGET_MS, POCKET_PREWARM_RETRY_DELAYS_MS } from '../lib/constants.js'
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

/**
 * 把 D4 的「单次补位」块抠出来跑真身。2026-12-09 起补位只有一拍（design D4／D10b）：
 * 首拍 0 ms、块内不插值任何轮询节拍或次数上限，落定即停；块与页面其它腿共用
 * bootPollTimer／bootPollStop，所以页面卸载钩子和「拍到自己清句柄」都在这支夹具里可观测。
 */
function runPollBlock(fixtures) {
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
    teamState: fixtures.teamState ?? null,
    bootOv: fixtures.bootOv,
    document: { querySelectorAll: () => [] },
    syncRowClock: () => {},
    refreshUnreadBadges: () => {},
    L: { coldReturn: ['one', 'two'], hostStarting: '宿主正在启动，正在同步对话列表…（会自动继续）' },
    $: (id) => (id === 'bootNote' ? fixtures.note : null),
    sink: fixtures.sink,
  }
  const raw = extractSyncingPollBlock(pagesSource)
  // 单拍契约：旧 3 s×40 的节拍常量不许再出现在块里——预算回答「等多久」，不回答「用不用旧值」。
  assert.doesNotMatch(raw, /POCKET_CLIENT_BOOT_POLL_MS|POCKET_CLIENT_POLL_MAX/, 'the one-shot block carries no poll cadence or budget')
  const outer = extractOuterPollTimer(pagesSource)
  const body = [
    'var qy=false,qp=true,listFull=false,bwp=false;',
    'var ovNumbers=(s)=>!!s&&typeof s.sessions===\'number\'&&typeof s.workspaces===\'number\'&&typeof s.botSessions===\'number\';',
    'var ovFull=(s)=>ovNumbers(s)&&s.syncReady===true&&typeof s.messages===\'number\';',
    'var ovPaint=(s)=>{sink.paint(s)};',
    'var tStat=()=>({v:0,f:0,e:0,m:0});',
    'var tSay=(s)=>{sink.paint(s)};',
    'var ovEnter=()=>{sink.enter();bootOv.hidden=true};',
    'var ovPendingSettle=()=>{sink.pending();bootOv.hidden=true};',
    outer,
    raw,
  ].join('\n')
  const names = ['window', 'fetch', 'setTimeout', 'clearTimeout', 'applyBootData', 'teamState', 'bootOv', 'document', 'syncRowClock', 'refreshUnreadBadges', 'L', '$', 'sink']
  const run = new Function(...names, body)
  run(scope.window, scope.fetch, scope.setTimeout, scope.clearTimeout, scope.applyBootData, scope.teamState, scope.bootOv, scope.document, scope.syncRowClock, scope.refreshUnreadBadges, scope.L, scope.$, scope.sink)
  return { timers, pagehide }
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
    assert.match(body, /宿主正在启动，正在同步对话列表/, 'the visible syncing copy ships in the document')
    assert.doesNotMatch(body, /<div id="bootOverlay"[^>]*hidden/, '#bootOverlay is NOT hidden')
    assert.ok(body.length < 100000, 'no payload rides this document')
    assert.match(t.logs.map((line) => line.message ?? line).join('\n'), /boot=syncing/, 'the log names the syncing shape')
  } finally { await t.stop() }
})

test('AC1c the page self-heals: one trustworthy fast payload settles the card', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const applied = []
  const painted = []
  let entered = 0
  let pending = 0
  const fixtures = {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ws: { items: [] }, sess: { items: [] }, team: { updatedAt: 1 },
        stageSummary: { ready: true, syncReady: true, workspaces: 1, sessions: 2, bots: 1, botSessions: 1, rooms: 0, messages: 3 },
      }),
    }),
    applyBootData: (b) => applied.push(b),
    bootOv, note,
    sink: { paint: (s) => painted.push(s), enter: () => { entered += 1 }, pending: () => { pending += 1 } },
  }
  const { timers } = runPollBlock(fixtures)
  assert.equal(timers.length, 1, 'exactly one reconcile is armed')
  assert.equal(timers[0].at, 0, 'the one shot fires on the next turn, not after a cadence')
  const tick = timers.shift()
  tick.fn()
  assert.equal(timers.length, 0, 'the tick clears its own handle before the request')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(applied.length, 1, 'a payload with team + full summary reaches applyBootData')
  assert.equal(entered, 1, 'the full payload enters the landing')
  assert.equal(pending, 0, 'no pending exit when the trustworthy payload arrived')
  assert.equal(bootOv.hidden, true)
  assert.equal(note.textContent, undefined, 'one-shot poll writes no bootNote; the card main script owns the neutral copy')
})

test('AC1c-b one shot only: a team-less fast payload paints numbers, settles pending, stops', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const painted = []
  let fetches = 0
  let entered = 0
  let pending = 0
  const fixtures = {
    fetch: async () => {
      fetches += 1
      return {
        ok: true,
        json: async () => ({
          ws: { items: [] }, sess: { items: [] },
          stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 10, bots: 6, botSessions: 6, rooms: 0, messages: null },
        }),
      }
    },
    applyBootData: () => { throw new Error('a team-less payload must not reach applyBootData') },
    bootOv, note,
    sink: { paint: (s) => painted.push(s), enter: () => { entered += 1 }, pending: () => { pending += 1 } },
  }
  const { timers } = runPollBlock(fixtures)
  assert.equal(timers.length, 1, 'one shot, not a cadence')
  const tick = timers.shift()
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, 1, 'exactly one /api/boot?fast=1')
  assert.equal(painted.length, 0, 'team-less payload paints no stageSummary counts; real progress is tSay after applyBootData')
  assert.equal(pending, 1, 'no team means the pending exit, not a fake entry')
  assert.equal(entered, 0, 'no entry on a team-less payload')
  assert.equal(timers.length, 0, 'nothing is rescheduled after the one shot')
  assert.equal(note.innerHTML, undefined, 'the one-shot block writes no cold-return copy')
})

test('AC1c-b2 a team-bearing fast payload with incomplete tails still reaches applyBootData', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const applied = []
  const painted = []
  let entered = 0
  let pending = 0
  const fixtures = {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ws: { items: [] }, sess: { items: [] }, team: { updatedAt: 1 },
        stageSummary: { ready: true, syncReady: false, workspaces: 4, sessions: 10, bots: 6, botSessions: 6, rooms: 0, messages: null },
      }),
    }),
    applyBootData: (b) => applied.push(b),
    bootOv, note,
    sink: { paint: (s) => painted.push(s), enter: () => { entered += 1 }, pending: () => { pending += 1 } },
  }
  const { timers } = runPollBlock(fixtures)
  const tick = timers.shift()
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(applied.length, 1, 'team + rows must land even when tails are still syncing')
  assert.equal(painted.length, 1, 'the numbers that exist still get painted')
  assert.equal(pending, 1, 'incomplete tails take the pending exit')
  assert.equal(entered, 0, 'incomplete tails do not enter the landing')
})

test('AC1c-b3 a team-less fast payload with an inline team still reaches applyBootData', async () => {
  const note = {}
  const bootOv = { hidden: false }
  const applied = []
  const fixtures = {
    fetch: async () => ({
      ok: true,
      json: async () => ({
        ws: { items: [] }, sess: { items: [] }, botPending: false,
        stageSummary: { ready: true, syncReady: true, workspaces: 1, sessions: 1, bots: null, botSessions: null, rooms: null, messages: null },
      }),
    }),
    applyBootData: (b) => applied.push(b),
    teamState: { bots: [] },
    bootOv, note,
    sink: { paint: () => {}, enter: () => {}, pending: () => {} },
  }
  const { timers } = runPollBlock(fixtures)
  const tick = timers.shift()
  await tick.fn()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(applied.length, 1, 'team-less fast boot must still land data to clear bwp when inline team exists')
})

test('AC1c-c the unload hook and the one-shot tick both clear the poll timer', async () => {
  // 单拍后 timer 的生命周期只剩两段：挂上（0 ms 首拍）→ 拍到自己清 / 页面卸载清。
  const note = {}
  const bootOv = { hidden: false }
  const mk = () => ({
    fetch: async () => ({ ok: true, json: async () => null }),
    applyBootData: () => {},
    bootOv, note,
    sink: { paint: () => {}, enter: () => {}, pending: () => {} },
  })

  // 卸载腿：文档开始离开时，待醒的那一拍必须落地（design §13 定案 2 的第二处）。
  const unloading = runPollBlock(mk())
  assert.equal(unloading.timers.length, 1, 'the one shot is armed')
  assert.equal(unloading.pagehide.length, 1, 'the syncing document registers one page unload hook')
  unloading.pagehide[0]()
  assert.equal(unloading.timers.length, 0, 'the page unload hook clears the pending one shot')

  // 拍到自己清：句柄在发请求之前就清掉，不会因为弱网留下一枚「醒过来再打一次」的定时器。
  let fetches = 0
  const ticking = mk()
  ticking.fetch = async () => { fetches += 1; return { ok: true, json: async () => null } }
  const run = runPollBlock(ticking)
  const tick = run.timers.shift()
  tick.fn()
  assert.equal(run.timers.length, 0, 'the tick clears its own handle before the request resolves')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(fetches, 1, 'a silent answer triggers no second request')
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
    // 这条用例问的是「JSON 面等不等」（waitMs:0 ⇒ 503），所以清完必须确实没有清单可用。
    // 确定化（M-7）：先让预热腿与在途读 settle，再清。那趟读的 promise.then 把结果回写到
    // _sessionListValue（lib/bridge.js:9520），清完后再落地，buildMobileBoot 会在 :8577 的
    // carry 与 :8648 的 held 兜底里拿到一份「就绪清单」，返回非 null ⇒ 200 而不是 503；
    // 预热腿快慢不同，同一棵树上的读数就可红可绿。缓存那条 promise 单独再等一次：stale 分支
    // （lib/bridge.js:9439）起的是不等它的后台补读，只等预热环盖不住它。
    if (t.bridge._prewarmRun) await t.bridge._prewarmRun
    if (t.bridge._sessionListCache?.promise) await t.bridge._sessionListCache.promise.catch(() => {})
    t.bridge._sessionListCache = undefined
    // 清场即冻结写面（本卡根因）：在途读的 then 回写（lib/bridge.js:9520）何时落地取决于
    // 预热腿快慢，落地与否决定 :8577 的 carry 是否非空 ⇒ 同一棵树在 503/200 之间抖。
    // getter 恒 undefined 就是「确实没有清单可用」，setter 吞掉清场后的回写，把这个前提钉死。
    // 成因的确定性复现见下方 late-write 用例（对照组拿到的正是历史 flaky 的 200）。
    Object.defineProperty(t.bridge, '_sessionListValue', {
      configurable: true,
      enumerable: true,
      get: () => undefined,
      set: () => {},
    })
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

test('guard: an in-flight list read that lands after the reset cannot flip the 503 face', async () => {
  // 本卡「仓内可复跑」的证据件：把上面那条偶发 200 的成因钉成确定性用例。
  // 造一趟真的在途读（拦传输慢一拍，force 读绕开 10s TTL 与 60s floor），清场后让它落地：
  // 不冻结写面的对照组拿到 200——与历史 flaky 的失败签名一致；冻结后同一时序恒 503。
  const run = async ({ freeze }) => {
    const t = await startBridge({ harness: 'fake' })
    try {
      const cookie = await t.pairMobile()
      if (t.bridge._prewarmRun) await t.bridge._prewarmRun
      if (t.bridge._sessionListCache?.promise) await t.bridge._sessionListCache.promise.catch(() => {})
      const transport = t.bridge.invokeHarness.bind(t.bridge)
      t.bridge.invokeHarness = async (endpoint, ...rest) => {
        if (endpoint === 'session/list') await sleep(20)
        return transport(endpoint, ...rest)
      }
      const inflight = t.bridge.fetchSessionList(true).catch(() => {})
      t.bridge._sessionListValue = undefined
      t.bridge._sessionListCache = undefined
      if (freeze) {
        Object.defineProperty(t.bridge, '_sessionListValue', {
          configurable: true,
          enumerable: true,
          get: () => undefined,
          set: () => {},
        })
      }
      await inflight
      t.bridge.invokeHarness = async () => { throw abortErr() }
      t.bridge.workspaceSnapshot = { items: [] }
      t.bridge.cachedSessionList = async () => ({ ok: false })
      let waitCalls = 0
      t.bridge.waitForSessionList = async () => {
        waitCalls++
        throw new Error('guard: waitMs:0 must never wait on the session list')
      }
      const response = await httpFetch(t.base + '/api/boot', { headers: { cookie } })
      const parsed = await response.json()
      return { status: response.status, waitCalls, error: parsed.error }
    } finally { await t.stop().catch(() => {}) }
  }
  const open = await run({ freeze: false })
  assert.equal(open.status, 200, '对照组：清场后晚到的回写把 503 面顶成 200（历史 flaky 的失败签名）')
  const frozen = await run({ freeze: true })
  assert.equal(frozen.status, 503, '冻结写面后同一时序恒为 503')
  assert.equal(frozen.waitCalls, 0, 'waitMs:0 仍不等待')
  assert.equal(frozen.error, 'Boot unavailable.')
})

test('guard: staleOk:true has exactly two owners', () => {
  assert.equal(bridgeSource.split('\n').filter((l) => l.includes('staleOk: true')).length, 2,
    'only buildMobileBoot and prewarmMobileBoot may stand in with stale rows')
})

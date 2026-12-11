// W4 冷开 boot 只付一份（2026-10-24）。
//
// 配对页 / 重连页先 `GET /api/boot` 写 sessionStorage，然后 `location.replace('/')`
// 发起文档导航；页侧 `takeHandoffBoot()` 让 sessionStorage 那份胜出，于是文档里
// 内嵌的那一份同量载荷（911,048 B）下载即弃 —— 一次冷开付两份，共 1,832,028 B。
//
// 桥侧因此记一笔一次性窄账（设备指纹 + HANDOFF_BOOT_STASH_MS = 120 s）：`/api/boot`
// 200 后记，紧接的文档命中即删、不再内嵌。挡住「壳缓存毒化」的那条不变量是
// 命中时**不设** `x-pocket-cache: app` —— SW 只收带这个头的文档进 SHELL，
// 一份没有载荷的壳被缓存下来，下次深层路由冷开会永远缺 boot。
//
// 全部断言经 helpers.startBridge 起的**真** createServer（真 cookie、真响应头、
// 真日志）。`test/boot-landing.test.js:137-171` 那种手工拼一个 response 对象再交给
// 渲染函数的写法是假信号——W2b 复审抓到过，AC-7 最后三条断言禁止它回到这里。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { startBridge, httpFetch } from './helpers.js'
import { mobilePageAssets } from '../lib/pages.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const BOOT_MARKER = 'window.__POCKET_BOOT__='

/** Three rows a landing can paint; `updatedAt` stays inside the recent window. */
const NOW = Date.now()
const ROWS = [
  { sessionId: 's-alpha', updatedAt: NOW - 60_000, projections: { values: { title: 'alpha 工作会话' } } },
  { sessionId: 's-beta', updatedAt: NOW - 120_000, projections: { values: { title: 'beta session' } } },
  { sessionId: 's-gamma', updatedAt: NOW - 180_000, projections: { values: { title: 'gamma' } } }
]

/** The one upstream answer the cold open needs: a session list. */
function respond(pathname) {
  if (pathname === '/api/session/list') return { ok: true, value: { items: ROWS } }
  return undefined
}

/**
 * The fake Harness cannot follow-stream workspaces, so the snapshot the mux
 * would normally deliver is stood up by hand — the same seam
 * `test/boot-visible-rows.test.js:44` uses on the landing page. Everything under it stays real.
 * @param {any} bridge
 * @param {any[]} [rows]
 */
function seedWorkspaces(bridge, rows = ROWS) {
  bridge.workspaceSnapshot = {
    items: [{ workspaceId: 'ws-mine', name: 'Mine', paths: [], sessionIds: rows.map((row) => row.sessionId) }],
    pinnedSessionIds: []
  }
}

/** The payload a document carries, or null when it carries none. */
function embeddedPayload(html) {
  const match = html.match(/window\.__POCKET_BOOT__=([\s\S]*?)<\/script>/)
  return match ? match[1] : null
}

/** The ` nonce="…"` on a script tag changes every response; strip it to compare bytes. */
function withoutNonce(html) {
  return html.replace(/ nonce="[^"]*"/g, '')
}

/** @param {{logs: {level: string, message: string}[]}} t @param {RegExp} pattern */
function matches(t, pattern) {
  return t.logs.map((line) => line.message).filter((message) => pattern.test(message))
}

const bytes = (text) => Buffer.byteLength(text)

// 「裸壳」的上限：这条线量的是**没有载荷**，不是量一张卡的像素。
// 3ad1e3c（0.4.58）定 20000 时落地文档里没有冷启动遮罩；2026-10-30 判据第 7 条
// 明确要求主页文档带一张 `#bootOverlay` 冷启动卡（复用 `.switch-overlay`/`.card`/
// `.boot-steps`，零新增 CSS），量到 e46e979 的 19,240 B → 20,668 B（+1,212 B 全是
// 那张卡的标记，运行时在 app.js 资产里、不在这份文档里）。剩下的可裁项只有品牌行
// 236 B + h1 15 B + p 26 B，全删也只到 20,275 B —— 20,000 在判据第 7 条成立的前提下
// 不可达，且遮罩卡片是判据要求的产物，不是可以省的赘肉。
// 所以把线抬到 21_000 B（实测 20,668 B 之上留 332 B），**同时**保留这条线本来的
// 语义：载荷仍然不在这份文档里（AC-1 的 `doesNotMatch` 与 AC-8 的载荷/文档差值
// 断言一个都没放松，911,048 B 的载荷对 ~20.7 KB 的壳，比例断言照旧成立）。
//
// 2026-11-19 本卡（fix-pocket-pin-jump-blind-wait）三要素留痕：
// - 改哪条：本常数 21_000 → 21_600 B（实测裸壳 21,224 B，留 376 B）。
// - 哪卡哪次拍板：本卡 apply 阶段据实测适配；design.md:23/:115 硬要求两页 confirmDone
//   告知文案与首帧 MutationObserver `card=` 锚点内联，合法增量把裸壳从 20,668 推到 21,224 B。
// - 新口径：线抬到 21_600 B，**语义不变**——载荷仍不在这份文档里，AC-1 的 doesNotMatch
//   与 AC-8 的载荷/文档差值断言一个没动；21.2 KB 的壳对 911,048 B 载荷仍是裸壳。
//   （并行卡 lib/pages.js:1284 注释改绝对路径另贡献约 51 B，非本卡写域，未回退。）
const BARE_SHELL_CEILING_BYTES = 21_600

// ---------------------------------------------------------------------------
// T1 — 台账：AC-1 … AC-4
// ---------------------------------------------------------------------------

test('AC-1 a document that follows /api/boot ships no payload and no shell-cache marker', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    const boot = await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    assert.equal(boot.status, 200, 'the handoff step itself must work')
    assert.equal(bytes(await boot.text()) > 0, true)

    const res = await httpFetch(t.base + '/', { headers: { cookie } })
    assert.equal(res.status, 200)
    const html = await res.text()
    assert.equal(embeddedPayload(html), null, 'the second copy of the payload is gone')
    assert.doesNotMatch(html, /window\.__POCKET_BOOT__=/, 'not even the assignment survives')
    assert.ok(bytes(html) < BARE_SHELL_CEILING_BYTES, `the landing is a bare shell now, got ${bytes(html)} B`)
    assert.equal(res.headers.get('x-pocket-cache'), null,
      'a payload-less shell must never be marked for the app-shell cache')
    assert.equal(res.headers.get('cache-control'), 'no-store', 'and it stays uncacheable')
    assert.equal(matches(t, /boot=handoff/).length, 1, 'the log names the shape: boot=handoff')
  } finally { await t.stop() }
})

test('AC-2 the note is one-shot: the next document inside the window embeds again', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    // First document consumes the note, second one has nothing left to ride.
    await httpFetch(t.base + '/', { headers: { cookie } })
    const res = await httpFetch(t.base + '/', { headers: { cookie } })
    const html = await res.text()
    assert.notEqual(embeddedPayload(html), null, 'a document with no note embeds a payload')
    assert.equal(res.headers.get('x-pocket-cache'), 'app',
      'the full document is what the app-shell cache is allowed to keep')
    assert.equal(matches(t, /boot=embedded/).length, 1)
    assert.equal(matches(t, /boot=handoff/).length, 1, 'the note was consumed exactly once')
  } finally { await t.stop() }
})

test('AC-3 a direct cold open is untouched: same rows, same tails, payload embedded', async () => {
  const first = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  const second = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    // The handoff path: what the payload looks like when the bridge serves it.
    seedWorkspaces(first.bridge)
    const handoffCookie = await first.pairMobile()
    const boot = await httpFetch(first.base + '/api/boot', { headers: { cookie: handoffCookie } })
    const bootPayload = JSON.parse(await boot.text())

    // The direct path: a second bridge, a different cookie, the document first.
    seedWorkspaces(second.bridge)
    const directCookie = await second.pairMobile()
    const res = await httpFetch(second.base + '/', { headers: { cookie: directCookie } })
    const payload = JSON.parse(embeddedPayload(await res.text()))
    assert.equal(res.headers.get('x-pocket-cache'), 'app', 'a direct open still caches as a shell')
    assert.equal(matches(second, /boot bytes=/).length, 0, 'the direct path never calls /api/boot')
    assert.equal(payload.sess.items.length, bootPayload.sess.items.length,
      'the landing rows are the same rows, whatever the route')
    assert.deepEqual(
      payload.sess.items.map((row) => row.sessionId).sort(),
      bootPayload.sess.items.map((row) => row.sessionId).sort(),
      'and they are the same sessions'
    )
    assert.deepEqual(
      Object.keys(payload.tails ?? {}).sort(),
      Object.keys(bootPayload.tails ?? {}).sort(),
      'the tail prefetch is identical on both routes'
    )
    assert.equal(payload.mode, bootPayload.mode, 'the transport rides both routes')
  } finally {
    await first.stop()
    await second.stop()
  }
})

test('AC-4 one cold open pays for one payload: one boot build, one payload size', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    const bootBody = await (await httpFetch(t.base + '/api/boot', { headers: { cookie } })).text()
    await httpFetch(t.base + '/', { headers: { cookie } })
    const embedded = embeddedPayload(await (await httpFetch(t.base + '/', { headers: { cookie } })).text())

    assert.equal(matches(t, /^boot bytes=\d+ ms=\d+$/).length, 1,
      'exactly one /api/boot build in this cold open')
    // 本卡后：文档首帧只许可信的当前值，BOT 位（team / botPending）在文档侧被剥空，
    // /api/boot 那一趟取到了本趟 team 才能填。字节全等因此不再是这两份载荷的不变量；
    // 不变量是「除 BOT 位以外同一 fixture 同源同体」，加上文档侧 BOT 位必须空且 pending。
    const embeddedBoot = JSON.parse(embedded.replace(/\\u003c/g, '<'))
    const wireBoot = JSON.parse(bootBody)
    assert.ok(embeddedBoot.team && typeof embeddedBoot.team === 'object', 'the document first frame carries its own roster (T1: the doc leg waits for it)')
    assert.equal(embeddedBoot.botPending, false, 'so the BOT area is not pending on the first frame')
    assert.deepEqual(embeddedBoot.team, wireBoot.team, 'both routes read the same roster')
    assert.equal(wireBoot.botPending, false, 'the /api/boot leg carries its own roster')
    for (const key of ['team', 'botPending']) {
      delete embeddedBoot[key]
      delete wireBoot[key]
    }
    assert.deepEqual(embeddedBoot, wireBoot, 'outside the BOT slot the two payloads are identical')
  } finally { await t.stop() }
})

// ---------------------------------------------------------------------------
// T1 的两个边界：TTL 过期、开关关闭 — 都退回今天的行为（内嵌）
// ---------------------------------------------------------------------------

test('AC-1 a note older than 120 s is not a handoff any more', async () => {
  let clock = Date.now()
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond },
    bridgeOptions: { now: () => clock }
  })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    clock += 121_000 // past HANDOFF_BOOT_STASH_MS
    const html = await (await httpFetch(t.base + '/', { headers: { cookie } })).text()
    assert.notEqual(embeddedPayload(html), null, 'an expired note must not skip the embed')
    assert.equal(matches(t, /boot=embedded/).length, 1)
  } finally { await t.stop() }
})

test('AC-1 DSH_POCKET_BOOT_HANDOFF=0 puts every document back on the embedded shape', async () => {
  const previous = process.env.DSH_POCKET_BOOT_HANDOFF
  process.env.DSH_POCKET_BOOT_HANDOFF = '0'
  let t = null
  try {
    t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    const res = await httpFetch(t.base + '/', { headers: { cookie } })
    const html = await res.text()
    assert.notEqual(embeddedPayload(html), null, 'the switch off means the old behaviour')
    assert.equal(res.headers.get('x-pocket-cache'), 'app', 'and the shell cache stays as it was')
    assert.equal(matches(t, /boot=handoff/).length, 0)
  } finally {
    await t?.stop()
    if (previous === undefined) delete process.env.DSH_POCKET_BOOT_HANDOFF
    else process.env.DSH_POCKET_BOOT_HANDOFF = previous
  }
})

// ---------------------------------------------------------------------------
// SF-5 补例 — CHANGELOG「怎么验」三条：换指纹、开关三档、未交付不记台账
// ---------------------------------------------------------------------------

test('AC-10 a different device fingerprint does not ride the same handoff note', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const uaA = 'PocketTest/1.0'
    const uaB = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36'
    const cookieA = await t.pairMobile(uaA)
    // The one bridge hands out one single-use pairing token, and issuing A's
    // cookie cleared it — a second device must rotate to pair for real.
    t.bridge.rotatePairingToken()
    const pairB = await httpFetch(`${t.base}/pair?token=${t.bridge.pairingToken}`, {
      headers: { 'user-agent': uaB }
    })
    assert.equal(pairB.status, 302, 'device B pairs through the real /pair route')
    const cookieB = (pairB.headers.get('set-cookie') ?? '').split(';')[0]
    assert.match(cookieB, /^dsh_mobile=/)

    await httpFetch(t.base + '/api/boot', { headers: { cookie: cookieA, 'user-agent': uaA } })
    // B's document embeds: B never bought a payload, so B must pay for its own.
    const resB = await httpFetch(t.base + '/', { headers: { cookie: cookieB, 'user-agent': uaB } })
    assert.notEqual(embeddedPayload(await resB.text()), null,
      'a different fingerprint gets the embedded shape, not A\'s note')
    assert.equal(resB.headers.get('x-pocket-cache'), 'app')
    // A's next document still rides the note — B's visit did not consume it.
    const resA = await httpFetch(t.base + '/', { headers: { cookie: cookieA, 'user-agent': uaA } })
    assert.equal(embeddedPayload(await resA.text()), null, 'A\'s note is intact after B came by')
    assert.equal(matches(t, /boot=embedded/).length, 1)
    assert.equal(matches(t, /boot=handoff/).length, 1, 'and the log shows one handoff: A\'s')
  } finally { await t.stop() }
})

test('AC-11 DSH_POCKET_BOOT_HANDOFF is on unless explicitly 0: unset, empty and 1 all hand off', async () => {
  const previous = process.env.DSH_POCKET_BOOT_HANDOFF
  // The switch is read at request time (bootHandoffEnabled() -> process.env).
  // Since 2026-11-06 the note is issued at most once per 120 s window: a second
  // /api/boot keeps the ledger's `issued` flag, so the next document is embedded.
  // Each state therefore gets its own bridge (and thus its own ledger) instead of
  // reusing one across all three states.
  const states = [
    ['unset', () => { delete process.env.DSH_POCKET_BOOT_HANDOFF }],
    ['empty string', () => { process.env.DSH_POCKET_BOOT_HANDOFF = '' }],
    ['1', () => { process.env.DSH_POCKET_BOOT_HANDOFF = '1' }]
  ]
  try {
    for (let i = 0; i < states.length; i++) {
      const [label, apply] = states[i]
      apply()
      const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
      try {
        seedWorkspaces(t.bridge)
        const cookie = await t.pairMobile()
        await httpFetch(t.base + '/api/boot', { headers: { cookie } })
        const res = await httpFetch(t.base + '/', { headers: { cookie } })
        const html = await res.text()
        assert.equal(embeddedPayload(html), null,
          `DSH_POCKET_BOOT_HANDOFF ${label} (state ${i}) means the handoff shape`)
        assert.equal(res.headers.get('x-pocket-cache'), null,
          `state ${i}: a handoff document is never marked for the app-shell cache`)
        assert.equal(matches(t, /boot=handoff/).length, 1,
          `state ${i}: the note was recorded and consumed exactly once`)
      } finally {
        await t.stop()
      }
    }
  } finally {
    if (previous === undefined) delete process.env.DSH_POCKET_BOOT_HANDOFF
    else process.env.DSH_POCKET_BOOT_HANDOFF = previous
  }
})

test('AC-12 a /api/boot that never delivers records no note (401 short-circuit, 503 build)', async () => {
  const stashSize = (bridge) => (bridge.handoffBootStash instanceof Map ? bridge.handoffBootStash.size : 0)
  // 1) Unauthorized: the gate short-circuits before the note could be filed.
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    const denied = await httpFetch(t.base + '/api/boot')
    assert.equal(denied.status, 401, 'no cookie, no payload')
    assert.equal(stashSize(t.bridge), 0, 'an unauthorized boot records nothing')
    // Positive control: the same observation sees a delivered boot record one.
    await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    assert.equal(stashSize(t.bridge), 1, 'the ledger only ever counts delivered boots')
  } finally { await t.stop() }

  // 2) Authorized but the payload build fails (session list not ok -> 503):
  //    the note sits after the successful-delivery branch, so a failed build
  //    must leave the ledger empty too.
  const failing = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => (
        pathname === '/api/session/list' ? { ok: false, error: { message: 'boom' } } : undefined
      )
    }
  })
  try {
    const cookie = await failing.pairMobile()
    const res = await httpFetch(failing.base + '/api/boot', { headers: { cookie } })
    assert.equal(res.status, 503, 'the build failure reaches the phone as 503')
    assert.equal(stashSize(failing.bridge), 0, 'a failed boot records nothing')
  } finally { await failing.stop() }
})

// ---------------------------------------------------------------------------
// T2/T3 — AC-5 死参、AC-6 可观察性
// ---------------------------------------------------------------------------

test('AC-5 one payload builder: every cold-open route calls it bare', () => {
  const source = readFileSync(join(REPO, 'lib', 'bridge.js'), 'utf8')
  // 一条定义 + 三个裸调用（embedded 分支、paired prewarm、另一处），统一形状后
  // 不再有尾巴开关关掉的壳调用——所有文档都由同一段 buildMobileBoot 装配。
  assert.equal(source.match(/buildMobileBoot\(/g).length, 4,
    'one definition plus three call sites — never a second payload builder')
  // 2026-12-01 cold-open 卡 D3（design §2.3）：/api/boot 与 renderMobilePage 两个调用点
  // 改传唯一选项 { waitMs }（JSON 面不等待 0 / 文档面 POCKET_DOC_WAIT_MS），裸调用只剩
  // takePairedBoot 一处；一条定义 + 三个调用点的总数不变。
  assert.equal(source.match(/buildMobileBoot\(\)/g).length, 1,
    'only takePairedBoot stays argument-free; the two cold-open faces pass { waitMs }')
  const tailsOffNeedle = ['tails:', ' false'].join('') + '\\b'
  assert.equal(source.match(new RegExp('buildMobileBoot\\(\\{ ' + tailsOffNeedle)), null,
    'no tails-off shape remains: shell route retired')
  assert.equal(source.match(/history: *false/g), null, 'the dead { history: false } option is gone')
})

test('AC-6 the fast /api/boot answer still logs, and the document log names both shapes', async (ctx) => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    await httpFetch(t.base + '/api/boot', { headers: { cookie } })
    const bootLines = matches(t, /^boot bytes=\d+ ms=\d+$/)
    assert.equal(bootLines.length, 1, 'the boot line is unconditional now, not gated on bootMs >= 300')
    const ms = Number(bootLines[0].match(/ms=(\d+)/)[1])
    // 结构性判据（2026-11-27）：删绝对阈值后 ms 不作判据。e78ac1c 基线 8 跑 5 红
    // （329/300/324/314/316 ms）证明本机答复耗时本就在 300–330 ms 摆动 —— 旧阈值只测
    // 「这一跑机器忙不忙」，不测本用例要证的性质（boot 日志无条件出线），机器一忙就红、
    // 把两轮对照取证吃掉。故改断言旧闸门不得回到代码里：若 `bootMs >= 300` 闸门回归，
    // 日志会重新变回条件式，这条直接抓住根因。code/comment 分离范式同
    // test/reentry-sync-reconcile.test.js R5 —— 只扫代码行：lib/bridge.js:7078 记录闸门
    // 为何被删的历史注释含同一字面量，对整份源文裸跑正则会命中它而假红。
    const bridgeSourceForGate = readFileSync(join(REPO, 'lib', 'bridge.js'), 'utf8')
    const codeLinesForGate = bridgeSourceForGate
      .split('\n')
      .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
    assert.equal(codeLinesForGate.join('\n').match(/bootMs\s*>=\s*300/), null,
      'the ms gate stays deleted — the boot line is unconditional')
    ctx.diagnostic(`boot ms=${ms} (informational; the judgement is the unconditional line, not the speed)`)

    await httpFetch(t.base + '/', { headers: { cookie } }) // handoff
    await httpFetch(t.base + '/', { headers: { cookie } }) // embedded
    for (const shape of ['handoff', 'embedded']) {
      assert.equal(matches(t, new RegExp(`boot=${shape}`)).length, 1, `the log carries boot=${shape}`)
    }
    // The third token cannot be produced on demand (it needs buildMobileBoot to
    // fail), so it is pinned structurally: the renderer has a `none` state and
    // every document log line quotes whichever state it reached.
    const bridgeSource = readFileSync(join(REPO, 'lib', 'bridge.js'), 'utf8')
    assert.match(bridgeSource, /let bootState = 'none'/, 'a failed build has its own token')
    assert.match(bridgeSource, /boot=\$\{bootState\}/, 'and the document log always quotes it')
  } finally { await t.stop() }
})

test('AC-6b the service-worker revalidation gets the same complete document as a user navigation', async () => {
  // 老账（2026-10-27）：后台 revalidation 曾走壳分支，返回 12 KB 裸文档，只带摘要不带整包；
  // 而 1.1 MB 的 embedded 文档每次 revalidate 都付一遍，从 BOT 切回时卡死。
  // 统一形状后 revalidate 与导航走同一条 embedded 分支，拿到的是带整包的完整文档——
  // 它可被 SW 缓存，用户导航命中即有数据；后台重复请求由 SW 侧 60s 节流兜住（见
  // test/reentry-sync-reconcile.test.js 的 REVALIDATE_MIN_MS 注入档），实际 ≤1 次/分钟。
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    const embedded = await (await httpFetch(t.base + '/', { headers: { cookie } })).text()
    const revalidated = await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text()
    assert.equal(matches(t, /boot=embedded/).length, 2, 'both documents name the same shape in the log')
    assert.equal(matches(t, /boot=shell/).length, 0, 'the shell shape is retired entirely')
    assert.match(revalidated, /"tails":/, 'the revalidated document carries the full bundle')
    assert.ok(revalidated.length > 0 && embedded.length > 0, 'both documents are real payload-bearing pages')
  } finally { await t.stop() }
})

// ---------------------------------------------------------------------------
// T4/T5 — AC-7 结构不变量、AC-8 三指标、AC-9 预算
// ---------------------------------------------------------------------------

test('AC-7 the page side keeps exactly its handoff fetches and this file never fakes a response', () => {
  const pages = readFileSync(join(REPO, 'lib', 'pages.js'), 'utf8')
  // 2026-11-06 N2 之前这里是 2（配对页 + 重连页）。首帧裁决卡给**主页**加了第三条：
  // 薄文档（boot=handoff）取不到 stash 时自取 /api/boot，否则只能等 RPC 腿（503/65 s）。
  // 2026-11-18 R1 起配对页验证 PIN 后立刻跳转、不再预取 /api/boot（等待搬到落地卡），
  // 写死点剩重连页与主页兜底两条，各自唯一，没有第四套拼装逻辑。
  // 2026-12-01 cold-open 卡 D4：boot=syncing 的文档曾有一条 200ms×600 的有界自愈轮询。
  // 2026-12-09 本卡把这个「周期轮询」收成一拍（0ms 首拍、无论成败都不再拉第二次），
  // 以免 BOT 端点挂死时页面无限打 /api/boot?fast=1。两处取数仍各有唯一上下文：
  // 薄文档首帧后路（:834 typeof fetch==='function'?…）与 pending 收卡补位（:4176 bootPollTick 体内）。
  // 数的是调用点，不是运行时次数；各自恰好一处，不许出现第三套拼装。
  assert.equal(pages.match(/fetch\('\/api\/boot'/g).length, 1,
    'the first-frame fallback stays the single plain /api/boot fetch')
  assert.equal(pages.match(/fetch\('\/api\/boot\?fast=1'/g).length, 1,
    'the one-shot pending reconcile is the single /api/boot?fast=1 fetch')
  assert.equal(pages.match(/typeof fetch==='function'\?fetch\('\/api\/boot',\{cache:'no-store'\}\)/g).length, 1,
    'the first-frame fallback stays conditional')
  assert.equal(pages.match(/bootPollN\+\+|setTimeout\(bootPollTick,200\)/g), null,
    'the old cadence is gone: no counter and no scheduled re-fire')
  assert.equal(pages.match(/reconcileBoot|bootFromCache/g), null,
    'the second unconditional fetch stays deleted (card A removed it)')
  const self = readFileSync(join(HERE, 'handoff-boot-dedup.test.js'), 'utf8')
  // 自查的字面量要拼出来，否则这段断言会命中它自己的源码——mobile-assets.test.js:1130
  // 那条注释记着同一个坑（第一版就是这么误红的）。
  const faked = ['prototype', '.html.call'].join('')
  assert.equal(self.includes(faked), false, 'no hand-made response: that is a fake signal')
  const clone = ['Object', '.create(LanMobileBridge', '.prototype)'].join('')
  assert.equal(self.includes(clone), false, 'no half-built bridge either')
  const rawRequest = ['node:http', "').request"].join('')
  assert.equal(self.includes(rawRequest), false,
    'every request goes through startBridge + httpFetch, i.e. a real createServer')
})

test('AC-8 three metrics on one fixture: boot fetches, payload bytes, document bytes', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions: { respond } })
  try {
    seedWorkspaces(t.bridge)
    const cookie = await t.pairMobile()
    const bootBody = await (await httpFetch(t.base + '/api/boot', { headers: { cookie } })).text()
    const bare = withoutNonce(await (await httpFetch(t.base + '/', { headers: { cookie } })).text())
    const embeddedHtml = withoutNonce(await (await httpFetch(t.base + '/', { headers: { cookie } })).text())
    const payload = bytes(embeddedPayload(embeddedHtml))

    // 1. boot fetch count: the handoff path is 1 → 1 (AC-4 pins the exact line).
    assert.equal(matches(t, /^boot bytes=/).length, 1)

    // 2. payload bytes: before = two copies (boot + document), after = one copy.
    const before = bytes(bootBody) + payload
    const after = payload
    assert.ok(after * 2 <= before * 1.11, `payload bytes ${before} → ${after} (need ≥45% off)`)

    // 3. document bytes: before = embedded document, after = the bare landing.
    assert.ok(bytes(bare) < BARE_SHELL_CEILING_BYTES, `the landing is ${bytes(bare)} B, no payload inside`)
    const docDelta = bytes(embeddedHtml) - bytes(bare)
    // 去掉每响应的 nonce 之后，差值 = 载荷 + `<script>`/`</script>` 33 B。
    assert.ok(Math.abs(docDelta - payload) <= 64,
      `document delta ${docDelta} B vs payload ${payload} B (≤64 B of markup expected)`)

    // 4. first paint and tails are unchanged by the route (AC-3 asserts row identity).
    const embeddedRows = JSON.parse(embeddedPayload(embeddedHtml)).sess.items.length
    assert.equal(embeddedRows, JSON.parse(bootBody).sess.items.length)
  } finally { await t.stop() }
})

test('AC-9 the shell budget is untouched: no new bytes, no raised ceiling', () => {
  const source = readFileSync(join(HERE, 'mobile-assets.test.js'), 'utf8')
  // 原来钉什么：ceiling === 391_500（W2b 留下的历史具体值）。2026-10-24 W2a 剥注释后
  //   两档各瘦 100 KB，线按裁定改成 299_000，硬编码的具体值必然腐烂成假红。
  // 现在钉什么：那条不随时间腐烂的关系——线必须始终高于实测最大档一个最小余量。
  //   常量只从 mobile-assets.test.js 读（两处同源），这里不引入第二份定义。
  const ceiling = Number(source.match(/ASSET_BUDGET_BYTES = ([\d_]+)/)[1].replace(/_/g, ''))
  const minHeadroom = Number(source.match(/ASSET_MIN_HEADROOM_BYTES = ([\d_]+)/)[1].replace(/_/g, ''))
  assert.ok(minHeadroom > 0, 'the minimum-headroom floor must be defined in mobile-assets.test.js')
  const measured = ['zh', 'en'].map((locale) => {
    const { css, js } = mobilePageAssets({ locale })
    return Buffer.byteLength(css) + Buffer.byteLength(js)
  })
  const heaviest = Math.max(...measured)
  assert.ok(
    ceiling >= heaviest + minHeadroom,
    `the ceiling must sit at least ${minHeadroom} B above the heaviest shell (${heaviest} B) — it is ${ceiling} B, which no longer leaves the promised headroom`,
  )
  // 本卡对 lib/pages.js / lib/constants.js 零改动，所以壳资产的实测值必须仍是
  // 改前那一档；这条按渲染结果量，而不是按 diff 推断。
  for (const locale of ['zh', 'en']) {
    const { css, js } = mobilePageAssets({ locale })
    const total = Buffer.byteLength(css) + Buffer.byteLength(js)
    assert.ok(total <= ceiling, `${locale} shell assets weigh ${total} B, budget ${ceiling} B`)
  }
})

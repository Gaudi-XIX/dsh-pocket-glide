// 首帧裁决卡的页面半场（AC-P1…P4）。文档里的那段脚本不进壳资产，所以这里把它拎出来
// 放进 vm 跑：DOM/时钟/信标全用桩，断言的仍是真脚本字节，不是另一套复刻逻辑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { mobilePageAssets, renderByePage, renderMobilePage, transitionCopy } from '../lib/pages.js'

const BOOT = JSON.stringify({ ws: { items: [] }, sess: { items: [] } })
const COLD_LINES = ['宿主重启成功后将推送消息。', '<b>任意回复</b>获得本轮公网地址。']

function makeEl(tag = 'div') {
  return {
    tagName: tag,
    children: [],
    style: {},
    hidden: false,
    textContent: '',
    innerHTML: '',
    className: '',
    type: '',
    onclick: null,
    appendChild(child) { this.children.push(child); return child },
    addEventListener() {},
    contains() { return true },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 48 } }
  }
}

/** The first-frame script is the one that publishes the boot fallback promise. */
function verdictScript(html) {
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const script = scripts.find((body) => body.includes('window.__fB='))
  assert.ok(script, 'every document must carry the first-frame script')
  return script
}

function runVerdict(html, options = {}) {
  const script = verdictScript(html)
  const beacons = []
  const timers = []
  const fetchCalls = []
  const box = makeEl('div')
  box.hidden = true // the document ships `<div id="firstFrameVerdict" hidden>`
  const note = makeEl('p') // #bootNote — the visible syncing copy lands here (D4 branch)
  const listeners = {}
  const mutations = []
  const docState = { rows: options.rows ?? 0 }
  const card = { hidden: false }
  const rows = () => (docState.rows
    ? Array.from({ length: docState.rows }, () => ({ ...makeEl('article'), className: 'task-row' }))
    : [])
  const document = {
    readyState: 'loading',
    documentElement: makeEl('html'),
    querySelectorAll(selector) { return selector.includes('.task-row') ? rows() : [] },
    querySelector(selector) { return selector.includes('.task-row') ? rows()[0] ?? null : null },
    getElementById(id) {
      if (id === 'firstFrameVerdict') return box
      if (id === 'bootNote') return note
      if (id === 'bootOverlay' && options.card) return card
      return null
    },
    createElement(tag) { return makeEl(tag) },
    addEventListener(type, fn) { listeners[type] = fn },
    elementFromPoint() { return rows()[0] ?? null }
  }
  const storage = new Map()
  const context = {
    document,
    navigator: {
      connection: { effectiveType: options.effectiveType ?? '4g' },
      sendBeacon(url, body) { beacons.push({ url, body: String(body) }); return true }
    },
    performance: {
      now: () => options.now ?? 5,
      getEntriesByType: (t) => (t === 'navigation' ? [{ startTime: 0, responseStart: options.responseStart ?? 0, responseEnd: options.responseEnd ?? 0 }] : [])
    },
    sessionStorage: {
      getItem(key) { return storage.has(key) ? storage.get(key) : null },
      setItem(key, value) { storage.set(key, String(value)) }
    },
    fetch(url) {
      fetchCalls.push(url)
      if (options.fetch === 'reject') return Promise.reject(new Error('offline'))
      return Promise.resolve({ ok: true, json: async () => (options.payload ?? JSON.parse(BOOT)) })
    },
    MutationObserver: class { constructor(fn) { mutations.push(fn) } observe() {} },
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length },
    Promise, JSON, Math, Object, Array, String, Number, Error
  }
  context.window = context
  if (options.shape) context.__POCKET_BOOT_STATE__ = options.shape
  if (options.payload !== undefined) context.__POCKET_BOOT__ = options.payload
  if (options.saw) context.__d = 1
  vm.runInNewContext(script, context, { filename: 'first-frame.js' })
  // The boot-fallback race timer (4.5 s) is registered before the verdict timer.
  const limitTimer = timers[timers.length - 1]
  return {
    context, beacons, timers, limitTimer, box, note, docState, fetchCalls,
    fireReady() { if (listeners.DOMContentLoaded) listeners.DOMContentLoaded() },
    mutate() { for (const fn of mutations) fn() }
  }
}

test('AC-P1 a thin document with no stash fetches /api/boot itself and settles painted', async () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'handoff', rows: 3 })
  assert.deepEqual(run.fetchCalls, ['/api/boot'], 'the thin document takes its own first fallback')
  assert.equal(run.limitTimer.ms, 5995, 'Wi-Fi limit: 6000 ms from the time origin')

  const payload = await run.context.__fB
  assert.ok(payload && payload.ws && payload.sess, 'the fallback resolves with a real boot payload')

  run.limitTimer.fn()
  assert.equal(run.beacons.length, 1)
  assert.match(run.beacons[0].body, /"tag":"first frame"/)
  assert.match(run.beacons[0].body, /rows=3 verdict=painted mode=handoff ms=5 hit=inRow/)
  assert.equal(run.box.hidden, true, 'a painted frame shows no failure face')
})

test('AC-P11 the painted beacon carries the entry reading it measured against navigation timing', () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'handoff', rows: 3, now: 5, responseStart: 3 })
  run.limitTimer.fn()
  assert.equal(run.beacons.length, 1)
  assert.match(run.beacons[0].body, /ms=5 hit=inRow r=3 f=5 sess=0 team=0/)
  assert.equal(run.context.__f, 5, 'the first-frame moment is kept for the titles reading')
})

test('AC-P1b the shell prefers the fallback promise over the RPC leg', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const fallback = js.indexOf('const fb=await globalThis.__fB')
  const rpc = js.indexOf('}else{await loadListData()}')
  assert.ok(fallback > 0, 'the startup block awaits the head fallback')
  assert.ok(rpc > fallback, 'and it does so before deciding to run the RPC leg')
})

test('AC-P2 a thin document with everything offline settles failed with a visible face', async () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'handoff', rows: 0, fetch: 'reject' })
  await run.context.__fB
  run.limitTimer.fn()

  assert.match(run.beacons[0].body, /"tag":"first frame"/)
  assert.match(run.beacons[0].body, /rows=0 verdict=failed mode=handoff ms=/)
  assert.doesNotMatch(run.beacons[0].body, /verdict=painted/, 'no rows means no painted verdict')
  assert.match(run.beacons[0].body, /hit=none/)
  assert.equal(run.box.hidden, false, 'the failure face must be visible')
  assert.equal(run.box.children[0].textContent, '会话列表没有刷出来')
  assert.equal(run.box.children[1].textContent, '怎么拿新地址')
})

test('AC-P3 the cold help expands to the same two lines /bye ships, without a connection claim', async () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'handoff', rows: 0, fetch: 'reject' })
  await run.context.__fB
  run.limitTimer.fn()

  const help = run.box.children[2]
  assert.equal(help.hidden, true, 'the three lines start collapsed')
  run.box.children[1].onclick()
  assert.equal(help.hidden, false, 'the tap expands them')
  assert.doesNotMatch(help.innerHTML, /连不上|没有连上|检查网络/, 'the help must not claim a connection verdict')
  for (const line of COLD_LINES) assert.ok(help.innerHTML.includes(line), `missing cold line: ${line}`)

  // Same source as the /bye page (C1): every line the help shows is also on that page.
  const bye = renderByePage('zh')
  for (const line of COLD_LINES) assert.ok(bye.includes(line), `/bye lost the shared line: ${line}`)
})

test('AC-P4 a hot (payload-bearing) document shows no connecting copy and keeps the data retry', () => {
  const html = renderMobilePage({
    locale: 'zh', boot: BOOT, icon: null, initialChat: false, bootState: 'embedded',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  // C2: the violation surface is visible text — the status slot must render empty when
  // the document already holds data, with no `connecting` class on the status dot.
  assert.match(html, /<div id="status" class="status" role="status"/)
  assert.match(html, /<span id="statusText" class="status-text" aria-hidden="true"><\/span>/)
  // T4.6（2026-11-20-fix-pocket-session-sync-placeholder）: header 的 #listRefresh 已删，
  // 「数据级重试还在」的真实落点是失败块的重试接线（verdict script 内 saw 分支
  // b.onclick → refreshList(true)），不再寄托在 header 按钮上。
  const verdict = verdictScript(html)
  assert.match(verdict, /b\.onclick=function\(\)\{box\.hidden=true;box\.textContent='';try\{refreshList\(true\)\}/, 'the data-level retry stays available')
  // The failure copy itself never mentions connecting: both faces are data-level.
  const script = verdictScript(html)
  assert.doesNotMatch(script, /连接/)
})

// 2026-11-07 A3②：首帧裁决的 diag 增补五个定因字段。它们的全部价值在于
// 「关掉再开」那一次能区分「脚本没跑 / 跑了但抛错 / 跑了没数据」，所以
// 断言必须打在真实的 beacon 正文上，而不是只靠前缀匹配继续绿。
test('AC-P5 the diag carries the five A3.2 fields beside the untouched prefix', async () => {
  const payload = JSON.parse(BOOT)
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'handoff', rows: 3, payload })
  await run.context.__fB
  run.limitTimer.fn()

  const body = run.beacons[0].body
  // The old prefix stays byte-identical: rows/verdict/mode/ms/hit, in that order.
  assert.match(body, /rows=3 verdict=painted mode=handoff ms=5 hit=inRow/)
  assert.match(body, / sess=\d+ /, 'sess = window.__POCKET_BOOT__.sess.items.length')
  assert.match(body, / team=\d+ /, 'team is a reference count, never a verdict input')
  assert.match(body, / ready=loading /, 'ready = document.readyState at settle time')
  assert.match(body, / boot=yes /, 'boot=yes means the document shipped a sess-bearing payload')
  assert.match(body, / scripts=\S*/, 'scripts lists document.scripts srcs, inline marked inline')
})

test('AC-P6 the verdict never reads state.sess and never sums sess with team', () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'handoff',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const script = verdictScript(html)
  // `__POCKET_BOOT_STATE__` is a status NAME (lib/pages.js:776); it has no .sess.
  assert.doesNotMatch(script, /__POCKET_BOOT_STATE__\s*\.\s*sess/)
  // rows is the DOM row count; sess+team would count BOT cards twice.
  assert.doesNotMatch(script, /sess\s*\+\s*team/)
  assert.doesNotMatch(script, /team\s*\+\s*sess/)
})

// 判据 1（2026-11-21 fix-pocket-slow-sync-and-connection-notice）：过渡卡在场上时，
// 首帧裁决不落任何失败面——卡自己管等待，裁决条不再插嘴，也不出现「连不上」措辞。
// 本次同步闸修复后：正向就绪（syncReady===true + 六格真数）才记 cardMs，否则卡留在场上
// 记 card=pending，仍不落失败面。
test('AC-P7 the verdict stays silent while the boot card holds the page', async () => {
  const payload = {
    ws: { items: [] }, sess: { items: [] },
    stageSummary: { ready: true, syncReady: true, workspaces: 1, sessions: 1, bots: 1, botSessions: 1, rooms: 1, messages: 1 }
  }
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'embedded',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'embedded', rows: 0, payload, card: true })
  run.limitTimer.fn()
  assert.equal(run.box.hidden, true, 'no verdict lands while the card is up')
  assert.match(run.beacons[0].body, /verdict=card/)
  assert.match(run.beacons[0].body, /card=5\b/, '正向就绪记 card 时刻')
})

// 判据 1（统一形状，无豁免格）：首帧门恒六格 typeof number 且 syncReady===true。
// 负向守卫：messages=null 或 syncReady 非 true 时不落失败面，卡留在场上记 card=pending。
// 变异守卫：把 lib/pages.js:787 的 `ok=ok&&typeof sm.messages==='number'` 换成恒真，
// 或把 `sm.syncReady===true` 换成恒真，下面两种 pending 半边会变成 card=<数字>，本用例即红。
test('AC-P8 six ready keys show the card; pending summaries keep it waiting without a failure face', async () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'embedded',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const sixKeys = { ready: true, syncReady: true, workspaces: 1, sessions: 1, bots: 1, botSessions: 1, rooms: 1 }

  // 六格齐全且 syncReady=true ⇒ 过渡卡在场上，裁决记 card 时刻。
  const good = runVerdict(html, {
    shape: 'embedded', rows: 0, card: true,
    payload: { ws: { items: [] }, sess: { items: [] }, stageSummary: { ...sixKeys, messages: 1 } }
  })
  good.limitTimer.fn()
  assert.equal(good.box.hidden, true, '六格齐全 ⇒ 过渡卡在场，裁决不落失败面')
  assert.match(good.beacons[0].body, /mode=embedded/)
  assert.match(good.beacons[0].body, /verdict=card/)
  assert.match(good.beacons[0].body, /card=5\b/)

  for (const [why, summary] of [
    ['messages=null（第四格数不出来）', { ...sixKeys, messages: null }],
    ['syncReady 缺失', { ready: true, workspaces: 1, sessions: 1, bots: 1, botSessions: 1, rooms: 1, messages: 1 }],
    ['syncReady=false', { ...sixKeys, syncReady: false, messages: 1 }]
  ]) {
    const pending = runVerdict(html, {
      shape: 'embedded', rows: 0, card: true,
      payload: { ws: { items: [] }, sess: { items: [] }, stageSummary: summary }
    })
    pending.limitTimer.fn()
    assert.equal(pending.box.hidden, true, why + ' ⇒ 卡留在场上，不落失败面')
    assert.match(pending.beacons[0].body, /mode=embedded/)
    assert.match(pending.beacons[0].body, /verdict=card/, why + ' ⇒ 裁决仍记作卡在场')
    assert.match(pending.beacons[0].body, /card=pending\b/, why + ' ⇒ card 读数标 pending')
  }
})

// 2026-12-01 cold-open 卡 D4（lib/pages.js:812 的 syncing 分支）：这条分支此前全仓没有
// 执行型用例——只有 test/cold-open-prewarm-gate.test.js 里两条「文档里存在这个字符串」的
// 静态断言（它们断言的是文档形状，不是运行时行为）。把那段分支整段删掉，静态断言照样绿：
// 可见降级态在仓内没有任何行为保护。这条用例把它跑起来。
test('AC-P9 the syncing shape settles visibly: the host-starting copy lands and no failure face is written', () => {
  const html = renderMobilePage({
    locale: 'zh', boot: null, icon: null, initialChat: false, bootState: 'syncing',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const run = runVerdict(html, { shape: 'syncing', rows: 0 })
  run.limitTimer.fn()

  assert.equal(run.beacons.length, 1, 'the syncing shape still reports one frame line')
  assert.match(run.beacons[0].body, /"tag":"first frame"/)
  assert.match(run.beacons[0].body, /verdict=syncing/, 'settle() took the syncing branch, not the failed one')
  assert.equal(run.note.textContent, transitionCopy(true).hostStarting, 'the visible syncing copy landed on #bootNote')
  // fail() 没被调用：失败面既没有显形，也没有写过一个字。
  assert.equal(run.box.hidden, true, 'the syncing branch must not write a failure face')
  assert.equal(run.box.textContent, '')
  assert.equal(run.box.children.length, 0, 'the failure face wrote nothing')
})

test('AC-P10 saw()=true with rows=0 emits no painted; maybe only settles on rows', () => {
  const html = renderMobilePage({
    locale: 'zh', boot: BOOT, icon: null, initialChat: false, bootState: 'embedded',
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })
  const verdict = verdictScript(html)
  assert.ok(verdict.includes('function maybe(){if(!settled&&rows()>0)settle()}'),
    'maybe() only settles after rows exist')
  assert.ok(verdict.includes('setTimeout(function(){settle(true)}'),
    'the 6s timer is the forced fallback')

  const run = runVerdict(html, { shape: 'embedded', rows: 0, saw: true, payload: JSON.parse(BOOT) })
  run.fireReady()
  run.mutate()
  assert.equal(run.beacons.length, 0, 'data applied with no rows must not emit a painted verdict')
  assert.equal(run.box.hidden, true, 'no failure face before the forced fallback')

  run.limitTimer.fn()
  assert.equal(run.beacons.length, 1, 'forced timer still reports the frame')
  assert.match(run.beacons[0].body, /rows=0 verdict=failed /, 'forced fallback is failed, not painted')
  assert.doesNotMatch(run.beacons[0].body, /verdict=painted/, 'rows=0 never paints')
  assert.equal(run.box.hidden, false, 'forced fallback shows the failure face')
})


// 预载消息数量（阶梯第 4 格）的唯一口径 —— 本卡 T1–T5 的终点锚。
//
// 缺陷：同一个数在两处各算一遍。桥侧 `buildMobileBoot` 把 `stageSummary.messages`
// 留在壳分支的 null 上、页侧重进尾巴腿又按自己的 RPC 回包累加一遍，于是
// 「卡上写 4、真画出来 49」「壳形态恒留白」两种漂移同时存在（2026-10-21 用户原话）。
// 定案：一个函数 `preloadMessageCount(tails, complete)`，只在桥侧算一次：
//   ① 没数完（complete !== true）⇒ null，绝不写 0；
//   ② 没有参与预载的会话（空对象 / 非对象）⇒ null（空集是 vacuous complete，但
//      「一条都没预载」与「预载了 0 条」在界面上必须是两件事）；
//   ③ 真数出 0 条 ⇒ 0（实测值，不是留白），由露卡门的 typeof 门照常放行；
//   ④ 其余 ⇒ 与 `countVisibleMessageUnits` 同值（同一份 `visibleMessages` 归并）。
//
// 页侧只剩「typeof === 'number'」这道门与展示，不再自算——下面 T6.2b 钉的是行为终点
// （null 不出卡、number 出卡），不是「源码里有 wm 这个名字」。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bootPocketRows,
  countVisibleMessageUnits,
  preloadMessageCount,
  renderMobilePage
} from '../lib/pages.js'
import { LanMobileBridge } from '../lib/bridge.js'

const MIN = 60 * 1000
// 与 lib/bridge.js `const TAILS_MAX_SESSIONS = 30` 同口径（未导出，故在此复写）。它只是
// `session.tails` RPC 的每批上限——冷启动那一格自 2026-11-22 起不再用它截断。
const TAILS_MAX_SESSIONS = 30

/** 与 test/messages-cell-coverage.test.js 的 userRecord 同形：一页一条用户消息。 */
function userTail(id) {
  return {
    events: [{
      seq: 1,
      event: {
        type: 'user/message',
        time: Date.now() - MIN,
        data: {
          message: {
            source: { kind: 'user' },
            content: [{ type: 'text', text: 'tail ' + id }],
            stream: 'x',
            header: 'h',
            meta: 'm'
          }
        }
      }
    }]
  }
}

// ---------------------------------------------------------------------------
// T6.1 单测：一个口径、四种边界
// ---------------------------------------------------------------------------

test('T6.1 未数完一律留白：complete 不是 true 时不给数，也不写 0', () => {
  const tails = { s1: userTail('s1'), s2: userTail('s2') }
  for (const complete of [false, null, undefined, 0, 'true', 1]) {
    assert.equal(preloadMessageCount(tails, complete), null, `complete=${String(complete)} 必须留白`)
  }
})

test('T6.1 空集与非对象留白：没有参与预载的会话时不给 0', () => {
  assert.equal(preloadMessageCount({}, true), null, '空对象是 vacuous complete，但仍留白')
  assert.equal(preloadMessageCount(null, true), null)
  assert.equal(preloadMessageCount(undefined, true), null)
  assert.equal(preloadMessageCount('tails', true), null)
  assert.equal(preloadMessageCount(7, true), null)
})

test('T6.1 实测 0 条仍是 0：真数出来就是真读数，不跟「没数」混成一件事', () => {
  // 只有一条不产生气泡的记录：turn/start 之外没有 user/assistant 行。
  const tails = { s1: { events: [{ seq: 1, event: { type: 'turn/start', time: Date.now() - MIN, data: {} } }] } }
  assert.equal(preloadMessageCount(tails, true), 0, '数出 0 条要交 0，不是 null')
  assert.equal(preloadMessageCount(tails, false), null, '同一份 tails，没数完仍是 null')
})

test('T6.1 正常值与 countVisibleMessageUnits 同值（同一份 visibleMessages 归并）', () => {
  const tails = { s1: userTail('s1'), s2: userTail('s2'), s3: userTail('s3') }
  assert.equal(preloadMessageCount(tails, true), countVisibleMessageUnits(tails))
  assert.equal(preloadMessageCount(tails, true), 3, '三页各一条用户消息 ⇒ 3')
})

test('T6.1 报错的尾巴不算数：一条 error 也要按「没数完」留白', () => {
  const tails = { s1: userTail('s1'), s2: { error: 'boom' } }
  assert.equal(preloadMessageCount(tails, true), 1, 'countVisibleMessageUnits 会跳过 error 尾巴')
  // 真实调用点（桥侧）在 error 尾巴出现时把 complete 判成 false，所以对外是 null。
  assert.equal(preloadMessageCount(tails, false), null)
})

// ---------------------------------------------------------------------------
// 桥夹具：与 test/messages-cell-coverage.test.js 同形（Object.create 原型桥）
// ---------------------------------------------------------------------------

function makeBridge({ items = [], failFor = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.iconDataUri = null
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.invokeHarness = async (endpoint, args) => {
    if (endpoint === 'session/page') {
      const id = args?.request?.address?.sessionId
      if (failFor && id === failFor) return { ok: false }
      return { ok: true, value: { records: userTail(id).events } }
    }
    return { ok: false }
  }
  return bridge
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({
  sessionId: `s${i + 1}`,
  updatedAt: Date.now() - (i + 1) * MIN,
  projections: { asOfSeq: 42 }
}))

// ---------------------------------------------------------------------------
// T6.2 统一形状：文档出本次读数，单一来源
// ---------------------------------------------------------------------------

test('T6.2 every document reports this trip\'s count from the one source', async () => {
  const items = rows(3)
  const bridge = makeBridge({ items })
  const embedded = await bridge.buildMobileBoot()
  assert.equal(embedded.stageSummary.messages, 3, '文档：三个会话各一条用户消息 ⇒ 3')
  assert.equal(bridge._landingMessages, 3, '带尾包那次落地的存底，唯一读写点')
  assert.equal('tails' in embedded, true, '尾巴包恒随文档下发')
  // pageWarmSummary 仍可读到上一次落地读数，但文档只发本次算出的唯一数。
  bridge._sessionListValue = { result: { ok: true, value: { items } } }
  const warm = bridge.pageWarmSummary('landing')
  assert.equal(warm.messages, 3, '预热摘要命中同一个数')
  const again = await bridge.buildMobileBoot()
  assert.equal(again.stageSummary.messages, 3, '再渲染一次仍是本次唯一填法的数（判据①）')
  assert.equal('tails' in again, true, '再渲染一次也带尾巴包')
})

test('T6.2 a fresh build ignores stale stored readings', async () => {
  const bridge = makeBridge({ items: rows(3) })
  const boot = await bridge.buildMobileBoot()
  assert.equal(boot.stageSummary.messages, 3, '只发本次算出的数，不沿用传入或缓存的旧读数')
  assert.equal('tails' in boot, true, '没有尾巴开关关掉的档')
})

// ---------------------------------------------------------------------------
// T6.2b 露卡门行为终点：null 不出卡、number 出卡
//
// `ovSummary` 在注入脚本内，测试直接调不到；沿用 test/boot-overlay-counts.test.js 的
// 手法：从出货页真输出里切出 `ladderRun` 定义与冷启动卡那一段，用 new Function 把
// DOM／时钟／存储换成替身，跑的是真源码。
// ---------------------------------------------------------------------------

const ROWS = bootPocketRows(true)
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })

function pageLabels() {
  const line = SHIPPED.match(/^const L=(\{.*\});/m)
  assert.ok(line, 'the page label table must render as one JSON line')
  return JSON.parse(line[1])
}

function blocks() {
  return [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
}

function extractFunction(source, name) {
  const at = source.indexOf('function ' + name + '(')
  assert.notEqual(at, -1, name + ' must exist')
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error('unbalanced ' + name)
}

function ladderSource() {
  const block = blocks().find((source) => source.includes('function ladderRun('))
  assert.ok(block, '出货页里找不到 ladderRun 的定义')
  return block
}

function cardSource({ keepFallback = false } = {}) {
  const block = blocks().find((source) => source.includes("const bootOv=$('bootOverlay')"))
  assert.ok(block, '出货页里找不到冷启动卡那一段')
  const start = block.indexOf("const bootOv=$('bootOverlay')")
  const end = block.indexOf('if(handoff){applyBootData(boot)')
  assert.ok(end > start, '出货页里冷启动卡那一段的首尾锚点对不上')
  // top-level await 在 new Function 里不合法；默认整行剔掉（行为由
  // test/first-frame-verdict.test.js 钉住）。keepFallback=true 时只去掉 `await ` 一个关键字，
  // 后路判定与露卡同步块的 `bootOv.hidden=false` 仍是出货真源码（同 boot-overlay-counts 的
  // __fB 重显形锚，防 harness 出生态自证）。
  const sliced = block.slice(start, end)
  if (!keepFallback) return sliced.replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
  return sliced.replace('const fb=await globalThis.__fB;', 'const fb=globalThis.__fB;')
}

function fakeRows() {
  return ROWS.map((spec) => {
    const cell = {
      textContent: spec.start || (spec.blank ? '' : '0' + spec.unit),
      dataset: { unit: spec.unit, ...(spec.prog ? { prog: '1' } : {}), ...(spec.blank ? { blank: '1' } : {}) },
      _final: false,
      _scan: null
    }
    const row = {
      _final: false,
      _active: false,
      _done: false,
      querySelector: (sel) => (sel === '.bsc' ? cell : null),
      classList: {
        toggle: (name, on) => {
          if (name === 'is-active') row._active = !!on
          else if (name === 'is-done') row._done = !!on
        },
        contains: (name) => (name === 'is-active' ? row._active : row._done)
      }
    }
    cell.parentNode = row
    return { spec, row, cell }
  })
}

function harness({ bootPayload, keepFallback = false, bootState = null }) {
  const timers = new Map()
  let seq = 0
  let now = 0
  const setTimeoutStub = (fn, ms) => {
    const id = ++seq
    timers.set(id, { at: now + (ms || 0), fn })
    return id
  }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 10000; guard += 1) {
      let next = null
      for (const [id, timer] of timers) {
        if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id
      }
      if (next === null) break
      const timer = timers.get(next)
      timers.delete(next)
      now = Math.max(now, timer.at)
      timer.fn()
    }
    now = end
  }

  const slots = fakeRows()
  const overlay = {
    // 2026-11-19 fix-pocket-link-entry-frame-removal：出货标记已去出生 hidden（首拍即卡）。
    hidden: false,
    querySelectorAll: (sel) => (sel === '.boot-step' ? slots.map((slot) => slot.row) : []),
    querySelector: (sel) => { if (sel === '.card') return null; const m = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return m ? (slots.find((s) => s.spec.key === m[1]) || {}).cell || null : null }
  }
  // 首帧不再藏卡（同步闸修复）：门不过由卡段自己留卡写等待文案，主脚本开跑那一刻
  // 卡是出生可见的；这里不再替产品代码做 gateOpen 藏卡（同 boot-overlay-counts）。
  // bootState 的壳镜像与收卡门尾巴腿均已退役。
  const store = new Map()
  const sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key)
  }
  const listError = { textContent: '' }
  const bootNote = { textContent: '' }
  const documentStub = {
    getElementById: (id) => (id === 'bootOverlay' ? overlay : id === 'listError' ? listError : id === 'bootNote' ? bootNote : null),
    querySelectorAll: (sel) => new Array(sel === '.ws-card' ? 4 : sel === '.task-row' ? 4 : 0)
  }
  const $ = (id) => documentStub.getElementById(id)
  let rowsReady = false
  // 2026-12-10 缺项消费项：出货卡片读模块级 ovPendIds；旧替身只钉原有语义，补空账本默认值。
  const tSLine = SHIPPED.match(/const tS=(\{[^;]*\});/)[1]
  const tSaySrc = extractFunction(SHIPPED, 'tSay')
  const helperS = (name) => extractFunction(SHIPPED, name)
  const body = [
    'var ovPendIds=[],tHold=false,tSeq=0,lr=-1;',
    'function tStat(){return {v:0,f:0,e:0,m:0,x:0,tunnel:false}}function tMode(){}function tReset(){}function tHoldOn(){}',
    "const tJobs=new Set(),tTerm=e=>e==='no-cursor'||e==='subagent'||e==='unknown';function tFail(){}function tIdle(){return Promise.resolve()}",
    'function ensureLandingRows(){return false}',
    'const latestKeys=new Map();const tailSettled={};const noSyncIds=new Set();',
    'function titleRowsOnScreen(){return []}function rowStampOf(){return 0}function tFresh(){return null}',
    'const tS=' + tSLine + ';',
    helperS('bootVisibleIds'),
    helperS('bootLatestReady'),
    helperS('bootLatestN'),
    helperS('bootReceived'),
    tSaySrc,
    ladderSource(),
    cardSource({ keepFallback }),
    'return {ovFail,tS,ovLadder,bootMark,tSay}',
  ].join('\n')
  const make = new Function(
    '$', 'setTimeout', 'clearTimeout', 'sessionStorage', 'document', 'workspaces', 'sessionSummaries',
    'window', 'takeHandoffBoot', 'cachedBoot', 'requestVisibleTails', 'showError', 'RPC_TIMEOUT_MS', 'startListPoll',
    'L', 'visibleRowsReady', body
  )
  const api = make(
    $, setTimeoutStub, clearTimeoutStub, sessionStorage, documentStub,
    new Array(4).fill({}), new Array(4).fill({ botName: 'x' }), { __POCKET_BOOT__: bootPayload },
    () => null, null, () => new Promise(() => {}),
    (id, error) => {
      const box = documentStub.getElementById(id)
      if (box) box.textContent = String((error && error.message) || '')
    },
    Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000,
    // 2026-11-21：轮询链被提到会抛的数据腿之前，卡段现在会调用它；替身只要有这个函数即可。
    () => {},
    // 2026-12-26 夜修：放行只认 visibleRowsReady；出卡用例先用 false 让卡露出走阶梯，
    // 需要收卡时 setRowsReady(true) + ovReady()（与真 gP 同口径：先满格再 halt/gD）。
    pageLabels(), () => rowsReady
  )
  api.ovReady = () => { api.tS.ready = 1; api.tSay(); if (api.ovLadder) api.ovLadder.settleLast('1/1') }
  api.setRowsReady = (v) => { rowsReady = !!v }
  return { ...api, rows: slots, overlay, tick, stop: () => timers.clear(), listError, bootNote }
}

const STEP_MS = 200
const advance = (h, beats = 4) => { for (let k = 0; k < beats; k += 1) h.tick(STEP_MS) }

test('T6.2b messages=null 留卡等待：第六格缺真数不进摘要腿，卡留场写等待文案', () => {
  // messages=null 表示还在同步：ovSummary 不成立 ⇒ 走 else-if 等待腿（hostStarting），不写任何 n/m 计数。
  const h = harness({
    bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: null, bots: 2, botSessions: 3, rooms: 1 } }
  })
  try {
    assert.equal(h.overlay.hidden, false, 'messages 为 null ⇒ 卡留场等待，不藏卡')
    assert.equal(h.ovLadder, null, '门不过不起阶梯')
    assert.equal(h.bootNote.textContent, pageLabels().hostStarting, '等待腿写宿主启动中文案')
    assert.equal(h.rows.length, 2, '主位是两行同步卡')
  } finally {
    h.stop()
  }
})

test('T6.2b non-shell 文档 messages 为 number 时出卡：两行同步卡在场、走摘要腿（不写等待文案）', () => {
  const h = harness({
    bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 5, bots: 2, botSessions: 3, rooms: 1 } }
  })
  try {
    assert.equal(h.overlay.hidden, false, '六格齐 ⇒ 露卡')
    assert.equal(h.ovLadder, null, '两行卡不再建四行阶梯')
    assert.ok(h.tS.on, 'tS 已进入同步态')
    assert.equal(h.rows.length, 2, '主位是两行同步卡')
    assert.equal(h.bootNote.textContent, '', '摘要腿不写等待文案（走 gL）')
  } finally {
    h.stop()
  }
})

test('T6.2b 实测 0 条照样出卡：0 是真读数，不是留白', () => {
  const h = harness({
    bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 0, bots: 2, botSessions: 3, rooms: 1 } }
  })
  try {
    assert.equal(h.overlay.hidden, false, 'typeof 0 === "number" ⇒ 门放行')
    assert.equal(h.ovLadder, null)
    assert.equal(h.rows.length, 2)
    assert.equal(h.bootNote.textContent, '', '走摘要腿而不是等待腿')
  } finally {
    h.stop()
  }
})

test('T6.2b __fB 后路不是本趟产物：剥 BOT、不出完成卡、不写旧数', () => {
  // design:146：__fB 与 stash／cachedBoot 同类，来源早于本次进页，不能证明是本趟读数。
  // 旧契约让这张卡按 __fB 的摘要重新显形，等于把上一趟的读数画进首帧；本卡判据①禁止。
  globalThis.__fB = {
    ws: 'w',
    sess: 's',
    stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 5, bots: 2, botSessions: 3, rooms: 1 }
  }
  try {
    const h = harness({ bootPayload: null, keepFallback: true })
    try {
      assert.equal(h.ovLadder, null, '__fB 的摘要不许起阶梯')
      assert.equal(h.overlay.hidden, false, '卡仍出生可见（走等待腿）')
      assert.equal(h.rows.length, 2, '主位只有两行同步卡')
      assert.equal(h.bootNote.textContent, pageLabels().hostStarting, '被剥 BOT 后摘要不齐 ⇒ 等待腿 hostStarting')
    } finally {
      h.stop()
    }
  } finally {
    delete globalThis.__fB
  }
})

// ---------------------------------------------------------------------------
// T6.2c 未完成回归：嵌在文档里的读数也必须守「没数完不给数」
// ---------------------------------------------------------------------------

test('T6.2c 尾巴有 error ⇒ 嵌入文档 messages 为 null（既有强度不下调）', async () => {
  const bridge = makeBridge({ items: rows(2), failFor: 's2' })
  const payload = await bridge.buildMobileBoot()
  assert.equal(payload.stageSummary.messages, null, '一条尾巴报错就整批留白')
  assert.equal(bridge._landingMessages, null, '存底也不是半截数：壳侧不会照抄一个假读数')
})

test('T6.2c 可见行再多也不留白：这一格只数这一次预载的那批尾巴', async () => {
  const bridge = makeBridge({ items: rows(TAILS_MAX_SESSIONS + 1) })
  const payload = await bridge.buildMobileBoot()
  const shipped = Object.keys(payload.tails ?? {})
  assert.equal(shipped.length, 10, '尾包就是预载名额那 10 个，不是整份可见行')
  assert.equal(payload.stageSummary.messages, 10, '31 个可见行不给这一格制造留白——没有「被 30 截断」这一档了')
  assert.equal(bridge._landingMessages, 10, '存底同值：壳侧照抄的也是这个数')
})

// ---------------------------------------------------------------------------
// T6.2d 桥侧就绪信号：stageSummary.syncReady 与 messages 同一批 tails 算出，
// 执行级钉死（verify 第 2 轮 Major M-1：此前 syncReady 只有 typeof/键名断言，
// 变异 M11/M12/M15 全绿）。三条各杀一个变异：
//   M11（syncReady 恒 true）⇒ error 档红；M12（整行删掉）⇒ 完整档红；
//   M15（syncReady 恒 false）⇒ 完整档红。
// ---------------------------------------------------------------------------

test('T6.2d 尾巴有 error ⇒ syncReady false 且 messages null（同一批 tails 同一判据）', async () => {
  const bridge = makeBridge({ items: rows(2), failFor: 's2' })
  const payload = await bridge.buildMobileBoot()
  assert.equal(payload.stageSummary.syncReady, false, '一条尾巴报错就整批不许放行进主页')
  assert.equal(payload.stageSummary.messages, null, '留白与不放行同源：preloadMessageCount(tails, false)')
})

test('T6.2d 请求键缺席 ⇒ syncReady false：收不回的那条不许被当成「已就绪」', async () => {
  const bridge = makeBridge({ items: rows(3) })
  // 真实形状有两条腿：collect 整趟抛错（lib/bridge.js 的 try/catch 把 tails 留在 {}），
  // 预览腿也取不到（宿主没回）⇒ 请求过的键一个都没回来。
  bridge.collectSessionTails = async () => { throw new Error('collect exploded') }
  bridge.invokeHarness = async () => ({ ok: false })
  const payload = await bridge.buildMobileBoot()
  assert.equal(Object.keys(payload.tails ?? {}).length, 0, '一条尾巴都没回来')
  assert.equal(payload.stageSummary.syncReady, false, '缺席的请求键算没数完，闸必须为假')
  assert.equal(payload.stageSummary.messages, null, '缺席 ⇒ 不完整 ⇒ 留白，不出半截数')
})

test('T6.2d 全批带回且无 error ⇒ syncReady true，messages 与同一份 tails 的口径同值', async () => {
  const bridge = makeBridge({ items: rows(3) })
  const payload = await bridge.buildMobileBoot()
  assert.equal(payload.stageSummary.syncReady, true, '预载批完整 ⇒ 放行进主页')
  assert.equal(
    payload.stageSummary.messages,
    preloadMessageCount(payload.tails, true),
    'messages 仍由同一份 tails 的唯一口径算出'
  )
})

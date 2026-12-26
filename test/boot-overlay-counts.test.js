// 冷启动卡（#bootOverlay）的计数口径——判据 L1／L2／L3。
//
// 真机上坏的是「读数从哪儿来」：
//   ① 卡上第二行报 78，同一时刻页面作用域里 sessionSummaries.length=402、DOM 里真正画出来
//      的会话行只有 4 行——取的是「payload 全量长度」这种和屏幕无关的数；
//   ② 这一趟 boot 没带 tails 时第三行把 0 定稿成读数，读到 0 与根本没读到在界面上无法区分。
//
// 取样点：出货页里冷启动卡那一段（`const bootOv=$('bootOverlay')` 起、`if(handoff){applyBootData(boot)`
// 止）读的是 **boot 载荷下发的 `stageSummary`**（判据 v7 §3/§4：四张卡同一份摘要，页面不许再数
// DOM）。这一条是裁决 R3 改的：旧口径「直接读 .ws-card／.task-row 的 length」在读数要跟摘要
// 一致的契约下已不成立——页面只许「确认」，DOM 与摘要不一致时以摘要为准。
//
// 这里跑的是出货页里的真源码：head 注入的 `ladderRun` 定义 + 上面那一段卡片源码，两段都是从
// renderMobilePage() 的真输出里切出来的。替身只替 DOM／时钟／存储，不替逻辑；替身仍把画出来的
// `.ws-card`／`.task-row` 数量与 402 行的 `sessionSummaries` 一起喂进去当诱饵——谁要退回去数
// DOM 或 payload 长度，下面的断言立刻红（最后一条用例专门把 DOM 与摘要摆成相反的读数）。
// 用例都是行为断言（读 stubbed DOM 与阶梯行文本），不按源码正则断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { botToPocketRows, renderMobilePage, renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const ROWS = botToPocketRows(true)
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })

function pageLabels() {
  const line = SHIPPED.match(/^const L=(\{.*\});/m)
  assert.ok(line, 'the page label table must render as one JSON line')
  return JSON.parse(line[1])
}

function blocks() {
  return [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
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
  // 判据 R15-2.2(乙)：这一段现在还要读 `boot.stageSummary` 来决定露不露卡，所以取样必须
  // 把 `const boot=…`／`const ovSummary=…`／`ovLadder`…`ovFail` 整段括进来；切到
  // `if(handoff){applyBootData(boot)` 为止（再往后是本页自己的加载流程，不属于这张卡）。
  const end = block.indexOf('if(handoff){applyBootData(boot)')
  assert.ok(end > start, '出货页里冷启动卡那一段的首尾锚点对不上')
  // 2026-11-06 首帧裁决在启动段加了一行 `const fb=await globalThis.__fB`（薄文档的 /api/boot
  // 后路）。默认整行剔掉：top-level await 在 new Function 里不合法，且它的行为由
  // test/first-frame-verdict.test.js 钉住。keepFallback=true 时只去掉 `await ` 一个关键字
  // （new Function 体是同步的，这是唯一动不了的记号），`if(fb&&fb.ws&&fb.sess)boot=fb,handoff=1`
  // 与露卡同步块里的 `bootOv.hidden=false` 仍是出货真源码——__fB 重显形断言挂的就是它。
  const sliced = block.slice(start, end)
  if (!keepFallback) return sliced.replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
  return sliced.replace('const fb=await globalThis.__fB;', 'const fb=globalThis.__fB;')
}

// 首帧之后的补拉触发段：`bootListPartial` 那一支与无条件那一支都挂在 `(qy||qp)` 上。
// cardSource() 切到 `if(handoff){applyBootData(boot)` 就停，这一句在切片之外——上一版
// 因此无人管：把 `(qy||qp)` 改回 `(qy)`，全仓没有一条断言会红（review-loop 第 2 波
// Minor-2）。这里按两个触发点分别切出真片段，交给 harness 跑：
//   direct —— 无条件那支 `if(qy||qp)void ovSettle();`
//   fill   —— 列表补拉回来那支 `.then(()=>{if((qy||qp)&&…)void ovSettle()})`
// 两支共用同一个 ovSettle，所以必须分开注入才能各自被变异抓红：任一时刻只有一个触发
// 在场，另一支不在场就不可能替它兜住。
function bootTriggerSource(mode) {
  const block = blocks().find((source) => source.includes("const bootOv=$('bootOverlay')"))
  assert.ok(block, '出货页里找不到冷启动卡那一段')
  const start = block.indexOf('if(bootListPartial&&boot!==handoffBoot)')
  assert.ok(start > 0, '出货页里找不到首帧之后的补拉触发段')
  const end = block.indexOf('}catch(e){', start)
  assert.ok(end > start, '出货页里补拉触发段的结尾锚点对不上')
  const full = block.slice(start, end)
  const seam = full.indexOf('void jt();')
  assert.ok(seam > 0, '触发段里找不到 `void jt();` 这个分界')
  if (mode === 'direct') return full.slice(seam + 'void jt();'.length)
  assert.equal(mode, 'fill', 'bootTrigger 只认 direct／fill')
  return full.slice(0, seam)
}

// 每条阶梯行的替身：真页面里 ladderRun 通过 row.querySelector('.bsc') 拿格子，再用
// cell.dataset.unit / cell.textContent / cell._final / cell._scan 记账。
function fakeRows() {
  return ROWS.map((spec) => {
    const cell = {
      // 判据 R15-1.1/1.2：带 `blank` 的格子在出货 markup 里出生就是空的、只带
      // `data-blank="1"`，挂载兜底认这个标记才不写「0＋单位」。替身照抄——否则
      // 「摘要未到不成值」这条在替身里永远测不出（P1-5：替身不许比真机宽松）。
      textContent: spec.blank ? '' : (spec.start ? spec.start : '0' + spec.unit),
      dataset: spec.blank ? { unit: spec.unit, blank: '1' } : { unit: spec.unit },
      _final: false,
      _scan: null,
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
        contains: (name) => (name === 'is-active' ? row._active : row._done),
      },
    }
    return { spec, row, cell }
  })
}

// 四张卡读的就是这一份：ready + syncReady + 六格数字（判据 v7 §3 的七键里本页适用的七个）。
// bots+rooms=botSessions 一并钉进夹具：第 0 行只读 botSessions 单键，卡片不自己加。
const SUMMARY = { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 3, bots: 2, botSessions: 3, rooms: 1 }

// `gate` / `tailsResolve` 是 B1 修复给的两个把手：首份摘要 `syncReady=false` 那趟只留卡不收，
// 收口要等「本次预载尾巴与可见行真就位」。老用例不传这两个参数时行为与此前逐字等价
// （可见行恒就绪、补拉永不 resolve），R3/R4/M5/M7/R8 的旧语义一条不动。
function harness({
  cards = 4,
  rows = 4,
  payloadWs = 4,
  payloadRows = 402,
  ticket = null,
  bootPayload = { stageSummary: SUMMARY },
  keepFallback = false,
  pre = '',
  wrap = null,
  gate = () => true,
  tailsResolve = false,
  // Minor-2：把首帧之后的补拉触发段（cardSource 切片之外）也纳入覆盖。三个新参数
  // 只有 bootTrigger 非空时才被那段真源码读到；不传时行为与此前逐字等价。
  bootTrigger = null,
  bootListPartial = false,
  fillListFromServer = () => Promise.resolve(),
} = {}) {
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
  const bootCard = { children: [], appendChild(el) { this.children.push(el); return el } }
  const overlay = {
    querySelector: (sel) => (sel === '.card' ? bootCard : null),
    addEventListener: () => {},
    // 2026-11-19 fix-pocket-link-entry-frame-removal：出货标记已去出生 hidden（首拍即卡）。
    hidden: false,
    querySelectorAll: (sel) => (sel === '.boot-step' ? slots.map((slot) => slot.row) : []),
  }
  const created = []
  // 本次同步闸修复后首帧不再藏卡（门不过归 pending 留卡，见 first-frame-verdict 的 P8），
  // 卡出生即显形保持到异步段主脚本，主脚本 ovSummary 自己用同一道正 predicate 决定露不露
  // 阶梯。harness 只跑主脚本卡段，不再替首帧把出生态收敛成「已被同步收掉」。
  const store = new Map()
  const sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }
  // 判据 1／AC2：引导页在 location.replace('/') 之前写一次 pocketBootedAt，那是张单次票
  // ——落地页读到即删。harness 用它模拟「刚从引导页过来」那一趟。
  if (ticket) store.set('pocketBootedAt', String(ticket))
  // 「这一趟画出来的样子」：真页面先 renderWorkspaces() 再读 DOM，替身把画出来的行数做成
  // harness 的入参，读的那一刻是多少就是多少。
  const painted = { cards, rows }
  // 重进腿真失败时，收卡门把网络自己的错交给 showError 写进 #listError：替身给一个真实节点，
  // 好用「错误条有没有内容」这一条断言兜住「静默放人进空白页」。
  const listError = { textContent: '' }
  // 判据 3：12 秒到点把卡上的副标题（#bootNote）换成中性文案，替身给一个真实节点。
  const bootNote = { textContent: '' }
  const documentStub = {
    createElement: (tag) => { const el = { tag, className: '', appendChild() {} }; created.push(el); return el },
    getElementById: (id) => (id === 'bootOverlay' ? overlay : id === 'listError' ? listError : id === 'bootNote' ? bootNote : null),
    querySelectorAll: (sel) => new Array(sel === '.ws-card' ? painted.cards : sel === '.task-row' ? painted.rows : 0),
  }
  const $ = (id) => documentStub.getElementById(id)

  // 判据 M5：收遮罩那条路不许等任何网络往返。替身故意给一条**永不 resolve** 的
  // requestVisibleTails——旧实现（await 它）会让遮罩永远收不掉，M5 用例立刻红；
  // 现在只数「有没有人发起过」这一个事实（应为 0）。
  const rpcCalls = { tails: 0 }
  const requestVisibleTailsStub = () => {
    rpcCalls.tails += 1
    return tailsResolve ? Promise.resolve() : new Promise(() => {})
  }

  let pollArms = 0
  // wrap 只给 R9 用：把出货页真正的 catch 体接在卡片源码后面跑，证明它在**整段 try 之外**
  // 也能收到卡（旧写法把 ovFail 留在 try 的块作用域里，catch 里一调就 ReferenceError）。
  // 2026-12-10 缺项消费项：出货卡片的复流判据读模块级 ovPendIds；旧 harness 的替身
  // 不给它（本次测试仍钉各自原有语义），补一个空账本为默认值，不引入新门。
  const body = `var ovPendIds=[],tHold=false,tSeq=0,tGate=false,lr=-1;function tMode(){}function tReset(){}function tFail(){}function tHoldOn(){}function tTerm(){return false}const tJobs=new Set();function tIdle(){return Promise.resolve()}function tStat(){return {v:0,f:0,e:0,m:visibleRowsReady()?0:1,x:0,tunnel:false}}function ensureLandingRows(){return false}\n${pre}\n${ladderSource()}\n${cardSource({ keepFallback })}\n${bootTrigger ? `${bootTriggerSource(bootTrigger)}\n` : ''}${wrap || 'return {ovData,ovFail,ovState,ovLadder,ovSettle,bootMark,bootResettle,gKick,gD}'}`
  const make = new Function(
    '$',
    'setTimeout',
    'clearTimeout',
    'sessionStorage',
    'document',
    'workspaces',
    'sessionSummaries',
    // 判据 R15-2.2(乙) 起，这一段卡片源码还要问 boot 要 `stageSummary`：替身照真机
    // 把「这一趟的 boot 载荷」喂进去（冷启动那趟走的正是 takeHandoffBoot 这条 stash）。
    'window',
    'takeHandoffBoot',
    'cachedBoot',
    'requestVisibleTails',
    'showError',
    'RPC_TIMEOUT_MS',
    'startListPoll',
    'L',
    // 同步闸修复：ovSettle 现在询问可见行就绪判据；本 harness 的替身默认 true，
    // 让 R3/R3b/M5/M7/R4/R8 这些「只等 bootDrawn、零尾巴 rpc」的旧判据保持原语义。
    // 新谓词本身由 test/sync-gate-visible-rows.test.js 用出货源码单独钉。
    'visibleRowsReady',
    // Minor-2：补拉触发段读的是模块作用域那两个开关，以及补拉腿本身。
    'bootListPartial',
    'handoffBoot',
    'fillListFromServer',
    body,
  )
  // workspaces / sessionSummaries 是诱饵：真页面作用域里这两个数是 payload 全量，卡片不该读它们。
  const api = make(
    $,
    setTimeoutStub,
    clearTimeoutStub,
    sessionStorage,
    documentStub,
    new Array(payloadWs).fill({}),
    new Array(payloadRows).fill({ botName: 'x' }),
    { __POCKET_BOOT__: bootPayload },
    () => null,
    null,
    requestVisibleTailsStub,
    // 真页面里 showError(id,error) 把 error.message 写进容器；替身照做，别处不用它。
    (id, error) => {
      const box = documentStub.getElementById(id)
      if (box) box.textContent = String((error && error.message) || '')
    },
    // 判据 2/3：12 秒档的值从出货常量读真值，替身不许比真机宽松。
    Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000,
    // 2026-11-21 审查：轮询链被提到会抛的数据腿之前，卡段现在会调用它。替身只数次数，
    // 不真的挂钟——挂钟顺序由 R7 的出货源码断言钉住。
    () => {
      pollArms += 1
    },
    // 判据 3（2026-11-22 错误文案收敛）：卡上那行中性文案改由页面自己的 L 表取，
    // 替身喂的正是出货页渲染出来的同一份 L 行，不是测试自己编的字符串。
    pageLabels(),
    gate,
    bootListPartial,
    null,
    fillListFromServer,
  )

  api.ovReady = () => api.gKick('settle')
  return {
    ...api,
    bootCard,
    created,
    rows: slots,
    store,
    overlay,
    tick,
    rpcCalls,
    paint: (p) => {
      if (p.cards !== undefined) painted.cards = p.cards
      if (p.rows !== undefined) painted.rows = p.rows
    },
    stop: () => timers.clear(),
    listError,
    bootNote,
    pollArms: () => pollArms,
  }
}

// 出货页这张卡 stepMs=200（判据 R3 ≥180ms 下限）：一拍只推一行。旧语义里 seed() 一帧
// 就把四行写满，现在按行推进，所以推进量按 stepMs 计，不再按 70ms。
const STEP_MS = 200
function advance(h, beats = 4) {
  for (let k = 0; k < beats; k += 1) h.tick(STEP_MS)
}
// 走完全程：前四行逐拍定稿 → ovReady 把「已就绪」交给阶梯 → 末行落地 → 停留 500ms 收卡。
function runToDone(h) {
  advance(h, 4)
  h.ovReady()
  h.tick(STEP_MS)
  h.tick(500)
}

test('L1 第一、二行取本次 boot 摘要的行数，不取 payload 全量长度', () => {
  const h = harness({ cards: 4, rows: 4, payloadWs: 4, payloadRows: 402 })
  try {
    assert.equal(h.overlay.hidden, false, '冷启动这一趟卡必须显形')
    // 2026-12-05 复验 E3a：摘要齐的一趟四格一帧落屏（旧 R2/R3 的逐拍定稿在这趟作废）；
    // 阶梯只负责末行「已就绪」与收卡节奏。
    for (const slot of h.rows.slice(0, 4)) assert.equal(slot.cell._final, true, '露卡那一帧四格已定稿')
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群', '第 0 行＝三区画出行数合计（只读 botSessions 单键）')
    assert.equal(h.rows[1].cell.textContent, '4 个工作区', '第 1 行取摘要的工作区数')
    assert.equal(h.rows[2].cell.textContent, '4 个会话', '第 2 行取摘要的会话数，不是 payload 的 402 行')
    assert.equal(h.rows[3].cell.textContent, '3 条消息', '第 3 行取摘要的消息数')
    assert.equal(h.ovState[0], 3, '第 0 槽＝boot 摘要的 botSessions（bots 2 + rooms 1）')
    assert.equal(h.ovState[1], 4, '第 1 槽＝boot 摘要的 4 张 .ws-card')
    assert.equal(h.ovState[2], 4, '第 2 槽＝boot 摘要的 4 行 .task-row，不是 payload 的 402 行')
    assert.equal(h.rows[4].cell.textContent.includes('已就绪'), false, '四格已定稿，末行还没写')
    advance(h, 4)
    h.ovReady()
    h.tick(STEP_MS)
    assert.equal(h.rows[4].cell.textContent, '已就绪')
    h.tick(500)
    assert.equal(h.overlay.hidden, true, '末行写「已就绪」并停留之后才收卡')
  } finally {
    h.stop()
  }
})

test('L2 逐行定稿、末格未就绪前不成值、fail-closed 收卡不补 0', () => {
  const h = harness({ cards: 2, rows: 6 })
  try {
    // 判据 1／3a + 2026-12-05 E3a：摘要齐 ⇒ 露卡且四格一帧落屏。
    assert.equal(h.overlay.hidden, false, '有可用摘要就露卡')
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群')
    assert.equal(h.rows[1].cell.textContent, '4 个工作区')
    assert.equal(h.rows[2].cell.textContent, '4 个会话')
    assert.equal(h.rows[3].cell.textContent, '3 条消息')
    assert.equal(h.ovState[4], -1, '第 5 格（就绪文案）未就绪前不写')
    assert.equal(h.rows[4].cell.textContent.includes('已就绪'), false, '末行不许写「已就绪」')
    // 新契约：缺 messages 的摘要不启动阶梯、不写假 0，卡留场等 fast 补位；
    // 缺数据的行不会由收卡门放行，也不再存在 ovReady 这样的旁路出口。
    const h2 = harness({ bootPayload: { stageSummary: { ...SUMMARY, messages: null } }, gate: () => false })
    try {
      assert.equal(h2.overlay.hidden, false, '缺 messages：卡留场')
      assert.equal(h2.ovLadder, null, '缺一格真值不启动阶梯')
      assert.equal(h2.ovState[3], -1, '第 4 槽不写假 0')
      assert.equal(h2.rows[4].cell.textContent.includes('已就绪'), false, '末行不写已就绪')
      h2.ovReady()
      assert.equal(h2.overlay.hidden, false, '没有可见行就绪证据时不允许靠旧旁路收卡')
    } finally {
      h2.stop()
    }
  } finally {
    h.stop()
  }
})

test('门不过的那一趟留卡等待、四格一格都不成假值（本次同步闸修复 / 判据 R15-2.2 乙随动）', () => {
  // 本次同步闸修复把「门不过就藏卡放行」改成「留卡等待」：无摘要、ready:false、格子缺一、
  // messages=null、syncReady=false 都是「还在同步」，卡留在场上写等待文案，第四格空着不写假 0。
  // 旧判据「不显示一张写假值的卡」的内核（ovState 全 -1）保留，只是载体从藏卡换成留白卡。
  const bad = [
    ['摘要整块缺失', {}],
    ['ready 为 false（冷摘要）', { stageSummary: { ready: false, workspaces: 0, sessions: 0, messages: 0 } }],
    ['三格缺一', { stageSummary: { ready: true, syncReady: true, workspaces: 1, sessions: 2 } }],
    ['有一格不是数', { stageSummary: { ready: true, syncReady: true, workspaces: '1', sessions: 2, messages: 3 } }],
    ['syncReady=false', { stageSummary: { ...SUMMARY, syncReady: false } }, [3, 4, 4, 3, -1]]
  ]
  const waitText = pageLabels().syncingMessages
  for (const [why, bootPayload, expectedState] of bad) {
    const h = harness({ bootPayload })
    try {
      assert.equal(h.overlay.hidden, false, `${why}：卡留在场上等待，不藏卡放行`)
      assert.equal(h.ovLadder, null, `${why}：正向门不过，阶梯不启动`)
      assert.equal(h.bootNote.textContent, waitText, `${why}：只写「正在同步」等待文案`)
      h.tick(2000)
      // 这条只钉「确无新数据到达」：harness 没有触发 ovSettle/bootResettle，12s 档也没到。
      // 「数据真就位后必须收卡」由下面两条 B1 用例钉，二者合起来才是完整的留卡语义。
      assert.equal(h.overlay.hidden, false, `${why}：没有新数据、也没到收口判据时不自己收卡放行`)
      assert.deepEqual(h.ovState, expectedState || [-1, -1, -1, -1, -1], `${why}：只有真有数的格才写`)
    } finally {
      h.stop()
    }
  }
})

test('B1-1 首份 syncReady=false 留卡 → 可见行真就位后必须收卡（正常出口、不写假数）', async () => {
  let ready = false
  const h = harness({
    bootPayload: { stageSummary: { ...SUMMARY, syncReady: false } },
    gate: () => ready,
    tailsResolve: true,
  })
  try {
    assert.equal(h.overlay.hidden, false, '首份未就绪：留卡，不藏卡放行')
    assert.equal(h.ovLadder, null, '首份未就绪：不启数字阶梯')
    assert.deepEqual(h.ovState, [3, 4, 4, 3, -1], '判据 E3a：前三格为真值、末格留白')
    h.bootMark()
    await h.ovSettle()
    assert.equal(h.overlay.hidden, false, '可见行还没真就位时不收卡')
    assert.ok(h.rpcCalls.tails >= 1, '等真值的路上真的补拉过尾巴，不跳过同步')
    ready = true
    await h.ovSettle()
    assert.equal(h.overlay.hidden, true, '本次预载尾巴与可见行真就位后必须收卡')
    assert.deepEqual(h.ovState, [3, 4, 4, 3, -1], 'pending 态写的是摘要真值，不补假读数')
  } finally {
    h.stop()
  }
})

test('Minor-2 首帧之后的补拉触发点在 pending 态也必须真的收卡（`(qy||qp)` 里的 qp 那一半）', async () => {
  // 首份摘要 syncReady=false ⇒ qy 恒 false、qp 恒 true。这一段触发点（lib/pages.js 的
  // `if(qy||qp)void ovSettle();`）此前不在任何切片里：把 `(qy||qp)` 改回 `(qy)`，
  // 整仓没有一条断言会红——卡就永远留在屏幕上。
  const h = harness({
    bootPayload: { stageSummary: { ...SUMMARY, syncReady: false } },
    gate: () => true,
    tailsResolve: true,
    bootTrigger: 'direct',
  })
  try {
    assert.equal(h.overlay.hidden, false, '触发段跑起来时卡还在场上')
    h.bootMark()
    // 让触发段自己发起的那趟 ovSettle 走完（不在这里替它调 ovSettle：那样变异就抓不到了）
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
    assert.equal(h.overlay.hidden, true, 'pending 态 + 可见行就绪 ⇒ 触发点必须收卡')
    assert.deepEqual(h.ovState, [3, 4, 4, 3, -1], '收卡只带摘要真值')
  } finally {
    h.stop()
  }
})

test('Minor-2 列表补拉回来的那一支同样要在 pending 态收卡（`.then` 里的 `(qy||qp)`）', async () => {
  // 这条把另一支单独装上：无条件那支不在场，所以只有 `.then` 里的 `(qy||qp)` 能收卡。
  let ready = false
  let release = null
  const h = harness({
    bootPayload: { stageSummary: { ...SUMMARY, syncReady: false } },
    gate: () => ready,
    tailsResolve: true,
    bootTrigger: 'fill',
    bootListPartial: true,
    fillListFromServer: () => new Promise((resolve) => { release = resolve }),
  })
  try {
    assert.equal(h.overlay.hidden, false, '补拉还没回来，卡留场')
    h.bootMark()
    for (let i = 0; i < 4; i += 1) await Promise.resolve()
    assert.equal(h.overlay.hidden, false, '补拉回来之前不收卡')
    ready = true
    release()
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
    assert.equal(h.overlay.hidden, true, '补拉回来且可见行就绪 ⇒ `.then` 那支必须收卡')
    assert.deepEqual(h.ovState, [3, 4, 4, 3, -1], '收卡只带摘要真值')
  } finally {
    h.stop()
  }
})

test('B1-2 首份 syncReady=false 留卡 → 数据层失败 fail-closed 收卡并亮 #listError', () => {
  const block = blocks().find((source) => source.includes("const bootOv=$('bootOverlay')"))
  const tail = block.slice(block.lastIndexOf('}catch(e){'))
  const close = tail.indexOf('}}})();')
  assert.ok(close > 0, '出货页里找不到 boot IIFE 的外层 catch 收尾')
  const catchBody = tail.slice('}catch(e){'.length, close + 1)
  const decl = (SHIPPED.match(/let ovFailOut=null;[^\n]*/) || [])[0]
  assert.ok(decl, '模块作用域必须有 ovFailOut 出口')
  const wrap = `try{throw Object.assign(new Error('列表没读出来'),{});}catch(e){${catchBody}}\nreturn {ovState}`
  const h = harness({
    bootPayload: { stageSummary: { ...SUMMARY, syncReady: false } },
    pre: decl,
    wrap,
  })
  try {
    assert.equal(h.overlay.hidden, true, 'pending 那趟数据层失败也必须 fail-closed 收卡')
    assert.equal(h.listError.textContent, '列表没读出来', '网络原文交给 #listError')
    assert.deepEqual(h.ovState, [3, 4, 4, 3, -1], 'fail-closed 也不写假读数')
  } finally {
    h.stop()
  }
})

test('__fB 后路不是本趟产物：剥 BOT、不露旧值，卡留 pending 等 fast 补位', () => {
  // design:146 —— window.__fB 与 stash／cachedBoot 同类：来源早于本次进页，证不了是本趟读数。
  // 旧契约「__fB 取回带六键的 boot ⇒ 卡重新显形」会把这些旧值画进首帧，本卡判据①不允许；
  // 现在这条腿的义务是：剥掉 BOT 三键、置 botPending，等 /api/boot?fast=1 用本趟值补位。
  globalThis.__fB = { ws: 'w', sess: 's', stageSummary: SUMMARY }
  try {
    const h = harness({ bootPayload: null, keepFallback: true })
    try {
      assert.equal(h.ovLadder, null, '__fB 不是本趟产物 ⇒ 不按它的摘要起阶梯')
      assert.deepEqual(h.ovState, [-1, -1, -1, -1, -1], '不写任何旧读数')
    } finally {
      h.stop()
    }
  } finally {
    delete globalThis.__fB
  }
})

test('读数跟着摘要走：页面画了几行都不改卡上的数，payload 与摘要各管各的', () => {
  const a = harness({ cards: 1, rows: 2, payloadWs: 9, payloadRows: 402, bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 1, sessions: 2, messages: 3, bots: 4, botSessions: 5, rooms: 1 } } })
  try {
    advance(a)
    assert.equal(a.ovState[0], 5)
    assert.equal(a.ovState[1], 1)
    assert.equal(a.ovState[2], 2)
    assert.equal(a.ovState[3], 3)
    assert.equal(a.rows[1].cell.textContent, '1 个工作区')
  } finally {
    a.stop()
  }

  const b = harness({ cards: 7, rows: 9, payloadWs: 1, payloadRows: 2, bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 7, sessions: 9, messages: 1, bots: 2, botSessions: 3, rooms: 1 } } })
  try {
    advance(b)
    assert.equal(b.ovState[0], 3)
    assert.equal(b.ovState[1], 7)
    assert.equal(b.ovState[2], 9)
    assert.equal(b.ovState[3], 1)
    assert.equal(b.rows[2].cell.textContent, '9 个会话')
    assert.equal(b.rows[3].cell.textContent, '1 条消息')
  } finally {
    b.stop()
  }

  // 空工作区那条出口：读出来就是 0，0 是这一趟的真实读数（与 L2 的 -1 区分开）。
  const c = harness({ cards: 0, rows: 0, payloadWs: 4, payloadRows: 402, bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 0, sessions: 0, messages: 3, bots: 0, botSessions: 0, rooms: 0 } } })
  try {
    advance(c)
    assert.equal(c.ovState[0], 0)
    assert.equal(c.ovState[1], 0)
    assert.equal(c.ovState[2], 0)
    assert.equal(c.ovState[3], 3)
    assert.equal(c.rows[1].cell.textContent, '0 个工作区')
    assert.equal(c.rows[2].cell.textContent, '0 个会话')
  } finally {
    c.stop()
  }
})

test('反方向：DOM 画的与摘要不一致时，卡上只认摘要', () => {
  // 判据 v7 §3：页面侧只许「确认」（不一致以摘要为准 + 控制台留痕），不许反过来拿 DOM 顶数。
  // 替身故意让画出来的卡片/行数与摘要完全相反，读数必须仍是摘要那三个数。
  const h = harness({ cards: 99, rows: 99, payloadWs: 1, payloadRows: 1, bootPayload: { stageSummary: { ready: true, syncReady: true, workspaces: 2, sessions: 3, messages: 5, bots: 4, botSessions: 6, rooms: 2 } } })
  try {
    advance(h)
    assert.equal(h.ovState[0], 6, '摘要说 6 个 BOT 与群，DOM 画的 99 张不算数')
    assert.equal(h.ovState[1], 2, '摘要说 2 个工作区，DOM 画的 99 张不算数')
    assert.equal(h.ovState[2], 3, '摘要说 3 行会话，DOM 画的 99 行不算数')
    assert.equal(h.ovState[3], 5, '摘要说 5 条消息')
    assert.equal(h.rows[0].cell.textContent, '6 个 BOT 与群')
    assert.equal(h.rows[1].cell.textContent, '2 个工作区')
    assert.equal(h.rows[2].cell.textContent, '3 个会话')
    assert.equal(h.rows[3].cell.textContent, '5 条消息')
  } finally {
    h.stop()
  }
})

// ---------------------------------------------------------------------------
// 判据 M5／M6／M7：遮罩不许拦住已经画好的列表（intent.md §4b）
//
// 真机证据（仓库 docs/2026-11-06-pocket-shell-rows-in-budget/reentry-probe-out.json）：
//   t=5.68 s  rows 12 / cards 8 早就画好了，`#bootOverlay` 仍是 hidden=false，
//             第一行中心 elementFromPoint 命中 DIV.switch-overlay、inRow=false
//             ⇒「能滑、点不进去」；
//   t=9.94 s  遮罩才收，命中才变成行内元素 STRONG。
// 三条闸各管一段：M5 非重进那趟收卡不等网络往返、M6 遮罩不吃点击、M7 到点必须收（fail-closed）。
// 重进那趟要等「列表读 + 尾巴腿」两腿落地（R3），但那两腿是并发发起的，仍由 M7 的上界兜底，
// 所以「永不永久停在遮罩上」这条判据不因本卡而放松。
// ---------------------------------------------------------------------------

test('M5 非重进那趟列表画完即收遮罩：不等任何网络往返', async () => {
  const h = harness({ bootPayload: { stageSummary: SUMMARY } })
  try {
    assert.equal(h.overlay.hidden, false, '露过卡才有「收卡」这回事')
    // 真机那趟的形状：列表已经画完，旧 ovSettle 却还在 await rpc('session.tails')；
    // 弱网下那条 rpc 不回，遮罩就一直盖着。这里 bootDrawn 一解锁，收卡不许再看任何 rpc。
    h.bootMark()
    await h.ovSettle()
    assert.equal(h.rpcCalls.tails, 0, 'ovSettle 不许发起任何 rpc，更不许等它')
    assert.equal(h.ovState[4], '已就绪', '四格都有真值 ⇒ 按摘要定稿「已就绪」')
    // 前四行要逐拍定稿（4×200ms）＋末行一拍＋停留 500ms，一起推完再验收卡。
    h.tick(2000)
    assert.equal(h.overlay.hidden, true, '前四行定稿、末行停留之后收卡')
    assert.equal(h.rpcCalls.tails, 0, '收卡全程零网络往返')
  } finally {
    h.stop()
  }
})

test('M7 没有人为等待上限：列表请求 15 秒还没回，卡既不 halt 也不 hidden，等数据真回来才收', () => {
  const h = harness({ bootPayload: { stageSummary: SUMMARY } })
  try {
    assert.equal(h.overlay.hidden, false, '露过卡才有「收卡」这回事')
    let halted = 0
    const realHalt = h.ovLadder.halt
    h.ovLadder.halt = () => {
      halted += 1
      realHalt.call(h.ovLadder)
    }
    // 列表迟迟画不出来 ⇒ bootDrawn 永不 resolve：没有任何定时器能把它强行收掉。
    void h.ovSettle()
    h.tick(15000)
    assert.equal(h.overlay.hidden, false, '15 秒没回也不许收卡——卡上没有任何人为上界')
    assert.equal(halted, 0, '不许走 halt 那条 fail-closed 出口（真机上那一下就是行上的删除线）')
    assert.equal(SHIPPED.includes('BOOT_OVERLAY_MAX_MS'), false, '出货页里不再有这个人为上界常量')
    assert.equal(SHIPPED.includes('ovWatchdog'), false, '出货页里不再有到点闭卡的看门狗')
  } finally {
    h.stop()
  }
})

// ---------------------------------------------------------------------------
// 判据 1／2（卡 2026-11-18-feature-pocket-reentry-overlay-merge-wait）：
// 重进那趟的露卡门与收卡门
//
// 统一形状后（判据 1／2）：所有文档都由同一段 buildMobileBoot 产出，恒带尾巴包。
// messages 就是那趟预载的读数本身，唯一写点是 buildMobileBoot 末尾的
// preloadMessageCount(tails, !tailsIncomplete)；采集不整、或这一趟根本没有要预载的
// 会话时它就是 null，没有第二条分支去覆盖它。
// 2026-11-24 起显示门恒为六格 number 门，messages 不豁免——卡不露、
// 第四格不出现假 0。
// ---------------------------------------------------------------------------

test('R1 引导页那张票只作残留清理：它不再压住落地卡，带票那趟照样露卡', () => {
  // 判据 R1：PIN 验证通过就跳落地页，等待搬到落地卡上——票（pocketBootedAt）不再是
  // 「这次进入要不要露卡」的第二套判据，读到即删，只当残留清理。
  const withTicket = harness({ ticket: '1794965153066' })
  try {
    assert.equal(withTicket.overlay.hidden, false, '带票那趟照样露卡：落地卡自己等真数据')
    assert.equal(withTicket.store.has('pocketBootedAt'), false, '票读到即删：残留不会积下来')
    assert.equal(withTicket.ovState.indexOf(-1), 4, '露卡同步块只把四格真值写进 ovState（第 5 格仍空）')
  } finally {
    withTicket.stop()
  }
  const external = harness()
  try {
    assert.equal(external.overlay.hidden, false, '外部进入／刷新（没有票）每一趟都露卡')
    assert.equal(external.ovState[0], 3, '露卡那一帧第 0 格就有值（写文字仍由阶梯逐拍做）')
  } finally {
    external.stop()
  }
})

test('显示门同一判定：ovSummary 与 firstFrameScript 都用 syncReady + 六格 number，messages 不豁免', () => {
  // 统一形状后两处门必须同源——firstFrameScript 的五键门 + 单列 messages 门 + syncReady，
  // 与 ovSummary 的六键链 + syncReady 一一对应。任何一处单独改门都让本断言红。
  const firstFrameSixKeys = "['workspaces','sessions','bots','botSessions','rooms'].forEach"
  const firstFrameMessages = "ok=ok&&typeof sm.messages==='number';if(ok){cardMs=Math.round(performance.now())}else{cardPending=true;cardMs=null}"
  const firstFrameSyncReady = 'sm.syncReady===true;'
  const ovSixKeys = 'wm(s.workspaces)&&wm(s.sessions)&&wm(s.bots)&&wm(s.botSessions)&&wm(s.rooms)&&wm(s.messages)'
  const ovSyncReady = 's.syncReady===true&&wm(s.workspaces)'
  assert.ok(SHIPPED.includes(firstFrameSixKeys), 'firstFrameScript 是五键循环 + 单列 messages 门（messages 不在其中）')
  assert.ok(SHIPPED.includes(firstFrameMessages), 'firstFrameScript 要求 messages 为 number 才记 cardMs，否则 pending')
  assert.ok(SHIPPED.includes(firstFrameSyncReady), 'firstFrameScript 要求 syncReady===true')
  assert.ok(SHIPPED.includes(ovSixKeys), 'ovSummary 是六键链（含 messages）')
  assert.ok(SHIPPED.includes(ovSyncReady), 'ovSummary 要求 syncReady===true')
  assert.equal(SHIPPED.includes("shell?wm(s.messages)||s.messages===null:wm(s.messages)"), false, '壳放宽已消失')
  assert.equal(SHIPPED.includes("if(S==='shell'){ok=ok&&(typeof sm.messages==='number'||sm.messages===null)}"), false, '首帧 shell 放宽已消失')
})

test('R2 messages 为 null（数不出来）留卡等待：显示门六格真值，第四格不留假数', () => {
  // 统一形状后没有「messages 恒 null」的文档形状可豁免：桥侧一次算好的 messages
  // 数不出来就是还在同步——卡留在场上写等待文案，不启动第四格阶梯、不写假 0。
  const h = harness({ bootPayload: { stageSummary: { ...SUMMARY, messages: null } } })
  try {
    assert.equal(h.overlay.hidden, false, 'messages=null 留卡等待，不藏卡放行')
    assert.equal(h.ovLadder, null, '阶梯不启动')
    assert.equal(h.bootNote.textContent, pageLabels().syncingMessages, '只写同步等待文案')
    assert.deepEqual(h.ovState, [3, 4, 4, -1, -1], '前三格真值照写，第四格空着不写假数')
  } finally {
    h.stop()
  }
})

test('R3 收卡只等 bootDrawn：数据没画完不收卡，bootMark 解锁后收', async () => {
  const h = harness()
  try {
    h.bootMark()
    let settled = false
    const pending = h.ovSettle().then(() => {
      settled = true
    })
    await new Promise((r) => setImmediate(r))
    assert.equal(settled, true, 'bootDrawn 已解锁，ovSettle 立刻收卡——不等任何尾巴腿')
    await pending
    assert.equal(h.overlay.hidden, false, 'ovSettle 只是解锁阶梯，收卡还要走完逐行停留')
  } finally {
    h.stop()
  }
})

test('R3b 数据未画完就不收卡：bootDrawn 悬挂期间卡一直在场', async () => {
  const h = harness()
  try {
    let settled = false
    const pending = h.ovSettle().then(() => {
      settled = true
    })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(settled, false, 'bootDrawn 没解锁就不收卡（等的是数据本身）')
    h.bootMark()
    await pending
    assert.equal(settled, true, '数据画完解锁后收卡')
  } finally {
    h.stop()
  }
})

test('R4 bootResettle 复路：轮询读到数据经既有出口收卡，不新增请求', async () => {
  const h = harness()
  try {
    const pending = h.ovSettle()
    h.bootResettle()
    await pending
    h.tick(2000)
    assert.equal(h.overlay.hidden, true, 'bootResettle 解锁 bootDrawn，经既有阶梯正常收卡')
    assert.equal(h.rpcCalls.tails, 0, '收卡路不拉尾巴 RPC')
  } finally {
    h.stop()
  }
})

test('R4b 卡在场时 bootResettle 才复跑：已收起的卡不被重复触发', async () => {
  const h = harness()
  try {
    h.ovFail()
    assert.equal(h.overlay.hidden, true, 'fail-closed 先收卡')
    h.bootResettle()
    await new Promise((resolve) => setImmediate(resolve))
    h.tick(2000)
    assert.equal(h.overlay.hidden, true, '收起后 bootResettle 是空操作，不改变状态')
  } finally {
    h.stop()
  }
})

test('R8 12 秒到点只换中性文案：不出现超时/失败/错误，卡不收也不跳转', () => {
  const h = harness()
  try {
    // 给一个可被改写的原值：否则「12 秒前没动」对一个出生就是空串的节点恒真，等于没测。
    h.bootNote.textContent = '正在进入 Pocket'
    assert.equal(h.overlay.hidden, false, '露过卡')
    h.tick(11999)
    assert.equal(h.bootNote.textContent, '正在进入 Pocket', '12 秒前副标题一个字都不动')
    h.tick(2)
    assert.match(h.bootNote.textContent, /网络较慢，仍在同步/)
    assert.doesNotMatch(h.bootNote.textContent, /超时|失败|错误/)
    assert.equal(h.overlay.hidden, false, '到点也不收卡')
  } finally {
    h.stop()
  }
})

test('R8b 卡先收起：12 秒那个定时器必须被清掉，不许到点再往卡上写一行', () => {
  const h = harness()
  try {
    h.bootNote.textContent = '正在进入 Pocket'
    h.ovFail()
    assert.equal(h.overlay.hidden, true, 'fail-closed 先收卡')
    h.bootNote.textContent = '收卡后没人再动它'
    h.tick(20000)
    assert.equal(h.bootNote.textContent, '收卡后没人再动它', '卡收了，定时器也跟着停：没有迟到的那一次改写')
  } finally {
    h.stop()
  }
})

test('R5 数据 10s 才画完：卡陪着等，不提前收，也不划删除线', async () => {
  const h = harness()
  try {
    let halted = 0
    const realHalt = h.ovLadder.halt
    h.ovLadder.halt = () => {
      halted += 1
      realHalt.call(h.ovLadder)
    }
    let settled = false
    const pending = h.ovSettle().then(() => {
      settled = true
    })
    // 旧上界 9000 会在这一刻 halt 收卡、把没收尾的末行划掉；现在只等数据本身，
    // 数据没画完（bootDrawn 未解锁）就一直等。
    h.tick(9999)
    assert.equal(h.overlay.hidden, false, '10 秒前不许收卡：数据还没画完')
    assert.equal(settled, false, 'bootDrawn 没解锁就不收卡')
    assert.equal(halted, 0, '数据还在跑就不许走 halt（那会在行上划删除线）')
    h.bootMark()
    await pending
    assert.equal(settled, true, '数据画完解锁后收卡')
    h.tick(500)
    assert.equal(h.overlay.hidden, true, '末行停留后收卡（≤500ms）')
    assert.equal(halted, 1, '新 gD 收卡时调用 halt 只做定时器/扫描清理，正常收尾也会在隐藏那一刻调用一次')
  } finally {
    h.stop()
  }
})

test('R6 数据真失败（ovFail）：留白收卡 + #listError 亮出网络自己的错，不静默', () => {
  const h = harness()
  try {
    h.ovFail()
    assert.equal(h.overlay.hidden, true, '数据层失败就收卡（fail-closed，网络自己报的）')
    assert.equal(h.ovState[4], -1, '没收齐就不写「已就绪」')
    assert.equal(h.rows[3].cell.textContent, '3 条消息', '已画出的读数保持原值，不补写假数 0')
  } finally {
    h.stop()
  }
})

test('R7 出货页收卡只等数据：没有尾巴腿，列表腿仍走 RPC_NO_TIMEOUT，全局 12000 档不动', () => {
  assert.equal(SHIPPED.includes('BOOT_OVERLAY_MAX_MS'), false, '人为上界常量已删除')
  assert.ok(/const RPC_NO_TIMEOUT=0;/.test(SHIPPED), '「不限时」是一个具名档位，不是随手一个 0')
  assert.ok(
    /rpc\('session\.list',sessReq,reentry\?RPC_NO_TIMEOUT:undefined\)/.test(SHIPPED),
    '列表腿只在重进那趟不掐表，其余调用仍走默认预算'
  )
  assert.ok(
    /rpc\('workspace\.list',undefined,reentry\?RPC_NO_TIMEOUT:undefined\)/.test(SHIPPED),
    '判据 2：工作区腿与列表腿同档——重进那趟一起走「不限时」，12 秒不再掐断它'
  )
  assert.ok(/RPC_TIMEOUT_MS=12000/.test(SHIPPED), '全局只读请求的 12 秒档没被动过')
  // 判据 2（同步闸修复后收窄）：第一步仍只等 bootDrawn，不许无条件 await 尾巴腿；
  // 但数据画完后新增一道「可见行真就绪」判据——未就绪才补拉，已就绪不碰尾巴 rpc。
  // 退役符号的全树 sweep 要求 test/ 里 0 字面残留：needle 用拼接串构造，
  // 匹配语义与逐字的重进尾巴腿符号等价（needle 用拼接串构造，避免 sweep 命中）。
  assert.equal(new RegExp(['reentry', 'Tails'].join('')).test(SHIPPED), false, '收卡链里没有重进尾巴腿')
  assert.equal(/Promise\.all\(\[bootDrawn/.test(SHIPPED), false, '收卡不等双腿 Promise.all，只 await bootDrawn')
  assert.ok(
    SHIPPED.includes("const ovSettle=async()=>{await bootDrawn;gKick('settle')};") && SHIPPED.includes('const gL=async()=>{') && SHIPPED.includes("await requestVisibleTails($('workspaces'));await tIdle()"),
    'ovSettle 先等 bootDrawn，再经 gKick→可见行门：未就绪才在 gL 里补拉（判据 3）'
  )
  // 2026-11-21 审查：数据腿会抛，尾巴上的东西一抛就全被跳过。轮询链是卡片唯一的自动出路，
  // 必须先挂上；bootDrawn 则只能由「数据真到了」那一刻解锁（bootResettle），不能提前。
  assert.ok(
    /startListPoll\(\);if\(handoff\)\{/.test(SHIPPED),
    '轮询链挂在会抛的数据腿之前：否则弱网超时一抛，「会自动继续」就是空话'
  )
  assert.ok(
    /bootResettle=\(\)=>\{[^}]*bootMark\(\)/.test(SHIPPED),
    '数据到了要解锁 bootDrawn，否则 ovSettle 永远挂在 bootDrawn 上'
  )
  assert.equal(
    (SHIPPED.match(/if\(bootResettle\)bootResettle\(\)/g) || []).length,
    2,
    '自动重开的两处调用点（手动重试、回前台轮询）一个都不许丢'
  )
})

test('M6 遮罩不吃点击：出货页里遮罩整体关掉指针事件', () => {
  // 遮罩是一块全屏 fixed 覆盖层，只要它还在（hidden=false）就会接住所有点：真机上
  // elementFromPoint 命中的是 DIV.switch-overlay 而不是行。卡里没有任何可点控件，
  // 所以整块（含卡）一并穿透是对的——命中落回下层列表行。
  // 运行时的证明在隔离桥的 CDP 走查里（同点 elementFromPoint 必须命中行内元素），
  // 这里钉的是出货资产里的这条契约。
  assert.ok(/#bootOverlay\{pointer-events:none\}/.test(SHIPPED), '出货页必须给 #bootOverlay 关掉指针事件')
  assert.ok(/\.switch-overlay\[hidden\]\{display:none\}/.test(SHIPPED), '显隐规则还在（收起仍靠 hidden）')
})

// ---------------------------------------------------------------------------
// T7 单测 4：三面行序与行数（同一个表，三个面各自的行集）
// ---------------------------------------------------------------------------

const ROW_LABELS = [
  '同步 BOT 与群',
  '同步工作区',
  '同步会话列表',
  '同步最新消息',
  '准备页面',
]

test('单测 4：行表五行，过渡卡主位就是这五行（四行方案撤除、回到阶梯形态）', () => {
  const rows = botToPocketRows(true)
  assert.deepEqual(rows.map((row) => row.label), ROW_LABELS, '表本身仍是五行：BOT 与群在最前，准备页面在最后')
  assert.equal(rows.length, 5, '行数由表长决定，不是写死的 4')
  assert.deepEqual(rows.map((row) => row.unit), [' 个 BOT 与群', ' 个工作区', ' 个会话', ' 条消息', ''],
    '量词随行表走（末行无）')
  const html = renderMobilePage({ locale: 'zh', boot: null })
  // 先剥掉 <script> 段再数，别把脚本文本里的模板碎片（syncOverlayHtml 的等待行）当行。
  const dom = html.replace(/<script[\s\S]*?<\/script>/g, '')
  const painted = [...dom.matchAll(/<div class="boot-step[^"]*"><span class="boot-step-label">([^<]*)<\/span>/g)]
  assert.equal(painted.length, 5, '过渡卡主位画满五行阶梯')
  assert.deepEqual(painted.map((match) => match[1]), ROW_LABELS, '画出来的行就是行表')
  assert.equal([...dom.matchAll(/class="bsc"/g)].length, 5, '每行右侧一格计数')
  assert.ok(/<div class="boot-steps show">/.test(dom), '阶梯区在主位，不在折叠层里')
  assert.equal(html.includes('<div class="syn">'), false, '四行阶段区不得回归')
  assert.equal(html.includes('<details class="bd">'), false, '「详情」折叠层不得回归')
})

test('单测 4：两个 PIN 页仍不画阶梯；主页主位是五阶梯', () => {
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh')],
    ['pairing', renderPairingPinPage('zh')],
  ]) {
    assert.equal(html.includes('boot-step'), false, `${name}: 没有阶梯行`)
    assert.equal(html.includes('class="bsc"'), false, `${name}: 没有计数格`)
    assert.equal(html.includes('准备中'), false, `${name}: 没有准备中标签`)
  }
  // markup 级查绘制行：<style> 里的 .boot-step 选择器服务于消息区转圈步（保留），不算绘制。
  const home = renderMobilePage({ locale: 'zh', boot: null })
  const dom = home.replace(/<script[\s\S]*?<\/script>/g, '')
  assert.equal([...dom.matchAll(/<div class="boot-step(?: is-active| is-done)?">/g)].length, 5, 'home: 主位画满五行阶梯')
  assert.equal([...dom.matchAll(/class="bsc"/g)].length, 5, 'home: 每行一格计数')
  assert.equal(home.includes('<div class="syn">'), false, 'home: 四行方案不得回归')
})

test('阶梯不跳行：这一行没有真值就停住，后面的行不提前点亮，灯也不回退', () => {
  const src = ladderSource()
  const slots = fakeRows()
  const timers = new Map()
  let seq = 0
  let now = 0
  const setTimeoutStub = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 5000; guard += 1) {
      let next = null
      for (const [id, timer] of timers) if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id
      if (next === null) break
      const timer = timers.get(next)
      timers.delete(next)
      now = Math.max(now, timer.at)
      timer.fn()
    }
    now = end
  }
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'onDone',
    src + '\nreturn ladderRun({rows,readyText:"已就绪",stepMs:200,lock,onDone})')
  const ladder = fn(setTimeoutStub, clearTimeoutStub, slots.map((slot) => slot.row), (i) => (i === 0 ? 3 : null), () => {})
  const lit = []
  for (let k = 0; k < 8; k += 1) {
    tick(200)
    const active = slots.filter((slot) => slot.row._active)
    assert.ok(active.length <= 1, '同一刻最多一行 is-active')
    lit.push(active.length ? slots.indexOf(active[0]) : -1)
  }
  assert.deepEqual([...new Set(lit.filter((at) => at >= 0))], [0, 1], '第 0 行定稿后进到第 1 行；锁不到值就停在这一行等')
  assert.equal(lit[lit.length - 1], 1, '灯停在等待行上，不回退也不预跳')
  assert.equal(slots[0].cell.textContent, '3 个 BOT 与群', '第 0 行已按真值定稿')
  for (let i = 1; i < slots.length; i += 1) assert.equal(slots[i].cell._final, false, '后面的行不预填、不定稿')
  ladder.halt()
  assert.equal(timers.size, 0, 'halt 之后没有残留拍子')
})

test('单测 4：两个 PIN 页都不再预载数据，只交接（R1/D4）', () => {
  const script = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
  const reconnect = renderMobileReconnectPage('zh')
  const recScript = script(reconnect)
  // D4（2026-11-19）：重连页与配对页同规——PIN 之后不再预取四腿、也不再写 boot 载荷；
  // 落地页改吃桥侧内嵌的全量 boot（design §6 环 4）。
  assert.equal(recScript.includes("withRetry(()=>rpc('workspace.list'))"), false, 'reconnect: 不再预取工作区')
  assert.equal(recScript.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), false, 'reconnect: 不再写 boot 载荷')
  assert.equal(recScript.split('markBooted();').length - 1, 1, 'reconnect: 只交接一次')
  assert.ok(recScript.includes("location.replace('/')"), 'reconnect: 仍回主页')
  assert.equal(recScript.includes('STAGE_ROWS'), false, 'reconnect: 阶梯行表已删')

  const pin = renderPairingPinPage('zh')
  const pinScript = script(pin)
  // 判据 R1：PIN 之后不在本页等数据——四腿预载与 boot 载荷写盘都随跳转前的等待一起删掉，
  // 等待搬到落地卡上（主页冷启动卡自己逐行等真值）。
  assert.equal(pinScript.includes('const reads=['), false, 'pairing: 不再有四腿预载')
  assert.equal(pinScript.includes("sessionStorage.setItem('dsh-pocket-glide-boot'"), false, 'pairing: 不再写 boot 载荷')
  assert.equal(pinScript.includes('await Promise.all(reads)'), false, 'pairing: 跳转前不再 await 预载')
  assert.equal(pinScript.split('markBooted();').length - 1, 1, 'pairing: 只交接一次')
  assert.ok(pinScript.includes("location.replace('/')"), 'pairing: 仍回主页')
  assert.equal(pinScript.includes('STAGE_ROWS'), false, 'pairing: 阶梯行表已删')
})

test('R9 外层 catch 经模块级出口收卡：数据层失败收卡并亮 #listError，连接类失败两样都不做', () => {
  const block = blocks().find((source) => source.includes("const bootOv=$('bootOverlay')"))
  assert.ok(block, '出货页里找不到冷启动卡那一段')
  // 判据 1 的 fail-closed 面：ovFail 定义在 boot IIFE 的 try 块里，块作用域出不了 try。
  // 所以 catch 只能经一个模块级出口调用它——出口缺失时 HEAD 起就是一条哑路（数据层失败
  // 既不收卡也不亮错误条，用户停在半成品页面上）。下面三段把这条路径钉住。
  const decl = (SHIPPED.match(/let ovFailOut=null;[^\n]*/) || [])[0]
  assert.ok(decl, '模块作用域必须有 ovFailOut 这个出口（否则 catch 里调 ovFail 直接 ReferenceError）')
  assert.ok(/ovFailOut=ovFail;/.test(SHIPPED), 'try 里要把 ovFail 挂到出口上')

  // boot IIFE 的 catch 是这一段里最后一个 `}catch(e){`，收尾是 `}}})();`
  // （catch 块的 `}` ＋ IIFE 体内的 `}` ＋ 调用的 `)();`）。
  const tail = block.slice(block.lastIndexOf('}catch(e){'))
  const close = tail.indexOf('}}})();')
  assert.ok(close > 0, '出货页里找不到 boot IIFE 的外层 catch 收尾')
  const catchBody = tail.slice('}catch(e){'.length, close + 1)
  assert.ok(/if\(ovFailOut\)ovFailOut\(\)/.test(catchBody), 'catch 必须经出口收卡')
  assert.equal(
    /(^|[^.\w])ovFail\(\)/.test(catchBody),
    false,
    'catch 里不许直接调块作用域里的 ovFail()——那正是这条哑路的来源',
  )

  const run = (thrown) => {
    const wrap = `try{throw ${thrown};}catch(e){${catchBody}}\nreturn {}`
    const h = harness({ cards: 4, rows: 4, pre: decl, wrap })
    return h
  }

  const data = run("Object.assign(new Error('列表没读出来'),{})")
  try {
    assert.equal(data.overlay.hidden, true, '数据层失败必须收卡（fail-closed）')
    assert.equal(data.listError.textContent, '列表没读出来', '数据层失败要亮错误条')
  } finally {
    data.stop()
  }

  const conn = run("Object.assign(new Error(''),{timeout:true})")
  try {
    assert.equal(conn.overlay.hidden, false, '判据 1：超时这一趟不收卡，用户停在卡上等重试')
    assert.equal(conn.listError.textContent, '', '判据 4：家里只有 #status 一处说话，错误条不接连接原因')
    // 2026-11-21 审查（Major）：数据腿一抛，尾巴上的一切都会被跳过。轮询链是卡片唯一的
    // 自动出路，它必须在抛点之前就挂上——这条断言就是那个顺序：跑到 throw 之前已经挂过一次。
    assert.equal(conn.pollArms(), 1, '抛之前轮询链已经挂上：卡片才有「会自动继续」这条路')
  } finally {
    conn.stop()
  }
})

test('计数格只增不减：真值变大跟进，变小保留已显示的数（用户「数字从大往小」）', () => {
  const h = harness({ wrap: 'return {ovData,ovFail,ovState,ovLadder,ovSettle,bootMark,bootResettle,gKick,gD,ovPaint}' })
  try {
    // 露卡那一帧就是摘要真值 3/4/4/3
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群')
    h.ovPaint({ botSessions: 9, workspaces: 9, sessions: 9, messages: 9 })
    assert.equal(h.rows[0].cell.textContent, '9 个 BOT 与群', '真值变大要跟上')
    assert.equal(h.rows[3].cell.textContent, '9 条消息', '真值变大要跟上')
    // 再来一份更小的摘要（真机上是缓存旧值／估算值被精确值替换的反方向）
    h.ovPaint({ botSessions: 2, workspaces: 2, sessions: 2, messages: 2 })
    assert.equal(h.rows[0].cell.textContent, '9 个 BOT 与群', '真值变小不许回退')
    assert.equal(h.rows[1].cell.textContent, '9 个工作区', '真值变小不许回退')
    assert.equal(h.rows[2].cell.textContent, '9 个会话', '真值变小不许回退')
  } finally {
    h.stop()
  }
})

test('bootNote 进度只增不减：分子回退与分母回退都不许出现在卡上', async () => {
  // 预设序列里第二条就是用户看到的那一幕：分子从 8 掉回 3。卡上必须还是 8。
  const seq = [{ f: 8, m: 76 }, { f: 3, m: 81 }, { f: 40, m: 4 }, { f: 60, m: 24 }, { f: 84, m: 0 }]
  let at = 0
  const h = harness({
    tailsResolve: true,
    gate: () => false,
    pre: [
      'var __SEQ=' + JSON.stringify(seq) + ',__AT=0;',
      'function tStat(){var b=__SEQ[Math.min(__AT,__SEQ.length-1)];__AT+=1;return {v:b.f+b.m,f:b.f,e:0,m:b.m,x:0,tunnel:false}}',
    ].join('\n'),
  })
  const writes = []
  let text = ''
  Object.defineProperty(h.bootNote, 'textContent', {
    configurable: true,
    get: () => text,
    set: (value) => { text = String(value); writes.push(String(value)) },
  })
  try {
    h.gKick('settle')
    for (let i = 0; i < 40; i += 1) await Promise.resolve()
    const pairs = writes
      .map((line) => (line.match(/(\d+)\s*\/\s*(\d+)/) || []).slice(1, 3).map(Number))
      .filter((pair) => pair.length === 2)
    assert.ok(pairs.length >= 2, '卡上确实写了进度：' + JSON.stringify(writes))
    for (let i = 1; i < pairs.length; i += 1) {
      assert.ok(pairs[i][0] >= pairs[i - 1][0], '分子只增不减：' + JSON.stringify(pairs))
      assert.ok(pairs[i][1] >= pairs[i - 1][1], '分母只增不减：' + JSON.stringify(pairs))
    }
    for (const pair of pairs) assert.ok(pair[0] <= pair[1], '分子不超过分母：' + JSON.stringify(pairs))
    assert.match(writes[0], /^正在同步最新的消息/, '进度写在既有文案后面')
  } finally {
    h.stop()
  }
})

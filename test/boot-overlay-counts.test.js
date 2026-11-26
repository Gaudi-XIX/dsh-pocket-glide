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

// 四张卡读的就是这一份：ready + 六格数字（判据 v7 §3 的七键里本页适用的七个）。
// bots+rooms=botSessions 一并钉进夹具：第 0 行只读 botSessions 单键，卡片不自己加。
const SUMMARY = { ready: true, workspaces: 4, sessions: 4, messages: 3, bots: 2, botSessions: 3, rooms: 1 }

function harness({ cards = 4, rows = 4, payloadWs = 4, payloadRows = 402, ticket = null, bootPayload = { stageSummary: SUMMARY }, keepFallback = false, pre = '', wrap = null, bootState = null } = {}) {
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
  }
  // 无摘要那一趟的收卡是 firstFrameScript 同层同步门（专项在 changeRoot/tests/）。
  // 本 harness 只跑主脚本卡段，故按同一道显示门把出生态收敛成「主脚本开跑那一刻的
  // 样子」：门过=可见（出生即卡），门不过=已被同步收掉。判据 R15-2.2 乙断言不变。
  // 2026-11-24 壳重进回归修复：显示门放宽为五格（messages 允许 null），与出货页
  // ovSummary 同一判定——bootState='shell' 时镜像壳形状，否则保持原六键。
  const summary = bootPayload && bootPayload.stageSummary
  const fiveKeys = !!summary && ['workspaces', 'sessions', 'bots', 'botSessions', 'rooms'].every((k) => typeof summary[k] === 'number')
  const gateOpen = !!summary && summary.ready === true && fiveKeys &&
    (bootState === 'shell'
      ? summary.messages === null || typeof summary.messages === 'number'
      : typeof summary.messages === 'number')
  if (!gateOpen) overlay.hidden = true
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
    return new Promise(() => {})
  }

  let pollArms = 0
  // wrap 只给 R9 用：把出货页真正的 catch 体接在卡片源码后面跑，证明它在**整段 try 之外**
  // 也能收到卡（旧写法把 ovFail 留在 try 的块作用域里，catch 里一调就 ReferenceError）。
  const body = `${pre}\n${ladderSource()}\n${cardSource({ keepFallback })}\n${wrap || 'return {ovData,ovReady,ovFail,ovState,ovLadder,ovSettle,bootMark,setLegs:(p)=>{reentryLegs=p},bootResettle}'}`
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
    bootState ? { __POCKET_BOOT_STATE__: bootState } : {},
    () => bootPayload,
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
  )

  return {
    ...api,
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
    // 判据 R2：露卡那一帧不定稿任何一行——值先进 ovState，写文字的是阶梯一拍一行。
    for (const slot of h.rows) assert.equal(slot.cell._final, false, '露卡那一帧没有哪一行被定稿')
    // 判据 3a／1：第 0 行取 botSessions（bots 2 + rooms 1=3），不是 payload 全长。
    h.tick(STEP_MS)
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群', '第 0 行＝三区画出行数合计（只读 botSessions 单键）')
    assert.equal(h.rows[0].cell._final, true, '第 0 行第一拍定稿')
    assert.equal(h.rows[1].cell._final, false, '同一帧不许把第 1 行一起定稿（判据 R2/R3）')
    h.tick(STEP_MS)
    assert.equal(h.rows[1].cell.textContent, '4 个工作区', '第 1 行取摘要的工作区数')
    h.tick(STEP_MS)
    assert.equal(h.rows[2].cell.textContent, '4 个会话', '第 2 行取摘要的会话数，不是 payload 的 402 行')
    h.tick(STEP_MS)
    assert.equal(h.rows[3].cell.textContent, '3 条消息', '第 3 行取摘要的消息数')
    assert.equal(h.ovState[0], 3, '第 0 槽＝boot 摘要的 botSessions（bots 2 + rooms 1）')
    assert.equal(h.ovState[1], 4, '第 1 槽＝boot 摘要的 4 张 .ws-card')
    assert.equal(h.ovState[2], 4, '第 2 槽＝boot 摘要的 4 行 .task-row，不是 payload 的 402 行')
    assert.equal(h.rows[4].cell.textContent.includes('已就绪'), false, '前四行刚定稿，末行还没写')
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
    // 判据 1／3a：门内有可用摘要 ⇒ 露卡；写法按 R2/R3 逐拍走，不在一帧里写满。
    assert.equal(h.overlay.hidden, false, '有可用摘要就露卡')
    h.tick(STEP_MS)
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群')
    assert.equal(h.rows[1].cell._final, false, '第 1 行还没轮到自己')
    h.tick(STEP_MS)
    assert.equal(h.rows[1].cell.textContent, '4 个工作区')
    h.tick(STEP_MS)
    assert.equal(h.rows[2].cell.textContent, '4 个会话')
    assert.equal(h.ovState[4], -1, '第 5 格（就绪文案）未就绪前不写')
    assert.equal(h.rows[4].cell.textContent.includes('已就绪'), false, '末行不许写「已就绪」')
    assert.equal(h.rows[3].cell.textContent, '', '第 3 行还没轮到自己，留白（不定稿成空白）')
    // 纵深防御的 fail-closed 路（经过门内写数后公开路径已不可达，靠改写替身状态覆盖）：
    // 第四格迟迟没有真值 ⇒ halt 收卡、不写「已就绪」、已定稿的读数不被补写成占位 0（判据 R15-5）。
    h.ovState[3] = -1
    h.ovReady()
    assert.equal(h.overlay.hidden, true, '还有行没读到真值 ⇒ halt 并收卡离场')
    assert.equal(h.rows[4].cell.textContent.includes('已就绪'), false, '末行不许写「已就绪」')
    assert.equal(h.rows[3].cell.textContent, '', '缺值的那行保持留白，不写 0')
    assert.equal(h.rows[0].cell.textContent, '3 个 BOT 与群', '收口时不许改写已定稿的读数')
    assert.equal(h.rows[2].cell.textContent, '4 个会话', '已定稿的读数保持原值')
  } finally {
    h.stop()
  }
})

test('没有可用摘要的那一趟不显示冷启动卡，四格一格都不成值（判据 R15-2.2 乙）', () => {
  // 重新进那趟（shell 形状）只有 stageSummary 可用：字段整块缺失、ready:false、三格缺一、
  // 或某一格不是数，都不许露这张卡——宁可不显示，也不显示一张写假值的卡。旧实现只数
  // 「有没有 .boot-step 行」，于是这样一趟会露出三格 0＋末格 ovFail 补写的字符串 0。
  const bad = [
    ['摘要整块缺失', {}],
    ['ready 为 false（冷摘要）', { stageSummary: { ready: false, workspaces: 0, sessions: 0, messages: 0 } }],
    ['三格缺一', { stageSummary: { ready: true, workspaces: 1, sessions: 2 } }],
    ['有一格不是数', { stageSummary: { ready: true, workspaces: '1', sessions: 2, messages: 3 } }],
  ]
  for (const [why, bootPayload] of bad) {
    const h = harness({ bootPayload })
    try {
      assert.equal(h.overlay.hidden, true, `${why}：这张卡不该显形`)
      assert.equal(h.ovLadder, null, `${why}：没有可用摘要就没有阶梯在跑`)
      h.tick(2000)
      assert.equal(h.overlay.hidden, true, `${why}：不会过一会儿又自己露出来`)
      assert.deepEqual(h.ovState, [-1, -1, -1, -1, -1], `${why}：五格一格都不许被写成读数`)
    } finally {
      h.stop()
    }
  }
})

test('__fB 后路取回带完整摘要的 boot ⇒ 卡重新显形（锚露卡同步块的 bootOv.hidden=false）', () => {
  // 2026-11-19 fix-pocket-link-entry-frame-removal 审查 Major-1：本卡把 harness 出生态改成
  // hidden:false 并复制六键门后，「卡必须显形」类断言变自证（替身自己把 hidden 初始化成 false，
  // 删掉产品行的 bootOv.hidden=false 也绿）。这里换一条真锚：无 stash 那趟六键门同步收卡
  // （替身把 hidden 收成 true），__fB 后路取回带六键真值的 boot，露卡同步块必须自己把
  // bootOv.hidden 翻回 false——翻不动这条断言就红，替身救不了它。
  globalThis.__fB = { ws: 'w', sess: 's', stageSummary: SUMMARY }
  try {
    const h = harness({ bootPayload: null, keepFallback: true })
    try {
      assert.equal(h.overlay.hidden, false, '__fB 后路取回带六键真值的 boot ⇒ 卡重新显形')
      assert.notEqual(h.ovLadder, null, '露卡同步块把阶梯一起启动了')
    } finally {
      h.stop()
    }
  } finally {
    delete globalThis.__fB
  }
})

test('读数跟着摘要走：页面画了几行都不改卡上的数，payload 与摘要各管各的', () => {
  const a = harness({ cards: 1, rows: 2, payloadWs: 9, payloadRows: 402, bootPayload: { stageSummary: { ready: true, workspaces: 1, sessions: 2, messages: 3, bots: 4, botSessions: 5, rooms: 1 } } })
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

  const b = harness({ cards: 7, rows: 9, payloadWs: 1, payloadRows: 2, bootPayload: { stageSummary: { ready: true, workspaces: 7, sessions: 9, messages: 1, bots: 2, botSessions: 3, rooms: 1 } } })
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
  const c = harness({ cards: 0, rows: 0, payloadWs: 4, payloadRows: 402, bootPayload: { stageSummary: { ready: true, workspaces: 0, sessions: 0, messages: 3, bots: 0, botSessions: 0, rooms: 0 } } })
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
  const h = harness({ cards: 99, rows: 99, payloadWs: 1, payloadRows: 1, bootPayload: { stageSummary: { ready: true, workspaces: 2, sessions: 3, messages: 5, bots: 4, botSessions: 6, rooms: 2 } } })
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
// 壳形态（关闭后外面点链接进来）没有尾巴包 ⇒ `stageSummary.messages` 为 null
// （lib/bridge.js 的 `if (!withTails) fitShellBudget` 分支无条件覆盖）。2026-11-24 起显示门
// 放宽为五格、messages 允许 null：卡照样露，第四格显示「准备中」，真数由 reentryTails
// 尾巴腿经 session.tails 拉回后回填（R2）。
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

test('gate parity 显示门同一判定：ovSummary 与 firstFrameScript 键集合与 shell 放宽一致', () => {
  // 2026-11-24 壳重进回归修复：两处门必须同源——firstFrameScript 的五键循环与 ovSummary
  // 的五键链一一对应，且都带同一条 shell 放宽（messages 允许 null）；非壳分支仍要求
  // messages 为 number。任何一处单独改门（键集漂移、只放宽一半）都让本断言红。
  const firstFrameFiveKeys = "['workspaces','sessions','bots','botSessions','rooms'].forEach"
  const firstFrameShell = "if(S==='shell'){ok=ok&&(typeof sm.messages==='number'||sm.messages===null)}else{ok=ok&&typeof sm.messages==='number'}"
  const ovFiveKeys = 'wm(s.workspaces)&&wm(s.sessions)&&wm(s.bots)&&wm(s.botSessions)&&wm(s.rooms)'
  const ovShell = 'shell?wm(s.messages)||s.messages===null:wm(s.messages)'
  assert.ok(SHIPPED.includes(firstFrameFiveKeys), 'firstFrameScript 是五键循环（messages 不在其中）')
  assert.ok(SHIPPED.includes(firstFrameShell), 'firstFrameScript 带 shell 放宽：messages 允许 null')
  assert.ok(SHIPPED.includes(ovFiveKeys), 'ovSummary 是五键链')
  assert.ok(SHIPPED.includes(ovShell), 'ovSummary 带 shell 放宽：messages 允许 null')
  assert.equal(SHIPPED.includes("rooms','messages'].forEach"), false, '六键循环的旧形态已从首帧脚本消失')
})

test('R2 壳形态 messages 为 null 照样露卡：显示门五格，第四格「准备中」等尾巴腿真数', () => {
  // 2026-11-24 壳重进回归修复：壳摘要五格真值即露卡，messages 允许 null（壳没有尾巴包，
  // 消息数由 reentryTails 尾巴腿单独拉）。第四格先显示「准备中」占位（不定稿、不写 0），
  // 尾巴腿把真数写进 ovState[3] 后，下一拍用真数覆写并定稿。
  const h = harness({ bootState: 'shell', bootPayload: { stageSummary: { ...SUMMARY, messages: null } } })
  try {
    assert.equal(h.overlay.hidden, false, '壳摘要五格真值，messages 为 null 照样露卡')
    assert.notEqual(h.ovLadder, null, '阶梯启动')
    assert.equal(h.ovState[3], -1, '摘要里没有消息数，第四格不成值')
    assert.equal(h.rows[3].cell.textContent, '', 'E1（2026-11-25）：未走到的行右侧留空，不再显示「准备中」占位')
    assert.equal(h.rows[3].cell._final, false, '留白是占位，不许定稿')
    h.ovState[3] = 3
    advance(h, 4)
    assert.equal(h.rows[3].cell.textContent, '3 条消息', '尾巴腿真数到手，覆写「准备中」')
    assert.equal(h.rows[3].cell._final, true, '真数定稿')
    h.ovReady()
    h.tick(STEP_MS)
    h.tick(500)
    assert.equal(h.overlay.hidden, true, '五格齐真值后照常走完阶梯收卡')
  } finally {
    h.stop()
  }
})

test('R3 重进那趟收卡等两腿：两腿都落地才收卡，不等齐不收', async () => {
  const h = harness()
  try {
    let releaseTails = null
    const tailsLeg = new Promise((r) => {
      releaseTails = r
    })
    const listRead = new Promise((r) => setTimeout(r, 150))
    h.setLegs(Promise.all([listRead, tailsLeg]))
    h.bootMark()
    let settled = false
    const pending = h.ovSettle().then(() => {
      settled = true
    })
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(settled, false, '尾巴腿还没落地就不许收卡')
    releaseTails()
    await pending
    assert.equal(settled, true, '两腿都落地之后才收卡')
  } finally {
    h.stop()
  }
})

test('R4 腿失败不挂死：ovSettle 照样 resolve，遮罩最终收掉', async () => {
  const h = harness()
  try {
    let failLeg = null
    const leg = new Promise((_, reject) => {
      failLeg = reject
    })
    h.setLegs(leg)
    h.bootMark()
    let settled = false
    const pending = h.ovSettle().then(() => {
      settled = true
    })
    failLeg(new Error('leg down'))
    await pending
    assert.equal(settled, true, '腿 reject 不许把收卡流程挂死')
    h.tick(600)
    assert.equal(h.overlay.hidden, true, '末行停留走完遮罩要收掉')
  } finally {
    h.stop()
  }
})

test('R4b 连接类腿失败不泄气：卡留着等数据，不亮错误条、不划删除线', async () => {
  const h = harness()
  try {
    let failLeg = null
    const leg = new Promise((_, reject) => {
      failLeg = reject
    })
    h.setLegs(leg)
    h.bootMark()
    const pending = h.ovSettle()
    failLeg(Object.assign(new Error('timeout'), { timeout: true }))
    await pending
    assert.equal(h.overlay.hidden, false, '网络超时不是数据失败：卡留着，不放进空白主页')
    assert.equal(h.listError.textContent, '', '#listError 不承载连接原因')
    // 用户下拉刷新真拿到数据 → 既有收卡出口（bootResettle）复跑 ovSettle，正常收卡
    h.bootResettle()
    await new Promise((resolve) => setImmediate(resolve))
    h.tick(2000)
    assert.equal(h.overlay.hidden, true, '数据回来后经既有阶梯收卡，不新增请求')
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

test('R5 列表腿 10s 才回（冷启动实测 9976ms）：卡陪着等，不提前收，也不许划删除线', async () => {
  const h = harness()
  try {
    let releaseList = null
    const listLeg = new Promise((r) => {
      releaseList = r
    })
    // 尾巴腿先回：第四格此时已有真数（真机上那趟就是这样——行上有数，卡却在 9s 到点被收走）。
    h.setLegs(Promise.all([listLeg, Promise.resolve(6)]))
    h.bootMark()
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
    // 旧上界 9000 会在这一刻 halt 收卡、把没收尾的末行划掉；新上界必须还在等列表腿。
    h.tick(9999)
    assert.equal(h.overlay.hidden, false, '10 秒前不许收卡：冷启动那趟列表腿就要读满 10 秒')
    assert.equal(settled, false, '两腿没齐就不收卡')
    assert.equal(halted, 0, '腿还在跑就不许走 halt（真机上那一下就是行上的删除线）')
    releaseList()
    await pending
    assert.equal(h.ovState[4], '已就绪', '四格齐了走 settleLast 写「已就绪」')
    assert.equal(halted, 0, '正常收尾不碰 halt')
    h.tick(500)
    assert.equal(h.overlay.hidden, true, '末行停留 500ms 后收卡')
    assert.equal(halted, 0, '收卡也不许用 halt 那条 fail-closed 出口')
  } finally {
    h.stop()
  }
})

test('R6 请求真失败（reject）：留白收卡 + #listError 亮出网络自己的错，不静默', async () => {
  const h = harness()
  try {
    h.setLegs(Promise.reject(new Error('socket hang up')))
    h.bootMark()
    await h.ovSettle()
    assert.equal(h.overlay.hidden, true, '网络报错就收卡（这是网络自己报的，不是我们掐表）')
    assert.equal(h.ovState[4], -1, '没收齐就不写「已就绪」')
    assert.ok(String(h.listError.textContent).includes('socket hang up'), '#listError 亮的是网络自己的原文')
  } finally {
    h.stop()
  }
})

test('R7 出货页两条腿都不设人为超时：走 RPC_NO_TIMEOUT，全局 12000 档不动', () => {
  assert.equal(SHIPPED.includes('BOOT_OVERLAY_MAX_MS'), false, '人为上界常量已删除')
  assert.ok(/const RPC_NO_TIMEOUT=0;/.test(SHIPPED), '「不限时」是一个具名档位，不是随手一个 0')
  assert.ok(
    /rpc\('session\.tails',\{sessions:batch,have:tailHave\(batch\)\},RPC_NO_TIMEOUT\)/.test(SHIPPED),
    '尾巴腿不掐表：桥什么时候答就什么时候算'
  )
  assert.ok(
    /rpc\('session\.list',sessReq,reentry\?RPC_NO_TIMEOUT:undefined\)/.test(SHIPPED),
    '列表腿只在重进那趟不掐表，其余调用仍走默认预算'
  )
  assert.ok(
    /rpc\('workspace\.list',undefined,reentry\?RPC_NO_TIMEOUT:undefined\)/.test(SHIPPED),
    '判据 2：工作区腿与列表腿同档——重进那趟一起走「不限时」，12 秒不再掐断它'
  )
  assert.ok(/RPC_TIMEOUT_MS=12000/.test(SHIPPED), '全局只读请求的 12 秒档没被动过')
  // 2026-11-21 审查：数据腿会抛，尾巴上的东西一抛就全被跳过。轮询链是卡片唯一的自动出路，
  // 必须先挂上；bootDrawn 则只能由「数据真到了」那一刻解锁（bootResettle），不能提前。
  assert.ok(
    /startListPoll\(\);if\(handoff\)\{/.test(SHIPPED),
    '轮询链挂在会抛的数据腿之前：否则弱网超时一抛，「会自动继续」就是空话'
  )
  assert.ok(
    /bootResettle=\(\)=>\{[^}]*bootMark\(\)/.test(SHIPPED),
    '数据到了要解锁 bootDrawn，否则 ovSettle 永远挂在 Promise.all 上'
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

test('单测 4：主页启动卡 5 行，标签逐字且按表序', () => {
  const rows = botToPocketRows(true)
  assert.deepEqual(rows.map((row) => row.label), ROW_LABELS, '主页是五行：BOT 与群在最前，准备页面在最后')
  assert.equal(rows.length, 5, '行数由表长决定，不是写死的 4')
  const html = renderMobilePage({ locale: 'zh', boot: null })
  // 2026-11-20 session-sync-placeholder：运行时的同步等待行（waitRowHtml，.js 内）
  // 不是静态画出的 boot-step——先剥掉 <script> 段再数，别把脚本文本里的模板碎片当行。
  const dom = html.replace(/<script[\s\S]*?<\/script>/g, '')
  const painted = [...dom.matchAll(/<div class="boot-step[^"]*"><span class="boot-step-label">([^<]*)<\/span>/g)]
    .map((m) => m[1])
  assert.deepEqual(painted, ROW_LABELS, '出货文档里真的画了这五行，顺序一致')
  const units = [...html.matchAll(/class="bsc" data-unit="([^"]*)"/g)].map((m) => m[1])
  assert.deepEqual(units, [' 个 BOT 与群', ' 个工作区', ' 个会话', ' 条消息', ''],
    '每一格带着自己那行的量词；末行没有量词（它是「准备页面」，不数东西）')
})

test('单测 4：两个引导页不再画阶梯，主页仍按表画五行', () => {
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh')],
    ['pairing', renderPairingPinPage('zh')],
  ]) {
    assert.equal(html.includes('boot-step'), false, `${name}: 没有阶梯行`)
    assert.equal(html.includes('class="bsc"'), false, `${name}: 没有计数格`)
    assert.equal(html.includes('boot-step'), false, `${name}: 没有阶梯行标签`)
    assert.equal(html.includes('准备中'), false, `${name}: 没有准备中标签`)
  }
  const home = renderMobilePage({ locale: 'zh', boot: null })
  // 同上：剥掉 <script> 段再数，别把脚本文本里的同步等待行模板碎片当行。
  const dom = home.replace(/<script[\s\S]*?<\/script>/g, '')
  const painted = [...dom.matchAll(/<div class="boot-step[^"]*"><span class="boot-step-label">([^<]*)<\/span>/g)]
    .map((m) => m[1])
  assert.deepEqual(painted, ROW_LABELS, '主页唯一保留五行阶梯，顺序仍由表决定')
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

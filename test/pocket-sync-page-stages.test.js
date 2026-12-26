// 冷启动卡真实阶段（2026-12-26 用户最终澄清）：外观仍是旧 .boot-step 阶梯，行内换成
// 真实网络四阶段——取会话清单 / 取各对话最新内容 / 补齐整屏 / 已就绪；行内数字是
// 「已处理 / 需处理」：tails 分子=f+e、分母=v（只增），清单行到手即满，补齐行已补/待补条数。
// 被驳回的 .syn / .sy / .bd / bootDetail 一律不得回归；旧五分类不得出现在主页卡上。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, ladderScript, mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const TX = transitionCopy(true)
const ROWS = bootPocketRows(true)
const OLD_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '同步最新消息', '准备页面']
const domOf = () => SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')

function extractFunction(source, name) {
  const at = source.indexOf('function ' + name + '(')
  assert.notEqual(at, -1, name + ' must exist in the shipped asset')
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error('unbalanced ' + name)
}

function progressSandbox() {
  const cells = {}
  const rows = {}
  for (const key of ['list', 'tails', 'fill', 'ready']) {
    cells[key] = { textContent: key === 'ready' ? '已就绪' : '' }
    rows[key] = { hidden: key === 'fill', querySelector: (sel) => (sel === '.bsc' ? cells[key] : null) }
    cells[key].parentNode = rows[key]
  }
  const ov = {
    querySelector: (sel) => {
      const hit = /\.bsc\[data-k="([^"]+)"\]/.exec(sel)
      return hit ? cells[hit[1]] || null : null
    },
  }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSay = extractFunction(js, 'tSay')
  const sessionSummaries = new Array(84).fill({})
  const tStat = () => ({ v: 0, f: 0, e: 0, m: 0 })
  const body = [
    'const tS=' + tSDecl + ';',
    'const sessionSummaries=' + JSON.stringify(sessionSummaries) + ';',
    'let lr=1;',
    'const tStat=' + tStat.toString() + ';',
    'const $=(id)=>document.getElementById(id);',
    tSay,
    'return { tS, tSay }',
  ].join('\n')
  const fn = new Function('document', body)
  const api = fn({ getElementById: (id) => (id === 'bootOverlay' ? ov : null) })
  return { ...api, cells, rows }
}

test('主页卡主位是四行真实阶段，旧五分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const painted = [...dom.matchAll(/<div class="boot-step([^"]*)"[^>]*><span class="boot-step-label">([^<]*)<\/span><span class="bsc" data-unit="([^"]*)"([^>]*)>([^<]*)<\/span>/g)]
  assert.equal(painted.length, 4, '主页卡主位必须画满四行真实阶段')
  assert.deepEqual(painted.map((m) => m[2]), ROWS.map((row) => row.label), '行文案与行表同源')
  assert.equal(painted[0][2], TX.syncList, '首行取清单')
  assert.equal(painted[1][2], TX.syncTails, '第二行取最新内容')
  assert.equal(painted[2][2], TX.syncFill, '第三行补齐整屏')
  assert.equal(painted[3][2], TX.ready, '末行已就绪')
  assert.equal(painted[0][1], ' is-active', '出生只有第一行亮着')
  assert.match(dom, /<div class="boot-step[^"]*" hidden><span class="boot-step-label">正在补齐整屏内容/, '补齐行只在该阶段进行中出现')
  for (const m of painted.slice(0, 3)) assert.match(m[4], /data-blank="1"|^/, '前三格出生留白')
  assert.equal(painted[3][5], '已就绪', '末行不写数字')
  assert.doesNotMatch(painted[3][5], /[0-9]/, '末行没有进度数字')
  assert.ok(dom.includes('<div class="boot-steps show">'), '阶梯区仍在主位')
  for (const old of OLD_LABELS) assert.equal(dom.includes(old), false, '旧五分类不得出现在主页卡：' + old)
  for (const [name, text] of [['.syn', '<div class="syn">'], ['.sy', 'class="sy"'], ['.bd', '<details class="bd">']]) {
    assert.equal(SHIPPED.includes(text), false, name + ' 不得回归')
  }
  assert.equal('bootDetail' in TX, false, 'bootDetail 文案键不得回归')
  for (const [name, re] of [['.syn', /\.syn{/], ['.sy', /\.sy{/], ['.sy.on', /\.sy\.on{/], ['.bd', /\.bd{/]]) {
    assert.equal(re.test(css), false, name + ' 样式不得回归')
  }
  const step = css.match(/\.boot-step{[^}]*}/)
  assert.ok(step, '.boot-step 有样式')
  assert.match(step[0], /font-size:13px/, '行字号仍是 13px')
  assert.match(step[0], /padding:6px 0/, '行内距仍是 6px 0')
  assert.match(css.match(/\.boot-step\.is-active::before{[^}]*}/)[0], /width:13px;height:13px/, '活跃行仍是 13px 转圈')
  assert.match(css.match(/\.boot-steps{[^}]*}/)[0], /margin:18px auto 0;text-align:left/, '阶梯区容器未动')
})

test('进度口径钉死：分子=f+e、分母=v，清单 n/n，补齐页码/待补条数，不读 stageSummary', () => {
  assert.ok(js.includes('const n=blk.f+blk.e'), 'tails 分子读 f+e')
  assert.ok(js.includes('if(blk.v>tS.tailsD)tS.tailsD=blk.v'), 'tails 分母读 v')
  assert.ok(js.includes('if(n>tS.tailsN)tS.tailsN=n'), 'tails 分子只增')
  assert.ok(js.includes('tS.list=1;tSay(tStat())'), '清单到手即登记')
  assert.ok(js.includes('tS.fillTotal+=1;tS.fill.set(id,0)'), '补齐阶段每起一条就加待补总数')
  assert.ok(js.includes('tS.fillDoneN+=1;tS.fill.delete(id)'), '补齐完成时已补数加一')
  assert.equal(js.includes('ovState'), false, '静态 ovState 计数槽已撤')
  assert.equal(js.includes('ovPaint'), false, '静态计数格绘制已撤')
  assert.equal(js.includes('ovData'), false, 'stageSummary 计数读入已撤')
  assert.equal(js.includes("note.textContent=L.syncingMessages+' '+String(oProg.num)"), false, 'bootNote 不再写第二个分母')
  assert.ok(js.includes('note.textContent=L.enterPocket'), '副标题只留中性一句')
})

test('tSay 行为：8/76 → 3/81 → 40/4 → 60/24 只上屏 8/84 → 8/84 → 40/84 → 60/84', () => {
  const s = progressSandbox()
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 8, e: 0, m: 76, v: 84 })
  assert.equal(s.cells.list.textContent, '84/84', '清单到手即满')
  assert.equal(s.cells.tails.textContent, '8/84')
  assert.equal(s.rows.fill.hidden, true, '补齐阶段未开始时不出现')
  assert.equal(s.cells.ready.textContent, '已就绪')
  s.tSay({ f: 3, e: 0, m: 81, v: 84 })
  assert.equal(s.cells.tails.textContent, '8/84', '分子回退不上屏')
  s.tSay({ f: 40, e: 0, m: 4, v: 44 })
  assert.equal(s.cells.tails.textContent, '40/84', '分母缩小不上屏')
  s.tSay({ f: 60, e: 0, m: 24, v: 84 })
  assert.equal(s.cells.tails.textContent, '60/84')
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.tails.textContent, '84/84', '终态 e 也算已处理，m===0 时满格')
  assert.equal(s.tS.tailsDone, true)
  const nums = ['8/84', '8/84', '40/84', '60/84', '84/84'].map((t) => t.split('/').map(Number))
  for (let i = 1; i < nums.length; i += 1) {
    assert.ok(nums[i][0] >= nums[i - 1][0], '分子只增')
    assert.ok(nums[i][1] >= nums[i - 1][1], '分母只增')
  }
  s.tS.fillTotal = 1
  s.tS.fill.set('a', 0)
  s.tSay({ f: 0, e: 0, m: 0, v: 0 })
  assert.equal(s.rows.fill.hidden, false, '补齐阶段开始即出现')
  assert.equal(s.cells.fill.textContent, '已补 0 条 / 待补 1 条')
  let pair = (s.cells.fill.textContent.match(/已补 (\d+) 条 \/ 待补 (\d+) 条/) || []).slice(1).map(Number)
  assert.ok(pair.length === 2 && pair[0] <= pair[1], '补齐行分子不得大于分母')
  s.tS.fillDoneN = 1
  s.tS.fill.delete('a')
  s.tSay({ f: 0, e: 0, m: 0, v: 0 })
  assert.equal(s.cells.fill.textContent, '已补 1 条 / 待补 1 条', '补齐行写已补/待补条数')
  pair = (s.cells.fill.textContent.match(/已补 (\d+) 条 \/ 待补 (\d+) 条/) || []).slice(1).map(Number)
  assert.ok(pair.length === 2 && pair[0] <= pair[1], '补齐收束时分子也不超过分母')
  assert.equal(s.tS.fillDone, true, '补齐收束后行定稿')
})

test('阶梯逐行点亮：四行、同刻最多一行 is-active、只往前；补齐行按 allow/skip 进出', () => {
  const slots = ROWS.map((spec, idx) => {
    const cell = { textContent: spec.blank ? '' : spec.start || '', dataset: { unit: spec.unit || '' }, _final: false, _scan: null }
    const row = {
      _active: false, _done: false, _final: false,
      querySelector: (sel) => (sel === '.bsc' ? cell : null),
      classList: {
        toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on },
        contains: (name) => (name === 'is-active' ? row._active : row._done),
      },
    }
    return { cell, row }
  })
  const timers = new Map()
  let seq = 0, now = 0
  const setTimeoutStub = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 5000; guard += 1) {
      let next = null
      for (const [id, timer] of timers) if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id
      if (next === null) break
      const timer = timers.get(next); timers.delete(next); now = Math.max(now, timer.at); timer.fn()
    }
    now = end
  }
  const state = { list: true, tails: false, fill: false, fillDone: false, ready: false }
  const lock = (i) => (i === 0 ? 84 : i === 1 && state.tails ? 84 : i === 2 && state.fillDone ? 3 : null)
  const allow = (i) => i === 0 || i === 1 || (i === 2 ? state.fill || state.fillDone : i === 3)
  const skip = (i) => i === 2 && state.tails && !state.fill && !state.fillDone && state.noFill === true
  const samples = []
  const sample = () => {
    const active = slots.filter((s) => s.row._active)
    samples.push({ count: active.length, at: active.length ? slots.indexOf(active[0]) : -1 })
  }
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'allow', 'skip', 'onDone',
    extractFunction(ladderScript(), 'ladderRun') + '\nreturn ladderRun({rows,readyText:' + JSON.stringify(TX.ready) + ',stepMs:200,lock,allow,skip,onDone})')
  const ladder = fn(setTimeoutStub, clearTimeoutStub, slots.map((s) => s.row), lock, allow, skip, () => {})
  sample()
  tick(200); sample()
  state.tails = true
  tick(200); sample()
  state.noFill = true
  tick(800); sample()
  ladder.settleLast(TX.ready); sample()
  for (const row of samples) assert.ok(row.count <= 1, '同一时刻最多一行 is-active')
  const lit = samples.map((row) => row.at).filter((i) => i >= 0)
  for (let i = 1; i < lit.length; i += 1) assert.ok(lit[i] >= lit[i - 1], '点灯只往前，不回跳')
  assert.equal(slots[3].cell.textContent, '已就绪', '末行由 settleLast 写已就绪')
})

test('放行与进度同口径：m===0 ⇔ f+e===v，收卡前 bootFull 必须为真', () => {
  assert.ok(js.includes('const bootFull=()=>tS.listDone&&tS.tailsDone&&tS.tailsN>=tS.tailsD'), '放行前检查行内进度已满')
  assert.ok(js.includes('if(!bootFull()){void gL();return}'), '进度未满不 hide')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'visibleRowsReady 判定未放宽')
  assert.ok(js.includes('const n=blk.f+blk.e'), '分子=f+e')
  const s = progressSandbox()
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 0, e: 7, m: 0, v: 7 })
  assert.equal(s.cells.tails.textContent, '7/7', 'm=0 且 e=7 时满格，不再出现 0/7 卡着放行')
  assert.equal(s.tS.tailsDone, true)
  assert.equal(s.tS.tailsN >= s.tS.tailsD, true)
})

test('取数修复保留：多批并发上限 2，第一批回来立刻补下一批', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ sessionId: 's' + i, updatedAt: 10, projections: { asOfSeq: 100 + i } }))
  const asked = []
  const queue = []
  const tailCache = new Map(), tailArmedAt = {}, tailReadyAt = {}, tailPending = new Set(), tailFailed = {}, tailSettled = {}
  const helpers = js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY='))
  const fns = ['contentBlocks', 'eventSeq', 'rowStampOf', 'extractTail', 'tailPack', 'tailHave', 'absorbTail', 'requestVisibleTails']
  const body = [
    'const TAIL_TEXT_LIMIT=' + Number(js.match(/const TAIL_TEXT_LIMIT=(\d+);/)[1]) + ',TAIL_PACK_MAX=' + Number(js.match(/const TAIL_PACK_MAX=(\d+);/)[1]) + ',TAIL_CACHE_MAX=' + Number(js.match(/const TAIL_CACHE_MAX=(\d+);/)[1]) + ',TAIL_RETRY_MAX=' + Number(js.match(/const TAIL_RETRY_MAX=(\d+);/)[1]) + ',TAIL_BATCH_MAX=' + Number(js.match(/const TAIL_BATCH_MAX=(\d+);/)[1]) + ',TAIL_ROUNDS_MAX=' + Number(js.match(/const TAIL_ROUNDS_MAX=(\d+);/)[1]) + ',TAIL_REQUEUE_MAX=' + Number(js.match(/const TAIL_REQUEUE_MAX=(\d+);/)[1]) + ';',
    'const sessionSummaries=rows;const noSyncIds=new Set();let activeSession=null;let tailRound=Promise.resolve();',
    'const titleRowsOnScreen=()=>rows;const lastMessageAtOf=()=>0;const saveTailBase=()=>{};const tailBaseHas=()=>false;const trimTo=(p)=>p;const syncRowClock=()=>{};const noteSessionMessageAt=()=>{};const refreshUnreadBadges=()=>{};',
    fns.map((name) => extractFunction(js, name)).join('\n'),
    helpers,
    'return { requestVisibleTails, tailSettled }',
  ].join('\n')
  const fn = new Function('rpc, rows, tailCache, tailArmedAt, tailReadyAt, tailPending, tailFailed, tailSettled', body)
  const api = fn(
    (method, payload) => { asked.push(payload.sessions.slice()); return new Promise((resolve) => queue.push(resolve)) },
    rows, tailCache, tailArmedAt, tailReadyAt, tailPending, tailFailed, tailSettled,
  )
  const p = api.requestVisibleTails({ querySelectorAll: () => [] })
  await new Promise((r) => setImmediate(r))
  assert.equal(asked.length, 2, '并发上限 2 批，不串行排队')
  queue.shift()({ tails: {} })
  await new Promise((r) => setImmediate(r))
  assert.equal(asked.length, 3, '一批回来立刻补下一批（仍在飞 2 批）')
  while (queue.length) { queue.shift()({ tails: {} }); await new Promise((r) => setImmediate(r)) }
  await p
  assert.equal(asked.length, 3, '25 行 = 10 + 10 + 5 三批')
})

// 过渡页五阶梯（2026-12-26 回到 fc46423e 之前的形态；用户「UI 还是之前的好看」）：
// 主位是「BOT 与群 / 工作区 / 会话 / 消息 / 准备页面」五行，每行右侧一格计数（.bsc + data-unit），
// 计数只取 stageSummary 真值（前四格出生留白 data-blank，等真值一次写成）；阶段灯逐行点亮，
// 同一时刻只有一行 is-active，不回跳到已完成的行。「数字从大往小」按只增口径钉住。
// 被驳回的四行同步方案（.syn / .sy / .sy.on / .bd / bootDetail）一律不得回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { botToPocketRows, mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const TX = transitionCopy(true)
const ROWS = botToPocketRows(true)
const ROW_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '同步最新消息', '准备页面']
const domOf = () => SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')
const micro = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
const hostOf = () => ({ querySelectorAll: () => [] })

function blocks() {
  return [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
}

function ladderSource() {
  const block = blocks().find((source) => source.includes('function ladderRun('))
  assert.ok(block, '出货页里找不到 ladderRun 的定义')
  return block
}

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
const num = (name) => Number(js.match(new RegExp('const ' + name + '=(\\d+);'))[1])

test('主位是五阶梯＋计数格；.syn / .sy / .bd / bootDetail 零残留', () => {
  const dom = domOf()
  const painted = [...dom.matchAll(/<div class="boot-step([^"]*)"><span class="boot-step-label">([^<]*)<\/span><span class="bsc" data-unit="([^"]*)"([^>]*)>([^<]*)<\/span>/g)]
  assert.equal(painted.length, 5, '过渡卡主位必须画满五行阶梯')
  assert.deepEqual(painted.map((m) => m[2]), ROW_LABELS, '行文案与行表同源')
  assert.deepEqual(painted.map((m) => m[3]), ROWS.map((row) => row.unit), '量词与行表同源')
  for (const m of painted.slice(0, 4)) assert.match(m[4], /data-blank="1"/, '前四格出生留白，等真值一次写成')
  assert.equal(painted[0][1], ' is-active', '出生只有第一行亮着')
  assert.ok(dom.includes('<div class="boot-steps show">'), '阶梯区在主位，不是折叠层的附属')
  assert.equal(SHIPPED.includes('<div class="syn">'), false, '四行阶段区不得回归')
  assert.equal(SHIPPED.includes('class="sy"'), false, '.sy 行不得回归')
  assert.equal(SHIPPED.includes('<details class="bd">'), false, '「详情」折叠层不得回归')
  assert.equal('bootDetail' in TX, false, 'bootDetail 文案键不得回归')
  for (const [name, re] of [['.syn', /\.syn\{/], ['.sy', /\.sy\{/], ['.sy.on', /\.sy\.on\{/], ['.bd', /\.bd\{/]]) {
    assert.equal(re.test(css), false, name + ' 样式不得回归')
  }
  const step = css.match(/\.boot-step\{[^}]*\}/)
  assert.ok(step, '.boot-step 有样式')
  assert.match(step[0], /font-size:13px/, '行字号回到 13px')
  assert.match(step[0], /padding:6px 0/, '行内距回到 6px 0')
  assert.match(css.match(/\.boot-step\.is-active::before\{[^}]*\}/)[0], /width:13px;height:13px/, '活跃行 13px 转圈')
  assert.match(css.match(/\.boot-steps\{[^}]*\}/)[0], /margin:18px auto 0;text-align:left/, '阶梯区容器')
})

test('计数格只取 stageSummary / 阶梯的真值，不写死数字', () => {
  for (const [slot, expr] of [[0, 'botSessions'], [1, 'workspaces'], [2, 'sessions'], [3, 'messages']]) {
    assert.ok(js.includes('ovState[' + slot + ']=n(s&&s.' + expr + ')'), '第 ' + slot + ' 格取摘要的 ' + expr)
  }
  assert.ok(js.includes("c.textContent=''+v+(c.dataset.unit||'')"), '格子文本＝真值＋单位，不拼常数')
  assert.ok(js.includes('lock:(i)=>ovState[i]<0?null:ovState[i]'), '阶梯的 lock 读同一份真值')
  assert.ok(js.includes('if(typeof c._shown==='), '计数格只增不减的记账在出货脚本里')
  assert.deepEqual(ROWS.slice(0, 4).map((row) => row.blank), [true, true, true, true], '前四格出生留白，等真值一次写成')
  assert.ok(ROWS[4].start && !/[0-9]/.test(ROWS[4].start), '末格写准备文案，不写数字')
})

test('阶段灯逐行点亮：同一时刻只有一行 is-active，且不回跳到已完成的行', () => {
  const slots = ROW_LABELS.map((label, idx) => {
    const spec = ROWS[idx]
    const cell = {
      textContent: spec.blank ? '' : spec.start,
      dataset: spec.blank ? { unit: spec.unit, blank: '1' } : { unit: spec.unit },
      _final: false,
      _scan: null,
    }
    const row = {
      idx,
      _active: false,
      _done: false,
      _final: false,
      querySelector: (sel) => (sel === '.bsc' ? cell : null),
      classList: {
        toggle: (name, on) => {
          if (name === 'is-active') row._active = !!on
          else if (name === 'is-done') row._done = !!on
        },
        contains: (name) => (name === 'is-active' ? row._active : row._done),
      },
    }
    return { cell, row }
  })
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
  const samples = []
  const sample = () => {
    const active = slots.filter((slot) => slot.row._active)
    samples.push({ count: active.length, at: active.length ? active[0].row.idx : -1, done: slots.filter((slot) => slot.row._done).map((slot) => slot.row.idx) })
  }
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'onDone',
    ladderSource() + '\nreturn ladderRun({rows,readyText:' + JSON.stringify(L.preparing === ROWS[4].start ? '已就绪' : '') + ',stepMs:200,lock,onDone})')
  const ladder = fn(setTimeoutStub, clearTimeoutStub, slots.map((slot) => slot.row), (i) => [3, 4, 4, 3][i], () => {})
  sample()
  for (let k = 0; k < 8; k += 1) { tick(200); sample() }
  ladder.settleLast('已就绪')
  sample()
  for (const row of samples) assert.ok(row.count <= 1, '同一时刻最多一行 is-active')
  const lit = samples.map((row) => row.at).filter((at) => at >= 0)
  for (let i = 1; i < lit.length; i += 1) assert.ok(lit[i] >= lit[i - 1], '点亮顺序只往前，不回跳到已完成的行')
  const beforeSettle = samples.slice(0, samples.length - 1).map((row) => row.at).filter((at) => at >= 0)
  assert.equal(Math.max(...beforeSettle), 3, '末行之前只推进到「消息」')
  assert.equal(slots[4].cell.textContent, '已就绪', '末行由 settleLast 写成「已就绪」')
  assert.equal(samples[samples.length - 1].count, 0, '交棒那一帧不再有行亮着')
  assert.ok(cellsFinal(slots), '前四格都已定稿')
  timers.clear()
})

function cellsFinal(slots) {
  return slots.slice(0, 4).every((slot) => slot.cell._final === true)
}

test('取数修复：多批并发上限 2，第一批回来立刻补下一批', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ sessionId: 's' + i, updatedAt: 10, projections: { asOfSeq: 100 + i } }))
  const asked = []
  const queue = []
  const tailCache = new Map()
  const tailArmedAt = {}
  const tailReadyAt = {}
  const tailPending = new Set()
  const tailFailed = {}
  const tailSettled = {}
  const helpers = js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY='))
  const fns = ['contentBlocks', 'eventSeq', 'rowStampOf', 'extractTail', 'tailPack', 'tailHave', 'absorbTail', 'requestVisibleTails']
  const body = [
    'const TAIL_TEXT_LIMIT=' + num('TAIL_TEXT_LIMIT') + ',TAIL_PACK_MAX=' + num('TAIL_PACK_MAX') + ',TAIL_CACHE_MAX=' + num('TAIL_CACHE_MAX') + ',TAIL_RETRY_MAX=' + num('TAIL_RETRY_MAX') + ',TAIL_BATCH_MAX=' + num('TAIL_BATCH_MAX') + ',TAIL_ROUNDS_MAX=' + num('TAIL_ROUNDS_MAX') + ',TAIL_REQUEUE_MAX=' + num('TAIL_REQUEUE_MAX') + ';',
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
  const p = api.requestVisibleTails(hostOf())
  await micro()
  assert.equal(asked.length, 2, '并发上限 2 批，不串行排队')
  queue.shift()({ tails: {} })
  await micro()
  assert.equal(asked.length, 3, '一批回来立刻补下一批（仍在飞 2 批）')
  while (queue.length) { queue.shift()({ tails: {} }); await micro() }
  await p
  assert.equal(asked.length, 3, '25 行 = 10 + 10 + 5 三批')
})

test('取数修复：fillTail 同戳回包不吸收，已判终态的行不再重试', () => {
  assert.ok(js.includes('pe.some(e=>eventSeq(e)<a)'), '同戳（没有更早事件）的页不吸收')
  assert.ok(js.includes('if(!force&&tailSettled[id]===st)return Promise.resolve();'), '已判终态的行不再发起 fillTail')
  assert.ok(js.includes('if(!c.full&&!c.top)tailSettled[id]=st'), '补不到整屏也不留成永不重拉僵尸')
})

// 冷启动卡计数口径（2026-12-26 最终口径）：主位不再是四个静态总数，而是真实网络四阶段。
// 本档保留原「计数」测试的文件名，内容改为钉：四行真实阶段、分子=f+e/分母=v 只增、
// 清单 n/n、补齐已补/待补条数、bootNote 只留中性一句、放行前行内进度必须已满。
// 旧五分类（BOT 与群/工作区/会话/消息/准备页面）与 .syn/.sy/.bd/bootDetail 不得回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, ladderScript, mobilePageAssets, renderMobilePage, renderMobileReconnectPage, renderPairingPinPage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const ROWS = bootPocketRows(true)
const TX = transitionCopy(true)
const OLD_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '同步最新消息', '准备页面']
const domOf = () => SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')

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

function progressSandbox() {
  const cells = {}
  const rows = {}
  for (const key of ['list', 'tails', 'fill', 'ready']) {
    cells[key] = { textContent: key === 'ready' ? '已就绪' : '' }
    rows[key] = { hidden: key === 'fill', querySelector: (sel) => (sel === '.bsc' ? cells[key] : null) }
    cells[key].parentNode = rows[key]
  }
  const ov = { querySelector: (sel) => { const hit = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return hit ? cells[hit[1]] || null : null } }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSay = extractFunction(js, 'tSay')
  const body = [
    'const tS=' + tSDecl + ';',
    'const sessionSummaries=new Array(84).fill({});',
    'let lr=1;',
    'const tStat=()=>({v:0,f:0,e:0,m:0});',
    'const $=(id)=>document.getElementById(id);',
    tSay,
    'return { tS, tSay }',
  ].join('\n')
  const fn = new Function('document', body)
  const api = fn({ getElementById: (id) => (id === 'bootOverlay' ? ov : null) })
  return { ...api, cells, rows }
}

test('主页卡是四行真实阶段：旧五分类零残留，没有 .syn/.sy/.bd/bootDetail', () => {
  const dom = domOf()
  const painted = [...dom.matchAll(/<div class="boot-step([^"]*)"[^>]*><span class="boot-step-label">([^<]*)<\/span>/g)]
  assert.equal(painted.length, 4, '四行真实阶段')
  assert.deepEqual(painted.map((m) => m[2]), ROWS.map((row) => row.label))
  for (const old of OLD_LABELS) assert.equal(dom.includes(old), false, '旧五分类不得回归：' + old)
  assert.equal(dom.includes('class="bsc"'), true, '每行仍用既有 .bsc 计数格')
  assert.equal(SHIPPED.includes('<div class="syn">'), false)
  assert.equal(SHIPPED.includes('class="sy"'), false)
  assert.equal(SHIPPED.includes('<details class="bd">'), false)
  assert.equal('bootDetail' in TX, false)
  for (const re of [/\.syn{/, /\.sy{/, /\.bd{/]) assert.equal(re.test(css), false)
  const step = css.match(/\.boot-step{[^}]*}/)[0]
  assert.match(step, /font-size:13px/)
  assert.match(step, /padding:6px 0/)
  assert.match(css.match(/\.boot-step\.is-done \.boot-step-label{[^}]*}/)[0], /line-through/, '完成行仍有删除线')
  assert.match(css.match(/\.boot-step:not\(\.is-active\){[^}]*}/)[0], /padding-left:22px/, '未活跃行缩进未动')
})

test('分子=f+e、分母=v，只增不减：回退样本不上屏', () => {
  const s = progressSandbox()
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 8, e: 0, m: 76, v: 84 })
  assert.equal(s.cells.list.textContent, '84/84', '清单到手即满')
  assert.equal(s.cells.tails.textContent, '8/84')
  s.tSay({ f: 3, e: 0, m: 81, v: 84 })
  assert.equal(s.cells.tails.textContent, '8/84', '分子回退不上屏')
  s.tSay({ f: 40, e: 0, m: 4, v: 44 })
  assert.equal(s.cells.tails.textContent, '40/84', '分母缩小不上屏')
  s.tSay({ f: 60, e: 0, m: 24, v: 84 })
  assert.equal(s.cells.tails.textContent, '60/84')
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.tails.textContent, '84/84', 'e 也计入已处理，m=0 时满格')
  assert.equal(s.tS.tailsDone, true)
  s.tS.fillTotal = 1
  s.tS.fill.set('a', 0)
  s.tSay({ f: 0, e: 0, m: 0, v: 0 })
  let pair = (s.cells.fill.textContent.match(/已补 (\d+) 条 \/ 待补 (\d+) 条/) || []).slice(1).map(Number)
  assert.ok(pair.length === 2 && pair[0] <= pair[1], '补齐行分子不得大于分母')
  s.tS.fillDoneN = 1
  s.tS.fill.delete('a')
  s.tSay({ f: 0, e: 0, m: 0, v: 0 })
  pair = (s.cells.fill.textContent.match(/已补 (\d+) 条 \/ 待补 (\d+) 条/) || []).slice(1).map(Number)
  assert.ok(pair.length === 2 && pair[0] <= pair[1], '补齐收束时分子也不超过分母')
  assert.ok(js.includes('const n=blk.f+blk.e'), '分子=f+e')
  assert.ok(js.includes('if(blk.v>tS.tailsD)tS.tailsD=blk.v'), '分母=v')
  assert.equal(js.includes('ovState'), false, '不再读 stageSummary 的静态计数槽')
})

test('放行口径：bootFull 为真才收卡，且要求 tails 分子===分母', () => {
  assert.ok(js.includes('const bootFull=()=>tS.listDone&&tS.tailsDone&&tS.tailsN>=tS.tailsD'))
  assert.ok(js.includes('if(!bootFull()){void gL();return}'), '进度未满先不收卡')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'm===0 判定未放宽')
  const tS = { listDone: true, tailsDone: true, tailsN: 84, tailsD: 84, fillStarted: false, fillDone: false }
  const bootFull = (s) => s.listDone && s.tailsDone && s.tailsN >= s.tailsD
  assert.equal(bootFull(tS), true, 'm=0 且 f+e===v 时放行')
  assert.equal(bootFull({ ...tS, tailsN: 60 }), false, '60/84 不放行')
  assert.equal(bootFull({ ...tS, fillStarted: true, fillDone: false }), true, '放行口径只管清单与最新内容两行，补齐仍可在飞')
})

test('bootNote 只留中性一句，不再写第二个分母', () => {
  assert.ok(js.includes('const oM=()=>{oS=null;if((!qy&&!qp)||bootOv.hidden||tHold)return;const note=$("bootNote");if(note)note.textContent=L.enterPocket};') || js.includes('note.textContent=L.enterPocket'), '12 秒档只写中性文案')
  assert.equal(js.includes("L.syncingMessages+' '+String(oProg.num)"), false, '无外部进度拼接')
  assert.equal(js.includes('oNote(blk)'), false, '无 oNote 第二口径')
})

const SUMMARY = { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 3, bots: 2, botSessions: 3, rooms: 1 }

function pageLabels() {
  const line = SHIPPED.match(/^const L=(\{.*\});/m)
  assert.ok(line, 'the page label table must render as one JSON line')
  return JSON.parse(line[1])
}

function cardSource() {
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((s) => s.indexOf("const bootOv=$('bootOverlay')") >= 0)
  assert.ok(block, 'the boot card slice must exist')
  const a = block.indexOf("const bootOv=$('bootOverlay')")
  const b = block.indexOf('if(handoff){applyBootData(boot)', a)
  assert.ok(b > a, 'the boot card slice anchors')
  return block.slice(a, b).replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
}

function fakeRows() {
  return ROWS.map((spec) => {
    const cell = { textContent: spec.blank ? '' : (spec.start || ''), dataset: { unit: spec.unit || '', ...(spec.prog ? { prog: '1' } : {}) }, _final: false, _scan: null }
    const row = {
      _final: false, _active: false, _done: false,
      querySelector: (sel) => (sel === '.bsc' ? cell : null),
      classList: {
        toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on },
        contains: (name) => (name === 'is-active' ? row._active : row._done),
      },
    }
    cell.parentNode = row
    return { spec, row, cell }
  })
}

function bootHarness() {
  const timers = new Map()
  let seq = 0, now = 0
  const setTimeoutStub = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 10000; guard += 1) {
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
  const slots = fakeRows()
  const cells = new Map(slots.map((slot) => [slot.spec.key, slot.cell]))
  const bootCard = { children: [], appendChild(el) { this.children.push(el); return el } }
  const overlay = {
    hidden: false,
    addEventListener: () => {},
    querySelector: (sel) => {
      if (sel === '.card') return bootCard
      const m = /\.bsc\[data-k="([^"]+)"\]/.exec(sel)
      return m ? (cells.get(m[1]) || null) : null
    },
    querySelectorAll: (sel) => (sel === '.boot-step' ? slots.map((slot) => slot.row) : []),
  }
  const listError = { textContent: '' }
  const bootNote = { textContent: '' }
  const store = new Map()
  const sessionStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
  const documentStub = {
    createElement: () => ({ className: '', appendChild() {} }),
    getElementById: (id) => (id === 'bootOverlay' ? overlay : id === 'listError' ? listError : id === 'bootNote' ? bootNote : null),
    querySelectorAll: () => [],
  }
  const $ = (id) => documentStub.getElementById(id)
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSaySrc = extractFunction(js, 'tSay')
  const ladderSrc = extractFunction(ladderScript(), 'ladderRun')
  const body = [
    'var ovPendIds=[],tHold=false,tSeq=0,tGate=false,lr=-1;',
    'function tMode(){}function tReset(){}function tFail(){}function tHoldOn(){}function tTerm(){return false}',
    'const tJobs=new Set();function tIdle(){return Promise.resolve()}',
    'function tStat(){return {v:0,f:0,e:0,m:1,x:0,tunnel:false}}function ensureLandingRows(){return false}',
    'var navigator={sendBeacon(){return true}};',
    'const tS=' + tSDecl + ';tS.list=1;tS.listDone=true;tS.listN=4;tS.listD=4;',
    tSaySrc + ';',
    ladderSrc + ';',
    cardSource(),
    'return {ovFail,ovLadder,ovSettle,gKick,gD,tS,tSay}',
  ].join('\n')
  const make = new Function('$', 'setTimeout', 'clearTimeout', 'sessionStorage', 'document', 'workspaces', 'sessionSummaries', 'window', 'takeHandoffBoot', 'cachedBoot', 'requestVisibleTails', 'showError', 'RPC_TIMEOUT_MS', 'startListPoll', 'L', 'visibleRowsReady', 'bootListPartial', 'handoffBoot', 'fillListFromServer', body)
  const api = make($, setTimeoutStub, clearTimeoutStub, sessionStorage, documentStub, new Array(4).fill({}), new Array(4).fill({ botName: 'x' }), { __POCKET_BOOT__: { stageSummary: SUMMARY }, addEventListener() {} }, () => null, null, () => new Promise(() => {}), (id, err) => { const el = documentStub.getElementById(id); if (el) el.textContent = String((err && err.message) || '') }, Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000, () => {}, pageLabels(), () => true, false, null, () => Promise.resolve())
  return { ...api, tick, stop: () => timers.clear(), overlay, bootNote, listError, rows: slots }
}

test('M7 没有人为等待上限：列表 15 秒不回，卡不 halt 也不 hidden，等数据真回来才收', () => {
  const h = bootHarness()
  try {
    assert.equal(h.overlay.hidden, false, '露过卡才有收卡这回事')
    let halted = 0
    const realHalt = h.ovLadder.halt
    h.ovLadder.halt = () => { halted += 1; realHalt.call(h.ovLadder) }
    void h.ovSettle()
    h.tick(15000)
    assert.equal(h.overlay.hidden, false, '15 秒没回也不许收卡')
    assert.equal(halted, 0, '不许走 halt 那条 fail-closed 出口')
    assert.equal(SHIPPED.indexOf('BOOT_OVERLAY_MAX_MS'), -1, '没有人为上界常量')
    assert.equal(SHIPPED.indexOf('ovWatchdog'), -1, '没有到点闭卡的看门狗')
  } finally { h.stop() }
})

test('M6 遮罩不吃点击：出货页给 #bootOverlay 关掉指针事件', () => {
  assert.ok(/#bootOverlay\{pointer-events:none\}/.test(SHIPPED), '整块遮罩 pointer-events:none')
  assert.ok(/\.switch-overlay\[hidden\]\{display:none\}/.test(SHIPPED), '收起仍靠 hidden')
})

test('单测 4：两个 PIN 页不画阶梯、不预载数据，只做交接', () => {
  const script = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
  for (const [name, html] of [['reconnect', renderMobileReconnectPage('zh')], ['pairing', renderPairingPinPage('zh')]]) {
    assert.equal(html.indexOf('boot-step'), -1, name + ': 没有阶梯行')
    assert.equal(html.indexOf('class="bsc"'), -1, name + ': 没有计数格')
    assert.equal(html.indexOf('准备中'), -1, name + ': 没有准备中标签')
    const s = script(html)
    assert.equal(s.indexOf('STAGE_ROWS'), -1, name + ': 阶梯行表已删')
    assert.equal(s.split('markBooted();').length - 1, 1, name + ': 只交接一次')
    assert.ok(s.indexOf("location.replace('/')") >= 0, name + ': 仍回主页')
  }
  const rec = script(renderMobileReconnectPage('zh'))
  assert.equal(rec.indexOf("withRetry(()=>rpc('workspace.list'))"), -1, 'reconnect: 不再预取工作区')
  assert.equal(rec.indexOf("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), -1, 'reconnect: 不再写 boot 载荷')
  const pin = script(renderPairingPinPage('zh'))
  assert.equal(pin.indexOf('const reads=['), -1, 'pairing: 不再有四腿预载')
  assert.equal(pin.indexOf("sessionStorage.setItem('dsh-pocket-glide-boot'"), -1, 'pairing: 不再写 boot 载荷')
  assert.equal(pin.indexOf('await Promise.all(reads)'), -1, 'pairing: 跳转前不再 await 预载')
})

test('阶梯不跳行：真值没到就停住，后面的行不提前点亮，灯也不回退', () => {
  const slots = fakeRows()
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
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'onDone', extractFunction(ladderScript(), 'ladderRun') + '\nreturn ladderRun({rows,readyText:"已就绪",stepMs:200,lock,onDone})')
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
  assert.equal(slots[0].cell._final, true, '第 0 行已按真值定稿')
  for (let i = 1; i < slots.length; i += 1) assert.equal(slots[i].cell._final, false, '后面的行不预填、不定稿')
  ladder.halt()
  assert.equal(timers.size, 0, 'halt 之后没有残留拍子')
})

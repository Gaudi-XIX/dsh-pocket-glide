// 冷启动卡计数口径（2026-12-26 夜修）：主位固定四行真实阶段，每行都是「阶段名 + 已处理/需处理」n/m 同一种格式；
// 首帧四行都在（补齐行不再 hidden），没数据统一写占位「—/—」，第四行 0/1→1/1；
// 放行只认 visibleRowsReady（gR），不再有 bootFull 记账门；补齐在飞不阻塞阶梯也不阻塞放行；
// 文案去术语：第三行白话「准备对话内容」，卡面不出现「整屏/整个/补齐/待补/已就绪」。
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
    cells[key] = { textContent: key === 'ready' ? '0/1' : '—/—' }
    rows[key] = { hidden: false, querySelector: (sel) => (sel === '.bsc' ? cells[key] : null) }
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

test('主页卡固定四行真实阶段：n/m 同格式、首帧四行都在、占位统一、无术语、旧五分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"([^>]*)><span class="boot-step-label">([^<]*)<\/span><span class="bsc" data-unit="([^"]*)"([^>]*)>([^<]*)<\/span>/g)]
  assert.equal(painted.length, 4, '四行真实阶段')
  assert.deepEqual(painted.map((m) => m[3]), ['读取会话清单', '读取对话最新内容', '准备对话内容', '进入主页'], '统一阶段名')
  assert.deepEqual(painted.map((m) => m[6]), ['—/—', '—/—', '—/—', '0/1'], '未取数统一占位；第四行 0/1')
  for (const m of painted) {
    assert.equal(/\bhidden\b/.test(m[2]) || /\bhidden\b/.test(m[5]), false, '四行从首帧起都在，无 hidden')
    assert.match(m[5], /data-prog="1"/, '四行都由 tSay 写同格式读数')
  }
  assert.equal(card.indexOf(' hidden'), -1, '卡内无隐藏行')
  for (const old of OLD_LABELS) assert.equal(card.indexOf(old), -1, '旧五分类不得回归：' + old)
  for (const term of ['整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪', '正在取会话清单', '正在取各对话最新内容']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现旧口径/术语：' + term)
  }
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

test('分子=f+e、分母=v，只增不减；四行同格式（占位→n/m），放行帧满格', () => {
  const s = progressSandbox()
  assert.deepEqual(['list', 'tails', 'fill', 'ready'].map((k) => s.cells[k].textContent), ['—/—', '—/—', '—/—', '0/1'], '出生占位')
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 8, e: 0, m: 76, v: 84 })
  assert.equal(s.cells.list.textContent, '84/84', '清单到手即满')
  assert.equal(s.cells.tails.textContent, '8/84')
  assert.equal(s.cells.fill.textContent, '—/—', '补齐未开始保持占位')
  assert.equal(s.cells.ready.textContent, '0/1')
  s.tSay({ f: 3, e: 0, m: 81, v: 84 })
  assert.equal(s.cells.tails.textContent, '8/84', '分子回退不上屏')
  s.tSay({ f: 40, e: 0, m: 4, v: 44 })
  assert.equal(s.cells.tails.textContent, '40/84', '分母缩小不上屏')
  s.tSay({ f: 60, e: 0, m: 24, v: 84 })
  assert.equal(s.cells.tails.textContent, '60/84')
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.tails.textContent, '84/84', 'e 也计入已处理，m=0 时满格')
  assert.equal(s.tS.tailsDone, true)
  const seq = ['8/84', '8/84', '40/84', '60/84', '84/84'].map((t) => t.split('/').map(Number))
  for (let i = 1; i < seq.length; i++) {
    assert.ok(seq[i][0] >= seq[i - 1][0] && seq[i][1] >= seq[i - 1][1], '分子分母只增')
  }
  s.tS.fillTotal = 10
  s.tS.fillDoneN = 7
  s.tS.fillStarted = true
  for (let i = 0; i < 3; i++) s.tS.fill.set('hang' + i, 0)
  s.tSay({ f: 84, e: 0, m: 0, v: 84 })
  assert.equal(s.cells.fill.textContent, '7/10', '补齐在飞 7/10 同格式')
  // gP 放行帧：先置 ready=1、fillDoneN=fillTotal，再 tSay；仍在飞的条目不再改卡。
  s.tS.ready = 1
  s.tS.fillDone = true
  s.tS.fillActive = false
  s.tS.fillDoneN = s.tS.fillTotal
  s.tSay({ f: 84, e: 0, m: 0, v: 84 })
  assert.deepEqual(['list', 'tails', 'fill', 'ready'].map((k) => s.cells[k].textContent), ['84/84', '84/84', '10/10', '1/1'], '放行帧四行满格')
  assert.ok(js.includes('const n=blk.f+blk.e'), '分子=f+e')
  assert.ok(js.includes('if(blk.v>tS.tailsD)tS.tailsD=blk.v'), '分母=v')
  assert.ok(js.includes("put('fill',tS.fillTotal>0||tS.fillDone?String(tS.fillDoneN)+'/'+String(tS.fillTotal):'—/—')"), '第三行同 n/m 格式')
  assert.equal(js.includes('ovState'), false, '不再读 stageSummary 的静态计数槽')
  assert.equal(js.includes('已补 '), false, '旧「已补 N 条 / 待补 M 条」已撤')
})

test('放行只认 visibleRowsReady（gR）：不认 tS 记账、不等阶梯 settleLast、不等 fill 收完；bootFull 已撤', () => {
  assert.equal(js.includes('bootFull'), false, 'bootFull 记账门已撤')
  assert.ok(js.includes('const gR=()=>!tHold&&visibleRowsReady();'), 'gR 就是唯一放行门')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /\|\|!gR\(\)\)return;/, 'gP 只认 gR')
  assert.equal(gP.includes('bootFull'), false, 'gP 不再要求行内记账满')
  assert.ok(gP.includes('tS.ready=1'), '放行帧先写第四行 1/1')
  assert.ok(gP.includes('tS.fillDoneN=tS.fillTotal'), '放行帧补齐行收满')
  assert.ok(gP.includes('ovLadder.halt()') && gP.includes("gD(ovTG||'settle')"), '直接 halt 阶梯后 gD')
  assert.equal(gP.includes('settleLast'), false, '不再等阶梯末行')
  for (const fn of ['gL', 'gKick']) {
    assert.ok(js.includes('if(gR()){gP();return}'), fn + ' 见 gR 即 gP')
  }
  assert.ok(js.includes('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);'), 'fill 在飞只在 gR 未成立时短拍等')
  assert.equal(js.includes('await tIdle();'), false, '不再无条件等 fill 全结束')
  assert.ok(js.includes('onDone:()=>{oP();gP()}'), '阶梯收尾也回 gP 统一放行')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'visibleRowsReady 判定未放宽')
  assert.ok(js.includes("if(typeof tS!=='undefined')tS.on=0;bootOv.hidden=true;"), 'gD 收卡清 tS.on')
  assert.ok(js.includes('const bootLock=i=>{if(i===0)return tS.listDone?tS.listN:null;if(i===1)return tS.tailsDone?tS.tailsN:null;if(i===2)return tS.fillDoneN;return null};'), 'bootLock(2) 恒给数字（fillDoneN），不再 null')
  assert.ok(js.includes('const bootAllow=i=>i!==2||tS.fillDone||tS.fillActive||!tS.fillStarted;'), 'fill 在飞 allow')
  assert.ok(js.includes('const bootSkip=()=>false;'), '不跳过补齐行')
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
  const block = blocks.find((s) => s.includes("const bootOv=$('bootOverlay')"))
  assert.ok(block, 'the boot card slice must exist')
  const a = block.indexOf("const bootOv=$('bootOverlay')")
  const b = block.indexOf('if(handoff){applyBootData(boot)', a)
  assert.ok(b > a, 'the boot card slice anchors')
  return block.slice(a, b).replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
}

function fakeRows() {
  return ROWS.map((spec) => {
    const cell = { textContent: spec.start || '', dataset: { unit: spec.unit || '', ...(spec.prog ? { prog: '1' } : {}), ...(spec.blank ? { blank: '1' } : {}) }, _final: false, _scan: null }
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
  const api = make($, setTimeoutStub, clearTimeoutStub, sessionStorage, documentStub, new Array(4).fill({}), new Array(4).fill({ botName: 'x' }), { __POCKET_BOOT__: { stageSummary: SUMMARY }, addEventListener() {} }, () => null, null, () => new Promise(() => {}), (id, err) => { const el = documentStub.getElementById(id); if (el) el.textContent = String((err && err.message) || '') }, Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000, () => {}, pageLabels(), () => false, false, null, () => Promise.resolve())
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
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'onDone', extractFunction(ladderScript(), 'ladderRun') + '\nreturn ladderRun({rows,readyText:"1/1",stepMs:200,lock,onDone})')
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

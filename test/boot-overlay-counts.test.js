// 冷启动卡计数口径（2026-12-26 统一设计）：固定两行「同步对话列表」「同步最新消息」，
// 首帧两行都在，占位统一「— / —」，同一种 n / m 格式；分母名单到手一次定死，分子只增不减；
// 放行只认 visibleRowsReady（gR），显示只为放行帧写满两行；旧四行/阶梯/整屏补齐口径全部撤掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, mobilePageAssets, renderMobilePage, renderMobileReconnectPage, renderPairingPinPage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const ROWS = bootPocketRows(true)
const TX = transitionCopy(true)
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

test('主页卡固定两行真实阶段：占位统一、同一种 n / m 格式、无术语、旧五分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"><span class="boot-step-label">([^<]*)<\/span><span class="bsc"[^>]*>([^<]*)<\/span><\/div>/g)]
  assert.equal(painted.length, 2, '两行真实阶段')
  assert.deepEqual(painted.map((m) => m[2]), ['同步对话列表', '同步最新消息'], '两行统一阶段名')
  assert.deepEqual(painted.map((m) => m[3]), ['— / —', '— / —'], '未取数两行统一占位')
  assert.equal(painted[0][1], ' is-active', '出生第一行亮')
  assert.equal(painted.every((m) => m[0].indexOf('hidden') === -1), true, '两行都可见（bootNote 的 hidden 不算行）')
  assert.equal(ROWS.length, 2, '行表两行')
  for (const old of ['同步 BOT 与群', '同步工作区', '同步会话列表', '准备页面', '读取会话清单', '读取对话最新内容', '准备对话内容', '进入主页']) assert.equal(card.indexOf(old), -1, '旧行文案不得回归：' + old)
  for (const term of ['整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现旧口径/术语：' + term)
    assert.equal(JSON.stringify(TX).indexOf(term), -1, '文案表不得出现旧口径/术语：' + term)
  }
  assert.equal(dom.includes('class="bsc"'), true, '每行仍用既有 .bsc 计数格')
  assert.equal(SHIPPED.includes('<div class="syn">'), false)
  assert.equal(SHIPPED.includes('class="sy"'), false)
  assert.equal(SHIPPED.includes('<details class="bd">'), false)
  assert.equal('bootDetail' in TX, false)
  for (const re of [/\.syn{/, /\.sy{/, /\.bd{/]) assert.equal(re.test(css), false)
  const step = css.match(/\.boot-step{[^}]*}/)[0]
  assert.match(step, /font-size:13px/); assert.match(step, /padding:6px 0/)
  assert.match(css.match(/\.boot-step\.is-done \.boot-step-label{[^}]*}/)[0], /line-through/, '完成行有删除线')
  assert.match(css.match(/\.boot-step:not\(\.is-active\){[^}]*}/)[0], /padding-left:22px/, '未活跃行缩进对齐')
})

test('tSay 走真函数：占位带空格、名单到手一次定死分母、分子只增、force 放行帧写满两行', () => {
  const cells = {}, rows = {}
  for (const key of ['list', 'prep']) {
    cells[key] = { textContent: '— / —' }
    rows[key] = { querySelector: (sel) => (sel === '.bsc' ? cells[key] : null), _active: key === 'list', _done: false }
    rows[key].classList = { toggle: (name, on) => { if (name === 'is-active') rows[key]._active = !!on; else if (name === 'is-done') rows[key]._done = !!on }, contains: (name) => (name === 'is-active' ? rows[key]._active : rows[key]._done) }
    cells[key].parentNode = rows[key]
  }
  const ov = { querySelector: (sel) => { const hit = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return hit ? cells[hit[1]] || null : null } }
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSay = extractFunction(js, 'tSay')
  const body = ['const tS=' + tSDecl + ';', 'const sessionSummaries=new Array(84).fill({});', 'let lr=84;', 'const $=(id)=>id==="bootOverlay"?ov:null;', tSay, 'return {tS,tSay}'].join('\n')
  const api = new Function('ov', body)(ov)
  const s = api
  assert.deepEqual(['list', 'prep'].map((k) => cells[k].textContent), ['— / —', '— / —'], '出生占位')
  s.tS.on = 1; s.tS.list = 1
  s.tSay({ v: 84, r: ['s0', 's1'] })
  assert.equal(cells.list.textContent, '84 / 84', '名单到手第一行即满')
  assert.equal(cells.prep.textContent, '2 / 84')
  s.tSay({ v: 30, r: ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'] })
  assert.equal(cells.prep.textContent, '8 / 84', '分母固定 84，分子 2→8')
  const seq = [8, 9, 40, 60, 84]
  for (const n of seq.slice(1)) { s.tSay({ v: 84, r: Array.from({ length: n }, (_, i) => 's' + i) }); assert.equal(cells.prep.textContent, n + ' / 84') }
  assert.equal(rows.prep._done, true, '到齐后转圈熄灭划线')
  assert.equal(rows.prep._active, false)
  const s2api = new Function('ov', body)(ov)
  s2api.tS.on = 1; s2api.tS.list = 1
  s2api.tSay({ v: 84, r: ['s0'] })
  s2api.tS.force = true; s2api.tSay({ v: 84, r: ['s0'] })
  assert.equal(cells.list.textContent, '84 / 84'); assert.equal(cells.prep.textContent, '84 / 84', 'force 放行帧两行满格')
  assert.equal(cells.prep.textContent.indexOf('— / —'), -1)
})

test('放行只认 visibleRowsReady（gR）：gP 只 force 写满两行再 gD；不等阶梯/不等 fill；bootFull、ovLadder 已撤', () => {
  assert.equal(js.includes('bootFull'), false)
  assert.ok(js.includes('const gR=()=>!tHold&&visibleRowsReady();'), 'gR 是唯一放行门')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /\|\|!gR\(\)\)return;/, 'gP 只认 gR')
  assert.ok(gP.includes('if(typeof tS!==\'undefined\'&&tS.on){tS.force=true;tSay(tStat())}'), '放行帧 force 写满两行')
  assert.ok(gP.includes("gD(ovTG||'settle')"), '直接收卡')
  for (const gone of ['ovLadder', 'settleLast', 'bootFull', 'bootLock', 'bootAllow', 'bootSkip']) {
    assert.equal(gP.includes(gone), false, 'gP 不碰 ' + gone)
    assert.equal(js.includes(gone), false, '脚本不再有 ' + gone)
  }
  assert.equal(js.includes('ladderRun('), false, '脚本不再调用 ladderRun')
  assert.equal(SHIPPED.includes('function ladderRun'), false, '内联脚本不再出货 ladderRun')
  for (const fn of ['gL', 'gKick']) { assert.ok(js.includes('if(gR()){gP();return}'), fn + ' 见 gR 即 gP') }
  assert.ok(js.includes('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);'), 'fill 在飞只在 gR 未成立时短拍等')
  assert.equal(js.includes('await tIdle();'), false, '不再无条件等 fill 全结束')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'visibleRowsReady 判定未放宽')
  assert.ok(js.includes("if(typeof tS!=='undefined')tS.on=0;bootOv.hidden=true;gK(trigger||'settle',st)"), 'gD 收卡清 tS.on 并上报')
})

test('bootNote 只留中性一句：oM 清空隐藏；没有第二个分母或 oNote', () => {
  assert.ok(js.includes("const note=$('bootNote');if(note){note.hidden=true;note.textContent=''}"), '12 秒档只清空隐藏，不写第二个分母/慢文案')
  assert.equal(js.includes("L.syncingMessages+' '+String(oProg.num)"), false, '无外部进度拼接')
  assert.equal(js.includes('oNote(blk)'), false, '无 oNote 第二口径')
  const card = SHIPPED.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  assert.match(card, /<h1 class="pk-title" id="bootTitle">正在进入 Pocket<\/h1><p class="pk-note" id="bootNote" hidden style="margin-top:10px"><\/p>/, '标题恒为中性「正在进入 Pocket」，副标题默认空且 hidden')
})

const SUMMARY = { ready: true, syncReady: true, workspaces: 4, sessions: 4, messages: 3, bots: 2, botSessions: 3, rooms: 1 }
function pageLabels() { return JSON.parse(SHIPPED.match(/^const L=(\{.*\});/m)[1]) }
function cardSource() {
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((s) => s.includes("const bootOv=$('bootOverlay')"))
  assert.ok(block, 'the boot card slice must exist')
  const a = block.indexOf("const bootOv=$('bootOverlay')")
  const b = block.indexOf('if(handoff){applyBootData(boot)', a)
  assert.ok(b > a, 'the boot card slice anchors')
  return block.slice(a, b).replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
}
function bootHarness() {
  const timers = new Map(); let seq = 0, now = 0
  const setTimeoutStub = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => { const end = now + (ms || 0); for (let guard = 0; guard < 10000; guard += 1) { let next = null; for (const [id, timer] of timers) if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id; if (next === null) break; const timer = timers.get(next); timers.delete(next); now = Math.max(now, timer.at); timer.fn() } now = end }
  const cells = new Map(), rows = ROWS.map((spec) => { const cell = { textContent: spec.start || '' }; const row = { querySelector: (sel) => (sel === '.bsc' ? cell : null), classList: { toggle() {} } }; cell.parentNode = row; cells.set(spec.key, cell); return row })
  const bootCard = { children: [], appendChild(el) { this.children.push(el); return el } }
  const overlay = { hidden: false, addEventListener: () => {}, querySelector: (sel) => { if (sel === '.card') return bootCard; const m = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return m ? cells.get(m[1]) || null : null }, querySelectorAll: (sel) => (sel === '.boot-step' ? rows : []) }
  const listError = { textContent: '' }; const bootNote = { textContent: '', hidden: false }
  const store = new Map(); const sessionStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
  const documentStub = { createElement: () => ({ className: '', appendChild() {} }), getElementById: (id) => (id === 'bootOverlay' ? overlay : id === 'listError' ? listError : id === 'bootNote' ? bootNote : null), querySelectorAll: () => [] }
  const $ = (id) => documentStub.getElementById(id)
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const body = [
    'var ovPendIds=[],tHold=false,tSeq=0,tGate=false,lr=4,tJobs=new Set();',
    'function tMode(){}function tReset(){}function tFail(){}function tHoldOn(){}function tTerm(){return false}',
    'function tIdle(){return Promise.resolve()}',
    'function tStat(){return {v:4,f:4,e:0,m:0,x:0,tunnel:false,r:["s0","s1","s2","s3"]}}function ensureLandingRows(){return false}',
    'var navigator={sendBeacon(){return true}};',
    'const tS=' + tSDecl + ';',
    extractFunction(js, 'tSay') + ';',
    cardSource(),
    'return {ovFail,ovSettle,gKick,gD,tS,tSay}',
  ].join('\n')
  const make = new Function('$', 'setTimeout', 'clearTimeout', 'sessionStorage', 'document', 'workspaces', 'sessionSummaries', 'window', 'takeHandoffBoot', 'cachedBoot', 'requestVisibleTails', 'showError', 'RPC_TIMEOUT_MS', 'startListPoll', 'L', 'bootListPartial', 'handoffBoot', 'fillListFromServer', body)
  const api = make($, setTimeoutStub, clearTimeoutStub, sessionStorage, documentStub, new Array(4).fill({}), new Array(4).fill({ botName: 'x' }), { __POCKET_BOOT__: { stageSummary: SUMMARY }, addEventListener() {} }, () => null, null, () => new Promise(() => {}), (id, err) => { const el = documentStub.getElementById(id); if (el) el.textContent = String((err && err.message) || '') }, Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000, () => {}, pageLabels(), false, null, () => Promise.resolve())
  return { ...api, tick, stop: () => timers.clear(), overlay, bootNote, listError, cells, rows }
}

test('M7 没有人为等待上限：列表 15 秒不回，卡不关也不 hidden，等数据真回来才收', () => {
  const h = bootHarness()
  try {
    assert.equal(h.overlay.hidden, false, '露过卡才有收卡这回事')
    void h.ovSettle()
    h.tick(15000)
    assert.equal(h.overlay.hidden, false, '15 秒没回也不许收卡')
    assert.equal(SHIPPED.indexOf('BOOT_OVERLAY_MAX_MS'), -1, '没有人为上界常量')
    assert.equal(SHIPPED.indexOf('ovWatchdog'), -1, '没有到点闭卡的看门狗')
    assert.equal(h.tS.listDone, false, '名单没到，第一行不能假装写满')
  } finally { h.stop() }
})

test('M6 遮罩不吃点击：出货页给 #bootOverlay 关掉指针事件，同步遮罩只放行重试按钮', () => {
  assert.ok(/#bootOverlay\{pointer-events:none\}/.test(SHIPPED), '整块遮罩 pointer-events:none')
  assert.ok(/\.switch-overlay\[hidden\]\{display:none\}/.test(SHIPPED), '收起仍靠 hidden')
  assert.ok(/#syncOverlay\{pointer-events:none\}#syncOverlay \[data-reload\]\{pointer-events:auto\}/.test(SHIPPED), '同步遮罩本身不吃点击，重试按钮可点')
})

test('单测 4：两个 PIN 页不画阶梯、不预载数据，只做交接', () => {
  const script = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
  for (const [name, html] of [['reconnect', renderMobileReconnectPage('zh', 'tunnel', { fresh: true })], ['pairing', renderPairingPinPage('zh')]]) {
    assert.equal(html.indexOf('class="boot-step'), -1, name + ': 没有阶梯行（样式表可在）')
    assert.equal(html.indexOf('class="bsc"'), -1, name + ': 没有计数格')
    assert.equal(html.indexOf('准备中'), -1, name + ': 没有准备中标签')
    const s = script(html)
    assert.equal(s.indexOf('STAGE_ROWS'), -1, name + ': 阶梯行表已删')
    assert.equal(s.indexOf('ladderRun'), -1, name + ': 不再调用阶梯')
    assert.equal(s.split('markBooted();').length - 1, 1, name + ': 只交接一次')
    assert.ok(s.indexOf("location.replace('/')") >= 0, name + ': 仍回主页')
  }
  const rec = script(renderMobileReconnectPage('zh', 'tunnel', { fresh: true }))
  assert.equal(rec.indexOf("withRetry(()=>rpc('workspace.list'))"), -1, 'reconnect: 不再预取工作区')
  assert.equal(rec.indexOf("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), -1, 'reconnect: 不再写 boot 载荷')
  const pin = script(renderPairingPinPage('zh'))
  assert.equal(pin.indexOf('const reads=['), -1, 'pairing: 不再有四腿预载')
  assert.equal(pin.indexOf("sessionStorage.setItem('dsh-pocket-glide-boot'"), -1, 'pairing: 不再写 boot 载荷')
  assert.equal(pin.indexOf('await Promise.all(reads)'), -1, 'pairing: 跳转前不再 await 预载')
})

// 冷启动同步卡（2026-12-30 K/N 版）：只有两行 .boot-step——行1「同步对话列表」右侧「已同步 K/N 个对话」
// （名单落地前 —），行2「同步最新消息」右侧「已同步 X 条消息」。首帧两行都在、初始都写「—」；名单落地后
// 两行同刻 active，全部就绪并稳定 350ms 后一起 done。完成行沿用旧版删除线、无对勾。不再有 4 行、不再有 n/m、
// 不再有 syncFill/syncHome/bootDetail、不再有 tS.ready/fillTotal。
// 行2 完成＝每个参与同步的可见行 st>0 且（tFresh 非空，不要求 full；或 tailSettled===st）。
// 放行只认 visibleRowsReady（gR），gP 先 tSay 写两行再 halt/gD（完成后约 350ms dwell 再收）。
// 旧五分类与 .syn/.sy/.bd/bootDetail 不得回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, ladderScript, mobilePageAssets, renderMobilePage, renderMobileReconnectPage, renderPairingPinPage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const KNL = (k, n) => '已同步 ' + k + '/' + n + ' 个对话'
const ROWS = bootPocketRows(true)
const TX = transitionCopy(true)
// 旧分类里「同步会话列表」与新的「同步对话列表」不同字；「同步最新消息」仍是行2 的有效标签，故不列入禁用。
const OLD_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '准备页面']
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

function fakeClock() {
  let now = 0, seq = 0
  const timers = new Map()
  const set = (fn, ms) => { const id = ++seq; timers.set(id, { at: now + (ms || 0), fn }); return id }
  const clear = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 1000; guard += 1) {
      let next = null
      for (const [id, t] of timers) if (t.at <= end && (next === null || t.at < timers.get(next).at)) next = id
      if (next === null) break
      const t = timers.get(next); timers.delete(next); now = Math.max(now, t.at); t.fn()
    }
    now = end
  }
  return { set, clear, tick }
}
// 两行同步卡的渲染沙箱：注入发货页真实的 bootVisibleIds / bootLatestReady / bootLatestN / bootReceived / tSay，
// 只把「世界」（可见行、新鲜集合、tailSettled、latestKeys）与 DOM 换成替身，跑真源码。
function cardSandbox() {
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const rows = ['list', 'latest'].map((key) => {
    const tail = { textContent: '—' }
    const row = {
      _active: false, _done: false,
      querySelector: (sel) => (sel === '.boot-tail' ? tail : null),
      classList: {
        toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on },
        contains: (name) => (name === 'is-active' ? row._active : row._done),
      },
    }
    tail.parentNode = row
    return { key, row, tail }
  })
  const overlay = { querySelectorAll: (sel) => (sel === '.boot-step' ? rows.map((r) => r.row) : []) }
  const world = { sessions: [], fresh: new Set(), settled: {}, latestKeys: new Map() }
  const body = [
    'const L=' + JSON.stringify({ receivedKn: '已同步 {k}/{n} 个对话', receivedN: '已同步 {n} 条消息' }) + ';',
    'const tS=' + tSDecl + ';',
    'const $=(id)=>document.getElementById(id);',
    'let lr=-1;',
    'const sessionSummaries=world.sessions;',
    'const latestKeys=world.latestKeys;',
    'const tailSettled=world.settled;',
    'const noSyncIds=new Set();',
    'function titleRowsOnScreen(){return world.sessions}',
    'function rowStampOf(s){return (s&&s.stamp)||0}',
    'function tFresh(id,st){return world.fresh.has(id)?{pack:[{}]}:null}',
    extractFunction(js, 'tCan'),
    extractFunction(js, 'bootVisibleIds'),
    extractFunction(js, 'bootLatestReady'),
    extractFunction(js, 'bootLatestN'),
    extractFunction(js, 'bootReceived'),
    extractFunction(js, 'bootKn'),
    extractFunction(js, 'bootRows'),
    'const tailFailed={};let connectionMode="lan",tNet=false,bwp=false,bootListPartial=false,tListDeferred=false,tHold=false,tGate=true;const ovPendIds=[];',
    extractFunction(js, 'tStat'), extractFunction(js, 'tSyncNow'),
    extractFunction(js, 'tSay'),
    'return { tS, tSay, setLr:(v)=>{lr=v} }',
  ].join('\n')
  const clock = fakeClock()
  const api = new Function('document', 'world', 'setTimeout', 'clearTimeout', body)({ getElementById: (id) => (id === 'bootOverlay' ? overlay : null) }, world, clock.set, clock.clear)
  return { ...api, rows, world, tick: clock.tick }
}

test('主页卡固定两行：首帧两行都在、都写 —、行1亮、无 n/m、无 .bsc/data-prog、旧分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"([^>]*)><span class="boot-step-label">([^<]*)<\/span><span class="boot-tail">([^<]*)<\/span>/g)]
  assert.equal(painted.length, 2, '首帧卡面固定两行')
  assert.deepEqual(painted.map((m) => m[3]), ['同步对话列表', '同步最新消息'], '两行阶段名')
  assert.deepEqual(painted.map((m) => m[4]), ['—', '—'], '首帧两行都写占位 —')
  assert.match(painted[0][1], / is-active/, '出生只有第一行亮着')
  assert.equal(/\bis-active\b/.test(painted[1][1]), false, '第二行首帧不亮')
  for (const m of painted) {
    assert.equal(/\bhidden\b/.test(m[1]) || /\bhidden\b/.test(m[2]), false, '两行从首帧起都在，无 hidden')
    assert.equal(/data-prog|data-unit|class="bsc"/.test(m[0]), false, '两行卡不再用 n/m 计数格/进度标')
  }
  assert.equal(dom.indexOf('class="bsc"'), -1, '两行卡不再用 .bsc 计数格')
  for (const old of OLD_LABELS) assert.equal(card.indexOf(old), -1, '旧分类/旧名不得回归：' + old)
  for (const retired of ['准备对话内容', '进入主页', '整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪', '同步更早消息', '检查首屏']) {
    assert.equal(card.indexOf(retired), -1, '卡面不得出现退役文案：' + retired)
  }
  assert.equal(SHIPPED.indexOf('<div class="syn">'), -1)
  assert.equal(SHIPPED.indexOf('class="sy"'), -1)
  assert.equal(SHIPPED.indexOf('<details class="bd">'), -1)
  assert.equal('bootDetail' in TX, false)
  for (const re of [/\.syn{/, /\.sy{/, /\.bd{/]) assert.equal(re.test(css), false)
  const step = css.match(/\.boot-step{[^}]*}/)[0]
  assert.match(step, /font-size:13px/)
  assert.match(step, /padding:6px 0/)
  assert.match(css.match(/\.boot-step\.is-done \.boot-step-label{[^}]*}/)[0], /line-through/, '完成行仍有删除线、无对勾')
  assert.match(css.match(/\.boot-step:not\(\.is-active\){[^}]*}/)[0], /padding-left:22px/, '未活跃行缩进未动')
  assert.match(css.match(/\.boot-tail\{[^}]*}/)[0], /tabular-nums/, '.boot-tail 用等宽数字')
})

test('行2 计数：X=各可见会话 latestKeys 之和，只增不减；K/N 同刻推进，稳定后两行一起完成、X 冻结', () => {
  const s = cardSandbox()
  s.world.sessions.push({ sessionId: 'a', stamp: 1 }, { sessionId: 'b', stamp: 1 })
  s.world.latestKeys.set('a', new Set(['a:u:1', 'a:u:2']))
  s.world.latestKeys.set('b', new Set(['b:u:1']))
  s.tS.on = 1
  s.setLr(-1)
  s.tSay()
  assert.equal(s.rows[0].tail.textContent, '—', '名单未落地行1写占位')
  assert.equal(s.rows[0].row._active, true, '行1亮着')
  assert.equal(s.rows[1].tail.textContent, '—', '行2未开始写占位')
  assert.equal(s.rows[1].row._active, false, '名单未落地前行2不亮')
  s.setLr(1)
  s.tSay()
  assert.equal(s.rows[0].tail.textContent, KNL(0, 2), '行1报 K/N，K 从 0 起')
  assert.equal(s.rows[0].row._active, true, '行1进行中')
  assert.equal(s.rows[0].row._done, false, '行1不早于行2完成')
  assert.equal(s.rows[1].tail.textContent, '已同步 3 条消息', '行2实时 X=2+1')
  assert.equal(s.rows[1].row._done, false, '还有会话未就绪，行2未完成')
  assert.equal(s.rows[1].row._active, true, '两行同刻 active')
  s.world.latestKeys.get('b').add('b:u:2')
  s.tSay()
  assert.equal(s.rows[1].tail.textContent, '已同步 4 条消息', 'X 只增不减')
  s.world.fresh.add('a')
  s.world.settled.b = 1
  s.tSay()
  assert.equal(s.rows[0].tail.textContent, KNL(2, 2), 'K 涨到 N')
  assert.equal(s.rows[1].row._done, false, '刚齐不稳定不立即承诺完成')
  assert.equal(s.rows[1].row._active, true, '确认窗口内仍是 active 行')
  s.tick(349)
  assert.equal(s.rows[1].row._done, false, '349ms 仍未定稿')
  s.tick(1)
  assert.equal(s.rows[1].row._done, true, '每个可见行就绪稳定 350ms 后行2完成')
  assert.equal(s.rows[0].row._done, true, '行1与行2同时完成')
  assert.equal(s.rows[0].row._active, false, '完成后行1离 active')
  assert.equal(s.rows[1].row._active, false, '完成即离 active，不重播转圈')
  assert.equal(s.rows[1].tail.textContent, '已同步 4 条消息', '完成时 X 冻结')
  assert.equal(s.rows[0].tail.textContent, KNL(2, 2), '完成写 N/N')
  s.world.latestKeys.get('a').add('a:u:3')
  s.tSay()
  assert.equal(s.rows[1].row._done, true, '完成后不回 active')
  assert.equal(s.rows[1].tail.textContent, '已同步 4 条消息', '完成后 X 不再变')
  assert.equal(s.rows[0].tail.textContent, KNL(2, 2), '完成后 N/N 不回退')
})

test('放行统一判据：两行真实完成（稳定定稿）才 dwell 350ms；gD 到点复核当前门，不再有阶梯/bootFull 旁路', () => {
  assert.equal(js.indexOf('bootFull'), -1, 'bootFull 记账门已撤')
  assert.ok(js.indexOf('const gR=()=>visibleRowsReady();') >= 0, 'gR 就是统一就绪判据')
  assert.ok(js.indexOf('function visibleRowsReady(){return tSyncNow().all}') >= 0, 'visibleRowsReady 直接读同一份 tSyncNow().all')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /if\(!bootOv\|\|bootOv\.hidden\|\|!tS\.row2Done\|\|!visibleRowsReady\(\)\)return;/, 'gP 只认当前真实全成且行2已定稿')
  assert.equal(gP.indexOf('bootFull'), -1, 'gP 不再要求行内记账满')
  assert.ok(gP.indexOf('tSay()') >= 0, '放行前 tSay 确保完成帧')
  assert.ok(gP.indexOf("gD(ovTG||'settle')") >= 0, '收尾走统一 gD')
  assert.match(gP, /\},350\)/, '完成后约 350ms dwell 再收')
  assert.ok(gP.indexOf('!tS.row2Done||!visibleRowsReady()') >= 0, '350ms 到点先复核，回退则 tSay 且不收卡')
  assert.equal(gP.indexOf('settleLast'), -1, '不再等阶梯末行')
  assert.equal(gP.indexOf('ovLadder'), -1, '阶梯旁路已撤')
  assert.ok(js.indexOf('const gD=trigger=>{if(!bootOv||bootOv.hidden||!tS.row2Done||!visibleRowsReady())return;') >= 0, 'gD 收卡前以当前真实门复核')
  assert.equal(js.indexOf('ovLadder'), -1, '整个冷启动卡不再引用 ladder')
  assert.ok(js.indexOf('if(gR()){gP();return}') >= 0, 'gL 见 gR 即 gP')
  assert.ok(js.indexOf('if(gR()){tSay();gP();return}') >= 0, 'gKick 见 gR 先 tSay 再 gP')
  assert.ok(js.indexOf('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);') >= 0, 'fill 在飞只在 gR 未成立时短拍等')
  assert.equal(js.indexOf('await tIdle();'), -1, '不再无条件等 fill 全结束')
  assert.ok(js.indexOf('if(warm&&gR()){gP()}else{void gL()}') >= 0, '暖开也走 gP')
  assert.ok(js.indexOf('if(typeof tS!==\'undefined\')tS.on=0;bootOv.hidden=true;') >= 0, 'gD 收卡清 tS.on')
})

test('bootNote 只留中性一句，不再写第二个分母', () => {
  assert.ok(js.indexOf('note.textContent=L.slowSyncing') >= 0 || js.indexOf('note.textContent=L.enterPocket') >= 0, '等待档只写中性文案')
  assert.equal(js.indexOf("L.syncingMessages+' '+String(oProg.num)"), -1, '无外部进度拼接')
  assert.equal(js.indexOf('oNote(blk)'), -1, '无 oNote 第二口径')
  assert.equal(js.indexOf('oProg.num'), -1, '无 oProg 第二账本')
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
    const cell = { textContent: spec.start || '', dataset: { unit: spec.unit || '', ...(spec.prog ? { prog: '1' } : {}) }, _final: false, _scan: null }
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
  const body = [
    'var ovPendIds=[],tHold=false,tSeq=0,tGate=false,lr=-1;',
    'function tMode(){}function tReset(){}function tFail(){}function tHoldOn(){}function tTerm(){return false}',
    'const tJobs=new Set();function tIdle(){return Promise.resolve()}',
    'function tStat(){return {v:0,f:0,e:0,m:1,x:0,tunnel:false}}function ensureLandingRows(){return false}',
    'function tSyncNow(){return {s:tStat(),listed:false,all:false}}',
    'const latestKeys=new Map();const tailSettled={};const noSyncIds=new Set();',
    'function titleRowsOnScreen(){return []}function rowStampOf(){return 0}function tFresh(){return null}',
    'var navigator={sendBeacon(){return true}};',
    'const tS=' + tSDecl + ';tS.on=1;',
    extractFunction(js, 'bootVisibleIds'),
    extractFunction(js, 'bootLatestReady'),
    extractFunction(js, 'bootLatestN'),
    extractFunction(js, 'bootReceived'),
    extractFunction(js, 'bootKn'),
    extractFunction(js, 'bootRows'),
    tSaySrc + ';',
    cardSource(),
    'return {ovFail,ovSettle,gKick,gD,tS,tSay}',
  ].join('\n')
  const make = new Function('$', 'setTimeout', 'clearTimeout', 'sessionStorage', 'document', 'workspaces', 'sessionSummaries', 'window', 'takeHandoffBoot', 'cachedBoot', 'requestVisibleTails', 'showError', 'RPC_TIMEOUT_MS', 'startListPoll', 'L', 'visibleRowsReady', 'bootListPartial', 'handoffBoot', 'fillListFromServer', body)
  const api = make($, setTimeoutStub, clearTimeoutStub, sessionStorage, documentStub, new Array(4).fill({}), new Array(4).fill({ botName: 'x' }), { __POCKET_BOOT__: { stageSummary: SUMMARY }, addEventListener() {} }, () => null, null, () => new Promise(() => {}), (id, err) => { const el = documentStub.getElementById(id); if (el) el.textContent = String((err && err.message) || '') }, Number((SHIPPED.match(/RPC_TIMEOUT_MS=(\d+)/) || [])[1]) || 12000, () => {}, pageLabels(), () => false, false, null, () => Promise.resolve())
  return { ...api, tick, stop: () => timers.clear(), overlay, bootNote, listError, rows: slots }
}

test('M7 没有人为等待上限：列表 15 秒不回，卡不收也不报错，等数据真回来才收', () => {
  const h = bootHarness()
  try {
    assert.equal(h.overlay.hidden, false, '露过卡才有收卡这回事')
    void h.ovSettle()
    h.tick(15000)
    assert.equal(h.overlay.hidden, false, '15 秒没回也不许收卡')
    assert.equal(SHIPPED.indexOf('BOOT_OVERLAY_MAX_MS'), -1, '没有人为上界常量')
    assert.equal(SHIPPED.indexOf('ovWatchdog'), -1, '没有到点闭卡的看门狗')
  } finally { h.stop() }
})

test('M6 遮罩吃点击：冷启动 #bootOverlay 与会话内 #syncOverlay 都挡住下面交互', () => {
  assert.equal(/#bootOverlay\{[^}]*pointer-events:none/.test(SHIPPED), false, '冷启动遮罩必须接住点击，不得 pointer-events:none')
  assert.ok(/#bootOverlay\{[^}]*touch-action:none/.test(SHIPPED), '冷启动遮罩禁触摸滚动')
  assert.equal(/#syncOverlay\{[^}]*pointer-events:none/.test(SHIPPED), false, '会话内同步遮罩同样挡住下面交互')
  assert.equal(/\.switch-overlay\{[^}]*pointer-events:none/.test(SHIPPED), false, '统一遮罩基类不得关指针事件')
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

test('两行同刻点亮：名单落地后两行都 active、行1 报实时 K/N；两行都就绪稳定后一起 done，未就绪不预跳', () => {
  const s = cardSandbox()
  s.world.sessions.push({ sessionId: 'a', stamp: 1 }, { sessionId: 'b', stamp: 2 })
  s.tS.on = 1
  const snaps = []
  const snap = () => snaps.push({ list: s.rows[0].row._active, latest: s.rows[1].row._active, latestDone: s.rows[1].row._done, listDone: s.rows[0].row._done, listText: s.rows[0].tail.textContent })
  s.setLr(-1); s.tSay(); snap()
  s.setLr(1); s.tSay(); snap()
  s.world.fresh.add('a'); s.world.fresh.add('b'); s.tSay(); snap()
  assert.equal(snaps[0].list, true, '首帧行1亮')
  assert.equal(snaps[0].latest, false, '名单未落地前行2不亮')
  assert.equal(snaps[0].listDone, false, '名单未落地行1不划完成')
  assert.equal(snaps[1].listDone, false, '名单落地后行1仍在进行中')
  assert.equal(snaps[1].latest, true, '名单落地即点亮行2，两行同刻 active')
  assert.equal(snaps[1].listText, KNL(0, 2), 'K 从 0 起、N 冻结为 2')
  assert.equal(snaps[2].latestDone, false, '刚齐不立即承诺完成')
  assert.equal(snaps[2].listText, KNL(2, 2), 'K 涨到 N')
  s.tick(350); s.tSay(); snap()
  assert.equal(snaps[3].latestDone, true, '两会话都就绪并稳定后两行一起完成')
  assert.equal(snaps[3].listDone, true, '行1同时完成，不再逐行点亮')
  assert.equal(snaps[3].latest, false, '完成后行2不再亮')
  assert.equal(snaps[3].list, false, '完成后行1不再亮')
  assert.equal(snaps[3].listText, KNL(2, 2), '完成写 N/N')
})

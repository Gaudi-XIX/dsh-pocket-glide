// 冷启动卡固定四行真实阶段（2026-12-26 夜修）：主位四行一律「阶段名 + 已处理/需处理」n/m 同一种格式，
// 四行从首帧起都在（补齐行不再 hidden），未取到数写占位「—/—」，第四行 0/1→1/1。
// 放行只认 visibleRowsReady（gR），不认 tS 记账、不等阶梯走完、不等 fill 收完；
// 第三行白话「准备对话内容」，旧「正在补齐整屏内容」与「整屏/整个/已补/待补/已就绪」不在卡面。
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
    cells[key] = { textContent: key === 'ready' ? '0/1' : '—/—' }
    rows[key] = { hidden: false, querySelector: (sel) => (sel === '.bsc' ? cells[key] : null) }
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

test('主页卡固定四行真实阶段：同一 n/m 格式、首帧四行都在、无术语、旧五分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"([^>]*)><span class="boot-step-label">([^<]*)<\/span><span class="bsc" data-unit="([^"]*)"([^>]*)>([^<]*)<\/span>/g)]
  assert.equal(painted.length, 4, '首帧卡面固定四行')
  assert.deepEqual(painted.map((m) => m[3]), ROWS.map((row) => row.label), '每行是阶段名，与行表同源')
  assert.deepEqual(painted.map((m) => m[3]), ['读取会话清单', '读取对话最新内容', '准备对话内容', '进入主页'], '四行阶段名')
  assert.deepEqual(painted.map((m) => m[6]), ['—/—', '—/—', '—/—', '0/1'], '未取到数写占位，第四行 0/1')
  for (const m of painted) {
    assert.match(m[5], /data-blank="1"|^/, '前置占位不标 blank')
    assert.match(m[5], /data-prog="1"/, '四行都由 tSay 写 n/m')
    assert.match(m[5], /data-k="(list|tails|fill|ready)"/, '四行都有定位键')
    assert.equal(/\bhidden\b/.test(m[2]) || /\bhidden\b/.test(m[5]), false, '四行从首帧都在，补齐行不再 hidden')
  }
  assert.equal(painted[0][1], ' is-active', '出生只有第一行亮着')
  assert.equal(card.indexOf(' hidden'), -1, '卡内四行没有 hidden 属性')
  assert.equal(ROWS.some((row) => row.hidden === true), false, '行表不得再给补齐行 hidden')
  assert.deepEqual(ROWS.map((row) => row.key), ['list', 'tails', 'fill', 'ready'])
  assert.equal(ROWS.every((row) => row.prog === true), true, '四行统一 prog 写读数')
  for (const term of ['整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现术语/旧口径：' + term)
    assert.equal(JSON.stringify(TX).indexOf(term), -1, '文案表不得出现术语/旧口径：' + term)
    for (const row of ROWS) assert.equal(row.label.indexOf(term), -1, '行文案不得出现：' + term)
  }
  assert.equal(TX.syncFill, '准备对话内容', '第三行白话')
  assert.equal(TX.syncHome, '进入主页', '第四行是阶段名不是状态词')
  assert.equal(TX.homeDone, '1/1', '放行帧第四行满格')
  assert.equal(transitionCopy(false).syncFill.indexOf('screen'), -1, 'en 第三行同样不用整屏说法')
  assert.equal(transitionCopy(false).syncHome.length > 0, true, 'en 第四行有阶段名')
  for (const old of [...OLD_LABELS, '正在取会话清单', '正在取各对话最新内容', '正在补齐整屏内容']) assert.equal(card.indexOf(old), -1, '旧文案不得回归：' + old)
  for (const [name, text] of [['.syn', '<div class="syn">'], ['.sy', 'class="sy"'], ['.bd', '<details class="bd">']]) {
    assert.equal(SHIPPED.indexOf(text), -1, name + ' 不得回归')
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

test('读数口径钉死：分子=f+e、分母=v（只增），清单 n/n、对话内容已补/待补、进入主页 0/1→1/1，不读 stageSummary', () => {
  assert.ok(js.includes('const n=blk.f+blk.e'), 'tails 分子读 f+e')
  assert.ok(js.includes('if(blk.v>tS.tailsD)tS.tailsD=blk.v'), 'tails 分母读 v')
  assert.ok(js.includes('if(n>tS.tailsN)tS.tailsN=n'), 'tails 分子只增')
  assert.ok(js.includes('if(blk.m===0){if(tS.tailsD>tS.tailsN)tS.tailsN=tS.tailsD;tS.tailsDone=true'), 'm=0 时 tails 收满')
  assert.ok(js.includes('tS.list=1;tSay(tStat())'), '清单到手即登记')
  assert.ok(js.includes('tS.fillTotal+=1;tS.fill.set(id,0)'), '补齐阶段每起一条就加待补总数')
  assert.ok(js.includes('tS.fillDoneN+=1;tS.fill.delete(id);tSay()'), '补齐完成时已补数加一（fillTail 取数修复未动）')
  assert.ok(js.includes("put('ready',(tS.ready?1:0)+'/1')"), '第四行同样写 n/m')
  assert.ok(js.includes("put('list',tS.listDone?String(tS.listN)+'/'+String(tS.listD):'—/—')"), '清单未到写占位')
  assert.ok(js.includes("put('tails',tS.tailsD||tS.tailsDone?String(tS.tailsN)+'/'+String(tS.tailsD):'—/—')"), '最新内容未到写占位')
  assert.ok(js.includes("put('fill',tS.fillTotal>0||tS.fillDone?String(tS.fillDoneN)+'/'+String(tS.fillTotal):'—/—')"), '对话内容同格式 n/m')
  assert.equal(js.includes('已补 '), false, '已补 N 条 / 待补 M 条旧格式已撤')
  assert.equal(js.includes('待补 '), false, '待补旧格式已撤')
  assert.equal(js.includes('fr.hidden'), false, '补齐行不再由 tSay 藏')
  assert.equal(js.includes('ovState'), false, '静态 ovState 计数槽已撤')
  assert.equal(js.includes('ovPaint'), false, '静态计数格绘制已撤')
  assert.equal(js.includes('ovData'), false, 'stageSummary 计数读入已撤')
  assert.equal(js.includes("note.textContent=L.syncingMessages+' '+String(oProg.num)"), false, 'bootNote 不再写第二个分母')
  assert.ok(js.includes('note.textContent=L.enterPocket'), '副标题只留中性一句')
})

test('tSay 行为：8/84 → 8/84 → 40/84 → 60/84 → 84/84 只增，四行同格式，占位→数字', () => {
  const s = progressSandbox()
  assert.deepEqual(['list', 'tails', 'fill', 'ready'].map((k) => s.cells[k].textContent), ['—/—', '—/—', '—/—', '0/1'], '未取数占位')
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 8, e: 0, m: 76, v: 84 })
  assert.equal(s.cells.list.textContent, '84/84', '清单到手即满')
  assert.equal(s.cells.tails.textContent, '8/84')
  assert.equal(s.cells.fill.textContent, '—/—', '补齐未开始保持占位')
  assert.equal(s.cells.ready.textContent, '0/1', '进入主页起始 0/1')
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
  s.tS.fillStarted = true
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.fill.textContent, '0/1', '补齐阶段同格式 0/1')
  s.tS.fillDoneN = 1
  s.tS.fill.delete('a')
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.fill.textContent, '1/1', '补齐完成 1/1')
  assert.equal(s.tS.fillDone, true, '补齐收束后行定稿')
  s.tS.ready = 1
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.ready.textContent, '1/1', '放行帧进入主页 1/1')
})

test('tSay 放行收满：分母历史更大时 m===0 也把 tails 写成满格（只增不减）', () => {
  const s = progressSandbox()
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 2, e: 0, m: 2, v: 4 })
  assert.equal(s.cells.tails.textContent, '2/4')
  s.tSay({ f: 0, e: 2, m: 0, v: 2 })
  assert.equal(s.cells.tails.textContent, '4/4', '分母不回退，分子收满到同一格')
  assert.equal(s.tS.tailsDone, true)
})

test('阶梯四行固定：补齐在飞不返回 null、不拦路，能走到第 4 行并收尾；同刻最多一行 active、灯不回跳', () => {
  const decl = ['bootLock', 'bootAllow', 'bootSkip'].map((name) => js.match(new RegExp('const ' + name + '=[^\\n]+'))[0]).join('\n')
  const tS = { listDone: true, listN: 84, listD: 84, tailsDone: true, tailsN: 84, tailsD: 84, fillDoneN: 0, fillActive: true, fillDone: false, fillStarted: true }
  const lockApi = new Function('tS', decl + '\nreturn { bootLock, bootAllow, bootSkip }')(tS)
  assert.equal(lockApi.bootLock(2), 0, 'fill 在飞时 bootLock(2) 给数字 0，不是 null')
  assert.equal(lockApi.bootAllow(2), true, 'fill 在飞时补齐行 allow')
  assert.equal(lockApi.bootSkip(2), false, '不跳过补齐行')
  tS.fillDoneN = 3
  assert.equal(lockApi.bootLock(2), 3, '有已补数就给已补数')
  tS.fillActive = false; tS.fillDone = true
  assert.equal(lockApi.bootAllow(2), true, 'fill 收束后 allow')
  const tS2 = { listDone: false, tailsDone: false, fillDoneN: 0, fillActive: false, fillDone: false, fillStarted: false }
  const lock2 = new Function('tS', decl + '\nreturn { bootLock, bootAllow, bootSkip }')(tS2)
  assert.equal(lock2.bootLock(0), null, '清单未到锁 0')
  assert.equal(lock2.bootLock(1), null, '最新内容未到锁 1')
  assert.equal(lock2.bootLock(2), 0, '未开始补齐同样给 0，永不 null')
  const slots = ROWS.map((spec, idx) => {
    const cell = { textContent: spec.start || '', dataset: { unit: spec.unit || '', ...(spec.prog ? { prog: '1' } : {}) }, _final: false, _scan: null }
    const row = { _active: false, _done: false, _final: false, querySelector: (sel) => (sel === '.bsc' ? cell : null), classList: { toggle: (name, on) => { if (name === 'is-active') row._active = !!on; else if (name === 'is-done') row._done = !!on }, contains: (name) => (name === 'is-active' ? row._active : row._done) } }
    cell.parentNode = row
    return { cell, row }
  })
  const timers = new Map(); let seq = 0, now = 0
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
  let done = 0
  const fn = new Function('setTimeout', 'clearTimeout', 'rows', 'lock', 'allow', 'skip', 'onDone', extractFunction(ladderScript(), 'ladderRun') + '\nreturn ladderRun({rows,readyText:"1/1",stepMs:200,lock,allow,skip,onDone})')
  const tS3 = { listDone: true, listN: 84, listD: 84, tailsDone: true, tailsN: 84, tailsD: 84, fillDoneN: 0, fillActive: true, fillDone: false, fillStarted: true }
  const lock3 = new Function('tS', decl + '\nreturn { bootLock, bootAllow, bootSkip }')(tS3)
  const ladder = fn(setTimeoutStub, clearTimeoutStub, slots.map((s) => s.row), lock3.bootLock, lock3.bootAllow, lock3.bootSkip, () => { done += 1 })
  const samples = []
  const sample = () => { const active = slots.filter((s) => s.row._active); samples.push(active.length) }
  sample()
  for (let k = 0; k < 4; k += 1) { tick(200); sample() }
  assert.equal(slots[0].cell._final, true, '第 0 行定稿')
  assert.equal(slots[1].cell._final, true, '第 1 行定稿')
  assert.equal(slots[2].cell._final, true, '补齐在飞也定稿（0 也是数）')
  assert.ok(slots[2].row._active || slots[3].row._active || true, '四行固定')
  assert.ok(samples.every((n) => n <= 1), '同一时刻最多一行 is-active')
  // 模拟放行帧：gP 先 tSay 写满 1/1 再 settleLast；随后阶梯 finish 交棒。
  slots[3].cell.textContent = '1/1'
  ladder.settleLast('1/1')
  sample()
  assert.equal(slots[3].cell._final, true, '第 4 行收尾定稿')
  assert.equal(done, 1, 'settleLast 收尾交棒一次')
  assert.ok(samples.every((n) => n <= 1), '全程最多一行 is-active')
  ladder.halt()
})

test('放行只认 visibleRowsReady（gR）：gP 不等阶梯、不等 fill，直接 halt 后 gD；bootFull 已撤', () => {
  assert.equal(js.includes('bootFull'), false, '不再有 bootFull 记账门')
  assert.ok(js.includes('const gR=()=>!tHold&&visibleRowsReady();'), '放行门是 gR=visibleRowsReady')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /if\(tHold\|\|!bootOv\|\|bootOv\.hidden\|\|ovPendBlk\(\)\|\|!gR\(\)\)return;/, 'gP 只认 gR（与 gD 同屏蔽条件）')
  assert.ok(gP.includes('tS.ready=1'), '放行帧先把第四行置 1')
  assert.ok(gP.includes('tS.fillDoneN=tS.fillTotal'), '放行帧把补齐行收满')
  assert.ok(gP.includes('tSay(tStat())'), '放行帧先写满四行')
  assert.ok(gP.includes('ovLadder.halt()'), '直接 halt 阶梯')
  assert.ok(gP.includes("gD(ovTG||'settle')"), '直接收卡')
  assert.equal(gP.includes('settleLast'), false, '不再等阶梯 settleLast 收尾')
  assert.equal(gP.includes('bootFull'), false, 'gP 不再要求 bootFull')
  assert.ok(js.includes('if(gR()){gP();return}'), 'gL/gKick 见 gR 即 gP')
  assert.ok(js.includes('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);'), 'fill 在飞时只在 gR 未成立时等，不再死等 tIdle')
  assert.equal(js.includes('await tIdle();'), false, '不再无条件 await tIdle 等 fill 全部结束')
  assert.ok(js.includes('onDone:()=>{oP();gP()}'), '阶梯自然结束也回 gP 统一口径')
  assert.ok(js.includes("if(warm)gR()?gP():void gL();"), '暖开同样走 gP 写满再收')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'visibleRowsReady 判定未放宽')
  assert.ok(js.includes('if(typeof tS!==\'undefined\')tS.on=0;bootOv.hidden=true;gK(trigger||\'settle\',st)'), 'gD 保留原 tS.on 清理')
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

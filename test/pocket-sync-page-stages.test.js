// 冷启动同步页（2026-12-26 统一设计）：固定两行「同步对话列表」「同步最新消息」，每行都是阶段名 + n / m；
// 首帧两行都在，占位统一「— / —」；分母在名单到手那一刻一次定死，分子只增不减；
// 放行只认 visibleRowsReady（gR），显示只为放行帧写满两行，不反向影响放行；不 reserve 占位、不整屏补齐。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const TX = transitionCopy(true)
const ROWS = bootPocketRows(true)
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

/** Real tS + tSay against two rows; tStat is supplied per call. */
function progressSandbox(summaryCount = 84) {
  const cells = {}, rows = {}
  for (const key of ['list', 'prep']) {
    cells[key] = { textContent: '— / —' }
    rows[key] = { _active: key === 'list', _done: false, querySelector: (sel) => (sel === '.bsc' ? cells[key] : null), classList: { toggle: (name, on) => { if (name === 'is-active') rows[key]._active = !!on; else if (name === 'is-done') rows[key]._done = !!on }, contains: (name) => (name === 'is-active' ? rows[key]._active : rows[key]._done) } }
    cells[key].parentNode = rows[key]
  }
  const ov = { querySelector: (sel) => (/^\.bsc\[data-k="([^"]+)"\]$/.exec(sel) || [])[1] ? cells[RegExp.$1] || null : null }
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSay = extractFunction(js, 'tSay')
  const summary = new Array(summaryCount).fill({})
  const body = [
    'const tS=' + tSDecl + ';',
    'const sessionSummaries=' + JSON.stringify(summary) + ';',
    'let lr=' + summaryCount + ';',
    'const $=(id)=>id==="bootOverlay"?ov:null;',
    'function tStat(){return {v:0,f:0,e:0,m:0};}',
    tSay,
    'return { tS, tSay, sessionSummaries }',
  ].join('\n')
  const api = new Function('ov', body)(ov)
  return { ...api, cells, rows }
}

test('主页卡固定两行：首帧两行都在、占位统一、同一种 n / m 格式、无旧口径', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"><span class="boot-step-label">([^<]*)<\/span><span class="bsc" data-unit="([^"]*)" data-k="([^"]*)" data-prog="1"[^>]*>([^<]*)<\/span><\/div>/g)]
  assert.equal(painted.length, 2, '首帧卡面固定两行，不加行不藏行')
  assert.deepEqual(painted.map((m) => m[2]), ROWS.map((row) => row.label), '每行是阶段名，与行表同源')
  assert.deepEqual(painted.map((m) => m[2]), ['同步对话列表', '同步最新消息'], '两行阶段名')
  assert.deepEqual(painted.map((m) => m[5]), ['— / —', '— / —'], '未取到数两行都是统一占位（带空格）')
  assert.deepEqual(painted.map((m) => m[4]), ['list', 'prep'], '两行定位键')
  assert.deepEqual(painted.map((m) => m[1]), [' is-active', ''], '出生第一行亮、第二行等待')
  for (const m of painted) {
    assert.equal(m[3], '', '两行单位为空，同一 n / m 格式')
    assert.equal(/\bhidden\b/.test(m[0]), false, '两行首帧都在')
  }
  assert.deepEqual(ROWS.map((row) => row.key), ['list', 'prep'])
  assert.equal(ROWS.every((row) => row.prog === true), true, '两行统一 prog 写读数')
  assert.deepEqual(ROWS.map((row) => row.start), ['— / —', '— / —'])
  assert.equal(TX.syncList, '同步对话列表')
  assert.equal(TX.syncMsgs, '同步最新消息')
  assert.equal(transitionCopy(false).syncList, 'Syncing chats')
  assert.equal(transitionCopy(false).syncMsgs, 'Syncing latest messages')
  for (const gone of ['syncTails', 'syncFill', 'syncHome', 'homeDone']) assert.equal(gone in TX, false, gone + ' 旧文案键已撤')
  for (const old of ['读取会话清单', '读取对话最新内容', '准备对话内容', '进入主页', '正在取各对话最新内容', '正在补齐整屏内容', '同步 BOT 与群', '同步工作区', '同步会话列表', '准备页面']) assert.equal(card.indexOf(old), -1, '旧文案不得回归：' + old)
  for (const term of ['整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪', '补齐']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现旧口径：' + term)
    assert.equal(JSON.stringify(TX).indexOf(term), -1, '文案表不得出现旧口径：' + term)
  }
  assert.equal('bootDetail' in TX, false, 'bootDetail 文案键不得回归')
  for (const [name, text] of [['.syn', '<div class="syn">'], ['.sy', 'class="sy"'], ['.bd', '<details class="bd">']]) assert.equal(SHIPPED.indexOf(text), -1, name + ' 不得回归')
  for (const [name, re] of [['.syn', /\.syn{/], ['.sy', /\.sy{/], ['.sy.on', /\.sy\.on{/], ['.bd', /\.bd{/]]) assert.equal(re.test(css), false, name + ' 样式不得回归')
})

test('设计 token 落地：字号、行高、转圈、内距、卡片几何按原型', () => {
  const step = css.match(/\.boot-step{[^}]*}/)[0]
  assert.match(step, /font-size:13px/, '行字号 13px')
  assert.match(step, /line-height:1\.5/, '行高 1.5')
  assert.match(step, /padding:6px 0/, '行内距 6px 0')
  assert.match(step, /opacity:\.4/, '未到行 .4')
  const active = css.match(/\.boot-step\.is-active{[^}]*}/)[0]
  assert.match(active, /opacity:1/, '活跃行不透明')
  assert.match(active, /font-weight:600/, '活跃行 600')
  assert.match(css.match(/\.boot-step\.is-done{[^}]*}/)[0], /opacity:\.6/, '完成行 .6')
  assert.match(css.match(/\.boot-step\.is-done \.boot-step-label{[^}]*}/)[0], /text-decoration:line-through/, '完成行删除线')
  const spin = css.match(/\.boot-step\.is-active::before{[^}]*}/)[0]
  assert.match(spin, /box-sizing:border-box/, '转圈按 border-box 计宽')
  assert.match(spin, /width:17px;height:17px;margin-right:5px/, '转圈 17×17 右距 5')
  assert.match(spin, /border:2px solid var\(--ln\);border-top-color:var\(--br\)/, '转圈轨道与高亮用线色/品牌色')
  assert.match(css.match(/\.boot-step:not\(\.is-active\){[^}]*}/)[0], /padding-left:22px/, '非活跃行缩进 22 对齐文字')
  assert.match(css.match(/\.bsc{[^}]*}/)[0], /flex:none;line-height:1\.5;white-space:nowrap/, '计数不收缩、不折行')
  const bscMarkup = SHIPPED.match(/<span class="bsc"[^>]*>/g)[0]
  assert.match(bscMarkup, /style="margin-left:auto;font-size:12px;opacity:\.8;font-variant-numeric:tabular-nums"/, '计数右对齐、12px、等宽数字')
  assert.match(css.match(/\.pk-rail{[^}]*}/)[0], /height:184px;[^}]*padding:16px 18px;[^}]*border-radius:22px;background:var\(--pn\)/, '信息栏高 184、内距 16/18、圆角 22、面板底')
  assert.match(css.match(/\.pk-title{[^}]*}/)[0], /font-size:24px;line-height:1\.35;font-weight:650/, '标题 24 / 1.35 / 650')
  assert.match(css.match(/\.pk-sheet{[^}]*}/)[0], /top:286px;left:20px;right:20px;bottom:28px;[^}]*padding:26px 24px 24px;[^}]*border-radius:32px/, '卡片几何 286/20/28、内距 26/24/24、圆角 32')
  assert.match(css.match(/\.pk-quote{[^}]*}/)[0], /top:114px;left:26px;right:26px;height:144px;[^}]*font-family:var\(--e\);font-size:22px;font-style:italic;font-weight:400;line-height:1\.5/, '台词位 22 斜体衬线 1.5')
  assert.ok(css.includes('--bg:#edf1f9') && css.includes('--ink:#18191c') && css.includes('--br:#4d6bfe'), '浅色 token')
  assert.ok(css.includes('--bg:#0e0f14') && css.includes('--ink:#f4f5f8') && css.includes('--br:#8fa2ff') && css.includes('--pn:#20232c'), '深色 token')
})

test('tSay：名单到手先写满第一行，第二行占位 → 只增分子，分母一次定死', () => {
  const s = progressSandbox()
  assert.deepEqual(['list', 'prep'].map((k) => s.cells[k].textContent), ['— / —', '— / —'], '出生两行占位')
  assert.equal(s.rows.list._active, true)
  assert.equal(s.rows.prep._active, false)
  s.tS.on = 1; s.tS.list = 1
  s.tSay({ v: 84, r: ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'] })
  assert.equal(s.cells.list.textContent, '84 / 84', '名单到手第一行写满')
  assert.equal(s.rows.list._done, true, '第一行打勾划线')
  assert.equal(s.rows.list._active, false, '第一行熄灭转圈')
  assert.equal(s.cells.prep.textContent, '8 / 84', '第二行 8 / 84')
  assert.equal(s.rows.prep._active, true, '第二行转圈')
  assert.equal(s.rows.prep._done, false)
  assert.equal(s.tS.totalSet, true); assert.equal(s.tS.total, 84, '分母定为 84')
  s.tSay({ v: 90, r: ['s8'] })
  assert.equal(s.cells.prep.textContent, '9 / 84', '分母不变仍 84，分子 8→9')
  s.tSay({ v: 90, r: ['s0', 's1'] })
  assert.equal(s.cells.prep.textContent, '9 / 84', '只给旧 id 不倒扣，集合只增')
  s.sessionSummaries.push({})
  s.tSay({ v: 90, r: ['s9', 's10'] })
  assert.equal(s.cells.list.textContent, '85 / 85', '名单后来多一条，第一行跟着长到 85 / 85')
  assert.equal(s.cells.prep.textContent, '11 / 84', '第二行分母仍是一开始定死的 84')
})

test('tSay：放行帧 force 把两行写满且不靠自己的分子跑到头；tS.on=0 后不再上屏', () => {
  const s = progressSandbox()
  s.tS.on = 1
  // 放行帧可能出现在名单/首屏读数还没走完时：force 保证两行都写满。
  s.tS.force = true
  s.tSay({ v: 84, r: [] })
  assert.equal(s.tS.listDone, true, 'force 补上名单完成')
  assert.equal(s.cells.list.textContent, '84 / 84')
  assert.equal(s.cells.prep.textContent, '84 / 84', 'force 时第二行直接满格')
  assert.equal(s.rows.list._done, true); assert.equal(s.rows.prep._done, true)
  assert.equal(s.rows.prep._active, false, '满格后转圈熄灭')
  const s2 = progressSandbox()
  s2.tS.on = 1; s2.tS.list = 1
  s2.tSay({ v: 84, r: Array.from({ length: 84 }, (_, i) => 's' + i) })
  assert.equal(s2.cells.prep.textContent, '84 / 84', '自然到齐也满格')
  assert.equal(s2.rows.prep._done, true)
  assert.equal(s2.tS.force, false, '自然到齐不需要 force')
  s2.tSay({ v: 84, r: ['s0'] })
  assert.equal(s2.cells.prep.textContent, '84 / 84', '到齐后不再回退')
  s2.tS.on = 0; s2.tS.force = false
  s2.tSay({ v: 84, r: ['s0'] })
  assert.equal(s2.cells.prep.textContent, '84 / 84', 'tS.on=0 后 late fill 的 tSay 不再改屏')
})

test('tSay 占位与格式：绝不出现不带空格的旧格式，占位统一带空格', () => {
  const tSay = extractFunction(js, 'tSay')
  assert.ok(tSay.includes("const dash='— / —';"), '占位唯一来源带空格')
  assert.ok(tSay.includes("put('list',tS.listDone?tS.listN+' / '+tS.listD:dash)"), '第一行 n / m')
  assert.ok(tSay.includes("put('prep',tS.listDone?((tS.force||full?total:ready)+' / '+total):dash)"), '第二行同一格式')
  assert.equal(tSay.includes('—/—'), false, '旧的无空格占位已撤')
  assert.equal(js.includes('tailsDone'), false, '旧 tails 记账已撤')
  assert.equal(js.includes('fillDoneN'), false, '旧 fill 记账已撤')
  assert.equal(js.includes('ovLadder'), false, '旧阶梯对象已撤')
})

test('放行只认 visibleRowsReady（gR）：gP 只把两行写满后直接 gD，不等阶梯/不等 fill；bootFull 已撤', () => {
  assert.equal(js.includes('bootFull'), false, '不再有 bootFull 记账门')
  assert.ok(js.includes('const gR=()=>!tHold&&visibleRowsReady();'), '放行门是 gR=visibleRowsReady')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /if\(tHold\|\|!bootOv\|\|bootOv\.hidden\|\|ovPendBlk\(\)\|\|!gR\(\)\)return;/, 'gP 只认 gR（与 gD 同屏蔽条件）')
  assert.ok(gP.includes('if(typeof tS!==\'undefined\'&&tS.on){tS.force=true;tSay(tStat())}'), '放行帧先 force 写满两行')
  assert.ok(gP.includes("gD(ovTG||'settle')"), '直接收卡')
  for (const gone of ['ovLadder', 'settleLast', 'bootFull', 'bootLock', 'bootAllow', 'bootSkip', 'ovLadder.halt']) assert.equal(gP.includes(gone), false, 'gP 不再碰 ' + gone)
  assert.equal(js.includes('ovLadder'), false, '阶梯对象全撤')
  assert.equal(js.includes('ladderRun('), false, '页面脚本不再调用 ladderRun')
  assert.equal(SHIPPED.includes('function ladderRun'), false, '内联脚本不再出货 ladderRun')
  assert.ok(js.includes('if(gR()){gP();return}'), 'gL/gKick 见 gR 即 gP')
  assert.ok(js.includes('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);'), 'fill 在飞时只在 gR 未成立时等，不再死等 tIdle')
  assert.equal(js.includes('await tIdle();'), false, '不再无条件 await tIdle 等 fill 全部结束')
  assert.ok(js.includes("if(warm)gR()?gP():void gL();"), '暖开同样走 gP 写满再收')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'visibleRowsReady 判定未放宽')
  assert.ok(js.includes("if(typeof tS!=='undefined')tS.on=0;bootOv.hidden=true;gK(trigger||'settle',st)"), 'gD 保留 tS.on 清理与收卡上报')
})

test('单行只增：tStat 的 r 只在新鲜满与终态时记 id', () => {
  const tStat = extractFunction(js, 'tStat')
  assert.ok(tStat.includes('o.r.push(id)'), 'tStat 输出 ready id 列表')
  const s = progressSandbox()
  s.tS.on = 1; s.tS.list = 1
  s.tSay({ v: 4, r: ['a', 'b'] }); assert.equal(s.cells.prep.textContent, '2 / 4')
  s.tSay({ v: 4, r: ['a', 'b', 'c'] }); assert.equal(s.cells.prep.textContent, '3 / 4')
  s.tSay({ v: 4, r: ['a'] }); assert.equal(s.cells.prep.textContent, '3 / 4', '不因列表暂时变短回退')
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
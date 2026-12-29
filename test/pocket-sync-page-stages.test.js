// 冷启动同步卡两行版（2026-12-30 K/N）：只有两行 .boot-step——行1「同步对话列表」→「已同步 K/N 个对话」
// （名单落地前 —），行2「同步最新消息」→「已同步 X 条消息」。首帧两行都在、初始都「—」；名单落地后两行
// 同刻 active，全部就绪稳定 350ms 后一起 done。行2 完成＝每个可见行 st>0 且（tFresh 非空，不要求 full；或
// tailSettled===st）；K=冻结名单里 bootLatestReady 的会话数，N=冻结名单长度，X=latestKeys 之和。
// 放行只认 visibleRowsReady（gR），gP 先 tSay 写两行再 halt/gD；不再有 4 行阶梯 / n/m / fillTotal / tS.ready。
// 被驳回的 .syn / .sy / .bd / bootDetail 一律不得回归；旧分类不得出现在主页卡上。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, ladderScript, mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const KNL = (k, n) => L.receivedKn.replace('{k}', String(k)).replace('{n}', String(n))
const TX = transitionCopy(true)
const ROWS = bootPocketRows(true)
const OLD_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '准备页面']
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
// 两行卡的渲染沙箱：注入发货页真实的 bootVisibleIds / bootLatestReady / bootLatestN / bootReceived / tSay，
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

test('主页卡固定两行真实阶段：与行表同源、首帧两行都在、无术语、旧分类与 .syn/.sy/.bd/bootDetail 零残留', () => {
  const dom = domOf()
  const card = dom.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const painted = [...card.matchAll(/<div class="boot-step([^"]*)"([^>]*)><span class="boot-step-label">([^<]*)<\/span><span class="boot-tail">([^<]*)<\/span>/g)]
  assert.equal(painted.length, 2, '首帧卡面固定两行')
  assert.deepEqual(painted.map((m) => m[3]), ROWS.map((row) => row.label), '每行是阶段名，与行表同源')
  assert.deepEqual(painted.map((m) => m[3]), ['同步对话列表', '同步最新消息'], '两行阶段名')
  assert.deepEqual(painted.map((m) => m[4]), ['—', '—'], '首帧两行都写占位 —')
  assert.equal(painted[0][1], ' is-active', '出生只有第一行亮着')
  assert.equal(/\bis-active\b/.test(painted[1][1]), false, '第二行首帧不亮')
  for (const m of painted) {
    assert.equal(/\bhidden\b/.test(m[1]) || /\bhidden\b/.test(m[2]), false, '两行从首帧起都在，无 hidden')
    assert.equal(/data-prog|data-unit|class="bsc"/.test(m[0]), false, '两行卡不再用 n/m 计数格')
  }
  assert.deepEqual(ROWS.map((row) => row.key), ['list', 'latest'])
  assert.equal(ROWS.length, 2, '行表只有两行')
  assert.deepEqual(ROWS.map((row) => row.label), ['同步对话列表', '同步最新消息'])
  for (const term of ['准备对话内容', '进入主页', '整屏', '整个', '正在补齐', '已补 ', '待补 ', '已就绪']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现退役文案：' + term)
  }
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

test('读数口径钉死：X=latestKeys 之和（bootLatestN），行1「已同步 K/N 个对话」、行2「已同步 X 条消息」，不再读 stageSummary.messages 上屏', () => {
  assert.ok(js.indexOf('function bootLatestN(ids){let n=0;') >= 0, 'X 只由 latestKeys 归并')
  assert.ok(js.indexOf('function bootReceived(n)') >= 0, '「已同步 X 条消息」由唯一函数生成')
  assert.ok(js.indexOf('function bootKn(k,n)') >= 0, '「已同步 K/N 个对话」由唯一函数生成')
  assert.ok(js.indexOf('bootRows(ov,tS.row1Done?tS.tK:-1,N,tS.latestN,tS.row1Done,tS.row2Done)') >= 0, '两处同步卡共用 bootRows')
  assert.ok(js.indexOf('bootKn(done?n:k,n)') >= 0, '行1 写的是冻结的 N 与实时 K')
  assert.ok(js.indexOf('function bootLatestReady(id)') >= 0, '行2 完成是纯函数')
  assert.ok(js.indexOf('latestKeys.set(id,set)') >= 0, 'latestKeys 只随吸收尾巴并入')
  assert.ok(js.indexOf('bootReceived(x)') >= 0 && js.indexOf('bootRows(ov,tS.row1Done?tS.tK:-1,N,tS.latestN') >= 0, '行2 经共享 bootRows 写的是 latestN')
  assert.equal(js.indexOf('ovState'), -1, '静态 ovState 计数槽已撤')
  assert.equal(js.indexOf("put('ready'"), -1, '不再写第四行 0/1 的 n/m 计数格')
  assert.equal(js.indexOf("put('list'"), -1, '不再写清单 n/n 的 n/m 计数格')
  assert.equal(js.indexOf("put('tails'"), -1, '不再写最新内容 f+e/v 的 n/m 计数格')
  assert.ok(js.indexOf('boot-tail') >= 0, '两行右侧走 .boot-tail 文本格')
  assert.equal(js.indexOf("note.textContent=L.syncingMessages+' '+String(oProg.num)"), -1, 'bootNote 不再写第二个分母')
})

test('tSay 行为：K 随 tFresh/tailSettled 递增、N 冻结，稳定 350ms 后两行一起定稿，X 只增并冻结', () => {
  const s = cardSandbox()
  s.world.sessions.push({ sessionId: 'a', stamp: 5 }, { sessionId: 'b', stamp: 5 })
  s.world.latestKeys.set('a', new Set(['a:u:1']))
  s.world.latestKeys.set('b', new Set(['b:u:1', 'b:u:2']))
  s.tS.on = 1
  s.setLr(1)
  s.tSay()
  assert.equal(s.rows[0].tail.textContent, KNL(0, 2), '行1 报 K/N，K 从 0 起')
  assert.equal(s.rows[0].row._done, false, '名单落地后行1 仍在进行中')
  assert.equal(s.rows[1].tail.textContent, '已同步 3 条消息', 'X=1+2')
  assert.equal(s.rows[1].row._done, false, '还有未就绪行')
  s.world.fresh.add('a')
  s.tSay()
  assert.equal(s.rows[1].row._done, false, 'tFresh 只覆盖 a，b 还没到')
  assert.equal(s.rows[0].tail.textContent, KNL(1, 2), 'K 随 tFresh 递增')
  s.world.settled.b = 5
  s.tSay()
  assert.equal(s.rows[1].row._done, false, '刚齐先稳定 350ms，不立即完成')
  assert.equal(s.rows[0].tail.textContent, KNL(2, 2), 'K 涨到 N')
  s.tick(350)
  assert.equal(s.rows[1].row._done, true, 'tFresh 或 tailSettled 同盖行戳都算就绪，稳定后定稿')
  assert.equal(s.rows[0].row._done, true, '行1 与行2 一起定稿')
  assert.equal(s.rows[1].tail.textContent, '已同步 3 条消息', '完成后 X 冻结')
  assert.equal(s.rows[0].tail.textContent, KNL(2, 2), '完成写 N/N')
})

test('行2 完成不要求 full：bootLatestReady 只看 tFresh 非空或 tailSettled 同行戳', () => {
  const fn = extractFunction(js, 'bootLatestReady')
  assert.match(fn, /st>0/)
  assert.match(fn, /tFresh\(id,st\)/)
  assert.match(fn, /tailSettled\[id\]===st/)
  assert.equal(fn.indexOf('.full'), -1, '不要求 full')
})

test('两行卡不再走四行阶梯：卡面只有两行，boot 分支不装配 ladderRun', () => {
  assert.equal(ROWS.length, 2)
  assert.deepEqual(ROWS.map((r) => r.key), ['list', 'latest'])
  const card = js.slice(js.indexOf("const bootOv=$('bootOverlay')"), js.indexOf('if(handoff){applyBootData(boot)'))
  assert.equal(card.indexOf('ladderRun({'), -1, '冷启动卡不再装配四行阶梯')
  assert.equal(card.indexOf('bootLock('), -1, '不再用四行阶梯的锁')
})


test('放行统一判据：两行真实完成（稳定定稿）才 dwell 350ms；gD 到点复核当前门，不再有阶梯/bootFull 旁路', () => {
  assert.equal(js.indexOf('bootFull'), -1, '不再有 bootFull 记账门')
  assert.ok(js.indexOf('const gR=()=>visibleRowsReady();') >= 0, '放行门是 gR=visibleRowsReady')
  const gP = js.match(/const gP=[^\n]+/)[0]
  assert.match(gP, /if\(!bootOv\|\|bootOv\.hidden\|\|!tS\.row2Done\|\|!visibleRowsReady\(\)\)return;/, 'gP 只认当前真实全成且行2已定稿')
  assert.ok(gP.indexOf('tSay()') >= 0, '放行前确保完成帧')
  assert.equal(gP.indexOf('tS.ready'), -1, '不再写第四行 0/1')
  assert.equal(gP.indexOf('fillTotal'), -1, '不再收满补齐行')
  assert.equal(gP.indexOf('ovLadder'), -1, '阶梯旁路已撤')
  assert.ok(gP.indexOf("gD(ovTG||'settle')") >= 0, '直接收卡')
  assert.match(gP, /\},350\)/, '完成后约 350ms dwell 再收')
  assert.ok(gP.indexOf('!tS.row2Done||!visibleRowsReady()') >= 0, '到点复核，回退不收卡')
  assert.equal(gP.indexOf('settleLast'), -1, '不再等阶梯 settleLast 收尾')
  assert.equal(gP.indexOf('bootFull'), -1, 'gP 不再要求 bootFull')
  assert.ok(js.indexOf('if(gR()){gP();return}') >= 0, 'gL 见 gR 即 gP')
  assert.ok(js.indexOf('if(gR()){tSay();gP();return}') >= 0, 'gKick 见 gR 先 tSay 再 gP')
  assert.ok(js.indexOf('while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);') >= 0, 'fill 在飞时只在 gR 未成立时等，不再死等 tIdle')
  assert.equal(js.indexOf('await tIdle();'), -1, '不再无条件 await tIdle 等 fill 全部结束')
  assert.ok(js.indexOf('if(warm&&gR()){gP()}else{void gL()}') >= 0, '暖开同样走 gP 写满再收')
  assert.ok(js.indexOf('function visibleRowsReady(){return tSyncNow().all}') >= 0, 'visibleRowsReady 直接读同一份门判据')
  assert.ok(js.indexOf('const gD=trigger=>{if(!bootOv||bootOv.hidden||!tS.row2Done||!visibleRowsReady())return;') >= 0, 'gD 收卡前复核')
  assert.ok(js.indexOf("if(typeof tS!=='undefined')tS.on=0;bootOv.hidden=true;") >= 0, 'gD 保留原 tS.on 清理')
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

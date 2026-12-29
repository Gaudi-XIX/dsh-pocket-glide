// 冷启动同步页两行版验收（交底 2026-12-26）。覆盖 §三 1-7：两行首帧/文案/无旧上限；
// N 只数消息行、跨会话不撞键、流式→最终与跨页同一 step 不重复；打开对话不再等满屏；
// 遮罩挡住点击（pointer-events 非 none + touch-action）；#bootFail 固定占位。
// 断言执行真的出货资产（mobilePageAssets / renderMobilePage），不是源码里的字面量。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const JS = mobilePageAssets({ locale: 'zh' }).js
const CSS = mobilePageAssets({ locale: 'zh' }).css
const L = JSON.parse(SHIPPED.match(/^const L=(\{.*\});/m)[1])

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

// ── §三 1/2/7：两行首帧、文案、无旧上限、遮罩与失败位 ─────────────────────────
test('两行首帧：恰好两个 .boot-step、名称/占位正确、第一行亮、无四行旧口径', () => {
  const card = SHIPPED.match(/<div id="bootOverlay"[\s\S]*?<div id="workspaces"/)[0]
  const steps = [...card.matchAll(/<div class="boot-step([^"]*)"[^>]*><span class="boot-step-label">([^<]*)<\/span><span class="boot-tail">([^<]*)<\/span><\/div>/g)]
  assert.equal(steps.length, 2, '只有两行')
  assert.deepEqual(steps.map((m) => m[2]), ['同步对话列表', '同步最新消息'], '两行名称')
  assert.deepEqual(steps.map((m) => m[3]), ['—', '—'], '初始都 —')
  assert.equal(steps[0][1], ' is-active', '首帧第一行亮')
  assert.equal(steps[1][1].indexOf('is-active'), -1, '第二行首帧不亮')
  for (const term of ['读取会话清单', '读取对话最新内容', '准备对话内容', '进入主页', '—/—']) {
    assert.equal(card.indexOf(term), -1, '卡面不得出现旧口径：' + term)
  }
  // 品牌行在卡上方（排布三段式：品牌 / 卡 / 状态与失败位）
  assert.ok(card.indexOf('class="brand"') > -1 && card.indexOf('class="brand"') < card.indexOf('class="card"'), '品牌行在卡片之前')
  assert.ok(card.indexOf('Curiouser and curiouser!') > -1, '三段排布第二行是台词')
  assert.ok(card.indexOf('id="bootNote"') > -1, '#bootNote 固定占位')
  assert.ok(card.indexOf('id="bootFail"') > -1, '#bootFail 固定占位')
  assert.match(card, /id="bootFail"[^>]*hidden/, '#bootFail 默认隐藏')
})

test('遮罩：冷启动与会话内同步遮罩都挡住下面交互，三段版式一致', () => {
  assert.equal(/#bootOverlay\{pointer-events:none\}/.test(CSS), false, '#bootOverlay 不能关掉指针事件')
  assert.match(CSS, /#bootOverlay\{[^}]*touch-action:none/, '#bootOverlay 加 touch-action:none')
  assert.equal(/#syncOverlay\{pointer-events:none\}/.test(CSS), false, '#syncOverlay 也要挡住下面交互')
  assert.match(CSS, /\.switch-overlay\{[^}]*flex-direction:column;align-items:center;justify-content:center;gap:18px/, '两个遮罩共用三段纵向排布')
})

// ── §三 3：一条消息=用户气泡或 assistant 回复行；跨会话不撞键；流式→最终/跨页不重复 ──
function keySandbox() {
  const body = [
    'const L={};const turnRetryMax=new Map();const jr=new Set();',
    extractFunction(JS, 'turnKeyOf'),
    extractFunction(JS, 'stepKey'),
    extractFunction(JS, 'contentBlocks'),
    extractFunction(JS, 'eventSeq'),
    extractFunction(JS, 'visibleMessages'),
    extractFunction(JS, 'orderUserBubblesByTime'),
    extractFunction(JS, 'isMessageRow'),
    extractFunction(JS, 'messageKeys'),
    'return { messageKeys, isMessageRow };',
  ].join('\n')
  return new Function(body)()
}
const user = (seq, text) => ({ event: { type: 'user/message', seq, time: 1000 + seq, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } } })
const tstart = (turn, step) => ({ event: { type: 'turn/start', seq: 400, time: 1000, data: { turn, step } } })
const chunk = (turn, step, index, text) => ({ event: { type: 'assistant/chunk', seq: 500 + index, time: 1000, data: { turn, step, chunk: { type: 'text-delta', index, text } } } })
const amsg = (turn, step, blocks) => ({ event: { type: 'assistant/message', seq: 900, time: 1000, data: { turn, step, message: { content: blocks } } } })

test('消息行口径：用户气泡与 assistant 文本算一条；presented/event/turn-error/进程卡不算', () => {
  const s = keySandbox()
  assert.deepEqual([...s.messageKeys('s', [user(1, 'hi')])], ['s|u:1'], '用户气泡计一条')
  assert.equal(s.messageKeys('s', [tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: '答' }])]).size, 1, 'assistant 文本回复计一条')
  const presented = { event: { type: 'deliverables/presented', seq: 2, time: 1, data: { files: [{ path: 'a.txt' }] } } }
  assert.equal(s.messageKeys('s', [presented]).size, 0, 'presented 交付卡不算')
  const divider = { event: { type: 'user/message', seq: 3, data: { message: { source: { kind: 'bot', role: 'report', senderName: 'X' }, content: [] } } } }
  assert.equal(s.messageKeys('s', [divider]).size, 0, 'event 分隔行不算')
  const terr = { event: { type: 'turn/end', seq: 4, time: 1, data: { turn: 't2', reason: { kind: 'error', error: { message: 'x' } } } } }
  assert.equal(s.messageKeys('s', [tstart('t2', 1), terr]).size, 0, 'turn-error 不算')
  const tool = { event: { type: 'tool/call', seq: 5, time: 1, data: { turn: 't3', step: 1, callId: 'c', name: 'read' } } }
  assert.equal(s.messageKeys('s', [tstart('t3', 1), tool]).size, 0, '折叠进程卡不算')
})

test('多 text 块拆成多条；流式→最终共用同一身份；跨页同一 step 不重复', () => {
  const s = keySandbox()
  assert.equal(s.messageKeys('s', [tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])]).size, 2, '两个 text 块=两条消息行')
  const stream = [tstart('t1', 1), chunk('t1', 1, 0, 'hel'), chunk('t1', 1, 0, 'lo')]
  const final = [tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'hello' }])]
  assert.deepEqual([...s.messageKeys('s', stream)], [...s.messageKeys('s', final)], '流式 chunk 与最终 assistant/message 同一键')
})

test('跨会话同 seq 不撞键：两个对话各一条 seq=1 用户消息，合计 2', () => {
  const s = keySandbox()
  const a = s.messageKeys('s1', [user(1, 'a')])
  const b = s.messageKeys('s2', [user(1, 'b')])
  assert.equal(a.size, 1); assert.equal(b.size, 1)
  for (const k of a) assert.equal(b.has(k), false, '会话前缀保证不撞键')
  const union = new Set([...a, ...b])
  assert.equal(union.size, 2, '合计 2 条')
})

// ── §三 1/3：tSay 两行渲染与 N 冻结（只增不减） ─────────────────────────────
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
function renderSandbox(rowsArg) {
  const tSdecl = JS.match(/const tS=(\{[^;]*\});/)[1]
  const body = [
    'const L=LBL;',
    'const sessionSummaries=ROWS;',
    'const noSyncIds=new Set();',
    'const titleRowsOnScreen=(bot)=>bot?[]:ROWS;',
    'const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailSettled={};',
    'let latestKeys=new Map();let lr=1;',
    'const turnRetryMax=new Map();const jr=new Set();',
    extractFunction(JS, 'turnKeyOf'), extractFunction(JS, 'stepKey'), extractFunction(JS, 'contentBlocks'), extractFunction(JS, 'eventSeq'),
    extractFunction(JS, 'visibleMessages'), extractFunction(JS, 'orderUserBubblesByTime'), extractFunction(JS, 'isMessageRow'), extractFunction(JS, 'messageKeys'),
    extractFunction(JS, 'rowStampOf'),
    extractFunction(JS, 'tFresh'),
    extractFunction(JS, 'tCan'),
    'const tS=' + tSdecl + ';',
    extractFunction(JS, 'bootVisibleIds'),
    extractFunction(JS, 'bootLatestReady'),
    extractFunction(JS, 'bootLatestN'),
    extractFunction(JS, 'bootReceived'),
    extractFunction(JS, 'bootKn'),
    extractFunction(JS, 'bootRows'),
    extractFunction(JS, 'seedLatestKeys'),
    'const tailFailed={};let connectionMode="lan",tNet=false,bwp=false,bootListPartial=false,tListDeferred=false,tHold=false,tGate=true;const ovPendIds=[];',
    extractFunction(JS, 'tStat'), extractFunction(JS, 'tSyncNow'),
    extractFunction(JS, 'tSay'),
    'return { tS, tSay, tSyncNow, tailCache, tailArmedAt, tailReadyAt, tailSettled, latestKeys, setLr:(v)=>{lr=v}, addRow:(x)=>{ROWS.push(x)}, dropRow:(id)=>{const i=ROWS.findIndex(r=>r.sessionId===id);if(i>=0)ROWS.splice(i,1)} };',
  ].join('\n')
  const mkRow = () => {
    const tail = { textContent: '—' }
    const row = { active: false, done: false, _tail: tail,
      classList: { toggle(n, on) { if (n === 'is-active') row.active = !!on; else if (n === 'is-done') row.done = !!on } },
      querySelector(sel) { return sel === '.boot-tail' ? tail : null } }
    return row
  }
  const r1 = mkRow(), r2 = mkRow()
  const ov = { querySelectorAll: (sel) => (sel === '.boot-step' ? [r1, r2] : []) }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const rows = rowsArg || [{ sessionId: 'a', updatedAt: 1, projections: { asOfSeq: 10 } }]
  const clock = fakeClock()
  const api = new Function('$', 'ROWS', 'LBL', 'setTimeout', 'clearTimeout', body)($, rows, L, clock.set, clock.clear)
  return { api, r1, r2, rows, tick: clock.tick }
}

const kn = (k, n) => L.receivedKn.replace('{k}', String(k)).replace('{n}', String(n))

test('tSay：名单落地前只行1亮；落地冻结 N、行1 报 K/N，行2 报 X；稳定 350ms 后两行一起 done', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  // 名单未落地（landing rows 还没齐）：两行都 —，只有行1 active
  s.api.setLr(-1)
  s.api.tSay()
  assert.equal(s.r1.active, true, '行1 出生即亮')
  assert.equal(s.r1.done, false)
  assert.equal(s.r1._tail.textContent, '—', '名单落地前行1 是 —')
  assert.equal(s.r2.active, false, '行2 未开始')
  assert.equal(s.r2._tail.textContent, '—')
  // 名单落地：N 冻结为本次可见会话数（1），K 从 0 起，两行同刻 active
  s.api.setLr(1)
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 1), '行1 报 K/N')
  assert.equal(s.r2.active, true, '行2 同时进行中')
  assert.equal(s.r2._tail.textContent, '—', 'X=0 时行2 仍是 —')
  assert.ok(s.r1.active && s.r2.active, '两行可同刻 active')
  // K 随 bootLatestReady 递增；X 同时报已同步消息数
  s.api.latestKeys.set('a', new Set(['k1', 'k2', 'k3']))
  s.api.tailCache.set('a', { filled: true })
  s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(1, 1), 'K 涨到 1')
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '3'), 'X 报已同步消息数')
  assert.equal(s.r2.done, false, '刚齐还未稳定，不立即划完成')
  s.tick(349)
  assert.equal(s.r2.done, false, '349ms 未满不稳')
  s.tick(1)
  assert.equal(s.r1.done, true, '稳定后行1 与行2 一起完成')
  assert.equal(s.r2.done, true)
  assert.equal(s.r1.active || s.r2.active, false, '完成后两行都不再 active')
  assert.equal(s.r1._tail.textContent, kn(1, 1), '行1 完成时写 N/N')
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '3'))
  // 完成后迟到消息不改变两行读数
  for (const k of ['k4', 'k5']) s.api.latestKeys.get('a').add(k)
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(1, 1), 'N/N 不回退也不变')
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '3'), 'X 冻结，迟到消息不涨')
})

test('冻结 N：名单落地后行变多、重试都不涨 N；K 只数冻结名单', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 1), '落地即冻结 N=1')
  s.api.addRow({ sessionId: 'b', updatedAt: 1, projections: { asOfSeq: 20 } })
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 1), '行变多 N 不涨')
  // 名单外的行就绪不算 K
  s.api.latestKeys.set('b', new Set(['x']))
  s.api.tailCache.set('b', { filled: true }); s.api.tailArmedAt.b = 20; s.api.tailReadyAt.b = 20
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 1), '名单外的就绪不涨 K')
  // 重试：清本轮账本、K 归零，N 不动
  s.api.latestKeys.clear(); s.api.tailCache.clear()
  delete s.api.tailArmedAt.a; delete s.api.tailArmedAt.b
  s.api.tS.row1Done = false; s.api.tS.row2Done = false; s.api.tS.frozenN = null
  s.api.tS.latestN = 0; s.api.tS.tK = 0; s.api.tS.hold1 = 1
  s.api.tSay(); s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 1), '重试后 N 仍 1、K 归零')
})

test('异常消失的冻结行不卡死显示：其余行就绪稳定后两行一起 done，行1 仍写冻结 N/N', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.addRow({ sessionId: 'b', updatedAt: 1, projections: { asOfSeq: 20 } })
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 2), '落地冻结 N=2')
  s.api.latestKeys.set('a', new Set(['k1']))
  s.api.tailCache.set('a', { filled: true }); s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(1, 2), '只有 a 就绪时 K=1')
  s.api.dropRow('b')
  s.api.tSay()
  s.tick(350)
  assert.equal(s.r2.done, true, '消失的冻结行不卡住放行')
  assert.equal(s.r1.done, true)
  assert.equal(s.r1._tail.textContent, kn(2, 2), '完成写冻结 N/N')
})

test('N=0：没有可见会话时行1 报 0/0，稳定后两行一起完成', () => {
  const s = renderSandbox([])
  s.api.tS.on = 1
  s.api.tSay()
  assert.equal(s.r1._tail.textContent, kn(0, 0), '空名单写 0/0')
  assert.equal(s.r2.active, true)
  assert.equal(s.r2._tail.textContent, '—')
  s.tick(350)
  assert.equal(s.r1.done, true)
  assert.equal(s.r2.done, true)
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '0'), '0 条消息是真读数')
})

test('放行门不读显示计数：tSyncNow().all 与 K/N 冻结账本无关', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.latestKeys.set('a', new Set(['k1']))
  s.api.tailCache.set('a', { filled: true }); s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  assert.equal(s.api.tSyncNow().all, true, '行就绪即放行门成立')
  s.api.tS.tK = 0
  s.api.tS.tIds = []
  assert.equal(s.api.tSyncNow().all, true, '把显示账本清空，放行门照样成立')
})

test('完成后条件回退：撤回 done，N 不回退、X 重新累计', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.latestKeys.set('a', new Set(['k1']))
  s.api.tailCache.set('a', { filled: true }); s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  s.api.tSay(); s.tick(350)
  assert.equal(s.r2.done, true)
  s.api.addRow({ sessionId: 'b', updatedAt: 1, projections: { asOfSeq: 20 } })
  s.api.tSay()
  assert.equal(s.r2.done, false, '出现未就绪新行，撤回完成')
  assert.equal(s.r1.done, false)
  assert.equal(s.r1._tail.textContent, kn(1, 1), 'N 不回退、K 仍 1')
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '1'), 'X 仍按已收到报数')
})

// ── §三 4：打开对话不再等满屏 ──────────────────────────────────────────────
test('打开对话只画最新批：openSession 无 fillTail 等待、无 screenFull 门', () => {
  assert.equal(JS.indexOf('const f=fillTail(id,poolHit&&!t)'), -1, '不再 await fillTail 凑屏')
  assert.equal(JS.indexOf('const f=fillTail(id,true)'), -1, '不再 force fillTail 凑屏')
  assert.ok(JS.indexOf("let painted=poolHit&&!sessionBlank&&paintInstantSession()&&!!$('messages').querySelector('.message')") > -1, '缓存有消息即画出')
  assert.ok(JS.indexOf('if(painted)odSet(od.reason);') > -1, 'openDecision 记 painted_first / painted_from_cache')
})

// ── §三 3：N 的入口在 absorbTail——按会话并入 latestKeys，重复/流式→最终不重复 ──
function absorbSandbox() {
  const rows = [
    { sessionId: 'a', updatedAt: 1000, projections: { asOfSeq: 10 } },
    { sessionId: 'b', updatedAt: 1000, projections: { asOfSeq: 20 } },
    { sessionId: 'c', updatedAt: 1000, projections: { asOfSeq: 30 } },
  ]
  const body = [
    'const L={};const turnRetryMax=new Map();const jr=new Set();',
    extractFunction(JS, 'turnKeyOf'), extractFunction(JS, 'stepKey'), extractFunction(JS, 'contentBlocks'), extractFunction(JS, 'eventSeq'),
    extractFunction(JS, 'visibleMessages'), extractFunction(JS, 'orderUserBubblesByTime'), extractFunction(JS, 'isMessageRow'), extractFunction(JS, 'messageKeys'),
    'const TAIL_CACHE_MAX=128,TAIL_TEXT_LIMIT=160,TAIL_PACK_MAX=40;',
    'const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailFailed={},tailSettled={};let latestKeys=new Map();',
    'let tHold=false,tGate=false,activeSession=null;const sessionSummaries=ROWS;const trimTo=p=>p;const saveTailBase=()=>{};const tailBaseHas=()=>false;const noteSessionMessageAt=()=>{};const syncRowClock=()=>{};const refreshUnreadBadges=()=>{};',
    extractFunction(JS, 'rowStampOf'), extractFunction(JS, 'extractTail'), extractFunction(JS, 'tailPack'), extractFunction(JS, 'seedLatestKeys'), extractFunction(JS, 'absorbTail'),
    'return { absorbTail, tailCache, tailArmedAt, tailReadyAt, latestKeys };',
  ].join('\n')
  return new Function('ROWS', body)(rows)
}
const totalKeys = (s) => [...s.latestKeys.values()].reduce((n, set) => n + set.size, 0)

test('absorbTail 并入 latestKeys：跨会话各自计数、重复回包不涨、流式→最终不重复、非消息行不计', () => {
  const s = absorbSandbox()
  s.absorbTail('a', { seq: 10, lastMessageAt: 2000, events: [user(1, 'hi'), tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'yo' }])] })
  assert.equal(s.latestKeys.get('a').size, 2, '用户气泡 + assistant 回复 = 2')
  s.absorbTail('a', { seq: 10, lastMessageAt: 2000, events: [user(1, 'hi'), tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'yo' }])] })
  assert.equal(s.latestKeys.get('a').size, 2, '同一批重发不重复计数')
  s.absorbTail('b', { seq: 20, lastMessageAt: 2000, events: [user(1, 'x')] })
  assert.equal(totalKeys(s), 3, '跨会话同 seq 不撞键：a=2 + b=1')
  // 流式 chunk 与最终消息共用同一身份
  s.absorbTail('a', { seq: 10, lastMessageAt: 2000, events: [user(1, 'hi'), tstart('t1', 1), chunk('t1', 1, 0, 'y'), chunk('t1', 1, 0, 'o')] })
  assert.equal(s.latestKeys.get('a').size, 2, '流式→最终不重复')
  // 多 text 块：新增一条键
  s.absorbTail('a', { seq: 10, lastMessageAt: 2000, events: [user(1, 'hi'), tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])] })
  assert.equal(s.latestKeys.get('a').size, 3, '多 text 块按多条计，旧键不重复')
  assert.equal(totalKeys(s), 4, 'N 只增不减')
  // 只有 presented / event / turn-error / 进程卡：不计
  const presented = { event: { type: 'deliverables/presented', seq: 31, time: 1, data: { files: [{ path: 'a.txt' }] } } }
  const divider = { event: { type: 'user/message', seq: 32, data: { message: { source: { kind: 'bot', role: 'report', senderName: 'X' }, content: [] } } } }
  const terr = { event: { type: 'turn/end', seq: 33, time: 1, data: { turn: 't9', reason: { kind: 'error', error: { message: 'x' } } } } }
  const tool = { event: { type: 'tool/call', seq: 34, time: 1, data: { turn: 't8', step: 1, callId: 'c', name: 'read' } } }
  s.absorbTail('c', { seq: 30, lastMessageAt: 2000, events: [presented, divider, tstart('t9', 1), terr, tstart('t8', 1), tool] })
  assert.equal((s.latestKeys.get('c') || new Set()).size, 0, '非消息行一条都不计')
  assert.equal(totalKeys(s), 4, 'N 不变')
})

// ── §一.2：bootVisible 过滤（非 BOT 跳过 noSync、BOT 不按 noSync 排除、st<=0 不进） ──
test('bootVisibleIds：与 tStat 同一套过滤，noSync 只排非 BOT，st<=0 占位行不进', () => {
  const wsRows = [
    { sessionId: 'a', projections: { asOfSeq: 1 } },
    { sessionId: 'n1', projections: { asOfSeq: 1 } },
    { sessionId: 'z', projections: { asOfSeq: 0 } },
  ]
  const botRows = [
    { sessionId: 'n1', projections: { asOfSeq: 1 } },
    { sessionId: 'bot1', projections: { asOfSeq: 2 } },
  ]
  const body = 'const noSyncIds=new Set(["n1"]);const titleRowsOnScreen=(bot)=>bot?BOTROWS:WSROWS;' + extractFunction(JS, 'rowStampOf') + extractFunction(JS, 'tCan') + extractFunction(JS, 'bootVisibleIds') + ';return bootVisibleIds();'
  const ids = new Function('WSROWS', 'BOTROWS', body)(wsRows, botRows)
  assert.deepEqual(ids, ['a', 'n1', 'bot1'], '非 BOT 的 noSync 跳过；BOT 的 n1 保留；st<=0 的 z 不进；按 id 去重')
})

// ── §三 6：重试清空本轮计数与行状态，回到 —，重新取数 ───────────────────────
test('重试：清空 latestKeys/K，两行回到 —、行1重新点亮；N 冻结不动，X 从 0 重新累计', () => {
  for (const needle of ['latestKeys=new Map()', 'tS.tK=0', 'tS.hold1=1', 'tS.row2Done=false', 'tS.row1Done=false', 'tailCache.delete(_id)']) {
    assert.ok(JS.indexOf(needle) > -1, '重试处理器必须清账：' + needle)
  }
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.latestKeys.set('a', new Set(['k1', 'k2']))
  s.api.tSay()
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '2'))
  // 模拟重试：清空本轮账本与可见行缓存，hold1 让本次 tSay 不把行1直接判完成
  s.api.latestKeys.clear()
  s.api.tailCache.clear(); delete s.api.tailArmedAt.a; delete s.api.tailReadyAt.a
  s.api.tS.row1Done = false; s.api.tS.row2Done = false; s.api.tS.frozenN = null; s.api.tS.latestN = 0; s.api.tS.tK = 0; s.api.tS.hold1 = 1
  s.api.tSay()
  assert.equal(s.r1.active, true, '行1 重新点亮')
  assert.equal(s.r1.done, false)
  assert.equal(s.r1._tail.textContent, '—', '行1 回到 —')
  assert.equal(s.r2.active, false, '行2 不亮')
  assert.equal(s.r2._tail.textContent, '—', '行2 回到 —')
  // 下一拍重新取数：名单已落过，N 沿用冻结值，K 从 0 起
  s.api.tSay()
  assert.equal(s.r1.done, false, '行1 要等行2 定稿才 done')
  assert.equal(s.r1._tail.textContent, kn(0, 1), '行1 报 K/N（N 不因重试上涨）')
  assert.equal(s.r2.active, true, '行2 重新点亮')
  assert.equal(s.r2._tail.textContent, '—', '尚无新消息时行2 仍 —')
  // 新一批到达：N 从 0 重新累计；稳定 350ms 后定稿
  s.api.latestKeys.set('a', new Set(['n1']))
  s.api.tailCache.set('a', { filled: true }); s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  s.api.tSay()
  assert.equal(s.r2.done, false, '新一批刚到未稳定')
  s.tick(350)
  assert.equal(s.r2.done, true)
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '1'), '重试后 N 从 0 重新累计')
})

// ── 用户复测 #2：缓存水合/已有新鲜尾巴也按 messageKeys 并入 latestKeys（只增） ──
function hydrationSandbox(cached) {
  const rows = [
    { sessionId: 'a', updatedAt: 1000, projections: { asOfSeq: 10 } },
    { sessionId: 'b', updatedAt: 1000, projections: { asOfSeq: 20 } },
  ]
  const ls = { getItem: (k) => (k === 'dsh_pocket_tail_base' ? JSON.stringify(cached) : null), setItem() {} }
  const tSdecl = JS.match(/const tS=(\{[^;]*\});/)[1]
  const body = [
    'const L=' + JSON.stringify(L) + ';const turnRetryMax=new Map();const jr=new Set();',
    extractFunction(JS, 'turnKeyOf'), extractFunction(JS, 'stepKey'), extractFunction(JS, 'contentBlocks'), extractFunction(JS, 'eventSeq'),
    extractFunction(JS, 'visibleMessages'), extractFunction(JS, 'orderUserBubblesByTime'), extractFunction(JS, 'isMessageRow'), extractFunction(JS, 'messageKeys'),
    'const TAIL_CACHE_MAX=128,TAIL_TEXT_LIMIT=160,TAIL_PACK_MAX=40,TAIL_BASE_KEY="dsh_pocket_tail_base";',
    'const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailSettled={};let latestKeys=new Map();let lr=1;',
    'const sessionSummaries=ROWS;const noSyncIds=new Set();const titleRowsOnScreen=(bot)=>bot?[]:ROWS;const localStorage=LS;',
    extractFunction(JS, 'rowStampOf'), extractFunction(JS, 'tFresh'), extractFunction(JS, 'tCan'), extractFunction(JS, 'bootVisibleIds'), extractFunction(JS, 'bootLatestReady'), extractFunction(JS, 'bootLatestN'), extractFunction(JS, 'bootReceived'), extractFunction(JS, 'bootKn'), extractFunction(JS, 'bootRows'), extractFunction(JS, 'seedLatestKeys'),
    'const tS=' + tSdecl + ';',
    'const tailFailed={};let connectionMode="lan",tNet=false,bwp=false,bootListPartial=false,tListDeferred=false,tHold=false,tGate=true;const ovPendIds=[];',
    extractFunction(JS, 'tStat'), extractFunction(JS, 'tSyncNow'),
    extractFunction(JS, 'extractTail'), extractFunction(JS, 'tailPack'), extractFunction(JS, 'loadTailBase'), extractFunction(JS, 'tSay'),
    'return { loadTailBase, tSay, bootLatestN, tailCache, tailArmedAt, tailReadyAt, tailSettled, latestKeys, tS };',
  ].join('\n')
  const mkRow = () => {
    const tail = { textContent: '—' }
    const row = { active: false, done: false, _tail: tail,
      classList: { toggle(n, on) { if (n === 'is-active') row.active = !!on; else if (n === 'is-done') row.done = !!on } },
      querySelector(sel) { return sel === '.boot-tail' ? tail : null } }
    return row
  }
  const r1 = mkRow(), r2 = mkRow()
  const ov = { querySelectorAll: (sel) => (sel === '.boot-step' ? [r1, r2] : []) }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const clock = fakeClock()
  const api = new Function('$', 'ROWS', 'LS', 'setTimeout', 'clearTimeout', body)($, rows, ls, clock.set, clock.clear)
  return { api, r1, r2, rows, tick: clock.tick }
}

test('全缓存水合、零网络回包：N 等于缓存包里的消息行数（不是 0），两行直接完成', () => {
  // 缓存条目形状与 saveTailBase 落盘一致：{text,time,pack,filled,u}；u 盖在行戳上。
  const cached = {
    a: { text: 'hi yo', time: 2000, u: 10, filled: true, pack: [user(1, 'hi'), tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'yo' }])] },
    b: { text: 'x', time: 2000, u: 20, filled: true, pack: [user(5, 'x')] },
  }
  const s = hydrationSandbox(cached)
  s.api.loadTailBase()
  assert.equal(s.api.tailCache.get('a').filled, true, 'a 已由缓存水合')
  assert.equal(s.api.tailCache.get('b').filled, true, 'b 已由缓存水合')
  assert.equal(s.api.latestKeys.get('a').size, 2, '水合时 a 并入 2 条消息键（用户+assistant）')
  assert.equal(s.api.latestKeys.get('b').size, 1, '水合时 b 并入 1 条消息键')
  s.api.tS.on = 1
  s.api.tSay()
  s.tick(350)
  assert.equal(s.r1.done, true)
  assert.equal(s.r2.done, true, '全缓存水合、稳定后两行完成（不需要网络的 full 证明）')
  const n = s.api.bootLatestN(['a', 'b'])
  assert.equal(n, 3, 'N = 2 + 1 = 3')
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '3'), '显示「已同步 3 条消息」，不是 0')
  // 再取一次仍幂等，只增
  s.api.loadTailBase(); s.api.tSay()
  assert.equal(s.api.bootLatestN(['a', 'b']), 3, '重复水合不重复计数')
})

test('已有新鲜尾巴（非水合路径）也在 tSay 时并入 latestKeys', () => {
  const s = renderSandbox()
  s.api.tS.on = 1
  s.api.latestKeys.clear()
  s.api.tailCache.set('a', { filled: true, pack: [user(1, 'a'), tstart('t1', 1), amsg('t1', 1, [{ type: 'text', text: 'b' }])] })
  s.api.tailArmedAt.a = 10; s.api.tailReadyAt.a = 10
  s.api.tSay()
  s.tick(350)
  assert.equal(s.api.latestKeys.get('a').size, 2, '新鲜尾巴里的两条消息行进 latestKeys')
  assert.equal(s.r2.done, true)
  assert.equal(s.r2._tail.textContent, L.receivedN.replace('{n}', '2'), '行2 写已同步 2 条消息')
})
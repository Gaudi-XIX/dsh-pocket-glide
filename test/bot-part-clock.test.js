import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, mergeBotParts, botStage, bootPreloadIds } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }), en: mobilePageAssets({ locale: 'en' }) }

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  // 默认参数里可能出现 {}，先越过参数表再数花括号（paintMessages 的 opts={} 会把它骗到）。
  let paren = source.indexOf('(', start), pd = 0, j = paren
  for (; j < source.length; j++) {
    const char = source[j]
    if (char === '(') pd++
    else if (char === ')') {
      pd--
      if (pd === 0) break
    }
  }
  let depth = 0
  for (let i = j; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function buildTailSandbox() {
  const body = extractFunction(assets.zh.js, 'absorbTail')
  return new Function(`
    const partClock=new Map()
    const tS={on:false};const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailFailed={},tailSettled={},tailCover=new Set()
    const sessionSummaries=[]
    const TAIL_CACHE_MAX=64, calls=[]
    let tHold=false,tGate=false
    const tStat=()=>({x:0})
    function tailPack(ev){return Array.isArray(ev)?ev:[]}
    function extractTail(ev){return {text:'tail',time:0,pack:ev}}
    const trimTo=(pack)=>pack
    function eventSeq(ev){return ev&&Number.isSafeInteger(ev.seq)?ev.seq:0}
    function noteSessionMessageAt(id,at){calls.push(['note',id,at])}
    function syncRowClock(id){calls.push(['sync',id])}
    function saveTailBase(id,v){calls.push(['save',id,v.time])}
    function refreshUnreadBadges(){}
    ${body}
    return {absorbTail,partClock,calls}
  `)()
}

const evs = [{ seq: 11, type: 'user/message' }]

test('absorbTail 把该 part 的消息钟写进 partClock（lastMessageAt 合法数字，含 0）', () => {
  const s = buildTailSandbox()
  s.absorbTail('p-zero', { events: evs, seq: 11, lastMessageAt: 0 })
  assert.deepEqual(s.partClock.get('p-zero'), { at: 0, known: true }, '0 是合法消息钟，必须写成 known:true（格2 抑制的数据源）')
  s.absorbTail('p-real', { events: evs, seq: 12, lastMessageAt: 1754567890123 })
  assert.deepEqual(s.partClock.get('p-real'), { at: 1754567890123, known: true })
})

test('absorbTail 对缺失的 lastMessageAt 不建 partClock 键（未知 ≠ 0）', () => {
  const s = buildTailSandbox()
  s.absorbTail('p-none', { events: evs, seq: 13 })
  assert.equal(s.partClock.has('p-none'), false, '没有该键时保持未知，不得补 0')
  s.absorbTail('p-err', { error: 'boom' })
  assert.equal(s.partClock.has('p-err'), false, '失败响应不落任何钟')
})

const botRow = (sid, at, clock) => ({
  sessionId: sid,
  updatedAt: at,
  ...(clock || {}),
  projections: { values: { botName: '设计', title: 't' + sid, workingDirectory: '/w' } },
})

test('mergeBotParts 把该 BOT 的 part 名单与消息钟落到存活行（四键）', () => {
  const rows = [botRow('a', 100, { partClockKnown: true, partLastMessageAt: 0 }), botRow('b', 200, { partClockKnown: true, partLastMessageAt: 500 })]
  const out = mergeBotParts(rows)
  assert.equal(out.length, 1, '同一 BOT 仍只留一行（合并语义不变）')
  assert.deepEqual(out[0].partSessionIds, ['a', 'b'], 'part 名单升序去重')
  assert.equal(out[0].botClockKnown, true)
  assert.equal(out[0].botLastMessageAt, 500, '只认 known 的最大值')
  assert.equal(out[0].botUpdatedAt, 200, '存活行自己的 updatedAt 单独记一份')
  assert.equal(out[0].sessionId, 'b', '存活行仍是 updatedAt 最大的那行')
})

test('mergeBotParts 全部 known 且最大值为 0 时保留 known:true 与 0（格2 抑制来源）', () => {
  const out = mergeBotParts([botRow('a', 100, { partClockKnown: true, partLastMessageAt: 0 }), botRow('b', 200, { partClockKnown: true, partLastMessageAt: 0 })])
  assert.equal(out.length, 1)
  assert.equal(out[0].botClockKnown, true)
  assert.equal(out[0].botLastMessageAt, 0, '0 不得被当成未知')
})

test('mergeBotParts 无 known 的 part 不参与取最大，全部未知时 botClockKnown:false', () => {
  const mixed = mergeBotParts([botRow('a', 100, { partClockKnown: true, partLastMessageAt: 500 }), botRow('b', 200, { partClockKnown: true, partLastMessageAt: 400 }), botRow('c', 300)])
  assert.equal(mixed.length, 1)
  assert.equal(mixed[0].botClockKnown, true)
  assert.equal(mixed[0].botLastMessageAt, 500)
  const none = mergeBotParts([botRow('a', 100), botRow('b', 200)])
  assert.equal(none.length, 1)
  assert.equal(none[0].botClockKnown, false, '一格已知都没有 ⇒ 交给 legacy 回退')
  assert.equal(none[0].botLastMessageAt, 0)
})

test('botRowClock 四格：known 取 botLastMessageAt（0 抑制 updatedAt），无 known 回退 legacy，非 BOT 行走原逻辑', () => {
  const s = new Function(`
    let lastMessageAt={}
    ${extractFunction(assets.zh.js, 'botRowClock')}
    ${extractFunction(assets.zh.js, 'lastMessageAtOf')}
    ${extractFunction(assets.zh.js, 'sortAtOf')}
    return {botRowClock,lastMessageAtOf,sortAtOf,setMap(m){lastMessageAt=m}}
  `)()
  // 格1：任一 known 且 >0 ⇒ 用 botLastMessageAt
  const hot = { sessionId: 'had', updatedAt: 999, partSessionIds: ['had'], botClockKnown: true, botLastMessageAt: 500 }
  assert.equal(s.botRowClock(hot), 500)
  assert.equal(s.lastMessageAtOf(hot), 500)
  assert.equal(s.sortAtOf(hot), 500, '排序只认 botLastMessageAt，不 max updatedAt')
  // 格2（D2/H9）：known 但钟是 0 ⇒ null 回落，0 不再压住 updatedAt
  const cold = { sessionId: 'cold', updatedAt: 999, partSessionIds: ['cold'], botClockKnown: true, botLastMessageAt: 0 }
  assert.equal(s.botRowClock(cold), null)
  assert.equal(s.lastMessageAtOf(cold), 0)
  assert.equal(s.sortAtOf(cold), 999, '钟为 0 时 updatedAt 就是这一行的真值')
  // 格3：无 known ⇒ null，回退 legacy
  const legacy = { sessionId: 'leg', updatedAt: 999, partSessionIds: ['leg'], botClockKnown: false, botLastMessageAt: 0 }
  s.setMap({ leg: 700 })
  assert.equal(s.botRowClock(legacy), null)
  assert.equal(s.lastMessageAtOf(legacy), 700)
  assert.equal(s.sortAtOf(legacy), 999)
  // 格4：非 BOT 行原逻辑不变
  const plain = { sessionId: 'plain', updatedAt: 800 }
  assert.equal(s.botRowClock(plain), null)
  assert.equal(s.sortAtOf(plain), 800)
  s.setMap({ plain: 900 })
  assert.equal(s.sortAtOf(plain), 900)
})

function clockSandbox() {
  return new Function(`
    let lastMessageAt={}
    ${extractFunction(assets.zh.js, 'botRowClock')}
    ${extractFunction(assets.zh.js, 'lastMessageAtOf')}
    ${extractFunction(assets.zh.js, 'sortAtOf')}
    return {botRowClock,lastMessageAtOf,sortAtOf,setMap(m){lastMessageAt=m}}
  `)()
}

test('bot 钟 known 但为 0 ⇒ 回落 legacy 钟，行钟不再钉在 0', () => {
  const s = clockSandbox()
  const cold = { sessionId: 'cold', updatedAt: 600, partSessionIds: ['cold'], botClockKnown: true, botLastMessageAt: 0 }
  s.setMap({ cold: 700 })
  assert.equal(s.botRowClock(cold), null)
  assert.equal(s.lastMessageAtOf(cold), 700, 'legacy 钟到手就该用它')
  assert.equal(s.sortAtOf(cold), 700)
})

test('排序位：钟为 0 的 BOT 行按 updatedAt 落在真实位置', () => {
  const s = clockSandbox()
  const rows = [
    { sessionId: 'a', updatedAt: 100, partSessionIds: ['a'], botClockKnown: true, botLastMessageAt: 500 },
    { sessionId: 'b', updatedAt: 400, partSessionIds: ['b'], botClockKnown: true, botLastMessageAt: 0 },
    { sessionId: 'c', updatedAt: 300, partSessionIds: ['c'], botClockKnown: true, botLastMessageAt: 200 },
  ]
  const order = rows.slice().sort((x, y) => s.sortAtOf(y) - s.sortAtOf(x)).map((row) => row.sessionId)
  assert.deepEqual(order, ['a', 'b', 'c'], '0 钟行按 updatedAt=400 排，压过 300 与 200')
})

const LABELS = { bot: 'BOT', rooms: '房间', tagMain: '主', tagNoModel: '', mainTag: '主' }

test('botStage 每个 BOT 只出一行：part 名单不展开进会话卡', () => {
  const team = { bots: [{ id: 'b1', name: '设计', sessionId: 's1' }, { id: 'b2', name: '路由', sessionId: 's2' }], mainBotIds: ['b1'] }
  const summaries = [
    { sessionId: 's1', updatedAt: 300, partSessionIds: ['s1', 'p1', 'p2'], botClockKnown: true, botLastMessageAt: 500 },
    { sessionId: 's2', updatedAt: 100, partSessionIds: ['s2', 'q1'] },
  ]
  const cards = botStage(team, summaries, LABELS)
  const bot = cards.find((c) => c.botSection === 'bot')
  assert.deepEqual(bot.sessionIds, ['s1', 's2'], '一个 BOT 恰好一行，part 只走会话内 bot.earlier')
  assert.equal(cards.flatMap((c) => c.sessionIds).filter((id) => id === 'p1' || id === 'q1').length, 0,
    '旧 part 不许平铺进任何卡')
})

test('botStage + bootPreloadIds：预载 id ⊆ 行集合，BOT 段全部进预载且不扩 part', () => {
  const now = 1754567890123
  const team = { bots: [{ id: 'b2', name: '路由', sessionId: 's2' }, { id: 'b1', name: '设计', sessionId: 's1' }], mainBotIds: ['b1'] }
  const rows = [
    { sessionId: 's1', updatedAt: now - 1000, partSessionIds: ['s1', 'p1', 'p2'], botClockKnown: true, botLastMessageAt: now - 1000 },
    { sessionId: 'p1', updatedAt: now - 2000 },
    { sessionId: 'p2', updatedAt: now - 3000 },
    { sessionId: 's2', updatedAt: now - 4000 },
    { sessionId: 's3', updatedAt: now - 5000 },
  ]
  const cards = botStage(team, rows, LABELS)
  const zones = { bot: [], room: [] }
  for (const c of cards) zones[c.botSection] = c.sessionIds.slice()
  const ids = bootPreloadIds({
    rows, zones,
    teamSessionIds: [...zones.bot, ...zones.room],
    now, windowMs: 864e5, cap: 10,
  })
  const rowIds = new Set(rows.map((r) => r.sessionId))
  for (const id of zones.bot) assert.ok(rowIds.has(id), '预载 BOT 段里的每个 id 都必须在 session.list 行集合里：' + id)
  for (const id of ids) assert.ok(rowIds.has(id), '预载结果不得含行集合外的 id：' + id)
  for (const id of zones.bot) assert.ok(ids.includes(id), 'BOT zone 不占 cap，全部进预载：' + id)
  assert.deepEqual(zones.bot, ['s2', 's1'], '每个 BOT 一行，不扩旧 part')
})

function buildUnreadSandbox() {
  return new Function(`
    const UNREAD_RECENCY_MS=7*24*60*60*1000
    let openedAtLedgerReady=true
    const openedMap={}, lmMap={}
    function readOpenedMap(){return openedMap}
    function lastMessageAtOf(s){return lmMap[s.sessionId]||0}
    const partClock=new Map()
    ${extractFunction(assets.zh.js, 'isNoticeUnread')}
    return {
      check:isNoticeUnread, openedMap, lmMap,
      setClock(id,at,known){partClock.set(id,{at,known})},
    }
  `)()
}

test('isNoticeUnread 逐 part 判定：任一 part 未读 ⇒ 整行未读', () => {
  const s = buildUnreadSandbox()
  s.setClock('p1', 100, true)
  s.setClock('p2', 200, true)
  Object.assign(s.openedMap, { p1: 150, p2: 300 })
  const row = { sessionId: 's1', updatedAt: 200, partSessionIds: ['p1', 'p2'] }
  assert.equal(s.check(row, 0, null), false, '都读过 ⇒ 行不未读')
  Object.assign(s.openedMap, { p1: 50 })
  assert.equal(s.check(row, 0, null), true, 'p1 有比 opened 更新的消息 ⇒ 行未读')
})

test('isNoticeUnread 跳过当前打开的 part（打开的不算未读）', () => {
  const s = buildUnreadSandbox()
  s.setClock('p1', 400, true)
  s.setClock('p2', 200, true)
  Object.assign(s.openedMap, { p1: 50, p2: 300 })
  const row = { sessionId: 's1', updatedAt: 400, partSessionIds: ['p1', 'p2'] }
  assert.equal(s.check(row, 0, 'p1'), false, '只有打开着的 p1 未读，不得把整行标未读')
  s.setClock('p2', 500, true)
  assert.equal(s.check(row, 0, 'p1'), true, '另一 part 真未读时仍要整行未读')
})

test('isNoticeUnread 未知钟回退 lastMessage 表；无 opened 时按 recency 兜底', () => {
  const s = buildUnreadSandbox()
  s.lmMap.p1 = 500
  Object.assign(s.openedMap, { p1: 300 })
  assert.equal(s.check({ sessionId: 's1', partSessionIds: ['p1'] }, 0, null), true, '未知钟时用 legacy 消息表')
  const fresh = buildUnreadSandbox()
  fresh.setClock('p1', Date.now() - 1000, true)
  assert.equal(fresh.check({ sessionId: 's1', partSessionIds: ['p1'] }, 0, null), true, '没有 opened 记录且在 recency 窗内 ⇒ 未读')
  const stale = buildUnreadSandbox()
  stale.setClock('p1', Date.now() - (7 * 24 * 60 * 60 * 1000) - 60000, true)
  assert.equal(stale.check({ sessionId: 's1', partSessionIds: ['p1'] }, 0, null), false, '窗外且无 opened ⇒ 不标未读')
})

// ------------------------------------------- T7.5/T7.6：底部帧把已画 part 打点

function buildFooterSandbox({ parts = [], clocks = {}, opened = {} } = {}) {
  const clockEntries = Object.entries(clocks).map(([k, v]) => `[${JSON.stringify(k)},${JSON.stringify({ at: v, known: true })}]`)
  const paint = extractFunction(assets.zh.js, 'paintMessages')
  return new Function(`
    const partShown=new Set(${JSON.stringify(parts)})
    const openedMap=Object.assign({}, ${JSON.stringify(opened)})
    const partClock=new Map([${clockEntries.join(',')}])
    const lmMap={}
    const UNREAD_RECENCY_MS=7*24*60*60*1000
    let openedAtLedgerReady=true
    let activeSession='s1',agentRunning=false,pendingQuestion=null,followStream=false,skipAnchorOnce=true
    let subagentView=null
    function readOpenedMap(){return openedMap}
    function lastMessageAtOf(s){return lmMap[s.sessionId]||0}
    function noteSessionOpened(id,at){if(typeof id!=='string'||!id)return;const prev=openedMap[id]||0;if(at>prev)openedMap[id]=at}
    const box={scrollHeight:1000,scrollTop:0,clientHeight:500,clientWidth:300,querySelector:()=>null,insertAdjacentHTML(){}}
    function $(id){return box}
    function statusLineHtml(){return ''}
    function startTurnStatusTimer(){}
    function stopTurnStatusTimer(){}
    function markHistoryTail(){}
    function noteSessionMessageAt(){}
    function lastMessageTimeOf(){return 0}
    function isNearBottom(){return true}
    function probeMark(){}
    function readTranscriptAnchor(){return null}
    function renderMessage(m){return '<div class="message">'+String((m&&m.text)||'')+'</div>'}
    function paintDiff(){return false}
    function olderButtonHtml(){return ''}
    function earlierPartsHtml(){return ''}
    function bindOpenState(){}
    function paintProbe(){}
    function programmaticScroll(){}
    function tailScrollTop(){return 1000}
    function settleTailStick(){}
    function restoreTranscriptAnchor(){}
    function syncScrollAnchors(){}
    const streamProjections={}
    ${paint}
    ${extractFunction(assets.zh.js, 'isNoticeUnread')}
    ${extractFunction(assets.zh.js, 'isSessionUnread')}
    return {
      paint(paintParts){partShown.clear();for(const p of paintParts||[])partShown.add(p);paintMessages(box,[{text:'a'}],{sticky:true})},
      unread(row){return isSessionUnread(row,null,null)},
      openedMap,
    }
  `)()
}

const botPartRow = (parts) => ({ sessionId: 's1', updatedAt: 1000, partSessionIds: parts })

test('T7.5 正向：已画入 feed 的姊妹 part 在底部帧后不再未读', () => {
  const s = buildFooterSandbox({ parts: ['s1', 's2'], clocks: { s1: Date.now() - 2000, s2: Date.now() - 1000 } })
  const row = botPartRow(['s1', 's2'])
  assert.equal(s.unread(row), true, '底部帧之前 s2 未读')
  s.paint(['s1', 's2'])
  assert.equal(s.unread(row), false, '底部帧把 s1/s2 的 opened 打上，行转不未读')
  assert.ok((s.openedMap.s2 || 0) > 0, 's2 的 openedAt 落盘')
})

test('T7.6 负向：从未进 feed 的 part 不被打点，仍算未读（不误清）', () => {
  const s = buildFooterSandbox({ parts: ['s1'], clocks: { s1: Date.now() - 2000, s2: Date.now() - 1000 } })
  const row = botPartRow(['s1', 's2'])
  s.paint(['s1'])
  assert.equal(s.unread(row), true, 's2 没画进 feed ⇒ 不许清它的未读')
  assert.equal(s.openedMap.s2, undefined, 's2 不被打点')
})


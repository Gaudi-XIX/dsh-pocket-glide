// 收卡门（2026-12-24 判据 ui-sync-flow-ready）：titleRowsOnScreen() 的每个可见会话
// 必须持有新鲜包（filled + tailArmedAt/tailReadyAt 同盖 rowStampOf）或确定性终态；
// 非终态失败不豁免、不进 tailSettled。所有断言执行出货资产里的真函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

const numberAt = (re, why) => {
  const m = SHIPPED.match(re)
  assert.ok(m, why)
  return Number(m[1])
}
const cacheMaxOf = () => numberAt(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX must be a plain number')
const textLimitOf = () => numberAt(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT must be a plain number')
const packMaxOf = () => numberAt(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX must be a plain number')
const retryMaxOf = () => numberAt(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX must be a plain number')
const requeueMaxOf = () => numberAt(/const TAIL_REQUEUE_MAX=(\d+);/, 'TAIL_REQUEUE_MAX must be a plain number')
const batchMaxOf = () => numberAt(/const TAIL_BATCH_MAX=(\d+);/, 'TAIL_BATCH_MAX must be a plain number')
const roundsMaxOf = () => numberAt(/const TAIL_ROUNDS_MAX=(\d+);/, 'TAIL_ROUNDS_MAX must be a plain number')
const baseMaxOf = () => numberAt(/const TAIL_BASE_MAX=(\d+);/, 'TAIL_BASE_MAX must be a plain number')
const tailBaseKeyOf = () => {
  const m = SHIPPED.match(/const TAIL_BASE_KEY='([^']+)'/)
  assert.ok(m, 'TAIL_BASE_KEY must be a plain string literal')
  return m[1]
}
const tailHelpers = (js) => {
  const a = js.indexOf('let tGate=')
  const b = js.indexOf('const TAIL_BASE_KEY=', a)
  assert.ok(a > 0 && b > a, 'tail gate helpers must exist')
  return js.slice(a, b)
}

const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
})
const row = (id, seq, updatedAt = 1000) => ({ sessionId: id, updatedAt, projections: { asOfSeq: seq }, lastMessageAt: 1000 })

function gateSandbox({ rows, lastTimes = {}, bootTails }) {
  const body = [
    extractFunction(SHIPPED, 'contentBlocks'),
    extractFunction(SHIPPED, 'rowStampOf'),
    extractFunction(SHIPPED, 'lastMessageAtOf'),
    extractFunction(SHIPPED, 'sortAtOf'),
    extractFunction(SHIPPED, 'eventSeq'),
    extractFunction(SHIPPED, 'extractTail'),
    extractFunction(SHIPPED, 'tailPack'),
    extractFunction(SHIPPED, 'absorbTail'),
    extractFunction(SHIPPED, 'applyBootTails'),
    extractFunction(SHIPPED, 'titleRowsOnScreen'),
    tailHelpers(SHIPPED),
  ].join('\n')
  return new Function('sessionSummaries', 'saveTailBase', 'seedLastTimes', 'boot', `
    let bootListPartial=false;const ovPendIds=[];
    const TAIL_CACHE_MAX=${cacheMaxOf()}
    const TAIL_TEXT_LIMIT=${textLimitOf()}
    const TAIL_PACK_MAX=${packMaxOf()}
    const TAIL_RETRY_MAX=${retryMaxOf()}
    const trimTo=(pack)=>pack
    const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailPending=new Set(),tailFailed={},tailSettled={}
    const lastMessageAt={...seedLastTimes}
    const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at}
    const syncRowClock=()=>{}
    const refreshUnreadBadges=()=>{}
    const tailBaseHas=()=>false
    const noSyncIds=new Set(),connectionMode='lan'
    const expandedWsIds=new Set(['w']),revealedLists=new Map(),workspaces=[{workspaceId:'w',sessionIds:sessionSummaries.map(r=>r.sessionId)}]
    const ungroupedCards=()=>workspaces,cardTasks=(w,byId)=>w.sessionIds.map(id=>byId.get(id)).filter(Boolean),pinRank=()=>0,bootRangeCap=t=>t.length
    ${body}
    lr=sessionSummaries.length
    if(boot)applyBootTails(boot)
    return {
      ready: () => visibleRowsReady(), stat: () => tStat(), absorbTail, applyBootTails, sortAtOf, lastMessageAtOf,
      tailCache, tailArmedAt, tailReadyAt, tailSettled, tailFailed, tailPending, lastMessageAt,
      setLastMessageAt: (id, at) => { lastMessageAt[id] = at },
    }
  `)(rows, () => {}, lastTimes, bootTails || null)
}

test('收卡门遍历全部可见行：只有预载的 10/84 行就绪不算就绪，84 行新鲜才通过', () => {
  const rows = Array.from({ length: 84 }, (_, i) => row('s' + i, 100 + i))
  const box = gateSandbox({ rows })
  assert.equal(box.ready(), false, '没有包不许就绪')
  for (let i = 0; i < 83; i++) {
    box.absorbTail(rows[i].sessionId, { seq: rows[i].projections.asOfSeq, events: [userMsg('x', 1, rows[i].projections.asOfSeq)], lastMessageAt: 2000 })
  }
  assert.equal(box.ready(), false, '83/84 仍缺一行，不收卡')
  box.absorbTail('s83', { seq: rows[83].projections.asOfSeq, events: [userMsg('x', 1, rows[83].projections.asOfSeq)], lastMessageAt: 2000 })
  assert.equal(box.ready(), true, '84 行全部新鲜才通过')
  assert.equal(box.stat().f, 84)
})

test('旧包、未盖 ready、或行戳前进都不算新鲜', () => {
  const rows = [row('a', 10, 1000)]
  const box = gateSandbox({ rows })
  box.absorbTail('a', { seq: 10, events: [userMsg('old', 1, 10)], lastMessageAt: 2000 })
  assert.equal(box.ready(), true)
  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false, 'asOfSeq 推进后旧包失配')
  assert.equal(box.tailArmedAt.a, 10)
  assert.equal(box.tailReadyAt.a, 10)
  rows[0].projections.asOfSeq = 10
  box.tailReadyAt.a = 9
  assert.equal(box.ready(), false, 'ready 水印不等于行戳不算新鲜')
})

test('空可见集不挂卡', () => {
  assert.equal(gateSandbox({ rows: [] }).ready(), true)
})

test('applyBootTails 只有确定性终态记 tailSettled；非终态失败记一次失败且不算就绪', () => {
  const rows = [row('a', 10), row('b', 11), row('c', 12)]
  const box = gateSandbox({
    rows,
    bootTails: {
      a: { seq: 10, events: [userMsg('a', 1, 10)], lastMessageAt: 2000 },
      b: { error: 'no-cursor' },
      c: { error: 'page-failed' },
    },
  })
  assert.equal(box.tailSettled.b, 11, 'no-cursor 是终态')
  assert.equal(box.tailSettled.c, undefined, 'page-failed 不是终态')
  assert.equal(box.tailFailed.c.count, 1, '非终态失败进入逐行计数')
  assert.equal(box.tailCache.has('b') || box.tailCache.has('c'), false, '不塞空包')
  assert.equal(box.ready(), false, 'c 缺包，门不过')
})

test('确定性终态三种都算就绪，行戳推进后旧终态失配', async () => {
  for (const err of ['no-cursor', 'subagent', 'unknown']) {
    const rows = [row('a', 10, 1000)]
    const box = pullSandbox({ rows, visible: ['a'], tails: { a: { error: err } } })
    assert.equal(box.ready(), false)
    await box.pull()
    assert.equal(box.tailSettled.a, 10)
    assert.equal(box.tailCache.has('a'), false)
    assert.equal(box.ready(), true)
    rows[0].projections.asOfSeq = 11
    assert.equal(box.ready(), false)
  }
})

test('poolFresh 水印守卫保持严格：tailReadyAt 必须盖在同一行戳上', () => {
  // 判据 2：新鲜（水印戳）与满屏（fillScreen 裁定）拆开；桥侧 hit.full 捷径不在。
  assert.match(SHIPPED, /const poolFresh=poolHit&&poolStamp>0&&tFresh\(id,poolStamp\)===tv;/)
  assert.match(SHIPPED, /let painted=poolHit&&!sessionBlank&&paintInstantSession\(\)&&!!\$\('messages'\)\.querySelector\('\.message'\);/)
  assert.match(SHIPPED, /const poolStamp=rowStampOf\(summary\);/)
  assert.ok(!/hit\.full===stamp/.test(SHIPPED), 'absorbTail 不再用桥侧 full 无证据地盖 full')
})

test('行上末次时间取服务端 updatedAt 为地板：尾巴落包不跳', () => {
  const rows = [{ sessionId: 'a', updatedAt: 5000, projections: { asOfSeq: 10 } }]
  const box = gateSandbox({ rows, lastTimes: { a: 3000 } })
  assert.equal(box.lastMessageAtOf(rows[0]), 3000)
  assert.equal(box.sortAtOf(rows[0]), 5000)
  box.absorbTail('a', { seq: 10, events: [userMsg('x', 1, 10)], lastMessageAt: 3000 })
  assert.equal(box.sortAtOf(rows[0]), 5000)
  assert.ok(extractFunction(SHIPPED, 'timeFor').includes('sortAtOf('))
})

// ---------------------------------------------------------------------------
// 补齐预算、缓存容量与逐行失败计数
// ---------------------------------------------------------------------------
function pullSandbox({ rows, visible, tails = {}, bootTails, lastTimes = {}, store, activeSession = null }) {
  const rowEls = visible.map((id) => ({ getAttribute: () => id }))
  const doc = { querySelectorAll: (sel) => (sel === '.task-row[data-id]' ? rowEls : []) }
  const asked = []
  const body = [
    extractFunction(SHIPPED, 'contentBlocks'),
    extractFunction(SHIPPED, 'rowStampOf'),
    extractFunction(SHIPPED, 'lastMessageAtOf'),
    extractFunction(SHIPPED, 'eventSeq'),
    extractFunction(SHIPPED, 'extractTail'),
    extractFunction(SHIPPED, 'tailPack'),
    ...(store ? [extractFunction(SHIPPED, 'tailBaseHas'), extractFunction(SHIPPED, 'loadTailBase')] : []),
    extractFunction(SHIPPED, 'tailHave'),
    extractFunction(SHIPPED, 'absorbTail'),
    extractFunction(SHIPPED, 'applyBootTails'),
    extractFunction(SHIPPED, 'requestVisibleTails'),
    extractFunction(SHIPPED, 'titleRowsOnScreen'),
    tailHelpers(SHIPPED),
  ].join('\n')
  const make = new Function('doc', 'sessionSummaries', 'saveTailBase', 'rpc', 'asked', 'seedLastTimes', 'store', 'boot', 'seedActiveSession', `
    let bootListPartial=false;const ovPendIds=[];
    const TAIL_CACHE_MAX=${cacheMaxOf()}
    const TAIL_TEXT_LIMIT=${textLimitOf()}
    const TAIL_PACK_MAX=${packMaxOf()}
    const TAIL_RETRY_MAX=${retryMaxOf()}
    const TAIL_BATCH_MAX=${batchMaxOf()}
    const TAIL_ROUNDS_MAX=${roundsMaxOf()}
    const TAIL_REQUEUE_MAX=${requeueMaxOf()}
    const TAIL_BASE_MAX=${baseMaxOf()}
    const TAIL_BASE_KEY=${JSON.stringify(tailBaseKeyOf())}
    const trimTo=(pack)=>pack
    const localStorage=store
    const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailPending=new Set(),tailFailed={},tailSettled={}
    const lastMessageAt={...seedLastTimes}
    const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at}
    const syncRowClock=()=>{}
    const refreshUnreadBadges=()=>{}
    const noSyncIds=new Set(),connectionMode='lan'
    const expandedWsIds=new Set(['w']),revealedLists=new Map(),workspaces=[{workspaceId:'w',sessionIds:sessionSummaries.map(r=>r.sessionId)}]
    const ungroupedCards=()=>workspaces,cardTasks=(w,byId)=>w.sessionIds.map(id=>byId.get(id)).filter(Boolean),pinRank=()=>0,bootRangeCap=t=>t.length
    ${store ? '' : 'const tailBaseHas=()=>false'}
    let activeSession=seedActiveSession
    let tailRound=Promise.resolve()
    ${body}
    lr=sessionSummaries.length
    ${store ? 'loadTailBase()' : ''}
    if(boot)applyBootTails(boot)
    return {
      ready: () => visibleRowsReady(), stat: () => tStat(), pull: () => requestVisibleTails(doc), doc,
      tailCache, tailFailed, tailSettled, tailArmedAt, tailReadyAt, tailPending, tailHold: () => tHold, absorbTail,
      asked: () => asked.length, askedFor: () => asked.map((batch) => batch.slice()),
    }
  `)
  return make(doc, rows, () => {}, async (method, payload) => {
    asked.push(payload.sessions.slice())
    const answer = typeof tails === 'function' ? tails(payload.sessions) : tails
    return { tails: answer }
  }, asked, lastTimes, store, bootTails || null, activeSession)
}

test('F-1 一轮 6×10 后剩余行不永久 pending：第二次调用收完 70 行', async () => {
  const rows = Array.from({ length: 70 }, (_, i) => row('s' + i, 100 + i))
  const visible = rows.map((r) => r.sessionId)
  const stamps = new Map(rows.map((r) => [r.sessionId, r.projections.asOfSeq]))
  const lastTimes = Object.fromEntries(visible.map((id) => [id, 2000]))
  const tails = (batch) => Object.fromEntries(batch.map((id) => [id, { seq: stamps.get(id), events: [userMsg('x', 1, stamps.get(id))], lastMessageAt: 2000 }]))
  const box = pullSandbox({ rows, visible, tails, lastTimes })
  await box.pull()
  const askedIds = new Set(box.askedFor().flat())
  assert.equal(askedIds.size, roundsMaxOf() * batchMaxOf(), '一轮补拉只跑 6×10')
  const leftover = visible.filter((id) => !askedIds.has(id))
  assert.equal(leftover.length, 10)
  for (const id of visible) assert.equal(box.tailPending.has(id), false, '一轮结束后 pending 清空')
  await box.pull()
  const second = new Set(box.askedFor().slice(roundsMaxOf()).flat())
  for (const id of leftover) assert.ok(second.has(id), '预算外剩余行下一趟必须补上')
  assert.equal(box.ready(), true, '70 行全部新鲜后通过')
})

test('F-2 缓存上限足够装 84 行；淘汰时水位一起清且能重新开拉', async () => {
  assert.ok(cacheMaxOf() >= 128, 'TAIL_CACHE_MAX 实测建议 ≥128')
  const total = cacheMaxOf() + 6
  const rows = Array.from({ length: total }, (_, i) => row('s' + i, 100 + i))
  const visible = rows.map((r) => r.sessionId)
  const lastTimes = Object.fromEntries(visible.map((id) => [id, 2000]))
  const tails = (batch) => Object.fromEntries(batch.map((id) => {
    const r = rows.find((x) => x.sessionId === id)
    return [id, { seq: r.projections.asOfSeq, events: [userMsg('x', 1, r.projections.asOfSeq)], lastMessageAt: 2000 }]
  }))
  const box = pullSandbox({ rows, visible, tails, lastTimes })
  for (const r of rows) box.absorbTail(r.sessionId, { seq: r.projections.asOfSeq, events: [userMsg('x', 1, r.projections.asOfSeq)], lastMessageAt: 2000 })
  assert.equal(box.tailCache.size, cacheMaxOf())
  const evicted = rows.slice(0, 6).map((r) => r.sessionId)
  for (const id of evicted) {
    assert.equal(box.tailCache.has(id), false)
    assert.equal(box.tailArmedAt[id], undefined, '包走了 armed 一起清')
    assert.equal(box.tailReadyAt[id], undefined, 'ready 一起清')
  }
  await box.pull()
  const askedIds = new Set(box.askedFor().flat())
  for (const id of evicted) assert.ok(askedIds.has(id), '被淘汰的行必须重新开拉')
})

test('F-4 activeSession 非空不阻闸：预载包就位即就绪且不补拉', () => {
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], bootTails: { a: { seq: 10, events: [userMsg('x', 1, 10)], lastMessageAt: 2000 } }, lastTimes: { a: 2000 }, activeSession: 'reading' })
  assert.equal(box.ready(), true)
  assert.equal(box.asked(), 0)
})

test('非终态 page-failed 到 TAIL_RETRY_MAX 仍不算就绪、不进 tailSettled，之后停止自动再请求；行戳前进清零重来', async () => {
  const cap = retryMaxOf()
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], tails: { a: { error: 'page-failed' } } })
  for (let i = 1; i <= cap; i++) {
    await box.pull()
    assert.equal(box.tailFailed.a.count, i)
    assert.equal(box.tailSettled.a, undefined, '失败不是终态')
    assert.equal(box.ready(), false, '失败不放行主页')
  }
  const asked = box.asked()
  await box.pull()
  assert.equal(box.asked(), asked, '达上限后停止自动空转')
  assert.equal(box.ready(), false)
  rows[0].projections.asOfSeq = 11
  await box.pull()
  assert.equal(box.tailFailed.a.count, 1, '行戳前进后计数从头算')
  assert.equal(box.asked(), asked + 1)
})

test('timeout 先在单次调用内回队，溢出计入失败；累计到上限仍不放行', async () => {
  const cap = retryMaxOf()
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], tails: { a: { error: 'timeout' } } })
  await box.pull()
  assert.equal(box.asked(), requeueMaxOf() + 1, 'timeout 单趟回队到上限')
  assert.equal(box.tailFailed.a.count, 1)
  assert.equal(box.tailSettled.a, undefined)
  assert.equal(box.ready(), false)
  for (let i = 1; i < cap; i++) await box.pull()
  assert.equal(box.tailFailed.a.count, cap)
  assert.equal(box.tailSettled.a, undefined)
  assert.equal(box.ready(), false)
  const asked = box.asked()
  await box.pull()
  assert.equal(box.asked(), asked, '达上限后不再发请求')
  rows[0].projections.asOfSeq = 11
  await box.pull()
  assert.ok(box.asked() > asked, '行戳前进后重新开拉')
})

test('W3-B 热重载：loadTailBase 恢复 armed/ready/lmAt；失配仍重拉', async () => {
  const pack = [userMsg('上一轮的尾巴', 5000, 10)]
  const base = { a: { text: '上一轮的尾巴', time: 5000, pack, filled: true, u: 10 } }
  const rows = [row('a', 10, 1000)]
  let box = pullSandbox({ rows, visible: ['a'], tails: {}, lastTimes: { a: 5000 }, store: tailBaseStore(base) })
  assert.equal(box.tailReadyAt.a, 10)
  assert.equal(box.tailCache.get('a').lmAt, 5000)
  assert.equal(box.ready(), true)
  await box.pull()
  assert.equal(box.asked(), 0)
  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false)
  await box.pull()
  assert.ok(box.askedFor().some((batch) => batch.includes('a')))
  box = pullSandbox({ rows: [row('a', 10, 1000)], visible: ['a'], tails: {}, lastTimes: { a: 6000 }, store: tailBaseStore(base) })
  assert.equal(box.ready(), true)
  await box.pull()
  assert.ok(box.askedFor().some((batch) => batch.includes('a')), '包内时间与行钟不一致由请求侧触发重拉')
})

test('W3-C lmAt=0 不判失配：零记录答案不把闸钉死也不每轮重拉', async () => {
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], tails: { a: { events: [], seq: 10, lastMessageAt: 0 } }, lastTimes: { a: 6000 } })
  await box.pull()
  assert.equal(box.tailCache.get('a').lmAt, 0)
  assert.equal(box.tailArmedAt.a, 10)
  assert.equal(box.ready(), true)
  const before = box.asked()
  await box.pull()
  assert.equal(box.asked(), before)
})

function tailBaseStore(seed) {
  const data = new Map([[tailBaseKeyOf(), JSON.stringify(seed)]])
  return { getItem: (key) => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, String(value)) }
}

test('迟到旧尾巴响应不回退已新鲜行：低 seq 回包不覆盖缓存、不动 armed/ready', () => {
  const rows = [row('a', 11, 2000)]
  const box = gateSandbox({ rows })
  box.absorbTail('a', { seq: 11, updatedAt: 2000, events: [userMsg('fresh', 2, 11)], lastMessageAt: 2000 })
  const fresh = box.tailCache.get('a')
  assert.equal(box.ready(), true)
  assert.equal(fresh.text, 'fresh')
  const applied = box.absorbTail('a', { seq: 10, updatedAt: 1500, events: [userMsg('old', 1, 10)], lastMessageAt: 1500 })
  assert.equal(applied, 0, '较旧行戳的迟到响应被拒绝')
  assert.equal(box.tailCache.get('a'), fresh, '缓存保持较新包对象不变')
  assert.equal(box.tailCache.get('a').text, 'fresh', '不显示旧消息')
  assert.equal(box.tailArmedAt.a, 11)
  assert.equal(box.tailReadyAt.a, 11)
  assert.equal(box.ready(), true, '仍为真实就绪，不被旧包打回未完成')
  assert.equal(box.stat().m, 0)
})

test('旧版持久化水位没有域标记时：行已在序号域，首个桥确认回包允许重绑而不是永久拒收', () => {
  const rows = [row('a', 13362, 1798333395278)]
  const box = gateSandbox({ rows })
  // 模拟 e95a410f 失败现场写进 localStorage/内存的历史态：armed/ready 是旧时间戳，没有域记录。
  box.tailArmedAt.a = 1798333395278
  box.tailReadyAt.a = 1798333395278
  box.tailCache.set('a', { filled: true, pack: [userMsg('old', 1, 13362)], text: 'old', time: 1798334610000, at: 1798333395278, lmAt: 1798334610000 })
  assert.equal(box.ready(), false, '旧时间戳不等于行 asOfSeq，旧包不算新鲜')
  const applied = box.absorbTail('a', { updatedAt: 1798333395278, seq: 13362, lastMessageAt: 1798334613347, delta: [], base: { s: 13362, n: 1, f: 13362 } })
  assert.equal(applied, 1, '无域标记的历史水位允许被桥确认的当前序号重绑')
  assert.equal(box.tailArmedAt.a, 13362)
  assert.equal(box.tailReadyAt.a, 13362)
  assert.equal(box.ready(), true)
})

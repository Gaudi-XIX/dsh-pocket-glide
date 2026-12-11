// 同步闸修复 · 第 4 波换框后的可证定义（change: fix-pocket-sync-gate-not-effective）
//
// 这一档钉的是「进主页那一道闸」的作用域与资源耦合。第 1–3 波把闸挂在 DOM 的全部可见行上，
// 而可见行集合无界（bot 卡全量 + 每卡 24h 窗口全量，lib/pages.js:2984 的 cap 无上限），
// 补齐预算有界（TAIL_ROUNDS_MAX×TAIL_BATCH_MAX=60/轮）、缓存有界（TAIL_CACHE_MAX=64）：
// 无界集合 × 有界资源 ⇒ 永远有行凑不齐 ⇒ 闸永久为假。第 4 波把闸的作用域换成
// 「本 boot 真预载的那批会话」（tailCover，由 applyBootTails 的键填），集合外的行只由
// 后台腿补、永不阻塞卡。本档钉的就是这条新语义，外加 M-1／M-2 的资源耦合回归。
//
// 所有断言读 lib/pages.js 渲染出的真身函数，不在测试里另写一份谓词。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }) }
const SHIPPED = assets.zh.js

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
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

const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
})

const row = (id, seq, updatedAt = 1000) => ({ sessionId: id, updatedAt, projections: { asOfSeq: seq }, lastMessageAt: 1000 })

// 尾巴池 + 闸：DOM（行上 time 节点）已不是闸的输入，池字典与 localStorage 是替身，
// 但 visibleRowsReady / applyBootTails / absorbTail / rowStampOf / sortAtOf 是真身。
function gateSandbox({ rows, cover = [], lastTimes = {}, bootTails }) {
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
    extractFunction(SHIPPED, 'visibleRowsReady'),
  ].join('\n')

  return new Function('sessionSummaries', 'saveTailBase', 'seedLastTimes', 'coverIds', 'boot', `
    const TAIL_CACHE_MAX=${cacheMaxOf()}
    const TAIL_TEXT_LIMIT=${textLimitOf()}
    const TAIL_PACK_MAX=${packMaxOf()}
    const trimTo=(pack)=>pack
    const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailPending=new Set(),tailFailed={},tailSettled={},tailCover=new Set()
    const lastMessageAt={...seedLastTimes}
    const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at}
    const syncRowClock=()=>{}
    const refreshUnreadBadges=()=>{}
    const tailBaseHas=()=>false
    ${body}
    for(const id of coverIds)tailCover.add(id)
    if(boot)applyBootTails(boot)
    return {
      ready: () => visibleRowsReady(),
      absorbTail, applyBootTails, sortAtOf, lastMessageAtOf,
      tailCache, tailArmedAt, tailReadyAt, tailSettled, tailFailed, tailPending, tailCover,
      lastMessageAt,
      setLastMessageAt: (id, at) => { lastMessageAt[id] = at },
    }
  `)(rows, () => {}, lastTimes, cover, bootTails || null)
}

test('覆盖集就绪即收卡；覆盖集外没尾巴的行一律不阻卡（可见行集合无界，不许当闸）', () => {
  // 31 行可见，本 boot 只预载了 10 条（cap=10）：集合内 10 行齐了就该收卡，
  // 另外 21 行由后台腿补——第 1–3 波拿这 21 行当闸，闸因此永久为假（M-1 的根因）。
  const rows = Array.from({ length: 31 }, (_, i) => row('s' + i, 100 + i))
  const cover = rows.slice(0, 10).map((r) => r.sessionId)
  const box = gateSandbox({ rows, cover })
  assert.equal(box.ready(), false, '覆盖集里的行还没拿到答案：不许收卡')

  for (const id of cover.slice(0, 9)) {
    const r = rows.find((x) => x.sessionId === id)
    box.absorbTail(id, { seq: r.projections.asOfSeq, events: [userMsg('x', 1, r.projections.asOfSeq)], lastMessageAt: 2000 })
  }
  assert.equal(box.ready(), false, '覆盖集还剩 1 行没有答案：仍不许收卡')

  const last = rows.find((x) => x.sessionId === cover[9])
  box.absorbTail(cover[9], { seq: last.projections.asOfSeq, events: [userMsg('x', 1, last.projections.asOfSeq)], lastMessageAt: 2000 })
  assert.equal(box.ready(), true, '覆盖集 10 行全齐即就绪——集合外那 21 行不阻卡')
  assert.equal(box.tailCache.size, 10, '只有覆盖集的行落进了池子')
})

test('覆盖集里没答案的行永远不收敛：闸必须为假（不许拿可见行变少／渲染完就当就绪）', () => {
  const rows = [row('a', 10), row('b', 11)]
  const box = gateSandbox({ rows, cover: ['a', 'b'] })
  box.absorbTail('a', { seq: 10, events: [userMsg('a', 1, 10)], lastMessageAt: 2000 })
  assert.equal(box.ready(), false, 'b 没有答案：闸不许说就绪')
})

test('applyBootTails 的 error 条目按行戳记终态：预载集合里有取不到尾巴的行也不许挂死', () => {
  const rows = [row('a', 10), row('b', 11)]
  const box = gateSandbox({
    rows,
    bootTails: {
      a: { seq: 10, events: [userMsg('a', 1, 10)], lastMessageAt: 2000 },
      b: { error: 'no-cursor' },
    },
  })
  assert.deepEqual([...box.tailCover].sort(), ['a', 'b'], '覆盖集＝boot 预载集合的键（含 error 条目）')
  assert.equal(box.tailSettled.b, 11, 'error 条目按行戳记终态，否则这一行永远凑不齐')
  assert.equal(box.tailCache.has('b'), false, '绝不往池里塞空壳：poolHit 会把「有包」当真去画')
  assert.equal(box.ready(), true, '集合内要么有包、要么有终态 ⇒ 就绪')
})

test('行戳取 asOfSeq：Bot 回复推进 asOfSeq 而 updatedAt 不动，旧水印不算就绪', () => {
  const rows = [row('a', 10, 1000)]
  const box = gateSandbox({ rows, cover: ['a'] })
  box.absorbTail('a', { seq: 10, events: [userMsg('old', 1, 10)], lastMessageAt: 2000 })
  assert.equal(box.ready(), true)

  // 同一行 asOfSeq 推进到 11、updatedAt 不动——陈旧水印必须让闸回到 false。
  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false, 'asOfSeq 变了而只有 updatedAt 不变也要重新补拉')
  assert.equal(box.tailArmedAt.a, 10, '旧 armed 水印没被新行戳覆盖')
})

test('空覆盖集不算挂卡：本 boot 没有任何预载集合时判据返回 true', () => {
  const box = gateSandbox({ rows: [], cover: [] })
  assert.equal(box.ready(), true, '空集为真，避免无行时永久挂卡')
})

test('出货源码真的挂着这道闸：ovSettle 在 bootDrawn 之后问 visibleRowsReady，且闸遍历覆盖集', () => {
  assert.ok(SHIPPED.includes('function visibleRowsReady()'), 'visibleRowsReady 真身必须在出货资产里')
  assert.ok(
    SHIPPED.includes("await bootDrawn;if(typeof visibleRowsReady==='function'&&!visibleRowsReady()"),
    'ovSettle 必须先等 bootDrawn，再按就绪与否决定补拉'
  )
  assert.ok(SHIPPED.includes('tailReadyAt[id]=stamp'), 'absorbTail 必须同时盖 tailReadyAt 水印')
  const gate = extractFunction(SHIPPED, 'visibleRowsReady')
  assert.ok(gate.includes('for(const id of tailCover)'), '闸的遍历对象必须是覆盖集')
  assert.ok(!gate.includes('querySelectorAll'), '闸不许再遍历 DOM 可见行：那个集合无界')
  const boot = extractFunction(SHIPPED, 'applyBootTails')
  assert.ok(boot.includes('tailCover.add(id)'), '覆盖集只由 boot 预载集合的键填')
})

test('poolFresh 水位守卫在聚焦档也钉死：水印等式一行不许松动或缺席（M13）', () => {
  // 全量档 test/nav-reload.test.js 钉过同一条；verify 第 2 轮 m-2 指出聚焦档漏了它，
  // 变异（删守卫/换水印键）在全量档才变红。这里把同一条等式搬进聚焦档：
  // 单一池口径 = 水印 tailReadyAt 盖住本行 rowStampOf(summary) 的行戳才直进。
  assert.match(
    SHIPPED,
    /const poolFresh=poolHit&&poolStamp>0&&Number\(tailReadyAt\[id\]\|\|0\)===poolStamp;/,
    'freshness is the watermark tailReadyAt covering the same rowStampOf(summary) row stamp — a changed one is never fresh',
  )
  assert.match(
    SHIPPED,
    /const poolStamp=rowStampOf\(summary\);/,
    'the watermark is the row stamp, not the tail stamp itself — a same-source compare is always true and lets a stale pack in',
  )
})

test('行上末次时间取服务端 updatedAt 为地板：记忆表旧于服务端时显示服务端值，尾巴落包后不再跳', () => {
  // 用户本轮判据「末次时间不许等尾巴」：记忆表只在尾巴落包时写高，尾巴没到之前它是
  // 上一次记住的旧值。服务端给每行盖的 updatedAt 是这一行的真值，取 max 当地板后
  // 尾巴到货前后显示同一个数——不再先显旧值再跳。
  const rows = [{ sessionId: 'a', updatedAt: 5000, projections: { asOfSeq: 10 } }]
  const box = gateSandbox({ rows, cover: ['a'], lastTimes: { a: 3000 } })
  assert.equal(box.lastMessageAtOf(rows[0]), 3000, '记忆表里是上一次记住的旧值')
  assert.equal(box.sortAtOf(rows[0]), 5000, '旧于服务端：显示服务端 updatedAt')

  box.absorbTail('a', { seq: 10, events: [userMsg('x', 1, 10)], lastMessageAt: 3000 })
  assert.equal(box.lastMessageAt.b, undefined)
  assert.equal(box.sortAtOf(rows[0]), 5000, '尾巴落包后仍是同一个数：不跳、不等')
  assert.ok(extractFunction(SHIPPED, 'timeFor').includes('sortAtOf('), '行钟走同一个键（排序与显示不许各说一套）')
})

// ---------------------------------------------------------------------------
// M-1／M-2：补齐预算与缓存都是有界的，候选阶段不许留下永久 pending 僵尸，
// 淘汰包时也不许把水位留在原地（否则这一行「看似已预载」，永不重拉）。
// ---------------------------------------------------------------------------
function pullSandbox({ rows, visible, tails = {}, bootTails, lastTimes = {}, store, cover = [], activeSession = null }) {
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
    extractFunction(SHIPPED, 'visibleRowsReady'),
  ].join('\n')
  const make = new Function('doc', 'sessionSummaries', 'saveTailBase', 'rpc', 'asked', 'seedLastTimes', 'store', 'coverIds', 'boot', 'seedActiveSession', `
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
    const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailPending=new Set(),tailFailed={},tailSettled={},tailCover=new Set()
    const lastMessageAt={...seedLastTimes}
    const noteSessionMessageAt=(id,at)=>{if(at>0)lastMessageAt[id]=at}
    const syncRowClock=()=>{}
    const refreshUnreadBadges=()=>{}
    ${store ? '' : 'const tailBaseHas=()=>false'}
    let activeSession=seedActiveSession
    let tailRound=Promise.resolve()
    ${body}
    ${store ? 'loadTailBase()' : ''}
    for(const id of coverIds)tailCover.add(id)
    if(boot)applyBootTails(boot)
    return {
      ready: () => visibleRowsReady(),
      pull: () => requestVisibleTails(doc),
      doc,
      tailCache, tailFailed, tailSettled, tailArmedAt, tailReadyAt, tailPending, tailCover, absorbTail,
      asked: () => asked.length,
      askedFor: () => asked.map((batch) => batch.slice()),
    }
  `)
  return make(
    doc,
    rows,
    () => {},
    async (method, payload) => {
      asked.push(payload.sessions.slice())
      const answer = typeof tails === 'function' ? tails(payload.sessions) : tails
      return { tails: answer }
    },
    asked,
    lastTimes,
    store,
    cover,
    bootTails || null,
    activeSession,
  )
}

function extractArrow(source, name) {
  const start = source.indexOf(`const ${name}=`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return `${source.slice(start, i + 1)};`
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

// 把出货页的 ovSettle 真身接在沙箱上跑：bootDrawn 已 resolve、qp 恒真（首份摘要门
// 没过那趟），收卡两条腿换成计数器。
function settleRunner(box, { onSettled = () => {}, onReady = () => {} } = {}) {
  const src = extractArrow(SHIPPED, 'ovSettle')
  const fn = new Function(
    'bootDrawn', 'visibleRowsReady', 'requestVisibleTails', '$', 'qp', 'ovBoot', 'ovPendingSettle', 'ovReady', 'bootPollStop',
    `${src}\nreturn ovSettle`
  )
  // bootPollStop：D4 轮询 timer 的清理钩子（2026-12-01 cold-open 卡），ovSettle 收卡时调它。
  // 沙箱里没有轮询，替身空转即可——但必须传进去，否则真身函数引用它会 ReferenceError。
  return () => fn(Promise.resolve(), box.ready, box.pull, () => box.doc, true, true, onSettled, onReady, () => {})()
}

test('F-1 预算用完剩下没发包的行不许变永久 pending 僵尸：下一次调用必须重新候选', async () => {
  // 70 行可见、一轮预算 6×10=60：旧代码在候选阶段就 tailPending.add，剩下 10 行被
  // pending 挡住（候选循环 `if(tailPending.has(id))continue`），从此永不重拉、闸永不真。
  const rows = Array.from({ length: 70 }, (_, i) => row('s' + i, 100 + i))
  const visible = rows.map((r) => r.sessionId)
  const stamps = new Map(rows.map((r) => [r.sessionId, r.projections.asOfSeq]))
  const lastTimes = Object.fromEntries(visible.map((id) => [id, 2000]))
  const tails = (batch) => Object.fromEntries(batch.map((id) => [id, {
    seq: stamps.get(id),
    events: [userMsg('x', 1, stamps.get(id))],
    lastMessageAt: 2000,
  }]))
  const box = pullSandbox({ rows, visible, tails, lastTimes })

  await box.pull()
  const askedIds = new Set(box.askedFor().flat())
  assert.equal(askedIds.size, roundsMaxOf() * batchMaxOf(), '一轮补拉确实只跑 6×10')
  const leftover = visible.filter((id) => !askedIds.has(id))
  assert.equal(leftover.length, 10, '70 行里 10 行没排上本轮预算')
  for (const id of leftover) {
    assert.equal(box.tailPending.has(id), false, `${id}：没发包就不许挂 pending——候选阶段 add 就是 M-1 的僵尸源`)
  }
  for (const id of askedIds) {
    assert.equal(box.tailPending.has(id), false, `${id}：这一批已经收尾，pending 必须清掉`)
  }

  // 第二次调用必须能把那 10 行重新候选上（旧代码里它们永久 pending，闸也就永久为假）。
  await box.pull()
  const secondIds = new Set(box.askedFor().slice(roundsMaxOf()).flat())
  for (const id of leftover) assert.ok(secondIds.has(id), `${id}：预算外剩下的行必须能在下一趟补上`)
  assert.equal(box.ready(), true, '本 boot 没有预载集合：闸无事可判（空集为真），这里只看补齐腿的行为')
})

test('F-2 淘汰包时水位一起清：被挤出去的行必须能被重新开拉（旧代码留着 armed，永不重拉）', async () => {
  const total = cacheMaxOf() + 6
  const rows = Array.from({ length: total }, (_, i) => row('s' + i, 100 + i))
  const visible = rows.map((r) => r.sessionId)
  const lastTimes = Object.fromEntries(visible.map((id) => [id, 2000]))
  const tails = (batch) => Object.fromEntries(batch.map((id) => {
    const r = rows.find((x) => x.sessionId === id)
    return [id, { seq: r.projections.asOfSeq, events: [userMsg('x', 1, r.projections.asOfSeq)], lastMessageAt: 2000 }]
  }))
  const box = pullSandbox({ rows, visible, tails, lastTimes })

  for (const r of rows) {
    box.absorbTail(r.sessionId, { seq: r.projections.asOfSeq, events: [userMsg('x', 1, r.projections.asOfSeq)], lastMessageAt: 2000 })
  }
  assert.equal(box.tailCache.size, cacheMaxOf(), `池子上限 ${cacheMaxOf()}`)
  const evicted = rows.slice(0, 6).map((r) => r.sessionId)
  for (const id of evicted) {
    assert.equal(box.tailCache.has(id), false, `${id}：包已被挤出去`)
    assert.equal(box.tailArmedAt[id], undefined, `${id}：包走了水位必须一起清——留着就是「看似已预载、永不重拉」`)
    assert.equal(box.tailReadyAt[id], undefined, `${id}：ready 水印同理`)
  }

  // 请求侧只能按水位判断「这一行要不要」，水位清了才会重新开拉。
  await box.pull()
  const askedIds = new Set(box.askedFor().flat())
  for (const id of evicted) assert.ok(askedIds.has(id), `${id}：被淘汰的行必须重新开拉，否则它永远等不到答案`)
})

test('F-4 activeSession 非空也不阻闸：覆盖集走 applyBootTails 落包，不经过 requestVisibleTails', async () => {
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({
    rows,
    visible: ['a'],
    bootTails: { a: { seq: 10, events: [userMsg('x', 1, 10)], lastMessageAt: 2000 } },
    lastTimes: { a: 2000 },
    activeSession: 'reading',
  })
  assert.equal(box.ready(), true, '预载落包与 activeSession 无关：集合已就绪')

  let settled = 0
  let readied = 0
  const settle = settleRunner(box, { onSettled: () => { settled += 1 }, onReady: () => { readied += 1 } })
  await settle()
  assert.equal(settled, 1, 'activeSession 非空时卡照样收（旧代码 requestVisibleTails 早退 ⇒ ovSettle 恒 return）')
  assert.equal(readied, 0, '没有阶梯可 settle 时不许走 ovReady')
  assert.equal(box.asked(), 0, '集合已就绪就不该再发补齐请求')
})

test('Major-1① 确定性无内容的三种答复立刻算这一行满足，且绝不往 tailCache 塞空包', async () => {
  for (const err of ['no-cursor', 'subagent', 'unknown']) {
    const rows = [row('a', 10, 1000)]
    const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { error: err } } })
    assert.equal(box.ready(), false, `${err}：答案还没到手前不就绪`)
    await box.pull()
    assert.equal(box.tailSettled.a, 10, `${err}：按行戳（stamp）记终态，不记 id 就完了`)
    assert.equal(box.tailCache.has('a'), false, `${err}：绝不塞 synthetic 空包——poolHit／paintInstantSession 会把「有包」当真去画，画出来就是空屏`)
    assert.equal(box.ready(), true, `${err}：这一行算满足，卡可以收`)
  }
})

test('Major-1① 终态按行戳键控：行戳一推进，旧的「没有尾巴」结论立刻失配、必须重新补拉', async () => {
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { error: 'no-cursor' } } })
  await box.pull()
  assert.equal(box.ready(), true, '同一行戳下算满足')

  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false, '行戳推进 = 换了一个问题，终态不许赖在旧戳上')
})

test('Major-1② page-failed 到 TAIL_RETRY_MAX 才是有界放弃；到上限前仍不算就绪', async () => {
  const cap = retryMaxOf()
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { error: 'page-failed' } } })
  for (let i = 1; i < cap; i++) {
    await box.pull()
    assert.equal(box.tailSettled.a, undefined, `第 ${i} 次失败还没到上限：不放弃`)
    assert.equal(box.ready(), false, `第 ${i} 次失败还没到上限：仍算未就绪`)
  }
  await box.pull()
  assert.equal(box.tailFailed.a.count, cap, `失败计数到 ${cap}`)
  assert.equal(box.tailSettled.a, 10, '到上限即按行戳记有界放弃')
  assert.equal(box.tailCache.has('a'), false, '放弃也不许拿空包／旧包冒充')
  assert.equal(box.ready(), true, '有界放弃后不再挂卡：一行拖死整个主页比少一条尾巴更糟')
})

test('W3-A timeout 反复溢出后走有界放弃：不许「停问 + 永不终态 + 永不就绪」三重死锁', async () => {
  const cap = retryMaxOf()
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { error: 'timeout' } } })
  await box.pull()
  assert.ok(box.asked() > 1, 'timeout 必须在本趟内回队再问几趟（超时≠失败）')
  assert.equal(box.tailSettled.a, undefined, `第 1 趟还没到封顶（cap=${cap}）：不放弃`)
  assert.equal(box.ready(), false, '第 1 趟还没到封顶：仍算未就绪')
  for (let i = 1; i < cap; i++) await box.pull()
  assert.equal(box.tailSettled.a, 10, 'timeout 反复溢出到封顶必须按行戳置终态——永不终态就必须永不停止追问，而请求侧到封顶就停问，三者并存必然死锁')
  assert.equal(box.tailCache.has('a'), false, '放弃也不许拿空包／旧包冒充')
  assert.equal(box.ready(), true, '有界放弃后这一行算满足：过渡页是手段不是目标，不许变成终点')

  // 收卡两条腿真能走：终态让 ovSettle 走到 ovPendingSettle（不写假读数）
  let settled = 0
  let readied = 0
  const settle = settleRunner(box, { onSettled: () => { settled += 1 }, onReady: () => { readied += 1 } })
  await settle()
  assert.equal(settled, 1, 'pending 态必须走 ovPendingSettle 收卡')
  assert.equal(readied, 0, '没有阶梯可 settle 时不许走 ovReady')

  // 行戳推进 = 换了一个问题：旧戳的终态失配，必须重新开拉
  const before = box.asked()
  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false, '旧戳的终态不许赖在新戳上')
  await box.pull()
  assert.ok(box.asked() > before, '行戳推进后必须重新开拉，不许被旧终态挡住')
})

test('W3-B 热重载：loadTailBase 恢复 armed/ready/lmAt 三件事实；失配仍重拉', async () => {
  const pack = [userMsg('上一轮的尾巴', 5000, 10)]
  const base = { a: { text: '上一轮的尾巴', time: 5000, pack, filled: true, u: 10 } }
  // ① armed===行戳 ⇒ 就绪，且不再发一趟 session.tails
  const rows = [row('a', 10, 1000)]
  let box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: {}, lastTimes: { a: 5000 }, store: tailBaseStore(base) })
  assert.equal(box.tailReadyAt.a, 10, '热重载必须把 ready 水印补到与 armed 同一个水位')
  assert.equal(box.tailCache.get('a').lmAt, 5000, '条目必须带 lmAt（＝存的 lastAt），请求侧靠它判「该重拉」')
  assert.equal(box.ready(), true, 'armed 与 ready 都等于行戳 ⇒ 就绪，卡能收')
  await box.pull()
  assert.equal(box.asked(), 0, '同一行戳下不许再为它发一趟 session.tails')

  // ② 行戳推进 ⇒ armed/ready 都失配 ⇒ 未就绪且重新开拉
  rows[0].projections.asOfSeq = 11
  assert.equal(box.ready(), false, '行戳一变，热包不再是这一行的答案')
  await box.pull()
  assert.ok(box.askedFor().some((batch) => batch.includes('a')), '行戳失配必须重新开拉')

  // ③ 存储时间与行上时间不一致：第 4 波把这条判据从闸上挪到请求侧——闸只问「这一行的
  // 答案到手没有」，包里的时间与行钟不一致是「该重拉」的触发条件，不是「没到手」。
  box = pullSandbox({ rows: [row('a', 10, 1000)], visible: ['a'], cover: ['a'], tails: {}, lastTimes: { a: 6000 }, store: tailBaseStore(base) })
  assert.equal(box.ready(), true, '包已到手且水位对齐行戳：闸不再拿 lmAt 判就绪（旧断言钉的是 lmAt 必须同源）')
  await box.pull()
  assert.ok(box.askedFor().some((batch) => batch.includes('a')), '时间不一致仍必须重新开拉（触发条件留在请求侧）')
})

test('W3-C lmAt=0 不判失配：零记录页（有 answer 无时间）不许把闸钉成永久否、也不许每轮重拉', async () => {
  // 桥侧 collectSessionTails 在 page.ok 但 records 为空时仍给合法 answer（events:[]、
  // lastMessageAt:0、seq>0），页侧落包后 lmAt=0；请求侧对 lmAt<=0 不做同源比较。
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { events: [], seq: 10, lastMessageAt: 0 } }, lastTimes: { a: 6000 } })
  await box.pull()
  assert.equal(box.tailCache.get('a').lmAt, 0, '事实：这一页没有任何可用时间')
  assert.equal(box.tailArmedAt.a, 10, '水位仍按 seq 盖章')
  assert.equal(box.ready(), true, 'lmAt=0 是「没有时间可比」不是「时间不一致」：闸不许永远判否')
  const before = box.asked()
  await box.pull()
  assert.equal(box.asked(), before, '没有时间可比就没有失配可纠：不许每轮重拉')
})

test('Major-1 收卡那一刻：终态让 ovSettle 走到 ovPendingSettle，且没有任何假数字／旧包上屏', async () => {
  const rows = [row('a', 10, 1000)]
  const box = pullSandbox({ rows, visible: ['a'], cover: ['a'], tails: { a: { error: 'no-cursor' } } })
  let settled = 0
  let readied = 0
  const settle = settleRunner(box, { onSettled: () => { settled += 1 }, onReady: () => { readied += 1 } })
  assert.equal(box.ready(), false, '补拉前未就绪')
  await settle()
  assert.equal(box.ready(), true, '终态到手后这一行算满足')
  assert.equal(settled, 1, 'pending 态必须走 ovPendingSettle 收卡（四格留白、不写假读数）')
  assert.equal(readied, 0, '没有阶梯可 settle 时不许走 ovReady')
  assert.equal(box.tailCache.size, 0, '收卡时 tailCache 里没有拿旧包／空包冒充的条目')
  assert.equal(box.tailArmedAt.a, undefined, '终态不盖 armed 水印：它不是一个尾巴答案')
})

// localStorage 替身：只给热重载那条腿（loadTailBase）用，装的是「上一轮已经落盘」的包。
function tailBaseStore(seed) {
  const data = new Map([[tailBaseKeyOf(), JSON.stringify(seed)]])
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
  }
}
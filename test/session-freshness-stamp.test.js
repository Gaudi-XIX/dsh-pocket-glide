// 2026-11-26 fix-pocket-session-freshness-real-message-time — 页侧新鲜度水印守卫档。
// 复用 boot-ready-visible-rows 的 tailSandbox 范式：从出货资产切真函数执行，
// 只替 rpc / DOM / localStorage 等外部依赖。三件事：
//   A. 行水印（projections.asOfSeq）被 Bot 回复推进、updatedAt 不动 ⇒ 仍要补拉
//      （与「水印未变即不补拉」成对照）；
//   B. 本地有旧包 + 水印已前进 ⇒ 先全屏过渡不画旧内容，fillTail 补齐盖新水印后才上屏；
//      新鲜包（tailReadyAt 盖在行戳上）才点开即画；
//   C. 红点：updatedAt 旧、lastMessageAt 新 ⇒ 判未读；两者都旧 ⇒ 判已读。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }) }

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, name + ' must exist in the rendered asset')
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces after ' + name)
}

const numberAt = (re, why) => {
  const m = assets.zh.js.match(re)
  assert.ok(m, why)
  return Number(m[1])
}

const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
})

const tailHelpers = (js) => {
  const a = js.indexOf('let tGate=')
  const b = js.indexOf('const TAIL_BASE_KEY=', a)
  assert.ok(a > 0 && b > a, 'tail gate helpers must exist')
  return js.slice(a, b)
}

// 尾巴腿沙箱：requestVisibleTails / absorbTail / fillTail 真身 + 计数替身。
const tailSandbox = ({ state = {}, rpcImpl, historyImpl }) => {
  const js = assets.zh.js
  const body = [
    extractFunction(js, 'contentBlocks'),
    extractFunction(js, 'eventSeq'),
    extractFunction(js, 'rowStampOf'),
    extractFunction(js, 'extractTail'),
    extractFunction(js, 'tailPack'),
    extractFunction(js, 'mergeEntries'),
    extractFunction(js, 'tailHave'),
    extractFunction(js, 'absorbTail'),
    extractFunction(js, 'applyBootTails'),
    extractFunction(js, 'requestVisibleTails'),
    extractFunction(js, 'fillTail'),
    'async ' + extractFunction(js, 'fillScreen'),
    tailHelpers(js),
  ].join('\n')

  const fn = new Function('rpc, historyRpc, noteSessionMessageAt, renderWorkspaces, fakeHost, state, saveTailBase', [
    'const TAIL_TEXT_LIMIT=' + numberAt(/const TAIL_TEXT_LIMIT=(\d+);/, 'TAIL_TEXT_LIMIT'),
    'const TAIL_PACK_MAX=' + numberAt(/const TAIL_PACK_MAX=(\d+);/, 'TAIL_PACK_MAX'),
    'const TAIL_CACHE_MAX=' + numberAt(/const TAIL_CACHE_MAX=(\d+);/, 'TAIL_CACHE_MAX'),
    'const TAIL_RETRY_MAX=' + numberAt(/const TAIL_RETRY_MAX=(\d+);/, 'TAIL_RETRY_MAX'),
    'const TAIL_BATCH_MAX=' + numberAt(/const TAIL_BATCH_MAX=(\d+);/, 'TAIL_BATCH_MAX'),
    'const TAIL_ROUNDS_MAX=' + numberAt(/const TAIL_ROUNDS_MAX=(\d+);/, 'TAIL_ROUNDS_MAX'),
    'const TAIL_REQUEUE_MAX=' + numberAt(/const TAIL_REQUEUE_MAX=(\d+);/, 'TAIL_REQUEUE_MAX'),
    'const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailPending=new Set(),tailFailed={},tailSettled={},tailCover=new Set()',
    'let activeSession=' + JSON.stringify(state.activeSession ?? null),
    'let tailRound=Promise.resolve()',
    'const sessionSummaries=' + JSON.stringify(state.rows ?? []),
    'const jn=new Map()',
    'const visibleMessages=(events)=>events',
    'const qj=()=>false',
    'const trimTo=(pack)=>pack',
    'const $=(sel)=>({clientHeight:844,scrollHeight:0})',
    'const qk=()=>-1',
    'const olderPage=(id,anchor)=>historyRpc("session.history",{sessionId:id})',
    'let repaints=0',
    'function paintInstantSession(){repaints+=1;return true}',
    body,
    'return { requestVisibleTails: () => requestVisibleTails(fakeHost()), applyBootTails, fillTail, tailCache, tailArmedAt, tailReadyAt, repaintRef: () => repaints, paint: () => paintInstantSession() }'
  ].join('\n'))
  return fn(rpcImpl, historyImpl || rpcImpl, () => {}, () => {}, () => ({
    querySelectorAll: (sel) => sel === '.task-row[data-id]' ? (state.visible || []).map((id) => ({ getAttribute: () => id })) : []
  }), state, () => {})
}

test('watermark advanced while the prompt clock stood still', async () => {
  const state = { rows: [{ sessionId: 'a', updatedAt: 10, projections: { asOfSeq: 11 } }], visible: ['a'] }
  const asked = []
  const box = tailSandbox({
    state,
    rpcImpl: async (method, payload) => {
      asked.push(method)
      return { tails: { a: { updatedAt: 10, seq: 11, events: [userMsg('新消息', 200, 11)] } } }
    }
  })
  box.applyBootTails({ a: { updatedAt: 10, seq: 10, events: [userMsg('自带第一条', 100, 1)] } })
  await box.requestVisibleTails()
  assert.equal(asked.filter((m) => m === 'session.tails').length, 1, 'Bot 回复推进了 asOfSeq 而 updatedAt 不动 ⇒ 必须补拉')
  assert.equal(asked.filter((m) => m === 'session.history').length, 0, '新契约：requestVisibleTails 回包后不再自动 fillTail 补到满屏或最早一页')
  assert.equal(box.tailCache.get('a').text, '新消息', '补到的是新包')
  assert.equal(box.tailArmedAt.a, 11, '盖的是水印戳')

  const quietAsked = []
  const quiet = { rows: [{ sessionId: 'a', updatedAt: 10, projections: { asOfSeq: 10 } }], visible: ['a'] }
  const quietBox = tailSandbox({ state: quiet, rpcImpl: async (...a) => { quietAsked.push(a); return { tails: {} } } })
  quietBox.applyBootTails({ a: { updatedAt: 10, seq: 10, events: [userMsg('自带第一条', 100, 1)] } })
  await quietBox.requestVisibleTails()
  assert.equal(quietAsked.filter(([method]) => method === 'session.tails').length, 0, '水印未变即不重拉尾巴')
  assert.equal(quietBox.repaintRef(), 0, '水印未变也不重画')
})

test('陈旧包 + 新行戳 ⇒ 先全屏过渡不画旧内容，补齐盖水印后才上屏', async () => {
  const state = { activeSession: 'a', rows: [{ sessionId: 'a', updatedAt: 10, projections: { asOfSeq: 11 } }], visible: ['a'] }
  const box = tailSandbox({
    state,
    rpcImpl: async () => ({ tails: {} }),
    historyImpl: async () => ({ events: [userMsg('后台补齐', 300, 11)], hasMore: false })
  })
  box.applyBootTails({ a: { updatedAt: 10, seq: 10, events: [userMsg('自带第一条', 100, 1)] } })
  // 复刻 openSession 入口的新字面序列：poolHit → poolFresh（tailReadyAt 盖在行戳上才直进）
  // → 陈旧包不先画旧内容，先显示全屏过渡页 → await fillTail 补齐 → 盖水印后上屏。
  const summary = state.rows[0]
  const tv = box.tailCache.get('a')
  const poolHit = !!(tv && tv.filled && Array.isArray(tv.pack) && tv.pack.length)
  const stampOf = (row) => {
    const n = Number(row && row.projections && row.projections.asOfSeq)
    if (Number.isSafeInteger(n) && n > 0) return n
    const u = Number(row && row.updatedAt)
    return Number.isSafeInteger(u) && u > 0 ? u : 0
  }
  const poolFresh = poolHit && stampOf(summary) > 0 && Number(box.tailReadyAt.a || 0) === stampOf(summary)
  let painted = poolFresh && box.paint() && true
  const overlayShown = !painted
  await box.fillTail('a', poolHit)
  assert.equal(poolFresh, false, '旧水印 + 新行戳不算直进，不许拿 tailArmedAt 冒充新鲜')
  assert.equal(overlayShown, true, '陈旧包先显示全屏过渡页，绝不先画旧内容闪一下')
  assert.equal(box.tailReadyAt.a, 11, '补齐后水印盖在新行戳上')
  assert.ok(box.repaintRef() >= 1, '补齐后重画把新包上屏')
})

test('红点：updatedAt 旧、lastMessageAt 新 ⇒ 判未读；两者都旧 ⇒ 判已读', () => {
  const js = assets.zh.js
  const isNoticeUnread = extractFunction(js, 'isNoticeUnread')
  const lastMessageAtOf = extractFunction(js, 'lastMessageAtOf')
  const recency = numberAt(/const UNREAD_RECENCY_MS=(\d+)/, 'UNREAD_RECENCY_MS')
  const makeUnread = (clock) => new Function('lastMessageAt, openedAtLedgerReady, UNREAD_RECENCY_MS', lastMessageAtOf + '\n' + isNoticeUnread + '\nreturn isNoticeUnread')(clock, true, recency)
  const now = Date.now()
  const summary = { sessionId: 'a', updatedAt: now - 60000 }
  const fresh = makeUnread({ a: now - 1000 })
  assert.equal(fresh(summary, now - 30000, null), true, 'updatedAt 旧但 lastMessageAt 新 ⇒ 未读')
  const stale = makeUnread({ a: now - 60000 })
  assert.equal(stale(summary, now - 30000, null), false, '两者都旧 ⇒ 已读')
})

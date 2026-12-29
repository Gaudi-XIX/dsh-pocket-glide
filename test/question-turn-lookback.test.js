// fix-pocket-assistant-text-missing-on-phone 判据④⑤的桥侧锁定（判屏口径已按
// user 2026-12-11 08:59 收敛：桥只给一页，装多少由页面量）：
// 调用方说某会话有未答提问卡、且桥确实还有更老记录时，collectSessionTails 做恰好一次
// 定点回翻（maxMessages=HISTORY_PAGE_MAX_MESSAGES）把更老一页并回；没有未答卡的会话、
// 或整段都已在手上的会话，不多发任何请求（fetch 计数断言）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

const TEXT = 'x'.repeat(308)

function userPrompt(seq, turn) {
  return { seq, type: 'user/message', data: { turn, message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'q' + turn }] } } }
}
function assistantText(seq, turn, text) {
  return { seq, type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text }] } } }
}
function askCard(seq, turn) {
  return { seq, type: 'tool/call', data: { turn, name: 'ask_user', message: {} } }
}
function toolResult(seq, turn) {
  return { seq, type: 'tool/result', data: { turn, message: { content: [{ type: 'tool-result', content: [] }] } } }
}

/** turn 2 的过程记录带长文本：一页 40 条（TAIL_MAX_RECORDS）把更老的提问回合挤出页外，故需要那次定点回翻。 */
function processNoise(seq, turn) {
  return { seq, type: 'tool/result', data: { turn, message: { content: [{ type: 'tool-result', content: [] }, { type: 'text', text: 'y'.repeat(60) }] } } }
}
function turnEnd(seq, turn) {
  return { seq, type: 'turn/end', data: { turn } }
}

/** turn 1 = 正文+提问卡（seq 1..6）；turn 2 = 150 条过程压在其后（seq 7..159）。 */
function bigSessionRecords() {
  const records = [
    userPrompt(1, 1),
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    assistantText(3, 1, TEXT),
    askCard(4, 1),
    toolResult(5, 1),
    turnEnd(6, 1),
    userPrompt(7, 2),
    { seq: 8, type: 'turn/start', data: { turn: 2 } }
  ]
  for (let seq = 9; seq <= 158; seq += 1) records.push(processNoise(seq, 2))
  records.push(turnEnd(159, 2))
  return records
}

/** 小会话：一轮装得下，卡就在首屏窗口里。 */
function smallSessionRecords() {
  return [
    userPrompt(1, 1),
    { seq: 2, type: 'turn/start', data: { turn: 1 } },
    assistantText(3, 1, TEXT),
    askCard(4, 1),
    toolResult(5, 1),
    turnEnd(6, 1)
  ]
}

function makeBridge(records, calls) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.tailsMemoryCache = new Map()
  bridge.now = () => Date.now()
  bridge.invokeHarness = async (endpoint, args) => {
    if (endpoint !== 'session/events') return { ok: false, error: 'unexpected ' + endpoint }
    calls.push(args.request)
    const request = args.request
    const before = typeof request.beforeSeq === 'number' ? request.beforeSeq : Infinity
    const older = records.filter((record) => record.seq < before)
    const page = request.beforeSeq === undefined ? records.slice(-request.maxMessages) : older.slice(-request.maxMessages)
    return { ok: true, value: { records: page, hasMore: request.beforeSeq === undefined ? false : older.length > page.length } }
  }
  return bridge
}

function row(sessionId, throughSeq) {
  return [sessionId, { projections: { asOfSeq: throughSeq }, updatedAt: 1 }]
}

test('awaiting session whose window lost the question turn gets exactly one lookback that restores text+card', async () => {
  const records = bigSessionRecords()
  const calls = []
  const bridge = makeBridge(records, calls)
  const tails = await LanMobileBridge.prototype.collectSessionTails.call(
    bridge,
    ['s1'],
    new Map([row('s1', 159)]),
    { awaiting: new Set(['s1']) }
  )
  const answer = tails.s1
  assert.ok(answer && !answer.error, 'tail answer must not be an error')
  const seqs = new Set(answer.events.map((entry) => entry.seq))
  assert.ok(seqs.has(3), 'criterion 1: the assistant text must survive in the tail window')
  assert.ok(seqs.has(4), 'criterion 2: the question card rides in the same window')
  assert.ok(seqs.has(4) && seqs.has(3) && seqs.has(1), 'criterion 4: question turn recovered despite 150+ later events')
  // 恰好一次额外回翻：1 次首屏页 + 1 次定点回翻，且回翻带的是 HISTORY_PAGE_MAX_MESSAGES。
  assert.equal(calls.length, 2, 'exactly one targeted lookback, no more')
  const lookback = calls[1]
  assert.equal(lookback.maxMessages, 200)
  assert.equal(lookback.beforeSeq, 120)
})

test('a session already fully in hand triggers no lookback', async () => {
  const calls = []
  const bridge = makeBridge(smallSessionRecords(), calls)
  const tails = await LanMobileBridge.prototype.collectSessionTails.call(
    bridge,
    ['s1'],
    new Map([row('s1', 6)]),
    { awaiting: new Set(['s1']) }
  )
  const seqs = new Set(tails.s1.events.map((entry) => entry.seq))
  assert.ok(seqs.has(3) && seqs.has(4))
  assert.equal(calls.length, 1, 'no extra fetch when the bridge already holds the whole session')
})

test('sessions without an unanswered question never look back (fetch-count guard)', async () => {
  const records = bigSessionRecords()
  const calls = []
  const bridge = makeBridge(records, calls)
  const tails = await LanMobileBridge.prototype.collectSessionTails.call(
    bridge,
    ['s1'],
    new Map([row('s1', 159)]),
    {}
  )
  const seqs = new Set((tails.s1.events || []).map((entry) => entry.seq))
  assert.ok(!seqs.has(4), 'without awaiting the card may fall out of the window')
  assert.equal(calls.length, 1, 'no lookback fetch for sessions without an awaiting question')
})

test('two awaiting sessions look back independently, events never cross sessions', async () => {
  const a = bigSessionRecords()
  const b = smallSessionRecords().map((record) => ({ ...record, seq: record.seq + 1000 }))
  const callsA = []
  const callsB = []
  const bridges = {
    sa: makeBridge(a, callsA),
    sb: makeBridge(b, callsB)
  }
  const invoke = bridges.sa.invokeHarness
  // 单桥里跑两会话：地址不同、记录集不同，用地址分派到各自记录集。
  bridges.sa.invokeHarness = async (endpoint, args) => {
    if (args.request.address?.sessionId === 'sb') return invokeBridge(bridges.sb, endpoint, args)
    return invoke(endpoint, args)
  }
  function invokeBridge(bridge, endpoint, args) {
    return bridge.invokeHarness(endpoint, args)
  }
  const tails = await LanMobileBridge.prototype.collectSessionTails.call(
    bridges.sa,
    ['sa', 'sb'],
    new Map([row('sa', 159), row('sb', 1006)]),
    { awaiting: new Set(['sa', 'sb']) }
  )
  const seqsA = new Set(tails.sa.events.map((entry) => entry.seq))
  const seqsB = new Set(tails.sb.events.map((entry) => entry.seq))
  assert.ok(seqsA.has(3) && seqsA.has(4), 'session A recovered its own text+card')
  assert.ok(seqsB.has(1003) && seqsB.has(1004), 'session B recovered its own text+card')
  assert.ok(!seqsA.has(1003) && !seqsB.has(3), 'criterion 5: events never cross sessions')
  assert.equal(callsA.length + callsB.length, 3, 'one initial page per session plus one lookback each where needed')
})

// 尾巴的屏幕窗口（用户 2026-11-22 定案，change 2026-11-22-fix-pocket-count-口径）：
// 以 turn 为粒度从最新往上装，装到一屏就停；切点只落 turn 边界，不再有条数/字节判据。
// TAIL_MAX_RECORDS / TAIL_MAX_BYTES 仍导出给旧调用点，但不再参与裁剪。
import test from 'node:test'
import assert from 'node:assert/strict'
import { fitTailToScreen, tailTurnIsWhole, TAIL_MAX_RECORDS, TAIL_MAX_BYTES, tailEntryBytes } from '../lib/bridge.js'

const BUDGET = 1400

function record(seq, type, text, turn) {
  const entry = { seq, type, data: {} }
  if (turn !== undefined) entry.data.turn = turn
  if (type === 'user/message') entry.data.message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
  else if (type === 'assistant/message') entry.data.message = { content: [{ type: 'text', text }] }
  else entry.data.message = { content: [{ type: 'tool-result', toolCallId: 'c' + seq, content: [] }] }
  return entry
}
const seqsOf = (window) => window.map((entry) => (entry && typeof entry === 'object' ? entry.seq : entry))

/** 一轮完整记录：提问 → turn/start → 过程 → 回答 → turn/end。返回 `[records, nextSeq]`。 */
function turn(seq, label, text = 'ok', steps = 0) {
  const page = [record(seq, 'user/message', 'q' + label, label), record(seq + 1, 'turn/start', '', label)]
  for (let i = 0; i < steps; i += 1) page.push(record(seq + 2 + i, 'tool/result', '', label))
  page.push(record(seq + 2 + steps, 'assistant/message', text, label))
  page.push(record(seq + 3 + steps, 'turn/end', '', label))
  return [page, seq + 4 + steps]
}

test('a conversation that already fits one screen is returned whole', () => {
  const [a, next] = turn(1, 1)
  const [b] = turn(next, 2)
  assert.deepEqual(seqsOf(fitTailToScreen(a.concat(b), BUDGET)), seqsOf(a.concat(b)))
})

test('the newest turn is kept whole even when it alone exceeds the budget', () => {
  const [page] = turn(1, 1, 'x'.repeat(BUDGET * 2))
  const window = fitTailToScreen(page, BUDGET)
  assert.deepEqual(seqsOf(window), seqsOf(page), 'a turn is never cut in half')
  assert.equal(window[2].data.message.content[0].text.length, BUDGET * 2, 'the answer arrives untruncated')
})

test('a page with only an oversized answer ships it whole', () => {
  const page = [record(1, 'assistant/message', 'y'.repeat(BUDGET * 3))]
  assert.deepEqual(seqsOf(fitTailToScreen(page, BUDGET)), [1])
})

test('older turns are dropped whole when the screen fills; the cut lands on a turn boundary', () => {
  let page = []
  let seq = 1
  for (let label = 1; label <= 20; label += 1) {
    const [rows, next] = turn(seq, label, 'a'.repeat(60))
    page = page.concat(rows)
    seq = next
  }
  const window = fitTailToScreen(page, BUDGET)
  assert.ok(window.length < page.length, 'some turns were dropped')
  assert.ok(window.length > 0, 'at least the newest turn survived')
  const first = window[0]
  assert.equal(first.type, 'user/message', 'the window begins with a question, not a half-turn')
  assert.deepEqual(seqsOf(window), seqsOf(page).slice(page.length - window.length), 'the surviving turns are the newest contiguous suffix')
})

test('the 40-record ceiling no longer trims a screenful of short turns', () => {
  let page = []
  let seq = 1
  for (let label = 1; label <= 60; label += 1) {
    const [rows, next] = turn(seq, label)
    page = page.concat(rows)
    seq = next
  }
  assert.ok(page.length > TAIL_MAX_RECORDS, 'the fixture is larger than the retired ceiling')
  assert.equal(fitTailToScreen(page, BUDGET * 100).length, page.length, 'every whole turn stays when the screen is large')
})

test('the 24KB byte ceiling no longer trims one heavy turn', () => {
  const heavy = (seq) => ({
    seq,
    type: 'tool/result',
    data: { message: { content: [{ type: 'tool-result', toolCallId: 'c' + seq, content: [{ type: 'text', text: 'z'.repeat(2000) }] }] } }
  })
  const page = [record(1, 'user/message', '整理一下工具输出', 1), record(2, 'turn/start', '', 1)]
  for (let seq = 3; seq <= 123; seq += 1) page.push(heavy(seq))
  page.push(record(124, 'assistant/message', 'done', 1), record(125, 'turn/end', '', 1))
  const bytes = page.reduce((total, entry) => total + tailEntryBytes(entry), 0)

  assert.ok(bytes > TAIL_MAX_BYTES, 'the fixture crosses the retired byte ceiling')
  assert.equal(fitTailToScreen(page, BUDGET * 100).length, page.length, 'one whole turn is never cut by bytes')
})

test('a prompt arriving before turn/start stays in the same turn', () => {
  const page = [
    record(1, 'user/message', 'q', 1),
    record(2, 'turn/start', '', 1),
    record(3, 'assistant/message', 'a', 1),
    record(4, 'turn/end', '', 1)
  ]
  assert.deepEqual(seqsOf(fitTailToScreen(page, BUDGET)), [1, 2, 3, 4])
})

test('a half turn at the window head cannot become the cut point', () => {
  // 页窗口从某轮中间开始（无 turn/start，头一条也不是提问）：这种半截组不许被选中。
  const half = [record(11, 'tool/result', '', 1), record(12, 'tool/result', '', 1)]
  const [whole] = turn(20, 2)
  const window = fitTailToScreen(half.concat(whole), 200)
  assert.deepEqual(seqsOf(window), seqsOf(whole), 'only the whole turn survives')
})

test('a turn/start without the prompt is still a half turn', () => {
  // 窗口正好从 turn/start 开头，提问被切在外面：有 started 证据也不算整轮。
  const half = [record(11, 'turn/start', '', 1), record(12, 'assistant/message', 'a', 1), record(13, 'turn/end', '', 1)]
  const [whole] = turn(20, 2)
  // 预算 200 让 half(约 73 列)+whole(约 100 列)在旧逻辑下装得下：这条用例
  // 才能真正因「started 被误当完整」而红，不被预算判据掩盖成假绿。
  assert.deepEqual(seqsOf(fitTailToScreen(half.concat(whole), 200)), seqsOf(whole))
})

test('tailTurnIsWhole requires a real user prompt, not just a turn/start', () => {
  assert.equal(tailTurnIsWhole(null), false)
  assert.equal(tailTurnIsWhole({ started: true, prompted: false, first: null }), false)
  assert.equal(tailTurnIsWhole({ started: true, prompted: true }), true)
  assert.equal(tailTurnIsWhole({ prompted: true, first: record(1, 'user/message', 'q', 1) }), true)
  assert.equal(tailTurnIsWhole({ prompted: false, first: record(1, 'tool/result', '', 1) }), false)
})

test('the window is ordered by seq, and a seq-less row rides at the tail', () => {
  const seqless = { type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'no seq' }] } } }
  const page = [record(3, 'assistant/message', 'x'.repeat(BUDGET * 2), 2), seqless, record(1, 'user/message', 'go', 1)]
  assert.deepEqual(seqsOf(fitTailToScreen(page, BUDGET)), [1, 3, undefined])
})

test('empty and junk input answer without throwing', () => {
  assert.deepEqual(fitTailToScreen([], BUDGET), [])
  assert.deepEqual(fitTailToScreen(null, BUDGET), [])
  assert.deepEqual(fitTailToScreen(undefined, BUDGET), [])
  assert.deepEqual(fitTailToScreen('nope', BUDGET), [])
  assert.deepEqual(fitTailToScreen([null, 3, 'x'], BUDGET), [null, 3, 'x'])
})

test('the input page is never mutated', () => {
  const [page] = turn(1, 1, 'b'.repeat(BUDGET * 2))
  const before = JSON.parse(JSON.stringify(page))
  fitTailToScreen(page, BUDGET)
  assert.deepEqual(page, before)
})

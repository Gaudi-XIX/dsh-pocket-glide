// 过渡卡第 4 格的口径（change 2026-11-23-fix-pocket-preload-count-truth）：数本次预载包
// 实际携带的用户可读消息条数（text/image/file 等气泡；过程卡与 turn-error 不计；消息条，
// 不是屏单位）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { countVisibleMessageUnits, preloadMessageCount } from '../lib/pages.js'

function entry(seq, type, text, turn) {
  const event = { seq, type, data: {} }
  if (turn !== undefined) event.data.turn = turn
  if (type === 'user/message') event.data.message = { source: { kind: 'user' }, content: [{ type: 'text', text }] }
  else if (type === 'assistant/message') event.data.message = { content: [{ type: 'text', text }] }
  else event.data.message = { content: [{ type: 'tool-result', toolCallId: 'c' + seq, content: [] }] }
  return event
}

/** 一轮完整对话：提问 → turn/start → 过程 → 回答 → turn/end。 */
function turn(seq, label, text = 'ok', steps = 0) {
  const rows = [entry(seq, 'user/message', 'q' + label, label), entry(seq + 1, 'turn/start', '', label)]
  for (let i = 0; i < steps; i += 1) rows.push(entry(seq + 2 + i, 'tool/call', 'c' + i, label))
  rows.push(entry(seq + 2 + steps, 'assistant/message', text, label), entry(seq + 3 + steps, 'turn/end', '', label))
  return [rows, seq + 4 + steps]
}

const tailsOf = (events) => ({ s: { events } })
const count = (events) => countVisibleMessageUnits(tailsOf(events))

test('one small turn counts its user and assistant rows', () => {
  const [rows] = turn(1, 1)
  assert.equal(count(rows), 2)
})

test('a whole turn with many process records still counts as its painted rows', () => {
  const [rows] = turn(1, 1, 'done', 40)
  assert.equal(count(rows), 2, 'process records collapse into one card row')
})

// change 2026-11-23-fix-pocket-preload-count-truth：数字与屏像素脱钩——数的是本次预载包
// 实际携带的用户可读消息条数；回退到「超屏轮只计 1」的屏单位口径时以下三条全部转红。
test('a turn taller than one screen still counts every readable bubble', () => {
  const [rows] = turn(1, 1, 'y'.repeat(20000))
  assert.equal(count(rows), 2, 'one user bubble + one answer bubble, screen pixels irrelevant')
})

test('every turn in the pack counts, no screen cutoff from the oldest side', () => {
  let rows = []
  let seq = 1
  for (let label = 1; label <= 12; label += 1) {
    const [one, next] = turn(seq, label)
    rows = rows.concat(one)
    seq = next
  }
  assert.equal(count(rows), 24, '12 turns × (1 user + 1 answer) bubbles, all carried by the pack')
})

test('long rows per turn count whole bubbles, not screen units', () => {
  let rows = []
  let seq = 1
  for (let label = 1; label <= 6; label += 1) {
    const [one, next] = turn(seq, label, 'a'.repeat(200))
    rows = rows.concat(one)
    seq = next
  }
  assert.equal(count(rows), 12, '6 turns × (1 user + 1 answer) bubbles')
})

test('the page merge keeps two same-numbered prompts in one turn', () => {
  // Guard the page's own merging rule: only a distinct turn starts a new turn.
  const rows = turn(1, 1)[0].concat(turn(5, 1)[0])
  assert.equal(count(rows), 3)
})

test('preloadMessageCount only reports a completed load', () => {
  const [rows] = turn(1, 1)
  assert.equal(preloadMessageCount({}, true), null)
  assert.equal(preloadMessageCount(tailsOf([]), true), 0)
  assert.equal(preloadMessageCount(tailsOf(rows), false), null)
  assert.equal(preloadMessageCount(tailsOf(rows), true), 2)
})

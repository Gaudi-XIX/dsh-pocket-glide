// 过渡卡第 4 格的口径（change 2026-11-22-fix-pocket-count-口径）：按 turn 从最新往上
// 装够 390×844 一屏；单轮超一屏整轮记 1 条；裁剪后实际下来的条数就是卡上的数字。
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

test('a turn taller than one screen counts as one unit, not a byte-trimmed half', () => {
  const [rows] = turn(1, 1, 'y'.repeat(20000))
  assert.equal(count(rows), 1)
})

test('the count walks back from the newest turn and stops at a full screen', () => {
  let rows = []
  let seq = 1
  for (let label = 1; label <= 12; label += 1) {
    const [one, next] = turn(seq, label)
    rows = rows.concat(one)
    seq = next
  }
  // one turn = 44px user + 44px answer = 88px; 9 turns = 792px, 10 = 880px > 844px
  assert.equal(count(rows), 18, 'the ten oldest turns are not part of this screen')
})

test('a row just under one screen per turn counts whole rows', () => {
  let rows = []
  let seq = 1
  // 200 ASCII columns -> ceil(200/24)=9 lines -> 9*20+24=204px; plus 44px user = 248px.
  // 3 turns = 744px, 4 turns = 992px > 844px.
  for (let label = 1; label <= 6; label += 1) {
    const [one, next] = turn(seq, label, 'a'.repeat(200))
    rows = rows.concat(one)
    seq = next
  }
  assert.equal(count(rows), 6, 'three whole turns fit; the fourth is not counted')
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

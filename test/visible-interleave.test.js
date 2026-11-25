// Interleaved transcript arrangement (change 2026-10-08-feat-pocket-subagent-status-visibility):
// the desktop renders a turn as 过程 → 回复 → 过程 → 回复 → …, cutting on the first
// reply-content block of each step (non-empty text / image / file, reasoning and
// tool calls never cut). The old pocket grouping emitted the whole round's process
// first and stacked every text bubble after it, discarding arrival order.
//
// WHITE-BOX: run the page's own visibleMessages against synthetic frames, the same
// way transcript-order.test.js does. These tests are the mutation proof: reverting
// the single-pass flush back to the round-level grouping fails INTERLEAVE-1 (order)
// and INTERLEAVE-4 (segments), not just a string anchor.
//
// MERGE-* at the bottom is the second half of the same contract (user decision
// 2026-10-10, plan A): a step's LEADING reasoning no longer emits as its own item —
// it heads the reply it produced, inside that message.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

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

function buildSandbox() {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const names = ['eventSeq', 'contentBlocks', 'turnKeyOf', 'stepKey', 'visibleMessages', 'orderUserBubblesByTime']
  const body = names.map((name) => extractFunction(js, name)).join('\n')
  return new Function(
    `${body}
     const jr=new Set();
     let turnElapsedByTurn=new Map(),turnRetryMax=new Map(),turnElapsedHostStart=0,turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null;
     return { visibleMessages }`,
  )()
}

function userEvent(seq, text) {
  return {
    event: { seq, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
  }
}

function textChunk(seq, turn, step, text) {
  return { event: { seq, type: 'assistant/chunk', data: { turn, step, chunk: { type: 'text-delta', index: 0, text } } } }
}

function toolCall(seq, turn, step, callId, name) {
  return { event: { seq, type: 'tool/call', data: { turn, step, callId, name, arguments: { q: name } } } }
}

function toolResult(seq, turn, step, callId) {
  return {
    event: { seq, type: 'tool/result', data: { turn, step, message: { content: [{ type: 'tool-result', toolCallId: callId, content: [{ type: 'text', text: 'ok' }] }] } } },
  }
}

function turnEnd(seq, turn) {
  return { event: { seq, type: 'turn/end', data: { turn } } }
}

function shape(rendered) {
  return rendered.map((message) => {
    if (message.role !== 'assistant') return message.role
    if (message.turnProcess) return `process${message.segment === undefined ? '' : '#' + message.segment}`
    return 'reply:' + message.blocks.map((block) => block.text || block.kind).join('|')
  })
}

// MERGE-3b renders one row through the shipped renderMessage with a stub renderBlock,
// so the third (openKey) argument is exactly what the page would put in data-open-key.
function renderedOpenKeys(message) {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const seen = []
  const renderBlock = (block, streaming, openKey) => { seen.push(openKey); return '' }
  const src = extractFunction(js, 'renderMessage') + ';return renderMessage'
  const renderMessage = new Function('renderBlock', 'renderMessageTail', src)(renderBlock, () => '')
  renderMessage(message)
  return seen
}

test('INTERLEAVE-1 segments alternate with replies in arrival order', () => {
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '跑两步'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    toolResult(3, 1, 1, 'c1'),
    textChunk(4, 1, 1, '第一步完成'),
    toolCall(5, 1, 2, 'c2', 'edit_file'),
    toolResult(6, 1, 2, 'c2'),
    textChunk(7, 1, 2, '第二步也完成'),
    turnEnd(8, 1),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(
    shape(out),
    ['user', 'process#0', 'reply:第一步完成', 'process#1', 'reply:第二步也完成'],
    'each reply cuts the process group; the next tool call opens a new segment',
  )
})

// 2026-10-22 (m01925): the reader drew the stack as
//   干了啥 / 思考 / 回复 / 干了啥 / 思考 / 回复 ...
// so a process group owns exactly the tool calls of its own segment — the
// segment boundary is what breaks the line, nothing merges across a reply.
test('SEGMENT-1 each process segment owns only the tools of its own run', () => {
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '跑两步'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    toolResult(3, 1, 1, 'c1'),
    textChunk(4, 1, 1, '第一步完成'),
    toolCall(5, 1, 2, 'c2', 'edit_file'),
    toolResult(6, 1, 2, 'c2'),
    textChunk(7, 1, 2, '第二步也完成'),
    turnEnd(8, 1),
  ])
  const groups = out.filter((message) => message.turnProcess)
  assert.equal(groups.length, 2, 'one group per run of tool work')
  const names = groups.map((message) => message.blocks.filter((block) => block.kind === 'tool').map((block) => block.name))
  assert.deepEqual(names, [['read_file'], ['edit_file']], 'no tool crosses into a later segment')
  assert.equal(groups.some((message) => 'ledger' in message), false, 'there is no turn-wide ledger behind the grouping')
})

test('INTERLEAVE-2 a text block inside a tool step still cuts before the next tool', () => {
  // Same step produces text then a tool call (streaming order): the reply is the
  // text, and the tool after it must open the NEXT group, not ride before the text.
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    textChunk(2, 1, 1, '先说结论'),
    toolCall(3, 1, 1, 'c1', 'read_file'),
    turnEnd(4, 1),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out), ['user', 'reply:先说结论', 'process#0'], 'arrival order survives the same-node case')
})

test('INTERLEAVE-3 a reasoning-only turn renders one process group and no reply', () => {
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    turnEnd(3, 1),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out), ['user', 'process#0'], 'no reply block ever appears')
  assert.equal(out[1].messageTime, undefined, 'no reply, no clock')
  assert.equal(out[1].usage, undefined, 'no reply, no pill')
})

test('INTERLEAVE-3b a pure-thinking phase is a process group, never standalone think rows', () => {
  // 0.4.40 追加：纯思考阶段（还没有工具调用）曾经渲染成独立「思考」行，第一个
  // 工具一动整行被收进过程折叠——「冒出来又收进去」。思考从一开始就得在折叠里。
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    { event: { seq: 2, type: 'assistant/chunk', data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', index: 0, text: '先想想' } } } },
    toolCall(3, 1, 1, 'c1', 'read_file'),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out), ['user', 'process#0'], 'thinking streams inside the fold; no standalone reasoning message to pop and retract')
})

test('INTERLEAVE-3c a thinking-only segment settles as a process fold, not think rows', () => {
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    { event: { seq: 2, type: 'assistant/chunk', data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', index: 0, text: '先想想' } } } },
    turnEnd(3, 1),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out), ['user', 'process#0'], 'the whole turn is one fold, titled by the thinking phrase')
})

test('INTERLEAVE-4 the clock still rides only the final reply of the turn', () => {
  const sandbox = buildSandbox()
  const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
  const events = [
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    textChunk(3, 1, 1, '中间回复'),
    toolCall(4, 1, 2, 'c2', 'edit_file'),
    { event: { seq: 5, time: 1730000000000, type: 'assistant/message', data: { turn: 1, step: 2, message: { content: [{ type: 'text', text: '最终回复' }] }, usage } } },
    turnEnd(6, 1),
  ]
  const out = sandbox.visibleMessages(events)
  const clocked = out.filter((message) => message.role === 'assistant' && message.messageTime !== undefined)
  assert.equal(clocked.length, 1, 'exactly one bubble carries the clock')
  assert.equal(out.filter((message) => message.usage !== undefined).length, 0, 'no bubble carries a pill any more')
  assert.equal(clocked[0].blocks[0].text, '最终回复', 'and it is the final reply, not the first')
})

test('INTERLEAVE-5 a reply-cut segment is history; only the open tail group stays live', () => {
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    textChunk(3, 1, 1, '说到一半'),
    toolCall(4, 1, 2, 'c2', 'edit_file'),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out).slice(1), ['process#0', 'reply:说到一半', 'process#1'], 'cut group, streaming reply, accumulating tail')
  assert.equal(out[1].streaming, false, 'a segment the reply already cut is folded even while the turn is open')
  assert.equal(out[2].streaming, true, 'the open reply keeps its streaming flag')
  assert.equal(out[3].streaming === undefined || out[3].streaming === true, true, 'the tail group after the reply is the live one')
  assert.equal(out[3].segment, 1, 'the tail is a new segment')
})

test('INTERLEAVE-6 a closed turn renders every segment collapsed', () => {
  const sandbox = buildSandbox()
  const events = [
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    textChunk(3, 1, 1, '回复'),
    toolCall(4, 1, 2, 'c2', 'edit_file'),
    turnEnd(5, 1),
  ]
  const out = sandbox.visibleMessages(events)
  assert.deepEqual(shape(out), ['user', 'process#0', 'reply:回复', 'process#1'], 'trailing tool-only segment survives turn/end')
  assert.equal(out[1].streaming, false, 'flushed segment is collapsed')
  assert.equal(out[3].streaming, false, 'and so is the tail once the turn closes')
})

// ---------------------------------------------------------------------------
// MERGE (user decision 2026-10-10, plan A over a spacing-only patch). The Host ships
// a step as [reasoning, text, tool-call] — counted on two live local sessions, 97 and 6
// records of that shape at 2026-10-10 16:4x — and feeding those records through the
// shipped renderer emitted `[text] [reasoning] [text]`: the fold sat under the reply
// ABOVE it, which is the report. So one step's leading reasoning now heads its own reply.
// ---------------------------------------------------------------------------

const think = (text) => ({ type: 'reasoning', text })
const say = (text) => ({ type: 'text', text })

function stepMessage(seq, turn, step, content) {
  return { event: { seq, type: 'assistant/message', data: { turn, step, message: { content } } } }
}

test('MERGE-1 a reasoning+text step is ONE message with the thought as its head', () => {
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    stepMessage(2, 1, 1, [think('先想一层'), say('第一段答复')]),
    stepMessage(3, 1, 2, [think('再想一层'), say('第二段答复')]),
    turnEnd(4, 1),
  ])
  assert.deepEqual(
    shape(out),
    ['user', 'reply:先想一层|第一段答复', 'reply:再想一层|第二段答复'],
    'the shape this replaced was reply / reasoning-item / reply / reasoning-item — no orphan item between answers',
  )
  assert.deepEqual(out[1].blocks.map((b) => b.kind), ['reasoning', 'text'], 'one message, thought first')
  assert.ok(out[1].openKey, 'and the fold still owns an open-state key')
  assert.notEqual(out[1].openKey, out[2].openKey, 'two merged replies do not share one fold key')
})

test('MERGE-2 thought with no reply of its own still rides the process card', () => {
  // The fallback must not change: a thinking-only stretch joins the accumulated group.
  // It is emitted as an assistant/message with NO step (stepKey then misses the tool
  // call's `1:1` key and opens a fresh node), which is how the record leg actually
  // reaches the page — with a step it would merge, and MERGE-1 already covers that.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    stepMessage(3, 1, undefined, [think('边看边想')]),
    textChunk(4, 1, 2, '查完了'),
    turnEnd(5, 1),
  ])
  assert.deepEqual(shape(out).slice(1), ['process#0', 'reply:查完了'], 'the thought folded into the card, the reply stands alone')
  assert.ok(out[1].blocks.some((b) => b.kind === 'reasoning'), 'and nothing was dropped to make the shape pretty')
})

test('MERGE-3 reasoning that FOLLOWS its own reply heads that reply', () => {
  // Rewritten for fix-pocket-thinking-block-order (decision recorded in design.md).
  // The old contract said "a model that answers then keeps thinking really did think
  // later, so the fold stays below the reply" — that shape (正文 → 时间戳 → 思考胶囊)
  // is exactly what the reader reported. The bubble order is now fixed for every
  // same-node late thought: fold on top, text in the middle, clock at the bottom.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    stepMessage(2, 1, 1, [say('答复在此'), think('答完还在想')]),
    turnEnd(3, 1),
  ])
  assert.deepEqual(shape(out), ['user', 'reply:答完还在想|答复在此'], 'one bubble: the late thought above the answer')
  assert.deepEqual(out[1].blocks.map((b) => b.kind), ['reasoning', 'text'], 'the text stays the last block, so the streaming caret rides it')
  assert.ok(out[1].openKey, 'and the fold still owns an open-state key')
})

test('MERGE-3b a late thought joins the live reply as one bubble', () => {
  // Streaming leg: text-delta then reasoning-delta on the same step/node while the turn
  // is open. The thought is spliced above the text instead of opening a second row.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    textChunk(2, 1, 1, '答复在此'),
    {
      event: {
        seq: 3,
        type: 'assistant/chunk',
        data: { turn: 1, step: 1, chunk: { type: 'reasoning-delta', index: 1, text: '答完还在想' } },
      },
    },
  ])
  assert.deepEqual(shape(out), ['user', 'reply:答完还在想|答复在此'], 'same row, thought above the text')
  assert.deepEqual(out[1].blocks.map((b) => b.kind), ['reasoning', 'text'], 'text stays last')
})

test('MERGE-3b two late thoughts keep distinct fold keys on one reply', () => {
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    stepMessage(2, 1, 1, [say('正文'), think('第一层'), think('第二层')]),
    turnEnd(3, 1),
  ])
  assert.deepEqual(shape(out), ['user', 'reply:第一层|第二层|正文'], 'both thoughts above the text, arrival order kept')
  const keys = renderedOpenKeys(out[1])
  assert.equal(keys.length, 3, 'three blocks rendered')
  assert.equal(new Set(keys).size, 3, 'no two folds share a data-open-key (tapping one cannot open another)')
})

test('MERGE-3b a thought in a later node never reaches back to the previous reply', () => {
  // The attach reference is per node: a reasoning block that opens the NEXT node stays
  // in its process fold below the reply, so cross-node arrival order is untouched.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    toolCall(2, 1, 1, 'c1', 'read_file'),
    textChunk(3, 1, 1, '答复在此'),
    stepMessage(4, 1, 2, [think('另一个节点还在想')]),
    turnEnd(5, 1),
  ])
  assert.deepEqual(shape(out), ['user', 'process#0', 'reply:答复在此', 'process#1'], 'the later node folds below the reply')
  assert.ok(!out[2].blocks.some((b) => b.kind === 'reasoning'), 'the reply did not swallow another node thought')
})

test('MERGE-4 a tool that follows its own narration still opens the next segment', () => {
  // [reasoning, text, tool-call] — the shape the Host actually ships.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userEvent(1, '问'),
    stepMessage(2, 1, 1, [think('想一想'), say('我这就去查'), ]),
    toolCall(3, 1, 1, 'c1', 'grep'),
    toolResult(4, 1, 1, 'c1'),
    stepMessage(5, 1, 2, [think('又一想'), say('查到了')]),
    turnEnd(6, 1),
  ])
  assert.deepEqual(
    shape(out),
    ['user', 'reply:想一想|我这就去查', 'process#0', 'reply:又一想|查到了'],
    'thought+narration in one message, then the tool segment, then the next merged reply',
  )
})

// ---------------------------------------------------------------------------
// 2026-10-22 (real session session-7ad97a26 turn 6, seq 5268→6300): the reader typed
// three times into a turn that was already running. A steer joins the open turn, so
// the host sends NO new turn/start and stamps the bubble with the newest seq — and
// the clock-less process card between it and the previous bubble used to be
// transparent to the ordering pass, which hoisted the bubble above the card it had
// just steered ("把我后面补充的消息顶到了思考条和工具条之上").
// ---------------------------------------------------------------------------

const userAt = (seq, time, text) => ({
  event: { seq, time, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
})

test('STEER-1 a message typed into a running turn stays under the process card', () => {
  // 2026-10-22 second round: the bubble is now spliced into the turn where it arrived
  // instead of being relocated over the card, so the run it interrupted ends above it.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userAt(1, 1000, '开跑'),
    { event: { seq: 2, time: 1000, type: 'turn/start', data: { turn: 1 } } },
    toolCall(3, 1, 1, 'c1', 'read_file'),
    toolResult(4, 1, 1, 'c1'),
    userAt(5, 9000, '途中插话'),
  ])
  assert.deepEqual(shape(out), ['user', 'process#0', 'user'], 'the steered bubble lands below the run it steered into, never above it')
  assert.equal(out[2]._inTurn, true, 'and it is marked as belonging to the open turn, so no later relocation touches it')
})

test('STEER-1b the bubble never wedges inside the unit it steered into', () => {
  // Same shape, only the clocks changed: the bubble now predates the answer that was
  // already on screen. It may move above that answer — the whole 2026-10-19 contract
  // — but it may not be dropped between the answer and the run it belongs to.
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userAt(1, 1000, '开跑'),
    { event: { seq: 2, time: 8000, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '先答一段' }] } } } },
    toolCall(3, 1, 2, 'c1', 'read_file'),
    userAt(5, 5000, '途中插话'),
  ])
  assert.deepEqual(shape(out), ['user', 'user', 'reply:先答一段', 'process#0'], 'the bubble goes above the answer or below the run, never between them')
  assert.equal(out[1].blocks[0].text, '途中插话', 'the steered bubble is the one that moved')
})

test('STEER-1c a bubble that arrives after the run is stamped keeps its place under it', () => {
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userAt(1, 1000, '开跑'),
    { event: { seq: 2, time: 8000, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '先答一段' }] } } } },
    toolCall(3, 1, 2, 'c1', 'read_file'),
    userAt(5, 9000, '途中插话'),
  ])
  assert.deepEqual(shape(out), ['user', 'reply:先答一段', 'process#0', 'user'], 'a clock that is newer than the answer keeps the seq order the host gave it')
})

test('STEER-2 a bubble written before the answer above it still moves back up, tail and all', () => {
  // The 2026-10-19 fix has to survive: a queued message is spliced into the turn with
  // the newest seq, so only its own clock can put it back where it was written — and it
  // must travel past the whole unit (answer plus that answer's clock-less rows).
  const sandbox = buildSandbox()
  const out = sandbox.visibleMessages([
    userAt(1, 1000, '第一问'),
    { event: { seq: 2, time: 5000, type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '第一答' }] } } } },
    toolCall(3, 1, 2, 'c2', 'read_file'),
    userAt(10, 3000, '排队时写的'),
  ])
  assert.deepEqual(shape(out), ['user', 'user', 'reply:第一答', 'process#0'], 'the late bubble returns to its own moment, above the newer answer')
})

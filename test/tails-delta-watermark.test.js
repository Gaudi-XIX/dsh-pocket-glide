// 2026-11-26 — session.tails 增量水印协议（桥侧）。
// 真桥源码 + 覆写 cachedSessionList / invokeHarness，走 forwardRpc('session.tails')。
// 不变式：无 have / 坏 have 与今天逐字一致；削只发生在带合法 have 且校验通过的会话；
// messages 永远在削包前按全量 tails 算（判据 4 / 用户 11-25 10:10 口径）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

const AT = 1_760_000_000_000
const PER = 4

function rec(seq, text) {
  return {
    event: {
      seq,
      type: 'user/message',
      time: AT + seq,
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }
    }
  }
}

function makeBridge({ ids = ['s1'], per = PER, missing = [] } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => AT + 100_000
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  const items = ids.filter((id) => !missing.includes(id)).map((id) => ({
    sessionId: id,
    updatedAt: AT,
    projections: { asOfSeq: 90 }
  }))
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  let pulls = 0
  bridge.invokeHarness = async (endpoint, args) => {
    assert.equal(endpoint, 'session/events')
    pulls += 1
    const id = args.request.address.sessionId
    const records = []
    for (let i = 1; i <= per; i += 1) records.push(rec(i, id + '-' + i))
    return { ok: true, value: { records, hasMore: false } }
  }
  bridge._pulls = () => pulls
  return bridge
}

const have = (s, n = 2, f = 1, u = 12345) => ({ s, n, f, u })
const seqs = (events) => events.map((e) => e.event.seq)

test('no have: full events twice, cached second round still ships bodies and the same count', async () => {
  const bridge = makeBridge({ ids: ['s1', 's2'] })
  const first = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.complete, true)
  const pulls = bridge._pulls()
  const second = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(bridge._pulls(), pulls, 'second round is a cache hit')
  assert.equal(second.value.messages, first.value.messages)
  assert.ok(second.value.messages >= 2)
  assert.equal(second.stage.messages, second.value.messages)
  for (const id of ['s1', 's2']) {
    assert.equal(second.value.tails[id].events.length, PER, 'full pack, not a delta')
    assert.equal(second.value.tails[id].delta, undefined)
    assert.deepEqual(seqs(second.value.tails[id].events), [1, 2, 3, 4])
  }
})

test('legal have: only seq>s ships, base echoes the watermark, count unchanged', async () => {
  const bridge = makeBridge()
  const full = await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(2) } })
  assert.equal(reply.ok, true)
  assert.equal(reply.value.complete, true)
  const hit = reply.value.tails.s1
  assert.deepEqual(seqs(hit.delta), [3, 4])
  assert.deepEqual(hit.base, { s: 2, n: 2, f: 1 })
  assert.equal(hit.updatedAt, AT)
  assert.equal(hit.hasMore, false)
  assert.equal(hit.events, undefined, 'full events are gone on a sliced row')
  assert.equal(reply.value.messages, full.value.messages, 'messages is counted before slicing')
  assert.equal(reply.stage.messages, reply.value.messages)
})

test('empty delta is a valid incremental answer', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(4, 4, 1) } })
  assert.deepEqual(reply.value.tails.s1.delta, [])
  assert.deepEqual(reply.value.tails.s1.base, { s: 4, n: 4, f: 1 })
  assert.equal(reply.value.messages, 4)
})

test('fallback: s missing from this window keeps the full pack', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(99, 4, 1) } })
  const hit = reply.value.tails.s1
  assert.equal(hit.delta, undefined)
  assert.deepEqual(seqs(hit.events), [1, 2, 3, 4])
  assert.equal(reply.value.messages, 4)
})

test('fallback: n above TAIL_MAX_RECORDS keeps the full pack', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(2, 41, 1) } })
  assert.deepEqual(seqs(reply.value.tails.s1.events), [1, 2, 3, 4])
  assert.equal(reply.value.tails.s1.delta, undefined)
})

test('fallback: f>s keeps the full pack', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(2, 2, 3) } })
  assert.deepEqual(seqs(reply.value.tails.s1.events), [1, 2, 3, 4])
  assert.equal(reply.value.tails.s1.delta, undefined)
})

test('fallback: a non-integer watermark keeps the full pack', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1'], have: { s1: have(2.5) } })
  assert.deepEqual(seqs(reply.value.tails.s1.events), [1, 2, 3, 4])
  assert.equal(reply.value.tails.s1.delta, undefined)
})

test('fallback: a cleared local base (no have entry) keeps the full pack for that row only', async () => {
  const bridge = makeBridge({ ids: ['s1', 's2'] })
  await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  const reply = await bridge.forwardRpc('session.tails', {
    sessions: ['s1', 's2'],
    have: { s1: have(2) }
  })
  assert.deepEqual(seqs(reply.value.tails.s1.delta), [3, 4])
  assert.equal(reply.value.tails.s2.delta, undefined)
  assert.deepEqual(seqs(reply.value.tails.s2.events), [1, 2, 3, 4])
})

test('error markers survive a have entry untouched', async () => {
  const bridge = makeBridge({ ids: ['s1'], missing: ['ghost'] })
  const reply = await bridge.forwardRpc('session.tails', {
    sessions: ['s1', 'ghost'],
    have: { s1: have(2), ghost: have(2) }
  })
  assert.deepEqual(reply.value.tails.ghost, { error: 'unknown' })
  assert.equal(reply.value.complete, false)
  assert.equal(reply.value.messages, null)
  assert.deepEqual(seqs(reply.value.tails.s1.delta), [3, 4])
})

test('thirty-session fan-out slices every row with a valid have and keeps the count', async () => {
  const ids = Array.from({ length: 30 }, (_, i) => 's' + String(i).padStart(2, '0'))
  const bridge = makeBridge({ ids })
  const full = await bridge.forwardRpc('session.tails', { sessions: ids })
  const haveMap = {}
  for (const id of ids) haveMap[id] = have(2)
  const reply = await bridge.forwardRpc('session.tails', { sessions: ids, have: haveMap })
  assert.equal(reply.value.complete, true)
  assert.equal(Object.keys(reply.value.tails).length, 30)
  for (const id of ids) assert.deepEqual(seqs(reply.value.tails[id].delta), [3, 4])
  assert.equal(reply.value.messages, full.value.messages)
})

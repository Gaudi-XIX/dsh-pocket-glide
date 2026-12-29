// DSH 0.4 removed `session/page`; page reads moved to `session/events`, whose
// answer carries `{cursor, records, hasMore}` instead of `throughSeq`.
//
// Root cause this file pins down (host 0.4.0-rc.2, 2026-12-30): every history
// and tail read answered `404 endpoint=session/page`, so the Pocket sync page's
// second row never reached a message and reported「消息没能加载出来」. What must
// stay true:
//   1. every page read goes out on `session/events` and none on `session/page`;
//   2. the 0.4 answer shape renders (records -> events, hasMore honoured);
//   3. the inclusive `cursor` is remembered as the session cursor;
//   4. full-stack over real HTTP: session.history / session.tails answer ok,
//      and the fake Harness never sees the removed route (no 404 on the wire).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LanMobileBridge } from '../lib/bridge.js'
import { startBridge, httpFetch } from './helpers.js'

const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

// The 0.4 wire record is an envelope `{type: 'event', event: {…}}`.
function eventRecord(text, seq, time = Date.now()) {
  return {
    type: 'event',
    event: {
      type: 'user/message',
      seq,
      time,
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] }, stream: 'x', header: 'h', meta: 'm' }
    }
  }
}

function makeBridge({ items = [], answer = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.noteRecordSavings = () => {}
  bridge.noteSessionFilePaths = () => {}
  bridge.noteHistoryAttempt = () => {}
  bridge.noteHistoryAnswer = () => {}
  const calls = []
  bridge._pageCalls = calls
  bridge.invokeHarness = async (endpoint, args) => {
    calls.push({ endpoint, request: args?.request })
    return answer ?? { ok: true, value: { cursor: 77, records: [eventRecord('hi', 77)], hasMore: true } }
  }
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.sessionEventCollectors = new Map()
  bridge._historyUnchangedSeq = new Map()
  return { bridge, calls }
}

test('no page read names the removed endpoint; all five ride session/events', () => {
  assert.equal(/invokeHarness\('session\/page'/.test(bridgeSource), false, 'the Host removed session/page in 0.4')
  const sites = bridgeSource.match(/invokeHarness\('session\/events'/g) ?? []
  assert.equal(sites.length, 5, 'history, tails, retry probe, bot-turn judge and the older-page fill')
})

test('the 0.4 answer shape renders and its inclusive cursor is remembered', async () => {
  // No projections.asOfSeq on the row, so the cut can only come from the answer.
  const { bridge, calls } = makeBridge({ items: [{ sessionId: 's1', updatedAt: 1 }] })
  const result = await bridge.readSessionHistory({ sessionId: 's1', maxMessages: 30 })
  assert.equal(result.ok, true)
  assert.equal(result.value.events.length, 1, 'records become the events the phone paints')
  assert.equal(result.value.hasMore, true, 'hasMore comes straight off the 0.4 page')
  assert.equal(calls[0].endpoint, 'session/events')
  assert.equal(typeof calls[0].request.throughSeq, 'undefined', 'no cursor yet, so the cut is omitted')
  assert.equal(bridge.sessionCursor('s1'), 77, 'the inclusive cursor seeds the LRU cursor')
})

test('session.tails reads the 0.4 answer shape for a cursorless row', async () => {
  const { bridge, calls } = makeBridge({ items: [{ sessionId: 'nocursor', updatedAt: 1 }] })
  const result = await bridge.forwardRpc('session.tails', { sessions: ['nocursor'] })
  assert.equal(result.ok, true)
  const entry = result.value.tails.nocursor
  assert.equal(entry.events.length, 1)
  assert.equal(entry.hasMore, true)
  assert.equal(calls[0].endpoint, 'session/events')
})

const harnessOptions = {
  respond: (pathname) => {
    if (pathname === '/api/session/list') {
      return { ok: true, value: { items: [{ sessionId: 's1', updatedAt: 1, projections: { asOfSeq: 5 } }] } }
    }
    if (pathname === '/api/session/events') {
      return { ok: true, value: { cursor: 5, records: [eventRecord('hello', 5)], hasMore: false } }
    }
    return undefined
  }
}

async function rpc(t, cookie, body) {
  return httpFetch(`${t.base}/api/rpc`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
}

test('full-stack: session.history and session.tails answer on session/events with no 404', async () => {
  const t = await startBridge({ harness: 'fake', harnessOptions })
  try {
    const cookie = await t.pairMobile()
    const history = await rpc(t, cookie, { method: 'session.history', payload: { sessionId: 's1', maxMessages: 30 } })
    assert.equal(history.status, 200)
    const historyBody = await history.json()
    assert.equal(historyBody.ok, true)
    assert.equal(historyBody.value.events.length, 1, 'the second sync row now reaches a message')
    assert.equal(historyBody.value.hasMore, false)

    const tails = await rpc(t, cookie, { method: 'session.tails', payload: { sessions: ['s1'] } })
    const tailsBody = await tails.json()
    assert.equal(tailsBody.ok, true)
    assert.equal(tailsBody.value.tails.s1.events.length, 1, 'the landing tail prefetch still lands')

    const paths = t.harness.records.calls.map((call) => call.url)
    assert.ok(paths.includes('/api/session/events'), 'the page read rides the 0.4 route')
    assert.equal(paths.includes('/api/session/page'), false, 'the removed route is never asked')
    const fourOhFours = t.logs.filter((line) => /404/.test(line.message ?? '')).map((line) => line.message)
    assert.deepEqual(fourOhFours, [], 'no 404 on the bridge log')
  } finally {
    await t.stop()
  }
})
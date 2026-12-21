// S2-1 (2026-11-15): the page-driven session/list read pays the Host at most
// once a minute. What must stay true:
//   1. two page reads inside 60 s produce only one Host call (the floor);
//   2. an explicit force read bypasses the floor without moving it (e.g. reentry / guards);
//   3. a force read does not push the next page read past its minute;
//   4. the stale-while-revalidate refresh is also behind the floor;
//   5. a catalogue-shaping write or frame invalidates the floor, so the very next
//      page read sees the new directory (create/pin/unpin via RPC, archived/pinned
//      via workspace frames; rename/delete via command.execute is covered by
//      send-invalidate-list.test.js);
//   6. workspace structure frames (order/baseline) are not session writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LanMobileBridge } from '../lib/bridge.js'

const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

function makeBridge({ calls = [], items = [{ sessionId: 'old', updatedAt: 1 }] } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.noteSavings = () => {}
  bridge._calls = calls
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'session/list') return { ok: true, value: { items: items.slice() } }
    return { ok: true, value: {} }
  }
  return bridge
}

const listCalls = (bridge) => bridge._calls.filter((e) => e === 'session/list').length
const catalogue = (items, at = Date.now()) => ({ at, result: { ok: true, value: { items } } })
// Age the promise cache past its 10 s TTL without touching the floor, so a second
// page read has to fall through to fetchSessionList where the floor lives.
const expireTtl = (bridge) => { bridge._sessionListCache.at = Date.now() - 20000 }

test('two page reads inside the minute pay the Host once', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  await bridge.cachedSessionList(false)
  assert.equal(listCalls(bridge), 1)
  assert.ok(bridge._sessionListFloorAt !== undefined, 'the first page read set the floor')
  expireTtl(bridge)
  const result = await bridge.cachedSessionList(false)
  assert.equal(listCalls(bridge), 1, 'the second read is floored — no new Host round trip')
  assert.equal(result.value.items[0].sessionId, 'old', 'it answers from the last good rows')
})

test('force bypasses the floor and does not move it', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  await bridge.cachedSessionList(false)
  const floor = bridge._sessionListFloorAt
  expireTtl(bridge)
  const result = await bridge.cachedSessionList(true)
  assert.equal(listCalls(bridge), 2, 'force really called the Host')
  assert.equal(bridge._sessionListFloorAt, floor, 'a force read must not defer the next page read')
  assert.equal(result.value.items[0].sessionId, 'old')
})

test('the stale-while-revalidate refresh is behind the floor too', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  bridge._sessionListValue = catalogue([{ sessionId: 'stand-in', updatedAt: 0 }])
  bridge._sessionListFloorAt = Date.now()
  const result = await bridge.cachedSessionList(false, { staleOk: true })
  assert.equal(result.value.items[0].sessionId, 'stand-in', 'the cold open still gets its instant stand-in')
  await bridge._sessionListCache.promise
  assert.equal(listCalls(bridge), 0, 'the background refresh was floored, not paid')
})

test('the stand-in window is 60 s, matching the floor', () => {
  const bridge = makeBridge()
  bridge._sessionListValue = catalogue([{ sessionId: 'x' }], Date.now() - 59000)
  assert.equal(bridge.sessionListStaleUsable(Date.now()), true, 'just inside the minute')
  bridge._sessionListValue = catalogue([{ sessionId: 'x' }], Date.now() - 61000)
  assert.equal(bridge.sessionListStaleUsable(Date.now()), false, 'past the minute, wait for truth')
})

test('invalidate clears the floor so the next page read re-asks the Host', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  await bridge.cachedSessionList(false)
  assert.ok(bridge._sessionListFloorAt !== undefined)
  bridge.invalidateSessionList()
  assert.equal(bridge._sessionListFloorAt, undefined, 'the floor is gone with the cache')
  expireTtlSafe(bridge)
  await bridge.cachedSessionList(false)
  assert.equal(listCalls(bridge), 2, 'the read after an invalidate is real')
})
function expireTtlSafe(bridge) {
  if (bridge._sessionListCache) expireTtl(bridge)
}

for (const [method, fields, label] of [
  ['session.create', { workspaceId: 'w1' }, 'new session'],
  ['workspace.pin', { sessionId: 's1' }, 'pin'],
  ['workspace.unpin', { sessionId: 's1' }, 'unpin']
]) {
  test(`${label} via RPC invalidates: the next page read sees the new directory`, async () => {
    const items = [{ sessionId: 'old', updatedAt: 1 }]
    const calls = []
    const bridge = makeBridge({ calls, items })
    await bridge.cachedSessionList(false)
    items.push({ sessionId: 'new', updatedAt: 2 })
    const result = await bridge.forwardRpc(method, fields)
    assert.equal(result.ok, true, `${method} was accepted`)
    const listed = await bridge.cachedSessionList(false)
    assert.ok(listed.value.items.some((i) => i.sessionId === 'new'),
      'the directory-shaping write dropped the floor, so the new row is visible')
  })
}

test('archived workspace frame invalidates the catalogue', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  bridge._sessionListFloorAt = Date.now()
  bridge._sessionListValue = catalogue([{ sessionId: 'old' }])
  bridge.consumeMuxEnvelope(JSON.stringify({
    type: 'item',
    streamId: 'mobile-workspaces',
    value: { type: 'archived', archivedSessionIds: ['old'] }
  }))
  assert.equal(bridge._sessionListFloorAt, undefined, 'an archived frame cleared the floor')
})

test('pinned workspace frame invalidates the catalogue', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  bridge._sessionListFloorAt = Date.now()
  bridge._sessionListValue = catalogue([{ sessionId: 'old' }])
  bridge.consumeMuxEnvelope(JSON.stringify({
    type: 'item',
    streamId: 'mobile-workspaces',
    value: { type: 'pinned', pinnedSessionIds: ['old'] }
  }))
  assert.equal(bridge._sessionListFloorAt, undefined, 'a pinned frame cleared the floor')
})

test('a workspace structure frame is not a session write', async () => {
  const bridge = makeBridge()
  const floor = Date.now()
  bridge._sessionListFloorAt = floor
  bridge.consumeMuxEnvelope(JSON.stringify({
    type: 'item',
    streamId: 'mobile-workspaces',
    value: { type: 'order', workspaceIds: ['w1'] }
  }))
  assert.equal(bridge._sessionListFloorAt, floor, 'order left the floor alone')
})

test('source guards: notify poll uses background TTL read, read metering intact, send branch still first', () => {
  const readCalls = bridgeSource.match(/noteSessionListRead\(/g) || []
  assert.ok(readCalls.length >= 4, 'the read-metering call sites are still present')

  const pollAt = bridgeSource.indexOf('async pollNotifyRunning(')
  assert.ok(pollAt >= 0, 'pollNotifyRunning is gone')
  const pollBody = bridgeSource.slice(pollAt, bridgeSource.indexOf('\n  }', pollAt))
  // notify 走背景 TTL 读：不再 force，改 background 模式（10 s TTL + 单飞共享，不写地板）。
  assert.doesNotMatch(pollBody, /cachedSessionList\(true\)/, 'notify poll must not force-read the catalogue')
  assert.match(pollBody, /cachedSessionList\(false,\s*\{\s*background:\s*true\s*\}\)/, 'notify poll must use background TTL read')

  const sendAt = bridgeSource.indexOf("if (method === 'session.prompt' || method === 'command.execute')")
  assert.ok(sendAt >= 0 && sendAt < bridgeSource.indexOf('const route = HARNESS_ENDPOINTS[method]', sendAt),
    'the send branch still precedes the generic fallthrough')
})

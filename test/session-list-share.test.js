// 2026-12-22-fix-pocket-session-list-refresh-load: 读法降载回归（AC1.1-AC1.5、AC2.1）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

function makeBridge({ items = [{ sessionId: 's1', updatedAt: 1 }], gate = null } = {}) {
  const calls = []
  const logs = []
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.options = { trafficLogEveryMs: 60_000 }
  bridge.log = (_level, message) => logs.push(String(message))
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.devices = new Map()
  bridge._calls = calls
  bridge.invokeHarness = async (endpoint) => {
    calls.push({ endpoint })
    if (endpoint !== 'session/list') return { ok: true, value: {} }
    if (gate) await gate
    return { ok: true, value: { items: items.map((i) => ({ ...i })) } }
  }
  return { bridge, calls, logs }
}
const listCalls = (calls) => calls.filter((c) => c.endpoint === 'session/list').length
const flush = (bridge) => {
  if (bridge._listReadBucket) { bridge.retireListBucket(bridge._listReadBucket); bridge._listReadBucket = undefined }
  bridge.flushRetiredListBuckets()
}

test('AC1.1 five concurrent force readers share one host read on a live page', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { bridge, calls, logs } = makeBridge({ gate })
  const pending = Promise.all(Array.from({ length: 5 }, () => bridge.cachedSessionList(true)))
  await new Promise((resolve) => setImmediate(resolve))
  release()
  const results = await pending
  assert.equal(listCalls(calls), 1, '5 concurrent force readers => 1 host read')
  assert.ok(results.every((result) => result.ok && result.value.items[0].sessionId === 's1'))
  flush(bridge)
  assert.equal(logs.filter((line) => /^list read .*\bhost=1\b/.test(line)).length, 1, 'the riders add no host count')
})

test('AC1.2 cache hits do not bump host count', async () => {
  const { bridge, logs } = makeBridge()
  await bridge.cachedSessionList(true)
  await Promise.all([0, 1, 2].map(() => bridge.cachedSessionList(false)))
  flush(bridge)
  const host = logs.reduce((sum, line) => {
    const hit = line.match(/^list read .*\bhost=(\d+)/)
    return sum + (hit ? Number(hit[1]) : 0)
  }, 0)
  assert.equal(host, 1, 'the three cache-hit readers add no host reads')
})

test('AC1.3 pageLive gates force: hidden page downgrades, foreground page still bypasses floor', async () => {
  const { bridge, calls } = makeBridge()
  const seed = { ok: true, value: { items: [{ sessionId: 'old' }] } }
  bridge._sessionListValue = { at: Date.now(), result: seed }
  bridge._sessionListFloorAt = Date.now()
  bridge.devices.set('d1', { lastSeenAt: Date.now() - 60_000 }) // paired, page hidden/unknown
  bridge.notePageVisibility(false)
  bridge._sessionListCache = { at: Date.now() - 20000, promise: Promise.resolve(seed) }
  await bridge.cachedSessionList(true)
  assert.equal(listCalls(calls), 0, 'a stale device downgrades force into the floored path')

  bridge.notePageVisibility(true)
  bridge._sessionListCache = { at: Date.now() - 20000, promise: Promise.resolve(seed) }
  const floor = bridge._sessionListFloorAt
  await bridge.cachedSessionList(true)
  assert.equal(listCalls(calls), 1, 'a fresh device keeps force real')
  assert.equal(bridge._sessionListFloorAt, floor, 'a force read must not move the floor')
})

test('AC1.4 the scoped read window answers the same id set with host=0', async () => {
  const { bridge, logs } = makeBridge()
  bridge._sessionListValue = { at: 1, result: { ok: true, value: { items: [{ sessionId: 'a', updatedAt: 1 }] } } }
  await bridge.cachedSessionList(false, { ids: ['a'] })
  await bridge.cachedSessionList(false, { ids: ['a'] })
  const scoped = logs.filter((line) => line.startsWith('list read ids='))
  assert.equal(scoped.length, 2)
  assert.match(scoped[0], /\bhost=1\b/)
  assert.match(scoped[1], /\bhost=0\b/)
})

test('AC1.5 a floored read registers no inflight: force still hits the host', async () => {
  const { bridge, calls } = makeBridge()
  await bridge.cachedSessionList(false)
  assert.equal(listCalls(calls), 1)
  bridge._sessionListCache.at = Date.now() - 20000
  await bridge.cachedSessionList(false)
  assert.equal(listCalls(calls), 1, 'the second page read is floored')
  assert.equal(bridge._sessionListInflight, undefined, 'a floored read registers no inflight slot')
  bridge._sessionListCache.at = Date.now() - 20000
  bridge.notePageVisibility(true) // foreground page: force may hit the host
  await bridge.cachedSessionList(true)
  assert.equal(listCalls(calls), 2, 'force after a floored read pays its own host read')
})

test('AC2.1 the notify tick calls cachedSessionList(false, { background: true })', async () => {
  const { bridge } = makeBridge()
  bridge.notifyReady = () => true
  bridge.phoneLiveAt = () => 0
  bridge.notifyJudgeStates = new Map()
  bridge.retryStorms = new Map()
  bridge.notifyFailStreak = 0
  bridge.notifyRetryAt = 0
  bridge.botNamesForSessions = async () => new Map()
  const seen = []
  bridge.cachedSessionList = async (force, options) => { seen.push([force, options]); return { ok: true, value: { items: [] } } }
  await bridge.pollNotifyRunning()
  assert.deepEqual(seen, [[false, { background: true }]])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

function makeBridge(overrides = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.iconDataUri = null
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.botQuestionSeen = new Set()
  bridge.workspaceSnapshot = { items: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items: overrides.items ?? [] } })
  bridge.sessionListPeek = async () => ({ ok: true, value: { items: overrides.items ?? [] } })
  bridge.invokeHarness = async () => ({ ok: false, error: 'not stubbed' })
  bridge.invokeBotEndpoint = overrides.invokeBotEndpoint ?? (async () => ({ ok: false, error: 'not stubbed' }))
  return bridge
}

function rows(count) {
  return Array.from({ length: count }, (_, i) => ({
    sessionId: 's' + i,
    updatedAt: Date.now() - (i + 1) * 1000,
    projections: { asOfSeq: i + 1 },
  }))
}

test('one trip shares a single host read with the requested scope', async () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.log = () => {}
  bridge.options = {}
  const calls = []
  bridge.invokeHarness = async (endpoint, args) => {
    calls.push({ endpoint, args })
    return { ok: true, value: { items: [] } }
  }
  const at = Date.now()
  const ws = { items: [{ workspaceId: 'ws-a', sessionIds: ['s1', 's2'] }] }
  const scope = bridge.bootScope([], ws, at, { runId: 'run-1', at })
  assert.deepEqual(scope.rows.map((row) => row.sessionId), ['s1', 's2'])
  assert.deepEqual(scope.request._request.sessionIds, ['s1', 's2'])
  assert.equal(scope.request._request.updatedSince, at - 86400000)
  assert.equal(scope.request._request.limit, scope.rows.length)
  const [first, second] = await Promise.all([
    bridge.cachedSessionList(false, { scope }),
    bridge.cachedSessionList(false, { scope }),
  ])
  assert.equal(calls.length, 1, 'concurrent readers of one trip pay one host read')
  assert.equal(calls[0].endpoint, 'session/list')
  assert.deepEqual(calls[0].args._request.sessionIds, ['s1', 's2'])
  assert.equal(first.src.run, 'run-1')
  assert.equal(first.src.origin, 'host')
  assert.equal(second.src.origin, 'host')
})

test('a cache-marked row never passes the boot gate', () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  const scope = bridge.bootScope([], { items: [] }, Date.now(), { runId: 'run-2' })
  const cacheRow = { sessionId: 'old', src: { run: 'run-1', origin: 'cache' } }
  const result = bridge.bootAudit(scope, { ok: true, src: { run: 'run-2', origin: 'cache' }, value: { items: [cacheRow] } })
  assert.deepEqual(result.items, [])
})

test('a first-frame row missing a needed field is reported and withheld', () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  const at = Date.now()
  const runId = 'run-need'
  const src = { run: runId, at, origin: 'host' }
  const scope = {
    runId,
    rows: [
      { sessionId: 'complete', need: ['updatedAt'] },
      { sessionId: 'incomplete', need: ['updatedAt'] },
    ],
  }
  const result = bridge.bootAudit(scope, {
    ok: true,
    src,
    value: {
      items: [
        { sessionId: 'complete', updatedAt: at, src },
        { sessionId: 'incomplete', src },
      ],
    },
  })
  assert.deepEqual(result.items.map((row) => row.sessionId), ['complete'])
  assert.deepEqual(result.missing, [{ sessionId: 'incomplete', field: 'updatedAt' }])
})

test('src, runId and pending stay in-process only', async () => {
  const bridge = makeBridge()
  bridge.workspaceSnapshot = { items: [{ workspaceId: 'ws-a', sessionIds: ['fresh', 'stale'] }] }
  bridge.cachedSessionList = async (force, options) => {
    const run = options?.scope?.runId
    const src = { run, at: Date.now(), origin: 'host' }
    return {
      ok: true,
      src,
      value: {
        items: [
          { sessionId: 'fresh', updatedAt: Date.now(), src, projections: { asOfSeq: 1 } },
          { sessionId: 'stale', updatedAt: Date.now() - 1000, src: { run: 'old-trip', at: 1, origin: 'cache' }, projections: { asOfSeq: 1 } },
        ],
      },
    }
  }
  const payload = await bridge.buildMobileBoot({ docFast: true })
  const shipped = payload.sess.items.find((row) => row.sessionId === 'fresh')
  assert.ok(shipped, 'the present row ships')
  assert.equal(shipped.src.run, payload.runId)
  assert.ok(payload.sess.pending, 'pending exists in-process')
  const wire = JSON.parse(JSON.stringify(payload))
  const wireRow = wire.sess.items.find((row) => row.sessionId === 'fresh')
  assert.equal('src' in wireRow, false, 'src never reaches the wire')
  assert.equal('runId' in wire.sess, false, 'runId never reaches the wire')
  assert.equal('pending' in wire.sess, false, 'pending never reaches the wire')
})

test('a cold open audits the first frame exactly once', async () => {
  const bridge = makeBridge({ items: rows(2) })
  const original = bridge.bootAudit
  let calls = 0
  bridge.bootAudit = function (...args) {
    calls += 1
    return original.apply(this, args)
  }
  await bridge.buildMobileBoot({ docFast: true })
  assert.equal(calls, 1, 'one audit per cold open')
})

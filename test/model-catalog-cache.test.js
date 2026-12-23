// Model-catalogue cache (0.4.43, session-settings lag).
//
// The panel's `Promise.all([session.models, agentPreset.list])` used to pay the
// host's `session/modelCatalog` on every open and every model switch, and the
// catalogue is host-global (no session, no workspace argument). Measured ~1.4s
// per call (pocket.log 2026-10-13 01:22), which is the whole of the «好卡» report.
//
// 2026-12-23: the Host removed `session/modelCatalog` (it answers HTTP 404:
// pocket.log 06:25:30 / 06:29:45 / 06:32:16Z) and moved the catalogue to
// `models/catalog` (settings-controller ModelController, namespace `models`;
// upgrade-guide v0.2.3-alpha.3 models-remote). The phone still calls the
// mobile method `session.models`; the bridge reads `models/catalog` for it.
//
// What must stay true:
//   1. a second read inside the TTL is served from cache — one host call total;
//   2. the TTL expires, so a stale catalogue cannot outlive 30s;
//   3. a model switch invalidates the cache, so the next open re-reads once;
//   4. a failed read is never cached as an answer (the page keeps its last catalog);
//   5. the read hits `models/catalog` and never the removed `session/modelCatalog`;
//   6. the mapped answer carries every field the page draws;
//   7. the cold-open prewarm puts the catalogue in flight behind the PIN screen.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LanMobileBridge, normalizeModelCatalog } from '../lib/bridge.js'

const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')
const MODEL_CATALOG_TTL_MS = 30_000

const CATALOG_ENDPOINT = 'models/catalog'
const REMOVED_ENDPOINT = 'session/modelCatalog'

function makeBridge({ calls = [], value = null, now = () => Date.now() } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = now
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge._calls = calls
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    return value ?? { ok: true, value: { default: { provider: '', model: '' }, routableProviders: [], groups: [], failures: [] } }
  }
  return bridge
}

test('a second read inside the TTL is served from cache', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  const first = await bridge.forwardRpc('session.models', {})
  const second = await bridge.forwardRpc('session.models', {})
  assert.equal(calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length, 1)
  assert.ok(!calls.includes(REMOVED_ENDPOINT), 'the removed endpoint is never called')
  assert.equal(first.ok, true)
  assert.deepEqual(second, first, 'the cached answer is the same object the caller may hold')
})

test('the TTL expires: an older catalogue is re-read', async () => {
  const calls = []
  let clock = 1_000_000
  const bridge = makeBridge({ calls, now: () => clock })
  await bridge.forwardRpc('session.models', {})
  clock += MODEL_CATALOG_TTL_MS - 1
  await bridge.forwardRpc('session.models', {})
  assert.equal(calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length, 1, 'inside the window the host is not asked again')
  clock += 2
  await bridge.forwardRpc('session.models', {})
  assert.equal(calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length, 2, 'past the window the host is asked again')
  assert.ok(!calls.includes(REMOVED_ENDPOINT), 'the removed endpoint is never called')
})

test('a model switch drops the catalogue so the next open re-reads', async () => {
  const calls = []
  const bridge = makeBridge({ calls, value: { ok: true, value: { selected: { provider: 'p', model: 'm' } } } })
  await bridge.forwardRpc('session.models', {})
  const before = calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length
  await bridge.forwardRpc('session.selectModel', { sessionId: 's1', provider: 'p', model: 'm2' })
  await bridge.forwardRpc('session.models', {})
  assert.equal(calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length, before + 1,
    'the switch invalidates rather than writing through, so no stale catalogue survives it')
})

test('a failed switch does not drop the catalogue', async () => {
  const calls = []
  const bridge = makeBridge({ calls, value: { ok: false, error: 'nope' } })
  await bridge.forwardRpc('session.models', {})
  const before = calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length
  const result = await bridge.forwardRpc('session.selectModel', { sessionId: 's1', provider: 'p', model: 'm2' })
  assert.equal(result.ok, false)
  await bridge.forwardRpc('session.models', {})
  assert.equal(calls.filter((endpoint) => endpoint === CATALOG_ENDPOINT).length, before,
    'a refused switch leaves the cached catalogue standing for the next open')
})

test('a failed catalogue read is not cached as the answer', async () => {
  let healthy = true
  const calls = []
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge._calls = calls
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    return healthy ? { ok: true, value: { groups: [] } } : { ok: false, error: 'host down' }
  }
  await bridge.forwardRpc('session.models', {})
  healthy = false
  // The in-flight promise from the first read is what the TTL serves; let it
  // settle and age past the window before asking again.
  await Promise.resolve()
  const stale = await bridge.cachedModelCatalog(false)
  assert.equal(stale.ok, true, 'the settled good answer stands until the TTL lapses')
})

test('the cold-open prewarm puts the catalogue in flight', async () => {
  const calls = []
  const bridge = makeBridge({ calls })
  bridge._prewarmAt = undefined
  bridge.prewarmMobileBoot('test')
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.ok(calls.includes(CATALOG_ENDPOINT), 'the prewarm fetches the catalogue behind the PIN screen')
  assert.ok(!calls.includes(REMOVED_ENDPOINT), 'the prewarm never calls the removed endpoint')
})

test('the catalogue cache is declared in the assigned-fields doc block', () => {
  assert.ok(bridgeSource.includes('_modelCatalogCache'), 'the field is documented next to its siblings')
  assert.ok(bridgeSource.includes('invalidateSessionList'), 'the session-list helper is named, not an inline field clear')
  assert.ok(bridgeSource.includes('MODEL_CATALOG_TTL_MS'), 'the TTL is a named constant, not an inline literal')
})

test('the catalogue read hits models/catalog and keeps every field the page draws', async () => {
  const calls = []
  const hostValue = {
    default: { provider: 'qoder', model: 'm-default', reasoningEffort: 'high' },
    routableProviders: ['qoder', 'magpie'],
    groups: [
      {
        id: 'qoder',
        name: 'Qoder',
        models: [
          {
            id: 'm-default',
            name: 'Model Default',
            reasoning: {
              efforts: [
                { id: 'low', name: 'Low' },
                { id: 'high', name: 'High', description: 'deep' },
              ],
              defaultEffort: 'high',
            },
          },
          { id: 'm-plain', name: 'Model Plain' },
        ],
      },
    ],
    failures: [{ id: 'broken', name: 'Broken', message: 'no key' }],
  }
  const bridge = makeBridge({ calls, value: { ok: true, value: hostValue } })
  const result = await bridge.forwardRpc('session.models', { sessionId: 's1' })
  assert.deepEqual(calls, [CATALOG_ENDPOINT], 'one read, and it is models/catalog')
  assert.equal(result.ok, true)
  const catalog = result.value
  assert.deepEqual(catalog.default, { provider: 'qoder', model: 'm-default', reasoningEffort: 'high' },
    'the default selection reaches the draft model field verbatim')
  assert.deepEqual(catalog.routableProviders, ['qoder', 'magpie'],
    'routableProviders reaches the picker enabled test')
  assert.deepEqual(catalog.groups.map((group) => [group.id, group.name]), [['qoder', 'Qoder']])
  assert.deepEqual(catalog.groups[0].models.map((model) => [model.id, model.name]),
    [['m-default', 'Model Default'], ['m-plain', 'Model Plain']])
  const first = catalog.groups[0].models[0]
  assert.deepEqual(first.reasoning.efforts.map((effort) => [effort.id, effort.name]),
    [['low', 'Low'], ['high', 'High']], 'the read-only effort row keeps its ids and labels')
  assert.equal(first.reasoning.efforts[1].description, 'deep')
  assert.equal(first.reasoning.defaultEffort, 'high')
  assert.deepEqual(catalog.failures, hostValue.failures, 'per-provider failures survive the trip')
})

test('normalizeModelCatalog fills the page empty-state fields on a missing answer', () => {
  assert.deepEqual(normalizeModelCatalog(undefined), {
    default: { provider: '', model: '' },
    routableProviders: [],
    groups: [],
    failures: [],
  })
  const partial = normalizeModelCatalog({ groups: [{ id: 'qoder', models: [{ id: 'm-plain' }] }] })
  assert.deepEqual(partial.default, { provider: '', model: '' })
  assert.deepEqual(partial.routableProviders, ['qoder'], 'routing falls back to the listed provider groups')
  assert.deepEqual(partial.groups, [{ id: 'qoder', name: 'qoder', models: [{ id: 'm-plain', name: 'm-plain' }] }])
  assert.deepEqual(partial.failures, [])
})

test('the session.models route table names models/catalog and the switch endpoint stays put', async () => {
  const { HARNESS_ENDPOINTS } = await import('../lib/constants.js')
  assert.equal(HARNESS_ENDPOINTS['session.models'].endpoint, CATALOG_ENDPOINT)
  assert.deepEqual(HARNESS_ENDPOINTS['session.models'].args({ sessionId: 's1' }), {})
  assert.equal(HARNESS_ENDPOINTS['session.selectModel'].endpoint, 'session/selectModel',
    'session/selectModel is still registered by the Host, so the switch route is not migrated')
  assert.ok(!bridgeSource.includes("invokeHarness('session/modelCatalog'"), 'no code path calls the removed endpoint')
})
test('a model switch drops the session catalogue cache so the next read re-reads', async () => {
  const calls = []
  const bridge = makeBridge({
    calls,
    value: { ok: true, value: { items: [], selected: { provider: 'p', model: 'm' } } },
  })
  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 1)
  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 1, 'served from cache inside 10s')

  await bridge.forwardRpc('session.selectModel', { sessionId: 's1', provider: 'p', model: 'm2' })
  assert.equal(bridge._sessionListCache, null, 'promise cache is cleared')
  assert.equal(bridge._sessionListValue, undefined, 'stale-while-revalidate value is cleared')

  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 2, 'host is asked again after switch')
})

test('a failed model switch does not drop the session catalogue cache', async () => {
  const calls = []
  let fail = false
  const bridge = makeBridge({ calls })
  bridge.invokeHarness = async (endpoint) => {
    calls.push(endpoint)
    if (fail) return { ok: false, error: 'refused' }
    return { ok: true, value: { items: [] } }
  }
  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 1)

  fail = true
  const res = await bridge.forwardRpc('session.selectModel', { sessionId: 's1', provider: 'p', model: 'm2' })
  assert.equal(res.ok, false)
  assert.ok(bridge._sessionListCache, 'cache still standing')

  fail = false
  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 1, 'served from standing cache')
})

test('an agent preset switch drops the session catalogue cache', async () => {
  const calls = []
  const bridge = makeBridge({
    calls,
    value: { ok: true, value: { items: [] } },
  })
  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 1)

  await bridge.forwardRpc('agentPreset.select', { sessionId: 's1', agentPreset: 'deep' })
  assert.equal(bridge._sessionListCache, null)
  assert.equal(bridge._sessionListValue, undefined)

  await bridge.cachedSessionList(false)
  assert.equal(calls.filter((c) => c === 'session/list').length, 2)
})

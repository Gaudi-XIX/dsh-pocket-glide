// The cold-open document and its workspace probe share one /api/bot round trip:
// startBootBotLegs starts the fresh roster first and refreshBotWorkspaceId reuses
// that flight instead of paying a second state read. Measured with the real
// bridge in one process against a stubbed host, the old shape paid two reads
// (refresh then roster) and a hanging endpoint held the document for tens of
// seconds. The document leg now starts the roster alongside session.list/settings
// and bounds it, so what this file pins is: the budget is what reaches
// invokeBotEndpoint, nothing waits past it, and the payload a healthy host
// produces is byte-identical to the awaited boot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

function makeBridge(overrides = {}) {
  const logs = []
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = logs
  bridge.log = (level, message) => logs.push(`${level}: ${message}`)
  bridge.locale = () => 'zh'
  bridge.iconDataUri = null
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.botQuestionSeen = new Set()
  bridge.workspaceSnapshot = { items: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items: overrides.items ?? [] } })
  bridge.invokeHarness = overrides.invokeHarness ?? (async () => ({ ok: false, error: 'not stubbed' }))
  bridge.invokeBotEndpoint = overrides.invokeBotEndpoint ?? (async () => ({ ok: false, error: 'not stubbed' }))
  return bridge
}

function rows(count) {
  const now = Date.now()
  return Array.from({ length: count }, (_, i) => ({
    sessionId: 's' + i,
    updatedAt: now - (i + 1) * 1000,
    projections: { asOfSeq: i + 1 },
  }))
}

test('the document leg gives both /api/bot reads the budget, and waits no longer than it', async () => {
  const budgets = []
  const bridge = makeBridge({
    items: rows(3),
    invokeBotEndpoint: async (endpoint, payload, options = {}) => {
      budgets.push(options.timeoutMs)
      // A host that never answers: invokeBotEndpoint aborts at the caller's budget and
      // reports a transport failure (the same shape the 2 s probe already gets today).
      await new Promise((resolve) => setTimeout(resolve, options.timeoutMs ?? 30_000))
      return { ok: false, error: 'Harness is not reachable.', errorCode: '__bridge/transport' }
    },
  })
  // A cold instance: the 60 s id TTL is gone, so the probe runs inline.
  bridge.botWorkspaceCache = { at: 0, id: 'ws-kept' }
  bridge.botWorkspaceHydrated = true
  const started = Date.now()
  const payload = await bridge.buildMobileBoot({ docFast: true })
  const elapsed = Date.now() - started

  assert.ok(elapsed < 2_600, `the document leg waits inside its budget, never past it, took ${elapsed} ms`)
  assert.deepEqual(budgets, [2000], 'the workspace probe shares the roster flight, so one open pays one state read')
  assert.equal(payload.team, null, 'a failed probe ships no roster view')
  assert.equal(payload.botPending, true, 'a pending read is marked pending instead of carrying an old view')
  assert.ok(payload.stageSummary.syncReady === true || payload.stageSummary.syncReady === false, 'the payload still carries its readiness bit')
})

test('a healthy host gets the same payload on the document leg as on the awaited leg', async () => {
  const answer = async () => ({ ok: true, value: { workspaceId: 'ws-1', bots: [], workspace: { id: 'ws-1', name: 'team' } } })
  const items = rows(3)
  const docPayload = await makeBridge({ items, invokeBotEndpoint: answer }).buildMobileBoot({ docFast: true })
  const awaitedPayload = await makeBridge({ items, invokeBotEndpoint: answer }).buildMobileBoot()
  assert.deepEqual(docPayload, awaitedPayload, 'the speed-up may not move one byte of the payload')
})

test('the document leg still ships every visible row', async () => {
  const answer = async () => ({ ok: true, value: { workspaceId: 'ws-1', bots: [], workspace: { id: 'ws-1', name: 'team' } } })
  const items = rows(5)
  const payload = await makeBridge({ items, invokeBotEndpoint: answer }).buildMobileBoot({ docFast: true })
  assert.equal(payload.sess?.items?.length, items.length, 'the row set is not trimmed by the new legs')
  assert.deepEqual(
    Object.keys(payload.tails).sort(),
    items.map((row) => row.sessionId).sort(),
    'every visible row is still preloaded: pins, the 24h window and one row per card are chosen by bootPreloadIds, which this change does not touch',
  )
  assert.equal(payload.botPending, payload.team === null, 'a pending snapshot carries no roster; a settled one carries this trip view')
  assert.equal(payload.stageSummary.bots, payload.team ? 0 : null, 'BOT keys follow the roster snapshot')
  assert.equal(payload.stageSummary.botSessions, payload.team ? 0 : null, 'BOT keys follow the roster snapshot')
  assert.equal(payload.stageSummary.rooms, payload.team ? 0 : null, 'BOT keys follow the roster snapshot')
  if (payload.team) assert.equal(payload.team.bots.length, 0, 'the roster view is still the one this trip read')
})
test('a slow roster still lands inside the document window, so the first frame carries the board', async () => {
  const bridge = makeBridge({
    items: rows(3),
    invokeBotEndpoint: async () => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      return { ok: true, value: { workspaceId: 'ws-1', bots: [], workspace: { id: 'ws-1', name: 'team' } } }
    },
  })
  bridge.botWorkspaceCache = { at: 0, id: null }
  bridge.botWorkspaceHydrated = true
  const started = Date.now()
  const payload = await bridge.buildMobileBoot({ docFast: true })
  const elapsed = Date.now() - started

  assert.ok(elapsed >= 500, `this case has to actually pay the slow read, took ${elapsed} ms`)
  assert.ok(payload.team, 'a roster that answers inside the window ships its view on the first frame')
  assert.equal(payload.team, bridge._botTeamValue.view, 'the shipped view is the one this trip read')
  assert.equal(payload.botPending, false, 'a settled roster is not pending')
})


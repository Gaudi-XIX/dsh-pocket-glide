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

test('probe miss never inherits an old roster view', async () => {
  const bridge = makeBridge({ invokeBotEndpoint: async () => ({ ok: false, error: 'miss' }) })
  bridge._botTeamValue = {
    at: Date.now(),
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  bridge.botWorkspaceCache = { at: 0, id: 'ws-old' }
  bridge.botWorkspaceHydrated = true
  const legs = bridge.startBootBotLegs(250)
  await legs.workspaceId
  await legs.roster
  assert.equal(bridge.botWorkspaceProbeMiss, true)
  assert.equal(legs.settled().value.view, null)
  assert.equal(legs.settled().value.workspaceId, 'ws-old')
})

test('a pending roster snapshot stays null instead of reading last trip', async () => {
  const bridge = makeBridge({ invokeBotEndpoint: async () => ({ ok: true, value: { workspaceId: 'ws-1' } }) })
  bridge._botTeamValue = {
    at: Date.now(),
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  bridge.botRoster = () => new Promise(() => {})
  const legs = bridge.startBootBotLegs(250)
  assert.deepEqual(legs.settled(), { ready: false, value: null })
  await legs.workspaceId
  assert.equal(legs.settled().ready, false)
  assert.equal(legs.settled().value, null)
})

test('a prewarmed payload is stripped before it reaches the page', async () => {
  const bridge = makeBridge()
  bridge._pairedBootFlight = Promise.resolve({
    team: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
    bots: 2,
    botSessions: 3,
    rooms: 1,
    stageSummary: { bots: 2, botSessions: 3, rooms: 1, sessions: 9 },
  })
  const payload = await bridge.takePairedBoot()
  assert.equal(payload.team, null)
  assert.equal(payload.botPending, true)
  assert.equal(payload.bots, undefined)
  assert.equal(payload.botSessions, undefined)
  assert.equal(payload.rooms, undefined)
  assert.equal(payload.stageSummary.bots, null)
  assert.equal(payload.stageSummary.botSessions, null)
  assert.equal(payload.stageSummary.rooms, null)
})

test('landingSummary reads only its team argument', () => {
  const bridge = makeBridge()
  bridge._botTeamValue = {
    at: Date.now(),
    view: { bots: [{ sessionId: 'session-internal' }], rooms: [], mainBotIds: [] },
  }
  const source = LanMobileBridge.prototype.landingSummary.toString()
  assert.ok(!source.includes('_botTeamValue'))
  const argumentTeam = { bots: [{ sessionId: 'session-argument' }], rooms: [], mainBotIds: [] }
  const withArgument = bridge.landingSummary([], { items: [] }, Date.now(), argumentTeam)
  const withoutArgument = bridge.landingSummary([], { items: [] }, Date.now(), null)
  assert.notDeepEqual(withArgument, withoutArgument)
})

test('a roster that runs out its budget never holds the cold document payload', async () => {
  const bridge = makeBridge({ invokeBotEndpoint: async () => ({ ok: true, value: { workspaceId: 'ws-1' } }) })
  bridge.botRoster = ({ budgetMs }) => new Promise((resolve) => setTimeout(() => resolve({ view: null }), budgetMs))
  const started = Date.now()
  const payload = await bridge.buildMobileBoot({ docFast: true })
  const waited = Date.now() - started
  assert.ok(waited >= 1_900 && waited < 2_600, 'the document leg waits the roster, but only inside its own budget')
  assert.equal(payload.team, null)
  assert.equal(payload.botPending, true)
  assert.equal(payload.stageSummary.bots, null)
  assert.equal(payload.stageSummary.botSessions, null)
  assert.equal(payload.stageSummary.rooms, null)
})

test('one cold open shares a single /api/bot read across document and fast faces', async () => {
  const calls = []
  const bridge = makeBridge({
    items: rows(3),
    invokeBotEndpoint: async (endpoint, payload, options = {}) => {
      calls.push(options.timeoutMs)
      await new Promise((resolve) => setTimeout(resolve, options.timeoutMs ?? 2_000))
      return { ok: false, error: 'miss', errorCode: '__bridge/transport' }
    },
  })
  bridge.botWorkspaceCache = { at: 0, id: 'ws-old' }
  bridge.botWorkspaceHydrated = true
  const started = Date.now()
  const doc = await bridge.buildMobileBoot({ docFast: true })
  const fast = await bridge.buildMobileBoot({ docFast: true, tails: 'cache', reuseBotFlight: true })
  assert.equal(calls.length, 1, 'the workspace probe and the roster share one state read')
  assert.deepEqual(calls, [2_000], 'the shared read keeps the roster budget')
  assert.equal(doc.team, null)
  assert.equal(doc.botPending, true)
  assert.equal(fast.team, null)
  assert.equal(fast.botPending, false, 'the fast face is the last word: no team means no BOT area, not a pending one')
  assert.ok(Date.now() - started < 3_000, 'the fast face stops at its own 2 s bound')
})

test('a handoff fast face starts exactly one fresh 2 s roster read', async () => {
  const rosters = []
  const calls = []
  const bridge = makeBridge()
  const original = bridge.botRoster.bind(bridge)
  bridge.botRoster = (options) => {
    rosters.push(options)
    return original(options)
  }
  bridge.invokeBotEndpoint = async (endpoint, payload, options = {}) => {
    calls.push(options.timeoutMs)
    return { ok: true, value: { workspaceId: 'ws-new', bots: [], workspace: { id: 'ws-new', name: 'team' } } }
  }
  const payload = await bridge.buildMobileBoot({ docFast: true, tails: 'cache', reuseBotFlight: true })
  assert.equal(rosters.length, 1)
  assert.equal(rosters[0].fresh, true)
  assert.equal(rosters[0].budgetMs, 2_000)
  assert.deepEqual(calls, [2_000])
  assert.equal(payload.botPending, false)
  assert.ok(payload.team)
  assert.equal(payload.team.bots.length, 0)
})

test('a probe miss on the document ships no team and no BOT numbers', async () => {
  const bridge = makeBridge({ invokeBotEndpoint: async () => ({ ok: false, error: 'miss' }) })
  bridge._botTeamValue = {
    at: Date.now(),
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  bridge.botWorkspaceCache = { at: 0, id: 'ws-old' }
  bridge.botWorkspaceHydrated = true
  const payload = await bridge.buildMobileBoot({ docFast: true })
  assert.equal(bridge.botWorkspaceProbeMiss, true)
  assert.equal(payload.team, null)
  assert.equal(payload.stageSummary.bots, null)
  assert.equal(payload.stageSummary.botSessions, null)
  assert.equal(payload.stageSummary.rooms, null)
})

test('a settled snapshot carries this trip roster, never the inherited view', async () => {
  const bridge = makeBridge({
    invokeBotEndpoint: async () => ({
      ok: true,
      value: { workspaceId: 'ws-new', bots: [{ sessionId: 'session-new', name: '新 bot' }], rooms: [] },
    }),
  })
  bridge._botTeamValue = {
    at: Date.now(),
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  const legs = bridge.startBootBotLegs(250)
  const value = await legs.roster
  assert.equal(value.view.bots[0].sessionId, 'session-new')
  assert.notEqual(value.view.bots[0].sessionId, 'session-old')
  assert.equal(legs.settled().ready, true)
})

test('a plain face probe miss ships no team and no BOT numbers', async () => {
  const bridge = makeBridge({ invokeBotEndpoint: async () => ({ ok: false, error: 'miss' }) })
  bridge._botTeamValue = {
    at: Date.now() - 1000,
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  const payload = await bridge.buildMobileBoot({ waitMs: 0 })
  assert.equal(payload.team, null, 'plain face must not carry the previous trip view')
  assert.equal(payload.botPending, true, 'plain face must not carry the previous trip view')
  assert.equal(payload.stageSummary.bots, null, 'plain face must not carry the previous trip view')
  assert.equal(payload.stageSummary.botSessions, null, 'plain face must not carry the previous trip view')
  assert.equal(payload.stageSummary.rooms, null, 'plain face must not carry the previous trip view')
})

test('a plain face boot spends one state read and ships this trip roster', async () => {
  const calls = []
  const bridge = makeBridge({
    invokeBotEndpoint: async (endpoint) => {
      calls.push(endpoint)
      return { ok: true, value: { workspaceId: 'ws-old', bots: [{ sessionId: 'session-new', name: '新 bot' }], rooms: [] } }
    },
  })
  bridge._botTeamValue = {
    at: Date.now() - 1000,
    view: { bots: [{ sessionId: 'session-old' }], rooms: [], mainBotIds: [] },
  }
  bridge.botWorkspaceCache = { at: Date.now() - 10 * 60 * 1000, id: 'ws-old' }
  bridge.botWorkspaceHydrated = true
  const payload = await bridge.buildMobileBoot({ waitMs: 0 })
  assert.equal(calls.filter((endpoint) => endpoint === 'state').length, 1, 'one boot pays one state read')
  assert.ok(payload.team, 'plain face must ship this trip roster')
  assert.equal(payload.team.bots[0].sessionId, 'session-new', 'plain face must not carry the previous trip view')
})

test('the first frame only ships rows read on this trip', async () => {
  const bridge = makeBridge()
  bridge.sessionListPeek = () => ({ ok: true, value: { items: [] } })
  bridge.workspaceSnapshot = { items: [{ workspaceId: 'ws-a', sessionIds: ['fresh', 'stale'] }] }
  bridge.cachedSessionList = async (force, options) => {
    const run = options?.scope?.runId
    const src = { run, at: Date.now(), origin: 'host' }
    return {
      ok: true,
      src,
      value: {
        items: [
          { sessionId: 'fresh', updatedAt: Date.now(), src },
          { sessionId: 'stale', updatedAt: Date.now() - 2000, src: { run: 'old-trip', at: 1, origin: 'cache' } },
          { sessionId: 'intruder', updatedAt: Date.now(), src },
        ],
      },
    }
  }
  const payload = await bridge.buildMobileBoot({ docFast: true })
  assert.equal(payload.sess.runId, payload.runId, 'the row gate and the payload carry one run id')
  assert.deepEqual(payload.sess.items.map((row) => row.sessionId), ['fresh'], 'only the scoped row survives')
  assert.ok(payload.sess.items.every((row) => row.src.run === payload.runId && row.src.origin === 'host'))
  assert.ok(payload.sess.pending?.missing.some((item) => item.sessionId === 'stale'), 'the missing row goes to pending')
})


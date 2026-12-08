// Change 2026-11-20-fix-pocket-bot-question-home-row: Bot questions must light
// up the landing row exactly like Host questions do. The `awaitingQuestion`
// flag used to come from `pendingQuestions` alone (Host `user-questions/request`);
// Bot questions live in `_botTeamValue.view.questions.items` and never entered
// it, so a session waiting on a Bot question showed no wsQuestion flag on the
// home row. One source of truth now: `awaitingSessionIds()`, read AFTER
// `refreshBotWorkspaceId()` (the success branch writes the roster on cold boot)
// and passed into `paintRows` so Bot-card stub rows carry the flag too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { LanMobileBridge } from '../lib/bridge.js'

const BOOT_SOURCE = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

function makeBridge({ items, workspaceItems, pending = [], team = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map(pending)
  bridge.noteSavings = () => {}
  bridge.workspaceSnapshot = { items: workspaceItems ?? [], pinnedSessionIds: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.mobileAssetBodies = () => ({ urls: {} })
  bridge.refreshBotWorkspaceId = async () => null
  bridge.botNamesForSessions = async () => ({})
  bridge._botTeamValue = team
  return bridge
}

const WORKSPACE_ITEMS = [
  { workspaceId: 'w1', title: 'one', path: 'F:\\one', sessionIds: ['w1a', 'bot-sess-1'] },
]

function rowOf(bridge, sessionId) {
  return bridge.sess?.items?.find((item) => item.sessionId === sessionId)
}

test('buildMobileBoot stamps a Bot-question row awaiting', async () => {
  const now = Date.now()
  const bridge = makeBridge({
    items: [{ sessionId: 'bot-sess-1', updatedAt: now - 1000, blank: false }],
    workspaceItems: WORKSPACE_ITEMS,
    team: {
      at: Date.now(),
      view: { questions: { items: [{ botId: 'bot-a', sessionId: 'bot-sess-1', questionId: 'q1' }] } },
    },
  })
  const boot = await bridge.buildMobileBoot()
  const row = rowOf(bridge, 'bot-sess-1') ?? boot?.sess?.items?.[0]
  assert.equal(row?.awaitingQuestion, true)
})

test('buildMobileBoot still stamps a Host-question row (no regression)', async () => {
  const now = Date.now()
  const bridge = makeBridge({
    items: [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    workspaceItems: WORKSPACE_ITEMS,
    pending: [['evt-1', { rpcId: 'r1', sessionId: 'w1a', questions: [{}] }]],
  })
  const boot = await bridge.buildMobileBoot()
  const stamped = boot?.sess?.items?.find((item) => item.sessionId === 'w1a')
  assert.equal(stamped?.awaitingQuestion, true)
})

test('session.list stamps Bot-question rows and never mutates the cached original', async () => {
  const now = Date.now()
  const cachedOriginal = {
    ok: true,
    value: { items: [{ sessionId: 'bot-sess-1', updatedAt: now - 1000, blank: false }] },
  }
  const bridge = makeBridge({
    workspaceItems: WORKSPACE_ITEMS,
    team: {
      at: Date.now(),
      view: { questions: { items: [{ botId: 'bot-a', sessionId: 'bot-sess-1', questionId: 'q1' }] } },
    },
  })
  bridge.cachedSessionList = async () => cachedOriginal
  const result = await bridge.forwardRpc('session.list', {})
  assert.equal(result.ok, true)
  const stamped = result.value.items.find((item) => item.sessionId === 'bot-sess-1')
  assert.equal(stamped?.awaitingQuestion, true)
  // The 10s-TTL cache original must stay clean — other readers share it.
  assert.equal(cachedOriginal.value.items[0].awaitingQuestion, undefined)
})

test('landingSummary gives Bot-card stub rows the awaiting flag', async () => {
  const now = Date.now()
  const bridge = makeBridge({
    items: [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    workspaceItems: WORKSPACE_ITEMS,
    team: {
      at: Date.now(),
      // bot card claims 'bot-stub-1', which has no row ⇒ paintRows synthesizes
      // a stub for it; the question rides the same view.
      view: {
        bots: [{ id: 'bot-a', name: '阿甲', sessionId: 'bot-stub-1' }],
        questions: { items: [{ botId: 'bot-a', sessionId: 'bot-stub-1', questionId: 'q9' }] },
      },
    },
  })
  const landing = bridge.landingSummary(
    [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    bridge.workspaceSnapshot,
    now,
    bridge._botTeamValue?.view ?? null
  )
  const stub = landing.rows.find((item) => item.sessionId === 'bot-stub-1')
  assert.ok(stub, 'the stub row ships')
  assert.equal(stub.awaitingQuestion, true)
})

test('no questions anywhere ⇒ every row awaits false (not undefined)', async () => {
  const now = Date.now()
  const bridge = makeBridge({
    items: [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    workspaceItems: WORKSPACE_ITEMS,
  })
  const boot = await bridge.buildMobileBoot()
  const rows = boot?.sess?.items ?? []
  assert.ok(rows.length > 0)
  for (const item of rows) assert.equal(item.awaitingQuestion, false)
})

test('paintRows without the 5th argument keeps the baseline stub (false)', async () => {
  const now = Date.now()
  const bridge = makeBridge({
    items: [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    workspaceItems: WORKSPACE_ITEMS,
    team: {
      at: Date.now(),
      // A Bot card WITHOUT a question in the view: the awaiting set is empty,
      // so the stub row must read false through the same `has(id)` branch the
      // omitted-argument fallback (`awaiting instanceof Set ? … : false`)
      // guards. Production always passes the set; the fallback is dead code
      // kept for the baseline, asserted at source level below.
      view: { bots: [{ id: 'bot-a', name: '阿甲', sessionId: 'bot-stub-1' }], questions: { items: [] } },
    },
  })
  const landing = bridge.landingSummary(
    [{ sessionId: 'w1a', updatedAt: now - 1000, blank: false }],
    bridge.workspaceSnapshot,
    now,
    bridge._botTeamValue?.view ?? null
  )
  const stub = landing.rows.find((item) => item.sessionId === 'bot-stub-1')
  assert.equal(stub?.awaitingQuestion, false)
  // Source-level: the 5th parameter is optional and defaults the flag to false.
  assert.match(
    BOOT_SOURCE,
    /awaitingQuestion: awaiting instanceof Set \? awaiting\.has\(id\) : false/,
    'the stub synthesis must default awaitingQuestion to false when no set is passed'
  )
})

// One 口径 for pinned sessions (2026-12-08 真机四步): the pin route a reader
// takes must not change with the way the page arrived.
//
// The defect this file pins was measured on a phone: pin a BOT session on the
// landing -> leave and re-enter -> the pin is gone and the order is back; pin a
// second BOT -> the first one reappears (two pins); re-enter -> both gone. Two
// writers owned one variable: `applyBootData` (lib/pages.js:2693) applied the
// boot set, which the bridge had stripped of every id inside the hidden Bot
// workspace, while the pin reply (`togglePin`, lib/pages.js:3137) applied the
// Host's FULL set. Both .slice() the answer and overwrite, so the page alternated
// between two sets. Storage and the sole write point are untouched: the exits now
// share one rule (`visiblePinnedIdsOf` in lib/bridge.js) — a pin leaves the set
// only when it names the hidden workspace AND no painted row carries it.
//
// What this file measures is the three exits themselves, not a re-implementation:
// the cold-open document (`buildMobileBoot`), the `workspace.list` answer and
// the pin/unpin reply (`forwardRpc`) — the exact values the page writes into
// `pinnedSessionIds`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

const BOT_WS = 'ws-bot'
const MAIN_BOT_SESSION = 'session-main-bot'
const OTHER_BOT_SESSION = 'session-other-bot'
// A session the hidden workspace owns but no row paints: the Host lists it in
// the workspace item, the roster never hands it back, so the page has no card and
// no row for it.
const PAINLESS_HIDDEN_SESSION = 'session-hidden-part'

const row = (sessionId, updatedAt) => ({ sessionId, updatedAt, blank: false })

function rosterView({ bots = null } = {}) {
  return {
    workspaceId: BOT_WS,
    bots: bots ?? [{ id: 'main', name: 'Main', role: 'main', sessionId: MAIN_BOT_SESSION }],
    rooms: [{ id: 'room-1', name: 'Room' }],
    mainBotIds: ['main'],
    workspace: { id: BOT_WS, name: 'DS Bot' },
  }
}

function makeBridge({ pinnedSessionIds = [], roster = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  const now = Date.now()
  const items = [row('session-plain', now - 1000), row('session-plain-2', now - 2000)]
  bridge.log = () => {}
  bridge.logs = []
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.botQuestionSeen = new Set()
  bridge.noteSavings = () => {}
  bridge.workspaceSnapshot = {
    items: [
      { workspaceId: 'w1', title: 'DSH', path: 'F:/x', sessionIds: ['session-plain', 'session-plain-2'] },
      { workspaceId: BOT_WS, title: 'DS Bot', path: 'F:/y', sessionIds: [MAIN_BOT_SESSION, OTHER_BOT_SESSION, PAINLESS_HIDDEN_SESSION] },
    ],
    pinnedSessionIds,
  }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.sessionListPeek = async () => ({ ok: true, value: { items } })
  bridge.mobileAssetBodies = () => ({ urls: {} })
  bridge.botRoster = async () => ({ view: roster ?? rosterView(), workspaceId: BOT_WS, answer: { ok: true } })
  bridge.refreshBotWorkspaceId = async () => BOT_WS
  bridge.botWorkspaceCache = { at: 0, id: BOT_WS }
  bridge.botWorkspaceHydrated = true
  bridge.invokeBotEndpoint = async () => ({ ok: true, value: roster ?? rosterView() })
  bridge.invokeHarness = async () => ({ ok: false, error: 'not stubbed' })
  return bridge
}

const sorted = (ids) => [...ids].sort()

test('① re-entering keeps the BOT pin, and the cold document is the set the page paints', async () => {
  const bridge = makeBridge({ pinnedSessionIds: [MAIN_BOT_SESSION, PAINLESS_HIDDEN_SESSION] })
  const first = await bridge.buildMobileBoot()
  const second = await bridge.buildMobileBoot()

  for (const [name, boot] of [['first open', first], ['re-entry', second]]) {
    assert.deepEqual(
      boot.ws.pinnedSessionIds,
      [MAIN_BOT_SESSION],
      `${name}: the BOT's own session stays pinned — the old boot exit stripped it because the id sits in the hidden workspace — and the unpainted one is gone`,
    )
    assert.ok(
      boot.sess.items.some((item) => item.sessionId === MAIN_BOT_SESSION),
      `${name}: the pin rides on a row the document itself paints, so the landing can rank it first inside the BOT card`,
    )
  }
})

test('② the pin reply never hands back a pin the exit stripped', async () => {
  const bridge = makeBridge({ pinnedSessionIds: [MAIN_BOT_SESSION, PAINLESS_HIDDEN_SESSION] })
  await bridge.buildMobileBoot()
  // The Host answers with its stored set, untouched: that is the contract for the
  // storage (this change never narrows it) and the reason the reply has to pass
  // through the same rule as the boot exit.
  bridge.invokeHarness = async () => ({
    ok: true,
    value: { pinnedSessionIds: [MAIN_BOT_SESSION, PAINLESS_HIDDEN_SESSION] },
  })
  const reply = await bridge.forwardRpc('workspace.pin', { sessionId: MAIN_BOT_SESSION })

  assert.deepEqual(
    reply.value.pinnedSessionIds,
    [MAIN_BOT_SESSION],
    'the reply is the second writer of the page variable (lib/pages.js:3137 overwrites whole): it may not revive the id the boot exit dropped',
  )
})

test('③ a pin to a hidden session no row paints is not leaked by any exit (both directions guard the rule)', async () => {
  const bridge = makeBridge({ pinnedSessionIds: [MAIN_BOT_SESSION, PAINLESS_HIDDEN_SESSION] })
  const boot = await bridge.buildMobileBoot()
  const listed = await bridge.forwardRpc('workspace.list', {})
  bridge.invokeHarness = async () => ({
    ok: true,
    value: { pinnedSessionIds: [MAIN_BOT_SESSION, PAINLESS_HIDDEN_SESSION] },
  })
  const reply = await bridge.forwardRpc('workspace.unpin', { sessionId: MAIN_BOT_SESSION })

  // Under-filtering (the defect that would come back if the hidden filter were
  // dropped wholesale) turns this red...
  for (const [name, ids] of [
    ['boot', boot.ws.pinnedSessionIds],
    ['workspace.list', listed.value.pinnedSessionIds],
    ['pin/unpin reply', reply.value.pinnedSessionIds],
  ]) {
    assert.equal(
      ids.includes(PAINLESS_HIDDEN_SESSION),
      false,
      `${name} must not name a session the hidden workspace owns with no painted row`,
    )
  }
  // ...and over-filtering (the 2026-12-08 defect: dropping every hidden-workspace
  // id, painted or not) turns this red. Two directions, one rule.
  assert.equal(boot.ws.pinnedSessionIds.includes(MAIN_BOT_SESSION), true, 'a painted BOT row keeps its pin')
  assert.equal(listed.value.pinnedSessionIds.includes(MAIN_BOT_SESSION), true, 'workspace.list hands over the same set')
  assert.equal(reply.value.pinnedSessionIds.includes(MAIN_BOT_SESSION), true, 'the reply hands over the same set')
})

test('④ an ordinary workspace pin, unpin and re-entry are unchanged', async () => {
  const bridge = makeBridge({ pinnedSessionIds: ['session-plain'] })
  const pinned = await bridge.buildMobileBoot()
  assert.deepEqual(pinned.ws.pinnedSessionIds, ['session-plain'], 'no hidden workspace is involved, so the pin rides untouched')

  bridge.invokeHarness = async () => ({ ok: true, value: { pinnedSessionIds: ['session-plain'] } })
  const unpinned = await bridge.forwardRpc('workspace.unpin', { sessionId: 'session-plain' })
  assert.deepEqual(unpinned.value.pinnedSessionIds, ['session-plain'], 'the reply is the Host set (still the full set here), unfiltered')

  bridge.workspaceSnapshot.pinnedSessionIds = []
  bridge.invokeHarness = async () => ({ ok: true, value: { pinnedSessionIds: [] } })
  const reentered = await bridge.buildMobileBoot()
  assert.deepEqual(reentered.ws.pinnedSessionIds, [], 'an unpinned ordinary session stays unpinned across a re-entry')
})

test('⑤ pin -> re-entry -> pin does not make the set jump between two answers', async () => {
  const roster = rosterView({
    bots: [
      { id: 'main', name: 'Main', role: 'main', sessionId: MAIN_BOT_SESSION },
      { id: 'other', name: 'Other', role: 'member', sessionId: OTHER_BOT_SESSION },
    ],
  })
  const bridge = makeBridge({ pinnedSessionIds: [MAIN_BOT_SESSION], roster })
  const answers = []
  answers.push((await bridge.buildMobileBoot()).ws.pinnedSessionIds)

  // The Host stores the full set on every write; the snapshot it folds into is
  // what the next document reads.
  const fullSet = [MAIN_BOT_SESSION, OTHER_BOT_SESSION]
  bridge.workspaceSnapshot.pinnedSessionIds = fullSet
  bridge.invokeHarness = async () => ({ ok: true, value: { pinnedSessionIds: fullSet } })
  answers.push((await bridge.forwardRpc('workspace.pin', { sessionId: OTHER_BOT_SESSION })).value.pinnedSessionIds)

  const reentered = await bridge.buildMobileBoot()
  answers.push(reentered.ws.pinnedSessionIds)

  bridge.invokeHarness = async () => ({ ok: true, value: { pinnedSessionIds: fullSet } })
  answers.push((await bridge.forwardRpc('workspace.pin', { sessionId: OTHER_BOT_SESSION })).value.pinnedSessionIds)

  assert.deepEqual(sorted(answers[0]), [MAIN_BOT_SESSION], 'the first open paints the one pin that exists')
  for (const [index, ids] of answers.slice(1).entries()) {
    assert.deepEqual(sorted(ids), [MAIN_BOT_SESSION, OTHER_BOT_SESSION], `answer ${index + 1} carries both pins: no exit may fall behind the others`)
  }
})

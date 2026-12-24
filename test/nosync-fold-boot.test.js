// Pocket「不同步」工作区默认折叠：桥侧首屏契约。
//
// 判据（ui-nosync-default-folded-20261224.md）：
//   工作区级 noSyncWsIds 只随首屏数据下发；内嵌首屏与 /api/boot 两条路径都带；
//   空工作区没有会话行也必须带它的 id；hidden 优先排除；旧会话级 noSyncIds
//   的「为空时不发」保持原样；不新增请求、不改保存接口。
import test from 'node:test'
import assert from 'node:assert/strict'
import { startBridge, httpFetch } from './helpers.js'
import { UNGROUPED_PREF_ID } from '../lib/settings-store.js'

function prefStore(prefs) {
  return {
    load: () => ({ notify: { channel: 'off', key: '', enabled: false }, workspacePrefs: prefs }),
    save: () => true,
  }
}

async function startNoSyncBridge(prefs, { rows, items }) {
  const now = Date.now()
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => pathname === '/api/session/list'
        ? { ok: true, value: { items: rows.map((row) => ({ updatedAt: now - 1000, ...row })) } }
        : undefined,
      botRespond: (endpoint) => endpoint === 'state'
        ? { ok: true, value: { workspaceId: null, mainBotIds: [], bots: [], rooms: [] } }
        : undefined,
    },
    bridgeOptions: {
      settingsStore: prefStore(prefs),
      workspaceStorePath: 'X:/pocket-no-workspace-store.json',
    },
  })
  t.bridge.workspaceSnapshot = { items, pinnedSessionIds: [] }
  const cookie = await t.pairMobile('PocketNoSync/1.0')
  const faces = async () => {
    // '/' first: once /api/boot files the handoff note, the next document is thin.
    // The document can briefly be a thin `syncing` shell while the pairing
    // prewarm lands; retry like the existing boot-handoff tests do.
    let embedded = null
    for (let i = 0; i < 5 && embedded === null; i += 1) {
      const docRes = await httpFetch(t.base + '/', { headers: { cookie } })
      assert.equal(docRes.status, 200)
      const match = (await docRes.text()).match(/window\.__POCKET_BOOT__=([\s\S]*?)<\/script>/)
      if (match) embedded = JSON.parse(match[1])
      else await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(embedded, 'the document must embed the boot payload')
    let api = null
    for (let i = 0; i < 5 && api === null; i += 1) {
      const apiRes = await httpFetch(t.base + '/api/boot', { headers: { cookie } })
      if (apiRes.status === 200) api = await apiRes.json()
      else await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(api, 'GET /api/boot must answer 200 with a boot payload')
    return { embedded, api }
  }
  return { t, cookie, faces }
}

const ITEMS = [
  { workspaceId: 'w1', title: 'W1', path: 'F:/w1', sessionIds: ['s1'] },
  { workspaceId: 'w2', title: 'W2', path: 'F:/w2', sessionIds: ['s2'] },
  { workspaceId: 'w3', title: 'W3', path: 'F:/w3', sessionIds: ['s3'] },
  { workspaceId: 'wEmpty', title: 'Empty', path: 'F:/empty', sessionIds: [] },
]
const ROWS = [
  { sessionId: 's1' },
  { sessionId: 's2' },
  { sessionId: 's3' },
]

test('noSyncWsIds rides both boot faces, keeps empty workspaces, excludes hidden ones', async () => {
  // Saved prefs: hidden is unioned into noSync by the settings store, so w3 is in both lists.
  const prefs = { hidden: ['w3'], noSync: ['w1', 'wEmpty', 'w3'] }
  const { t, faces } = await startNoSyncBridge(prefs, { rows: ROWS, items: ITEMS })
  try {
    const { embedded, api } = await faces()
    for (const [name, boot] of [['embedded', embedded], ['/api/boot', api]]) {
      assert.ok(Array.isArray(boot.noSyncWsIds), `${name}: noSyncWsIds must be an array`)
      assert.deepEqual([...boot.noSyncWsIds].sort(), ['w1', 'wEmpty'],
        `${name}: workspace-level no-sync ids include the empty workspace, exclude synced and hidden ones`)
      assert.equal(boot.noSyncWsIds.includes(UNGROUPED_PREF_ID), false, `${name}: ungrouped sentinel is not a workspace id`)
      const ids = boot.ws.items.map((item) => String(item.workspaceId ?? ''))
      assert.ok(ids.includes('w1'), `${name}: W1 card stays visible`)
      assert.ok(ids.includes('w2'), `${name}: W2 card stays visible`)
      assert.ok(ids.includes('wEmpty'), `${name}: empty workspace card is present without rows`)
      assert.equal(ids.includes('w3'), false, `${name}: hidden workspace gets no card`)
      // Existing session-level field is still driven by rows and still carries W1's member.
      assert.ok(Array.isArray(boot.noSyncIds) && boot.noSyncIds.includes('s1'), `${name}: old noSyncIds still freezes W1 rows`)
      assert.equal(boot.noSyncIds.includes('s2'), false, `${name}: synced W2 rows are not frozen`)
    }
  } finally {
    await t.stop()
  }
})

test('empty policy sends noSyncWsIds: [] on both faces and still omits the old empty noSyncIds', async () => {
  const prefs = { hidden: [], noSync: [] }
  const { t, faces } = await startNoSyncBridge(prefs, { rows: ROWS.slice(0, 2), items: ITEMS.slice(0, 2) })
  try {
    const { embedded, api } = await faces()
    for (const [name, boot] of [['embedded', embedded], ['/api/boot', api]]) {
      assert.deepEqual(boot.noSyncWsIds, [], `${name}: explicit empty workspace list`)
      assert.equal(Object.prototype.hasOwnProperty.call(boot, 'noSyncIds'), false,
        `${name}: old session-level field keeps its omit-when-empty shape`)
    }
  } finally {
    await t.stop()
  }
})

test('ungrouped-only no-sync policy does not turn into a workspace-level fold', async () => {
  const prefs = { hidden: [], noSync: [UNGROUPED_PREF_ID] }
  const rows = [...ROWS.slice(0, 2), { sessionId: 'orphan' }]
  const { t, faces } = await startNoSyncBridge(prefs, { rows, items: ITEMS.slice(0, 2) })
  try {
    const { embedded, api } = await faces()
    for (const [name, boot] of [['embedded', embedded], ['/api/boot', api]]) {
      assert.deepEqual(boot.noSyncWsIds, [], `${name}: ungrouped sentinel is not a workspace`)
      assert.ok(Array.isArray(boot.noSyncIds) && boot.noSyncIds.includes('orphan'),
        `${name}: ungrouped no-sync still drives the existing session-level freeze`)
    }
  } finally {
    await t.stop()
  }
})

test('saving noSync off and on takes effect on the next boot payload', async () => {
  const prefs = { hidden: [], noSync: ['w1'] }
  const { t, cookie } = await startNoSyncBridge(prefs, { rows: ROWS.slice(0, 2), items: ITEMS.slice(0, 2) })
  try {
    const bootOnce = async () => {
      // waitMs: 0 never waits for a cold list read; retry until the read lands.
      for (let i = 0; i < 40; i += 1) {
        const res = await httpFetch(t.base + '/api/boot', { headers: { cookie } })
        if (res.status === 200) return res.json()
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.fail('/api/boot never answered 200')
    }
    let boot = await bootOnce()
    assert.deepEqual(boot.noSyncWsIds, ['w1'])
    prefs.noSync = []
    boot = await bootOnce()
    assert.deepEqual(boot.noSyncWsIds, [], 'unchecked: next boot no longer folds W1')
    prefs.noSync = ['w1']
    boot = await bootOnce()
    assert.deepEqual(boot.noSyncWsIds, ['w1'], 'rechecked: next boot folds W1 again')
  } finally {
    await t.stop()
  }
})

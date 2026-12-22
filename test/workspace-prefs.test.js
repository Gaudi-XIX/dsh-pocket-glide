// 工作区「不显示 / 不同步」选项（pocket-display-sync-options）。
//
// 语义（用户原话）：
//   不显示 = 完全看不到（该工作区的会话卡不出现）→ 画面/预载/推送都不带它。
//   不同步 = 卡片照常显示，但不预载消息、不推送、主页不自动同步它的对话状态。
//   两项都不推送消息，可独立勾选；「未分组」也作为一项，与工作区一样可多选。
//
// 面：settings-store 落盘回读（含 sanitize 与字段级 merge）、workspacePrefSets 纯函数
// 解析（两端共用一份实现）、bootPreloadIds 排除、notify 门不推送。不触网、不碰真机数据根。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createSettingsStore,
  defaultSettingsDocument,
  settingsStorePath,
  UNGROUPED_PREF_ID
} from '../lib/settings-store.js'
import { workspacePrefSets } from '../lib/bridge.js'
import { bootPreloadIds } from '../lib/pages.js'
import { startBridge, httpFetch } from './helpers.js'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pocket-glide-wsprefs-'))
}

// A workspace snapshot: w1 claims s1/s2, w2 claims s3; s9 is unclaimed (未分组).
function snapshot() {
  return {
    items: [
      { workspaceId: 'w1', title: '工作区一', sessionIds: ['s1', 's2'] },
      { workspaceId: 'w2', title: '工作区二', sessionIds: ['s3'] }
    ],
    pinnedSessionIds: []
  }
}
function rows() {
  return [
    { sessionId: 's1', workspaceId: 'w1', updatedAt: 1 },
    { sessionId: 's2', workspaceId: 'w1', updatedAt: 2 },
    { sessionId: 's3', workspaceId: 'w2', updatedAt: 3 },
    { sessionId: 's9', updatedAt: 4 }
  ]
}

// ---------------------------------------------------------------------------
// 落盘回读（完成标准 ①）
// ---------------------------------------------------------------------------

test('settings store: workspacePrefs defaults to two empty lists', () => {
  assert.deepEqual(defaultSettingsDocument().workspacePrefs, { hidden: [], noSync: [] })
})

test('settings store: workspacePrefs save → load round-trips and clears independently', () => {
  const dir = tempDir()
  try {
    const store = createSettingsStore(dir)
    assert.equal(store.save({ workspacePrefs: { hidden: ['w1', UNGROUPED_PREF_ID], noSync: ['w2'] } }), true)
    const doc = store.load()
    assert.deepEqual(doc.workspacePrefs.hidden, ['w1', UNGROUPED_PREF_ID], 'hidden list persists verbatim')
    assert.deepEqual(doc.workspacePrefs.noSync, ['w2'], 'noSync list persists verbatim')
    // Field-level merge: naming only `noSync` keeps the stored `hidden`.
    assert.equal(store.save({ workspacePrefs: { noSync: ['w1'] } }), true)
    assert.deepEqual(store.load().workspacePrefs.hidden, ['w1', UNGROUPED_PREF_ID], 'hidden survives a noSync-only patch')
    assert.deepEqual(store.load().workspacePrefs.noSync, ['w1'], 'noSync is replaced whole when named')
    // An empty list clears that arm; the other arm stays.
    assert.equal(store.save({ workspacePrefs: { hidden: [] } }), true)
    assert.deepEqual(store.load().workspacePrefs.hidden, [], 'hidden cleared')
    assert.deepEqual(store.load().workspacePrefs.noSync, ['w1'], 'noSync untouched by a hidden-only patch')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('settings store: bad entries in workspacePrefs are dropped, good ones kept', () => {
  const dir = tempDir()
  try {
    const store = createSettingsStore(dir)
    fs.writeFileSync(
      settingsStorePath(dir),
      JSON.stringify({ workspacePrefs: { hidden: ['w1', 42, '', 'w1', 'w2'], noSync: 'not-an-array' } }),
      'utf8'
    )
    const doc = store.load()
    assert.deepEqual(doc.workspacePrefs.hidden, ['w1', 'w2'], 'non-strings, empties and duplicates dropped')
    assert.deepEqual(doc.workspacePrefs.noSync, [], 'a non-array arm falls back to the empty default')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 纯函数解析（两端共用一份实现）
// ---------------------------------------------------------------------------

test('workspacePrefSets: hidden and noSync resolve to their own session-id sets', () => {
  const sets = workspacePrefSets({ hidden: ['w1'], noSync: ['w2'] }, snapshot(), rows())
  assert.deepEqual([...sets.hiddenIds].sort(), ['s1', 's2'], 'hidden w1 → s1,s2')
  assert.deepEqual([...sets.noSyncIds].sort(), ['s3'], 'noSync w2 → s3')
  assert.deepEqual([...sets.hiddenWsIds], ['w1'], 'the workspace id list is kept for card removal')
  assert.equal(sets.ungroupedHidden, false)
  assert.equal(sets.ungroupedNoSync, false)
})

test('workspacePrefSets: the two options are independent', () => {
  const onlyNoSync = workspacePrefSets({ hidden: [], noSync: ['w1'] }, snapshot(), rows())
  assert.equal(onlyNoSync.hiddenIds.size, 0, 'noSync must not hide the workspace')
  assert.deepEqual([...onlyNoSync.noSyncIds].sort(), ['s1', 's2'])
  const onlyHidden = workspacePrefSets({ hidden: ['w1'], noSync: [] }, snapshot(), rows())
  assert.deepEqual([...onlyHidden.hiddenIds].sort(), ['s1', 's2'])
  assert.equal(onlyHidden.noSyncIds.size, 0, 'hidden must not freeze the workspace state')
})

test('workspacePrefSets: 未分组 sentinel resolves to the unclaimed rows', () => {
  const hiddenUng = workspacePrefSets({ hidden: [UNGROUPED_PREF_ID], noSync: [] }, snapshot(), rows())
  assert.deepEqual([...hiddenUng.hiddenIds], ['s9'], 'ungrouped → the unclaimed row s9')
  assert.equal(hiddenUng.ungroupedHidden, true)
  const noSyncUng = workspacePrefSets({ hidden: [], noSync: [UNGROUPED_PREF_ID] }, snapshot(), rows())
  assert.deepEqual([...noSyncUng.noSyncIds], ['s9'])
  assert.equal(noSyncUng.ungroupedNoSync, true)
})

test('workspacePrefSets: empty / absent policy answers empty sets (default is no-op)', () => {
  for (const prefs of [undefined, null, {}, { hidden: [], noSync: [] }]) {
    const sets = workspacePrefSets(prefs, snapshot(), rows())
    assert.equal(sets.hiddenIds.size, 0)
    assert.equal(sets.noSyncIds.size, 0)
    assert.equal(sets.hiddenWsIds.size, 0)
    assert.equal(sets.noSyncWsIds.size, 0)
  }
})

// ---------------------------------------------------------------------------
// bootPreloadIds：不同步工作区的成员不进冷开尾巴包
// ---------------------------------------------------------------------------

test('bootPreloadIds: a noSync member can be excluded by putting it in hiddenIds', () => {
  const now = 1_000_000_000
  const input = {
    rows: [
      { sessionId: 's1', updatedAt: now - 1000 },
      { sessionId: 's3', updatedAt: now - 1000 }
    ],
    now,
    windowMs: 86400000,
    cap: 10
  }
  const all = bootPreloadIds(input)
  assert.ok(all.includes('s1') && all.includes('s3'), 'both recent rows preload with no policy')
  const { noSyncIds } = workspacePrefSets({ hidden: [], noSync: ['w2'] }, snapshot(), rows())
  const gated = bootPreloadIds({ ...input, hiddenIds: noSyncIds })
  assert.ok(gated.includes('s1'), 'a synced workspace member still preloads')
  assert.equal(gated.includes('s3'), false, 'a noSync workspace member is excluded from preload')
})

// ---------------------------------------------------------------------------
// notify 门：两项都不推送（集成，走真实 notifyWorkspaceGate）
// ---------------------------------------------------------------------------

function prefStore(prefs) {
  return {
    load: () => ({ notify: { channel: 'off', key: '', enabled: false }, workspacePrefs: prefs }),
    save: () => true
  }
}

test('notifyWorkspaceGate: hidden and noSync members are both absent from the push whitelist', async () => {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: () => ({ ok: true, value: { items: rows() } }) },
    bridgeOptions: {
      settingsStore: prefStore({ hidden: ['w1'], noSync: ['w2'] }),
      workspaceStorePath: 'X:/pocket-no-workspace-store.json'
    }
  })
  try {
    t.bridge.workspaceSnapshot = snapshot()
    t.bridge.botWorkspaceCache = { at: 1, id: null }
    const gate = await t.bridge.notifyWorkspaceGate(rows())
    for (const id of ['s1', 's2', 's3']) {
      assert.equal(gate.hiddenIds.has(id), true, `${id} (in a hidden/noSync workspace) must not push`)
    }
    assert.equal(gate.hiddenIds.has('s9'), false, 'an unclaimed row is not in hiddenIds (it is ungrouped, gate handles it)')
  } finally {
    await t.stop()
  }
})

test('notifyWorkspaceGate: with no policy a visible workspace member still pushes', async () => {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: () => ({ ok: true, value: { items: rows() } }) },
    bridgeOptions: {
      settingsStore: prefStore({ hidden: [], noSync: [] }),
      workspaceStorePath: 'X:/pocket-no-workspace-store.json'
    }
  })
  try {
    t.bridge.workspaceSnapshot = snapshot()
    t.bridge.botWorkspaceCache = { at: 1, id: null }
    const gate = await t.bridge.notifyWorkspaceGate(rows())
    assert.equal(gate.hiddenIds.has('s1'), false, 'no policy ⇒ nothing hidden')
    assert.ok(gate.claimed === null || gate.claimed.has('s1'), 's1 stays in the claimed whitelist')
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// 管理页回读视图（GET /desktop/workspace-prefs 与 POST 回包共用这一份）
// ---------------------------------------------------------------------------

test('workspacePrefsView: lists every workspace + the ungrouped sentinel, and echoes both selections', async () => {
  const t = await startBridge({
    harness: 'fake',
    bridgeOptions: {
      settingsStore: prefStore({ hidden: ['w1'], noSync: [UNGROUPED_PREF_ID] }),
      workspaceStorePath: 'X:/pocket-no-workspace-store.json'
    }
  })
  try {
    t.bridge.workspaceSnapshot = snapshot()
    const view = await t.bridge.workspacePrefsView()
    const ids = view.options.map((o) => o.id)
    assert.ok(ids.includes('w1') && ids.includes('w2'), 'every workspace is offered')
    assert.ok(ids.includes(UNGROUPED_PREF_ID), 'the ungrouped bucket is offered as one option')
    assert.deepEqual(view.hidden, ['w1'], 'the hidden selection round-trips for the checkboxes')
    assert.deepEqual(
      [...view.noSync].sort(),
      [UNGROUPED_PREF_ID, 'w1'].sort(),
      'the noSync selection round-trips, plus the implied hidden union'
    )
    const w1 = view.options.find((o) => o.id === 'w1')
    assert.equal(w1.title, '工作区一', 'the title rides along so the row is readable')
  } finally {
    await t.stop()
  }
})

test('workspacePrefsView: with no live snapshot it lists the Host store workspaces', async () => {
  const dir = tempDir()
  const storeFile = path.join(dir, 'workspace.json')
  fs.writeFileSync(
    storeFile,
    JSON.stringify({
      version: 2,
      tables: {
        workspaces: {
          wA: { title: '工作区甲', path: 'D:/alpha', sessionIds: ['s1'] },
          wB: { title: '', path: 'D:/beta', sessionIds: ['s2'] },
          wC: { title: '', path: '', sessionIds: ['s3'] }
        }
      }
    }),
    'utf8'
  )
  const t = await startBridge({
    harness: 'fake',
    bridgeOptions: {
      settingsStore: prefStore({ hidden: ['wA'], noSync: ['wB'] }),
      workspaceStorePath: storeFile
    }
  })
  try {
    const view = await t.bridge.workspacePrefsView()
    assert.deepEqual(
      view.options.map((o) => o.id),
      ['wA', 'wB', 'wC', UNGROUPED_PREF_ID],
      'the store order comes through, then the ungrouped sentinel'
    )
    assert.deepEqual(
      view.options.map((o) => o.title),
      ['工作区甲', 'D:/beta', 'wC', '未分组'],
      'a title falls back to path then workspace id'
    )
    assert.deepEqual(view.hidden, ['wA'], 'hidden still round-trips')
    assert.deepEqual([...view.noSync].sort(), ['wA', 'wB'].sort(), 'noSync round-trips with the implied hidden union')
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('workspacePrefsView: a live snapshot wins over the Host store', async () => {
  const dir = tempDir()
  const storeFile = path.join(dir, 'workspace.json')
  fs.writeFileSync(
    storeFile,
    JSON.stringify({
      tables: { workspaces: { storedOnly: { title: '落盘工作区', path: 'D:/stored', sessionIds: ['s9'] } } }
    }),
    'utf8'
  )
  const t = await startBridge({
    harness: 'fake',
    bridgeOptions: {
      settingsStore: prefStore({ hidden: [], noSync: [] }),
      workspaceStorePath: storeFile
    }
  })
  try {
    t.bridge.workspaceSnapshot = snapshot()
    const view = await t.bridge.workspacePrefsView()
    assert.deepEqual(view.options.map((o) => o.id), ['w1', 'w2', UNGROUPED_PREF_ID])
    assert.equal(view.options.some((o) => o.id === 'storedOnly'), false, 'the store is only a fallback')
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 「不显示」蕴含「不同步」：视图与保存都要把 hidden 并进 noSync
// ---------------------------------------------------------------------------

test('workspacePrefsView: a hidden-only config yields noSync too (locked row renders)', async () => {
  const t = await startBridge({
    harness: 'fake',
    bridgeOptions: {
      settingsStore: prefStore({ hidden: ['w1'], noSync: [] }),
      workspaceStorePath: 'X:/pocket-no-workspace-store.json'
    }
  })
  try {
    t.bridge.workspaceSnapshot = snapshot()
    const view = await t.bridge.workspacePrefsView()
    assert.deepEqual(view.hidden, ['w1'], 'hidden round-trips untouched')
    assert.ok(view.noSync.includes('w1'), 'hidden is unioned into noSync so the page locks the row')
  } finally {
    await t.stop()
  }
})

test('POST /desktop/workspace-prefs normalises noSync to the noSync ∪ hidden union before saving', async () => {
  const dir = tempDir()
  try {
    const store = createSettingsStore(dir)
    const t = await startBridge({
      harness: 'fake',
      bridgeOptions: {
        settingsStore: store,
        workspaceStorePath: 'X:/pocket-no-workspace-store.json'
      }
    })
    try {
      const desktopCookie = await t.pairDesktop()
      const res = await httpFetch(`${t.base}/desktop/workspace-prefs`, {
        method: 'POST',
        headers: { Cookie: desktopCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ hidden: ['w1'], noSync: [] })
      })
      assert.equal(res.status, 200)
      const saved = store.load().workspacePrefs
      assert.deepEqual(saved.hidden, ['w1'], 'hidden saved as posted')
      assert.ok(saved.noSync.includes('w1'), 'the implied noSync is written despite the empty posted list')
    } finally {
      await t.stop()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Change 2026-11-21-fix-pocket-bot-workspace-id-persistence: the DS Bot hidden
// workspace id now survives a bridge restart via
// `<defaultDataDir()>/bot-workspace-cache.json`. This file pins the store
// round-trip and its failure shapes, the bridge's hydrate-once / persist-once
// wiring, and the suite isolation (test bridges carry NO default store).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LanMobileBridge } from '../lib/bridge.js'
import { startBridge } from './helpers.js'
import {
  BOT_WORKSPACE_CACHE_FILE_NAME,
  botWorkspaceCachePath,
  createDefaultBotWorkspaceStore,
  readBotWorkspaceCache,
  writeBotWorkspaceCache,
} from '../lib/bot-workspace-store.js'

function tempDataDir() {
  return mkdtempSync(join(tmpdir(), 'pocket-bot-ws-'))
}

const MINUTE = 60 * 1000

// ----------------------------------------------------------------- the store

test('the cache file round-trips and reads back as written', () => {
  const dataDir = tempDataDir()
  try {
    const store = createDefaultBotWorkspaceStore(dataDir)
    assert.equal(store.filePath, botWorkspaceCachePath(dataDir))
    assert.equal(BOT_WORKSPACE_CACHE_FILE_NAME, 'bot-workspace-cache.json')

    const cache = { at: 1764264000000, id: 'e82b4128-6d03-41a9-9537-d1b7553ac30a' }
    assert.equal(store.save(cache), true)
    assert.deepEqual(readBotWorkspaceCache(store.filePath), cache)
    assert.deepEqual(store.load(), cache)
    assert.deepEqual(JSON.parse(readFileSync(store.filePath, 'utf8')), cache)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a missing, corrupt, or ill-shaped file reads as no cache, never thrown', () => {
  const dataDir = tempDataDir()
  try {
    const store = createDefaultBotWorkspaceStore(dataDir)
    const filePath = store.filePath

    assert.equal(readBotWorkspaceCache(filePath), undefined, 'a missing file is no cache')
    assert.equal(store.load(), undefined)

    for (const [label, body] of [
      ['corrupt json', 'not json at all'],
      ['empty id', JSON.stringify({ at: 1234, id: '' })],
      ['id not a string', JSON.stringify({ at: 1234, id: 42 })],
      ['at not a number', JSON.stringify({ at: 'yesterday', id: 'ws' })],
      ['at negative', JSON.stringify({ at: -1, id: 'ws' })],
      ['array', '[]'],
      ['an oversized id', JSON.stringify({ at: 1234, id: 'x'.repeat(129) })],
    ]) {
      writeFileSync(filePath, body, 'utf8')
      assert.equal(readBotWorkspaceCache(filePath), undefined, `${label} is no cache`)
    }

    // A write of an ill-shaped cache is refused, not landed.
    assert.equal(writeBotWorkspaceCache(filePath, { at: 1, id: '' }), false)
    assert.equal(readBotWorkspaceCache(filePath), undefined)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// --------------------------------------------------- the bridge's wiring

function makeBridge({ store, now } = {}) {
  return new LanMobileBridge({
    harnessUrl: () => 'http://127.0.0.1:9',
    innerAuth: { ready: async () => undefined, invalidate: () => {} },
    locale: 'zh',
    port: 0,
    log: () => {},
    ...(now ? { now } : {}),
    botWorkspaceStore: store ?? null,
  })
}

test('cold start: a hydrated id survives a failed probe as the keep-last-known', async () => {
  const dataDir = tempDataDir()
  try {
    const at = Date.now() - 10 * MINUTE // outside the 60s in-memory TTL → the probe runs
    const store = createDefaultBotWorkspaceStore(dataDir)
    assert.equal(store.save({ at, id: 'ws-kept' }), true)

    const bridge = makeBridge({ store })
    bridge.invokeBotEndpoint = async () => ({ ok: false, error: { message: 'roster still cold' } })
    assert.equal(await bridge.refreshBotWorkspaceId(), 'ws-kept')
    assert.equal(bridge.botWorkspaceCache?.id, 'ws-kept')
    // The failed probe leaves the disk copy exactly as it was: only a confirmed
    // id is ever written, and the miss branch keeps the last known id in memory
    // alone (the TTL restarts there by the audit P2-5 design).
    assert.deepEqual(store.load(), { at, id: 'ws-kept' })
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a successful refresh writes disk == memory once; the same id is not rewritten', async () => {
  const dataDir = tempDataDir()
  try {
    const saves = []
    const store = {
      load: () => undefined,
      save: (cache) => {
        saves.push(cache)
        return true
      },
    }
    const bridge = makeBridge({ store })
    let answer = { ok: true, value: { workspaceId: 'ws-new', bots: [] } }
    bridge.invokeBotEndpoint = async () => answer
    assert.equal(await bridge.refreshBotWorkspaceId(), 'ws-new')
    assert.equal(saves.length, 1)
    assert.deepEqual(saves[0], { at: bridge.botWorkspaceCache.at, id: 'ws-new' })
    assert.deepEqual(readBotWorkspaceCache(botWorkspaceCachePath(dataDir)), undefined,
      'the custom store owns the write target; the default path is untouched')

    // The 5s roster beat with the SAME id must not tap the store again.
    bridge.rememberBotRoster({ workspaceId: 'ws-new' })
    assert.equal(saves.length, 1)

    // A moved id is written, and the memory value is what lands.
    bridge.rememberBotRoster({ workspaceId: 'ws-moved' })
    assert.equal(saves.length, 2)
    assert.deepEqual(saves[1], { at: bridge.botWorkspaceCache.at, id: 'ws-moved' })
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('hydrate happens once per instance and a null id never reaches the store', async () => {
  const dataDir = tempDataDir()
  try {
    const at = Date.now() - 10 * MINUTE
    let loads = 0
    const store = {
      load: () => {
        loads += 1
        return { at, id: 'ws-kept' }
      },
      save: (cache) => {
        assert.equal(cache.id, 'ws-kept', 'only the confirmed non-null id is persisted')
        return true
      },
    }
    const bridge = makeBridge({ store })
    // A null answer is the「roster has nothing」case: nothing may be written.
    bridge.invokeBotEndpoint = async () => ({ ok: true, value: { workspaceId: null } })
    assert.equal(await bridge.refreshBotWorkspaceId(), 'ws-kept')
    assert.equal(bridge.botWorkspaceCache?.id, 'ws-kept')
    assert.equal(await bridge.refreshBotWorkspaceId(), 'ws-kept', 'the second read answers from memory')
    assert.equal(loads, 1, 'hydrate is idempotent: the file is read at most once per instance')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

// --------------------------------------------------- the suite isolation guard

test('startBridge() builds a bridge with NO default bot workspace store', async () => {
  const t = await startBridge()
  try {
    assert.equal(t.bridge.botWorkspaceStore, null, 'a test bridge must not touch the real data root')
  } finally {
    await t.stop()
  }
})

// 2026-12-03-fix-pocket-entry-speed 的定向回归：判据 E2/E3 的机检锚。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { LanMobileBridge } from '../lib/bridge.js'
import { renderMobilePage } from '../lib/pages.js'
import { POCKET_CLIENT_BOOT_POLL_MS, POCKET_CLIENT_POLL_MAX, POCKET_BOOT_TAIL_STALL_MS } from '../lib/constants.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const bridgeSrc = readFileSync(join(HERE, '../lib/bridge.js'), 'utf8')
const pageSrc = readFileSync(join(HERE, '../lib/pages.js'), 'utf8')
const collectSrc = LanMobileBridge.prototype.collectSessionTails.toString()

test('t1: a row without asOfSeq is cached and reused', () => {
  assert.doesNotMatch(collectSrc, /if\s*\(typeof throughSeq === 'number'\) this\.tailsMemoryCache\.set/)
  assert.match(collectSrc, /this\.tailsMemoryCache\.set\(sessionId,/)
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.tailsMemoryCache = new Map([['s-1', { throughSeq: undefined, updatedAt: 1234, events: [{ role: 'user' }], hasMore: false, lastMessageAt: 1 }]])
  bridge.invokeHarness = async () => { throw new Error('cacheOnly touched the host') }
  const byId = new Map([['s-1', { sessionId: 's-1', updatedAt: 1234 }]])
  return bridge.collectSessionTails(['s-1'], byId, { cacheOnly: true }).then((tails) => {
    assert.equal(tails['s-1']?.error, undefined)
    assert.equal(tails['s-1']?.updatedAt, 1234)
  })
})

test('t2: the tail budget follows progress, not the clock', async () => {
  assert.match(collectSrc, /stallMs/)
  assert.match(collectSrc, /deadline = Math\.max\(deadline, this\.now\(\) \+ stallMs\)/)
  assert.equal(POCKET_BOOT_TAIL_STALL_MS, 4500)
})

test('t3: messages stays blank while the preload is incomplete', () => {
  assert.match(bridgeSrc, /preloadMessageCount\(tails, !tailsIncomplete\)/)
  assert.match(bridgeSrc, /bootPayload\.stageSummary\.syncReady = !tailsIncomplete/)
})

test('t4: cacheOnly never touches the host', async () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.tailsMemoryCache = new Map()
  let calls = 0
  bridge.invokeHarness = async () => { calls += 1; return { ok: true, value: { records: [] } } }
  const tails = await bridge.collectSessionTails(['s-miss'], new Map([['s-miss', { sessionId: 's-miss' }]]), { cacheOnly: true })
  assert.deepEqual(tails['s-miss'], { error: 'pending' })
  assert.equal(calls, 0)
})

test('t5: the numbers gate paints while the entry gate stays shut', () => {
  assert.match(pageSrc, /const ovNumbers=/)
  assert.match(pageSrc, /if\(ovNumbers\(bootSummary\)\)ovData\(bootSummary\)/)
  assert.match(pageSrc, /else if\(bootOv&&ovSummary\)/)
})

test('t6: a full summary dismisses the card at once', () => {
  assert.match(pageSrc, /const ovEnter=/)
  assert.match(pageSrc, /ovEnter\(\)/)
  assert.match(pageSrc, /if\(bootOv&&ovSummary&&boot===cachedBoot\)\{bootOv\.hidden=true;\}/)
})

test('t7: the fast poll and its budget are one source', () => {
  assert.equal(POCKET_CLIENT_BOOT_POLL_MS, 200)
  assert.equal(POCKET_CLIENT_POLL_MAX, 600)
  assert.equal(POCKET_CLIENT_POLL_MAX * POCKET_CLIENT_BOOT_POLL_MS, 120000)
  const shipped = renderMobilePage({ locale: 'zh', boot: null })
  assert.match(shipped, /setTimeout\(bootPollTick,200\)/)
})

test('t8: the document never waits the old budget', () => {
  assert.doesNotMatch(bridgeSrc, /buildMobileBoot\(\{ waitMs: POCKET_DOC_WAIT_MS \}\)/)
  assert.match(bridgeSrc, /buildMobileBoot\(\{ docFast: true \}\)/)
  assert.match(bridgeSrc, /this\.prewarmMobileBoot\('doc'\)/)
})
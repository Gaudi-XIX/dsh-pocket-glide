// 2026-12-17-perf-pocket-instant-home 的机械判据：隐藏工作区集合不得在文档腿里
// 再付一次整趟 session/list。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

/** A bridge stand-in whose only seam is the catalogue read. */
function standIn({ listValue }) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.workspaceSnapshot = { items: [] }
  bridge._sessionListValue = listValue
  bridge.reads = 0
  bridge.cachedSessionList = async () => {
    bridge.reads += 1
    return { ok: true, value: { items: [] } }
  }
  return bridge
}

const inHand = (at) => ({
  at,
  result: { ok: true, value: { items: [{ sessionId: 's-cached', updatedAt: 1 }] } },
})

test('h1: a catalogue in hand answers the hidden set without touching the host', async () => {
  // >10 s 的在手清单：旧写法会整趟重读（宿主实测 465–719 ms），新写法直接用。
  const bridge = standIn({ listValue: inHand(Date.now() - 30_000) })
  const hidden = await bridge.botWorkspaceHiddenSessions('w-1')
  assert.equal(bridge.reads, 0, 'the document leg paid a second catalogue round trip')
  assert.equal(hidden instanceof Set, true)
})

test('h2: with nothing in hand the hidden set still reads once', async () => {
  const bridge = standIn({ listValue: undefined })
  await bridge.botWorkspaceHiddenSessions('w-1')
  assert.equal(bridge.reads, 1, 'a cold start must still read the catalogue')
})

test('h3: no Bot workspace hides nothing and reads nothing', async () => {
  const bridge = standIn({ listValue: inHand(Date.now() - 30_000) })
  assert.equal(await bridge.botWorkspaceHiddenSessions(null), undefined)
  assert.equal(bridge.reads, 0)
})

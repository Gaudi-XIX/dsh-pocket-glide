// 进页读数（2026-12-08-fix-pocket-first-frame-metrics）：只测量，不改任何裁决。
// 首帧信标新增的 r=/f= 字段在 first-frame-verdict.test.js 的同一套 vm 里断（那里桩了
// navigation timing）；这里断标题补齐那条读段与桥侧那条可 grep 的冷开记录。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { entryBootLine, mobilePageAssets } from '../lib/pages.js'
import { LanMobileBridge } from '../lib/bridge.js'

/** The titles reading as it ships: one line of the page script, lifted byte for byte. */
function titlesScript() {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const start = js.indexOf('function eT(r)')
  assert.ok(start > 0, 'the shipped script carries the titles reading')
  return js.slice(start, js.indexOf('\n', start))
}

function runTitles(options = {}) {
  const beacons = []
  const rows = options.rows ?? [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }]
  const context = {
    __f: options.ff === undefined ? 40 : options.ff,
    b: options.batches ?? 2,
    performance: { now: () => options.now ?? 95 },
    navigator: { sendBeacon(url, body) { beacons.push({ url, body: String(body) }); return true } },
    titleMissing: () => options.missing ?? [],
    tailCache: new Map(options.tails ?? [['a', { filled: true }], ['b', { filled: false }]]),
    tailArmedAt: { a: 1, b: 1 },
    tailReadyAt: { a: 1, b: 1 },
    rowStampOf: () => 1,
    rows
  }
  const calls = options.calls ?? 1
  vm.runInNewContext(`${titlesScript()}\n` + Array.from({ length: calls }, () => 'eT(rows)').join(';'), context)
  return { beacons }
}

test('the titles reading carries first-frame delay, batch count and preload cover', () => {
  const run = runTitles()
  assert.equal(run.beacons.length, 1, 'one reading per document')
  assert.equal(run.beacons[0].url, '/__diag')
  assert.equal(run.beacons[0].body, 'entry tl f=40 t=95 b=2 c=1/3')
})

test('the titles reading is sent once and only for a painted frame whose titles finished', () => {
  assert.equal(runTitles({ calls: 3 }).beacons.length, 1, 'repeat titlesWithin passes do not re-send')
  assert.equal(runTitles({ missing: [{ sessionId: 'a' }] }).beacons.length, 0, 'unfilled titles stay unreported')
  assert.equal(runTitles({ ff: 0 }).beacons.length, 0, 'no first frame means no titles segment')
})

test('the bridge冷开记录 formats one greppable line and stays silent when there is no boot payload', () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  const lines = []
  bridge.log = (level, line) => lines.push({ level, line })
  bridge._entryBoot = { visible: 12, rule: 7, requested: 7, filled: 5 }

  const realNow = Date.now
  Date.now = () => 1767000000000
  const line = bridge.entryBootLog({ bytes: 20109, boot: 'embedded' })
  Date.now = realNow
  assert.equal(line, 'entry doc t=1767000000000 bytes=20109 shape=embedded visible=12 preload=5/7 requested=7', 'one greppable cold-open record')
  assert.equal(lines.length, 0, 'the formatter alone never logs')

  assert.equal(bridge.entryBootLog({ bytes: 20109, boot: 'embedded' }), null, 'the reading is consumed by the one document it belongs to')

  // A handoff document carries a payload stashed by /api/boot, so the record still
  // sitting in _entryBoot belongs to another request: report nothing, and clear it
  // so the next build starts clean.
  bridge._entryBoot = { visible: 12, rule: 7, requested: 7, filled: 5 }
  assert.equal(bridge.entryBootLog({ bytes: 20109, boot: 'handoff' }), null, 'handoff documents have no tail reading')
  assert.equal(bridge._entryBoot, null, 'the stale record is cleared')
})

test('entryBootLine keeps the reading fields in a fixed order', () => {
  assert.equal(
    entryBootLine({ t: 1767000000000, bytes: 20109, boot: 'embedded', visible: 12, filled: 5, rule: 7, requested: 7 }),
    'entry doc t=1767000000000 bytes=20109 shape=embedded visible=12 preload=5/7 requested=7'
  )
})

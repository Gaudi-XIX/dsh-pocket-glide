// S2-4 regression: a read RPC that hits a transport failure retries once, and the
// page shows a red line only from the third strike in a 10 s per-method bucket.
// The page script lives in a template literal, so every assertion runs the REAL
// rendered rpc() in a sandbox (house pattern) — no copied logic, no literal-only pass.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const pageSource = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1) }
  }
  throw new Error(`unbalanced braces after ${name}`)
}
function between(a, b, source = js) {
  const s = source.indexOf(a), e = source.indexOf(b, s)
  assert.notEqual(s, -1, `anchor ${a} missing`); assert.notEqual(e, -1, `anchor ${b} missing`)
  return source.slice(s, e)
}
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const codesLine = js.match(/const BRIDGE_TRANSPORT_CODES=[^\n]*/)[0]
const rpcSrc = 'async ' + between('function rpc(', 'function isStreamDownCopy(text)').replace(/\s+$/, '')

// fake Date is injected as a parameter so rpc()'s Date.now() reads our clock
// without touching the global Date that other tests rely on.
function makeRpc(statuses) {
  let i = 0
  const calls = []
  const reply = (status) => ({ status, ok: status >= 200 && status < 300, json: async () => ({ ok: status < 400, value: { events: [] } }) })
  const fetchImpl = async () => {
    const s = statuses[Math.min(i++, statuses.length - 1)]
    calls.push(s)
    return reply(s)
  }
  const clock = { t: 1_000_000 }
  const make = new Function('fetch', 'setTimeout', 'clearTimeout', 'Date', `
    const L=${JSON.stringify(L)}
    const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000
    const HPOST={method:'POST',headers:{'content-type':'application/json'}}
    ${codesLine}
    ${extractFunction(js, 'rpcFailure')}
    ${rpcSrc}
    return rpc
  `)
  const rpc = make(fetchImpl, () => 0, () => {}, { now: () => clock.t })
  return { rpc, calls, clock }
}

test('a read transport failure retries once; the first two answers stay quiet, the third turns red', async () => {
  const { rpc, calls } = makeRpc([502])
  const e1 = await rpc('session.list', {}).then(() => null, (e) => e)
  const e2 = await rpc('session.list', {}).then(() => null, (e) => e)
  const e3 = await rpc('session.list', {}).then(() => null, (e) => e)
  assert.equal(e1.quiet, true, 'first strike is silent')
  assert.equal(e2.quiet, true, 'second strike is silent')
  assert.notEqual(e3.quiet, true, 'third strike is the red line')
  assert.equal(calls.length, 6, 'each read attempt pays one silent retry (3 calls x 2 fetches)')
})

test('a successful read clears the strike bucket', async () => {
  // statuses are consumed one per fetch; a read transport failure burns two (retry).
  // [502,502]=first call throws quiet/strike1, [200]=second succeeds and clears,
  // then three failures must restart at strike1 again: quiet, quiet, red.
  const { rpc } = makeRpc([502, 502, 200, 502, 502, 502, 502, 502, 502])
  const a = await rpc('session.history', {}).then(() => null, (e) => e)
  assert.equal(a.quiet, true, 'first strike quiet')
  assert.deepEqual(await rpc('session.history', {}), { events: [] }, 'next call succeeds and clears the bucket')
  const b = await rpc('session.history', {}).then(() => null, (e) => e)
  const c = await rpc('session.history', {}).then(() => null, (e) => e)
  const d = await rpc('session.history', {}).then(() => null, (e) => e)
  assert.deepEqual([b.quiet, c.quiet, d.quiet === true], [true, true, false], 'bucket restarted after the hit: quiet, quiet, red')
})

test('strikes are per method: two list failures do not make a history failure red', async () => {
  const { rpc } = makeRpc([503])
  await rpc('session.list', {}).catch(() => {})
  await rpc('session.list', {}).catch(() => {})
  const h = await rpc('session.history', {}).then(() => null, (e) => e)
  assert.equal(h.quiet, true, 'history starts its own bucket, still silent')
})

test('a strike outside the 10s window starts a fresh bucket', async () => {
  const { rpc, clock } = makeRpc([502])
  await rpc('session.tails', {}).catch(() => {})
  clock.t += 11_000
  const later = await rpc('session.tails', {}).then(() => null, (e) => e)
  assert.equal(later.quiet, true, '11s later is a new first strike, not the second')
})

test('write methods never retry and never go quiet', async () => {
  const { rpc, calls } = makeRpc([502])
  const p = await rpc('session.prompt', {}).then(() => null, (e) => e)
  assert.notEqual(p.quiet, true, 'a write failure is loud on the first try')
  assert.equal(calls.length, 1, 'the host sees exactly one write attempt')
  const c = await rpc('command.execute', {}).then(() => null, (e) => e)
  assert.notEqual(c.quiet, true)
  assert.equal(calls.length, 2, 'and no retry for command.execute either')
})

test('a plain 400 business error is never retried or silenced', async () => {
  const { rpc, calls } = makeRpc([400])
  const e = await rpc('session.list', {}).then(() => null, (e) => e)
  assert.notEqual(e.quiet, true, 'only transport failures get the quiet treatment')
  assert.equal(calls.length, 1, 'and only transport failures get retried')
})

test('RPC_READS names all 15 read methods; page/status stay off the rpc() path', () => {
  const line = js.match(/const RPC_READS='[^']*'\.split\(' '\)/)[0]
  const reads = line.match(/'([^']*)'/)[1].split(' ')
  const expected = ['session.list', 'session.history', 'session.tails', 'session.titles', 'session.projections', 'session.models', 'agentPreset.list', 'workspace.list', 'bot.team', 'bot.earlier', 'settings.describe', 'commands.list', 'skills.list', 'permissionPresets.catalog', 'interaction.pending']
  assert.deepEqual(reads.sort(), expected.slice().sort())
  assert.ok(!reads.includes('session.page'), 'session.page is a bridge-side harness call, not an rpc() method')
  assert.ok(!reads.includes('api/status'), 'api/status is a plain fetch, not an rpc() method')
})

test('showError swallows a quiet error before it writes the red line', () => {
  const se = extractFunction(js, 'showError')
  const quiet = se.indexOf('if(error?.quiet)return;')
  const paint = se.indexOf('$(id).textContent=text;')
  assert.notEqual(quiet, -1, 'showError consumes the quiet flag')
  assert.notEqual(paint, -1, 'red line write must still exist for loud errors')
  assert.ok(quiet < paint, 'quiet returns before any DOM paint')
})

test('rpcUpload and the stage-page rpc are byte-for-byte untouched', () => {
  const up = extractFunction(js, 'rpcUpload')
  assert.ok(up.includes('xhr.timeout=timeoutMs||RPC_SLOW_TIMEOUT_MS*4'), 'upload still has its own slow cap')
  assert.ok(!up.includes('RPC_READS') && !up.includes('rpcStrike'), 'no retry/bucket logic leaked into the XHR path')
  // stage rpc lives only in the stage landing template string in lib/pages.js source,
  // not in the phone asset — assert on the source line so AC89 is checked at its real site.
  const stageLine = pageSource.split('\n').find((l) => l.includes('const rpc=async(method,payload={},quiet)=>{'))
  assert.ok(stageLine, 'stage rpc signature still present in source')
  assert.ok(stageLine.includes('withTimeout(fetch(') && stageLine.includes('FETCH_TIMEOUT_MS'), 'stage still uses its independent withTimeout path')
  assert.ok(!stageLine.includes('rpcStrike') && !stageLine.includes('RPC_READS'), 'no bucket logic leaked into stage rpc')
  const stageScan = pageSource.split('\n').filter((l) => l.includes('const rpc=async(method,payload={},quiet)=>{'))
  assert.equal(stageScan.length, 1, 'the stage rpc signature is unique')
  const scan = js.match(/function isStreamDownCopy/g) || []
  assert.equal(scan.length, 1, 'the sandbox end anchor is unique')
})

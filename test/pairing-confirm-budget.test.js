// T1（change 2026-12-03-bugfix-pocket-pairing-expiry-recovery）：服务端 TTL 是唯一数字源，
// 手机自己的等待预算 = TTL - 一个轮询周期（178 s），三个出口各说各的真话。
//
// 真机 bug 的因果链：服务端 60 s 删条目 → 手机却等 120 s → 63 s 拿到 expired → 报「请重新扫码」。
// 只改常量不改派生，或只改派生不改常量，都会回到同一形态；出口分派错了（把「电脑没点允许」
// 报成「网络超时」）同样把人指去错误动作。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PAIR_CONFIRM_TTL_MS, PAIR_POLL_AFTER_MS } from '../lib/constants.js'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const PAGES_SOURCE = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')

function pageScript (html, marker) {
  const block = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((source) => source.includes(marker))
  assert.ok(block, `page carries a script defining ${marker}`)
  return block
}

test('T1 both pairing pages wait TTL minus one poll, and the page derives it', () => {
  assert.equal(PAIR_CONFIRM_TTL_MS, 180_000, 'the desktop approval window is three minutes')
  assert.equal(PAIR_POLL_AFTER_MS, 2_000, 'the poll cadence is unchanged')
  assert.equal(PAIR_CONFIRM_TTL_MS - PAIR_POLL_AFTER_MS, 178_000, 'the phone budget is the TTL minus one poll')
  assert.equal(/PAIR_CONFIRM_MAX_WAIT_MS=\d{4,}/.test(PAGES_SOURCE), false,
    'lib/pages.js may not hard-code the waiting budget any more (single source)')
  assert.ok(PAGES_SOURCE.includes('const PAIR_CONFIRM_MAX_WAIT_MS=${PAIR_CONFIRM_TTL_MS - PAIR_POLL_AFTER_MS};'),
    'the budget is derived from the server TTL at render time')
  const pages = {
    reconnect: renderMobileReconnectPage('zh', 'tunnel', { fresh: true }),
    pin: renderPairingPinPage('zh'),
  }
  for (const [name, html] of Object.entries(pages)) {
    assert.ok(html.includes('PAIR_CONFIRM_MAX_WAIT_MS=178000'), `${name}: the page ships the derived 178 s budget`)
  }
})

test('T1 the wait exits map to the right copy: both "not approved" paths, and a denial of its own', () => {
  const html = renderMobileReconnectPage('zh', 'tunnel', { fresh: true })
  const src = pageScript(html, 'async function awaitPairConfirmation')
  const at = src.indexOf('async function awaitPairConfirmation')
  assert.notEqual(at, -1, 'the shared wait organ ships in the page')
  const body = src.slice(at, src.indexOf('async function showPinOnDesktop'))
  assert.ok(body.includes('if(Date.now()>deadline)throw pinError(T.confirmExpired)'),
    'our own deadline means the desktop did not approve — not a phone network fault')
  assert.ok(body.includes("throw pinError(j&&j.reason==='denied'?T.confirmDenied:T.confirmExpired)"),
    'the server expired exit shares the confirm copy; a denial keeps its own line')
  assert.equal(body.includes('T.timeout'), false, 'the network-timeout line is gone from this organ')
})

// T2（change 2026-12-03-bugfix-pocket-pairing-expiry-recovery）：手机两页的等待与失败文案
// 必须点名真实动作（去电脑的配对页点「允许」），而「配对确认超时」不得再说「重新扫码」。
//
// 反向守卫同等重要：PIN 本身过期、隧道地址失效这两条路径**确实**需要新二维码，它们的串必须
// 还在。一刀切删掉「需要重新扫码」会把合法恢复路径一起删掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const PAGES_SOURCE = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
const ZH_PAGES = {
  reconnect: renderMobileReconnectPage('zh', 'tunnel', { fresh: true }),
  pin: renderPairingPinPage('zh'),
}
const EN_PAGES = {
  reconnect: renderMobileReconnectPage('en', 'tunnel', { fresh: true }),
  pin: renderPairingPinPage('en'),
}

function copyValue (html, key) {
  const match = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(html)
  assert.ok(match, `page carries the ${key} copy key`)
  return JSON.parse(`"${match[1]}"`)
}

test('T2 the wait line names the real unlock action on both pages', () => {
  for (const [name, html] of Object.entries(ZH_PAGES)) {
    assert.match(html, /请到电脑上打开 Pocket 配对页/, `${name}: the wait hint names the pairing page`)
    assert.match(html, /「允许」/, `${name}: and the exact button`)
    assert.match(html, /id="pairWaitHint" hidden/, `${name}: the hint ships hidden`)
  }
  for (const [name, html] of Object.entries(EN_PAGES)) {
    assert.match(html, /Open the Pocket pairing page on the computer/, `${name}: en wait hint ships`)
    assert.match(html, /"Allow"/, `${name}: en names the button`)
  }
  assert.equal(copyValue(ZH_PAGES.reconnect, 'confirmWait'), copyValue(ZH_PAGES.pin, 'confirmWait'),
    'both pages use one waiting sentence')
  assert.equal(copyValue(EN_PAGES.reconnect, 'confirmWait'), copyValue(EN_PAGES.pin, 'confirmWait'),
    'both english pages use one waiting sentence')
  assert.equal(copyValue(ZH_PAGES.reconnect, 'confirmWait'), '等待电脑端确认…')
  assert.equal(copyValue(ZH_PAGES.pin, 'confirmWait'), '等待电脑端确认…')
})

test('T2 the confirmation-timeout line never sends the phone back to a QR code', () => {
  for (const [name, html] of Object.entries(ZH_PAGES)) {
    const expired = copyValue(html, 'confirmExpired')
    assert.ok(!expired.includes('扫码'), `${name}: confirmExpired must not say 扫码 (got: ${expired})`)
    assert.ok(!expired.includes('二维码'), `${name}: nor 二维码`)
    assert.ok(expired.includes('允许') && expired.includes('配对页'),
      `${name}: it points at the desktop pairing page and its Allow button`)
    const denied = copyValue(html, 'confirmDenied')
    assert.ok(denied.includes('允许') && denied.includes('配对页'),
      `${name}: a denial points at the same real action`)
    assert.equal(typeof copyValue(html, 'confirmWhere'), 'string', `${name}: the wait hint copy key ships`)
    assert.equal(typeof copyValue(html, 'confirmRescanHint'), 'string', `${name}: the fallback hint key ships`)
  }
})

test('T2 the legal rescan paths survive: PIN expiry and a dead tunnel address still ask for a new QR code', () => {
  // 一刀切删「扫码」会连这两条合法路径一起删；它们必须仍在出货源里。
  assert.ok(PAGES_SOURCE.includes('需要重新扫码'), 'the rescan card heading stays')
  assert.ok(PAGES_SOURCE.includes('连接已过期，请在电脑上重新扫码。'), 'the dead-tunnel T.expired line stays')
  assert.ok(PAGES_SOURCE.includes('密码已过期，请在电脑上扫描新二维码。'), 'the PIN-expiry line stays')
})

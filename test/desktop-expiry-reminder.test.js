// T3/T4（change 2026-12-03-bugfix-pocket-pairing-expiry-recovery）：待确认卡在页首，
// 设备临期 7 天时页首有横幅、设备卡有徽标；续期动作只走既有的 mode-devices 跳转，
// 不新增端点、也不用 connectedDevices.id（那是显示尾号，不是 registry key）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderDesktopPairingPage } from '../lib/pages.js'

const PAGES_SOURCE = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
const BRIDGE_SOURCE = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

function braceSlice (source, start) {
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces')
}

const page = () => renderDesktopPairingPage({
  locale: 'zh',
  connected: true,
  pairingUrl: 'http://127.0.0.1/pair?token=x',
  qrSvg: '<svg></svg>',
  tunnelActive: true,
  expiresAt: Date.now() + 60_000,
  pendingPairings: [{ id: 'p1', label: 'Pixel', remoteAddress: '203.0.113.7', expiresAt: Date.now() + 30_000 }],
})

function pageScript (html, marker) {
  const block = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((source) => source.includes(marker))
  assert.ok(block, `page carries a script defining ${marker}`)
  return block
}

test('T3 the pending-pairing card sits at the page head, above the connection card', () => {
  const html = page()
  const panel = html.indexOf('class="mode-panel"')
  const pending = html.indexOf('id="pendingPairings"')
  const banner = html.indexOf('id="expiryBanner"')
  const connection = html.indexOf('id="connection"')
  const pairing = html.indexOf('class="pairing-content"')
  for (const [name, at] of Object.entries({ panel, pending, banner, connection, pairing })) {
    assert.notEqual(at, -1, `${name} renders`)
  }
  assert.ok(panel < pending, 'the pending host follows the mode panel')
  assert.ok(pending < banner, 'the expiry banner follows the pending host')
  assert.ok(banner < connection, 'both sit above the connection card')
  assert.ok(connection < pairing, 'and above the QR block')
  assert.match(html, /<div id="expiryBanner" class="pin-panel" hidden><\/div>/, 'the banner ships as an empty hidden shell')
})

test('T4 the banner appears only inside the 7-day window and points at the devices tab', () => {
  const script = pageScript(page(), 'function renderExpiryBanner')
  const src = braceSlice(script, script.indexOf('function renderExpiryBanner('))
  const T = {
    expiryBannerText: '有设备将在 {n} 天后到期，到期后需要重新配对。',
    expiryBannerAction: '去续期'
  }
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const run = (devices) => {
    const classes = new Set()
    const host = {
      hidden: true,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
    }
    const factory = new Function('document', 'T', 'escHtml', 'expirySoonMs',
      `${src}; return renderExpiryBanner`)
    factory({ getElementById: (id) => (id === 'expiryBanner' ? host : null) }, T, escHtml, 7 * 86400000)(devices)
    return host
  }
  const soon = run([{ expiresAt: Date.now() + 7 * 86400000 - 1_000 }])
  assert.equal(soon.hidden, false, 'a device inside the window reveals the banner')
  assert.ok(soon.innerHTML.includes('有设备将在 7 天后到期'), 'the banner counts the days left')
  assert.ok(soon.innerHTML.includes('data-action="mode-devices"'), 'the action switches to the devices tab')
  assert.ok(!soon.innerHTML.includes('device-extend'),
    'the banner must not call extend with connectedDevices.id — that id is a display tail, not a registry key')
  const later = run([{ expiresAt: Date.now() + 8 * 86400000 }])
  assert.equal(later.hidden, true, '8 days out is still quiet')
  const gone = run([{ expiresAt: Date.now() - 1_000 }])
  assert.equal(gone.hidden, true, 'an already expired session is not a "coming soon" banner')
  const many = run([{ expiresAt: Date.now() + 20 * 86400000 }, { expiresAt: Date.now() + 6 * 86400000 }])
  assert.ok(many.innerHTML.includes('有设备将在 6 天后到期'), 'the nearest expiry wins')
})

test('T4 the device card carries the warning badge only inside the window', () => {
  const script = pageScript(page(), 'function deviceCardHtml')
  const names = ['deviceCardHtml', 'deviceState', 'devicePermBadge', 'devicePermLabel', 'deviceCredLabel', 'deviceFirstSeen', 'deviceLastSeen', 'formatTimestamp']
  const fns = names.map((name) => braceSlice(script, script.indexOf(`function ${name}(`)))
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const T = {
    devExpirySoon: '还剩 {n} 天到期',
    devOnline: '在线', devOffline: '离线',
    devPermBadge: '访问范围：{v}', devPermLan: '仅本地', devPermWan: '本地+公网',
    devMakeLan: '切为仅本地', devMakeWan: '开启公网',
    devExtend: '延长30天', devFingerprint: '设备标识', devFirstPaired: '首次配对',
    devCredExpiry: '连接有效期', devLastSeen: '最后上线', devNeverSeen: '未记录',
    devCredExpired: '{d}（已过期）', revoke: '吊销', revokeConfirm: '确认吊销', revokeArmed: '再点一次'
  }
  const card = new Function('T', 'escHtml', 'expirySoonMs',
    `${fns.join('\n')}; return deviceCardHtml`)(T, escHtml, 7 * 86400000)
  const base = { id: 'fp1', fingerprint: 'fp1', label: 'Pixel', online: true, permission: 'lan', firstPairedAt: Date.now(), lastSeenAt: Date.now() }
  const soon = card({ ...base, expiresAt: Date.now() + 3 * 86400000 })
  assert.ok(soon.includes('还剩 3 天到期'), 'an expiry inside the window gets its badge')
  assert.ok(soon.includes('device-badge is-warn'), 'and it reuses the warn badge style')
  assert.ok(soon.includes('data-action="device-extend"'), 'the real extend button stays on the card')
  assert.ok(!card({ ...base, expiresAt: Date.now() + 30 * 86400000 }).includes('还剩'), '30 days out has no badge')
  assert.ok(!card({ ...base, expiresAt: Date.now() - 1_000 }).includes('还剩'), 'an expired session gets the expired label, not the countdown')
})

test('T4 the reminder reuses the existing endpoints: one extend call site, no second poll', () => {
  assert.equal((PAGES_SOURCE.match(/desktop\/device\/extend/g) || []).length, 1, 'the page keeps exactly one extend call site')
  assert.equal((BRIDGE_SOURCE.match(/'\/desktop\/device\/extend'/g) || []).length, 1, 'the bridge keeps exactly one extend endpoint')
  assert.equal(/expiryBanner[^\n]*device-extend/.test(PAGES_SOURCE), false, 'the banner never renders an extend action')
  assert.equal((PAGES_SOURCE.match(/renderExpiryBanner/g) || []).length, 2, 'definition plus one poll call')
  assert.equal((PAGES_SOURCE.match(/7\s*\*\s*86400000/g) || []).length, 1, 'the seven-day threshold is written once')
})

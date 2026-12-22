// Tunnel URL change → push the new link once, over the existing notify channel.
// The method is exercised on the real prototype with a fake context, so no
// bridge, notify channel or network is constructed.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LanMobileBridge } from '../lib/bridge.js'
import { startBridge } from './helpers.js'

function makeCtx({ url = 'https://new-host.trycloudflare.com', locale = 'zh', sendNotice } = {}) {
  const sent = []
  const logs = []
  const ctx = {
    tunnelInstance: url ? { url } : undefined,
    tunnelUrlAnnounced: '',
    suppressTunnelAnnounce: false,
    locale: () => locale,
    // Announce reuses the same pairingUrl the door reply uses (base + ?probe=1).
    noticeDoorUrl() {
      const base = this.tunnelInstance?.url || ''
      return base ? base + '/?probe=1' : ''
    },
    log: (level, message) => { logs.push({ level, message }) },
    sendNotice: sendNotice ?? (async (title, body, hooks) => {
      sent.push({ title, body, door: hooks && typeof hooks.doorLine === 'function' ? hooks.doorLine() : null })
      return true
    })
  }
  const announce = (previousUrl) => LanMobileBridge.prototype.announceTunnelUrl.call(ctx, previousUrl)
  return { ctx, sent, logs, announce }
}

test('a changed tunnel URL is pushed exactly once, as the ?probe=1 link', async () => {
  const { sent, announce } = makeCtx()
  const first = await announce('https://old-host.trycloudflare.com')
  assert.equal(first, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].door, 'https://new-host.trycloudflare.com/?probe=1', 'the pushed link is the full probe URL')
  assert.match(sent[0].body, /旧链接已失效/, 'the text says the previous link is dead')

  const again = await announce('https://old-host.trycloudflare.com')
  assert.equal(again, false, 'the same URL is not pushed twice')
  assert.equal(sent.length, 1)
})

test('the first automatic start pushes the link even with no previous URL', async () => {
  const { sent, announce } = makeCtx()
  assert.equal(await announce(undefined), true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].door, 'https://new-host.trycloudflare.com/?probe=1')
  assert.doesNotMatch(sent[0].body, /旧链接已失效/, 'nothing is called stale on the first start')
})

test('a new different URL after an unchanged one pushes again', async () => {
  const { ctx, sent, announce } = makeCtx()
  await announce(undefined)
  ctx.tunnelInstance = { url: 'https://second-host.trycloudflare.com' }
  assert.equal(await announce('https://new-host.trycloudflare.com'), true)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].door, 'https://second-host.trycloudflare.com/?probe=1')
})

test('a push failure is logged and swallowed — the tunnel is never touched', async () => {
  const logs = []
  const ctx = {
    tunnelInstance: { url: 'https://new-host.trycloudflare.com' },
    tunnelUrlAnnounced: '',
    suppressTunnelAnnounce: false,
    locale: () => 'zh',
    noticeDoorUrl() { return 'https://new-host.trycloudflare.com/?probe=1' },
    log: (level, message) => { logs.push({ level, message }) },
    sendNotice: async () => { throw new Error('channel down') }
  }
  const result = await LanMobileBridge.prototype.announceTunnelUrl.call(ctx)
  assert.equal(result, false, 'a failed push answers false, it does not throw')
  assert.ok(logs.some((line) => line.level === 'warn' && /tunnel url notice failed/.test(line.message)))
})

test('no tunnel URL means no push', async () => {
  const { sent, announce } = makeCtx({ url: '' })
  assert.equal(await announce(undefined), false)
  assert.equal(sent.length, 0)
})

test('an inbound-driven start does not double-push (its door reply is the push)', async () => {
  const { ctx, sent, announce } = makeCtx()
  ctx.suppressTunnelAnnounce = true
  assert.equal(await announce(undefined), false)
  assert.equal(sent.length, 0)
  assert.equal(ctx.tunnelUrlAnnounced, '', 'a suppressed announce does not mark the URL as sent')
})

// ---- live-phone suppression: forced only for the tunnel-URL push -------------

function barkBridge(sent) {
  return startBridge({
    bridgeOptions: {
      settingsStore: {
        load: () => ({ notify: { channel: 'bark', key: 'DEV_KEY', enabled: true } }),
        save: () => true
      },
      notifyFetchImpl: async (url) => { sent.push(String(url)); return { ok: true, text: async () => '{}' } }
    }
  })
}

test('a tunnel URL change pushes even while the phone page is live (ignorePhoneLive)', async () => {
  const sent = []
  const t = await barkBridge(sent)
  try {
    t.bridge.devices.set('live-device', { lastSeenAt: Date.now() }) // page seen 0 s ago
    t.bridge.tunnelInstance = { url: 'https://live-page.trycloudflare.com', stop: async () => {} }
    const pushed = await t.bridge.announceTunnelUrl()
    assert.equal(pushed, true, 'the tunnel-URL push is not suppressed by a live page')
    assert.equal(sent.length, 1)

    const again = await t.bridge.announceTunnelUrl()
    assert.equal(again, false, 'the same URL is not pushed twice')
    assert.equal(sent.length, 1)
  } finally {
    await t.stop()
  }
})

test('an ordinary session notice is still suppressed by a live phone page', async () => {
  const sent = []
  const t = await barkBridge(sent)
  try {
    t.bridge.devices.set('live-device', { lastSeenAt: Date.now() })
    const delivered = await t.bridge.sendNotice('会话', '完成')
    assert.equal(delivered, false, 'ordinary notices keep the 30 s foreground suppression')
    assert.equal(sent.length, 0)
  } finally {
    await t.stop()
  }
})

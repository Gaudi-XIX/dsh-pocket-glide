// The tunnel switch must survive a bridge restart (2026-12-26).
//
// Before this change mobile-bridge-settings.json stored only the named-tunnel
// credentials: a bridge restart (a host restart, or an unlag_refresh moving the
// port) came back with no tunnel, and the only ways to mint one were a WeChat
// inbound message (ensureTunnelForInbound -> toggleTunnel) or the desktop pairing
// page (POST /desktop/tunnel/toggle). The switch is now persisted as
// `tunnel.enabled` and start() mints a fresh chain — off the start promise — when
// the stored value says the user left it on.
//
// What these tests pin:
//   - store round-trip (on / off / field absent / hand-edited junk),
//   - the three boot states: on -> exactly one chain, off -> none, absent -> none,
//   - both write points (the desktop toggle and the in-process launch path share
//     toggleTunnel, so a persist inside it covers both),
//   - the failure contract: a restore that cannot launch must neither reject
//     start() nor retry in a loop,
//   - single flight: a switch arriving while the boot chain runs mints nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSettingsStore, settingsStorePath } from '../lib/settings-store.js'
import { httpFetch, startBridge } from './helpers.js'

/** A stable URL for the seams that do not assert on a specific domain. */
const RESTORED_URL = 'https://boot-restored.trycloudflare.com'

function tempSettingsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pocket-autorestore-'))
}

/** Seed the stored document before a bridge reads it. */
function seedTunnel(dir, tunnel) {
  assert.equal(createSettingsStore(dir).save({ tunnel }), true)
}

/** A cloudflared seam that counts launches and lets the test decide when one ends. */
function heldTunnelSeam() {
  const seam = { calls: 0, release: undefined }
  seam.create = () => {
    seam.calls += 1
    return new Promise((resolve) => {
      seam.release = resolve
    })
  }
  return seam
}

function tunnelInstance(url) {
  return { url, provider: 'cloudflare', stop: async () => {}, process: { once: () => {} } }
}

async function waitFor(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${label}`)
}

/** Buy a non-launching boot a few event-loop turns, so a stray launch would show. */
async function settle(ms = 80) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function logMessages(t) {
  return t.logs.map((entry) => entry.message)
}

test('settings: tunnel.enabled round-trips, merges without wiping token/hostname, ignores non-booleans', () => {
  const dir = tempSettingsDir()
  try {
    const store = createSettingsStore(dir)
    assert.equal(store.load().tunnel.enabled, false, 'a fresh document defaults to off')
    assert.equal(store.save({ tunnel: { token: 'tok-value', hostname: 'p.example.com' } }), true)
    assert.equal(store.save({ tunnel: { enabled: true } }), true)
    const doc = store.load()
    assert.equal(doc.tunnel.enabled, true)
    assert.equal(doc.tunnel.token, 'tok-value', 'a patch naming only enabled keeps the stored token')
    assert.equal(doc.tunnel.hostname, 'p.example.com', 'and the stored hostname')
    // The file must really hold the boolean: an in-memory-only write would pass
    // every assertion above and still lose the switch on the next restart.
    const raw = JSON.parse(fs.readFileSync(settingsStorePath(dir), 'utf8'))
    assert.equal(raw.tunnel.enabled, true)
    // Truthy is not boolean: a hand-edited string must not switch the tunnel on.
    assert.equal(store.save({ tunnel: { enabled: 'true' } }), true)
    assert.equal(store.load().tunnel.enabled, true, 'a non-boolean patch left the stored boolean alone')
    assert.equal(store.save({ tunnel: { enabled: false } }), true)
    assert.equal(store.load().tunnel.enabled, false, 'and the off write sticks')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('settings: a hand-edited enabled value reads as off, never as a switch-on', () => {
  const dir = tempSettingsDir()
  try {
    fs.writeFileSync(
      settingsStorePath(dir),
      JSON.stringify({ tunnel: { token: 'tok-value', hostname: 'p.example.com', enabled: 'yes' } })
    )
    const doc = createSettingsStore(dir).load()
    assert.equal(doc.tunnel.enabled, false)
    assert.equal(doc.tunnel.hostname, 'p.example.com', 'the junk value did not take the hostname with it')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boot: a stored enabled=true mints one chain, and start() does not wait for it', async () => {
  const dir = tempSettingsDir()
  seedTunnel(dir, { enabled: true })
  const seam = heldTunnelSeam()
  const t = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: seam.create }
  })
  try {
    // start() has already resolved while the chain is still pending: the restore
    // is asynchronous, so a slow cloudflared download never delays the ready line.
    assert.equal(t.snap.tunnelLoading, true, 'the restore is in flight when start() resolves')
    assert.equal(seam.calls, 1, 'exactly one chain was minted by the restore')
    seam.release(tunnelInstance('https://boot-restored.trycloudflare.com'))
    await waitFor(() => t.bridge.tunnelActive === true, 'the restored tunnel')
    assert.equal(t.bridge.tunnelInstance.url, 'https://boot-restored.trycloudflare.com')
    const restored = logMessages(t).find((m) => m.includes('tunnel restored on boot'))
    assert.ok(restored, `no restore log line in: ${logMessages(t).join(' | ')}`)
    assert.match(restored, /url=https:\/\/boot-restored\.trycloudflare\.com/)
    // The switch stays on: the restore is not a one-shot that un-persists itself.
    const raw = JSON.parse(fs.readFileSync(settingsStorePath(dir), 'utf8'))
    assert.equal(raw.tunnel.enabled, true)
  } finally {
    seam.release?.(tunnelInstance(RESTORED_URL))
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boot: a stored enabled=false stays dark', async () => {
  const dir = tempSettingsDir()
  seedTunnel(dir, { enabled: false, token: 'tok-value', hostname: 'p.example.com' })
  const seam = heldTunnelSeam()
  const t = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: seam.create }
  })
  try {
    await settle()
    assert.equal(seam.calls, 0, 'an off switch is not a request to mint a tunnel')
    assert.equal(t.bridge.tunnelActive, false)
    assert.equal(t.bridge.tunnelLoading, false)
    assert.equal(logMessages(t).some((m) => m.includes('tunnel restored on boot')), false)
  } finally {
    seam.release?.(tunnelInstance(RESTORED_URL))
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boot: a document that never named the field stays dark', async () => {
  const dir = tempSettingsDir()
  // The pre-change document shape (named-tunnel credentials, no switch): a
  // bridge upgraded onto it must not start a tunnel the user never asked for.
  seedTunnel(dir, { token: 'tok-value', hostname: 'p.example.com' })
  const seam = heldTunnelSeam()
  const t = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: seam.create }
  })
  try {
    await settle()
    assert.equal(seam.calls, 0)
    assert.equal(t.bridge.tunnelActive, false)
  } finally {
    seam.release?.(tunnelInstance(RESTORED_URL))
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boot: a restore that cannot launch neither rejects start() nor retries in a loop', async () => {
  const dir = tempSettingsDir()
  seedTunnel(dir, { enabled: true })
  let calls = 0
  const t = await startBridge({
    bridgeOptions: {
      settingsStore: createSettingsStore(dir),
      createCloudflareTunnel: async () => {
        calls += 1
        throw new Error('cloudflared unavailable')
      }
    }
  })
  try {
    // Reaching this line is half the assertion: start() is the promise index.js
    // logs the ready line from, and it must not reject because a tunnel failed.
    await waitFor(
      () => logMessages(t).some((m) => m.includes('tunnel restore on boot failed')),
      'the restore failure log line'
    )
    assert.equal(calls, 1, 'one attempt, not a retry loop')
    assert.ok(logMessages(t).some((m) => m.includes('tunnel launch failed: cloudflared unavailable')))
    assert.equal(t.bridge.tunnelActive, false)
    assert.equal(t.bridge.tunnelLoading, false, 'the loading state is cleared')
    assert.equal(t.bridge.server !== undefined, true, 'the bridge is still listening')
    const failed = logMessages(t).find((m) => m.includes('tunnel restore on boot failed'))
    assert.match(failed, /error=cloudflared unavailable/)
    await settle(150)
    assert.equal(calls, 1, 'still one attempt after a settle')
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boot: the restore shares the single-flight latch — a switch while it runs mints nothing', async () => {
  const dir = tempSettingsDir()
  seedTunnel(dir, { enabled: true })
  const seam = heldTunnelSeam()
  const t = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: seam.create }
  })
  const desktop = await t.pairDesktop()
  try {
    assert.equal(seam.calls, 1)
    const inProcess = await t.bridge.toggleTunnel(true)
    assert.equal(seam.calls, 1, 'the in-flight boot chain is reused, not joined by a second carrier')
    assert.equal(inProcess.tunnelLoading, true)
    const viaEndpoint = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers: { Cookie: desktop, 'content-type': 'application/json' },
      body: JSON.stringify({ enable: true })
    })
    assert.equal(viaEndpoint.status, 409, 'the endpoint reports the in-flight switch honestly')
    assert.equal(seam.calls, 1, 'and nothing minted a second chain')
    seam.release(tunnelInstance(RESTORED_URL))
    await waitFor(() => t.bridge.tunnelActive === true, 'the restored tunnel')
  } finally {
    seam.release?.(tunnelInstance(RESTORED_URL))
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('toggle endpoint: on writes enabled=true, off writes enabled=false', async () => {
  const dir = tempSettingsDir()
  const t = await startBridge({
    bridgeOptions: {
      settingsStore: createSettingsStore(dir),
      createCloudflareTunnel: async () => tunnelInstance('https://manual.trycloudflare.com')
    }
  })
  const headers = { Cookie: await t.pairDesktop(), 'content-type': 'application/json' }
  try {
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, false, 'a fresh bridge has nothing to restore')
    const on = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: true })
    })
    assert.equal(on.status, 200)
    assert.equal((await on.json()).active, true)
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, true, 'an up tunnel is a stored on')
    const off = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: false })
    })
    assert.equal(off.status, 200)
    assert.equal((await off.json()).active, false)
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, false, 'a down tunnel is a stored off')
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('restart: a tunnel switched on through the endpoint comes back by itself on the next bridge', async () => {
  const dir = tempSettingsDir()
  const firstSeam = { calls: 0, create: async () => { firstSeam.calls += 1; return tunnelInstance('https://before-restart.trycloudflare.com') } }
  const first = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: firstSeam.create }
  })
  try {
    const headers = { Cookie: await first.pairDesktop(), 'content-type': 'application/json' }
    const on = await httpFetch(`${first.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: true })
    })
    assert.equal(on.status, 200)
    assert.equal((await on.json()).active, true)
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, true)
  } finally {
    await first.stop()
  }
  // Same data directory, rebuilt instance: this is the host restart / port move.
  const secondSeam = { calls: 0, urls: [], create: async () => { secondSeam.calls += 1; secondSeam.urls.push('https://after-restart.trycloudflare.com'); return tunnelInstance('https://after-restart.trycloudflare.com') } }
  const second = await startBridge({
    bridgeOptions: { settingsStore: createSettingsStore(dir), createCloudflareTunnel: secondSeam.create }
  })
  try {
    await waitFor(() => second.bridge.tunnelActive === true, 'the restored tunnel on the rebuilt bridge')
    assert.equal(secondSeam.calls, 1, 'the restart mints exactly one chain')
    assert.equal(second.bridge.tunnelInstance.url, 'https://after-restart.trycloudflare.com')
    assert.ok(logMessages(second).some((m) => m.includes('tunnel restored on boot')))
  } finally {
    await second.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('in-process launch (WeChat inbound path) records the switch too', async () => {
  const dir = tempSettingsDir()
  const t = await startBridge({
    bridgeOptions: {
      settingsStore: createSettingsStore(dir),
      createCloudflareTunnel: async () => tunnelInstance('https://inbound.trycloudflare.com')
    }
  })
  try {
    // ensureTunnelForInbound reaches toggleTunnel directly, without the HTTP
    // route: the persist lives in toggleTunnel so both doors write the same bit.
    await t.bridge.toggleTunnel(true)
    assert.equal(t.bridge.tunnelActive, true)
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, true)
    await t.bridge.toggleTunnel(false)
    assert.equal(createSettingsStore(dir).load().tunnel.enabled, false)
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// WP-OPS-BRIDGE B2 / M1 + B2-R8 — the composition root, driven through a fake
// cordis container.
//
// M1 is the one item in this package whose symptom was the LOG itself: the
// plugin registered a `pocket` service it never declares (`export const provide`
// has zero hits in this tree), the host rejected the registration, and the
// rejection fell into a trailing `.catch()` on the start promise that blamed the
// bridge for failing to start. The result was a wall of false `bridge failed to
// start` lines on every launch, in the one place an operator looks when the
// phone cannot connect — so the diagnosis channel was actively lying.
//
// B2-R8 is the other half of the same complaint: when the listener really did
// fail (a `DSH_MOBILE_PORT` or an explicit port that collides — the +1 retry
// only covers 43127/43128 on the first attempt), the desktop iframe got
// "Pocket bridge is not ready." with no port and no errno in it.
//
// Everything here runs against a temp DSH_HOME and an ephemeral port; the real
// data root and the real product ports are never touched.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable, Writable } from 'node:stream'
import { apply, notReadyBody, describeListenFailure, __pocketTestState } from '../lib/index.js'
import { defaultDshHome } from '../lib/constants.js'

const indexSrc = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')

/** Neutralise `DSH_MOBILE_PORT`, which would otherwise outrank the test port. */
const savedDshMobilePort = process.env.DSH_MOBILE_PORT
process.env.DSH_MOBILE_PORT = ''

function waitFor(predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const tick = () => {
      if (predicate()) return resolve(true)
      if (Date.now() - startedAt > timeoutMs) return reject(new Error('condition never became true'))
      setTimeout(tick, 20)
    }
    tick()
  })
}

/**
 * The smallest container that behaves like cordis here: `inject` runs its
 * callback, `effect` runs its setup and keeps the disposer, and `set` REJECTS a
 * service nobody provides — which is what the removed registration used to hit.
 * @param {{ providedServices?: string[], webServer?: any }} [options]
 */
function fakeContainer(options = {}) {
  const lines = []
  const provided = []
  const routes = []
  /** Credential registrations this context's registry received. */
  const registrations = []
  /** Owner Peers the composition root minted, in order. */
  const peers = []
  /** @type {Array<(hostCtx: any) => void>} */
  const injectCallbacks = []
  const hostCtx = {
    logger: {
      info: (message) => lines.push(`info ${message}`),
      warn: (message) => lines.push(`warn ${message}`),
      error: (message) => lines.push(`error ${message}`),
    },
    set(name, value) {
      provided.push(name)
      if (!options.providedServices?.includes(name)) {
        throw new TypeError(`Service "${name}" is not provided by this plugin`)
      }
      hostCtx.services[name] = value
    },
    inject(_deps, callback) {
      callback(hostCtx)
    },
    services: {},
    connection: {
      createPeer(options) {
        const peer = { principal: options.principal, signal: { aborted: false } }
        peers.push(peer)
        return peer
      },
    },
    'connection.authentication': {
      register(provider) {
        const entry = { provider, withdrawn: false, withdrawals: 0 }
        registrations.push(entry)
        return () => {
          entry.withdrawn = true
          entry.withdrawals += 1
        }
      },
    },
    webServer: options.webServer ?? {
      port: 19387,
      register(route) {
        routes.push(route)
        return () => {
          route.disposed = true
        }
      },
    },
    effect(setup) {
      const dispose = setup()
      hostCtx.disposers.push(dispose)
      return dispose
    },
    disposers: [],
  }
  const ctx = {
    logger: hostCtx.logger,
    inject(_deps, callback) {
      injectCallbacks.push(callback)
      callback(hostCtx)
    },
  }
  return {
    ctx,
    hostCtx,
    lines,
    provided,
    routes,
    registrations,
    peers,
    /**
     * Run the registered inject callbacks against ANOTHER host context — what
     * cordis does when a reload hands the plugin a new `connection`/`webServer`
     * pair while it keeps the same instance.
     * @param {any} other
     */
    async injectWith(other) {
      for (const callback of injectCallbacks) callback(other)
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    /**
     * Replay one cordis epoch reload: dispose the effect the old epoch left
     * behind, then run the inject callback again — the order `_unload()` →
     * `_reload()` uses. The teardown is deferred one macrotask so a reload can
     * cancel it; give that decision a turn before the caller asserts.
     */
    async reload() {
      const old = hostCtx.disposers.splice(0)
      for (const teardown of old) {
        try {
          await teardown?.()
        } catch {
          /* the disposer is best effort in a test */
        }
      }
      for (const callback of injectCallbacks) callback(hostCtx)
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
  }
}

test('M1: the composition root registers no pocket service', () => {
  // The judgment this item was written against.
  assert.doesNotMatch(indexSrc, /hostCtx\.set\('pocket'/)
  assert.doesNotMatch(indexSrc, /\.set\(\s*['"]pocket['"]/)
  // And the reason it had no consumer: nothing declares the provider, and the
  // plugin still claims no services at all.
  assert.doesNotMatch(indexSrc, /^export const provide\b/m)
  assert.match(indexSrc, /export const inject = \[\]/)
})

/** Tear down whatever `apply()` registered. */
async function dispose(container) {
  if (!container) return
  for (const teardown of container.hostCtx.disposers) {
    try {
      await teardown?.()
    } catch {
      /* the disposer is best effort in a test */
    }
  }
  // The bridge stop is deferred one macrotask so an epoch reload can cancel it;
  // a real teardown has no successor, so wait for it to land. The holder clears
  // `bridge` only after stop() and the file-log health read have both returned.
  await waitFor(() => __pocketTestState(container.ctx)?.bridge === undefined)
}

test('M1: a successful start produces zero error lines', async () => {
  // Before the fix this is where 47 false `bridge failed to start` lines per
  // launch came from: the ready path threw and the trailing catch called it a
  // start failure. "no error-level line at all" is the whole item.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-ok-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    assert.deepEqual(
      container.lines.filter((line) => line.startsWith('error ')),
      [],
      `the ready path must not log an error: ${container.lines.join(' | ')}`
    )
    assert.ok(
      !container.lines.some((line) => line.includes('bridge failed to start')),
      'a bridge that is listening is not described as failed'
    )
    assert.deepEqual(container.provided, [], 'nothing was set on the container')
    // The ready line names the port it actually bound and the pairing surface.
    const ready = container.lines.find((line) => line.includes('Pocket bridge ready'))
    assert.match(ready, /0\.0\.0\.0:\d+/, 'the bound port is reported')
    assert.match(ready, /\/desktop/, 'the pairing page prefix is reported')
    assert.equal(defaultDshHome(), root, 'the run stayed inside the isolated data root')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('the inner credential registers exactly once per host context', async () => {
  // The bridge presents one constant header into the Host's `/api` surface, and
  // the Host only accepts it because this composition root registered the
  // provider that recognises it. Two things must hold: it registers (or every
  // inner call is refused), and it registers ONCE per context (or every epoch
  // bump leaves a duplicate provider behind).
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-auth-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    assert.equal(container.registrations.length, 1, 'one provider for the one host context')
    const [entry] = container.registrations
    assert.equal(entry.withdrawn, false, 'and it is live, not installed then pulled')
    assert.equal(typeof entry.provider.authenticate, 'function', 'what it registered is a provider')
    // A request that does not carry the credential is not this provider's to
    // answer: it must leave it to the next one rather than mint a Peer.
    assert.equal(entry.provider.authenticate({ headers: new Headers() }), undefined)
    assert.deepEqual(container.peers, [], 'no Peer was minted for a request it does not own')
    // Re-injecting into the SAME context is a reload, not a second credential.
    await container.injectWith(container.hostCtx)
    assert.equal(container.registrations.length, 1, 'the same context is not registered twice')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('a new host context gets its own registration, and it accepts the bridge credential', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-auth2-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  const second = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    const bridge = __pocketTestState(container.ctx)?.bridge
    assert.ok(bridge, 'the bridge the credential belongs to is live')
    // A reloaded host hands over a new `connection` object while the bridge is
    // reused: the registration has to follow the context, not the instance.
    await container.injectWith(second.hostCtx)
    assert.equal(container.registrations.length, 1, 'the first context keeps its one')
    assert.equal(second.registrations.length, 1, 'the new context gets one of its own')
    assert.notEqual(
      second.registrations[0].provider,
      container.registrations[0].provider,
      'a fresh provider for the fresh context'
    )
    // And the pair actually works: presenting the credential the bridge holds is
    // admitted as the owner, with one Peer minted and reused after that.
    const credential = bridge.options.innerAuth.credential
    const admitted = second.registrations[0].provider.authenticate({ headers: new Headers(credential) })
    assert.deepEqual(admitted?.principal, { kind: 'owner' }, 'the header buys the owner principal')
    assert.equal(
      second.registrations[0].provider.authenticate({ headers: new Headers(credential) }),
      admitted,
      'the second admission reuses the Peer'
    )
    assert.equal(second.peers.length, 1, 'one Peer, not one per request')
  } finally {
    // Both effects own a teardown, and only the NEWEST one matches the holder's
    // generation — the older one is the reload the newer one supersedes, which
    // `scheduleBridgeTeardown` deliberately drops. Run both, then wait on the
    // holder the bridge actually lives under.
    for (const teardown of [...container.hostCtx.disposers, ...second.hostCtx.disposers]) {
      try {
        await teardown?.()
      } catch {
        /* the disposer is best effort in a test */
      }
    }
    await waitFor(() => __pocketTestState(container.ctx)?.bridge === undefined)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('B2-R8: a real listen failure is told as one, with the port and the errno', async () => {
  // Occupy an ephemeral port, then ask the bridge to bind exactly that one. The
  // +1 retry does not apply here (it only covers 43127/43128 on the first
  // attempt), so this is the "set DSH_MOBILE_PORT and get a dead iframe" path.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-busy-'))
  const savedDshHome = process.env.DSH_HOME
  const squatter = createServer()
  let container
  try {
    const busyPort = await new Promise((resolve) => {
      // Squat the WILDCARD, not 127.0.0.1: Windows lets a specific-address bind
      // coexist with a later 0.0.0.0 bind, so the conflict the bridge must hit
      // has to be set up on the same address it uses.
      squatter.listen(0, '0.0.0.0', () => resolve(squatter.address().port))
    })
    process.env.DSH_HOME = root
    container = fakeContainer()
    apply(container.ctx, { locale: 'zh', port: busyPort })
    await waitFor(() => container.lines.some((line) => line.includes('bridge failed to start')))

    const failure = container.lines.filter((line) => line.includes('bridge failed to start'))
    assert.equal(failure.length, 1, 'exactly one line, on the one path that can say it')
    assert.match(failure[0], /EADDRINUSE/, 'the errno is in the log')

    // The desktop surface now repeats both facts instead of a dead end.
    const handler = container.routes.find((route) => route.path === '/desktop')?.handler
    assert(handler, 'the pairing route was registered')
    const answered = fakeResponse()
    handler({ method: 'GET', url: '/desktop', headers: {} }, answered)
    assert.equal(answered.statusCode, 503)
    assert.match(answered.body, /Pocket bridge is not ready/, 'the fixed sentence is still there')
    assert.ok(answered.body.includes(String(busyPort)), `the body names the port it tried: ${answered.body}`)
    assert.match(answered.body, /EADDRINUSE/, 'and the errno')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    await new Promise((resolve) => squatter.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})

test('B2-R8: the not-ready body stays generic when nothing is known', () => {
  // A bridge that is merely still starting must not be described as a failure:
  // there is no port and no errno to report yet.
  assert.equal(notReadyBody(undefined), 'Pocket bridge is not ready.')
  assert.equal(notReadyBody({}), 'Pocket bridge is not ready.')
  assert.equal(notReadyBody({ port: 0 }), 'Pocket bridge is not ready.')
  // Only an errno-shaped token is allowed into the body: no message, no path.
  assert.deepEqual(describeListenFailure(new Error('listen EADDRINUSE: whatever /C/private')), {})
  assert.deepEqual(describeListenFailure({ listenPort: 43127, listenErrno: 'EACCES' }), { port: 43127, errno: 'EACCES' })
  assert.deepEqual(describeListenFailure({ listenPort: 70000, listenErrno: 'eaddrinuse' }), {})
  assert.deepEqual(describeListenFailure('a string'), {})
  assert.deepEqual(describeListenFailure(undefined), {})
  assert.equal(notReadyBody({ port: 43128, errno: 'EACCES' }), 'Pocket bridge is not ready (port 43128, EACCES).')
})

test('B2-R8: a Node listen error carries what the body needs', async () => {
  // The shape the annotation depends on is asserted rather than assumed: the
  // bridge stamps `listenPort`/`listenErrno` where it rethrows.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-shape-'))
  const savedDshHome = process.env.DSH_HOME
  const squatter = createServer()
  const { LanMobileBridge } = await import('../lib/bridge.js')
  let bridge
  try {
    const busyPort = await new Promise((resolve) => {
      // Squat the WILDCARD, not 127.0.0.1: Windows lets a specific-address bind
      // coexist with a later 0.0.0.0 bind, so the conflict the bridge must hit
      // has to be set up on the same address it uses.
      squatter.listen(0, '0.0.0.0', () => resolve(squatter.address().port))
    })
    process.env.DSH_HOME = root
    bridge = new LanMobileBridge({
      harnessUrl: () => 'http://127.0.0.1:9',
      innerAuth: { ready: async () => undefined, invalidate: () => {} },
      port: busyPort,
      pairingPinStore: { load: () => ({}), save: () => true },
    })
    const error = await bridge.start().then(() => null, (caught) => caught)
    assert(error, 'binding a taken port fails fast, it is not retried')
    assert.equal(error.listenPort, busyPort, 'the port that was attempted is on the error')
    assert.equal(error.listenErrno, 'EADDRINUSE', 'and so is the errno')
    assert.match(notReadyBody(describeListenFailure(error)), new RegExp(String(busyPort)))
  } finally {
    // A started-but-unstopped bridge keeps the test process alive for ever.
    await bridge?.stop()
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    await new Promise((resolve) => squatter.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})

test('the proxy still refuses cross-site traffic before anything else', async () => {
  // §5 invariant: `createPairingProxy` deletes the inbound cookie and injects the
  // desktop session itself, and a browser-driven cross-site POST is refused
  // without ever reaching the bridge. The refusal must not move.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-cross-site-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    const handler = container.routes.find((route) => route.path === '/desktop')?.handler
    assert(handler, 'the pairing route was registered')
    const answered = fakeResponse()
    handler({ method: 'POST', url: '/desktop/pin/consent', headers: { 'sec-fetch-site': 'cross-site' } }, answered)
    assert.equal(answered.statusCode, 403)
    assert.match(answered.body, /Cross-site request rejected\./)
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// RC-1 (2026-10-02 rescan) — the dispose race. `start()`'s two settle arms were
// both skippable: `onFulfilled` returned early once `disposed` was set, and a
// `close()` that landed before the listen callback emitted no `error`, so the
// promise watching only error/listening stayed PENDING for ever. The three tests
// below pin the three observable halves: no false failure line, no unhandled
// rejection, and a `start()` that always settles.
// ---------------------------------------------------------------------------

test('RC-1: a stop that lands during startup settles start() and logs no false failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-race-'))
  const savedDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  const { LanMobileBridge } = await import('../lib/bridge.js')
  const lines = []
  let bridge
  try {
    bridge = new LanMobileBridge({
      harnessUrl: () => 'http://127.0.0.1:9',
      innerAuth: { ready: async () => undefined, invalidate: () => {} },
      // Port 0 makes the listen callback asynchronous, which is the window
      // `stop()` has to land in.
      port: 0,
      pairingPinStore: { load: () => ({}), save: () => true },
      log: (level, message) => lines.push(`${level} ${message}`),
    })
    const started = bridge.start()
    // Synchronously after start(): the server exists but the listen callback has
    // not run, so this is exactly the race the rescan describes.
    const stopped = bridge.stop()
    const settled = await started.then(
      () => ({ state: 'resolved' }),
      (error) => ({ state: 'rejected', message: error instanceof Error ? error.message : String(error) })
    )
    await stopped
    assert.equal(settled.state, 'rejected', 'a start() that lost its listener must not resolve as ready')
    assert.doesNotMatch(String(settled.message), /Cannot read properties of undefined/, 'no TypeError leaks out')
    assert.deepEqual(
      lines.filter((line) => line.includes('bridge failed to start')),
      [],
      `a teardown is not a start failure: ${lines.join(' | ')}`
    )
  } finally {
    await bridge?.stop().catch(() => {})
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('RC-1: the dispose path reads the file-log counters and stays silent when they are clean', async () => {
  // R-T6: the four counters `lib/file-log.js` keeps had no production reader, so
  // a log that had stopped accepting lines looked identical to a healthy one. The
  // reader now runs at teardown — an existing moment, no timer — and an all-zero
  // reading must produce no line at all.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-logok-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    await dispose(container)
    assert.deepEqual(
      container.lines.filter((line) => line.includes('pocket file log degraded')),
      [],
      `a healthy log must not be reported: ${container.lines.join(' | ')}`
    )
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('RC-1: the dispose path reports the file-log counters once they are abnormal', async () => {
  // The same teardown, with the log directory occupied by a regular file: every
  // write fails, `writeFailures` climbs, and the single summary line must name
  // the counter. This is the state that used to be invisible from the host log.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-logbad-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    // `defaultLogDir()` is `<DSH_HOME>/pocket/logs`; a FILE there makes
    // `mkdirSync(recursive)` fail on every write attempt.
    mkdirSync(join(root, 'pocket'), { recursive: true })
    writeFileSync(join(root, 'pocket', 'logs'), 'not a directory')
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    await dispose(container)
    const degraded = container.lines.filter((line) => line.includes('pocket file log degraded'))
    assert.equal(degraded.length, 1, `exactly one summary line: ${container.lines.join(' | ')}`)
    assert.match(degraded[0], /writeFailures=[1-9]/, 'the failing counter is named')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('J3: the fix introduces no switch or fixed tunnel domain', () => {
  // Design D3: the decoupling must hold unconditionally. A flag would let the
  // old "restart the tunnel on every epoch bump" behaviour back in, and a pinned
  // domain would contradict the quick-tunnel contract in lib/tunnel.js. This is
  // the test-side twin of the acceptance grep, kept here so a future edit that
  // adds one fails in CI rather than in a hand-run command.
  assert.doesNotMatch(
    indexSrc,
    /decouple.*(flag|switch|toggle)|fixed.*domain|DSH_POCKET_.*(RELOAD|DECOUPLE)/i
  )
})

test('J1: an epoch reload keeps one ready line, live routes and the same tunnel', async () => {
  // The defect: a `connection`/`webServer` re-provide (or a config commit) bumped
  // the inject fiber's `_revision`, disposed the lifecycle effect, and the bridge
  // — cloudflared, tunnel, routes — died with it. A fresh quick tunnel means a
  // new `*.trycloudflare.com` hostname and a phone that has to re-pair. After the
  // fix the bridge belongs to the composition root: an epoch reload must be a
  // no-op for it.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-reload-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    const before = __pocketTestState(container.ctx)?.bridge
    assert.ok(before, 'the bridge must be up before the reload')
    const tunnelBefore = before.tunnelInstance

    await container.reload()

    assert.equal(
      container.lines.filter((line) => line.includes('Pocket bridge ready')).length,
      1,
      `an epoch reload must not start the bridge again: ${container.lines.join(' | ')}`
    )
    assert.ok(container.routes.length > 0, 'the pairing routes were registered')
    assert.equal(
      container.routes.every((route) => !route.disposed),
      true,
      'the host routes survive an epoch reload'
    )
    const after = __pocketTestState(container.ctx)?.bridge
    assert.equal(after, before, 'the same bridge instance survives an epoch reload')
    assert.equal(after?.tunnelInstance, tunnelBefore, 'the tunnel instance did not change')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('a re-provide on the same webServer withdraws the stale provider', async () => {
  // A reload that keeps the `webServer` but hands over a new `connection` takes
  // `ensureBridge`'s early return: no route is touched, and the registration the
  // old context owns has to be withdrawn there. Leaving it parked until teardown
  // would keep a dead Provider in the registry for the rest of the session, and
  // disposing it a second time is not something the registry contract promises.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-auth3-'))
  const savedDshHome = process.env.DSH_HOME
  const first = fakeContainer()
  const second = fakeContainer({ webServer: first.hostCtx.webServer })
  try {
    process.env.DSH_HOME = root
    apply(first.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => first.lines.some((line) => line.includes('Pocket bridge ready')))
    const bridge = __pocketTestState(first.ctx)?.bridge
    assert.ok(bridge, 'the bridge the credential belongs to is live')
    const routesBefore = first.routes.length

    await first.injectWith(second.hostCtx)

    assert.equal(first.registrations[0].withdrawn, true, 'the stale context loses its Provider')
    assert.equal(
      first.registrations[0].withdrawals,
      1,
      're-provide must not withdraw the stale provider twice'
    )
    assert.equal(second.registrations.length, 1, 'the new context gets one of its own')
    assert.equal(second.registrations[0].withdrawn, false, 'and it stays live')
    assert.equal(first.routes.length, routesBefore, 'the shared webServer keeps its routes')
    assert.equal(
      first.routes.every((route) => !route.disposed),
      true,
      'no route was disposed by the credential withdrawal'
    )
    assert.equal(__pocketTestState(first.ctx)?.bridge, bridge, 'the same bridge instance is reused')
  } finally {
    for (const teardown of [...first.hostCtx.disposers, ...second.hostCtx.disposers]) {
      try {
        await teardown?.()
      } catch {
        /* the disposer is best effort in a test */
      }
    }
    await waitFor(() => __pocketTestState(first.ctx)?.bridge === undefined)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

/** Minimal stand-in for `ServerResponse` on the paths the proxy can take early. */
function fakeResponse() {
  return {
    statusCode: undefined,
    headers: undefined,
    body: '',
    headersSent: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
      this.headersSent = true
      return this
    },
    end(chunk) {
      this.headersSent = true
      if (typeof chunk === 'string') this.body = chunk
      return this
    },
  }
}

/** A response sink the proxy can pipe into, carrying the ServerResponse surface it uses. */
function pipedResponse() {
  const chunks = []
  const sink = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done() } })
  sink.writeHead = (statusCode, headers) => { sink.statusCode = statusCode; sink.headers = headers; return sink }
  sink.body = () => Buffer.concat(chunks).toString('utf8')
  return sink
}

test('both host routes disclose required admission instead of inheriting it', async () => {
  // The host defaults to `required` today, so an undeclared route looks identical;
  // the declaration is what is pinned, and what survives that default moving.
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-admission-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    for (const route of container.routes) assert.equal(route.auth, 'required', `${route.path} states its policy`)
    assert.deepEqual(container.routes.map((route) => route.path), ['/desktop', '/brand-logo'], 'both routes, in loop order')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test('same-origin GET rides the proxy through to the pairing page', async () => {
  // The other half: the declared posture must not close the door the desktop GUI uses. 宿主准入层由实机三读数覆盖（`/desktop` 401 + `Host: evil.com` 403 + 随机路径 404）
  const root = mkdtempSync(join(tmpdir(), 'pocket-index-same-origin-'))
  const savedDshHome = process.env.DSH_HOME
  const container = fakeContainer()
  try {
    process.env.DSH_HOME = root
    apply(container.ctx, { locale: 'zh', port: 0 })
    await waitFor(() => container.lines.some((line) => line.includes('Pocket bridge ready')))
    const handler = container.routes.find((route) => route.path === '/desktop')?.handler
    const req = Object.assign(Readable.from([]), { method: 'GET', url: '/desktop', headers: { 'sec-fetch-site': 'same-origin' } })
    const answered = pipedResponse()
    handler(req, answered)
    await waitFor(() => answered.writableEnded)
    assert.equal(answered.statusCode, 200, `the GET reached the bridge: ${answered.body()}`)
    assert.match(answered.body(), /<!doctype html>/, 'and the answer is the pairing page')
  } finally {
    await dispose(container)
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    rmSync(root, { recursive: true, force: true })
  }
})

test.afterEach(() => {
  process.env.DSH_MOBILE_PORT = savedDshMobilePort ?? ''
})

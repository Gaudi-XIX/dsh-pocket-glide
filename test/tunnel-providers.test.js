// Unit coverage for the SSH tunnel providers (serveo) and the
// tunnel provider chain. Everything is injected: no ssh is spawned, no socket is
// opened, nothing is downloaded. The memory-file tests run inside mkdtemp dirs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import {
  extractServeoUrl,
  buildSshArgs,
  verifyPublicUrl,
  ensurePublicReachable,
  terminateProcessTree,
  startServeoTunnel,
} from '../lib/tunnel-ssh.js'
import {
  TUNNEL_PROVIDERS,
  orderTunnelProviders,
  readLastTunnelProvider,
  writeLastTunnelProvider,
  tunnelProviderFilePath,
  runTunnelProviderChain,
} from '../lib/tunnel-provider.js'
import {
  parseProxySpec,
  parseRegistryProxyServer,
  resolveProxyConfig,
  buildProxyCommand,
} from '../lib/http-connect-proxy.mjs'
import { probeTunnelUrl, probeTunnelUrlDetailed, createTunnelLivenessMonitor } from '../lib/tunnel-liveness.js'
import {
  startCloudflareQuickTunnel,
  buildQuickTunnelToken,
  isQuickTunnelRateLimited,
  mintQuickTunnelViaProxy,
} from '../lib/tunnel.js'

const SERVEO_URL = 'https://3ffd5f2423701e3c-141-11-127-91.serveousercontent.com'

function fakeSsh() {
  const child = new EventEmitter()
  child.pid = 4321
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

function memoryDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-prov-'))
}

// ---- URL extraction --------------------------------------------------------

test('serveo URL extraction pulls the serveousercontent host', () => {
  const text = 'Forwarding HTTP traffic from ' + SERVEO_URL + '\n'
  assert.equal(extractServeoUrl(text), SERVEO_URL)
  assert.equal(extractServeoUrl('no url here'), null)
});

// ---- ssh argument builder --------------------------------------------------

test('buildSshArgs forwards public 80 to 127.0.0.1 and only adds ProxyCommand when proxied', () => {
  const proxied = buildSshArgs({ port: 43127, host: 'serveo.net', proxyCommand: 'node helper.mjs %h %p', platform: 'win32' })
  assert.deepEqual(proxied.slice(-3), ['-R', '80:127.0.0.1:43127', 'serveo.net'])
  assert.ok(proxied.includes('ProxyCommand=node helper.mjs %h %p'))
  assert.ok(proxied.includes('UserKnownHostsFile=NUL'))
  const direct = buildSshArgs({ port: 9, host: 'serveo.net', proxyCommand: null, platform: 'win32' })
  assert.equal(direct.some((arg) => String(arg).startsWith('ProxyCommand=')), false)
});

// ---- proxy resolution ------------------------------------------------------

test('resolveProxyConfig prefers env keys over the registry', () => {
  const resolved = resolveProxyConfig({
    env: { HTTPS_PROXY: 'http://10.1.2.3:8080' },
    platform: 'win32',
    readRegistry: () => ({ enabled: true, server: 'http://127.0.0.1:12450' })
  })
  assert.deepEqual({ host: resolved.host, port: resolved.port, source: resolved.source }, { host: '10.1.2.3', port: 8080, source: 'env:HTTPS_PROXY' })
});

test('resolveProxyConfig falls back to the Windows system proxy', () => {
  const resolved = resolveProxyConfig({
    env: {},
    platform: 'win32',
    readRegistry: () => ({ enabled: true, server: 'http://127.0.0.1:12450' })
  })
  assert.deepEqual({ host: resolved.host, port: resolved.port }, { host: '127.0.0.1', port: 12450 })
});

test('resolveProxyConfig returns null (direct) when no proxy is configured', () => {
  const resolved = resolveProxyConfig({ env: {}, platform: 'win32', readRegistry: () => ({ enabled: false, server: '' }) })
  assert.equal(resolved, null)
});

test('parseRegistryProxyServer reads the http=/https= form', () => {
  assert.deepEqual(parseRegistryProxyServer('http=127.0.0.1:7890;https=127.0.0.1:7891'), { host: '127.0.0.1', port: 7891 })
  assert.deepEqual(parseRegistryProxyServer('127.0.0.1:12450'), { host: '127.0.0.1', port: 12450 })
  assert.equal(parseRegistryProxyServer(''), null)
  assert.deepEqual(parseProxySpec('socks5://127.0.0.1:7891'), { host: '127.0.0.1', port: 7891 })
});

test('buildProxyCommand quotes spaced paths and normalizes backslashes', () => {
  assert.equal(buildProxyCommand('D:\\nodejs\\node.exe', 'D:\\repo\\lib\\http-connect-proxy.mjs'), 'D:/nodejs/node.exe D:/repo/lib/http-connect-proxy.mjs %h %p')
  const spaced = buildProxyCommand('C:\\Program Files\\nodejs\\node.exe', 'D:\\repo\\lib\\h.mjs')
  assert.ok(spaced.startsWith('"C:/Program Files/nodejs/node.exe"'))
  assert.ok(spaced.endsWith(' %h %p'))
});

// ---- provider memory -------------------------------------------------------

test('provider memory round-trips atomically as UTF-8 without BOM', () => {
  const dir = memoryDir()
  try {
    assert.equal(readLastTunnelProvider(dir), null, 'missing file reads as null')
    assert.equal(writeLastTunnelProvider('serveo', dir), true)
    assert.equal(readLastTunnelProvider(dir), 'serveo')
    const raw = fs.readFileSync(tunnelProviderFilePath(dir))
    assert.equal(raw[0], 0x7b, 'starts with { — no BOM')
    assert.notDeepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    assert.deepEqual(fs.readdirSync(dir), ['tunnel-provider.json'], 'temp file is renamed away, no leftovers')
    assert.equal(writeLastTunnelProvider('serveo', dir), true)
    assert.equal(readLastTunnelProvider(dir), 'serveo', 'second write replaces the first')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
});

test('corrupt or unknown provider memory reads as null', () => {
  const dir = memoryDir()
  try {
    fs.writeFileSync(tunnelProviderFilePath(dir), 'not json', 'utf8')
    assert.equal(readLastTunnelProvider(dir), null, 'bad JSON is tolerated')
    fs.writeFileSync(tunnelProviderFilePath(dir), JSON.stringify({ provider: 'bogus' }), 'utf8')
    assert.equal(readLastTunnelProvider(dir), null, 'unknown provider falls back to default order')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
});

test('orderTunnelProviders puts the remembered provider first', () => {
  assert.deepEqual(orderTunnelProviders(null), ['cloudflare', 'serveo'])
  assert.deepEqual(orderTunnelProviders('bogus'), [...TUNNEL_PROVIDERS])
  // A stale serveo memory (the expiring provider) is ignored, NOT promoted.
  assert.deepEqual(orderTunnelProviders('serveo'), ['cloudflare', 'serveo'])
  assert.deepEqual(orderTunnelProviders('cloudflare'), ['cloudflare', 'serveo'])
})

test('TUNNEL_PROVIDERS is exactly cloudflare then serveo (localhost.run removed)', () => {
  assert.deepEqual([...TUNNEL_PROVIDERS], ['cloudflare', 'serveo'])
  assert.equal(TUNNEL_PROVIDERS.includes('localhost.run'), false, 'localhost.run is no longer in the chain')
  assert.deepEqual(orderTunnelProviders('serveo'), [...TUNNEL_PROVIDERS], 'a stale serveo memory never leads')
});

test('a tunnel-provider.json still naming localhost.run degrades safely', () => {
  const dir = memoryDir()
  try {
    fs.writeFileSync(tunnelProviderFilePath(dir), JSON.stringify({ provider: 'localhost.run' }), 'utf8')
    assert.equal(readLastTunnelProvider(dir), null, 'the removed provider is unknown, not honoured')
    assert.deepEqual(orderTunnelProviders(readLastTunnelProvider(dir)), ['cloudflare', 'serveo'], 'startup falls back to the default order')
    assert.equal(writeLastTunnelProvider('localhost.run', dir), false, 'and a removed provider can never be written back')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
});

// ---- provider chain --------------------------------------------------------

test('provider chain fails over and records the winner', async () => {
  const calls = []
  const writes = []
  const instance = await runTunnelProviderChain({
    port: 43127,
    startFor: async (provider) => {
      calls.push(provider)
      if (provider === 'cloudflare') throw new Error('cloudflare 429')
      return { provider, url: 'https://' + provider, stop: async () => {} }
    },
    readLast: () => null,
    writeLast: (provider) => { writes.push(provider) },
    log: () => {}
  })
  assert.deepEqual(calls, ['cloudflare', 'serveo'])
  assert.equal(instance.provider, 'serveo')
  assert.deepEqual(writes, ['serveo'])
});

test('provider chain honours the remembered provider first', async () => {
  const calls = []
  const instance = await runTunnelProviderChain({
    port: 1,
    startFor: async (provider) => {
      calls.push(provider)
      return { provider, url: 'https://' + provider, stop: async () => {} }
    },
    readLast: () => 'cloudflare',
    writeLast: () => {},
    log: () => {}
  })
  assert.equal(calls[0], 'cloudflare')
  assert.equal(instance.provider, 'cloudflare')
});

test('provider chain names every provider when all fail', async () => {
  await assert.rejects(
    runTunnelProviderChain({
      port: 1,
      startFor: async (provider) => { throw new Error('down-' + provider) },
      readLast: () => null,
      writeLast: () => {},
      log: () => {}
    }),
    (error) => {
      assert.match(error.message, /cloudflare: down-cloudflare/)
      assert.match(error.message, /serveo: down-serveo/)
      assert.equal(error.failures.length, 2)
      return true
    }
  )
});

test('provider chain still returns an instance when the memory write throws', async () => {
  const instance = await runTunnelProviderChain({
    port: 1,
    startFor: async (provider) => ({ provider, url: 'https://' + provider, stop: async () => {} }),
    readLast: () => null,
    writeLast: () => { throw new Error('disk full') },
    log: () => {}
  })
  assert.equal(instance.provider, 'cloudflare')
});

// ---- cloudflared quick must be publicly verified before the chain accepts it --

test('ensurePublicReachable keeps a reachable instance running', async () => {
  let stopped = false
  const instance = { provider: 'cloudflare', url: 'https://ok.trycloudflare.com', stop: async () => { stopped = true } }
  const returned = await ensurePublicReachable(instance, {
    timeoutMs: 200, intervalMs: 10, sleepImpl: async () => {},
    fetchImpl: async () => ({ status: 200, text: async () => '<html>ok</html>' })
  })
  assert.equal(returned, instance)
  assert.equal(stopped, false, 'a reachable candidate is not torn down')
});

test('a cloudflared URL that fails public verification is stopped and the chain falls through to serveo', async () => {
  const runCase = async (verifyOptions) => {
    const stopped = []
    const candidate = { provider: 'cloudflare', url: 'https://fake.trycloudflare.com', process: { once() {} }, stop: async () => { stopped.push('cloudflare') } }
    const winner = await runTunnelProviderChain({
      port: 43127,
      startFor: async (provider) => {
        if (provider === 'cloudflare') return ensurePublicReachable(candidate, verifyOptions)
        return { provider, url: 'https://serveo.example', stop: async () => {} }
      },
      readLast: () => null,
      writeLast: () => {},
      log: () => {}
    })
    return { winner, stopped }
  }

  const fail502 = await runCase({ timeoutMs: 2000, intervalMs: 5, sleepImpl: async () => {}, fetchImpl: async () => ({ status: 502, text: async () => '' }) })
  assert.equal(fail502.winner.provider, 'serveo', 'a 502 cloudflared candidate falls through to serveo')
  assert.deepEqual(fail502.stopped, ['cloudflare'], 'the dead cloudflared candidate was stopped')

  let clock = 0
  const failTimeout = await runCase({ timeoutMs: 100, intervalMs: 10, now: () => clock, sleepImpl: async (ms) => { clock += ms }, fetchImpl: async () => ({ status: 503, text: async () => '' }) })
  assert.equal(failTimeout.winner.provider, 'serveo', 'a timed-out cloudflared candidate falls through to serveo')
  assert.deepEqual(failTimeout.stopped, ['cloudflare'], 'the timed-out cloudflared candidate was stopped')
});
// ---- public URL verification ----------------------------------------------

test('verifyPublicUrl accepts a 2xx page', async () => {
  const result = await verifyPublicUrl('https://x', {
    timeoutMs: 200, intervalMs: 10, sleepImpl: async () => {},
    fetchImpl: async () => ({ status: 200, text: async () => '<html>Pocket 首页</html>' })
  })
  assert.deepEqual(result, { url: 'https://x', status: 200 })
});

test('verifyPublicUrl retries a No tunnel here body then succeeds', async () => {
  let clock = 0
  let probes = 0
  const result = await verifyPublicUrl('https://x', {
    timeoutMs: 1000, intervalMs: 10,
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms },
    fetchImpl: async () => {
      probes += 1
      if (probes === 1) return { status: 200, text: async () => 'No tunnel here' }
      return { status: 200, text: async () => '<html>ok</html>' }
    }
  })
  assert.equal(result.status, 200)
  assert.equal(probes, 2)
});

test('verifyPublicUrl fails fast on 502', async () => {
  await assert.rejects(
    verifyPublicUrl('https://x', { timeoutMs: 5000, intervalMs: 10, sleepImpl: async () => {}, fetchImpl: async () => ({ status: 502, text: async () => '' }) }),
    /502/
  )
});

test('verifyPublicUrl times out when the URL never succeeds', async () => {
  let clock = 0
  await assert.rejects(
    verifyPublicUrl('https://x', {
      timeoutMs: 100, intervalMs: 10,
      now: () => clock,
      sleepImpl: async (ms) => { clock += ms },
      fetchImpl: async () => ({ status: 503, text: async () => '' })
    }),
    /not reachable/
  )
});

test('verifyPublicUrl fails a DNS NXDOMAIN on the first probe, in well under a second', async () => {
  // The 18-for-18 cloudflare failure in pocket.log: cloudflared printed a host
  // the edge never published, so every fetch threw `fetch failed` with an
  // ENOTFOUND cause. Waiting 30 s (or even 10 s) cannot change a name that does
  // not resolve — fail it once, with `fatal`, and let the chain move to serveo.
  let probes = 0
  const started = Date.now()
  const error = await verifyPublicUrl('https://ghost.trycloudflare.com', {
    fetchImpl: async () => {
      probes += 1
      const cause = Object.assign(new Error('getaddrinfo ENOTFOUND ghost.trycloudflare.com'), { code: 'ENOTFOUND' })
      throw new TypeError('fetch failed', { cause })
    }
  }).then(() => null, (err) => err)
  const elapsed = Date.now() - started
  assert.ok(error, 'a non-resolving host must reject')
  assert.equal(probes, 1, 'it does not sleep for the next poll')
  assert.equal(error.fatal, true, 'the error carries fatal so nothing retries it')
  assert.equal(error.code, 'tunnel/verify-nxdomain')
  assert.ok(elapsed < 1000, 'the failure returns within 1 s, got ' + elapsed + 'ms')
})

test('verifyPublicUrl keeps a 10 s budget for transient errors (down from 30 s)', async () => {
  let clock = 0
  let probes = 0
  const error = await verifyPublicUrl('https://x', {
    intervalMs: 1000,
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms },
    fetchImpl: async () => { probes += 1; return { status: 503, text: async () => '' } }
  }).then(() => null, (err) => err)
  assert.ok(error, 'a never-2xx URL rejects')
  assert.match(error.message, /within 10s/, 'the default budget is 10 s now, not 30 s')
  assert.ok(clock >= 10000 && clock < 12000, 'it spends the 10 s budget, not the old 30 s one, got ' + clock)
  assert.ok(probes >= 10 && probes <= 12, 'about one probe a second, got ' + probes)
})

// ---- process tree kill -----------------------------------------------------

test('terminateProcessTree kills the whole tree with taskkill /T on Windows', () => {
  const calls = []
  terminateProcessTree({ pid: 4321 }, { platform: 'win32', run: (file, args) => { calls.push([file, args]) } })
  assert.deepEqual(calls, [['taskkill', ['/PID', '4321', '/T', '/F']]])
});

// ---- end to end (injected spawn + fetch) -----------------------------------

test('startServeoTunnel resolves the URL, verifies it, and its stop kills the ssh tree', async () => {
  const child = fakeSsh()
  const killed = []
  let spawnedBin = null
  let spawnedArgs = null
  const pending = startServeoTunnel({
    port: 43127,
    spawnImpl: (bin, args) => { spawnedBin = bin; spawnedArgs = args; return child },
    resolveSsh: () => 'ssh.exe',
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    nodeBinary: 'node',
    helperPath: 'D:/repo/lib/http-connect-proxy.mjs',
    killTree: (c) => { killed.push(c.pid) },
    timeoutMs: 1000,
    fetchImpl: async () => ({ status: 200, text: async () => '<html>Pocket 首页</html>' }),
    verifyTimeoutMs: 200, verifyIntervalMs: 10, sleepImpl: async () => {}
  })
  child.stderr.write('Forwarding HTTP traffic from ' + SERVEO_URL + '\n')
  const instance = await pending
  assert.equal(instance.provider, 'serveo')
  assert.equal(instance.url, SERVEO_URL)
  assert.equal(instance.process, child)
  assert.equal(spawnedBin, 'ssh.exe')
  assert.ok(spawnedArgs.some((arg) => String(arg).startsWith('ProxyCommand=') && String(arg).includes('http-connect-proxy.mjs %h %p')))
  await instance.stop()
  assert.deepEqual(killed, [child.pid])
});

test('startServeoTunnel kills ssh when public verification fails', async () => {
  const child = fakeSsh()
  const killed = []
  const pending = startServeoTunnel({
    port: 1,
    spawnImpl: () => child,
    resolveSsh: () => 'ssh',
    resolveProxy: () => null,
    nodeBinary: 'node',
    killTree: (c) => { killed.push(c.pid) },
    timeoutMs: 1000,
    fetchImpl: async () => ({ status: 502, text: async () => '' }),
    verifyTimeoutMs: 50, verifyIntervalMs: 5, sleepImpl: async () => {}
  })
  child.stderr.write('Forwarding HTTP traffic from https://abc.serveousercontent.com\n')
  await assert.rejects(pending, /502/)
  assert.deepEqual(killed, [child.pid])
});

// ---- liveness watchdog -----------------------------------------------------

test('probeTunnelUrl treats 2xx and 3xx as alive (502, 530 and timeout are failures)', async () => {
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 200 }) }), true)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 303 }) }), true)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 302 }) }), true)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 502 }) }), false)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 530 }) }), false)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => ({ status: 404 }) }), false)
  assert.equal(await probeTunnelUrl('https://x', { fetchImpl: async () => { throw new Error('boom') } }), false)
  assert.equal(
    await probeTunnelUrl('https://x', {
      fetchImpl: () => new Promise(() => {}),
      timeoutMs: 5,
      setTimeoutImpl: (fn) => setTimeout(fn, 5)
    }),
    false
  )
});

test('probeTunnelUrlDetailed reports status on 3xx answer and on 530', async () => {
  assert.deepEqual(
    await probeTunnelUrlDetailed('https://x', { fetchImpl: async () => ({ status: 303 }) }),
    { ok: true, status: 303 }
  )
  assert.deepEqual(
    await probeTunnelUrlDetailed('https://x', { fetchImpl: async () => ({ status: 530 }) }),
    { ok: false, status: 530 }
  )
  assert.equal(
    await probeTunnelUrlDetailed('https://x', {
      fetchImpl: () => new Promise(() => {}),
      timeoutMs: 5,
      setTimeoutImpl: (fn) => setTimeout(fn, 5)
    }).then((r) => r.ok),
    false
  )
});

test('liveness monitor logs the failing status on each probe failure', async () => {
  const timers = manualTimers()
  const logs = []
  const monitor = createTunnelLivenessMonitor({
    probe: async () => ({ ok: false, status: 530 }),
    intervalMs: 1,
    maxFailures: 2,
    onRevive: () => {},
    setIntervalImpl: timers.setIntervalImpl,
    clearIntervalImpl: timers.clearIntervalImpl,
    log: (level, message) => { logs.push({ level, message }) }
  })
  monitor.start('https://dead.example', {})
  await timers.fire()
  assert.ok(
    logs.some((entry) => /tunnel liveness probe failed url=https:\/\/dead\.example status=530 consecutive=1\/2/.test(entry.message)),
    'the first failure carries status=530: ' + JSON.stringify(logs)
  )
  await timers.fire()
  assert.ok(
    logs.some((entry) => /tunnel liveness failed url=https:\/\/dead\.example status=530 consecutive=2\/2 reviving/.test(entry.message)),
    'the reviving line also carries status=530: ' + JSON.stringify(logs)
  )
});

/** Drive the monitor's ticks manually through an injected interval. */
function manualTimers() {
  let tick
  return {
    setIntervalImpl: (fn) => { tick = fn; return { unref() {} } },
    clearIntervalImpl: () => {},
    fire: async () => { tick?.(); await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)) }
  }
}

test('liveness monitor does not revive a healthy tunnel', async () => {
  const timers = manualTimers()
  const revives = []
  const monitor = createTunnelLivenessMonitor({
    probe: async () => true,
    intervalMs: 1,
    maxFailures: 2,
    onRevive: (instance) => { revives.push(instance) },
    setIntervalImpl: timers.setIntervalImpl,
    clearIntervalImpl: timers.clearIntervalImpl
  })
  monitor.start('https://ok.example', { id: 'a' })
  await timers.fire()
  await timers.fire()
  await timers.fire()
  assert.equal(revives.length, 0, 'a 2xx tunnel is never torn down')
  assert.equal(monitor.failures, 0)
});

test('liveness monitor revives after two consecutive non-2xx probes (and only once)', async () => {
  const timers = manualTimers()
  const revives = []
  const logs = []
  const monitor = createTunnelLivenessMonitor({
    probe: async () => false,
    intervalMs: 1,
    maxFailures: 2,
    onRevive: (instance) => { revives.push(instance) },
    setIntervalImpl: timers.setIntervalImpl,
    clearIntervalImpl: timers.clearIntervalImpl,
    log: (level, message) => { logs.push({ level, message }) }
  })
  monitor.start('https://dead.example', { id: 'b' })
  await timers.fire()
  assert.equal(revives.length, 0, 'one failure is not enough')
  await timers.fire()
  assert.equal(revives.length, 1, 'two consecutive failures revive exactly once')
  assert.deepEqual(revives[0], { id: 'b' })
  await timers.fire()
  assert.equal(revives.length, 1, 'the monitor stops after reviving')
  assert.ok(logs.some((entry) => /tunnel liveness failed .*reviving/.test(entry.message)), 'the reviving line is logged')
});

// ---------------------------------------------------------------------------
// Cloudflare quick tunnel: proxy mint + token launch.
//
// A direct quick-tunnel mint from this machine's egress IP is rate limited
// (429 / 1015). The token minted through the system proxy is handed to
// cloudflared via TUNNEL_TOKEN, so the token must never ride argv, a log line or
// an error message. Nothing here opens a socket: every leg is injected.
// ---------------------------------------------------------------------------

/** Minimal quick-tunnel child double: readable pipes, kill recorder, close emitter. */
function fakeQuickChild() {
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exitCode = null
  child.signalCode = null
  child.killed = []
  child.kill = (signal) => {
    child.killed.push(signal ?? 'SIGTERM')
    child.exitCode = 1
    return true
  }
  return child
}

/** Poll on macrotasks until `predicate()` holds; fail the test after ~200 ticks. */
async function waitForQuickDial(predicate, label) {
  for (let tick = 0; tick < 200; tick += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  assert.fail('timed out waiting for ' + label)
}

function quickStartOptions(overrides = {}) {
  return Object.assign({
    port: 43127,
    ensureImpl: async () => 'stubbed-cloudflared',
    startRetryDelays: [0, 0],
    tokenGraceMs: 20,
  }, overrides)
}

test('quick tunnel token is base64 of {a,t,s} and rejects a missing field', () => {
  const token = buildQuickTunnelToken({ account_tag: 'ACC', id: 'TID', secret: 'SEC' })
  assert.equal(token, Buffer.from(JSON.stringify({ a: 'ACC', t: 'TID', s: 'SEC' })).toString('base64'))
  assert.deepEqual(JSON.parse(Buffer.from(token, 'base64').toString('utf8')), { a: 'ACC', t: 'TID', s: 'SEC' })
  assert.throws(() => buildQuickTunnelToken({ account_tag: 'ACC', id: 'TID' }), /account_tag\/id\/secret/)
})

test('the rate-limit predicate only trips on 429 / 1015 / too many requests', () => {
  assert.equal(isQuickTunnelRateLimited('failed to request quick Tunnel: 429 Too Many Requests'), true)
  assert.equal(isQuickTunnelRateLimited('error code: 1015'), true)
  assert.equal(isQuickTunnelRateLimited('HTTP 429'), true)
  assert.equal(isQuickTunnelRateLimited('listening on 127.0.0.1:43127'), false, 'a port number is not a 429')
  assert.equal(isQuickTunnelRateLimited('failed to dial edge: connection refused'), false)
  assert.equal(isQuickTunnelRateLimited(''), false)
})

test('proxy mint posts /tunnel through the proxy and builds the token from the result', async () => {
  const connectCalls = []
  const postCalls = []
  const expectedToken = buildQuickTunnelToken({ account_tag: 'ACC', id: 'TID', secret: 'SEC' })
  const result = await mintQuickTunnelViaProxy({
    proxy: { host: '127.0.0.1', port: 12450 },
    connect: async (proxy, host, port, opts) => {
      connectCalls.push({ proxy, host, port, timeoutMs: opts.timeoutMs })
      return { tag: 'raw' }
    },
    tlsConnect: async (socket, host) => {
      assert.deepEqual(socket, { tag: 'raw' })
      assert.equal(host, 'api.trycloudflare.com')
      return { tag: 'tls' }
    },
    post: async (tlsSocket, request) => {
      assert.deepEqual(tlsSocket, { tag: 'tls' })
      postCalls.push(request)
      return {
        statusCode: 200,
        body: JSON.stringify({
          success: true,
          result: { id: 'TID', name: 'x', hostname: 'quick-minted.trycloudflare.com', account_tag: 'ACC', secret: 'SEC' },
        }),
      }
    },
  })
  assert.deepEqual(connectCalls, [
    { proxy: { host: '127.0.0.1', port: 12450 }, host: 'api.trycloudflare.com', port: 443, timeoutMs: 15000 },
  ], 'the CONNECT leg goes to api.trycloudflare.com:443 through the system proxy')
  assert.equal(postCalls.length, 1)
  assert.equal(postCalls[0].host, 'api.trycloudflare.com')
  assert.equal(postCalls[0].path, '/tunnel')
  assert.equal(postCalls[0].method, 'POST')
  assert.equal(result.hostname, 'quick-minted.trycloudflare.com')
  assert.equal(result.token, expectedToken)
})

test('a 429 direct mint falls over to the proxy-minted token launch', async () => {
  const made = []
  const mintCalls = []
  const spawnImpl = (bin, args, opts) => {
    const child = fakeQuickChild()
    made.push({ child, bin, args, opts })
    return child
  }
  const pending = startCloudflareQuickTunnel(quickStartOptions({
    spawnImpl,
    resolveProxyImpl: () => ({ host: '127.0.0.1', port: 12450 }),
    mintImpl: async (arg) => {
      mintCalls.push(arg)
      return { token: 'MINTED-TOKEN', hostname: 'quick-minted.trycloudflare.com' }
    },
  }))
  await waitForQuickDial(() => made.length === 1, 'the direct dial')
  made[0].child.stderr.write('failed to request quick Tunnel: 429 Too Many Requests\n')
  made[0].child.exitCode = 1
  made[0].child.emit('close', 1, null)
  await waitForQuickDial(() => made.length === 2, 'the token dial')
  const instance = await pending
  assert.equal(made.length, 2, 'one direct dial, then the minted launch — no wasted ladder')
  assert.deepEqual(made[0].args, ['tunnel', '--url', 'http://127.0.0.1:43127', '--protocol', 'http2'])
  assert.deepEqual(
    made[1].args,
    ['tunnel', '--no-autoupdate', '--protocol', 'http2', 'run', '--url', 'http://127.0.0.1:43127'],
    'the token launch keeps the manual command shape',
  )
  assert.equal(made[1].opts.env.TUNNEL_TOKEN, 'MINTED-TOKEN', 'the token rides TUNNEL_TOKEN')
  assert.equal(made[1].args.join(' ').includes('MINTED-TOKEN'), false, 'the token never rides the argv')
  assert.equal(instance.url, 'https://quick-minted.trycloudflare.com')
  assert.deepEqual(mintCalls, [{ proxy: { host: '127.0.0.1', port: 12450 }, timeoutMs: 15000 }])
  await instance.stop()
})

test('without a proxy the 429 path still spends the existing direct ladder', async () => {
  const made = []
  let mintCalls = 0
  const spawnImpl = () => {
    const child = fakeQuickChild()
    made.push(child)
    return child
  }
  const pending = startCloudflareQuickTunnel(quickStartOptions({
    spawnImpl,
    resolveProxyImpl: () => null,
    mintImpl: async () => {
      mintCalls += 1
      return { token: 'x', hostname: 'h.trycloudflare.com' }
    },
  }))
  for (let dial = 1; dial <= 3; dial += 1) {
    await waitForQuickDial(() => made.length === dial, 'dial ' + dial)
    made[dial - 1].stderr.write('failed to request quick Tunnel: 429 Too Many Requests\n')
    made[dial - 1].exitCode = 1
    made[dial - 1].emit('close', 1, null)
  }
  await assert.rejects(pending, /429|exited unexpectedly/)
  assert.equal(made.length, 3, 'the old three-dial ladder is preserved')
  assert.equal(mintCalls, 0, 'no proxy, no mint')
})

test('a failed proxy mint leaves the original direct error intact', async () => {
  const made = []
  const spawnImpl = () => {
    const child = fakeQuickChild()
    made.push(child)
    return child
  }
  const pending = startCloudflareQuickTunnel(quickStartOptions({
    spawnImpl,
    resolveProxyImpl: () => ({ host: '127.0.0.1', port: 12450 }),
    mintImpl: async () => { throw new Error('proxy CONNECT refused: HTTP/1.1 403') },
  }))
  await waitForQuickDial(() => made.length === 1, 'the direct dial')
  made[0].stderr.write('failed to request quick Tunnel: 429 Too Many Requests\n')
  made[0].exitCode = 1
  made[0].emit('close', 1, null)
  await assert.rejects(pending, /429|exited unexpectedly/)
  assert.equal(made.length, 1, 'a failed mint does not spawn a second cloudflared')
})

test('the proxy-minted token never reaches argv, logs or the surfaced error', async () => {
  const TOKEN = 'SECRET-TOKEN-DO-NOT-LEAK'
  const made = []
  const logs = []
  const spawnImpl = (bin, args, opts) => {
    const child = fakeQuickChild()
    made.push({ child, args, opts })
    return child
  }
  const pending = startCloudflareQuickTunnel(quickStartOptions({
    spawnImpl,
    log: (line) => logs.push(line),
    resolveProxyImpl: () => ({ host: '127.0.0.1', port: 12450 }),
    mintImpl: async () => ({ token: TOKEN, hostname: 'leak-check.trycloudflare.com' }),
    tokenGraceMs: 1000,
  }))
  await waitForQuickDial(() => made.length === 1, 'the direct dial')
  made[0].child.stderr.write('failed to request quick Tunnel: 429 Too Many Requests\n')
  made[0].child.exitCode = 1
  made[0].child.emit('close', 1, null)
  await waitForQuickDial(() => made.length === 2, 'the token dial')
  // The token child even echoes the token in its own log; nothing of it may surface.
  made[1].child.stderr.write('boom token=' + TOKEN + '\n')
  made[1].child.exitCode = 1
  made[1].child.emit('close', 1, null)
  const error = await pending.then(() => null, (err) => err)
  assert.ok(error, 'the minted launch failing still rejects')
  assert.equal(error.message.includes(TOKEN), false, 'the surfaced error never carries the token')
  for (const line of logs) assert.equal(String(line).includes(TOKEN), false, 'no log line carries the token: ' + line)
  for (const entry of made) assert.equal(entry.args.join(' ').includes(TOKEN), false, 'and argv never carries it')
  assert.equal(made[1].opts.env.TUNNEL_TOKEN, TOKEN, 'the token rides TUNNEL_TOKEN only')
})

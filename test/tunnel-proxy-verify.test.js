// Proxy-aware reachability: quick tunnels must be probed through the system
// proxy on hosts whose resolver cannot reach *.trycloudflare.com directly.
// Every leg is injected here — no socket, no real network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { createProxyAwareFetch, httpGetViaProxy, openProxyConnect } from '../lib/proxy-http.mjs'
import { verifyPublicUrl, ensurePublicReachable } from '../lib/tunnel-ssh.js'
import { probeTunnelUrl } from '../lib/tunnel-liveness.js'
import { resolveProxyConfig } from '../lib/http-connect-proxy.mjs'
import { isQuickTunnelRateLimited, mintQuickTunnelViaProxy } from '../lib/tunnel.js'

const QUICK = 'https://abc-def.trycloudflare.com/'

function fakeSocket(tag) {
  return { tag, destroyed: false, destroy() { this.destroyed = true } }
}

// ---- the fetch adapter: proxy hit / fallback / unchanged paths -------------

test('a quick-tunnel GET goes through the proxy when one is configured', async () => {
  let proxyCalls = 0
  let directCalls = 0
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async (proxy, url) => {
      proxyCalls += 1
      assert.deepEqual(proxy, { host: '127.0.0.1', port: 12450 })
      assert.equal(url, QUICK)
      return { status: 200, body: '<html>ok</html>' }
    },
    directFetch: async () => { directCalls += 1; return { status: 500, text: async () => '' } }
  })
  const res = await fetchImpl(QUICK, { redirect: 'manual' })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), '<html>ok</html>')
  assert.equal(res.viaProxy, true)
  assert.equal(proxyCalls, 1)
  assert.equal(directCalls, 0, 'the direct fetch is not used when the proxy answers')
})

test('a failed proxy GET falls back to the direct fetch', async () => {
  let direct = null
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => { throw new Error('proxy CONNECT refused: HTTP/1.1 502') },
    directFetch: async (url, init) => { direct = { url, init }; return { status: 204, text: async () => '' } }
  })
  const res = await fetchImpl(QUICK, { redirect: 'manual' })
  assert.equal(res.status, 204)
  assert.equal(res.viaProxy, undefined)
  assert.equal(direct.url, QUICK)
  assert.equal(direct.init.redirect, 'manual', 'the direct fallback keeps the caller’s init')
})

test('with no proxy the quick-tunnel GET uses the direct fetch, exactly as before', async () => {
  let proxyCalls = 0
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => null,
    getViaProxy: async () => { proxyCalls += 1; throw new Error('must not run') },
    directFetch: async () => ({ status: 200, text: async () => 'direct' })
  })
  const res = await fetchImpl(QUICK)
  assert.equal(res.status, 200)
  assert.equal(proxyCalls, 0)
})

test('non-quick-tunnel hosts (serveo, api) stay direct even when a proxy exists', async () => {
  const proxied = []
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async (proxy, url) => { proxied.push(url); return { status: 200, body: '' } },
    directFetch: async () => ({ status: 200, text: async () => 'direct' })
  })
  assert.equal((await fetchImpl('https://abc.serveousercontent.com/')).status, 200)
  assert.equal((await fetchImpl('https://api.trycloudflare.com/tunnel')).status, 200)
  assert.deepEqual(proxied, [], 'serveo / the mint API are not sent through the proxy')
})

// ---- httpGetViaProxy request shape ------------------------------------------

test('httpGetViaProxy CONNECTs + TLS-upgrades + GETs the path and returns status/body', async () => {
  const calls = {}
  const result = await httpGetViaProxy({ host: '127.0.0.1', port: 12450 }, QUICK + 'some/path?x=1', {
    connect: async (proxy, host, port, opts) => {
      calls.connect = { proxy, host, port, timeoutMs: opts.timeoutMs }
      return fakeSocket('raw')
    },
    tlsConnect: async (socket, servername) => {
      calls.tls = { socket: socket.tag, servername }
      return fakeSocket('tls')
    },
    request: async (socket, req) => {
      calls.req = { socket: socket.tag, ...req }
      return { status: 200, body: 'hello' }
    },
    timeoutMs: 1234
  })
  assert.equal(calls.connect.host, 'abc-def.trycloudflare.com')
  assert.equal(calls.connect.port, 443)
  assert.equal(calls.connect.timeoutMs, 1234)
  assert.deepEqual(calls.tls, { socket: 'raw', servername: 'abc-def.trycloudflare.com' })
  assert.equal(calls.req.socket, 'tls')
  assert.equal(calls.req.method, 'GET')
  assert.equal(calls.req.path, '/some/path?x=1')
  assert.equal(calls.req.secure, true)
  assert.deepEqual(result, { status: 200, body: 'hello' })
})

// ---- verifyPublicUrl / probeTunnelUrl keep their judgement over the proxy ---

test('verifyPublicUrl accepts a 2xx answered through the proxy', async () => {
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 200, body: '<html>Pocket 首页</html>' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const result = await verifyPublicUrl(QUICK, { timeoutMs: 200, intervalMs: 10, sleepImpl: async () => {}, fetchImpl })
  assert.deepEqual(result, { url: QUICK, status: 200 })
})

test('verifyPublicUrl still fails fast on a 502 relayed through the proxy', async () => {
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 502, body: '' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  await assert.rejects(
    verifyPublicUrl(QUICK, { timeoutMs: 5000, intervalMs: 10, sleepImpl: async () => {}, fetchImpl }),
    /502/
  )
})

test('verifyPublicUrl still retries a "No tunnel here" body relayed through the proxy', async () => {
  let probes = 0
  let clock = 0
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => {
      probes += 1
      return probes === 1 ? { status: 200, body: 'No tunnel here' } : { status: 200, body: '<html>ok</html>' }
    },
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const result = await verifyPublicUrl(QUICK, {
    timeoutMs: 1000,
    intervalMs: 10,
    now: () => clock,
    sleepImpl: async (ms) => { clock += ms },
    fetchImpl
  })
  assert.equal(result.status, 200)
  assert.equal(probes, 2)
})

test('probeTunnelUrl accepts 2xx/3xx over the proxy, rejects a 530, and falls back on proxy failure', async () => {
  const ok = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 200, body: 'ok' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const consentRedirect = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 303, body: '' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const dead = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 530, body: '' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const fallback = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => { throw new Error('proxy down') },
    directFetch: async () => ({ status: 200, text: async () => 'ok' })
  })
  assert.equal(await probeTunnelUrl(QUICK, { fetchImpl: ok }), true)
  assert.equal(await probeTunnelUrl(QUICK, { fetchImpl: consentRedirect }), true, 'a 303 consent redirect means the tunnel answers')
  assert.equal(await probeTunnelUrl(QUICK, { fetchImpl: dead }), false)
  assert.equal(await probeTunnelUrl(QUICK, { fetchImpl: fallback }), true, 'proxy failure still falls back to direct')
})

test('ensurePublicReachable accepts a proxy-reachable candidate and stops an unreachable one', async () => {
  let stopped = false
  const good = { provider: 'cloudflare', url: QUICK, stop: async () => { stopped = true } }
  const fetchOk = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 200, body: '<html>ok</html>' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  const returned = await ensurePublicReachable(good, { timeoutMs: 200, intervalMs: 10, sleepImpl: async () => {}, fetchImpl: fetchOk })
  assert.equal(returned, good)
  assert.equal(stopped, false)

  let stoppedBad = false
  const bad = { provider: 'cloudflare', url: QUICK, stop: async () => { stoppedBad = true } }
  const fetchBad = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async () => ({ status: 502, body: '' }),
    directFetch: async () => { throw new Error('direct must not run') }
  })
  await assert.rejects(
    ensurePublicReachable(bad, { timeoutMs: 200, intervalMs: 10, sleepImpl: async () => {}, fetchImpl: fetchBad }),
    /502/
  )
  assert.equal(stoppedBad, true, 'an unreachable candidate is still torn down')
})

// ---- token / credential never leaks ---------------------------------------

test('proxy credentials in the proxy URL never surface in the resolved config', () => {
  const cfg = resolveProxyConfig({
    env: { HTTPS_PROXY: 'http://user:sup3r-secret-token@127.0.0.1:12450' },
    platform: 'linux'
  })
  assert.deepEqual(cfg, { host: '127.0.0.1', port: 12450, source: 'env:HTTPS_PROXY' })
  assert.equal(JSON.stringify(cfg).includes('sup3r-secret-token'), false, 'no credential in the resolved proxy')
})

test('openProxyConnect only writes host:port — no credential — into the CONNECT leg', async () => {
  const socket = new EventEmitter()
  socket.written = []
  socket.write = (chunk) => { socket.written.push(String(chunk)); return true }
  socket.destroy = () => { socket.destroyed = true }
  const connectImpl = () => {
    setImmediate(() => socket.emit('connect'))
    return socket
  }
  const pending = openProxyConnect({ host: '127.0.0.1', port: 12450 }, 'abc-def.trycloudflare.com', 443, { connectImpl, timeoutMs: 200 })
  setImmediate(() => socket.emit('data', Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n')))
  const opened = await pending
  assert.equal(opened, socket)
  const line = socket.written.join('')
  assert.match(line, /^CONNECT abc-def\.trycloudflare\.com:443 HTTP\/1\.1/)
  assert.equal(/sup3r-secret-token|authorization/i.test(line), false, 'the CONNECT request carries no credential')
})

test('the proxy GET leg is handed only the proxy host/port — never a tunnel token', async () => {
  let received = null
  const fetchImpl = createProxyAwareFetch({
    resolveProxy: () => ({ host: '127.0.0.1', port: 12450 }),
    getViaProxy: async (proxy, url) => { received = { proxy, url }; return { status: 200, body: 'ok' } },
    directFetch: async () => { throw new Error('direct must not run') }
  })
  await fetchImpl(QUICK)
  assert.deepEqual(Object.keys(received.proxy).sort(), ['host', 'port'], 'only host and port cross into the proxy leg')
  assert.equal(JSON.stringify(received).includes('token'), false)
})

// ---- direct-mint refusal detection + proxy-mint retry ----------------------

test('a direct mint the edge rejects as rate-limit HTML is recognised from the unmarshal error', () => {
  assert.equal(
    isQuickTunnelRateLimited("failed to unmarshal quick Tunnel: invalid character 'e' looking for beginning of value"),
    true,
    'the rate-limit HTML surfaces as a JSON unmarshal error in cloudflared’s tail'
  )
  assert.equal(isQuickTunnelRateLimited('failed to unmarshal quick Tunnel: invalid character'), true)
  assert.equal(isQuickTunnelRateLimited('failed to dial edge: connection refused'), false)
})

test('mint through the proxy retries a reset and then succeeds', async () => {
  let connects = 0
  const result = await mintQuickTunnelViaProxy({
    proxy: { host: '127.0.0.1', port: 12450 },
    retryDelays: [0, 0],
    sleepImpl: async () => {},
    connect: async () => {
      connects += 1
      if (connects < 3) throw new Error('read ECONNRESET')
      return fakeSocket('raw')
    },
    tlsConnect: async () => fakeSocket('tls'),
    post: async () => ({
      statusCode: 200,
      body: JSON.stringify({
        success: true,
        result: { id: 'TID', name: 'x', hostname: 'stable.trycloudflare.com', account_tag: 'ACC', secret: 'SEC' }
      })
    })
  })
  assert.equal(connects, 3, 'two resets then a good attempt, not one attempt and dead')
  assert.equal(result.hostname, 'stable.trycloudflare.com')
})

test('mint through the proxy gives up after the retry budget with the last error', async () => {
  let connects = 0
  await assert.rejects(
    mintQuickTunnelViaProxy({
      proxy: { host: '127.0.0.1', port: 12450 },
      retryDelays: [0, 0],
      sleepImpl: async () => {},
      connect: async () => {
        connects += 1
        throw new Error('read ECONNRESET')
      }
    }),
    /ECONNRESET/
  )
  assert.equal(connects, 3, 'three attempts total (two retries), then the last error surfaces')
})

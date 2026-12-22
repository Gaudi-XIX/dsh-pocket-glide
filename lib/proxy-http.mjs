// Proxy-aware HTTP helpers shared by the tunnel reachability checks.
//
// The bridge's Node global fetch resolves hostnames through the OS resolver,
// which on this kind of host cannot reach *.trycloudflare.com (ENOTFOUND) even
// though the same GET succeeds through the desktop's HTTP CONNECT proxy. Node
// fetch also ignores the HTTP(S)_PROXY environment, so reaching the quick tunnel
// through the proxy has to be done by hand: CONNECT, then TLS, then a plain
// HTTP GET. This module owns that one path and keeps every leg injectable so the
// unit suite never opens a socket.
//
// `openProxyConnect` is also the CONNECT leg the quick-tunnel mint in
// lib/tunnel.js rides; it lives here so both callers share one implementation.

import net from 'node:net'
import http from 'node:http'
import tls from 'node:tls'

import { resolveProxyConfig } from './http-connect-proxy.mjs'

// The CONNECT/TLS/request legs of one probe are bounded by this; it matches the
// quick-tunnel mint timeout (lib/tunnel.js QUICK_TUNNEL_MINT_TIMEOUT_MS = 15000).
const DEFAULT_CONNECT_TIMEOUT_MS = 15000

/**
 * Open a TCP leg through `proxy` and complete an HTTP CONNECT to `host:port`.
 * Returns the raw socket once the proxy answers 200; the caller upgrades it.
 */
export function openProxyConnect(proxy, host, port, { connectImpl = net.connect, timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = connectImpl(proxy.port, proxy.host)
    let buffer = Buffer.alloc(0)
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { socket.destroy() } catch { /* best effort */ }
      rejectPromise(error)
    }
    const timer = setTimeout(() => fail(new Error(`proxy CONNECT to ${host} timed out`)), timeoutMs)
    timer.unref?.()
    socket.once('connect', () => {
      socket.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\n\r\n')
    })
    socket.on('data', (chunk) => {
      if (settled) return
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      const head = buffer.subarray(0, end).toString()
      if (!/^HTTP\/1\.[01] 200/.test(head)) {
        fail(new Error('proxy CONNECT refused: ' + head.split('\r\n')[0].slice(0, 120)))
        return
      }
      settled = true
      clearTimeout(timer)
      socket.removeAllListeners('data')
      const rest = buffer.subarray(end + 4)
      if (rest.length) socket.unshift(rest)
      resolvePromise(socket)
    })
    socket.once('error', (error) => fail(new Error('proxy connection failed: ' + error.message)))
  })
}

function defaultTlsConnect(socket, host) {
  return new Promise((resolvePromise, rejectPromise) => {
    const secured = tls.connect({ socket, servername: host }, () => resolvePromise(secured))
    secured.once('error', rejectPromise)
  })
}

/** One HTTP GET over an already-established socket; resolves status and body. */
function getOverSocket(socket, { host, path: requestPath, timeoutMs }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const request = http.request(
      {
        host,
        path: requestPath,
        method: 'GET',
        headers: {
          Host: host,
          Accept: '*/*',
          'User-Agent': 'dsh-pocket-tunnel-verify',
          Connection: 'close',
        },
        createConnection: () => socket,
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () =>
          resolvePromise({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') })
        )
        response.on('error', rejectPromise)
      }
    )
    request.on('error', rejectPromise)
    request.setTimeout(timeoutMs, () => request.destroy(new Error('proxy HTTP GET timed out')))
    request.end()
  })
}

/**
 * GET `url` through `proxy`: CONNECT to the origin, upgrade to TLS for https,
 * then read the status line and body. Resolves `{ status, body }`. The legs are
 * injectable so tests assert the request shape without a socket.
 */
export async function httpGetViaProxy(proxy, url, {
  connect = openProxyConnect,
  tlsConnect = defaultTlsConnect,
  request = getOverSocket,
  timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
} = {}) {
  const target = new URL(url)
  const secure = target.protocol === 'https:'
  const host = target.hostname
  const port = Number(target.port) || (secure ? 443 : 80)
  const requestPath = (target.pathname || '/') + (target.search || '')

  const socket = await connect(proxy, host, port, { timeoutMs })
  let secured = socket
  try {
    if (secure) secured = await tlsConnect(socket, host)
    return await request(secured, { host, path: requestPath, method: 'GET', secure, timeoutMs })
  } finally {
    try { secured?.destroy?.() } catch { /* best effort */ }
    if (secured !== socket) {
      try { socket.destroy?.() } catch { /* best effort */ }
    }
  }
}

// Quick tunnels only ever answer on `<label>.trycloudflare.com`; api.trycloudflare.com
// is the mint endpoint, not a tunnel, and must not be treated as one.
function isQuickTunnelHost(host) {
  return /(^|\.)trycloudflare\.com$/i.test(host) && !/^api\./i.test(host)
}

/**
 * Build a fetch-compatible function that routes quick-tunnel GETs through the
 * system proxy and falls back to `directFetch` everywhere else.
 *
 * Selection is `resolveProxyConfig()` only — none of the implicit env behaviour
 * Node fetch lacks is re-introduced here. When there is no proxy, or the proxy
 * GET fails for any reason, the direct fetch runs exactly as before, so serveo /
 * localhost.run (directly reachable) keep their old behaviour untouched.
 */
export function createProxyAwareFetch({
  resolveProxy = resolveProxyConfig,
  directFetch = globalThis.fetch,
  getViaProxy = httpGetViaProxy,
  proxiedHost = isQuickTunnelHost,
} = {}) {
  return async function proxyAwareFetch(url, init) {
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      host = ''
    }
    if (host && proxiedHost(host)) {
      let proxy = null
      try {
        proxy = resolveProxy()
      } catch {
        proxy = null
      }
      if (proxy) {
        try {
          const result = await getViaProxy(proxy, url)
          return { status: result.status, text: async () => result.body ?? '', viaProxy: true }
        } catch {
          // Proxy leg failed: keep the direct fetch as the fallback path.
        }
      }
    }
    return directFetch(url, init)
  }
}

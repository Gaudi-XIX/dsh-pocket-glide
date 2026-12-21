// HTTP CONNECT ProxyCommand helper for the SSH tunnels in tunnel-ssh.js.
//
// ssh runs this file as `node http-connect-proxy.mjs <host> <port>`; it opens
// the TCP leg through an HTTP proxy (env, then the Windows system proxy,
// otherwise direct) and then pipes stdin/stdout, which is all ssh's
// ProxyCommand protocol needs. tunnel-ssh.js imports the same module to
// decide whether a ProxyCommand is needed at all.

import net from 'node:net'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Proxy keys in priority order. HTTPS_PROXY wins because the tunnel is TLS.
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'PKT_PROXY', 'pkt_proxy']

export function parseProxySpec(spec) {
  if (spec === undefined || spec === null) return null
  const text = String(spec).trim()
  if (text === '') return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const url = new URL(text)
      const fallback = url.protocol === 'https:' ? 443 : url.protocol === 'http:' ? 80 : 0
      const port = Number(url.port) || fallback
      if (url.hostname === '' || !port) return null
      return { host: url.hostname, port }
    } catch {
      return null
    }
  }
  const hostPort = /^([^:/\s]+):(\d{1,5})$/.exec(text)
  if (hostPort === null) return null
  const port = Number(hostPort[2])
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  return { host: hostPort[1], port }
}

export function parseRegistryProxyServer(value) {
  if (!value) return null
  const text = String(value).trim()
  if (text === '') return null
  if (!text.includes('=')) return parseProxySpec(text)
  const parts = {}
  for (const part of text.split(';')) {
    const at = part.indexOf('=')
    if (at === -1) continue
    parts[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim()
  }
  for (const key of ['https', 'http', 'default', 'socks']) {
    if (parts[key]) {
      const parsed = parseProxySpec(parts[key])
      if (parsed) return parsed
    }
  }
  return null
}

export function defaultReadRegistry() {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  const out = execFileSync('reg', ['query', key], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
  const enabledMatch = /ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(out)
  const serverMatch = /ProxyServer\s+REG_SZ\s+(.+)/i.exec(out)
  const enabled = enabledMatch ? Number.parseInt(enabledMatch[1], 0) !== 0 : false
  return { enabled, server: serverMatch ? serverMatch[1].trim() : '' }
}

export function resolveProxyConfig({ env = process.env, platform = process.platform, readRegistry = defaultReadRegistry } = {}) {
  for (const key of PROXY_ENV_KEYS) {
    const parsed = parseProxySpec(env?.[key])
    if (parsed) return { ...parsed, source: 'env:' + key }
  }
  if (platform === 'win32') {
    let registry = null
    try {
      registry = readRegistry()
    } catch {
      registry = null
    }
    if (registry && registry.enabled) {
      const parsed = parseRegistryProxyServer(registry.server)
      if (parsed) return { ...parsed, source: 'registry' }
    }
  }
  return null
}

// Build the string ssh receives as `-o ProxyCommand=...`. ssh tokens `%h` and
// `%p` are replaced by the target host and port; the helper paths use forward
// slashes (the shape the verified serveo probe used) and are quoted only when
// a space would otherwise split them.
export function buildProxyCommand(nodeBinary, helperPath) {
  const quote = (value) => {
    const text = String(value).replace(/\\/g, '/')
    return /[\s"]/.test(text) ? '"' + text.replace(/"/g, '\\"') + '"' : text
  }
  return quote(nodeBinary) + ' ' + quote(helperPath) + ' %h %p'
}

function runProxy(argv) {
  const host = argv[2]
  const port = Number(argv[3])
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
    process.stderr.write('usage: http-connect-proxy.mjs <host> <port>\n')
    process.exit(2)
  }
  const proxy = resolveProxyConfig()
  let socket
  if (proxy) {
    socket = net.connect(proxy.port, proxy.host)
    let buffer = Buffer.alloc(0)
    let upgraded = false
    socket.once('connect', () => {
      socket.write('CONNECT ' + host + ':' + port + ' HTTP/1.1\r\nHost: ' + host + ':' + port + '\r\n\r\n')
    })
    socket.on('data', (chunk) => {
      if (upgraded) return
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      const head = buffer.subarray(0, end).toString()
      if (!/^HTTP\/1\.[01] 200/.test(head)) {
        process.stderr.write('proxy CONNECT failed: ' + head + '\n')
        process.exit(1)
      }
      upgraded = true
      const rest = buffer.subarray(end + 4)
      if (rest.length) process.stdout.write(rest)
      process.stdin.pipe(socket)
      socket.pipe(process.stdout)
    })
    socket.on('error', (error) => {
      process.stderr.write('proxy error: ' + error.message + '\n')
      process.exit(1)
    })
  } else {
    socket = net.connect(port, host)
    socket.once('connect', () => {
      process.stdin.pipe(socket)
      socket.pipe(process.stdout)
    })
    socket.on('error', (error) => {
      process.stderr.write('connect error: ' + error.message + '\n')
      process.exit(1)
    })
  }
  process.stdin.on('error', () => {})
}

function isMainModule() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(entry).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
  } catch {
    return false
  }
}

if (isMainModule()) {
  runProxy(process.argv)
}

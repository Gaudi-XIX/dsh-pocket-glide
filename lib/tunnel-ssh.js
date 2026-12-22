// SSH reverse tunnels for the phone bridge: serveo.net and localhost.run.
//
// These are the fallback legs behind the Cloudflare quick tunnel. The ssh child
// forwards a public port 80 back to 127.0.0.1:<bridge port>; the SSH control
// channel itself can ride the local HTTP CONNECT proxy through a ProxyCommand
// helper (http-connect-proxy.mjs). The returned shape matches lib/tunnel.js:
//   { provider, url, process, stop }

import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveProxyConfig, buildProxyCommand } from './http-connect-proxy.mjs'
import { createProxyAwareFetch } from './proxy-http.mjs'

const SERVEO_URL_RE = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.serveousercontent\.com/i
const LOCALHOST_RUN_URL_RE = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.lhr\.life/i

function stripAnsi(text) {
  return String(text).replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
}

export function extractServeoUrl(text) {
  const match = SERVEO_URL_RE.exec(String(text))
  return match ? match[0] : null
}

export function extractLocalhostRunUrl(text) {
  const match = LOCALHOST_RUN_URL_RE.exec(String(text))
  return match ? match[0] : null
}

function firstExisting(files) {
  for (const file of files) {
    if (typeof file === 'string' && file !== '' && fs.existsSync(file)) return file
  }
  return null
}

function which(command) {
  try {
    const locator = process.platform === 'win32' ? 'where' : 'which'
    const out = execFileSync(locator, [command], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    const first = out.split(/\r?\n/).map((line) => line.trim()).find(Boolean)
    return first ?? null
  } catch {
    return null
  }
}

// Resolution order for ssh: explicit -> DSH_POCKET_SSH -> PATH -> the fixed
// Windows OpenSSH install. A bare 'ssh' is the last resort for a PATH-only host.
export function resolveSshBinary(explicit) {
  const direct = firstExisting([explicit, process.env.DSH_POCKET_SSH])
  if (direct) return direct
  const onPath = which('ssh')
  if (onPath) return onPath
  const system = firstExisting(['C:\\Windows\\System32\\OpenSSH\\ssh.exe'])
  return system ?? 'ssh'
}

export function resolveNodeBinary() {
  const direct = firstExisting([process.env.DSH_POCKET_NODE])
  if (direct) return direct
  const onPath = which('node')
  if (onPath) return onPath
  return 'node'
}

// Port 80 is what serveo.net and localhost.run hand a free hostname on. The
// forward target must be 127.0.0.1: a `localhost` target resolves to ::1 and the
// public URL then answers 502 (verified against serveo). ConnectTimeout and
// ServerAliveInterval are the values from that same verified probe command.
//
// localhost.run needs a forced remote TTY (`-o RequestTTY=force`) or it may not
// print the assigned https URL within the budget; that is a server-side quirk
// observed against localhost.run and it is scoped to that host only, so serveo
// keeps its existing arguments untouched.
export function buildSshArgs({ port, host, proxyCommand, platform = process.platform, requestTty }) {
  const args = [
    '-T',
    '-o', 'StrictHostKeyChecking=no',
    '-o', `UserKnownHostsFile=${platform === 'win32' ? 'NUL' : '/dev/null'}`,
    '-o', 'ConnectTimeout=15',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15',
  ]
  const wantsTty = requestTty ?? /(^|[.@])localhost\.run$/i.test(String(host))
  if (wantsTty) args.push('-o', 'RequestTTY=force')
  if (proxyCommand) args.push('-o', `ProxyCommand=${proxyCommand}`)
  args.push('-R', `80:127.0.0.1:${port}`, host)
  return args
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Kill the ssh child AND its ProxyCommand helper: on Windows `taskkill /T`
// walks the process tree, which is where the helper sits. On POSIX, SIGTERM the
// leader, then SIGKILL after a short grace.
export function terminateProcessTree(child, opts = {}) {
  if (!child) return
  const platform = opts.platform ?? process.platform
  const run = opts.run ?? ((file, args) => execFileSync(file, args, { stdio: 'ignore', windowsHide: true, timeout: 5000 }))
  const pid = typeof child.pid === 'number' ? child.pid : null
  if (platform === 'win32' && pid) {
    try { run('taskkill', ['/PID', String(pid), '/T', '/F']) } catch { /* already gone */ }
    return
  }
  try { child.kill?.('SIGTERM') } catch { /* already gone */ }
  if (pid) {
    const timer = setTimeout(() => { try { child.kill?.('SIGKILL') } catch { /* already gone */ } }, 1500)
    timer.unref?.()
  }
}

// Poll the public URL until it answers 2xx/3xx with a body other than serveo's
// "No tunnel here" page. 502 is the deterministic wrong-target signature
// (localhost -> ::1), so it fails the provider immediately instead of burning the
// whole budget. The budget mirrors startCloudflareQuickTunnel's 30 s default.
export async function verifyPublicUrl(url, opts = {}) {
  // Default to the proxy-aware fetch: on hosts whose resolver cannot reach
  // *.trycloudflare.com directly, the quick tunnel is only visible through the
  // system proxy. Injected fetchImpl (tests) still wins, and non-quick-tunnel
  // hosts fall straight through to the direct fetch.
  const fetchImpl = opts.fetchImpl ?? createProxyAwareFetch()
  const timeoutMs = opts.timeoutMs ?? 30000
  const intervalMs = opts.intervalMs ?? 1000
  const now = opts.now ?? Date.now
  const sleepImpl = opts.sleepImpl ?? sleep
  const deadline = now() + timeoutMs
  let last = 'no probe attempted'
  while (now() < deadline) {
    try {
      const response = await fetchImpl(url, { redirect: 'manual' })
      last = 'status=' + response.status
      if (response.status === 502) {
        const error = new Error('public probe returned 502 for ' + url)
        error.fatal = true
        throw error
      }
      if (response.status >= 200 && response.status < 400) {
        let body = ''
        try { body = await response.text() } catch { body = '' }
        if (!/No tunnel here/i.test(body)) return { url, status: response.status }
        last = 'body="No tunnel here"'
      }
    } catch (error) {
      if (error?.fatal) throw error
      last = 'error: ' + (error instanceof Error ? error.message : String(error))
    }
    if (now() >= deadline) break
    await sleepImpl(intervalMs)
  }
  const error = new Error('public URL not reachable within ' + Math.round(timeoutMs / 1000) + 's (' + last + ')')
  error.code = 'tunnel/verify-timeout'
  throw error
}

// A just-started instance is only a candidate until its public URL actually
// answers. cloudflared has printed a hostname it never served before, so the
// caller verifies here and, on any failure, tears the candidate down before the
// provider chain moves on — a dead URL must never be handed to the phone.
export async function ensurePublicReachable(instance, options = {}) {
  if (!instance || typeof instance.url !== 'string' || instance.url.length === 0) return instance
  try {
    await verifyPublicUrl(instance.url, options)
    return instance
  } catch (error) {
    try {
      await instance.stop?.()
    } catch {
      // already gone; the verification error is the one worth reporting
    }
    throw error
  }
}
export function startSshTunnel(options = {}) {
  const {
    provider,
    host,
    port,
    log,
    sshPath,
    resolveSsh = resolveSshBinary,
    resolveProxy,
    env,
    nodeBinary,
    helperPath,
    proxyCommand,
    spawnImpl = spawn,
    timeoutMs = 30000,
    extract,
    verify = true,
    fetchImpl,
    verifyTimeoutMs = 30000,
    verifyIntervalMs = 1000,
    sleepImpl = sleep,
    killTree,
    now,
  } = options

  const readUrl = extract ?? (() => null)
  const kill = killTree ?? ((child) => terminateProcessTree(child))
  const ssh = resolveSsh(sshPath)
  let command = proxyCommand
  if (command === undefined) {
    const resolve = resolveProxy ?? (() => resolveProxyConfig({ env }))
    const proxy = resolve()
    command = proxy ? buildProxyCommand(nodeBinary ?? resolveNodeBinary(), helperPath ?? defaultHelperPath()) : null
  }
  const args = buildSshArgs({ port, host, proxyCommand: command })
  const spawnOptions = { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  if (env) spawnOptions.env = env
  const child = spawnImpl(ssh, args, spawnOptions)

  return new Promise((resolve, reject) => {
    let settled = false
    let urlFound = false
    let output = ''
    let timer

    const detach = () => {
      child.stdout?.off('data', onData)
      child.stderr?.off('data', onData)
      child.stdout?.resume?.()
      child.stderr?.resume?.()
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      detach()
      try { kill(child) } catch { /* already gone */ }
      reject(error)
    }
    const succeed = async (url) => {
      if (settled) return
      if (verify) {
        clearTimeout(timer)
        detach()
        try {
          await verifyPublicUrl(url, { fetchImpl, timeoutMs: verifyTimeoutMs, intervalMs: verifyIntervalMs, sleepImpl, now })
        } catch (error) {
          fail(error)
          return
        }
      }
      if (settled) return
      settled = true
      clearTimeout(timer)
      detach()
      log?.(`[${provider}] Tunnel online: ${url}`)
      resolve({
        provider,
        url,
        process: child,
        stop: async () => { await kill(child) },
      })
    }
    const onData = (chunk) => {
      if (settled || urlFound) return
      output = (output + chunk.toString()).slice(-16384)
      const url = readUrl(stripAnsi(output))
      if (!url) return
      urlFound = true
      void succeed(url)
    }

    timer = setTimeout(() => {
      if (settled || urlFound) return
      const tail = lastOutputLine(output)
      fail(new Error(`${provider} ssh tunnel timed out after ${Math.round(timeoutMs / 1000)}s${tail ? ': ' + tail : ''}`))
    }, timeoutMs)

    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('error', (error) => {
      fail(new Error(`${provider} ssh failed to start: ${error instanceof Error ? error.message : String(error)}`))
    })
    child.once('close', (code, signal) => {
      if (settled) return
      const tail = lastOutputLine(output)
      if (urlFound) {
        fail(new Error(`${provider} ssh exited during URL verification (code ${code}, signal ${signal})`))
        return
      }
      fail(new Error(`${provider} ssh exited with code ${code}, signal ${signal}${tail ? ': ' + tail : ''}`))
    })
  })
}

function lastOutputLine(output) {
  const lines = stripAnsi(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return (lines.at(-1) ?? '').slice(0, 300)
}

function defaultHelperPath() {
  return fileURLToPath(new URL('./http-connect-proxy.mjs', import.meta.url))
}

export function startServeoTunnel(options = {}) {
  return startSshTunnel({ ...options, provider: 'serveo', host: 'serveo.net', extract: extractServeoUrl })
}

export function startLocalhostRunTunnel(options = {}) {
  // localhost.run's free tier hands out a URL to an identified SSH login; a bare
  // anonymous login prints the welcome banner but never assigns a tunnel (probed
  // 2026-12-22: anonymous timed out at 90 s, `<login>@localhost.run` answered in
  // seconds). `options.host` may carry that login target; otherwise the operator
  // supplies it through DSH_POCKET_LOCALHOST_RUN_HOST, and a plain
  // `localhost.run` is the last resort.
  const target =
    (typeof options.host === 'string' && options.host !== '' ? options.host : undefined) ??
    (process.env.DSH_POCKET_LOCALHOST_RUN_HOST || undefined) ??
    'localhost.run'
  return startSshTunnel({
    // localhost.run can take a while to print its URL; the 30 s serveo budget is
    // not enough. 90 s is within the 90–120 s window specified for this fix.
    timeoutMs: 90000,
    ...options,
    provider: 'localhost.run',
    host: target,
    extract: extractLocalhostRunUrl
  })
}

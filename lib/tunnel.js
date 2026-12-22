/**
 * Cloudflare quick tunnel manager for the phone bridge.
 *
 * A quick tunnel (`cloudflared tunnel --url http://127.0.0.1:<port>`) mints a
 * random `*.trycloudflare.com` hostname on every start and prints it on
 * stdout/stderr. That randomness is why the pairing QR has to be re-issued
 * each time the tunnel starts — the same trade-off the original DSH Desktop
 * bridge accepted (the earlier mobile-v3 bridge notes).
 *
 * Ported from the remote composer's extracted `startCloudflareQuickTunnel.js`
 * (2026-09-29), minus the Pinggy SSH fallback
 * (dropped for the minimal loop; can be re-added from the same file later).
 */

import { spawn, execFile } from 'node:child_process'
import { Buffer } from 'node:buffer'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import fs from 'node:fs'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { homedir, tmpdir } from 'node:os'
import { dshHomeOverridden, pocketDataDir } from './constants.js'
import { resolveProxyConfig } from './http-connect-proxy.mjs'

/**
 * `https://<label>.trycloudflare.com`, the only host shape quick tunnels mint.
 * `api.trycloudflare.com` is excluded on purpose: cloudflared prints it in its
 * own error text, and reading it as the tunnel URL hands the phone a hostname
 * that answers — but with the API, not with this bridge.
 */
const TRYCLOUDFLARE_RE = /https:\/\/(?!api\.)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.trycloudflare\.com/gi

/** Pull the first trycloudflare URL out of a chunk of cloudflared log text. */
export function extractTryCloudflareUrl(text) {
  for (const match of String(text).matchAll(TRYCLOUDFLARE_RE)) return match[0]
  return null
}

/** Strip ANSI escapes so the URL regex sees clean text. */
function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
}

/**
 * The proxy variables cloudflared honours, spelled out rather than matched by
 * suffix: a bare `/_proxy$/i` also eats `NODE_USE_ENV_PROXY`, which belongs to
 * Node and has to survive. Ten keys, either case, `NO_PROXY` included — that
 * one is only meaningful next to a proxy this child must not use at all.
 */
const PROXY_ENV_KEY_RE = /^(?:https?|all|ftp|no)_proxy$/i

/**
 * The environment cloudflared is spawned with.
 *
 * cloudflared has to reach the Cloudflare edge itself. When the desktop shell
 * exports a proxy (Clash, Fiddler, a corporate MITM) the child inherits it and
 * dials the proxy instead of the edge; the quick tunnel then dies while the
 * child keeps printing a hostname it never serves, so the failure surfaces as
 * "the page never loads" rather than as an error. Stripping the variables is
 * the whole fix. `NO_PROXY` goes too: it is only meaningful next to a proxy
 * this child should not be using at all.
 *
 * For cloudflared only, never for a Node child: it strips every proxy key,
 * including `NODE_USE_ENV_PROXY`, which Node itself reads.
 *
 * @param {NodeJS.ProcessEnv} [base]
 */
export function buildCloudflaredEnv(base = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(base ?? {})) {
    if (value === undefined) continue
    if (PROXY_ENV_KEY_RE.test(key)) continue
    env[key] = value
  }
  return env
}

/**
 * `--protocol` for the quick tunnel. Defaults to `http2` on purpose: QUIC is
 * the first thing a TUN-mode proxy (Clash fake-ip) or a corporate firewall
 * eats, and a blackholed QUIC leg still lets cloudflared print a URL — the
 * tunnel looks up while the page never loads. `auto` and `quic` stay reachable
 * through the env for a machine that measured otherwise. Read once at module
 * load, so switching it needs a bridge restart — a page reload does nothing.
 */
const QUICK_TUNNEL_PROTOCOL = ['auto', 'http2', 'quic'].includes(
  String(process.env.DSH_POCKET_TUNNEL_PROTOCOL ?? ''),
)
  ? String(process.env.DSH_POCKET_TUNNEL_PROTOCOL)
  : 'http2'

/** True when the path exists and is a regular file (not a directory, not a shim). */
function isExecutableFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * Land `from` as `to` even when the two sit on different volumes.
 *
 * `fs.renameSync` is rename(2): same-mount only. The download workdir is
 * `os.tmpdir()` (the system temp volume) while the cache lives under the data
 * root, so on a machine whose temp and data roots are different volumes every
 * landing rename throws `EXDEV: cross-device link not permitted` and the just
 * verified 55 MB binary is discarded — `ensureCloudflared()` then re-downloads
 * it on the next tunnel start, for ever. `migrateLegacyCloudflaredCache()`
 * above has always tolerated that same error with a bare `catch`; this is the
 * same situation one level down, so it gets the copy fallback instead of a
 * silent give-up.
 *
 * The copy lands on `<to>.part` first: a copy that dies halfway must never
 * leave a truncated file under the name `findCachedBinary()` looks for (it
 * matches the exact cached name, so `.part` is invisible to it).
 * @param {string} from
 * @param {string} to
 * @returns {string} `to`
 */
function moveFileAcrossDevices(from, to) {
  const staged = `${to}.part`
  try {
    try {
      fs.renameSync(from, to)
      return to
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error
    }
    // Different volumes: copy (libuv carries the source mode across) then unlink.
    fs.rmSync(staged, { force: true })
    fs.copyFileSync(from, staged)
    fs.renameSync(staged, to)
    fs.rmSync(from, { force: true })
    return to
  } catch (error) {
    try { fs.rmSync(staged, { force: true }) } catch { /* best effort */ }
    throw error
  }
}

/** Last non-empty line of the tail of a buffer, for error messages. */
function lastOutputLine(output) {
  const lines = stripAnsi(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  return (lines.at(-1) ?? '').slice(0, 300)
}

const HEALTH_PROBE_TIMEOUT_MS = 5000

/**
 * Default health probe: run `candidate --version` with a hard 5 s cap. Returns
 * true only when the process started AND exited 0. Never throws.
 * @param {string} candidate
 * @returns {Promise<boolean>}
 */
function probeBinaryVersion(candidate) {
  return new Promise((resolve) => {
    try {
      // On Windows `execFile` can throw SYNCHRONOUSLY for a file that is not a
      // valid image (that is the exact shape of a truncated/garbage candidate),
      // so the try/catch is load-bearing — without it the probe would reject and
      // take the whole resolver down instead of reporting "does not run".
      execFile(candidate, ['--version'], { windowsHide: true, timeout: HEALTH_PROBE_TIMEOUT_MS }, (error) => {
        resolve(error === null)
      })
    } catch {
      resolve(false)
    }
  })
}

/**
 * The failures a fresh token is the only cure for.
 *
 * Everything else cloudflared can meet — a busy port, a flaky DNS answer, an
 * edge 5xx, a mint response that was not JSON at all — is worth another dial.
 * These four mean the credential itself was refused, so retrying buys nothing
 * but a longer outage; the bridge asks the reader for a new token instead.
 * Tested case by case because the cost of a false positive is "the app demands
 * a token it already has".
 *
 * `failed to unmarshal quick Tunnel` was a fifth member and does not belong
 * here: Go's `encoding/json` reports that when the body of the
 * `https://api.trycloudflare.com/tunnel` response does not begin with a JSON
 * value (the `invalid character 'e' looking for beginning of value` the reader
 * saw is that first byte being read as a value). A refused credential still
 * comes back as JSON, so it fails on status and never on decoding; and a quick
 * tunnel is spawned without any token to replace (see the quick branch's env
 * below), so demanding one is never the cure on this leg. That failure now
 * lives in QUICK_TUNNEL_START_RETRYABLE_FAILURES.
 */
const FATAL_CLOUDFLARED_PATTERNS = [
  /invalid tunnel secret/i,
  /invalid token/i,
  /401 unauthorized/i,
  /not a valid tunnel/i,
]

/** @param {string} text cloudflared's own output tail. */
export function isFatalCloudflaredError(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  return FATAL_CLOUDFLARED_PATTERNS.some((pattern) => pattern.test(text))
}

/** Stamp a rejection the caller can branch on without re-reading the log tail. */
function tagFatalTunnelError(error, output) {
  if (isFatalCloudflaredError(output)) {
    error.fatal = true
    error.code = 'tunnel/fatal'
  }
  return error
}

/**
 * How long to wait before each re-dial of the mint leg: two retries, three
 * attempts in total.
 *
 * Both rungs are lifted from the ladder this plugin already ships for the same
 * cloudflared child (`TUNNEL_AUTO_REVIVE_BACKOFF_MS` in `lib/constants.js:406`,
 * its first two rungs) instead of being measured here — the window they have to
 * fit is seconds, not minutes: four rapid mint calls drew a `429` and the same
 * call answered `200` fourteen seconds later (LEAD probe 2026-12-14
 * 01:14–01:19). The 30 s third rung stays out on purpose: behind a button it
 * would mean a 40 s wait. The count of 3 is `TUNNEL_AUTO_REVIVE_MAX`
 * (`lib/constants.js:405`), an existing bounded upper bound — bounded is the
 * requirement, because an unbounded ladder against a broken upstream only keeps
 * a spinner turning. Reused product values, not a measured optimum.
 */
const QUICK_TUNNEL_START_RETRY_DELAYS_MS = Object.freeze([2000, 8000])

/** Wait before the next dial of the mint leg; never throws. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The quick-tunnel mint leg's own failures.
 *
 * All three are printed around the `https://api.trycloudflare.com` call, and
 * each occurs exactly once in the pinned
 * `cloudflared-2026.8.2-win32-x64.exe` — `failed to request quick Tunnel`
 * @16222188, `Create Tunnel API call failed` @16214057, the decode failure
 * @16235710, with the endpoint literal @16213978 (offsets are read back by
 * `tests/probe-cloudflared-strings.mjs` in the change that added this block).
 * Each one means the request for a hostname did not come back usable, which is
 * worth exactly one more dial.
 */
const QUICK_TUNNEL_START_RETRYABLE_FAILURES = Object.freeze([
  Object.freeze({ pattern: /failed to unmarshal/i, reason: 'unmarshal' }),
  Object.freeze({ pattern: /failed to request quick Tunnel/i, reason: 'mint-request' }),
  Object.freeze({ pattern: /Create Tunnel API call failed/i, reason: 'mint-api' }),
])

/** The record for this tail, or null when it is not a mint-leg failure. */
function quickTunnelStartRetryRecord(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  return QUICK_TUNNEL_START_RETRYABLE_FAILURES.find((failure) => failure.pattern.test(text)) ?? null
}

/**
 * Only the mint leg's failures are worth re-dialling. A refused credential
 * (fatal, above), a spawn error (no tail at all) and a bare edge dial failure
 * never match, so nothing else picks up a retry by accident.
 * @param {string} text cloudflared's own output tail.
 */
export function isRetryableQuickTunnelStartError(text) {
  return quickTunnelStartRetryRecord(text) !== null
}

// ---------------------------------------------------------------------------
// Minting the quick-tunnel token through the system proxy.
//
// A direct `cloudflared tunnel --url` mints its hostname with the Cloudflare API
// from this machine's own egress IP, and that IP is rate limited (429 / error
// 1015) often enough to make the quick tunnel unusable. The same POST answers
// 200 when it leaves through the desktop's proxy, so the cure is to mint the
// hostname ourselves through that proxy and hand cloudflared the token: it then
// only has to dial the edge, which it does directly.
// ---------------------------------------------------------------------------

const QUICK_TUNNEL_MINT_HOST = 'api.trycloudflare.com'
const QUICK_TUNNEL_MINT_PORT = 443
const QUICK_TUNNEL_MINT_PATH = '/tunnel'
const QUICK_TUNNEL_MINT_TIMEOUT_MS = 15000

/**
 * A rate-limited direct mint is what the proxy path cures. `429` is matched with
 * word boundaries so a port or a byte count cannot trip it; `1015` is Cloudflare's
 * own error code and needs no boundary.
 * @param {string} text cloudflared's own output tail.
 */
export function isQuickTunnelRateLimited(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  return /\b429\b|1015|too many requests/i.test(text)
}

/**
 * `/tunnel` answers with `{ success, result: { id, name, hostname, account_tag,
 * secret } }`. cloudflared wants the three credential fields as a base64 JSON
 * token; the `{ a, t, s }` key order is what its own mint emits.
 * @param {{account_tag?:string, id?:string, secret?:string}} result
 */
export function buildQuickTunnelToken(result) {
  const accountTag = result?.account_tag
  const id = result?.id
  const secret = result?.secret
  if (![accountTag, id, secret].every((value) => typeof value === 'string' && value.length > 0)) {
    throw new Error('Cloudflare quick tunnel mint response is missing account_tag/id/secret')
  }
  return Buffer.from(JSON.stringify({ a: accountTag, t: id, s: secret }), 'utf8').toString('base64')
}

/**
 * Parse a `/tunnel` body into `{ token, hostname }`. The body carries the secret,
 * so a parse failure never echoes it.
 * @param {string} body
 */
export function parseQuickTunnelMintResponse(body) {
  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new Error('Cloudflare quick tunnel mint returned a non-JSON body')
  }
  if (!parsed || parsed.success !== true || !parsed.result) {
    throw new Error('Cloudflare quick tunnel mint did not report success')
  }
  const hostname = parsed.result.hostname
  if (typeof hostname !== 'string' || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(hostname)) {
    throw new Error('Cloudflare quick tunnel mint returned no usable hostname')
  }
  return { token: buildQuickTunnelToken(parsed.result), hostname }
}

/**
 * Open a TCP leg through `proxy` and complete an HTTP CONNECT to `host:port`.
 * Returns the raw socket once the proxy answers 200; the caller upgrades it.
 */
function openProxyConnect(proxy, host, port, { connectImpl = net.connect, timeoutMs = QUICK_TUNNEL_MINT_TIMEOUT_MS } = {}) {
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

/** One HTTP/1.1 POST over an already-secured TLS socket; resolves status and body. */
function postJsonOverTls(tlsSocket, { host, path: requestPath, body }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const request = http.request(
      {
        host,
        port: QUICK_TUNNEL_MINT_PORT,
        path: requestPath,
        method: 'POST',
        headers: {
          Host: host,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Accept: 'application/json',
          'User-Agent': 'dsh-pocket-quick-tunnel',
        },
        createConnection: () => tlsSocket,
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolvePromise({ statusCode: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    request.on('error', rejectPromise)
    request.setTimeout(QUICK_TUNNEL_MINT_TIMEOUT_MS, () => request.destroy(new Error('Cloudflare quick tunnel mint timed out')))
    request.end(body)
  })
}

/**
 * Mint a quick tunnel through `proxy` and return `{ token, hostname }`.
 *
 * The CONNECT, TLS and POST legs are injectable so the unit suite can assert the
 * request shape and the token construction without opening a socket.
 */
export async function mintQuickTunnelViaProxy({
  proxy,
  connect = openProxyConnect,
  tlsConnect = (socket, host) =>
    new Promise((resolvePromise, rejectPromise) => {
      const secured = tls.connect({ socket, servername: host }, () => resolvePromise(secured))
      secured.once('error', rejectPromise)
    }),
  post = postJsonOverTls,
  timeoutMs = QUICK_TUNNEL_MINT_TIMEOUT_MS,
} = {}) {
  if (!proxy || typeof proxy.host !== 'string' || !Number.isInteger(proxy.port)) {
    throw new Error('a proxy is required to mint a quick tunnel')
  }
  const socket = await connect(proxy, QUICK_TUNNEL_MINT_HOST, QUICK_TUNNEL_MINT_PORT, { timeoutMs })
  let secured = null
  try {
    secured = await tlsConnect(socket, QUICK_TUNNEL_MINT_HOST)
    const response = await post(secured, {
      host: QUICK_TUNNEL_MINT_HOST,
      port: QUICK_TUNNEL_MINT_PORT,
      path: QUICK_TUNNEL_MINT_PATH,
      method: 'POST',
      body: '',
    })
    if (response.statusCode !== 200) {
      throw new Error('Cloudflare quick tunnel mint failed: HTTP ' + response.statusCode)
    }
    return parseQuickTunnelMintResponse(response.body)
  } finally {
    try { secured?.destroy?.() } catch { /* best effort */ }
    try { socket.destroy?.() } catch { /* best effort */ }
  }
}

/**
 * The one quick tunnel this process currently has running.
 *
 * Two starts used to leave two carriers racing over the same local port, and
 * the first one kept the URL the phone was holding — a dead URL wearing a live
 * entry. A new quick start terminates the carrier it replaces, so there is
 * never more than one live handle.
 */
let liveQuickChild = null

/** SIGTERM then SIGKILL after a grace period; never throws. */
function terminateChildProcess(child, graceMs = 2000) {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill('SIGTERM')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, graceMs).unref?.()
  } catch {
    /* already gone */
  }
}

/**
 * Resolve the cloudflared binary.
 *
 * The cloudflared npm package is not a dependency of this plugin, so no
 * package-relative probing happens here — the chain is:
 *
 *   1. the caller-supplied binaryPath
 *   2. DSH_POCKET_CLOUDFLARED (this plugin's own override; the legacy
 *      DSH_PHONE_NATIVE_CLOUDFLARED name is still read as a fallback)
 *   3. CLOUDFLARED_BIN
 *   4. <plugin root>/vendor/cloudflared(.exe) — a vendored copy, deterministic
 *   5. "cloudflared" — a bare command name; PATH lookup and, failing that, the
 *      lazy pinned-binary downloader (see ensureCloudflared)
 *
 * @param {string} [binaryPath]
 * @returns {string} an executable path or a bare command name for PATH lookup
 */
/**
 * The vendored copy the resolver probes last: `<plugin root>/vendor/cloudflared(.exe)`.
 * Named so the R-T2 health gate can tell a VENDORED hit (a file a download or a
 * half-finished fetch script may have left behind in a bad state) from an
 * explicit operator override, which is trusted as given.
 * @returns {string}
 */
function vendoredBinaryPath() {
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
  // lib/ -> ../vendor/, so it also survives the plugin being installed elsewhere.
  return fileURLToPath(new URL(`../vendor/${exe}`, import.meta.url))
}

export function resolveCloudflared(binaryPath) {
  const candidates = [
    binaryPath,
    process.env.DSH_POCKET_CLOUDFLARED,
    process.env.DSH_PHONE_NATIVE_CLOUDFLARED,
    process.env.CLOUDFLARED_BIN,
    // Vendored next to this package — see vendoredBinaryPath().
    vendoredBinaryPath(),
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0 && isExecutableFile(candidate)) {
      return candidate
    }
  }
  return 'cloudflared'
}

/**
 * Pinned cloudflared release for lazy download.
 * SHA-256 digests are the GitHub assets-API values (from dsh-remote-tunnel-easy).
 */
const CLOUDFLARED_VERSION = '2026.8.2'
const DOWNLOAD_BASE = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}`
const ASSETS = {
  'win32-x64': { file: 'cloudflared-windows-amd64.exe', sha256: 'c29eee2b121f5436a642eed69fd9767da7e7b8c510fa50aaa130337f931357b5' },
  'win32-ia32': { file: 'cloudflared-windows-386.exe', sha256: '6acb072357618fa16c53c43e05438ed728aacd47119f1c6c3aa1a668c3299b43' },
  'darwin-x64': { file: 'cloudflared-darwin-amd64.tgz', archive: true, sha256: 'f1727723c586500e2092368ae21871b3df7ddfd2cb097f22d81bee4a9c458bb4' },
  'darwin-arm64': { file: 'cloudflared-darwin-arm64.tgz', archive: true, sha256: '9042c2c5d8b2de78e60f313d5fb31b6c5c1cebde787a3caf1f2c9588084ac442' },
  'linux-x64': { file: 'cloudflared-linux-amd64', sha256: 'fcfb02b575a52ca1af2e3267af4e1517bcdeb30ac48c834c69abaed3c0576ad2' },
  'linux-arm64': { file: 'cloudflared-linux-arm64', sha256: '7747d94570fb390cf47dcb4f9555c193c6355cda9793f0d878d9049e5d6a7790' },
}

function platformKey() {
  if (process.platform === 'win32' && (process.arch === 'x64' || process.arch === 'ia32')) return `win32-${process.arch}`
  if (process.platform === 'darwin' && (process.arch === 'x64' || process.arch === 'arm64')) return `darwin-${process.arch}`
  if (process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')) return `linux-${process.arch}`
  return null
}

/** Base dir of the legacy plugin's cloudflared cache; used only for migration. */
function legacyCloudflaredCacheDir() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local')
    return path.join(base, 'dsh-phone-native', 'cloudflared')
  }
  const base = process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache')
  return path.join(base, 'dsh-phone-native', 'cloudflared')
}

/**
 * Where this plugin's cloudflared cache lived before the data root was unified
 * (R12/Q8): `%LOCALAPPDATA%\dsh-pocket\cloudflared` on Windows, the XDG cache
 * elsewhere. Read-only compatibility — the 50+ MB pinned binary already sitting
 * there must not be re-downloaded just because the write target moved.
 * The `dsh-pocket` literal is the legacy directory itself (the package is now
 * `dsh-pocket-glide`); renaming it here would orphan that binary.
 * @returns {string}
 */
function preUnificationCacheDir() {
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local')
    return path.join(base, 'dsh-pocket', 'cloudflared')
  }
  const base = process.env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache')
  return path.join(base, 'dsh-pocket', 'cloudflared')
}

/**
 * One-time best-effort migration of the legacy dsh-phone-native cloudflared
 * cache into the pre-unification `dsh-pocket` cache dir. Runs only when the new
 * dir is missing or empty and the old dir exists. Never throws.
 *
 * Skipped entirely while `DSH_HOME` is set: that is an isolated run, and a
 * migration RENAMES files out of the machine's real cache directory. Under an
 * override the older caches are still read (see `cloudflaredCacheCandidates`)
 * — just never moved.
 */
function migrateLegacyCloudflaredCache(newDir) {
  if (dshHomeOverridden()) return
  try {
    const oldDir = legacyCloudflaredCacheDir()
    if (!fs.existsSync(oldDir)) return
    let newIsEmpty = true
    try {
      newIsEmpty = fs.readdirSync(newDir).length === 0
    } catch {
      newIsEmpty = true
    }
    if (!newIsEmpty) return
    fs.mkdirSync(newDir, { recursive: true })
    for (const entry of fs.readdirSync(oldDir)) {
      try {
        fs.renameSync(path.join(oldDir, entry), path.join(newDir, entry))
      } catch {
        /* cross-device or locked entry — leave it in the legacy dir */
      }
    }
  } catch {
    /* migration is best effort */
  }
}

/**
 * The cache directory this plugin WRITES to.
 *
 * `DSH_HOME` in force → the unified root, so an isolated run (a debug clone, an
 * automated check) downloads inside its own tree instead of into the machine's
 * (R12/Q8).
 * No override → exactly where it always was, `%LOCALAPPDATA%\dsh-pocket\cloudflared`
 * on Windows. The pinned binary already sitting there is 55 MB; changing the
 * default write target would either re-download it or move the user's file, and
 * neither is what this item asked for. The unified root is still searched (see
 * `cloudflaredCacheCandidates`), so a machine that once ran under an override
 * finds its own binary either way.
 * @returns {string}
 */
function cloudflaredCacheDir() {
  const dir = dshHomeOverridden() ? pocketDataDir('cloudflared') : preUnificationCacheDir()
  migrateLegacyCloudflaredCache(dir)
  return dir
}

/**
 * Every cache directory a pinned binary may be picked up FROM, in priority
 * order. Reads only; the download target stays `cloudflaredCacheDir()`. Under an
 * override the isolated tree is the whole world, so an isolated run can never
 * consume — let alone rename — the machine's cache.
 * @returns {string[]}
 */
function cloudflaredCacheCandidates() {
  const primary = cloudflaredCacheDir()
  if (dshHomeOverridden()) return [primary]
  const seen = [primary]
  for (const other of [pocketDataDir('cloudflared'), legacyCloudflaredCacheDir()]) {
    if (other !== primary && !seen.includes(other)) seen.push(other)
  }
  return seen
}

function cachedBinaryName(key) {
  const ext = process.platform === 'win32' ? '.exe' : ''
  return `cloudflared-${CLOUDFLARED_VERSION}-${key}${ext}`
}

function cachedBinaryPath(key) {
  return path.join(cloudflaredCacheDir(), cachedBinaryName(key))
}

/**
 * A already-downloaded, already-verified binary for this pinned version,
 * wherever in the cache chain it is. `null` when none exists yet.
 * @param {string} key
 * @returns {string | null}
 */
function findCachedBinary(key) {
  const name = cachedBinaryName(key)
  for (const dir of cloudflaredCacheCandidates()) {
    const candidate = path.join(dir, name)
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}

function probePathForCloudflared() {
  return new Promise((resolve) => {
    execFile('cloudflared', ['--version'], { windowsHide: true, timeout: 8000 }, (error) => {
      resolve(error === null ? 'cloudflared' : undefined)
    })
  })
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

const DOWNLOAD_TIMEOUT_MS = 120000
const DOWNLOAD_MAX_BYTES = 60_000_000

/**
 * Download `url` to `dest` with a hard timeout and a max-size guard.
 * Aborts and removes the partial file on any failure.
 */
async function downloadCloudflaredBinary(url, dest, hooks = {}) {
  const {
    fetchImpl = (requestUrl, init) => fetch(requestUrl, init),
    timeoutMs = DOWNLOAD_TIMEOUT_MS,
    maxBytes = DOWNLOAD_MAX_BYTES,
  } = hooks
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`cloudflared download failed: HTTP ${response.status}`)
    if (!response.body) throw new Error('cloudflared download failed: empty response body')
    await new Promise((resolve, reject) => {
      let bytes = 0
      const sink = fs.createWriteStream(dest)
      const source = Readable.fromWeb(response.body)
      source.on('data', (chunk) => {
        bytes += chunk.length
        if (bytes > maxBytes) {
          source.destroy()
          sink.destroy()
          reject(new Error(`cloudflared download exceeded ${maxBytes} bytes`))
        }
      })
      source.pipe(sink)
      sink.on('finish', resolve)
      sink.on('error', reject)
      source.on('error', reject)
    })
  } catch (error) {
    try { fs.rmSync(dest, { force: true }) } catch { /* nothing written yet */ }
    throw error
  }
}

/** Extract a darwin .tgz asset into workDir using the system tar (ships with macOS). */
function extractCloudflaredArchive(tmpAsset, workDir) {
  return new Promise((resolve, reject) => {
    // A `C:\…` argument reaches GNU tar (Git for Windows ships one on PATH) as a
    // remote host spec, and the extraction dies with "Cannot connect to C: resolve
    // failed" instead of unpacking. Two Windows-proof habits: hand tar relative
    // paths from a cwd, and read the archive on stdin so no archive path is ever
    // parsed as a host either.
    const cwd = path.dirname(workDir)
    const relative = path.basename(workDir)
    const child = execFile('tar', ['-xzf', '-', '-C', relative], { cwd, windowsHide: true, timeout: 60000 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr ?? error.message).trim().slice(-300)
        reject(new Error(`cloudflared archive extraction failed: ${detail || error.message}`))
        return
      }
      resolve()
    })
    const source = fs.createReadStream(tmpAsset)
    source.on('error', (error) => {
      child.kill()
      reject(error)
    })
    source.pipe(child.stdin)
  })
}

/** Recursively find the extracted `cloudflared` binary inside dir. */
function findExtractedBinary(dir, binaryName) {
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && entry.name === binaryName) {
        return full
      }
    }
  }
  return null
}

/**
 * Async cloudflared resolver with lazy download.
 *
 * Step 1: synchronous resolution (binaryPath, env overrides, vendor dir) via
 *         resolveCloudflared().
 * Step 2: probe PATH with --version.
 * Step 3: download the pinned official binary (2026.8.2) with SHA-256
 *         verification; on darwin the asset is a .tgz that gets extracted
 *         with the system tar; cache the result under the user cache dir.
 *
 * The download happens lazily at tunnel start — never at install time — so the
 * package stays installable without build approval (no postinstall).
 *
 * The optional `hooks` argument exists for test injection (fetchImpl,
 * pathProbe, versionProbe, asset, downloadTimeoutMs, downloadMaxBytes).
 *
 * @param {string} [binaryPath]
 * @param {(msg: string) => void} [onProgress]
 * @param {{fetchImpl?: Function, pathProbe?: Function, versionProbe?: (candidate: string) => Promise<boolean>, asset?: object, downloadTimeoutMs?: number, downloadMaxBytes?: number}} [hooks]
 * @returns {Promise<string>} executable path
 */
export async function ensureCloudflared(binaryPath, onProgress = () => {}, hooks = {}) {
  const {
    fetchImpl,
    pathProbe = probePathForCloudflared,
    versionProbe = probeBinaryVersion,
    asset: assetOverride,
    downloadTimeoutMs,
    downloadMaxBytes,
  } = hooks

  const resolved = resolveCloudflared(binaryPath)
  if (resolved !== 'cloudflared') {
    // R-T2: an operator override (binaryPath / DSH_POCKET_CLOUDFLARED / …) is
    // trusted as given — it is a deliberate out-of-band choice, and probing it
    // would be second-guessing that operator (a wrapper script would even read
    // as broken). A VENDORED file is different: it is written by
    // `tools/fetch-cloudflared.mjs` or by this very downloader, so it is exactly
    // the artifact an interrupted write leaves truncated. Until this gate, a
    // dead vendored copy was returned for ever: zero repair attempts, every
    // tunnel start failing with `spawn error = UNKNOWN` (probe-10).
    if (resolved !== vendoredBinaryPath()) return resolved
    if (await versionProbe(resolved)) return resolved
    try { fs.rmSync(resolved, { force: true }) } catch { /* best effort */ }
    // Fall through: PATH, then the lazy pinned downloader — i.e. self-repair.
  }

  const system = await pathProbe()
  if (system !== undefined) return system

  const key = platformKey()
  const asset = assetOverride ?? ASSETS[key]
  if (!asset) {
    throw new Error(`cloudflared has no official binary for ${process.platform}-${process.arch} — install it and set DSH_POCKET_CLOUDFLARED`)
  }

  const finalPath = cachedBinaryPath(key)
  // A pinned binary that already exists anywhere in the cache chain is used as
  // it is. Re-downloading 50 MB into the new root would be wasteful and moving
  // it would be moving data nobody asked to move — but it is never copied INTO
  // an isolated run's tree either: under `DSH_HOME` the candidate list is that
  // tree alone (R12/Q8).
  // R-T2: a name match is not proof the file is the verified 55 MB binary —
  // a half-written copy from an interrupted landing sits under exactly this
  // name. Probe it cheaply; on failure treat the hit as a miss and let the
  // downloader below rebuild it (probe-13: 1.5 MB of 0x41 at the cached name
  // was returned as-is with 0 downloads attempted).
  const cached = findCachedBinary(key)
  if (cached !== null) {
    if (await versionProbe(cached)) return cached
    try { fs.rmSync(cached, { force: true }) } catch { /* best effort */ }
  }

  const dir = path.dirname(finalPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpAsset = path.join(tmpdir(), `dsh-pocket-${asset.file}-${process.pid}`)

  try {
    onProgress('downloading cloudflared…')
    await downloadCloudflaredBinary(`${DOWNLOAD_BASE}/${asset.file}`, tmpAsset, {
      fetchImpl,
      timeoutMs: downloadTimeoutMs,
      maxBytes: downloadMaxBytes,
    })

    onProgress('verifying cloudflared…')
    const actual = await sha256File(tmpAsset)
    if (actual !== asset.sha256) {
      throw new Error(`cloudflared checksum mismatch for ${asset.file} (got ${actual.slice(0, 12)}…)`)
    }

    if (asset.archive) {
      // darwin: verify the .tgz, extract with the system tar, then cache the
      // binary found inside the archive.
      const extractDir = fs.mkdtempSync(path.join(tmpdir(), 'dsh-pocket-extract-'))
      try {
        onProgress('extracting cloudflared…')
        await extractCloudflaredArchive(tmpAsset, extractDir)
        const extracted = findExtractedBinary(extractDir, 'cloudflared')
        if (!extracted) throw new Error('cloudflared binary not found inside the extracted archive')
        if (process.platform !== 'win32') fs.chmodSync(extracted, 0o755)
        moveFileAcrossDevices(extracted, finalPath)
      } finally {
        try { fs.rmSync(extractDir, { recursive: true, force: true }) } catch { /* best effort */ }
      }
    } else {
      // Windows/Linux: the asset is the raw executable.
      if (process.platform !== 'win32') {
        fs.chmodSync(tmpAsset, 0o700)
      }
      moveFileAcrossDevices(tmpAsset, finalPath)
    }
    return finalPath
  } finally {
    try { fs.rmSync(tmpAsset, { force: true }) } catch { /* already moved or never created */ }
  }
}

/**
 * Start a NAMED Cloudflare tunnel in front of `port` (design #3b): a
 * user-owned tunnel (token from the Zero Trust dashboard) bound to a fixed
 * `hostname`, so the pairing QR and the phone's bookmark survive restarts —
 * the exact thing a quick tunnel's random `*.trycloudflare.com` name cannot
 * give.
 *
 * There is no URL to parse out of the child's output — the URL is the
 * configured hostname — so startup is decided by the clock, not by the log:
 * a child still alive `graceMs` after spawn is taken as up. Both pipes stay
 * attached and draining for the life of the tunnel (the quick-tunnel drain
 * discipline, `startCloudflareQuickTunnel` header note), capped so the
 * retained tail stays bounded; the tail exists only to explain an early exit.
 *
 * The token never rides the spawn argv — any same-machine process can read
 * another process's command line — it is handed over via the `TUNNEL_TOKEN`
 * environment variable (cloudflared's documented alternative to putting the
 * token on the command line), so the argv is just `tunnel --no-autoupdate
 * run`. And the token must never ride an error message either: the rejection
 * text is built from the exit code/signal and the child's own output tail,
 * never from the env block.
 * @returns {Promise<{provider:'cloudflare-named', url:string, process:import('node:child_process').ChildProcess, stop:()=>Promise<void>}>}
 */
export async function startCloudflareNamedTunnel(options) {
  const {
    port,
    token,
    hostname,
    binaryPath,
    log,
    spawnImpl = spawn,
    ensureImpl = ensureCloudflared,
    graceMs = 1500,
    onExit,
  } = options
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('A tunnel token is required for a named tunnel.')
  }
  if (typeof hostname !== 'string' || hostname.length === 0) {
    throw new Error('A hostname is required for a named tunnel.')
  }
  const bin = await ensureImpl(binaryPath, (msg) => log?.(`[cloudflared] ${msg}`))
  return await new Promise((resolvePromise, rejectPromise) => {
    let decided = false
    let output = ''
    // P0-1 (2026-10-24): once the promise settled, a dying child was swallowed
    // by `decided` — the bridge kept publishing a URL whose carrier was gone and
    // nothing on this side ever learned it. Report the exit exactly once.
    let exitReported = false
    const reportExit = (code, signal) => {
      if (exitReported) return
      exitReported = true
      options.onExit?.({ code, signal, fatal: isFatalCloudflaredError(output) })
    }
    const handleOutput = (chunk) => {
      // Kept attached for the tunnel's whole life (the pipes must drain); the
      // retained tail is only ever read to explain an early exit.
      output = (output + chunk.toString()).slice(-8192)
    }
    const child = spawnImpl(
      bin,
      ['tunnel', '--no-autoupdate', 'run'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // The dashboard token goes by environment, not by argv: a command line
        // is world-readable to every local process, an env block is not.
        // buildCloudflaredEnv drops the proxy variables the desktop shell may
        // have exported — cloudflared must dial the edge itself, not a proxy.
        env: { ...buildCloudflaredEnv(), TUNNEL_TOKEN: token },
      }
    )
    child.stdout?.on('data', handleOutput)
    child.stderr?.on('data', handleOutput)

    const errorTail = () => {
      const detail = stripAnsi(output).trim().slice(-500)
      return detail ? `: ${detail}` : ''
    }
    const finishResolve = () => {
      if (decided) return
      decided = true
      clearTimeout(timer)
      log?.(`[cloudflared] Named tunnel online: https://${hostname} (dashboard ingress must point at http://127.0.0.1:${port})`)
      resolvePromise({
        provider: 'cloudflare-named',
        url: `https://${hostname}`,
        process: child,
        stop: async () => {
          terminateChildProcess(child)
        },
      })
    }
    const finishReject = (error) => {
      if (decided) return
      decided = true
      clearTimeout(timer)
      rejectPromise(tagFatalTunnelError(error, output))
    }

    const timer = setTimeout(() => {
      if (decided) return
      if (child.exitCode !== null || child.signalCode !== null) {
        finishReject(new Error(
          `cloudflared named tunnel exited during startup with code ${child.exitCode}, signal ${child.signalCode}${errorTail()}`
        ))
        return
      }
      finishResolve()
    }, graceMs)
    timer.unref?.()

    child.once('error', (err) => {
      if (decided) return
      finishReject(new Error(
        `${err instanceof Error ? err.message : String(err)}` +
        (err instanceof Error && 'code' in err && err.code === 'ENOENT'
          ? ' — cloudflared binary not found; set DSH_POCKET_CLOUDFLARED to its path'
          : '')
      ))
    })
    child.once('close', (code, signal) => {
      if (decided) {
        reportExit(code, signal)
        return
      }
      finishReject(new Error(
        `cloudflared named tunnel exited early with code ${code}, signal ${signal}${errorTail()}`
      ))
    })
  })
}

/**
 * One dial of the quick-tunnel mint call: spawn cloudflared in front of `port`
 * and hand back the live instance once a hostname shows up.
 *
 * The output parser is a startup organ, not a running one: it exists to catch the
 * `*.trycloudflare.com` hostname, and once that is in hand every further chunk is the
 * carrier's own log for a value that can no longer change. `settled()` detaches it on
 * every way out — the URL, the timeout, a spawn error, an early exit — but keeps both
 * pipes DRAINING (`resume()`): cloudflared logs continuously, and a reader that walked
 * away would leave the child blocked on a full pipe, which is a dead tunnel wearing a
 * green dot.
 *
 * `spawnImpl` exists for test injection (the suite must never launch a carrier);
 * `bin` is resolved by the caller, so the download chain runs once per start
 * rather than once per attempt.
 * @param {{bin:string, port:number, timeoutMs:number, log?:Function, spawnImpl:Function, onExit?:Function, mode?:'direct'|'token', token?:string, hostname?:string, graceMs?:number}} opts
 * @returns {Promise<{provider:'cloudflare', url:string, process:import('node:child_process').ChildProcess, stop:()=>Promise<void>}>}
 */
function spawnQuickTunnelOnce({ bin, port, timeoutMs, log, spawnImpl, onExit, mode = 'direct', token, hostname, graceMs = 1500 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const tokenMode = mode === 'token'
    const tokenValue = tokenMode ? String(token ?? '') : null
    // The token rides the environment only; even cloudflared's own log tail is
    // scrubbed before it can reach a log line or an error message.
    const redactToken = tokenMode && tokenValue
      ? (text) => String(text).split(tokenValue).join('[redacted]')
      : (text) => String(text)
    let decided = false
    let output = ''
    let graceTimer = null
    // Same report-once contract as the named leg (P0-1, 2026-10-24): a carrier
    // that dies after the URL was handed out must not do it silently.
    let exitReported = false
    const reportExit = (code, signal) => {
      if (exitReported) return
      exitReported = true
      onExit?.({ code, signal, fatal: isFatalCloudflaredError(output) })
    }
    // `--protocol http2` pins the edge leg to TCP. QUIC over UDP is what a
    // TUN-mode proxy (Clash fake-ip) or a corporate firewall blackholes, and a
    // blackholed QUIC leg still lets cloudflared print a hostname — the tunnel
    // reads as healthy while nothing loads. Proxy variables go for the same
    // reason: this child has to dial the edge itself.
    // Single flight: the carrier this start replaces is dead the moment a new
    // URL is minted, and leaving it running only hides that (two cloudflared
    // processes, one of them serving a hostname nobody is told about).
    if (liveQuickChild) {
      terminateChildProcess(liveQuickChild)
      liveQuickChild = null
    }
    const args = tokenMode
      ? ['tunnel', '--no-autoupdate', '--protocol', QUICK_TUNNEL_PROTOCOL, 'run', '--url', `http://127.0.0.1:${port}`]
      : ['tunnel', '--url', `http://127.0.0.1:${port}`, '--protocol', QUICK_TUNNEL_PROTOCOL]
    const child = spawnImpl(
      bin,
      args,
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: tokenMode ? { ...buildCloudflaredEnv(), TUNNEL_TOKEN: tokenValue } : buildCloudflaredEnv(),
      }
    )
    liveQuickChild = child

    // A declaration, not a const arrow: `stopParsing` has to hand `off` the
    // identical reference it handed `on`, and that must not depend on which of the
    // two helpers happened to be initialised first.
    function handleOutput(chunk) {
      if (decided) return
      output = (output + redactToken(chunk.toString())).slice(-16384)
      // A token launch already knows its hostname; the tail is only kept for an
      // early exit, and the parser is a startup organ that belongs to the direct leg.
      if (tokenMode) return
      const extracted = extractTryCloudflareUrl(stripAnsi(output))
      if (!extracted) return
      finishResolve({
        provider: 'cloudflare',
        url: extracted,
        process: child,
        stop: async () => { cleanup() },
      })
    }

    /** Stop parsing; keep draining. Idempotent, and safe if a pipe is missing. */
    function stopParsing() {
      child.stdout?.off('data', handleOutput)
      child.stderr?.off('data', handleOutput)
      child.stdout?.resume()
      child.stderr?.resume()
    }

    function cleanup() {
      terminateChildProcess(child)
      if (liveQuickChild === child) liveQuickChild = null
    }

    function finishResolve(value) {
      if (decided) return
      decided = true
      clearTimeout(timeoutTimer)
      clearTimeout(graceTimer)
      stopParsing()
      log?.(`[cloudflared] Tunnel online: ${value.url}`)
      resolvePromise(value)
    }

    function finishReject(error) {
      if (decided) return
      decided = true
      clearTimeout(timeoutTimer)
      clearTimeout(graceTimer)
      stopParsing()
      // The retry above reads this instead of re-parsing the message tail.
      error.outputTail = output
      // A failed attempt must not leave its corpse in the single-flight slot:
      // the next dial would otherwise terminate a process that is already gone.
      if (liveQuickChild === child) liveQuickChild = null
      rejectPromise(tagFatalTunnelError(error, output))
    }

    const timeoutTimer = setTimeout(() => {
      if (decided) return
      const detail = lastOutputLine(output)
      cleanup()
      finishReject(new Error(
        `Cloudflare Quick Tunnel timed out after ${timeoutMs / 1000}s` +
        (detail ? `: ${detail}` : '') +
        (bin === 'cloudflared' ? ' (no cloudflared binary resolved — set DSH_POCKET_CLOUDFLARED)' : ''),
      ))
    }, timeoutMs)

    // A token launch has no hostname to parse: the mint already returned it, so
    // the carrier only has to survive its start grace. An early exit still wins.
    if (tokenMode) {
      graceTimer = setTimeout(() => {
        if (decided) return
        finishResolve({
          provider: 'cloudflare',
          url: `https://${hostname}`,
          process: child,
          stop: async () => { cleanup() },
        })
      }, graceMs)
      graceTimer.unref?.()
    }

    child.stdout?.on('data', handleOutput)
    child.stderr?.on('data', handleOutput)
    child.once('error', (err) => {
      if (decided) return
      const detail = lastOutputLine(output)
      finishReject(new Error(
        `${err instanceof Error ? err.message : String(err)}` +
        (detail ? ` (last output: ${detail})` : '') +
        (err instanceof Error && 'code' in err && err.code === 'ENOENT'
          ? ' — cloudflared binary not found; set DSH_POCKET_CLOUDFLARED to its path'
          : ''),
      ))
    })
    child.once('close', (code, signal) => {
      if (decided) {
        if (liveQuickChild === child) liveQuickChild = null
        reportExit(code, signal)
        return
      }
      const detail = lastOutputLine(output)
      finishReject(new Error(
        `cloudflared exited unexpectedly with code ${code}, signal ${signal}` +
        (detail ? `: ${detail}` : ''),
      ))
    })
  })
}

/**
 * Start a quick tunnel in front of `port`: direct `--url` first, then — when the
 * direct mint was rate limited and a system proxy is available — the proxy-minted
 * token launch (see `mintQuickTunnelViaProxy`).
 *
 * `spawnQuickTunnelOnce` is one dial; the direct leg loops over it when the
 * failure came from the mint leg (`isRetryableQuickTunnelStartError`), when it
 * was not a refused credential, and when no other start has taken the
 * single-flight slot since — a second tap owns the tunnel from then on, and a
 * retry would terminate the child it just created. A rate limit skips the rest
 * of the direct ladder when a proxy is configured: the proxy mint is the cure,
 * not another dial from the same egress IP. Waits come from `startRetryDelays`:
 * production uses the ladder above, the suite injects `[0, 0]` and never waits.
 *
 * Exhausting the direct ladder rejects with the LAST attempt's error, message
 * unchanged apart from `startAttempts` (how many were spent), so every `exited
 * unexpectedly` / `timed out` assertion downstream keeps matching — unless the
 * proxy mint or its token launch then succeeds, in which case that instance is
 * returned. With no proxy, or a failed mint, the original direct error is what
 * the caller sees, preserving the old fallback behaviour.
 * @returns {Promise<{provider:'cloudflare', url:string, process:import('node:child_process').ChildProcess, stop:()=>Promise<void>}>}
 */
export async function startCloudflareQuickTunnel(options) {
  const {
    port,
    binaryPath,
    timeoutMs = 30000,
    log,
    spawnImpl = spawn,
    ensureImpl = ensureCloudflared,
    onExit,
    startRetryDelays = QUICK_TUNNEL_START_RETRY_DELAYS_MS,
    resolveProxyImpl = resolveProxyConfig,
    mintImpl = mintQuickTunnelViaProxy,
    tokenGraceMs = 1500,
    proxyMintTimeoutMs = QUICK_TUNNEL_MINT_TIMEOUT_MS,
  } = options
  // Resolving (and, on a cold machine, downloading) the binary happens once per
  // start — a retry must not walk the download chain again.
  const bin = await ensureImpl(binaryPath, (msg) => log?.(`[cloudflared] ${msg}`))
  const delays = Array.isArray(startRetryDelays) ? startRetryDelays : QUICK_TUNNEL_START_RETRY_DELAYS_MS
  const maxAttempts = delays.length + 1
  // The registry read is a subprocess; resolve it at most once per start.
  let proxy
  let proxyResolved = false
  const resolveProxy = () => {
    if (!proxyResolved) {
      proxyResolved = true
      try {
        proxy = resolveProxyImpl()
      } catch {
        proxy = null
      }
    }
    return proxy
  }

  let directError
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await spawnQuickTunnelOnce({ bin, port, timeoutMs, log, spawnImpl, onExit })
    } catch (error) {
      directError = error
      const outputTail = error?.outputTail ?? ''
      const failure = quickTunnelStartRetryRecord(outputTail)
      // A rate-limited mint from this egress IP is exactly what the proxy path
      // cures: skip the rest of the direct ladder when a proxy is configured.
      if (isQuickTunnelRateLimited(outputTail) && resolveProxy() !== null) {
        if (error && typeof error === 'object') error.rateLimited = true
        break
      }
      // Worth another dial, allowed (`fatal` means a token this leg has none of
      // to give), still ours to make, and not the last rung.
      const retry = error?.fatal !== true && failure !== null && attempt < maxAttempts && liveQuickChild === null
      if (!retry) {
        if (attempt > 1 && error && typeof error === 'object') {
          error.startAttempts = attempt
          log?.(`[cloudflared] quick tunnel start gave up attempts=${attempt} last=${lastOutputLine(outputTail).slice(0, 120)}`)
        }
        break
      }
      const waitMs = Number(delays[attempt - 1]) || 0
      log?.(`[cloudflared] quick tunnel start failed, retrying attempt=${attempt}/${maxAttempts} in=${waitMs}ms reason=${failure.reason}`)
      await sleep(waitMs)
      // Non-null here means a takeover: finishReject cleared this slot while it was ours.
      if (liveQuickChild !== null) {
        if (error && typeof error === 'object') error.startAttempts = attempt
        log?.(`[cloudflared] quick tunnel start yielded attempt=${attempt}/${maxAttempts} reason=takeover`)
        break
      }
    }
  }

  // A takeover owns the tunnel now; never start a proxy-minted one beside it.
  if (liveQuickChild !== null) throw directError

  const proxyConfig = resolveProxy()
  if (!proxyConfig) throw directError

  let minted
  try {
    minted = await mintImpl({ proxy: proxyConfig, timeoutMs: proxyMintTimeoutMs })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log?.(`[cloudflared] proxy mint failed, keeping direct failure: ${message.slice(0, 200)}`)
    throw directError
  }
  try {
    const instance = await spawnQuickTunnelOnce({
      bin,
      port,
      timeoutMs,
      log,
      spawnImpl,
      onExit,
      mode: 'token',
      token: minted.token,
      hostname: minted.hostname,
      graceMs: tokenGraceMs,
    })
    log?.(`[cloudflared] quick tunnel minted through proxy host=${minted.hostname}`)
    return instance
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log?.(`[cloudflared] proxy-minted token start failed: ${message.slice(0, 200)}`)
    throw directError
  }
}

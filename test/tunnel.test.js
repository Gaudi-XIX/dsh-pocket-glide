// Unit coverage for lib/tunnel.js: resolver chain (new env name + legacy
// fallback), lazy download with timeout / size cap / checksum verification,
// darwin .tgz extraction, and the one-time legacy cache migration.
// All network and PATH probes are injected; nothing is really downloaded.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

// A minimal ustar member. `tar -czf` cannot stand in for this on every host:
// on Windows, `tar` on PATH is often GNU tar from Git for Windows, which reads
// a `C:\…` path as a remote host spec and dies with "Cannot connect to C:
// resolve failed" — the two tgz fixtures below then fail for a reason that has
// nothing to do with what they assert. Writing the archive here keeps the
// fixture hermetic and platform-independent.
function tarEntry({ name, body = Buffer.alloc(0), mode = 0o644, type = '0' }) {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100)
  header.write(mode.toString(8).padStart(7, '0'), 100)
  header.write('0000000', 108)
  header.write('0000000', 116)
  header.write(body.length.toString(8).padStart(11, '0'), 124)
  header.write('00000000000', 136)
  header.write(type, 156)
  header.write('ustar\0', 257)
  header.write('00', 263)
  // The checksum field is read as spaces while it is computed.
  header.write('        ', 148)
  let sum = 0
  for (const byte of header) sum += byte
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)])
}

function tarGz(entries) {
  return gzipSync(Buffer.concat([...entries.map(tarEntry), Buffer.alloc(1024)]))
}
import { startCloudflareNamedTunnel, startCloudflareQuickTunnel, isFatalCloudflaredError, isRetryableQuickTunnelStartError, resolveCloudflared, ensureCloudflared, extractTryCloudflareUrl, buildCloudflaredEnv } from '../lib/tunnel.js'
import { createSettingsStore, SETTINGS_FILE_NAME } from '../lib/settings-store.js'
import { LanMobileBridge, tunnelAutoReviveEnabled } from '../lib/bridge.js'
import { cfVisitorScheme, isLoopbackHop } from '../lib/hop-tls.js'
import { TUNNEL_AUTO_REVIVE_BACKOFF_MS, TUNNEL_AUTO_REVIVE_MAX, TUNNEL_HOSTNAME_MAX_LENGTH } from '../lib/constants.js'
import { encodeQr } from '../lib/qr-svg.js'
import { createMuxMonitor } from '../lib/mux-client.js'
import { startBridge, httpFetch } from './helpers.js'

// The proxy-mint fallback is a real out-of-band network call; the unit suite
// never opens a socket, so pin "no system proxy" for every direct-leg test here.
const startQuickTunnelNoProxy = (options) =>
  startCloudflareQuickTunnel(Object.assign({ resolveProxyImpl: () => null }, options))

const ENV_KEYS = [
  'DSH_POCKET_CLOUDFLARED',
  'DSH_PHONE_NATIVE_CLOUDFLARED',
  'CLOUDFLARED_BIN',
  'LOCALAPPDATA',
  'XDG_CACHE_HOME',
  // R12/Q8: the cache root now follows the unified data root, so a test that
  // does not pin DSH_HOME would download into the real ~/.dsh.
  'DSH_HOME',
  'USERPROFILE',
  'HOME',
]

function saveEnv() {
  const saved = {}
  for (const key of ENV_KEYS) saved[key] = process.env[key]
  return saved
}

function restoreEnv(saved) {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
}

function clearEnv() {
  for (const key of ENV_KEYS) delete process.env[key]
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** fetchImpl seam: return a web-stream body wrapping `payload`. */
function fetchReturning(payload, { delayMs = 0 } = {}) {
  return async (_url, init) => {
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(init.signal.reason)
        })
      })
    }
    return {
      ok: true,
      body: Readable.toWeb(Readable.from([Buffer.from(payload)])),
    }
  }
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

/** Point the cache-root env var at a fresh temp dir and return it. */
function useTempCacheRoot() {
  const root = makeTempDir('dsh-pocket-test-cache-')
  if (process.platform === 'win32') process.env.LOCALAPPDATA = root
  else process.env.XDG_CACHE_HOME = root
  return root
}

test('extractTryCloudflareUrl pulls the first quick-tunnel URL', () => {
  assert.equal(
    extractTryCloudflareUrl('noise https://abc-1.trycloudflare.com tail'),
    'https://abc-1.trycloudflare.com',
  )
  assert.equal(extractTryCloudflareUrl('no url here'), null)
  // The API host is not a tunnel. cloudflared prints it in its own error text,
  // and a phone handed that hostname reaches Cloudflare's API, not this bridge.
  assert.equal(
    extractTryCloudflareUrl('failed to reach https://api.trycloudflare.com/v4/accounts'),
    null,
  )
  assert.equal(
    extractTryCloudflareUrl('https://api.trycloudflare.com then https://abc-2.trycloudflare.com'),
    'https://abc-2.trycloudflare.com',
    'a real tunnel line after an API line is still found',
  )
})

test('resolveCloudflared falls through to the bare command name', () => {
  const saved = saveEnv()
  try {
    clearEnv()
    assert.equal(resolveCloudflared(), 'cloudflared')
    assert.equal(resolveCloudflared(''), 'cloudflared')
    assert.equal(resolveCloudflared('Z:/definitely/missing/cloudflared.exe'), 'cloudflared')
  } finally {
    restoreEnv(saved)
  }
})

test('resolveCloudflared honors binaryPath then DSH_POCKET_CLOUDFLARED', () => {
  const saved = saveEnv()
  const dir = makeTempDir('dsh-pocket-test-bin-')
  try {
    clearEnv()
    const direct = path.join(dir, 'direct.exe')
    const override = path.join(dir, 'override.exe')
    fs.writeFileSync(direct, 'x')
    fs.writeFileSync(override, 'y')

    assert.equal(resolveCloudflared(direct), direct)
    process.env.DSH_POCKET_CLOUDFLARED = override
    assert.equal(resolveCloudflared(), override)
    // binaryPath wins over the env override.
    assert.equal(resolveCloudflared(direct), direct)
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveCloudflared reads legacy DSH_PHONE_NATIVE_CLOUDFLARED as fallback', () => {
  const saved = saveEnv()
  const dir = makeTempDir('dsh-pocket-test-bin-')
  try {
    clearEnv()
    const legacy = path.join(dir, 'legacy.exe')
    fs.writeFileSync(legacy, 'z')
    process.env.DSH_PHONE_NATIVE_CLOUDFLARED = legacy
    assert.equal(resolveCloudflared(), legacy)

    // New name takes precedence when both are set.
    const current = path.join(dir, 'current.exe')
    fs.writeFileSync(current, 'w')
    process.env.DSH_POCKET_CLOUDFLARED = current
    assert.equal(resolveCloudflared(), current)
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveCloudflared chain reaches CLOUDFLARED_BIN', () => {
  const saved = saveEnv()
  const dir = makeTempDir('dsh-pocket-test-bin-')
  try {
    clearEnv()
    const bin = path.join(dir, 'cf.exe')
    fs.writeFileSync(bin, 'q')
    process.env.CLOUDFLARED_BIN = bin
    assert.equal(resolveCloudflared(), bin)
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared downloads, verifies and caches a raw executable', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const payload = Buffer.from('fake-binary-bytes')
    const asset = { file: 'fake-cloudflared.bin', sha256: sha256Hex(payload) }
    const before = fs.readdirSync(os.tmpdir())

    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset,
    })

    assert.ok(fs.statSync(finalPath).isFile())
    assert.equal(fs.readFileSync(finalPath, 'utf8'), 'fake-binary-bytes')
    assert.ok(finalPath.includes(`${path.sep}dsh-pocket${path.sep}cloudflared`), finalPath)
    // Temp download artifact removed from the system temp dir.
    const leftovers = fs.readdirSync(os.tmpdir())
      .filter((name) => !before.includes(name) && name.includes(`dsh-pocket-${asset.file}`))
    assert.deepEqual(leftovers, [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared rejects on checksum mismatch and caches nothing', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    await assert.rejects(
      ensureCloudflared(undefined, () => {}, {
        fetchImpl: fetchReturning(Buffer.from('payload')),
        pathProbe: async () => undefined,
        asset: { file: 'fake-bad.bin', sha256: 'deadbeef' },
      }),
      /checksum mismatch/,
    )
    const cacheDir = path.join(root, 'dsh-pocket', 'cloudflared')
    if (fs.existsSync(cacheDir)) assert.deepEqual(fs.readdirSync(cacheDir), [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared aborts and cleans up when the size cap is exceeded', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const asset = { file: 'fake-oversize.bin', sha256: sha256Hex(Buffer.alloc(100)) }
    const before = fs.readdirSync(os.tmpdir())
    await assert.rejects(
      ensureCloudflared(undefined, () => {}, {
        fetchImpl: fetchReturning(Buffer.alloc(100)),
        pathProbe: async () => undefined,
        asset,
        downloadMaxBytes: 10,
      }),
      /exceeded 10 bytes/,
    )
    const leftovers = fs.readdirSync(os.tmpdir())
      .filter((name) => !before.includes(name) && name.includes(`dsh-pocket-${asset.file}`))
    assert.deepEqual(leftovers, [])
    assert.deepEqual(fs.readdirSync(path.join(root, 'dsh-pocket', 'cloudflared')), [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared fails on HTTP errors and removes the partial file', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const asset = { file: 'fake-404.bin', sha256: 'x' }
    const before = fs.readdirSync(os.tmpdir())
    await assert.rejects(
      ensureCloudflared(undefined, () => {}, {
        fetchImpl: async () => ({ ok: false, status: 404 }),
        pathProbe: async () => undefined,
        asset,
      }),
      /HTTP 404/,
    )
    const leftovers = fs.readdirSync(os.tmpdir())
      .filter((name) => !before.includes(name) && name.includes(`dsh-pocket-${asset.file}`))
    assert.deepEqual(leftovers, [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared aborts a stalled download via the timeout signal', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const asset = { file: 'fake-stall.bin', sha256: 'x' }
    const before = fs.readdirSync(os.tmpdir())
    await assert.rejects(
      ensureCloudflared(undefined, () => {}, {
        fetchImpl: fetchReturning(Buffer.alloc(10), { delayMs: 5000 }),
        pathProbe: async () => undefined,
        asset,
        downloadTimeoutMs: 50,
      }),
      (error) => /abort|timeout/i.test(error?.name ?? '') || /aborted|timed out/i.test(String(error?.message ?? error)),
    )
    const leftovers = fs.readdirSync(os.tmpdir())
      .filter((name) => !before.includes(name) && name.includes(`dsh-pocket-${asset.file}`))
    assert.deepEqual(leftovers, [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared extracts a darwin-style .tgz and caches the inner binary', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)

    // Build a real .tgz with the binary nested one level down, mirroring the
    // official archive layout.
    const payload = tarGz([
      { name: 'cloudflared/', type: '5', mode: 0o755 },
      { name: 'cloudflared/cloudflared', mode: 0o755, body: Buffer.from('#!/bin/sh\necho ok\n') },
    ])
    const asset = { file: 'cloudflared-darwin-test.tgz', archive: true, sha256: sha256Hex(payload) }

    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset,
    })

    assert.ok(fs.statSync(finalPath).isFile())
    assert.equal(fs.readFileSync(finalPath, 'utf8'), '#!/bin/sh\necho ok\n')
    // Extraction work dir is cleaned up.
    const extractLeftovers = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('dsh-pocket-extract-'))
    assert.deepEqual(extractLeftovers, [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureCloudflared fails when the archive contains no cloudflared binary', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)

    const payload = tarGz([{ name: 'something-else.txt', body: Buffer.from('nope') }])
    const asset = { file: 'cloudflared-darwin-empty.tgz', archive: true, sha256: sha256Hex(payload) }

    await assert.rejects(
      ensureCloudflared(undefined, () => {}, {
        fetchImpl: fetchReturning(payload),
        pathProbe: async () => undefined,
        asset,
      }),
      /not found inside the extracted archive/,
    )
    const extractLeftovers = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('dsh-pocket-extract-'))
    assert.deepEqual(extractLeftovers, [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('one-time migration moves the legacy dsh-phone-native cache into dsh-pocket', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const legacyDir = path.join(root, 'dsh-phone-native', 'cloudflared')
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'cloudflared-old-build.exe'), 'old')

    const payload = Buffer.from('new-binary')
    const asset = { file: 'fake-migrate.bin', sha256: sha256Hex(payload) }
    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset,
    })

    assert.ok(fs.statSync(finalPath).isFile())
    // Legacy contents moved over...
    assert.ok(fs.existsSync(path.join(path.dirname(finalPath), 'cloudflared-old-build.exe')))
    // ...and the legacy dir is empty.
    assert.deepEqual(fs.readdirSync(legacyDir), [])
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('migration does not run when the new cache dir already has content', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const newDir = path.join(root, 'dsh-pocket', 'cloudflared')
    fs.mkdirSync(newDir, { recursive: true })
    fs.writeFileSync(path.join(newDir, 'existing.txt'), 'keep')
    const legacyDir = path.join(root, 'dsh-phone-native', 'cloudflared')
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'legacy.txt'), 'legacy')

    // Calling the resolver path triggers cache-dir evaluation indirectly via a
    // second ensure run; use an already-cached final binary to short-circuit.
    const payload = Buffer.from('x')
    const key = process.platform === 'win32' ? `win32-${process.arch}` : `${process.platform}-${process.arch}`
    const ext = process.platform === 'win32' ? '.exe' : ''
    const version = '2026.8.2'
    fs.writeFileSync(path.join(newDir, `cloudflared-${version}-${key}${ext}`), payload)

    const resolved = await ensureCloudflared(undefined, () => {}, {
      pathProbe: async () => undefined,
      // R-T2 added a health gate on the cache hit; this case is about WHICH
      // candidate the read chain picks, so the gate is injected as passing.
      versionProbe: async () => true,
      asset: { file: 'unused', sha256: sha256Hex(payload) },
    })
    assert.ok(resolved.startsWith(newDir))
    assert.ok(fs.existsSync(path.join(legacyDir, 'legacy.txt')))
    assert.ok(fs.existsSync(path.join(newDir, 'existing.txt')))
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// WP-OPS-BRIDGE B2 / R12-Q8 — the tunnel cache follows the SAME data-root rule as
// the log and the pairing password. The isolation half is the point the audit
// called "隔离失效": an override run must neither download into, nor rename away,
// the machine's cache.
// ---------------------------------------------------------------------------

test('DSH_HOME in force: the cache lives under the override and the machine cache is untouched', async () => {
  const saved = saveEnv()
  const isolated = makeTempDir('pocket-tunnel-isolated-')
  const machine = makeTempDir('pocket-tunnel-machine-')
  try {
    clearEnv()
    process.env.DSH_HOME = isolated
    if (process.platform === 'win32') process.env.LOCALAPPDATA = machine
    else process.env.XDG_CACHE_HOME = machine
    // The retired plugin's cache, where the migration path would rename from.
    const phoneNative = path.join(machine, 'dsh-phone-native', 'cloudflared')
    fs.mkdirSync(phoneNative, { recursive: true })
    fs.writeFileSync(path.join(phoneNative, 'cloudflared-old-build.exe'), 'old')

    const payload = Buffer.from('isolated-binary')
    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset: { file: 'fake-isolated.bin', sha256: sha256Hex(payload) },
    })

    assert.ok(finalPath.startsWith(path.join(isolated, 'pocket', 'cloudflared')), finalPath)
    assert.ok(fs.statSync(finalPath).isFile())
    assert.equal(
      fs.existsSync(path.join(machine, 'dsh-pocket', 'cloudflared')),
      false,
      'an isolated run created nothing in the machine root',
    )
    assert.equal(
      fs.existsSync(path.join(phoneNative, 'cloudflared-old-build.exe')),
      true,
      'and the migration did not rename the machine cache away under an override',
    )
  } finally {
    restoreEnv(saved)
    fs.rmSync(isolated, { recursive: true, force: true })
    fs.rmSync(machine, { recursive: true, force: true })
  }
})

test('a pinned binary already in the machine cache is reused, not re-downloaded or moved', async () => {
  // No override in force: the download target is where the binary already sits.
  // The point of this case is that unifying the root must not cost the user a
  // 55 MB re-download, and must not relocate their file.
  const saved = saveEnv()
  const root = useTempCacheRoot()
  const unified = makeTempDir('pocket-tunnel-unified-')
  try {
    clearEnv()
    if (process.platform === 'win32') process.env.LOCALAPPDATA = root
    else process.env.XDG_CACHE_HOME = root
    // A file written by an earlier run that DID use the unified root: same pinned
    // name, found through the read chain.
    const key = `${process.platform}-${process.arch}`
    const ext = process.platform === 'win32' ? '.exe' : ''
    const name = `cloudflared-2026.8.2-${key}${ext}`
    const unifiedDir = path.join(unified, 'pocket', 'cloudflared')
    fs.mkdirSync(unifiedDir, { recursive: true })
    const unifiedBinary = path.join(unifiedDir, name)
    fs.writeFileSync(unifiedBinary, 'already-verified')
    process.env.DSH_HOME = unified

    const resolved = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: async () => {
        throw new Error('must not download: a pinned binary already exists')
      },
      pathProbe: async () => undefined,
      // R-T2: the hit is now health-checked first; this case pins the reuse
      // decision, so the gate is injected as passing (a real probe is exercised
      // by the R-T2 cases below).
      versionProbe: async () => true,
      asset: { file: 'unused', sha256: 'x' },
    })
    assert.equal(resolved, unifiedBinary, 'the existing binary was used as it is')
    assert.equal(fs.existsSync(unifiedBinary), true, 'and it was not moved out of the tree it lives in')
  } finally {
    restoreEnv(saved)
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(unified, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// WP-RESCAN-A / R-T1 — the landing move must survive a cross-volume cache.
// `fs.renameSync` is rename(2): same-mount only. The download workdir is
// `os.tmpdir()` (the system temp volume) while the cache lives under the data
// root, so on a machine whose temp and data roots are different volumes the
// landing threw `EXDEV: cross-device link not permitted`, the freshly verified
// 55 MB binary was discarded, and the next tunnel start downloaded it again —
// for ever, ~55 MB per start (probe-01 / probe-05 / probe-06).
// ---------------------------------------------------------------------------

test('R-T1: an EXDEV landing falls back to copy+unlink and still caches the binary', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const payload = Buffer.from('cross-volume-binary')
    const asset = { file: 'fake-exdev.bin', sha256: sha256Hex(payload) }

    // Inject the cross-device error rather than depending on this machine having
    // a second writable volume: a rename out of the temp workdir fails exactly
    // the way rename(2) does across mounts, while the staged rename inside the
    // cache dir is left alone. (The live error was reproduced too — renaming
    // C:\Users\...\Temp\x to F:\...\x throws `EXDEV: cross-device link not
    // permitted` — and the env-gated case below exercises the real thing.)
    const realRename = fs.renameSync
    const attempts = []
    fs.renameSync = (from, to) => {
      attempts.push({ from: String(from), to: String(to) })
      if (String(from).startsWith(os.tmpdir()) && !String(from).endsWith('.part')) {
        const error = new Error(`EXDEV: cross-device link not permitted, rename '${from}' -> '${to}'`)
        error.code = 'EXDEV'
        throw error
      }
      return realRename(from, to)
    }
    let finalPath
    try {
      finalPath = await ensureCloudflared(undefined, () => {}, {
        fetchImpl: fetchReturning(payload),
        pathProbe: async () => undefined,
        asset,
      })
    } finally {
      fs.renameSync = realRename
    }

    assert.equal(attempts.length, 2, 'one EXDEV rename, then the staged one')
    assert.ok(attempts[0].from.startsWith(os.tmpdir()), 'the landing started as a rename out of the temp dir')
    assert.ok(attempts[1].from.endsWith('.part'), 'the fallback staged a .part first, never a truncated final name')
    assert.equal(fs.readFileSync(finalPath, 'utf8'), 'cross-volume-binary', 'the verified bytes survived the fallback')
    assert.deepEqual(
      fs.readdirSync(path.dirname(finalPath)).filter((name) => name.endsWith('.part')),
      [],
      'no half-written .part was left behind',
    )
    assert.equal(
      fs.existsSync(path.join(os.tmpdir(), `dsh-pocket-${asset.file}-${process.pid}`)),
      false,
      'and the temp artifact is gone',
    )
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R-T1: a non-EXDEV landing failure is still fatal, not papered over', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const payload = Buffer.from('locked-binary')
    const asset = { file: 'fake-locked.bin', sha256: sha256Hex(payload) }

    const realRename = fs.renameSync
    fs.renameSync = (from, to) => {
      if (String(from).startsWith(os.tmpdir())) {
        const error = new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`)
        error.code = 'EPERM'
        throw error
      }
      return realRename(from, to)
    }
    try {
      await assert.rejects(
        ensureCloudflared(undefined, () => {}, {
          fetchImpl: fetchReturning(payload),
          pathProbe: async () => undefined,
          asset,
        }),
        /EPERM/,
        'only EXDEV gets the copy fallback — a locked file must not be silently copied around',
      )
    } finally {
      fs.renameSync = realRename
    }
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R-T1: a real cross-volume cache root still caches the binary (needs POCKET_XVOL_ROOT)', async (t) => {
  // The injection above pins the fallback's shape; this one proves it on real
  // volumes. POCKET_XVOL_ROOT names the cross-volume root explicitly; without it
  // the fixed local drive roots are probed (Windows only — POSIX has no fixed
  // second-volume convention) for a writable root on a DIFFERENT volume than
  // `os.tmpdir()`, and the test skips only when neither path finds one.
  const explicit = process.env.POCKET_XVOL_ROOT?.trim()
  let target = explicit
  if (!target && process.platform === 'win32') {
    const tmpVolume = path.parse(path.resolve(os.tmpdir())).root.toLowerCase()
    for (const drive of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const candidate = drive + ':/'
      if (candidate.toLowerCase() === tmpVolume) continue
      try {
        const probe = path.join(candidate, 'dsh-pocket-xvol-probe')
        fs.mkdirSync(probe, { recursive: true })
        fs.rmSync(probe, { recursive: true, force: true })
        target = candidate
        break
      } catch {}
    }
  }
  if (!target) {
    t.skip(explicit
      ? 'POCKET_XVOL_ROOT 已设但指向的目录不可用（需存在且可写）'
      : '没有找到与 os.tmpdir() 不同卷的可写盘根，且未设 POCKET_XVOL_ROOT；设 POCKET_XVOL_ROOT 指到异卷可写目录可强制实跑')
    return
  }
  const saved = saveEnv()
  let root
  try {
    clearEnv()
    root = fs.mkdtempSync(path.join(target, 'dsh-pocket-xvol-'))
    if (process.platform === 'win32') process.env.LOCALAPPDATA = root
    else process.env.XDG_CACHE_HOME = root

    // First prove the two roots really are on different volumes, otherwise this
    // test would pass for the wrong reason.
    const probeFrom = path.join(os.tmpdir(), `dsh-pocket-xvol-probe-${process.pid}`)
    fs.writeFileSync(probeFrom, 'probe')
    assert.throws(
      () => fs.renameSync(probeFrom, path.join(root, 'probe.bin')),
      /EXDEV/,
      `the cross-volume root (${target}) must be on another volume than os.tmpdir() (${os.tmpdir()})`,
    )
    fs.rmSync(probeFrom, { force: true })

    const payload = Buffer.from('real-cross-volume-binary')
    const asset = { file: 'fake-xvol.bin', sha256: sha256Hex(payload) }
    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset,
      // This test measures the cross-volume landing, not the health gate: the
      // payload is a few bytes of text and would be judged dead by R-T2's probe.
      versionProbe: async () => true,
    })

    assert.equal(fs.readFileSync(finalPath, 'utf8'), 'real-cross-volume-binary')
    assert.ok(finalPath.startsWith(path.join(root, 'dsh-pocket', 'cloudflared')), finalPath)
    assert.deepEqual(
      fs.readdirSync(path.dirname(finalPath)).filter((name) => name.endsWith('.part')),
      [],
      'no .part left on the far volume',
    )
    // A second call reuses the cached binary instead of re-downloading it — the
    // whole point of R-T1: without the fallback the cache stayed empty for ever.
    let downloads = 0
    const reused = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: async () => {
        downloads += 1
        throw new Error('must not download: the cross-volume landing cached the binary')
      },
      pathProbe: async () => undefined,
      asset,
      versionProbe: async () => true,
    })
    assert.equal(reused, finalPath, 'the cached binary is found on the next start')
    assert.equal(downloads, 0, 'and nothing is downloaded again')
  } finally {
    restoreEnv(saved)
    if (root) fs.rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// WP-RESCAN-A / R-T2 — a name match is not a working binary.
// `isExecutableFile()` only proves "a regular file sits under the expected
// name", which is also what a truncated download, an HTML error page saved by an
// interrupted script, or a half-written vendored copy look like. Honoring such a
// hit made the tunnel fail at every start with zero repair attempts (probe-10:
// `spawn --version` → `spawn error = UNKNOWN`; probe-13: 1.5 MB of 0x41 at the
// cached name, downloads attempted 0).
// ---------------------------------------------------------------------------

test('R-T2: a dead vendored file is rejected and the resolver self-repairs', async () => {
  const saved = saveEnv()
  const tempDirs = []
  const root = fileURLToPath(new URL('..', import.meta.url))
  const vendorFile = path.join(root, 'vendor', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  const hadVendor = fs.existsSync(vendorFile)
  const vendorDirExisted = fs.existsSync(path.join(root, 'vendor'))
  try {
    clearEnv()
    const cacheRoot = useTempCacheRoot()
    tempDirs.push(cacheRoot)
    // A truncated/garbage vendored copy — exactly what an interrupted
    // `tools/fetch-cloudflared.mjs` leaves behind.
    fs.mkdirSync(path.dirname(vendorFile), { recursive: true })
    fs.writeFileSync(vendorFile, 'not-a-real-binary')

    const probed = []
    const payload = Buffer.from('repaired-binary')
    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      versionProbe: async (candidate) => {
        probed.push(candidate)
        return false
      },
      asset: { file: 'fake-vendor-repair.bin', sha256: sha256Hex(payload) },
    })

    assert.deepEqual(probed, [vendorFile], 'the vendored hit was health-checked before being honored')
    assert.equal(
      fs.existsSync(vendorFile),
      false,
      'the dead vendored file was removed, so the next start does not re-probe it for ever',
    )
    assert.equal(fs.readFileSync(finalPath, 'utf8'), 'repaired-binary', 'the resolver repaired itself by downloading')
    assert.ok(finalPath.includes(`${path.sep}dsh-pocket${path.sep}cloudflared`), finalPath)
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(vendorFile, { force: true })
    // Never leave a vendor/ dir the repo did not have (repo-hygiene ⑧ pins this).
    if (!vendorDirExisted && fs.existsSync(path.join(root, 'vendor'))) {
      fs.rmSync(path.join(root, 'vendor'), { recursive: true, force: true })
    }
    assert.equal(hadVendor, fs.existsSync(vendorFile), 'the pre-test vendor state was restored')
  }
})

test('R-T2: a healthy vendored file is still honored without downloading', async () => {
  const saved = saveEnv()
  const root = fileURLToPath(new URL('..', import.meta.url))
  const vendorFile = path.join(root, 'vendor', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  const vendorDirExisted = fs.existsSync(path.join(root, 'vendor'))
  try {
    clearEnv()
    fs.mkdirSync(path.dirname(vendorFile), { recursive: true })
    fs.writeFileSync(vendorFile, 'healthy-vendored-binary')

    const resolved = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: async () => {
        throw new Error('must not download: the vendored file is healthy')
      },
      pathProbe: async () => undefined,
      versionProbe: async () => true,
      asset: { file: 'unused', sha256: 'x' },
    })
    assert.equal(resolved, vendorFile, 'a vendored file that starts is used as it is')
    assert.equal(fs.existsSync(vendorFile), true, 'and it is not deleted')
  } finally {
    restoreEnv(saved)
    fs.rmSync(vendorFile, { force: true })
    if (!vendorDirExisted && fs.existsSync(path.join(root, 'vendor'))) {
      fs.rmSync(path.join(root, 'vendor'), { recursive: true, force: true })
    }
  }
})

test('R-T2: an operator override is trusted as given, never health-gated', async () => {
  // binaryPath / DSH_POCKET_CLOUDFLARED / DSH_PHONE_NATIVE_CLOUDFLARED /
  // CLOUDFLARED_BIN are deliberate out-of-band choices (a wrapper script would
  // even read as "broken"). The gate is for files this plugin wrote itself.
  const saved = saveEnv()
  const dir = makeTempDir('dsh-pocket-test-override-')
  try {
    clearEnv()
    const override = path.join(dir, 'my-wrapper.cmd')
    fs.writeFileSync(override, '@echo off\r\n')
    process.env.DSH_POCKET_CLOUDFLARED = override

    let probed = 0
    const resolved = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: async () => {
        throw new Error('must not download: an override was given')
      },
      pathProbe: async () => undefined,
      versionProbe: async () => {
        probed += 1
        return false
      },
      asset: { file: 'unused', sha256: 'x' },
    })
    assert.equal(resolved, override, 'the override is returned untouched')
    assert.equal(probed, 0, 'and was not probed — an override that does not answer --version is still the operator choice')
    assert.equal(fs.existsSync(override), true, 'nor deleted')
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R-T2: a dead cached binary is re-downloaded instead of returned', async () => {
  const saved = saveEnv()
  const tempDirs = []
  try {
    clearEnv()
    const root = useTempCacheRoot()
    tempDirs.push(root)
    const key = process.platform === 'win32' ? `win32-${process.arch}` : `${process.platform}-${process.arch}`
    const ext = process.platform === 'win32' ? '.exe' : ''
    const cacheDir = path.join(root, 'dsh-pocket', 'cloudflared')
    fs.mkdirSync(cacheDir, { recursive: true })
    const dead = path.join(cacheDir, `cloudflared-2026.8.2-${key}${ext}`)
    fs.writeFileSync(dead, 'dead-cached-binary')

    const payload = Buffer.from('fresh-binary')
    const finalPath = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      versionProbe: async (candidate) => candidate !== dead,
      asset: { file: 'fake-cache-repair.bin', sha256: sha256Hex(payload) },
    })

    assert.equal(finalPath, dead, 'the repaired binary lands at the pinned cache name')
    assert.equal(fs.readFileSync(finalPath, 'utf8'), 'fresh-binary', 'the dead file was replaced by a verified download')
  } finally {
    restoreEnv(saved)
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R-T2: the real health probe rejects garbage and accepts a runnable file', async () => {
  // Exercises the DEFAULT probe (not an injected one): a garbage file must fail
  // the gate, and a file that really answers `--version` with exit 0 must pass.
  const saved = saveEnv()
  const dir = makeTempDir('dsh-pocket-test-healthprobe-')
  const tempDirs = []
  try {
    clearEnv()
    const cacheRoot = useTempCacheRoot()
    tempDirs.push(cacheRoot)

    // A real, runnable "binary" for this platform: node itself, copied under the
    // cached name. It answers `--version` with exit 0.
    const key = process.platform === 'win32' ? `win32-${process.arch}` : `${process.platform}-${process.arch}`
    const ext = process.platform === 'win32' ? '.exe' : ''
    const cacheDir = path.join(cacheRoot, 'dsh-pocket', 'cloudflared')
    fs.mkdirSync(cacheDir, { recursive: true })
    const runnable = path.join(cacheDir, `cloudflared-2026.8.2-${key}${ext}`)
    fs.copyFileSync(process.execPath, runnable)

    const resolved = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: async () => {
        throw new Error('must not download: the cached file really runs')
      },
      pathProbe: async () => undefined,
      asset: { file: 'unused', sha256: 'x' },
    })
    assert.equal(resolved, runnable, 'the default probe accepted a file that answers --version with exit 0')

    // And garbage under the same name is refused by the same default probe.
    fs.writeFileSync(runnable, 'garbage-not-a-program')
    const payload = Buffer.from('replaced')
    const repaired = await ensureCloudflared(undefined, () => {}, {
      fetchImpl: fetchReturning(payload),
      pathProbe: async () => undefined,
      asset: { file: 'fake-healthprobe.bin', sha256: sha256Hex(payload) },
    })
    assert.equal(fs.readFileSync(repaired, 'utf8'), 'replaced', 'garbage failed the real probe and was replaced')
  } finally {
    restoreEnv(saved)
    fs.rmSync(dir, { recursive: true, force: true })
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// WP-RESCAN-A / R-T2 + R-T3 + R-T10 — the vendor fetch script's own contract.
// R-T3: `--allow-unverified` relaxed the FETCH but never the CHECK, so a
// non-pinned `--check` compared against the PINNED digest and always exited 1
// (probe-09), while `--print` was blocked outright by the version gate (probe-04).
// R-T2: the script renamed into vendor/ BEFORE probing and left the broken file
// there on failure (probe-11). R-T10: the curl argv had no proto/redirect limits
// and nothing looked at the artifact's magic bytes.
// ---------------------------------------------------------------------------

const FETCH_SCRIPT = fileURLToPath(new URL('../tools/fetch-cloudflared.mjs', import.meta.url))
const VENDOR_DIR = fileURLToPath(new URL('../vendor/', import.meta.url))
const VENDOR_FILE = path.join(VENDOR_DIR, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')

/** Run the fetch script offline with a clean CLOUDFLARED_VERSION, restoring vendor/ after. */
function runFetchScript(args, { version } = {}) {
  const env = { ...process.env }
  if (version === undefined) delete env.CLOUDFLARED_VERSION
  else env.CLOUDFLARED_VERSION = version
  const vendorDirExisted = fs.existsSync(VENDOR_DIR)
  try {
    return spawnSync(process.execPath, [FETCH_SCRIPT, ...args], { cwd: path.dirname(FETCH_SCRIPT), encoding: 'utf8', env })
  } finally {
    fs.rmSync(VENDOR_FILE, { force: true })
    fs.rmSync(path.join(VENDOR_DIR, 'cloudflared.manifest.json'), { force: true })
    fs.rmSync(path.join(VENDOR_DIR, 'cloudflared.download'), { force: true })
    fs.rmSync(path.join(VENDOR_DIR, 'cloudflared.exe.download'), { force: true })
    if (!vendorDirExisted) fs.rmSync(VENDOR_DIR, { recursive: true, force: true })
  }
}

test('R-T3: --print is never blocked by the unpinned gate', () => {
  const run = runFetchScript(['--print'], { version: '2026.9.1' })
  assert.equal(run.status, 0, `an unpinned --print must still report the contract: ${run.stderr?.trim()}`)
  assert.match(run.stdout, /would fetch .*\/2026\.9\.1\//, 'and it prints the version that would be fetched')
  // "writes nothing" means no artifact: vendor/ itself is a gitignored, possibly
  // pre-existing directory (repo-hygiene ⑧ pins that --print leaves it alone).
  assert.equal(fs.existsSync(VENDOR_FILE), false, '--print must not create the vendor file')
  assert.equal(fs.existsSync(path.join(VENDOR_DIR, 'cloudflared.manifest.json')), false, 'nor a manifest')
})

test('R-T3: --check --allow-unverified verifies the manifest digest of a non-pinned file', () => {
  const payload = Buffer.alloc(1024 * 1024 + 16, 0x41)
  payload.write('MZ', 0, 'ascii')
  const digest = createHash('sha256').update(payload).digest('hex')
  const writeVendor = (manifest) => {
    fs.mkdirSync(VENDOR_DIR, { recursive: true })
    fs.writeFileSync(VENDOR_FILE, payload)
    if (manifest) fs.writeFileSync(path.join(VENDOR_DIR, 'cloudflared.manifest.json'), JSON.stringify(manifest))
  }

  // No manifest yet: --check falls back to the weak (exists + plausible image)
  // check and says so, instead of comparing against the pinned digest.
  writeVendor(null)
  const weak = runFetchScript(['--check', '--allow-unverified'], { version: '2026.9.1' })

  writeVendor({ version: '2026.9.1', sha256: digest, file: 'cloudflared-windows-amd64.exe' })
  const manifestOk = runFetchScript(['--check', '--allow-unverified'], { version: '2026.9.1' })

  assert.equal(weak.status, 0, `a plausible non-pinned file passes the weak check: ${weak.stderr?.trim()}`)
  assert.match(weak.stderr, /weak check/, 'and the operator is told no digest is known')
  assert.equal(manifestOk.status, 0, `the recorded digest is the honest one to compare: ${manifestOk.stderr?.trim()}`)
  assert.match(manifestOk.stdout, /sha256 verified/, 'and it really verified a digest, not just existence')
})

test('R-T3: --check --allow-unverified still fails a wrong digest and a wrong magic', () => {
  const payload = Buffer.alloc(1024 * 1024 + 16, 0x41)
  payload.write('MZ', 0, 'ascii')
  const digest = createHash('sha256').update(payload).digest('hex')

  // A manifest that does not match the file must fail (no silent pass).
  fs.mkdirSync(VENDOR_DIR, { recursive: true })
  fs.writeFileSync(VENDOR_FILE, payload)
  fs.writeFileSync(
    path.join(VENDOR_DIR, 'cloudflared.manifest.json'),
    JSON.stringify({ version: '2026.9.1', sha256: 'deadbeef', file: 'cloudflared-windows-amd64.exe' }),
  )
  const mismatch = runFetchScript(['--check', '--allow-unverified'], { version: '2026.9.1' })

  // Garbage magic with no manifest must also fail the weak check.
  fs.mkdirSync(VENDOR_DIR, { recursive: true })
  fs.writeFileSync(VENDOR_FILE, Buffer.alloc(1024 * 1024 + 16, 0x41))
  const wrongMagic = runFetchScript(['--check', '--allow-unverified'], { version: '2026.9.1' })

  assert.equal(mismatch.status, 1, 'a recorded-but-wrong digest is a real mismatch')
  assert.match(mismatch.stderr, /digest mismatch/, 'and it says so')
  assert.equal(wrongMagic.status, 1, 'a file that is not a plausible image fails the weak check')
  assert.match(wrongMagic.stderr, /weak check failed/, 'and the reason names the magic check')
})

test('R-T10: the fetch argv pins https for the request AND redirects, and bounds the chain', () => {
  const src = fs.readFileSync(FETCH_SCRIPT, 'utf8')
  const argv = /spawn\(\s*'curl',\s*\[([\s\S]*?)\],\s*\{\s*stdio/.exec(src)?.[1] ?? ''
  assert.ok(argv.length > 0, 'the curl argv shape changed — update this pin with it')
  for (const flag of ['--proto', '=https', '--proto-redir', '=https', '--max-redirs', '3']) {
    assert.match(argv, new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `curl argv must carry ${flag}`)
  }
  assert.match(src, /looksLikeTargetBinary/, 'and the artifact is magic-checked before landing')
})

test('R-T2: the fetch script probes BEFORE landing and never leaves the broken file', () => {
  const src = fs.readFileSync(FETCH_SCRIPT, 'utf8')
  const probeAt = src.indexOf("spawn(tempFile, ['--version']")
  const landAt = src.indexOf('fs.renameSync(tempFile, vendorFile)')
  assert.ok(probeAt > 0, 'the probe must run against the .download artifact')
  assert.ok(landAt > probeAt, 'the probe must come BEFORE the rename into vendor/ (that order was the bug)')
  assert.doesNotMatch(
    src,
    /spawn\(vendorFile, \['--version'\]/,
    'probing the landed file is what left a dead binary in vendor/ for ever',
  )
  assert.match(src, /fs\.rmSync\(tempFile, \{ force: true \}\)[\s\S]{0,200}fail\(`--version exited/, 'a failed probe removes the artifact')
})

// ---------------------------------------------------------------------------
// WP-OPS-BRIDGE B2 / M5 — the mux monitor may never reject into the host.
// ---------------------------------------------------------------------------

test('M5: startMuxMonitor catches a rejected monitor instead of leaking it to the host', async () => {
  // Structural half of the same item: the `.catch()` has to come BEFORE the
  // `.finally()`, otherwise the chained promise is still rejected and nobody
  // handles it — inside the host process.
  const source = fs.readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')
  const body = source.slice(source.indexOf('startMuxMonitor() {'))
  const slice = body.slice(0, body.indexOf('\n  }'))
  assert.ok(slice.includes('.catch('), 'no .catch on the monitor task')
  assert.ok(slice.indexOf('.catch(') < slice.indexOf('.finally('), '.catch must precede .finally')

  const rejections = []
  const onRejection = (reason) => rejections.push(String(reason))
  process.on('unhandledRejection', onRejection)
  const t = await startBridge()
  try {
    t.bridge.muxMonitor = { monitorMux: () => Promise.reject(new Error('monitor exploded')) }
    t.bridge.startMuxMonitor()
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(rejections, [], 'the rejection was handled inside the bridge')
    assert.equal(t.bridge.muxTask, undefined, 'a dead task does not block the next start')
    assert.equal(t.bridge.muxAbort, undefined, 'and its abort is released too')
  } finally {
    process.removeListener('unhandledRejection', onRejection)
    await t.stop()
  }
})

test('M5: a harness URL getter that throws is survived inside the loop', async () => {
  // The host surface can be gone already while the monitor is still looping:
  // `webServer.port` on a disposed proxy throws a TypeError. That used to leave
  // `monitorMux` through the top of the while, which is how the rejection in the
  // case above was really produced.
  const logged = []
  const monitor = createMuxMonitor({
    harnessUrl: () => {
      throw new TypeError('cannot read properties of undefined (reading port)')
    },
    innerAuth: { ready: async () => undefined },
    pendingQuestions: new Map(),
    log: (level, message) => logged.push(`${level} ${message}`),
    now: () => Date.now(),
    consumeMuxEnvelope: () => {},
    setEventClientId: () => {},
  })
  const abort = new AbortController()
  const running = monitor.monitorMux(abort.signal)
  await new Promise((resolve) => setTimeout(resolve, 30))
  abort.abort()
  await running
  assert.ok(logged.some((line) => line.startsWith('warn') && line.includes('no harness URL')), logged.join(' | '))
})

// ---------------------------------------------------------------------------
// WP-OPS-BRIDGE B2 / M12 + X4⑦ — the carrier child on host exit, and what an
// unexpected tunnel death costs in signed-out handsets.
// ---------------------------------------------------------------------------

test('M12: the live tunnel child is terminated if the host exits around it', async () => {
  const kills = []
  const child = {
    once: () => {},
    kill: (signal) => {
      kills.push(signal ?? 'SIGTERM')
      return true
    },
    exitCode: null,
    signalCode: null,
  }
  const before = process.listenerCount('exit')
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: async () => ({
        url: 'https://exit-hook.trycloudflare.com',
        provider: 'cloudflare',
        process: child,
        stop: async () => {},
      }),
    },
  })
  try {
    await t.bridge.toggleTunnel(true)
    assert.equal(process.listenerCount('exit'), before + 1, 'one host-exit hook is registered while a tunnel is live')
    t.bridge.tunnelExitCleanup?.()
    assert.ok(kills.length >= 1, 'the hook terminates the child')
    assert.equal(kills[0], 'SIGTERM')
    await t.bridge.toggleTunnel(false)
    assert.equal(process.listenerCount('exit'), before, 'stopping the tunnel removes the hook again')
    // Toggling twice in a row must not accumulate listeners.
    await t.bridge.toggleTunnel(true)
    await t.bridge.toggleTunnel(false)
    assert.equal(process.listenerCount('exit'), before, 'no listener leak across toggles')
  } finally {
    await t.stop()
  }
})

test('X4⑦: an unexpected tunnel death reports how many handsets it signed out', async () => {
  const lines = []
  const child = { once: (_event, handler) => { child.handler = handler }, kill: () => true, exitCode: null, signalCode: null }
  const t = await startBridge({
    bridgeOptions: {
      log: (level, message) => lines.push(`${level} ${message}`),
      createCloudflareTunnel: async () => ({
        url: 'https://dies.trycloudflare.com',
        provider: 'cloudflare',
        process: child,
        stop: async () => {},
      }),
    },
  })
  try {
    await t.pairMobile('PocketDies/1.0')
    // A second handset needs a fresh single-use token, and rotating it here is
    // beside the point: what the item asks is that the count of handsets the
    // death signed out is IN THE LINE, whatever that count is.
    const attached = t.bridge.sessions.size
    assert.ok(attached >= 1, 'at least one handset is attached')
    await t.bridge.toggleTunnel(true)
    assert.equal(t.bridge.tunnelActive, true)
    child.handler?.()
    const reported = lines.filter((line) => line.includes('tunnel closed unexpectedly'))
    assert.ok(reported.length >= 1, lines.join(' | '))
    assert.match(reported.at(-1), new RegExp(`signedOut=${String(attached)}\\b`), 'the count of signed-out devices is in the line')
    assert.match(reported.at(-1), /parked=/, 'and so is the count of parked (resumable) entries')
    assert.equal(t.bridge.sessions.size, 0, 'and they really were dropped')
  } finally {
    await t.stop()
  }
})

const fakeTunnelSeam = {
  createCloudflareTunnel: async () => ({
    url: 'https://mode-switch.trycloudflare.com',
    provider: 'cloudflare',
    stop: async () => {},
    process: { once: () => {} },
  }),
}

test('M4: switching the tunnel on is not blocked by a connected phone', async () => {
  const t = await startBridge({ bridgeOptions: fakeTunnelSeam })
  try {
    await t.pairMobile('PocketMode/1.0')
    assert.ok(t.bridge.sessions.size > 0, 'a device is connected')
    const desktop = await t.pairDesktop()
    const res = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers: { Cookie: desktop, 'content-type': 'application/json' },
      body: JSON.stringify({ enable: true }),
    })
    assert.equal(res.status, 200, 'the switch is answered, not refused')
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.active, true)
    assert.equal(t.bridge.tunnelActive, true, 'the tunnel did come up')
  } finally {
    await t.stop()
  }
})

test('M4: switching the tunnel off is not blocked by a connected phone either', async () => {
  const t = await startBridge({ bridgeOptions: fakeTunnelSeam })
  try {
    // Pair first, then bring the tunnel up under that phone, then take it down:
    // the old `sessions.size > 0` guard refused both directions.
    const cookie = await t.pairMobile('PocketMode/1.0')
    assert.ok(t.bridge.sessions.size > 0)
    await t.bridge.toggleTunnel(true)
    assert.equal(t.bridge.tunnelActive, true)
    assert.equal(t.bridge.sessions.size, 1, 'the phone survived the switch')
    await t.bridge.toggleTunnel(false)
    assert.equal(t.bridge.tunnelActive, false, 'the tunnel came down with the phone still listed')
    assert.equal(t.bridge.sessions.size, 1)
    // And the surviving cookie still authenticates afterwards.
    const res = await httpFetch(`${t.base}/api/status`, { headers: { cookie } })
    assert.equal(res.status, 200)
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// WP-SEC-BRIDGE B1 / M8 — a tunnel launch re-issues the EPHEMERAL password, and
// never touches the durable one.
// ---------------------------------------------------------------------------

test('M8: bringing the tunnel up rotates the ephemeral password', async () => {
  const t = await startBridge({ bridgeOptions: fakeTunnelSeam })
  try {
    t.bridge.ephemeralPin = '111111'
    t.bridge.ephemeralPinExpiresAt = Date.now() + 5 * 60_000
    await t.bridge.toggleTunnel(true)
    assert.notEqual(t.bridge.ephemeralPin, '111111', 'the password shown against the previous public URL is dead')
    assert.ok(t.bridge.ephemeralPinExpiresAt > Date.now(), 'the fresh one is inside its window')
    // Still usable for a reconnect: rotating is not expiring.
    assert.equal(t.bridge.tunnelPinAcceptsReconnect(), true)
  } finally {
    await t.stop()
  }
})

test('M8: a consented durable password survives every tunnel launch', async () => {
  const durable = '482913'
  const t = await startBridge({
    bridgeOptions: {
      ...fakeTunnelSeam,
      // D-P1-2: a store holds a digest. `live` is the pre-digest shape, kept for
      // the record of what an older build wrote; nothing durable is written back.
      pairingPinStore: { load: () => ({ live: durable, legacy: true, pinConsent: true }), save: () => true },
    },
  })
  try {
    await t.bridge.toggleTunnel(true)
    const view = t.bridge.readPairingPin()
    assert.equal(view.pin, durable, 'the durable promise is not an expiry to be honoured away')
    assert.equal(view.consent, true)
    assert.equal(view.expired, false)
    await t.bridge.toggleTunnel(false)
    await t.bridge.toggleTunnel(true)
    assert.equal(t.bridge.readPairingPin().pin, durable, 'and it survives a second launch too')
  } finally {
    await t.stop()
  }
})

test('M4: an in-flight switch is reported honestly instead of racing a second tunnel', async () => {
  let release
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: () =>
        new Promise((resolve) => {
          release = resolve
        }),
    },
  })
  const headers = { Cookie: await t.pairDesktop(), 'content-type': 'application/json' }
  try {
    const launching = httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: true }),
    })
    // Wait for the launch to be the bridge's current one before asking again:
    // the two requests are concurrent, and the second must arrive while the
    // first is still in flight (a cloudflared download really does take seconds).
    for (let attempt = 0; attempt < 200 && !t.bridge.tunnelLoading; attempt++) {
      await new Promise((resolveTick) => setImmediate(resolveTick))
    }
    assert.equal(t.bridge.tunnelLoading, true, 'the switch is in progress')
    const second = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: true }),
    })
    assert.equal(second.status, 409, 'a second switch is refused while one is running')
    assert.equal((await second.json()).error, 'A tunnel switch is already in progress.')
    release({ url: 'https://late.trycloudflare.com', provider: 'cloudflare', stop: async () => {}, process: { once: () => {} } })
    const first = await launching
    assert.equal(first.status, 200, 'the switch that was allowed did complete')
    const body = await first.json()
    assert.equal(body.active, true)
    assert.equal(body.url, 'https://late.trycloudflare.com')
    assert.equal(t.bridge.tunnelActive, true)
  } finally {
    // Never leave the launch unresolved: stop() waits for it.
    release?.({ url: 'https://fallback.trycloudflare.com', provider: 'cloudflare', stop: async () => {}, process: { once: () => {} } })
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// Windows black-window reduction: extracting the cloudflared archive spawns a
// child, and a child spawned without `windowsHide` flashes a console window on
// Windows. This pin is source-level on purpose — `extractCloudflaredArchive` is
// private, so there is no seam to call it through — and it is an ANCHORED slice
// rather than a whole-file `includes`: three other `windowsHide: true` sites in
// the same file would make a whole-file check pass even after this one regressed.
// ---------------------------------------------------------------------------

test('Bug 2: the cloudflared archive extraction spawns with windowsHide', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../lib/tunnel.js', import.meta.url)), 'utf8')
  const anchor = src.indexOf("execFile('tar'")
  assert.ok(anchor > 0, 'the tar extraction call moved — re-anchor this pin instead of deleting it')
  const open = src.indexOf('{', anchor)
  const close = src.indexOf('}', open)
  assert.ok(open > anchor && close > open, 'the tar call must still carry an inline options object')
  const options = src.slice(open, close + 1)
  assert.ok(options.length < 200, 'that slice must be the options object, not the rest of the file')
  assert.match(options, /windowsHide:\s*true/, 'the extraction child must be hidden on Windows')
  assert.match(options, /timeout:\s*60000/, 'and it must keep its 60s extraction timeout')
})

// ---------------------------------------------------------------------------
// Design #3b — the named tunnel (fixed hostname, dashboard token). Same
// injection discipline as tunnel-output.test.js: a stubbed resolver and an
// injected spawner, so nothing here reaches the network or the machine cache
// chain. Assertion MESSAGES never carry the configured token — since the
// token-env fix it rides `opts.env.TUNNEL_TOKEN` instead of the argv, which
// is the one place it may appear in this file.
// ---------------------------------------------------------------------------


/** Minimal child double: readable pipes, kill recorder, close/error emitter. */
function fakeNamedChild() {
  const child = new EventEmitter()
  child.stdout = new Readable({ read() {} })
  child.stderr = new Readable({ read() {} })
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

const NAMED_STUB_ENSURE = async () => 'stubbed-cloudflared'

test('named tunnel: spawns run with the token in env, never in argv, and resolves after the grace period', async () => {
  const child = fakeNamedChild()
  const spawned = []
  const pending = startCloudflareNamedTunnel({
    port: 43127,
    token: 'ey-named-token-value',
    hostname: 'phone.example.com',
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: (bin, args, opts) => {
      spawned.push({ bin, args, opts })
      return child
    },
    graceMs: 20,
  })
  const instance = await pending
  assert.equal(instance.provider, 'cloudflare-named')
  assert.equal(instance.url, 'https://phone.example.com')
  assert.equal(spawned.length, 1, 'the injected spawner was used — nothing was really launched')
  assert.equal(spawned[0].bin, 'stubbed-cloudflared')
  assert.deepEqual(spawned[0].args, ['tunnel', '--no-autoupdate', 'run'])
  assert.equal(
    spawned[0].args.includes('ey-named-token-value'),
    false,
    'the token must not ride the argv (world-readable to local processes)'
  )
  assert.equal(
    spawned[0].opts?.env?.TUNNEL_TOKEN,
    'ey-named-token-value',
    'the token rides the TUNNEL_TOKEN environment variable instead'
  )
  assert.equal(
    Object.entries(spawned[0].opts?.env ?? {}).filter(
      ([key, value]) => key !== 'TUNNEL_TOKEN' && String(value).includes('ey-named-token-value')
    ).length,
    0,
    'the token appears in env only under TUNNEL_TOKEN'
  )
  // The pipes stay attached and draining for the life of the tunnel.
  assert.equal(child.stdout.destroyed, false)
  assert.equal(child.stderr.destroyed, false)
  await instance.stop()
  assert.deepEqual(child.killed, ['SIGTERM'], 'stop terminates the carrier')
})

test('named tunnel: an early exit rejects with the output tail and never the token', async () => {
  const child = fakeNamedChild()
  const pending = startCloudflareNamedTunnel({
    port: 43127,
    token: 'ey-named-token-value',
    hostname: 'phone.example.com',
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => child,
    graceMs: 60_000,
  })
  await new Promise((resolve) => setImmediate(resolve))
  child.stderr.push(Buffer.from('ERROR: register failed: bad credentials from dashboard', 'utf8'))
  child.emit('close', 1, null)
  await assert.rejects(pending, (error) => {
    assert.match(error.message, /exited early/)
    assert.match(error.message, /bad credentials from dashboard/, 'the tail explains the exit')
    assert.equal(
      error.message.includes('ey-named-token-value'),
      false,
      'the spawn args never ride the error message'
    )
    return true
  })
})

test('named tunnel: a spawn error rejects with the binary hint, not the args', async () => {
  const child = fakeNamedChild()
  const pending = startCloudflareNamedTunnel({
    port: 43127,
    token: 'ey-named-token-value',
    hostname: 'phone.example.com',
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => child,
    graceMs: 60_000,
  })
  await new Promise((resolve) => setImmediate(resolve))
  const spawnError = new Error('spawn stubbed-cloudflared ENOENT')
  spawnError.code = 'ENOENT'
  child.emit('error', spawnError)
  await assert.rejects(pending, (error) => {
    assert.match(error.message, /DSH_POCKET_CLOUDFLARED/)
    assert.equal(error.message.includes('ey-named-token-value'), false)
    return true
  })
})

// M-1 (2026-10-07-fix-pocket-contract-minis): the online line is the only trace
// of the port handoff — under a dashboard token the local forward target is
// whatever the Zero Trust ingress points at, not the bridge port.
test('named tunnel: the online log names the dashboard ingress target', async () => {
  const child = fakeNamedChild()
  const logs = []
  const pending = startCloudflareNamedTunnel({
    port: 49152,
    token: 'ey-named-token-value',
    hostname: 'phone.example.com',
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => child,
    graceMs: 20,
    log: (message) => logs.push(message),
  })
  const instance = await pending
  const online = logs.filter((line) => line.includes('Named tunnel online'))
  assert.equal(online.length, 1, 'exactly one online line')
  assert.ok(online[0].includes('Named tunnel online: https://phone.example.com'))
  assert.ok(
    online[0].includes('http://127.0.0.1:49152'),
    'the online line carries the port the dashboard ingress must point at'
  )
  await instance.stop()
})

// L-2 (2026-10-07-fix-pocket-contract-minis): storage caps the tunnel hostname
// at the pairing-QR budget — the fixed 63-byte URL prefix + hostname must fit
// BYTE_CAPACITY at MAX_VERSION. Single-sourced since
// 2026-10-07-fix-pocket-hostname-cap-single-source: every cap site (settings-store
// read and merge, the panel endpoint's 400) reads TUNNEL_HOSTNAME_MAX_LENGTH
// (lib/constants.js), and the boundaries below are DERIVED from that constant —
// hardening any consumer back to a private literal goes red here, while changing
// the constant moves every gate together. The bridge's DNS-shape 253 check is a
// different concern and stays.
const HOSTNAME_SUFFIX = '.example.com'
const hostnameOfLength = (n) => 'a'.repeat(n - HOSTNAME_SUFFIX.length) + HOSTNAME_SUFFIX

test('settings store: a hostname past the QR-budget cap is dropped on read and on write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pocket-hostname-cap-'))
  try {
    const atCap = hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH)
    const overCap = hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH + 1)
    assert.equal(atCap.length, TUNNEL_HOSTNAME_MAX_LENGTH)
    assert.equal(overCap.length, TUNNEL_HOSTNAME_MAX_LENGTH + 1)
    const store = createSettingsStore(dir)
    // Read side: a hand-edited file keeps an at-cap hostname in full...
    fs.writeFileSync(
      path.join(dir, SETTINGS_FILE_NAME),
      JSON.stringify({ notify: { channel: 'off', key: '', enabled: false }, tunnel: { token: '', hostname: atCap } }),
      'utf8'
    )
    assert.equal(store.load().tunnel.hostname, atCap)
    // ...and an over-budget one falls back to the default on read.
    fs.writeFileSync(
      path.join(dir, SETTINGS_FILE_NAME),
      JSON.stringify({ notify: { channel: 'off', key: '', enabled: false }, tunnel: { token: '', hostname: overCap } }),
      'utf8'
    )
    assert.equal(store.load().tunnel.hostname, '', 'an over-cap hostname reads back as the default')
    // Write side: at-cap is kept verbatim...
    assert.equal(store.save({ tunnel: { hostname: atCap } }), true)
    assert.equal(store.load().tunnel.hostname, atCap)
    // ...and an over-budget patch field is discarded, the stored value untouched.
    assert.equal(store.save({ tunnel: { hostname: overCap } }), true)
    assert.equal(store.load().tunnel.hostname, atCap, 'the over-cap patch was not applied')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// The single source has a WHY worth pinning: the cap is exactly what the pairing
// QR can still render. Build the real pairing URL shape (63 fixed bytes + the
// hostname) and walk the real encoder — at the cap it must encode, one past the
// cap selectVersion() must throw. This is the tripwire the JSDoc blocks in
// lib/constants.js and lib/qr-svg.js promise: raise the cap without raising QR
// capacity (or shrink the capacity under the cap) and this test goes red.
test('tunnel hostname cap tracks the pairing-QR budget: renders at the cap, throws one past it', () => {
  const pairingUrl = (hostname) => `https://${hostname}/pair?token=${'a'.repeat(43)}`
  assert.doesNotThrow(() => encodeQr(pairingUrl(hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH))))
  assert.throws(() => encodeQr(pairingUrl(hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH + 1))))
})

test('desktop tunnel config: masked readback, hostname validation, desktop gate', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-pocket-tunnelcfg-'))
  const t = await startBridge({ bridgeOptions: { settingsStore: createSettingsStore(dir) } })
  try {
    // No desktop session → 403, on read and write both.
    assert.equal((await httpFetch(`${t.base}/desktop/tunnel/config`)).status, 403)
    assert.equal(
      (
        await httpFetch(`${t.base}/desktop/tunnel/config`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: 'T0KEN-value-123456', hostname: 'phone.example.com' }),
        })
      ).status,
      403
    )
    const desktop = await t.pairDesktop()
    const fresh = await httpFetch(`${t.base}/desktop/tunnel/config`, { headers: { Cookie: desktop } })
    assert.deepEqual(await fresh.json(), { ok: true, tokenMasked: '', hostname: '' })
    // Save token + hostname; the readback masks the token and keeps the hostname.
    const save = await httpFetch(`${t.base}/desktop/tunnel/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: desktop },
      body: JSON.stringify({ token: 'T0KEN-value-123456', hostname: 'phone.example.com' }),
    })
    assert.equal(save.status, 200)
    const saved = await save.json()
    assert.equal(saved.hostname, 'phone.example.com')
    assert.match(saved.tokenMasked, /…/)
    assert.equal(saved.tokenMasked.includes('T0KEN-value-123456'), false)
    // A malformed hostname is refused, and the store keeps its previous shape.
    assert.equal(
      (
        await httpFetch(`${t.base}/desktop/tunnel/config`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Cookie: desktop },
          body: JSON.stringify({ hostname: 'not a hostname' }),
        })
      ).status,
      400
    )
    // A hostname past the storage cap is refused outright, not
    // accept-and-silently-dropped: the endpoint must not answer ok for a
    // save the store would never make (L-3). The boundary derives from the
    // same constant the endpoint reads — a private literal there goes red here.
    const tooLong = hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH + 1)
    assert.equal(tooLong.length, TUNNEL_HOSTNAME_MAX_LENGTH + 1)
    assert.equal(
      (
        await httpFetch(`${t.base}/desktop/tunnel/config`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Cookie: desktop },
          body: JSON.stringify({ hostname: tooLong }),
        })
      ).status,
      400
    )
    // At the cap exactly, the save goes through and sticks.
    const atCap = hostnameOfLength(TUNNEL_HOSTNAME_MAX_LENGTH)
    assert.equal(atCap.length, TUNNEL_HOSTNAME_MAX_LENGTH)
    const atCapSave = await httpFetch(`${t.base}/desktop/tunnel/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: desktop },
      body: JSON.stringify({ hostname: atCap }),
    })
    assert.equal(atCapSave.status, 200)
    assert.equal((await atCapSave.json()).hostname, atCap)
    // A partial save (hostname only) must not wipe the stored token.
    const partial = await httpFetch(`${t.base}/desktop/tunnel/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Cookie: desktop },
      body: JSON.stringify({ hostname: 'other.example.com' }),
    })
    assert.equal(partial.status, 200)
    assert.equal((await partial.json()).hostname, 'other.example.com')
    const readback = await httpFetch(`${t.base}/desktop/tunnel/config`, { headers: { Cookie: desktop } })
    const readbackBody = await readback.json()
    assert.notEqual(readbackBody.tokenMasked, '', 'the partial save kept the stored token')
    assert.equal(JSON.stringify(readbackBody).includes('T0KEN-value-123456'), false)
    // The quick/named selection reads the same store: token+hostname configured
    // here is exactly what startCloudflareInstance consults on the next toggle.
    const stored = createSettingsStore(dir).load()
    assert.equal(stored.tunnel.hostname, 'other.example.com')
    assert.equal(stored.tunnel.token, 'T0KEN-value-123456')
  } finally {
    await t.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ============================================================================
// Report §8 P0 (2026-10-24). The report's own boundary holds here: the changes
// are justified by code facts, while the severity comes from peers' archives.
// P0-1 — cloudflared must dial the Cloudflare edge itself, so the proxy
// variables the desktop shell exports must not reach the child. P0-3 — the
// edge leg is pinned to http2, because a blackholed QUIC leg still lets
// cloudflared print a hostname. P0-2 — the sockets we own stay alive.
// ============================================================================

// Enumerated, not matched with `/_proxy$/i`: that suffix is exactly what the
// implementation used to leak `NODE_USE_ENV_PROXY` through, so a filter with
// the same regex would let the bug prove itself innocent.
const PROXY_ENV_KEYS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'ftp_proxy', 'no_proxy',
]

test('P0-1: cloudflared env drops every proxy variable and keeps the rest', () => {
  const env = buildCloudflaredEnv({
    PATH: '/usr/bin',
    HTTP_PROXY: 'http://127.0.0.1:7890',
    https_proxy: 'http://127.0.0.1:7890',
    ALL_PROXY: 'socks5://127.0.0.1:7891',
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost',
    TUNNEL_TOKEN: 'keep-me',
    NODE_USE_ENV_PROXY: '1',
    CDP_PROXY_PORT: '41770',
  })
  assert.deepEqual(
    Object.keys(env).sort(),
    ['CDP_PROXY_PORT', 'NODE_USE_ENV_PROXY', 'PATH', 'TUNNEL_TOKEN'],
    'exactly the non-proxy keys survive — a suffix filter also eats NODE_USE_ENV_PROXY'
  )
  assert.equal(env.PATH, '/usr/bin', 'the rest of the environment still reaches the child')
  assert.equal(env.TUNNEL_TOKEN, 'keep-me', 'the named-tunnel token survives the strip')
})

test('P0-1: a proxy in the shell environment never reaches the named tunnel child', async () => {
  const child = fakeNamedChild()
  const spawned = []
  const saved = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    https_proxy: process.env.https_proxy,
    NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY,
  }
  process.env.HTTP_PROXY = 'http://127.0.0.1:7890'
  process.env.https_proxy = 'http://127.0.0.1:7890'
  process.env.NODE_USE_ENV_PROXY = '1'
  try {
    const instance = await startCloudflareNamedTunnel({
      port: 43127,
      token: 'ey-named-token-value',
      hostname: 'phone.example.com',
      ensureImpl: NAMED_STUB_ENSURE,
      spawnImpl: (bin, args, opts) => {
        spawned.push({ bin, args, opts })
        return child
      },
      graceMs: 20,
    })
    assert.deepEqual(
      Object.keys(spawned[0].opts?.env ?? {}).filter((key) => PROXY_ENV_KEYS.includes(key)),
      [],
      'the shell proxy must not ride into the cloudflared child'
    )
    assert.equal(
      spawned[0].opts.env.NODE_USE_ENV_PROXY,
      '1',
      "and Node's own proxy switch is not collateral damage"
    )
    await instance.stop()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('P0-3: the quick tunnel argv pins http2 and its env carries no proxy', async () => {
  const spawned = []
  const saved = process.env.HTTP_PROXY
  process.env.HTTP_PROXY = 'http://127.0.0.1:7890'
  try {
    const pending = startQuickTunnelNoProxy({
      port: 43128,
      ensureImpl: async () => 'stubbed-cloudflared',
      spawnImpl: (bin, args, opts) => {
        spawned.push({ bin, args, opts })
        throw new Error('captured — nothing was really launched')
      },
      timeoutMs: 20,
    })
    await assert.rejects(pending)
    assert.deepEqual(
      spawned[0].args,
      ['tunnel', '--url', 'http://127.0.0.1:43128', '--protocol', 'http2'],
      'the quick tunnel must not leave the edge protocol on QUIC'
    )
    assert.deepEqual(
      Object.keys(spawned[0].opts?.env ?? {}).filter((key) => PROXY_ENV_KEYS.includes(key)),
      [],
      'the quick tunnel child is stripped too'
    )
  } finally {
    if (saved === undefined) delete process.env.HTTP_PROXY
    else process.env.HTTP_PROXY = saved
  }
})

test('P0-2: the bridge server arms keepalive on every socket it accepts', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../lib/bridge.js', import.meta.url)), 'utf8')
  assert.match(
    src,
    /\.on\('connection', \(socket\) => socket\.setKeepAlive\(true, 20_000\)\)/,
    'an idle socket must keep itself alive — dropping it leaves nothing in either log'
  )
})
// ---------------------------------------------------------------------------
// 2026-10-24 — change 2026-10-24-pocket-send-loss-and-tunnel-p0, B4 / B5.
//
// P0-1 (报告 §8) 剩两个缺口：子进程在 URL 交出去之后死掉无人接应，以及重复
// start 叠进程。P0-2 上一批只做了服务面的一半：socket 探活挂了，但 Node 自己的
// idle 计时器（默认 5 s）会先掐断连接，探活等于白挂。
// ---------------------------------------------------------------------------

test('B4: only a refused credential is fatal — a transient exit is worth another dial', () => {
  assert.equal(isFatalCloudflaredError('failed to unmarshal quick Tunnel: invalid tunnel secret'), true,
    'a rejected secret cannot be retried away')
  assert.equal(isFatalCloudflaredError('ERROR: Request failed: 401 Unauthorized'), true)
  assert.equal(isFatalCloudflaredError('invalid token in tunnel credentials file: /root/.cloudflared/cert.pem'), true)
  assert.equal(isFatalCloudflaredError('not a valid tunnel: could not find tunnel abc'), true)
  assert.equal(isFatalCloudflaredError('failed to dial edge: connect: connection refused'), false,
    'a refused dial is what the next attempt is for')
  assert.equal(isFatalCloudflaredError(''), false)
  assert.equal(isFatalCloudflaredError(undefined), false)
  // 用户现场原句（2026-12-14 重启桌面端后）：铸隧道的响应体不是 JSON，凭据没有参与判定。
  assert.equal(isFatalCloudflaredError("failed to unmarshal quick Tunnel: invalid character 'e' looking for beginning of value"), false,
    'Go json failing on a non-JSON mint body is a remote condition, not a refused credential')

  // 同一个尾巴现在归可重试谓词管；谓词是正向的，别类失败一律不进重试。
  assert.equal(isRetryableQuickTunnelStartError('failed to request quick Tunnel: dial tcp: lookup api.trycloudflare.com: no such host'), true)
  assert.equal(isRetryableQuickTunnelStartError('Create Tunnel API call failed: 502'), true)
  assert.equal(isRetryableQuickTunnelStartError('failed to unmarshal quick Tunnel: unexpected end of JSON input'), true)
  assert.equal(isRetryableQuickTunnelStartError('failed to dial edge: connect: connection refused'), false,
    'the predicate is narrow: an edge dial failure is not a mint-leg failure')
  assert.equal(isRetryableQuickTunnelStartError('invalid tunnel secret'), false,
    'a refused credential stays off the retry ladder')
  assert.equal(isRetryableQuickTunnelStartError(''), false)
})

test('B4: an early exit caused by a refused credential is tagged so the caller stops re-dialling', async () => {
  const fatalChild = fakeNamedChild()
  const fatalPending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => fatalChild,
  })
  // start() 先 await ensureImpl 才 spawn，监听器是 spawn 之后挂的；不等一轮就 emit，
  // 事件会掉在地上，断言最后是「30 s 超时」走了同一段 finishReject 而假绿。
  await new Promise((resolve) => setTimeout(resolve, 0))
  fatalChild.stderr.push(Buffer.from('failed to unmarshal quick Tunnel: invalid tunnel secret\n', 'utf8'))
  fatalChild.exitCode = 1
  fatalChild.emit('close', 1, null)
  const fatalError = await fatalPending.then(() => null, (error) => error)
  assert.ok(fatalError, 'the start rejects instead of resolving a URL that never came')
  assert.match(fatalError.message, /exited unexpectedly with code 1/, 'the early-exit leg, not the timeout leg')
  assert.equal(fatalError.fatal, true, 'the caller can tell this apart from a transient exit')
  assert.equal(fatalError.code, 'tunnel/fatal')
  assert.match(fatalError.message, /invalid tunnel secret/, 'and the tail still explains it')

  // 对照：同样的早退，但错因是暂时的 ⇒ 不带 fatal 标记，重连仍由调用方决定。
  const plainChild = fakeNamedChild()
  const plainPending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => plainChild,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  plainChild.stderr.push(Buffer.from('failed to dial edge: connection refused\n', 'utf8'))
  plainChild.exitCode = 1
  plainChild.emit('close', 1, null)
  const plainError = await plainPending.then(() => null, (error) => error)
  assert.match(plainError.message, /exited unexpectedly with code 1/)
  assert.equal(plainError.fatal, undefined, 'a transient exit is not a credential problem')
  assert.equal(plainError.code, undefined)
})

test('B4: a carrier that dies after the URL was handed out reports its exit exactly once', async () => {
  const child = fakeNamedChild()
  const exits = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => child,
    onExit: (info) => exits.push(info),
  })
  child.stderr.push(Buffer.from('compiling https://aaa-11.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const instance = await pending
  assert.equal(instance.url, 'https://aaa-11.trycloudflare.com')
  assert.equal(exits.length, 0, 'a tunnel that is still up reports nothing')

  // 真机上 SIGTERM 之后还会再来一次 close：报告必须在 decided 之后仍然发且只发一次。
  child.emit('close', 1, null)
  assert.equal(exits.length, 1, 'the exit is no longer swallowed by `decided`')
  assert.deepEqual(exits[0], { code: 1, signal: null, fatal: false })
  child.emit('close', 1, 'SIGTERM')
  assert.equal(exits.length, 1, 'and a second close does not report a second death')
})

test('B4: a named tunnel reports its exit the same way, once', async () => {
  const child = fakeNamedChild()
  const exits = []
  const pending = startCloudflareNamedTunnel({
    port: 43127,
    token: 'ey-named-token-value',
    hostname: 'phone.example.com',
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: () => child,
    graceMs: 20,
    onExit: (info) => exits.push(info),
  })
  const instance = await pending
  assert.equal(instance.url, 'https://phone.example.com')
  assert.equal(exits.length, 0)
  child.emit('close', 0, null)
  child.emit('close', 0, null)
  assert.equal(exits.length, 1, 'one death, one report')
  assert.equal(exits[0].code, 0)
})

test('B4: a second quick start terminates the carrier that still holds the old URL', async () => {
  const first = fakeNamedChild()
  const second = fakeNamedChild()
  let spawned = 0
  const spawnImpl = () => {
    spawned += 1
    return spawned === 1 ? first : second
  }
  const firstPending = startQuickTunnelNoProxy({ port: 43127, ensureImpl: NAMED_STUB_ENSURE, spawnImpl })
  first.stderr.push(Buffer.from('compiling https://aaa-11.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const firstInstance = await firstPending
  assert.equal(firstInstance.url, 'https://aaa-11.trycloudflare.com')
  assert.deepEqual(first.killed, [], 'being started does not kill a carrier')

  const secondPending = startQuickTunnelNoProxy({ port: 43127, ensureImpl: NAMED_STUB_ENSURE, spawnImpl })
  // start() 先 await ensureImpl 才 spawn，所以得让出一轮宏任务再断言。
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(first.killed, ['SIGTERM'],
    'the replaced carrier is terminated instead of left racing over the same local port')
  second.stderr.push(Buffer.from('compiling https://bbb-22.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const secondInstance = await secondPending
  assert.equal(secondInstance.url, 'https://bbb-22.trycloudflare.com')
  assert.deepEqual(second.killed, [], 'and only the new one is live')
  assert.notEqual(first.exitCode, null, 'the old handle is gone, not merely forgotten')
  await secondInstance.stop()
})

// ---------------------------------------------------------------------------
// 2026-12-14 — change 2026-12-14-fix-pocket-tunnel-fatal-misclass, Task 2.
//
// The mint leg now gets a bounded redial. Every case injects
// `startRetryDelays: [0, 0]`, so nothing waits; the assertions are about who
// was dialled, how many times, and what the caller is handed at the end.
// ---------------------------------------------------------------------------

/** Poll on macrotasks until `predicate()` holds; fail the test after ~200 ticks. */
async function waitForDial(predicate, label) {
  for (let tick = 0; tick < 200; tick += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  assert.fail(`timed out waiting for ${label}`)
}

/** A spawn stub that records each child it hands out. */
function recordingSpawn(made) {
  return () => {
    const child = fakeNamedChild()
    made.push(child)
    return child
  }
}

test('start retry: a mint-body decode failure is re-dialled and the second attempt wins', async () => {
  const made = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [0, 0],
  })
  await waitForDial(() => made.length === 1, 'the first dial')
  made[0].stderr.push(Buffer.from('failed to unmarshal quick Tunnel: unexpected end of JSON input\n', 'utf8'))
  made[0].exitCode = 1
  made[0].emit('close', 1, null)
  await waitForDial(() => made.length === 2, 'the second dial')
  made[1].stderr.push(Buffer.from('compiling https://ccc-33.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const instance = await pending
  assert.equal(instance.url, 'https://ccc-33.trycloudflare.com')
  assert.equal(made.length, 2, 'one decode failure buys exactly one more dial, and the second one wins')
})

test('start retry: a credential refusal is never re-dialled', async () => {
  const made = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [0, 0],
  })
  await waitForDial(() => made.length === 1, 'the first dial')
  // 这条尾巴同时命中可重试模式，所以它守的是 fatal 短路本身。
  made[0].stderr.push(Buffer.from('failed to unmarshal quick Tunnel: invalid tunnel secret\n', 'utf8'))
  made[0].exitCode = 1
  made[0].emit('close', 1, null)
  await assert.rejects(pending, (error) => {
    assert.equal(made.length, 1, 'the ladder must not redial a token this leg does not have to give')
    assert.equal(error.fatal, true)
    assert.equal(error.code, 'tunnel/fatal')
    assert.equal(error.startAttempts, undefined, 'no ladder was spent, so there is no count to report')
    return true
  })
})

test('start retry: the ladder is bounded and reports how many attempts were spent', async () => {
  const made = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [0, 0],
  })
  for (let dial = 1; dial <= 3; dial += 1) {
    await waitForDial(() => made.length === dial, `dial ${dial}`)
    made[dial - 1].stderr.push(Buffer.from('failed to request quick Tunnel: lookup api.trycloudflare.com: no such host\n', 'utf8'))
    made[dial - 1].exitCode = 1
    made[dial - 1].emit('close', 1, null)
  }
  await assert.rejects(pending, (error) => {
    assert.equal(made.length, 3, 'two delays mean three dials and then no more')
    assert.equal(error.startAttempts, 3, 'the caller can see what the ladder cost')
    assert.equal(error.fatal, undefined, 'a spent ladder is a transient failure, not a credential verdict')
    assert.match(error.message, /exited unexpectedly with code 1/, 'the message keeps the last attempt own wording')
    assert.match(error.message, /failed to request quick Tunnel/, 'and its tail, not a retry preface')
    return true
  })
})

test('start retry: a spawn error is not re-dialled', async () => {
  const made = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [0, 0],
  })
  await waitForDial(() => made.length === 1, 'the first dial')
  made[0].emit('error', Object.assign(new Error('spawn stubbed-cloudflared ENOENT'), { code: 'ENOENT' }))
  await assert.rejects(pending, (error) => {
    assert.equal(made.length, 1, 'a child that never started has no tail and no redial')
    assert.match(error.message, /ENOENT/)
    return true
  })
})

// The two takeover windows the redial has to stand down in: during the wait
// (the new post-sleep check) and inside the failure tick (the check in `catch`).
test('start retry: a takeover during the wait is not redialled and keeps its carrier', async () => {
  const made = []
  const logs = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [40],
    timeoutMs: 400,
    log: (line) => logs.push(line),
  })
  const settled = pending.then((value) => ({ value }), (error) => ({ error }))
  await waitForDial(() => made.length === 1, 'the first dial')
  made[0].stderr.push(Buffer.from('failed to request quick Tunnel: lookup api.trycloudflare.com: no such host\n', 'utf8'))
  made[0].exitCode = 1
  made[0].emit('close', 1, null)

  // The second tap lands inside the 40 ms wait and owns the slot from then on.
  const second = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    timeoutMs: 400,
  })
  await waitForDial(() => made.length === 2, 'the takeover dial')
  made[1].stderr.push(Buffer.from('compiling https://bbb-22.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const carrier = await second

  const outcome = await settled
  assert.equal(carrier.url, 'https://bbb-22.trycloudflare.com', 'the takeover owns the tunnel')
  assert.equal(made.length, 2, 'the surrendered start must not dial a third time')
  assert.deepEqual(made[1].killed, [], 'the live carrier is left alone')
  assert.equal(outcome.error.startAttempts, 1, 'the caller can see the rung that was spent before yielding')
  assert.match(outcome.error.message, /failed to request quick Tunnel/, 'the error keeps its own tail')
  assert.ok(logs.some((line) => line.includes('reason=takeover')), 'the surrender is named in the log')
  await carrier.stop()
})

test('start retry: a takeover inside the failure tick owns the slot and the redial stands down', async () => {
  const made = []
  const logs = []
  const pending = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    startRetryDelays: [0],
    timeoutMs: 400,
    log: (line) => logs.push(line),
  })
  const settled = pending.then((value) => ({ value }), (error) => ({ error }))
  await waitForDial(() => made.length === 1, 'the first dial')
  // Queue the second tap first, so its ensure continuation reaches the slot
  // ahead of the catch continuation this same tick is about to release.
  const second = startQuickTunnelNoProxy({
    port: 43127,
    ensureImpl: NAMED_STUB_ENSURE,
    spawnImpl: recordingSpawn(made),
    timeoutMs: 400,
  })
  made[0].stderr.push(Buffer.from('failed to request quick Tunnel: lookup api.trycloudflare.com: no such host\n', 'utf8'))
  made[0].exitCode = 1
  made[0].emit('close', 1, null)
  await waitForDial(() => made.length === 2, 'the takeover dial')
  made[1].stderr.push(Buffer.from('compiling https://bbb-22.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
  const carrier = await second

  const outcome = await settled
  assert.equal(carrier.url, 'https://bbb-22.trycloudflare.com', 'the same-tick tap owns the tunnel')
  assert.equal(made.length, 2, 'the catch-time check stands the redial down')
  assert.deepEqual(made[1].killed, [], 'the live carrier is left alone')
  assert.equal(outcome.error.startAttempts, undefined, 'no rung was entered, so there is no count to report')
  assert.equal(logs.some((line) => line.includes('retrying attempt=')), false, 'the redial never started')
  await carrier.stop()
})

test('P0-2: the idle window is raised to 20 s; the probe never lands after the timeout it shares (AC3.5)', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../lib/bridge.js', import.meta.url)), 'utf8')
  const probe = Number(/setKeepAlive\(true, ([\d_]+)\)/.exec(src)[1].replaceAll('_', ''))
  const keepAlive = Number(/server\.keepAliveTimeout = ([\d_]+)/.exec(src)[1].replaceAll('_', ''))
  const headers = Number(/server\.headersTimeout = ([\d_]+)/.exec(src)[1].replaceAll('_', ''))
  assert.equal(keepAlive, 20_000, 'the idle window is raised from the Node default 5 s to 20 s')
  assert.ok(probe <= keepAlive,
    'AC3.5: the probe must not land after the idle timeout; at equal 20 s values they expire together, so the real gain is 5 s -> 20 s, not a probe that beats the close')
  assert.ok(headers > keepAlive, 'Node throws ERR_INVALID_ARG_VALUE at the first request when this pair is inverted')

  // AC3.5 的口径：`lib/` 全域从 0 命中变成 ≥1。
  const libDir = fileURLToPath(new URL('../lib/', import.meta.url))
  const hits = fs.readdirSync(libDir)
    .filter((name) => name.endsWith('.js'))
    .filter((name) => /setKeepAlive|new http\.Agent/.test(fs.readFileSync(path.join(libDir, name), 'utf8')))
  assert.ok(hits.length >= 1, 'the keepalive must live in the shipped lib, not only in a test double')
})

// ---------------------------------------------------------------------------
// W3 (2026-10-24-pocket-tunnel-resilience) — A1: bounded auto-revive.
//
// Nothing here mocks the death. The seam under test is the delay ladder
// (`options.tunnelAutoReviveDelays`), so the production 2 s / 8 s / 30 s is
// never waited out; everything else is the real path — a real child process
// really dies, `toggleTunnel` really launches, and the `fatal` verdict really
// comes from `lib/tunnel.js` reading cloudflared's own output tail. There is no
// `{ fatal: true }` stand-in instance anywhere in this block, because at death
// time no such field exists (`lib/tunnel.js` reports it via `options.onExit`,
// which the bridge does not pass).
// ---------------------------------------------------------------------------

/** A real child process that stays alive until somebody kills it. */
function liveTunnelChild() {
  return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
}

/** The bridge's own fake carrier: a real process, a real close event. */
function realCarrier() {
  const child = liveTunnelChild()
  return {
    child,
    instance: {
      url: 'https://flaky.trycloudflare.com',
      provider: 'cloudflare',
      process: child,
      stop: async () => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      },
    },
  }
}

/** Poll until `predicate()` holds; fail loudly instead of hanging. */
async function waitForReviveState(predicate, description, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`timed out waiting for ${description}`)
}

/** Kill a real carrier and wait for the death the bridge has to react to. */
async function killCarrier(child) {
  const closed = new Promise((resolve) => child.once('close', resolve))
  process.kill(child.pid)
  await closed
}

test('auto-revive constants (AC1.1): three tries, 2 s / 8 s / 30 s', () => {
  assert.equal(TUNNEL_AUTO_REVIVE_MAX, 3)
  assert.deepEqual([...TUNNEL_AUTO_REVIVE_BACKOFF_MS], [2000, 8000, 30000])
  assert.ok(Object.isFrozen(TUNNEL_AUTO_REVIVE_BACKOFF_MS), 'the ladder is frozen, not a mutable module-level array')
})

/** Run `fn` with DSH_POCKET_TUNNEL_AUTOREVIVE set (or unset) and restore it. */
function withAutoReviveEnv(value, fn) {
  const previous = process.env.DSH_POCKET_TUNNEL_AUTOREVIVE
  try {
    if (value === undefined) delete process.env.DSH_POCKET_TUNNEL_AUTOREVIVE
    else process.env.DSH_POCKET_TUNNEL_AUTOREVIVE = value
    return fn()
  } finally {
    if (previous === undefined) delete process.env.DSH_POCKET_TUNNEL_AUTOREVIVE
    else process.env.DSH_POCKET_TUNNEL_AUTOREVIVE = previous
  }
}

test('auto-revive switch (AC1.2): unset means on', () => {
  withAutoReviveEnv(undefined, () => assert.equal(tunnelAutoReviveEnabled(), true))
})

test('auto-revive switch (AC1.2): exactly "0" means off', () => {
  withAutoReviveEnv('0', () => assert.equal(tunnelAutoReviveEnabled(), false))
})

test('auto-revive switch (AC1.2): an empty value is not "off"', () => {
  withAutoReviveEnv('', () => assert.equal(tunnelAutoReviveEnabled(), true))
})

test('auto-revive schedules on real close (AC2.1): a carrier that really dies arms one bounded redial', async () => {
  const carriers = []
  const t = await startBridge({
    tunnelAutoReviveDelays: [0, 0, 0],
    createCloudflareTunnel: async () => {
      const carrier = realCarrier()
      carriers.push(carrier)
      return carrier.instance
    },
  })
  try {
    await t.bridge.toggleTunnel(true)
    assert.ok(carriers.length === 1, 'one carrier is up')
    assert.ok(carriers[0].child.pid > 0, 'the carrier is a real process, not a stub object')
    await killCarrier(carriers[0].child)
    // The bridge's own `close` listener was registered first, and the redial
    // tick is a later macrotask: this is the state the death left behind.
    assert.equal(t.bridge.unexpectedlyClosed, true)
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 1)
    assert.notEqual(t.bridge.tunnelAutoReviveTimer, undefined, 'and a tick is armed')
    assert.equal(typeof t.bridge.tunnelAutoReviveNextAt, 'number')
    const snap = t.bridge.snapshot()
    assert.equal(snap.tunnelAutoRevive.max, 3)
    assert.equal(snap.tunnelAutoRevive.attempt, 1)
    assert.equal(typeof snap.tunnelAutoRevive.nextAt, 'number')
  } finally {
    await t.stop()
  }
})

test('auto-revive: fatal cloudflared is not retried (AC2.2) — a credential the edge refuses ends the ladder after one try', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-w3-fatal-'))
  // A stand-in cloudflared: it writes cloudflared's own words and exits 1, so the
  // verdict under test is `isFatalCloudflaredError()` reading a real output tail.
  // (`invalid tunnel secret` is cloudflared's own wording for a token the edge
  // refused — `Invalid tunnel token` alone does NOT trip the classifier, and a
  // stand-in that trips nothing would be testing the test.)
  const stub = path.join(tmpDir, 'fatal-cloudflared.cjs')
  fs.writeFileSync(stub, "process.stderr.write('ERR Failed to unmarshal tunnel token: invalid tunnel secret\\n')\nprocess.exit(1)\n")
  assert.equal(isFatalCloudflaredError('ERR Failed to unmarshal tunnel token: invalid tunnel secret\n'), true, 'the stand-in really trips the classifier')
  const carriers = []
  const lines = []
  let launches = 0
  const t = await startBridge({
    tunnelAutoReviveDelays: [0, 0, 0],
    createCloudflareTunnel: async (port) => {
      launches += 1
      if (launches === 1) {
        const carrier = realCarrier()
        carriers.push(carrier)
        return carrier.instance
      }
      // The revive dials the REAL named-tunnel launcher; only the binary it
      // spawns is a stand-in, and it is a real child process either way.
      return await startCloudflareNamedTunnel({
        port,
        token: 'revive-token',
        hostname: 'revive.example.com',
        ensureImpl: async () => process.execPath,
        spawnImpl: (_bin, _args, spawnOptions) => spawn(process.execPath, [stub], spawnOptions),
        graceMs: 60,
        log: () => {},
      })
    },
    bridgeOptions: { log: (level, message) => lines.push(`${level} ${message}`) },
  })
  try {
    await t.bridge.toggleTunnel(true)
    await killCarrier(carriers[0].child)
    await waitForReviveState(() => lines.some((line) => line.includes('reason=fatal')), 'the fatal verdict')
    assert.equal(t.bridge.tunnelErrorFatal, true, 'the launch that failed was the fatal one')
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 1, 'no second try is spent on a refused credential')
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined, 'and nothing is left armed')
    assert.ok(t.bridge.tunnelError.length > 0, 'the reason is on the snapshot')
  } finally {
    await t.stop()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('revive (AC2.3): a death while the bridge is stopping the tunnel schedules nothing', async () => {
  const lines = []
  const child = liveTunnelChild()
  let releaseStop
  const stopping = new Promise((resolve) => {
    releaseStop = resolve
  })
  const t = await startBridge({
    tunnelAutoReviveDelays: [50, 50, 50],
    createCloudflareTunnel: async () => ({
      url: 'https://stopping.trycloudflare.com',
      provider: 'cloudflare',
      process: child,
      stop: () => stopping,
    }),
    bridgeOptions: { log: (level, message) => lines.push(`${level} ${message}`) },
  })
  try {
    await t.bridge.toggleTunnel(true)
    // The carrier dies in the same instant the desktop asked for the tunnel to
    // go away: the stop is not a death asking to be replaced.
    const toggleOff = t.bridge.toggleTunnel(false)
    await killCarrier(child)
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined, 'nothing is armed')
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 0, 'and no attempt is spent')
    assert.equal(t.bridge.unexpectedlyClosed, false, 'a stop the bridge asked for is not an unexpected death')
    assert.doesNotMatch(lines.join(' | '), /tunnel closed unexpectedly/)
    releaseStop()
    await toggleOff
    // The guard is belt-and-braces behind `armTunnelProcess`'s own
    // `tunnelExpectedStop` check: whatever calls the scheduler while a stop is
    // in flight must not arm a launch the stop is about to invalidate.
    t.bridge.tunnelExpectedStop = true
    t.bridge.scheduleTunnelAutoRevive()
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined)
    assert.match(lines.join(' | '), /tunnel revive skip reason=expected-stop/)
  } finally {
    t.bridge.tunnelExpectedStop = false
    releaseStop?.()
    await t.stop()
  }
})

test('auto-revive gives up after max (AC2.4): three failed launches in a row spend the ladder and say so', async () => {
  const carriers = []
  const lines = []
  let launches = 0
  const t = await startBridge({
    tunnelAutoReviveDelays: [0, 0, 0],
    createCloudflareTunnel: async () => {
      launches += 1
      if (launches === 1) {
        const carrier = realCarrier()
        carriers.push(carrier)
        return carrier.instance
      }
      // Not fatal: the edge is unreachable, which is exactly the case the ladder
      // exists for — and every launch settles, so the bridge never hangs on it.
      throw new Error('cloudflared dial refused by the edge (test)')
    },
    bridgeOptions: { log: (level, message) => lines.push(`${level} ${message}`) },
  })
  try {
    await t.bridge.toggleTunnel(true)
    await killCarrier(carriers[0].child)
    await waitForReviveState(
      () => lines.some((line) => line.includes('gave up reason=exhausted')),
      'the ladder to be spent'
    )
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 3, 'all three attempts are on the books')
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined)
    assert.ok(t.bridge.tunnelError.length > 0, 'the last failure is still reported on the snapshot')
  } finally {
    await t.stop()
  }
})

test('revive (AC2.5): DSH_POCKET_TUNNEL_AUTOREVIVE=0 leaves the dead tunnel dead', async () => {
  const carriers = []
  const lines = []
  const previous = process.env.DSH_POCKET_TUNNEL_AUTOREVIVE
  let t
  try {
    process.env.DSH_POCKET_TUNNEL_AUTOREVIVE = '0'
    t = await startBridge({
      tunnelAutoReviveDelays: [0, 0, 0],
      createCloudflareTunnel: async () => {
        const carrier = realCarrier()
        carriers.push(carrier)
        return carrier.instance
      },
      bridgeOptions: { log: (level, message) => lines.push(`${level} ${message}`) },
    })
    await t.bridge.toggleTunnel(true)
    await killCarrier(carriers[0].child)
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 0)
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined)
    assert.match(lines.join(' | '), /tunnel revive skip reason=disabled/)
  } finally {
    if (previous === undefined) delete process.env.DSH_POCKET_TUNNEL_AUTOREVIVE
    else process.env.DSH_POCKET_TUNNEL_AUTOREVIVE = previous
    await t?.stop()
  }
})

test('revive (AC2.6): turning the tunnel off disarms the pending redial', async () => {
  const carriers = []
  const t = await startBridge({
    tunnelAutoReviveDelays: [50, 50, 50],
    createCloudflareTunnel: async () => {
      const carrier = realCarrier()
      carriers.push(carrier)
      return carrier.instance
    },
  })
  try {
    await t.bridge.toggleTunnel(true)
    await killCarrier(carriers[0].child)
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 1)
    assert.notEqual(t.bridge.tunnelAutoReviveTimer, undefined)
    await t.bridge.toggleTunnel(false)
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined)
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 0)
  } finally {
    await t.stop()
  }
})

test('revive (AC2.7): clearTunnelDeathFlags() drops the tick, the budget and the fatal flag', async () => {
  const carriers = []
  const t = await startBridge({
    tunnelAutoReviveDelays: [50, 50, 50],
    createCloudflareTunnel: async () => {
      const carrier = realCarrier()
      carriers.push(carrier)
      return carrier.instance
    },
  })
  try {
    await t.bridge.toggleTunnel(true)
    await killCarrier(carriers[0].child)
    assert.notEqual(t.bridge.tunnelAutoReviveTimer, undefined)
    // The flag is normally set by a launch that failed fatally; what this arm
    // pins is that clearing the death clears it too.
    t.bridge.tunnelErrorFatal = true
    t.bridge.clearTunnelDeathFlags()
    assert.equal(t.bridge.tunnelAutoReviveTimer, undefined)
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 0)
    assert.equal(t.bridge.tunnelErrorFatal, false)
    assert.equal(t.bridge.unexpectedlyClosed, false)
  } finally {
    await t.stop()
  }
})

test('revive (AC2.8): no dangling timer survives bridge.stop()', async () => {
  const carriers = []
  const t = await startBridge({
    tunnelAutoReviveDelays: [30_000, 30_000, 30_000],
    createCloudflareTunnel: async () => {
      const carrier = realCarrier()
      carriers.push(carrier)
      return carrier.instance
    },
  })
  await t.bridge.toggleTunnel(true)
  await killCarrier(carriers[0].child)
  assert.notEqual(t.bridge.tunnelAutoReviveTimer, undefined, 'a long redial is armed, and ref-held it would outlive the run')
  await t.stop()
  assert.equal(t.bridge.tunnelAutoReviveTimer, undefined, 'stop() takes the tick with it')
  // If the tick had been left armed and referenced, this file would not exit on
  // its own — the pattern is named so a hang here is attributable.
})

test('auto-revive idempotent (AC2.9): one death is handled once, however many close events arrive', async () => {
  const lines = []
  const child = { once: (_event, handler) => { child.handler = handler }, kill: () => true, exitCode: null, signalCode: null }
  const t = await startBridge({
    tunnelAutoReviveDelays: [50, 50, 50],
    createCloudflareTunnel: async () => ({
      url: 'https://twice.trycloudflare.com',
      provider: 'cloudflare',
      process: child,
      stop: async () => {},
    }),
    bridgeOptions: { log: (level, message) => lines.push(`${level} ${message}`) },
  })
  try {
    await t.pairMobile('PocketTwice/1.0')
    await t.bridge.toggleTunnel(true)
    child.handler?.()
    child.handler?.()
    const deaths = lines.filter((line) => line.includes('tunnel closed unexpectedly'))
    assert.equal(deaths.length, 1, lines.join(' | '))
    assert.equal(t.bridge.tunnelAutoReviveAttempt, 1, 'and one death spends one attempt, not two')
    assert.equal(t.bridge.sessions.size, 0)
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// W3 — P0-4: `Secure` follows THIS hop, not the bridge's mode.
// ---------------------------------------------------------------------------

test('hop tls (AC3.1): an encrypted socket marks the cookie Secure', async () => {
  const t = await startBridge()
  try {
    assert.equal(
      t.bridge.hopSecureSuffix({ socket: { encrypted: true }, headers: {}, remoteAddress: '127.0.0.1' }, 'lan'),
      '; Secure'
    )
  } finally {
    await t.stop()
  }
})

test('hop tls (AC3.2): a plaintext LAN hop gets no Secure', async () => {
  const t = await startBridge()
  try {
    assert.equal(
      t.bridge.hopSecureSuffix({ socket: {}, headers: {}, remoteAddress: '192.168.1.7' }, 'lan'),
      ''
    )
  } finally {
    await t.stop()
  }
})

test('hop tls (AC3.3): a tunnel hop from this machine is TLS', async () => {
  const t = await startBridge()
  try {
    assert.equal(
      t.bridge.hopSecureSuffix({ socket: {}, headers: {}, remoteAddress: '127.0.0.1' }, 'tunnel'),
      '; Secure'
    )
    assert.equal(
      t.bridge.hopSecureSuffix({ socket: {}, headers: {}, remoteAddress: '::1' }, 'tunnel'),
      '; Secure'
    )
  } finally {
    await t.stop()
  }
})

test('hop tls (AC3.4, R3): a LAN handset stays plaintext even while the tunnel is up', async () => {
  const t = await startBridge()
  try {
    // The old test was the bridge's own mode, so this hop got a `Secure` cookie
    // its phone could not store and the consent answer never stuck.
    assert.equal(
      t.bridge.hopSecureSuffix({ socket: {}, headers: {}, remoteAddress: '192.168.1.7' }, 'tunnel'),
      ''
    )
  } finally {
    await t.stop()
  }
})

test('hop tls (AC3.5): cf-visitor saying https is this hop being TLS', async () => {
  const t = await startBridge()
  try {
    assert.equal(
      t.bridge.hopSecureSuffix(
        { socket: {}, headers: { 'cf-visitor': '{"scheme":"https"}' }, remoteAddress: '192.168.1.7' },
        'lan'
      ),
      '; Secure'
    )
  } finally {
    await t.stop()
  }
})

test('hop tls (AC3.6): a forged x-forwarded-proto is not evidence', async () => {
  const t = await startBridge()
  try {
    assert.equal(
      t.bridge.hopSecureSuffix(
        { socket: {}, headers: { 'x-forwarded-proto': 'https' }, remoteAddress: '192.168.1.7' },
        'lan'
      ),
      ''
    )
  } finally {
    await t.stop()
  }
})

test('hop-tls evidence: the loopback range is the whole 127/8, and a malformed cf-visitor says nothing', () => {
  assert.equal(isLoopbackHop('127.55.0.1'), true, '127/8 is loopback, not just 127.0.0.1')
  assert.equal(isLoopbackHop('::ffff:127.9.9.9'), true, 'the IPv4-mapped form too')
  assert.equal(isLoopbackHop('::1'), true)
  assert.equal(isLoopbackHop('192.168.1.7'), false)
  assert.equal(cfVisitorScheme({ 'cf-visitor': '{"scheme":"https"}' }), 'https')
  assert.equal(cfVisitorScheme({ 'cf-visitor': 'not json' }), undefined, 'a malformed header is not evidence')
  assert.equal(cfVisitorScheme({}), undefined)
})

test('AC3.8: every cookie site asks lib/hop-tls.js — one definition, three call sites', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../lib/bridge.js', import.meta.url)), 'utf8')
  const count = (needle) => src.split(needle).length - 1
  assert.equal(count('hopSecureSuffix('), 4, 'one definition + three cookie sites')
  assert.equal(count('hopIsTls('), 1, 'the judgement itself is asked for in exactly one place')
  assert.equal(count("connectionMode === 'tunnel' ? '; Secure'"), 0, 'the old mode-based copy is gone, not shadowed')
  assert.match(src, /from '\.\/hop-tls\.js'/, 'and the judgement is imported, not re-implemented')
})

// quick tunnel retry reason: 判定与分类同一条记录（父卡 571b6d7a 的重试面收口）
// 旧形态＝两张同序表 + 下标对位：加一条 pattern 忘了加 slug，判定照旧为真，日志却印 reason=undefined。
// 这里钉三件事：结构上不再有两张表、红先基线（不可变提交 50244e7e）、三条尾巴各自的重试日志 slug。
import { preFixBaseline } from './helpers/pre-fix-baseline.mjs'

const QUICK_TUNNEL_RETRY_CASES = [
  ['failed to unmarshal quick Tunnel: unexpected end of JSON input', 'unmarshal'],
  ['failed to request quick Tunnel: lookup api.trycloudflare.com: no such host', 'mint-request'],
  ['Create Tunnel API call failed: 502', 'mint-api'],
]

test('quick tunnel retry reason: one frozen record per failure, and the baseline paired two tables', (t) => {
  const source = fs.readFileSync(fileURLToPath(new URL('../lib/tunnel.js', import.meta.url)), 'utf8')
  for (const retired of ['QUICK_TUNNEL_START_RETRYABLE_PATTERNS', 'QUICK_TUNNEL_START_RETRY_REASONS', 'retryableQuickTunnelStartReason']) {
    assert.equal(source.includes(retired), false, retired + ' is retired: two positionally-paired tables are the bug')
  }
  const table = /const QUICK_TUNNEL_START_RETRYABLE_FAILURES = Object\.freeze\(\[([\s\S]*?)\n\]\)/.exec(source)
  assert.ok(table, 'the record table is a frozen array literal')
  const rows = [...table[1].matchAll(/pattern: \/(.*?)\/[a-z]*, reason: '([a-z-]+)'/g)]
  assert.equal(rows.length, 3, 'three mint-leg tails, each as one record that carries its own slug')
  assert.deepEqual(rows.map((row) => row[2]), ['unmarshal', 'mint-request', 'mint-api'], 'the slugs are the existing log words, none reused')
  assert.ok(source.includes('return quickTunnelStartRetryRecord(text) !== null'), 'the predicate asks the record, it does not derive a slug')
  const baseline = preFixBaseline('50244e7e', 'lib/tunnel.js')
  if (baseline === null) {
    // 读不到基线 ≠ 基线成立（test/helpers/pre-fix-baseline.mjs:11-14）：记未取证，不回退读工作树。
    t.skip('50244e7e is not in this history (the published tree was squashed into a fresh root)')
    return
  }
  assert.ok(baseline.includes('QUICK_TUNNEL_START_RETRY_REASONS[index]'), 'RED: the pre-fix baseline derived the slug from the pattern index')
  assert.equal(baseline.includes('quickTunnelStartRetryRecord'), false, 'RED: the record table did not exist before this batch')
})

test('quick tunnel retry reason: each mint-leg tail is retried with its own slug; a spent ladder never logs undefined', async () => {
  for (const [tail, slug] of QUICK_TUNNEL_RETRY_CASES) {
    const made = []
    const logs = []
    const pending = startQuickTunnelNoProxy({
      port: 43127, ensureImpl: NAMED_STUB_ENSURE, spawnImpl: recordingSpawn(made),
      startRetryDelays: [0, 0], log: (message) => logs.push(message),
    })
    await waitForDial(() => made.length === 1, 'the first dial')
    made[0].stderr.push(Buffer.from(tail + '\n', 'utf8'))
    made[0].exitCode = 1
    made[0].emit('close', 1, null)
    await waitForDial(() => made.length === 2, 'the retry dial')
    made[1].stderr.push(Buffer.from('compiling https://qq-1.trycloudflare.com for 127.0.0.1:43127\n', 'utf8'))
    const instance = await pending
    await instance.stop()
    const retries = logs.filter((line) => line.includes('retrying attempt='))
    assert.equal(retries.length, 1, slug + ': one tail buys exactly one retry')
    assert.ok(retries[0].endsWith(' reason=' + slug), slug + ': the line names the matched record own slug, got: ' + retries[0])
  }
  const made = []
  const logs = []
  const pending = startQuickTunnelNoProxy({
    port: 43127, ensureImpl: NAMED_STUB_ENSURE, spawnImpl: recordingSpawn(made),
    startRetryDelays: [0, 0], log: (message) => logs.push(message),
  })
  for (let dial = 1; dial <= 3; dial += 1) {
    await waitForDial(() => made.length === dial, 'dial ' + dial)
    made[dial - 1].stderr.push(Buffer.from('Create Tunnel API call failed: 502\n', 'utf8'))
    made[dial - 1].exitCode = 1
    made[dial - 1].emit('close', 1, null)
  }
  await assert.rejects(pending, (error) => { assert.equal(error.startAttempts, 3); return true })
  const retries = logs.filter((line) => line.includes('retrying attempt='))
  assert.equal(retries.length, 2, 'two retry lines for two spent rungs')
  for (const line of retries) assert.ok(line.endsWith(' reason=mint-api'), 'every retry line carries a slug, got: ' + line)
})

// ---------------------------------------------------------------------------
// Tunnel liveness watchdog (2026-12-22): a live ssh child is not a live public
// URL. Two consecutive non-2xx probes replace the carrier through the provider
// chain, without going through the process-death auto-revive path.
// ---------------------------------------------------------------------------
test('liveness watchdog replaces a dead public URL through the provider chain', async () => {
  const dead = { provider: 'cloudflare', url: 'https://dead.example', stop: async () => {} }
  const alive = { provider: 'serveo', url: 'https://alive.example', stop: async () => {} }
  const chainCalls = []
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: async () => dead,
      tunnelLivenessIntervalMs: 10,
      tunnelLivenessMaxFailures: 2,
      // The dead URL answers 502; the replacement answers 200 so it is not
      // revived again, keeping the assertion on a single re-walk.
      tunnelLivenessFetch: async (url) => ({ status: url.includes('dead') ? 502 : 200 })
    }
  })
  try {
    t.bridge.startTunnelProviderChain = async () => { chainCalls.push(1); return alive }
    await t.bridge.toggleTunnel(true)
    assert.equal(t.bridge.tunnelInstance.url, 'https://dead.example', 'the first carrier is online')
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && t.bridge.tunnelInstance?.url !== 'https://alive.example') {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(t.bridge.tunnelInstance?.url, 'https://alive.example', 'a dead URL is replaced through the provider chain')
    assert.equal(chainCalls.length, 1, 'the chain is re-walked exactly once')
    const reviving = t.logs.filter((line) => line.message.includes('tunnel liveness failed'))
    assert.equal(reviving.length, 1, 'the reviving line is logged once')
    assert.ok(reviving[0].message.includes('reviving'))
    assert.equal(t.bridge.unexpectedlyClosed, false, 'the process-death path did not double-count this revive')
  } finally {
    await t.stop()
  }
})

test('liveness watchdog leaves a healthy tunnel alone', async () => {
  const healthy = { provider: 'serveo', url: 'https://healthy.example', stop: async () => {} }
  const chainCalls = []
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: async () => healthy,
      tunnelLivenessIntervalMs: 10,
      tunnelLivenessMaxFailures: 2,
      tunnelLivenessFetch: async () => ({ status: 200 })
    }
  })
  try {
    t.bridge.startTunnelProviderChain = async () => { chainCalls.push(1); return healthy }
    await t.bridge.toggleTunnel(true)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(chainCalls.length, 0, 'a 2xx tunnel is never rebuilt')
    assert.equal(t.bridge.tunnelInstance.url, 'https://healthy.example')
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// Single-flight (2026-12-23): one revive must never mint two chains. The
// 19:14:15 revive minted a cloudflare at 19:14:22, then a second chain minted
// another at 19:15:58 (an inbound clawbot message at 19:15:51) — because
// `reviveTunnelAfterLivenessFailure` set `tunnelLoading` but never `tunnelLaunch`,
// and the in-process callers (`ensureTunnelForInbound`, `runTunnelAutoRevive`)
// reach `toggleTunnel(true)` without the HTTP 409 guard.
// ---------------------------------------------------------------------------
test('single-flight: a revive registers tunnelLaunch so toggleTunnel reuses it instead of minting a second chain', async () => {
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: async () => ({ provider: 'cloudflare', url: 'https://x', stop: async () => {}, process: { once() {} } })
    }
  })
  try {
    const held = new Promise(() => {})
    const instance = { provider: 'cloudflare', url: 'https://x.example', stop: async () => {} }
    t.bridge.tunnelInstance = instance
    t.bridge.tunnelActive = false
    t.bridge.tunnelLoading = true
    t.bridge.tunnelLaunch = held
    let chains = 0
    t.bridge.startTunnelProviderChain = async () => {
      chains += 1
      return { provider: 'serveo', url: 'https://y.example', stop: async () => {} }
    }
    const fromToggle = await t.bridge.toggleTunnel(true)
    assert.equal(chains, 0, 'toggleTunnel reuses the in-flight chain, it does not mint a second')
    assert.equal(fromToggle.tunnelLoading, true, 'and the snapshot reports the in-flight chain honestly')
    const fromRevive = await t.bridge.reviveTunnelAfterLivenessFailure(instance)
    assert.equal(chains, 0, 'a second revive also reuses the in-flight chain')
    assert.equal(fromRevive.tunnelLoading, true)
  } finally {
    t.bridge.tunnelLaunch = undefined
    await t.stop()
  }
})

test('single-flight: the toggle endpoint answers 409 while a chain is in flight, even before tunnelLoading flips', async () => {
  const t = await startBridge({
    bridgeOptions: {
      createCloudflareTunnel: async () => ({ provider: 'cloudflare', url: 'https://x', stop: async () => {}, process: { once() {} } })
    }
  })
  const headers = { Cookie: await t.pairDesktop(), 'content-type': 'application/json' }
  try {
    const held = new Promise(() => {})
    t.bridge.tunnelInstance = { provider: 'cloudflare', url: 'https://x', stop: async () => {} }
    t.bridge.tunnelActive = false
    t.bridge.tunnelLoading = false
    t.bridge.tunnelLaunch = held
    let chains = 0
    t.bridge.startTunnelProviderChain = async () => { chains += 1; return {} }
    const res = await httpFetch(`${t.base}/desktop/tunnel/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enable: true })
    })
    assert.equal(res.status, 409, 'a chain in flight refuses a second switch')
    assert.equal((await res.json()).error, 'A tunnel switch is already in progress.')
    assert.equal(chains, 0, 'and nothing minted a second chain')
  } finally {
    t.bridge.tunnelLaunch = undefined
    await t.stop()
  }
})

// The tunnel provider chain and its durable "last successful provider" memory.
//
// cloudflared quick tunnels are rate limited at the Cloudflare edge (429 / 1015),
// but the bridge now mints the quick-tunnel token through the system proxy when
// the direct mint is refused (see lib/tunnel.js), so Cloudflare is primary: the
// default order is cloudflare, serveo. localhost.run was removed 2026-12-23: the
// pocket.log showed 18 attempts and 0 successes, every one an
// `ssh tunnel timed out after 90s`, so it only ever cost the user 90 seconds of
// dead waiting per launch. serveo is the sole fallback. A tunnel-provider.json
// still naming localhost.run is unknown now and degrades to this default order
// (see readLastTunnelProvider). The provider that actually came up is written to
// a small JSON file and tried first next time; a missing or corrupt file just
// means the fixed default order. Nothing here touches the network, so it is
// unit-testable.

import fs from 'node:fs'
import path from 'node:path'
import { pocketDataDir } from './constants.js'

export const TUNNEL_PROVIDERS = Object.freeze(['cloudflare', 'serveo'])
// serveo's anonymous HTTP tunnel expires after ~10 minutes (its docs: "An
// anonymous HTTP tunnel expires after 10 minutes; add your SSH key to a free
// account and the tunnel stays up as long as the SSH session is connected"). A
// tunnel-provider.json still naming serveo is a stale preference from before the
// switch: honouring it would keep putting the expiring provider first, so startup
// ignores it and falls back to the default order. serveo stays in the chain as a
// last resort, just never promoted from memory.
const STALE_TUNNEL_PREFERENCES = Object.freeze(['serveo'])
const TUNNEL_PROVIDER_FILE = 'tunnel-provider.json'

export function tunnelProviderFilePath(dir = pocketDataDir()) {
  return path.join(dir, TUNNEL_PROVIDER_FILE)
}

// Put the last provider that worked at the front, keep the rest in default order.
// A stale (expiring-provider) memory is ignored, not promoted.
export function orderTunnelProviders(lastProvider) {
  const preferred =
    TUNNEL_PROVIDERS.includes(lastProvider) && !STALE_TUNNEL_PREFERENCES.includes(lastProvider)
      ? lastProvider
      : null
  if (preferred === null) return [...TUNNEL_PROVIDERS]
  return [preferred, ...TUNNEL_PROVIDERS.filter((provider) => provider !== preferred)]
}

// null on anything unusable (missing, unreadable, bad JSON, unknown provider):
// a corrupt memory file must not affect startup in any way.
export function readLastTunnelProvider(dir = pocketDataDir()) {
  try {
    const raw = fs.readFileSync(tunnelProviderFilePath(dir), 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    const provider = parsed?.provider
    return TUNNEL_PROVIDERS.includes(provider) ? provider : null
  } catch {
    return null
  }
}

// Atomic replace: write a sibling temp file, then rename over the target. UTF-8
// without a BOM. Returns false instead of throwing — a memory write is never
// allowed to take a launch down.
export function writeLastTunnelProvider(provider, dir = pocketDataDir()) {
  if (!TUNNEL_PROVIDERS.includes(provider)) return false
  try {
    fs.mkdirSync(dir, { recursive: true })
    const target = tunnelProviderFilePath(dir)
    const temp = target + '.' + process.pid + '.tmp'
    fs.writeFileSync(temp, JSON.stringify({ provider }), 'utf8')
    fs.renameSync(temp, target)
    return true
  } catch {
    return false
  }
}

// Try each provider in order until one yields an instance. Failures are
// collected so the rejection names every provider that was tried.
export async function runTunnelProviderChain({ port, startFor, readLast = readLastTunnelProvider, writeLast = writeLastTunnelProvider, log = () => {} } = {}) {
  const order = orderTunnelProviders(readLast())
  const failures = []
  for (const provider of order) {
    try {
      const instance = await startFor(provider, port)
      if (instance === null || typeof instance !== 'object') throw new Error('provider returned no tunnel instance')
      try {
        writeLast(provider)
      } catch {
        // Persisting the choice is a convenience only; never fail the launch over it.
      }
      log('info', 'tunnel provider online provider=' + provider + ' url=' + (instance.url ?? '?'))
      return instance
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.push({ provider, message })
      log('warn', 'tunnel provider failed provider=' + provider + ' error=' + message)
    }
  }
  const detail = failures.map((failure) => failure.provider + ': ' + failure.message).join('; ')
  const error = new Error('all tunnel providers failed (' + detail + ')')
  error.code = 'tunnel/all-providers-failed'
  error.failures = failures
  throw error
}

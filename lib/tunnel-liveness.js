// Tunnel liveness watchdog.
//
// A tunnel process staying alive is not the same as its public URL answering:
// serveo can pull the public entry while the ssh child is still connected, and a
// quick tunnel can be de-registered at the edge. The only trustworthy signal is
// a real HTTP GET of the public URL. This module owns that decision and nothing
// network-global: `fetchImpl` and the timer are injected so it is unit-testable,
// and the bridge supplies the "revive" action.
//
// Contract: a probe counts as alive on 2xx and 3xx — a 3xx means something is
// answering on the public URL (a quick tunnel's root 303-redirects to /consent),
// while 4xx/5xx (502, 530) and a timeout fail. `maxFailures` consecutive failures
// fire `onRevive` exactly once, then the monitor stops until it is started again.

import { TUNNEL_LIVENESS_INTERVAL_MS, TUNNEL_LIVENESS_MAX_FAILURES, TUNNEL_LIVENESS_TIMEOUT_MS } from './constants.js'
import { createProxyAwareFetch } from './proxy-http.mjs'

export async function probeTunnelUrlDetailed(url, options = {}) {
  if (typeof url !== 'string' || url.length === 0) return { ok: false, error: 'invalid-url' }
  // Default to the proxy-aware fetch so a quick tunnel is probed through the
  // system proxy on hosts whose resolver cannot reach *.trycloudflare.com
  // directly; injected fetchImpl (tests) still wins and other hosts are direct.
  const fetchImpl = options.fetchImpl ?? createProxyAwareFetch()
  const timeoutMs = options.timeoutMs ?? TUNNEL_LIVENESS_TIMEOUT_MS
  const setTimeoutImpl = options.setTimeoutImpl ?? setTimeout
  const clearTimeoutImpl = options.clearTimeoutImpl ?? clearTimeout
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeoutImpl(() => {
      try {
        controller?.abort?.()
      } catch {
        /* abort is best-effort */
      }
      resolve({ ok: false, error: `timeout after ${String(timeoutMs)}ms` })
    }, timeoutMs)
  })
  const probe = (async () => {
    try {
      const response = await fetchImpl(url, { redirect: 'manual', signal: controller?.signal })
      const status = response?.status
      if (typeof status !== 'number') return { ok: false, error: 'no status in response' }
      // 2xx and 3xx both mean something answers: a quick tunnel's `/` returns
      // 303 to /consent for callers without the pairing cookie. Only 4xx/5xx
      // (e.g. 502/530) are failures.
      const ok = status >= 200 && status < 400
      return ok ? { ok: true, status } : { ok: false, status }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })()
  try {
    return await Promise.race([probe, timeout])
  } finally {
    clearTimeoutImpl(timer)
  }
}

/** Boolean thin wrapper over {@link probeTunnelUrlDetailed}. */
export async function probeTunnelUrl(url, options = {}) {
  const result = await probeTunnelUrlDetailed(url, options)
  return result.ok === true
}

/** One-line `status=`/`error=` suffix for a probe result, safe for the log. */
function describeProbeFailure(result) {
  if (result !== null && typeof result === 'object') {
    if (typeof result.status === 'number') return ` status=${String(result.status)}`
    if (result.error !== undefined && result.error !== null) {
      const text = String(result.error).replace(/\s+/g, ' ').trim()
      if (text.length > 0) return ` error=${text}`
    }
  }
  return ' error=probe reported failure'
}

/**
 * @param {{
 *   probe?: (url: string) => Promise<boolean | { ok: boolean, status?: number, error?: string }>,
 *   intervalMs?: number,
 *   maxFailures?: number,
 *   onRevive?: (instance: object | undefined) => void | Promise<void>,
 *   setIntervalImpl?: typeof setInterval,
 *   clearIntervalImpl?: typeof clearInterval,
 *   log?: (level: string, message: string) => void
 * }} [options]
 */
export function createTunnelLivenessMonitor(options = {}) {
  const probe = options.probe ?? ((url) => probeTunnelUrlDetailed(url))
  const intervalMs = options.intervalMs ?? TUNNEL_LIVENESS_INTERVAL_MS
  const maxFailures = options.maxFailures ?? TUNNEL_LIVENESS_MAX_FAILURES
  const onRevive = options.onRevive ?? (() => {})
  const setIntervalImpl = options.setIntervalImpl ?? setInterval
  const clearIntervalImpl = options.clearIntervalImpl ?? clearInterval
  const log = options.log ?? (() => {})

  let timer
  let running = false
  let failures = 0
  let url = null
  let instance

  function stop() {
    running = false
    if (timer !== undefined) {
      clearIntervalImpl(timer)
      timer = undefined
    }
  }

  async function checkNow() {
    if (!running) return
    const result = await probe(url)
    if (!running) return
    const ok = result === true || (result !== null && typeof result === 'object' && result.ok === true)
    if (ok) {
      failures = 0
      return
    }
    failures += 1
    const detail = describeProbeFailure(result)
    if (failures < maxFailures) {
      log('warn', `tunnel liveness probe failed url=${url}${detail} consecutive=${String(failures)}/${String(maxFailures)}`)
      return
    }
    stop()
    log('warn', `tunnel liveness failed url=${url}${detail} consecutive=${String(failures)}/${String(maxFailures)} reviving`)
    await onRevive(instance)
  }

  function start(targetUrl, targetInstance) {
    stop()
    url = targetUrl
    instance = targetInstance
    failures = 0
    if (typeof targetUrl !== 'string' || targetUrl.length === 0) return
    running = true
    const handle = setIntervalImpl(() => {
      void checkNow()
    }, intervalMs)
    handle.unref?.()
    timer = handle
  }

  return {
    start,
    stop,
    checkNow,
    get failures() {
      return failures
    }
  }
}

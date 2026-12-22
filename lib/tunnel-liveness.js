// Tunnel liveness watchdog.
//
// A tunnel process staying alive is not the same as its public URL answering:
// serveo can pull the public entry while the ssh child is still connected, and a
// quick tunnel can be de-registered at the edge. The only trustworthy signal is
// a real HTTP GET of the public URL. This module owns that decision and nothing
// network-global: `fetchImpl` and the timer are injected so it is unit-testable,
// and the bridge supplies the "revive" action.
//
// Contract: a probe counts as failure on anything but 2xx (so 502, 530 and a
// timeout all fail). `maxFailures` consecutive failures fire `onRevive` exactly
// once, then the monitor stops until it is started again.

import { TUNNEL_LIVENESS_INTERVAL_MS, TUNNEL_LIVENESS_MAX_FAILURES, TUNNEL_LIVENESS_TIMEOUT_MS } from './constants.js'
import { createProxyAwareFetch } from './proxy-http.mjs'

export async function probeTunnelUrl(url, options = {}) {
  if (typeof url !== 'string' || url.length === 0) return false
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
      resolve(false)
    }, timeoutMs)
  })
  const probe = (async () => {
    try {
      const response = await fetchImpl(url, { redirect: 'manual', signal: controller?.signal })
      return typeof response?.status === 'number' && response.status >= 200 && response.status < 300
    } catch {
      return false
    }
  })()
  try {
    return (await Promise.race([probe, timeout])) === true
  } finally {
    clearTimeoutImpl(timer)
  }
}

/**
 * @param {{
 *   probe?: (url: string) => Promise<boolean>,
 *   intervalMs?: number,
 *   maxFailures?: number,
 *   onRevive?: (instance: object | undefined) => void | Promise<void>,
 *   setIntervalImpl?: typeof setInterval,
 *   clearIntervalImpl?: typeof clearInterval,
 *   log?: (level: string, message: string) => void
 * }} [options]
 */
export function createTunnelLivenessMonitor(options = {}) {
  const probe = options.probe ?? ((url) => probeTunnelUrl(url))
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
    const ok = await probe(url)
    if (!running) return
    if (ok) {
      failures = 0
      return
    }
    failures += 1
    if (failures < maxFailures) {
      log('warn', `tunnel liveness probe failed url=${url} consecutive=${String(failures)}/${String(maxFailures)}`)
      return
    }
    stop()
    log('warn', `tunnel liveness failed url=${url} consecutive=${String(failures)}/${String(maxFailures)} reviving`)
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

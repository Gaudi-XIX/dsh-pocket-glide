/**
 * Pocket DSH — host plugin entry (composition root).
 *
 * Minimal, phone-native remote control for DSH. This file contains NO pairing
 * UI of its own; it only wires the hand-ported dataelement LanMobileBridge
 * (lib/bridge.js) into the host lifecycle:
 *
 *   - waits for the `connection` + `webServer` services (soft: via ctx.inject,
 *     so a missing service never blocks host boot),
 *   - builds the process credential (lib/inner-auth.js: one constant header
 *     secret, registered with the host as an AuthenticationProvider),
 *   - builds the persistent PIN store (lib/pin-store.js),
 *   - owns one bridge inside `ctx.effect`: started on activation, fully stopped
 *     (tunnel, mux, sockets) on dispose,
 *   - re-serves the bridge's desktop pairing surface (dataelement's
 *     renderDesktopPairingPage: colours, dark mode, QR, WiFi/internet switch,
 *     pairing password) at the APPLICATION origin, so the host GUI can show it
 *     in an in-app iframe without any cross-origin or cookie problem.
 *
 * Why the last point matters: the GUI renders at `dsh-app://app`, whose
 * protocol handler forwards every non-asset path to this web server with the
 * host cookie. Framing `http://127.0.0.1:43127/desktop` directly would be a
 * cross-site frame — SameSite=Strict cookies are withheld there, so the page's
 * own `/desktop/status` polls would 403. Proxying through the app origin keeps
 * everything same-origin; the bridge's desktop cookie is injected on the
 * loopback hop, so the browser never needs it.
 *
 * The bridge itself stays an INDEPENDENT node:http server on 0.0.0.0:43127
 * (EADDRINUSE → 43128; env DSH_MOBILE_PORT), deliberately NOT mounted on
 * ctx.webServer, which is loopback-only. LAN is kept exactly as in
 * dataelement; the Cloudflare quick tunnel is the public path.
 *
 * NOTE: a host-internal BrowserWindow (dataelement's showMobilePairing) is not
 * reachable here — the plugin node half runs as ELECTRON_RUN_AS_NODE and the
 * official exe fuse rejects external entry scripts. Hence the in-app iframe.
 */

import { existsSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, join } from 'node:path'
import { LanMobileBridge } from './bridge.js'
import { createInnerAuth, createInnerAuthProvider } from './inner-auth.js'
import { createDefaultPairingPinStore } from './pin-store.js'
import { createDefaultOpenedAtStore } from './opened-at-store.js'
import { createDefaultSettingsStore } from './settings-store.js'
import { createDefaultSessionStore } from './session-store.js'
import { createFileLogger } from './file-log.js'

/** Loader id — must match the insert id in cordis.patch.yml. */
export const name = 'pocket'

/**
 * Deliberately empty: `connection`/`webServer` are consumed with ctx.inject
 * below (soft dependency, never blocks boot) and `logger` is a Context
 * property, not a service.
 */
export const inject = []

/** Log through the host logger without ever throwing. */
function makeLog(ctx) {
  return (level, message) => {
    try {
      ctx?.logger?.[level]?.(`pocket: ${message}`)
    } catch {
      /* logging must never break the plugin */
    }
  }
}

/** The desktop pairing page and its JSON endpoints, all under one prefix. */
const PAIRING_ROUTE = '/desktop'
/** Brand marks the pairing page renders in its header. */
const BRAND_ROUTE = '/brand-logo'

/**
 * The app icon doubles as the pairing page's brand mark: the page renders it
 * in a 39x22 box with object-fit: contain.
 * @returns {{ light: string, dark: string } | undefined}
 */
function resolveBrandLogos() {
  const icon = resolveAppIcon()
  return icon ? { light: icon, dark: icon } : undefined
}

/**
 * Absolute path to the bundled app icon used for the inline data-URI and the
 * `/app-icon` fallback route.
 * @returns {string | undefined}
 */
function resolveAppIcon() {
  try {
    const icon = join(dirname(process.execPath), 'resources', 'icon.png')
    if (existsSync(icon)) return icon
  } catch {
    /* branding is cosmetic: never let it affect activation */
  }
  return undefined
}

/**
 * The body a desktop request gets while the bridge has no listener.
 *
 * The port and the errno ARE the message. `LanMobileBridge.start()` only steps
 * to the next port for a first-attempt `EADDRINUSE` on 43127/43128, so a
 * `DSH_MOBILE_PORT` or an explicit option that collides simply fails — and the
 * iframe was left with the words "Pocket bridge is not ready.", which tell an
 * operator nothing about which port or why. Both values come from the bridge's
 * own listen attempt, never from client input.
 * @param {{ port?: number, errno?: string } | undefined} failure
 * @returns {string}
 */
export function notReadyBody(failure) {
  const parts = []
  if (typeof failure?.port === 'number' && failure.port > 0) parts.push(`port ${String(failure.port)}`)
  if (typeof failure?.errno === 'string' && failure.errno) parts.push(failure.errno)
  return parts.length === 0
    ? 'Pocket bridge is not ready.'
    : `Pocket bridge is not ready (${parts.join(', ')}).`
}

/**
 * Port + errno of a failed `listen()`, the two facts `notReadyBody` needs. The
 * bridge attaches `listenPort`/`listenErrno` where it rethrows; anything else
 * stays undefined so the body falls back to the generic sentence rather than
 * inventing a diagnosis.
 * @param {unknown} error
 * @returns {{ port?: number, errno?: string }}
 */
export function describeListenFailure(error) {
  /** @type {{ port?: number, errno?: string }} */
  const failure = {}
  if (!error || typeof error !== 'object') return failure
  const port = /** @type {any} */ (error).listenPort ?? /** @type {any} */ (error).port
  if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535) failure.port = port
  const errno = /** @type {any} */ (error).listenErrno ?? /** @type {any} */ (error).code
  if (typeof errno === 'string' && /^[A-Z][A-Z0-9_]*$/.test(errno)) failure.errno = errno
  return failure
}

/**
 * Forward one already-authenticated app-origin request to the bridge, injecting
 * the desktop session cookie so the bridge's own access rules stay intact.
 * The bridge is the single source of truth for every pairing response.
 * @param {LanMobileBridge} instance
 * @param {ReturnType<typeof makeLog>} log
 * @param {() => { port?: number, errno?: string } | undefined} [listenFailure]
 *   Why the listener is missing, when the bridge knows it (a failed `listen()`).
 */
function createPairingProxy(instance, log, listenFailure = () => undefined) {
  return (req, res) => {
    // Browser-driven cross-site requests are rejected exactly as the bridge
    // would; the app's protocol handler strips Fetch Metadata, so genuine app
    // traffic arrives without it.
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Cross-site request rejected.')
      return
    }
    const port = instance.port
    if (!port || !instance.server) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(notReadyBody(listenFailure()))
      return
    }

    const headers = { ...req.headers }
    // The loopback hop carries no ambient cookies or fetch metadata: the proxy
    // speaks for the desktop, authenticated by the session cookie below.
    for (const name of [
      'host',
      'origin',
      'referer',
      'cookie',
      'sec-fetch-site',
      'sec-fetch-mode',
      'sec-fetch-dest',
      'sec-fetch-user',
      'connection',
      'keep-alive',
    ]) {
      delete headers[name]
    }
    headers.cookie = `dsh_desktop=${instance.desktopSessionToken}`

    const upstream = httpRequest(
      { host: '127.0.0.1', port, method: req.method, path: req.url, headers },
      (up) => {
        const outgoing = { ...up.headers }
        // Framing is the whole point here; hop-by-hop headers are re-derived.
        delete outgoing['x-frame-options']
        delete outgoing['transfer-encoding']
        delete outgoing.connection
        delete outgoing['keep-alive']
        res.writeHead(up.statusCode ?? 502, outgoing)
        up.pipe(res)
      }
    )
    upstream.on('error', (error) => {
      log('error', `pairing proxy failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      }
      res.end('Pocket bridge is unavailable.')
    })
    req.pipe(upstream)
  }
}

/**
 * One bridge owner per composition root.
 *
 * The bridge, its cloudflared child, the tunnel and the host routes fronting it
 * must outlive cordis epochs. A `connection`/`webServer` re-provide — or a
 * config commit — bumps the inject fiber's `_revision`, disposes that fiber's
 * effects and re-runs the inject callback. When the bridge lived inside that
 * effect, every bump stopped the bridge (`lib/bridge.js` `stop()` →
 * `stopCurrentTunnel()` → SIGTERM) and the next start minted a fresh random
 * `*.trycloudflare.com` hostname (`lib/tunnel.js`), so the phone's saved link
 * and PIN stopped working while the host process never changed.
 *
 * Ownership therefore lives here, once per root context. The effect only
 * schedules a deferred teardown: if a newer activation bumps `generation` before
 * the next macrotask, the teardown belonged to an epoch reload and is cancelled;
 * a real unload has no successor, so it lands. `queueMicrotask` cannot make that
 * distinction — cordis runs the disposer before `_reload()` re-executes the
 * callback — hence the macrotask. A `WeakMap` keeps test containers isolated and
 * lets a disposed context be collected.
 *
 * @typedef {object} PocketHolder
 * @property {LanMobileBridge | undefined} [bridge]
 * @property {ReturnType<typeof createInnerAuth> | undefined} [innerAuth]
 * @property {ReturnType<typeof createInnerAuthProvider> | undefined} [registeredInnerAuth]
 * @property {any} registeredAuthCtx
 * @property {(() => void) | undefined} [registeredAuthDispose]
 * @property {ReturnType<typeof createDefaultPairingPinStore> | undefined} [pairingPinStore]
 * @property {ReturnType<typeof createDefaultSettingsStore> | undefined} [settingsStore]
 * @property {ReturnType<typeof createDefaultSessionStore> | undefined} [sessionStore]
 * @property {ReturnType<typeof createDefaultOpenedAtStore> | undefined} [openedAtStore]
 * @property {any} currentHostCtx
 * @property {any} registeredWebServer
 * @property {Array<() => void>} disposeRoutes
 * @property {{ port?: number, errno?: string } | undefined} [listenFailure]
 * @property {number} generation
 * @property {boolean} started
 * @property {boolean} disposed
 * @property {boolean} tearingDown
 * @property {ReturnType<typeof createFileLogger>} fileLog
 * @property {(level: 'info'|'warn'|'error', message: string) => void} log
 * @property {() => void} reportFileLogHealth
 */

/** @type {WeakMap<object, PocketHolder>} */
const holders = new WeakMap()

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {PocketHolder}
 */
function getHolder(ctx) {
  const existing = holders.get(ctx)
  if (existing) return existing

  const hostLog = makeLog(ctx)
  // The Cordis logger has no file transport in the node half; mirror every
  // Pocket log line to a rotating file so pairing/tunnel failures are traceable.
  // One logger per root context: an epoch reload must not fork the counters
  // that `reportFileLogHealth` reads at teardown.
  const fileLog = createFileLogger()
  /** @type {(level: 'info'|'warn'|'error', message: string) => void} */
  const log = (level, message) => {
    try { hostLog(level, message) } catch { /* host logging is best-effort */ }
    try { fileLog[level]?.(message) } catch { /* file logging is best-effort */ }
  }

  /**
   * One summary line when the file log has been failing, emitted at the one
   * moment that already exists — teardown — so it costs no timer and no poll.
   *
   * `lib/file-log.js` counts its own failures (R-T5) but nothing ever read the
   * counters, so a log that had silently stopped accepting lines looked exactly
   * like a healthy one. Only abnormal counters are reported: `bytes` is not a
   * fault, and an all-zero reading is the healthy case and stays silent. The
   * whole read is best-effort, in the same spirit as the write path — a health
   * check must never be the thing that breaks a teardown.
   */
  const reportFileLogHealth = () => {
    try {
      const stats = fileLog.stats()
      const abnormal = [
        ['writeFailures', stats.writeFailures],
        ['rotationFailures', stats.rotationFailures],
        ['droppedLines', stats.droppedLines],
        ['truncatedLines', stats.truncatedLines],
      ].filter(([, count]) => typeof count === 'number' && count > 0)
      if (abnormal.length === 0) return
      const counts = abnormal.map(([name, count]) => `${name}=${String(count)}`).join(' ')
      const lastWriteError =
        typeof stats.lastWriteError === 'string' && stats.lastWriteError
          ? ` lastWriteError=${stats.lastWriteError}`
          : ''
      log('warn', `pocket file log degraded: ${counts}${lastWriteError}`)
    } catch {
      /* file logging is best-effort: a health read must never break teardown */
    }
  }

  /** @type {PocketHolder} */
  const holder = {
    bridge: undefined,
    innerAuth: undefined,
    registeredInnerAuth: undefined,
    registeredAuthCtx: undefined,
    registeredAuthDispose: undefined,
    pairingPinStore: undefined,
    settingsStore: undefined,
    sessionStore: undefined,
    openedAtStore: undefined,
    currentHostCtx: undefined,
    registeredWebServer: undefined,
    disposeRoutes: [],
    listenFailure: undefined,
    generation: 0,
    started: false,
    disposed: false,
    tearingDown: false,
    fileLog,
    log,
    reportFileLogHealth,
  }
  holders.set(ctx, holder)
  return holder
}

/**
 * Withdraw the inner-credential Provider this holder registered, unless it
 * already belongs to `nextHostCtx`; passing no `nextHostCtx` forces it.
 *
 * Kept beside the bridge instead of in `disposeRoutes`: a re-provide on the
 * same `webServer` returns from `ensureBridge` early, and an appended disposer
 * would then leave the old Provider servicing the old context until teardown;
 * a webServer swap splices the whole route list, and the registry disposer has
 * no idempotency contract, so it gets exactly one caller.
 *
 * Best effort: a failure must not block a registration or a teardown.
 *
 * @param {PocketHolder} holder
 * @param {any} [nextHostCtx]
 */
function withdrawInnerCredential(holder, nextHostCtx) {
  if (nextHostCtx !== undefined && holder.registeredAuthCtx === nextHostCtx) return
  const dispose = holder.registeredAuthDispose
  holder.registeredAuthCtx = undefined
  holder.registeredAuthDispose = undefined
  if (!dispose) return
  try {
    dispose()
  } catch (error) {
    holder.log(
      'warn',
      `inner credential not withdrawn: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Create the bridge exactly once per holder, then keep its routes pointed at the
 * current `webServer`. A reload that reuses the same `webServer` object must not
 * touch the routes: their disposers still belong to this epoch's registration and
 * disposing them would take the phone's pairing page offline for no reason.
 *
 * @param {PocketHolder} holder
 * @param {any} hostCtx
 * @param {{ locale?: 'zh'|'en', port?: number }} config
 */
function ensureBridge(holder, hostCtx, config) {
  holder.currentHostCtx = hostCtx
  if (!holder.bridge) {
    // The bridge always speaks to the host by its loopback authority name, the
    // same authority the inner credential is registered against.
    const harnessUrl = () => `http://127.0.0.1:${String(holder.currentHostCtx.webServer.port)}`

    holder.innerAuth = createInnerAuth()
    holder.pairingPinStore = createDefaultPairingPinStore()
    // Notify channel + named-tunnel credentials, same data root as the PIN
    // (createDefaultSettingsStore): construction does no I/O, the bridge reads
    // it lazily and never throws on a missing file.
    holder.settingsStore = createDefaultSettingsStore()
    // Durable session maps, same data root: a host restart must not un-pair
    // every phone and force the whole PIN/confirm/consent funnel again.
    holder.sessionStore = createDefaultSessionStore()
    // Per-device read ledger, same data root: the landing census's
    // 「推进完了但还没有读」 term has to survive the desktop restart it is
    // measured across (the cold open IS the after-restart navigation).
    holder.openedAtStore = createDefaultOpenedAtStore()

    const instance = new LanMobileBridge({
      harnessUrl,
      innerAuth: holder.innerAuth,
      locale: config.locale === 'en' ? 'en' : 'zh',
      port: config.port,
      pairingPinStore: holder.pairingPinStore,
      settingsStore: holder.settingsStore,
      sessionStore: holder.sessionStore,
      openedAtStore: holder.openedAtStore,
      brandLogoPaths: resolveBrandLogos(),
      appIconPath: resolveAppIcon(),
      tunnelLog: (message) => holder.log('info', message),
      log: holder.log,
    })
    holder.bridge = instance
    holder.disposed = false
    holder.tearingDown = false

    // There is deliberately no `pocket` service registration here (no
    // hostCtx set of that provider name). This plugin
    // never declares that provider — the `provide` export does not exist in
    // this source tree — no other bundle asks for a `pocket` service, and the
    // host surface has no `ctx.pocket` / `pocket.status` consumer — so the
    // registration was rejected on every single launch, the rejection landed
    // in the old trailing `.catch()`, and that catch blamed the bridge for a
    // start that had already succeeded. Several dozen false
    // "bridge failed to start" lines per boot were the only thing in the log
    // an operator would find, and they were all wrong.
    //
    // Two-armed `then(onFulfilled, onRejected)` instead of `then().catch()`:
    // "bridge failed to start" is now said on exactly one path — `start()`
    // itself rejecting, i.e. the listener genuinely not coming up.
    instance.start().then(
      (snapshot) => {
        try {
          if (holder.bridge !== instance || holder.tearingDown) return
          holder.listenFailure = undefined
          holder.started = true
          holder.log(
            'info',
            `Pocket bridge ready on 0.0.0.0:${String(snapshot.port)} ` +
              `(pairing page: ${PAIRING_ROUTE})`
          )
        } catch (error) {
          holder.log(
            'error',
            `bridge is listening, but the ready path failed: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      },
      (error) => {
        // Symmetric with the fulfilled arm: once teardown has started, a late
        // rejection is a teardown artefact, not a diagnosis. `stop()` can land
        // between the listen attempt and its continuation, and the error it
        // produces is about a server nobody is listening for any more — logging
        // it would put a false `bridge failed to start` back in the one channel
        // this package exists to keep honest. A real failure that arrives while
        // the bridge is live still records `listenFailure` and still logs.
        if (holder.bridge !== instance || holder.tearingDown) return
        holder.listenFailure = describeListenFailure(error)
        holder.log(
          'error',
          `bridge failed to start: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    )
  }

  if (holder.registeredWebServer === hostCtx.webServer) {
    // Same server: the pairing routes below still belong to it. The credential
    // does not travel with it — a new host context needs a new Provider, so the
    // old one is withdrawn here instead of being parked until teardown.
    withdrawInnerCredential(holder, hostCtx)
    return
  }

  for (const disposeRoute of holder.disposeRoutes.splice(0)) {
    try {
      disposeRoute()
    } catch {
      /* route teardown must not block the new host */
    }
  }
  const proxy = createPairingProxy(holder.bridge, holder.log, () => holder.listenFailure)
  holder.registeredWebServer = hostCtx.webServer
  // A route collision must never fail activation: the plugin degrading to
  // "no pairing page" is recoverable, a failed host boot is not.
  for (const path of [PAIRING_ROUTE, BRAND_ROUTE]) {
    try {
      // Admission is the host's and is declared here, not inherited: the route
      // states its required admission policy, so webServer runs the Host/Origin
      // fence and the credential check before this handler and answers 401/403/503
      // itself. No authorize listener means 503, so an absent `connection` fails
      // closed instead of exposing the proxy.
      holder.disposeRoutes.push(
        hostCtx.webServer.register({ kind: 'prefix', path, handler: proxy, auth: 'required' })
      )
    } catch (error) {
      holder.log(
        'error',
        `cannot claim ${path}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

/**
 * Teach the current host context to accept the bridge's inner credential.
 *
 * The bridge presents one constant header on every call it re-issues into the
 * Host's own `/api` surface, and that surface has no loopback exemption: it asks
 * the connection plugin's credential registry to verify each request, which
 * walks the providers registered with it. This registers the provider that
 * recognises the secret.
 *
 * Registration belongs to the host context, not to the holder: a reload hands
 * over a new `connection` object while the bridge instance is deliberately
 * reused, so the pair (context, registration) — not the bridge — decides whether
 * there is still work to do here.
 *
 * Failing to register must not fail activation: the plugin loses its inner calls
 * (the bridge reports them as failed polls) while a refused host boot is
 * unrecoverable. The disposer is held on the holder and called from exactly one
 * helper, so a teardown (or a new host context) withdraws this registration.
 *
 * @param {PocketHolder} holder
 * @param {any} hostCtx
 */
function ensureInnerCredential(holder, hostCtx) {
  if (holder.registeredAuthCtx === hostCtx) return
  // A Provider from a previous context is withdrawn before this one registers;
  // `ensureBridge`'s early return already covers the shared-webServer case, and
  // this keeps the ordering independent of which of the two ran first.
  withdrawInnerCredential(holder, hostCtx)
  if (holder.innerAuth === undefined) holder.innerAuth = createInnerAuth()
  try {
    const provider = createInnerAuthProvider({
      connection: hostCtx.connection,
      credential: holder.innerAuth.credential
    })
    // cordis mounts the credential registry as the independent nested service
    // "connection.authentication"; a dotted service name must be injected before
    // it can be read by that name, and reading it as a property of the
    // connection service does not go through the injected registration.
    const dispose = hostCtx['connection.authentication'].register(provider)
    holder.registeredAuthCtx = hostCtx
    holder.registeredInnerAuth = provider
    holder.registeredAuthDispose = dispose
  } catch (error) {
    withdrawInnerCredential(holder)
    holder.registeredInnerAuth = undefined
    holder.log(
      'warn',
      `inner credential not registered: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Defer the stop by one macrotask and let the holder's generation decide.
 *
 * The disposer itself must return `undefined`: cordis `_unload()` awaits every
 * disposer's return value before `_reload()` re-runs the inject callback, so a
 * returned promise that waited for this timer would deadlock the reload into the
 * teardown it is supposed to cancel.
 *
 * @param {PocketHolder} holder
 * @param {number} generation
 */
function scheduleBridgeTeardown(holder, generation) {
  setTimeout(() => {
    if (holder.generation !== generation) return
    holder.tearingDown = true
    const live = holder.bridge
    holder.registeredWebServer = undefined
    // Credential first: it no longer rides the route list.
    withdrawInnerCredential(holder)
    holder.registeredInnerAuth = undefined
    for (const disposeRoute of holder.disposeRoutes.splice(0)) {
      try {
        disposeRoute()
      } catch {
        /* route teardown must not block stop */
      }
    }
    if (!live) {
      holder.bridge = undefined
      holder.started = false
      holder.disposed = true
      holder.reportFileLogHealth()
      return
    }
    // stop() is idempotent and tears down tunnel + mux + all sockets. The
    // health read runs after it so the stop's own line is counted too. The
    // holder keeps the instance until then so a test can tell "stop in flight"
    // from "stop landed and the health read has run".
    live
      .stop()
      .catch((error) => {
        holder.log('error', `error during bridge stop: ${error instanceof Error ? error.message : String(error)}`)
      })
      .then(() => {
        if (holder.bridge === live) holder.bridge = undefined
        holder.started = false
        holder.disposed = true
        holder.reportFileLogHealth()
      })
  }, 0)
}

/**
 * Test-only view of the bridge a composition root currently owns. The reload
 * regression test compares instance and tunnel identity across an epoch bump
 * without spawning a real cloudflared child (design D4). Production code never
 * calls this.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @returns {{ bridge: LanMobileBridge | undefined } | undefined}
 */
export function __pocketTestState(ctx) {
  const holder = holders.get(ctx)
  return holder ? { bridge: holder.bridge } : undefined
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} [config]
 * @param {'zh'|'en'} [config.locale='zh']
 * @param {number} [config.port]
 */
export function apply(ctx, config = {}) {
  const holder = getHolder(ctx)
  holder.generation += 1

  ctx.inject(['connection', 'connection.authentication', 'webServer'], (hostCtx) => {
    holder.generation += 1
    holder.currentHostCtx = hostCtx
    hostCtx.effect(() => {
      ensureBridge(holder, hostCtx, config)
      ensureInnerCredential(holder, hostCtx)
      const generation = holder.generation
      return () => scheduleBridgeTeardown(holder, generation)
    }, 'pocket: bridge lifecycle')
  })
}

export default apply

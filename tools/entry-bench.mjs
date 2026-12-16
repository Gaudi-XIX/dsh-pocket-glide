#!/usr/bin/env node
/**
 * entry-bench — 同机同法的冷开读数：文档段 / 轮询段 / 页侧段。
 *
 *   node tools/entry-bench.mjs --runs 5            # 人读表格
 *   node tools/entry-bench.mjs --runs 5 --json     # 纯 JSON
 *   node tools/entry-bench.mjs --root <repo>       # 换被测仓库根（基线/改动后各跑一次）
 *
 * 真桥（lib/bridge.js 的 LanMobileBridge）跑在假宿主上（本脚本内最小假宿主，
 * 形状抄 test/helpers.js 的 startFakeHarness）。每轮用**新桥**，否则 session/list
 * 的 60 s 复用缓存（lib/bridge.js:9485）会把冷开读数变成暖读。
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 412×915 = 派发口径；手机 UA 让桥走移动端文档分支。
const VIEWPORT = { width: 412, height: 915 }
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36'
// 200 = 派发口径；出货页面的现实现是一次性取（lib/pages.js:4123 bootPollTick → bootPollStop），
// 本脚本按派发口径打轮询，页侧真实节拍在输出里另记，不拿它替换。
const POLL_MS = 200
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const DEFAULT_EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
// 20 / 40 = 派发口径给的「接近现网」估值，非实测；读数自带这两个前提（输出 fakeHost 字段）。
const FAKE_LIST_MS = 20
const FAKE_TAIL_MS = 40

const hr = () => Number(process.hrtime.bigint()) / 1e6
const round = (n, d = 1) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null)

function parseArgs(argv) {
  const args = {
    runs: 5,
    pollMs: POLL_MS,
    pollDeadlineMs: 10_000,
    docDeadlineMs: 15_000,
    page: 'auto',
    edge: process.env.POCKET_EDGE_PATH || DEFAULT_EDGE,
    listMs: FAKE_LIST_MS,
    tailMs: FAKE_TAIL_MS,
    settingsMs: 5,
    sessions: 12,
    records: 6,
    bots: 0,
    reopen: false,
    reopenSleepMs: 11_000,
    json: false,
    keepTemp: false,
    root: null
  }
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === '--runs') args.runs = Number(next())
    else if (a === '--poll-ms') args.pollMs = Number(next())
    else if (a === '--poll-deadline-ms') args.pollDeadlineMs = Number(next())
    else if (a === '--doc-deadline-ms') args.docDeadlineMs = Number(next())
    else if (a === '--root') args.root = next()
    else if (a === '--edge') args.edge = next()
    else if (a === '--list-ms') args.listMs = Number(next())
    else if (a === '--tail-ms') args.tailMs = Number(next())
    else if (a === '--settings-ms') args.settingsMs = Number(next())
    else if (a === '--sessions') args.sessions = Number(next())
    else if (a === '--records') args.records = Number(next())
    else if (a === '--bots') args.bots = Number(next())
    else if (a === '--reopen') args.reopen = true
    else if (a === '--reopen-sleep-ms') args.reopenSleepMs = Number(next())
    else if (a === '--page') args.page = next()
    else if (a === '--no-page') args.page = 'off'
    else if (a === '--json') args.json = true
    else if (a === '--keep-temp') args.keepTemp = true
    else if (a === '--help' || a === '-h') {
      process.stdout.write(
        'node tools/entry-bench.mjs [--runs N] [--json] [--root DIR] [--page auto|off]\n' +
          '  [--edge PATH] [--list-ms N] [--tail-ms N] [--settings-ms N]\n' +
          '  [--sessions N] [--records N] [--bots N] [--reopen] [--reopen-sleep-ms N]\n' +
          '  [--poll-ms N] [--poll-deadline-ms N] [--doc-deadline-ms N] [--keep-temp]\n'
      )
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  if (!Number.isFinite(args.runs) || args.runs < 1) throw new Error('--runs must be >= 1')
  return args
}

// ── 最小假宿主（形状抄 test/helpers.js 的 startFakeHarness，加了按端点延迟）──────────

function fakeRows(count, prefix = 'session-bench') {
  const at = Date.now()
  return Array.from({ length: count }, (_, i) => ({
    sessionId: `${prefix}-${String(i).padStart(2, '0')}`,
    title: `bench session ${i}`,
    updatedAt: at - i * 60_000,
    // 页侧 `titleMissing` 读的是 `projections.values.title`（lib/pages.js:3110），
    // 行上有标题才会发 `entry tl` 读段（lib/pages.js:3106 eT）。
    projections: { asOfSeq: 40 + i, values: { title: `bench session ${i}` } }
  }))
}

function fakeRecords(count) {
  return Array.from({ length: count }, (_, i) => {
    const seq = i + 1
    return {
      seq,
      event: {
        type: seq % 2 === 0 ? 'assistant/message' : 'user/message',
        seq,
        data: {
          turn: 1,
          message: {
            source: { kind: seq % 2 === 0 ? 'model' : 'user' },
            content: [{ type: 'text', text: `bench record ${seq}` }]
          }
        }
      }
    }
  })
}

function wsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  let header
  if (len < 126) header = Buffer.from([0x81, len])
  else if (len < 65_536) {
    header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

function createFakeHost(config) {
  const calls = []
  const sockets = new Set()
  const botRows = config.bots > 0 ? fakeRows(config.bots, 'session-bot') : []
  const mainRows = fakeRows(config.sessions)
  const rows = [...botRows, ...mainRows]
  // 工区快照：真桥由 `workspace/follow` 的 baseline 帧写进 workspaceSnapshot
  // （lib/bridge.js:12385）；隐藏集合只在这个快照里真有那个工区时才被问
  // （lib/bridge.js:11577 `if (!workspaceId) return undefined` 早退）。
  const workspaceItems = [
    { workspaceId: 'ws-main', title: 'DEFWS', path: '', sessionIds: mainRows.map((r) => r.sessionId) }
  ]
  if (botRows.length > 0) {
    workspaceItems.push({
      workspaceId: 'ws-bot',
      title: 'DS Bot',
      path: '',
      sessionIds: botRows.map((r) => r.sessionId)
    })
  }
  const workspaceSnapshot = { items: workspaceItems, pinnedSessionIds: [] }
  const baselineFrame = JSON.stringify({
    type: 'item',
    streamId: 'mobile-workspaces',
    value: { type: 'baseline', value: workspaceSnapshot }
  })
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body = null
      try {
        body = raw ? JSON.parse(raw) : null
      } catch {
        body = null
      }
      const delayFor = (pathname) => {
        if (pathname === '/api/session/list') return config.listMs
        if (pathname === '/api/session/page') return config.tailMs
        if (pathname === '/api/settings/describe') return config.settingsMs
        return 0
      }
      const pathname = new URL(req.url, 'http://x').pathname
      const record = { url: pathname, at: hr() }
      calls.push(record)
      const reply = (payload) => {
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' })
        res.end(JSON.stringify(payload))
      }
      if (req.method !== 'POST' || !pathname.startsWith('/api/')) {
        res.writeHead(404, { connection: 'close' })
        res.end()
        return
      }
      setTimeout(() => {
        if (pathname === '/api/bot') {
          // 原生 envelope：不是 {rpcId, result}。`workspaceId` 是文档腿隐藏集合的
          // 入口（lib/bridge.js:11496 refreshBotWorkspaceId 读它）。
          reply({ ok: true, value: botRows.length > 0 ? { workspaceId: 'ws-bot', members: [], groups: [] } : {} })
          return
        }
        let value = { echoed: true }
        if (pathname === '/api/session/list') value = { items: rows }
        else if (pathname === '/api/session/page') value = { records: fakeRecords(config.records), hasMore: false }
        else if (pathname === '/api/settings/describe') value = {}
        reply({ rpcId: body?.rpcId ?? null, result: { ok: true, value } })
      }, delayFor(pathname))
    })
  })
  server.keepAliveTimeout = 0
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'] || ''
    const accept = createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    // `workspace/follow` 的 baseline 帧：桥侧按 streamId 路由后叠进 workspaceSnapshot
    // （lib/mux-client.js:302-306 自己发 open、lib/bridge.js:12380 收帧）。
    if (new URL(req.url, 'http://x').pathname === '/api/remote.mux') socket.write(wsTextFrame(baselineFrame))
    sockets.add(socket)
    socket.on('error', () => sockets.delete(socket))
    socket.on('close', () => sockets.delete(socket))
    socket.on('data', () => {})
  })
  let port = 0
  return {
    calls,
    rows,
    botRows,
    workspaceSnapshot,
    mark: () => calls.length,
    countsSince: (from) => {
      const out = {}
      for (const c of calls.slice(from)) out[c.url] = (out[c.url] || 0) + 1
      return out
    },
    listen: () =>
      new Promise((ok) => {
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port
          ok()
        })
      }),
    get url() {
      return `http://127.0.0.1:${port}`
    },
    stop: () =>
      new Promise((ok) => {
        for (const s of sockets) s.destroy()
        sockets.clear()
        server.close(() => ok())
        server.closeAllConnections?.()
      })
  }
}

// ── 单次 HTTP（自建，不用 undici：全局池会把刚回收端口的 socket 交给下一次调用）──────

function requestOnce(url, { method = 'GET', headers = {}, timeoutMs = 20_000 } = {}) {
  const t0 = hr()
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.request(url, { method, agent: false, headers: { connection: 'close', ...headers } }, (res) => {
      const tHeaders = hr()
      const chunks = []
      let tFirstByte = null
      res.on('data', (c) => {
        if (tFirstByte === null) tFirstByte = hr()
        chunks.push(c)
      })
      res.on('end', () => {
        resolvePromise({
          status: res.statusCode,
          headers: res.headers,
          buffer: Buffer.concat(chunks),
          text: Buffer.concat(chunks).toString('utf8'),
          t0,
          tHeaders,
          tFirstByte: tFirstByte ?? tHeaders,
          tEnd: hr()
        })
      })
    })
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout after ${timeoutMs}ms: ${url}`)))
    req.on('error', rejectPromise)
    req.end()
  })
}

async function getJson(url, cookie) {
  const res = await requestOnce(url, { headers: cookie ? { cookie } : {} })
  let json = null
  try {
    json = JSON.parse(res.text)
  } catch {
    json = null
  }
  return { status: res.status, json, bytes: res.buffer.length }
}

// ── 桥 ──────────────────────────────────────────────────────────────────────────

function settingsDocument() {
  return {
    notify: { channel: 'off', key: '', enabled: false, clawbot: { botToken: '', userId: '', contextToken: '', quotaUsed: 0 } },
    tunnel: { token: '', hostname: '' },
    // 页侧首帧 beacon 只在 diagnostics.probe === true 时才注入（lib/bridge.js:4430/8536）。
    diagnostics: { probe: true }
  }
}

async function startBridge(ctx, harness) {
  const logs = []
  const bridge = new ctx.LanMobileBridge({
    harnessUrl: () => harness.url,
    innerAuth: { ready: async () => undefined, invalidate() {} },
    locale: 'zh',
    port: 0,
    pairingPinStore: { load: () => ({}), save: () => true },
    settingsStore: { load: () => settingsDocument(), save: () => true },
    botWorkspaceStore: null,
    tunnelLog: () => {},
    eventHoldMs: 0,
    log: (level, message) => logs.push({ t: hr(), level, message })
  })
  const snap = await bridge.start()
  // 真桥上这个字段由 `workspace/follow` 的 baseline 帧写入（lib/bridge.js:12385）；
  // 假宿主发同一份帧，这里先注入同一份，免得文档腿抢在帧前面看到空集。
  bridge.workspaceSnapshot = harness.workspaceSnapshot ?? { items: [] }
  const base = `http://127.0.0.1:${snap.port}`
  const token = new URL(snap.pairingUrl).searchParams.get('token')
  const pairRes = await requestOnce(`${base}/pair?token=${encodeURIComponent(token)}`, {
    headers: { 'user-agent': MOBILE_UA }
  })
  const cookie = /dsh_mobile=[^;]*/.exec(String(pairRes.headers['set-cookie'] ?? ''))?.[0] ?? null
  return { bridge, base, cookie, logs, snap, pairStatus: pairRes.status, harness }
}

function docBootInfo(html) {
  const stateMatch = /window\.__POCKET_BOOT_STATE__=("(?:[^"\\]|\\.)*")/.exec(html)
  const bootMatch = /window\.__POCKET_BOOT__=(\{[\s\S]*?\})\s*<\/script>/.exec(html)
  let syncReady = null
  let payloadBytes = null
  if (bootMatch) {
    payloadBytes = Buffer.byteLength(bootMatch[1])
    try {
      syncReady = JSON.parse(bootMatch[1])?.stageSummary?.syncReady ?? null
    } catch {
      syncReady = null
    }
  }
  let state = null
  if (stateMatch) {
    try {
      state = JSON.parse(stateMatch[1])
    } catch {
      state = null
    }
  }
  return { state, syncReady, payloadBytes }
}

function docLogLine(logs, from = 0) {
  for (let i = from; i < logs.length; i += 1) {
    const m = /^doc url=\S* bytes=(\d+) boot=(\S+) ledger=(\d+) build=(\d+) prewarm=(yes|no)/.exec(logs[i].message)
    if (m) {
      return {
        index: i,
        at: logs[i].t,
        bytes: Number(m[1]),
        shape: m[2],
        ledger: Number(m[3]),
        buildMs: Number(m[4]),
        prewarm: m[5]
      }
    }
  }
  return null
}

async function docLeg(ctx, session, options = {}) {
  const mark = session.harness.mark()
  const res = await requestOnce(`${session.base}/`, {
    headers: { cookie: session.cookie, 'user-agent': MOBILE_UA },
    timeoutMs: ctx.args.docDeadlineMs
  })
  if (res.status !== 200) throw new Error(`GET / returned ${res.status} (pairing=${session.pairStatus})`)
  const info = docBootInfo(res.text)
  // 每次取样只认自己那一趟的 `doc ...` 行（--reopen 的第二段不能用第一段的行）。
  const line = docLogLine(session.logs, options.logFrom ?? 0)
  if (!line) throw new Error('no `doc ...` line in bridge log')
  session.logCursor = line.index + 1
  const hostCalls = session.harness.countsSince(mark)
  return {
    shape: line.shape,
    hostCalls,
    sessionListCalls: hostCalls['/api/session/list'] ?? 0,
    botCalls: hostCalls['/api/bot'] ?? 0,
    docState: info.state,
    docSyncReady: info.syncReady,
    buildMs: line.buildMs,
    logBytes: line.bytes,
    bytes: res.buffer.length,
    bootPayloadBytes: info.payloadBytes,
    prewarm: line.prewarm,
    ledger: line.ledger,
    firstByteMs: round(res.tFirstByte - res.t0),
    headersMs: round(res.tHeaders - res.t0),
    totalMs: round(res.tEnd - res.t0),
    tFirstByte: res.tFirstByte
  }
}

async function pollLeg(ctx, session, doc) {
  const polls = []
  const deadline = ctx.args.pollDeadlineMs
  for (let i = 0; ; i += 1) {
    if (i > 0) await sleep(ctx.args.pollMs)
    const elapsed = hr() - doc.tFirstByte
    if (elapsed > deadline) break
    const res = await getJson(`${session.base}/api/boot?fast=1`, session.cookie)
    const at = round(hr() - doc.tFirstByte)
    const sm = res.json?.stageSummary ?? null
    const rows = Array.isArray(res.json?.sess?.items) ? res.json.sess.items.length : null
    const numbers =
      sm && typeof sm.sessions === 'number' && typeof sm.workspaces === 'number' && typeof sm.botSessions === 'number'
    const enter = Boolean(res.json?.team && sm && numbers && sm.syncReady === true && typeof sm.messages === 'number')
    polls.push({
      atMs: at,
      status: res.status,
      syncReady: sm?.syncReady ?? null,
      messages: sm?.messages ?? null,
      rows,
      enter
    })
    // 派发口径的「可用」＝响应里 syncReady 为真；enter 只是附带的页面进入门取样。
    if (sm?.syncReady === true) break
  }
  const firstReady = polls.find((p) => p.syncReady === true)
  const firstRows = polls.find((p) => p.rows !== null && p.rows > 0)
  const firstEnter = polls.find((p) => p.enter)
  return {
    intervalMs: ctx.args.pollMs,
    count: polls.length,
    readyMs: firstReady ? firstReady.atMs : null,
    rowsMs: firstRows ? firstRows.atMs : null,
    enterMs: firstEnter ? firstEnter.atMs : null,
    reachedSyncReady: Boolean(firstReady),
    polls
  }
}

// ── 页侧：无头 Edge + CDP ────────────────────────────────────────────────────────

class CDP {
  static async connect(wsUrl, timeoutMs = 15_000) {
    const ws = new WebSocket(wsUrl)
    await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('cdp websocket timeout')), timeoutMs)
      ws.onopen = () => {
        clearTimeout(timer)
        ok()
      }
      ws.onerror = () => {
        clearTimeout(timer)
        no(new Error('cdp websocket error'))
      }
    })
    return new CDP(ws)
  }

  constructor(ws) {
    this.ws = ws
    this.nextId = 0
    this.pending = new Map()
    this.handlers = new Map()
    ws.onmessage = (ev) => {
      let msg = null
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      if (msg.id !== undefined) {
        const slot = this.pending.get(msg.id)
        if (!slot) return
        this.pending.delete(msg.id)
        if (msg.error) slot.reject(new Error(msg.error.message))
        else slot.resolve(msg.result)
        return
      }
      const list = this.handlers.get(msg.method)
      if (list) for (const fn of list) fn(msg.params)
    }
  }

  send(method, params = {}) {
    const id = ++this.nextId
    return new Promise((ok, no) => {
      this.pending.set(id, { resolve: ok, reject: no })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(fn)
  }

  close() {
    try {
      this.ws.close()
    } catch {}
  }
}

async function waitForDevToolsPort(profileDir, child, timeoutMs = 20_000) {
  const file = join(profileDir, 'DevToolsActivePort')
  const started = hr()
  while (hr() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`edge exited early with code ${child.exitCode}`)
    if (existsSync(file)) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)
      const port = Number(lines[0])
      if (Number.isInteger(port) && port > 0) return port
    }
    await sleep(100)
  }
  throw new Error('DevToolsActivePort did not appear')
}

function killTree(pid) {
  if (!pid) return
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
}

function rmTemp(dir) {
  if (!dir) return null
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 })
  } catch {}
  return dir
}

function parseBeacon(logs, fromIndex) {
  for (let i = fromIndex; i < logs.length; i += 1) {
    const message = logs[i].message
    if (!message.includes('client diag') || !message.includes('"tag":"first frame"')) continue
    const detail = /"detail":"([^"]*)"/.exec(message)?.[1] ?? ''
    const num = (key) => {
      const m = new RegExp(`${key}=(\\d+)`).exec(detail)
      return m ? Number(m[1]) : null
    }
    const word = (key) => {
      const m = new RegExp(`${key}=(\\w+)`).exec(detail)
      return m ? m[1] : null
    }
    return {
      at: logs[i].t,
      detail,
      pageMs: num('ms'),
      responseStart: num('r'),
      firstPaint: num('f'),
      rows: num('rows'),
      verdict: word('verdict'),
      mode: word('mode'),
      boot: word('boot'),
      sessions: num('sess'),
      team: num('team'),
      ready: num('ready')
    }
  }
  return null
}

async function pageLeg(ctx, session, runInto) {
  if (!existsSync(ctx.args.edge)) {
    return { status: 'unsupported', reason: `edge not found at ${ctx.args.edge}` }
  }
  const profileDir = join(ctx.tempRoot, `edge-profile-${session.index}`)
  mkdirSync(profileDir, { recursive: true })
  const child = spawn(
    ctx.args.edge,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--mute-audio',
      '--remote-allow-origins=*',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
  )
  let cdp = null
  let browserCdp = null
  try {
    const port = await waitForDevToolsPort(profileDir, child)
    const listRaw = await requestOnce(`http://127.0.0.1:${port}/json/list`, { timeoutMs: 10_000 })
    const targets = JSON.parse(listRaw.text)
    const page = targets.find((t) => t.type === 'page')
    if (!page?.webSocketDebuggerUrl) throw new Error('no page target in /json/list')
    cdp = await CDP.connect(page.webSocketDebuggerUrl)
    const network = []
    cdp.on('Network.responseReceived', ({ response }) => {
      if (response?.url) network.push({ url: response.url, status: response.status })
    })
    await cdp.send('Network.enable')
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.setCookie', {
      name: 'dsh_mobile',
      value: session.cookie.split('=').slice(1).join('='),
      domain: '127.0.0.1',
      path: '/'
    })
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 2,
      mobile: true
    })
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: MOBILE_UA, platform: 'Android' })
    const logStart = session.logs.length
    await cdp.send('Page.navigate', { url: `${session.base}/` })
    const beacon = await (async () => {
      const deadline = hr() + ctx.args.docDeadlineMs
      while (hr() < deadline) {
        const found = parseBeacon(session.logs, logStart)
        if (found) return found
        await sleep(50)
      }
      return null
    })()
    // 首帧→可读：页侧 `entry tl` 读段（lib/pages.js:3106），f=首帧、t=补齐时刻。
    const entryTl = await (async () => {
      const deadline = hr() + 5_000
      while (hr() < deadline) {
        const found = parseEntryTl(session.logs, logStart)
        if (found) return found
        await sleep(50)
      }
      return null
    })()
    const navRaw = await cdp.send('Runtime.evaluate', {
      expression:
        "JSON.stringify((()=>{const n=performance.getEntriesByType('navigation')[0]||{nope:true};return {responseStart:Math.round(n.responseStart||0),domContentLoaded:Math.round(n.domContentLoadedEventEnd||0),loadEnd:Math.round(n.loadEventEnd||0)}})())",
      returnByValue: true
    })
    const navigation = JSON.parse(navRaw.result.value)
    const domRaw = await cdp.send('Runtime.evaluate', {
      expression:
        "JSON.stringify({rows:document.querySelectorAll('#workspaces .task-row[data-id]').length,bootHidden:(document.getElementById('bootOv')||{hidden:null}).hidden,bootState:window.__POCKET_BOOT_STATE__||null})",
      returnByValue: true
    })
    const dom = JSON.parse(domRaw.result.value)
    const docLine = docLogLine(session.logs, logStart)
    const requests = network.filter((r) => /\/api\/boot|\/app\.js|\/$/.test(r.url)).map((r) => `${r.status} ${r.url.replace(session.base, '')}`)
    const responseStart = beacon?.responseStart ?? navigation.responseStart
    if (!beacon) {
      return {
        status: 'timeout',
        reason: 'no `first frame` beacon in bridge log within doc deadline',
        navigation,
        dom,
        requests,
        docShape: docLine?.shape ?? null,
        docBuildMs: docLine?.buildMs ?? null
      }
    }
    // 首帧只认「有行落屏」那一趟；settle 到 6 s/10 s 上限才发 card/failed 的不是首帧读数。
    const painted = typeof beacon.rows === 'number' && beacon.rows > 0 && typeof beacon.pageMs === 'number'
    return {
      status: 'ok',
      // 导航→文档：页侧 navigation timing 的 responseStart（docs/entry-metrics-20261208.md §一）。
      navToDocMs: navigation.responseStart > 0 ? round(navigation.responseStart) : null,
      docToFirstFrameMs: painted ? round(beacon.pageMs - responseStart) : null,
      firstFrameToReadableMs: entryTl ? round(entryTl.t - entryTl.f) : null,
      entryTl,
      frameReason: painted ? null : `no painted frame (verdict=${beacon.verdict}, rows=${beacon.rows}, poll=${requests.find((r) => r.includes('/api/boot')) ?? 'none'})`,
      pageMs: beacon.pageMs,
      responseStart,
      navigation,
      dom,
      requests,
      verdict: beacon.verdict,
      mode: beacon.mode,
      rows: beacon.rows,
      boot: beacon.boot,
      sessions: beacon.sessions,
      team: beacon.team,
      docShape: docLine?.shape ?? null,
      docBuildMs: docLine?.buildMs ?? null,
      docFirstPaint: beacon.firstPaint,
      detail: beacon.detail
    }
  } finally {
    if (cdp) cdp.close()
    if (browserCdp) browserCdp.close()
    try {
      child.kill()
    } catch {}
    await sleep(200)
    killTree(child.pid)
    await new Promise((ok) => {
      if (child.exitCode !== null) return ok()
      child.once('exit', () => ok())
      setTimeout(ok, 3000)
    })
    rmTemp(profileDir)
  }
}

function parseEntryTl(logs, fromIndex) {
  for (let i = fromIndex; i < logs.length; i += 1) {
    const m = /client diag .*entry tl f=([\d.]+) t=([\d.]+) b=(\d+) c=(\d+)\/(\d+)/.exec(logs[i].message)
    if (m) {
      return {
        at: logs[i].t,
        f: Number(m[1]),
        t: Number(m[2]),
        batches: Number(m[3]),
        filled: Number(m[4]),
        rows: Number(m[5])
      }
    }
  }
  return null
}

// ── 二段取样（--reopen）──────────────────────────────────────────────────────────

/**
 * 第二次文档请求：先证清单已在手，再睡过 10 s 清单 TTL（lib/bridge.js:9402），
 * 让这一次重新决定「隐藏集合要不要整趟读 session/list」。
 * 改前（base）= 1 次整趟读（--list-ms），改后（changed）= 0 次。
 */
async function reopenLeg(ctx, session) {
  const peekOf = () => {
    try {
      return typeof session.bridge.sessionListPeek === 'function' ? session.bridge.sessionListPeek() : null
    } catch {
      return null
    }
  }
  let peek = peekOf()
  // 基线版没有 sessionListPeek：先读一次缓存把清单弄热，前置判据仍是「清单在手」。
  if (peek === null && typeof session.bridge.cachedSessionList === 'function') {
    try {
      await session.bridge.cachedSessionList(false)
    } catch {}
    peek = peekOf()
  }
  const warmBefore = peek !== null
  await sleep(ctx.args.reopenSleepMs)
  const doc2 = await docLeg(ctx, session, { logFrom: session.logCursor ?? 0 })
  return {
    sleepMs: ctx.args.reopenSleepMs,
    peekWarmBefore: warmBefore,
    peekWarmAfter: peekOf() !== null,
    shape: doc2.shape,
    buildMs: doc2.buildMs,
    firstByteMs: doc2.firstByteMs,
    totalMs: doc2.totalMs,
    sessionListCalls: doc2.sessionListCalls,
    hostCalls: doc2.hostCalls
  }
}

// ── 一轮 ────────────────────────────────────────────────────────────────────────

async function runOnce(ctx, index) {
  const harness = createFakeHost({
    listMs: ctx.args.listMs,
    tailMs: ctx.args.tailMs,
    settingsMs: ctx.args.settingsMs,
    sessions: ctx.args.sessions,
    records: ctx.args.records,
    bots: ctx.args.bots
  })
  await harness.listen()
  const run = { run: index + 1 }
  let session = null
  try {
    // 入口窗口：桥启动时就会起一次后台预读（配对页请求触发），文档腿这一趟的真实
    // 宿主开销落在「预读 + GET /」里，不在 GET / 的那几毫秒里。
    const entryMark = harness.mark()
    session = { index, ...(await startBridge(ctx, harness)) }
    if (!session.cookie) throw new Error('pairing did not return dsh_mobile cookie')
    const doc = await docLeg(ctx, session)
    doc.entryWindowCalls = harness.countsSince(entryMark)
    doc.entryWindowListCalls = doc.entryWindowCalls['/api/session/list'] ?? 0
    doc.entryWindowBotCalls = doc.entryWindowCalls['/api/bot'] ?? 0
    run.doc = doc
    const needsPoll = doc.shape === 'syncing' || doc.docSyncReady !== true
    if (needsPoll) {
      run.poll = await pollLeg(ctx, session, doc)
      run.poll.trigger = doc.shape === 'syncing' ? 'doc=syncing' : `doc=${doc.shape} syncReady=false`
    } else {
      run.poll = null
      run.pollSkipped = 'doc already complete (syncReady=true)'
    }
    if (ctx.args.reopen) run.reopen = await reopenLeg(ctx, session)
    run.fakeHostCalls = summariseCalls(harness.calls)
    await session.bridge.stop()
    session = null

    if (ctx.page.on) {
      const pageSession = { index, ...(await startBridge(ctx, harness)) }
      try {
        run.page = await pageLeg(ctx, pageSession, run)
        if (run.page.status !== 'ok') {
          ctx.page.on = false
          ctx.page.reason = run.page.reason || run.page.status
        }
      } finally {
        await pageSession.bridge.stop()
      }
    } else {
      run.page = { status: 'skipped', reason: ctx.page.reason || 'page leg disabled' }
    }
    return run
  } finally {
    if (session) await session.bridge.stop().catch(() => {})
    await harness.stop()
  }
}

function summariseCalls(calls) {
  const out = {}
  for (const c of calls) out[c.url] = (out[c.url] || 0) + 1
  return out
}

function median(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (v.length === 0) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 === 1 ? v[mid] : round((v[mid - 1] + v[mid]) / 2)
}

function buildReport(ctx, runs) {
  return {
    tool: 'entry-bench',
    at: new Date().toISOString(),
    root: ctx.root,
    node: process.version,
    config: {
      runs: ctx.args.runs,
      pollMs: ctx.args.pollMs,
      pollDeadlineMs: ctx.args.pollDeadlineMs,
      docDeadlineMs: ctx.args.docDeadlineMs,
      viewport: VIEWPORT,
      userAgent: MOBILE_UA,
      bots: ctx.args.bots,
      reopen: ctx.args.reopen,
      reopenSleepMs: ctx.args.reopenSleepMs,
      pageLegRequested: ctx.args.page !== 'off',
      edge: ctx.args.edge
    },
    fakeHost: {
      sessionListMs: ctx.args.listMs,
      sessionPageMs: ctx.args.tailMs,
      settingsDescribeMs: ctx.args.settingsMs,
      sessions: ctx.args.sessions,
      bots: ctx.args.bots,
      recordsPerSession: ctx.args.records,
      workspaceSnapshot:
        'workspace/follow baseline 帧（假宿主 upgrade 后推）+ 同份注入（bridge.workspaceSnapshot）；' +
        'bots>0 时含 ws-bot 工区，其 sessionIds 指向 N 条 BOT 子会话',
      note: 'list 20 / tail 40 ms 是派发口径给的近现网估值，不是本机实测'
    },
    runs,
    median: {
      docFirstByteMs: median(runs.map((r) => r.doc?.firstByteMs)),
      docHeadersMs: median(runs.map((r) => r.doc?.headersMs)),
      docTotalMs: median(runs.map((r) => r.doc?.totalMs)),
      docBytes: median(runs.map((r) => r.doc?.bytes)),
      docBuildMs: median(runs.map((r) => r.doc?.buildMs)),
      docSessionListCalls: median(runs.map((r) => r.doc?.sessionListCalls)),
      doc2FirstByteMs: median(runs.map((r) => r.reopen?.firstByteMs)),
      doc2BuildMs: median(runs.map((r) => r.reopen?.buildMs)),
      doc2SessionListCalls: median(runs.map((r) => r.reopen?.sessionListCalls)),
      pollCount: median(runs.map((r) => r.poll?.count)),
      pollReadyMs: median(runs.map((r) => r.poll?.readyMs)),
      pollEnterMs: median(runs.map((r) => r.poll?.enterMs)),
      pageDocToFirstFrameMs: median(runs.map((r) => r.page?.docToFirstFrameMs))
      ,
      pageNavToDocMs: median(runs.map((r) => r.page?.navToDocMs)),
      pageFirstFrameToReadableMs: median(runs.map((r) => r.page?.firstFrameToReadableMs))
    },
    pageLeg: pageLegStatus(ctx, runs)
  }
}

function pageLegStatus(ctx, runs) {
  if (ctx.args.page === 'off') return { status: 'skipped', reason: 'page leg disabled' }
  if (!ctx.page.on) return { status: 'unsupported', reason: ctx.page.reason }
  const painted = runs.filter((r) => typeof r.page?.docToFirstFrameMs === 'number')
  if (painted.length === 0) {
    return {
      status: 'no-frame',
      reason: runs.map((r) => r.page?.frameReason).filter(Boolean)[0] ?? 'no painted frame',
      note: 'CDP/Edge 段本身跑通（cookie、视口、UA、beacon 都取到），但这一趟页面没把任何一行画上屏，所以没有 doc→首帧数字'
    }
  }
  return { status: 'ok', paintedRuns: painted.length, runs: runs.length }
}

function printTable(report) {
  const lines = []
  const push = (s) => lines.push(s)
  push(`entry-bench  root=${report.root}`)
  push(
    `fakeHost: list=${report.fakeHost.sessionListMs}ms tail=${report.fakeHost.sessionPageMs}ms ` +
      `sessions=${report.fakeHost.sessions} records=${report.fakeHost.recordsPerSession} (估值口径，非实测)`
  )
  push('')
  push(
    [
      'run'.padEnd(4),
      'boot'.padEnd(9),
      'bytes'.padStart(7),
      'build'.padStart(6),
      '1stByte'.padStart(8),
      'total'.padStart(7),
      'list'.padStart(4),
      'polls'.padStart(5),
      'ready'.padStart(7),
      'doc2.1st'.padStart(8),
      'doc2.list'.padStart(9),
      'nav→doc'.padStart(7),
      'doc→frame'.padStart(10),
      'frame→read'.padStart(10),
      'rows'.padStart(4),
      'verdict'
    ].join(' ')
  )
  for (const r of report.runs) {
    const fmt = (n, w) => String(n ?? '-').padStart(w)
    push(
      [
        String(r.run).padEnd(4),
        String(r.doc?.shape ?? '-').padEnd(9),
        fmt(r.doc?.bytes, 7),
        fmt(r.doc?.buildMs, 6),
        fmt(r.doc?.firstByteMs, 8),
        fmt(r.doc?.totalMs, 7),
        fmt(r.doc?.sessionListCalls, 4),
        fmt(r.poll?.count, 5),
        fmt(r.poll?.readyMs, 7),
        fmt(r.reopen?.firstByteMs, 8),
        fmt(r.reopen?.sessionListCalls, 9),
        fmt(r.page?.navToDocMs, 7),
        fmt(r.page?.docToFirstFrameMs, 10),
        fmt(r.page?.firstFrameToReadableMs, 10),
        fmt(r.page?.rows, 4),
        String(r.page?.verdict ?? r.page?.status ?? '-')
      ].join(' ')
    )
  }
  const m = report.median
  push('')
  push(
    `median: 1stByte=${m.docFirstByteMs}ms total=${m.docTotalMs}ms bytes=${m.docBytes} build=${m.docBuildMs}ms ` +
      `list=${m.docSessionListCalls} polls=${m.pollCount} ready=${m.pollReadyMs}ms ` +
      `doc2: 1stByte=${m.doc2FirstByteMs}ms build=${m.doc2BuildMs}ms list=${m.doc2SessionListCalls} ` +
      `page: nav→doc=${m.pageNavToDocMs}ms doc→frame=${m.pageDocToFirstFrameMs}ms ` +
      `frame→read=${m.pageFirstFrameToReadableMs}ms`
  )
  push(`pageLeg: ${report.pageLeg.status}${report.pageLeg.reason ? ` — ${report.pageLeg.reason}` : ''}`)
  for (const r of report.runs) {
    if (r.page?.status && r.page.status !== 'ok') push(`  run ${r.run} page: ${r.page.status} — ${r.page.reason ?? ''}`)
  }
  process.stdout.write(lines.join('\n') + '\n')
}

// ── 入口 ────────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv)
  const root = resolve(args.root ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
  if (!existsSync(join(root, 'lib', 'bridge.js'))) throw new Error(`no lib/bridge.js under ${root}`)
  const tempRoot = mkdtempSync(join(tmpdir(), 'pocket-entry-bench-'))
  mkdirSync(join(tempRoot, 'dsh-home'), { recursive: true })
  // 隔离 DSH 数据根：桥的默认 store 全落这里，退出时整棵删掉，不碰真机数据。
  process.env.DSH_HOME = join(tempRoot, 'dsh-home')
  process.env.DSH_MOBILE_PORT = ''
  const { LanMobileBridge } = await import(pathToFileURL(join(root, 'lib', 'bridge.js')).href)
  const ctx = {
    args,
    root,
    tempRoot,
    LanMobileBridge,
    page: { on: args.page !== 'off', reason: null }
  }
  const runs = []
  try {
    for (let i = 0; i < args.runs; i += 1) {
      runs.push(await runOnce(ctx, i))
      if (!args.json) process.stderr.write(`\rrun ${i + 1}/${args.runs} done`)
    }
    if (!args.json) process.stderr.write('\n')
  } finally {
    if (!args.keepTemp) {
      const removed = rmTemp(tempRoot)
      if (!args.json && removed) process.stdout.write(`deleted: ${removed}\n`)
      if (args.json) process.stderr.write(`deleted: ${removed}\n`)
    } else if (!args.json) {
      process.stdout.write(`kept temp: ${tempRoot}\n`)
    }
  }
  const report = buildReport(ctx, runs)
  if (args.json) process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  else printTable(report)
}

main().catch((error) => {
  process.stderr.write(`entry-bench failed: ${error?.stack ?? error}\n`)
  process.exitCode = 1
})

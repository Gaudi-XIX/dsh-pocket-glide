// WP-OPS-BRIDGE B2 / inner-auth end-to-end.
//
// The bridge's loop back into the Host runs on one credential: a header object
// generated in this process, whose value the Host has been told to accept because
// the plugin registers an AuthenticationProvider carrying it. Nothing is
// redeemed and nothing expires, so what has to stay true is narrow and complete:
//
//   ① `ready()` hands out one constant, single-header, 64-hex credential for the
//      life of the process — `invalidate()` cannot make it drift;
//   ② the registered provider admits exactly a request that presents that value,
//      in either header representation the registry passes through (`Headers` on
//      the Fetch path, a plain record on the node:http path), and leaves every
//      other request to the next provider instead of throwing;
//   ③ every bridge→Host call carries the header — and still declares the json
//      content type the `/api` surface speaks (a body-less GET used to be the one
//      call that left without it);
//   ④ the credential NEVER travels back out to a phone: it is a process
//      credential that can call the Host directly, so a phone that received it
//      would hold the desktop's own authority;
//   ⑤ a phone's own cookie cannot satisfy the inner check — the Host has no
//      loopback exemption, which is the whole reason the credential exists.
//
// Self-contained on purpose: `test/helpers.js` is shared with the pages chain
// while this change runs, and editing it would make both workers red at once.
// The fake Host and the fake container below belong to this file only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LanMobileBridge } from '../lib/bridge.js'
import { createInnerAuth, createInnerAuthProvider } from '../lib/inner-auth.js'

/** One process secret: 32 random bytes, hex. */
const SECRET_PATTERN = /^[0-9a-f]{64}$/

/** fetch-shaped request over node:http with no keep-alive pool. */
function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const headers = { ...(options.headers ?? {}) }
    if (options.body != null) headers['content-length'] = Buffer.byteLength(String(options.body))
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: options.method ?? 'GET',
        headers,
        agent: false,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => {
          const body = Buffer.concat(chunks)
          resolve({
            status: res.statusCode,
            ok: res.statusCode >= 200 && res.statusCode < 300,
            headers: {
              get: (name) => {
                const value = res.headers[String(name).toLowerCase()]
                return Array.isArray(value) ? value[0] : (value ?? null)
              },
              raw: res.headers,
            },
            text: async () => body.toString('utf8'),
            json: async () => JSON.parse(body.toString('utf8')),
            bodyBytes: body,
          })
        })
      }
    )
    req.on('error', reject)
    if (options.body != null) req.write(options.body)
    req.end()
  })
}

/** The single header name and value the handle produces. */
async function credentialOf(innerAuth) {
  const credential = await innerAuth.ready()
  const names = Object.keys(credential)
  assert.equal(names.length, 1, `exactly one header, saw ${names.join(',')}`)
  return { name: names[0], value: credential[names[0]] }
}

/**
 * A Host that refuses every `/api` call which does not present the process
 * credential — the way the connection plugin refuses one no registered provider
 * admits. Records each inbound request so the assertions read the wire, not the
 * code. `turn` is armed only for the credential the Host was told to accept.
 */
function startFakeHost(credential) {
  /** @type {Array<{ method: string, path: string, headers: Record<string, string|string[]> }>} */
  const inbound = []

  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://fake-host')
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      inbound.push({ method: req.method ?? '?', path: u.pathname, headers: req.headers })
      if (!u.pathname.startsWith('/api/')) {
        res.writeHead(404).end()
        return
      }
      if (req.headers[credential.name] !== credential.value) {
        // The inner check has no loopback exemption on this line: a phone cookie
        // cannot satisfy it, and the bridge has to present its own credential.
        res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }).end('inner credential required')
        return
      }
      // The Host endpoint is the dotted one; the phone-facing route is
      // `/api/session-export`. Both spellings matter to this file's assertions.
      if (u.pathname === '/api/session.export') {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="s.zip"' })
        res.end(Buffer.from('ZIPBYTES'))
        return
      }
      let envelope = {}
      try {
        envelope = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch {
        envelope = {}
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      const value = u.pathname === '/api/session/list'
        ? { items: [{ sessionId: 'sess-inner', updatedAt: 1, projections: { asOfSeq: 7 } }] }
        : u.pathname === '/api/session/page'
          ? { records: [{ seq: 1, type: 'user/message', data: {} }], hasMore: false }
          : u.pathname === '/api/settings/describe'
            ? { namespaces: [] }
            : {}
      res.end(JSON.stringify({ rpcId: envelope.rpcId, result: { ok: true, value } }))
    })
  })

  return new Promise((resolve) => {
    // The bridge opens its mux carrier as soon as a phone is paired. Refusing the
    // upgrade outright (rather than leaving the socket hanging) keeps that
    // monitor's failure path fast and deterministic; the carrier is not what this
    // file pins.
    server.on('upgrade', (_req, socket) => socket.destroy())
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${String(server.address().port)}`,
      inbound,
      stop: () => new Promise((done) => {
        server.closeAllConnections()
        server.close(() => done())
      }),
    }))
  })
}

/** Boot the real bridge with the real credential handle against the fake Host. */
async function startRealChain() {
  const root = mkdtempSync(join(tmpdir(), 'pocket-inner-auth-'))
  const savedDshHome = process.env.DSH_HOME
  const savedDshMobilePort = process.env.DSH_MOBILE_PORT
  process.env.DSH_HOME = root
  process.env.DSH_MOBILE_PORT = ''
  const innerAuth = createInnerAuth()
  const credential = await credentialOf(innerAuth)
  const host = await startFakeHost(credential)
  const bridge = new LanMobileBridge({
    harnessUrl: () => host.url,
    innerAuth,
    locale: 'zh',
    port: 0,
    pairingPinStore: { load: () => ({}), save: () => true },
    tunnelLog: () => {},
  })
  const snapshot = await bridge.start()
  const base = `http://127.0.0.1:${String(snapshot.port)}`
  const token = new URL(snapshot.pairingUrl).searchParams.get('token')
  const paired = await request(`${base}/pair?token=${String(token)}`, { headers: { 'user-agent': 'PocketInnerAuth/1.0' } })
  const mobileCookie = String(paired.headers.get('set-cookie') ?? '').split(';')[0]
  // `/api/boot` refuses until a workspace baseline exists, and that baseline
  // rides the mux carrier — which this fake Host does not serve, because this
  // file pins the inner credential and not the carrier. Seeding the snapshot is
  // the only stub in here; the auth chain itself stays entirely real.
  bridge.workspaceSnapshot = { items: [] }

  async function stop() {
    await bridge.stop()
    await host.stop()
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
    if (savedDshMobilePort === undefined) delete process.env.DSH_MOBILE_PORT
    else process.env.DSH_MOBILE_PORT = savedDshMobilePort
    rmSync(root, { recursive: true, force: true })
  }

  return { bridge, base, mobileCookie, innerAuth, credential, host, stop }
}

test('the process credential is one constant hex header for the life of the handle', async () => {
  const innerAuth = createInnerAuth()
  const first = await innerAuth.ready()
  const { name, value } = await credentialOf(innerAuth)
  assert.match(value, SECRET_PATTERN, `32 random bytes as hex, saw ${value.length} chars`)
  assert.equal(await innerAuth.ready(), first, 'the same frozen object every time, not a copy')
  assert.equal(Object.isFrozen(first), true, 'a consumer cannot write the credential back')
  innerAuth.invalidate()
  assert.equal(await innerAuth.ready(), first, 'invalidating cannot make a constant credential drift')
  assert.equal(Object.keys(await innerAuth.ready())[0], name, 'and the header name is stable too')
})

test('the provider admits exactly the request that presents the secret', async () => {
  const secret = 'a'.repeat(64)
  const header = Object.keys(createInnerAuth().credential)[0]
  const peer = { principal: { kind: 'owner' }, signal: { aborted: false } }
  const minted = []
  const provider = createInnerAuthProvider({
    connection: {
      createPeer: (options) => {
        minted.push(options)
        return peer
      },
    },
    credential: { [header]: secret },
  })

  assert.equal(provider.authenticate({ headers: new Headers({ [header]: secret }) }), peer, 'the Fetch representation is read with get()')
  assert.equal(provider.authenticate({ headers: { [header]: secret } }), peer, 'a plain record is read too')
  assert.equal(
    provider.authenticate({ headers: { [header.toUpperCase()]: secret } }),
    peer,
    'record header names keep the caller casing, so the lookup ignores it',
  )
  assert.equal(minted.length, 1, 'one owner Peer, minted on first admission and reused after')
  assert.deepEqual(minted[0], { principal: { kind: 'owner' } }, 'the Peer speaks for the owner principal')

  assert.equal(provider.authenticate({ headers: new Headers() }), undefined, 'no header, no claim')
  assert.equal(provider.authenticate({ headers: { [header]: 'b'.repeat(64) } }), undefined, 'a same-length wrong value is refused')
  assert.equal(provider.authenticate({ headers: { [header]: `${secret}0` } }), undefined, 'a longer value is refused, not truncated')
  assert.equal(provider.authenticate({ headers: { [header]: secret.slice(0, 32) } }), undefined, 'a prefix is refused')
  assert.equal(provider.authenticate({ headers: undefined }), undefined, 'a request with no headers at all is simply not ours')
  assert.equal(minted.length, 1, 'a refusal never mints a Peer')

  const broken = createInnerAuthProvider({
    connection: { createPeer: () => { throw new Error('connection: cannot create a Peer after disposal') } },
    credential: { [header]: secret },
  })
  assert.equal(broken.authenticate({ headers: { [header]: secret } }), undefined, 'a Host that cannot mint answers "not mine", it does not throw')

  assert.throws(
    () => createInnerAuthProvider({ connection: {}, credential: {} }),
    /exactly one header/,
    'a credential with no header is a programming error, caught at construction',
  )
})

test('every bridge→Host /api call carries the credential header and the json content type', async () => {
  const chain = await startRealChain()
  try {
    const headers = { cookie: chain.mobileCookie, 'content-type': 'application/json' }
    const status = await request(`${chain.base}/api/status`, { headers })
    assert.equal(status.status, 200, 'the inner call succeeded, so the credential really was accepted')
    const boot = await request(`${chain.base}/api/boot`, { headers })
    assert.equal(boot.status, 200)
    const rpc = await request(`${chain.base}/api/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ method: 'session.list', payload: {} }),
    })
    assert.equal(rpc.status, 200)
    const exportRes = await request(`${chain.base}/api/session-export?sessionId=sess-inner`, { headers })
    assert.equal(exportRes.status, 200)

    const inner = chain.host.inbound.filter((entry) => entry.path.startsWith('/api/'))
    assert.ok(inner.length >= 3, `the Host was reached at least three times, saw ${String(inner.length)}`)
    for (const entry of inner) {
      const declared = Object.keys(entry.headers).find((name) => name.toLowerCase() === 'content-type')
      assert.equal(
        String(entry.headers[declared ?? '']).split(';')[0].trim(),
        'application/json',
        `${entry.method} ${entry.path} must declare the json wire it is speaking`,
      )
      assert.equal(
        entry.headers[chain.credential.name],
        chain.credential.value,
        `${entry.method} ${entry.path} must carry the process credential`,
      )
    }
    // Both verb shapes are covered: the RPC is a POST with a body, the export a
    // GET with none — the one that used to leave without a content type.
    assert.ok(inner.some((entry) => entry.method === 'GET'), 'a body-less GET is in the set being asserted')
  } finally {
    await chain.stop()
  }
})

test('the inner credential never travels back out to a phone', async () => {
  const chain = await startRealChain()
  try {
    const headers = { cookie: chain.mobileCookie, 'content-type': 'application/json' }
    const surfaces = [
      await request(`${chain.base}/`, { headers }),
      await request(`${chain.base}/api/status`, { headers }),
      await request(`${chain.base}/api/boot`, { headers }),
      await request(`${chain.base}/api/rpc`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ method: 'session.list', payload: {} }),
      }),
      await request(`${chain.base}/api/session-export?sessionId=sess-inner`, { headers }),
    ]
    assert.ok(surfaces.every((entry) => entry.status < 500), `the surfaces answered, got ${surfaces.map((entry) => String(entry.status)).join(',')}`)
    for (const entry of surfaces) {
      const headerBlob = JSON.stringify(entry.headers.raw)
      assert.ok(!headerBlob.includes(chain.credential.value), 'no response header carries the process credential')
      assert.ok(!headerBlob.includes(chain.credential.name), 'not even its header name is echoed back')
      assert.ok(!entry.bodyBytes.includes(chain.credential.value), 'no response body carries it')
      // What a phone IS handed stays exactly the cookies it should have.
      const setCookie = String(entry.headers.get('set-cookie') ?? '')
      assert.ok(!/dsh-auth-/.test(setCookie), `the browser-auth cookie is never issued to a handset: ${setCookie}`)
    }
    // And the pairing surface the phone actually received only ever names its own cookie.
    assert.match(chain.mobileCookie, /^dsh_mobile=/)
  } finally {
    await chain.stop()
  }
})

test('a phone cookie presented to the Host surface is not the inner credential', async () => {
  // The bridge may not satisfy the inner check by forwarding whatever the handset
  // sent: a phone's cookie has no authority on the Host's own `/api` surface.
  const chain = await startRealChain()
  try {
    // D1（2026-12-01 cold-open prewarm gate）：start() 的预热读在 startRealChain 返回后才落地，
    // 与被测的未配对请求无关；压平退避收干后，Host 侧留下的是**预热那趟桥凭据读**——
    // 不是手机的任何东西。判据因此拆成两半，两半都保住：
    //   (a) Host 侧带 /api/ 的条目恰好是桥自己问的那几条（带桥的 inner 凭据）；
    //   (b) 手机递来的那个 cookie 值，一次都没有以任何形态到达 Host。
    chain.bridge.prewarmDelay = async () => {}
    await chain.bridge._prewarmRun
    const rpc = await request(`${chain.base}/api/rpc`, {
      method: 'POST',
      headers: { cookie: 'dsh_mobile=not-a-real-session', 'content-type': 'application/json' },
    })
    assert.equal(rpc.status, 401, 'an unpaired handset gets refused by the bridge before any inner call')
    const apiEntries = chain.host.inbound.filter((entry) => entry.path.startsWith('/api/'))
    assert.equal(apiEntries.length, 3, 'the Host saw exactly the prewarm reads and nothing else: ' + JSON.stringify(apiEntries.map((entry) => entry.path)))
    assert.deepEqual(
      apiEntries.map((entry) => entry.path).sort(),
      ['/api/session/list', '/api/session/modelCatalog', '/api/settings/describe'],
      'the three Host reads are the prewarm ones, in full'
    )
    for (const entry of apiEntries) {
      assert.equal(
        entry.headers[chain.credential.name],
        chain.credential.value,
        `${entry.path} must carry the bridge's own inner credential`,
      )
    }
    // (b) 手机递来的那个 cookie 值，一次都没有到过 Host——换值的 cookie、别的头、别的形态
    // 都一样。这半条不许退化成「只看 cookie 头」。
    const phoneValue = 'not-a-real-session'
    assert.deepEqual(
      chain.host.inbound.filter((entry) => JSON.stringify(entry.headers ?? {}).includes(phoneValue)),
      [],
      'the Host was never asked to trust anything the phone presented'
    )
  } finally {
    await chain.stop()
  }
})

// 2026-12-24: Pocket 页面前台存活判据。
//
// 设计（用户更正）：人在 Pocket 内（主页或任一会话）就整页免推；切去微信
// 公众号/后台/锁屏后必须恢复推送。页面自己报真实前台可见性（visibilitychange /
// pagehide / pageshow / freeze / resume），bridge 只认这份报告；任何认证请求
// （尤其离开后仍到达的 /api/mobile-probe 探针）不再把页面续命。
import test from 'node:test'
import assert from 'node:assert/strict'
import { startBridge, httpFetch } from './helpers.js'
import { MOBILE_LIVE_FRESH_MS } from '../lib/constants.js'
import { mobilePageAssets } from '../lib/pages.js'

const REAL_KEY = 'SECRETKET1234567890AB'

function notifyOptions(sent, clock) {
  return {
    settingsStore: {
      load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    },
    ...(clock ? { now: () => clock.at } : {})
  }
}

async function visibility(t, cookie, visible, headers = {}) {
  return httpFetch(`${t.base}/api/page-visibility`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: t.base, ...headers },
    body: JSON.stringify({ visible })
  })
}

test('页面前台报告 visible 时整页免推；报 hidden 后立即恢复推送，后台探针不得续命', async () => {
  const sent = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: (pathname) => undefined },
    bridgeOptions: notifyOptions(sent)
  })
  try {
    const cookie = await t.pairMobile('PocketPresence/1.0')
    assert.equal(t.bridge.phoneLiveAt(), 0, '从未报告可见 = 不认为在看')
    assert.equal(t.bridge.pageLive(), false)

    const shown = await visibility(t, cookie, true)
    assert.equal(shown.status, 200)
    assert.equal((await shown.json()).ok, true)
    assert.equal(t.bridge.pageVisible, true)
    assert.ok(t.bridge.phoneLiveAt() > 0)
    assert.equal(t.bridge.pageLive(), true)
    assert.equal(await t.bridge.sendNotice('会话', '完成'), false, 'Pocket 前台时整页免推')
    assert.equal(sent.length, 0)

    const hidden = await visibility(t, cookie, false)
    assert.equal(hidden.status, 200)
    assert.equal((await hidden.json()).visible, false)
    assert.equal(t.bridge.pageVisible, false)
    assert.equal(t.bridge.phoneLiveAt(), 0, 'hidden 后立即不算活着')

    // The exact real-world failure: WeChat switched away, yet an authenticated
    // background telemetry beacon still arrives and refreshes device.lastSeenAt.
    const beforeProbe = [...t.bridge.devices.values()][0]?.lastSeenAt ?? 0
    await new Promise((resolve) => setTimeout(resolve, 5))
    const probe = await httpFetch(`${t.base}/api/mobile-probe`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'text/plain' },
      body: 'pt@1|1|1|1|17'
    })
    assert.equal(probe.status, 200)
    const afterProbe = [...t.bridge.devices.values()][0]?.lastSeenAt ?? 0
    assert.ok(afterProbe > beforeProbe, '认证请求确实刷新了设备注册表的 lastSeenAt')
    assert.equal(t.bridge.pageVisible, false, '探针不能把页面重新标成前台')
    assert.equal(t.bridge.phoneLiveAt(), 0, '探针不能续活页面判据')
    assert.equal(t.bridge.pageLive(), false)
    assert.equal(await t.bridge.sendNotice('会话', '完成'), true, '切走后通知恢复推送')
    assert.equal(sent.length, 1)
  } finally {
    await t.stop()
  }
})

test('前台真实页面请求刷新活性；无前台请求超过 30 秒自然过期（丢失 hidden 报告的兜底）', async () => {
  const sent = []
  const clock = { at: 1_800_000_000_000 }
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: (pathname) => undefined },
    bridgeOptions: notifyOptions(sent, clock)
  })
  try {
    const cookie = await t.pairMobile('PocketPresence/1.0')
    assert.equal((await visibility(t, cookie, true)).status, 200)
    assert.equal(t.bridge.pageLive(), true)

    clock.at += 20_000
    const status = await httpFetch(`${t.base}/api/status`, { headers: { cookie } })
    assert.equal(status.status, 200)
    assert.equal(t.bridge.pageVisible, true)
    clock.at += 20_000
    assert.equal(t.bridge.pageLive(), true, '前台页面请求把 30 秒窗口续上')

    // No more page requests: e.g. the WebView was frozen without delivering hidden.
    clock.at += MOBILE_LIVE_FRESH_MS + 1
    assert.equal(t.bridge.pageLive(), false, '前台证据过期后不再静音')
    assert.equal(await t.bridge.sendNotice('会话', '完成'), true)
    assert.equal(sent.length, 1)
  } finally {
    await t.stop()
  }
})

test('页面可见性端点需要认证且拒绝跨站/畸形报告', async () => {
  const sent = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: (pathname) => undefined },
    bridgeOptions: notifyOptions(sent)
  })
  try {
    const cookie = await t.pairMobile('PocketPresence/1.0')
    const noAuth = await httpFetch(`${t.base}/api/page-visibility`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ visible: true })
    })
    assert.equal(noAuth.status, 401)

    const cross = await visibility(t, cookie, true, { 'sec-fetch-site': 'cross-site' })
    assert.equal(cross.status, 403)
    assert.equal(t.bridge.pageVisible, undefined, '跨站报告不得改变前台态')

    const bad = await httpFetch(`${t.base}/api/page-visibility`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ visible: 'yes' })
    })
    assert.equal(bad.status, 400)
    assert.equal(t.bridge.pageVisible, undefined)
  } finally {
    await t.stop()
  }
})

test('出货页面脚本发出的可见性信号真的被桥收到（页面函数→HTTP→bridge）', async () => {
  const sent = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: { respond: (pathname) => undefined },
    bridgeOptions: notifyOptions(sent)
  })
  try {
    const cookie = await t.pairMobile('PocketPresence/1.0')
    const { js } = mobilePageAssets({ locale: 'zh' })
    const start = js.indexOf('let pgVis=null;')
    const end = js.indexOf("document.addEventListener('visibilitychange'", start)
    assert.ok(start >= 0 && end > start, 'shipped page carries the presence reporter')
    const source = js.slice(start, end)
    assert.equal(source.includes('setInterval'), false, 'the reporter adds no polling timer')
    const doc = { hidden: false, visibilityState: 'visible' }
    const nav = {
      sendBeacon(url, body) {
        if (url !== '/api/page-visibility') return false
        void httpFetch(t.base + url, {
          method: 'POST',
          headers: { cookie, 'content-type': 'text/plain;charset=UTF-8', origin: t.base },
          body
        })
        return true
      }
    }
    const fetchToBridge = (url, options = {}) =>
      httpFetch(t.base + url, {
        method: options.method ?? 'POST',
        headers: { ...(options.headers ?? {}), cookie, origin: t.base },
        body: options.body
      })
    const reportPageVisibility = new Function(
      'document', 'navigator', 'fetch', `const HPOST={method:'POST',headers:{'content-type':'application/json'}};\n${source}\nreturn reportPageVisibility;`
    )(doc, nav, fetchToBridge)

    reportPageVisibility()
    for (let i = 0; i < 100 && t.bridge.pageVisible !== true; i += 1) await new Promise((r) => setTimeout(r, 5))
    assert.equal(t.bridge.pageVisible, true, 'bridge received the page-reported visible signal')
    assert.equal(await t.bridge.sendNotice('会话', '完成'), false)

    doc.hidden = true
    doc.visibilityState = 'hidden'
    reportPageVisibility()
    for (let i = 0; i < 100 && t.bridge.pageVisible !== false; i += 1) await new Promise((r) => setTimeout(r, 5))
    assert.equal(t.bridge.pageVisible, false, 'bridge received the page-reported hidden signal')
    assert.equal(t.bridge.phoneLiveAt(), 0)
    assert.equal(await t.bridge.sendNotice('会话', '完成'), true)
  } finally {
    await t.stop()
  }
})

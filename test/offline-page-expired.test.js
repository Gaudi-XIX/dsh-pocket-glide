// 离线页（2026-12-23）：Pocket 走微信里的临时公网地址，地址失效时 navigator.onLine
// 仍是 true——页面打不开但网络没断。这时「重试」只会把同一个死地址再请求一次，
// 应当只留一句「可能是 Pocket 地址已失效，请用微信里最新的一条链接打开」。真的断网
// （navigator.onLine === false）才显示重试；online 事件照旧自动 reload。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderServiceWorker } from '../lib/pages.js'

const sw = renderServiceWorker()
const match = /const OFFLINE_HTML=(.*);\n/.exec(sw)
const offlineHtml = match ? JSON.parse(match[1]) : ''
const script = /<script>([\s\S]*?)<\/script>/.exec(offlineHtml)?.[1] ?? ''

function env(onLine) {
  const els = { retryBtn: { hidden: true } }
  const listeners = {}
  let reloads = 0
  const document = { getElementById: (id) => els[id] ?? null }
  const navigator = { onLine }
  const addEventListener = (name, fn) => { listeners[name] = fn }
  const location = { reload: () => { reloads += 1 } }
  const fn = new Function('navigator', 'document', 'addEventListener', 'location', script + '; return pocketOfflineSync;')
  const sync = fn(navigator, document, addEventListener, location)
  return { els, listeners, sync, reloads: () => reloads }
}

test('offline page: says the Pocket link may have expired, in both zh and en', () => {
  assert.ok(offlineHtml.includes('可能是 Pocket 地址已失效，请用微信里最新的一条链接打开'), 'zh guidance sentence')
  assert.ok(offlineHtml.includes('The Pocket link may have expired'), 'en guidance sentence')
  assert.ok(offlineHtml.includes('网络不可用'), 'still the offline title')
})

test('offline page: retry is hidden while online (address expired) and shown only for a real network drop', () => {
  const online = env(true)
  assert.equal(online.els.retryBtn.hidden, true, 'online but failing => no retry button, guidance only')
  const offline = env(false)
  assert.equal(offline.els.retryBtn.hidden, false, 'navigator.onLine === false => retry shown')
  online.sync()
  assert.equal(online.els.retryBtn.hidden, true, 'still hidden on a later sync while online')
})

test('offline page: the online event still reloads automatically', () => {
  const e = env(true)
  assert.equal(typeof e.listeners.online, 'function', 'an online listener is registered')
  e.listeners.online()
  assert.equal(e.reloads(), 1, 'coming back online reloads the page')
})

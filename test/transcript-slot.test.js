// 会话内加载三态阶梯（change 2026-11-22-unify-pocket-error-copy-and-two-stage-sync / T4）。
//
// 页面脚本在一个模板字面量里，不能 import，所以照本仓既有做法：把**真实**函数文本从
// 渲染后的 asset 里抠出来（extractFunction），配上受控的假计时器与假 DOM 跑。
// 阶梯没有自己的计时器：它搭在骨架屏 watchdog（armSkeletonWatchdog）的 5s 自链上，
// attempt===2 换中性文案（15s），attempt===3 出唯一重试块（20s）。覆盖：
// 0s 等待行 → 15s 原地换中性文案（不重建节点）→ 20s 唯一重试块；隧道档 / LAN 档
// 两种重试措辞；点 [data-reload] 清错误态并重开阶梯；watchdog 不再自己出重试块之外
// 的失败面。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const zh = mobilePageAssets({ locale: 'zh' })
const en = mobilePageAssets({ locale: 'en' })
const js = zh.js

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let i = start + `function ${name}(`.length
  let paren = 1
  let quote = ''
  while (i < source.length) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 2; continue }
      if (char === quote) quote = ''
    } else if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '(') paren += 1
    else if (char === ')') {
      paren -= 1
      if (paren === 0) break
    }
    i += 1
  }
  i += 1
  assert.equal(source[i], '{', `${name}'s body must start right after its paren list`)
  let depth = 0
  let bodyQuote = ''
  const regexAllowedAfter = new Set(['=', '(', ',', ':', '[', '!', '&', '|', '?', '{', ';', '+'])
  for (; i < source.length; i += 1) {
    const char = source[i]
    if (bodyQuote) {
      if (char === '\\') { i += 1; continue }
      if (char === bodyQuote) bodyQuote = ''
      continue
    }
    if (char === '/' && regexAllowedAfter.has(source[i - 1])) {
      // Skip a regex literal: esc() carries /[&<>"']/g, whose quote chars would
      // otherwise be read as string delimiters and unbalance the body.
      i += 1
      let inClass = false
      for (; i < source.length; i += 1) {
        const inner = source[i]
        if (inner === '\\') { i += 1; continue }
        if (inner === '[') inClass = true
        else if (inner === ']') inClass = false
        else if (inner === '/' && !inClass) break
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') { bodyQuote = char; continue }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`${name}: unbalanced body`)
}

// The rendered page carries the same copy table the widget uses; read it back so the
// assertions are against the strings that actually ship, not a re-typed copy.
function readCopy(source) {
  const at = source.indexOf('const L={')
  assert.notEqual(at, -1, 'the page script must carry the L copy table')
  let i = at + 'const L='.length
  let depth = 0
  let quote = ''
  const from = i
  for (; i < source.length; i += 1) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 1; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '"') { quote = char; continue }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return JSON.parse(source.slice(from, i + 1))
    }
  }
  throw new Error('unbalanced L table')
}

const L = readCopy(js)
const LEn = readCopy(en.js)

function fakeTimers() {
  const list = []
  let now = 0
  let seq = 0
  const setTimeout = (fn, ms = 0) => {
    seq += 1
    list.push({ id: seq, at: now + ms, fn, done: false, cancelled: false })
    return seq
  }
  const clearTimeout = (id) => {
    const timer = list.find((entry) => entry.id === id)
    if (timer) timer.cancelled = true
  }
  const advance = (ms) => {
    const target = now + ms
    for (;;) {
      const due = list
        .filter((timer) => !timer.done && !timer.cancelled && timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      due.done = true
      now = due.at
      due.fn()
    }
    now = target
  }
  return { setTimeout, clearTimeout, advance, pending: () => list.filter((t) => !t.done && !t.cancelled).length }
}

const PANEL_HTML = [
  '<div data-chat-panel="loading"><div class="boot-step is-active"><span class="boot-step-label">' + L.syncingMessages + '</span></div></div>',
  '<div data-chat-panel="slow" hidden><div class="boot-step is-active"><span class="boot-step-label">' + L.slowSyncing + '</span></div></div>',
  '<div data-chat-panel="error" hidden><p class="sync-error">' + L.chatFail + '</p><button type="button" class="older-row" data-reload="1">' + L.retry + '</button></div>',
  '<div data-chat-panel="stale" hidden><p class="sync-error">' + L.chatStale + '</p><button type="button" class="older-row" data-reload="1">' + L.retry + '</button></div>',
].join('')
const OVERLAY_HTML = '<h1 id="chatSyncTitle">' + L.syncingMessages + '</h1>' + PANEL_HTML
const visiblePanel = (box) => Object.entries(box._panels).find(([, hidden]) => !hidden)?.[0]

function buildSlotSandbox(opts = {}) {
  const timers = fakeTimers()
  const box = {
    innerHTML: OVERLAY_HTML,
    hidden: false,
    hasContent: false,
    _panels: { loading: false, slow: true, error: true, stale: true },
    title: L.syncingMessages,
    querySelector(selector) {
      if (selector === '.message:not(.earlier-msg)') return box.hasContent ? { painted: true } : null
      if (selector === '#chatSyncTitle') return {
        get textContent() { return box.title },
        set textContent(v) { box.title = String(v) },
      }
      return null
    },
    querySelectorAll(selector) {
      if (selector !== '[data-chat-panel]') return []
      return Object.keys(box._panels).map((name) => ({
        getAttribute: (k) => (k === 'data-chat-panel' ? name : null),
        get hidden() { return box._panels[name] },
        set hidden(v) { box._panels[name] = Boolean(v) },
      }))
    },
  }
  const body = `
    let activeSession=${JSON.stringify(opts.activeSession === undefined ? 's1' : opts.activeSession)};
    let sessionBlank=${Boolean(opts.sessionBlank)};
    let connectionMode=${JSON.stringify(opts.connectionMode || 'lan')};
    let lastTranscriptErr=${opts.lastTranscriptErr ? JSON.stringify(opts.lastTranscriptErr) : 'null'};
    let cg=null;
    let od=null;
    let streamEvents=[],olderEvents=[];
    const L=${JSON.stringify(L)};
    const $=()=>box;
    const markStreamSnapshot=()=>{};
    const hideSyncOverlay=()=>{box.hidden=true};
    const odSet=()=>{};
    // The real loadHistory returns a promise, so the watchdog re-arms from a microtask.
    // The fake clock here is synchronous, so the stub's finally() runs inline: the chain
    // still walks 5s per round, it just does not depend on the microtask queue draining.
    function loadHistory(){return {finally(fn){fn();return this}}}
    ${extractFunction(js, 'esc')}
    ${extractFunction(js, 'transcriptHasContent')}
    ${extractFunction(js, 'contentUp')}
    ${extractFunction(js, 'setChatSyncState')}
    ${extractFunction(js, 'transcriptSlotLabel')}
    ${extractFunction(js, 'clearSkeletonWatchdog')}
    ${extractFunction(js, 'armSkeletonWatchdog')}
    return {
      armSkeletonWatchdog, clearSkeletonWatchdog, transcriptSlotLabel, box, L,
      addMessage() { streamEvents.push({ id: 'm1' }); box.hasContent = true },
      get lastTranscriptErr() { return lastTranscriptErr },
      setErr(e) { lastTranscriptErr = e },
    }
  `
  const factory = new Function('box', 'setTimeout', 'clearTimeout', body)
  const sandbox = factory(box, timers.setTimeout, timers.clearTimeout)
  return { sandbox, timers, box }
}

test('T4.0 the copy table ships the agreed zh/en strings verbatim', () => {
  assert.equal(L.syncingMessages, '正在同步最新消息')
  assert.equal(L.slowSyncing, '网络较慢，仍在同步最新消息…会自动继续')
  assert.equal(L.chatFailTitle, '没能同步最新消息')
  assert.equal(L.chatFail, '最新消息没能同步出来')
  assert.equal(L.chatStale, '连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。')
  assert.equal(L.failed, '这一步没完成，请重试')
  assert.equal(LEn.failed, 'That did not go through — try again.')
  assert.equal(L.tunnelGone, '隧道地址连不上：请回电脑前在 Pocket 重新获取地址')
  assert.equal(LEn.tunnelGone, 'The tunnel address is not reachable. Get a fresh one at the computer.')
  assert.equal(L.streamDownTunnel, '隧道地址连不上，正在自动重试…')
  assert.equal(LEn.streamDownTunnel, 'The tunnel address is not reachable, retrying on its own…')
  assert.equal(L.tunnelWarn, '隧道地址约 {n} 分钟后失效，请及时收尾')
  assert.equal(LEn.tunnelWarn, 'This remote link expires in about {n} min. Finish up soon.')
  assert.equal(L.loadFailed, '消息没能加载出来')
  assert.equal(L.retry, '重试')
  assert.ok(!('sendFailed' in L), 'the undefined sendFailed key is gone: send() now reuses L.failed')
  assert.equal(js.includes('请求失败'), false, 'the old 「请求失败」 copy is gone from the zh shell')
  assert.equal(js.includes('远程链接断了'), false, 'the old 「远程链接断了」 copy is gone from the zh shell')
})

test('T4.1 stage 0 holds until 15s, then reveals the slow panel in place', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  assert.equal(sandbox.L.syncingMessages, '正在同步最新消息')
  assert.ok(js.includes('esc(L.syncingMessages)'), 'stage 0 is still rendered by syncOverlayHtml')
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(14999)
  assert.equal(visiblePanel(box), 'loading', 'under 15s the loading panel stays visible')
  assert.equal(box.title, L.syncingMessages, 'and the title stays neutral')
  assert.equal(box.innerHTML, OVERLAY_HTML, 'the overlay markup is never rebuilt')
  timers.advance(1)
  assert.equal(visiblePanel(box), 'slow', 'at 15s the slow panel takes over')
  assert.equal(box.title, L.syncingMessages, 'the title stays neutral in the slow state')
  assert.ok(box.innerHTML.includes(L.slowSyncing), 'the slow copy is the unified slowSyncing')
  assert.equal(box.innerHTML, OVERLAY_HTML, 'slow toggles the existing panel, not a new block')
})

test('T4.2 at 20s the unified error panel appears, with one visible reload affordance', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.equal(visiblePanel(box), 'slow', 'no failure state before 20s')
  timers.advance(1)
  assert.equal(visiblePanel(box), 'error', 'the error panel is the only visible state')
  assert.equal(box.title, L.chatFailTitle, 'the heading uses the unified failure title')
  assert.ok(box.innerHTML.includes(L.chatFail), 'the error panel carries the unified failure copy')
  assert.ok(box.innerHTML.includes(L.retry))
  assert.equal(timers.pending(), 0, 'the ladder stops after the retry round')
})

test('T4.2b a blank session still walks the ladder to the error panel at 20s', () => {
  const { sandbox, timers, box } = buildSlotSandbox({sessionBlank:true})
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.equal(visiblePanel(box), 'slow', 'blank or not, no failure state before 20s')
  timers.advance(1)
  assert.equal(visiblePanel(box), 'error', 'the blank session reaches the unified error panel')
  assert.ok(box.innerHTML.includes('data-reload="1"'), 'and the same reload affordance is tappable')
  assert.equal(timers.pending(), 0, 'the ladder stops after the retry round')
})
test('T4.3 content arriving stops the ladder before either stage fires', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(6000)
  sandbox.addMessage()
  timers.advance(30000)
  assert.equal(box.hidden, true, 'a painted transcript hides the unified overlay')
  assert.equal(box.innerHTML, OVERLAY_HTML, 'and the overlay markup is not rewritten')
})

test('T4.3b re-opening another session cancels the previous ladder', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(30000)
  assert.equal(visiblePanel(box), 'error', 'only one ladder runs: one unified error state')
  assert.equal(timers.pending(), 0, 'and it holds no live timer once done')
})

test('T4.4 the tunnel family picks the stale-address panel; a plain failure keeps the error panel', () => {
  const tunnel = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  tunnel.sandbox.armSkeletonWatchdog('s1')
  tunnel.timers.advance(20000)
  assert.equal(visiblePanel(tunnel.box), 'stale', 'transport failure on the tunnel shows the stale-address panel')
  assert.ok(tunnel.box.innerHTML.includes(L.chatStale), 'it names how to get a fresh address')
  assert.equal(tunnel.box.title, L.chatFailTitle)

  const cut = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { disconnected: true } })
  cut.sandbox.armSkeletonWatchdog('s1')
  cut.timers.advance(20000)
  assert.equal(visiblePanel(cut.box), 'stale', 'a dropped tunnel (401/close) reads the same way')

  const lanErr = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { errorCode: 'session/history' } })
  lanErr.sandbox.armSkeletonWatchdog('s1')
  lanErr.timers.advance(20000)
  assert.equal(visiblePanel(lanErr.box), 'error', 'an unrelated failure on the tunnel keeps the generic failure panel')

  const plain = buildSlotSandbox({ connectionMode: 'lan', lastTranscriptErr: { transport: true } })
  plain.sandbox.armSkeletonWatchdog('s1')
  plain.timers.advance(20000)
  assert.equal(visiblePanel(plain.box), 'error', 'on the LAN there is no tunnel address to blame')
})

test('T4.5 the reload tap clears the error state and restarts the ladder', () => {
  const retry = extractFunction(js, 'retryTranscriptLoad')
  assert.match(
    retry,
    /clearTransientError\('chatError'\);importantErrorActive=false;lastTranscriptErr=null;/,
    'clear the red bar and forget the stale error first',
  )
  assert.ok(retry.includes("setChatSyncState('loading')"), 'the overlay returns to loading')
  assert.ok(retry.includes('armSkeletonWatchdog(activeSession);void loadHistory(true,true)'), 'then re-arm the ladder and refetch')

  const { sandbox, timers, box } = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(20000)
  assert.equal(visiblePanel(box), 'stale')
  const fresh = buildSlotSandbox()
  fresh.sandbox.armSkeletonWatchdog('s1')
  fresh.timers.advance(15000)
  assert.equal(visiblePanel(fresh.box), 'slow', 'the ladder starts over from stage 0 after a reload')
})

test('T4.6 the ladder rides the skeleton watchdog; it no longer has its own timers', () => {
  assert.equal(js.includes('TRANSCRIPT_SLOW_MS'), false, 'no bespoke ladder timer constants were introduced')
  const calls = js.match(/transcriptSlotLabel\(/g) || []
  assert.equal(calls.length, 3, 'definition + the two guarded calls inside the watchdog')
  const watchdogAt = js.indexOf('function armSkeletonWatchdog(sessionId,attempt=0){')
  assert.notEqual(watchdogAt, -1, 'the watchdog is the ladder host')
  const watchdog = js.slice(watchdogAt, watchdogAt + 400)
  assert.ok(watchdog.includes("if(attempt>3)return;"), 'the watchdog keeps one extra round for the retry block')
  assert.ok(watchdog.includes("if(attempt===2)transcriptSlotLabel('slow');"), '15s: the neutral slow copy')
  assert.ok(watchdog.includes("if(attempt>=3){transcriptSlotLabel('retry');return}"), '20s: the one retry block, then stop')
  assert.ok(!watchdog.includes('showTranscriptRetry('), 'the watchdog itself does not build a retry block')
  assert.ok(js.includes('armSkeletonWatchdog(activeSession);void loadHistory(true,true)'), 'the reload branch re-arms the same watchdog')
})

test('T4.7 the file does not reintroduce the abandoned copy', () => {
  const own = mobilePageAssets({ locale: 'zh' }).js
  assert.equal(own.includes('正在同步会话内容…'), false, 'the abandoned 「正在同步会话内容…」 wording never ships')
  assert.equal(own.includes('showTranscriptRetry()'), false, 'every retry render goes through a copy argument')
})

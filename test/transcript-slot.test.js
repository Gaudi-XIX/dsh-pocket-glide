// 会话内同步遮罩四态（2026-12-26 四页统一，原型第 4 页）：loading → slow（15s 中性文案，不折行）→ error/stale（20s，信息栏给原因 + 重试）。
// 计时器仍是 armSkeletonWatchdog 的 5s 自链；重试按钮在 #syncOverlay 信息栏里，点它重走同一条加载链。
// 遮罩是出货文档里的静态四态 DOM，setChatSyncState 只切 hidden/标题/is-error，不再往 #messages 写重试块。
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
import { mobilePageAssets, renderMobilePage } from '../lib/pages.js'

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

const WAIT_HTML = '<div class="boot-step is-active"><span class="boot-step-label">' + L.syncingMessages + '</span></div>'

function buildSlotSandbox(opts = {}) {
  const timers = fakeTimers()
  const title = { textContent: L.syncingMessages }
  const rail = { classes: new Set(), classList: { toggle: (name, on) => { if (on) rail.classes.add(name); else rail.classes.delete(name) } } }
  const panels = ['loading', 'slow', 'error', 'stale'].map((state) => ({ hidden: state !== 'loading', getAttribute: () => state }))
  const overlay = { hidden: false, querySelector: (sel) => (sel === '#chatSyncTitle' ? title : sel === '#chatSyncRail' ? rail : null), querySelectorAll: (sel) => (sel === '[data-chat-panel]' ? panels : []) }
  const messages = { innerHTML: String(), querySelector: () => null }
  const body = `
    let activeSession=${JSON.stringify(opts.activeSession === undefined ? 's1' : opts.activeSession)};
    let sessionBlank=${Boolean(opts.sessionBlank)};
    let connectionMode=${JSON.stringify(opts.connectionMode || 'lan')};
    let lastTranscriptErr=${opts.lastTranscriptErr ? JSON.stringify(opts.lastTranscriptErr) : 'null'};
    let cg=null;
    let od=null;
    let streamEvents=[],olderEvents=[];
    let transcriptOwner=null;
    let importantErrorActive=false;
    const L=${JSON.stringify(L)};
    const $=(id)=>id==='syncOverlay'?overlay:id==='messages'?messages:null;
    const markStreamSnapshot=()=>{};
    const odSet=()=>{};
    const clearTransientError=()=>{};
    // The real loadHistory returns a promise, so the watchdog re-arms from a microtask.
    // The fake clock here is synchronous, so the stub's finally() runs inline: the chain
    // still walks 5s per round, it just does not depend on the microtask queue draining.
    function loadHistory(){return {finally(fn){fn();return this}}}
    ${extractFunction(js, 'esc')}
    ${extractFunction(js, 'transcriptHasContent')}
    ${extractFunction(js, 'contentUp')}
    ${extractFunction(js, 'setChatSyncState')}
    ${extractFunction(js, 'showSyncOverlay')}
    ${extractFunction(js, 'hideSyncOverlay')}
    ${extractFunction(js, 'transcriptSlotLabel')}
    ${extractFunction(js, 'retryTranscriptLoad')}
    ${extractFunction(js, 'clearSkeletonWatchdog')}
    ${extractFunction(js, 'armSkeletonWatchdog')}
    return {
      armSkeletonWatchdog, clearSkeletonWatchdog, transcriptSlotLabel, retryTranscriptLoad, overlay, messages, title, rail, panels, L,
      addMessage() { streamEvents.push({ id: 'm1' }) },
      get lastTranscriptErr() { return lastTranscriptErr },
      setErr(e) { lastTranscriptErr = e },
    }
  `
  const factory = new Function('overlay', 'messages', 'setTimeout', 'clearTimeout', 'title', 'rail', 'panels', body)
  const sandbox = factory(overlay, messages, timers.setTimeout, timers.clearTimeout, title, rail, panels)
  const visible = () => panels.filter((p) => !p.hidden).map((p) => p.getAttribute('data-chat-panel'))
  return { sandbox, timers, overlay, messages, title, rail, panels, visible }
}

test('T4.0 the copy table ships the agreed zh/en strings verbatim', () => {
  assert.equal(L.syncingMessages, '正在同步最新消息')
  assert.equal(LEn.syncingMessages, 'Syncing latest messages')
  assert.equal(L.slowSyncing, '网络较慢，仍在同步最新消息…')
  assert.equal(LEn.slowSyncing, 'Network is slow — still syncing…')
  assert.equal(L.chatFailTitle, '没能同步最新消息')
  assert.equal(LEn.chatFailTitle, 'Could not sync messages')
  assert.equal(L.chatFail, '最新消息没能同步出来')
  assert.equal(LEn.chatFail, 'The latest messages could not load')
  assert.equal(L.chatStale, '连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。')
  assert.equal(LEn.chatStale, 'The link has expired. Go back to the computer and get a new address in Pocket.')
  assert.equal(L.retry, '重试')
  assert.equal(LEn.retry, 'Retry')
  assert.equal(L.failed, '这一步没完成，请重试')
  assert.equal(LEn.failed, 'That did not go through — try again.')
  assert.equal(L.tunnelGone, '隧道地址连不上：请回电脑前在 Pocket 重新获取地址')
  assert.equal(LEn.tunnelGone, 'The tunnel address is not reachable. Get a fresh one at the computer.')
  assert.equal(L.streamDownTunnel, '隧道地址连不上，正在自动重试…')
  assert.equal(LEn.streamDownTunnel, 'The tunnel address is not reachable, retrying on its own…')
  assert.equal(L.tunnelWarn, '隧道地址约 {n} 分钟后失效，请及时收尾')
  assert.equal(LEn.tunnelWarn, 'This remote link expires in about {n} min. Finish up soon.')
  assert.equal(L.loadFailed, '消息没能加载出来')
  assert.ok(!('sendFailed' in L), 'the undefined sendFailed key is gone: send() now reuses L.failed')
  assert.equal(js.includes('请求失败'), false, 'the old 「请求失败」 copy is gone from the zh shell')
  assert.equal(js.includes('远程链接断了'), false, 'the old 「远程链接断了」 copy is gone from the zh shell')
  assert.equal(js.includes('syncOverlayHtml'), false, 'the old JS-injected overlay builder is gone')
})

test('T4.1 stage 0 holds until 15s, then swaps to the slow label in place (same title node, no re-render)', () => {
  const { sandbox, timers, title, visible, rail } = buildSlotSandbox()
  assert.equal(sandbox.L.syncingMessages, '正在同步最新消息')
  const titleNode = title
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(14999)
  assert.equal(title.textContent, L.syncingMessages, 'under 15s the overlay keeps the neutral syncing title')
  assert.deepEqual(visible(), ['loading'], 'and the loading panel with the spinner')
  timers.advance(1)
  assert.deepEqual(visible(), ['slow'], 'at 15s the rail swaps to the slow label')
  assert.equal(title.textContent, L.syncingMessages, 'the title stays neutral — slow is not an error')
  assert.equal(title, titleNode, 'the title node is the same object (no re-render)')
  assert.equal(rail.classes.has('is-error'), false, 'rail stays calm on slow')
  assert.equal(sandbox.messages.innerHTML, '', 'nothing is written into the transcript')
})

test('T4.2 at 20s the overlay switches to the error panel with the single retry affordance; no transcript block', () => {
  const { sandbox, timers, title, visible, rail, messages } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.deepEqual(visible(), ['slow'], 'no error before 20s')
  assert.equal(rail.classes.has('is-error'), false)
  timers.advance(1)
  assert.deepEqual(visible(), ['error'], 'at 20s the error panel is the only visible one')
  assert.equal(title.textContent, L.chatFailTitle, 'title becomes the failure title')
  assert.equal(rail.classes.has('is-error'), true, 'rail turns into the danger surface')
  assert.equal(messages.innerHTML, '', 'no retry block is written into #messages any more')
  assert.equal(timers.pending(), 0, 'the watchdog stops after the retry round')
  const html = renderMobilePage({ locale: 'zh', boot: null })
  assert.ok(html.includes(L.chatFail), 'LAN error copy ships in the static error panel')
  assert.ok(html.includes(L.retry), 'retry label ships in the static panel')
  const overlayHtml = html.slice(html.indexOf('<div id="syncOverlay"'), html.indexOf('<header>', html.indexOf('<div id="syncOverlay"')))
  assert.equal((overlayHtml.match(/data-reload="1"/g) || []).length, 2, 'error and stale each carry exactly one reload affordance inside the overlay')
})

test('T4.2b a blank session still reaches the error panel at 20s', () => {
  const { sandbox, timers, title, visible } = buildSlotSandbox({ sessionBlank: true })
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.deepEqual(visible(), ['slow'], 'blank or not, no error before 20s')
  timers.advance(1)
  assert.deepEqual(visible(), ['error'], 'the blank session reaches the error panel')
  assert.equal(title.textContent, L.chatFailTitle)
  assert.equal(timers.pending(), 0, 'the watchdog stops after the retry round')
})

test('T4.3 content arriving stops the watchdog before either stage fires', () => {
  const { sandbox, timers, overlay, title, visible } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(6000)
  sandbox.addMessage()
  timers.advance(30000)
  assert.equal(overlay.hidden, true, 'a painted transcript hides the overlay')
  assert.equal(title.textContent, L.syncingMessages, 'and no slow/error swap happened either')
  assert.equal(sandbox.messages.innerHTML, '', 'transcript is never overwritten by the overlay')
})

test('T4.3b re-opening another session cancels the previous watchdog', () => {
  const { sandbox, timers, title, visible } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(30000)
  assert.deepEqual(visible(), ['error'], 'only one chain runs: one error state')
  assert.equal(title.textContent, L.chatFailTitle)
  assert.equal(timers.pending(), 0, 'and it holds no live timer once done')
})

test('T4.4 the tunnel family picks stale; a plain failure keeps the LAN error copy', () => {
  const tunnel = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  tunnel.sandbox.armSkeletonWatchdog('s1')
  tunnel.timers.advance(20000)
  assert.deepEqual(tunnel.visible(), ['stale'], 'transport failure on the tunnel shows the stale panel')
  assert.equal(tunnel.title.textContent, L.chatFailTitle)
  assert.equal(tunnel.rail.classes.has('is-error'), true)

  const cut = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { disconnected: true } })
  cut.sandbox.armSkeletonWatchdog('s1')
  cut.timers.advance(20000)
  assert.deepEqual(cut.visible(), ['stale'], 'a dropped tunnel (401/close) reads the same way')

  const lan = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { errorCode: 'session/history' } })
  lan.sandbox.armSkeletonWatchdog('s1')
  lan.timers.advance(20000)
  assert.deepEqual(lan.visible(), ['error'], 'an unrelated failure on the tunnel keeps the honest generic copy')

  const plain = buildSlotSandbox({ connectionMode: 'lan', lastTranscriptErr: { transport: true } })
  plain.sandbox.armSkeletonWatchdog('s1')
  plain.timers.advance(20000)
  assert.deepEqual(plain.visible(), ['error'], 'on the LAN there is no tunnel address to blame')
  const html = renderMobilePage({ locale: 'zh', boot: null })
  assert.ok(html.includes(L.chatStale), 'stale copy ships in the static stale panel')
  assert.ok(html.includes(L.chatFail), 'generic error copy ships too')
})

test('T4.5 the reload tap clears the error state and restarts the same loading chain', () => {
  const branchAt = js.indexOf("if(e.target.closest('[data-reload]')){")
  assert.notEqual(branchAt, -1, 'the delegated reload branch must exist')
  const branch = js.slice(branchAt, branchAt + 120)
  assert.match(branch, /^if\(e\.target\.closest\('\[data-reload\]'\)\)\{retryTranscriptLoad\(\);return\}/, 'the reload tap delegates to retryTranscriptLoad and returns')
  assert.ok(js.includes("$('syncOverlay').onclick=e=>{if(e.target.closest&&e.target.closest('[data-reload]'))retryTranscriptLoad()}"), 'the overlay rail retry button is wired to the same retry')
  const retry = extractFunction(js, 'retryTranscriptLoad')
  assert.match(retry, /clearTransientError\('chatError'\);importantErrorActive=false;lastTranscriptErr=null;/, 'clear the red bar and forget the stale error first')
  assert.match(retry, /if\(box&&!box\.hidden\)setChatSyncState\('loading'\)/, 'visible overlay returns to loading')
  assert.match(retry, /armSkeletonWatchdog\(activeSession\);void loadHistory\(true,true\)/, 'then re-arm the watchdog and refetch')

  const { sandbox, timers, title, visible, rail, overlay } = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(20000)
  assert.deepEqual(visible(), ['stale'])
  sandbox.retryTranscriptLoad()
  assert.equal(overlay.hidden, false, 'overlay stays up through the retry')
  assert.deepEqual(visible(), ['loading'], 'back to the loading panel')
  assert.equal(title.textContent, L.syncingMessages, 'title back to neutral syncing copy')
  assert.equal(rail.classes.has('is-error'), false, 'rail error surface cleared')
  assert.equal(sandbox.lastTranscriptErr, null, 'stale error forgotten')
  timers.advance(15000)
  assert.deepEqual(visible(), ['slow'], 'the chain starts over: slow at 15s')
  timers.advance(5000)
  assert.deepEqual(visible(), ['error'], 'and error at 20s again (no stale error left)')
})

test('T4.6 the watchdog rides the skeleton chain; it no longer has its own timers', () => {
  assert.equal(js.includes('TRANSCRIPT_SLOW_MS'), false, 'no bespoke ladder timer constants were introduced')
  const calls = js.match(/transcriptSlotLabel\(/g) || []
  assert.equal(calls.length, 3, 'definition + the two guarded calls inside the watchdog')
  const watchdogAt = js.indexOf('function armSkeletonWatchdog(sessionId,attempt=0){')
  assert.notEqual(watchdogAt, -1, 'the watchdog is the ladder host')
  const watchdog = js.slice(watchdogAt, watchdogAt + 400)
  assert.ok(watchdog.includes("if(attempt>3)return;"), 'the watchdog keeps one extra round for the retry state')
  assert.ok(watchdog.includes("if(attempt===2)transcriptSlotLabel('slow');"), '15s: the neutral slow copy')
  assert.ok(watchdog.includes("if(attempt>=3){transcriptSlotLabel('retry');return}"), '20s: the one error/stale state, then stop')
  assert.ok(!watchdog.includes('showTranscriptRetry('), 'the watchdog itself never builds a retry block')
  assert.ok(js.includes('armSkeletonWatchdog(activeSession);void loadHistory(true,true)'), 'the retry path re-arms the same watchdog')
})

test('T4.7 the file does not reintroduce the abandoned copy or the old transcript retry block', () => {
  const own = mobilePageAssets({ locale: 'zh' }).js
  assert.equal(own.includes('正在同步会话内容…'), false, 'the abandoned 「正在同步会话内容…」 wording never ships')
  assert.equal(own.includes('showTranscriptRetry()'), false, 'the watchdog never renders the old retry block')
  assert.equal(own.includes('正在同步最新的消息'), false, 'the old syncing copy is retired')
  assert.equal(own.includes('网络较慢，仍在同步…会自动继续'), false, 'the old slow copy is retired')
})

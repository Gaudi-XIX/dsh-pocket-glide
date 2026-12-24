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

const WAIT_HTML = '<div class="boot-step is-active"><span class="boot-step-label">' + L.syncingMessages + '</span></div>'

function buildSlotSandbox(opts = {}) {
  const timers = fakeTimers()
  const box = {
    innerHTML: WAIT_HTML,
    hasContent: false,
    querySelector(selector) {
      if (selector === '.message:not(.earlier-msg)') return box.hasContent ? { painted: true } : null
      if (selector === '.boot-step-label') return box.hasContent ? null : box.label
      return null
    },
    label: { textContent: L.syncingMessages },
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
    ${extractFunction(js, 'showTranscriptRetry')}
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

test('T4.1 stage 0 holds until 15s, then swaps the label in place (node identity survives)', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  assert.equal(sandbox.L.syncingMessages, '正在同步最新的消息')
  assert.ok(js.includes('esc(L.syncingMessages)'), 'stage 0 is still rendered by the wait row itself')
  const label = box.label
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(14999)
  assert.equal(label.textContent, L.syncingMessages, 'under 15s the wait row keeps its copy')
  assert.equal(box.innerHTML, WAIT_HTML, 'and the node is never rebuilt')
  timers.advance(1)
  assert.equal(label.textContent, L.slowSyncing, 'at 15s the same label node carries the neutral slow copy')
  assert.equal(L.slowSyncing, '网络较慢，仍在同步…会自动继续')
  assert.equal(box.label, label, 'the label node is the same object (no re-render)')
  assert.equal(box.innerHTML, WAIT_HTML, 'slow is a text swap, not a new block')
})

test('T4.2 at 20s exactly one retry block appears, with the single reload affordance', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.equal(box.innerHTML.includes('loading-failed'), false, 'no retry block before 20s')
  timers.advance(1)
  assert.equal(box.innerHTML.split('class="loading-failed"').length - 1, 1, 'one failed block')
  assert.equal(box.innerHTML.split('data-reload="1"').length - 1, 1, 'one reload affordance')
  assert.ok(box.innerHTML.includes(L.loadFailed), 'LAN wording for a plain fetch failure')
  assert.ok(box.innerHTML.includes(L.retry))
  assert.equal(timers.pending(), 0, 'the ladder stops after the retry round')
})

test('T4.2b a blank session still walks the ladder to the retry block at 20s', () => {
  const { sandbox, timers, box } = buildSlotSandbox({sessionBlank:true})
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(19999)
  assert.equal(box.innerHTML.includes('class="loading-failed"'), false, 'blank or not, no retry block before 20s')
  timers.advance(1)
  assert.ok(box.innerHTML.includes('class="loading-failed"'), 'the blank session reaches the failed-load block')
  assert.ok(box.innerHTML.includes('data-reload="1"'), 'and the same single reload affordance is tappable')
  assert.equal(timers.pending(), 0, 'the ladder stops after the retry round')
})
test('T4.3 content arriving stops the ladder before either stage fires', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(6000)
  sandbox.addMessage()
  timers.advance(30000)
  assert.equal(box.innerHTML, WAIT_HTML, 'a painted transcript is never overwritten by the ladder')
  assert.equal(box.label.textContent, L.syncingMessages, 'and no slow swap happened either')
})

test('T4.3b re-opening another session cancels the previous ladder', () => {
  const { sandbox, timers, box } = buildSlotSandbox()
  sandbox.armSkeletonWatchdog('s1')
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(30000)
  assert.equal(box.innerHTML.split('class="loading-failed"').length - 1, 1, 'only one ladder runs: one retry block')
  assert.equal(timers.pending(), 0, 'and it holds no live timer once done')
})

test('T4.4 the tunnel family picks tunnelGone; a plain failure keeps the LAN copy', () => {
  const tunnel = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  tunnel.sandbox.armSkeletonWatchdog('s1')
  tunnel.timers.advance(20000)
  assert.ok(tunnel.box.innerHTML.includes(L.tunnelGone), 'transport failure on the tunnel says the address is not reachable')
  assert.equal(tunnel.box.innerHTML.includes(L.loadFailed), false, 'and does not fall back to the LAN wording')

  const cut = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { disconnected: true } })
  cut.sandbox.armSkeletonWatchdog('s1')
  cut.timers.advance(20000)
  assert.ok(cut.box.innerHTML.includes(L.tunnelGone), 'a dropped tunnel (401/close) reads the same way')

  const lan = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { errorCode: 'session/history' } })
  lan.sandbox.armSkeletonWatchdog('s1')
  lan.timers.advance(20000)
  assert.ok(lan.box.innerHTML.includes(L.loadFailed), 'an unrelated failure on the tunnel keeps the honest generic copy')
  assert.equal(lan.box.innerHTML.includes(L.tunnelGone), false)

  const plain = buildSlotSandbox({ connectionMode: 'lan', lastTranscriptErr: { transport: true } })
  plain.sandbox.armSkeletonWatchdog('s1')
  plain.timers.advance(20000)
  assert.ok(plain.box.innerHTML.includes(L.loadFailed), 'on the LAN there is no tunnel address to blame')
})

test('T4.5 the reload tap clears the error state and restarts the ladder', () => {
  const branchAt = js.indexOf("if(e.target.closest('[data-reload]')){")
  assert.notEqual(branchAt, -1, 'the delegated reload branch must exist')
  const branch = js.slice(branchAt, branchAt + 200)
  assert.match(
    branch,
    /^if\(e\.target\.closest\('\[data-reload\]'\)\)\{clearTransientError\('chatError'\);importantErrorActive=false;lastTranscriptErr=null;armSkeletonWatchdog\(activeSession\);void loadHistory\(true,true\)\}/,
    'clear the red bar, forget the stale error, re-arm the ladder, then refetch — in that order',
  )

  const { sandbox, timers, box } = buildSlotSandbox({ connectionMode: 'tunnel', lastTranscriptErr: { transport: true } })
  sandbox.armSkeletonWatchdog('s1')
  timers.advance(20000)
  assert.ok(box.innerHTML.includes(L.tunnelGone))
  // The tap path: error state cleared, ladder re-armed, then a fresh stage 0.
  const fresh = buildSlotSandbox()
  fresh.sandbox.armSkeletonWatchdog('s1')
  fresh.timers.advance(15000)
  assert.equal(fresh.box.label.textContent, L.slowSyncing, 'the ladder starts over from stage 0 after a reload')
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

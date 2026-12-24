// Target tests for ui-pocket-time-system-20261224 (Pocket 会话页时间体系统一).
//
// Three clocks land in this card and each is pinned the way the judge sheet's
// acceptance scenes spell them, all on the page's own extracted functions against
// fake bridges / fake clocks / fake DOM:
//   1. the process card's summary clock (host `_time` min-max, three tiers),
//   2. the running status elapsed phrase (2026-10-22 copy, host-stamp span,
//      only-grows guard, bare-phrase fallback),
//   3. the earlier-row clock (item.time through the existing renderMessageTail).
// Streamed and optimistic bubbles stay clockless — pinned in the last test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const assets = {
  zh: mobilePageAssets({ locale: 'zh' }),
  en: mobilePageAssets({ locale: 'en' }),
}

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function pageLabels(locale) {
  const line = assets[locale].js.match(/^const L=(\{.*\});/m)
  assert(line, `${locale}: the label table must render as one JSON line`)
  return JSON.parse(line[1])
}

// ---------------------------------------------------------------- 1. process card clock

function processSandbox(locale) {
  const js = assets[locale].js
  const body = ['formatMessageClock', 'pad2', 'processSpanCode', 'processCardHtml', 'processLineHtml', 'processLineText', 'processRows', 'toolActivityCategory', 'toolTarget', 'activityIcon', 'activityChevron', 'esc']
    .map((name) => extractFunction(js, name)).join('\n')
  const sandbox = new Function('L', `
    ${body}
    const zh=${locale === 'zh'}
    const SCLR=' stroke-linecap="round" stroke-linejoin="round"'
    // Pin the reference clock without breaking the constructor: formatMessageClock
    // both constructs Dates and reads Date.now(). The extends clause reads the
    // global through globalThis to dodge the lexical TDZ of the shadowing name.
    const Date=class extends globalThis.Date{static now(){return ${NOW}}}
    const turnOpenState=new Map()
    const markdown=s=>'<p>'+String(s==null?'':s)+'</p>'
    let pendingQuestion=null
    return { processCardHtml }
  `)(pageLabels(locale))
  return sandbox
}

const DAY = 24 * 60 * 60 * 1000
// A stamp of 2024-03-14 11:59:21 local; formatMessageClock uses its own Date.now()
// reference, so the fixtures pin the day the same way the shipped tail tests do.
// The reference clock is pinned: 2026-12-24 12:00 local. The sandboxes shim
// Date.now to it, so every expected clock string below is deterministic.
const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime()
const T = (h, m, s, base) => { const d = new Date(base === undefined ? NOW : base); d.setHours(h, m, s, 0); return d.getTime() }

test('the process summary carries the block _time span, per-locale dash for a cross-step card', () => {
  for (const locale of ['zh', 'en']) {
    const { processCardHtml } = processSandbox(locale)
    const dash = locale === 'zh' ? '–' : '-'
    const card = processCardHtml([
      { kind: 'reasoning', text: '先看一眼', _time: T(11, 59, 21, NOW) },
      { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(11, 59, 21, NOW) },
      { kind: 'tool', name: 'bash', status: 'done', args: {}, _time: T(12, 31, 9, NOW) },
    ], false, 'k1')
    const summary = card.slice(card.indexOf('<summary>'), card.indexOf('</summary>'))
    assert.ok(summary.includes(`<span class="msg-clock">11:59${dash}12:31</span>`), `${locale}: min-max span rides the summary: ${summary}`)
    const clock = summary.slice(summary.indexOf('<span class="msg-clock">'), summary.indexOf('</span>', summary.indexOf('<span class="msg-clock">')) + 7)
    assert.equal(summary.indexOf(clock) + clock.length, summary.length, `${locale}: the clock node is the summary's last element (chevron stays left)`)
    assert.ok(summary.includes('activity-chevron') && summary.indexOf('activity-chevron') < summary.indexOf('<span class="msg-clock"'), `${locale}: chevron precedes the clock`)
  }
})

test('a one-step process card shows a single point, same-day, no dash', () => {
  const { processCardHtml } = processSandbox('zh')
  const card = processCardHtml([
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(11, 53, 3, NOW) },
  ], false, 'k1')
  assert.ok(card.includes('<span class="msg-clock">11:53</span>'), `single-point clock: ${card.slice(card.indexOf('<summary>'), card.indexOf('</summary>'))}`)
})

test('a card whose blocks carry no usable _time paints no clock node at all', () => {
  const { processCardHtml } = processSandbox('zh')
  const card = processCardHtml([
    { kind: 'tool', name: 'read', status: 'done', args: {} },
    { kind: 'tool', name: 'bash', status: 'error', args: {} },
    { kind: 'reasoning', text: 'x', _time: 0 },
    { kind: 'reasoning', text: 'y', _time: -5 },
  ], false, 'k1')
  assert.ok(!card.includes('msg-clock'), `empty data, no node: ${card.slice(card.indexOf('<summary>'), card.indexOf('</summary>'))}`)
})

test('a cross-day card carries dates on the ends that leave the same-day tier; both ends when neither is today', () => {
  const { processCardHtml } = processSandbox('zh')
  const fromYesterday = processCardHtml([
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(23, 10, 0, NOW - DAY) },
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(23, 10, 0, NOW + DAY) },
  ], false, 'k1')
  const summaryDay = fromYesterday.slice(fromYesterday.indexOf('<summary>'), fromYesterday.indexOf('</summary>'))
  assert.ok(summaryDay.includes('<span class="msg-clock">12月23日 23:10–12月25日 23:10</span>'), `cross-day both ends dated: ${summaryDay}`)
  const fromToday = processCardHtml([
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(23, 10, 0, NOW) },
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: T(23, 10, 0, NOW + DAY) },
  ], false, 'k1')
  const summaryMix = fromToday.slice(fromToday.indexOf('<summary>'), fromToday.indexOf('</summary>'))
  assert.ok(summaryMix.includes('<span class="msg-clock">23:10–12月25日 23:10</span>'), `each end carries its own tier: ${summaryMix}`)
  const crossYear = processCardHtml([
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: new Date(2024, 0, 2, 9, 5, 0).getTime() },
    { kind: 'tool', name: 'read', status: 'done', args: {}, _time: new Date(2025, 2, 5, 18, 0, 0).getTime() },
  ], false, 'k1')
  const summaryYear = crossYear.slice(crossYear.indexOf('<summary>'), crossYear.indexOf('</summary>'))
  assert.ok(summaryYear.includes('<span class="msg-clock">2024年1月2日 09:05–2025年3月5日 18:00</span>'), `cross-year both ends carry years: ${summaryYear}`)
})

test('the summary layout keeps its 34px row and the clock declares its own four rules', () => {
  const { css } = assets.zh
  const rule = css.match(/\.thinking summary \.msg-clock\{[^}]*\}/)
  assert(rule, 'the single placement rule exists')
  for (const declaration of ['margin-left:auto', 'font-size:11px', 'color:var(--muted)', 'font-variant-numeric:tabular-nums']) {
    assert.ok(rule[0].includes(declaration), `the rule carries ${declaration}`)
  }
  assert.ok(!/\.msg-clock\{/.test(css.replace(rule[0], '')), 'no other .msg-clock CSS rule was added')
})

// ---------------------------------------------------------------- 2. running elapsed

function statusSandbox(locale) {
  const js = assets[locale].js
  const body = ['statusLabel', 'statusLineHtml', 'syncTurnStatusLabel', 'syncTurnStatus', 'noteLlmRetry', 'formatElapsed', 'pad2', 'runningElapsedMs', 'hostNowAt']
    .map((name) => extractFunction(js, name)).join('\n')
  const box = { _line: null, _html: null, querySelector: (sel) => (sel === '.turn-status' ? box._line : null), insertAdjacentHTML: (pos, html) => { box._line = { textContent: '', dataset: {} }; box._html = html } }
  const sandbox = new Function('L', 'box', `
    ${body}
    const Date=class extends globalThis.Date{static now(){return ${NOW}}}
    const esc=v=>String(v==null?'':v).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
    const $=()=>box
    // The 1s interval must not outlive the test process: the timer pair is stubbed,
    // the tick chain itself is exercised through syncTurnStatus() directly.
    const startTurnStatusTimer=()=>{},stopTurnStatusTimer=()=>{}
    let agentRunning=true,pendingQuestion=null,stopPending=false,hostClockAt=0,hostClockLocalAt=0,turnElapsedHostStart=0,turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null
    const turnRetryMax=new Map()
    let turnStatusTimer=null
    return {
      statusLabel,
      set(k,v){if(k==='clock'){if(turnElapsedHostStart!==v.start)turnElapsedShown=0;turnElapsedHostStart=v.start;hostClockAt=v.now;hostClockLocalAt=v.local===undefined?Date.now():v.local}if(k==='stopPending')stopPending=v;if(k==='turnRetry')turnRetry=v;if(k==='pendingQuestion')pendingQuestion=v},
      tick(){syncTurnStatus()},
      line(){return box._line},
    }
  `)(pageLabels(locale), box)
  return sandbox
}

const START = 1_000_000_000_000
const AT = (ms) => START + ms

test('the status row beats with the host-stamp elapsed clock, 2026-10-22 copy verbatim', () => {
  for (const locale of ['zh', 'en']) {
    const s = statusSandbox(locale)
    const L = pageLabels(locale)
    s.set('clock', { start: 0, now: 0 })
    assert.equal(s.statusLabel(), L.deepDiving, `${locale}: no host reading -> the bare phrase, never 0秒`)
    // Each reading rides its own turn/start stamp: a new turn resets the shown span
    // exactly like noteTurnBoundary does on the page.
    const beat = (durMs, turn) => s.set('clock', { start: AT(turn), now: AT(turn + durMs) })
    beat(12_000, 0)
    assert.equal(s.statusLabel(), L.deepDivingFor.replace('{duration}', '12' + L.durSec), `${locale}: 12s reads with the restored duration words`)
    beat(65_000, 1_000)
    assert.ok(s.statusLabel().includes('1' + L.durMin + '5' + L.durSec), `${locale}: 65s -> m+s words, no zero padding`)
    beat((60 + 5) * 60 * 1000 + 30 * 1000, 2_000)
    assert.ok(s.statusLabel().includes('1' + L.durHour + '5' + L.durMin + '30' + L.durSec), `${locale}: h+m+s words in order`)
    beat(940, 3_000)
    assert.ok(s.statusLabel().includes('1' + L.durSec), `${locale}: 940ms floors to the 1s minimum`)
    assert.equal(s.statusLabel().endsWith(' ···'), L.deepDivingFor.endsWith(' ···'), `${locale}: the trailing dots are the restored old copy's own`)
  }
})

test('a stale host stamp cannot pull the shown span backwards (rebuild never rewinds)', () => {
  const s = statusSandbox('zh')
  s.set('clock', { start: AT(0), now: AT(120_000) })
  assert.ok(s.statusLabel().includes('2分'), '120s shows 2分')
  // A full page rebuild replays the same events with an older host-now reading.
  s.set('clock', { start: AT(0), now: AT(1_000) })
  assert.ok(s.statusLabel().includes('2分'), 'the shown span only grows; the older reading is refused')
})

test('retry keeps its trailing timer suffix and stopping wins the whole line', () => {
  const s = statusSandbox('zh')
  const L = pageLabels('zh')
  s.set('clock', { start: AT(0), now: AT(12_000) })
  s.set('turnRetry', { retry: 2, max: 3 })
  assert.equal(s.statusLabel(), L.retryError.replace('{retry}', '2').replace('{max}', '3') + L.deepDivingFor.replace('{duration}', '12秒'), 'retryError then the timer text, the old concatenation verbatim')
  s.set('stopPending', true)
  assert.equal(s.statusLabel(), L.stopping, 'stopPending outranks everything, no timer text')
})

test('the tick chain only rewrites the .turn-status text node', () => {
  const s = statusSandbox('zh')
  s.set('clock', { start: AT(0), now: AT(0) })
  s.tick()
  assert.equal(s.line().textContent, pageLabels('zh').deepDiving, 'the bare phrase lands on the node')
  s.set('clock', { start: AT(0), now: AT(12_000) })
  s.tick()
  assert.equal(s.line().textContent, pageLabels('zh').deepDivingFor.replace('{duration}', '12秒'), 'one tick moves the same text node to the counted phrase')
})

// ---------------------------------------------------------------- 3. earlier rows

function earlierSandbox(locale) {
  const js = assets[locale].js
  const body = ['earlierRowMessage', 'earlierItemHtml', 'renderMessage', 'renderMessageTail', 'renderBlock', 'formatMessageClock', 'pad2', 'esc', 'activityIcon', 'activityChevron', 'bindOpenState', 'rememberOpenState', 'reasoningSummary']
    .map((name) => extractFunction(js, name)).join('\n')
  const sandbox = new Function('L', `
    ${body}
    const zh=${locale === 'zh'}
    const Date=class extends globalThis.Date{static now(){return ${NOW}}}
    const jr=new Set()
    const markdown=s=>'<p>'+String(s==null?'':s)+'</p>'
    const IMAGE_FILE_EXTS=[]
    const turnOpenState=new Map()
    const openKeyOf=()=> 'k'
    let pendingQuestion=null,activeSession=null
    const IMAGE_PATH_RE=null
    return { earlierItemHtml }
  `)(pageLabels(locale))
  return sandbox
}

function clockOf(html) {
  const start = html.indexOf('<span class="msg-clock">')
  if (start < 0) return null
  return html.slice(start + 24, html.indexOf('</span>', start))
}

test('earlier user/answer rows carry the host item.time through renderMessageTail', () => {
  for (const locale of ['zh', 'en']) {
    const { earlierItemHtml } = earlierSandbox(locale)
    const when = NOW
    void when
    const user = earlierItemHtml({ kind: 'user', text: '旧问题', time: T(11, 59, 21, NOW) })
    assert.equal(clockOf(user), '11:59', `${locale}: the earlier user row shows the host time`)
    const answer = earlierItemHtml({ kind: 'answer', questions: ['旧问'], answers: ['旧答'], time: T(11, 59, 21, NOW) })
    assert.equal(clockOf(answer), '11:59', `${locale}: the earlier answer row shows the host time`)
  }
})

test('an earlier row without a usable time paints no clock; the divider keeps its own stamp', () => {
  const { earlierItemHtml } = earlierSandbox('zh')
  const rows = [
    { kind: 'user', text: '旧问题' },
    { kind: 'user', text: '旧问题', time: 0 },
    { kind: 'answer', questions: ['旧问'], answers: ['旧答'], time: -3 },
  ]
  for (const row of rows) assert.equal(clockOf(earlierItemHtml(row)), null, `no time, no node: ${JSON.stringify(row)}`)
  const divider = earlierItemHtml({ kind: 'divider', time: T(9, 5, 0, NOW) })
  assert.ok(divider.includes('09:05'), 'the divider text keeps its own stamp')
  assert.ok(!divider.includes('msg-clock'), 'and stays outside the clock node family')
})

// ---------------------------------------------------------------- 5. the two non-clocks

test('streaming and optimistic bubbles stay clockless', () => {
  const js = assets.zh.js
  const tail = extractFunction(js, 'renderMessageTail')
  assert.match(tail, /message\.streaming/, 'the streaming guard is still in the tail')
  const earlier = extractFunction(js, 'earlierRowMessage')
  assert.ok(!earlier.includes('optimistic'), 'earlier rows never grow optimistic fields')
  const withOpt = extractFunction(js, 'messagesWithOptimistic')
  assert.ok(!withOpt.includes('messageTime'), 'optimistic rows never grow a host stamp')
})

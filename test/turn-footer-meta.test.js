// Message-footer clock — WHITE-BOX (rewritten for ui-pocket-message-tail-trim, 2026-11-30;
// guard re-aimed 2026-12-24 by ui-pocket-time-system-20261224).
// The footer still contains exactly one node: the per-bubble clock. The usage pill and
// its data chain stay retired; the elapsed chain (deepDivingFor/dur*/formatElapsed/
// runningElapsedMs/startTurnStatusTimer/stopTurnStatusTimer/turnElapsedHostStart/
// turnElapsedShown) is restored by 2026-12-24, so those identifiers are pinned present
// instead of guarded absent.
//
// House pattern from test/transcript-order.test.js: cut the page's own functions
// out of the rendered asset and run them against synthetic frames; pin source
// only where behaviour cannot reach.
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

function between(startAnchor, endAnchor, source = assets.zh.js) {
  const start = source.indexOf(startAnchor)
  const end = source.indexOf(endAnchor, start)
  assert.notEqual(start, -1, `anchor ${startAnchor} must exist in the page script`)
  assert.notEqual(end, -1, `anchor ${endAnchor} must exist in the page script`)
  assert.ok(end > start, `anchor ${endAnchor} must come after ${startAnchor}`)
  return source.slice(start, end)
}

const sandboxes = {}
function memo(key, build) {
  if (!sandboxes[key]) sandboxes[key] = build()
  return sandboxes[key]
}

// esc + the footer helpers, with the real label table.
function helperSandbox(locale) {
  return memo(`helpers:${locale}`, () => {
    const names = ['esc', 'pad2', 'formatMessageClock', 'renderMessageTail']
    const body = names.map((name) => extractFunction(assets[locale].js, name)).join('\n')
    return new Function('L', `${body};return { pad2, formatMessageClock, renderMessageTail }`)(pageLabels(locale))
  })
}

// The renderer, built the way test/block-placeholder.test.js builds it: the real
// renderBlock and the [renderMessage, syncPromptUi) window where the footer lives.
function messageSandbox(locale) {
  return memo(`messages:${locale}`, () => {
    const source = assets[locale].js
    const blockStart = source.indexOf('function renderBlock(')
    const blockEnd = source.indexOf('function renderProcessLine(')
    assert.notEqual(blockStart, -1, 'renderBlock must exist')
    assert.notEqual(blockEnd, -1, 'renderProcessLine must exist')
    const body = [
      `const esc=v=>String(v==null?'':v)`,
      `const markdown=text=>String(text||'')`,
      `const renderProcessLine=()=>'<div class="process-line"></div>'`,
      `const clusterToolBlocks=(blocks)=>blocks.map((block,index)=>({type:'block',block,index}))`,
      `const toolActivityCategory=()=>'tools'`,
      `let agentRunning=false`,
      `const setAgentRunning=v=>{agentRunning=v}`,
      source.slice(blockStart, blockEnd),
      between('function renderMessage(', 'function syncPromptUi(', source),
    ].join('\n')
    return new Function(
      'L',
      'activeSession',
      `${body};return { renderMessage, renderMessageTail, formatMessageClock, setAgentRunning }`,
    )(pageLabels(locale), 's1')
  })
}

// eventTime is nested inside visibleMessages, so it comes out with that cut.
function projectionSandbox() {
  return memo('projection', () => {
    const names = ['eventSeq', 'mergeEntries', 'contentBlocks', 'turnKeyOf', 'stepKey', 'windowEvents', 'visibleMessages', 'orderUserBubblesByTime', 'durableUserPromptText', 'messagesWithOptimistic']
    const body = names.map((name) => extractFunction(assets.zh.js, name)).join('\n')
    return new Function(
      `let olderEvents=[],streamEvents=[],lastDurableMessages=[],optimisticPrompts=[];
       const processBlocks=()=>[];
       const L={};
       const jr=new Set();
       ${body}
       let turnRetryMax=new Map(),turnElapsedTurn=null,turnRetry=null;
       return { visibleMessages, mergeEntries }`,
    )()
  })
}

const project = (events) => projectionSandbox().visibleMessages(events)
const renderOne = (message, locale = 'zh') => messageSandbox(locale).renderMessage(message)
const renderAll = (messages, locale = 'zh') => messages.map((message) => renderOne(message, locale))

function clockText(html) {
  const match = html.match(/<span class="msg-clock">([^<]*)<\/span>/)
  return match ? match[1] : null
}

function cssRule(selector, source = assets.zh.css) {
  const start = source.indexOf(`${selector}{`)
  if (start === -1) return ''
  return source.slice(start, source.indexOf('}', start) + 1)
}

// Local-timezone stamp: the helpers read getHours()/getDate(), never UTC.
const LOCAL = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute).getTime()
const DEFAULT_TIME = LOCAL(2024, 3, 14, 15, 30)

function userEvent(seq, text, time) {
  const event = { seq, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } }
  if (time !== undefined) event.time = time
  return { event }
}

function assistantEvent(seq, { turn = 't1', step = 1, text = 'answer', time } = {}) {
  const event = { seq, type: 'assistant/message', data: { turn, step, message: { content: [{ type: 'text', text }] } } }
  if (time !== undefined) event.time = time
  return { event }
}

function assistantHtml(time = DEFAULT_TIME) {
  return renderAll(project([userEvent(1, 'question', time), assistantEvent(2, { text: 'the answer', time })]))[1]
}

// ---------------------------------------------------------------- the clock
test('the footer clock drops the date when the message is from today', () => {
  const time = LOCAL(2024, 3, 14, 15, 30)
  const now = LOCAL(2024, 3, 14, 21, 5)
  assert.equal(helperSandbox('zh').formatMessageClock(time, now), '15:30')
  assert.equal(helperSandbox('en').formatMessageClock(time, now), '15:30')
})

test('the footer clock shows month and day for an earlier day of the same year', () => {
  const time = LOCAL(2024, 3, 14, 15, 30)
  const now = LOCAL(2024, 10, 2, 9, 0)
  const zh = helperSandbox('zh').formatMessageClock(time, now)
  const en = helperSandbox('en').formatMessageClock(time, now)
  assert.equal(zh, '3月14日 15:30')
  assert.equal(en, '3/14 15:30')
  assert.notEqual(zh, en, 'the two locales must not share one clock format')
})

test('the footer clock shows the year once the message is from an earlier year', () => {
  const time = LOCAL(2024, 3, 14, 15, 30)
  const now = LOCAL(2026, 1, 5, 9, 0)
  const zh = helperSandbox('zh').formatMessageClock(time, now)
  const en = helperSandbox('en').formatMessageClock(time, now)
  assert.equal(zh, '2024年3月14日 15:30')
  assert.equal(en, '2024-3-14 15:30')
})

test('the footer clock zero-fills the hour and minute and carries no seconds', () => {
  const time = LOCAL(2024, 3, 14, 9, 5)
  const now = LOCAL(2024, 3, 14, 21, 5)
  assert.equal(helperSandbox('zh').formatMessageClock(time, now), '09:05')
})

test('pad2 zero-fills single digits and leaves two alone', () => {
  const { pad2 } = helperSandbox('zh')
  assert.equal(pad2(0), '00')
  assert.equal(pad2(7), '07')
  assert.equal(pad2(23), '23')
})

// ------------------------------------------------------- the empty tail (AC-2)
test('no time means no footer at all', () => {
  const missing = renderAll(project([userEvent(1, 'q'), assistantEvent(2, { text: 'a' })])).join('')
  assert.equal(clockText(missing), null, 'a record with no time field must show no clock')
  for (const time of [0, -5, 'not-a-number']) {
    const html = renderAll(project([assistantEvent(3, { text: 'a', time })])).join('')
    assert.equal(clockText(html), null, `a stamp of ${time} must not be displayed`)
  }
})

test('renderMessageTail returns the empty string for anything but a usable clock', () => {
  const sandbox = messageSandbox('zh')
  assert.equal(sandbox.renderMessageTail({}), '')
  assert.equal(sandbox.renderMessageTail({ blocks: [] }), '')
  assert.equal(sandbox.renderMessageTail({ usage: { inputTokens: 5, outputTokens: 10, totalTokens: 100 } }), '')
  assert.equal(sandbox.renderMessageTail({ messageTime: 0 }), '')
  assert.equal(sandbox.renderMessageTail({ messageTime: DEFAULT_TIME, streaming: true }), '')
  assert.ok(sandbox.renderMessageTail({ messageTime: DEFAULT_TIME }).includes('msg-clock'))
})

// -------------------------------------------------------------- markup / CSS
test('a stamped message renders exactly the footer row with one clock', () => {
  const html = assistantHtml()
  assert.ok(html.includes('<span class="msg-tail">'), 'the footer row must exist')
  assert.equal((html.match(/<span class="msg-clock">/g) || []).length, 1)
  assert.equal(clockText(html), '2024年3月14日 15:30')
  assert.equal((html.match(/<span class="msg-tail">/g) || []).length, 1)
})

test('a plain user bubble without a stamp keeps its old markup', () => {
  const html = renderOne({ role: 'user', blocks: [{ kind: 'text', text: 'x' }] })
  assert.equal(html, '<div class="message user"><div class="markdown">x</div></div>')
})

test('the footer row and the right-aligned user row are styled', () => {
  const tail = cssRule('.msg-tail')
  assert.ok(tail.includes('display:block'), 'the footer must stand on its own line')
  assert.ok(tail.includes('margin-top:6px'))
  assert.ok(tail.includes('font-size:11px'))
  assert.ok(tail.includes('line-height:1.4'))
  assert.ok(tail.includes('font-variant-numeric:tabular-nums'))
  assert.equal(cssRule('.message.user .msg-tail'), '.message.user .msg-tail{text-align:right}')
  assert.equal(cssRule('.usage-pill'), '', 'the retired pill must have no styling left')
})

test('the footer styling borrows the page palette in both themes', () => {
  const rules = [cssRule('.msg-tail'), cssRule('.message.user .msg-tail')]
  const used = rules.flatMap((rule) => [...rule.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]))
  assert.ok(used.includes('--muted'))
  for (const name of used) assert.ok(assets.zh.css.includes(`${name}:`), `${name} must be defined by the page`)
  const themes = [...assets.zh.css.matchAll(/--muted:\s*([^;}]+)/g)].map((match) => match[1].trim())
  assert.ok(themes.length >= 2, 'light and dark themes must both define --muted')
})

// ------------------------------------------------------------- where it lives
test('the footer helpers live in the renderMessage window', () => {
  const window = between('function renderMessage(', 'function syncPromptUi(')
  for (const name of ['pad2', 'formatMessageClock', 'renderMessageTail']) {
    assert.ok(window.includes(`function ${name}(`), `${name} must sit between renderMessage and syncPromptUi`)
  }
})

test('renderMessage keeps the footer as the last child of the message div', () => {
  const window = between('function renderMessage(', 'function syncPromptUi(')
  const plain = window.slice(window.indexOf('const blocks='), window.indexOf('\n', window.indexOf('const blocks=')))
  assert.ok(plain.includes('renderMessageTail(message)'), 'the message must render its footer')
  assert.ok(/\+renderMessageTail\(message\)\+'<\/div>'\}\s*$/.test(plain), 'footer last, not a sibling')
  assert.ok(window.includes("role==='turn-error'"), 'the error bubble must branch out first')
  assert.ok(window.indexOf('message.turnProcess') < window.indexOf("role==='turn-error'"))
})

test('the clock is gated per bubble, not by the whole-turn running flag', () => {
  const tail = between('function renderMessageTail(', 'function syncPromptUi(')
  assert.ok(tail.includes('message.messageTime&&!message.streaming'), 'a bubble owns its clock')
  assert.ok(!tail.includes('!agentRunning&&message.messageTime'))
})

test('eventTime stays nested inside visibleMessages', () => {
  const projection = between('function visibleMessages(', 'function mdImageHook(')
  assert.ok(projection.includes('const eventTime='))
  const window = between('function pad2(', 'function syncPromptUi(')
  assert.ok(!window.includes('function eventTime('))
})

test('the footer backfills only the clock onto the last reply block', () => {
  const projection = between('function visibleMessages(events)', 'function mdImageHook(')
  assert.ok(projection.includes('let group=[],segment=0,lastText=-1,lastTime=undefined'))
  assert.ok(projection.includes('if(lastText>=0){') && projection.includes('rendered[lastText].messageTime=lastTime'))
  assert.ok(!projection.includes('rendered[lastText].usage'), 'no usage backfill')
  assert.ok(!projection.includes('rendered[lastText].turnElapsed'), 'no elapsed backfill')
  assert.ok(!projection.includes('normalizeUsage'), 'the usage normaliser must stay gone')
  assert.ok(!projection.includes('lastTextSeq'), 'the _seq sentinel must stay gone')
})

// ----------------------------------------------------- one clock per bubble
test('a turn with several text steps stamps each landed bubble', () => {
  const html = renderAll(project([
    userEvent(1, 'q', DEFAULT_TIME),
    assistantEvent(2, { step: 1, text: 'part one', time: DEFAULT_TIME }),
    assistantEvent(3, { step: 2, text: 'part two', time: DEFAULT_TIME }),
  ])).join('')
  assert.equal((html.match(/<span class="msg-clock">/g) || []).length, 3)
})

test('one assistant message with several text blocks stamps every block', () => {
  const many = {
    event: {
      type: 'assistant/message', seq: 2,
      data: { turn: 't1', step: 1, message: { content: ['a', 'b', 'c'].map((text) => ({ type: 'text', text })) } },
      time: DEFAULT_TIME,
    },
  }
  const html = renderAll(project([userEvent(1, 'q', DEFAULT_TIME), many])).join('')
  assert.equal((html.match(/<span class="msg-clock">/g) || []).length, 4, 'one user clock plus three assistant clocks')
})

test('a still-streaming bubble carries no clock but a finalised one does', () => {
  const streaming = project([userEvent(1, 'q', DEFAULT_TIME), {
    event: { seq: 2, type: 'assistant/chunk', time: DEFAULT_TIME, data: { turn: 't1', step: 1, chunk: { type: 'text-delta', index: 0, text: 'half' } } },
  }])
  assert.equal(streaming[1].streaming, true)
  assert.equal(clockText(renderOne(streaming[1])), null)
  const finalised = project([
    userEvent(1, 'q', DEFAULT_TIME),
    assistantEvent(2, { text: 'answer', time: DEFAULT_TIME }),
  ])
  assert.equal(clockText(renderOne(finalised[1])), '2024年3月14日 15:30')
})

// --------------------------------------------------- retired-symbol guard (AC-3)
test('the shipped page carries no usage symbols and pins the restored elapsed chain', () => {
  const retired = [
    'usage-pill', 'turnUsage', 'turnElapsedByTurn', 'numberThousand', 'numberMillion',
    'formatTokens', 'normalizeUsage',
  ]
  for (const locale of ['zh', 'en']) {
    const { js, css } = mobilePageAssets({ locale })
    for (const symbol of retired) {
      assert.equal(js.includes(symbol), false, `${locale}: ${symbol} must be absent from the page script`)
      assert.equal(css.includes(symbol), false, `${locale}: ${symbol} must be absent from the page css`)
    }
    for (const symbol of [
      'deepDivingFor', 'durHour', 'durMin', 'durSec', 'formatElapsed', 'runningElapsedMs',
      'startTurnStatusTimer', 'stopTurnStatusTimer', 'turnElapsedHostStart', 'turnElapsedShown',
    ]) {
      assert.ok(js.includes(symbol), `${locale}: ${symbol} must be present (2026-10-22 elapsed chain restored)`)
    }
    // The bare 'turnElapsed' substring is impossible to remove: turnElapsedTurn
    // is the live retry key and stays. The retired *identifiers* are all gone.
    assert.ok(js.includes('turnElapsedTurn'), `${locale}: the retry key survives`)
  }
  const tail = between('function renderMessageTail(', 'function syncPromptUi(')
  assert.ok(!tail.includes('usage') && !tail.includes('Elapsed'), 'the footer itself is clock-only')
  const status = between('function statusLabel(', 'function statusLineHtml(')
  for (const key of ['L.deepDivingFor', 'L.stopping', 'L.retryError', 'runningElapsedMs', 'formatElapsed']) {
    assert.ok(status.includes(key), `statusLabel must use ${key}`)
  }
  // AC-5 probe: the restored chain must be pinned by real behaviour, so this
  // guard can only stay green on the new code (0b13261b^ fails it both ways).
  const timerShape = /const spent=runningElapsedMs\(\),timer=spent>0\?L\.deepDivingFor\.replace\('\{duration\}',formatElapsed\(spent\)\):''/
  assert.match(status, timerShape, 'the old verbatim timer splice (spent/timer) is back in statusLabel')
  assert.match(status, /L\.retryError[^;]+\+timer/, 'retry keeps its trailing timer suffix')
  assert.match(status, /return timer\|\|L\.deepDiving/, 'no clock reading falls back to the bare phrase')
  // AC-5 shape pin (new only): the restored readout floors at its exit so a
  // 940 ms span reads「1秒」, never「0秒」. 0b13261b^ returned the raw span.
  assert.match(mobilePageAssets({ locale: 'zh' }).js, /if\(span>turnElapsedShown\)turnElapsedShown=span;return Math\.max\(1000,turnElapsedShown\)\}/, 'runningElapsedMs keeps its one-second exit floor')
})

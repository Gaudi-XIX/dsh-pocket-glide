// Task 3 (2026-11-03 pocket-question-and-bot-rooms-parity) / T3: the third defect is
// "the question page keeps jumping". Nothing here decides WHICH mechanism did it — that
// needs a device reading. What this file pins is the two things apply can prove:
//   ① every compensation write happens inside the existing silent window, so the page's
//      own write cannot re-arm `followStream` behind the reader's back;
//   ② the probe now says whether a scroll was the reader's (`isTrusted`) and whether the
//      silent window was still open, so the device reading can be judged at all.
// AC3.5 is the honest half: no assertion here claims the repaint mechanism is known.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage } from '../lib/pages.js'

const html = renderMobilePage({ locale: 'zh' })
const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')

const slice = (start, end) => {
  const from = script.indexOf(start)
  assert.ok(from >= 0, `missing anchor in the shipped page: ${start}`)
  const to = script.indexOf(end, from)
  assert.ok(to > from, `missing end anchor in the shipped page: ${end}`)
  return script.slice(from, to)
}

test('AC3.1: the five compensation writes are the only ones, and each arms the window', () => {
  assert.equal(script.split('.scrollTop=').length - 1, 14, 'the shipped page writes scrollTop from fourteen places (this batch adds paintMessages + renderOlderButton)')
  const bodies = [
    slice('function paintMessages(', 'function renderOlderButton('),
    slice('function renderOlderButton(', 'let fillBusy=false'),
    slice('function paintEarlierFeed(', '\n  async function fetchOlderPage('),
    slice('async function fetchOlderPage(', '\n  async function loadOlder('),
    slice('async function loadOlder(', '\n  // The landing row is usually'),
  ]
  for (const body of bodies) {
    // paintEarlierFeed clamps with Math.max(0,…); fetchOlderPage/loadOlder write the raw
    // delta. Both are the same compensation, so the assertion is about the pair, not the form.
    const write = body.indexOf('box.scrollTop=prevTop')
    assert.ok(write >= 0, 'the compensation write is untouched')
    const arm = body.indexOf('programmaticScroll()', write)
    assert.ok(arm > write, 'the silent window is armed right after the compensating write')
  }
})

/** The probe, driven by a hand-cranked clock: one sample per call, parsed back. */
function prober({ trusted, reArmAt }) {
  const MARK = slice('function probeMark(tag){', '\n')
  // eslint-disable-next-line no-new-func
  const build = new Function(
    '$', 'window', 'performance', 'Date', 'innerHeight', 'PROBE_ON', 'PROBE_MAX', 'PROBE_FLUSH_MS', 'probeSend',
    'PROBE_JUMP_PX', 'PROBE_JUMP_GAP_MS',
    `var probeBuf=[],hv=null,probeLastTop=null,probeLastAt=0,probeDropped=0;
     var followReArmAllowedAt=${reArmAt};
     ${MARK}
     return { probeMark, get buf(){return probeBuf}, get dropped(){return probeDropped} }`,
  )
  const now = 1_000_000
  const api = build(
    () => ({ scrollTop: 42, scrollHeight: 2077, clientHeight: 735, __readerScroll: trusted }),
    { visualViewport: { height: 700, offsetTop: 0 } },
    { now: () => 14_656 },
    { now: () => now },
    700,
    true,
    120,
    900,
    () => {},
    200,
    250,
  )
  api.probeMark('sc')
  return { buf: api.buf, dropped: api.dropped, now }
}

test('AC3.2: a sample still parses, with the reader flag and the window state at the end', () => {
  const sample = (opts) => prober(opts).buf.find((line) => line.startsWith('sc@'))
  const reader = sample({ trusted: true, reArmAt: 1_000_000 })
  const page = sample({ trusted: false, reArmAt: 1_000_000 })
  const unknown = sample({ trusted: undefined, reArmAt: 1_000_000 })
  const inside = sample({ trusted: true, reArmAt: 1_000_500 })

  for (const line of [reader, page, unknown, inside]) {
    assert.match(line, /^sc@\d+\|\d+\|\d+\|\d+\|\d+\|\d+\|-?\d+\|[01-]\|[01]$/, 'seven geometry values, then reader and window')
    assert.equal(line.split('|').length, 9, 'the sample keeps one field per separator')
  }
  assert.match(reader, /\|1\|0$/, 'a trusted scroll after the window closed')
  assert.match(page, /\|0\|0$/, 'a programmatic scroll')
  assert.match(unknown, /\|-\|0$/, 'no scroll seen yet is not "the reader did it"')
  assert.match(inside, /\|1\|1$/, 'and the window reads open while the compensation write is still fresh')
  const geometry = reader.split('|').slice(1, 7).join('|')
  assert.equal(geometry, '42|2077|735|700|700|0', 'the old fields keep their order and meaning')
})

/**
 * The scroll listener, lifted whole: a reader scroll re-arms `followStream`, a scroll that
 * lands inside the silent window does not. `programmaticScroll` is the real one.
 */
function scroller({ nearBottom = false } = {}) {
  let now = 1_000_000
  const timers = []
  const box = {
    scrollTop: 0,
    scrollHeight: 2077,
    clientHeight: 735,
    addEventListener(type, handler, options) {
      assert.equal(type, 'scroll')
      assert.deepEqual(options, { passive: true })
      this.handler = handler
    },
  }
  const programmatic = slice('function programmaticScroll(){', '\n')
  // eslint-disable-next-line no-new-func
  const build = new Function(
    '$', 'Date', 'setTimeout', 'requestAnimationFrame', 'isNearBottom', 'canRearmFollow', 'readTranscriptAnchor', 'syncScrollAnchors', 'topEdgePull',
    `let followStream=true,followReArmAllowedAt=0,followReArmTimer=null,transcriptAnchor=null,pendingFollowFrame=false,fx=false;
     ${programmatic}
     ${slice("(()=>{const box=$('messages');if(!box)return;box.addEventListener('scroll'", ',{passive:true})})();')},{passive:true})})();
     return {
       get followStream(){return followStream},
       get pendingFollowFrame(){return pendingFollowFrame},
       programmaticScroll,
     }`,
  )
  const api = build(
    () => box,
    { now: () => now },
    (fn, ms) => { timers.push(ms); return timers.length },
    (fn) => { fn(); return 1 },
    () => nearBottom,
    () => nearBottom,
    () => 'anchor',
    () => {},
    () => {},
  )
  return {
    api, box, timers,
    advance(ms) { now += ms },
    /** A scroll event as the browser would deliver it. */
    reader(to, trusted = true) { box.scrollTop = to; box.handler({ isTrusted: trusted }) },
  }
}

test('AC3.3: a reader scroll off the bottom drops followStream, and the page cannot grab it back', () => {
  const s = scroller({ nearBottom: false })
  s.reader(100, true)
  assert.equal(s.api.followStream, false, 'the reader moved away, so the page stops following')

  // Now the page itself writes a scroll (a paint with sticky on) inside the two-frame gap.
  s.api.programmaticScroll()
  assert.deepEqual(s.timers, [280], 'the 280ms self-re-arm re-check is still scheduled once')
  s.advance(100)
  s.reader(s.box.scrollHeight - s.box.clientHeight, false)
  assert.equal(s.api.followStream, false, 'a page write inside the silent window never re-arms follow')
  assert.equal(s.api.pendingFollowFrame, true, 'it defers to the window instead')

  // And the same operation twice must not flip it back either.
  s.api.programmaticScroll()
  s.advance(50)
  s.reader(s.box.scrollHeight - s.box.clientHeight, false)
  assert.equal(s.api.followStream, false)
})

test('AC3.4: the window really is open right after a compensation write, and closed after it', () => {
  const s = scroller({ nearBottom: true })
  s.api.programmaticScroll()
  s.advance(249)
  s.reader(0, false)
  assert.equal(s.api.pendingFollowFrame, true, 'inside 250ms the listener defers instead of re-judging')
  s.advance(2)
  s.reader(0, true)
  assert.equal(s.api.pendingFollowFrame, false, 'past the window the listener judges again')
})

test('AC3.5: no assertion here claims the repaint mechanism is known', () => {
  // Deliberately absent: "jk must be 0", "no full repaint", "the page never scrolls itself".
  // Those cannot be told apart from a reader scroll until a device reading carries the flag.
  assert.ok(script.includes('__readerScroll'), 'the criterion is in the shipped page')
  assert.ok(script.includes("b.__readerScroll===undefined?'-':b.__readerScroll?1:0"), 'and it reports three states, not two')
})

// --- Round 2 (review-loop fixer): the two findings the verifier proved were
// uncovered. AC3.1 counts compensation write SITES (a source-shape check); the
// behaviour — "the reader's place survives the repaint" and "the card survives an
// rpcId refresh" — is covered here, on the real function text against a stub box.
// W1: the identity of a question card is the question-id sequence plus the wait
// call id, never the rpcId (the Host hands a fresh rpcId to every re-delivery).
function questionCardSandbox() {
  const body =
    slice('function pendingCardFor(pending,proj,team,sessionId){', '\n  // The label under the head row.') +
    slice('function syncPendingQuestion(next){', '\n  function advanceQuestion(')
  assert.ok(!body.includes('`'), 'the card pair must not carry a backtick')
  // eslint-disable-next-line no-new-func
  const build = new Function(`
    let pendingQuestion=null,questionBusy=false,questionIndex=0,questionDrafts={}
    let streamProjections=null,teamState=null,activeSession='s1'
    let composerPaints=0,engaged=0
    const released=[]
    function renderQuestionComposer(){composerPaints+=1}
    function engageQuestion(){engaged+=1}
    function releaseQuestionWait(card){released.push(card)}
    ${body}
    return {
      sync(next){syncPendingQuestion(next)},
      state(){return {index:questionIndex,busy:questionBusy,card:pendingQuestion,drafts:questionDrafts}},
      setIndex(n){questionIndex=n},
      setDrafts(d){questionDrafts=d},
      released,
      paints(){return composerPaints},
      engaged(){return engaged},
    }`)
  return build()
}

test('W1: a card re-delivered under a new rpcId keeps the draft, the index and the claim', () => {
  const s = questionCardSandbox()
  const card = (rpcId) => ({
    rpcId,
    sessionId: 's1',
    questions: [{ id: 'q1', question: 'Q' }, { id: 'q2', question: 'R' }],
  })
  s.sync(card('r1'))
  assert.equal(s.state().index, 0, 'a new card starts at the first question')
  s.setIndex(1)
  const drafts = { q1: { selected: ['A'], custom: '' } }
  s.setDrafts(drafts)
  s.sync(card('r2'))
  const after = s.state()
  assert.equal(after.index, 1, 'the reader stays on the question they were reading')
  assert.equal(after.drafts, drafts, 'the draft object is the same one, not a rebuilt empty one')
  assert.deepEqual(after.drafts, { q1: { selected: ['A'], custom: '' } }, 'and it still holds the typing')
  assert.equal(s.released.length, 0, 'the claim is not released out from under the reader')
  assert.equal(after.card.rpcId, 'r2', 'the live rpcId still follows along through Object.assign')
})

test('W1: a different question set is still a new card', () => {
  const s = questionCardSandbox()
  const card = (rpcId, ids) => ({
    rpcId,
    sessionId: 's1',
    questions: ids.map((id) => ({ id, question: id })),
  })
  s.sync(card('r1', ['q1', 'q2']))
  s.setIndex(1)
  s.setDrafts({ q1: { selected: ['A'], custom: '' } })
  s.sync(card('r2', ['q9']))
  assert.equal(s.state().index, 0, 'a different question set resets the index')
  assert.deepEqual(s.state().drafts, {}, 'and drops the old drafts')
  assert.equal(s.released.length, 1, 'the previous claim is released')
})

// W2: the scroll compensation is behaviour, not a string. The stub box is the
// browser: assigning innerHTML clamps scrollTop to 0 and the content height grows;
// insertAdjacentHTML at the top grows the height without moving scrollTop.
function paintSandbox(box, { patched, messages }) {
  const body = slice('function paintMessages(', 'function renderOlderButton(')
  assert.ok(!body.includes('`'), 'paintMessages must not carry a backtick')
  let programmatic = 0
  // eslint-disable-next-line no-new-func
  const build = new Function(
    'box', 'messages', 'isNearBottom', 'renderMessage', 'paintDiff', 'earlierPartsHtml',
    'olderButtonHtml', 'startTurnStatusTimer', 'stopTurnStatusTimer', 'programmaticScroll',
    'restoreTranscriptAnchor',
    `let agentRunning=false,pendingQuestion=null,followStream=true,skipAnchorOnce=false;
     let activeSession='s1',subagentView=false,pr=null;
     ${body}
     return { paint(){paintMessages(box,messages,{sideEffects:false,sticky:false})} }`,
  )
  const api = build(
    box,
    messages,
    () => false,
    (m) => '<div class="message">' + m.text + '</div>',
    () => patched,
    () => '',
    () => '',
    () => {},
    () => {},
    () => { programmatic += 1 },
    () => {},
  )
  return { api, programmatic: () => programmatic }
}

function scrollBox({ top, height, grown, clamp }) {
  const box = { scrollTop: top, scrollHeight: height, clientHeight: 735, innerHTML: '' }
  return {
    box,
    grown: () => { box.scrollHeight = grown },
    clamp,
  }
}

test('W2: an unchanged repaint leaves the reader where they were', () => {
  const box = { scrollTop: 1200, scrollHeight: 2900, clientHeight: 735, innerHTML: '' }
  const sandbox = paintSandbox(box, { patched: true, messages: [{ text: 'a' }] })
  sandbox.api.paint()
  assert.equal(box.scrollTop, 1200, 'the incremental repaint must not move the reader')
  assert.equal(sandbox.programmatic(), 0, 'and must not arm the silent window for nothing')
})

test('W2: a full repaint pays back the height it grew', () => {
  const box = { scrollTop: 1200, scrollHeight: 2900, clientHeight: 735, innerHTML: '' }
  Object.defineProperty(box, 'innerHTML', {
    get() { return this._html || '' },
    set(v) {
      this._html = v
      this.scrollHeight = 3800
      this.scrollTop = 0
    },
  })
  const sandbox = paintSandbox(box, { patched: false, messages: [{ text: 'a' }, { text: 'b' }] })
  sandbox.api.paint()
  assert.equal(box.scrollTop, 2100, '1200 kept + the 900 px the content grew by')
  assert.equal(sandbox.programmatic(), 1, 'the compensating write arms the silent window once')
})

test('W2: inserting the older button keeps the reading place', () => {
  const box = {
    scrollTop: 1200,
    scrollHeight: 5000,
    clientHeight: 735,
    querySelector() { return null },
    insertAdjacentHTML(position, html) {
      assert.equal(position, 'afterbegin')
      this.innerHTML = html
      this.scrollHeight = 5120
    },
  }
  const body = slice('function renderOlderButton(', 'let fillBusy=false')
  assert.ok(!body.includes('`'), 'renderOlderButton must not carry a backtick')
  let programmatic = 0
  // eslint-disable-next-line no-new-func
  const build = new Function(
    '$', 'olderButtonHtml', 'programmaticScroll',
    `${body}
     return { render: renderOlderButton }`,
  )
  const api = build(() => box, () => '<div class="older-row">older</div>', () => { programmatic += 1 })
  api.render()
  assert.equal(box.scrollTop, 1320, '1200 kept + the 120 px the row added above')
  assert.equal(programmatic, 1, 'and it arms the silent window once')
})

// W3 (2026-11-20-fix-pocket-question-card-jitter 段A): 把「滚到底」从
// 「scrollTop=scrollHeight」改成「滚到内容底」。提问卡的预留量是 .messages 自己身上的
// padding-bottom —— 它同时进 scrollHeight 和 reserve，所以内容底不随卡的开合移动；
// 旧写法追的是含预留的底，卡一开一合就把读者搬一个预留量。
const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || ''
const tailSrc = slice('function questionReserve(el){', 'function paintMessages(')

function tailSandbox({ open = false, collapsed = false, questionH = '', innerHeight = 800 } = {}) {
  const classes = []
  if (open) classes.push('question-open')
  if (collapsed) classes.push('question-collapsed')
  const stub = {
    body: {
      classList: { contains: (name) => classes.includes(name) },
      style: { getPropertyValue: (name) => (name === '--question-h' ? questionH : '') },
    },
  }
  // eslint-disable-next-line no-new-func
  const build = new Function('document', 'innerHeight', `${tailSrc}
     return { questionReserve, tailScrollTop }`)
  return build(stub, innerHeight)
}

test('W3: the tail target is the content bottom, so the card cannot carry the reader', () => {
  const CONTENT = 5000
  const VIEW = 735
  const cases = [
    { state: {}, reserve: 0 },
    { state: { open: true }, reserve: 512 },
    { state: { open: true, collapsed: true, questionH: '180px' }, reserve: 180 },
    { state: { open: true, collapsed: true }, reserve: 120 },
  ]
  for (const { state, reserve } of cases) {
    const api = tailSandbox(state)
    assert.equal(api.questionReserve(null), reserve, 'the reserve the page computes for ' + JSON.stringify(state))
    // 预留量 padding 在 .messages 自己身上 ⇒ 它同时进 scrollHeight（这就是补偿的那一半）
    const target = api.tailScrollTop({ scrollHeight: CONTENT + reserve, clientHeight: VIEW })
    assert.equal(target, CONTENT - VIEW, 'the content bottom does not move when the card opens, collapses or leaves')
  }
})

test('W3: the reserve is exactly the distance the old write used to carry the reader', () => {
  const api = tailSandbox({ open: true })
  const box = { scrollHeight: 5000 + 512, clientHeight: 735 }
  const before = Math.max(0, box.scrollHeight - box.clientHeight)
  assert.equal(before - api.tailScrollTop(box), 512, 'the old write overshot the content bottom by one reserve')
})

test('W3: the three constants are the ones the CSS ships', () => {
  assert.match(css, /\.question-open \.messages\{padding-bottom:min\(64vh,520px\)\}/, 'the expanded reserve is declared on the scroller itself')
  assert.match(css, /body\.question-open\.question-collapsed \.messages\{padding-bottom:var\(--question-h,120px\)\}/, 'and the collapsed one falls back to 120px')
  const cap = Number((css.match(/min\(64vh,(\d+)px\)/) || [])[1])
  const fallback = Number((css.match(/var\(--question-h,(\d+)px\)/) || [])[1])
  assert.equal(cap, 520, 'the helper mirrors this cap')
  assert.equal(fallback, 120, 'and this fallback')
  assert.equal(tailSandbox({ open: true, innerHeight: 2000 }).questionReserve(null), cap, 'the px cap wins on a tall viewport, like the CSS min()')
  assert.equal(tailSandbox({ open: true, innerHeight: 800 }).questionReserve(null), Math.round(800 * 0.64), 'and 64vh below the cap')
  assert.equal(tailSandbox({ open: true, collapsed: true }).questionReserve(null), fallback, 'a collapsed card without a measured height uses the CSS fallback')
})

test('W3: every tail write goes through the helper, and the range gate counts the reserve', () => {
  assert.equal((script.match(/tailScrollTop\(/g) || []).length, 6, 'one definition + the five tail writes')
  assert.equal((script.match(/box\.scrollTop=typeof tailScrollTop==='function'\?tailScrollTop\(box\):box\.scrollHeight/g) || []).length, 4, 'paintMessages ×2, the incremental append and jumpLatest')
  assert.equal((script.match(/live\.scrollTop=typeof tailScrollTop==='function'\?tailScrollTop\(live\):live\.scrollHeight/g) || []).length, 1, 'the settle chain')
  assert.match(script, /if\(\(typeof questionReserve==='function'\?live\.scrollHeight-questionReserve\(live\):live\.scrollHeight\)<=live\.clientHeight\+8\)return;/, 'settleTailStick 的范围门按内容底判定——否则预留量在时永远「还能滚」，空转满 4 次')
})

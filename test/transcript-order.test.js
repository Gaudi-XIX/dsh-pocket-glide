// Transcript ordering / history paging — WHITE-BOX (extract the page functions
// and run them against synthetic event frames).
//
// Live reports 2026-10-02:
//   * "顺序有点乱掉" — an optimistically echoed prompt rendered *below* the answer
//     it triggered, because echoes were appended after the durable transcript.
//   * "再发一条消息，前面的消息就突然不见了" — a history page (the last 30
//     *records*, often less than one turn) was assigned over the live buffer.
//   * no way to reach older messages when the transcript is shorter than the
//     viewport.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage } from '../lib/pages.js'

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

function userEvent(seq, text) {
  return {
    event: { seq, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
  }
}

function chunkEvent(seq, turn, step, text) {
  return { event: { seq, type: 'assistant/chunk', data: { turn, step, chunk: { type: 'text-delta', index: 0, text } } } }
}

function buildSandbox() {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const names = ['eventSeq', 'mergeEntries', 'contentBlocks', 'turnKeyOf', 'stepKey', 'windowEvents', 'visibleMessages', 'orderUserBubblesByTime', 'durableUserPromptText', 'promptShape', 'messagesWithOptimistic']
  const body = names.map((name) => extractFunction(js, name)).join('\n')
  return new Function(
    `let olderEvents=[],streamEvents=[],lastDurableMessages=[],optimisticPrompts=[];const jr=new Set();
     const processBlocks=()=>[];
     const L={};
     ${body}
     let turnElapsedByTurn=new Map(),turnRetryMax=new Map(),turnElapsedTurn=null,turnRetry=null;
     return {
       mergeEntries, visibleMessages, messagesWithOptimistic, windowEvents,
       setStream(value){streamEvents=value},
       setOptimistic(value){optimisticPrompts=value},
       render(){return messagesWithOptimistic(visibleMessages(windowEvents()))},
     }`,
  )()
}

test('the transcript stamps each rendered item with its event seq', () => {
  const sandbox = buildSandbox()
  sandbox.setStream([userEvent(1, '第一条'), chunkEvent(2, 1, 1, '回答一')])
  const rendered = sandbox.visibleMessages(sandbox.windowEvents())
  assert.equal(rendered.length, 2)
  assert.equal(rendered[0].role, 'user')
  assert.equal(rendered[0]._seq, 1)
  assert.equal(rendered[1].role, 'assistant')
  assert.equal(rendered[1]._seq, 2)
})

test('an echoed prompt is inserted at its seq position instead of below its answer', () => {
  const sandbox = buildSandbox()
  sandbox.setStream([userEvent(1, '第一条'), chunkEvent(2, 1, 1, '回答一'), chunkEvent(3, 2, 1, '回答二')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: 1 }])
  const rendered = sandbox.render()
  assert.deepEqual(
    rendered.map((message) => message.blocks.map((block) => block.text).join('|')),
    ['第一条', '继续', '回答一', '回答二'],
    'the echo belongs between the prompt it answered and the next answer',
  )
  assert.equal(rendered[1].optimistic, true)
})

test('an echo is retired once the durable copy of that send arrives', () => {
  const sandbox = buildSandbox()
  sandbox.setStream([userEvent(1, '第一条'), chunkEvent(2, 1, 1, '回答一'), userEvent(3, '继续')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: 1 }])
  const rendered = sandbox.render()
  assert.equal(rendered.filter((message) => message.optimistic).length, 0, 'the durable 继续 replaces the echo')
  assert.deepEqual(
    rendered.map((message) => message.blocks.map((block) => block.text).join('|')),
    ['第一条', '回答一', '继续'],
  )
})

test('a repeated prompt from an older page never retires a newer echo', () => {
  const sandbox = buildSandbox()
  // "继续" already appears earlier in the conversation and came back from a
  // paged-in history window; the tally-based rule mistook it for the echo's own
  // durable copy and left the echo glued to the bottom forever.
  sandbox.setStream([userEvent(2, '继续'), chunkEvent(3, 1, 1, '回答一')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: 6 }])
  const rendered = sandbox.render()
  assert.equal(rendered.filter((message) => message.optimistic).length, 1, 'the echo must survive')
  assert.equal(rendered[rendered.length - 1].optimistic, true, 'and it is the newest thing on screen')
})

test('seq-less records keep their arrival position instead of jumping to the end', () => {
  const sandbox = buildSandbox()
  const merged = sandbox.mergeEntries([{ seq: 1, tag: 'a' }, { tag: 'x' }, { seq: 2, tag: 'b' }])
  assert.deepEqual(merged.map((entry) => entry.tag), ['a', 'x', 'b'])
})

test('mergeEntries dedupes by seq keeping the first copy', () => {
  const sandbox = buildSandbox()
  const merged = sandbox.mergeEntries([{ seq: 5, tag: 'first' }, { seq: 5, tag: 'second' }])
  assert.deepEqual(merged.map((entry) => entry.tag), ['first'])
})

test('AC-PERF a seq-less record keeps the same key across repaints and history paging', () => {
  const sandbox = buildSandbox()
  const batch = [{ seq: 1, tag: 'a' }, { tag: 'x1' }, { tag: 'x2' }, { seq: 2, tag: 'b' }, { tag: 'x3' }]
  sandbox.mergeEntries(batch)
  const keys1 = sandbox.mergeEntries.lastKeys
  sandbox.mergeEntries(batch)
  const keys2 = sandbox.mergeEntries.lastKeys
  assert.deepEqual(JSON.stringify(keys1), JSON.stringify(keys2), 'two repaints of the same batch agree on every key')

  // The defect this replaces: the key was anchored to the running max seq, so a
  // record that carries no seq changed key the moment a history page landed
  // above it and the transcript could jump.
  const stream = [{ seq: 100, tag: 's1' }, { tag: 'noSeq' }, { seq: 101, tag: 's2' }]
  const keyOf = (list, tag) => {
    const order = sandbox.mergeEntries(list).map((entry) => entry.tag)
    return sandbox.mergeEntries.lastKeys[order.indexOf(tag)]
  }
  const before = keyOf([{ seq: 1, tag: 'o1' }].concat(stream), 'noSeq')
  const after = keyOf([{ seq: 1, tag: 'o1' }, { seq: 2, tag: 'o2' }].concat(stream), 'noSeq')
  assert.equal(before, after, 'a prepended history page must not move a seq-less record key')
  assert.deepEqual(
    sandbox.mergeEntries([{ seq: 1, tag: 'o1' }, { seq: 2, tag: 'o2' }].concat(stream)).map((entry) => entry.tag),
    ['o1', 'o2', 's1', 'noSeq', 's2'],
    'and it still sits between its own neighbours',
  )
})

test('the history page is merged into the live buffer, never assigned over it', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('streamEvents=mergeEntries(streamEvents.concat(fetched))'), 'history must append')
  assert.ok(!js.includes('streamEvents=fetched'), 'a short history page must not collapse the transcript')
  assert.ok(!js.includes('targetCount'), 'the text-tally echo rule must be gone')
  assert.ok(!js.includes('nextOptimisticTarget'), 'the text-tally echo rule must be gone')
})

test('a send repaints from the live buffer, not from a stale snapshot', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  // 2026-10-12 P1: the send path used to hard-code stickToBottom=true, so sending
  // yanked a reader who was parked in the middle down to the bottom. It now repaints
  // with the reader's own intent (latched before the send), so assert the live buffer
  // AND that the latch is what is passed — not a bare `true`.
  // 2026-10-16 首次发送延迟: the first argument grew a second parameter — the echo
  // sweep now has to run for the optimistic paint too, otherwise the durable copy of
  // the just-sent prompt arrives later and is drawn as a SECOND bubble beside the
  // optimistic one. The latch itself is untouched: `readIntent` stays the scroll arg,
  // and a bare `true` in that position is still the regression this test was written for.
  assert.ok(js.includes('const readIntent=typeof followStream===\'undefined\'?true:followStream'), 'the send must latch the reader intent before it mutates state')
  assert.ok(js.includes("paintMessages($('messages'),messagesWithOptimistic(currentTranscript(),true),{sticky:readIntent,sideEffects:true})"))
  assert.ok(!js.includes("paintMessages($('messages'), messagesWithOptimistic(currentTranscript()), {sticky: true, sideEffects: true})"), 'a send must not force a scroll to the bottom')
  assert.ok(!js.includes("paintMessages($('messages'), [...lastDurableMessages,...optimisticPrompts.map("))
})

test('the transcript offers a tap target for older messages', () => {
  const html = renderMobilePage({ locale: 'zh' })
  assert.ok(html.includes('data-older="1"'), 'the older row must be tappable')
  assert.ok(html.includes('data-reload="1"'), 'a failed first load must offer a retry')
  assert.ok(html.includes('class="older-row'), 'older-row CSS/markup must ship')
  // 2026-10-02 audit WP-A1 / A-7②: an empty transcript must not paint an empty
  // box, so the join moved behind the emptiness test. Rewritten from the old
  // literal `box.innerHTML=olderButtonHtml()+messages.map(renderMessage).join('')+status`
  // (change 2026-10-02-fix-pocket-audit-remediation, tasks WP-A1 A-7②) — the older
  // row still leads and the messages still follow it.
  // 2026-10-21 earlier-parts: the merged earlier conversation feed (bot.earlier)
  // sits between the older row and the messages — an additive axis that leaves
  // the older-pull join untouched.
  // R14-4：空消息分支从 `transcriptWaitHtml(box)`（会写骨架/等待文案）改成空串
  // 「零占位」——更严：与「空容器不写任何占位」对齐。
  assert.ok(html.includes("box.innerHTML=olderButtonHtml()+earlierPartsHtml()+(messages.length?messages.map(renderMessage).join(''):'')+status"))
  assert.ok(html.includes('function renderOlderButton()'), 'the row must be re-synced without a full repaint')
})

test('short transcripts keep pulling older pages until the viewport is filled', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('async function ensureTranscriptFilled()'))
  // R14-1.1：充分性＝按端上折叠规则折完的可见行累加高 ≥ clientHeight×1.15
  // （historyFillsScreen），scrollHeight 不再参与判断。原来这条断言要求
  // `if(box.scrollHeight>box.clientHeight+8)return`，现在改成更严：那个 scrollHeight
  // 早退已不存在，转由 historyFillsScreen() 判「已填满」。
  assert.ok(!js.includes('if(box.scrollHeight>box.clientHeight+8)return'), 'the scrollHeight sufficiency test is gone (R14-1.1)')
  // D4′（2026-12-11）：判屏收敛成一条 fillScreen(load,merge,box)，量满就停（qj＝量出高 < 总条数），
  // 最多 8 个传输页；historyFillsScreen()/deadline 两套旧判定已删。
  assert.ok(js.includes('async function fillScreen(load,merge,box)'), 'one fill loop measures the screen itself')
  assert.ok(js.includes('if(qj(acc,box))break'), 'fill stops once the viewport is actually full')
  assert.ok(js.includes('for(let i=0;i<8;i+=1)'), 'and gives up after eight transport pages')
  assert.ok(js.includes('if(olderHasMore||!transcriptHasContent())return{more:olderHasMore&&await fetchOlderPage()}'), 'an empty buffer keeps asking for older pages')
  assert.ok(!js.includes('historyFillsScreen()'), 'the old screen test is gone (R14-1.1 → D4′)')
  assert.ok(js.includes('void ensureTranscriptFilled()'), 'a finished page triggers the next fill')
  assert.ok(
    js.split('void ensureTranscriptFilled()').length - 1 >= 2,
    'fill must be armed after every page and from the viewport refiller',
  )
  // The page size belongs to the transport, not to the layout: raising it to
  // "show more messages" is the treadmill the fix exists to avoid.
  assert.ok(js.includes('maxMessages:30'), 'history paging stays at 30 records')
  assert.ok(!js.includes('maxMessages:60'), 'the record page size is not raised to fake a screenful')
})

test('an empty box is retried on content, never on a skeleton', () => {
  // R14-4：会话打开路径禁止任何骨架/占位。watchdog 的停摆判据只能看「真画了消息」
  // 或「桌面报空」，绝不能再看 `.loading` 骨架（旧契约才会先塞骨架）。
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('function armSkeletonWatchdog('), 'the retry watchdog still exists')
  // 2026-10-02 audit WP-A1 / A-7①: a painted transcript, not a skeleton still on
  // screen, is what tells the watchdog to stop — a failed load replaces the
  // skeleton with its own block, so the old anchor disarmed the retries exactly
  // when the user needed them. Rewritten from
  // `if(!$('messages').querySelector('.loading'))return`
  // (change 2026-10-02-fix-pocket-audit-remediation). 2026-11-23: the trailing
  // `||sessionBlank` early-return is also gone — a blank session must still
  // reach the 20s retry block, otherwise an empty transcript has no way out.
  assert.ok(js.includes('if(contentUp()){hideSyncOverlay();return}'), 'the watchdog stops once content paints, blank or not, and hides the overlay first')
  assert.ok(!js.includes("if(!$('messages').querySelector('.loading'))return"), 'the skeleton is no longer the stop signal (R14-4)')
  assert.ok(js.includes('if(attempt>3)return'), 'four silent retries then stop: the retry face is the ladder\'s alone')
  assert.ok(!betweenA3('function armSkeletonWatchdog(sessionId,attempt=0)', 'function schedulePoll()').includes('showTranscriptRetry('), 'the watchdog no longer renders the retry block')
  assert.ok(js.includes('armSkeletonWatchdog(id)'), 'openSession must arm it')
  assert.ok(js.includes('clearSkeletonWatchdog()'), 'leaving the session must disarm it')
  assert.ok(js.includes('if(hJob&&hKey===key)return hJob'), 'the watchdog needs a forced retry path')
})

test('the todo dock reserves its height so the turn status is not covered', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('function syncTodoHeight(host)'))
  assert.ok(js.includes("document.body.style.setProperty('--todo-h'"))
  assert.ok(js.includes('syncTodoHeight(host)'), 'renderTodoDock must publish its height')
})

// 2026-10-02 (second round): one page holds 30 *records*, which is routinely
// less than a single assistant bubble, so a tap on the older row could page in
// 30 records and still change nothing on screen — read by the user as "点了没反应".
// A tap must now keep pulling until an earlier *user* message actually appears.
test('a tap keeps pulling older pages until an earlier user message appears', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('async function fetchOlderPage()'), 'the single-page primitive must exist')
  assert.ok(js.includes('async function loadOlder()'), 'the tap path must exist')
  assert.ok(js.includes('function olderUserCount()'), 'progress is measured in user messages, not records')
  assert.ok(js.includes('const before=olderUserCount()'))
  assert.ok(js.includes('if(olderUserCount()>before)break'), 'stop as soon as an earlier user message lands')
  assert.ok(js.includes('deadline=Date.now()+12000'), 'the multi-page pull needs a time budget')
  assert.ok(js.includes('while(activeSession&&(olderHasMore||!transcriptHasContent())&&Date.now()<deadline)'), 'the multi-page pull stops at the time budget')
  assert.ok(js.includes('function oldestEventSeq()'), 'the anchor must not assume windowEvents()[0] is oldest')
  assert.ok(js.includes('box.scrollTop=prevTop+(box.scrollHeight-prevHeight)'), 'paging in must keep the reading position')
  // The fill loop must call the single-page primitive: nesting loadOlder inside
  // its own 8-page loop would allow up to 64 requests.
  assert.ok(js.includes('if(!await fetchOlderPage())break'), 'the fill loop pages one at a time')
})

test('reaching the start of the conversation is final for the row', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('olderExhausted'), 'exhaustion is remembered')
  assert.ok(js.includes('if(!olderHasMore){olderExhausted=true'), 'an empty page marks the start')
  assert.ok(
    js.includes('olderHasMore=olderExhausted?false:olderHasMore||value.hasMore===true'),
    'a poll may arm the row, but never re-arm it after the start was reached',
  )
  assert.ok(js.includes('olderHasMore=false;olderBusy=false;olderExhausted=false;'), 'leaving the session resets it')
})

// AC-PERF the exhausted latch is dropped on exit and never blocks an empty
// buffer: the whole-transcript cache is retired, so a re-entry starts from a
// clean latch instead of restoring one from a cached handoff. Every paging gate
// still lets an empty transcript through it so the bootstrap path can pull the
// first page.
test('AC-PERF the exhausted latch is dropped on exit and never blocks an empty buffer', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })

  // Dropped with the session it belonged to, not carried over in a whole-transcript
  // cache — a latch that outlived its session would disable the row in a
  // conversation that was never exhausted.
  assert.ok(
    js.includes('olderEvents=[];olderHasMore=false;olderBusy=false;olderExhausted=false;'),
    'the latch is reset when the stream buffer is dropped on exit',
  )
  assert.equal(
    js.includes('olderHasMore=cached.olderHasMore'), false,
    'no whole-transcript cache restores a stale latch',
  )

  // The latch only ever closes the row for a session that has real content; an
  // empty buffer keeps all three gates open, which is the bootstrap A-7③④ relies on.
  const gates = [
    ['the fill loop', 'if(olderHasMore||!transcriptHasContent())return{more:olderHasMore&&await fetchOlderPage()}'],
    ['the page fetch', 'if(olderBusy||!activeSession||streamTrimmed||(!olderHasMore&&transcriptHasContent()))return false'],
    ['the multi-page pull', 'if(olderRunBusy||!activeSession||(!olderHasMore&&transcriptHasContent()))return false'],
  ]
  for (const [why, gate] of gates) assert.ok(js.includes(gate), `${why} exempts an empty transcript: ${gate}`)
  assert.ok(
    js.includes('if(qj(acc,box))break'),
    'and the shared fill loop keeps paging until the box measures full',
  )

  // Once the start is reached the latch can only be armed by a later fetch, never
  // by a poll that reports more.
  assert.ok(
    js.includes('if(!olderHasMore){olderExhausted=true'),
    'only a real empty page sets it',
  )
  assert.equal(js.split('olderExhausted=true').length - 1, 1, 'nothing else sets it')
  assert.ok(
    js.includes('olderHasMore=olderExhausted?false:olderHasMore||value.hasMore===true'),
    'the poll honours the latch',
  )
})

test('the list follows the finger and springs back without the old ring', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const html = renderMobilePage({ locale: 'zh' })
  assert.ok(html.includes('#messages.pulling,#messages.animating{will-change:transform}'))
  assert.ok(html.includes('#messages.animating{transition:transform .24s cubic-bezier(.22,1,.36,1)}'))
  assert.ok(js.includes('MAXPULL=88'), 'the pull is clamped')
  assert.ok(js.includes('HOLD=44'), 'the list stays held down while a page is in flight')
  assert.ok(js.includes("box.style.transform=px?'translateY('+px+'px)':''"), 'the list tracks the finger')
  assert.ok(js.includes("box.addEventListener('transitionend'"), 'the transform is released at rest')
  assert.ok(js.includes("if(!active)box.classList.remove('animating')},320)"), 'the resting class is dropped even when no transition frame arrives')
  assert.ok(!js.includes('pullIndicator'), 'the second spinner stays deleted')
  assert.ok(!js.includes('pull-ring'), 'the ring stays deleted')
  // The replacement for the ring is a sentence, not an animation: it names what
  // releasing will do, so the gesture is acknowledged before the finger leaves.
  assert.ok(html.includes('id="pullHint" class="pull-hint" role="status" aria-live="polite"'), 'the hint is a live region above the list')
  assert.ok(html.includes('#chatView{position:relative}'), 'the hint has a positioning ancestor')
  assert.ok(js.includes("hint=$('pullHint')"), 'the drag IIFE owns the hint')
  assert.ok(js.includes("hintText(ready?'armed':'idle')"), 'the hint flips at the threshold, not before')
  assert.ok(js.includes("hintText('loading');void loadOlder()"), 'and it stays talking while the page is in flight')
  assert.ok(html.includes('#pullHint.visible{opacity:1'), 'the hint only paints while the drag owns it')
  assert.ok(html.includes('#pullHint.armed{color:var(--z)}'), 'armed reads as armed, not as the idle sentence')
  // One indicator per event (live report 2026-10-10): while the drag owns the hint, the
  // row inside the list must go quiet — it followed the finger while the sentence above
  // it did not, so the reader saw the same line twice, one moving and one still.
  assert.ok(html.includes('#pullHint.visible+#messages>.older-row{display:none}'), 'the row yields to the hint it duplicates')
  // The arming distance is short and one-way: 26px damped (~52px of finger), and only
  // pushing back above the drag start cancels it.
  assert.ok(js.includes('THRESHOLD=26'), 'the pull arms on a short drag, not on a measured one')
  assert.ok(js.includes('if(pulled>=THRESHOLD)ready=true'), 'arming is a latch, never a re-decision each frame')
})

// The hint must never promise a release that fetches nothing: once the host has
// refused an older page, the same row names that end state instead.
test('the pull hint names the end state instead of arming a dead release', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const hint = betweenA3('function hintText(state)', 'function setPull(px)', js)
  assert.ok(
    hint.includes('const inert=!olderHasMore&&(transcriptHasContent()||olderExhausted)'),
    'inert is the same question the older row asks, not a copy of one branch of it',
  )
  assert.ok(
    hint.includes('inert?transcriptHasContent()?L.olderStart:L.olderExhausted'),
    'and it splits the two endings the row splits',
  )
  assert.ok(
    hint.includes('busy=state===\'loading\'&&!inert,armed=!inert&&state===\'armed\''),
    'so neither the armed colour nor the spinner can claim work that will not happen',
  )
})

test('one back action always leaves the chat view', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  assert.ok(js.includes('async function openSession(id,title,fromHistory=false,pushHistory=true,opts=null)'), 'the opener knows who pushed the entry (opts carries the subagent address)')
  assert.ok(
    js.includes("if(pushHistory)history.pushState(entry,'');else history.replaceState(entry,'')"),
    'an automatic jump rewrites the current entry instead of stacking a second chat entry',
  )
  assert.ok(
    js.includes("if(state.sessionId===activeSession&&entrySub===hereSub&&document.body.classList.contains('chat-open')){history.replaceState({view:'sessions'},'');showSessionList();return}"),
    'a stale duplicate chat entry (same session, same subagent address) collapses to the session list instead of reopening the same chat',
  )
  assert.ok(js.includes("history.state?.view==='chat'&&history.length>1"), 'a single-entry stack does not press a dead back button')
  assert.ok(
    !js.includes('await openSession(target.sessionId'),
    'the landing opens nothing at all (0.4.36「默认点链接就进主页面」): the retired resume jump pushed a chat entry the reader never asked for',
  )
  assert.ok(
    !js.includes('openSession(nextFocus.sessionId'),
    'the boot reconcile opens nothing at all: a reconcile jump inside a chat the reader never chose is what put them one entry away from the exit (live report 2026-10-12, back button left the app)',
  )
  assert.ok(js.includes('await ensureSession()'), 'creating a session stays user-initiated: the draft mints it at the first real action, so that open still pushes history')
  assert.ok(js.includes("void openSession(btn.dataset.id,'',false,true,btn.dataset.bot?{expectBot:btn.dataset.bot}:null)"), 'opening a session row stays user-initiated, so it still pushes history (and carries the row owner as expectBot, the cross-bot attribution gate)')
})

test('handleHistory collapses only the identical entry — a back into a DIFFERENT session reopens it', () => {
  const { js } = mobilePageAssets({ locale: 'zh' })
  const source = extractFunction(js, 'handleHistory')

  const harness = ({ chatOpen, activeSession, view }) => {
    const calls = { opened: [], replaced: [], listed: 0 }
    const document = { body: { classList: { contains: name => chatOpen && name === 'chat-open' } } }
    const history = { replaceState: (state, url) => { calls.replaced.push([state, url]) } }
    const openSession = (id, title, fromHistory, pushHistory, opts) => { calls.opened.push([id, title, fromHistory, opts || null]) }
    const showSessionList = () => { calls.listed += 1 }
    const handleHistory = new Function(
      'document',
      'history',
      'openSession',
      'showSessionList',
      'activeSession',
      'subagentView',
      `${source}; return handleHistory;`,
    )(document, history, openSession, showSessionList, activeSession, view)
    return { calls, handleHistory }
  }

  // The reported dead gesture: a stale {view:'chat'} entry pops while the same chat is
  // already on screen. Reopening it repaints an identical view, so back looked dead.
  const open = harness({ chatOpen: true, activeSession: 's1', view: null })
  open.handleHistory({ view: 'chat', sessionId: 's1', title: 'T' })
  assert.deepEqual(open.calls.opened, [], 'the same chat must not be reopened')
  assert.equal(open.calls.listed, 1, 'the session list is shown instead')
  assert.deepEqual(open.calls.replaced, [[{ view: 'sessions' }, '']], 'the stale entry is rewritten so the next back still works')

  // 卡 2026-10-14-feature-pocket-手机八问收敛 工序6（m00001②）：返回该回到父会话而不是主页。
  // 从子代理会话按返回，弹出的父会话条目与当前会话不同，是真实跳转——旧实现把它当陈旧副本
  // 直接丢到主页，这就是「返回后落到主页」的根因。
  const back = harness({ chatOpen: true, activeSession: 'child9', view: { parentSessionId: 'parent1', mode: 'one-shot' } })
  back.handleHistory({ view: 'chat', sessionId: 'parent1', title: 'Parent' })
  assert.deepEqual(back.calls.opened, [['parent1', 'Parent', true, null]], 'a back into the parent session reopens the parent')
  assert.equal(back.calls.listed, 0, 'the list is NOT shown')
  assert.deepEqual(back.calls.replaced, [], 'no entry is rewritten')

  // Same session id but a different subagent address (child-of-a-different-parent
  // is a different session in the Host's eyes): still a real navigation.
  const otherChild = harness({ chatOpen: true, activeSession: 'c1', view: { parentSessionId: 'pA', mode: 'one-shot' } })
  otherChild.handleHistory({ view: 'chat', sessionId: 'c1', title: 'C', subagent: { parentSessionId: 'pB', mode: 'one-shot' } })
  assert.deepEqual(otherChild.calls.opened, [['c1', 'C', true, { subagent: { parentSessionId: 'pB', mode: 'one-shot' } }]], 'a different subagent address reopens with the new address')
  assert.equal(otherChild.calls.listed, 0)

  // A genuine forward navigation into a chat, arriving while the list is on screen.
  const listed = harness({ chatOpen: false, activeSession: null, view: null })
  listed.handleHistory({ view: 'chat', sessionId: 's1', title: 'T' })
  assert.deepEqual(listed.calls.opened, [['s1', 'T', true, null]], 'a real back into a chat still opens it')
  assert.equal(listed.calls.listed, 0)
  assert.deepEqual(listed.calls.replaced, [])

  // The sessions entry, and a missing state, both land on the list.
  for (const state of [{ view: 'sessions' }, null]) {
    const plain = harness({ chatOpen: true, activeSession: 's1', view: null })
    plain.handleHistory(state)
    assert.equal(plain.calls.listed, 1, 'the sessions entry shows the list')
    assert.deepEqual(plain.calls.opened, [])
    assert.deepEqual(plain.calls.replaced, [])
  }
})


// 2026-10-02 live report: reconnecting to an already-paired phone lands on a chat
// whose transcript arrives one tunnel round trip later (the desktop deliberately
// keeps it out of the document), and three bare skeleton bars read as a freeze.
test('R14-4 the transcript wait skeleton is gone from the shipped page', () => {
  // R14-4：会话打开路径（命中/未命中/补拉/失败）一律不许出现骨架或占位文案，
  // 「允许 loadingShell() 的场景」为空集。原来这条断言要求 loadingShell() 必须存在
  // 且计数正确；契约反转后它变成缺席断言——比原来更严：从「必须有一份」变成
  // 「一份都不许回来，任何路径都不许」。
  const { js, css } = mobilePageAssets({ locale: 'zh' })
  assert.equal(js.split('loadingShell').length - 1, 0, 'loadingShell must not come back on any open path (R14-4.3)')
  assert.equal(js.split('transcriptWaitHtml').length - 1, 0, 'transcriptWaitHtml must not come back either (R14-4)')
  assert.equal(js.split('syncingChat').length - 1, 0, 'and the wait copy is gone from the label table')
  assert.ok(!js.includes('正在同步会话内容…'), 'the zh copy is retired with the label')
  assert.ok(!js.includes('<p class="loading-hint">'), 'no hint markup survives')
  assert.ok(!js.includes('$(\'messages\').innerHTML=\'<div class="loading">'), 'no anonymous skeleton block survives')
  assert.ok(!css.includes('.loading-hint{'), 'the hint style is retired with its markup')
  assert.ok(css.includes('.loading-failed{'), 'the failed-load block is not a skeleton and keeps its style')
})
// ============================================================================
// WP-A3 (change 2026-10-02-fix-pocket-audit-remediation): M6 the thinking
// status, M17 the echoed prompt, K-3 the pull lock, J-1 the three ways to
// reach older messages. Same white-box style as above: run the page's own
// functions against synthetic frames, and pin the source where behaviour
// cannot reach.
// ============================================================================

function betweenA3(startAnchor, endAnchor, source = mobilePageAssets({ locale: 'zh' }).js) {
  const start = source.indexOf(startAnchor)
  const end = source.indexOf(endAnchor, start)
  assert.notEqual(start, -1, `anchor ${startAnchor} must exist in the page script`)
  assert.notEqual(end, -1, `anchor ${endAnchor} must exist in the page script`)
  assert.ok(end > start, `anchor ${endAnchor} must come after ${startAnchor}`)
  return source.slice(start, end)
}

function pageLabels(locale) {
  const line = mobilePageAssets({ locale }).js.match(/^const L=(\{.*\});/m)
  assert(line, `${locale}: the label table must render as one JSON line`)
  return JSON.parse(line[1])
}

// ------------------------------------------------------------ M6 the thinking status

function buildRunningSandbox() {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const bound = Number((js.match(/AWAITING_TURN_MAX_MS=(\d+)/) || [])[1])
  assert(bound > 0, 'the page declares its fallback bound')
  const idle = Number((js.match(/TURN_RUNNING_IDLE_MAX_MS=(\d+)/) || [])[1])
  assert(idle > 0, 'the page declares the idle bound the run state retires on')
  const names = ['eventSeq', 'eventTimeOf', 'noteHostClock', 'hostNowAt', 'hostSpanSince', 'clearAwaitingTurn', 'armAwaitingTurn', 'expireAwaitingTurn', 'noteTurnBoundary', 'updateRunning', 'rowOutranksTurnEnd', 'clearTurnRunningWatch', 'expireTurnRunning', 'confirmTurnRunning', 'finishTurnConfirm', 'watchTurnRunning']
  const body = names.map((name) => extractFunction(js, name)).join('\n')
  return new Function(`
    const AWAITING_TURN_MAX_MS=${bound}
    const TURN_RUNNING_IDLE_MAX_MS=${idle},idle=TURN_RUNNING_IDLE_MAX_MS
    let awaitingTurnSeq=null,awaitingTurnTimer=null,agentRunning=false,lastHistoryKey='',activeSession='s1',turnRunningSeq=-1,turnRunningOpen=false,turnRunningSeenSeq=-1,turnRunningTimer=null,turnRunningConfirming=false,pendingQuestion=null
    let hostRows=[],rpcRejects=false
    // The turn clock the run-state functions now write to: the elapsed stamps and
    // the retry counter live in page globals, so the sandbox hands them a home.
    let stopPending=false,hostClockAt=0,hostClockLocalAt=0,turnElapsedHostStart=0,turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null
    // 2026-12-29 turn-end authority: the row snapshot, the optimistic send claim and
    // the turn/end stamps live in page globals; the sandbox hands them a home.
    let optimisticRunning=new Set(),pendingSendAt=new Map(),sessionSummaries=[],turnRunningClosedSeq=-1,turnRunningClosedAt=0,turnRunningBoundaryAt=0
    function reconcileOpenRow(){}
    const turnElapsedByTurn=new Map(),turnRetryMax=new Map()
    const stopTurnStatusTimer=()=>{}
    const calls=[]
    const setTimeout=(fn,ms)=>{calls.push(['timeout',ms]);return 1}
    const clearTimeout=handle=>{calls.push(['clear',handle])}
    function syncPromptUi(){calls.push(['prompt'])}
    function syncTurnStatus(){calls.push(['status'])}
    function schedulePoll(){calls.push(['poll'])}
    function rpc(method){calls.push(['rpc',method]);return rpcRejects?Promise.reject(new Error('bridge down')):Promise.resolve({items:hostRows})}
    ${body}
    return {
      arm(value){armAwaitingTurn(value)},
      update(events){updateRunning(events)},
      expire(){expireAwaitingTurn()},
      expireTurn(){expireTurnRunning()},
      setQuestion(value){pendingQuestion=value},
      setRows(sessionId,running,descendantRunning){hostRows=[{sessionId,running:running===true,descendantRunning:descendantRunning===true}]},
      setHostError(value){rpcRejects=value},
      idle,
      state:()=>({awaitingTurnSeq,awaitingTurnTimer,agentRunning,lastHistoryKey,turnRunningSeq,turnRunningOpen,turnRunningSeenSeq,turnRunningTimer,turnRunningConfirming,pendingQuestion}),
      clock:()=>({turnElapsedTurn,turnRetry}),
      calls,
    }
  `)()
}

test('M6 the wait is judged on the session log, never on two clocks', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const slice = betweenA3('function updateRunning(events)', 'function todoProgress(', js)
  assert.ok(slice.includes('eventSeq(entry)>awaitingTurnSeq'), 'the judgement is a seq comparison')
  // 2026-10-22 (user ruling m00054: 「电脑端不是有时间吗？直接把那个时间传到手机上显示」):
  // the page no longer computes anything from its own wall clock. The bridge (same
  // machine as the host) hands down hostNow on frames it already sends, and a turn's
  // duration is hostNow minus the turn/start stamp — two stamps from one clock. The
  // phone only interpolates the tick between two readings.
  assert.ok(!/Date\.now\(\)\s*-\s*eventTimeOf/.test(slice), 'no absolute host stamp meets the phone clock')
  assert.ok(slice.includes('noteHostClock(hostLatest)'), 'the clock is the desktop clock, transported not computed')
  assert.ok(!js.includes('awaitingTurnStartedAt'), 'the wall-clock slot is gone from the page')
  assert.ok(!js.includes('Date.now()-1000'), 'and so is the expression that armed it')
  const send = betweenA3('async function send()', 'function formatBytes(n)', js)
  assert.ok(send.includes('armAwaitingTurn(afterSeq)'), 'send records the watermark the boundary is compared with')
})

test('M6 a turn boundary above the watermark ends the wait even when the host clock is decades off', () => {
  const sandbox = buildRunningSandbox()
  sandbox.arm(5)
  // time: 1 is 1970 on any host. The retired version compared that with the
  // phone's own Date.now(), so it never matched and the status stayed pinned.
  sandbox.update([{ event: { seq: 6, type: 'turn/start', time: 1 } }])
  assert.equal(sandbox.state().awaitingTurnSeq, null, 'the seq judgement consumed the wait')
  assert.equal(sandbox.state().agentRunning, true, 'and the turn is running because it says so')
  assert.ok(sandbox.calls.some((call) => call[0] === 'clear'), 'the fallback timer is cancelled with it')
  sandbox.update([{ event: { seq: 7, type: 'turn/end', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, false, 'turn/end ends the turn without any clock')
})

test('M6 a turn boundary at or below the watermark does not end the wait', () => {
  const sandbox = buildRunningSandbox()
  sandbox.arm(10)
  sandbox.update([{ event: { seq: 3, type: 'turn/start' } }])
  assert.notEqual(sandbox.state().awaitingTurnSeq, null, 'an older turn/start is not the answer to this send')
  assert.equal(sandbox.state().agentRunning, true)
})

test('M6 an unreachable judgement still clears, within the 8-10s band', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const bound = Number((js.match(/AWAITING_TURN_MAX_MS=(\d+)/) || [])[1])
  assert.ok(bound >= 8000 && bound <= 10000, 'the unconditional fallback is bounded by the card')
  const sandbox = buildRunningSandbox()
  sandbox.arm(4)
  assert.ok(sandbox.calls.some((call) => call[0] === 'timeout' && call[1] === bound), 'arming starts the watchdog')
  sandbox.expire()
  const after = sandbox.state()
  assert.equal(after.awaitingTurnSeq, null, 'the watchdog clears the wait')
  assert.equal(after.agentRunning, false, 'and the thinking status with it')
  assert.equal(after.lastHistoryKey, '', 'so the next poll repaints instead of skipping it')
  assert.ok(sandbox.calls.some((call) => call[0] === 'status'), 'the status node comes off screen')
  assert.ok(sandbox.calls.some((call) => call[0] === 'prompt'), 'and the send/cancel pair is put back')
  assert.ok(sandbox.calls.some((call) => call[0] === 'poll'), 'the poll is re-armed at the idle rate')
})

// ------------------------------------------------------- BUG1 the run state is monotonic

test('BUG1 trimming the event window cannot end a turn that is still open', () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, true, 'the turn opens with its own boundary in the window')
  // This is the regression: the window has since dropped everything but chunks, so a
  // re-scan of it can no longer see the turn/start, and the status used to vanish.
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, true, 'a window without its turn/start still says running')
  assert.equal(sandbox.state().turnRunningSeq, 10, 'the high-water mark keeps the newest boundary it saw')
  sandbox.update([{ event: { seq: 40, type: 'turn/end', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, false, 'the turn ends when its own boundary arrives')
})

test('BUG1 an out-of-order older boundary never rewinds the turn', () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 40, type: 'turn/end', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, false, 'the newest boundary closed the turn')
  sandbox.update([{ event: { seq: 12, type: 'turn/end', time: 1 } }])
  sandbox.update([{ event: { seq: 13, type: 'turn/start', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, false, 'a replayed older boundary is ignored')
  assert.equal(sandbox.state().turnRunningSeq, 40, 'the mark only moves forward')
  sandbox.update([{ event: { seq: 41, type: 'turn/start', time: 1 } }])
  assert.equal(sandbox.state().agentRunning, true, 'a strictly newer boundary still opens the next turn')
})

test('BUG1 the run state reads a high-water mark, not the visible window', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const update = betweenA3('function updateRunning(events)', 'function todoProgress(', js)
  assert.ok(update.includes('noteTurnBoundary(entry)'), 'every boundary feeds the high-water mark')
  assert.ok(
    /agentRunning=turnRunningOpen\|\|awaitingTurnSeq!==null/.test(update),
    'the run state reads the mark and the wait instead of re-scanning the window'
  )
  const mark = betweenA3('function noteTurnBoundary(entry)', 'function updateRunning(events)', js)
  assert.ok(mark.includes('if(seq<turnRunningSeq)return'), 'an older boundary never rewinds the mark')
  assert.ok(mark.includes("turnRunningOpen=type==='turn/start'"), 'the open flag follows the newest boundary')
  const watchdog = betweenA3('function expireAwaitingTurn()', 'function noteTurnBoundary(entry)', js)
  assert.ok(watchdog.includes('turnRunningSeq=-1'), 'the watchdog resets the mark with the wait')
  assert.ok(watchdog.includes('turnRunningOpen=false'), 'and closes it')
})

// ------------------------------------------------------------- WD the run watchdog

// The consult is a promise round trip, so a test that wants the verdict has to let it land.
async function settleConsult() {
  await new Promise((resolve) => setImmediate(resolve))
}

test('WD1 an idle log consults the host, and only a host that says "not running" retires it', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  assert.equal(sandbox.state().turnRunningOpen, true, 'the log is still moving, so the turn is still open')
  sandbox.calls.length = 0
  sandbox.expireTurn()
  const during = sandbox.state()
  assert.equal(during.turnRunningOpen, true, 'silence alone does not close the turn — the stop button stays up while the host is asked')
  assert.equal(during.agentRunning, true, 'and nothing flickers during the round trip')
  sandbox.setRows('s1', false)
  await settleConsult()
  const after = sandbox.state()
  assert.equal(after.turnRunningOpen, false, 'a host that says nothing is running closes the turn instead of pinning the thinking status')
  assert.equal(after.agentRunning, false, 'and the status itself leaves with it')
  assert.equal(after.turnRunningSeq, 35, 'the mark is raised to the newest seq the log ever showed')
  assert.equal(after.lastHistoryKey, '', 'so the next poll repaints instead of skipping it')
  assert.ok(sandbox.calls.some((call) => call[0] === 'rpc' && call[1] === 'session.list'), 'the verdict comes from the host row, not the silent log')
  assert.ok(sandbox.calls.some((call) => call[0] === 'status'), 'the status node comes off screen')
  assert.ok(sandbox.calls.some((call) => call[0] === 'prompt'), 'and the send/cancel pair is put back')
  assert.ok(sandbox.calls.some((call) => call[0] === 'poll'), 'the poll is re-armed at the idle rate')
})

test('M6c a steer that joins an open turn keeps the run and the elapsed clock', () => {
  // 2026-10-22: the reader typed into a turn that was already running three times in
  // one turn (session-7ad97a26 turn 6). Each steer arms this watchdog, no new
  // turn/start ever arrives, so it expired 9s later on a turn that was still going —
  // the wipe restarted the elapsed counter (1m04s upstairs, then 23s downstairs) and
  // dropped the stop button. A steer is not a dead turn.
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, time: 1, type: 'turn/start', data: { turn: 6 } } }])
  assert.equal(sandbox.state().turnRunningOpen, true, 'the turn is open')
  assert.equal(sandbox.clock().turnElapsedTurn, '6', 'the turn key is anchored on the turn/start stamp')
  sandbox.arm(11)
  sandbox.expire()
  assert.equal(sandbox.state().awaitingTurnSeq, null, 'the steer wait is still retired')
  assert.equal(sandbox.state().turnRunningOpen, true, 'the turn it joined is untouched')
  assert.equal(sandbox.state().agentRunning, true, 'so the status row stays on screen')
  assert.equal(sandbox.clock().turnElapsedTurn, '6', 'and the turn key is never restarted by a steer')
})

test('WD1b the host still running keeps the turn open — the stop button survives a quiet minute', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  sandbox.calls.length = 0
  sandbox.setRows('s1', true)
  sandbox.expireTurn()
  await settleConsult()
  const after = sandbox.state()
  assert.equal(after.turnRunningOpen, true, 'a long tool call that goes quiet is not a finished turn')
  assert.equal(after.agentRunning, true, 'so the phone can still stop it')
  assert.equal(after.turnRunningConfirming, false, 'the consult is closed, so the next bound can ask again')
  assert.ok(!sandbox.calls.some((call) => call[0] === 'prompt'), 'no repaint of the send/cancel pair')
  assert.ok(sandbox.calls.some((call) => call[0] === 'poll'), 'and the log is polled again')
})

test('WD1c a busy subagent counts as the host still working', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.calls.length = 0
  // The child row itself is filtered out of the phone list; the bridge marks the parent
  // with descendantRunning, which is the whole reason a parent turn can look idle.
  sandbox.setRows('s1', false, true)
  sandbox.expireTurn()
  await settleConsult()
  assert.equal(sandbox.state().turnRunningOpen, true, 'work running under this session is still this session working')
})

test('WD1d a consult the bridge cannot answer still retires — a dead link must not pin the status forever', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.calls.length = 0
  sandbox.setHostError(true)
  sandbox.expireTurn()
  await settleConsult()
  const after = sandbox.state()
  assert.equal(after.turnRunningOpen, false, 'the failure path falls back to the old retirement')
  assert.equal(after.agentRunning, false, 'and the send box comes back')
  assert.equal(after.turnRunningConfirming, false, 'the consult flag is cleared on the failure path too')
})

test('WD1e one consult at a time, and fresh progress outranks a stale answer', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.calls.length = 0
  sandbox.setRows('s1', false)
  sandbox.expireTurn()
  sandbox.expireTurn()
  assert.equal(sandbox.calls.filter((call) => call[0] === 'rpc').length, 1, 'a second bound while the first is in flight asks nobody twice')
  // The log wakes up with a newer event before the host answers. The answer describes the
  // old silence, so it must not retire the turn the log has already re-opened evidence for.
  sandbox.update([{ event: { seq: 40, type: 'assistant/chunk' } }])
  await settleConsult()
  const after = sandbox.state()
  assert.equal(after.turnRunningOpen, true, 'progress seen during the consult voids the verdict')
  assert.equal(after.agentRunning, true, 'and the stop button stays')
  assert.ok(after.turnRunningTimer !== null, 'the watch is re-armed for the next bound')
})

test('WD2 the raised mark is sticky: a replayed window cannot reopen the turn', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  sandbox.expireTurn()
  await settleConsult()
  // The same window as before, replayed by the history poll. Its turn/start now sits
  // below the mark the expiry left behind, so it is not a new turn and must not count.
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  assert.equal(sandbox.state().turnRunningOpen, false, 'a replayed turn/start below the mark changes nothing')
  assert.equal(sandbox.state().agentRunning, false, 'so the status does not come back on the replay')
  sandbox.update([{ event: { seq: 41, type: 'turn/start' } }])
  assert.equal(sandbox.state().agentRunning, true, 'a strictly newer boundary still opens the next turn')
})

test('WD3 the clock only restarts on real progress, never on a repeated seq', () => {
  const sandbox = buildRunningSandbox()
  sandbox.arm(20)
  sandbox.update([{ event: { seq: 21, type: 'turn/start' } }])
  assert.ok(
    sandbox.calls.some((call) => call[0] === 'timeout' && call[1] === sandbox.idle),
    'a wait that ends on a real boundary hands the turn over to the idle bound'
  )
  assert.equal(sandbox.state().awaitingTurnSeq, null, 'and the wait itself is consumed')
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  assert.ok(sandbox.calls.some((call) => call[0] === 'clear'), 'progress restarts the clock')
  assert.ok(sandbox.calls.some((call) => call[0] === 'timeout' && call[1] === sandbox.idle), 'and arms it again')
  sandbox.calls.length = 0
  sandbox.update([{ event: { seq: 35, type: 'assistant/chunk' } }])
  assert.ok(!sandbox.calls.some((call) => call[0] === 'timeout'), 'the same seq is not progress')
  assert.ok(!sandbox.calls.some((call) => call[0] === 'clear'), 'and it does not touch the clock either')
})

test('WD4 the watch stays off while a wait or a question owns the turn', () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 50, type: 'turn/start' } }])
  sandbox.calls.length = 0
  sandbox.setQuestion('do it?')
  sandbox.update([{ event: { seq: 51, type: 'assistant/chunk' } }])
  assert.ok(
    !sandbox.calls.some((call) => call[0] === 'timeout' && call[1] === sandbox.idle),
    'a turn parked on an open question is not an idle turn'
  )
  assert.equal(sandbox.state().turnRunningOpen, true, 'and the turn stays open while the question is up')
  sandbox.setQuestion(null)
  sandbox.update([{ event: { seq: 52, type: 'assistant/chunk' } }])
  assert.ok(
    sandbox.calls.some((call) => call[0] === 'timeout' && call[1] === sandbox.idle),
    'answering the question hands the turn back to the watch'
  )
  // The other gate: a wait this phone started is still on its own clock, so a stale
  // boundary that arrives under it cannot be read as this turn having gone idle.
  sandbox.arm(60)
  sandbox.update([{ event: { seq: 61, type: 'turn/start' } }])
  sandbox.arm(70)
  sandbox.calls.length = 0
  sandbox.update([{ event: { seq: 5, type: 'turn/end' } }])
  assert.ok(
    !sandbox.calls.some((call) => call[0] === 'timeout'),
    'a boundary below the watermark of an unsettled wait is not an idle turn'
  )
})

test('WD5 a question that owns the turn keeps the status up, and the bound keeps watching', async () => {
  const sandbox = buildRunningSandbox()
  sandbox.update([{ event: { seq: 10, type: 'turn/start' } }])
  sandbox.calls.length = 0
  sandbox.setQuestion('do it?')
  sandbox.expireTurn()
  const held = sandbox.state()
  assert.equal(held.turnRunningOpen, true, 'a question that owns the turn is not an idle turn, so the thinking status stays up')
  assert.equal(held.agentRunning, true, 'and the run status stays with it')
  assert.ok(held.turnRunningTimer !== null, 'the watch is re-armed rather than dropped, so the mark stays bounded')
  assert.ok(!sandbox.calls.some((call) => call[0] === 'rpc'), 'a question owns the turn, so there is nothing to ask the host about')
  // The other half of the same promise: holding the mark must not mean holding it
  // forever. Once the question is answered and no fresh event re-arms the watch,
  // the very next bound still retires the idle turn — through the host consult.
  sandbox.calls.length = 0
  sandbox.setQuestion(null)
  sandbox.expireTurn()
  await settleConsult()
  const closed = sandbox.state()
  assert.equal(closed.turnRunningOpen, false, 'an answered question hands the turn back to the bound')
  assert.equal(closed.agentRunning, false, 'so nothing is left pinned')
})

// ------------------------------------------------------------------ M17 the echo

test('M17 an older message with the same text never retires a fresh echo', () => {
  const sandbox = buildSandbox()
  // Sent from an empty buffer: the watermark is -1, so every earlier turn looks
  // like a candidate. Repeating "继续" is the case that hit this daily.
  sandbox.setStream([userEvent(2, '继续'), chunkEvent(3, 1, 1, '回答一'), userEvent(4, '继续')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: -1 }])
  const rendered = sandbox.render()
  assert.equal(rendered.filter((message) => message.optimistic).length, 1, 'the echo is still on screen')
})

test('M17 two same-text candidates cannot single out the echo either', () => {
  const sandbox = buildSandbox()
  sandbox.setStream([userEvent(2, '继续'), userEvent(3, '继续')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: -1 }])
  assert.equal(sandbox.render().filter((message) => message.optimistic).length, 1, 'the AC-M17 shape verbatim')
})

test('M17 an ambiguous candidate set above a real watermark keeps the echo too', () => {
  const sandbox = buildSandbox()
  sandbox.setStream([userEvent(1, '第一条'), userEvent(5, '继续'), userEvent(6, '继续')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: 1 }])
  assert.equal(sandbox.render().filter((message) => message.optimistic).length, 1, 'two copies after the watermark is not proof of one')
})

test('M17 the first message of a session still retires on its durable copy', () => {
  const sandbox = buildSandbox()
  // The watermark here is -1 because the buffer was empty at send time — which is
  // also true for the very first prompt of a brand new chat. Retiring nothing in
  // that case would leave every new conversation showing its first message twice,
  // so the send records how many copies of that text were already on screen.
  sandbox.setStream([userEvent(0, '你好'), chunkEvent(1, 1, 1, '回答')])
  sandbox.setOptimistic([{ id: 'o1', text: '你好', summary: '', afterSeq: -1, sameTextAtSend: 0 }])
  const rendered = sandbox.render()
  assert.equal(rendered.filter((message) => message.optimistic).length, 0, 'the durable copy replaces the echo')
  assert.deepEqual(rendered.map((message) => message.blocks.map((block) => block.text).join('|')), ['你好', '回答'])
})

test('M17 the watermark advances, so a kept echo still retires when its copy lands', () => {
  const sandbox = buildSandbox()
  // Paint one: the reveal brings two older copies of the same text and no copy of
  // this send. The echo must survive that.
  sandbox.setStream([userEvent(2, '继续'), userEvent(4, '继续')])
  sandbox.setOptimistic([{ id: 'o1', text: '继续', summary: '', afterSeq: -1 }])
  assert.equal(sandbox.render().filter((message) => message.optimistic).length, 1, 'nothing newer than the watermark yet')
  // Paint two: the host appends this send's own durable copy, newer than anything
  // the phone has seen. Without an advancing watermark the echo would sit there as
  // a duplicate bubble for the rest of the visit — measured on the real page.
  sandbox.setStream([userEvent(2, '继续'), userEvent(4, '继续'), userEvent(11, '继续')])
  const second = sandbox.render()
  assert.equal(second.filter((message) => message.optimistic).length, 0, 'the strictly newer copy retires it')
  assert.deepEqual(
    second.map((message) => message.blocks.map((block) => block.text).join('|')),
    ['继续', '继续', '继续'],
  )
})

test('M17 the send records what retirement needs', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const send = betweenA3('async function send()', 'function formatBytes(n)', js)
  assert.ok(send.includes('sameTextAtSend=currentTranscript().reduce('), 'the same-text count is taken at send time')
  // 2026-10-19 BUG-3: the queued flag rides along with the retirement record, so
  // the literal moved from `sameTextAtSend,afterSeq}` to
  // `sameTextAtSend,afterSeq,queued:agentRunning}`. Pin the fields by name, not
  // by the closing brace — otherwise every new field turns this red.
  assert.ok(send.includes('sameTextAtSend,afterSeq'), 'and travels with the echo')
  const echo = betweenA3('function messagesWithOptimistic(durable)', 'function latestEventSeq()', js)
  // 2026-10-20 shape-aware retirement: the gate now carries the candidate count
  // AND the shape fingerprint, and the watermark it compares against is read from
  // the item before this paint moves it up. Pin the *rule* (narrow single
  // candidate, shape-aware, watermark read before it advances) rather than the
  // old dense expression, or every refactor of the predicate turns this red.
  assert.ok(echo.includes('matches===1&&(item.afterSeq>=0||item.sameTextAtSend===0)'), 'retirement is the narrow rule, not the first match')
  assert.ok(echo.includes('promptShape(item)'), 'and it only retires a send of the same shape')
  assert.ok(echo.includes('if(seq>(item.afterSeq??-1))matches+=1'), 'the gate reads the watermark as it was before this paint')
  assert.ok(echo.includes('item.afterSeq=newest'), 'and the watermark then moves up to what the phone has seen')
  assert.ok(!echo.includes('!durable.some('), 'and the "any match wins" filter is gone')
})

// ----------------------------------------------------- K-3 / J-1 the older window

function buildPullSandbox(opts) {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const source = 'async ' + extractFunction(js, 'loadOlder')
  // 2026-10-24 甲方案（增量插入）：loadOlder 现在先取一份旧行 key 清单，画的时候优先
  // 把新增行插到顶部，失败才退回整屏重画。沙箱里一行都画不出来，于是 paintOlder
  // 必然退回 paintMessages。两条路各留一个计数器、其余依赖补成空壳，缺一个就是
  // ReferenceError 而不是一条可读的断言失败。
  const keySource = extractFunction(js, 'olderKey')
  const olderSource = extractFunction(js, 'paintOlder')
  return new Function('opts', `
    let olderRunBusy=false,olderHasMore=${String(opts.olderHasMore ?? false)},activeSession='s1',subagentView=null,streamTrimmed=false
    let streamEvents=[],olderEvents=[]
    const calls=[]
    function transcriptHasContent(){return Boolean(streamEvents.length||olderEvents.length)}
    function windowEvents(){return []}
    function olderUserCount(){return 0}
    function renderOlderButton(){calls.push('row');if(opts.throwOnRow)throw new Error('the older row cannot be drawn')}
    async function fetchOlderPage(){calls.push('page');return opts.pageReturnsTrue===true}
    async function ensureTranscriptFilled(){calls.push('fill')}
    function showError(){calls.push('error')}
    let transcriptAnchor=null,skipAnchorOnce=false
    function readTranscriptAnchor(){return null}
    function restoreTranscriptAnchor(){return false}
    function visibleMessages(list){return list}
    function messagesWithOptimistic(list){return list}
    const paintBox={scrollHeight:0,scrollTop:0,clientWidth:0,querySelectorAll(){return []}}
    const $=()=>paintBox
    function paintMessages(){calls.push('paint')}
    function paintEarlierFeed(){}
    function settleOlderShift(){calls.push('settle')}
    function programmaticScroll(){}
    function renderMessage(){return ''}
    ${keySource}
    ${olderSource}
    ${source}
    return { run: loadOlder, calls, state: () => ({ olderRunBusy }) }
  `)(opts)
}

function buildPageFetchSandbox(opts) {
  const js = mobilePageAssets({ locale: 'zh' }).js
  // R14-4 把「取一页」收敛成共享的 olderPage()，fetchOlderPage 只负责合并与重画。
  // 沙箱要跑真 fetchOlderPage，就必须把那份共享实现一并带进来，否则它抛
  // ReferenceError 被 catch 吞掉，测试只会看到「没取到」而不是一条可读的断言失败。
  const pageSource = extractFunction(js, 'olderPage')
  const source = 'async ' + extractFunction(js, 'fetchOlderPage')
  return new Function('opts', `
    let olderBusy=false,olderHasMore=${String(opts.olderHasMore ?? false)},olderExhausted=false,activeSession='s1',subagentView=null,streamTrimmed=false
    let streamEvents=[],olderEvents=[]
    const calls=[],rpcCalls=[]
    const box={scrollHeight:120,clientHeight:80,scrollTop:0,insertAdjacentHTML(){},querySelector(){return null}}
    const $=()=>box
    function transcriptHasContent(){return Boolean(streamEvents.length||olderEvents.length)}
    function oldestEventSeq(){return -1}
    function renderOlderButton(){calls.push('row');if(opts.throwOnRow)throw new Error('the older row cannot be drawn')}
    function windowEvents(){return []}
    function mergeEntries(list){return list}
    function visibleMessages(){return []}
    function messagesWithOptimistic(list){return list}
    function paintMessages(){}
    function paintEarlierFeed(){}
    function showError(){calls.push('error')}
    let transcriptAnchor=null,skipAnchorOnce=false
    function readTranscriptAnchor(){return null}
    function restoreTranscriptAnchor(){return false}
    // the pull re-aims the anchor once the page lands (older rows swap their 120px
    // estimate for real height); the sandbox paints nothing, so it is a no-op
    function settleOlderShift(){}
    async function rpc(method,payload){rpcCalls.push({method,payload});return {events:[],hasMore:false}}
    ${pageSource}
    ${source}
    return { run: fetchOlderPage, calls, rpcCalls, state: () => ({ olderBusy, olderHasMore, olderExhausted }) }
  `)(opts)
}

function buildRowSandbox(state) {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const body = ['olderButtonHtml', 'transcriptHasContent'].map((name) => extractFunction(js, name)).join('\n')
  return new Function('L', `
    const esc=v=>String(v==null?'':v)
    let activeSession='s1',olderHasMore=${String(state.olderHasMore ?? false)},olderBusy=false,olderRunBusy=false,olderExhausted=${String(state.olderExhausted ?? false)},earlierCursor=null,earlierDone=false,streamTrimmed=false
    let streamEvents=${JSON.stringify(state.streamEvents ?? [])},olderEvents=${JSON.stringify(state.olderEvents ?? [])}
    ${body}
    return olderButtonHtml
  `)(pageLabels('zh'))
}

test('K-3 a broken older row still releases the pull lock, and the page lock with it', async () => {
  const pull = buildPullSandbox({ throwOnRow: true })
  await assert.rejects(() => pull.run(), 'the failure still reaches the caller')
  assert.equal(pull.state().olderRunBusy, false, 'but the lock is not left pinned — that disabled every later pull for the visit')
  assert.deepEqual(pull.calls, ['row', 'fill', 'row', 'error'], 'released, refilled, then reported')

  const page = buildPageFetchSandbox({ throwOnRow: true, olderHasMore: true })
  assert.equal(await page.run(), false, 'its own catch reports the failure')
  assert.equal(page.state().olderBusy, false, 'so the row cannot stay stuck in its busy shape')
})

test('K-3 both locks are taken inside the try, so a throw before the first await cannot strand them', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const pull = betweenA3('async function loadOlder()', 'function syncTurnStatus()', js)
  assert.ok(pull.indexOf('olderRunBusy=true') > pull.indexOf('try{'), 'the lock is acquired after the try opens')
  assert.ok(pull.indexOf('olderRunBusy=false') < pull.indexOf('renderOlderButton()', pull.indexOf('olderRunBusy=false')), 'and released before the row is refreshed')
  assert.ok(pull.includes('olderRunBusy=false;void ensureTranscriptFilled();try{renderOlderButton()}'), 'the release comes first, then anything that can still throw')
  assert.ok(pull.indexOf('olderRunBusy=false') > pull.indexOf('finally{'), 'and it is the finally that does it, not the happy path')
  const page = betweenA3('async function fetchOlderPage()', 'async function loadOlder()', js)
  assert.ok(page.indexOf('olderBusy=true') > page.indexOf('try{'), 'same for the single-page pull')
  assert.ok(page.includes('finally{olderBusy=false;try{renderOlderButton()}catch'), 'and its refresh cannot outlive the release')
})

test('J-1 with nothing painted, all three ways to reach older messages get a page', async () => {
  // The button, the automatic fill and the drag gesture all funnel into these two
  // functions, whose first line still demanded olderHasMore — so an empty
  // transcript could enter every path and fetch nothing.
  const page = buildPageFetchSandbox({ olderHasMore: false })
  assert.equal(await page.run(), true, 'the pull runs and reports a page')
  assert.deepEqual(page.rpcCalls, [{ method: 'session.history', payload: { sessionId: 's1', maxMessages: 30 } }], 'the head page, with no beforeSeq')

  const pull = buildPullSandbox({ olderHasMore: false })
  assert.equal(await pull.run(), false, 'no earlier user message came in, so the multi-page pull stops')
  assert.ok(pull.calls.includes('page'), 'but it did reach the page fetch')

  const html = buildRowSandbox({ olderHasMore: false })()
  assert.match(html, /data-older="1"/, 'the row is there')
  assert.ok(!html.includes('disabled'), 'and it is tappable while nothing is painted')
  assert.ok(html.includes(pageLabels('zh').olderMore), 'promising more messages, not the start of the conversation')

  const js = mobilePageAssets({ locale: 'zh' }).js
  const gesture = betweenA3("box.addEventListener('touchstart'", "box.addEventListener('touchmove'", js)
  assert.ok(gesture.includes('if(!olderHasMore&&!olderEvents.length&&transcriptHasContent())return'), 'the drag opens on the same condition as the row')
})

test('J-1 an exhausted conversation with pages already pulled goes back to being inert', () => {
  const html = buildRowSandbox({ olderHasMore: false, streamEvents: [{ event: { seq: 4 } }], olderEvents: [{ event: { seq: 1 } }] })()
  assert.ok(html.includes('disabled'), 'nothing older is left to ask for')
  assert.ok(html.includes(pageLabels('zh').olderStart), 'and the row says so')
})

// The other ending, which used to borrow the promise above: the host refused an
// older page and nothing was ever painted, so there is no first message to be at
// and no tap left to make. Saying "load more" here was the dead button.
test('J-1 a refused page over an empty transcript says there is nothing more, not more', () => {
  const html = buildRowSandbox({ olderHasMore: false, olderExhausted: true })()
  assert.match(html, /data-older="1"/, 'the row still reports itself')
  assert.ok(html.includes('disabled'), 'and it is not a tappable promise any more')
  assert.ok(html.includes(pageLabels('zh').olderExhausted), 'it says nothing more, in its own words')
  assert.ok(!html.includes(pageLabels('zh').olderMore), 'and never the wording that promised more')
  assert.ok(!html.includes(pageLabels('zh').olderStart), 'nor a start of a conversation nothing was painted of')
})

test('J-1 every layer of the pull agrees on the same emptiness test', () => {
  const js = mobilePageAssets({ locale: 'zh' }).js
  const gates = [
    ['the row hides only over real content', 'if(!olderHasMore&&!olderEvents.length&&transcriptHasContent()&&!earlierMore&&!streamTrimmed)return\'\''],
    ['the fill loop obeys it', 'if(olderHasMore||!transcriptHasContent())return{more:olderHasMore&&await fetchOlderPage()}'],
    ['the page fetch obeys it', 'if(olderBusy||!activeSession||streamTrimmed||(!olderHasMore&&transcriptHasContent()))return false'],
    ['the multi-page pull obeys it', 'if(olderRunBusy||!activeSession||(!olderHasMore&&transcriptHasContent()))return false'],
  ]
  for (const [why, gate] of gates) assert.ok(js.includes(gate), `${why}: ${gate}`)
  assert.equal(js.split('if(!olderHasMore&&!olderEvents.length&&transcriptHasContent())return').length - 1, 1, 'the drag gesture keeps the emptiness prefix')
  assert.ok(!js.includes('while(activeSession&&olderHasMore&&pages<8'), 'the pull loop no longer demands olderHasMore alone')
  assert.ok(!js.includes('if(olderBusy||!activeSession||!olderHasMore)return false'), 'the silent veto is gone from the page fetch')
  assert.ok(!js.includes('if(olderRunBusy||!activeSession||!olderHasMore)return false'), 'and from the multi-page pull')
})

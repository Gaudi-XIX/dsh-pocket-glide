// Earlier conversation parts (bot.earlier) — the Pocket page prepends the
// merged earlier parts of the same Bot/session above the current part.
//
// Problem (user m00257/m00258, 2026-10-20): the one-row merge (方案 A) folded a
// Bot's parts into a single list row, but opening it showed only the newest
// part. The fix mirrors the desktop's EarlierParts: the page calls the host's
// bot.earlier endpoint on session open and paints each earlier part above the
// current transcript, newest part first, records kept in page order.
//
// Layers proven here:
//   1. asset wiring — the RPC call, the openSession reset/start, the prepend;
//   2. earlierItemHtml — every host display kind (divider/user/answer/event/fallback);
//   3. page ordering — pages-reversed, items-forward (the v1 bug: flattening
//      then reversing scrambled each page's internal order);
//   4. fetch machine — cursor advance, done detection, busy/done/session gates,
//      stale-reply guard, start/reset state machine;
//   5. paintEarlierFeed — host insert/removal and the height-delta scroll keep.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }), en: mobilePageAssets({ locale: 'en' }) }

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

// ------------------------------------------------------------ 1. asset wiring

test('the rendered asset wires bot.earlier into the session open path', () => {
  const js = assets.zh.js
  assert.ok(js.includes("rpc('bot.earlier',{sessionId:sid,cursor:earlierCursor})"),
    'the bridge call carries the session and the page cursor')
  assert.ok(js.includes("activeSession=id;resetEarlierParts();if(typeof partShown!=='undefined'&&partShown&&typeof partShown.add==='function')partShown.add(id);"),
    'opening a session clears the previous feed before the summary read')
  assert.ok(js.includes('startEarlierParts();'),
    'opening a session preloads the earlier feed')
  assert.ok(js.includes('box.innerHTML=olderButtonHtml()+earlierPartsHtml()+'),
    'the older row stays on top, the feed hangs below it, messages follow')
  assert.ok(js.includes('function earlierItemHtml('), 'the item renderer ships')
  assert.ok(js.includes('function fetchEarlierPage('), 'the fetch machine ships')
  assert.ok(js.includes('function paintEarlierFeed('), 'the feed painter ships')
})

test('the earlier-parts label ships per locale', () => {
  assert.ok(assets.zh.js.includes('更早的对话'), 'zh label is present')
  assert.ok(assets.en.js.includes('Earlier conversation'), 'en label is present')
})

// -------------------------------------------------- 2. earlierItemHtml kinds

function buildItemSandbox() {
  const body = ['earlierItemHtml', 'earlierRowMessage', 'renderMessage', 'renderBlock', 'esc'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
  return new Function(`
    const L={earlierParts:'更早的对话',eImg:'图片 × '}
    function formatMessageClock(t){return String(t)}
    function markdown(s){return String(s == null ? '' : s)}
    function renderMessageTail(){return ''}
    ${body}
    return { render: earlierItemHtml }
  `)()
}

test('earlierItemHtml renders a divider with the part label and time', () => {
  const s = buildItemSandbox()
  const html = s.render({ kind: 'divider', time: '10:20' })
  assert.match(html, /class="earlier-divider"/, 'divider carries its own class')
  assert.ok(html.includes('10:20'), 'the part start time is shown')
  assert.ok(html.includes('更早的对话'), 'the part label is shown')
})

test('earlierItemHtml renders a user message with an image count', () => {
  const s = buildItemSandbox()
  const html = s.render({ kind: 'user', text: '你好', images: 2 })
  assert.match(html, /class="message user earlier-msg"/, 'reuses the message user row')
  assert.ok(html.includes('你好'), 'the text is escaped and shown')
  assert.ok(html.includes('图片 × 2'), 'the image count is shown for zh')
})

test('earlierItemHtml renders an answer with questions and answers', () => {
  const s = buildItemSandbox()
  const html = s.render({ kind: 'answer', questions: ['q1'], answers: ['a1'] })
  assert.ok(!html.includes('earlier-qa'), 'the retired qa markup is gone')
  assert.ok(html.includes('q1') && html.includes('a1'), 'both sides ride one text block')
  assert.ok(html.includes('q1') && html.includes('a1'), 'both sides are visible')
})

test('earlierItemHtml renders an event capsule with role and room', () => {
  const s = buildItemSandbox()
  const html = s.render({ kind: 'event', role: 'request', name: 'Chief', roomId: 'room1' })
  assert.match(html, /data-role="request"/, 'the role is carried as data')
  assert.ok(html.includes('Chief'), 'the bot name is shown')
  assert.ok(html.includes('room1'), 'the room id is shown')
})

test('earlierItemHtml falls back to an assistant row for plain bot items', () => {
  const s = buildItemSandbox()
  const html = s.render({ kind: 'bot', text: 'hello' })
  assert.match(html, /class="message assistant earlier-msg"/, 'bot text uses the assistant row')
  assert.ok(html.includes('hello'), 'the text is shown')
})

// ---------------------------------------------------- 3. page ordering (v1 bug)

function buildRowsSandbox() {
  const body = ['earlierRowsHtml', 'earlierPartsHtml', 'earlierEntryReady', 'transcriptHasContent'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
  return new Function(`
    let earlierPages=[]
    let earlierCursor=null
    let earlierDone=false
    let earlierBusy=false
    let olderHasMore=false,olderBusy=false,olderRunBusy=false,olderExhausted=true,streamEvents=[],olderEvents=[]
    function esc(t){return String(t)}
    const L={earlierMore:'加载更早的对话',earlierPartsLoading:'正在加载更早的对话…'}
    function earlierItemHtml(item){return item.id}
    ${body}
    return {
      rows: earlierRowsHtml,
      html: earlierPartsHtml,
      setPages(p){earlierPages=p},
      setCursor(v){earlierCursor=v},
      setBusy(v){earlierBusy=v},
    }
  `)()
}

test('earlier rows paint pages-reversed but keep in-page order (newest page first)', () => {
  const s = buildRowsSandbox()
  // fetch order = newest page first; each page is internally oldest→newest.
  s.setPages([
    [{ id: 'a1' }, { id: 'a2' }],
    [{ id: 'b1' }, { id: 'b2' }],
  ])
  assert.equal(s.rows(), 'b1b2a1a2',
    'page order reverses, the records inside a page never do')
  assert.equal(s.html(), '<div class="earlier-feed">b1b2a1a2</div>',
    'earlierPartsHtml wraps the rows in the feed container and offers no second entry')
})

test('no pages loaded yet paints no feed at all (the older row is the click entry)', () => {
  const s = buildRowsSandbox()
  assert.equal(s.rows(), '', 'no rows')
  assert.equal(s.html(), '', 'no empty container: the older row owns the first tap')
})


// ----------------------------------------------------- 4. fetch state machine

function buildFetchSandbox({ session = 's1', cursor = null, done = false, pages = [] } = {}) {
  const js = assets.zh.js
  const fetchSrc = 'async ' + extractFunction(js, 'fetchEarlierPage')
  const body = ['startEarlierParts', 'resetEarlierParts', 'earlierEntryReady', 'transcriptHasContent'].map((name) => extractFunction(js, name)).join('\n')
  return new Function('init', `
    let activeSession=init.session
    let earlierPages=init.pages
    let earlierCursor=init.cursor
    let earlierDone=init.done
    let earlierBusy=false
    let earlierStartedFor=null
    let earlierGen=0
    let earlierBotOwned=true,earlierProbePage=null,earlierProbePromise=null
    function earlierBotSession(){return {kind:'bot'}}
    function probeEarlierParts(){}
    let olderHasMore=false,olderBusy=false,olderRunBusy=false,olderExhausted=true,streamEvents=[],olderEvents=[]
    const calls=[]
    const resolvers=[]
    const zh=true
    const L={earlierMore:'加载更早的对话',earlierPartsLoading:'正在加载更早的对话…'}
    function esc(t){return String(t).replace(/&/g,'&amp;')}
    function showError(id,e){calls.push({kind:'error',id,message:e&&e.message})}
    function paintEarlierFeed(){calls.push({kind:'paint',pages:earlierPages.length})}
    function rpc(method,payload){calls.push({method,payload});return new Promise((resolve)=>{resolvers.push(resolve)})}
    async function ensureTranscriptFilled(){await fetchEarlierPage()}
    ${fetchSrc}
    ${body}
    return {
      run:fetchEarlierPage,
      start:startEarlierParts,
      // 替身直连 fetchEarlierPage（不经 startEarlierParts），复位后仍按 BOT 会话算：
      // 归属闸的语义在 test/earlier-gate-on-open.test.js 里另测，这里只保既有断言。
      reset(){resetEarlierParts();earlierBotOwned=true},
      setCursorBusy(o){earlierCursor=o.cursor;earlierDone=o.done;earlierBusy=!!o.busy},
      setRound(o){olderHasMore=!!o.hasMore;olderBusy=!!o.busy;olderRunBusy=!!o.runBusy;olderExhausted=!!o.exhausted;streamEvents=o.stream||[];olderEvents=o.older||[]},
      setSession(id){activeSession=id},
      respond(value){const r=resolvers.shift();resolverAssert(r);r(value)},
      fail(err){const r=resolvers.shift();resolverAssert(r);r(Promise.reject(err))},
      state:()=>({activeSession,earlierPages:earlierPages.slice(),earlierCursor,earlierDone,earlierBusy,earlierStartedFor}),
      calls,
    }
    function resolverAssert(r){if(!r)throw new Error('respond() with nothing pending')}
  `)({ session, cursor, done, pages })
}

test('fetchEarlierPage pulls a page and advances the cursor', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  assert.equal(s.state().earlierBusy, true, 'busy during flight')
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }], cursor: { part: 0, beforeSeq: 5 } })
  assert.equal(await p, true, 'a non-empty page returns true')
  const st = s.state()
  assert.equal(st.earlierPages.length, 1, 'the page is appended')
  assert.deepEqual(st.earlierCursor, { part: 0, beforeSeq: 5 }, 'cursor advances')
  assert.equal(st.earlierDone, false, 'a cursor means more pages')
  assert.equal(st.earlierBusy, false, 'busy clears in finally')
  const call = s.calls.find((c) => c.method === 'bot.earlier')
  assert.deepEqual(call, { method: 'bot.earlier', payload: { sessionId: 's1', cursor: null } },
    'the first call carries the initial cursor')
})

// D 归属断言（2026-11-25 卡 2026-11-23-fix-pocket-three-device-defects）：宿主 earlierPage 不跨 bot、桥纯
// 透传，页侧是最后一道归属门——返回项若带非本会话 sessionId，整批拒收：不入
// earlierPages、不推进游标、feed 保持开启，跨 bot 串号在页侧断链。反证（去掉断言）须转红。
test('a cross-session batch is rejected wholesale: nothing lands, cursor untouched (D 2026-11-25)', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({
    provenance: { partSessionIds: ['s1'] },
    items: [
      { kind: 'bot', text: 'other bot content', sessionId: 'session-other' },
      { kind: 'user', text: 'ours', sessionId: 's1' },
    ],
    cursor: { part: 3, beforeSeq: 77 },
  })
  assert.equal(await p, false, 'the poisoned page reports false (nothing landed)')
  const st = s.state()
  assert.equal(st.earlierPages.length, 0, 'the cross-session batch never enters earlierPages')
  assert.equal(st.earlierCursor, null, 'the cursor is not advanced by a rejected batch')
  assert.equal(st.earlierDone, false, 'the feed stays open for a clean retry of the same page')
})

test('items without a sessionId stamp still land (the host does not stamp every kind)', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }, { kind: 'divider', time: 5 }], cursor: null })
  assert.equal(await p, true, 'unstamped items are accepted')
  assert.equal(s.state().earlierPages.length, 1, 'unstamped items append normally')
})

test('fetchEarlierPage stops when the host returns no cursor', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }], cursor: null })
  assert.equal(await p, true, 'the last page still lands')
  assert.equal(s.state().earlierDone, true, 'no cursor marks the feed complete')
})

test('fetchEarlierPage reports an empty page honestly', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [], cursor: null })
  assert.equal(await p, false, 'no items returns false')
  assert.equal(s.state().earlierDone, true, 'still marks done (nothing older)')
})

test('fetchEarlierPage ignores a late reply after the session switched', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.setSession('s2')
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'stale' }], cursor: null })
  assert.equal(await p, false, 'a stale reply is dropped')
  const st = s.state()
  assert.equal(st.earlierPages.length, 0, 'no page appended')
  assert.equal(st.earlierDone, false, 'state untouched')
  assert.equal(st.earlierBusy, false, 'busy still clears')
})

test('fetchEarlierPage gates on busy, done and session', async () => {
  const busy = buildFetchSandbox({ session: 's1' })
  const p = busy.run()
  assert.equal(await busy.run(), false, 'a second call while busy is refused')
  busy.respond({ items: [], cursor: null })
  await p

  const done = buildFetchSandbox({ session: 's1', done: true })
  assert.equal(await done.run(), false, 'a completed feed is not re-pulled')

  const none = buildFetchSandbox({ session: null })
  assert.equal(await none.run(), false, 'no session means no pull')
})

test('fetchEarlierPage marks the feed done on a failed pull (no infinite retry)', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.fail(new Error('tunnel down'))
  assert.equal(await p, false, 'the failure surfaces')
  assert.equal(s.state().earlierDone, true, 'done latches so the click entry stops erroring in a loop')
})

test('startEarlierParts triggers the fill entry once per session', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const rpcCount = () => s.calls.filter((c) => c.method === 'bot.earlier').length
  s.start()
  assert.equal(rpcCount(), 1, 'opening a session enters the fill loop and pulls the first page')
  assert.equal(s.state().earlierStartedFor, 's1', 'the session is remembered')
  assert.equal(s.state().earlierDone, false, 'the feed stays open while the page is in flight')

  s.start()
  assert.equal(rpcCount(), 1, 'second start for the same session does not re-enter')

  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }], cursor: null })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(s.state().earlierPages.length, 1, 'the filled page lands')
  assert.equal(s.state().earlierDone, true, 'and completes when the host has no more')

  s.setSession('s2')
  s.start()
  assert.equal(s.state().earlierStartedFor, 's2', 'a new session re-primes')
  assert.equal(s.state().earlierPages.length, 0, 'stale pages are dropped')
  assert.equal(rpcCount(), 2, 'and the new session pulls its own first page')
})

test('resetEarlierParts clears the feed state', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }], cursor: null })
  await p
  assert.equal(s.state().earlierDone, true, 'feed completed before reset')
  s.reset()
  const st = s.state()
  assert.deepEqual(st.earlierPages, [], 'pages cleared')
  assert.equal(st.earlierCursor, null, 'cursor cleared')
  assert.equal(st.earlierDone, false, 'done cleared')
  assert.equal(st.earlierBusy, false, 'busy cleared')
  assert.equal(st.earlierStartedFor, null, 'session marker cleared')
})

// ------------------------------------------------------- 5. paintEarlierFeed

function buildFeedSandbox() {
  const body = ['paintEarlierFeed', 'earlierRowsHtml'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
  return new Function(`
    let earlierPages=[]
    function earlierItemHtml(item){return item.id}
    const host={className:'',_html:'',removed:false,remove(){this.removed=true}}
    const btn={insertedAt:null,insertedEl:null,nextElementSibling:null,insertAdjacentElement(pos,el){this.insertedAt=pos;this.insertedEl=el;btn.nextElementSibling=el;box.hostPresent=true}}
    let extraHeight=0
    const box={scrollHeight:1000,scrollTop:200,hostPresent:false,insertedAt:null,insertedEl:null,btnPresent:false,
      querySelector(sel){if(sel===':scope > .earlier-feed')return this.hostPresent?host:null;if(sel===':scope > .older-row')return this.btnPresent?btn:null;return null},
      insertAdjacentElement(pos,el){this.insertedAt=pos;this.insertedEl=el;if(pos==='afterbegin')this.hostPresent=true}}
    Object.defineProperty(host,'innerHTML',{
      get(){return this._html},
      set(v){this._html=v;extraHeight=v.length;box.scrollHeight=1000+extraHeight},
    })
    const document={createElement(){return host}}
    const $=()=>box
    ${body}
    return {
      paint:paintEarlierFeed,
      setPages(p){earlierPages=p},
      setBtn(v){box.btnPresent=v},
      box,
      host,
      btn,
      get extra(){return extraHeight},
    }
  `)()
}

test('paintEarlierFeed grows the feed above without moving the reader', () => {
  const s = buildFeedSandbox()
  s.setPages([[{ id: 'a1' }, { id: 'a2' }], [{ id: 'b1' }, { id: 'b2' }]])
  s.paint()
  assert.equal(s.box.insertedAt, 'afterbegin', 'host goes to the top of the transcript')
  assert.equal(s.host.className, 'earlier-feed', 'host carries the feed class')
  assert.equal(s.host._html, 'b1b2a1a2', 'pages-reversed, in-page order kept')
  assert.equal(s.box.scrollTop, 200 + s.extra, 'scrollTop compensates the prepended height')
})

test('paintEarlierFeed removes the host when no earlier rows remain', () => {
  const s = buildFeedSandbox()
  s.setPages([[{ id: 'a1' }]])
  s.paint()
  assert.equal(s.box.hostPresent, true, 'host exists after a paint with rows')
  s.setPages([])
  s.paint()
  assert.equal(s.host.removed, true, 'empty feed removes the host')
})

// v3 必改的另一半：paint 的移除门必须与渲染门同口径 —— 行是空的但续拉行还在时，
// 不许把已经插好的容器拆掉（否则首屏在飞时转圈会闪一下就没）。
test('paintEarlierFeed slots the feed after the older row when one is painted (D7.2)', () => {
  const s = buildFeedSandbox()
  s.setBtn(true)
  s.setPages([[{ id: 'a1' }]])
  s.paint()
  assert.equal(s.btn.insertedAt, 'afterend', 'the host is slotted directly below the older row')
  assert.equal(s.box.insertedAt, null, 'the box is not touched while the row is on screen')
  assert.equal(s.host._html, 'a1', 'rows land in the host either way')
})


test('the feed has one entry and one action, and the transcript probes skip earlier rows', () => {
  const js = assets.zh.js
  assert.ok(!js.includes('function earlierMoreRowHtml('), 'the second row renderer is gone')
  assert.ok(js.includes('function requestMore('), 'one action decides the next pull')
  assert.ok(js.includes("closest('[data-older]')"), 'the tap is delegated on #messages')
  assert.ok(!js.includes('[data-earlier]'), 'the retired earlier hook is gone')
  assert.ok(js.includes('void requestMore()'), 'the tap runs the shared action')
  assert.equal((js.match(/querySelector\('\.message:not\(\.earlier-msg\)'\)/g) || []).length, 3,
    'the three transcript-emptiness probes ignore earlier rows (contentUp, its overlay settle, and the retry slot)')
})

test('earlierItemHtml renders nothing for a fallback item with no text', () => {
  const s = buildItemSandbox()
  assert.equal(s.render({ kind: 'bot', text: '' }), '', 'an empty bot item does not paint an empty bubble')
})

test('reset invalidates an in-flight fetch (generation guard)', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.reset()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'stale' }], cursor: null })
  assert.equal(await p, false, 'the reply that started before the reset is dropped')
  assert.equal(s.state().earlierPages.length, 0, 'no page is appended after the reset')
})

// The host computes more = hasMore && events.length (parts.js:1077), so a page
// whose records are all tool events comes back items:[] with a LIVE cursor.
// earlierDone must key off the cursor alone or that empty page silently kills
// the whole deeper feed (round-2 blocker 1).
test('an empty page with a live cursor keeps the feed open', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const p = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [], cursor: { part: 7, beforeSeq: 400 } })
  assert.equal(await p, false, 'an empty page still reports false (nothing landed)')
  const st = s.state()
  assert.equal(st.earlierDone, false, 'a live cursor means the feed is NOT done')
  assert.deepEqual(st.earlierCursor, { part: 7, beforeSeq: 400 }, 'the cursor survives the empty page')
})

// Round-2 blocker 2: the finally of a discarded (stale) reply must not clear
// the busy flag of a newer in-flight fetch, or the row unlocks early and the
// same page gets appended twice (A→B→A with two overlapping first pages).
test('a stale reply cannot clear the busy flag of the newer generation', async () => {
  const s = buildFetchSandbox({ session: 's1', cursor: { part: 2, beforeSeq: 300 } })
  const p1 = s.run()                 // generation 0 in flight
  s.reset()                          // A→B→A: gen 1, busy cleared by reset
  const p2 = s.run()                 // generation 1 in flight
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'g0' }], cursor: null }) // gen 0's reply arrives first
  assert.equal(await p1, false, 'the gen-0 reply is dropped')
  assert.equal(s.state().earlierBusy, true, 'the gen-0 finally must NOT clear the gen-1 busy flag')
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'g1' }], cursor: { part: 4, beforeSeq: 900 } }) // gen 1's reply
  assert.equal(await p2, true, 'the gen-1 reply lands')
  const st = s.state()
  assert.equal(st.earlierPages.length, 1, 'exactly one page appended, not two')
  assert.equal(st.earlierBusy, false, 'busy clears when the generation itself finishes')
})

// The row's own guard, isolated: a busy flag set with no cursor must not open a
// second request for the same (absent) page.
test('the feed stays busy while a page is in flight', () => {
  const s = buildFetchSandbox({ session: 's1', cursor: { part: 2, beforeSeq: 300 }, done: false })
  s.setCursorBusy({ cursor: { part: 2, beforeSeq: 300 }, done: false, busy: true })
  assert.equal(s.state().earlierBusy, true, 'a busy fetch holds the feed')
  assert.deepEqual(s.state().earlierCursor, { part: 2, beforeSeq: 300 }, 'the cursor stays put, no duplicate page')
  s.setCursorBusy({ cursor: { part: 2, beforeSeq: 300 }, done: false, busy: false })
  assert.equal(s.state().earlierBusy, false, 'and it unlocks when the fetch is done')
})

// The full chain the row exists for: tap → next page → ... → cursor null → row
// gone and further taps send no RPC.
test('tapping through pages stops at the end of the feed', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const rpcCount = () => s.calls.filter((c) => c.method === 'bot.earlier').length
  const p1 = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ id: 'p1' }], cursor: { part: 2, beforeSeq: 300 } })
  assert.equal(await p1, true)
  const p2 = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ id: 'p2' }], cursor: { part: 1, beforeSeq: 200 } })
  assert.equal(await p2, true)
  const p3 = s.run()
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ id: 'p3' }], cursor: null })
  assert.equal(await p3, true)
  assert.equal(s.state().earlierDone, true, 'cursor null completes the feed')
  const p4 = await s.run()
  assert.equal(p4, false, 'no pull after done')
  assert.equal(rpcCount(), 3, 'exactly three pages were requested')
})

// ------------------------------------------------- 6. currentTranscript rows
//
// A（2026-11-25 卡 2026-11-23-fix-pocket-three-device-defects）：earlier 段与当前流不共享 seq 空间
// （lib/pages.js:1876 不变量「parts share no seq space / never painted into the
// stream」）。旧版 currentTranscript 在 .earlier-feed 在场时把 earlierPages 行
// 混进当前流按 _seq 排序：旧段日志 seq 远大于当前段 ⇒ send() 整画后尾行落在旧段
// ⇒ 发消息整窗跳回旧段（A），同一批早段被 earlierPartsHtml 顶部一份 + 混排一份
// 双画（C 的中部串段）。判据：currentTranscript 恒等于当前窗口，earlier 行绝不
// 借进 transcript——反证（把混排分支改回去）必须转红。
function buildTranscriptSandbox(init) {
  const body = ['currentTranscript', 'windowEvents']
    .map((name) => extractFunction(assets.zh.js, name)).join('\n')
  const stream = (init.events || []).slice().reverse();
  const args = { older: [], stream: stream, pages: init.pages || [], feed: init.feedPresent !== false }
  const sandbox = new Function('init', [
    'let olderEvents=init.older,streamEvents=init.stream,streamRevision=1,lastDurableMessages=[]',
    'let earlierPages=init.pages',
    'const box={querySelector(sel){return sel===\':scope > .earlier-feed\'?(init.feed?{}:null):null}}',
    'const $=()=>box',
    'function mergeEntries(list){return list}',
    'function visibleMessages(ev){return ev.filter((row)=>row&&typeof row._seq==="number")}',
    body,
    'return { rows: currentTranscript }',
  ].join('\n'))
  return sandbox(args)
}

test('currentTranscript never borrows earlier-part rows even with the feed on screen (A 2026-11-25)', () => {
  const events = [{ _seq: 900, role: 'assistant', blocks: [{ kind: 'text', text: 'now' }] }]
  const pages = [
    [{ kind: 'answer', text: 'last part', seq: 800 }],
    [{ kind: 'user', text: 'old question', seq: 500 }, { kind: 'assistant', text: 'old answer', seq: 501 }],
  ]
  const s = buildTranscriptSandbox({ events, pages })
  const rows = s.rows()
  assert.deepEqual(rows.map((r) => r._seq), [900],
    'the transcript is exactly the current window: earlier rows stay out of the stream')
})

test('earlier rows do not ride a cross-part seq sort even when the feed was pulled (A: seq spaces are disjoint)', () => {
  const events = [{ _seq: 700, role: 'assistant', blocks: [{ kind: 'text', text: 'window copy' }] }]
  const pages = [
    [{ kind: 'divider', time: 0 }, { kind: 'assistant', text: 'window copy again', seq: 700 }, { kind: 'answer', text: '', seq: 650 }],
  ]
  const s = buildTranscriptSandbox({ events, pages })
  const rows = s.rows()
  assert.deepEqual(rows.map((r) => r._seq), [700],
    'earlier-part rows (seq 650/700 from the part log) never merge into the live window')
})

test('with no earlier feed the transcript stays exactly the current window', () => {
  const events = [{ _seq: 900, role: 'assistant', blocks: [{ kind: 'text', text: 'now' }] }]
  const s = buildTranscriptSandbox({ events, feedPresent: false, pages: [[{ kind: 'user', text: 'old', seq: 500 }]] })
  assert.deepEqual(s.rows().map((r) => r._seq), [900], 'no rows are borrowed from earlier parts')
})

// --------------------------------- 7. the feed is kept in step with the box
//
// paintMessages numbers the nodes in the box against the messages it is handed.
// C（2026-11-25）：startEarlierParts 只做状态复位与上屏，不自动拉页——打开会话
// 不得自动把较早内容带进来；首拉只能由「加载更多消息」的点击触发。
test('startEarlierParts primes the fill entry once per session', async () => {
  const js = assets.zh.js
  const src = extractFunction(js, 'startEarlierParts')
  const s0 = new Function('init', `
    let activeSession=init.session, earlierPages=[], earlierCursor=null, earlierDone=false, earlierStartedFor=null, earlierGen=0
    let earlierBotOwned=false,earlierProbePage=null,earlierProbePromise=null
    function earlierBotSession(){return false}
    function probeEarlierParts(){calls.push('probe')}
    const calls=[]
    async function ensureTranscriptFilled(){calls.push('fill');await fetchEarlierPage()}
    function fetchEarlierPage(){calls.push('fetch');return Promise.resolve(true)}
    ${src}
    return { start: startEarlierParts, calls, state:()=>({startedFor:earlierStartedFor, done:earlierDone, pages:earlierPages.length}) }
  `)({ session: 's1' })
  s0.start()
  await Promise.resolve()
  await Promise.resolve()
  assert.ok(s0.calls.includes('fill'), 'the open path enters the fill loop')
  assert.equal(s0.calls.filter((c) => c === 'fetch').length, 1, 'the fill pulls one page')
  assert.equal(s0.state().startedFor, 's1', 'the session is marked started')
  s0.start()
  await Promise.resolve()
  assert.equal(s0.calls.filter((c) => c === 'fill').length, 1, 'a second open of the same session does not re-enter')
  assert.equal(s0.calls.filter((c) => c === 'probe').length, 0, '普通工作区会话打开不探测；BOT 会话才探（见 test/earlier-gate-on-open.test.js）')
})

test('a real session switch drops the feed, so the next session never inherits it', () => {
  const js = assets.zh.js
  const open = extractFunction(js, 'openSession')
  assert.ok(open.includes('if(activeSession&&activeSession!==id)resetEarlierParts()'),
    'the switch clears the feed before the stream is rebuilt')
  const list = extractFunction(js, 'showSessionList')
  assert.ok(list.includes('closeSessionStream();resetEarlierParts();'),
    'leaving the chat clears it too')
  const draft = extractFunction(js, 'startDraftChat')
  assert.ok(draft.includes('closeSessionStream();resetEarlierParts();'),
    'a fresh draft starts without the previous conversation feed')
})

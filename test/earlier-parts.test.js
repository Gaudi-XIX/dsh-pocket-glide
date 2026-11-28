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
  assert.ok(js.includes('activeSession=id;resetEarlierParts();'),
    'opening a session clears the previous feed before the summary read')
  assert.ok(js.includes('startEarlierParts();'),
    'opening a session preloads the earlier feed')
  assert.ok(js.includes('box.innerHTML=earlierPartsHtml()+olderButtonHtml()+'),
    'the feed prepends before the older row, leaving the older-pull axis untouched')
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
  const body = ['earlierItemHtml', 'esc'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
  return new Function(`
    const L={earlierParts:'更早的对话',eImg:'图片 × '}
    function formatMessageClock(t){return String(t)}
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
  assert.match(html, /earlier-qa-q/, 'questions render')
  assert.match(html, /earlier-qa-a/, 'answers render')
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
  const body = ['earlierRowsHtml', 'earlierMoreRowHtml', 'earlierPartsHtml', 'earlierEntryReady', 'transcriptHasContent'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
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
      moreRow: earlierMoreRowHtml,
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
  assert.match(s.html(), /^<div class="earlier-feed"><button class="older-row earlier-more" data-earlier="1">/,
    'the click entry rides on top of the feed (C 2026-11-25)')
  assert.ok(s.html().endsWith('b1b2a1a2</div>'),
    'earlierPartsHtml wraps the rows in the feed container')
})

test('no pages loaded yet still offers the click entry once this round is exhausted (C 2026-11-25)', () => {
  const s = buildRowsSandbox()
  assert.equal(s.rows(), '', 'no rows')
  assert.match(s.html(), /data-earlier="1"/,
    'the feed container exists with the tappable row even before any page landed')
})

// v3 必改（Verifier 第三轮）：首页为空但 cursor 仍活时，续拉行必须自己撑起容器，
// 否则用户既看不到行也永远点不到第二次 —— 状态机对、渲染门漏。
test('a leading-empty page still paints the next-page row', () => {
  const s = buildRowsSandbox()
  s.setCursor({ part: 7, beforeSeq: 400 })
  assert.equal(s.rows(), '', 'no rows yet')
  assert.match(s.moreRow(), /data-earlier="1"/, 'the row itself is ready')
  assert.match(s.html(), /^<div class="earlier-feed"><button[^>]*data-earlier="1"/,
    'the row, not the rows, opens the container')
  s.setBusy(true)
  assert.match(s.html(), /disabled/, 'the in-flight first page paints a disabled spinner row')
  s.setCursor(null)
  // C 判据（2026-11-25）：首拉由点击触发，按钮在有 cursor 之前就必须出现——
  // 「没有 cursor 就不画行」的旧门会让首拉永远无人可点。
  assert.match(s.moreRow(), /data-earlier="1"/, 'no cursor yet: the row is the click entry')
})

// ----------------------------------------------------- 4. fetch state machine

function buildFetchSandbox({ session = 's1', cursor = null, done = false, pages = [] } = {}) {
  const js = assets.zh.js
  const fetchSrc = 'async ' + extractFunction(js, 'fetchEarlierPage')
  const body = ['startEarlierParts', 'resetEarlierParts', 'earlierMoreRowHtml', 'earlierEntryReady', 'transcriptHasContent'].map((name) => extractFunction(js, name)).join('\n')
  return new Function('init', `
    let activeSession=init.session
    let earlierPages=init.pages
    let earlierCursor=init.cursor
    let earlierDone=init.done
    let earlierBusy=false
    let earlierStartedFor=null
    let earlierGen=0
    let olderHasMore=false,olderBusy=false,olderRunBusy=false,olderExhausted=true,streamEvents=[],olderEvents=[]
    const calls=[]
    const resolvers=[]
    const zh=true
    const L={earlierMore:'加载更早的对话',earlierPartsLoading:'正在加载更早的对话…'}
    function esc(t){return String(t).replace(/&/g,'&amp;')}
    function showError(id,e){calls.push({kind:'error',id,message:e&&e.message})}
    function paintEarlierFeed(){calls.push({kind:'paint',pages:earlierPages.length})}
    function rpc(method,payload){calls.push({method,payload});return new Promise((resolve)=>{resolvers.push(resolve)})}
    ${fetchSrc}
    ${body}
    return {
      run:fetchEarlierPage,
      start:startEarlierParts,
      reset:resetEarlierParts,
      moreRow:earlierMoreRowHtml,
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

test('startEarlierParts never auto-pulls (C 2026-11-25): it primes state, the click fetches', async () => {
  const s = buildFetchSandbox({ session: 's1' })
  const rpcCount = () => s.calls.filter((c) => c.method === 'bot.earlier').length
  s.start()
  assert.equal(s.state().earlierStartedFor, 's1', 'the session is remembered')
  assert.equal(rpcCount(), 0, 'opening a session must not pull earlier parts on its own')
  assert.equal(s.state().earlierDone, false, 'the click entry stays available')

  s.start()
  assert.equal(rpcCount(), 0, 'second start for the same session is still a no-op')

  // The user taps「加载更多消息」: the first page is fetched on demand.
  const p = s.run()
  assert.equal(rpcCount(), 1, 'the click, not the open, sends the first pull')
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'a' }], cursor: null })
  await p
  assert.equal(s.state().earlierPages.length, 1, 'the tapped page lands')
  assert.equal(s.state().earlierDone, true, 'and completes when the host has no more')

  s.setSession('s2')
  s.start()
  assert.equal(s.state().earlierStartedFor, 's2', 'a new session re-primes')
  assert.equal(s.state().earlierPages.length, 0, 'stale pages are dropped')
  assert.equal(rpcCount(), 1, 'the new session still has not auto-pulled')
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
    let moreStub=''
    function earlierItemHtml(item){return item.id}
    function earlierMoreRowHtml(){return moreStub}
    const host={className:'',_html:'',removed:false,remove(){this.removed=true}}
    let extraHeight=0
    const box={scrollHeight:1000,scrollTop:200,hostPresent:false,insertedAt:null,insertedEl:null,
      querySelector(sel){return sel===':scope > .earlier-feed'?(this.hostPresent?host:null):null},
      insertAdjacentElement(pos,el){this.insertedAt=pos;this.insertedEl=el;this.hostPresent=true}}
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
      setMore(v){moreStub=v},
      box,
      host,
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
test('paintEarlierFeed keeps the host while only the next-page row remains', () => {
  const s = buildFeedSandbox()
  s.setMore('<button data-earlier="1">M</button>')
  s.paint()
  assert.equal(s.box.insertedAt, 'afterbegin', 'a live next-page row opens the host on its own')
  assert.equal(s.host._html, '<button data-earlier="1">M</button>', 'row painted without any message rows')
  assert.equal(s.host.removed, false, 'no removal while the row is offered')
  s.setMore('')
  s.paint()
  assert.equal(s.host.removed, true, 'both empty → the host goes away')
})

// ------------------------------------ 6. next-page row + transcript-probe fix

function buildMoreRowSandbox() {
  const body = ['earlierMoreRowHtml', 'olderButtonHtml', 'esc', 'earlierEntryReady', 'transcriptHasContent'].map((name) => extractFunction(assets.zh.js, name)).join('\n')
  return new Function(`
    let activeSession='s1',earlierCursor=null,earlierDone=false,earlierBusy=false
    let olderHasMore=false,olderBusy=false,olderRunBusy=false,olderExhausted=true,streamEvents=[],olderEvents=[]
    const L={earlierMore:'加载更早的对话',earlierPartsLoading:'正在加载更早的对话…',olderStart:'已经是最早的消息了',olderExhausted:'没有更多消息了',olderMore:'加载更多消息',olderLoading:'正在加载更早的消息…'}
    ${body}
    return {
      html: earlierMoreRowHtml,
      older: olderButtonHtml,
      set(o){earlierCursor=o.cursor;earlierDone=o.done;earlierBusy=!!o.busy},
      setRound(o){olderHasMore=!!o.hasMore;olderBusy=!!o.busy;olderRunBusy=!!o.runBusy;olderExhausted=!!o.exhausted;streamEvents=o.stream||[];olderEvents=o.older||[]},
    }
  `)()
}

test('earlierMoreRowHtml keeps the click entry alive without a cursor (C 2026-11-25)', () => {
  const s = buildMoreRowSandbox()
  assert.match(s.html(), /data-earlier="1"/, 'no cursor still means a tappable entry')
  s.set({ cursor: { part: 0, beforeSeq: 5 }, done: false, busy: false })
  const html = s.html()
  assert.match(html, /data-earlier="1"/, 'the row is tappable')
  assert.ok(html.includes('加载更早的对话'), 'the zh next-page label is shown')
  s.set({ cursor: { part: 0, beforeSeq: 5 }, done: false, busy: true })
  assert.match(s.html(), /disabled/, 'a busy fetch disables the row')
  assert.ok(s.html().includes('正在加载更早的对话…'), 'the busy label is the loading copy')
  s.set({ cursor: { part: 0, beforeSeq: 5 }, done: true, busy: false })
  assert.equal(s.html(), '', 'done hides the row')
})

test('earlierMoreRowHtml stays blank while this round still has more (C 2026-11-25)', () => {
  const s = buildMoreRowSandbox()
  s.set({ cursor: null, done: false, busy: false }); s.setRound({ hasMore: true, exhausted: false })
  assert.equal(s.html(), '', 'a round with older pages left keeps the earlier row off screen')
  s.setRound({ hasMore: true, busy: true, exhausted: false })
  assert.equal(s.html(), '', 'an in-flight older pull keeps it off screen too')
  s.setRound({ hasMore: false, runBusy: true, exhausted: false })
  assert.equal(s.html(), '', 'a running older fill keeps it off screen as well')
  s.setRound({ hasMore: false, exhausted: true, stream: [{ _seq: 1 }] })
  assert.match(s.html(), /data-earlier="1"/, 'and it appears once the round is exhausted')
})

test('earlierMoreRowHtml stays blank while this round still has more, even with the transcript painted (C 2026-11-26)', () => {
  // 门的第一子句 `!hasMore` 此前无独立覆盖：三条既有守卫用例都构造在「无内容」形态上，
  // 删掉该子句测试仍全绿，防线由第四子句兜住。本用例把 hasMore:true 与「有内容」同时立起来，
  // 使第一子句成为唯一差异——末条断言只翻 hasMore 即可开门。
  const s = buildMoreRowSandbox()
  s.set({ cursor: null, done: false, busy: false }); s.setRound({ hasMore: true, exhausted: false, stream: [{ _seq: 1 }] })
  assert.equal(s.html(), '', 'a painted stream does not open the entry while this round still has more')
  s.setRound({ hasMore: true, exhausted: false, stream: [], older: [{ _seq: 0 }] })
  assert.equal(s.html(), '', 'a painted older event does not open it either')
  s.setRound({ hasMore: true, exhausted: false, stream: [{ _seq: 1 }], older: [{ _seq: 0 }] })
  assert.equal(s.html(), '', 'nor do both together')
  s.setRound({ hasMore: false, exhausted: false, stream: [{ _seq: 1 }], older: [{ _seq: 0 }] })
  assert.match(s.html(), /data-earlier="1"/, 'dropping hasMore alone opens the entry, so that clause is the only thing standing in the way')
})

test('earlierMoreRowHtml stays blank when nothing is painted and this round has not refused (C 2026-11-25)', () => {
  const s = buildMoreRowSandbox()
  s.set({ cursor: null, done: false, busy: false }); s.setRound({ hasMore: false, exhausted: false, stream: [], older: [] })
  assert.equal(s.html(), '', 'no transcript and no exhausted round: no entry, or the first pull has no anchor')
  s.setRound({ hasMore: false, exhausted: false, stream: [], older: [{ _seq: 0 }] })
  assert.match(s.html(), /data-earlier="1"/, 'a painted older event opens the entry without the exhausted flag')
})

test('when this round is exhausted the older row is an inert status line and earlier is the only tappable entry (C 2026-11-25)', () => {
  const s = buildMoreRowSandbox()
  s.set({ cursor: null, done: false, busy: false }); s.setRound({ hasMore: false, exhausted: true, stream: [{ _seq: 1 }], older: [{ _seq: 0 }] })
  const older = s.older()
  assert.match(older, /data-older="1"/, 'the older row still renders')
  assert.match(older, /disabled/, 'but as a disabled status line, not a tappable entry')
  assert.ok(older.includes('已经是最早的消息了'), 'the terminal copy is the "start of the conversation" line')
  const earlier = s.html()
  assert.match(earlier, /data-earlier="1"/, 'the earlier row is the one real entry')
  assert.ok(!earlier.includes('disabled'), 'and it is tappable')
})

test('the feed exposes a real next-page reader and the transcript probes skip earlier rows', () => {
  const js = assets.zh.js
  assert.ok(js.includes('function earlierMoreRowHtml('), 'the next-page row renderer ships')
  assert.ok(js.includes("closest('[data-earlier]')"), 'the tap is delegated on #messages')
  assert.ok(js.includes('void fetchEarlierPage();return'), 'the tap pulls the next page')
  // 2026-11-22 错误文案收敛：loadHistory 的 catch 里那块内联失败块按 C4 删掉，
  // 空转写失败只记 lastTranscriptErr，不再自己探「有没有消息」，故探针从三处降为两处。
  // 2026-11-26 本卡（fix-pocket-open-sync-gate）一度在 openSession 的 finally 加回第三处，
  // 用「正文是否已有非 earlier 消息」判据收遮罩；同卡 review 判 Major：零消息时该判据为 null，
  // 遮罩永挂。故收卡改判 activeSession===id，探针回到两处（showTranscriptRetry / 骨架 watchdog）。
  assert.equal((js.match(/querySelector\('\.message:not\(\.earlier-msg\)'\)/g) || []).length, 2,
    'the two transcript-emptiness probes ignore earlier rows (the sync overlay closes on the session identity instead)')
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
  assert.match(s.moreRow(), /data-earlier="1"/, 'the next-page row stays tappable after an empty page')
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
  assert.match(s.moreRow(), /disabled/, 'with gen 1 in flight the row is offered but busy')
  s.respond({ provenance: { partSessionIds: ['s1'] }, items: [{ kind: 'bot', text: 'g1' }], cursor: { part: 4, beforeSeq: 900 } }) // gen 1's reply
  assert.equal(await p2, true, 'the gen-1 reply lands')
  const st = s.state()
  assert.equal(st.earlierPages.length, 1, 'exactly one page appended, not two')
  assert.equal(st.earlierBusy, false, 'busy clears when the generation itself finishes')
  assert.match(s.moreRow(), /data-earlier="1"/, 'the row comes back tappable once the live generation finishes')
})

// The row's own guard, isolated: a busy flag set with no cursor must not open a
// second request for the same (absent) page.
test('the row stays disabled while a page is in flight', () => {
  const s = buildFetchSandbox({ session: 's1', cursor: { part: 2, beforeSeq: 300 }, done: false })
  s.setCursorBusy({ cursor: { part: 2, beforeSeq: 300 }, done: false, busy: true })
  assert.match(s.moreRow(), /disabled/, 'a busy fetch disables the row')
  s.setCursorBusy({ cursor: { part: 2, beforeSeq: 300 }, done: false, busy: false })
  assert.match(s.moreRow(), /data-earlier="1"/, 'and it unlocks when the fetch is done')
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
  assert.equal(s.moreRow(), '', 'the row hides itself at the end')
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
test('startEarlierParts paints the feed without pulling (C 2026-11-25)', async () => {
  const js = assets.zh.js
  const src = extractFunction(js, 'startEarlierParts')
  assert.ok(!src.includes('fetchEarlierPage()'), 'the open path never pulls on its own')
  const s0 = new Function('init', `
    let activeSession=init.session, earlierPages=[], earlierCursor=null, earlierDone=false, earlierStartedFor=null, earlierGen=0
    let streamEvents=[{_seq:1}], streamProjections={values:{}}, olderHasMore=true
    const calls=[]
    function fetchEarlierPage(){calls.push('fetch');return Promise.resolve(true)}
    function paintEarlierFeed(){calls.push('paint')}
    ${src}
    return { start: startEarlierParts, calls, state:()=>({startedFor:earlierStartedFor, done:earlierDone}) }
  `)({ session: 's1' })
  s0.start()
  await Promise.resolve()
  await Promise.resolve()
  assert.ok(s0.calls.includes('paint'), 'the (empty) feed is painted so the click entry exists')
  assert.equal(s0.calls.filter((c) => c === 'fetch').length, 0, 'no pull goes out on open')
  assert.equal(s0.state().done, false, 'the click entry stays available')
  assert.equal(s0.state().startedFor, 's1', 'the session is marked started')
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

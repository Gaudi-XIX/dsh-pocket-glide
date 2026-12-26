// 组 A 回归断言（change 2026-10-02-fix-pocket-audit-remediation / WP-A1）。
//
// The page script lives inside one template literal, so it cannot be imported.
// These tests follow the house pattern: pull the REAL function text out of the
// rendered asset (extractFunction / between) and run it against synthetic state,
// so a regression in the page goes red on a runner rather than on a phone.
//
// Covered here: AC-A1 (per-session watermark), A-3 (release on leave), AC-A5 (an
// empty snapshot is not the first frame), AC-A6 (an empty buffer may still pull
// history — BOTH gates, design D-A3), AC-A7 (three ways back out of an empty
// transcript, ending on a tappable retry). AC-A2 lives in
// test/pages-send-mode.test.js, AC-A3 in test/record-projection.test.js, AC-A4's
// full-stack half in test/sse-framing.test.js. The tasks checklist named a second
// new file (empty-buffer-bootstrap.test.js) that is NOT in this worker's exclusive
// file set, so those assertions were folded in here — see the handoff note.
//
// WP-A1-FIXUP added the A-8 pair (AC-A8-1 / AC-A8-2), the reset inventory (AC-D7),
// the re-entry behaviour pin (AC-D1) and the SEAM-3 brand-row pins at the bottom of
// this file, in the same house style.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage, renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  // R13-2.4：参数表里可能出现默认值对象字面量（paintMessages(box, messages, opts = {})）。
  // 配对必须从参数表的右括号之后开始，否则 `opts = {}` 的 `}` 会被当成函数体结尾。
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
  assert.ok(i < source.length, `${name} must have a closed parameter list`)
  let depth = 0
  for (; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function between(startAnchor, endAnchor) {
  const start = js.indexOf(startAnchor)
  const end = js.indexOf(endAnchor, start)
  assert.notEqual(start, -1, `anchor ${startAnchor} must exist in the page script`)
  assert.notEqual(end, -1, `anchor ${endAnchor} must exist in the page script`)
  return js.slice(start, end)
}

// The page's own label table, so the copy asserted below is the one the phone
// renders, not one this test brought along.
function pageLabels() {
  const line = js.match(/^const L=(\{.*\});/m)
  assert(line, 'the page label table must render as one JSON line')
  return JSON.parse(line[1])
}

const L = pageLabels()
const FAILED_BLOCK = /<div class="loading-failed">[\s\S]*?<\/div>/

function fakeBox(initial = '') {
  const box = { innerHTML: initial, scrollTop: 0, scrollHeight: 12, clientHeight: 400 }
  box.querySelector = (selector) => {
    if (selector === '.loading-failed' || selector === ':scope > .loading-failed') {
      const match = box.innerHTML.match(FAILED_BLOCK)
      return match ? { outerHTML: match[0] } : null
    }
    if (selector === '.message' && /class="message/.test(box.innerHTML)) return { outerHTML: '' }
    if (selector === '.loading' && /class="loading"/.test(box.innerHTML)) return { outerHTML: '' }
    if (selector === '.older-row' && /class="older-row/.test(box.innerHTML)) return { outerHTML: '' }
    return null
  }
  box.querySelectorAll = () => []
  return box
}

// ------------------------------------------------------------------------- AC-A1

test('AC-A1 the page-wide watermark is gone from the script', () => {
  assert.ok(!js.includes('streamSinceSeq'), 'no trace of the cross-session variable may survive')
  assert.ok(js.includes('const streamWatermarks=new Map()'), 'the map replaces it')
  assert.ok(js.includes('function streamWatermark(sessionId)'), 'and one accessor reads it')
})

// ---------------------------------------------------------------------------- A-3

test('A-3 leaving a session releases that session watermark', () => {
  const closing = between('function closeSessionStream(', 'function applyHistory(')
  assert.ok(closing.includes('streamWatermarks.delete(activeSession)'), 'the watermark goes with the stream')
  assert.ok(
    closing.indexOf('pendingSyncTimer=null;if(activeSession)streamWatermarks.delete(activeSession)') >= 0,
    'the release is the last thing closeSessionStream does',
  )
  assert.ok(
    js.includes('closeSessionStream();resetEarlierParts();closeSessionSettings();activeSession=null'),
    'and it runs while activeSession still names the session being left',
  )
  assert.ok(
    js.includes('olderHasMore=false;olderBusy=false;olderExhausted=false;'),
    'the rest of the per-session reset is untouched',
  )
})

// ---------------------------------------------------------------------------- AC-A5

test('AC-A5 an emptied snapshot no longer counts as the first frame', () => {
  assert.match(js, /markStreamSnapshot\(incoming\.length>0\)/)
  assert.ok(!js.includes('markStreamSnapshot(true)'), '空快照不得再被当成首帧')
  // 2026-10-29（任务卡 §2 A8）：这条腿原来钉的是「900ms 的兜底定时器留在原地」，
  // 现在那条时序闸本身就删了——首帧 await 只由读回结果结束（快照帧 / 流报错 /
  // 重新 arm / 骨架 watchdog 判定读不到）。所以改成两条：闸不在了，且半开流
  // 仍有腿去 settle，不会把首页永远挂住。
  assert.ok(!js.includes("resolve('timeout'),900)"), '900ms 时序闸已删，首帧等待不再有凭空的上限')
  assert.match(js, /markStreamSnapshot\(false\);/, '骨架 watchdog 仍能 settle 首帧等待：半开流不发快照时由它接手')
})

// ---------------------------------------------------------------------------- AC-A6

test('AC-A6 loadHistory AND applyHistory let history through while empty', () => {
  const loading = between('async function loadHistory(initial,force)', 'const FALLBACK_IMAGE_LIMITS')
  const applying = between('function applyHistory(value,pending,initial)', 'function flushStreamRender(')
  assert.ok(loading.includes('if(streamConnected&&transcriptHasContent()){'), 'the fetch gate counts an empty buffer')
  assert.ok(applying.includes('if(streamConnected&&transcriptHasContent()){'), 'the merge gate must agree, or the page is thrown away')
  assert.equal(js.split('streamConnected&&transcriptHasContent()').length - 1, 3, 'both gates plus the revision veto')
  assert.ok(
    loading.includes('if(streamConnected&&transcriptHasContent()&&streamRevision!==revision)'),
    'a snapshot that painted nothing must not veto the fetched page',
  )
  assert.ok(js.includes('function transcriptHasContent(){return Boolean(streamEvents.length||olderEvents.length)}'))
  assert.ok(!loading.includes('if(streamConnected){'), 'the old one-sided gate is gone')
  assert.ok(!applying.includes('if(streamConnected){'), 'and so is the one inside applyHistory')
})

test('AC-A6 an empty buffer pulls the head page without beforeSeq', () => {
  // R14-4：取一页收敛成共享的 olderPage(id,anchor)；断言随之改钉那份唯一实现。
  const page = extractFunction(js, 'olderPage')
  assert.ok(page.includes("rpc('session.history',{sessionId:id,maxMessages:30,"), 'the pull goes out on the shared older-page fetch')
  assert.ok(page.includes('...(anchor<0?{}:{beforeSeq:anchor})'), 'no anchor means the head page carries no beforeSeq, not that there is nothing to do')
  assert.ok(page.includes('...(subagentView?{subagent:subagentView}:{})'), 'and the subagent spread collapses when no subagent view is open')
  const older = between('async function fetchOlderPage()', 'async function loadOlder()')
  assert.ok(older.includes('olderPage(sessionId,anchorSeq)'), 'the page fetch delegates to that one implementation')
  assert.ok(!older.includes("rpc('session.history'"), 'instead of keeping a second copy of the request shape')
})

test('AC-A6 the head pull really goes out with no beforeSeq', async () => {
  // extractFunction anchors on the literal `function NAME(`, which for an async
  // function sits *after* the modifier — re-attach it or the body's awaits are a
  // SyntaxError.
  // R14-4：fetchOlderPage 改调共享的 olderPage()，这个沙箱要跑出真正的取页链，
  // 就得把那份共享实现一并带进来。
  const pageSource = extractFunction(js, 'olderPage')
  const source = 'async ' + extractFunction(js, 'fetchOlderPage')
  const make = new Function('box', `
    let olderBusy=false,olderRunBusy=false,olderHasMore=true,olderExhausted=false
    let activeSession='s1',olderEvents=[],streamEvents=[],subagentView=null
    let streamTrimmed=false,earlierCursor=null,earlierDone=false
    const calls=[]
    const $=()=>box
    function oldestEventSeq(){return -1}
    function transcriptHasContent(){return Boolean(streamEvents.length||olderEvents.length)}
    function paintEarlierFeed(){}
    function renderOlderButton(){}
    function windowEvents(){return []}
    function mergeEntries(list){return list}
    function visibleMessages(){return []}
    function messagesWithOptimistic(list){return list}
    function paintMessages(){}
    function showError(){}
    let transcriptAnchor=null,skipAnchorOnce=false
    function readTranscriptAnchor(){return null}
    function restoreTranscriptAnchor(){return false}
    // the pull re-aims the anchor once the page lands (older rows swap their 120px
    // estimate for real height); this sandbox paints nothing, so it is a no-op
    function settleOlderShift(){}
    async function rpc(method,payload){calls.push({method,payload});return {events:[],hasMore:false}}
    ${pageSource}
    ${source}
    return { run: fetchOlderPage, calls, state: () => ({ olderHasMore, olderExhausted }) }
  `)
  const sandbox = make(fakeBox())
  assert.equal(await sandbox.run(), true, 'an empty transcript must be able to pull a page')
  assert.deepEqual(sandbox.calls, [{ method: 'session.history', payload: { sessionId: 's1', maxMessages: 30 } }])
})

// ---------------------------------------------------------------------------- AC-A7

test('AC-A7 the older row shows while nothing is painted', () => {
  const row = between('function olderButtonHtml()', 'function paintMessages(')
  assert.ok(row.includes('&&transcriptHasContent()'), 'the row is only hidden over real content')
  assert.ok(!row.includes('if(!olderHasMore&&!olderEvents.length)return'), 'the empty-buffer veto is gone')
  const sandbox = buildPaintSandbox({ activeSession: 's1', olderHasMore: false, sessionBlank: false })
  assert.match(sandbox.olderButtonHtml(), /data-older="1"/, 'the tap target is there to be found')
  sandbox.setStream([{ event: { seq: 1 } }])
  assert.equal(sandbox.olderButtonHtml(), '', 'once content is painted the exhausted row hides again')
})

test('AC-A7 painting nothing writes no skeleton, only the real affordance', () => {
  // R14-4：空容器走「零占位」——能画的东西只来自同一份快照，缺项留白，绝不先塞
  // 骨架/等待文案。原来这条断言要求 `class="loading"` 骨架 + 「正在同步会话内容…」
  // 出现；新契约下 paintMessages([]) 的 innerHTML 里不得有任何 skeleton 或 syncing
  // 文案（更严：从「必须有骨架」反转为「必须没有骨架」）。
  const sandbox = buildPaintSandbox({ activeSession: 's1', sessionBlank: false })
  sandbox.paintMessages(sandbox.box, [], { sideEffects: true })
  assert.ok(!sandbox.box.innerHTML.includes('class="loading"'), 'no skeleton where there is nothing to paint (R14-4)')
  assert.ok(!sandbox.box.innerHTML.includes('正在同步会话内容…'), 'and no wait copy either — a blank box stays blank')
  assert.equal('syncingChat' in L, false, 'R14-1.6 删掉了骨架文案，页标签表里不该再有 syncingChat')
  assert.equal(js.split('syncingChat').length - 1, 0, 'the page label is never faked in as a placeholder')
  // 唯一允许出现的，是真实可点的「更早」入口（有 olderHasMore 或首屏未填满时它本就该在）。
  assert.ok(sandbox.box.innerHTML.includes('data-older="1"'), 'the one thing still present is the real older affordance')
  sandbox.setSessionBlank(true)
  sandbox.paintMessages(sandbox.box, [], { sideEffects: true })
  assert.ok(!sandbox.box.innerHTML.includes('class="loading"'), 'a session the desktop reports blank stays honestly empty')
})

test('AC-A7 an empty repaint clears a stale load block rather than masking it', () => {
  // R14-4：空容器必须真清空，不能留一个「正在等待」或把上一次的失败块当占位。
  // 旧断言要求 paintMessages([]) 把 stalled 失败块原样留住；新契约下 paintMessages
  // 整屏重写 innerHTML，空消息即空容器——更严：任何旧块都不得靠重画续命。
  const stalled = '<div class="loading-failed">消息没能加载出来<button class="older-row" data-reload="1">重试</button></div>'
  const sandbox = buildPaintSandbox({ activeSession: 's1', sessionBlank: false, innerHTML: stalled })
  sandbox.paintMessages(sandbox.box, [], { sideEffects: true })
  assert.ok(!sandbox.box.innerHTML.includes('data-reload="1"'), 'the stale retry block is not carried by an empty repaint')
  assert.ok(!sandbox.box.innerHTML.includes('loading-failed'), 'no failed-load styling lingers as a placeholder (R14-4)')
  assert.ok(!sandbox.box.innerHTML.includes('正在同步会话内容…'), 'and it never decays into a bare wait')
})

test('AC-A7 the watchdog judges painted content and ends on a tappable retry', () => {
  const watchdog = between('function armSkeletonWatchdog(sessionId,attempt=0)', 'function schedulePoll()')
  assert.ok(watchdog.includes('if(contentUp()){hideSyncOverlay();return}'), 'it asks whether anything was painted and takes the overlay down first')
  assert.ok(between('function contentUp(){', 'function hideOverlayIfContent(){').includes("querySelector('.message:not(.earlier-msg)')"), 'contentUp asks whether anything was painted')
  assert.ok(!watchdog.includes("querySelector('.loading')"), 'and no longer whether a skeleton is up')
  assert.ok(watchdog.includes('if(attempt>3)return'), 'four tries then stop: the last one belongs to the transcript slot ladder')
  assert.ok(watchdog.includes("transcriptSlotLabel('slow')") && watchdog.includes("transcriptSlotLabel('retry')"),
    'the neutral copy and the retry block are the ladder two stages, both reached from here')
  assert.ok(!watchdog.includes('showTranscriptRetry('), 'the watchdog must not render the retry block itself (single render point)')
  assert.ok(!watchdog.includes('||sessionBlank'), 'a blank session is retried into the retry ladder instead of early-returning')
  const sandbox = buildPaintSandbox({ activeSession: 's1', sessionBlank: false })
  sandbox.showTranscriptRetry()
  assert.match(sandbox.box.innerHTML, /data-reload="1"/, 'the retry block reuses the reload affordance')
  assert.match(sandbox.box.innerHTML, /class="loading-failed"/, 'and the failed-load styling')
})

function buildPaintSandbox(state = {}) {
  const body = [
    'transcriptHasContent',
    'olderButtonHtml',
    'showTranscriptRetry',
    'paintMessages',
    'esc',
    'readTranscriptAnchor',
    'restoreTranscriptAnchor',
  ]
    .map((name) => extractFunction(js, name))
    .join('\n')
  const box = fakeBox(state.innerHTML || '')
  const make = new Function('box', `
    let activeSession=${JSON.stringify(state.activeSession ?? null)}
    let streamEvents=[],olderEvents=[],olderHasMore=${JSON.stringify(state.olderHasMore ?? false)}
    let streamTrimmed=false,earlierCursor=null,earlierDone=false
    let olderBusy=false,olderRunBusy=false,olderExhausted=${JSON.stringify(state.olderExhausted ?? false)},sessionBlank=${JSON.stringify(state.sessionBlank ?? true)}
    let agentRunning=false,pendingQuestion=null
    let transcriptAnchor=null,skipAnchorOnce=false
    const turnOpenState=new Map()
    const L=${JSON.stringify(L)}
    const $=()=>box
    function renderMessage(message){return '<div class="message '+message.role+'">'+(message.blocks||[]).map((b)=>b.text||'').join('')+'</div>'}
    // earlier-parts prepends an empty feed in this sandbox (no earlier pages).
    function earlierPartsHtml(){return ''}
    function startTurnStatusTimer(){}
    function stopTurnStatusTimer(){}
    ${body}
    return {
      olderButtonHtml, paintMessages, showTranscriptRetry, transcriptHasContent,
      setStream(value){streamEvents=value},
      setSessionBlank(value){sessionBlank=value},
    }
  `)
  const sandbox = make(box)
  sandbox.box = box
  return sandbox
}

// ---------------------------------------------------- A-8 / AC-D1 / AC-D7 (WP-A1-FIXUP)
//
// Group A had two independent causes for one visible symptom. The bridge-side cause is
// the per-session watermark; the page-side one (A-8) is a stale handoff snapshot that
// survived a session switch and was then ASSIGNED over the live buffer while the older
// window was cleared — so the messages that were on screen a moment ago vanished and
// only the newest turn was left. Fixing either cause alone lets the symptom back.

const staleAssign = 'streamEvents=embeddedFocus.history.events||[];olderEvents=[]'
const cacheAssign = 'streamEvents=cached.streamEvents;olderEvents=cached.olderEvents'


test('AC-A8-2 the instant-paint cache branch merges instead of overwriting', () => {
  // Negative and positive pinned as a pair (the repo-hygiene ⑤ form): deleting the bad
  // literal alone would let the next rewrite drift back into another whole-buffer assign.
  // The embedded branch of this pair retired with the handoff jump (0.4.36); the cache
  // branch is the one that still runs.
  assert.equal(js.split(staleAssign).length - 1, 0, 'the stale overwrite form is gone')
  assert.equal(js.split(cacheAssign).length - 1, 0, 'the whole-transcript cache branch is gone too')
  const paint = between('function paintInstantSession(){', 'return false}')
  assert.ok(paint.includes('streamEvents=mergeEntries(streamEvents.concat(jd.pack))'), 'the one-screen pack merges by seq')
  assert.ok(paint.includes('olderHasMore=true'), 'the painted pack declares more above, so the fill loop can run')
  assert.equal((paint.match(/mergeEntries\(/g) || []).length, 1, 'a single merge path — no parallel cache format survives')
})

function buildInstantPaintSandbox() {
  const body = ['eventSeq', 'mergeEntries', 'windowEvents', 'paintInstantSession']
    .map((name) => extractFunction(js, name))
    .join('\n')
  const make = new Function(`
    const STREAM_EVENTS_CAP=2000
    let activeSession=null,entryHold=false,olderHasMore=false,olderExhausted=false,streamProjections=null
    let streamEvents=[],olderEvents=[],streamTrimmed=false,earlierCursor=null,earlierDone=false
    const tailCache=new Map()
    const painted=[]
    function paintInstantHistory(events){painted.push(events.map(eventSeq))}
    function ensureTranscriptFilled(){}
    ${body}
    return {
      painted,
      setActive(value){activeSession=value},
      setStream(value){streamEvents=value},
      setOlder(value){olderEvents=value},
      setTail(session,value){tailCache.set(session,value)},
      read(){return {streamEvents,olderEvents,olderHasMore}},
      paintInstantSession,
    }
  `)
  return make()
}

const seqs = (list) => list.map((entry) => entry.event.seq)


test('AC-D1 a pooled one-screen pack merges by seq into the live window', () => {
  const sandbox = buildInstantPaintSandbox()
  sandbox.setActive('s2')
  sandbox.setTail('s2', { text: '', time: 0, pack: [{ event: { seq: 8 } }] })
  sandbox.setStream([{ event: { seq: 7 } }])
  sandbox.setOlder([{ event: { seq: 4 } }])
  assert.equal(sandbox.paintInstantSession(), true, 'the one-screen pack branch is the one taken')
  assert.deepEqual(sandbox.painted[0], [4, 7, 8], 'pooled and freshly pulled messages both stay, merged by seq with the older window')
  assert.deepEqual(seqs(sandbox.read().olderEvents), [4], 'the older window is left untouched — the pack never rewrites it')
})

// 一屏包分支（用户 2026-10-15 m01005②）：sessionCache 没有这个会话（冷开或已被
// 驱逐）时，主页登录时拉回的尾包先画上，屏幕不该是骨架。本卡把「还有更早」的声明
// 留在一屏包画出这一步（m02296①），fresh 语义改由门判定 tailArmedAt===rowStampOf(行水印戳) 承接。
test('AC-D1b a cold entry paints from the tail pack instead of a skeleton', () => {
  const sandbox = buildInstantPaintSandbox()
  sandbox.setActive('s9')
  sandbox.setTail('s9', { text: 'late', time: 9, pack: [{ event: { seq: 12 } }, { event: { seq: 13 } }] })
  sandbox.setStream([])
  assert.equal(sandbox.paintInstantSession(), true, 'the pack counts as an instant paint')
  assert.deepEqual(sandbox.painted[0], [12, 13], 'and what it holds is on screen')
  assert.deepEqual(sandbox.read().olderEvents, [], 'the older window is not touched')
  assert.equal(sandbox.read().olderHasMore, true, 'the pack declares there is more above it — the fill loop may run (m02296①)')
  assert.equal(sandbox.paintInstantSession(), true, 'a re-entry merges by seq, no duplicates')
  assert.deepEqual(sandbox.painted[1], [12, 13], 'still the same two messages')
})

test('AC-D1c an empty pack falls through to the loader', () => {
  const sandbox = buildInstantPaintSandbox()
  sandbox.setActive('s9')
  sandbox.setTail('s9', { text: '', time: 0, pack: [] })
  assert.equal(sandbox.paintInstantSession(), false, 'nothing to paint means the skeleton path stays')
})

function buildCloseSandbox() {
  const body = ['streamWatermark', 'closeSessionStream'].map((name) => extractFunction(js, name)).join('\n')
  const make = new Function(`
    let activeSession=null,sessionStream=null,streamRenderFrame=null,pendingSyncTimer=null,projectionsSyncTimer=null
    let streamConnected=true,streamEvents=[],olderEvents=[],olderHasMore=true,olderBusy=true
    let olderExhausted=true,streamProjections={values:{}},streamRevision=7,tokenStream=null
    let fillBusy=false,olderRunBusy=false,streamDownGraceTimer=null
    const streamWatermarks=new Map()
    const calls=[]
    function cancelAnimationFrame(){calls.push('raf')}
    function clearTimeout(){calls.push('timeout')}
    function clearSkeletonWatchdog(){calls.push('skeleton')}
    function clearStreamStaleWatch(){calls.push('stale')}
    ${body}
    return {
      calls,
      setActive(value){activeSession=value},
      setStreamStream(value){sessionStream=value},
      setFrames(id){streamRenderFrame=id},
      setPendingTimer(id){pendingSyncTimer=id},
      setWatermark(session,value){streamWatermarks.set(session,value)},
      setTokenStream(value){tokenStream=value},
      setBusyFlags(fill,olderRun){fillBusy=fill;olderRunBusy=olderRun},
      setBuffers(stream,older){streamEvents=stream;olderEvents=older},
      watermarkOf(session){return streamWatermark(session)},
      read(){return {sessionStream,streamRenderFrame,pendingSyncTimer,projectionsSyncTimer,streamConnected,streamEvents,
        olderEvents,olderHasMore,olderBusy,olderExhausted,streamProjections,streamRevision,
        tokenStream,fillBusy,olderRunBusy}},
      closeSessionStream,
    }
  `)
  return make()
}

test('AC-D7 the reset list, asserted at its present value', () => {
  const sandbox = buildCloseSandbox()
  sandbox.setActive('s1')
  sandbox.setWatermark('s1', 42)
  sandbox.setStreamStream({
    close() {
      sandbox.calls.push('source')
    },
  })
  sandbox.setFrames(11)
  sandbox.setPendingTimer(12)
  sandbox.setTokenStream({ text: 'half an answer' })
  sandbox.setBuffers([{ event: { seq: 5 } }], [{ event: { seq: 1 } }])
  sandbox.setBusyFlags(true, true)
  sandbox.closeSessionStream()
  const after = sandbox.read()
  assert.equal(sandbox.watermarkOf('s1'), -1, 'the per-session watermark is released')
  assert.equal(after.tokenStream, null, 'and the half-finished token buffer with it')
  assert.equal(after.sessionStream, null)
  assert.equal(after.streamConnected, false)
  assert.deepEqual(after.streamEvents, [])
  assert.deepEqual(after.olderEvents, [])
  assert.equal(after.olderHasMore, false)
  assert.equal(after.olderBusy, false)
  assert.equal(after.olderExhausted, false)
  assert.equal(after.streamProjections, null)
  assert.equal(after.streamRevision, 0)
  assert.equal(after.pendingSyncTimer, null)
  assert.equal(after.projectionsSyncTimer, null, 'the projections refresh timer dies with the stream too')
  assert.equal(after.streamRenderFrame, null)
  assert.deepEqual(sandbox.calls, ['source', 'raf', 'timeout', 'skeleton', 'stale'], 'every handle and timer it owns')
  // PRESENT VALUE, not a promise: the two fill loops still reset themselves inside their
  // own finally, so closeSessionStream does not clear them and an in-flight loop can keep
  // running against the session it started in. Registered for WP-PERF (X3-7) — read this
  // pair as "not done", never as "done".
  assert.equal(after.fillBusy, true, 'fillBusy is NOT reset here today')
  assert.equal(after.olderRunBusy, true, 'olderRunBusy is NOT reset here today')
  const closing = between('function closeSessionStream(', 'function applyHistory(')
  assert.ok(!closing.includes('fillBusy'), 'the source says the same')
  assert.ok(!closing.includes('olderRunBusy'), 'and so for the older-page loop')
  assert.ok(
    between('async function ensureTranscriptFilled()', 'function oldestEventSeq()').includes('finally{fillBusy=false}'),
    'the reset that does exist lives in the function that sets it',
  )
  assert.ok(
    between('async function loadOlder()', 'function syncTurnStatus()').includes('olderRunBusy=false'),
    'and the same holds for the older-page loop',
  )
})

// ---------------------------------------------------- SEAM-3 brand row on the mobile pages
//
// The wordmark routes sit behind the pairing gate, and the pages served to a phone that
// has NOT paired yet pointed their header images straight at them: a 401 and an empty
// header slot for exactly the audience that cannot fix it. Until the bridge hands the
// data URI over (WP-BRIDGE-EXTRA), these pages render a plain-text brand row instead of
// a broken image, and with an icon in hand they render that icon.

const GATED_BRAND = 'src="/brand-logo'
const ICON_URI = 'data:image/png;base64,AA=='

test('SEAM-3 the reconnect and disconnected pages emit no gated brand route', () => {
  // /disconnected is served by THIS renderer (lib/bridge.js routes both /reconnect and
  // /disconnected through renderMobileReconnectPage), so each shape the bridge uses is
  // checked: interactive LAN, tunnel, expired tunnel, no saved session, nonced.
  const variants = [
    renderMobileReconnectPage('zh', 'lan', {}),
    renderMobileReconnectPage('en', 'tunnel', {}),
    renderMobileReconnectPage('zh', 'tunnel', { expired: true }),
    renderMobileReconnectPage('zh', 'lan', { resumeUnavailable: true }),
    renderMobileReconnectPage('en', 'lan', { nonce: 'abc123' }),
  ]
  for (const html of variants) {
    assert.ok(!html.includes(GATED_BRAND), 'no image may point at a gated route')
    assert.ok(!html.includes('/brand-logo'), 'not even as an unused fallback string')
    assert.ok(
      html.includes('<header class="pk-brand"><span class="pk-wordmark">Pocket</span></header>'),
      'a text-only Pocket wordmark stands in, wearing the same brand row as every other page',
    )
    assert.ok(
      html.includes('<p class="pk-quote" lang="en"><span>Curiouser and curiouser!</span></p>'),
      'the tagline sits in the shared quote slot',
    )
  }
})

test('SEAM-3 with an icon in hand the brand row renders it', () => {
  const html = renderMobileReconnectPage('zh', 'lan', { icon: ICON_URI })
  assert.ok(html.includes('src="' + ICON_URI + '"'), 'the data URI is what the phone loads')
  assert.ok(!html.includes(GATED_BRAND), 'and the gated route is still absent')
  const pin = renderPairingPinPage('zh', ICON_URI)
  assert.ok(pin.includes('src="' + ICON_URI + '"'), 'the twin PIN card renders its icon the same way')
  const bare = renderPairingPinPage('zh', null)
  assert.ok(!bare.includes('/brand-logo'), 'the twin drops its gated fallback too')
  assert.ok(!bare.includes('<img'), 'and shows no image at all when there is nothing to show')
})

// ---------------------------------------------------------------------------
// 2026-11-20 session-sync-placeholder — the sync wait row and the blank session
// ---------------------------------------------------------------------------

test('W taskState never reports running for a blank session', () => {
  const state = extractFunction(js, 'taskState')
  const taskState = new Function(`${state}; return taskState`)()
  assert.equal(taskState({ blank: true }), 'blank', 'a session with no sent messages is blank')
  assert.notEqual(taskState({ blank: true }), 'running', 'and it must never light the running dot (T5.2)')
  assert.notEqual(taskState({ blank: true, running: undefined, descendantRunning: undefined }), 'running', 'nor by omission of the flags')
})

test('W the sync wait is a centred full-screen overlay shipped as static four-state DOM, not a wait row in the transcript', () => {
  const html = renderMobilePage({ locale: 'zh', boot: null })
  assert.match(html, /<div id="syncOverlay" class="switch-overlay pk pk--chat"[^>]*hidden>/, 'full-screen Pocket overlay ships hidden')
  assert.match(html, /<div data-chat-panel="loading"><div class="boot-steps"><div class="boot-step is-active" style="justify-content:center;white-space:nowrap"><span class="boot-step-label" style="flex:none">正在同步最新消息<\/span>/, 'the pending sync renders as a centred active step with the neutral syncing copy')
  assert.match(html, /<div class="pk-rail" id="chatSyncRail">/, 'inside the shared rail/card, not an inline wait row in #messages')
  assert.equal(js.includes('syncOverlayHtml'), false, 'the old JS-injected overlay builder is gone')
  assert.ok(js.includes('function setChatSyncState(state)'), 'state switching is the only runtime overlay writer')
})

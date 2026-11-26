// Regression assertions for change 2026-11-15-bugfix-pocket-glide-reentry-sync.
// R1: a cached-shell re-entry reconciles the list once, with this trip's fingerprint,
// before the first LIST_POLL_MS beat; the SW rejects unmarked and consent-followed 200s.
// R2: a first frame that already painted is not repainted whole on catch-up.
// Scoped: every assertion names its artifact (shipped js / SW script / lib/pages.js source)
// and its enclosing function or anchor; negative guards also count synonym variants.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets, renderServiceWorker } from '../lib/pages.js'

const NL = String.fromCharCode(10)
const js = mobilePageAssets({ locale: 'zh' }).js
const sw = renderServiceWorker()
const src = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
const rowHtml = '<html><script>window.__POCKET_BOOT__=' + JSON.stringify({ ws: { items: [] }, sess: { items: [{ sessionId: 's1' }] } }) + '</script></html>'

const count = (hay, needle) => hay.split(needle).length - 1
const has = (hay, needle) => hay.indexOf(needle) !== -1
function slice(hay, start, end) {
  const a = hay.indexOf(start)
  assert.notEqual(a, -1, 'start anchor missing: ' + start)
  const b = hay.indexOf(end, a + start.length)
  assert.notEqual(b, -1, 'end anchor missing: ' + end)
  return hay.slice(a, b + end.length)
}
function extractFunction(hay, name) {
  let start = hay.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, 'function ' + name + ' not found in scoped artifact')
  if (hay.slice(start - 6, start) === 'async ') start -= 6
  const i = hay.indexOf('{', start)
  let depth = 0
  for (let j = i; j < hay.length; j += 1) {
    if (hay[j] === '{') depth += 1
    else if (hay[j] === '}') { depth -= 1; if (depth === 0) return hay.slice(start, j + 1) }
  }
  throw new Error('unbalanced braces extracting ' + name)
}

// 2026-11-21 审查 Major 1：轮询链被提到数据腿之前（超时不再连坐跳掉整条 60 秒链），
// 因此本切片的右端改成尾巴末端，不再是 startListPoll();。
const bootBranch = slice(js, 'if(handoff){applyBootData(boot)', 'scheduleOpenedMapSync();void pullOpenedMapRemote();')
const fillList = extractFunction(js, 'fillListFromServer')
const firstFrameToCatchup = slice(js, 'const painted=poolFresh&&paintInstantSession()', "painted||paintInstantHistory(windowEvents(),streamProjections);if(activeSession===id&&$('messages').querySelector('.message:not(.earlier-msg)'))hideSyncOverlay()}")
const paintMessagesBody = slice(js, 'function paintMessages(box,messages,opts={}){', 'syncScrollAnchors()')

// --- R1 / Task 1 -----------------------------------------------------------

test('R1 AC1 new path: the re-entry arm reconciles once, and the poll is armed before the data leg', () => {
  assert.equal(count(bootBranch, "if(window.__POCKET_BOOT_STATE__==='shell')"), 1, 'guard present exactly once')
  // Anchor followed to the marked form by change 2026-11-18-bugfix-pocket-glide-reentry-reconcile-freshness
  // T2: this call now carries {reentry:true} so the bridge can force a real catalogue read.
  // invariant (exactly one reconciliation per trip) unchanged; assertion is stronger (marker checked).
  // 2026-11-18 重进并发腿：这一句仍是本趟唯一的列表重对账，但改成与尾巴腿同一同步点发射的
  // Promise.all（不再是 void fire-and-forget）；标记、次数、「不推迟到定时器」三条不变式不动。
  assert.equal(count(bootBranch, 'fillListFromServer({reentry:true})'), 1, 'exactly one list reconciliation in this trip, carrying the reentry marker')
  assert.equal(count(bootBranch, 'bootListPartial=false;'), 1, 'the gate that would issue a 2nd list read is suppressed')
  assert.equal(count(bootBranch, "rpc('session.list'"), 0, 'no direct rpc in the arm (synonym variant)')
  assert.equal(count(bootBranch, 'listPing'), 0, 'no listPing-style direct call (synonym variant)')
  const firstFrame = bootBranch.indexOf('renderWorkspaces();')
  const reentry = bootBranch.indexOf("if(window.__POCKET_BOOT_STATE__==='shell')")
  assert.ok(firstFrame !== -1 && reentry > firstFrame, 'first frame -> reconciliation (symbol order)')
  assert.equal(
    has(js, 'startListPoll();if(handoff){applyBootData(boot)'),
    true,
    'the poll chain is armed BEFORE the data leg, so a 12s timeout cannot skip it (2026-11-21 review Major 1)'
  )
})

test('R1 AC1 one round trip carries this trip fingerprint', () => {
  assert.equal(count(fillList, 'const sessReq=listFingerprint?{fingerprint:listFingerprint}:{};'), 1, 'fingerprint is reused, not cleared or forged')
  // 2026-11-18 人为超时全撤：重进那趟把第三参显式写成 0（不限时），非重进仍传 undefined 走默认。
  // 断言改成前缀匹配，次数不变式（一趟只发一次 session.list）不放松。
  assert.equal(count(fillList, "rpc('session.list',sessReq"), 1, 'exactly one session.list round trip')
  assert.equal(
    count(fillList, "rpc('session.list',sessReq,reentry?RPC_NO_TIMEOUT:undefined)"),
    1,
    'the re-entry trip asks for no artificial timeout; other callers keep the default budget'
  )
  assert.equal(has(js, 'try{const fp=sessionStorage.getItem(' + "'dsh_pocket_list_fp'" + ');if(fp)listFingerprint=fp}catch{}'), true, 'this trip restores its fingerprint from sessionStorage')
})

test('R1 AC2 full items rebuild sessionSummaries, notModified does not', () => {
  const sandbox = () => {
    const spy = { rebuilds: 0, fingerprints: [] }
    const params = ['setListFingerprint','setConnectionMode','workspaces','hiddenWsListed','hiddenWsSessionIds','pendingCreatedSessions','applyPendingCreatedSessions','archivedSessionIds','pinnedSessionIds','subagentRowsByParent','splitSubagentRows','sessionSummaries','projectSessionRows','bootListPartial','activeSession','subagentView','renderSubagentBar','applyBootTails','bootSettings','busyEnter','performanceUsage','teamState','botStage','L','syncPendingQuestion','pendingQuestion','ih','expandedWsIds','globalThis']
    const body = extractFunction(js, 'applyBootData') + NL + 'return function (b) { applyBootData(b); return { sessionSummaries: sessionSummaries, bootListPartial: bootListPartial }; }'
    const values = [
      (v) => spy.fingerprints.push(v), () => {}, [], false, [], [], (w, p) => p, [], [], {},
      (items) => items || [], 'SENTINEL', (items) => { spy.rebuilds += 1; return [{ projected: true, n: (items || []).length }] },
      false, null, false, () => {}, () => {}, null, 'queue', 'detailed', null, () => [], {}, () => {}, null, false, new Set(), {},
    ]
    const run = new Function(...params, body)(...values)
    return { run, spy }
  }
  const full = sandbox()
  const rebuilt = full.run({ ws: { items: [] }, sess: { items: [{ sessionId: 's-new', updatedAt: 1000 }], partial: false } })
  assert.equal(full.spy.rebuilds, 1, 'full items rebuild sessionSummaries once')
  assert.notEqual(rebuilt.sessionSummaries, 'SENTINEL')
  assert.equal(rebuilt.sessionSummaries[0].projected, true, 'the new session row is in the rebuilt summaries')
  const same = sandbox()
  const untouched = same.run({ ws: { items: [] }, sess: { notModified: true, fingerprint: 'fp-2' } })
  assert.equal(same.spy.rebuilds, 0, 'notModified:true does not rebuild sessionSummaries')
  assert.equal(untouched.sessionSummaries, 'SENTINEL', 'the old rows survive')
  assert.deepEqual(same.spy.fingerprints, ['fp-2'], 'fingerprint is honored even on notModified (payload-saving contract)')
})

test('R1 AC3 a new session is unread and drives the red-dot flag', () => {
  const parts = ['taskState','isNoticeUnread','isSessionUnread','wsFlagOf'].map((n) => extractFunction(js, n))
  for (const p of [parts[0], parts[1], parts[3]]) assert.ok(p.length > 100, 'function extracted in full (no degenerate mini-declaration)')
  // isSessionUnread is DELIBERATELY thin since 2026-11-20 (blank is its only extra gate,
  // the rest is delegated) — pin the delegation instead of loosening the length guard.
  assert.ok(parts[2].length > 20, 'the thin wrapper is extracted in full')
  assert.equal(count(parts[2], 'isNoticeUnread('), 1, 'isSessionUnread delegates to isNoticeUnread — a wrapper, not an emptied stub')
  assert.ok(parts[2].includes('!(s&&s.blank)&&'), 'the blank veto is still in the wrapper — a body that kept only the delegation would read blank shells as unread')
  const api = new Function('openedAtLedgerReady','UNREAD_RECENCY_MS', parts.join(NL) + NL + 'return { isSessionUnread: isSessionUnread, wsFlagOf: wsFlagOf }')(true, 86400000)
  const row = { sessionId: 's-new', updatedAt: Date.now() - 1000 }
  assert.equal(api.isSessionUnread(row, 0, null), true, 'new row with recent updatedAt is unread')
  assert.equal(api.isSessionUnread(row, 0, 's-new'), false, 'same session as activeId is not unread (counter-example)')
  assert.equal(api.wsFlagOf(row, {}, null), 'wsNewDone', 'red-dot flag is driven by isSessionUnread')
  assert.equal(api.wsFlagOf(row, {}, 's-new'), null, 'active session does not light the red dot')
  assert.equal(count(extractFunction(js, 'wsFlagOf'), "if(state!=='running'&&isSessionUnread(s,at,activeId))return'wsNewDone'"), 1, 'wsFlagOf scoped call site')
})

test('R1 AC4 LIST_POLL_MS stays 60000 and the re-entry does not wait for it', () => {
  assert.equal(count(js, 'const LIST_ROWS_MAX=25,LIST_POLL_MS=60000;'), 1, 'the 60s beat is intact (no high-frequency downgrade)')
  assert.equal(has(extractFunction(js, 'startListPoll'), 'LIST_POLL_MS'), true, 'startListPoll still schedules on LIST_POLL_MS')
  const guard = slice(bootBranch, "if(window.__POCKET_BOOT_STATE__==='shell')", 'fillListFromServer({reentry:true})')
  assert.equal(count(guard, 'setTimeout'), 0, 'the reconciliation is not deferred to a timer')
  assert.equal(count(bootBranch, 'fillListFromServer({reentry:true})'), 1, 'this trip completes the reconciliation once, carrying the reentry marker, without the poll beat')
})

// --- R1 AC5 / the service worker (assert.rejects, never assert.throws) ---

function swFns(log) {
  const parts = [extractFunction(sw, 'storeShell'), extractFunction(sw, 'revalidateShell')]
  for (const p of parts) assert.ok(p.length > 100, 'SW function extracted in full')
  const body = parts.join(NL) + NL + 'return { storeShell: storeShell, revalidateShell: revalidateShell }'
  const make = new Function('Response','caches','fetch','URL','setTimeout','hasRows','SHELL_MAX_CHARS','SHELL_WAIT_MS','V','SHELL', body)
  return (fetchImpl) => make(
    Response,
    { open: async () => ({ put: async (k) => { log.puts.push(String(k)) }, match: async () => undefined }) },
    fetchImpl, URL, () => 0,
    (t) => typeof t === 'string' && t.includes('"ws":') && t.includes('"sess":{"items":[{"'),
    65536, 10000, 'pocket-v3', '/__shell__',
  )
}
const hasRowsDoc = (marker) => new Response(rowHtml, { status: 200, headers: marker ? { 'content-type': 'text/html', 'x-pocket-cache': 'app' } : { 'content-type': 'text/html' } })
const fakeRes = (url, marker) => ({ url, ok: true, status: 200, headers: { get: (k) => (k === 'x-pocket-cache' ? marker : 'text/html') }, clone() { return this }, text: async () => rowHtml })

test('R1 AC5 SW: a 200 without x-pocket-cache is not written to the shell', async () => {
  const log = { puts: [] }
  await swFns(log)(async () => hasRowsDoc(false)).storeShell(hasRowsDoc(false))
  assert.equal(log.puts.length, 0, 'unmarked response is refused even though hasRows passes')
})

test('R1 AC5 SW: a marked full response is still stored (original capability)', async () => {
  const log = { puts: [] }
  await swFns(log)(async () => hasRowsDoc(true)).storeShell(hasRowsDoc(true))
  assert.deepEqual(log.puts, ['/__shell__'], 'the marked document still lands in /__shell__')
})

test('R1 AC5 SW: a 303 -> /consent followed 200 is rejected, not treated as list success', async () => {
  const log = { puts: [] }
  const fns = swFns(log)(async () => fakeRes('https://pocket.test/consent?next=/', 'app'))
  await assert.rejects(fns.revalidateShell(), (e) => e && e.consentGate === true, 'consent-followed 200 carries consentGate=true')
  assert.equal(log.puts.length, 0, 'the consent document is not cached as a shell')
})

test('R1 AC5 SW: a normal revalidate still returns the fresh doc (original capability)', async () => {
  const log = { puts: [] }
  const fns = swFns(log)(async () => fakeRes('https://pocket.test/?revalidate=1', 'app'))
  const res = await fns.revalidateShell()
  assert.equal(res.ok, true, 'the fresh document is returned to the navigation')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(log.puts.length, 1, 'and the marked fresh doc is written to the shell')
})

test('R1 AC5 zero-round-trip cached answer is intact', () => {
  assert.equal(count(sw, 'if(cached){event.waitUntil(revalidateShell().catch(()=>{}));return cached}'), 1, 'cached answer is returned without waiting on the network')
})

test('R1 AC6 old path unchanged, no switch introduced', () => {
  assert.equal(has(bootBranch, '}else{await loadListData()}'), true, 'cold start still takes loadListData()')
  assert.equal(count(js, 'if(bootListPartial&&boot!==handoffBoot)void fillListFromServer();'), 1, 'the original partial-boot gate is intact')
  const guard = slice(bootBranch, "if(window.__POCKET_BOOT_STATE__==='shell')", 'fillListFromServer({reentry:true})')
  assert.equal(count(guard, 'sessionStorage.getItem'), 0, 'no new config switch read in the re-entry arm')
  assert.equal(count(guard, 'localStorage.getItem'), 0, 'no new localStorage switch in the re-entry arm')
  assert.equal(has(src, "window.__POCKET_BOOT_STATE__==='shell'"), true, 'the guard reuses the bridge-produced boot state, not a new flag')
})

// --- R2 / Task 2 -----------------------------------------------------------

test('R2 AC1 the painted guard skips the whole repaint on catch-up', () => {
  assert.equal(count(firstFrameToCatchup, 'painted||paintInstantHistory(windowEvents(),streamProjections)'), 1, 'guard present in the finally block')
  assert.equal(count(firstFrameToCatchup, 'kr=0;paintInstantHistory('), 0, 'the old unconditional repaint is gone (negative guard)')
  const calls = []
  const fn = new Function('painted','paintInstantHistory','windowEvents','streamProjections','entryToken','kr',
    slice(firstFrameToCatchup, 'if(entryToken===kr){', 'paintInstantHistory(windowEvents(),streamProjections)') + '}' + NL + 'return true')
  fn(true, () => calls.push(1), () => [], {}, 1, 1)
  assert.equal(calls.length, 0, 'painted=true: zero whole repaints on catch-up')
  fn(false, () => calls.push(1), () => [], {}, 1, 1)
  assert.equal(calls.length, 1, 'painted=false: the original fallback repaint still runs (old path)')
})

test('R2 AC1 covering innerHTML= count is 0 in the interval; every synonym variant adjudicated', () => {
  const variants = ['box.innerHTML=', "paintMessages(", 'flushStreamRender', 'insertAdjacentHTML', 'outerHTML=']
  const readings = {}
  for (const v of variants) readings[v] = count(firstFrameToCatchup, v)
  assert.equal(readings['box.innerHTML='], 0, 'no box.innerHTML= in first-frame -> catch-up')
  assert.equal(readings['paintMessages('], 0, 'no direct paintMessages( call in the interval')
  assert.equal(readings.flushStreamRender, 0, 'no flushStreamRender in the interval')
  const clears = count(firstFrameToCatchup, "$('messages').innerHTML=''")
  assert.ok(clears <= 1, 'the only clear is the !painted fallback (no first frame), not the catch-up path')
  assert.equal(has(paintMessagesBody, 'box.innerHTML=earlierPartsHtml()'), true, 'the single covering assignment lives in paintMessages, outside the interval')
  assert.equal(has(extractFunction(js, 'paintOlder'), "insertAdjacentHTML('beforebegin'"), true, 'incremental prepend is the catch-up mechanism')
})

test('R2 AC2 incremental prepend keeps rendered node identity (sampled nodes >= 1)', () => {
  const calls = []
  const fullPaints = []
  const part = extractFunction(js, 'paintOlder')
  assert.ok(part.length > 200, 'paintOlder extracted in full')
  const fn = new Function('renderMessage','markHistoryTail','bindOpenState','paintProbe','subagentView','stickToBottom','followStream', part + NL + 'return paintOlder')
  const nodeRef = { insertAdjacentHTML: (pos, html) => calls.push({ pos, html }) }
  let inner = 'SENTINEL'
  const box = {
    querySelectorAll: () => [nodeRef], clientWidth: 390,
    get innerHTML() { return inner },
    set innerHTML(v) { inner = String(v); fullPaints.push(1) },
  }
  const paintOlder = fn((m) => '<div>' + (m.text || '') + '</div>', undefined, undefined, undefined, false, false, false)
  const ok = paintOlder([{ text: 'older' }], box, [{ text: 'older' }])
  assert.equal(ok, true, 'the sampled node count is 1 (>= 1) and the prepend succeeds')
  assert.equal(box.querySelectorAll(':scope > .message')[0], nodeRef, 'the rendered node reference is preserved')
  assert.equal(typeof nodeRef.insertAdjacentHTML, 'function', 'the sampled node was not discarded')
  assert.equal(fullPaints.length, 0, 'no covering innerHTML= assignment')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].pos, 'beforebegin', 'catch-up goes through incremental insertAdjacentHTML')
})

test('R2 AC3 keepAnchor contract intact, no new threshold', () => {
  assert.equal(count(paintMessagesBody, 'const keepAnchor=(!stickToBottom&&skipAnchorOnce!==true&&typeof followStream!=='), 1, 'keepAnchor is read from the existing anchor helper')
  assert.equal(count(paintMessagesBody, 'readTranscriptAnchor(box):null'), 1, 'no new numeric threshold introduced')
  assert.equal(count(paintMessagesBody, 'restoreTranscriptAnchor(box,keepAnchor)'), 1, 'anchor is restored after the paint')
  assert.equal(count(paintMessagesBody, 'const readerAway=typeof isNearBottom==='), 1, 'readerAway continuity is intact')
  const frameArm = slice(js, 'sessionBlank=summary?.blank??true;followStream=true;', 'openRealtime(id);')
  assert.equal(count(frameArm, 'followStream=true;'), 1, 'followStream=true is set in the same first-frame arm (scoped)')
})

test('R2 AC4 paintInstantSession before openRealtime; return cached intact', () => {
  const p = firstFrameToCatchup.indexOf('paintInstantSession()')
  const r = firstFrameToCatchup.indexOf('openRealtime(id)')
  assert.ok(p !== -1 && r !== -1 && p < r, 'paintInstantSession() precedes openRealtime(id)')
  assert.equal(count(sw, 'if(cached){event.waitUntil(revalidateShell().catch(()=>{}));return cached}'), 1, 'return cached shape not inverted')
})

test('R2 AC5 one-screen pool snapshot intact, whole-transcript cache retired', () => {
  assert.equal(count(js, 'const LIST_ROWS_MAX=25,LIST_POLL_MS=60000;'), 1, 'the surviving display caps stay on one line')
  assert.equal(count(js, 'const TAIL_CACHE_MAX=64;'), 1, 'pool cap is a named constant')
  const instant = extractFunction(js, 'paintInstantSession')
  assert.equal(count(instant, 'tailCache.get(activeSession)'), 1, 'one-screen pool branch intact')
  assert.equal(count(instant, 'return false'), 1, 'the no-snapshot fallback is intact')
  assert.equal(count(js, 'sessionCache'), 0, 'whole-transcript cache symbol retired')
  assert.equal(count(js, 'evictSessionCache'), 0, 'whole-transcript LRU retired')
  assert.equal(count(js, 'SESSION_CACHE_MAX'), 0, 'whole-transcript cap retired')
  assert.equal(count(js, 'SESSION_CACHE_FRESH_MS'), 0, 'whole-transcript freshness window retired')
})

// --- R5 / 16 symbols, code vs comment split (scoped to lib/pages.js source) ---

test('R5 the 16 symbols still have code hits; comment hits are reported separately', (t) => {
  const SYMBOLS = ['loadListData','fillListFromServer','notModified','paintInstantSession','openRealtime','paintMessages','revalidateShell','storeShell','hasRows','startListPoll','resumeOnReturn','isSessionUnread','tailArmedAt','sessionSummaries','LIST_POLL_MS','EVENTS_POLL_BASE_MS']
  const codeHits = {}
  const commentHits = {}
  for (const sym of SYMBOLS) { codeHits[sym] = 0; commentHits[sym] = 0 }
  for (const line of src.split(NL)) {
    const trimmed = line.trim()
    const isComment = trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('<!--')
    for (const sym of SYMBOLS) {
      if (line.indexOf(sym) === -1) continue
      if (isComment) commentHits[sym] += 1
      else codeHits[sym] += 1
    }
  }
  for (const sym of SYMBOLS) {
    assert.ok(codeHits[sym] >= 1, 'R5 symbol has a code hit: ' + sym + ' (code=' + codeHits[sym] + ', comment=' + commentHits[sym] + ')')
  }
  t.diagnostic('R5 code/comment split: ' + JSON.stringify(SYMBOLS.map((s) => [s, codeHits[s], commentHits[s]])))
})

// Navigation and the landing list clock (reworked 2026-10-13, 0.4.37).
//
// The phone's view switch is a SPA (`history.pushState`, no document reload).
// 0.4.17 gated the back-navigation re-fetch behind a freshness window because
// the repaint flung the scroll to the top. 2026-10-13 the user ruled the other
// way: a returning reader must see the truth immediately (「进入到主页面的时
// 候就马上一次刷新」), a landing left standing re-reads on the slow LIST_POLL_MS
// clock, and the scroll problem is solved where it lives — a render whose
// markup did not change leaves the DOM (and the scroll position) untouched.
//   A. back to the list  → always a quiet resume (resumeOnReturn); repaint only
//      on real change; the spinner belongs to the manual button alone;
//   A2. the re-read glows while it travels (0.4.39): the header spinner plus a
//       slight list dim — the poll (section E) stays silent by design;
//   B. landing standing  → the quiet LIST_POLL_MS poll (see section E);
//   C. into a session    → an instant paint seeds `lastHistoryKey` with the
//      SAME expression `applyHistory` uses, so a follow-up fetch that changes
//      nothing repaints nothing (and does not yank the transcript to the
//      bottom).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets } from '../lib/pages.js'

const js = mobilePageAssets({ locale: 'zh' }).js
const css = mobilePageAssets({ locale: 'zh' }).css

const sliceTo = (start, end) => {
  const from = js.indexOf(start)
  assert.ok(from >= 0, `${start} is gone from the page script`)
  const to = end === null ? js.length : js.indexOf(end, from)
  assert.ok(to > from, `${end} no longer closes ${start}`)
  return js.slice(from, to)
}

// ---------------------------------------------------------------------------
// A — the list read on back-navigation is unconditional; the paint is not
// ---------------------------------------------------------------------------

test('A the navigation caps live together as named constants', () => {
  assert.match(js, /const LIST_ROWS_MAX=\d+,LIST_POLL_MS=\d+;/, 'the navigation caps live together as named constants')
})

test('A going back re-fetches unconditionally — the 0.4.17 window is retired', () => {
  // 用户 2026-10-13：「进入到主页面的时候就马上一次刷新」。A reader who taps a
  // row, reads the reply and comes back wants the CURRENT row, not the one they
  // left behind — no age window decides otherwise.
  // 2026-10-15 改为静默后台读：返回主页不再 await 一次带 spinner 的 refreshList，
  // 而是 void resumeOnReturn(true) 在后台补读，读完有变才重绘，期间可直接点
  // （「刷新就在背后偷偷刷新呗，先让用户再点呗」）。无条件读的契约不变，只是不再
  // 让读者等：spinner/400ms 底噪/错误横幅全部只属于手动刷新钮。
  const leaving = sliceTo('async function showSessionList(){', 'function paintInstantHistory')
  assert.match(
    leaving,
    /\$\('sessionsView'\)\.classList\.add\('active'\);[\s\S]*?void resumeOnReturn\(true\);startListPoll\(\)\}/,
    'the fetch is unconditional and arming the clock is the last statement of the leave path',
  )
  assert.ok(!leaving.includes('LIST_FRESH_MS'), 'no freshness window survives')
  assert.ok(!leaving.includes('wasLive'), 'no live-ness gate survives — every return re-reads')
})

test('A an unchanged catalogue repaints nothing, so the mandatory re-fetch keeps the scroll', () => {
  // innerHTML always rebuilds nodes, even for an identical string — the 0.4.17
  // scroll complaint lived exactly there. The repaint now happens only when the
  // markup actually differs.
  const render = sliceTo('function renderWorkspaces(){', 'function timeFor')
  // 0.4.6x: the renderer builds markup from the cards list (the workspace cards plus
  // the「未分组」bucket) instead of the workspaces array, so the local-first rule is
  // asserted on the list it actually maps over.
  assert.match(render, /const cards=ungroupedCards\(\)/, 'the cards list is resolved up front')
  assert.match(render, /const html=cards\.map\(/, 'the markup is built into a local first')
  assert.match(render, /if\(host\.innerHTML!==html\)host\.innerHTML=html/, 'and assigned only when it differs')
})

test('A the manual refresh still forces the read', () => {
  // 2026-11-20 session-sync-placeholder: the header button is gone (user: it was
  // not discoverable). What still forces the truth: the error-box retry wired to
  // refreshList(true), and refreshList itself. No binding may come back.
  assert.ok(!js.includes('listRefresh'), 'the header refresh button is fully removed from the script')
  assert.match(js, /async function refreshList\(showFeedback=false\)\{beginListGlow\(\);try\{await loadListData\(\)/, 'refreshList itself never asks permission')
})

// ---------------------------------------------------------------------------
// A2 — the mandatory re-read is lubricated, not a hard cut (2026-10-13, 0.4.39)
//
// 0.4.37 made the return-to-landing re-fetch unconditional, but during the
// tunnel round-trip the stale snapshot just sat there with no signal and the
// fresh rows popped in after silence (user: 「中间加一个转圈圈的动画……不要
// 那种硬切过去，而是中间有一个润滑」). The glow rides the header refresh
// button (spinner, the pattern the manual button already had) plus a slight
// list dim; endListGlow keeps both on for ≥400ms so a fast read does not flash.
// ---------------------------------------------------------------------------

test('A2 the glow marks the list, with a 400ms floor', () => {
  // 2026-11-20 session-sync-placeholder: there is no header button anymore, so the
  // dim on #workspaces is the whole visibility story; the 400ms floor stays.
  const glow = sliceTo('function beginListGlow()', 'let tabWasHidden=document.hidden;')
  assert.match(glow, /function beginListGlow\(\)\{[\s\S]*?\$\('workspaces'\)\.classList\.add\('is-refreshing'\)/, 'begin dims the list while the read runs')
  assert.ok(!glow.includes('spinning'), 'no header button left to spin')
  assert.match(glow, /function endListGlow\(\)\{[\s\S]*?Math\.max\(0,400-\(Date\.now\(\)-listGlowAt\)\)/, 'end keeps the indicator on for at least 400ms — a fast read must not flash')
  assert.match(glow, /finally\{endListGlow\(\)\}\}/, 'refreshList retires the glow on success and failure alike')
})

test('A2 the glow covers the return paths, the quiet poll stays invisible', () => {
  // resumeOnReturn serves two masters: the reader who just came back (a tab
  // return, a bfcache restore — same surprise as back-navigation, same glow)
  // and the slow LIST_POLL_MS clock (must stay silent — a 60s visual pulse
  // would be noise). quiet already means "announce nothing", so it gates the
  // glow exactly as it gates the error banner.
  assert.match(js, /resumeInFlight=true;if\(!quiet\)beginListGlow\(\)/, 'a user-initiated resume glows')
  assert.match(js, /finally\{if\(!quiet\)endListGlow\(\);resumeInFlight=false\}\}/, 'and retires it even when the read fails')
  assert.match(js, /void resumeOnReturn\(true,true\)\.finally\(startListPoll\)/, 'the background poll stays quiet — no glow, no banner, and reads only the visible rows')
})

test('A2 the removed manual button leaves no binding behind', () => {
  // The old onclick painted and unpainted its own spinner with a bare 400ms
  // timeout; that logic lives in begin/endListGlow where every path shares it.
  // The header button was removed outright (2026-11-20 session-sync-placeholder),
  // so the guard went with it — a re-introduced button without this removal is
  // exactly the regression this negative assertion exists to catch.
  assert.ok(!js.includes("$('listRefresh')"), 'no onclick or lookup for the removed button may remain')
})

test('A2 the dim lives in the stylesheet and honours reduced motion', () => {
  assert.match(css, /\.workspaces\{[^}]*transition:opacity \.18s ease\}/, 'the container eases between opaque and dimmed')
  assert.match(css, /\.workspaces\.is-refreshing\{opacity:\.55\}/, 'the refresh state dims the standing rows instead of blanking them')
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.anchor-fab\{transition:none\}\.workspaces\{transition:none\}\}/, 'reduced motion switches the dim instantly, no ease')
})

// ---------------------------------------------------------------------------
// E — the landing keeps a slow clock of its own (2026-10-13, 0.4.37)
//
// Leaving a live session refreshed the list once, and then nothing on the
// landing ever moved again: schedulePoll exits on !activeSession, so the row
// kept its exit-moment state and timestamp until the reader happened to switch
// tabs back (the only other resumeOnReturn trigger). The poll closes that gap.
// ---------------------------------------------------------------------------

test('E the landing poll re-arms itself and reads through resumeOnReturn, quietly', () => {
  const poller = sliceTo('function stopListPoll()', 'function showToast')
  assert.match(
    poller,
    /listPoll=setTimeout\(\(\)=>\{listPoll=null;if\(document\.hidden\|\|activeSession\|\|draftWorkspaceId\)return;checkConnection\(\);void resumeOnReturn\(true,true\)\.finally\(startListPoll\)\},LIST_POLL_MS\)/,
    'one tick reads status and re-arms the next; an open chat, draft or hidden tab stops the chain — no background treadmill',
  )
  assert.match(
    js,
    /async function resumeOnReturn\(quiet,scoped\)\{[\s\S]*?if\(!quiet\)showError\('listError',e\)/,
    'a background miss must not flash the error banner — announcing failure stays the manual refresh button\'s job',
  )
})

test('E the poll lives exactly on the landing: armed on entry, disarmed into a chat', () => {
  const leaving = sliceTo('async function showSessionList(){', 'function paintInstantHistory')
  assert.match(leaving, /void resumeOnReturn\(true\);startListPoll\(\)\}/, 'back to the list refreshes quietly and arms the clock as its last statement')
  // 用户 2026-10-15：「从对话里面返回到主页的时候，它是要刷新的，但现在一刷新整个
  // 页面都变了……刷新就在背后偷偷刷新呗，先让用户再点呗」。返回主页不再 await 一次
  // 带 spinner 的 refreshList：列表已经在屏幕上（上次访问留下的），quiet resume 在后台
  // 补读，读完若内容有变才重绘，期间读者可以直接点。refreshList 只留给刷新钮。
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  // (2026-10-14 m02164②) entering a chat also hands the outgoing transcript to the
  // cache first — same statement sequence, one more step in the middle.
  assert.match(open, /clearTimeout\(poll\);stopListPoll\(\);[\s\S]*?if\(activeSession&&activeSession!==id\)resetEarlierParts\(\);closeSessionStream\(activeSession===id\);/, 'entering a session disarms it beside the session poll')
  const draft = sliceTo('function startDraftChat(workspaceId){', 'async function ensureSession()')
  assert.match(draft, /stopListPoll\(\);draftWorkspaceId=workspaceId;/, 'a new-chat draft counts as a chat too')
})

test('E the poll also stops for a hidden tab and restarts with the page', () => {
  assert.match(
    js,
    /pauseEventPolling\(\);stopListPoll\(\);return\}/,
    'hidden stops the chain — visibilitychange is what restarts it',
  )
  assert.match(
    js,
    /else\{if\(tabWasHidden\)void resumeOnReturn\(\);startListPoll\(\)\}void checkConnection\(\)/,
    'back on the landing the clock restarts (and the immediate resume still runs)',
  )
  // 2026-11-21 修复：轮询链移到分支之前，超时的那条数据腿不再把它整条跳掉。
  assert.match(
    js,
    /startListPoll\(\);if\(handoff\)\{applyBootData\(boot\)/,
    'boot arms it too — the landing is on screen from the first paint, and a data-leg throw cannot skip it',
  )
})

// ---------------------------------------------------------------------------
// C — the document says which transport it was served over
// ---------------------------------------------------------------------------

test('C a boot payload that names the transport sets it before the first stream', () => {
  // The page's `connectionMode` starts as 'lan' and used to be corrected only by
  // the first /api/status reply. On a tunnel that cost one EventSource that cannot
  // work there, open, and get torn down ~30s later (pocket.log: `session stream
  // closed … reason=client-close ms=30xxx`), with the first paint falling back to
  // the 900ms history timeout. The bridge now stamps `mode` into the payload it
  // already builds (see boot-landing.test.js); the page has to consume it in
  // applyBootData, which is the one function every boot route passes through and
  // which startup runs before it opens the focus session.
  const boot = js.slice(js.indexOf('function applyBootData(b){'), js.indexOf('function taskGlyph'))
  assert.match(
    boot,
    /if\(b\.mode==='tunnel'\|\|b\.mode==='lan'\)setConnectionMode\(b\.mode\);/,
    'a boot payload that names the transport goes through the one transport switch the page has',
  )
  const startup = sliceTo('let boot=takeHandoffBoot()', 'window.__pocketAppReady')
  assert.ok(
    startup.includes('applyBootData(boot)') && !startup.includes('openSession('),
    'the payload is consumed and startup never opens a session — the landing is the list (0.4.36)',
  )
})

test('REQ3 the handoff landing refills its short list like every other route', () => {
  // 用户 2026-10-15 REQ3：「进入对话以后的显示逻辑仍然有问题。24 小时之内的所有会话
  // 都应该显示出来，至少刚刚我进来就没显示」。boot 现在带全量会话行，首屏即完整、
  // bootListPartial 不再触发；但补拉路径保留作安全网。这里钉住：补拉以 bootListPartial
  // 为门、stash 源（boot===handoffBoot）除外（其首帧已完整），且首屏不再第二次取
  // /api/boot（2026-10-23 已删该回路）。
  const startup = sliceTo('let boot=takeHandoffBoot()', 'window.__pocketAppReady')
  assert.match(startup, /if\(bootListPartial&&boot!==handoffBoot\)void fillListFromServer\(\)/, 'the stash-sourced handoff boot is already complete, only other partial sources refill')
  assert.doesNotMatch(startup, /if\(!handoff&&bootListPartial\)/, 'the old handoff guard is what hid the rest of the 24h window')
  assert.doesNotMatch(
    startup,
    /reconcileBoot|bootFromCache/,
    'the inline payload is as fresh as this render, so the second /api/boot fetch stays deleted (2026-10-23)',
  )
})

test('REQ3 a completed refill clears the partial flag so the notice stops', () => {
  // Anchor followed to the new signature by change 2026-11-18-bugfix-pocket-glide-reentry-reconcile-freshness (T2 adds opts); assertion body unchanged.
  const fill = js.slice(js.indexOf('async function fillListFromServer(opts)'), js.indexOf('async function fillListFromServer(opts)') + 700)
  // Card 2026-12-06-fix-pocket-listing-titles-on-demand: this leg now titles the rows it
  // is about to paint, so the repaint is the same paint with titles already in hand.
  assert.match(fill, /bootListPartial=false;tListDeferred=false;listFull=true;await pt\(\)/, 'the full table replaces the short one, so the「正在重试」notice must go with it')
  assert.ok(js.includes('const pt=async()=>{await titlesWithin(titleRowsOnScreen());renderWorkspaces()}'), 'pt still titles before the repaint')
})

// ---------------------------------------------------------------------------
// D — the tunnel round trip starts under the finger
// ---------------------------------------------------------------------------

test('D pressing a row prefetches that session and nothing else', () => {
  assert.match(
    js,
    // reopen-delta: 缓存已有一包时按压不再发 history（否则重开仍多一次读）
    /function prefetchSession\(id\)\{if\(!id\|\|id\.startsWith\('pending:'\)\|\|openPrefetch\?\.sessionId===id\|\|tailCache\.get\(id\)\)return;/,
    'a provisional local id is never asked of the Host, and one press cannot queue two reads',
  )
  assert.match(
    js,
    /\$\('workspaces'\)\.onpointerdown=e=>\{const open=e\.target\.closest\('button\[data-action="open"\]'\);if\(open\)prefetchSession\(open\.dataset\.id\)\};/,
    'the prefetch hangs off pointerdown, so it fires while the tap is still travelling',
  )
})

test('D the prefetch is consumed once, bounded in time, and never replaces a failed read', () => {
  const load = js.slice(js.indexOf('async function loadHistory(initial,force)'), js.indexOf('const FALLBACK_IMAGE_LIMITS'))
  assert.match(load, /Date\.now\(\)-openPrefetch\.at<4000/, 'a prefetch older than a few seconds is a stale transcript, not a fast one')
  assert.match(load, /openPrefetch&&openPrefetch\.sessionId===sessionId&&Date\.now\(\)-openPrefetch\.at<4000\?openPrefetch:null;openPrefetch=null;/, 'consumed by id and cleared before the await')
  assert.match(load, /pref\.promise\.then\(\(v\)=>v\?\?hist\(\)\)/, 'a rejected prefetch falls back to a real read — the wait is never lost')
  assert.equal((load.match(/openPrefetch=null/g) ?? []).length, 1, 'exactly one place retires the prefetch — a second would mean a second consumer nobody asked for')
})

// ---------------------------------------------------------------------------
// B — a paint seeds the history key, so an identical fetch paints nothing
// ---------------------------------------------------------------------------

test('B the instant paint seeds lastHistoryKey with the exact expression applyHistory compares', () => {
  // 2026-10-22：比键的首项成了 `streamConnected&&agentRunning?null:messages`（流式期不拿消息
  // 参与比对，否则每 250ms 轮询必判「变了」而整屏重建），两条表达式仍然必须逐字一致。
  const key = /\[streamConnected&&agentRunning\?null:messages,agentRunning,currentTodos,todoExpanded\]/
  const instant = sliceTo('function paintInstantHistory(events,projections){', 'function paintInstantSession')
  const apply = sliceTo('function applyHistory(value,pending,initial){', 'function flushStreamRender')
  assert.match(instant, /lastHistoryKey=JSON\.stringify\(/, 'the instant paint records what it painted')
  assert.match(instant, key, 'and records it with the same tuple')
  const instantKey = instant.match(/JSON\.stringify\((\[[^\]]*\])\)/)[1]
  const applyKey = apply.match(/JSON\.stringify\((\[[^\]]*\])\)/)[1]
  assert.equal(instantKey, applyKey, 'the two key expressions must stay byte-identical or the dedupe silently dies')
  // 2026-11-22 修复：键里原有的 `pendingQuestion?.rpcId||null` 一项已删——rpcId 每次重投都在换，
  // 留在键里等于每拍判「变了」而整屏重建；问答卡本身不走 paintMessages（applyHistory 开头已 syncPendingQuestion）。
  assert.ok(!instantKey.includes('rpcId'), 'the rpcId must stay out of the key: it changes on every delivery and would repaint the whole transcript')
  // 2026-11-04：画句从「按视口高裁到够一屏」改成整份画（已装内容必须首帧全在），
  // 锚点随表达式改字面；钉的语义不变——取键点必须在画之前。
  assert.ok(instant.indexOf('lastHistoryKey=') < instant.indexOf('paintMessages(box,messages,{'), 'the key is taken before the paint, like applyHistory does')
})

test('B a re-entry that did not paint leaves the box empty, never a skeleton', () => {
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  // R14-4.6：判定没变（painted＝像素到底落没落，不是一个分支跑没跑），变的是落地
  // 表达式——R14 把 entryToken 与地图命中合成一句、painted 单独一句并紧跟「没画就清空」。
  // 这里钉新的逐字表达式；「空容器」与「无骨架」由下面两条继续钉。
  assert.match(
    open,
    /let painted=poolHit&&!sessionBlank&&paintInstantSession\(\)&&!!\$\('messages'\)\.querySelector\('\.message'\)/,
    'painted is the real question: did pixels land, not did a branch run (R14-4.6)',
  )
  // R14-4.3：会话打开路径（命中/未命中/补拉/失败）一律不许出现骨架或占位文案，
  // 「允许 loadingShell() 的场景」为空集。原来这条断言要求
  // `if(!painted)$('messages').innerHTML=loadingShell()`，后来改成
  // `if(!painted)$('messages').innerHTML=''`；本卡把两处空串改写为
  // `waitRowHtml()`（sessionBlank 时返回空串，blank 会话仍是空容器），
  // 断言随之钉新形态；「无骨架」与「无 loadingShell」两条继续钉。
  // 2026-12-08 本卡：未上屏的判定改为「盒子里的正文不属于 target 会话就立刻 show」，
  // 600ms arm 时钟已删（归属判定见下方 W2）。
  assert.match(open, /if\(painted\|\|sessionBlank\|\|tailPending\.has\(id\)\)hideSyncOverlay\(\);else showSyncOverlayFor\(id\)/, 'an unpainted entry shows the centred sync overlay at once when the transcript belongs to another session')
  assert.ok(!open.includes('loadingShell()'), 'and no skeleton is written on any path through openSession (R14-4.3)')
})

// ---------------------------------------------------------------------------
// F — a session-to-session jump hands the transcript over instead of dropping it
// (2026-10-14 m02164②: 「返回的时候为什么又要把这个会话加载了？这不是已经加载好了的吗」)
// ---------------------------------------------------------------------------

test('F leaving one chat for another drops the outgoing transcript — the one-screen pool is the only cache', () => {
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  assert.match(
    open,
    /if\(activeSession&&activeSession!==id\)resetEarlierParts\(\);closeSessionStream\(activeSession===id\);/,
    'a real switch closes the stream, so streamEvents/olderEvents are dropped and returning starts from the last pool screen',
  )
  assert.equal(
    open.includes('sessionCache.set(activeSession'), false,
    'no whole-transcript stash: the only persisted shape is the tailCache one-screen pack',
  )
  assert.equal(open.indexOf('resetEarlierParts();closeSessionStream(activeSession===id)') > open.indexOf('const seq=++openSeq'), true,
    'the teardown strictly follows the token bump that invalidates the outgoing open')
  assert.ok(open.includes("if(transcriptOwner!==id)clearTranscript();"), 'a switch into another session drops the previous transcript before the first paint')
  assert.ok(open.indexOf("if(transcriptOwner!==id)clearTranscript();") < open.indexOf('let painted=poolHit'), 'the drop happens before the paint decision, not after it')
  assert.equal((open.match(/armSyncOverlay|clearSyncOverlayArm|SYNC_OVERLAY_DELAY|syncOverlayArm/g)||[]).length, 0, 'the retired 600ms arm clock must not reappear in the entry path')
})

test('F a fresh cached hit skips the history refetch, a missed/stale one updates in the background', () => {
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  assert.match(
    open,
    /const poolHit=!!\(tv&&tv\.filled&&Array\.isArray\(tv\.pack\)&&tv\.pack\.length\);/,
    'the fresh verdict is the pool hit itself — no wall-clock sessionCache stamp',
  )
  assert.match(
    open,
    /const poolFresh=poolHit&&poolStamp>0&&tFresh\(id,poolStamp\)===tv;/,
    'freshness rides tFresh: row stamp + confirmation time + newest-message recency, never tailReadyAt alone',
  )
  assert.match(
    open,
    /let painted=poolHit&&!sessionBlank&&paintInstantSession\(\)&&!!\$\('messages'\)\.querySelector\('\.message'\);/,
    'a cached pack with messages paints at once — no full-screen gate',
    'freshness is the watermark tailReadyAt covering the same rowStampOf(summary) row stamp; a stale stamp paints the cached messages first and updates in the background',
  )
  assert.equal(open.includes('poolFull'), false, 'the poolFull / screenFull gate is gone')
  assert.match(
    open,
    /if\(activeSession===id&&firstFrame!==true&&!painted\)await loadHistory\(true\);/,
    'the refetch still happens for a slow first frame or a cold paint — only the redundant one is dropped',
  )
  assert.equal(open.includes('instantFresh'), false, 'the wall-clock freshness constant is retired')
})

test('B the transcript reset still happens before the instant paint', () => {
  // lastHistoryKey='' on entry is what makes the FIRST paint after entry always
  // repaint; the seed above has to come after it or a re-entry would show a stale
  // transcript with no reconciliation at all.
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  assert.ok(
    open.indexOf("lastHistoryKey=''") < open.indexOf('paintInstantSession('),
    'the reset precedes the seed',
  )
  assert.match(open, /schedulePoll\(\)/, 'and the poll that reconciles is still armed')
})

// ---------------------------------------------------------------------------
// W — 2026-11-20 session-sync-placeholder: the sync wait row, the removal of the
// manual refresh button, and the returning-list repaint order
// ---------------------------------------------------------------------------

test('W the sync overlay verdict is written on the entry path, after the paint', () => {
  const open = sliceTo('async function openSession(id,title', 'function handleHistory')
  assert.equal(
    open.includes('const f=fillTail(id,poolHit&&!t);'),
    false,
    '打开对话不再 await fillTail 凑满屏（交底 2026-12-26 §四）',
  )
  assert.match(
    open,
    /if\(painted\)\{hideSyncOverlay\(\);odSet\('painted_after_fetch'\)\}/,
    '无可用缓存时取到第一条消息即收 #syncOverlay',
  )
  assert.match(open, /if\(painted\)odSet\(od\.reason\);/, '缓存直进记 painted_first / painted_from_cache')
  assert.match(
    open,
    /if\(painted\|\|sessionBlank\|\|tailPending\.has\(id\)\)hideSyncOverlay\(\);else showSyncOverlayFor\(id\)/,
    'an unpainted entry shows the centred sync overlay at once instead of leaving an empty box',
  )
  assert.ok(
    open.indexOf('let painted=poolHit&&!sessionBlank&&paintInstantSession(') < open.indexOf('if(painted||sessionBlank||tailPending.has(id))hideSyncOverlay()'),
    'the overlay verdict only follows a failed paint — a session whose pixels landed never sees it',
  )
})

test('W the returning list repaints the current rows before the quiet resume', () => {
  const show = sliceTo('async function showSessionList()', 'function paintInstantHistory')
  assert.match(
    show,
    /rt\(listNow\);void resumeOnReturn\(true\);startListPoll\(\)/,
    'the exact statement the change applies',
  )
  assert.ok(
    show.indexOf('renderWorkspaces()') < show.indexOf('resumeOnReturn(true)'),
    'the local repaint strictly precedes the quiet refetch, or the return reads stale',
  )
})

test('W the removed refresh button has zero occurrences in lib/pages.js, file scope', () => {
  const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
  assert.equal((source.match(/#listRefresh/g) || []).length, 0, 'the CSS/selector hook: expected 0')
  assert.equal((source.match(/listRefresh/g) || []).length, 0, 'any trace of the identifier: expected 0')
})
// ---------------------------------------------------------------------------
// W2 — the centred sync overlay is decided by who owns the transcript in the
// box, not by a clock. The 600ms arm/disarm lifecycle was retired with the
// stale-message-on-open fix: a session switch whose first paint has not landed
// shows the overlay at once, and a same-session re-entry never covers a
// transcript that is already on screen.
// ---------------------------------------------------------------------------

// The real showSessionList, showSyncOverlayFor, clearTranscript, showSyncOverlay
// and hideSyncOverlay run inside one new Function slice; only their page-side
// neighbours are stubbed, so the ownership check under test is the shipped one.
const syncOverlayWorld = (opts = {}) => {
  const overlay = { hidden: true }
  const messages = opts.messages === undefined
    ? { innerHTML: 'stale-transcript', querySelector: () => null }
    : opts.messages
  const nodes = {
    syncOverlay: overlay,
    messages,
    chatView: { classList: { add() {}, remove() {} } },
    sessionsView: { classList: { add() {}, remove() {} } },
    subagentNote: { textContent: '', hidden: false },
    subagentCancel: { hidden: false },
  }
  const $ = (id) => (id in nodes ? nodes[id] : null)
  const document = { body: { dataset: {}, classList: { add() {}, remove() {} } } }
  const noop = () => {}
  const params = [
    'openSeq', 'document', '$', 'closePlus', 'draftWorkspaceId', 'poll', 'clearTimeout',
    'closeSessionStream', 'resetEarlierParts', 'closeSessionSettings', 'activeSession',
    'subagentView', 'subagentCatalog', 'subagentExpanded', 'stopSubagentTicker',
    'resetOptimisticMessages', 'renderSubagentBar', 'syncPendingQuestion', 'streamDownNoticeShown',
    'noteStreamRecovery', 'titleRowsOnScreen', 'titleMissing', 'titlesWithin', 'renderWorkspaces', 'rt',
    'resumeOnReturn', 'startListPoll', 'syncOverlayHtml', 'transcriptHasContent', 'chatSyncRows',
  ]
  const args = [
    0, document, $, noop, null, null, noop,
    noop, noop, noop, opts.activeSession === undefined ? 's1' : opts.activeSession,
    null, null, false, noop,
    noop, noop, noop, false,
    noop, () => [], () => [], () => Promise.resolve(), noop, noop,
    noop, noop, () => "<div id=\"chatSyncRail\" class=\"boot-steps show\"><div class=\"boot-step is-active\"><span class=\"boot-step-label\">同步对话列表</span><span class=\"boot-tail\">—</span></div><div class=\"boot-step\"><span class=\"boot-step-label\">同步最新消息</span><span class=\"boot-tail\">—</span></div></div>", () => false, noop,
  ]
  const body = [
    sliceTo('function setChatSyncState(', 'function showSyncOverlay('),
    sliceTo('function showSyncOverlay(){', 'function showTranscriptRetry('),
    sliceTo('async function showSessionList(){', 'function paintInstantHistory'),
    'return { showSessionList, showSyncOverlayFor, clearTranscript, showSyncOverlay, hideSyncOverlay, getOwner: () => transcriptOwner, setOwner: (v) => { transcriptOwner = v }, getActive: () => activeSession, setActive: (v) => { activeSession = v } }',
  ].join('\n')
  const api = new Function(...params, body)(...args)
  return { overlay, messages, api }
}

test('W2 a session switch that has not painted shows the overlay at once', () => {
  const { overlay, api } = syncOverlayWorld()
  api.setActive('s2')
  api.setOwner('s1')
  api.showSyncOverlayFor('s2')
  assert.equal(overlay.hidden, false, 'the transcript belongs to the previous session, so the overlay lights up with no clock')
  assert.equal((overlay.innerHTML.match(/class="boot-step(?: is-active)?"/g) || []).length, 2, 'two-row shared skeleton')
  assert.ok(overlay.innerHTML.includes('同步对话列表') && overlay.innerHTML.includes('同步最新消息'), 'filled with both row labels, never left blank')
})

test('W2 a same-session re-entry never covers a painted transcript', () => {
  const { overlay, api } = syncOverlayWorld()
  api.setActive('s1')
  api.setOwner('s1')
  api.showSyncOverlayFor('s1')
  assert.equal(overlay.hidden, true, 'the box already shows this session: no overlay')
})

test('W2 a verdict for a session that is no longer active is ignored', () => {
  const { overlay, api } = syncOverlayWorld()
  api.setActive('s2')
  api.setOwner(null)
  api.showSyncOverlayFor('s1')
  assert.equal(overlay.hidden, true, 'an open that lost the race must not cover the session now on screen')
})

test('W2 clearTranscript empties the box and forgets the owner', () => {
  const { messages, api } = syncOverlayWorld()
  api.setOwner('s1')
  api.clearTranscript()
  assert.equal(messages.innerHTML, '', 'a transcript owned by another session is dropped before the next paint')
  assert.equal(api.getOwner(), null, 'and the ownership marker is cleared with it')
})

test('W2 clearTranscript tolerates a page without #messages', () => {
  const { api } = syncOverlayWorld({ messages: null })
  api.setOwner('s1')
  assert.doesNotThrow(() => api.clearTranscript(), 'a page without #messages must not throw out of the entry path')
  assert.equal(api.getOwner(), null, 'the owner is still forgotten even when there is no box to clear')
})

test('W2 going back to the list hides the overlay and forgets the session', async () => {
  const { overlay, api } = syncOverlayWorld()
  overlay.hidden = false
  await api.showSessionList()
  assert.equal(overlay.hidden, true, 'showSessionList retires the overlay')
  assert.equal(api.getActive(), null, 'and drops the active session so no stale verdict can paint')
})

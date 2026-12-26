// 2026-12-03-fix-pocket-entry-speed 的定向回归：判据 E2/E3 的机检锚。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { LanMobileBridge } from '../lib/bridge.js'
import { renderMobilePage } from '../lib/pages.js'
import { POCKET_BOOT_TAIL_STALL_MS, POCKET_DOC_PAIRED_BOOT_WAIT_MS } from '../lib/constants.js'
import { BOOT_PAYLOAD_CAP_BYTES } from '../lib/bridge.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const bridgeSrc = readFileSync(join(HERE, '../lib/bridge.js'), 'utf8')
const pageSrc = readFileSync(join(HERE, '../lib/pages.js'), 'utf8')
const collectSrc = LanMobileBridge.prototype.collectSessionTails.toString()

test('t1: a row without asOfSeq is cached and reused', () => {
  assert.doesNotMatch(collectSrc, /if\s*\(typeof throughSeq === 'number'\) this\.tailsMemoryCache\.set/)
  assert.match(collectSrc, /this\.tailsMemoryCache\.set\(sessionId,/)
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.tailsMemoryCache = new Map([['s-1', { throughSeq: undefined, updatedAt: 1234, events: [{ role: 'user' }], hasMore: false, lastMessageAt: 1 }]])
  bridge.invokeHarness = async () => { throw new Error('cacheOnly touched the host') }
  const byId = new Map([['s-1', { sessionId: 's-1', updatedAt: 1234 }]])
  return bridge.collectSessionTails(['s-1'], byId, { cacheOnly: true }).then((tails) => {
    assert.equal(tails['s-1']?.error, undefined)
    assert.equal(tails['s-1']?.updatedAt, 1234)
  })
})

test('t2: the tail budget follows progress, not the clock', async () => {
  assert.match(collectSrc, /stallMs/)
  assert.match(collectSrc, /deadline = Math\.max\(deadline, this\.now\(\) \+ stallMs\)/)
  assert.equal(POCKET_BOOT_TAIL_STALL_MS, 4500)
})

test('t3: messages stays blank while the preload is incomplete', () => {
  assert.match(bridgeSrc, /preloadMessageCount\(tails, !tailsIncomplete\)/)
  assert.match(bridgeSrc, /bootPayload\.stageSummary\.syncReady = !tailsIncomplete/)
})

test('t4: cacheOnly never touches the host', async () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.tailsMemoryCache = new Map()
  let calls = 0
  bridge.invokeHarness = async () => { calls += 1; return { ok: true, value: { records: [] } } }
  const tails = await bridge.collectSessionTails(['s-miss'], new Map([['s-miss', { sessionId: 's-miss' }]]), { cacheOnly: true })
  assert.deepEqual(tails['s-miss'], { error: 'pending' })
  assert.equal(calls, 0)
})

test('t5: the numbers gate paints while the entry gate stays shut', () => {
  assert.match(pageSrc, /const ovNumbers=/)
  // 2026-12-04：分支 3 没有阶梯，旧实现屏上仍是空白；现在 tSay 写真实阶段行。
  assert.match(pageSrc, /oA\(\);tS\.on=1;tSay\(tStat\(\)\)/)
  assert.match(pageSrc, /\}else if\(bootOv\)\{/)
  assert.match(pageSrc, /const ovEnter=\(\)=>\{if\(ovPendBlk\(\)\)return;gKick\('enter'\)\};/)
})

test('t9: the poll stops when the card is dismissed, not on every ovSettle', () => {
  // 2026-12-04 验收根因：ovSettle 在启动同一 tick 就跑，首句 bootPollStop 让 200ms 定时器
  // 永不到点、页面 0 次 /api/boot。停止职责归收卡腿；ovSettle 不许再清。
  assert.doesNotMatch(pageSrc, /const ovSettle=async\(\)=>\{bootPollStop\(\)/)
  assert.match(pageSrc, /const ovEnter=\(\)=>\{if\(ovPendBlk\(\)\)return;gKick\('enter'\)\}/)
  assert.doesNotMatch(pageSrc, /const ovEnter=\(\)=>\{[^\n]*bootPollStop\(\)/)
  assert.match(pageSrc, /const ovPendingSettle=\(\)=>\{if\(ovPendBlk\(\)\|\|!qp\|\|!bootOv\|\|bootOv\.hidden\)return;gKick\('pending'\)\}/)
  assert.match(pageSrc, /const ovFail=\(\)=>\{[^\n]*bootPollStop\(\)/)
  // 轮询块自己：卡已收就停，且每次续挂都走同源常量。
  assert.match(pageSrc, /if\(bootOv&&bootOv.hidden\)\{bootPollStop\(\);return\}/)
})

test('t10: the payload cap may not eat the tails it cannot pay for', () => {
  // ws 单项就超上限时（实机 ws=367,055 B、上限 300,000 B），删尾巴降不进上限，却把
  // syncReady/messages 打成 false。这一档必须原样保留尾巴。
  const events = [{ event: { type: 'user/message', seq: 1, data: { text: 'hello' } } }]
  const payload = {
    ws: { items: [], blob: 'a'.repeat(BOOT_PAYLOAD_CAP_BYTES) },
    sess: { items: [] },
    tails: { 's-1': { updatedAt: 1, events, hasMore: false } },
  }
  const result = LanMobileBridge.prototype.capBootPayload.call({}, payload)
  assert.equal(result.dropped, 0, 'trimming cannot reach the cap — nothing may be dropped')
  assert.ok(payload.tails['s-1'], 'the tail survives')
  assert.ok(result.bytes > BOOT_PAYLOAD_CAP_BYTES, 'the unattainable cap is reported honestly')
  // 固定半截低于上限时照旧裁：这条防止上面的豁免变成「永不裁」。
  const small = {
    ws: { items: [] },
    sess: { items: [] },
    tails: { 's-1': { updatedAt: 1, events: [{ event: { type: 'user/message', seq: 1, data: { text: 'x'.repeat(BOOT_PAYLOAD_CAP_BYTES) } } }] } },
  }
  const trimmed = LanMobileBridge.prototype.capBootPayload.call({}, small)
  assert.ok(trimmed.bytes <= BOOT_PAYLOAD_CAP_BYTES, 'a payload the cap can reach is still trimmed')
})

test('t13: the document never waits a pending paired-boot flight', async () => {
  // 2026-12-05 复验 E2c：flight 里可能正等整轮 host 清单读（pocket.log 实测 15.3 s／36.9 s），
  // 文档等它就把 build 拖到 9–12 s。默认上限就是 POCKET_DOC_PAIRED_BOOT_WAIT_MS。
  assert.equal(POCKET_DOC_PAIRED_BOOT_WAIT_MS, 300)
  const bridge = Object.create(LanMobileBridge.prototype)
  let released = 0
  bridge._pairedBootFlight = new Promise((resolve) => { setTimeout(() => { released += 1; resolve({ ws: 1 }) }, 400) })
  const t0 = Date.now()
  const taken = await bridge.takePairedBoot()
  assert.equal(taken, null, 'a pending paired boot must not hold the document')
  assert.ok(Date.now() - t0 < 350, 'the wait is capped at POCKET_DOC_PAIRED_BOOT_WAIT_MS')
  assert.notEqual(bridge._pairedBootFlight, null, 'the flight stays: it lands for the next document')
  await new Promise((r) => setTimeout(r, 450))
  assert.equal(released, 1, 'the prewarm leg still finished on its own')
})

test('t14: the doc leg never takes a catalogue already in hand', async () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.noteSessionListRead = () => {}
  bridge.fetchSessionListIntoCache = () => new Promise(() => {})
  bridge._sessionListCache = { at: Date.now(), promise: new Promise(() => {}) }
  bridge._sessionListValue = { at: Date.now() - 1000, result: { ok: true, value: { items: [{ sessionId: 's-1', updatedAt: Date.now() }] } } }
  const got = await bridge.cachedSessionList(false, { staleOk: true, docFast: true })
  assert.equal(got.ok, false, 'docFast never answers from a previous trip')
  assert.equal(got.src.origin, 'cache', 'the caller sees where the refused answer came from')
  bridge._sessionListValue = undefined
  const none = await bridge.cachedSessionList(false, { staleOk: true, docFast: true })
  assert.equal(none.ok, false, 'nothing in hand => the document degrades instead of waiting for the Host')
})

test('t15: the full-summary card paints the two rows on the reveal frame; no ladder runs', () => {
  // 2026-12-10（本卡）：qy 腿的条件多了「&&!p」——pending 缺项那趟不许走一次性阶梯。
  // 2026-12-26 统一设计：阶梯已撤，露卡帧只由 tSay 写两行；暖开 gR 成立直接 gP。
  const at = pageSrc.indexOf('if(bootOv&&ovSummary&&!p){')
  assert.ok(at > 0, 'the full-summary branch is in the shipped card')
  const seg = pageSrc.slice(at, at + 700)
  assert.ok(seg.indexOf('tS.on=1;tSay(tStat());') > 0, 'tSay writes the two rows on the reveal frame')
  assert.equal(seg.indexOf('ladderRun('), -1, 'no ladder call in the reveal branch')
  assert.ok(seg.indexOf('if(warm)gR()?gP():void gL();') > 0, 'warm open still goes through gR/gP')
})

test('t11: the fast reconcile enters only on team + full summary, after painting the cells', () => {
  // 2026-12-10（本卡）：ovEnter 仍过门，gated 返回后要补一手 ovPendingSettle，否则 return 吞掉 :4181。
  // 2026-12-25：带 team 但尾巴未齐的 fast boot 也要先 applyBootData（清 bwp），
  // 完整摘要只决定能否直接 enter；否则 bwp 钉死在 pending，收卡门永远不放行。
  assert.match(pageSrc, /if\(t\|\|b\.botPending==0\)\{applyBootData\(b\);boot=b;.*tSay\(tStat\(\)\)\}/)
  assert.match(pageSrc, /if\(t&&sm&&ovFull\(sm\)\)\{ovEnter\(\);return\}/)
  assert.doesNotMatch(pageSrc, /const bootLock=i=>/, 'old ladder lock table is gone')
  assert.doesNotMatch(pageSrc, /ovLadder/, 'old ladder object is gone')
})

test('t6: a full summary dismisses the card at once', () => {
  assert.match(pageSrc, /const ovEnter=/)
  assert.match(pageSrc, /ovEnter\(\)/)
  // 2026-12-06 复验（E2a）：reload 后 window.__POCKET_BOOT__ 与 sessionStorage 里的 cachedBoot
  // 是两个对象，`boot===cachedBoot` 恒假 ⇒ 卡必露 1,562ms。数据在不在手改按内容判。
  assert.match(pageSrc, /const ovInHand=\(a,b\)=>/)
  // 2026-12-10（本卡）：选腿门——pending 缺项时三个条件腿都不进，落 qp 可复流腿。
  assert.match(pageSrc, /const warm=ovInHand\(boot,cachedBoot\);/)
  // 2026-12-26 夜修：暖开也在 gR 成立时走 gP（先写满四行再 halt/gD），不能绕过放行帧口径直接 gD。
  assert.match(pageSrc, /if\(warm\)gR\(\)\?gP\(\):void gL\(\);/)
  assert.doesNotMatch(pageSrc, /bootOv\.hidden=true;\}/)
  assert.doesNotMatch(pageSrc, /bootOv&&ovSummary&&boot===cachedBoot/)
})
test('t12: the shipped reconcile is one shot — one /api/boot?fast=1, then stop', async () => {
  // 2026-12-09（本卡）：补位只剩一拍。首拍 0 ms、成功（team+全摘要）或落空都不再拉第二次；
  // 旧契约「每 200 ms 一拍、直到全摘要到达」会让挂死端点无限起读，已废弃。
  const full = { ws: { items: [] }, sess: { items: [] }, team: { updatedAt: 1 }, stageSummary: { ready: true, workspaces: 4, sessions: 10, messages: 12, bots: 6, botSessions: 6, rooms: 0, syncReady: true } }
  const partial = { ws: { items: [] }, sess: { items: [] }, stageSummary: { ready: true, workspaces: 4, sessions: 10, messages: null, bots: 6, botSessions: 6, rooms: 0, syncReady: true } }
  const html = renderMobilePage({ locale: 'zh', boot: JSON.stringify(partial) })
  const start = html.indexOf('if(bootOv&&!bootOv.hidden){')
  assert.ok(start >= 0, 'the shipped polling block is in the document')
  let depth = 0
  let end = -1
  for (let i = start; i < html.length; i++) {
    if (html[i] === '{') depth += 1
    else if (html[i] === '}') { depth -= 1; if (depth === 0) { end = i + 1; break } }
  }
  assert.ok(end > start, 'the polling block is balanced')
  const block = html.slice(start, end)
  const makeRunner = () => {
    const sink = { at: [], painted: [], entered: 0, stopped: 0, answers: 0, pending: 0 }
    const body = [
      'var bootOv={hidden:false},boot=null,qy=false,bootPollTimer=null;',
      'var bootPollStop=()=>{if(bootPollTimer){clearTimeout(bootPollTimer);bootPollTimer=null;sink.stopped+=1}};',
      'var ovNumbers=(s)=>!!s&&typeof s.sessions===\'number\'&&typeof s.workspaces===\'number\'&&typeof s.botSessions===\'number\';',
      'var ovFull=(s)=>ovNumbers(s)&&s.syncReady===true&&typeof s.messages===\'number\';',
      'var ovPaint=(s)=>sink.painted.push({at:Date.now(),messages:s&&s.messages});',
      'var ovEnter=()=>{sink.entered+=1;bootPollStop();bootOv.hidden=true};',
      'var ovPendingSettle=()=>{sink.pending+=1;bootPollStop();bootOv.hidden=true};',
      'var applyBootData=()=>{};',
      'var tStat=()=>({v:0,f:0,e:0,m:0});var tSay=(s)=>{sink.painted.push({messages:s&&s.messages})};',
      'var $=()=>({textContent:\'\',innerHTML:\'\'});',
      'var L={coldReturn:[\'one\'],hostStarting:\'host\'};',
      'var window={__POCKET_BOOT_STATE__:\'syncing\',addEventListener(){}};',
      'var document={querySelectorAll:()=>[]};',
      'var syncRowClock=()=>{},refreshUnreadBadges=()=>{};',
      block,
    ].join('\n')
    const run = new Function('sink', 'fetch', 'setTimeout', 'clearTimeout', body)
    return { sink, run }
  }

  const fullRun = makeRunner()
  const fullFetch = async () => { fullRun.sink.answers += 1; fullRun.sink.at.push(Date.now() - tFull0); return { ok: true, json: async () => full } }
  const tFull0 = Date.now()
  fullRun.run(fullRun.sink, fullFetch, setTimeout, clearTimeout)
  const deadline = Date.now() + 2000
  while (fullRun.sink.entered === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
  assert.equal(fullRun.sink.answers, 1, 'exactly one request, not a cadence')
  assert.equal(fullRun.sink.entered, 1, 'the trustworthy payload enters the landing')
  assert.equal(fullRun.sink.pending, 0, 'no pending exit after a full payload')
  assert.equal(fullRun.sink.painted.length, 1, 'the real-stage writer runs in the reveal frame before entering')
  assert.ok(fullRun.sink.at[0] < 100, 'the one shot fires on the next turn: ' + fullRun.sink.at[0])

  const partialRun = makeRunner()
  const partialFetch = async () => { partialRun.sink.answers += 1; return { ok: true, json: async () => partial } }
  partialRun.run(partialRun.sink, partialFetch, setTimeout, clearTimeout)
  const settleBy = Date.now() + 2000
  while (partialRun.sink.pending === 0 && Date.now() < settleBy) await new Promise((r) => setTimeout(r, 10))
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(partialRun.sink.answers, 1, 'a team-less payload triggers no second request')
  assert.equal(partialRun.sink.pending, 1, 'the pending exit closes the card')
  assert.equal(partialRun.sink.entered, 0, 'no entry without team')
  assert.equal(partialRun.sink.painted.length, 0, 'team-less payload paints no stageSummary counts; progress waits for real rows')
})

test('t7: the fast reconcile is one shot — 0 ms first beat, no cadence in the shipped page', () => {
  const shipped = renderMobilePage({ locale: 'zh', boot: null })
  assert.match(shipped, /setTimeout\(bootPollTick,0\)/, 'the one shot fires on the next turn')
  assert.doesNotMatch(shipped, /setTimeout\(bootPollTick,200\)/, 'the old 200 ms cadence is gone')

})

test('t8: the document never waits the old budget', () => {
  assert.doesNotMatch(bridgeSrc, /buildMobileBoot\(\{ waitMs: POCKET_DOC_WAIT_MS \}\)/)
  assert.match(bridgeSrc, /buildMobileBoot\(\{ docFast: true \}\)/)
  assert.match(bridgeSrc, /this\.prewarmMobileBoot\('doc'\)/)
})
test('t16: reload 后「数据已在手」按内容判，不看对象身份', () => {
  // 2026-12-06 复验（E2a）：reload 后 window.__POCKET_BOOT__ 与 sessionStorage 里的 cachedBoot
  // 是两个对象（结构相同、引用不同），旧判据 boot===cachedBoot 恒假。抽真身跑矩阵。
  const pick = (name) => {
    const at = pageSrc.indexOf('const ' + name + '=')
    assert.ok(at > 0, name + ' 不在出货页脚本里')
    return pageSrc.slice(at, pageSrc.indexOf('\n', at))
  }
  const mod = new Function([pick('ovRowsKey'), pick('ovInHand'), pick('ovNumbers'), pick('ovFull'), 'return { ovInHand }'].join('\n'))()
  const row = (sessionId, updatedAt) => ({ sessionId, updatedAt })
  const make = (items, messages) => ({
    sess: { items },
    stageSummary: { ready: true, syncReady: true, workspaces: 4, sessions: 10, messages, bots: 6, botSessions: 6, rooms: 0 },
  })
  const inHand = [row('s-1', 100), row('s-2', 200)]
  assert.equal(mod.ovInHand(make(inHand, 12), make(inHand.map((r) => ({ ...r })), 12)), true, '同一水位：数据已在手，reload 不露卡')
  assert.equal(mod.ovInHand(make(inHand, 12), make([row('s-1', 999), row('s-2', 200)], 12)), false, '有会话更新过：水位变了，照常露卡')
  assert.equal(mod.ovInHand(make(inHand, 12), make([row('s-3', 100)], 12)), false, '行集不同：照常露卡')
  assert.equal(mod.ovInHand(make(inHand, 12), make(inHand, null)), false, '摘要不齐（消息格留白）：照常露卡')
  assert.equal(mod.ovInHand(make([], 12), make([], 12)), false, '空行集不算「已在手」：照常露卡')
  assert.equal(mod.ovInHand(make(inHand, 12), null), false, '没有缓存：照常露卡')
})

test('t18: the document leg never waits the list read — measured', async () => {
  // 判据 E2c：清单读在飞 25–42 s 时，文档腿只该付「配对上界 300 ms ＋ 一次有界首读 250 ms」。
  // 这里量真墙钟：文档腿的耗时与那次在飞的读无关。
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.now = () => Date.now()
  bridge.noteSessionListRead = () => {}
  bridge.fetchSessionListIntoCache = () => new Promise(() => {})
  bridge._sessionListCache = { at: Date.now(), promise: new Promise(() => {}) }
  bridge._sessionListValue = undefined
  bridge.sessionListPeek = () => null
  let prewarms = 0
  bridge.prewarmMobileBoot = () => { prewarms += 1 }
  const t1 = Date.now()
  const alone = await bridge.buildMobileBoot({ docFast: true })
  const buildMs = Date.now() - t1
  assert.equal(alone, null, '清单没有旧值 ⇒ 文档落 syncing，不编载荷')
  assert.ok(buildMs < 400, 'build 单独吃掉 ' + buildMs + 'ms')
  bridge._pairedBootFlight = new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ws: { items: [] } }), 5000)
    if (typeof timer?.unref === 'function') timer.unref()
  })
  const t0 = Date.now()
  const prewarmed = await bridge.takePairedBoot()
  const payload = prewarmed || await bridge.buildMobileBoot({ docFast: true })
  const elapsed = Date.now() - t0
  assert.equal(prewarmed, null, '在飞的配对预温不许扣住文档')
  assert.equal(payload, null, '清单没有旧值 ⇒ 文档落 syncing')
  assert.ok(elapsed < 700, '文档腿吃掉 ' + elapsed + 'ms，越过 300+250 上界')
  assert.equal(prewarms, 2, '两次都交给预热腿去读，文档请求里不等')
})

test('t19: an old catalogue never puts yesterday on the first frame', async () => {
  // 2026-12-09 首帧新鲜度：清单 >60 s 旧且清单读永不落地时，文档腿不等那次读，
  // 也不把上一趟的行带进首帧；旧值只触发后台刷新（boot-list-stale 第 4 条）。
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.noteSavings = () => {}
  bridge.noteSessionListRead = () => {}
  bridge.botNamesForSessions = async () => ({})
  bridge.sessionListPeek = () => ({ ok: true, value: { items: [] } })
  let prewarms = 0
  bridge.prewarmMobileBoot = () => { prewarms += 1 }
  let kicked = false
  bridge.fetchSessionListIntoCache = () => { kicked = true; return new Promise(() => {}) }
  bridge._sessionListCache = { at: Date.now() - 70000, promise: new Promise(() => {}) }
  bridge._sessionListValue = { at: Date.now() - 70000, result: { ok: true, value: { items: [{ sessionId: 'yesterday', updatedAt: 1, workspaceId: 'w-1' }] } } }
  const t0 = Date.now()
  const payload = await bridge.buildMobileBoot({ docFast: true })
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 400, 'build 吃掉 ' + elapsed + 'ms，说明它等了那次清单读')
  assert.ok(!payload || !Array.isArray(payload.sess.items) || payload.sess.items.length === 0, '旧清单不得进首帧')
  assert.ok(!payload?.sess || !Array.isArray(payload.sess.items) || !payload.sess.items.some((row) => row.sessionId === 'yesterday'))
  assert.equal(kicked, true, '旧值照旧踢一次后台刷新，但不等它（boot-list-stale 第 4 条）')
})

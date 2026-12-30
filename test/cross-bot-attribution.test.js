// 跨 BOT 会话归属（2026-11-25 定案）——「点进设计 BOT 却看到别的 BOT 的对话」的页面侧判据。
//
// 症状有四条根因（见 dispatch 正文）：页面不显示会话归属、从 Bot 卡打开不传标题、
// 归属守卫只信「记录项自带 sessionId」（普通消息项永远没有）、页面还能按宿主已丢弃的
// 会话 id 读出正文。本文件为这四条各钉一条可执行判据：
//   ① sessionOwnership 四态（team 命中→bot；summaries 带 botName→part；无 botName→foreign；都不在→unknown）；
//   ② openSession 对 unknown 会话不发起任何 rpc、标题写「不在宿主列表」、activeSession 归 null；
//   ②b 从 Bot 卡点开时，若该 sessionId 归属另一个 Bot（expectBot 矛盾）同样整条拒开；
//   ③ renderWorkspaces 的 BOT 行 data-id 与 data-bot 一一同源（7 个 bot 逐一核对）；
//   ④ 两条同名「设计」但归属不同的行渲染后可区分（Bot 名前缀 vs 外部会话前缀）；
//   ⑤ fetchEarlierPage 的 provenance 守卫四态（无 provenance／请求号不在名单／项越界／全合规）。
//
// 房规（同本仓其他抽段档，如 test/landing-bot-cards.test.js）：被测对象是
// `mobilePageAssets()` 出货壳里的真函数，按大括号配平抽出来塞进 `new Function` 沙箱跑；
// 不引任何新依赖（项目禁 jsdom/happy-dom/linkedom），替身只补 DOM 与网络器官。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, sessionOwnership } from '../lib/pages.js'
import { innerHtmlOf } from './helpers/shipped-markup.js'
import { LanMobileBridge } from '../lib/bridge.js'

const { js } = mobilePageAssets({ locale: 'zh' })

// ---------------------------------------------------------------- 切片原语

function extractFunction(source, name) {
  const token = `function ${name}(`
  const hits = []
  let at = source.indexOf(token)
  while (at !== -1) {
    hits.push(at)
    at = source.indexOf(token, at + 1)
  }
  assert.notEqual(hits.length, 0, `${name} must exist in the rendered asset`)
  assert.equal(hits.length, 1, `${name} is defined ${hits.length} times in the asset`)
  const start = hits[0]
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function assetNumber(pattern, label) {
  const hit = js.match(pattern)
  assert.ok(hit, `${label} must stay a plain number in the rendered asset`)
  return Number(hit[1])
}

const UNREAD_OPEN_KEY = js.match(/UNREAD_OPEN_KEY='([^']+)'/)[1]
const LAST_MESSAGE_KEY = js.match(/LAST_MESSAGE_KEY='([^']+)'/)[1]
const UNREAD_RECENCY_MS = assetNumber(/UNREAD_RECENCY_MS=(\d+)/, 'UNREAD_RECENCY_MS')
const LAST_MESSAGE_MAX = assetNumber(/LAST_MESSAGE_MAX=(\d+)/, 'LAST_MESSAGE_MAX')
const BLANK_ROW_VISIBLE_MS = assetNumber(/BLANK_ROW_VISIBLE_MS=(\d+)/, 'BLANK_ROW_VISIBLE_MS')
const LIST_ROWS_MAX = assetNumber(/LIST_ROWS_MAX=(\d+)/, 'LIST_ROWS_MAX')
const WS_FLAGS_MAX = assetNumber(/WS_FLAGS_MAX=(\d+)/, 'WS_FLAGS_MAX')
const RECENT_WINDOW_MS = assetNumber(/RECENT_WINDOW_MS=(\d+)/, 'RECENT_WINDOW_MS')
const MORE_ROWS = assetNumber(/MORE_ROWS=(\d+)/, 'MORE_ROWS')

// L 表从壳里现取，不硬编码任何中文文案（改文案不该改红本文件）。
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
for (const key of ['bot', 'rooms', 'tagMain', 'tagNoModel', 'untitled', 'unknownSession']) {
  assert.equal(typeof L[key], 'string', `L.${key} 必须仍在壳里`)
}
const BOT_STAGE = new Function(`${extractFunction(js, 'botStage')}\nreturn botStage`)()

// ---------------------------------------------------------------- ① 归属四态

test('sessionOwnership 四态：team 命中→bot，summaries 带 botName→part，无 botName→foreign，都不在→unknown', () => {
  const team = { mainBotIds: ['b1'], bots: [{ id: 'b1', name: '设计 BOT', sessionId: 's-bot' }, { id: 'b2', name: '开发 BOT', sessionId: 's-dev' }] }
  const summaries = [
    { sessionId: 's-part', projections: { values: { botName: '运维 BOT' } } },
    { sessionId: 's-nameless', projections: { values: {} } },
  ]

  assert.deepEqual(sessionOwnership({ sessionId: 's-bot', team, summaries }), { botName: '设计 BOT', kind: 'bot' }, 'team 命中 ⇒ bot（名字正确）')
  assert.deepEqual(sessionOwnership({ sessionId: 's-dev', team, summaries }), { botName: '开发 BOT', kind: 'bot' }, '第二个 bot 同样按 sessionId 命中')
  assert.deepEqual(sessionOwnership({ sessionId: 's-part', team, summaries }), { botName: '运维 BOT', kind: 'part' }, 'summaries 带 botName ⇒ part')
  assert.deepEqual(sessionOwnership({ sessionId: 's-nameless', team, summaries }), { botName: '', kind: 'foreign' }, 'summaries 行无 botName ⇒ foreign')
  assert.deepEqual(sessionOwnership({ sessionId: 's-nowhere', team, summaries }), { botName: '', kind: 'unknown' }, 'team/summaries 都不在 ⇒ unknown')
  assert.deepEqual(sessionOwnership({ sessionId: '', team, summaries }), { botName: '', kind: 'unknown' }, '空 id ⇒ unknown')
  assert.deepEqual(sessionOwnership(null), { botName: '', kind: 'unknown' }, '入参缺省 ⇒ unknown')
})

// ---------------------------------------------------------------- ② openSession 的 unknown 守卫

// 复用本仓页面档的抽段 + with(world)+Proxy 兜底法，只多给一个计数 rpc 与真实的 esc。
function extractConstObject(source, marker) {
  const at = source.indexOf(marker)
  assert.ok(at >= 0, `出货 js 找不到 ${marker}`)
  const open = source.indexOf('{', at)
  let depth = 0
  let inString = false
  for (let i = open; i < source.length; i++) {
    const char = source[i]
    if (inString) {
      if (char === '\\') i++
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return new Function(`return ${source.slice(open, i + 1)}`)()
    }
  }
  throw new Error(`unbalanced braces after ${marker}`)
}

function sliceSource(startMarker, endMarker) {
  const at = js.indexOf(startMarker)
  assert.ok(at >= 0, `出货 js 找不到源码段起点：${startMarker}`)
  const end = js.indexOf(endMarker, at)
  assert.ok(end > at, `出货 js 找不到源码段终点：${endMarker}`)
  return js.slice(at, end)
}

const generic = new Proxy(function () {}, {
  get(target, prop) { return prop === Symbol.unscopables ? undefined : generic },
  apply() { return generic },
  construct() { return generic },
})

function openHarness() {
  const elements = new Map()
  // 桩的 innerHTML 初值从出货 HTML 解析：手写空串等于让替身替浏览器说谎（见 helper 头注）。
  const makeEl = (id) => ({
    _html: innerHtmlOf(id) ?? '',
    hidden: false,
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector() { return null },
    focus() {},
    set innerHTML(value) { this._html = value },
    get innerHTML() { return this._html || '' },
  })
  const requestedIds = new Set()
  const $ = (id) => {
    requestedIds.add(id)
    if (!elements.has(id)) elements.set(id, makeEl(id))
    return elements.get(id)
  }
  const rpcCalls = []
  const world = {
    window: { __POCKET_BOOT_STATE__: 'embedded' },
    document: { hidden: false, body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} } },
    $,
    L: extractConstObject(js, 'const L={'),
    SCLR: ' stroke-linecap="round" stroke-linejoin="round"',
    SW16: ' stroke="currentColor" stroke-width="1.6"',
    sessionOwnership,
    teamState: null,
    workspaces: [{ workspaceId: 'w0' }],
    expandedWsIds: new Set(),
    draftWorkspaceId: null,
    activeSession: null,
    streamConnected: false,
    openSeq: 0,
    poll: null,
    sessionCache: new Map(),
    tailCache: new Map(),
    // 只有一个有归属的行：unknown 的 id 不在这里。
    sessionSummaries: [{ sessionId: 's1', title: 'Alpha', blank: false, projections: {} }],
    history: { pushState() {}, replaceState() {} },
    rpc: async (method, payload) => { rpcCalls.push({ method, payload }); return { items: [], cursor: null } },
    // 一切可能的网络器官都计数：unknown 会话一条都不许发。
    loadHistory: async (...args) => { rpcCalls.push({ method: 'loadHistory', payload: args }) },
    fillTail: () => { rpcCalls.push({ method: 'fillTail' }); return Promise.resolve() },
    esc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    agentPresetOf: () => null,
    paintInstantSession: () => false,
    streamSnapshotReady: Promise.resolve(true),
    openPrefetch: null,
    streamEvents: [],
    olderEvents: [],
    streamProjections: {},
    windowEvents: () => [],
    subagentRowsByParent: new Map(),
    kr: 0,
    SESSION_CACHE_FRESH_MS: 1500,
    Promise, Date, JSON, Math, Array, Object, Set, Map, String, Number, Boolean,
    Error, RegExp, setTimeout, clearTimeout, clearInterval, parseInt, parseFloat, isNaN, console,
  }
  const proxy = new Proxy(world, {
    has() { return true },
    get(target, prop) {
      if (prop === Symbol.unscopables) return undefined
      return prop in target ? target[prop] : generic
    },
    set(target, prop, value) { target[prop] = value; return true },
  })
  const api = new Function(
    'world',
    `with(world){\n${sliceSource('async function openSession(', 'function handleHistory(')}\nreturn {openSession};}`,
  )(proxy)
  return { api, world, $, rpcCalls, requestedIds }
}

test('openSession 对未归属会话（unknown）不发任何 rpc、正文区画等待行、activeSession 归 null', async () => {
  const h = openHarness()
  const { L: labels } = h.world
  await h.api.openSession('session-unknown-x', '任意标题')

  assert.equal(h.rpcCalls.length, 0, 'unknown 会话一条 rpc（含 session.history / loadHistory / fillTail）都不许发')
  assert.equal(h.requestedIds.has('chat' + 'Title'), false, '标题条已整段删除：页面不再取标题元素')
  assert.equal(h.world.activeSession, null, 'activeSession 不落到未知会话上')
  assert.ok(h.$('messages').innerHTML.includes(labels.unknownSession), '正文区画等待行文案，不画任何未知会话内容')
})

test('从 Bot 卡点开时，若该 sessionId 归属的是另一个 Bot，整条拒开（点设计 BOT 绝不画路由 BOT 的正文）', async () => {
  const h = openHarness()
  const { L: labels } = h.world
  // roster 说 s1 属于「路由」；用户从「设计」卡点开（expectBot='设计'）⇒ 归属矛盾，必须拒开。
  h.world.teamState = { bots: [{ id: 'b1', name: '路由', sessionId: 's1' }, { id: 'b2', name: '设计', sessionId: 's2' }] }
  await h.api.openSession('s1', '设计', false, true, { expectBot: '设计' })

  assert.equal(h.rpcCalls.length, 0, '归属矛盾时一条 rpc 都不许发，更不能去读这条会话的正文')
  assert.equal(h.world.activeSession, null, 'activeSession 不落到别人的会话上')
  assert.ok(h.$('messages').innerHTML.includes(labels.unknownSession), '拒开时正文区画「无法打开」等待行，而不是画别人的内容')
})

test('从 Bot 卡点开且归属一致时正常放行（expectBot 守卫不误伤）', async () => {
  const h = openHarness()
  h.world.teamState = { bots: [{ id: 'b2', name: '设计', sessionId: 's1' }] }
  await h.api.openSession('s1', '设计', false, true, { expectBot: '设计' })
  assert.equal(h.world.activeSession, 's1', '归属一致的会话正常落到 activeSession，不被误拒')
})

// ---------------------------------------------------------------- ③④ renderWorkspaces 的归属

const PAGE_NAMES = [
  'blankRowVisible', 'bootRangeCap', 'taskState', 'taskGlyph', 'pad2', 'formatMessageClock',
  'timeFor', 'titleFor', 'readOpenedMap', 'isSessionUnread', 'isNoticeUnread',
  'wsFlagOf', 'wsFlagClass', 'wsFlagRank', 'wsFlagsOf', 'wsFlagHtml', 'wsRunning', 'wsGlyphOf',
  'sessionModelLabel', 'readLastMessageMap', 'pruneLastMessageMap', 'noteSessionMessageAt',
  'lastMessageAtOf', 'lastMessageTimeOf', 'sortAtOf', 'pinRank', 'wsHeadTimeAt', 'cardTasks', 'renderWorkspaces',
  'normalizeSelection', 'fieldText', 'esc',
  'sessionOwnership',
]
const PAGE_BODY = PAGE_NAMES.map((name) => extractFunction(js, name)).join('\n')

function paintLanding({ team, cards, summaries, expanded }) {
  const host = { innerHTML: '' }
  const make = new Function(
    'fixture',
    'container',
    `
    const L=${JSON.stringify(L)}
    const SCLR=' stroke-linecap="round" stroke-linejoin="round"',SW16=' stroke="currentColor" stroke-width="1.6"'
    const S13=' width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"'
    const UNREAD_OPEN_KEY=${JSON.stringify(UNREAD_OPEN_KEY)}
    const UNREAD_RECENCY_MS=${UNREAD_RECENCY_MS}
    const LAST_MESSAGE_KEY=${JSON.stringify(LAST_MESSAGE_KEY)}
    const LAST_MESSAGE_MAX=${LAST_MESSAGE_MAX}
    const BLANK_ROW_VISIBLE_MS=${BLANK_ROW_VISIBLE_MS}
    const LIST_ROWS_MAX=${LIST_ROWS_MAX}
    const WS_FLAGS_MAX=${WS_FLAGS_MAX}
    const RECENT_WINDOW_MS=${RECENT_WINDOW_MS}
    const MORE_ROWS=${MORE_ROWS}
    const sessionSummaries=fixture.summaries
    const teamState=fixture.team
    let workspaces=fixture.cards
    const expandedWsIds=new Set(fixture.expanded), revealedLists=new Map()
    const pinnedSessionIds=[], activeSession=null
    const pinBusy=new Set()
    let openedAtLedgerReady=true
    const $=()=>container
    const tS={on:false};const tailCache=new Map(),tailArmedAt={},tailDom={},tailPending=new Set()
    function requestVisibleTails(){}
    function requestTailBootRound(){}
    function ungroupedCards(){return workspaces}
    const store={}
    const localStorage={getItem:(key)=>store[key]||'{}',setItem:(key,value)=>{store[key]=String(value)}}
    ${PAGE_BODY}
    return { paint(){ renderWorkspaces(); return container.innerHTML } }
  `,
  )
  return make({ team, cards, summaries, expanded }, host).paint()
}

const BOT_ATTRS = (html) => [...html.matchAll(/data-action="open" data-id="([^"]*)" data-bot="([^"]*)"/g)].map((m) => [m[1], m[2]])
const ROW_TITLES = (html) => [...html.matchAll(/<strong>([^<]*)<\/strong>/g)].map((m) => m[1])

test('renderWorkspaces 的 BOT 行 data-id 与 data-bot 一一同源（7 个 bot 逐一核对）', () => {
  const bots = Array.from({ length: 7 }, (_, i) => ({
    id: `b${i}`,
    name: `BOT 名字 ${i}`,
    sessionId: `s-${i}`,
    model: 'deepseek/chat',
    updatedAt: 1000 + i,
  }))
  const team = { mainBotIds: ['b0'], bots }
  const summaries = []
  const cards = BOT_STAGE(team, summaries, L)
  const expanded = cards.map((c) => c.workspaceId)
  const html = paintLanding({ team, cards, summaries, expanded })

  const pairs = BOT_ATTRS(html)
  assert.equal(pairs.length, 7, '7 个 bot 各画一行，且都带 data-id 与 data-bot')
  for (const bot of bots) {
    const row = pairs.find(([id]) => id === bot.sessionId)
    assert.ok(row, `bot ${bot.id}（${bot.name}）的行必须在渲染里，data-id=${bot.sessionId}`)
    assert.equal(row[1], bot.name, `bot ${bot.id} 行的 data-bot 必须等于同一个 bot 的 name`)
  }
})

test('BOT 卡里没有摘要行的会话仍画成可点行，标题回退到 Bot 名（placeholder 不丢）', () => {
  // session.list 已剥离 Bot 工区行的真实形状：卡里有 id、行表里没有这一行。
  const team = { mainBotIds: ['b0'], bots: [{ id: 'b0', name: '设计 BOT', sessionId: 's-missing' }] }
  const summaries = []
  const cards = [{ botSection: 'bot', workspaceId: 'bot:bot', title: L.bot, sessionIds: ['s-missing'] }]
  const html = paintLanding({ team, cards, summaries, expanded: ['bot:bot'] })

  const pairs = BOT_ATTRS(html)
  assert.deepEqual(pairs, [['s-missing', '设计 BOT']], 'placeholder 行必须留在渲染里，且 data-bot 取 Bot 名')
  assert.ok(ROW_TITLES(html).includes('设计 BOT'), '标题回退到 Bot 名，绝不留空标题')
})

test('两条同名「设计」的行渲染后标题恰为原标题，不带任何归属前缀（2026-11-25 用户裁定：前缀噪音整体移除，归属只留 data-bot）', () => {
  // 未分组桶的两条同名会话：一条有 botName（part），一条没有（foreign）。
  const now = Date.now()
  const summaries = [
    { sessionId: 's-owned', updatedAt: now, blank: false, projections: { values: { title: '设计', botName: '设计 BOT' } } },
    { sessionId: 's-foreign', updatedAt: now - 1000, blank: false, projections: { values: { title: '设计' } } },
  ]
  const cards = [{ workspaceId: 'ws-mixed', title: '混杂', sessionIds: ['s-owned', 's-foreign'] }]
  const html = paintLanding({ team: null, cards, summaries, expanded: ['ws-mixed'] })
  const titles = ROW_TITLES(html)

  assert.deepEqual(titles, ['设计', '设计'], '行标题恰为原标题，不加 Bot 名也不加「外部会话」前缀')
  assert.ok(!titles.some((t) => String(t).includes(L.externalChat || '__gone__')), '外部会话前缀不再出现在任何行里')
  assert.ok(
    BOT_ATTRS(html).some(([id, bot]) => id === 's-owned' && bot === '设计 BOT'),
    '归属能力保留：data-bot 行属性仍带 Bot 名',
  )
})

// ---------------------------------------------------------------- ⑤ fetchEarlierPage provenance 守卫

function earlierHarness() {
  // extractFunction 从 'function fetchEarlierPage(' 起切，会丢掉前面的 async 关键字，补回来。
  const src = `async ${extractFunction(js, 'fetchEarlierPage')}`
  const world = {
    SCLR: ' stroke-linecap="round" stroke-linejoin="round"',
    SW16: ' stroke="currentColor" stroke-width="1.6"',
    earlierBusy: false,
    earlierDone: false,
    earlierGen: 1,
    earlierCursor: 'c1',
    earlierBotOwned: true,
    earlierProbePage: null,
    earlierProbePromise: null,
    earlierBotSession: () => ({ kind: 'bot' }),
    activeSession: 's1',
    earlierPages: [],
    paintEarlierFeed() {},
    showError() {},
    console,
    Array, Promise,
    rpcCalls: [],
    answer: null,
    rpc: async (method, payload) => {
      world.rpcCalls.push({ method, payload })
      return world.answer
    },
  }
  const fn = new Function('world', `with(world){\n${src}\nreturn fetchEarlierPage;}`)(world)
  return { fn, world }
}

test('fetchEarlierPage provenance 守卫：无 provenance / 请求号不在名单 / 项越界 均拒收，全合规才放行并推进 cursor', async () => {
  // ① 无 provenance：整批拒收，不合并 items，cursor 不动。
  {
    const { fn, world } = earlierHarness()
    world.answer = { items: [{ sessionId: 's1' }], cursor: 'c2' }
    const ok = await fn()
    assert.equal(ok, false, '没有 provenance 必须拒收')
    assert.equal(world.earlierPages.length, 0, '被拒的批次不许合并进 earlierPages')
    assert.equal(world.earlierCursor, 'c1', '被拒时 cursor 不推进')
  }
  // ② provenance 名单里没有请求会话号：拒收。
  {
    const { fn, world } = earlierHarness()
    world.answer = { provenance: { partSessionIds: ['sX'] }, items: [], cursor: 'c2' }
    const ok = await fn()
    assert.equal(ok, false, 'partSessionIds 不含 sid ⇒ 拒收')
    assert.equal(world.earlierPages.length, 0)
    assert.equal(world.earlierCursor, 'c1')
  }
  // ③ 批次里出现名单外的 sessionId：拒收。
  {
    const { fn, world } = earlierHarness()
    world.answer = { provenance: { partSessionIds: ['s1'] }, items: [{ sessionId: 's1' }, { sessionId: 'sZ' }], cursor: 'c2' }
    const ok = await fn()
    assert.equal(ok, false, 'items 里出现 provenance 名单外的 sessionId ⇒ 整批拒收')
    assert.equal(world.earlierPages.length, 0)
    assert.equal(world.earlierCursor, 'c1')
  }
  // ④ 全合规：放行，合并 items，cursor 推进。
  {
    const { fn, world } = earlierHarness()
    world.answer = { provenance: { partSessionIds: ['s1', 's2'] }, items: [{ sessionId: 's1' }], cursor: 'c2' }
    const ok = await fn()
    assert.equal(ok, true, '全部合规的批次必须放行')
    assert.equal(world.earlierPages.length, 1, '合规批次的 items 合并进 earlierPages')
    assert.equal(world.earlierCursor, 'c2', '合规时 cursor 推进到响应的 cursor')
  }
})

// ---------------------------------------------------------------- 供给侧（T5）：botProvenanceForSession

test('botProvenanceForSession 从 state.json 的分段算出一份去重的 partSessionIds（T5 供给侧）', async () => {
  const proto = LanMobileBridge.prototype
  const state = {
    bots: {
      b1: { id: 'bot-1', name: '设计 BOT', sessionId: 's-cur', segments: [{ sessionId: 's-old' }, { sessionId: 's-cur' }] },
      b2: { id: 'bot-2', name: '开发 BOT', sessionId: 's-dev', segments: [] },
    },
  }
  const fake = { botNamesForSessions: async () => new Map(), _botNamesCache: { at: 1, mtimeMs: 1, names: new Map(), state }, log() {} }
  assert.deepEqual(
    await proto.botProvenanceForSession.call(fake, 's-old'),
    { botId: 'bot-1', partSessionIds: ['s-cur', 's-old'] },
    '分段里的老会话号也归该 bot，partSessionIds 去重（current + 各 segment）',
  )
  assert.equal((await proto.botProvenanceForSession.call(fake, 's-cur')).botId, 'bot-1', 'current sessionId 同样命中')
  assert.deepEqual(await proto.botProvenanceForSession.call(fake, 's-nowhere'), { botId: '', partSessionIds: [] }, '不属于任何 bot ⇒ 空名单（页侧拒收）')
  const broken = { botNamesForSessions: async () => { throw new Error('boom') }, log() {} }
  assert.equal(await proto.botProvenanceForSession.call(broken, 's-cur'), null, '读失败 ⇒ null（不加 provenance，页侧拒收，不抛异常）')
})

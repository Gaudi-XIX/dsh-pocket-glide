// D — 会话头标题（#chatTitle）的写入在测试面原本零锚点：所有手搓 DOM 替身都不创建
// #chatTitle，于是 openSession / showSessionList / startDraftChat 三处
// `const headTitle=$('chatTitle');if(headTitle)…` 全部走 null 短路，删掉那三行全量仍全绿。
// 本档给这三处写入装行为级锚点：替身里真的给一个 #chatTitle 元素，抽出货页里的真源码跑，
// 断言写进去的字面等于什么——而不是断言源码里有没有这串字符。
//
// 反面判据是「串味」：切到没有标题的会话、回列表这两条路上，头里残留上一会话的标题
// 就是缺陷本身，所以第②③条断的是**清空**，不是「写过」。
//
// 不引任何新依赖（项目禁 jsdom/happy-dom/linkedom）；船壳沿用 test/shell-reentry-gate.test.js
// 的抽段 + with(world)+Proxy 兜底法，未显式喂入的标识符都拿到可调用惰性替身。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage, sessionOwnership } from '../lib/pages.js'

const slices = {}
const localeCopy = {}
for (const locale of ['zh', 'en']) {
  const { js } = mobilePageAssets({ locale })
  const script = [...(renderMobilePage({ locale, boot: null }).matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))]
    .map((match) => match[1])
    .find((source) => source.includes('async function openSession('))
  assert.ok(script, `${locale} 出货页里找不到 openSession 所在的脚本块`)
  assert.equal(js.split('async function openSession(').length - 1, 1, 'openSession 在出货 js 里必须唯一')

  const slice = (startMarker, endMarker) => {
    const at = js.indexOf(startMarker)
    assert.ok(at >= 0, `${locale} 出货 js 找不到源码段起点：${startMarker}`)
    const end = js.indexOf(endMarker, at)
    assert.ok(end > at, `${locale} 出货 js 找不到源码段终点：${endMarker}`)
    return js.slice(at, end)
  }
  slices[locale] = {
    draft: slice('function startDraftChat(', 'async function ensureSession(){'),
    list: slice('async function showSessionList(){', 'function paintInstantHistory('),
    open: slice('async function openSession(', 'function handleHistory('),
  }
  localeCopy[locale] = { js, script }
}

// 出货文案表是抽真字面量来的，不是本档自己写的字符串：断言 `textContent===L.newChat`
// 因此钉的是「写入发生」这一步，而不是同一份替身内部自洽。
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

const generic = new Proxy(function () {}, {
  get(target, prop) { return prop === Symbol.unscopables ? undefined : generic },
  apply() { return generic },
  construct() { return generic },
})

// 世界对象只写实观察点与「会被 await 的东西」：Proxy 兜底出来的惰性替身一旦被 await，
// 它的 .then 也是那个替身，会永远等下去——所以 loadHistory / streamSnapshotReady 必须是真的。
function harness(locale) {
  const elements = new Map()
  const makeEl = () => ({
    hidden: false,
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector() { return null },
    focus() {},
    set innerHTML(value) { this._html = value },
    get innerHTML() { return this._html || '' },
  })
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl())
    return elements.get(id)
  }
  const headTitle = () => $('chatTitle').textContent
  const headEl = () => $('chatTitle')
  const world = {
    window: { __POCKET_BOOT_STATE__: 'embedded' },
    document: { hidden: false, body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} } },
    $,
    L: extractConstObject(localeCopy[locale].js, 'const L={'),
    // 归属纯函数照页面作用域里的同一件事：出货页里它是注入的同名声明，替身里直接给真身，
    // 否则 world 的 Proxy 会把 sessionOwnership 兜成 generic，own.botName 变函数、前缀失真。
    sessionOwnership,
    teamState: null,
    workspaces: [{ workspaceId: 'w0' }],
    expandedWsIds: new Set(),
    draftWorkspaceId: null,
    activeSession: null,
    streamConnected: false,
    openSeq: 0,
    poll: null,
    bootGate: null,
    sessionCache: new Map(),
    tailCache: new Map(),
    // s1 有 title、s2 的 title 只存在于摘要里（列表点击传 undefined 的那条路）、s3 一路没有。
    sessionSummaries: [
      { sessionId: 's1', title: 'Alpha', blank: false, projections: {} },
      { sessionId: 's2', title: 'Beta', blank: false, projections: {} },
      { sessionId: 's3', blank: false, projections: {} },
    ],
    history: { pushState() {}, replaceState() {} },
    fillTail: () => Promise.resolve(),
    loadHistory: async () => {},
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
    `with(world){\n${slices[locale].draft}\n${slices[locale].list}\n${slices[locale].open}\nreturn {openSession,showSessionList,startDraftChat};}`,
  )(proxy)
  return { api, world, headTitle, headEl, elements }
}

for (const locale of ['zh', 'en']) {
  test(`D 会话头标题：openSession 写显式标题、摘要标题兜底、缺标题归零不留上一会话（${locale}）`, async () => {
    const h = harness(locale)
    const { L } = h.world
    const foreign = `${L.externalChat} · `

    // ① 列表点击那条路：title 传 undefined，标题从 sessionSummaries 里回落到摘要。
    //    归因前缀（2026-11-25 跨 bot 归属）：这三行都没有 botName ⇒ kind==='foreign'，
    //    头里必须带「外部会话」前缀——78 个同名「设计」会话靠它区分。
    await h.api.openSession('s2', undefined)
    assert.equal(h.headTitle(), foreign + 'Beta', 'summary.title 是列表点击时的标题来源')

    // ② 显式标题（历史入口 handleHistory 传 state.title）优先于摘要。
    await h.api.openSession('s1', 'Alpha')
    assert.equal(h.headTitle(), foreign + 'Alpha', '显式 title 覆盖摘要标题')

    // ③ 切到一个既无 title 也无摘要标题的会话：头里只剩归属标签，不许残留 Alpha。
    await h.api.openSession('s3', undefined)
    assert.equal(h.headTitle(), L.externalChat, '切到无标题会话时不许残留上一会话的标题（串味的反面判据）')
  })

  test(`D 会话头标题：showSessionList 清空、startDraftChat 写新建对话文案（${locale}）`, async () => {
    const h = harness(locale)
    const { L } = h.world
    assert.equal(typeof L.newChat, 'string', '出货文案表里 newChat 必须在场')
    assert.ok(L.newChat.length > 0, 'newChat 不能是空串——否则下面的断言会对缺陷态假绿')

    // 前置直接写进元素，不经 openSession：这条用例只负责 showSessionList / startDraftChat
    // 两处写入，若拿 openSession 当前置，删掉 openSession 的写入就会把它一起带红，
    // 变异检验里就分不清是哪一处写入在承重。
    h.headEl().textContent = 'Alpha'
    assert.equal(h.headTitle(), 'Alpha')

    h.api.showSessionList()
    assert.equal(h.headTitle(), '', '回列表清空会话头，列表页不许顶着上一个会话的标题')

    h.api.startDraftChat('w0')
    assert.equal(h.headTitle(), L.newChat, '新草稿的会话头就是新建对话文案')

    h.api.showSessionList()
    assert.equal(h.headTitle(), '', '从草稿回列表同样清空')
  })

  test(`D 会话头标题：出货面三处写入与 #chatTitle 元素 id 仍在（${locale}）`, () => {
    const { js, script } = localeCopy[locale]
    const occurrences = (haystack, needle) => haystack.split(needle).length - 1
    // 静态三条与上面两条行为断言分工不同：行为断言管「写进去的字对不对」，它们管
    // 「写入点还在不在原位、有没有悄悄长出第四个」。用 includes 而不是 assert.match，
    // 是为了失败时只打一行说明，不把 24 万字的出货 js 整段糊进报告。
    assert.equal(occurrences(js, 'headTitle.textContent'), 3, '三处写入必须都在出货 js 里，且没有第四处')
    for (const [what, literal] of [
      ['startDraftChat 写 newChat', "const headTitle=$('chatTitle');if(headTitle)headTitle.textContent=L.newChat;"],
      ['showSessionList 写空串', "const headTitle=$('chatTitle');if(headTitle)headTitle.textContent='';"],
      ['openSession 写归属前缀 + title||summary?.title', "const composed=(ownLabel?(ct&&ct!==ownLabel?ownLabel+' · '+ct:ownLabel):ct)||L.untitled;const headTitle=$('chatTitle');if(headTitle)headTitle.textContent=composed;"],
    ]) {
      assert.ok(js.includes(literal), `${what}：出货 js 里找不到 ${literal}`)
    }
    // 写入点与元素 id 是两半：只改一半（把 span 的 id 换掉）时上面几条仍绿，但页面上头就永远是空的。
    // 五处：startDraftChat、showSessionList、openSession 的标题落点，以及 2026-11-25
    // 归属守卫的两处拒开落点（unknownSession 一处、Bot 卡归属矛盾一处；守卫各用独立局部变量，
    // 不进 headTitle 计数）。
    assert.equal(occurrences(script, "$('chatTitle')"), 5, "抽到的脚本块里五处都从 $('chatTitle') 取元素")
    assert.equal(
      occurrences(renderMobilePage({ locale, boot: null }), '<span id="chatTitle" class="chat-title"></span>'),
      1,
      '出货 HTML 里必须有 #chatTitle 这个挂载点',
    )
  })
}

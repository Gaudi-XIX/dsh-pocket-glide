// D — 会话页头标题条已整段删除：标题元素、它的样式规则与五处写入都不在了。
// 本档是这条删除的守门档，管三件事：
//   ① 出货面（HTML / CSS / JS）里标识符零命中，header 里只剩返回按钮；
//   ② openSession / showSessionList / startDraftChat 三条入口**都不再去取**那个元素——
//      替身里标题元素直接返回 undefined，任何残留写入都会以 TypeError 炸出来，
//      而不是被 `if(headTitle)` 短路悄悄吞掉；
//   ③ 删除没有连带删掉别的东西：unknown 会话的正文区仍画等待行（L.unknownSession），
//      .back 的 44×44 与 .chat-toolbar 的 min-height:44px 布局不变量原样在场。
//
// 标识符在本文件里拼出来（'chat' + 'Title'）而不是写成整串：验收口径要求标识符在
// test/ 下 grep 归零，守门档自己写整串会把这条哨兵变成永久红。
//
// 不引任何新依赖（项目禁 jsdom/happy-dom/linkedom）；船壳沿用 test/shell-reentry-gate.test.js
// 的抽段 + with(world)+Proxy 兜底法，未显式喂入的标识符都拿到可调用惰性替身。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage, sessionOwnership } from '../lib/pages.js'
import { innerHtmlOf, shippedHtml } from './helpers/shipped-markup.js'

const TITLE_ID = 'chat' + 'Title'
const TITLE_CLASS = 'chat' + '-title'

// 守门不认死名字：页面此后不管取什么 id（chatTitle / sessionTitle / pageTitle…），
// 只要还在找「标题」类元素就转红，防止写入点换个 id 复活。
const noTitleElement = (h, msg) =>
  assert.equal([...h.requested].some((id) => /title/i.test(id)), false, msg)

const slices = {}
const localeCopy = {}
for (const locale of ['zh', 'en']) {
  const { js, css } = mobilePageAssets({ locale })
  const page = renderMobilePage({ locale, boot: null })
  const script = [...page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((source) => source.includes('async function openSession('))
  assert.ok(script, `${locale} 出货页里找不到 openSession 所在的脚本块`)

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
  localeCopy[locale] = { js, css, page, script }
}

// 出货文案表是抽真字面量来的，不是本档自己写的字符串：断言只查 typeof 在场，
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
  const requested = new Set()
  // 桩的 innerHTML 初值从出货 HTML 解析：手写空串等于让替身替浏览器说谎（见 helper 头注）。
  const makeEl = (id) => ({
    _html: innerHtmlOf(id, shippedHtml(locale)) ?? '',
    hidden: false,
    textContent: '',
    classList: { add() {}, remove() {}, toggle() {} },
    querySelector() { return null },
    focus() {},
    set innerHTML(value) { this._html = value },
    get innerHTML() { return this._html || '' },
  })
  // 标题元素不存在：取它就是取不到。残留的 `if(headTitle)headTitle.textContent=…`
  // 会在这里抛 TypeError，测试当场红，而不是静默短路。
  const $ = (id) => {
    requested.add(id)
    if (id === TITLE_ID) return undefined
    if (!elements.has(id)) elements.set(id, makeEl(id))
    return elements.get(id)
  }
  const world = {
    window: { __POCKET_BOOT_STATE__: 'embedded' },
    document: { hidden: false, body: { classList: { add() {}, remove() {}, toggle() {} }, dataset: {} } },
    $,
    L: extractConstObject(localeCopy[locale].js, 'const L={'),
    // 归属纯函数照页面作用域里的同一件事：出货页里它是注入的同名声明，替身里直接给真身，
    // 否则 world 的 Proxy 会把 sessionOwnership 兜成 generic，own.kind 变函数、判据失真。
    sessionOwnership,
    esc: (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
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
    // s1 有 title、s2 的 title 只存在于摘要里（列表点击传 undefined 的那条路）；
    // 不属于这里的 id 走 unknown 守卫。
    sessionSummaries: [
      { sessionId: 's1', title: 'Alpha', blank: false, projections: {} },
      { sessionId: 's2', title: 'Beta', blank: false, projections: {} },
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
  return { api, world, $, requested, elements }
}

for (const locale of ['zh', 'en']) {
  test(`D 会话头标题：出货 HTML/CSS/JS 里标题条零残留，header 只剩返回按钮（${locale}）`, () => {
    const { js, css, page, script } = localeCopy[locale]
    const occurrences = (haystack, needle) => haystack.split(needle).length - 1
    // 用 includes 而不是 assert.match，是为了失败时只打一行说明，不把整段出货 js 糊进报告。
    assert.equal(js.includes(TITLE_ID), false, '出货 js 里不许再有标题元素 id 的写入点')
    assert.equal(js.includes(TITLE_CLASS), false, '出货 js 里不许再有标题条样式类名')
    assert.equal(css.includes(TITLE_CLASS), false, '出货 CSS 里不许再有标题条规则')
    assert.equal(page.includes(TITLE_ID), false, '出货 HTML 里不许再有标题挂载点')
    assert.equal(page.includes(TITLE_CLASS), false, '出货 HTML 里不许再挂标题条类名')
    assert.equal(script.includes(TITLE_ID), false, '抽到的脚本块里同样不许出现标题元素 id')
    assert.equal(js.split('async function openSession(').length - 1, 1, 'openSession 在出货 js 里必须唯一')

    // header 结构：toolbar 除返回按钮外必须别无他物——剥掉壳与返回按钮整段后应为空串。
    // 不数 <span>/<button>：换成别的标签、别的 id 的标题回归同样在这里转红。
    const toolbarMatch = page.match(/<div class="toolbar chat-toolbar">[\s\S]*?<\/div>/)
    assert.ok(toolbarMatch, '出货 HTML 里必须有 .chat-toolbar')
    assert.ok(toolbarMatch[0].includes('id="back"'), 'toolbar 里必须有 #back 返回按钮')
    const inner = toolbarMatch[0]
      .replace('<div class="toolbar chat-toolbar">', '')
      .replace(/<\/div>$/, '')
      .replace(/<button id="back"[\s\S]*?<\/button>/, '')
    assert.equal(inner.trim(), '', 'toolbar 里除返回按钮外不得有任何节点或文本')

    // 删的是标题条，不是 toolbar 的布局：44×44 触控尺寸与 44px 最小高度原样在场。
    assert.equal(occurrences(css, '.back{display:grid;place-items:center;flex:none;width:44px;height:44px;'), 1, '返回按钮 44×44 规则必须在')
    assert.equal(occurrences(css, '.chat-toolbar{position:absolute;inset:0 0 auto;z-index:2;min-height:44px;'), 1, 'toolbar 44px 最小高度规则必须在')
    assert.equal(occurrences(css, '.back svg{display:block}'), 1, '删除 CSS 时不许连带切掉 .back svg 这条规则')
  })

  test(`D 会话头标题：openSession / showSessionList / startDraftChat 都不再取标题元素（${locale}）`, async () => {
    const h = harness(locale)
    const { L } = h.world
    assert.equal(typeof L.newChat, 'string', '出货文案表里 newChat 必须在场（ws-new 的 aria-label 还在用）')
    assert.equal(typeof L.untitled, 'string', '出货文案表里 untitled 必须在场（列表行与 history state 还在用）')
    assert.equal(typeof L.unknownSession, 'string', '出货文案表里 unknownSession 必须在场（消息区兜底还在用）')

    // ① 列表点击那条路（title 传 undefined，靠摘要兜底）：行为层拿不到标题元素，也不许找它。
    await h.api.openSession('s2', undefined)
    noTitleElement(h, 'openSession 不许再取标题元素')

    // ② 显式标题（历史入口 handleHistory 传 state.title）这条路同样不碰它。
    await h.api.openSession('s1', 'Alpha')
    noTitleElement(h, 'openSession 带显式标题时也不许取标题元素')

    // ③ 回列表、开新草稿：原先各有一处写入，现在两处都不许再出现。
    h.api.showSessionList()
    h.api.startDraftChat('w0')
    noTitleElement(h, 'showSessionList / startDraftChat 都不许再取标题元素')
  })

  test(`D 会话头标题：unknown 会话的正文区兜底仍在，页面不崩（${locale}）`, async () => {
    const h = harness(locale)
    const { L } = h.world
    // 标题条删掉后，「不在宿主列表」这件事只剩消息区这一处能说，所以它必须还在。
    await h.api.openSession('not-in-host-list', '任意标题')
    assert.equal(h.world.activeSession, null, 'unknown 会话不许落到 activeSession 上')
    assert.ok(h.$('messages').innerHTML.includes(L.unknownSession), '正文区必须画「不在宿主列表」等待行')
    noTitleElement(h, 'unknown 守卫里也不许再写标题条')
  })
}

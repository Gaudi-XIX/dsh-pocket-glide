// 执行级 pin：过渡遮罩必须真的把「正在同步最新的消息」+ 转圈写进卡片。
//
// 为什么需要这一档（2026-11-26 review-loop 判 Blocker 的漏点）：shell-reentry-gate 与
// message-blocks 两档都把 showSyncOverlay 整个换成桩（`hidden = false` 就完事），于是
// 「注入那一步到底跑没跑」从来没被任何断言碰过。真机故障正落在这个盲区：出货 DOM 自带
// 一个空 `<div class="card">`，令 showSyncOverlay 的 `if(!box.innerHTML)` 恒假，文案与
// spinner 永不写入，全屏只剩纯黑。2215 档全绿也照漏。
//
// 本档的口径：DOM 桩的初值**从出货 HTML 解析**，不手写空串。出货 markup 一旦回退成自带
// card，桩跟着变非空、注入被守卫挡住，断言直接红——钉的是「出货真 DOM」，不是「测试作者
// 以为的 DOM」。
//
// 第二档同理：openSession 的 finally 收遮罩必须只认「会话还是这一个」，不能把判据挂在
// 「正文里有没有非 earlier 消息」上——零消息会话里那个判据永远是 null，遮罩永挂。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage } from '../lib/pages.js'
import { innerHtmlOf, openTagOf } from './helpers/shipped-markup.js'

const HTML = renderMobilePage({ locale: 'zh', boot: null })

function scriptWith(marker) {
  const blocks = [...HTML.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((src) => src.includes(marker))
  assert.ok(block, `a <script> block must contain ${marker}`)
  return block
}

const SCRIPT = scriptWith('function showSyncOverlay(')

// 参数表的配对要从右括号之后开始（默认值对象字面量里有 `}`）；函数体只配大括号，
// 因为这几段函数体里的引号内不含大括号。
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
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

// 取 #syncOverlay 的开标签与 innerHTML：统一走 test/helpers/shipped-markup.js 的 tokenizer，
// 不再在这一档里各写一份「按 div 配对」的手工扫（两份解析器必然漂移，且本档的旧扫法
// 认不出 script 里的 '</div>' 字面量）。
function overlayElement() {
  const openTag = openTagOf('syncOverlay', HTML)
  const inner = innerHtmlOf('syncOverlay', HTML)
  assert.ok(openTag && inner !== null, 'the shipped page must carry a balanced #syncOverlay')
  return { openTag, inner }
}

function overlayHarness(initialHtml) {
  const panelStates = [...initialHtml.matchAll(/data-chat-panel="([^"]+)"/g)].map((m) => m[1])
  const panels = panelStates.map((state) => ({ hidden: state !== 'loading', getAttribute: () => state }))
  const title = { textContent: '正在同步最新消息' }
  const rail = { classes: new Set(), classList: { toggle: (name, on) => { if (on) rail.classes.add(name); else rail.classes.delete(name) } } }
  const box = { hidden: true, writes: [], querySelector: (sel) => (sel === '#chatSyncTitle' ? title : sel === '#chatSyncRail' ? rail : null), querySelectorAll: (sel) => (sel === '[data-chat-panel]' ? panels : []), get innerHTML() { return initialHtml }, set innerHTML(v) { box.writes.push(String(v)) } }
  const labels = SCRIPT.match(/^const L=(\{.*\});/m)
  assert.ok(labels, 'the shipped script must carry the `const L={...}` label table')
  const L = JSON.parse(labels[1])
  const body = [
    extractFunction(SCRIPT, 'setChatSyncState'),
    extractFunction(SCRIPT, 'showSyncOverlay'),
    extractFunction(SCRIPT, 'hideSyncOverlay'),
    "const $=(id)=>(id==='syncOverlay'?box:null);",
    'const contentUp=()=>false;',
    'return {setChatSyncState,showSyncOverlay,hideSyncOverlay};',
  ].join('\n')
  return { box, L, title, rail, panels, api: new Function('box', 'L', body)(box, L) }
}

test('出货 #syncOverlay 是静态四态 DOM；show/setChatSyncState 只切 hidden、标题与 is-error，不写 innerHTML', () => {
  const { openTag, inner } = overlayElement()
  assert.match(openTag, /class="switch-overlay pk pk--chat"/, 'the overlay keeps the full-screen Pocket styling')
  assert.match(openTag, /\shidden[\s>]/, 'the overlay ships hidden')
  assert.notEqual(inner, '', 'shipped #syncOverlay must carry the four static states')
  assert.deepEqual([...inner.matchAll(/data-chat-panel="([^"]+)"/g)].map((m) => m[1]), ['loading', 'slow', 'error', 'stale'], 'four states ship in order')
  assert.match(inner, /id="chatSyncTitle">正在同步最新消息</, 'neutral syncing title ships in the markup')
  assert.match(inner, /id="chatSyncRail"/, 'rail ships in the markup')
  assert.equal((inner.match(/data-reload="1"/g) || []).length, 2, 'error and stale each carry a retry button')

  const { box, L, title, rail, api } = overlayHarness(inner)
  assert.equal(L.syncingMessages, '正在同步最新消息')
  assert.equal(L.chatFailTitle, '没能同步最新消息')
  const visible = () => panelStates(box)
  function panelStates(b) { return ['loading', 'slow', 'error', 'stale'].filter((s) => !b.querySelectorAll('[data-chat-panel]').find((p) => p.getAttribute() === s).hidden) }

  api.showSyncOverlay()
  assert.equal(box.hidden, false, 'showSyncOverlay must reveal the overlay')
  assert.equal(title.textContent, L.syncingMessages, 'revealed overlay carries the neutral syncing title')
  assert.deepEqual(visible(), ['loading'], 'only the loading panel is visible')
  assert.equal(rail.classes.has('is-error'), false, 'normal rail')
  assert.equal(box.writes.length, 0, 'showing never injects innerHTML')

  api.showSyncOverlay()
  assert.equal(box.writes.length, 0, 'a second show never rewrites the card')

  api.setChatSyncState('slow')
  assert.equal(title.textContent, L.syncingMessages, 'slow keeps the neutral title')
  assert.deepEqual(visible(), ['slow'], 'slow swaps the label in place')
  assert.equal(rail.classes.has('is-error'), false)

  api.setChatSyncState('error')
  assert.equal(title.textContent, L.chatFailTitle, 'failure title')
  assert.deepEqual(visible(), ['error'], 'error panel carries the alert icon + copy + retry')
  assert.equal(rail.classes.has('is-error'), true, 'rail turns into the danger surface')

  api.setChatSyncState('stale')
  assert.equal(title.textContent, L.chatFailTitle)
  assert.deepEqual(visible(), ['stale'], 'stale panel is the tunnel-specific copy')
  assert.equal(rail.classes.has('is-error'), true)
  assert.equal(box.writes.length, 0, 'state switches never inject or rewrite DOM')

  api.hideSyncOverlay()
  assert.equal(box.hidden, true, 'hideSyncOverlay must hide it again')
  assert.equal(box.writes.length, 0, 'hiding keeps the static DOM untouched for the next open')
})

// openSession 的 finally 块原文（从 `}finally{` 起按大括号配平）。
function finallySource(source) {
  const openAt = source.indexOf('async function openSession(')
  assert.ok(openAt >= 0, 'openSession must exist in the rendered asset')
  const at = source.indexOf('}finally{', openAt)
  assert.ok(at >= 0, 'openSession must keep a finally block')
  const start = at + '}finally{'.length
  let depth = 1
  let i = start
  let quote = ''
  while (i < source.length) {
    const char = source[i]
    if (quote) {
      if (char === '\\') { i += 2; continue }
      if (char === quote) quote = ''
    } else if (char === "'" || char === '"' || char === '`') quote = char
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i)
    }
    i += 1
  }
  throw new Error('unbalanced braces in openSession finally')
}

// 零消息会话：`#messages` 在任何选择器下都返回 null（正文里一条非 earlier 消息也没有）。
function runFinally(overrides = {}) {
  const calls = []
  const messages = { innerHTML: '', querySelector: () => null }
  const world = {
    entryToken: 1,
    kr: 1,
    painted: false,
    paintInstantHistory() { calls.push('paint') },
    windowEvents: () => [],
    streamProjections: {},
    activeSession: 's1',
    id: 's1',
    hideSyncOverlay() { calls.push('hide') },
    $: (id) => (id === 'messages'
      ? messages
      : id === 'syncOverlay' ? { hidden: false, innerHTML: '' } : null),
    ...overrides,
  }
  const scoped = new Proxy(world, {
    has: () => true,
    get(target, key) {
      if (key === Symbol.unscopables) return undefined
      if (key in target) return target[key]
      return () => undefined
    },
    set(target, key, value) { target[key] = value; return true },
  })
  new Function('world', `with(world){ ${finallySource(SCRIPT)} }`)(scoped)
  return calls
}

test('openSession 的 finally 只认会话身份收遮罩，零消息时也要收起', () => {
  assert.deepEqual(
    runFinally(),
    ['paint', 'hide'],
    'zero-message settle must still hide the overlay (no message row is not a reason to keep it up)',
  )
  assert.deepEqual(runFinally({ painted: true }), ['hide'], 'painted session: hide only, no repaint')
  assert.deepEqual(
    runFinally({ activeSession: 's2' }),
    ['paint'],
    'a session switch must not let the stale open hide the overlay of the new one',
  )
  assert.deepEqual(
    runFinally({ entryToken: 1, kr: 2 }),
    [],
    'a superseded entry (entryToken !== kr) must leave the frame alone',
  )
  const finalSrc = finallySource(SCRIPT)
  assert.equal(finalSrc.split('armSyncOverlay').length - 1, 0, 'the fixed 600ms arm clock must stay out of the entry path')
  assert.equal(finalSrc.split('clearSyncOverlayArm').length - 1, 0, 'the timer disarm must stay gone with it')
})

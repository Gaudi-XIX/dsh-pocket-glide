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
  let current = initialHtml
  const box = { hidden: true, writes: [], querySelector: () => null }
  // 真实 DOM 的 innerHTML 初值就是出货 markup 里读出来的那一串；setter 顺带记写入次数。
  Object.defineProperty(box, 'innerHTML', {
    get: () => current,
    set: (value) => { current = String(value); box.writes.push(current) },
  })
  const labels = SCRIPT.match(/^const L=(\{.*\});/m)
  assert.ok(labels, 'the shipped script must carry the `const L={...}` label table')
  const L = JSON.parse(labels[1])
  const body = [
    extractFunction(SCRIPT, 'esc'),
    extractFunction(SCRIPT, 'syncOverlayHtml'),
    extractFunction(SCRIPT, 'setChatSyncState'),
    'const transcriptHasContent=()=>false;',
    extractFunction(SCRIPT, 'contentUp'),
    extractFunction(SCRIPT, 'showSyncOverlay'),
    extractFunction(SCRIPT, 'hideSyncOverlay'),
    "const $=(id)=>(id==='syncOverlay'?box:null);",
    'return {showSyncOverlay,hideSyncOverlay};',
  ].join('\n')
  return { box, L, api: new Function('box', 'L', body)(box, L) }
}

test('出货 #syncOverlay 初始为空，showSyncOverlay 真把同步文案与转圈写进去', () => {
  const { openTag, inner } = overlayElement()
  assert.match(openTag, /class="switch-overlay"/, 'the overlay keeps the full-screen switch-overlay styling')
  assert.match(openTag, /\shidden[\s>]/, 'the overlay ships hidden')
  assert.equal(
    inner,
    '',
    'shipped #syncOverlay must start empty: showSyncOverlay only fills it when innerHTML is falsy',
  )

  const { box, L, api } = overlayHarness(inner)
  assert.equal(L.syncingMessages, '正在同步最新消息')

  api.showSyncOverlay()
  assert.equal(box.hidden, false, 'showSyncOverlay must reveal the overlay')
  assert.ok(
    box.innerHTML.includes(L.syncingMessages),
    `the revealed overlay must carry the syncing copy (${L.syncingMessages})`,
  )
  assert.match(box.innerHTML, /class="boot-step is-active"/, 'the spinner step must be active')
  assert.ok(
    box.innerHTML.includes('<span class="boot-step-label">' + L.bootLatest + '</span>'),
    'loading row label reuses the task name (同步最新消息), not the panel title',
  )
  const railToSlow = box.innerHTML.slice(
    box.innerHTML.indexOf('<div id="chatSyncRail"'),
    box.innerHTML.indexOf('<div data-chat-panel="slow"'),
  )
  assert.equal(
    (railToSlow.match(/<div\b/g) || []).length,
    (railToSlow.match(/<\/div>/g) || []).length,
    'chatSyncRail must close before the slow panel: slow/error/stale are direct children of .card',
  )
  const slowToError = box.innerHTML.slice(
    box.innerHTML.indexOf('<div data-chat-panel="slow"'),
    box.innerHTML.indexOf('<div data-chat-panel="error"'),
  )
  assert.equal(
    (slowToError.match(/<div\b/g) || []).length,
    (slowToError.match(/<\/div>/g) || []).length,
    'the slow panel must close before the error panel: all three panels are direct children of .card',
  )
  assert.match(box.innerHTML, /class="card"/, 'the copy must sit in the full-screen card')
  assert.match(box.innerHTML, /class="brand"/, 'the first row is the unified brand')
  assert.match(box.innerHTML, /Curiouser and curiouser!/, 'the second row is the unified quote')
  assert.equal(box.writes.length, 1, 'injection happens once')

  api.showSyncOverlay()
  assert.equal(box.writes.length, 1, 'a second show must not rewrite the card')

  api.hideSyncOverlay()
  assert.equal(box.hidden, true, 'hideSyncOverlay must hide it again')
  assert.ok(box.innerHTML.includes(L.syncingMessages), 'hiding keeps the injected card for the next open')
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

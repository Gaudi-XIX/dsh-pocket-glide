// 这一档钉的是「替身说的 DOM 必须等于出货 DOM」这条纪律本身，不钉某个业务行为。
//
// 背景（2026-11-26 review-loop 判 Blocker）：3b163a2 出货的 #syncOverlay 自带一个非空
// <div class="card"></div>，showSyncOverlay 的 if(!box.innerHTML) 恒假，真机上文案与 spinner
// 永不注入；而当时的 harness 桩恒从手写空串起、还把 showSyncOverlay 整个换成
// `hidden=false`，2215 档全绿照漏。修法不是补一条断言，而是把桩的初值接回出货产物。
//
// 所以这里同时钉三件：
//   ① 解析器给出的初值确实是出货字节（非空元件非空、空元件是空、未知 id 是 null）；
//   ② 出货 markup 哪天回退成自带 card，解析桩会被守卫挡住 → 用例红；旧的手写空串桩
//      在同一天仍写出文案（假绿）——两者并列，谁在说谎一眼看见；
//   ③ 四个 harness 源码里再出现「整函数替换 showSyncOverlay」或「手写 innerHTML 空串
//      做初值」就直接红，防止后来人把洞补回去。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  shippedHtml, innerHtmlOf, openTagOf, scriptBlock, extractFunction,
} from './helpers/shipped-markup.js'

const HTML = shippedHtml()
const SCRIPT = scriptBlock('function showSyncOverlay(', HTML)

// 非空元件：出货 markup 里自带内容，桩必须原样带上（桩若给 ''，等于替浏览器抹掉它）。
const SHIPPED_NON_EMPTY = {
  bootOverlay: '<h1>Pocket</h1>',
  hostCard: '确认远程重启',
  plusSheet: 'plus-handle',
  lightbox: 'lightbox-stage',
}
// 空元件：出货本就是空的，替身也该是空串（不是 null——元素存在，只是没内容）。
const SHIPPED_EMPTY = ['syncOverlay', 'messages', 'toast', 'workspaces', 'chatError']

test('出货元件初值按实解析：非空元件非空、空元件是空串、未知 id 是 null', () => {
  for (const [id, marker] of Object.entries(SHIPPED_NON_EMPTY)) {
    const inner = innerHtmlOf(id, HTML)
    assert.equal(typeof inner, 'string', `#${id} must parse to a string`)
    assert.ok(inner.includes(marker), `#${id} 的初值必须含出货内容 ${marker}`)
    assert.ok(openTagOf(id, HTML).includes(`id="${id}"`), `#${id} 的 open tag 必须对上`)
  }
  for (const id of SHIPPED_EMPTY) {
    assert.equal(innerHtmlOf(id, HTML), '', `#${id} 出货就是空的，桩也必须给空串`)
  }
  assert.equal(innerHtmlOf('noSuchId', HTML), null, '未知 id 交 null，不猜半截串')
  assert.equal(openTagOf('noSuchId', HTML), null)
})

// 把出货 markup 改回 3b163a2 的形状：遮罩自带一张空 card。
function regressedHtml() {
  const openTag = '<div id="syncOverlay" class="switch-overlay" hidden>'
  const shipped = `${openTag}</div>`
  assert.ok(HTML.includes(shipped), '出货 #syncOverlay 必须是空的（本档前提）')
  return HTML.replace(shipped, `${openTag}<div class="card"></div></div>`)
}

// 最小注入台：box 的 innerHTML 初值由调用方给（这正是被钉的那一格），其余全用出货实现。
function injectionHarness(html, initialHtml) {
  let current = initialHtml
  const box = { hidden: true, writes: [], querySelector: () => null }
  Object.defineProperty(box, 'innerHTML', {
    get: () => current,
    set: (value) => { current = String(value); box.writes.push(current) },
  })
  const script = scriptBlock('function showSyncOverlay(', html)
  const L = JSON.parse(script.match(/^const L=(\{.*\});/m)[1])
  const body = [
    extractFunction(script, 'esc'),
    extractFunction(script, 'syncOverlayHtml'),
    extractFunction(script, 'showSyncOverlay'),
    extractFunction(script, 'hideSyncOverlay'),
    "const $=(id)=>(id==='syncOverlay'?box:null);",
    'return {showSyncOverlay,hideSyncOverlay};',
  ].join('\n')
  return { box, L, api: new Function('box', 'L', body)(box, L) }
}

test('出货回退成自带 card 时：解析桩被守卫挡住，旧手写空串桩仍假绿', () => {
  const regressed = regressedHtml()
  const regressedInner = innerHtmlOf('syncOverlay', regressed)
  assert.equal(regressedInner, '<div class="card"></div>', '回归 markup 的 #syncOverlay 必须自带一张 card')

  // ① 解析桩（新口径）：出货真 DOM 非空 → 守卫恒假 → 不注入。用例在这一天会红。
  const parsed = injectionHarness(regressed, regressedInner)
  parsed.api.showSyncOverlay()
  assert.equal(parsed.box.hidden, false, '遮罩仍会被显示（这是它本来的行为）')
  assert.equal(parsed.box.writes.length, 0, '守卫挡住了注入：出货 DOM 非空时 showSyncOverlay 不写卡片')
  assert.ok(
    !parsed.box.innerHTML.includes(parsed.L.syncingMessages),
    '解析桩必须复现真机故障：文案没进 DOM',
  )

  // ② 旧手写空串桩（原口径）：同一份回归 markup 上仍把文案写进去 → 与真机相反，假绿。
  const legacy = injectionHarness(regressed, '')
  legacy.api.showSyncOverlay()
  assert.equal(legacy.box.writes.length, 1, '旧桩不知道 DOM 非空，照写不误')
  assert.ok(
    legacy.box.innerHTML.includes(legacy.L.syncingMessages),
    '旧桩在回归 markup 上写出文案——这正是它误判的地方',
  )

  // ③ 出货是空的时候，解析桩照常注入（证明①的红来自 markup 非空，不是桩坏了）。
  const ok = injectionHarness(HTML, innerHtmlOf('syncOverlay', HTML))
  ok.api.showSyncOverlay()
  assert.equal(ok.box.writes.length, 1, '出货为空时注入照常发生')
  assert.match(ok.box.innerHTML, /class="boot-step is-active"/, '转圈步必须是激活态')
})

// 源码守卫：把「整函数替换」「手写空串初值」这两种回退挡在提交前。
const HARNESS_FILES = [
  'message-blocks.test.js',
  'pages-chat-title.test.js',
  'cross-bot-attribution.test.js',
  'shell-boot-smoke.test.js',
]

test('harness 源码不再手写空串初值、不再整函数替换 showSyncOverlay', () => {
  for (const file of HARNESS_FILES) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
    assert.match(source, /from '\.\/helpers\/shipped-markup\.js'/, `${file} 必须从 helper 取初值`)
    // 只禁「初值写死空串」；`get innerHTML(){return this._html||''}` 是 DOM 的正常语义，留着。
    assert.doesNotMatch(source, /_html:\s*''/, `${file} 不许把 _html 初值写死空串`)
  }

  const blocks = readFileSync(new URL('./message-blocks.test.js', import.meta.url), 'utf8')
  assert.match(blocks, /SYNC_OVERLAY_FNS/, 'message-blocks 必须拼入出货的遮罩三件套')
  assert.match(blocks, /innerHtmlOf\('syncOverlay'\)/, 'message-blocks 的遮罩初值必须来自出货 markup')
  for (const name of ['showSyncOverlay', 'hideSyncOverlay', 'syncOverlayHtml']) {
    assert.doesNotMatch(
      blocks,
      new RegExp(`const ${name}\\s*=`),
      `message-blocks 不许把 ${name} 整函数替换掉（那正是漏检的洞）`,
    )
  }
})

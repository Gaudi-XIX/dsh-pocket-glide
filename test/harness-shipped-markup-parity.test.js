// 这一档钉的是「替身说的 DOM 必须等于出货 DOM」这条纪律本身，不钉某个业务行为。
//
// 背景（2026-11-26 实测）：出货的 #syncOverlay 自带一个非空
// <div class="card"></div>，showSyncOverlay 的 if(!box.innerHTML) 恒假，真机上文案与 spinner
// 永不注入；而当时的 harness 桩恒从手写空串起、还把 showSyncOverlay 整个换成
// `hidden=false`，2215 档全绿照漏。修法不是补一条断言，而是把桩的初值接回出货产物。
//
// 所以这里同时钉三条具名断言（①–③）+ 一条 test/ 全局兜底（第 ④ 条，见文件尾）：
//   ① 解析器给出的初值确实是出货字节（非空元件非空、空元件是空、未知 id 是 null）；
//   ② 出货 markup 哪天回退成自带 card，解析桩会被守卫挡住 → 用例红；旧的手写空串桩
//      在同一天仍写出文案（假绿）——两者并列，谁在说谎一眼看见；
//   ③ 四个 harness 源码里再出现「整函数替换 showSyncOverlay」或「手写 innerHTML 空串
//      做初值」就直接红，防止后来人把洞补回去。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import {
  shippedHtml, innerHtmlOf, openTagOf, scriptBlock, extractFunction,
} from './helpers/shipped-markup.js'

const HTML = shippedHtml()
const SCRIPT = scriptBlock('function showSyncOverlay(', HTML)

// 非空元件：出货 markup 里自带内容，桩必须原样带上（桩若给 ''，等于替浏览器抹掉它）。
const SHIPPED_NON_EMPTY = {
  bootOverlay: '正在进入 Pocket',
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
    extractFunction(script, 'bootStepsMarkup'),
    'const chatSyncRows=()=>{};',
    extractFunction(script, 'syncOverlayHtml'),
    extractFunction(script, 'setChatSyncState'),
    'const transcriptHasContent=()=>false;',
    extractFunction(script, 'contentUp'),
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
  assert.match(ok.box.innerHTML, /class="boot-step is-active"/, '共享骨架首行是激活态')
  assert.ok(ok.box.innerHTML.includes(ok.L.bootList) && ok.box.innerHTML.includes(ok.L.bootLatest), '两行名从共享骨架来')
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

// 第 4 条全局守卫：test/ 下任何 harness/桩档都不许把 innerHTML / _html 的初值写死成空串——
// 初值必须从 shippedHtml()/innerHtmlOf() 解析出货壳来（见 test/helpers/shipped-markup.js）。
// 上面四个具名文件守卫只覆盖四档；这条对 test/ 全部 .test.js 兜底，防「新写第六档 harness 忘走
// helper、手写空串起」静默漏过（2026-11-26 那次 Blocker 的同源盲区）。
//
// 存量违规不当场改造（本卡写域只有本文件），逐条挂进下面的 DELTA 豁免；清单只缩不扩——存量改造后
// 条目变死须删（「无死条」断言红），新档写死空串即红（「无漏扫」断言红）。守卫文件自身自排除
// （落地后豁免字面就写在本文件里，不自排除则自红）。
const SM_INITIAL_HTML_RE = /(?:innerHTML|_html)\s*:\s*(?:''|"")/

// DELTA 豁免：文件名 -> 允许存在的精确行文本（trim 后全等）。行号为 propose 基线时点值，按文本键合、不按行号。
const SM_DELTA_EXEMPT = {
  'cross-bot-attribution.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'draft-model-label.test.js': [
    "const settingsHost = { innerHTML: '', hidden: false, querySelectorAll: () => [] }",
    "function $(id){return id==='sessionSettings'?box:{hidden:true,innerHTML:'',querySelectorAll:()=>[],setAttribute(){},dataset:{}}}",
  ],
  'earlier-parts.test.js': [
    "const host={className:'',_html:'',removed:false,remove(){this.removed=true}}",
  ],
  'first-frame-verdict.test.js': [
    "innerHTML: '',",
  ],
  'goal-queue-dock.test.js': [
    "const fake = (rec) => () => ({ innerHTML: '', hidden: true, offsetHeight: 120, querySelector: () => null, classList: { toggle(...a) { rec.push(a) }, add() {}, remove() {} } });",
    "const fake = () => ({ innerHTML: '', hidden: true, offsetHeight: 120, querySelector: () => null, classList: { toggle() {}, add() {}, remove() {} } });",
  ],
  'landing-bot-cards.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'landing-warm-row-count.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'list-bounds.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'pages-open-first-frame.test.js': [
    "innerHTML: '',",
  ],
  'pages-question-freeze-sources.test.js': [
    "const box = { scrollTop: top, scrollHeight: height, clientHeight: 735, innerHTML: '' }",
    "const box = { scrollTop: 1200, scrollHeight: 2900, clientHeight: 735, innerHTML: '' }",
    "const box = { scrollTop: 1200, scrollHeight: 2900, clientHeight: 735, innerHTML: '' }",
  ],
  'pages-render-fixes.test.js': [
    "const host = { innerHTML: '' }",
    "function $(id){return id==='prompt'?box:{value:'',hidden:false,disabled:false,style:{},innerHTML:''}}",
    "const settingsHost = { innerHTML: '', hidden: false, querySelectorAll: () => [] }",
    "function $(id){return id==='sessionSettings'?box:{hidden:true,innerHTML:'',querySelectorAll:()=>[],setAttribute(){},dataset:{}}}",
  ],
  'pages-scroll-anchors.test.js': [
    "innerHTML: '',",
    "scrollHeight: 0, scrollTop: 0, clientHeight: 0, innerHTML: '',",
    "const hidden = { scrollHeight: 0, scrollTop: 0, clientHeight: 0, innerHTML: '', querySelectorAll() { return [] }, querySelector() { return null } }",
    "const host = { innerHTML: '' }",
  ],
  'paint-instant-full-pack.test.js': [
    "const box = { innerHTML: '', clientHeight: 844 }",
  ],
  'pick-toggle-anchor-restore.test.js': [
    "const listModel = { dataset: { field: 'model' }, hidden: true, innerHTML: '' }",
    "const listPreset = { dataset: { field: 'preset' }, hidden: true, innerHTML: '' }",
  ],
  'pin-submit-success-state.test.js': [
    "innerHTML: '',",
  ],
  'pocket-hidden-bots-and-ungrouped.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'pocket-ungrouped-collapse-landing.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'question-no-gesture-no-submit.test.js': [
    "innerHTML: '',",
  ],
  'stop-pending.test.js': [
    "_html: '',",
  ],
  'subagent-panel.test.js': [
    "_html: '',",
  ],
  'subagent-session-dom-assertions.test.js': [
    "innerHTML: '',",
  ],
  'sync-overlay-injection.test.js': [
    "const messages = { innerHTML: '', querySelector: () => null }",
    ": id === 'syncOverlay' ? { hidden: false, innerHTML: '' } : null),",
  ],
  'ungrouped-heading.test.js': [
    "const host = { innerHTML: '' }",
  ],
  'workspace-head-notices.test.js': [
    "const host = { innerHTML: '' }",
  ],
}

test('test/ 全局守卫：harness 桩 innerHTML/_html 初值禁手写空串（DELTA 豁免只缩不扩）', () => {
  const SELF = 'harness-shipped-markup-parity.test.js'
  // 自排除：守卫文件落地后自身源码里就写着全部豁免字面，不排除则自红。
  const scanned = readdirSync(new URL('.', import.meta.url))
    .filter((name) => name.endsWith('.test.js') && name !== SELF)
    .sort()

  const actual = {}
  for (const file of scanned) {
    const source = readFileSync(new URL('./' + file, import.meta.url), 'utf8')
    const hits = source
      .split('\n')
      .filter((line) => SM_INITIAL_HTML_RE.test(line))
      .map((line) => line.trim())
    if (hits.length > 0) actual[file] = hits
  }

  const actualFiles = Object.keys(actual).sort()
  const exemptFiles = Object.keys(SM_DELTA_EXEMPT).sort()

  // 无漏扫 + 无死条：谓词命中的文件集合必须与豁免表文件集合全等。
  assert.deepEqual(
    actualFiles,
    exemptFiles,
    '谓词命中的文件集合必须与 DELTA 豁免文件集合全等（无漏扫、无死条）',
  )

  // 逐档多重集合全等：每档命中行（trim 后，保留重复）必须与豁免行逐行全等。
  for (const file of exemptFiles) {
    const got = actual[file].slice().sort()
    const want = SM_DELTA_EXEMPT[file].slice().sort()
    assert.deepEqual(got, want, file + ' 的命中行必须与豁免行逐行全等（无漏扫、无死条）')
  }

  // 计数闭合：豁免 24 档 / 36 处，谓词实际命中亦 36 处（AC2.2）。
  const exemptTotal = exemptFiles.reduce((n, f) => n + SM_DELTA_EXEMPT[f].length, 0)
  const hitTotal = actualFiles.reduce((n, f) => n + actual[f].length, 0)
  assert.equal(exemptFiles.length, 24, 'DELTA 豁免必须覆盖 24 档')
  assert.equal(exemptTotal, 36, 'DELTA 豁免必须恰为 36 处')
  assert.equal(hitTotal, 36, '谓词实际命中必须恰为 36 处')
})

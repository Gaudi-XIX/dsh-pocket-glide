// 这一档钉的是「替身说的 DOM 必须等于出货 DOM」这条纪律本身，不钉某个业务行为。
//
// 2026-12-26 四页统一后：#syncOverlay 不再是空壳 + JS 注入，而是出货文档里的静态四态 DOM
// （loading / slow / error / stale）；showSyncOverlay/setChatSyncState 只切换 hidden/标题/文案，不写 innerHTML。
// 所以这里钉：① 解析器给出的初值确实是出货字节（非空元件非空、空元件是空、未知 id 是 null）；
// ② 静态四态和两条错误态的整组 DOM 确实在出货 markup 里，状态函数只切状态不注入；
// ③ harness 源码里继续走 shipped-markup helper，不把手写空串初值或整函数替换带回来。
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
  syncOverlay: 'data-chat-panel="stale"',
  hostCard: '确认远程重启',
  plusSheet: 'plus-handle',
  lightbox: 'lightbox-stage',
}
// 空元件：出货本就是空的，替身也该是空串（不是 null——元素存在，只是没内容）。
const SHIPPED_EMPTY = ['messages', 'toast', 'workspaces', 'chatError']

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

test('同步遮罩静态四态随文档出货：状态函数只切 hidden/标题/样式，从不写 innerHTML', () => {
  const inner = innerHtmlOf('syncOverlay', HTML)
  assert.match(openTagOf('syncOverlay', HTML), /id="syncOverlay"[^>]*hidden/, '遮罩出生隐藏')
  const panels = [...inner.matchAll(/data-chat-panel="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(panels, ['loading', 'slow', 'error', 'stale'], '四态面板按序随文档出货')
  assert.match(inner, /id="chatSyncTitle">正在同步最新消息</, '标题初始为中性同步文案')
  assert.match(inner, /id="chatSyncRail"/, '信息栏随文档出货')
  assert.match(inner, /网络较慢，仍在同步最新消息…/, 'slow 文案在文档里，不再由 JS 拼')
  assert.match(inner, /最新消息没能同步出来/, 'error 文案在文档里')
  assert.match(inner, /连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。/, 'stale 文案在文档里')
  assert.equal((inner.match(/data-reload="1"/g) || []).length, 2, 'error 与 stale 各有一个重试按钮')
  assert.equal((inner.match(/<svg /g) || []).length, 2, 'error 与 stale 各有同一枚告警图标')
  const script = scriptBlock('function setChatSyncState(', HTML)
  const show = extractFunction(script, 'showSyncOverlay')
  const hide = extractFunction(script, 'hideSyncOverlay')
  const set = extractFunction(script, 'setChatSyncState')
  assert.equal(/innerHTML|insertAdjacentHTML/.test(show + hide + set), false, '显示/切换/隐藏都不注入 DOM')
  // 真函数 + 假元件：只切 class/hidden/文案。
  const mk = (state) => ({ hidden: state !== 'loading', text: '', attrs: { 'data-chat-panel': state }, getAttribute() { return this.attrs['data-chat-panel'] } })
  const panelsEls = ['loading', 'slow', 'error', 'stale'].map(mk)
  const rail = { classes: new Set(), classList: { toggle: (n, on) => { if (on) rail.classes.add(n); else rail.classes.delete(n) } } }
  const title = { textContent: '正在同步最新消息' }
  const box = { hidden: true, querySelector: (sel) => (sel === '#chatSyncTitle' ? title : sel === '#chatSyncRail' ? rail : null), querySelectorAll: (sel) => (sel === '[data-chat-panel]' ? panelsEls : []) }
  const L = JSON.parse(script.match(/^const L=(\{.*\});/m)[1])
  const api = new Function('box', 'L', 'contentUp', 'tailDrain', 'odSet', 'transcriptHasContent', 'activeSession', 'transcriptOwner', 'clearTransientError', 'importantErrorActive', 'lastTranscriptErr', 'connectionMode', 'armSkeletonWatchdog', 'loadHistory', 'showSyncOverlayFor', 'hideSyncOverlay', 'showSyncOverlay', [
    'const $=(id)=>id==="syncOverlay"?box:null;',
    extractFunction(script, 'setChatSyncState'),
    'function hideSyncOverlay(){const b=$("syncOverlay");if(b)b.hidden=true;if(typeof tailDrain==="function")tailDrain()}'.replace('const b=','const b='),
    extractFunction(script, 'showSyncOverlay'),
    'return {showSyncOverlay,hideSyncOverlay,setChatSyncState};',
  ].join('\n'))(box, L, () => false, () => {}, () => {}, () => false, 's1', null, () => {}, false, null, 'lan', () => {}, async () => {}, () => {}, undefined, undefined)
  const visible = () => panelsEls.filter((p) => !p.hidden).map((p) => p.getAttribute('data-chat-panel'))
  api.showSyncOverlay()
  assert.equal(box.hidden, false, 'showSyncOverlay 显示遮罩')
  assert.equal(title.textContent, L.syncingMessages, '标题回中性同步文案')
  assert.deepEqual(visible(), ['loading'], 'loading 面板可见')
  assert.equal(rail.classes.has('is-error'), false)
  api.setChatSyncState('slow')
  assert.equal(title.textContent, L.syncingMessages, '慢同步不改标题')
  assert.deepEqual(visible(), ['slow'])
  api.setChatSyncState('error')
  assert.equal(title.textContent, L.chatFailTitle, '失败标题')
  assert.equal(rail.classes.has('is-error'), true, '信息栏挂 is-error')
  assert.deepEqual(visible(), ['error'])
  api.setChatSyncState('stale')
  assert.equal(title.textContent, L.chatFailTitle)
  assert.deepEqual(visible(), ['stale'])
  api.hideSyncOverlay()
  assert.equal(box.hidden, true, 'hide 只隐藏')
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
  assert.match(blocks, /SYNC_OVERLAY_FNS/, 'message-blocks 必须拼入出货的遮罩函数集')
  assert.match(blocks, /innerHtmlOf\('syncOverlay'\)/, 'message-blocks 的遮罩初值必须来自出货 markup')
  for (const name of ['showSyncOverlay', 'hideSyncOverlay', 'setChatSyncState']) {
    assert.doesNotMatch(
      blocks,
      new RegExp(`const ${name}\\s*=`),
      `message-blocks 不许把 ${name} 整函数替换掉（那正是漏检的洞）`,
    )
  }
})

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
// 同步页真实阶段（2026-12-26）：四行按真实网络路径走；分母只数真正要取的行，多批并发 2，
// 每步给本轮实测 RTT 中位数（取不到不显示）。静态四总数与「详情」层已撤出过渡卡（2026-12-26），.syn 四行是唯一进度。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const L = JSON.parse(js.match(/^const L=(\{.*\});/m)[1])
const TX = transitionCopy(true)

function extractFunction(source, name) {
  const at = source.indexOf(`function ${name}(`)
  assert.notEqual(at, -1, `${name} must exist in the shipped asset`)
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error(`unbalanced ${name}`)
}
const num = (name) => Number(js.match(new RegExp(`const ${name}=(\\d+);`))[1])
const micro = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
const hostOf = () => ({ querySelectorAll: () => [] })

function stageSandbox(options = {}) {
  const rows = options.rows || []
  const cells = new Map(['list', 'tails', 'fill', 'ready'].map((k) => [k, { textContent: '', hidden: false, dataset: { k }, classList: { toggle() {} } }]))
  const ov = { querySelectorAll: (sel) => (sel === '[data-k]' ? [...cells.values()] : []) }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const tailCache = new Map(), tailArmedAt = {}, tailReadyAt = {}, tailPending = new Set(), tailFailed = {}, tailSettled = {}
  const helpers = js.slice(js.indexOf('let tGate='), js.indexOf('const TAIL_BASE_KEY='))
  const names = ['contentBlocks', 'eventSeq', 'rowStampOf', 'extractTail', 'tailPack', 'tailHave', 'absorbTail', 'requestVisibleTails']
  const body = [
    `const TAIL_TEXT_LIMIT=${num('TAIL_TEXT_LIMIT')},TAIL_PACK_MAX=${num('TAIL_PACK_MAX')},TAIL_CACHE_MAX=${num('TAIL_CACHE_MAX')},TAIL_RETRY_MAX=${num('TAIL_RETRY_MAX')},TAIL_BATCH_MAX=${num('TAIL_BATCH_MAX')},TAIL_ROUNDS_MAX=${num('TAIL_ROUNDS_MAX')},TAIL_REQUEUE_MAX=${num('TAIL_REQUEUE_MAX')};`,
    'const sessionSummaries=rows;const noSyncIds=new Set();let activeSession=null;let tailRound=Promise.resolve();',
    'const titleRowsOnScreen=()=>rows;const lastMessageAtOf=()=>0;const saveTailBase=()=>{};const tailBaseHas=()=>false;const trimTo=(p)=>p;const syncRowClock=()=>{};const noteSessionMessageAt=()=>{};const refreshUnreadBadges=()=>{};',
    names.map((n) => extractFunction(js, n)).join('\n'),
    helpers,
    'return { tS, requestVisibleTails, tailCache, tailArmedAt, tailReadyAt, tailSettled, cells }',
  ].join('\n')
  const fn = new Function('rpc, rows, $, L, tailCache, tailArmedAt, tailReadyAt, tailPending, tailFailed, tailSettled, cells', body)
  return fn(options.rpc || (() => Promise.resolve({ tails: {} })), rows, $, L, tailCache, tailArmedAt, tailReadyAt, tailPending, tailFailed, tailSettled, cells)
}

test('主页卡主位是四行真实阶段；「详情」折叠层与旧五阶梯已撤除（PRODUCT 第 5 条）', () => {
  assert.ok(SHIPPED.includes('<div class="syn">'), '真实阶段行在主位')
  for (const k of ['list', 'tails', 'fill', 'ready']) assert.ok(SHIPPED.includes(`data-k="${k}"`), `缺阶段行 ${k}`)
  // 2026-12-26 撤「详情」层：折叠层不再存在，旧五阶梯零绘制；.syn 四行是过渡页唯一进度。
  // 先剥掉 <script> 段再数，脚本里的同步等待行模板碎片（syncOverlayHtml）不算绘制行。
  assert.ok(!SHIPPED.includes('<details class="bd">'), '「详情」折叠层已撤除')
  assert.ok(!('bootDetail' in TX), 'bootDetail 文案键已撤除')
  // markup 级查绘制行（<style> 里的 .boot-step 选择器服务于消息区转圈步，保留不算绘制）。
  const dom = SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')
  assert.ok(!/<div class="boot-step/.test(dom), '旧五阶梯不再绘于过渡卡')
  assert.ok(!dom.includes('class="bsc"'), '阶梯计数格不再绘制')
  // 「比例复原 + 可显示范围放大」判据（2026-12-26 驳回订正）：
  // .sy 回到 13px / padding 6px 0 的原比例（与消息区 .boot-step 同口径，单行不折）；
  // 放大落在容器：遮罩内距 24→12px、卡 max-width 340→366px、.syn 上缘 26px + 行间 20px。
  const sy = css.match(/\.sy\{[^}]*\}/)
  assert.ok(sy, '.sy 有样式')
  assert.match(sy[0], /font-size:13px/, '.sy 字号回到 13px 原比例')
  assert.match(sy[0], /padding:6px 0/, '.sy 行内距回到 6px 0，不撑字也不撑行距')
  assert.doesNotMatch(sy[0], /min-height:|line-height:|display:flex|padding-left/, '.sy 不额外撑高或改行高')
  assert.ok(!css.includes('.sy.on::before'), '自加的左侧色条已撤除')
  assert.match(css.match(/\.sy\.on\{[^}]*\}/)[0], /font-weight:600/, '进行中行加粗高亮仍在')
  assert.match(css.match(/\.syn\{[^}]*\}/)[0], /margin:26px auto 0;text-align:left;display:grid;gap:20px/, '.syn 容器放大：上缘 26px + 行间 20px')
  assert.match(css.match(/\.switch-overlay\{[^}]*\}/)[0], /padding:12px/, '遮罩内距 24→12px 释放横向显示范围')
  assert.match(css.match(/\.switch-overlay \.card\{[^}]*\}/)[0], /max-width:366px/, '卡宽 340→366px 容纳最长阶段行单行')
  assert.ok(!css.includes('.bd{'), '.bd 样式已撤除')
  assert.equal(TX.syncList, L.sL, '首行文案与页面表同源')
  assert.equal(TX.syncTails, L.sT, '第二行文案与页面表同源')
  assert.match(css, /\.syn\{/, '真实阶段行有样式')
})

test('分母只数真正需要取的行：已预载且新鲜的行不算，批返回才递增', async () => {
  const rows = [
    { sessionId: 'a', updatedAt: 10, projections: { asOfSeq: 11 } },
    { sessionId: 'b', updatedAt: 10, projections: { asOfSeq: 12 } },
    { sessionId: 'c', updatedAt: 10, projections: { asOfSeq: 13 } },
  ]
  let release
  const sandbox = stageSandbox({ rows, rpc: () => new Promise((r) => { release = r }) })
  sandbox.tS.on = 1
  sandbox.tS.list = 1
  // a 行已经预载且新鲜：tFresh 命中，不进分母。
  sandbox.tailCache.set('a', { filled: true, pack: [{ event: { type: 'assistant/message', seq: 11, data: {} } }] })
  sandbox.tailArmedAt.a = 11
  sandbox.tailReadyAt.a = 11
  const p = sandbox.requestVisibleTails(hostOf())
  await micro()
  assert.equal(sandbox.tS.need, 2, '分母只数 b、c 两行（剔除 a）')
  assert.equal(sandbox.tS.got, 0)
  assert.match(sandbox.cells.get('tails').textContent, /已 0 /)
  assert.match(sandbox.cells.get('tails').textContent, /共 2 条/)
  assert.match(sandbox.cells.get('list').textContent, /✓/, '清单到手打勾')
  release({ tails: { b: { updatedAt: 10, seq: 12, events: [{ event: { type: 'assistant/message', seq: 12, data: {} } }] }, c: { updatedAt: 10, seq: 13, events: [{ event: { type: 'assistant/message', seq: 13, data: {} } }] } } })
  await p
  await micro()
  assert.equal(sandbox.tS.got, 2, '批返回后递增到满')
  assert.ok(sandbox.tS.doned)
  assert.ok(sandbox.tS.rtt.tails.length > 0, '记下本轮实测 RTT')
  assert.match(sandbox.cells.get('tails').textContent, /✓/)
  assert.match(sandbox.cells.get('tails').textContent, /约 1 秒/, 'RTT 中位数写成等待提示')
})

test('多批并发上限 2：第一批未回来前只发两批，回来后补下一批', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ sessionId: 's' + i, updatedAt: 10, projections: { asOfSeq: 100 + i } }))
  const asked = []
  const queue = []
  const sandbox = stageSandbox({ rows, rpc: (method, payload) => { asked.push(payload.sessions.slice()); return new Promise((r) => { queue.push(r) }) } })
  sandbox.tS.on = 1
  const p = sandbox.requestVisibleTails(hostOf())
  await micro()
  assert.equal(asked.length, 2, '并发上限 2 批，不串行排队')
  assert.equal(sandbox.tS.need, 25)
  queue.shift()({ tails: {} })
  await micro()
  assert.equal(asked.length, 3, '一批回来立刻补下一批（仍在飞 2 批）')
  while (queue.length) {
    queue.shift()({ tails: {} })
    await micro()
  }
  await p
  assert.equal(asked.length, 3, '25 行 = 10 + 10 + 5 三批')
})

test('过渡页不再写入 f/v 口径：bootNote「正在同步最新的消息 N/M」零命中，主位仍是四行阶段', () => {
  // 主位：四行真实阶段存在（取会话清单 / 各对话最新内容 / 补整屏 / 已就绪）
  assert.ok(SHIPPED.includes('<div class="syn">'), '主位有 .syn 阶段区')
  for (const k of ['list', 'tails', 'fill', 'ready']) assert.ok(SHIPPED.includes(`data-k="${k}"`), `阶段行 ${k} 在主位`)
  // 过渡页 DOM（出货 HTML）里不得出现 f/v 分口径
  assert.equal((SHIPPED.match(new RegExp('正在同步最新的消息\\s+\\d+\\s*\\/\\s*\\d+', 'g')) || []).length, 0, '过渡页 DOM 零「正在同步最新的消息 N/M」')
  // 曾把 f/v 拼进 bootNote 的那行源码必须不出现在出货脚本里
  assert.ok(!js.includes('String(blk.f)'), 'bootNote 赋值不得再拼 String(blk.f)')
  assert.ok(!js.includes("L.syncingMessages+' '"), 'bootNote 不得再把同步进度拼进文案')
})

// 点入会话页：首帧 tail 包画完之后，下一页（更早历史）只发一次预取，且必须排在 requestAnimationFrame
// 之后——首帧渲染不等它；结果先落内存，到达时若已满屏 / 读者已滚动 / 已离开这一页就整页丢弃，
// 否则按 scrollHeight 高差锁滚动追加到列表顶部（PRODUCT 第 3 条不跳不抖；第 4 条按屏补、不满屏才补）。
// 走真 primeReset / primeNextPage / applyPrimedPage / screenFull / qk / olderPage / mergeEntries 路径，
// 只替身 IO、DOM 几何与 rAF 队列。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const NOW = new Date(2026, 11, 25, 19, 30, 0).getTime()
const SEQ = (seq) => ({ event: { type: 'user/message', seq, time: NOW, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'm' + seq }] } } } })

function extractFunction(source, name) {
  const at = source.indexOf('function ' + name + '(')
  assert.notEqual(at, -1, name + ' must exist in the shipped asset')
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error('unbalanced braces after ' + name)
}

function makeHarness() {
  const order = []
  const rpcCalls = []
  const rafs = []
  const timers = []
  const paints = []
  const created = []
  const pending = []
  const box = {
    innerHTML: String(), clientHeight: 400, scrollTop: 0, scrollHeight: 1200, baseHeight: 1200,
    querySelector(sel) { return sel === '.message' && paints.length ? {} : null },
    querySelectorAll() { return [] },
  }
  const paint = (messages) => {
    paints.push(messages.length)
    order.push('paint')
    box.innerHTML = messages.map(() => '<div class="message"></div>').join('')
    box.scrollHeight = box.baseHeight + messages.length * 60
    return true
  }
  const state = {
    Promise, Math, JSON, Number, String, Array, Object, Map, Set, console, innerHeight: 400,
    activeSession: null, olderEvents: [], olderHasMore: true, olderExhausted: false,
    skipAnchorOnce: false, measuredTotal: 0, measuredNeed: 460, transcriptAnchor: null,
    npSeq: 0, npArmed: null, npCache: null, npApex: 0, pack: [], full: false, subagentView: null,
    $(id) { return id === 'messages' ? box : null },
    requestAnimationFrame(fn) { rafs.push(fn); return rafs.length },
    setTimeout(fn) { timers.push(fn); return timers.length }, clearTimeout() {}, setInterval() { return 1 }, clearInterval() {},
    rpc(method, payload) {
      order.push('rpc')
      const call = { method, payload }
      rpcCalls.push(call)
      return new Promise((resolve, reject) => { pending.push({ call, resolve, reject }) })
    },
    // 追加页的滚动锁由真实 paintMessages 的既有高差补偿负责（正本 transcript-order.test.js:259
    // 钉的 `box.scrollTop=prevTop+(box.scrollHeight-prevHeight)`），这里照同一条式子替身。
    paintMessages(b, messages) {
      const prevHeight = b.scrollHeight, prevTop = b.scrollTop
      paint(messages)
      b.scrollTop = prevTop + (b.scrollHeight - prevHeight)
      return true
    },
    messagesWithOptimistic(d) { return d },
    visibleMessages(events) { return Array.isArray(events) ? events.slice() : [] },
    windowEvents() { return state.pack.concat(state.olderEvents) },
    measureRows(render, messages, b) {
      state.measuredNeed = ((b && b.clientHeight) || 0) * 1.15
      state.measuredTotal = state.full ? state.measuredNeed + 1 : state.measuredNeed / 2
      return messages.length
    },
    programmaticScroll() { order.push('progscroll') },
    readTranscriptAnchor() { return { top: 0 } },
    document: { createElement(tag) { created.push(tag); return {} }, querySelector() { return null } },
    window: { innerHeight: 400 },
  }
  const names = ['primeNextPage', 'applyPrimedPage', 'screenFull', 'qk', 'olderPage', 'mergeEntries', 'eventSeq']
  const source = names.map((name) => extractFunction(js, name)).join('\n')
  const body = [source, 'return { primeNextPage, applyPrimedPage, screenFull, qk }'].join('\n')
  const proxy = new Proxy(state, { has: () => true, get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true } })
  const api = new Function('scope', 'with(scope){' + body + '}')(proxy)
  return {
    api, state, box, order, rpcCalls, rafs, paints, created, pending,
    paintFrame(messages) { return paint(messages) },
    runRaf() { const fn = rafs.shift(); assert.ok(fn, 'a rAF callback is queued'); order.push('raf'); fn() },
    resolve(i, value) { pending[i].resolve(value) },
    settle: async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve() },
  }
}

test('首帧 tail 包画完：预取排在 rAF 之后发，首帧渲染不被挡', async () => {
  const h = makeHarness()
  h.state.activeSession = 's1'
  h.state.pack = [SEQ(9), SEQ(8), SEQ(7), SEQ(6)]
  h.paintFrame(h.state.pack)
  assert.equal(h.api.primeNextPage('s1', h.box), true, '未满屏 → 排一次预取')
  assert.equal(h.rpcCalls.length, 0, 'rAF 之前不得发请求')
  assert.equal(h.rafs.length, 1, '请求排在 rAF 队列里')
  assert.equal(h.paints.length, 1, 'rAF 之前不重画（首帧只画一次）')
  h.runRaf()
  assert.equal(h.rpcCalls.length, 1, 'rAF 之后才发预取请求')
  assert.deepEqual(h.order.slice(-2), ['raf', 'rpc'], 'rAF 回调先触发，请求后发')
  const call = h.rpcCalls[0]
  assert.equal(call.method, 'session.history', '同源：续的是同一个 sessionId 的 historical page')
  assert.equal(call.payload.sessionId, 's1', '不跨来源')
  assert.equal(call.payload.maxMessages, 30)
  assert.equal(call.payload.beforeSeq, h.api.qk(h.state.pack), '续页锚点＝首帧包里最早连续 seq')
  assert.equal(h.state.olderEvents.length, 0, '结果未到前不入列表')
  assert.equal(h.paints.length, 1, '预取请求本身不触发重画')
})

test('预取到达：追加到顶部并锁滚动，scrollTop 不跳', async () => {
  const h = makeHarness()
  h.state.activeSession = 's1'
  h.state.pack = [SEQ(9), SEQ(8), SEQ(7), SEQ(6)]
  h.box.baseHeight = 400
  h.paintFrame(h.state.pack)
  h.box.scrollTop = 120
  h.api.primeNextPage('s1', h.box)
  h.runRaf()
  h.resolve(0, { events: [SEQ(5), SEQ(4)], hasMore: true })
  await h.settle()
  assert.equal(h.paints.length, 2, '到达后画一次（首帧 + 追加）')
  assert.equal(h.state.olderEvents.length, 2, '更早一页进了既有消息列表')
  assert.equal(h.state.olderHasMore, true)
  assert.equal(h.box.scrollTop, 120 + 120, '追加后按高差锁回（读者停在原行，不跳）')
  assert.equal(h.created.length, 0, '不新增层：没建任何容器')
  assert.equal((h.box.innerHTML.match(/class="message"/g) || []).length, 6, '更早的 2 条接在原有 4 条之上')
})

test('满屏即停：screenFull 成立后不再发起预取，请求计数恒为 1', async () => {
  const h = makeHarness()
  h.state.activeSession = 's1'
  h.state.pack = [SEQ(9), SEQ(8)]
  h.paintFrame(h.state.pack)
  h.state.full = true
  h.api.primeNextPage('s1', h.box)
  h.runRaf()
  assert.equal(h.rpcCalls.length, 0, '已满屏：rAF 回调里直接不发请求')
  h.state.full = false
  h.api.primeNextPage('s1', h.box)
  h.runRaf()
  assert.equal(h.rpcCalls.length, 1, '未满屏才补一页')
  h.resolve(0, { events: [SEQ(7), SEQ(6)], hasMore: true })
  await h.settle()
  h.state.full = true
  h.api.primeNextPage('s1', h.box)
  h.runRaf()
  assert.equal(h.rpcCalls.length, 1, '一次打开只预取一页，不预取第三页')
})

test('挂点：openSession 只在首帧尾巴包画完、还没满屏时排这次预取', () => {
  assert.ok(
    js.includes("if(typeof primeNextPage==='function'&&poolFull&&!painted&&!sessionBlank)primeNextPage(id,$('messages'));"),
    '首帧包上屏但未满屏才排预取，挂点在 openSession 里（不是别处另起一轮）',
  )
  assert.ok(js.includes('requestAnimationFrame(()=>{try{fire()}catch(e){}})'), '请求排在 rAF 里')
  assert.ok(js.includes('olderEvents=mergeEntries(records.concat(olderEvents))'), '落屏只并入既有列表，不新开层')
})

test('预取到达时读者已滚动 / 已离开 / 已满屏：整页丢弃，列表不长', async () => {
  const scrolled = makeHarness()
  scrolled.state.activeSession = 's1'
  scrolled.state.pack = [SEQ(9), SEQ(8)]
  scrolled.paintFrame(scrolled.state.pack)
  scrolled.box.scrollTop = 100
  scrolled.api.primeNextPage('s1', scrolled.box)
  scrolled.runRaf()
  scrolled.box.scrollTop = 260
  scrolled.resolve(0, { events: [SEQ(7), SEQ(6)], hasMore: true })
  await scrolled.settle()
  assert.equal(scrolled.state.olderEvents.length, 0, '读者滚过 → 丢弃')
  assert.equal(scrolled.paints.length, 1, '丢弃就不重画')
  assert.equal(scrolled.box.scrollTop, 260, '丢弃后视口维持读者位置，不回拽')

  const left = makeHarness()
  left.state.activeSession = 's1'
  left.state.pack = [SEQ(9), SEQ(8)]
  left.paintFrame(left.state.pack)
  left.api.primeNextPage('s1', left.box)
  left.runRaf()
  left.state.activeSession = 's2'
  left.resolve(0, { events: [SEQ(7), SEQ(6)], hasMore: true })
  await left.settle()
  assert.equal(left.state.olderEvents.length, 0, '已离开这一页 → 丢弃')
  assert.equal(left.paints.length, 1, '不画到别的会话上')

  const full = makeHarness()
  full.state.activeSession = 's1'
  full.state.pack = [SEQ(9), SEQ(8)]
  full.paintFrame(full.state.pack)
  full.api.primeNextPage('s1', full.box)
  full.runRaf()
  full.state.full = true
  full.resolve(0, { events: [SEQ(7), SEQ(6)], hasMore: true })
  await full.settle()
  assert.equal(full.state.olderEvents.length, 0, '到达时已满屏 → 丢弃')
  assert.equal(full.paints.length, 1)
})

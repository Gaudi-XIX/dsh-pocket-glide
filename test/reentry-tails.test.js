// 重进（shell）那趟的尾巴预取腿：reentryTails
//
// 这一腿是本卡（2026-11-18-feature-pocket-reentry-overlay-merge-wait）把「列表状态更新」
// 与「会话消息增量预取」两段约 4s 的串行等待压成一次的关键：它由 handoff 的 shell 分支
// 与 fillListFromServer 在同一个 Promise.all 里发起，不再走 bgTails 的 afterStageReads 门
// （那门要等三趟读齐，正是旧的串行点）。
//
// 这里钉三件行为：
//   ① id 集与 bgTails 同一份 bootPreloadIds（置顶 + 24h + 三区，上限 TAIL_COVER_MAX=10），
//      入参全部取 boot 载荷，不另造一套；
//   ② 按 TAIL_BATCH_MAX 切批并发发射（桥侧 collectSessionTails 的 10000ms 超时按整批算，
//      超过批上限的 id 一次发会被判截断）；
//   ③ 第四格不由本腿写（fix-pocket-landing-card4-single-source：唯一填法在桥侧
//      buildMobileBoot，页脚本对第四格只剩 ovData 阶梯读）；本腿只做 tailCache 预热
//      与 incomplete 重问——任一批 incomplete/error 就同批经同一条 RPC 重问、腿保持
//      pending（不设超时/重试上限）。
//
// 跑的是出货页里的真源码：从 renderMobilePage() 的输出里切出 reentryTails 整段，
// 只替 rpc / applyBootTails / bootPreloadIds 这些外部依赖，不替逻辑。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobilePage } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })

function pageScript() {
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((source) => source.includes('async function reentryTails('))
  assert.ok(block, '出货页里找不到 reentryTails 的定义')
  return block
}

// 按花括号配平切出整段函数（函数体里没有模板字符串、没有带花括号的字面量，仍逐字符跳过字符串）。
function reentryTailsSource() {
  const source = pageScript()
  const start = source.indexOf('async function reentryTails(')
  assert.ok(start >= 0, '找不到 reentryTails')
  let depth = 0
  let quote = null
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('reentryTails 的括号没配平')
}

const SRC = reentryTailsSource()

function legsFor({ ids = [], tailsByBatch = null, rpcImpl = null } = {}) {
  const calls = []
  let inFlight = 0
  let maxInFlight = 0
  const applied = []
  const preloadInputs = []
  const rpc = (method, payload) => {
    calls.push({ method, sessions: payload.sessions })
    if (rpcImpl) return rpcImpl(method, payload, calls.length - 1)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    return new Promise((resolve) => {
      setTimeout(() => {
        inFlight -= 1
        const messages = tailsByBatch ? tailsByBatch(calls.length - 1) : 2
        resolve({ complete: true, messages, tails: { ['s' + calls.length]: { events: [] } } })
      }, 10)
    })
  }
  const ovState = [-1, -1, -1, -1, 0]
  const api = new Function(
    'rpc',
    'applyBootTails',
    'bootPreloadIds',
    'botStage',
    'unclaimedSessionIds',
    'L',
    'TAIL_BATCH_MAX',
    'TAIL_COVER_MAX',
    'ovState',
    'ovLadder',
    'RPC_NO_TIMEOUT',
    'tailHave',
    SRC + '\nreturn reentryTails',
  )
  const fn = api(
    rpc,
    (tails) => applied.push(tails),
    (input) => {
      preloadInputs.push(input)
      return ids.slice()
    },
    (team) => [
      { botSection: 'main', sessionIds: (team && team.main) || [] },
      { botSection: 'other', sessionIds: [] },
      { botSection: 'room', sessionIds: [] },
    ],
    (rows, workspaces, hidden, archived) => {
      assert.ok(Array.isArray(rows), 'unclaimedSessionIds 收到的是行集')
      assert.ok(Array.isArray(workspaces), 'unclaimedSessionIds 收到的是工作区集')
      assert.ok(Array.isArray(hidden) && Array.isArray(archived), '隐藏/归档清单要一起交给它')
      return []
    },
    {},
    10,
    10,
    ovState,
    { refresh: () => {} },
    0,
    (ids) => Object.fromEntries((ids || []).map((id) => [id, { s: 1, n: 1, f: 1, u: 0 }])),
  )
  return { fn, calls, applied, preloadInputs, state: ovState, maxInFlight: () => maxInFlight }
}

const boot = (over = {}) => ({
  ws: { items: [], pinnedSessionIds: [], hiddenSessionIds: [], archivedSessionIds: [] },
  sess: { items: [] },
  team: { main: ['bot-a'] },
  ...over,
})

test('B1 按 TAIL_BATCH_MAX 切批并发发射：24 个 id ⇒ 3 批，批内 ≤10，三批同时在飞', async () => {
  const ids = Array.from({ length: 24 }, (_, i) => 's' + i)
  const h = legsFor({ ids })
  await h.fn(boot())
  assert.equal(h.calls.length, 3, '24 个 id 按 10 切三批')
  for (const call of h.calls) {
    assert.equal(call.method, 'session.tails', '发的就是增量尾包那条 rpc')
    assert.ok(call.sessions.length <= 10, '每批不超过 TAIL_BATCH_MAX')
  }
  assert.deepEqual(
    h.calls.map((c) => c.sessions.length),
    [10, 10, 4],
    '分批按顺序切，不重不漏'
  )
  assert.equal(h.maxInFlight(), 3, '三批必须在同一个同步点并发发起，不许串行相加')
  assert.equal(h.applied.length, 3, '三批的尾包都落进缓存，一条也不丢')
})

test('B2 id 集取 boot 载荷、走同一份 bootPreloadIds：行集/置顶/隐藏/归档/三区都从 boot 来', async () => {
  const h = legsFor({ ids: ['a'] })
  const payload = boot({
    ws: {
      items: [{ workspaceId: 'w1' }],
      pinnedSessionIds: ['p1'],
      hiddenSessionIds: ['h1'],
      archivedSessionIds: ['ar1'],
    },
    sess: { items: [{ sessionId: 'a', updatedAt: 1 }] },
    team: { main: ['bot-a'] },
  })
  await h.fn(payload)
  assert.equal(h.preloadInputs.length, 1, '只算一次 id 集')
  const input = h.preloadInputs[0]
  assert.deepEqual(input.rows, payload.sess.items, '行集＝boot 的 sess.items')
  assert.deepEqual(input.pinnedIds, ['p1'], '置顶来自 boot.ws')
  assert.deepEqual(input.hiddenIds, ['h1'], '隐藏来自 boot.ws')
  assert.equal(input.cap, 10, '上限与 TAIL_COVER_MAX 同一口径（页桥同源 10）')
  assert.deepEqual(input.zones.main, ['bot-a'], 'BOT 三区从 boot.team 现算')
  assert.ok(input.zones.other && input.zones.room, '三区键齐全（空也要在）')
})

test('B4 一批 reject 就上抛：第四格先回留白，异常交给收卡门去亮 #listError', async () => {
  const h = legsFor({
    ids: Array.from({ length: 20 }, (_, i) => 's' + i),
    rpcImpl: (method, payload, index) =>
      index === 0 ? Promise.reject(new Error('boom')) : Promise.resolve({ complete: true, messages: 1, tails: {} }),
  })
  // 传输层真失败与「桥自报 incomplete」是两回事：前者必须让收卡门看得见（用户要看得到错），
  // 后者只留白。所以这里上抛，而不是静默吞掉。
  await assert.rejects(() => h.fn(boot()), /boom/)
})

test('B3 complete gate：批自报 incomplete 就同批重问，第四格不由本腿写', async () => {
  // 2026-11-24 壳重进回归修复：桥自报 incomplete 的批经同一条 rpc('session.tails',…) 重问，
  // 腿保持 pending——不新增定时器、超时、重试上限；complete 的批只数一次。
  const h = legsFor({
    ids: Array.from({ length: 20 }, (_, i) => 's' + i),
    rpcImpl: (method, payload, index) =>
      Promise.resolve(
        index === 1
          ? { complete: false, messages: null, tails: { bad: { events: [] } } }
          : { complete: true, messages: index === 0 ? 2 : 3, tails: { good: { events: [] } } }
      ),
  })
  await h.fn(boot())
  assert.equal(h.applied.length >= 1, true, '拿回来的尾包仍要落 tailCache —— 能用的先用')
  assert.equal(h.calls.length, 3, '两批首发＋incomplete 那批重问一次：同一条 RPC，不另起炉灶')
  assert.deepEqual(h.calls[2].sessions.length, 10, '重问的正是 incomplete 的那一整批')
  assert.equal(h.state[3], -1, 'incomplete 重问照旧；第四格不由本腿写（唯一填法在桥侧）')
})

test('B5 空集：不发 rpc，也不写第四格（唯一填法在桥侧）', async () => {
  const h = legsFor({ ids: [] })
  await h.fn(boot())
  assert.equal(h.calls.length, 0, '没有要预取的会话就不发请求')
  assert.equal(h.state[3], -1, '空集不再写 0（旧假 0 分支已删）：第四格由桥侧文档自带，无真值即留白')
})

test('B6 complete 批只数一次、不越权写格：本腿只做 tailCache 预热', async () => {
  const h = legsFor({ ids: ['s0'], rpcImpl: () => Promise.resolve({ complete: true, messages: 0, tails: { s0: { events: [] } } }) })
  await h.fn(boot())
  assert.equal(h.applied.length, 1, '尾包落 tailCache（预热职责）')
  assert.equal(h.state[3], -1, '第四格不由本腿写：数字来自文档自带的 stageSummary.messages')
})

test('B7 本腿不写第四格、不越权推阶梯：成功与失败都一样', async () => {
  const okState = [-1, -1, -1, -1, 0]
  // fix-pocket-landing-card4-single-source：第四格唯一填法在桥侧 buildMobileBoot；
  // 本腿只剩 tailCache 预热与 incomplete 重问。阶梯仍按行自推（beat 每拍自己轮
  // lock(i)）；这里把三个阶梯方法都做成一调就抛，任何人再往 reentryTails 里塞
  // ovLadder.refresh()/settleLast()/halt() 或第四格写入都会直接红。
  const noLadderCall = () => { throw new Error('reentryTails must not nudge the ladder: the beat loop polls lock(i) itself') }
  const make = (rpcImpl) =>
    new Function(
      'rpc',
      'applyBootTails',
      'bootPreloadIds',
      'botStage',
      'unclaimedSessionIds',
      'L',
      'TAIL_BATCH_MAX',
      'TAIL_COVER_MAX',
      'ovState',
      'ovLadder',
      'RPC_NO_TIMEOUT',
      'tailHave',
      SRC + '\nreturn reentryTails',
    )(
      rpcImpl,
      () => {},
      () => ['x'],
      () => [],
      () => [],
      {},
      10,
      10,
      okState,
      { refresh: noLadderCall, settleLast: noLadderCall, halt: noLadderCall },
      0,
      () => ({}),
    )
  await make(() => Promise.resolve({ complete: true, messages: 5, tails: {} }))(boot())
  assert.equal(okState[3], -1, '成功也不写第四格：求和写入已删，数字只来自文档')
  await assert.rejects(() => make(() => Promise.reject(new Error('x')))(boot()), /x/)
  assert.equal(okState[3], -1, '传输失败上抛：可见出口是收卡门的 #listError，第四格不动')
})

// B0 静态作用域守卫：reentryTails 必须与 ovState / ovLadder 同处一个词法作用域。
// 首版把它写在页面脚本顶层（IIFE 收尾之后），而 ovState/ovLadder 声明在 IIFE 里：运行时
// 第一次调用就在写格处抛 ReferenceError，腿静默失败、第四格恒 -1、收卡永远 fail-closed。
// bootstrap 只验整页脚本能否解析，看不见这类装配错，所以这里按位置机械判一次。
test('B0 reentryTails 落在主页 IIFE 内（与 ovState/ovLadder 同作用域）', () => {
  const source = pageScript()
  const from = source.indexOf('const ovState=')
  assert.ok(from >= 0, '找不到 ovState 的声明')
  const rest = source.slice(from)
  const closeAt = rest.indexOf('}})();')
  const fnAt = rest.indexOf('async function reentryTails(')
  assert.ok(fnAt >= 0, '找不到 reentryTails 的定义')
  assert.ok(closeAt > 0, '找不到 IIFE 收尾')
  assert.ok(
    fnAt < closeAt,
    `reentryTails 必须定义在 IIFE 收尾之前（reentryTails@${fnAt}，IIFE 收尾@${closeAt}）；裸放在脚本顶层会读不到 ovState/ovLadder`
  )
})

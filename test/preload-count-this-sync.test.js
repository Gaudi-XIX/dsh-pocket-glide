// 消息格（阶梯第 4 格）只数「这一次预载」的那批尾巴 —— 2026-11-22 本卡终点锚。
//
// 口径（design 2026-11-22；用户 m00368「同步了多少消息就显示在过渡页多少条」、m00374
// 「那肯定是1」）：这一格的数就是这次冷启动真拿回来的尾巴画得出来的气泡数——尾巴集合
// 逐字是预载集合 `bootTailIds`，后台补齐与翻页拿回的历史都不进这个数，所以它比点进会话
// 后看到的条数少是预期。五条：
//   ① 尾巴集合 == 预载集合（16 个可见行只预载 10 个，多出来的不再补尾巴）；
//   ② 每会话 2 条 ⇒ 卡片数 == 页面归并数 == 预载集合大小 × 2；
//   ③ 31 个可见行（旧口径的留白区）仍是 number，等式照样成立；
//   ④ 预载集合里一条尾巴报错 ⇒ null（既有强度不下调，存底也不留半截数）；
//   ⑤ 两入口同源：嵌入文档只有一处写这一格，PIN 页不写、直接导航到主页读同一次投影。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'
import {
  bootPreloadIds,
  countVisibleMessageUnits,
  renderMobilePage,
  renderPairingPinPage,
} from '../lib/pages.js'

const MIN = 60 * 1000
const DAY = 24 * 60 * 60 * 1000
// 与 lib/bridge.js 的 `const BOOT_PRELOAD_TAILS = 10` 同口径（未导出，故在此复写）。
const PRELOAD_CAP = 10

/** 一条用户消息记录：与 test/messages-cell-coverage.test.js 的 userRecord 同形。 */
function userRecord(id, seq) {
  return {
    seq,
    event: {
      type: 'user/message',
      time: Date.now() - MIN * (10 - seq),
      data: {
        message: {
          source: { kind: 'user' },
          content: [{ type: 'text', text: `tail ${id} #${seq}` }],
          stream: 'x',
          header: 'h',
          meta: 'm'
        }
      }
    }
  }
}

/** 一页两条用户消息：两个气泡，页面归并后仍是两条（user 行一条一个气泡）。 */
const twoUserRecords = (id) => [userRecord(id, 1), userRecord(id, 2)]

function makeBridge({ items = [], failFor = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.iconDataUri = null
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.invokeHarness = async (endpoint, args) => {
    if (endpoint === 'session/events') {
      const id = args?.request?.address?.sessionId
      if (failFor && id === failFor) return { ok: false }
      return { ok: true, value: { records: twoUserRecords(id) } }
    }
    return { ok: false }
  }
  return bridge
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({
  sessionId: `s${i + 1}`,
  updatedAt: Date.now() - (i + 1) * MIN,
  projections: { asOfSeq: 42 }
}))

/** 按同一份输入复算预载集合：预载规则只有一份实现（页桥共用的 bootPreloadIds）。 */
function preloadIdsOf(bridge, items, now) {
  const landing = bridge.landingSummary(items, bridge.workspaceSnapshot, now)
  return bootPreloadIds({
    rows: landing.rows,
    pinnedIds: bridge.workspaceSnapshot.pinnedSessionIds ?? [],
    zones: landing.zones,
    ungroupedIds: landing.ungrouped,
    hiddenIds: new Set(),
    now,
    windowMs: DAY,
    cap: PRELOAD_CAP
  })
}

test('① 尾巴集合逐字是这一次预载的集合：16 个可见行只发 10 条尾巴', async () => {
  const items = rows(16)
  const bridge = makeBridge({ items })
  const payload = await bridge.buildMobileBoot()
  const expected = preloadIdsOf(bridge, items, bridge.now())
  assert.equal(expected.length, PRELOAD_CAP, '预载名额是 10，与可见行数无关')
  // 采集是 4 路并发（TAILS_CONCURRENCY），键的插入序由先答回的先后决定，故按集合比。
  assert.deepEqual(Object.keys(payload.tails).sort(), expected.slice().sort(),
    '尾巴集合就是预载集合：桥侧不再为「凑满整份可见行」多请求一个会话')
  assert.equal(bridge._landingMessages, payload.stageSummary.messages,
    '壳侧照抄的与嵌入文档下发的是同一个数')
})

test('② 每会话两条消息 ⇒ 卡片数 == 页面归并数 == 预载集合大小 × 2', async () => {
  const items = rows(6)
  const bridge = makeBridge({ items })
  const payload = await bridge.buildMobileBoot()
  const shipped = Object.keys(payload.tails)
  assert.equal(shipped.length, 6, '六个可见会话都在预载名额之内')
  assert.equal(payload.stageSummary.messages, countVisibleMessageUnits(payload.tails),
    '同一份 tails，卡片与页面归并同值')
  assert.equal(payload.stageSummary.messages, shipped.length * 2, '每条尾巴两个气泡 ⇒ 12')
  assert.equal(bridge._landingMessages, 12, '壳侧照抄的存底也是这个数')
})

test('③ 31 个可见行仍是 number：旧口径在这一档留白，新口径照数', async () => {
  const items = rows(31)
  const bridge = makeBridge({ items })
  const payload = await bridge.buildMobileBoot()
  assert.equal(typeof payload.stageSummary.messages, 'number', '没有「被 30 截断」这一档了')
  assert.equal(payload.stageSummary.messages, countVisibleMessageUnits(payload.tails),
    '数的还是发出去的那批尾巴')
  assert.equal(payload.stageSummary.messages, PRELOAD_CAP * 2, '10 个预载会话 × 每会话 2 条')
})

test('④ 预载集合里一条尾巴报错 ⇒ 卡片留白，存底也不留半截数', async () => {
  const items = rows(4)
  const bridge = makeBridge({ items, failFor: 's3' })
  const payload = await bridge.buildMobileBoot()
  assert.equal(payload.tails.s3.error !== undefined, true, 's3 确实带着 error 回来')
  assert.equal(payload.stageSummary.messages, null, '请求了却有会话没答回 ⇒ 整批留白')
  assert.equal(bridge._landingMessages, null, '存底同值：壳侧不会照抄一个假读数')
})

test('⑤ 两入口同源：嵌入文档只写一处，PIN 页不写、验完直接导航', () => {
  const embedded = renderMobilePage({ locale: 'zh' })
  const pin = renderPairingPinPage('zh')
  assert.equal((embedded.match(/const tS=\{/g) || []).length, 1,
    '嵌入文档只有一套真实阶段读数（tS），四行都从它取')
  assert.equal((embedded.match(/ovState\[3\]=/g) || []).length, 0,
    '旧的静态计数槽已撤，卡面不再读 stageSummary.messages')
  assert.equal((pin.match(/data-k="list"/g) || []).length, 0,
    'PIN 页没有四行真实阶段卡')
  assert.ok(pin.includes("location.replace('/')"),
    'PIN 页验完直接进主页，读的是同一次投影，两个入口不会各说各的数')
})

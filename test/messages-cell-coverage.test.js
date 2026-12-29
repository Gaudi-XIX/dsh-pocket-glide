// 消息格（阶梯第 4 格）的覆盖判据 —— 2026-11-09 判据 M1，2026-11-22 改口径。
//
// 缺陷：11-04 用户报「PIN 码页会话消息后面没有数字」，11-08 仍未修好。上一版把完好性
// 判成「session.list 全量 ⊆ 预载集合」，而预载是按设计只有 10 个、还排除子代理/隐藏/
// 未归属——两个集合永远不相等，真机 16 个会话时该格只能永远留白。
// 定案（2026-11-22 用户 m00368/m00374/m00374，本卡 apply）：这一格数的是「这一次预载
// 真拿回来多少」——尾巴集合就是预载集合 `bootTailIds`，不再并入 landing 的可见行，也没有
// 「被 30 截断」这一档：
//   ① 完整性只判这一批请求了的会话是否都拿回尾巴且无 error；
//   ② 空集留白：没请求过任何会话就是没数过，交 messages:null 而不是 0（every 对空集恒真，
//      不许由它出数；2026-11-19 fix-pocket-preload-count-unify T2.1 定案）；
//   ③ 偏小是预期：后台补齐、翻页拿到的历史都不进这一次预载的读数，点进会话后能看到的
//      条数可以更多（用户 m00374「那肯定是1」：选「同步了多少就显示多少」）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'
import { countVisibleMessageUnits } from '../lib/pages.js'

const MIN = 60 * 1000
// 与 lib/bridge.js:187 `const TAILS_MAX_SESSIONS = 30` 同口径（未导出，故在此复写）——
// 它只是 `session.tails` RPC 的每批上限，冷启动那一格自 2026-11-22 起不用它。
const TAILS_MAX_SESSIONS = 30

function makeBridge({ items = [], subCalled = null } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.iconDataUri = null
  bridge.html = (response, markup) => { response.markup = markup; return markup }
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.invokeHarness = async (endpoint, args) => {
    if (endpoint === 'session/events') {
      const id = args?.request?.address?.sessionId
      if (subCalled && id === 'sub1') subCalled.called = true
      return {
        ok: true,
        value: {
          records: [{
            seq: 1,
            event: {
              type: 'user/message',
              time: Date.now() - MIN,
              data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'tail ' + id }], stream: 'x', header: 'h', meta: 'm' } }
            }
          }]
        }
      }
    }
    return { ok: false }
  }
  return bridge
}

// 24 小时窗内的可见行（updatedAt 递减，最新在前），每行都带游标。
const rows = (n) => Array.from({ length: n }, (_, i) => ({
  sessionId: `s${i + 1}`,
  updatedAt: Date.now() - (i + 1) * MIN,
  projections: { asOfSeq: 42 }
}))

test('M1 session.tails：16 个可见会话（超过预载 10）这一格必须真能成值', async () => {
  const items = rows(16)
  const bridge = makeBridge({ items })
  const ids = items.map((row) => row.sessionId)
  const result = await bridge.forwardRpc('session.tails', { sessions: ids })
  assert.equal(result.ok, true)
  assert.equal(result.value.complete, true, '这批请求的会话全答回且无 error 就是完整——不再拿全量清单去比')
  assert.equal(typeof result.value.messages, 'number', '16 个会话时必须给数，不能跟上一版一样永远留白')
  assert.ok(result.value.messages >= 16, `每个会话至少一条消息，saw ${result.value.messages}`)
  assert.equal(result.stage.messages, result.value.messages, '阶梯第 4 格收的就是这个数')
  assert.equal(Object.keys(result.value.tails).length, 16, '请求了多少就要回多少条尾巴')
})

test('M1 session.tails：请求量超过上限才算不完，超了才留白', async () => {
  const items = rows(TAILS_MAX_SESSIONS + 5)
  const bridge = makeBridge({ items })
  const ids = items.map((row) => row.sessionId)
  const result = await bridge.forwardRpc('session.tails', { sessions: ids })
  assert.equal(result.ok, true)
  assert.equal(result.value.complete, false, '被截断的一批不许声称完整')
  assert.equal(result.value.messages, null, 'R1：不完整就不给数')
  assert.equal(result.stage.messages, null)
  assert.equal(Object.keys(result.value.tails).length, TAILS_MAX_SESSIONS, '上限之内的那部分照旧答回，页面还能画')
})

test('M1 session.tails：一条尾巴报错仍然整批留白（既有强度不下调）', async () => {
  const items = [
    { sessionId: 's1', updatedAt: Date.now() - MIN, projections: { asOfSeq: 42 } },
    { sessionId: 's2', origin: 'subagent', updatedAt: Date.now() - 2 * MIN, projections: { asOfSeq: 42 } }
  ]
  const bridge = makeBridge({ items })
  const result = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(result.value.tails.s2.error, 'subagent', 'the errored tail is a real marker, not a no-cursor artifact')
  assert.equal(result.value.complete, false)
  assert.equal(result.value.messages, null)
})

test('M1 整包：16 个可见会话时首包照样给数——数的是这一次预载的那 10 个', async () => {
  const items = rows(16)
  const bridge = makeBridge({ items })
  const payload = await bridge.buildMobileBoot()
  assert.equal(typeof payload.stageSummary.messages, 'number', '首包这一格也要真数，不能留白')
  assert.equal(Object.keys(payload.tails || {}).length, 10, '发出去的尾巴就是预载的那 10 个，不是整份可见行')
  assert.equal(payload.stageSummary.messages, countVisibleMessageUnits(payload.tails),
    '数的就是发出去的那批尾巴：卡片读数与页面照这份投影画出来的条数同值')
  assert.equal(payload.stageSummary.messages, 10, '十个会话各一条用户消息 ⇒ 10')
})

test('M1 整包：子代理行不进预载，也不让这一格留白', async () => {
  const subCalled = { called: false }
  const items = [...rows(3), { sessionId: 'sub1', origin: 'subagent', updatedAt: Date.now() - MIN, projections: { asOfSeq: 7 } }]
  const bridge = makeBridge({ items, subCalled })
  const payload = await bridge.buildMobileBoot()
  assert.equal(subCalled.called, false, '子代理行没有尾巴可读，不许被请求')
  assert.equal(typeof payload.stageSummary.messages, 'number', '有子代理行不该把这一格一起拖成留白')
  assert.equal(payload.stageSummary.messages, 3, '数的只有那三个真预载了的会话')
  assert.equal(payload.tails.sub1, undefined)
})

test('M1 整包：可见行再多也不留白——这一格只管这一次预载的那批', async () => {
  const items = rows(TAILS_MAX_SESSIONS + 1)
  const bridge = makeBridge({ items })
  const payload = await bridge.buildMobileBoot()
  assert.equal(Object.keys(payload.tails || {}).length, 10, '尾巴仍是预载的那 10 个')
  assert.equal(payload.stageSummary.messages, 10,
    '31 个可见行不再把这一格拖成留白：没有「被 30 截断」这一档了（2026-11-22 改口径）')
})
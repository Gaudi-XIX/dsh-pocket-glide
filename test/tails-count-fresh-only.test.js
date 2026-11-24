// E2（2026-11-25，b30fead 口径）：第四格只数「本次同步实际拿到」的尾巴。
//
// planning-context 判据：过渡卡第四格 = 本次同步真正从宿主拉到的消息条数——用户
// 只同步了极少消息，卡上却显示「三条」，因为 tailsMemoryCache 命中的尾包（上一轮
// 的收获）也被计入了 messages。行为级钉两条：
//   ① 预温一次后，第二次同参请求全部缓存命中 ⇒ messages 交真值 0（vacuous
//      complete 交 0，不交 null），tails 本体照常下发（行首屏不缺数据）；
//   ② 缓存被 updatedAt 推进打掉后重新拉取 ⇒ messages 恢复为数出来的条数。
// 跑的是真桥源码：Object.create(LanMobileBridge.prototype) + 覆写
// cachedSessionList / invokeHarness，走 forwardRpc('session.tails', …)。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

const MIN = 60 * 1000

function userRecord(text, time) {
  return {
    seq: 1,
    event: {
      type: 'user/message',
      time,
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }], stream: 'x', header: 'h', meta: 'm' } }
    }
  }
}

function makeBridge() {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.workspaceSnapshot = { items: [] }
  bridge.noteSavings = () => {}
  const items = ['s1', 's2'].map((id, i) => ({
    sessionId: id,
    updatedAt: Date.now() - (i + 1) * MIN,
    projections: { asOfSeq: 42 }
  }))
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  let pulls = 0
  bridge.invokeHarness = async (endpoint, args) => {
    assert.equal(endpoint, 'session/page')
    pulls += 1
    return { ok: true, value: { records: [userRecord('tail-' + args.request.address.sessionId, Date.now() - MIN)] } }
  }
  bridge._pulls = () => pulls
  return bridge
}

test('second identical tails request is all cache-hit: messages is a truthful 0, tails still ship', async () => {
  const bridge = makeBridge()
  const first = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.complete, true)
  assert.equal(first.value.messages, 2, 'the first sync really pulled two one-bubble tails')
  const pullCount = bridge._pulls()
  assert.ok(pullCount > 0)

  const second = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(second.ok, true)
  assert.equal(second.value.complete, true, 'a cache-hit batch is still a complete batch')
  assert.equal(bridge._pulls(), pullCount, 'no host traffic went out on the cached round')
  assert.equal(second.value.messages, 0, 'E2: cached tails are the previous sync\'s harvest — this sync fetched 0')
  assert.equal(Object.keys(second.value.tails).sort().join(','), 's1,s2', 'the tail bodies still ship so rows paint')
  assert.equal(second.value.tails.s1.events.length, 1, 'cached payload keeps its events')
})

test('a cache-busting updatedAt re-pulls and the count comes back', async () => {
  const bridge = makeBridge()
  await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  // 推进 s1 的 updatedAt：缓存键不再全等 ⇒ 重新走网络。
  bridge.cachedSessionList = async () => ({
    ok: true,
    value: { items: [{ sessionId: 's1', updatedAt: Date.now(), projections: { asOfSeq: 42 } }] }
  })
  const again = await bridge.forwardRpc('session.tails', { sessions: ['s1'] })
  assert.equal(again.value.messages, 1, 'the re-pulled tail is this sync\'s harvest and counts again')
})

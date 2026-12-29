// 2026-11-25 改口径：第四格＝本次真正下发到手机的那份 tails 的可见发言行数，
// 缓存命中也算（planning-context 判据一；用户原话 2026-11-25 08:09「点进来为什么
// 同步消息的数量还是零呢，明明这里面有发新消息和视频」、08:18「我点那个链接出来的
// 同步消息数量好像都没上到那个东西，都是零」）。本文件原名 tails-count-fresh-only
// （E2/b30fead 口径：只数真走网络的尾巴），按新口径改判并改名——旧判据 ①「缓存
// 命中 ⇒ messages=0」与新口径相反，作废；「不属于本次同步的预热包不计入」（b30fead
// 红线，判据五）继续成立：tails 的键只来自本次请求的 ids。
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
    assert.equal(endpoint, 'session/events')
    pulls += 1
    return { ok: true, value: { records: [userRecord('tail-' + args.request.address.sessionId, Date.now() - MIN)] } }
  }
  bridge._pulls = () => pulls
  return bridge
}

test('second identical tails request is all cache-hit: delivered tails still count, no host traffic', async () => {
  const bridge = makeBridge()
  const first = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.complete, true)
  assert.equal(first.value.messages, 2, 'the first sync pulled two one-bubble tails')
  const pullCount = bridge._pulls()
  assert.ok(pullCount > 0)

  const second = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(second.ok, true)
  assert.equal(second.value.complete, true, 'a cache-hit batch is still a complete batch')
  assert.equal(bridge._pulls(), pullCount, 'no host traffic went out on the cached round')
  // 新口径（2026-11-25）：缓存命中也随本次响应下发、点开也画得出来 ⇒ 照常计数 2，
  // 不再是旧的 0。这正是用户看到「恒为 0」而手机有内容的修复点。
  assert.equal(second.value.messages, 2, 'cache-hit tails are delivered this sync and count')
  assert.equal(Object.keys(second.value.tails).sort().join(','), 's1,s2', 'the tail bodies ship so rows paint')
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
  assert.equal(again.value.messages, 1, 'the re-pulled tail is delivered and counts')
})

test('a failed tail breaks completeness: messages stays null, no fabricated number', async () => {
  const bridge = makeBridge()
  bridge.invokeHarness = async () => ({ ok: false, errorCode: 'session/agent-busy' })
  const reply = await bridge.forwardRpc('session.tails', { sessions: ['s1', 's2'] })
  assert.equal(reply.ok, true)
  assert.equal(reply.value.complete, false, 'page-failed tails are not a complete batch')
  assert.equal(reply.value.messages, null, 'incomplete batch stays blank, never a made-up count')
})

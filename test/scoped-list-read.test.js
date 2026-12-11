// D2（症状 2）：主页轮询只读它正在显示的那几行。宿主 session/list 没有服务端过滤，
// 所以省流量只能在桥侧发 `_request.sessionIds`；这一支必须自出日志行、不进整表分钟桶，
// 否则「整表 rows=」这个基线读数会被收窄读摊平。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

function makeBridge(seed, hostItems) {
  const calls = []
  const logs = []
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = logs
  bridge.log = (level, message) => logs.push(String(message))
  bridge._sessionListValue = seed
  bridge.invokeHarness = async (endpoint, request) => {
    calls.push([endpoint, request])
    return { ok: true, value: { items: hostItems } }
  }
  return { bridge, calls, logs }
}

test('scoped read narrows the host request and only replaces the named rows', async () => {
  const seed = {
    at: 1,
    result: {
      ok: true,
      value: {
        items: [
          { sessionId: 'keep', updatedAt: 10 },
          { sessionId: 'a', updatedAt: 10 },
        ],
      },
    },
  }
  const { bridge, calls } = makeBridge(seed, [{ sessionId: 'a', updatedAt: 99 }, { sessionId: 'new', updatedAt: 50 }])
  const result = await bridge.cachedSessionList(false, { ids: ['a', 'new'] })
  assert.deepEqual(calls, [['session/list', { _request: { sessionIds: ['a', 'new'] } }]])
  const items = result.value.items
  assert.deepEqual(items.map((item) => [item.sessionId, item.updatedAt]), [['keep', 10], ['a', 99], ['new', 50]],
    '点名的行换成新值，没点名的行仍是这一页的真相')
  assert.deepEqual(bridge._sessionListValue.result.value.items.map((item) => item.sessionId), ['keep', 'a', 'new'],
    '缓存里的整表行集不能因为一次收窄读就少掉行')
})

test('a scoped read over SESSION_IDS_MAX falls back to the first 32 ids', async () => {
  const ids = Array.from({ length: 40 }, (_, index) => 's' + index)
  const { bridge, calls, logs } = makeBridge({ at: 1, result: { ok: true, value: { items: [] } } }, [])
  await bridge.cachedSessionList(false, { ids })
  const sent = calls[0][1]._request.sessionIds
  assert.equal(sent.length, 32, '宿主一页最多点 32 个 id')
  assert.deepEqual(sent, ids.slice(0, 32))
  assert.ok(logs.some((line) => /^list read ids=32 host=1 rows=0 /.test(line)), '日志 reason 是字面的 ids=N')
})

test('a scoped read logs its own line and never charges the whole-catalogue bucket', async () => {
  const { bridge, logs } = makeBridge({ at: 1, result: { ok: true, value: { items: [] } } },
    [{ sessionId: 'a', updatedAt: 99 }, { sessionId: 'b', updatedAt: 98 }])
  const bucketBefore = bridge._listReadBucket
  await bridge.cachedSessionList(false, { ids: ['a', 'b'] })
  assert.equal(bridge._listReadBucket, bucketBefore, '整表 rows= 的分钟桶不许被收窄读记账')
  assert.equal(logs.filter((line) => line.startsWith('list read ')).length, 1)
  assert.ok(/^list read ids=2 host=1 rows=2 ms=\d+ bytes=\d+$/.test(logs[0]), logs[0])
})

test('a read without ids still asks the host for the whole catalogue', async () => {
  const { bridge, calls } = makeBridge(undefined, [])
  await bridge.fetchSessionList(true)
  assert.deepEqual(calls, [['session/list', { _request: {} }]], '整表读的请求形状不变')
})

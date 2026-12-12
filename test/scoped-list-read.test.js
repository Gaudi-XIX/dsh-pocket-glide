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

// --- M3 时钟分离：收窄读只改行，不碰整表快照的时钟 --------------------------

test('a scoped read never advances the whole-catalogue clock', async () => {
  const seed = { at: 1, result: { ok: true, value: { items: [{ sessionId: 'a', updatedAt: 10 }] } } }
  const { bridge } = makeBridge(seed, [{ sessionId: 'a', updatedAt: 99 }])
  await bridge.cachedSessionList(false, { ids: ['a'] })
  assert.equal(bridge._sessionListValue.at, 1, 'at 只由整表真读写真：收窄读保留上一次整表落地时刻')
  assert.equal(typeof bridge._sessionListValue.scopedAt, 'number', '收窄读自己的落地时刻另记 scopedAt')
  assert.equal(bridge._sessionListCache, undefined, '收窄读不进 10 s 窗口')
  assert.equal(bridge._sessionListFloorAt, undefined, '收窄读不推进整表分钟地板')
})

test('a scoped read is not a fresh whole read: it does not satisfy waitForSessionList', async () => {
  const started = Date.now()
  const seed = { at: started - 5000, result: { ok: true, value: { items: [{ sessionId: 'a', updatedAt: 10 }] } } }
  const { bridge } = makeBridge(seed, [{ sessionId: 'a', updatedAt: 99 }])
  bridge.now = () => Date.now()
  await bridge.cachedSessionList(false, { ids: ['a'] })
  // 三个消费判据同读 value.at：sessionListStaleUsable、waitForSessionList、预热环 usableList
  // （三者都按函数名 grep 定位，不钉行号——lib/bridge.js 一增行，行号就漂）。
  assert.equal(bridge._sessionListValue.at >= started, false, '收窄读不算「本轮开始后落地的整表」')
  assert.equal(await bridge.waitForSessionList(Date.now() - 1, started), null,
    'since=收窄前 at 的等待门不被收窄读放行')
})

test('a whole read that started earlier lets a scoped row that landed later win', async () => {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge._sessionListValue = {
    at: 100,
    result: { ok: true, value: { items: [{ sessionId: 'keep', updatedAt: 10 }, { sessionId: 'a', updatedAt: 10 }] } },
  }
  let openWhole
  const wholeGate = new Promise((resolve) => { openWhole = resolve })
  let wholeStarted = false
  bridge.invokeHarness = async (endpoint, request) => {
    if (Array.isArray(request?._request?.sessionIds)) {
      return { ok: true, value: { items: [{ sessionId: 'a', updatedAt: 99 }] } }
    }
    wholeStarted = true
    await wholeGate
    // 这趟整表读在收窄读之前就发起了，答案里的 a 还是旧值。
    return { ok: true, value: { items: [{ sessionId: 'keep', updatedAt: 10 }, { sessionId: 'a', updatedAt: 10 }] } }
  }
  const whole = bridge.fetchSessionList(true)
  while (!wholeStarted) await new Promise((resolve) => setImmediate(resolve))
  await bridge.fetchSessionListScoped(['a'])
  openWhole()
  const landed = await whole
  const rows = landed.value.items
  assert.equal(rows.find((row) => row.sessionId === 'a').updatedAt, 99,
    '晚落地的收窄行按行胜出，不被更早发起的整表读覆盖')
  assert.equal(rows.find((row) => row.sessionId === 'keep').updatedAt, 10, '没被点名的行仍是整表的 truth')
  assert.equal(bridge._sessionListScopedRows, undefined, '让位凭据在整表落地后清空')
})


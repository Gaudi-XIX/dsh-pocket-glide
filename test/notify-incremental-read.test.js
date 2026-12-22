// 2026-12-22-lower-pocket-notify-poll-read-load：通知轮询增量读回归。
//
// 30 秒 tick 不再每次都向宿主整表 `session/list`：首次或必要时整表，其余只按
// `updatedSince` 取回变化行，并进页/冷启动共用的全量缓存。这一组钉住：
//   1. 首拍整表（请求无 updatedSince）、后续带 updatedSince；
//   2. 增量行并进全量缓存，未变化的行不丢（页面/冷启动读到的仍是完整目录）；
//   3. 完成通知恰好一次——增量读能判出翻转，且判过的 settle 不重推；
//   4. 新会话能经增量读并入缓存；
//   5. 增量读失败退回整表，不漏判。
//
// 用假的 `/api/session/list`：真的按 `_request.updatedSince` 过滤，才能看出
// 「只取回变化行」而不是假装收窄。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from './helpers.js'

const REAL_KEY = 'test-key-000'

function notifyOptions(sent) {
  return {
    settingsStore: {
      load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    }
  }
}

// 页面/通知把行收进一个可见工作区，完成通知的白名单门才放行（同 notify.test.js）。
function openWorkspace(bridge, sessionIds, now) {
  bridge.workspaceSnapshot = {
    items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\v', sessionIds }],
    pinnedSessionIds: []
  }
  bridge.botWorkspaceCache = { at: typeof now === 'function' ? now() : now, id: null }
}

/**
 * Fake `/api/session/list` that really honours `sessionIds` / `updatedSince` / `limit`
 * and records every request. `state.rows` is the live catalogue; each `respond` returns
 * copies so the bridge's merge cannot mutate the fixture.
 */
function makeHarness(state) {
  return {
    respond: (pathname, args) => {
      if (pathname !== '/api/session/list') return undefined
      const req = (args && args._request) || {}
      state.requests.push({ ...req })
      if (state.failIncremental && typeof req.updatedSince === 'number') {
        return { ok: false, error: { message: 'incremental boom' } }
      }
      let rows = state.rows
      if (Array.isArray(req.sessionIds)) rows = rows.filter((r) => req.sessionIds.includes(r.sessionId))
      if (typeof req.updatedSince === 'number') rows = rows.filter((r) => Number(r.updatedAt) >= req.updatedSince)
      if (typeof req.limit === 'number') rows = rows.slice(0, req.limit)
      state.lastReturned = rows.length
      return { ok: true, value: { items: rows.map((r) => ({ ...r })) } }
    }
  }
}

async function withBridge(state, sendRun) {
  const sent = []
  let clock = 1_000_000
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: makeHarness(state),
    bridgeOptions: { ...notifyOptions(sent), now: () => clock }
  })
  const advance = (ms) => { clock += ms }
  const now = () => clock
  try {
    return await sendRun({ t, sent, advance, now })
  } finally {
    await t.stop()
  }
}

const cacheItems = (bridge) => bridge._sessionListValue?.result?.value?.items ?? []

test('增量读：首拍整表、后续 updatedSince，只取回变化行并并进全量缓存', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failIncremental: false }
  await withBridge(state, async ({ t, advance, now }) => {
    openWorkspace(t.bridge, ['s1', 's2'], now)
    const t0 = now()
    state.rows = [
      { sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 120_000 },
      { sessionId: 's2', running: false, title: 'B', updatedAt: t0 - 120_000 }
    ]
    await t.bridge.pollNotifyRunning()
    assert.equal(state.requests.length, 1)
    assert.equal(state.requests[0].updatedSince, undefined, '首拍是整表读，不带 updatedSince')
    assert.equal(state.requests[0].sessionIds, undefined, '整表读不点名 sessionIds')
    assert.equal(cacheItems(t.bridge).length, 2, '整表读把两行都收进缓存')

    // 第二拍：只有 s1 变了，s2 没变。
    advance(30_000)
    state.rows = [
      { sessionId: 's1', running: false, title: 'A2', updatedAt: now() },
      { sessionId: 's2', running: false, title: 'B', updatedAt: t0 - 120_000 }
    ]
    await t.bridge.pollNotifyRunning()
    assert.equal(state.requests.length, 2)
    assert.equal(typeof state.requests[1].updatedSince, 'number', '后续拍带 updatedSince')
    assert.equal(state.requests[1].updatedSince, t0 - 15_000, '窗口从上一拍读起点前 15 s 起算')
    assert.equal(state.lastReturned, 1, '宿主只回了变化的那一行')
    const items = cacheItems(t.bridge)
    assert.equal(items.length, 2, '未变化的 s2 仍留在全量缓存里')
    assert.equal(items.find((i) => i.sessionId === 's1').title, 'A2', '变化行被新值替换')
    assert.ok(items.some((i) => i.sessionId === 's2' && i.title === 'B'), '未变化的行原样保留')
  })
})

test('增量读：新会话经增量并进缓存（基线不推）', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failIncremental: false }
  await withBridge(state, async ({ t, sent, advance, now }) => {
    openWorkspace(t.bridge, ['s1', 's3'], now)
    const t0 = now()
    state.rows = [{ sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 60_000 }]
    await t.bridge.pollNotifyRunning()
    assert.equal(cacheItems(t.bridge).length, 1)

    advance(30_000)
    // s3 是新会话，updatedAt 落在窗口内；s1 未变，被窗口排除。
    state.rows = [
      { sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 60_000 },
      { sessionId: 's3', running: false, title: '新', updatedAt: now() }
    ]
    await t.bridge.pollNotifyRunning()
    assert.equal(state.lastReturned, 1, '增量只带回新会话 s3')
    const items = cacheItems(t.bridge)
    assert.equal(items.length, 2, '新会话并进缓存，旧行不丢')
    assert.ok(items.some((i) => i.sessionId === 's3'), '新会话在缓存里')
    assert.equal(sent.length, 0, '两个都是基线空闲，不推完成')
  })
})

test('增量读：完成通知恰好一次，且不重推', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failIncremental: false }
  await withBridge(state, async ({ t, sent, advance, now }) => {
    openWorkspace(t.bridge, ['s1'], now)
    const t0 = now()
    state.rows = [{ sessionId: 's1', running: true, title: '部署', updatedAt: t0 }]
    await t.bridge.pollNotifyRunning() // 基线：running
    assert.equal(sent.length, 0)

    // 连续两拍观察到 running（跨 30 s），longBusy 武装。
    advance(30_000)
    state.rows = [{ sessionId: 's1', running: true, title: '部署', updatedAt: now() }]
    await t.bridge.pollNotifyRunning()
    assert.equal(sent.length, 0, '还在跑，不推')

    // 收尾：8 s 前停的，grace 未到，这一拍不推。
    advance(30_000)
    state.rows = [{ sessionId: 's1', running: false, title: '部署', updatedAt: now() - 8_000 }]
    await t.bridge.pollNotifyRunning()
    assert.equal(sent.length, 0, '刚停 8 s，grace 10 s 未到，下一拍确认')

    // 再一拍：quiet 已过 grace，补推一条。
    advance(30_000)
    await t.bridge.pollNotifyRunning()
    assert.equal(sent.length, 1, '完成通知恰好一条')
    assert.ok(sent[0].includes(encodeURIComponent('部署')))

    // 停在完成态：不再推第二条。
    advance(30_000)
    await t.bridge.pollNotifyRunning()
    assert.equal(sent.length, 1, '同一个 settle 不重推')
  })
})

test('增量读：多拍后全量缓存仍然完整，页面/冷启动读到的仍是全目录', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failIncremental: false }
  await withBridge(state, async ({ t, advance, now }) => {
    openWorkspace(t.bridge, ['s1', 's2', 's3'], now)
    const t0 = now()
    state.rows = [
      { sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 300_000 },
      { sessionId: 's2', running: false, title: 'B', updatedAt: t0 - 300_000 },
      { sessionId: 's3', running: false, title: 'C', updatedAt: t0 - 300_000 }
    ]
    await t.bridge.pollNotifyRunning()
    // 三拍里各只改一行。
    for (const id of ['s1', 's2', 's3']) {
      advance(30_000)
      state.rows = state.rows.map((r) => (r.sessionId === id ? { ...r, updatedAt: now() } : r))
      await t.bridge.pollNotifyRunning()
    }
    const peek = t.bridge.sessionListPeek()
    assert.ok(peek && peek.ok, '页面读得到缓存')
    assert.equal(peek.value.items.length, 3, '缓存始终是完整目录（3 行）')
    assert.deepEqual(
      peek.value.items.map((i) => i.sessionId).sort(),
      ['s1', 's2', 's3'],
      '三行都在，没有因为增量读被裁掉'
    )
  })
})

test('增量读：读失败退回整表，不漏判', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failIncremental: false }
  await withBridge(state, async ({ t, advance, now }) => {
    openWorkspace(t.bridge, ['s1'], now)
    const t0 = now()
    state.rows = [{ sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 60_000 }]
    await t.bridge.pollNotifyRunning()
    assert.equal(state.requests.length, 1)

    // 下一拍增量读一律失败 → 同拍退回整表。
    advance(30_000)
    state.failIncremental = true
    await t.bridge.pollNotifyRunning()
    const modes = state.requests.map((r) => (typeof r.updatedSince === 'number' ? 'inc' : 'full'))
    assert.deepEqual(modes, ['full', 'inc', 'full'], '增量失败后同拍补一次整表')
    assert.equal(cacheItems(t.bridge).length, 1, '回退整表仍拿到目录')
    assert.ok(Number.isFinite(t.bridge._notifyLastFullAt), '回退整表后重新记下整表时刻')
  })
})

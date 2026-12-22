// 2026-12-22-lower-pocket-notify-poll-read-load：通知轮询读取窗口化回归。
//
// 30 秒 tick 不再每次都向宿主整表 `session/list`，也不再走 `updatedSince`（宿主先投影
// 再过滤，降不了投影 CPU）：首拍或每 NOTIFY_FULL_REFRESH_MS 整表兜底，其余只按
// 「置顶 + 24 小时窗口 + 可见工作区成员 + DSBOT 独立 BOT 板块」的 `sessionIds` 收窄读。
// 这一组钉住验收面：
//   1. 首拍整表（`_request:{}`），之后只发 `sessionIds`，不再出现空的 `_request:{}`；
//   2. 收窄集含置顶（不受 24h 约束）、24h 窗口、可见工作区成员、DSBOT BOT 板块；
//   3. 隐藏/不同步工作区不读（不进 sessionIds）；
//   4. 收窄行并进全量缓存，未变化的旧行不丢（页面/冷启动读到的仍是完整目录）；
//   5. 新会话经 workspace 快照成员被发现并并入缓存；窗口外新会话由 10 分钟整表兜底；
//   6. 完成通知恰好一次；
//   7. 收窄读失败退回整表，不漏判。
//
// 用假的 `/api/session/list`：真的按 `_request.sessionIds` / `updatedSince` / `limit`
// 过滤，才能看出「只读窗口里的行」而不是假装收窄。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from './helpers.js'

const REAL_KEY = 'windowedreadtestkey'

function notifyOptions(sent, prefs) {
  return {
    settingsStore: {
      load: () => ({
        notify: { channel: 'bark', key: REAL_KEY, enabled: true },
        workspacePrefs: prefs ?? { hidden: [], noSync: [] }
      }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    }
  }
}

function makeHarness(state) {
  return {
    respond: (pathname, args) => {
      if (pathname !== '/api/session/list') return undefined
      const req = (args && args._request) || {}
      state.requests.push({ ...req })
      if (state.failScoped && Array.isArray(req.sessionIds)) {
        return { ok: false, error: { message: 'scoped boom' } }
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

async function withBridge(state, prefs, sendRun) {
  const sent = []
  let clock = 1_000_000
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: makeHarness(state),
    bridgeOptions: { ...notifyOptions(sent, prefs), now: () => clock }
  })
  const advance = (ms) => { clock += ms }
  const now = () => clock
  // 30 s 一跳：清掉两处「同窗口内共享」缓存，逼出一次真实宿主读（生产里 30s > 10s
  // 共享窗，本来就每次真读；测试推进的是假时钟，得替它把这一层拨掉）。
  const tick = async () => {
    t.bridge._sessionListCache = undefined
    t.bridge._sessionListScopedCache = undefined
    await t.bridge.pollNotifyRunning()
  }
  try {
    return await sendRun({ t, sent, advance, now, tick })
  } finally {
    await t.stop()
  }
}

const cacheItems = (bridge) => bridge._sessionListValue?.result?.value?.items ?? []
const requestIds = (req) => (Array.isArray(req.sessionIds) ? req.sessionIds.slice().sort() : null)

// 把一条会话挂进它的工作区；`botWsId` 那张卡放在隐藏工作区里（BOT 板块本就在那）。
function attachWorkspace(bridge, spec) {
  const items = []
  for (const [workspaceId, sessionIds] of Object.entries(spec.visible ?? {})) {
    items.push({ workspaceId, title: workspaceId, path: `F:\\${workspaceId}`, sessionIds })
  }
  for (const [workspaceId, sessionIds] of Object.entries(spec.noSync ?? {})) {
    items.push({ workspaceId, title: workspaceId, path: `F:\\${workspaceId}`, sessionIds })
  }
  for (const [workspaceId, sessionIds] of Object.entries(spec.hidden ?? {})) {
    items.push({ workspaceId, title: workspaceId, path: `F:\\${workspaceId}`, sessionIds })
  }
  if (spec.botWsId) {
    items.push({ workspaceId: spec.botWsId, title: 'DS Bot', path: 'F:\\DSBot', sessionIds: spec.botWsMembers ?? [] })
  }
  bridge.workspaceSnapshot = { items, pinnedSessionIds: spec.pinned ?? [] }
  bridge.botWorkspaceCache = { at: bridge.now(), id: spec.botWsId ?? null }
  bridge.botWorkspaceHydrated = true
  bridge._botTeamValue = { at: bridge.now(), view: { bots: spec.botBots ?? [], rooms: spec.botRooms ?? [] } }
}

test('窗口化：首拍整表，之后只发窗口 sessionIds（不再出现空 _request）', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: ['wshidden', 'wsbot'], noSync: ['wsnosync'] }, async ({ t, advance, now, tick }) => {
    attachWorkspace(t.bridge, {
      visible: { w1: ['a', 'b'] },
      noSync: { wsnosync: ['ns1'] },
      hidden: { wshidden: ['h1'] },
      botWsId: 'wsbot',
      botWsMembers: ['bot2'],
      botBots: [{ id: 'b1', sessionId: 'bot1', name: 'Bot One' }],
      pinned: ['p1']
    })
    const t0 = now()
    state.rows = [
      { sessionId: 'a', running: false, title: 'A', updatedAt: t0 - 60_000 },
      // b 是可见工作区成员但已超 24h：靠「可见工作区成员」进窗口（不靠 24h）。
      { sessionId: 'b', running: false, title: 'B', updatedAt: t0 - 30 * 3_600_000 },
      { sessionId: 'ns1', running: false, title: 'NS', updatedAt: t0 - 60_000 },
      { sessionId: 'h1', running: false, title: 'H', updatedAt: t0 - 60_000 },
      // p1 置顶但已超 24h：靠「置顶」进窗口。
      { sessionId: 'p1', running: false, title: 'P', updatedAt: t0 - 40 * 3_600_000 },
      { sessionId: 'bot1', running: false, title: 'Bot1', updatedAt: t0 - 60_000 },
      { sessionId: 'bot2', running: false, title: 'Bot2', updatedAt: t0 - 60_000 },
      // old2 是窗口外、无人认领的行：不该被收窄读点名。
      { sessionId: 'old2', running: false, title: 'O', updatedAt: t0 - 40 * 3_600_000 }
    ]
    await tick()
    assert.equal(state.requests.length, 1)
    assert.equal(state.requests[0].updatedSince, undefined, '首拍不是 updatedSince 读')
    assert.equal(state.requests[0].sessionIds, undefined, '首拍整表，不点名 sessionIds')
    assert.equal(cacheItems(t.bridge).length, 8, '整表读把全部 8 行收进缓存')

    advance(30_000)
    await tick()
    assert.equal(state.requests.length, 2)
    const second = state.requests[1]
    assert.equal(second.updatedSince, undefined, '不再走 updatedSince')
    assert.ok(Array.isArray(second.sessionIds), '后续拍点名 sessionIds，不是空的 _request')
    assert.notDeepEqual(second, {}, '不再出现 _request:{}')
    assert.deepEqual(
      requestIds(second),
      ['a', 'b', 'bot1', 'bot2', 'p1'],
      '窗口 = 可见成员(a,b) ∪ 置顶(p1) ∪ BOT 板块(bot1,bot2)；hidden(含 BOT 工作区)/noSync/窗口外行都不读，但 BOT 板块整体加回'
    )
    assert.equal(state.lastReturned, 5, '宿主只投影窗口里的 5 行')
    // 收窄读只改行、不裁缓存：8 行仍在（含未被点名的 hidden/noSync/窗口外行）。
    assert.equal(cacheItems(t.bridge).length, 8, '缓存仍是完整目录')
    assert.deepEqual(
      cacheItems(t.bridge).map((i) => i.sessionId).sort(),
      ['a', 'b', 'bot1', 'bot2', 'h1', 'ns1', 'old2', 'p1'],
      '未点名的行原样留在全量缓存里'
    )
    // 第三次仍是收窄读（10 分钟整表周期内）。
    advance(30_000)
    await tick()
    assert.equal(state.requests.length, 3)
    assert.ok(Array.isArray(state.requests[2].sessionIds), '第三拍仍是收窄读')
  })
})

test('窗口化：新会话经工作区快照成员被发现并并入缓存（基线不推）', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: [], noSync: [] }, async ({ t, sent, advance, now, tick }) => {
    attachWorkspace(t.bridge, { visible: { w1: ['a'] }, botWsId: null, botBots: [], botRooms: [] })
    const t0 = now()
    state.rows = [{ sessionId: 'a', running: false, title: 'A', updatedAt: t0 - 60_000 }]
    await tick()

    advance(30_000)
    // 新会话 n1 进了可见工作区 w1 的成员表（workspace/follow 快照会这样折进来）。
    attachWorkspace(t.bridge, { visible: { w1: ['a', 'n1'] }, botWsId: null, botBots: [], botRooms: [] })
    state.rows = [
      { sessionId: 'a', running: false, title: 'A', updatedAt: t0 - 60_000 },
      { sessionId: 'n1', running: false, title: '新', updatedAt: now() }
    ]
    await tick()
    assert.ok(requestIds(state.requests[1]).includes('n1'), '新成员被点名读')
    assert.ok(cacheItems(t.bridge).some((i) => i.sessionId === 'n1'), '新会话并进缓存')
    assert.equal(cacheItems(t.bridge).length, 2, '旧行不丢')
    assert.equal(sent.length, 0, '基线空闲，不推完成')
  })
})

test('窗口化：到 NOTIFY_FULL_REFRESH_MS 整表兜底，发现窗口外新会话', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: [], noSync: [] }, async ({ t, advance, now, tick }) => {
    attachWorkspace(t.bridge, { visible: { w1: ['a'] }, botWsId: null, botBots: [], botRooms: [] })
    const t0 = now()
    state.rows = [{ sessionId: 'a', running: false, title: 'A', updatedAt: t0 - 60_000 }]
    await tick()
    assert.equal(state.requests[0].sessionIds, undefined, '首拍整表')

    // 窗口外（无人认领、已超 24h）来了一个新会话：收窄读看不到，靠 10 分钟整表兜底。
    advance(10 * 60_000 + 1)
    state.rows = [
      { sessionId: 'a', running: false, title: 'A', updatedAt: t0 - 60_000 },
      { sessionId: 'orphan', running: false, title: '孤', updatedAt: now() }
    ]
    await tick()
    assert.equal(state.requests.length, 2)
    assert.equal(state.requests[1].sessionIds, undefined, '整表周期到点走整表读')
    assert.ok(cacheItems(t.bridge).some((i) => i.sessionId === 'orphan'), '整表兜底发现窗口外新会话')
  })
})

test('窗口化：完成通知恰好一次，且不重推', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: [], noSync: [] }, async ({ t, sent, advance, now, tick }) => {
    attachWorkspace(t.bridge, { visible: { w1: ['s1'] }, botWsId: null, botBots: [], botRooms: [] })
    const t0 = now()
    state.rows = [{ sessionId: 's1', running: true, title: '部署', updatedAt: t0 }]
    await tick() // 基线 running
    assert.equal(sent.length, 0)
    assert.ok(Array.isArray(state.requests[0].sessionIds) || state.requests[0].sessionIds === undefined)

    advance(30_000)
    state.rows = [{ sessionId: 's1', running: true, title: '部署', updatedAt: now() }]
    await tick()
    assert.equal(sent.length, 0, '还在跑，不推')
    assert.ok(Array.isArray(state.requests[1].sessionIds), '此后是收窄读')

    advance(30_000)
    state.rows = [{ sessionId: 's1', running: false, title: '部署', updatedAt: now() - 8_000 }]
    await tick()
    assert.equal(sent.length, 0, '刚停 8s，grace 10s 未到')

    advance(30_000)
    state.rows = [{ sessionId: 's1', running: false, title: '部署', updatedAt: now() - 38_000 }]
    await tick()
    assert.equal(sent.length, 1, '完成通知恰好一条')

    advance(30_000)
    await tick()
    assert.equal(sent.length, 1, '同一个 settle 不重推')
  })
})

test('窗口化：收窄读失败退回整表，不漏判也不丢缓存', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: [], noSync: [] }, async ({ t, advance, now, tick }) => {
    attachWorkspace(t.bridge, { visible: { w1: ['s1'] }, botWsId: null, botBots: [], botRooms: [] })
    const t0 = now()
    state.rows = [{ sessionId: 's1', running: false, title: 'A', updatedAt: t0 - 60_000 }]
    await tick()
    assert.equal(state.requests.length, 1)

    advance(30_000)
    state.failScoped = true
    await tick()
    const modes = state.requests.map((r) => (Array.isArray(r.sessionIds) ? 'scoped' : 'full'))
    assert.deepEqual(modes, ['full', 'scoped', 'full'], '收窄读失败后同拍补一次整表')
    assert.equal(cacheItems(t.bridge).length, 1, '回退整表仍拿到目录')
    assert.ok(Number.isFinite(t.bridge._notifyLastFullAt), '回退整表后重新记下整表时刻')
  })
})

test('窗口化：多拍收窄后全量缓存仍完整', async () => {
  const state = { rows: [], requests: [], lastReturned: -1, failScoped: false }
  await withBridge(state, { hidden: ['wshidden'], noSync: [] }, async ({ t, advance, now, tick }) => {
    attachWorkspace(t.bridge, {
      visible: { w1: ['s1', 's2', 's3'] },
      hidden: { wshidden: ['h1'] },
      botWsId: null,
      botBots: [],
      botRooms: []
    })
    const t0 = now()
    state.rows = ['s1', 's2', 's3', 'h1'].map((id) => ({ sessionId: id, running: false, title: id, updatedAt: t0 - 300_000 }))
    await tick()
    for (const id of ['s1', 's2', 's3']) {
      advance(30_000)
      state.rows = state.rows.map((r) => (r.sessionId === id ? { ...r, updatedAt: now() } : r))
      await tick()
    }
    const peek = t.bridge.sessionListPeek()
    assert.ok(peek && peek.ok, '页面读得到缓存')
    assert.equal(peek.value.items.length, 4, '缓存始终是完整目录（含隐藏工作区那行）')
    assert.deepEqual(
      peek.value.items.map((i) => i.sessionId).sort(),
      ['h1', 's1', 's2', 's3'],
      '没有因为收窄读被裁掉'
    )
  })
})

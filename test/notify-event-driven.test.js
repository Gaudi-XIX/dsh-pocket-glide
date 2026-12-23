// 2026-12-23 完成通知事件驱动改造验收：宿主 $events 的 emit 帧驱动完成判定，
// 只有启动 / 载体 ready 时整表对账。宿主事件契约（dsh-api-session-controller）：
//   api-session/status(sessionId, running) / activity(sessionId, updatedAt) /
//   removed(sessionId) / added(summary) / error(sessionId, message)
// 归档来自 workspace/follow 的 archived 帧（或 workspace.json global.archivedSessionIds）。
//
// 这一组用假宿主 + 假时钟驱动 bridge.onNotifyEvent / consumeMuxEnvelope 与
// runNotifyTimers，钉住派单列出的每一条验收面。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startBridge } from './helpers.js'
import { EVENT_STREAM_ID, WORKSPACE_STREAM_ID, MOBILE_LIVE_FRESH_MS } from '../lib/constants.js'
import { NOTIFY_JUDGE_THRESHOLDS } from '../lib/bridge.js'

const T = NOTIFY_JUDGE_THRESHOLDS
const REAL_KEY = 'eventdriventestkey'

function makeState(rows = []) {
  return { rows, listReads: [], scopedReads: [] }
}

function fakeHarness(state) {
  return {
    respond: (pathname, args) => {
      if (pathname !== '/api/session/list') return undefined
      const req = (args && args._request) || {}
      state.listReads.push({ ...req })
      if (Array.isArray(req.sessionIds)) state.scopedReads.push(req.sessionIds.slice())
      let rows = state.rows
      if (Array.isArray(req.sessionIds)) rows = rows.filter((r) => req.sessionIds.includes(r.sessionId))
      return { ok: true, value: { items: rows.map((r) => ({ ...r })) } }
    }
  }
}

const rowOf = (id, over = {}) => ({
  sessionId: id,
  running: false,
  title: id,
  updatedAt: 1_000_000,
  projections: { values: { title: id } },
  ...over
})

async function withBridge(state, run) {
  const sent = []
  const clock = { at: 1_000_000 }
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: fakeHarness(state),
    bridgeOptions: {
      settingsStore: {
        load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
        save: () => true
      },
      notifyFetchImpl: async (url) => {
        sent.push(String(url))
        return { ok: true, text: async () => '{}' }
      },
      now: () => clock.at
    }
  })
  // 预热读与本组用例无关：收干并清空计数。
  t.bridge.prewarmDelay = async () => {}
  await t.bridge._prewarmRun
  // 预热读的 10s TTL 缓存会挡住对账；清掉它，让每次对账都真读宿主（测试跑得比 10s 快）。
  t.bridge._sessionListCache = undefined
  state.listReads.length = 0
  state.scopedReads.length = 0
  const reconcile = async () => {
    t.bridge._sessionListCache = undefined
    await t.bridge.pollNotifyRunning()
  }
  const openWorkspace = (sessionIds, opts = {}) => {
    t.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'w1', title: 'V', path: 'F:/v', sessionIds: [...sessionIds] }],
      pinnedSessionIds: [],
      archivedSessionIds: [...(opts.archived ?? [])]
    }
    t.bridge.botWorkspaceCache = { at: clock.at, id: null }
  }
  const emit = (...args) => t.bridge.onNotifyEvent(...args)
  const feed = (event, args) =>
    t.bridge.consumeMuxEnvelope(
      JSON.stringify({ type: 'item', streamId: EVENT_STREAM_ID, value: { type: 'emit', event, args } })
    )
  const feedReady = (clientId = 'c1') =>
    t.bridge.consumeMuxEnvelope(
      JSON.stringify({ type: 'item', streamId: EVENT_STREAM_ID, value: { type: 'ready', clientId } })
    )
  const feedWorkspace = (value) =>
    t.bridge.consumeMuxEnvelope(JSON.stringify({ type: 'item', streamId: WORKSPACE_STREAM_ID, value }))
  try {
    return await run({ t, bridge: t.bridge, sent, clock, state, openWorkspace, reconcile, emit, feed, feedReady, feedWorkspace })
  } finally {
    await t.stop()
  }
}

// ---------------------------------------------------------------------------
// 1. 启动对账：已 idle 不推
// ---------------------------------------------------------------------------
test('启动对账：宿主启动前就已 idle 的会话不推（baseline）', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at - 60_000 })]
    await reconcile()
    assert.equal(sent.length, 0, '首次见到已 idle，不发完成通知')
    assert.equal(bridge.notifyJudgeStates.get('s1').notified, true)
  })
})

// ---------------------------------------------------------------------------
// 2. 启动 running → 长忙 → idle：只推一次
// ---------------------------------------------------------------------------
test('启动 running 后长忙转 idle 只推一次', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile() // baseline running → active
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers() // 到点 arm longBusy
    assert.equal(bridge.notifyJudgeStates.get('s1').longBusy, true, '长忙已 arm')
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '长忙停止推一次')
    assert.ok(sent[0].includes(encodeURIComponent('s1')))
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '重复 status 不再推')
  })
})

// ---------------------------------------------------------------------------
// 3. 短忙不推
// ---------------------------------------------------------------------------
test('短忙（未到 minBusy 就暂停，随后继续）不推', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile()
    await emit('api-session/status', ['s1', false]) // 立刻停，短忙
    clock.at += 5_000
    await emit('api-session/status', ['s1', true]) // 5s 后继续：不算完成
    clock.at += 100_000
    await bridge.runNotifyTimers()
    assert.equal(sent.length, 0, '短忙抖动不推')
  })
})

// ---------------------------------------------------------------------------
// 4. 重复 / 乱序 status / activity 不重复推
// ---------------------------------------------------------------------------
test('重复与乱序 status/activity 不重复推', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile()
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1)
    // 乱序/重复：更旧的 activity、重复的 idle status 都不该再生一条。
    await emit('api-session/activity', ['s1', clock.at - 10_000])
    await emit('api-session/status', ['s1', false])
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '乱序/重复都不再推')
  })
})

// ---------------------------------------------------------------------------
// 5. 未知 session 的一次收窄补读（不恢复整表）
// ---------------------------------------------------------------------------
test('未知 session 走一次收窄补读，重复事件不再补读', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['new1'])
    s.rows = [] // 启动对账时还没有这个会话
    await reconcile()
    assert.equal(s.scopedReads.length, 0, '启动对账是整表读，不是收窄')
    s.rows = [rowOf('new1', { running: true, updatedAt: clock.at })]
    await emit('api-session/status', ['new1', true]) // 未知 → 一次收窄补读
    assert.equal(s.scopedReads.length, 1, '未知会话补读一次')
    assert.deepEqual(s.scopedReads[0], ['new1'])
    await emit('api-session/status', ['new1', true]) // 已知 → 不再补读
    assert.equal(s.scopedReads.length, 1, '重复事件不重复补读')
    assert.equal(bridge.notifyRunning.get('new1'), true)
    assert.equal(sent.length, 0, '补读只做 baseline，不推')
  })
})

// ---------------------------------------------------------------------------
// 6. api-session/removed 后不再推
// ---------------------------------------------------------------------------
test('api-session/removed 后移除判状态、不再推', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile()
    assert.equal(bridge.notifyJudgeStates.has('s1'), true)
    s.rows = [] // 会话被 disposed
    await emit('api-session/removed', ['s1'])
    assert.equal(bridge.notifyJudgeStates.has('s1'), false, 'removed 清掉判状态')
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 0, 'removed 之后不再推')
  })
})

// ---------------------------------------------------------------------------
// 7. workspace archived 不推；取消归档后可再判
// ---------------------------------------------------------------------------
test('workspace archived 后不推，取消归档后可再判', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, feedWorkspace, bridge }) => {
    openWorkspace(['s1'], { archived: ['s1'] })
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile()
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 0, '归档的会话不推')
    assert.equal(bridge.notifyJudgeStates.get('s1').notified, true, '判定已 settle，只是被归档门掐掉')

    // 取消归档：workspace/follow archived 帧携带空集，notifyArchivedIds 随之清空。
    feedWorkspace({ type: 'archived', archivedSessionIds: [] })
    assert.equal(bridge.notifyArchivedIds.has('s1'), false)

    // 新一轮：新活动 → running → arm → stop
    clock.at += 5_000
    await emit('api-session/activity', ['s1', clock.at])
    await emit('api-session/status', ['s1', true])
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })]
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '取消归档后可再判，推一次')
  })
})

// ---------------------------------------------------------------------------
// 8. mux 断线重连：只对账一次，不漏不重
// ---------------------------------------------------------------------------
test('mux 断线重连只对账一次，断线期间的完成补推一次', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, feedReady, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await bridge.pollNotifyRunning() // 启动对账：baseline active
    const fullReads = () => s.listReads.filter((r) => !Array.isArray(r.sessionIds)).length
    const afterStartup = fullReads()

    // 断线期间完成：行变 idle，时间越过 quietMs。
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })]
    clock.at += T.quietMs + 1_000

    // 重连：两个 ready 帧背靠背，应折叠成一次对账。（真实重连时 10s TTL 早已过期，
    // 测试里手动清掉缓存来模拟。）
    bridge._sessionListCache = undefined
    feedReady('c1')
    feedReady('c1')
    await bridge._notifyReconciling
    // 翻转 tick 先落 idle，到点的第二次判期（定时器）当场 settle 并补推。
    await bridge.runNotifyTimers()

    assert.equal(sent.length, 1, '断线期间的完成补推一次，不重复')
    const delta = fullReads() - afterStartup
    assert.equal(delta, 1, '两次 ready 帧只做一次整表对账')
  })
})

// ---------------------------------------------------------------------------
// 9. phoneLiveAt：页面活着不推，关闭后 baseline 再判
// ---------------------------------------------------------------------------
test('页面活着时不推、关闭后从 baseline 再判', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    bridge.devices.set('d1', { lastSeenAt: clock.at }) // 页面活着
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await emit('api-session/status', ['s1', true])
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 0, '页面活着不推')
    assert.equal(bridge.notifyJudgeStates.size, 0, '活着时清空判状态')

    // 页面关闭：时间越过 MOBILE_LIVE_FRESH_MS。
    clock.at += MOBILE_LIVE_FRESH_MS + 5_000
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await emit('api-session/status', ['s1', true]) // 关闭后第一条 = baseline（running）
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })]
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '关闭后 baseline 正常推一次')
  })
})

// ---------------------------------------------------------------------------
// 10. live→closed：保存 running 状态，关页后首个 idle 事件应 fire
// // 该测试验证：页面活着时 running=true 被清空，关页后 baseline 重判时应保留 running=true，
// // 进而首个 idle 事件能 correct fire completion notification。
// // 与现有测试 "页面活着时不推、关闭后从 baseline 再判" 覆盖相同场景，本测试为额外边界确认。
// ---------------------------------------------------------------------------
test('live→closed：保存 running 状态，关页后首个 idle 事件应 fire 一次', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    bridge.devices.set('d1', { lastSeenAt: clock.at }) // 页面活着
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    // 1. 页面活着期间：开始 running，arm longBusy
    await emit('api-session/status', ['s1', true])
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    // 2. 页面关闭：时间越过 MOBILE_LIVE_FRESH_MS
    clock.at += MOBILE_LIVE_FRESH_MS + 5_000
    // 3. 关闭后首个事件：进入 baseline 重判，此时 running state 被保存并注入
    await emit('api-session/status', ['s1', true]) // baseline 重判，running=true
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    // 4. Turn 结束，发送 idle 事件
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })]
    await emit('api-session/status', ['s1', false]) // idle
    // 应该 fire once 因为 baseline 有 running=true 且 turn 已结束
    assert.equal(sent.length, 1, 'live→closed 后首个 idle 事件应 fire 一次')
    assert.equal(bridge.notifyJudgeStates.get('s1').notified, true, 'judge state 已 notify')
  })
})

// ---------------------------------------------------------------------------
// 10. consumeMuxEnvelope 把 $events 的 emit 帧派发给判定入口（接线证据）
// ---------------------------------------------------------------------------
test('$events 的 emit 帧经 consumeMuxEnvelope 派发到 onNotifyEvent', async () => {
  const state = makeState()
  await withBridge(state, async ({ bridge, feed }) => {
    let captured
    bridge.onNotifyEvent = (event, args) => {
      captured = { event, args }
    }
    feed('api-session/status', ['s9', true])
    assert.deepEqual(captured, { event: 'api-session/status', args: ['s9', true] }, 'emit 帧被派发')
  })
})

// ---------------------------------------------------------------------------
// 12. 停在提问上的会话不算完成（事件路径同样冻结判状态）
// ---------------------------------------------------------------------------
test('事件驱动：停在提问上的会话不推，回答后才判余波', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1'])
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })]
    await reconcile()
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    bridge.pendingQuestions.set('evt-1', { rpcId: 'r1', sessionId: 's1', questions: [] })
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 0, '有未答提问时不判完成')
    bridge.pendingQuestions.clear()
    await emit('api-session/status', ['s1', false])
    assert.equal(sent.length, 1, '提问清掉后判到停止，推一次')
  })
})

// ---------------------------------------------------------------------------
// 11. 源码守卫：没有 30s setInterval，也没有 10 分钟整表复读
// ---------------------------------------------------------------------------
test('源码守卫：正常路径没有 30s setInterval / 10 分钟整表复读', () => {
  const src = fs.readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')
  assert.ok(!/setInterval\s*\([^)]*NOTIFY_POLL_MS/s.test(src), '没有 NOTIFY_POLL_MS 的 setInterval')
  assert.ok(!/setInterval\s*\([^)]*pollNotifyRunning/s.test(src), '没有对 pollNotifyRunning 的 setInterval')
  assert.ok(!src.includes('NOTIFY_FULL_REFRESH_MS'), '没有 10 分钟整表复读常量')
  assert.ok(!src.includes('_notifyLastFullAt'), '没有整表复读计时簿记')
  assert.ok(src.includes('onNotifyEvent'), '事件入口存在')
  assert.ok(src.includes('notifyTimers'), '按会话一次性定时器存在')
})

// ---------------------------------------------------------------------------
// 回归（2026-12-23）：去掉 notifyRunningLiveState / notifyRunningLastSaved 两个实例级单槽，
// 按会话用 this.notifyRunning。旧实现下 A 会话关页时的 running 会被注进同次关页后 B 会话
// 的首事件（跨会话串值）——A 在跑，B 明明空闲却被当成 running 起判、随后误推 B。
// ---------------------------------------------------------------------------
test('跨会话：A 关页后 A 的 idle 应推一次，且 A 的 running 不污染同次关页后 B 的首事件', async () => {
  const state = makeState()
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, emit, bridge }) => {
    openWorkspace(['A', 'B'])
    s.rows = [
      rowOf('A', { running: true, updatedAt: clock.at, title: '会话A', projections: { values: { title: '会话A' } } }),
      rowOf('B', { running: false, updatedAt: clock.at, title: '会话B', projections: { values: { title: '会话B' } } })
    ]
    // 关页前 A 正在跑、B 空闲（按会话的已知 running）。
    bridge.notifyRunning.set('A', true)
    bridge.notifyRunning.set('B', false)
    bridge.devices.set('d1', { lastSeenAt: clock.at }) // 页面活着
    await emit('api-session/status', ['B', false])
    await emit('api-session/status', ['A', true]) // 旧实现把 A 的 true 存进单槽
    assert.equal(sent.length, 0, '页面活着不推')

    // 页面关闭
    clock.at += MOBILE_LIVE_FRESH_MS + 5_000
    // 关页后 B 的首事件（idle）：baseline 必须用 B 自己的 running(false)，不能沾 A 的 true。
    await emit('api-session/status', ['B', false]) // 若被串成 running(true)，会在此 arm 出 longBusy
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers()
    await emit('api-session/status', ['B', false])
    assert.ok(
      !sent.some((u) => u.includes(encodeURIComponent('会话B'))),
      'B 未被 A 的 running 污染，不推 B'
    )

    // 关页后 A 的 idle：baseline 用 A 真实 running(true)，过 minBusy 后 arm longBusy，
    // 再收到 idle 即判到长忙停止并推出一次（与 "live→closed" 用例同一拍点）。
    await emit('api-session/status', ['A', false]) // baseline：用 A 已知 running(true) 起判 → active
    clock.at += T.minBusyMs
    await bridge.runNotifyTimers() // 到点 arm longBusy
    await emit('api-session/status', ['A', false]) // 转 idle：长忙停止，推出一次
    const aSends = sent.filter((u) => u.includes(encodeURIComponent('会话A')))
    assert.equal(aSends.length, 1, 'A 的 idle 应推一次')
    assert.ok(
      !sent.some((u) => u.includes(encodeURIComponent('会话B'))),
      'B 始终不推，未被串值'
    )
  })
})

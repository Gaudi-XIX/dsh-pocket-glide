// 2026-12-26 完成/新消息漏推修复验收（诊断报告 .agents/docs/verify-notify-miss-20261226.md）。
//
// 用户真实用法：打开手机页 → 发一条 → 退出微信（页面不可见）→ 回合结束。
// 这一组钉住三条修法：
//  B 关页后首条事件就是 idle 时按「关页期间结束的回合」结算，不再被 baseline 记成已通知；
//  A 载体断供超过阈值退回低频对账，载体恢复回事件驱动；
//  ① judge 本该结算却没 fire 时打一条 info（sessionId / running / updatedAt / quietOk）。
// 同时钉住没被放宽的既有判据：前台抑制、running 中的真实活动不误判完成、
// 没有已知 running 的首见 idle 仍是 baseline。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from './helpers.js'
import {
  EVENT_STREAM_ID,
  NOTIFY_CARRIER_DOWN_FALLBACK_MS,
  NOTIFY_CARRIER_DOWN_RECONCILE_MS
} from '../lib/constants.js'
import { NOTIFY_JUDGE_THRESHOLDS } from '../lib/bridge.js'

const T = NOTIFY_JUDGE_THRESHOLDS
const REAL_KEY = 'completionmisstestkey'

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
});

async function waitFor(predicate, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return predicate()
}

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
  });
  // 预热读与本组用例无关：收干并清空计数。
  t.bridge.prewarmDelay = async () => {}
  await t.bridge._prewarmRun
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
    };
    t.bridge.botWorkspaceCache = { at: clock.at, id: null };
  };
  const emit = (...args) => t.bridge.onNotifyEvent(...args);
  const feed = (event, args) =>
    t.bridge.consumeMuxEnvelope(
      JSON.stringify({ type: 'item', streamId: EVENT_STREAM_ID, value: { type: 'emit', event, args } })
    );
  const feedReady = (clientId = 'c1') =>
    t.bridge.consumeMuxEnvelope(
      JSON.stringify({ type: 'item', streamId: EVENT_STREAM_ID, value: { type: 'ready', clientId } })
    );
  try {
    return await run({ t, bridge: t.bridge, sent, clock, state, openWorkspace, reconcile, emit, feed, feedReady });
  } finally {
    await t.stop()
  }
}

// ---------------------------------------------------------------------------
// 1. 用户真实形状：打开页 → 发一条 → 退出微信 → 回合结束（关页后首条事件就是 idle）
// ---------------------------------------------------------------------------
test('用户真实形状：关页后首条事件就是 idle，按翻转结算并投递一次', async () => {
  const state = makeState();
  await withBridge(state, async ({ t, sent, clock, state: s, openWorkspace, emit, bridge }) => {
    openWorkspace(['s1']);
    // 1) 打开页面：页面前台可见。
    bridge.notePageVisibility(true);
    // 2) 发一条：该会话 running；页面活着时只记 running，不建判状态、不推。
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })];
    await emit('api-session/status', ['s1', true]);
    assert.equal(bridge.notifyRunning.get('s1'), true, '关页那刻的 running 有记');
    assert.equal(bridge.notifyJudgeStates.size, 0, '页面活着不建判状态');
    // 3) 退出微信：页面报 hidden。
    bridge.notePageVisibility(false);
    // 4) 回合结束：关页后第一条事件就是 idle。
    clock.at += 2_000;
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    await emit('api-session/status', ['s1', false]);
    const edge = bridge.notifyJudgeStates.get('s1');
    assert.equal(edge.active, false, '关页期间结束的回合按翻转结算，不假装还在 running');
    assert.equal(edge.notified, false, '这条完成没有被 baseline 记成「已通知」');
    assert.equal(sent.length, 0, '安静时钟未到，不立刻推');

    // 观测锚点真的落地：不是只写代码，是夹具里读得到这行。
    const held = t.logs.find((line) => line.message.startsWith('notify judge held:'));
    assert.ok(held, '本该结算却没 fire 的翻转要打观测行');
    assert.match(held.message, /session=s1/);
    assert.match(held.message, /running=true->false/);
    assert.match(held.message, /updatedAt=1002000/);
    assert.match(held.message, /lastActivityAt=/);
    assert.match(held.message, /quietOk=false/);
    assert.match(held.message, /baseline=true/);

    // 5) 安静时钟到点：结算并走 sendNotice 投递。
    clock.at += T.quietMs + 1_000;
    await bridge.runNotifyTimers();
    assert.equal(sent.length, 1, '关页期间结束的回合补推一次');
    assert.ok(sent[0].includes(encodeURIComponent('s1')), '投递 URL 带会话名');
    assert.equal(bridge.notifyJudgeStates.get('s1').notified, true);
    // 6) 重复的 idle 不再推。
    await emit('api-session/status', ['s1', false]);
    assert.equal(sent.length, 1, '重复 idle 不重复推');
  });
});

// ---------------------------------------------------------------------------
// 2. 载体重连对账：关页后第一次看到的行已是 idle，同样按翻转结算
// ---------------------------------------------------------------------------
test('载体重连对账：关页后首见行已 idle，不再被 baseline 记成已通知', async () => {
  const state = makeState();
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, feedReady, emit, bridge }) => {
    openWorkspace(['s1']);
    bridge.notePageVisibility(true);
    await emit('api-session/status', ['s1', true]);
    bridge.notePageVisibility(false);
    clock.at += 5_000;
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    bridge._sessionListCache = undefined;
    feedReady('c1');
    await bridge._notifyReconciling;
    const edge = bridge.notifyJudgeStates.get('s1');
    assert.equal(edge.active, false, '行已 idle 的首见按翻转');
    assert.equal(edge.notified, false, '没有记成已通知');
    assert.equal(sent.length, 0, '安静时钟未到');
    clock.at += T.quietMs + 1_000;
    await bridge.runNotifyTimers();
    assert.equal(sent.length, 1, '重连那次对账看到的完成补推一次');
  });
});

// ---------------------------------------------------------------------------
// 3. 没有已知 running 的首见 idle 仍是 baseline：不能变成「每条 idle 都推」
// ---------------------------------------------------------------------------
test('没有已知 running 的首见 idle 仍是 baseline，不推', async () => {
  const state = makeState();
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, emit, bridge }) => {
    openWorkspace(['s1']);
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    clock.at += 1_000;
    await emit('api-session/status', ['s1', false]);
    assert.equal(bridge.notifyJudgeStates.get('s1').notified, true, '首见 idle 仍记已通知');
    clock.at += T.quietMs + 1_000;
    await bridge.runNotifyTimers();
    assert.equal(sent.length, 0, '没有已知 running 就不补推');
  });
});

// ---------------------------------------------------------------------------
// 4. 真在干活（running 中的助手输出/工具结果）不误判完成；停了只推一次
// ---------------------------------------------------------------------------
test('running 中的宿主活动不误判完成，真停止后只推一次', async () => {
  const state = makeState();
  await withBridge(state, async ({ sent, clock, state: s, openWorkspace, reconcile, emit, bridge }) => {
    openWorkspace(['s1']);
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })];
    await reconcile();
    clock.at += T.minBusyMs;
    await bridge.runNotifyTimers();
    // 助手/工具还在输出：running 期间宿主 activity 持续推进 updatedAt。
    for (let i = 0; i < 4; i++) {
      clock.at += 30_000;
      await emit('api-session/activity', ['s1', clock.at]);
      s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })];
    }
    assert.equal(sent.length, 0, 'running 中的活动不判完成');
    // 真停止：长忙翻转先过 grace 窗口。
    clock.at += 1_000;
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    await emit('api-session/status', ['s1', false]);
    assert.equal(sent.length, 0, '长忙停止先等 grace');
    clock.at += T.graceMs + 1_000;
    await bridge.runNotifyTimers();
    assert.equal(sent.length, 1, '真停止后只推一次');
    await emit('api-session/status', ['s1', false]);
    assert.equal(sent.length, 1, '不重复推');
  });
});

// ---------------------------------------------------------------------------
// 5. 新路径触发结算时，真实前台仍由 sendNotice 的前台闸压住
// ---------------------------------------------------------------------------
test('真实前台时仍抑制推送：sendNotice 前台闸没有被新路径绕过', async () => {
  const state = makeState();
  await withBridge(state, async ({ t, sent, clock, state: s, openWorkspace, emit, bridge }) => {
    openWorkspace(['s1']);
    bridge.notePageVisibility(true);
    await emit('api-session/status', ['s1', true]);
    bridge.notePageVisibility(false);
    clock.at += 2_000;
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    await emit('api-session/status', ['s1', false]);
    // 安静时钟到点前，用户又打开页面：前台可见 + 真实页面请求续命。
    clock.at += T.quietMs + 1_000;
    bridge.notePageVisibility(true);
    bridge.notePageActivity({ url: '/api/sessions' }, clock.at);
    await bridge.runNotifyTimers();
    assert.equal(sent.length, 0, '前台可见时不推');
    assert.ok(
      t.logs.some((line) => line.message.startsWith('notify suppressed: phone page is live')),
      '仍打前台抑制日志'
    );
  });
});

// ---------------------------------------------------------------------------
// 6. 载体断供超过阈值退回低频对账；恢复后回事件驱动
// ---------------------------------------------------------------------------
test('载体断供超阈值退回低频对账，恢复后回事件驱动', async () => {
  const state = makeState();
  await withBridge(state, async ({ t, sent, clock, state: s, openWorkspace, emit, bridge }) => {
    openWorkspace(['s1']);
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })];
    assert.ok(await waitFor(() => bridge.muxConnected === true), '载体先连上');
    const fullReads = () => s.listReads.filter((r) => !Array.isArray(r.sessionIds)).length;
    // 断供。
    bridge.noteMuxState(false);
    assert.equal(bridge.muxConnected, false);
    assert.equal(bridge.notifyCarrierDownAt, clock.at, '断供起点记下');
    // 未到阈值：不读表，也不启用兜底。
    const before = fullReads();
    clock.at += NOTIFY_CARRIER_DOWN_FALLBACK_MS - 5_000;
    bridge._sessionListCache = undefined;
    await bridge.runNotifyCarrierFallback();
    assert.equal(bridge.notifyCarrierFallbackActive, false, '未到阈值不退低频');
    assert.equal(fullReads(), before, '未到阈值不读整表');
    // 到阈值：退回低频对账，读一次整表。
    clock.at += 6_000;
    bridge._sessionListCache = undefined;
    await bridge.runNotifyCarrierFallback();
    await bridge._notifyReconciling;
    assert.equal(bridge.notifyCarrierFallbackActive, true, '超阈值启用兜底');
    assert.ok(
      t.logs.some((line) => line.message.includes('reconcile fallback every')),
      '兜底启用要有日志'
    );
    assert.equal(fullReads(), before + 1, '阈值后读一次整表');
    // 断供期间完成：下一次低频对账从行上看到 running→idle，按翻转结算。
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    clock.at += NOTIFY_CARRIER_DOWN_RECONCILE_MS;
    bridge._sessionListCache = undefined;
    await bridge.runNotifyCarrierFallback();
    await bridge._notifyReconciling;
    assert.equal(fullReads(), before + 2, '低频对账按间隔再读一次');
    // 安静时钟到点（期间没有任何 $events）。
    clock.at += T.quietMs + 1_000;
    bridge._sessionListCache = undefined;
    await bridge.runNotifyCarrierFallback();
    await bridge._notifyReconciling;
    assert.equal(sent.length, 1, '断供期间的完成由低频对账补推');
    // 载体恢复：停兜底、回事件驱动。
    bridge.noteMuxState(true);
    assert.equal(bridge.muxConnected, true, '载体恢复');
    assert.equal(bridge.notifyCarrierFallbackActive, false);
    assert.equal(bridge.notifyCarrierFallbackTimer, undefined);
    assert.ok(t.logs.some((line) => line.message.includes('carrier back')), '恢复要有日志');
    const atRecovery = fullReads();
    clock.at += NOTIFY_CARRIER_DOWN_RECONCILE_MS;
    bridge._sessionListCache = undefined;
    await bridge.runNotifyCarrierFallback();
    assert.equal(fullReads(), atRecovery, '恢复后不再低频读表');
    // 事件边缘照旧走事件路径：新回合 running → 长忙 → idle 推一次。
    clock.at += 1_000;
    s.rows = [rowOf('s1', { running: true, updatedAt: clock.at })];
    await emit('api-session/activity', ['s1', clock.at]);
    await emit('api-session/status', ['s1', true]);
    clock.at += T.minBusyMs;
    await bridge.runNotifyTimers();
    s.rows = [rowOf('s1', { running: false, updatedAt: clock.at })];
    await emit('api-session/status', ['s1', false]);
    assert.equal(sent.length, 2, '恢复后事件边缘照旧推');
  });
});

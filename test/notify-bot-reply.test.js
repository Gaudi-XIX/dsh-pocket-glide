// 完成通知的三条跳过（用户 2026-10-30 原话：「未命名的也不通知」「Bot 只在 Bot 回复
// 用户的时候推送」；以及「未分组的会话不进行提示」——只约束完成提醒）。
//
// 三条都只约束**完成通知**这一条链路（`pollNotifyRunning` 的 fire 分支）：重试风暴
// （卡在重试）、提问（待回答）、桌面测试端点各自另有语义，本批不动。
//
// 判据：
//   ① 取不到标题的行不推（`sessionTitleOf` 四级字段全空 → 兜底「会话」）。
//   ② Bot 会话只在它这一回合真的回给用户时才推：读 `session/page`，窗口内**存在**
//      `source.kind==='user'` 的 `user/message` 才推。判据是「存在」不是「最后一条」——
//      同一回合里注入行（runtime-context / time-context / plugin:memory）可能排在用户行
//      之后，位置说明不了任何事（`lib/bridge.js:801`：「The decision is the role,
//      never the kind alone」——BOT 页删除后这条判据归桥侧 pollNotifyRunning 一路）。
//   ③ 读页失败 fail-open 照推：判不出时不静默吞通知。一次 settle 只 fire 一次
//      （`state.notified` 一旦置真永不补推），所以「延后一拍重试」在这里等于永久丢失。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBridge } from './helpers.js'

const REAL_KEY = 'SECRETKET1234567890AB'

function notifyBridgeOptions(sent, botStatePath) {
  const options = {
    settingsStore: {
      load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    }
  }
  if (botStatePath) options.botStatePath = botStatePath
  return options
}

/** Write a ds-bot roster that says `sessionId` belongs to `name`. */
async function writeRoster(sessionId, name) {
  const dir = await mkdtemp(join(tmpdir(), 'pocket-roster-'))
  const path = join(dir, 'state.json')
  await writeFile(
    path,
    JSON.stringify({ bots: { helper: { name, segments: [{ sessionId }] } } }),
    'utf8'
  )
  return { path, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

/**
 * Drive one session from busy to a settled (idle for 90 s) and collect what went
 * out. The clock is injected, because the judge settles on QUIET time, not on the
 * number of polls.
 */
async function settle(t, items, clock) {
  const tick = async () => {
    t.bridge._sessionListCache = undefined
    await t.bridge.pollNotifyRunning()
  }
  await tick() // baseline: the session is busy
  items[0].running = false
  clock.at += 30_000
  await tick() // the flip tick: the judge notes the stop but does not believe it yet
  clock.at += 91_000
  await tick() // 91 s of silence ⇒ the judge settles
}

function startWith(sent, items, clock, respond, botStatePath) {
  return startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => {
        if (pathname === '/api/session/list') return { ok: true, value: { items } }
        if (pathname === '/api/session/page') return respond ? respond() : undefined
        return undefined
      }
    },
    bridgeOptions: { ...notifyBridgeOptions(sent, botStatePath), now: () => clock.at }
  })
}

test('an untitled session settles without a push: a nameless notice is unreadable', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  // No title anywhere: not in projections.values, not at the top level.
  const items = [{ sessionId: 's1', running: true, updatedAt: clock.at }]
  const t = await startWith(sent, items, clock, () => undefined)
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 0, 'no name, no push')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (untitled)')),
      'and the skip says why',
    )
  } finally {
    await t.stop()
  }
})

test('a titled session settles with a push: the name is what makes the notice usable', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '写周报' } } }
  ]
  const t = await startWith(sent, items, clock, () => undefined)
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, 'a named session still announces itself')
    assert.ok(sent[0].includes(encodeURIComponent('写周报')))
  } finally {
    await t.stop()
  }
})

test('a Bot turn that never reached the user settles without a push', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 12, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
  ]
  // The window holds a `user/message` from another Bot (a relay), not from the
  // operator. That is the shape of Bot-to-Bot traffic, and it is not a reply to
  // the user.
  const t = await startWith(sent, items, clock, () => ({
    ok: true,
    value: {
      records: [
        { type: 'event', event: { type: 'user/message', seq: 12, data: { source: { kind: 'bot' }, content: 'ping' } } }
      ],
      hasMore: false
    }
  }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 0, 'a Bot talking to a Bot is not an answer to the user')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')),
      'and the skip says why',
    )
  } finally {
    await t.stop()
  }
})

test('a Bot turn that reached the user settles with a push', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 12, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
  ]
  // The operator's own line is in the window — even though a system injection
  // lands AFTER it (position says nothing; presence does).
  const t = await startWith(sent, items, clock, () => ({
    ok: true,
    value: {
      records: [
        { type: 'event', event: { type: 'user/message', seq: 10, data: { source: { kind: 'user' }, content: '在吗' } } },
        { type: 'event', event: { type: 'user/message', seq: 11, data: { source: { kind: 'plugin:memory' }, content: '…' } } }
      ],
      hasMore: false
    }
  }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, 'the Bot did answer the user, so the notice goes out')
    assert.ok(sent[0].includes(encodeURIComponent('Bot 接力')))
  } finally {
    await t.stop()
  }
})

test('an unreadable page is fail-open: the notice goes out rather than being swallowed', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 12, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
  ]
  // The Host cannot answer the page read. A settle fires exactly once, so
  // "retry next tick" would mean "never": the notice must go out.
  const t = await startWith(sent, items, clock, () => undefined)
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, 'judging nothing is not a reason to swallow the notice')
  } finally {
    await t.stop()
  }
})

// The two cases below go through the production shape on purpose: the Host row
// itself carries NO `botName` (lib/projections.js:76-77 — the bridge derives it
// from ds-bot's roster and writes it onto the copy it hands the page). The
// earlier cases hand-build the stamp, which is exactly how the dead branch at
// lib/bridge.js:3084 stayed green — no test ever let `pollNotifyRunning` read a
// real `session/list` answer. Here the roster file is the only place the name
// comes from.
test('a Bot row is recognised from the roster, not from the Host row', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const roster = await writeRoster('s1', 'Helper')
  const items = [
    // No botName anywhere on this row: it is a Host row, not a page copy.
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 12, values: { title: 'Bot 接力' } }
    }
  ]
  // Bot-to-Bot traffic: the only user line in the window came from another Bot.
  const t = await startWith(
    sent,
    items,
    clock,
    () => ({
      ok: true,
      value: {
        records: [
          {
            type: 'event',
            event: { type: 'user/message', seq: 12, data: { source: { kind: 'bot' }, content: 'ping' } }
          }
        ],
        hasMore: false
      }
    }),
    roster.path
  )
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 0, 'the roster says this is a Bot, so its non-reply must not push')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')),
      'and the skip says why'
    )
  } finally {
    await t.stop()
    await roster.cleanup()
  }
})

test('the same roster-stamped row still pushes when the operator is in the window', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const roster = await writeRoster('s1', 'Helper')
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { asOfSeq: 12, values: { title: 'Bot 接力' } } }
  ]
  const t = await startWith(
    sent,
    items,
    clock,
    () => ({
      ok: true,
      value: {
        records: [
          { type: 'event', event: { type: 'user/message', seq: 11, data: { source: { kind: 'user' }, content: '在吗' } } }
        ],
        hasMore: false
      }
    }),
    roster.path
  )
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, 'stamping the Bot name must not silence a real reply')
  } finally {
    await t.stop()
    await roster.cleanup()
  }
})

// ---- 第三条跳过：未分组会话不推微信完成提醒 ----
// `pollNotifyRunning` 在 fire 分支复用页面首帧同一份 membership 差集
// （landingSummary().ungrouped）：未分组的会话不推；已分组、隐藏工作区成员照推。
// 下面三例把 workspaceSnapshot / 名册钉成确定形状，走真实判定代码。
function setMembership(t, snapshot, hiddenId, clock) {
  t.bridge.workspaceSnapshot = snapshot
  t.bridge.botWorkspaceCache = { at: clock.at, id: hiddenId }
}

test('未分组会话 fire 时不推送微信完成提醒', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { values: { title: '未分组的活' } }
    }
  ]
  // s1 不在任何可见工作区的 sessionIds 里 ⇒ 差集把 s1 算作未分组。
  const snapshot = {
    items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\v', sessionIds: ['s2'] }],
    pinnedSessionIds: []
  }
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    setMembership(t, snapshot, null, clock)
    await settle(t, items, clock)
    assert.equal(noticeCalls, 0, 'sendNotice 未调用')
    assert.equal(sent.length, 0, '推送计数 0')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (ungrouped): s1')),
      '跳过日志写明原因'
    )
  } finally {
    await t.stop()
  }
})

test('已分组会话 fire 时照常推送微信完成提醒', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { values: { title: '已分组的活' } }
    }
  ]
  // s1 属于可见工作区 w1 ⇒ 不在差集里 ⇒ 照推。
  const snapshot = {
    items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\v', sessionIds: ['s1'] }],
    pinnedSessionIds: []
  }
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    setMembership(t, snapshot, null, clock)
    await settle(t, items, clock)
    assert.equal(noticeCalls, 1, 'sendNotice 调用一次')
    assert.equal(sent.length, 1, '推送计数 1')
    assert.ok(sent[0].includes(encodeURIComponent('已分组的活')))
  } finally {
    await t.stop()
  }
})

test('隐藏工作区成员 fire 时照常推送微信完成提醒', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '隐藏成员' } } },
    { sessionId: 's2', running: true, updatedAt: clock.at, projections: { values: { title: '可见成员' } } }
  ]
  // s1 属隐藏工作区 wh、s2 属可见工作区 w1。隐藏成员被 landingSummary 排除，
  // 不应被算进未分组差集 ⇒ s1 照推（s2 仍在跑，不 fire）。
  const snapshot = {
    items: [
      { workspaceId: 'w1', title: 'V', path: 'F:\\v', sessionIds: ['s2'] },
      { workspaceId: 'wh', title: 'H', path: 'F:\\h', sessionIds: ['s1'] }
    ],
    pinnedSessionIds: []
  }
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    setMembership(t, snapshot, 'wh', clock)
    await settle(t, items, clock)
    assert.equal(noticeCalls, 1, 'sendNotice 调用一次')
    assert.equal(sent.length, 1, '推送计数 1')
    assert.ok(sent[0].includes(encodeURIComponent('隐藏成员')))
  } finally {
    await t.stop()
  }
})

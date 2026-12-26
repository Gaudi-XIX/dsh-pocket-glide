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
    bridgeOptions: {
      ...notifyBridgeOptions(sent, botStatePath),
      now: () => clock.at,
      // 判据的替补来源是 Host 落盘的 workspace 目录。单测不许读这台机器上真有的那份
      // （否则断言随机器变），默认指到一个永不存在的路径；要用的例自己换成一个夹具。
      workspaceStorePath: 'X:/pocket-no-workspace-store.json'
    }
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
    // 白名单门要「归属判得出」才推：这一例测的是标题门，工作区门交给下面成员组。
    t.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\v', sessionIds: ['s1'] }],
      pinnedSessionIds: []
    }
    t.bridge.botWorkspaceCache = { at: clock.at, id: null }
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
        { type: 'event', event: { type: 'user/message', seq: 10, data: { source: { kind: 'user', rpcId: '2ae7456d-2747-40e0-8d37-0d82cdc86153', clientTimeZone: 'Asia/Shanghai' }, content: '在吗' } } },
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
          { type: 'event', event: { type: 'user/message', seq: 11, data: { source: { kind: 'user', rpcId: '2ae7456d-2747-40e0-8d37-0d82cdc86153', clientTimeZone: 'Asia/Shanghai' }, content: '在吗' } } }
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

// ---- 第三条跳过：工作区白名单（用户 2026-11-21 原话「只有 BOT 的回信，还有正工作区
// 里面的回信才推送」）----
// `pollNotifyRunning` 的 fire 分支复用页面首帧同一份 membership 材料（可见工作区卡片的
// `sessionIds`）：非 Bot 行只有「归属一个非隐藏工作区」才推——未分组、隐藏工作区（DS Bot
// 团队）的成员不推，各留一条 notify skipped 说明原因。
// 两条口径跟着页面走：① 隐藏工作区的 id 未知（ds-bot 没装、名册没热）时页面自己也不藏，
// 门也不藏；② 归属材料判不出时**照推**，不是「确定不推」——一次 settle 只 fire 一次，
// 静默吞掉一条通知比多推一条更糟。
// 归属材料的来源：先 `workspace/follow` 快照（`workspaceSnapshot`），缺位时读 Host 落盘的
// `storages/workspace.json`（`workspaceStorePath` 可注入，见 startWith）。
// workspaceSnapshot 钉成确定形状，hiddenId 用 botWorkspaceCache 直接给定（TTL 内不再探测）。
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

test('隐藏工作区成员 fire 时不推送，可见工作区成员照推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '隐藏成员' } } },
    { sessionId: 's2', running: true, updatedAt: clock.at, projections: { values: { title: '可见成员' } } }
  ]
  // s1 属隐藏工作区 wh、s2 属可见工作区 w1。白名单：wh 成员不推，w1 成员照推。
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
    // settle() 只翻 items[0]；这一例要两行都转完成，所以自己走同一套拍点。
    const tick = async () => {
      t.bridge._sessionListCache = undefined
      await t.bridge.pollNotifyRunning()
    }
    await tick()
    for (const item of items) item.running = false
    clock.at += 30_000
    await tick()
    clock.at += 91_000
    await tick()
    assert.equal(noticeCalls, 1, 'sendNotice 只给可见成员调用一次')
    assert.equal(sent.length, 1, '推送计数 1')
    assert.ok(sent[0].includes(encodeURIComponent('可见成员')))
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (hidden workspace): s1')),
      '隐藏成员的跳过日志写明原因'
    )
  } finally {
    await t.stop()
  }
})

test('隐藏工作区 id 未知时与页面同口径：可见行照推，未分组照旧不推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '可见的活' } } },
    { sessionId: 's2', running: true, updatedAt: clock.at, projections: { values: { title: '未分组的活' } } }
  ]
  // ds-bot 没装 / 名册没热 ⇒ 哪个工作区该藏判不出来。页面此时自己也不藏
  // （refreshBotWorkspaceId 的注释原话「the landing hides nothing」），所以门也不藏：
  // w1 的行照推。未分组那条与隐藏工作区无关，照旧不推。
  const snapshot = {
    items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\\\v', sessionIds: ['s1'] }],
    pinnedSessionIds: []
  }
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    setMembership(t, snapshot, null, clock)
    const tick = async () => {
      t.bridge._sessionListCache = undefined
      await t.bridge.pollNotifyRunning()
    }
    await tick()
    for (const item of items) item.running = false
    clock.at += 30_000
    await tick()
    clock.at += 91_000
    await tick()
    assert.equal(noticeCalls, 1, 'sendNotice 只给可见工作区那一行调用一次')
    assert.equal(sent.length, 1, '推送计数 1')
    assert.ok(sent[0].includes(encodeURIComponent('可见的活')))
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (ungrouped): s2')),
      '未分组那一行仍写明跳过原因'
    )
  } finally {
    await t.stop()
  }
})

test('重启后手机还没连（没有 follow 快照）时按 Host 落盘的 workspace 目录判归属', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '工作区里的活' } } },
    { sessionId: 's2', running: true, updatedAt: clock.at, projections: { values: { title: '未分组的活' } } }
  ]
  // Host 的 `workspace` 存取单元（v2）落盘形状：只有 tables.workspaces.<id>.sessionIds 承重。
  const dir = await mkdtemp(join(tmpdir(), 'pocket-ws-store-'))
  const storePath = join(dir, 'workspace.json')
  await writeFile(
    storePath,
    JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { workspaceIds: ['w1'], archivedSessionIds: [] },
      tables: { workspaces: { w1: { path: 'V', title: 'V', sessionIds: ['s1'] } } }
    }),
    'utf8'
  )
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    t.bridge.workspaceStorePath = () => storePath
    // 宿主刚重启：mux 的 carrier 只在有手机设备会话时才开，快照还是空的。
    setMembership(t, undefined, null, clock)
    const tick = async () => {
      t.bridge._sessionListCache = undefined
      await t.bridge.pollNotifyRunning()
    }
    await tick()
    for (const item of items) item.running = false
    clock.at += 30_000
    await tick()
    clock.at += 91_000
    await tick()
    assert.equal(noticeCalls, 1, '只有落盘目录认领的那一行推')
    assert.equal(sent.length, 1, '推送计数 1')
    assert.ok(sent[0].includes(encodeURIComponent('工作区里的活')))
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (ungrouped): s2')),
      '落盘目录里没有的行仍按未分组跳过'
    )
  } finally {
    await t.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('两个来源都判不出归属时照推，不是掐掉（一次 settle 只 fire 一次）', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '判不出归属的活' } } }
  ]
  // 没有 follow 快照，也没有落盘目录（startWith 的默认路径不存在）⇒ 归属判不出。
  // 这一档照推：改动前就是这个行为，一次 settle 只 fire 一次，静默吞掉比重推一条更糟。
  const t = await startWith(sent, items, clock, () => undefined)
  try {
    setMembership(t, undefined, null, clock)
    await settle(t, items, clock)
    assert.equal(sent.length, 1, '判不出归属不等于「确定不推」')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify: no workspace membership')),
      '并且日志说明这一拍没有归属材料'
    )
  } finally {
    await t.stop()
  }
})

test('快照在手但一张卡片都没认领会话时与页面同口径照推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '成员还没解析的活' } } }
  ]
  // 刚重启、成员还没解析：快照里有卡片，但每张的 sessionIds 都是空的。页面此时不做
  // 未归属过滤（`landingSummary` 的 membershipKnown），通知这一侧也不能拿空集把行掐掉。
  const snapshot = {
    items: [{ workspaceId: 'w1', title: 'V', sessionIds: [] }],
    pinnedSessionIds: []
  }
  const t = await startWith(sent, items, clock, () => undefined)
  try {
    setMembership(t, snapshot, null, clock)
    await settle(t, items, clock)
    assert.equal(sent.length, 1, '页面画着的行，手机也要收到通知')
  } finally {
    await t.stop()
  }
})


test('没被任何可见工作区认领的行不推（已归档也一样）', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { values: { title: '已分组的活' } } },
    { sessionId: 's2', running: true, updatedAt: clock.at, projections: { values: { title: '归档的散活' } } }
  ]
  // s2 不在任何工作区的 sessionIds 里：白名单里没有它，通知也不发（归档与否不是判据）。
  const snapshot = {
    items: [{ workspaceId: 'w1', title: 'V', path: 'F:\\\\v', sessionIds: ['s1'] }],
    pinnedSessionIds: [],
    archivedSessionIds: ['s2']
  }
  const t = await startWith(sent, items, clock, () => undefined)
  let noticeCalls = 0
  const origNotice = t.bridge.sendNotice.bind(t.bridge)
  t.bridge.sendNotice = async (...args) => { noticeCalls += 1; return origNotice(...args) }
  try {
    setMembership(t, snapshot, null, clock)
    const tick = async () => {
      t.bridge._sessionListCache = undefined
      await t.bridge.pollNotifyRunning()
    }
    await tick()
    for (const item of items) item.running = false
    clock.at += 30_000
    await tick()
    clock.at += 91_000
    await tick()
    assert.ok(noticeCalls === 1, '只有已分组那一行推')
    assert.equal(sent.length, 1)
    assert.ok(sent[0].includes(encodeURIComponent('已分组的活')))
    assert.ok(
      t.logs.some(({ message }) =>
        message.includes('notify skipped (archived): s2') || message.includes('notify skipped (ungrouped): s2')
      ),
      '归档/未归属行不推（归档门现在先于未分组门）'
    )
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// 回归（2026-12-23）：botTurnReachedUser 的 session/page 请求形状与 fail-open 口径。
// 旧实现 `{ ...base, ...window }` 缺 request 包裹，宿主一律回 gateway/arguments-invalid；
// 且 anyReadSuccess 在 ok 检查之前就置真，导致全部读失败时误判成 false，重启后每次都
// 记 `notify skipped (bot turn did not reach the user)`，所有 Bot 完成通知被跳过
// （D:\AgentData\dsh\data\pocket\logs\pocket.log 2026-12-23T11:45:51 起）。
// ---------------------------------------------------------------------------
test('botTurnReachedUser：session/page 请求必须带 request 包裹、首请求为整轮窗形状', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const t = await startWith(sent, [], clock, () => ({
    ok: true,
    value: {
      records: [
        { type: 'event', event: { type: 'turn/start', seq: 40, data: {} } },
        { type: 'event', event: { type: 'user/message', seq: 41, data: { source: { kind: 'user', rpcId: '2ae7456d-2747-40e0-8d37-0d82cdc86153', clientTimeZone: 'Asia/Shanghai' }, content: '在吗' } } },
        { type: 'event', event: { type: 'turn/end', seq: 50, data: { reason: { kind: 'completed' } } } }
      ],
      hasMore: false
    }
  }))
  try {
    const result = await t.bridge.botTurnReachedUser({ sessionId: 's1', projections: { asOfSeq: 50 } })
    assert.equal(result, true, '读到 user/message 返回 true')
    const pageCalls = t.harness.records.calls.filter((c) => c.url === '/api/session/page')
    assert.ok(pageCalls.length >= 1, '至少发了一次 session/page')
    const first = pageCalls[0].args
    assert.deepEqual(Object.keys(first), ['request'], 'args 只有 request 一层包裹（不再裸传 base/window）')
    const req = first.request
    assert.deepEqual(req.address, { kind: 'session', sessionId: 's1' })
    assert.equal(req.throughSeq, 50)
    assert.equal(req.maxMessages, 24, '首请求 maxMessages 用 OLDER_PAGE_MESSAGES(24)')
    assert.deepEqual(req.turnWindow, { minMessages: 1, minTurns: 1 }, '首请求是整轮窗形状')
  } finally {
    await t.stop()
  }
})

test('botTurnReachedUser：page 全部 ok:false / 抛错 / 无 records 时返回 null（fail-open，不拦）', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const t = await startWith(sent, [], clock, () => undefined)
  try {
    const item = { sessionId: 's1', projections: { asOfSeq: 50 } }
    t.bridge.invokeHarness = async () => ({ ok: false, error: 'gateway/arguments-invalid' })
    assert.equal(await t.bridge.botTurnReachedUser(item), null, 'ok:false 不算读到 → null')
    t.bridge.invokeHarness = async () => {
      throw new Error('boom')
    }
    assert.equal(await t.bridge.botTurnReachedUser(item), null, '抛错 → null')
    t.bridge.invokeHarness = async () => ({ ok: true, value: { echoed: true } })
    assert.equal(await t.bridge.botTurnReachedUser(item), null, 'ok:true 但无 records 也算没读到 → null')
  } finally {
    await t.stop()
  }
})

test('botTurnReachedUser：全部读失败时 fireCompletion 照推且不记 skipped', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    { sessionId: 's1', running: true, updatedAt: clock.at, projections: { asOfSeq: 12, values: { title: 'Bot 接力', botName: 'Helper' } } }
  ]
  const t = await startWith(sent, items, clock, () => ({ ok: false, error: 'gateway/arguments-invalid' }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, '读不出就 fail-open 照推一次')
    assert.ok(
      !t.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')),
      '不记 skipped'
    )
  } finally {
    await t.stop()
  }
})

// ---------------------------------------------------------------------------
// 2026-12-24 回归：投标会话把 `[Dispatch receipt …]` 记成 source.kind='user' 的
// user/message（真实记录 session-7b6e0de7… seq 206：rpcId=session-…@1798071869316，
// 无 clientTimeZone），旧 turnReachedUser 只看 kind 就判回用户，每次章回执都推
// 「已完成 | 投标」。程序化 controller.prompt 没有 clientTimeZone，用户输入有。
// ---------------------------------------------------------------------------
test('投标回执回合不推：source.kind===user 但无 clientTimeZone 的 Dispatch receipt', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 212, values: { title: '投标', botName: '投标' } }
    }
  ]
  const t = await startWith(sent, items, clock, () => ({
    ok: true,
    value: {
      records: [
        { type: 'event', event: { type: 'turn/start', seq: 202, data: { turn: 17 } } },
        {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 206,
            data: {
              source: { kind: 'user', rpcId: 'session-1ade3f7c-6454-4d8f-beb4-e1260796f4cb@1798071869316' },
              content: [{ type: 'text', text: '[Dispatch receipt · 目录v117·第12章 进度管控] [DISPATCH DONE]' }]
            }
          }
        },
        { type: 'event', event: { type: 'assistant/message', seq: 211, data: { message: { role: 'assistant', content: [{ type: 'text', text: '收执摘要' }] } } } },
        { type: 'event', event: { type: 'turn/end', seq: 212, data: { reason: { kind: 'completed' } } } }
      ],
      hasMore: false
    }
  }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 0, '收执应答不是回给用户，不推')
    assert.ok(
      t.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      '跳过日志写明是 Bot 回执回合'
    )
  } finally {
    await t.stop()
  }
})

test('出错（verdict 出错了）在用户可见轮次上要推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      lastError: 'boom',
      projections: { asOfSeq: 1071, values: { title: '仓库', botName: '仓库' } }
    }
  ]
  const t = await startWith(sent, items, clock, () => ({
    ok: true,
    value: {
      records: [
        {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 1065,
            data: { source: { kind: 'user', rpcId: '7dfd32d6-4c57-41e5-a8f4-614a945a1cbe', clientTimeZone: 'Asia/Shanghai' }, content: '你是不是卡住了呀？' }
          }
        },
        { type: 'event', event: { type: 'assistant/message', seq: 1070, data: { message: { role: 'assistant', content: [] } } } },
        { type: 'event', event: { type: 'turn/end', seq: 1071, data: { reason: { kind: 'error', error: { message: 'boom' } } } } }
      ],
      hasMore: false
    }
  }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 1, '用户可见的出错回合推一次')
    assert.ok(sent[0].includes(encodeURIComponent('出错了')), `verdict 是出错了：${sent[0]}`)
    assert.ok(!sent[0].includes(encodeURIComponent('已完成')), '出错不写成已完成')
  } finally {
    await t.stop()
  }
})

test('出错回合若是纯 Bot 回执也不推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 's1',
      running: true,
      updatedAt: clock.at,
      lastError: 'boom',
      projections: { asOfSeq: 50, values: { title: '投标', botName: '投标' } }
    }
  ]
  const t = await startWith(sent, items, clock, () => ({
    ok: true,
    value: {
      records: [
        {
          type: 'event',
          event: {
            type: 'user/message',
            seq: 49,
            data: { source: { kind: 'user', rpcId: 'session-1ade3f7c-6454-4d8f-beb4-e1260796f4cb@1798071869316' }, content: '[Dispatch receipt · 目录v117·第12章 进度管控] [DISPATCH DONE]' }
          }
        },
        { type: 'event', event: { type: 'turn/end', seq: 50, data: { reason: { kind: 'error' } } } }
      ],
      hasMore: false
    }
  }))
  try {
    await settle(t, items, clock)
    assert.equal(sent.length, 0, '纯 Bot 回执的出错回合不推')
    assert.ok(t.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')))
  } finally {
    await t.stop()
  }
})

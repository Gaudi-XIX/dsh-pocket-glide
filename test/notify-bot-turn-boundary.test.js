// 2026-12-24 完成通知 Bot 回合门回归（判据 .agents/docs/ui-bot-relay-notify-20261224.md §四）。
// 只判定 throughSeq 覆盖的最后一轮：逐页从新到旧找 seq 最大的 turn/start，只认它之后
// 的合格操作员输入；不再把旧页/上一轮的用户消息算进本轮。另锁 DSBOT 缺位时普通会话
// 不进入 Bot 回合门、不发 session/page。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startBridge } from './helpers.js'

const REAL_KEY = 'SECRETKET1234567890AB'
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])
const OPERATOR = Object.freeze({
  kind: 'user',
  rpcId: '2ae7456d-2747-40e0-8d37-0d82cdc86153',
  clientTimeZone: 'Asia/Shanghai'
})
const BOT_RELAY = Object.freeze({ kind: 'bot', senderName: '路由', form: 'relay' })

function notifyBridgeOptions(sent, botStatePath) {
  const options = {
    settingsStore: {
      load: () => ({ notify: { channel: 'bark', key: REAL_KEY, enabled: true } }),
      save: () => true
    },
    notifyFetchImpl: async (url) => {
      sent.push(String(url))
      return { ok: true, text: async () => '{}' }
    },
    // 单测不读本机真实工作区/DSBOT 名册；需要名册的用例显式传 botStatePath。
    workspaceStorePath: 'X:/pocket-no-workspace-store.json'
  }
  if (botStatePath) options.botStatePath = botStatePath
  return options
}

function startWith({ sent, items, clock, respond, botStatePath }) {
  return startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname, args) => {
        if (pathname === '/api/session/list') return { ok: true, value: { items } }
        if (pathname === '/api/session/page') return respond ? respond(args) : undefined
        return undefined
      }
    },
    bridgeOptions: {
      ...notifyBridgeOptions(sent, botStatePath),
      now: () => clock.at
    }
  })
}

async function settle(h, items, clock) {
  const tick = async () => {
    h.bridge._sessionListCache = undefined
    await h.bridge.pollNotifyRunning()
  }
  await tick()
  items[0].running = false
  clock.at += 30_000
  await tick()
  clock.at += 91_000
  await tick()
}

const timeOf = (seq) => 1_000_000 + seq

function userEvent(seq, source, text = '消息') {
  return {
    type: 'user/message',
    seq,
    time: timeOf(seq),
    surfaceOp: 'append',
    data: { source, content: [{ type: 'text', text }] }
  }
}

function assistantEvent(seq) {
  return {
    type: 'assistant/message',
    seq,
    time: timeOf(seq),
    surfaceOp: 'append',
    data: { message: { role: 'assistant', content: [{ type: 'text', text: '继续' }] } }
  }
}

const turnStart = (seq, turn) => ({ type: 'turn/start', seq, time: timeOf(seq), data: { turn } })
const turnEnd = (seq, turn) => ({ type: 'turn/end', seq, time: timeOf(seq), data: { turn, reason: { kind: 'completed' } } })
const toolEvent = (seq, type = 'tool/result') => ({ type, seq, time: timeOf(seq), data: {} })
const wrap = (events) => events.map((event) => ({ type: 'event', event }))

/**
 * 宿主 session/page 的分页形状（判据 §2.3）：从 throughSeq 向旧扫，遇 turn/start 时
 * 仅当计数消息与轮数都够 turnWindow 才切在轮起点；计数只算 append 的 user/assistant
 * 消息，达到 maxMessages 立即切在触发计数的那条。回包是连续事件流 {type:'event',event}。
 */
function hostPaginate(events, request) {
  const { throughSeq, beforeSeq, maxMessages, turnWindow } = request
  const eligible = events.filter(
    (event) => event.seq <= throughSeq && (beforeSeq === undefined || event.seq < beforeSeq)
  )
  let cut = 0
  let count = 0
  let turns = 0
  let cutSet = false
  for (let i = eligible.length - 1; i >= 0; i--) {
    const event = eligible[i]
    if (event.type === 'turn/start') {
      turns += 1
      if (
        turnWindow &&
        count >= (turnWindow.minMessages ?? 0) &&
        turns >= (turnWindow.minTurns ?? 1)
      ) {
        cut = i
        cutSet = true
        break
      }
    }
    if (MESSAGE_TYPES.has(event.type) && event.surfaceOp === 'append') {
      count += 1
      if (count >= maxMessages) {
        cut = i
        cutSet = true
        break
      }
    }
  }
  if (!cutSet) cut = 0
  return {
    ok: true,
    value: { records: wrap(eligible.slice(cut)), hasMore: cut > 0 }
  }
}

function twoTurnEvents({ currentMessages = 32, operatorInCurrent = false, currentStartSeq = 100 } = {}) {
  const events = [
    turnStart(10, 1),
    userEvent(12, OPERATOR, '上一轮的操作员消息'),
    assistantEvent(13),
    turnEnd(14, 1)
  ]
  let seq = currentStartSeq
  events.push(turnStart(seq++, 2))
  events.push(
    operatorInCurrent
      ? userEvent(seq++, OPERATOR, '本轮的操作员消息')
      : userEvent(seq++, BOT_RELAY, '[Work #W170 from 路由 · reply closes work; call ask_if blocked]')
  )
  for (let i = 1; i < currentMessages; i++) events.push(assistantEvent(seq++))
  events.push(turnEnd(seq, 2))
  return { events, throughSeq: seq }
}

function botRow(throughSeq, clock, title = '运维') {
  return {
    sessionId: 's1',
    running: true,
    updatedAt: clock.at,
    projections: { asOfSeq: throughSeq, values: { title, botName: title } }
  }
}

function recordingResponder(events, pageRequests) {
  return (args) => {
    const req = args?.request
    pageRequests.push(JSON.parse(JSON.stringify(req)))
    return hostPaginate(events, req)
  }
}

const pageEvents = (page) => page.value.records.map((entry) => entry.event)

test('跨页核心：第二页同时含上一轮操作员消息与本轮 turn/start，纯 BOT 轮返回 false 且不推', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const pageRequests = []
  const { events, throughSeq } = twoTurnEvents({ currentMessages: 32, operatorInCurrent: false })
  const items = [botRow(throughSeq, clock)]
  const h = await startWith({
    sent,
    items,
    clock,
    respond: recordingResponder(events, pageRequests)
  })
  try {
    const item = { sessionId: 's1', projections: { asOfSeq: throughSeq } }
    const result = await h.bridge.botTurnReachedUser(item)
    assert.equal(result, false, '上一轮操作员消息是旧页越界记录，不得判本轮回给用户')
    assert.equal(pageRequests.length, 2, '首请求在本轮中途截断，第二页才翻到本轮起点')
    assert.deepEqual(pageRequests[0], {
      address: { kind: 'session', sessionId: 's1' },
      throughSeq,
      maxMessages: 24,
      turnWindow: { minMessages: 1, minTurns: 1 }
    })
    assert.deepEqual(pageRequests[1], {
      address: { kind: 'session', sessionId: 's1' },
      throughSeq,
      maxMessages: 24,
      beforeSeq: 109
    })

    const first = pageEvents(hostPaginate(events, pageRequests[0]))
    const second = pageEvents(hostPaginate(events, pageRequests[1]))
    assert.equal(first.some((event) => event.type === 'turn/start'), false, '首请求页内无 turn/start')
    assert.equal(first.filter((event) => MESSAGE_TYPES.has(event.type)).length, 24, '首请求在 24 条消息处截断')
    const oldOperator = second.findIndex((event) => event.seq === 12)
    const currentStart = second.findIndex((event) => event.type === 'turn/start' && event.seq === 100)
    assert.ok(oldOperator >= 0, '第二页含上一轮操作员消息 seq 12')
    assert.ok(currentStart > oldOperator, '第二页的上一轮消息位于本轮 turn/start 之前')
    assert.ok(
      second.some((event) => event.seq === 101 && event.data?.source?.kind === 'bot'),
      '第二页也含本轮 BOT 触发'
    )

    pageRequests.length = 0
    await settle(h, items, clock)
    assert.equal(sent.length, 0, '纯 BOT 轮不发送完成推送')
    assert.equal(pageRequests.length, 2, 'settle 路径同样翻两页后收口')
    assert.ok(
      h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      '记录 Bot 回合未回给用户的跳过日志'
    )
  } finally {
    await h.stop()
  }
})

test('跨页同形状真人回合：本轮 turn/start 后的操作员输入在第二页命中，返回 true 且照推一次', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const pageRequests = []
  const { events, throughSeq } = twoTurnEvents({ currentMessages: 32, operatorInCurrent: true })
  const items = [botRow(throughSeq, clock, 'Helper')]
  const h = await startWith({
    sent,
    items,
    clock,
    respond: recordingResponder(events, pageRequests)
  })
  try {
    const item = { sessionId: 's1', projections: { asOfSeq: throughSeq } }
    assert.equal(await h.bridge.botTurnReachedUser(item), true)
    assert.equal(pageRequests.length, 2, '首请求未含本轮操作员行，第二页进入边界后才命中')
    const first = pageEvents(hostPaginate(events, pageRequests[0]))
    assert.equal(first.some((event) => event.data?.source?.kind === 'user'), false)
    const second = pageEvents(hostPaginate(events, pageRequests[1]))
    const boundary = second.findIndex((event) => event.type === 'turn/start' && event.seq === 100)
    const operator = second.findIndex(
      (event, index) =>
        index > boundary && event.type === 'user/message' && event.data?.source?.kind === 'user'
    )
    assert.ok(boundary >= 0 && operator > boundary, '合格输入确在本轮 turn/start 之后')

    pageRequests.length = 0
    await settle(h, items, clock)
    assert.equal(sent.length, 1, '真人触发回合照发一次完成推送')
    assert.ok(sent[0].includes(encodeURIComponent('Helper')))
    assert.ok(sent[0].includes(encodeURIComponent('已完成')))
    assert.ok(
      !h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')),
      '不得误记 skipped'
    )
  } finally {
    await h.stop()
  }
})

test('同页跨边界：单页含上一轮操作员消息与本轮起点，纯 BOT 轮只认边界之后并返回 false', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const events = [
    turnStart(10, 1),
    userEvent(12, OPERATOR, '上一轮的操作员消息'),
    turnEnd(14, 1),
    turnStart(20, 2),
    userEvent(21, BOT_RELAY, '[Dispatch receipt]'),
    { ...userEvent(22, { kind: 'user', clientTimeZone: '   ' }, '无有效时区的注入'), surfaceOp: 'append' },
    assistantEvent(23),
    turnEnd(30, 2)
  ]
  const h = await startWith({
    sent,
    items: [],
    clock,
    respond: () => ({ ok: true, value: { records: wrap(events), hasMore: false } })
  })
  try {
    const result = await h.bridge.botTurnReachedUser({ sessionId: 's1', projections: { asOfSeq: 30 } })
    assert.equal(result, false, '边界之前的上一轮操作员消息不得计入')
  } finally {
    await h.stop()
  }
})

test('同页跨边界：本轮 turn/start 后另有合格操作员输入则返回 true', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const events = [
    turnStart(10, 1),
    userEvent(12, OPERATOR, '上一轮的操作员消息'),
    turnEnd(14, 1),
    turnStart(20, 2),
    userEvent(21, BOT_RELAY, '[Work #W170 from 路由]'),
    userEvent(22, OPERATOR, '本轮的操作员消息'),
    assistantEvent(23),
    turnEnd(30, 2)
  ]
  const h = await startWith({
    sent,
    items: [],
    clock,
    respond: () => ({ ok: true, value: { records: wrap(events), hasMore: false } })
  })
  try {
    const result = await h.bridge.botTurnReachedUser({ sessionId: 's1', projections: { asOfSeq: 30 } })
    assert.equal(result, true, '边界之后的合格操作员消息是本轮回给用户的证据')
  } finally {
    await h.stop()
  }
})

test('超长纯 BOT 轮（220 条 append 消息）：越过旧 8 页上限仍返回 false，不推', async (ctx) => {
  const sent = []
  const clock = { at: 1_000_000 }
  const pageRequests = []
  const { events, throughSeq } = twoTurnEvents({
    currentMessages: 220,
    operatorInCurrent: false,
    currentStartSeq: 1000
  })
  const items = [botRow(throughSeq, clock)]
  const h = await startWith({
    sent,
    items,
    clock,
    respond: recordingResponder(events, pageRequests)
  })
  try {
    const item = { sessionId: 's1', projections: { asOfSeq: throughSeq } }
    const startedAt = performance.now()
    const result = await h.bridge.botTurnReachedUser(item)
    const elapsedMs = performance.now() - startedAt
    const directPages = pageRequests.length
    ctx.diagnostic(`超长纯 BOT 假桥直读：session/page=${directPages} 页，耗时 ${elapsedMs.toFixed(1)} ms`)
    assert.equal(result, false, '不是 null：超过旧 8 页也不得 fail-open')
    assert.ok(directPages > 8, `须翻过旧 8 页上限，实际 ${directPages} 页`)
    for (const req of pageRequests.slice(1)) {
      assert.equal(req.address.kind, 'session')
      assert.equal(req.maxMessages, 24)
      assert.equal(req.turnWindow, undefined, '后续请求不带 turnWindow')
      assert.equal(typeof req.beforeSeq, 'number')
    }
    for (let i = 2; i < pageRequests.length; i++) {
      assert.ok(pageRequests[i].beforeSeq < pageRequests[i - 1].beforeSeq, '游标严格向前')
    }

    pageRequests.length = 0
    await settle(h, items, clock)
    assert.equal(sent.length, 0, '超长纯 BOT 轮不推')
    assert.ok(
      h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      '超长纯 BOT 轮记 skipped'
    )
  } finally {
    await h.stop()
  }
})

test('超长真人触发轮（220 条 append 消息）：旧上限之外命中操作员输入，返回 true 且照推一次', async (ctx) => {
  const sent = []
  const clock = { at: 1_000_000 }
  const pageRequests = []
  const { events, throughSeq } = twoTurnEvents({
    currentMessages: 220,
    operatorInCurrent: true,
    currentStartSeq: 1000
  })
  const items = [botRow(throughSeq, clock, 'Helper')]
  const h = await startWith({
    sent,
    items,
    clock,
    respond: recordingResponder(events, pageRequests)
  })
  try {
    const item = { sessionId: 's1', projections: { asOfSeq: throughSeq } }
    const startedAt = performance.now()
    const result = await h.bridge.botTurnReachedUser(item)
    const elapsedMs = performance.now() - startedAt
    const directPages = pageRequests.length
    ctx.diagnostic(`超长真人假桥直读：session/page=${directPages} 页，耗时 ${elapsedMs.toFixed(1)} ms`)
    assert.equal(result, true)
    assert.ok(directPages > 8)
    assert.ok(
      pageRequests.every((req, index) =>
        index === 0 ? req.turnWindow !== undefined : req.turnWindow === undefined && typeof req.beforeSeq === 'number'
      ),
      '首请求整轮窗、后续请求 beforeSeq 游标'
    )

    pageRequests.length = 0
    await settle(h, items, clock)
    assert.equal(sent.length, 1, '超长真人触发轮照推一次')
    assert.ok(sent[0].includes(encodeURIComponent('Helper')))
    assert.ok(sent[0].includes(encodeURIComponent('已完成')))
  } finally {
    await h.stop()
  }
})

test('零消息轮：本轮只有 turn/start…turn/end 与工具事件，上一轮操作员消息不计，返回 false', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const pageRequests = []
  const events = [
    turnStart(10, 1),
    userEvent(12, OPERATOR, '上一轮的操作员消息'),
    turnEnd(14, 1),
    turnStart(20, 2),
    toolEvent(21, 'tool/start'),
    toolEvent(22, 'tool/result'),
    toolEvent(23, 'step/start'),
    turnEnd(30, 2)
  ]
  const h = await startWith({
    sent,
    items: [],
    clock,
    respond: recordingResponder(events, pageRequests)
  })
  try {
    const result = await h.bridge.botTurnReachedUser({ sessionId: 's1', projections: { asOfSeq: 30 } })
    assert.equal(result, false, '零 append 消息的本轮不得借上一轮操作员消息放行')
    const records = pageEvents(hostPaginate(events, pageRequests[0]))
    assert.ok(records.some((event) => event.seq === 12), '宿主整轮窗未截到零消息轮起点时会把上一轮带入同页')
    assert.ok(records.some((event) => event.type === 'turn/start' && event.seq === 20))
    assert.equal(
      records.filter((event) => event.seq > 20 && event.seq <= 30 && MESSAGE_TYPES.has(event.type)).length,
      0,
      '本轮确实没有任何 append 消息'
    )
  } finally {
    await h.stop()
  }
})

test('fail-open：ok:false、抛错、无 records、records 为空数组均返回 null，fireCompletion 照推且不记 skipped', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const h = await startWith({ sent, items: [], clock })
  try {
    const item = {
      sessionId: 's1',
      projections: { asOfSeq: 50, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
    const cases = [
      { name: 'ok:false', reply: () => ({ ok: false, error: 'gateway/arguments-invalid' }) },
      { name: '抛错', reply: () => { throw new Error('boom') } },
      { name: '无 records', reply: () => ({ ok: true, value: { echoed: true } }) },
      { name: 'records: []', reply: () => ({ ok: true, value: { records: [], hasMore: false } }) }
    ]
    for (const c of cases) {
      let calls = 0
      h.bridge.invokeHarness = async () => {
        calls += 1
        return c.reply()
      }
      assert.equal(await h.bridge.botTurnReachedUser(item), null, `${c.name} → null，不得判 false`)
      assert.equal(calls, 1, `${c.name} 首请求返回即收口`)

      calls = 0
      const before = sent.length
      const delivered = await h.bridge.fireCompletion('s1', item, { wsGate: {} })
      assert.equal(delivered, true, `${c.name}：fireCompletion fail-open 照推`)
      assert.equal(calls, 1)
      assert.equal(sent.length, before + 1, `${c.name}：真实发出一次通知请求`)
    }
    assert.ok(
      !h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      'fail-open 不记 skipped'
    )
  } finally {
    await h.stop()
  }
})

test('fail-open：游标不前进立即返回 null（不耗尽固定次数），fireCompletion 照推且不记 skipped', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const h = await startWith({ sent, items: [], clock })
  try {
    const item = {
      sessionId: 's1',
      projections: { asOfSeq: 123, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
    // 24 条工具事件（不是 24 条计数消息），没有 turn/start、没有合格用户消息。
    const pageRecords = Array.from({ length: 24 }, (_, i) => ({
      type: 'event',
      event: toolEvent(100 + i)
    }))
    let calls = 0
    h.bridge.invokeHarness = async () => {
      calls += 1
      return { ok: true, value: { records: pageRecords, hasMore: true } }
    }
    assert.equal(await h.bridge.botTurnReachedUser(item), null)
    assert.equal(calls, 2, '第二页最早 seq 仍为 100，不小于上一游标 100 → 立即按读取失败停')

    calls = 0
    const delivered = await h.bridge.fireCompletion('s1', item, { wsGate: {} })
    assert.equal(delivered, true)
    assert.equal(calls, 2, 'fireCompletion 同样在第二次读后收口')
    assert.equal(sent.length, 1)
    assert.ok(
      !h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      '游标不前进属于 fail-open，不记 skipped'
    )
  } finally {
    await h.stop()
  }
})

test('fail-open：多页中途某页读失败/空页/游标不前进，不凭已读部分下结论且照推不记 skipped', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const h = await startWith({ sent, items: [], clock })
  try {
    const item = {
      sessionId: 's1',
      projections: { asOfSeq: 200, values: { title: 'Bot 接力', botName: 'Helper' } }
    }
    // 首页 24 条 assistant 消息，本轮尚未到 turn/start，也无合格用户输入。
    const firstPageRecords = wrap(
      Array.from({ length: 24 }, (_, i) => assistantEvent(100 + i))
    )
    const cases = [
      { name: '第二页 ok:false', reply: () => ({ ok: false, error: 'gateway/unavailable' }) },
      { name: '第二页抛错', reply: () => { throw new Error('boom') } },
      { name: '第二页无 records', reply: () => ({ ok: true, value: { echoed: true } }) },
      { name: '第二页 records: []', reply: () => ({ ok: true, value: { records: [], hasMore: false } }) },
      {
        name: '第二页游标不前进',
        reply: () => ({ ok: true, value: { records: firstPageRecords, hasMore: true } })
      }
    ]
    for (const c of cases) {
      let calls = 0
      h.bridge.invokeHarness = async () => {
        calls += 1
        if (calls === 1) {
          return { ok: true, value: { records: firstPageRecords, hasMore: true } }
        }
        return c.reply()
      }
      assert.equal(await h.bridge.botTurnReachedUser(item), null, `${c.name} → null`)
      assert.equal(calls, 2, `${c.name} 不继续重试也不返回 false`)

      calls = 0
      const before = sent.length
      const delivered = await h.bridge.fireCompletion('s1', item, { wsGate: {} })
      assert.equal(delivered, true, `${c.name}：照推`)
      assert.equal(calls, 2)
      assert.equal(sent.length, before + 1)
    }
    assert.ok(
      !h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user): s1')),
      '多页中途失败不记 skipped'
    )
  } finally {
    await h.stop()
  }
})

test('DSBOT 缺位：无 botName 的普通会话照推一次，不调用 botTurnReachedUser、无 session/page、不报错', async () => {
  const sent = []
  const clock = { at: 1_000_000 }
  const items = [
    {
      sessionId: 'plain-1',
      running: true,
      updatedAt: clock.at,
      projections: { asOfSeq: 77, values: { title: '普通会话' } }
    }
  ]
  const h = await startWith({
    sent,
    items,
    clock,
    respond: () => undefined,
    botStatePath: 'X:/pocket-no-dsbot-state.json'
  })
  try {
    h.bridge.workspaceSnapshot = {
      items: [{ workspaceId: 'w1', title: 'V', path: 'F:/v', sessionIds: ['plain-1'] }],
      pinnedSessionIds: []
    }
    h.bridge.botWorkspaceCache = { at: clock.at, id: null }
    const original = h.bridge.botTurnReachedUser.bind(h.bridge)
    let botGateCalls = 0
    h.bridge.botTurnReachedUser = async (...args) => {
      botGateCalls += 1
      return original(...args)
    }
    h.harness.records.calls.length = 0

    await settle(h, items, clock)
    assert.equal(sent.length, 1, '无 botName 的普通会话完成通知照推一次')
    assert.ok(sent[0].includes(encodeURIComponent('普通会话')))
    assert.ok(sent[0].includes(encodeURIComponent('已完成')))
    assert.equal(botGateCalls, 0, 'Bot 专属门不被调用')
    assert.equal(
      h.harness.records.calls.filter((call) => call.url === '/api/session/page').length,
      0,
      '普通会话不产生任何额外 session/page 请求'
    )
    assert.ok(
      !h.logs.some(({ message }) => message.includes('notify skipped (bot turn did not reach the user)')),
      '不进入 Bot 回合门，也不记该跳过日志'
    )
    const failures = h.logs.filter(
      ({ level, message }) =>
        level === 'error' ||
        (level === 'warn' && /session\/page|botTurnReachedUser|notify dropped|harness rejected|harness transport failed/.test(message))
    )
    assert.deepEqual(failures, [], '不报错')
  } finally {
    await h.stop()
  }
})

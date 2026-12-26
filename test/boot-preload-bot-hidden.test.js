// apply stage regression test for change fix-pocket-preload-bot-sessions.
// 用真实导出的 bootPreloadIds / botStage / unclaimedSessionIds，不复制 repro 的逻辑快照。
// 变异入口：把下面的 STAMPS_MODE 从 'boot' 临时改成 'empty'，
// “BOT session in hidden set enters preload via boot team timestamps” 必须转红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'
import {
  bootPreloadIds,
  botStage,
  unclaimedSessionIds,
  countVisibleMessageUnits,
  renderMobilePage,
} from '../lib/pages.js'

const STAMPS_MODE = 'boot'
const NOW = 1795579000000
const DAY = 24 * 60 * 60 * 1000
const RESEARCH_ID = 'session-b91ea967-9209-4d79-8ba5-d417db093796'
const LABELS = { bot: '', rooms: '', tagMain: '', tagNoModel: '' }
const FRESH_BOT_IDS = [
  'session-bot-1',
  'session-bot-2',
  'session-bot-3',
  'session-bot-4',
  'session-bot-5',
  'session-bot-6',
]
const ALL_BOT_IDS = [...FRESH_BOT_IDS, RESEARCH_ID]
const boot = {
  team: {
    bots: [
      ...FRESH_BOT_IDS.map((sessionId, i) => ({
        id: 'bot-' + (i + 1),
        sessionId,
        name: 'Bot ' + (i + 1),
        updatedAt: NOW - (i + 1) * 60000,
      })),
      { id: 'bot-research', sessionId: RESEARCH_ID, name: 'Research', updatedAt: NOW - 3 * DAY },
    ],
    rooms: [],
    mainBotIds: ['bot-1'],
  },
  ws: {
    items: [{ workspaceId: 'ws-1', sessionIds: ['session-normal-1'] }],
    hiddenSessionIds: [...ALL_BOT_IDS],
    archivedSessionIds: [],
  },
  sess: {
    items: [{ sessionId: 'session-normal-1', updatedAt: NOW - 1000, projections: { asOfSeq: 1 } }],
  },
}
const rpcBots = { value: { bots: ALL_BOT_IDS.map((sessionId) => ({ sessionId, updatedAt: 0 })) } }

function readArray(value) {
  return Array.isArray(value) ? value : []
}

function zonesOf(team) {
  return botStage(team, [], LABELS).reduce((zones, card) => {
    zones[card.botSection] = readArray(card.sessionIds)
    return zones
  }, { bot: [], room: [] })
}

function bootstrapScenario() {
  const teamBots = readArray(boot.team && boot.team.bots)
  const hiddenIds = readArray(boot.ws && boot.ws.hiddenSessionIds)
  const zones = zonesOf(boot.team)
  const teamSessionIds = [...zones.bot, ...zones.room]
  const stamps = new Map()
  for (const bot of teamBots) {
    if (bot && typeof bot.sessionId === 'string') stamps.set(bot.sessionId, bot.updatedAt)
  }
  // 这个用例钉的是「session.list 被剥离后只剩空行集」那一半根因：
  // BOT 行不在 rows 里，唯一时间源只能是 boot.team.bots[].updatedAt。
  const rows = readArray(boot.sess && boot.sess.items)
    .filter((row) => row && !teamSessionIds.includes(row.sessionId))
    .map((row) => ({ ...row }))
  const subagentId = 'session-subagent-must-stay-out'
  rows.push({ sessionId: subagentId, updatedAt: NOW - 1000, origin: 'subagent' })
  zones.bot.push(subagentId)
  teamSessionIds.push(subagentId)
  stamps.set(subagentId, NOW - 1000)
  const botUpdatedAtById = STAMPS_MODE === 'empty' ? {} : stamps
  const ungroupedIds = unclaimedSessionIds(
    rows,
    readArray(boot.ws && boot.ws.items),
    hiddenIds,
    readArray(boot.ws && boot.ws.archivedSessionIds)
  )
  const input = {
    rows,
    pinnedIds: [],
    zones,
    ungroupedIds,
    hiddenIds,
    now: NOW,
    windowMs: DAY,
    cap: 10,
    teamSessionIds,
    botUpdatedAtById,
  }
  const rowsSnapshot = JSON.stringify(rows)
  const ids = bootPreloadIds(input)
  return { ids, input, rows, rowsSnapshot, teamBots, hiddenIds, teamSessionIds, botUpdatedAtById, subagentId }
}

test('BOT session in hidden set enters preload via boot team timestamps', () => {
  const rpcStampValues = readArray(rpcBots && rpcBots.value && rpcBots.value.bots).map((b) => b && b.updatedAt)
  assert.ok(rpcStampValues.length >= 7, 'fixture 里 RPC bot.team 必须含全部 7 个 BOT')
  assert.ok(rpcStampValues.every((v) => v === 0), 'RPC bot.team 的 updatedAt 恒 0，不能作时间源')

  const s = bootstrapScenario()
  const fixtureBotIds = s.teamBots.filter((b) => b && b.sessionId).map((b) => b.sessionId)
  assert.equal(fixtureBotIds.length, 7, 'fixture 含 7 个 BOT（1 主 + 6 其他）')
  assert.equal(new Set(s.hiddenIds).size, s.hiddenIds.length, 'hidden ids 去重后仍覆盖 7 BOT')
  for (const id of fixtureBotIds) {
    assert.ok(s.hiddenIds.includes(id), `${id} 在 hidden 集合中`)
    assert.ok(s.teamSessionIds.includes(id), `${id} 经 teamSessionIds 白名单传入`)
    assert.equal(s.rows.some((row) => row.sessionId === id), false, `${id} 已从 session.list 行集剥离`)
  }

  const freshBotIds = s.teamBots
    .filter((b) => b && b.sessionId && typeof b.updatedAt === 'number' && b.updatedAt >= NOW - DAY)
    .map((b) => b.sessionId)
  assert.equal(freshBotIds.length, 6, '6 个 24h 内 BOT（调研超窗）')
  for (const id of freshBotIds) assert.ok(s.ids.includes(id), `${id} 仅靠 boot team 时间戳进入预载`)
  assert.ok(!s.ids.includes(RESEARCH_ID), '调研 BOT 超 24h，按判据 4 不进')
  assert.ok(!s.ids.includes(s.subagentId), 'origin=subagent 的行即使有真实戳也不进')
  assert.equal(JSON.stringify(s.rows), s.rowsSnapshot, '预载不得向 sess.items 塞假 BOT 行')
  assert.equal(s.rows.some((row) => fixtureBotIds.includes(row.sessionId)), false, '落地行集仍不含 BOT 行')
})

test('24h 门与 cap 语义不变：调研超窗不进，BOT 不占 cap，room 不超 cap', () => {
  const s = bootstrapScenario()
  assert.ok(!s.ids.includes(RESEARCH_ID), '调研 id 固定排除')
  const normalZones = zonesOf(boot.team)
  const botIds = s.teamBots.map((b) => b && b.sessionId).filter(Boolean)
  const botIdsInZone = readArray(normalZones.bot)
  const roomIds = readArray(normalZones.room)
  const freshBot = botIdsInZone.filter((id) => {
    const b = s.teamBots.find((x) => x.sessionId === id)
    return b && b.updatedAt >= NOW - DAY
  })
  const freshRoom = roomIds.filter((id) => {
    const b = s.teamBots.find((x) => x.sessionId === id)
    return b && b.updatedAt >= NOW - DAY
  })
  for (const id of freshBot) assert.ok(s.ids.includes(id), 'BOT 区不占 cap')
  assert.ok(freshRoom.length <= 10, 'room 不超过 cap=10')
  assert.ok(s.ids.filter((id) => freshRoom.includes(id)).length <= 10, '实际 room 入选不超 cap')
})

function lineAt(html, marker, stopAtNewline = true) {
  const start = html.indexOf(marker)
  assert.ok(start >= 0, `generated page script missing marker: ${marker}`)
  const end = stopAtNewline ? html.indexOf('\n', start) : html.length
  return html.slice(start, end < 0 ? html.length : end)
}

test('判据 8：预载尾巴进 paintInstantSession 读取的 tailCache 同一 key 与形状，首屏可画且不自动拉 earlier', () => {
  const html = renderMobilePage({ locale: 'zh', boot: null })
  assert.ok(html.includes('if(b.tails)applyBootTails(b.tails)'), 'embedded 文档到达时 applyBootData 把尾巴写进 tailCache（统一形状，不再靠尾巴腿）')
  assert.ok(html.includes('let jd=tailCache.get(activeSession)'), 'paintInstantSession 读同一个 tailCache')
  assert.ok(html.includes('const poolHit=!!(tv&&tv.filled&&Array.isArray(tv.pack)&&tv.pack.length);'),
    'a filled one-screen pack is the pool hit — no fillTail, no earlier pull')

  const extractTailSource = lineAt(html, 'function extractTail(events)')
  const tailPackSource = lineAt(html, 'function tailPack(events)')
  const applyBootTailsSource = lineAt(html, 'function applyBootTails(tails)')
  // absorbTail 在源码里跨多行；按花括号配对取完整函数，不能只切到行尾。
  const fnAt = (source, marker) => { const s = source.indexOf(marker); assert.ok(s >= 0, 'missing ' + marker); let d = 0; for (let i = source.indexOf('{', s); i < source.length; i += 1) { if (source[i] === '{') d += 1; else if (source[i] === '}') { d -= 1; if (d === 0) return source.slice(s, i + 1) } } throw new Error('unbalanced ' + marker) }
  const absorbTailSource = fnAt(html, 'function absorbTail(id,hit)')
  const paintStart = html.indexOf('function paintInstantSession(){')
  assert.ok(paintStart >= 0, 'generated page script missing paintInstantSession')
  const paintEnd = html.indexOf('return false}', paintStart)
  assert.ok(paintEnd >= 0, 'generated page script missing paintInstantSession tail')
  const paintSource = html.slice(paintStart, paintEnd + 'return false}'.length)

  const id = 'session-1dfc37ec-2472-4e2e-88f6-34e3ddde8081'
  const events = [
    { event: { type: 'user/message', time: NOW - 10000, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '上线了吗' }] } } } },
    { event: { type: 'assistant/message', time: NOW - 5000, data: { message: { content: [{ type: 'text', text: '在' }] } } } },
  ]
  const drawable = countVisibleMessageUnits({ [id]: { events } })
  assert.equal(drawable, 2, 'fixture 形状的可画行数由真实 visibleMessages 算出')
  const harness = new Function('events', 'id', 'drawable', 'now', `
    const STREAM_EVENTS_CAP = 2000
    const TAIL_TEXT_LIMIT = 240
    const TAIL_PACK_MAX = 12
    const TAIL_CACHE_MAX = 64
    const trimTo = (pack) => pack
    const tailCache = new Map()
    const tailArmedAt = {}
    const tailReadyAt = {}
    const tailFailed = {}
    const tailSettled = {}
    const tailCover = new Set()
    const sessionSummaries = []
    const sessionCache = new Map()
    const noteSessionMessageAt = () => {}
    const saveTailBase = () => {}
    const evictSessionCache = () => {}
    let activeSession = id
    let streamEvents = []
    let olderEvents = []
    let olderExhausted = false
    let olderHasMore = false
    let streamTrimmed = false
    let earlierCursor = null
    let earlierDone = false
    let streamProjections = {}
    let painted = null
    function contentBlocks(content) {
      return (Array.isArray(content) ? content : []).flatMap((block) => (
        block && block.type === 'text' && block.text ? [{ kind: 'text', text: block.text }] : []
      ))
    }
    function eventSeq(entry) {
      const e = entry && (entry.event || entry)
      return typeof e?.seq === 'number' ? e.seq : -1
    }
    function mergeEntries(rows) { return Array.isArray(rows) ? rows.slice() : [] }
    function windowEvents() { return streamEvents }
    function paintInstantHistory(rows) { painted = rows }
    ${extractTailSource}
    ${tailPackSource}
    ${absorbTailSource}
    ${applyBootTailsSource}
    ${paintSource}
    applyBootTails({ [id]: { updatedAt: now, events, hasMore: true } })
    const hit = tailCache.get(id)
    const ok = paintInstantSession()
    return {
      ok,
      key: hit && id,
      filled: hit && hit.filled === true,
      packLength: hit && Array.isArray(hit.pack) ? hit.pack.length : 0,
      paintedRows: Array.isArray(painted) ? painted.length : 0,
      sessionCached: sessionCache.has(id),
    }
  `)
  const { ok, filled, packLength, paintedRows, sessionCached } = harness(events, id, drawable, NOW)
  assert.equal(ok, true, 'paintInstantSession 首帧命中预载尾巴')
  assert.equal(filled, true, '预载条目带 filled=true，openSession 不再 fillTail')
  assert.equal(packLength, 2, 'tailCache 的 pack 形状是真实 event 数组')
  assert.equal(paintedRows, packLength, '首屏把 tailCache.pack 的事件整批画入，不自动补拉更早')
  assert.equal(sessionCached, false, '首屏只从 tailCache 一屏包画，整包 sessionCache 已退场不写回')
})

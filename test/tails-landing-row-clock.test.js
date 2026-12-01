// card9 尾巴落地 · 行钟与未读态收卡同步
// 钉两条行为终点：
//   1) 收遮罩前，可见行 time 文本与未读态从 sessionSummaries 当前值刷新（ovPendingSettle）；
//   2) boot 那趟 tailCover 空集（vacuous 就绪）时，收卡前先 await 一次 requestVisibleTails
//      （复用同一在飞 Promise，rpc 至多 1 次额外），await 后再判一次闸。
// 全部断言读 lib/pages.js 渲染出的真身函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function extractArrow(source, name) {
  const start = source.indexOf(`const ${name}=`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return `${source.slice(start, i + 1)};`
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

const userMsg = (text, time, seq) => ({
  event: { type: 'user/message', seq, time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } } },
})

function makeRow(id) {
  const timeText = { nodeType: 3, nodeValue: 'OLD ·' }
  const state = { unread: false }
  const timeEl = { firstChild: timeText }
  const row = {
    getAttribute: () => id,
    querySelector: (sel) => (sel === 'time' ? timeEl : null),
    classList: { contains: (c) => (c === 'is-unread' ? state.unread : false) },
  }
  return { id, row, timeEl, timeText, state }
}

function sandbox({ rows, qp = true, tails = {}, withRowQueryAll = true } = {}) {
  const rowList = rows.map(([id]) => makeRow(id))
  const byId = new Map(rowList.map((r) => [r.id, r]))
  const doc = {
    querySelector: (sel) => {
      const m = /data-id="([^"]+)"/.exec(sel)
      if (!m) return null
      const hit = byId.get(m[1])
      if (!hit) return null
      return / time$/.test(sel) ? hit.timeEl : hit.row
    },
    querySelectorAll: (sel) => (sel === '#workspaces .task-row[data-id]' ? rowList.map((r) => r.row) : []),
  }
  if (!withRowQueryAll) delete doc.querySelectorAll
  const host = { querySelectorAll: (sel) => (sel === '.task-row[data-id]' ? rowList.map((r) => r.row) : []) }
  const store = new Map()
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  const sessionSummaries = rows.map(([id, updatedAt, seq]) => ({
    sessionId: id,
    updatedAt,
    projections: { asOfSeq: seq },
    lastMessageAt: updatedAt,
  }))
  const stats = { rpcCount: 0 }
  const rpc = async () => {
    stats.rpcCount += 1
    return { tails: typeof tails === 'function' ? tails() : tails }
  }
  const rerenders = { n: 0 }
  const body = [
    'const TAIL_CACHE_MAX=64',
    'const TAIL_TEXT_LIMIT=160',
    'const TAIL_PACK_MAX=8',
    'const TAIL_RETRY_MAX=3',
    'const TAIL_BATCH_MAX=10',
    'const TAIL_ROUNDS_MAX=6',
    'const TAIL_REQUEUE_MAX=4',
    'const TAIL_BASE_MAX=12',
    "const TAIL_BASE_KEY='dsh_pocket_tail_base'",
    "const LAST_MESSAGE_KEY='dsh-pocket-glide-last-msg-at'",
    'const LAST_MESSAGE_MAX=200',
    "const UNREAD_OPEN_KEY='dsh-pocket-glide-opened-at'",
    'const UNREAD_OPEN_MAX=200',
    'const UNREAD_RECENCY_MS=172800000',
    "const L={clockMd:'{m}-{d}',clockYmd:'{y}-{m}-{d}'}",
    'function renderWorkspaces(){rerenders.n+=1}',
    extractFunction(SHIPPED, 'pad2'),
    extractFunction(SHIPPED, 'formatMessageClock'),
    extractFunction(SHIPPED, 'contentBlocks'),
    extractFunction(SHIPPED, 'rowStampOf'),
    extractFunction(SHIPPED, 'lastMessageAtOf'),
    extractFunction(SHIPPED, 'sortAtOf'),
    extractFunction(SHIPPED, 'eventSeq'),
    extractFunction(SHIPPED, 'extractTail'),
    extractFunction(SHIPPED, 'tailPack'),
    extractFunction(SHIPPED, 'tailBaseHas'),
    extractFunction(SHIPPED, 'saveTailBase'),
    extractFunction(SHIPPED, 'readLastMessageMap'),
    extractFunction(SHIPPED, 'pruneLastMessageMap'),
    extractFunction(SHIPPED, 'noteSessionMessageAt'),
    extractFunction(SHIPPED, 'readOpenedMap'),
    extractFunction(SHIPPED, 'isNoticeUnread'),
    extractFunction(SHIPPED, 'isSessionUnread'),
    extractFunction(SHIPPED, 'timeFor'),
    extractFunction(SHIPPED, 'syncRowClock'),
    extractFunction(SHIPPED, 'refreshUnreadBadges'),
    extractFunction(SHIPPED, 'tailHave'),
    extractFunction(SHIPPED, 'absorbTail'),
    extractFunction(SHIPPED, 'applyBootTails'),
    extractFunction(SHIPPED, 'requestVisibleTails'),
    extractFunction(SHIPPED, 'visibleRowsReady'),
  ].join('\n')
  const make = new Function('rpc', '$', 'document', 'sessionSummaries', 'localStorage', 'rerenders', 'seedQp', 'stats', 'byId', `
    const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailPending=new Set(),tailFailed={},tailSettled={},tailCover=new Set()
    let lastMessageAt={}
    let activeSession=null
    let openedAtLedgerReady=true
    let qp=seedQp
    let tailRound=Promise.resolve()
    const bootDrawn=Promise.resolve()
    const bootOv={hidden:false}
    const ovStopSlow=()=>{}
    // D4 轮询 timer 的清理钩子（2026-12-01 cold-open 卡）：ovSettle / ovPendingSettle 现在
    // 收卡时清它。沙箱里没有轮询，替身空转即可——但必须在场，否则真身函数引用它会 ReferenceError。
    const bootPollStop=()=>{}
    const ovReady=()=>{rerenders.ready=(rerenders.ready||0)+1}
    ${body}
    ${extractArrow(SHIPPED, 'ovPendingSettle')}
    let ovBoot=true
    ${extractArrow(SHIPPED, 'ovSettle')}
    return {
      settle: ovSettle,
      pendingSettle: ovPendingSettle,
      ready: visibleRowsReady,
      pull: () => requestVisibleTails($('workspaces')),
      bootOv,
      tailCover,
      tailCache,
      tailArmedAt,
      rpcCount: () => stats.rpcCount,
      rerenders: () => rerenders.n,
      timeOf: (id) => byId.get(id).timeText.nodeValue,
      timeFor,
      summaries: sessionSummaries,
    }
  `)
  return make(rpc, () => host, doc, sessionSummaries, localStorage, rerenders, qp, stats, byId)
}

const NOW = 1893456000000

test('boot 那趟 tailCover 空集（vacuous 就绪）：收卡前 await 一次尾巴轮，行钟从 OLD 刷到当前值', async () => {
  const box = sandbox({
    rows: [['a', NOW, 5]],
    tails: () => ({ a: { seq: 5, events: [userMsg('hello', NOW, 5)], lastMessageAt: NOW } }),
  })
  await box.settle()
  assert.equal(box.rpcCount(), 1, 'boot 空集那趟至多补拉一次尾巴 rpc')
  assert.equal(box.bootOv.hidden, true, 'vacuous 空集补拉后仍正常收卡，不挂死')
  assert.equal(box.timeOf('a'), box.timeFor(box.summaries[0]) + ' ·', '可见行 time 文本在收卡前被刷成当前值')
  assert.notEqual(box.timeOf('a'), 'OLD ·')
})

test('收卡前未读态按当前值重绘：该亮未亮的行触发 renderWorkspaces', async () => {
  const recent = Date.now()
  const box = sandbox({
    rows: [['a', recent, 5]],
    tails: () => ({ a: { seq: 5, events: [userMsg('hi', recent, 5)], lastMessageAt: recent } }),
  })
  await box.settle()
  assert.equal(box.bootOv.hidden, true)
  assert.ok(box.rerenders() >= 1, '未读态与当前值不符时 refreshUnreadBadges 触发重绘')
})

test('在飞的尾巴轮被复用：先 pull 再 settle，rpc 仍只有 1 次', async () => {
  const box = sandbox({
    rows: [['a', NOW, 5]],
    tails: () => ({ a: { seq: 5, events: [userMsg('hello', NOW, 5)], lastMessageAt: NOW } }),
  })
  void box.pull()
  assert.equal(box.rpcCount(), 1, '首趟 pull 已发一次')
  await box.settle()
  assert.equal(box.rpcCount(), 1, '收卡前那次 await 复用在飞 Promise，不新增请求')
  assert.equal(box.bootOv.hidden, true)
})

test('vacuous 补拉腿一次性：第二次 ovSettle 不再发 rpc', async () => {
  const box = sandbox({ rows: [['a', NOW, 5]], tails: {} })
  await box.settle()
  const first = box.rpcCount()
  await box.settle()
  assert.equal(box.rpcCount(), first, 'ovBoot 一次性闸：空集补拉腿不许每轮复跑')
})

test('非 boot 腿（qp=false）走 ovReady：不发尾巴 rpc、不收 pending 遮罩、不刷行', async () => {
  const box = sandbox({ rows: [['a', NOW, 5]], qp: false, tails: {} })
  await box.settle()
  assert.equal(box.rpcCount(), 0)
  assert.equal(box.bootOv.hidden, false, 'pending 出口只归 qp 腿')
  assert.equal(box.timeOf('a'), 'OLD ·', '行钟不许被非 boot 腿改写')
})

test('覆盖集非空且未就绪：走既有闸的早退复路，不进 vacuous 分支', async () => {
  const box = sandbox({ rows: [['a', NOW, 5]], tails: {} })
  box.tailCover.add('a')
  await box.settle()
  assert.equal(box.bootOv.hidden, false, '闸不过不许收卡')
  assert.equal(box.rpcCount(), 1, '只补拉闸里那次，vacuous 分支不叠加')
})

test('pendingSettle 直调：隐藏遮罩前刷新行钟，且不新增任何请求', () => {
  const box = sandbox({ rows: [['a', NOW, 5]], tails: {} })
  box.pendingSettle()
  assert.equal(box.bootOv.hidden, true)
  assert.equal(box.timeOf('a'), box.timeFor(box.summaries[0]) + ' ·')
  assert.equal(box.rpcCount(), 0, '收卡同步不新增请求')
})

test('document 无 querySelectorAll（测试替身）时 pendingSettle 守卫跳过、照常收卡', () => {
  const box = sandbox({ rows: [], withRowQueryAll: false })
  assert.doesNotThrow(() => box.pendingSettle())
  assert.equal(box.bootOv.hidden, true)
})

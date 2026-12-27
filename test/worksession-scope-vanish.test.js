// demo-workspace 成员行「被收窄读漏掉后永久消失」的可复跑页面测试（卡 2026-12-23）。
//
// 断言的是这一条链路（只动 lib/pages.js，不碰 lib/bridge.js）：
//   1) 收窄读（titleRowsOnScreen 点名的那批）返回的 items 里没有 B 时，
//      页面必须保留 B 已有的 summary（mergeScopedRows），不能整表替换成漏掉的行；
//   2) B 现在还没有 summary（或上一次收窄读漏掉它）时，titleRowsOnScreen 必须把它
//      作为下一趟的请求 id 带出来（缺失成员行不能再被「卡掉」）；
//   3) loadListData(true) 发给 host 的 session.list ids 里包含这个缺失成员，
//      下一趟收窄读回来后 B 成为真实行（不再是占位）——全程没有一次整表读。
//
// 沙箱只取出 lib/pages.js 里渲染/读数用的真函数（与 test/list-bounds.test.js 同一
// 手法：抽取渲染资产中的函数，驱动合成工作区/摘要），不另写一份谓词。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(source, name) {
  const start = source.indexOf('async function ' + name + '(')
    >= 0 ? source.indexOf('async function ' + name + '(') : source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, name + ' must exist in the rendered asset')
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces after ' + name)
}

const EXTRACTED = [
  'mergeScopedRows', 'rowStampOf', 'applyBootData', 'loadListData', 'titleRowsOnScreen', 'cardTasks',
  'bootRangeCap', 'pinRank', 'blankRowVisible', 'sessionOwnership',
  'sortAtOf', 'lastMessageAtOf', 'botRowClock',
]
const BODY = EXTRACTED.map((name) => extractFunction(SHIPPED, name)).join('\n')
// 页面源码里这条接线用模板插值写出函数名；出货脚本里已是直调用，测试沙箱需还原。
const BODY2 = BODY.replaceAll('${applyPendingCreatedSessions.name}', 'applyPendingCreatedSessions')

const BLANK_ROW_VISIBLE_MS = 5 * 60 * 1000
const NOW = Date.now()

function makePage({ summaries, workspaces, expanded, pinned = [], lastMessageAt = {}, rpc }) {
  const factory = new Function(
    'fixture',
    [
      'const L={}',
      'const RECENT_WINDOW_MS=86400000',
      'let sessionSummaries=fixture.summaries.map(s=>({...s}))',
      'let workspaces=fixture.workspaces.map(w=>({...w,sessionIds:[...(w.sessionIds||[])]}))',
      'const expandedWsIds=new Set(fixture.expanded||[])',
      'const revealedLists=new Map(fixture.revealed||[])',
      'let pinnedSessionIds=fixture.pinned||[]',
      'let teamState=null',
      'const sessionTitleCache=new Map()',
      'let lastMessageAt={...fixture.lastMessageAt}',
      'let noSyncIds=new Set()',
      'let noSyncWsIds=new Set()',
      'let bootListPartial=false',
      'let listFull=false',
      'let bootSettings=null',
      "let busyEnter='queue',performanceUsage='detailed'",
      'let ih=false',
      'let activeSession=null',
      'let subagentView=null',
      'let pendingQuestion=null',
      'let ovPendIds=[]',
      'let pendingCreatedSessions=[]',
      'let archivedSessionIds=[]',
      'let serverUngroupedIds=null',
      'let freezeNoSyncNext=false',
      "let listFingerprint=''",
      'const rpc=fixture.rpc',
      'const ungroupedCards=()=>workspaces',
      'const extractMobileSettings=()=>null',
      'function setListFingerprint(v){}',
      'function setConnectionMode(v){}',
      'function applyPendingCreatedSessions(){return []}',
      'function splitSubagentRows(items){return items}',
      'function projectSessionRows(items){return items}',
      'function applyBootTails(){}',
      'function syncPendingQuestion(){}',
      'function renderSubagentBar(){}',
      'function botStage(){return []}',
      BODY2,
      'return {',
      'get summaries(){return sessionSummaries},',
      'get workspaces(){return workspaces},',
      'get expanded(){return expandedWsIds},',
      'applyBootData, loadListData, titleRowsOnScreen, cardTasks, mergeScopedRows,',
      '}',
    ].join('\n'),
  )
  return factory({ summaries, workspaces, expanded, pinned, lastMessageAt, rpc })
}

const row = (id, ago, title = id) => ({
  sessionId: id,
  updatedAt: NOW - ago,
  blank: false,
  projections: { values: { title } },
})

// 1) 收窄读带 B 返回但 B 没在上一批 summary 里：B 应出现（补条）。
test('mergeScopedRows 只补上收窄读没有带回的旧行，不重复、不丢', () => {
  const merged = makePage({ summaries: [row('A', 1000), row('B', 2000)], workspaces: [], expanded: [], rpc: async () => ({}) })
  assert.deepEqual(
    merged.mergeScopedRows([row('A', 1000), row('B', 2000)], [row('A', 1000)]).map(s=>s.sessionId),
    ['A', 'B'],
    'B 在上一批有 summary，收窄读没带回也不许丢',
  )
  assert.deepEqual(
    merged.mergeScopedRows([row('A', 1000)], [row('A', 1000)]).map(s=>s.sessionId),
    ['A'],
    '已有行不重复追加',
  )
})

// 2) 收窄读不带 B：loadListData 必须保留 B 的 summary（不再整表替换）。
test('收窄读漏掉 B 时 B 的 summary 保留，不会被下一轮替换成漏掉的行', async () => {
  const ws = { workspaceId: 'ws1', title: 'demo-workspace', sessionIds: ['A', 'B'], ungrouped: false }
  const api = makePage({
    summaries: [row('A', 1000), row('B', 2000)],
    workspaces: [ws],
    expanded: ['ws1'],
    rpc: async (endpoint) => {
      if (endpoint === 'session.list') return { items: [row('A', 1000)] }
      if (endpoint === 'workspace.list') return { items: [ws] }
      return null
    },
  })
  await api.loadListData(true)
  const ids = api.summaries.map(s=>s.sessionId)
  assert.ok(ids.includes('B'), 'B 已有 summary，收窄读没带回 → 必须保留，旧代码会整表替换掉它')
  assert.deepEqual(ids.sort(), ['A', 'B'])
  assert.ok(api.titleRowsOnScreen().some(s=>s.sessionId==='B'&&!s.missingSummary), 'B 仍是真实行（不是缺失占位）')
})

// 3) B 从来没有 summary（或上一轮被漏掉）：下一趟 titleRowsOnScreen/loadListData
//    必须把它带进 session.list ids，回来后它成为真实行（无整表读）。
test('B 缺 summary 时被纳入收窄读 ids；读回来后 B 是真实行', async () => {
  const ws = { workspaceId: 'ws1', title: 'demo-workspace', sessionIds: ['A', 'B'], ungrouped: false }
  const answers = [[row('A', 1000)], [row('A', 1000), row('B', 2000)]]
  let call = 0
  const reqs = []
  const api = makePage({
    summaries: [row('A', 1000)],
    workspaces: [ws],
    expanded: ['ws1'],
    rpc: async (endpoint, request) => {
      if (endpoint === 'session.list') {
        reqs.push((request && request.sessionIds) || [])
        return { items: answers[Math.min(call++, answers.length - 1)] }
      }
      if (endpoint === 'workspace.list') return { items: [ws] }
      return null
    },
  })
  const wsById = new Map(api.workspaces.map(w=>[w.workspaceId,w]))
  assert.deepEqual(api.titleRowsOnScreen().map(s=>s.sessionId), ['A', 'B'], 'B 作为缺失成员出现在下一趟可见行里')
  await api.loadListData(true)
  assert.ok(reqs[0].includes('B'), '第一趟收窄读请求必须包含 B（缺失成员纳入收窄读）')
  assert.deepEqual(reqs[0].sort(), ['A', 'B'])
  // 收窄读回来后，B 成为真实行（无整表读）
  await api.loadListData(true)
  assert.ok(api.summaries.some(s=>s.sessionId==='B'), 'B 随收窄读回到 summary（无整表读）')
  assert.ok(api.titleRowsOnScreen().some(s=>s.sessionId==='B'&&!s.missingSummary), 'B 成为真实行')
  assert.ok(wsById.has('ws1'))
})

// 4) 排序：非 BOT 卡片按宿主 updatedAt 降序（桌面默认 orderBy='updated'），
//    置顶在最前；不用手机端 last-message 账本重排。botSection 仍走原 sortAtOf。
test('工作区卡片按 updatedAt 降序且置顶在最前；botSection 保留时钟排序', () => {
  const ws = { workspaceId: 'ws1', title: 'demo-workspace', sessionIds: ['old', 'new'], ungrouped: false }
  // old 的手机端 last-message 账本更新（会让旧 sortAtOf 把它排在 new 之前）
  const api = makePage({
    summaries: [row('old', 3000), row('new', 1000)],
    workspaces: [ws],
    expanded: ['ws1'],
    pinned: [],
    lastMessageAt: { old: NOW + 5000 },
    rpc: async () => ({}),
  })
  const tasks = api.cardTasks(api.workspaces[0], new Map(api.summaries.map(s=>[s.sessionId,s])))
  assert.deepEqual(tasks.map(s=>s.sessionId), ['new', 'old'], '按宿主 updatedAt，不按手机端 last-message 重排')
  const pinnedApi = makePage({
    summaries: [row('old', 3000), row('new', 1000)],
    workspaces: [ws],
    expanded: ['ws1'],
    pinned: ['old'],
    rpc: async () => ({}),
  })
  const pinnedTasks = pinnedApi.cardTasks(pinnedApi.workspaces[0], new Map(pinnedApi.summaries.map(s=>[s.sessionId,s])))
  assert.deepEqual(pinnedTasks.map(s=>s.sessionId), ['old', 'new'], '置顶在最前，置顶之间按 updatedAt')

  const botWs = { workspaceId: 'bot', title: 'DS BOT', sessionIds: ['old', 'new'], botSection: 'main' }
  const botApi = makePage({
    summaries: [row('old', 3000), row('new', 1000)],
    workspaces: [botWs],
    expanded: ['bot'],
    lastMessageAt: { old: NOW + 5000 },
    rpc: async () => ({}),
  })
  const botTasks = botApi.cardTasks(botApi.workspaces[0], new Map(botApi.summaries.map(s=>[s.sessionId,s])))
  assert.deepEqual(botTasks.map(s=>s.sessionId), ['old', 'new'], 'botSection 仍按原时钟顺序（本批只改普通工作区）')
})

// 4) 2026-12-27 公网冷启动同类迟到回退：收窄读的旧行快照不得覆盖本页已更新的行。
test('收窄读回包较旧时只补缺，不用旧行时间戳/投影覆盖较新摘要', () => {
  const rows = [
    { sessionId: 'A', updatedAt: 2200, projections: { values: { title: 'new' }, asOfSeq: 110 } },
    { sessionId: 'B', updatedAt: 2500, projections: { values: { title: 'newB' }, asOfSeq: 120 } },
    { sessionId: 'C', updatedAt: 3000, projections: { values: { title: 'newC' }, asOfSeq: 130 } },
  ]
  const page = makePage({ summaries: rows, workspaces: [], expanded: [], rpc: async () => ({}) })
  const stale = [
    { sessionId: 'A', updatedAt: 1500, projections: { values: { title: 'old' }, asOfSeq: 105 } },
    { sessionId: 'B', updatedAt: 2400, projections: { values: { title: 'oldB' }, asOfSeq: 120 } },
    { sessionId: 'C', updatedAt: 3500, projections: { values: { title: 'newerC' }, asOfSeq: 131 } },
    { sessionId: 'D', updatedAt: 1400, projections: { values: { title: 'newD' }, asOfSeq: 101 } },
  ]
  const merged = page.mergeScopedRows(rows, stale)
  const by = new Map(merged.map((s) => [s.sessionId, s]))
  assert.equal(by.get('A').projections.values.title, 'new', 'row stamp 110 > 105：保留较新投影')
  assert.equal(by.get('B').projections.values.title, 'newB', '同为 asOfSeq 120 时 updatedAt 2400 的旧回包不覆盖 2500')
  assert.equal(by.get('C').projections.values.title, 'newerC', 'asOfSeq 131 更新：允许前进')
  assert.equal(by.get('D').projections.values.title, 'newD', '上一批没有的新行照常补入')
  assert.deepEqual(merged.map((s) => s.sessionId), ['A', 'B', 'C', 'D'], '不重复、不丢行')
})

test('loadListData(true) 收到旧收窄回包：列表不缩、已较新的行保留', async () => {
  const ws = { workspaceId: 'ws1', title: 'demo-workspace', sessionIds: ['A', 'B'], ungrouped: false }
  const freshA = { sessionId: 'A', updatedAt: 2200, projections: { values: { title: 'new' }, asOfSeq: 110 } }
  const freshB = { sessionId: 'B', updatedAt: 2500, projections: { values: { title: 'newB' }, asOfSeq: 120 } }
  const api = makePage({
    summaries: [freshA, freshB],
    workspaces: [ws], expanded: ['ws1'],
    rpc: async (endpoint) => {
      if (endpoint === 'session.list') return { items: [{ sessionId: 'A', updatedAt: 1500, projections: { values: { title: 'old' }, asOfSeq: 105 } }] }
      if (endpoint === 'workspace.list') return { items: [ws] }
      return null
    },
  })
  await api.loadListData(true)
  assert.deepEqual(api.summaries.map((s) => s.sessionId).sort(), ['A', 'B'], '旧收窄读不回退成只有1行')
  assert.equal(api.summaries.find((s) => s.sessionId === 'A').projections.asOfSeq, 110, '行戳保持110')
  assert.equal(api.summaries.find((s) => s.sessionId === 'A').projections.values.title, 'new', '标题保持较新值')
})

// 判据（2026-12-04 用户）：首发 /api/boot 只发进页需要的最小增量——归档/隐藏会话 id
// 这类全量结构名单不许随首发包下发，页面进主页后按需拉取。桥侧在造包时已按名单把行滤好
// （landingSummary），所以首帧的 sess.items 不需要名单；页面自己的两处用名单（未分组桶、
// pending-created 去重）都发生在读 workspace.list 的刷新期，而那条返包仍带全量名单。
//
// 本文件把两态钉死：
//   A 首发包无名单：ws 只带 idListsDeferred（+ hiddenWsDeclared），包 ≤ cap，尾巴完整、门不弱；
//   B 按需拉到名单：workspace.list 返包仍带全量名单，页面到场后按真名单重算未分组桶。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge, BOOT_PAYLOAD_CAP_BYTES } from '../lib/bridge.js'
import { mobilePageAssets } from '../lib/pages.js'

const row = (sessionId, updatedAt) => ({ sessionId, updatedAt, blank: false })
const pad = (prefix, i) => prefix + String(i).padStart(5, '0') + '-' + 'x'.repeat(44)
// 与 test/reentry-shell-cache.test.js 的 pageRecord 同形：一页一条用户消息，
// 这样 preloadMessageCount 才能把它算成「消息条」。
const pageRecord = (seq) => ({ seq, event: { type: 'user/message', time: Date.now() - 60000, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] }, stream: 'x', header: 'h', meta: 'm' } } })

// 真机比例：5,782 条归档 id（≈320 KB）+ 957 条隐藏工作区成员 id（≈53 KB）。
const ARCHIVED_COUNT = 5782
const HIDDEN_COUNT = 957
const HIDDEN_WS = 'ws-hidden'

function makeBridge() {
  const now = Date.now()
  const hiddenIds = Array.from({ length: HIDDEN_COUNT }, (_, i) => pad('hid', i))
  const archived = Array.from({ length: ARCHIVED_COUNT }, (_, i) => pad('stale', i))
  const visibleItems = [0, 1, 2, 3].map((w) => ({
    workspaceId: 'w' + w,
    title: 'WS ' + w,
    path: 'F:\\ws' + w,
    sessionIds: Array.from({ length: 6 }, (_, i) => 'w' + w + '-s' + i)
  }))
  const items = []
  for (const item of visibleItems) for (const id of item.sessionIds) items.push(row(id, now - 1000))
  items.push(row(archived[0], now - 1000))       // 未归属且已归档：桥侧必须滤掉
  items.push(row(hiddenIds[0], now - 1000))      // 隐藏工作区成员：桥侧必须滤掉
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.noteSavings = () => {}
  bridge.mobileAssetBodies = () => ({ urls: {} })
  bridge.workspaceSnapshot = {
    items: [...visibleItems, { workspaceId: HIDDEN_WS, title: 'DS Bot', path: 'F:\\DSBOT', sessionIds: hiddenIds }],
    pinnedSessionIds: [],
    archivedSessionIds: archived
  }
  bridge.botWorkspaceCache = { at: now, id: HIDDEN_WS }
  bridge.refreshBotWorkspaceId = async () => HIDDEN_WS
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge._sessionListValue = { at: now, result: { ok: true, value: { items } } }
  bridge.invokeHarness = async (endpoint) => {
    if (String(endpoint).includes('session/page')) {
      return { ok: true, value: { records: Array.from({ length: 12 }, (_, i) => pageRecord(i + 1)), hasMore: false } }
    }
    return { ok: false, error: 'not stubbed' }
  }
  return { bridge, hiddenIds, archived, items, visibleItems }
}

test('A: the first packet carries no id lists, stays under cap and keeps its tails', async () => {
  const { bridge, archived, hiddenIds } = makeBridge()
  const boot = await bridge.buildMobileBoot()
  assert.ok(boot, 'fixture 有行、有快照 ⇒ 文档必须造得出来')
  const bytes = Buffer.byteLength(JSON.stringify(boot), 'utf8')
  assert.ok(bytes <= BOOT_PAYLOAD_CAP_BYTES, '首发包 ' + bytes + ' B ≤ cap ' + BOOT_PAYLOAD_CAP_BYTES)
  assert.equal(boot.ws.idListsDeferred, true, '名单推迟的标记在')
  assert.equal('archivedSessionIds' in boot.ws, false, '全量归档名单不在首发包')
  assert.equal('hiddenSessionIds' in boot.ws, false, '全量隐藏名单不在首发包')
  assert.equal(boot.ws.hiddenWsDeclared, true, '「有被屏蔽工作区」这一半信号仍随包')
  assert.equal('archivedSessionIds' in boot.sess, false, 'sess 半边也不许漏回来')
  assert.equal('hiddenSessionIds' in boot.sess, false, 'sess 半边也不许漏回来')
  const json = JSON.stringify(boot)
  assert.equal(json.includes(archived[ARCHIVED_COUNT - 1]), false, '最后一条归档 id 也不在包里')
  assert.equal(json.includes(hiddenIds[HIDDEN_COUNT - 1]), false, '最后一条隐藏成员 id 也不在包里')
  // 门：tails 齐、syncReady 为真（判据 b：语义不变弱，只是不再被体积打穿）。
  const entries = Object.entries(boot.tails || {})
  assert.ok(entries.length > 0, '首屏预载尾巴必须还在（旧实现此处为 0 键）')
  for (const [id, entry] of entries) {
    assert.equal(entry && entry.error, undefined, id + ' 的尾巴不能带 error')
    assert.ok(entry && Array.isArray(entry.events), id + ' 的尾巴必须是事件数组')
  }
  assert.equal(boot.stageSummary.syncReady, true, 'syncReady 语义不变')
  assert.equal(typeof boot.stageSummary.messages, 'number', 'messages 不再是 null')
  assert.ok(boot.stageSummary.messages > 0, 'messages 数是真数（合成记录已按 pageRecord 同形）')
  // 首帧行集：桥侧已按名单滤好——已归档未归属行、隐藏成员行都不许进会话行集。
  const ids = boot.sess.items.map((r) => r.sessionId)
  assert.equal(ids.includes(archived[0]), false, '未归属且已归档的行不进首帧')
  assert.equal(ids.includes(hiddenIds[0]), false, '隐藏工作区成员不进首帧')
  assert.ok(ids.includes('w0-s0'), '可见工作区的行照旧进首帧')
  // 造包不得回写共享快照（名单还要被下一份文档与 RPC 用）。
  assert.equal(bridge.workspaceSnapshot.archivedSessionIds.length, ARCHIVED_COUNT, '共享快照的归档名单原封不动')
  assert.equal(bridge.workspaceSnapshot.items.find((w) => w.workspaceId === HIDDEN_WS).sessionIds.length, HIDDEN_COUNT,
    '隐藏工作区成员名单原封不动')
})

test('B: the on-demand workspace.list answer carries classification results, not the lists', async () => {
  const { bridge, archived } = makeBridge()
  const answer = await bridge.forwardRpc('workspace.list', {})
  assert.equal(answer.ok, true, 'workspace.list 仍是刷新腿的唯一列表来源，必须答得出来')
  // 2026-12-14（change 2026-12-12-perf-pocket-ws-payload-slim）：刷新腿与首发包同一判据——
  // 发分类结果，不发分类名单。两张全量 id 表占 429,598 B 回包的 90.5%。
  assert.equal('archivedSessionIds' in answer.value, false, '全量归档名单不再随刷新腿下发')
  assert.equal('hiddenSessionIds' in answer.value, false, '全量隐藏名单不再随刷新腿下发')
  assert.equal(Array.isArray(answer.value.ungroupedSessionIds), true, '改发未分组桶（分类结果，空数组也是读数）')
  assert.deepEqual(answer.value.archivedUnclaimedIds, [archived[0]], '改发「归档且未归属」小排除集')
  assert.equal(answer.value.hiddenWsDeclared, true, '「有被屏蔽工作区」的声明位随包（不含成员）')
  assert.equal(answer.value.items.some((w) => w.workspaceId === HIDDEN_WS), false, '隐藏工作区本身仍不外发')
  // 内部快照不被出货面改写：`workspace/follow` 还在往里折。
  assert.equal(bridge.workspaceSnapshot.archivedSessionIds.length, ARCHIVED_COUNT, '共享快照的归档名单原封不动')
  assert.equal(bridge.workspaceSnapshot.items.find((w) => w.workspaceId === HIDDEN_WS).sessionIds.length, HIDDEN_COUNT,
    '隐藏工作区成员名单原封不动')
})

// ---- 页侧两态：applyBootData 是唯一的名单入口（boot / loadListData / fillListFromServer）----
const { js } = mobilePageAssets({ locale: 'zh' })

function extractFunction(source, name) {
  const token = 'function ' + name + '('
  const at = source.indexOf(token)
  assert.notEqual(at, -1, name + ' must be defined in the shipped asset')
  let depth = 0
  for (let i = source.indexOf('{', at); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(at, i + 1)
    }
  }
  throw new Error('unbalanced braces after ' + name)
}

function pageSandbox(seed = {}) {
  const decls = [
    'let archivedSessionIds=' + JSON.stringify(seed.archivedSessionIds || []) + ';',
    'let hiddenWsSessionIds=' + JSON.stringify(seed.hiddenWsSessionIds || []) + ';',
    'let hiddenWsListed=' + (seed.hiddenWsListed === true) + ';',
    'let serverUngroupedIds=null;',
    'let pendingCreatedSessions=' + JSON.stringify(seed.pendingCreatedSessions || []) + ';',
    'let sessionSummaries=' + JSON.stringify(seed.sessionSummaries || []) + ';',
    'let workspaces=[];',
    'let pinnedSessionIds=[];',
    'let bootListPartial=false;',
    'let subagentRowsByParent=[];',
    'let bootSettings=null,busyEnter="queue",performanceUsage="detailed",teamState=null,ih=false;',
    'let activeSession=null,subagentView=null;',
    'let pendingQuestion=null;',
    'const expandedWsIds=new Set();',
    'const L={ungrouped:"Ungrouped"};',
    'function botStage(){return []}',
    'function setListFingerprint(){}',
    'function setConnectionMode(){}',
    'function splitSubagentRows(){return []}',
    'function projectSessionRows(items){return items||[]}',
    'function renderSubagentBar(){}',
    'function syncPendingQuestion(){}',
    'function applyBootTails(){}'
  ].join('\n')
  const body = decls + '\n' +
    extractFunction(js, 'applyPendingCreatedSessions') + '\n' +
    extractFunction(js, 'unclaimedSessionIds') + '\n' +
    extractFunction(js, 'applyBootData') + '\n' +
    extractFunction(js, 'ungroupedCards') + '\n' +
    'return { applyBootData: function (b) { applyBootData(b) }, ungroupedCards: function () { return ungroupedCards() },' +
    ' state: function () { return { archivedSessionIds: archivedSessionIds, hiddenWsSessionIds: hiddenWsSessionIds,' +
    ' hiddenWsListed: hiddenWsListed, serverUngroupedIds: serverUngroupedIds, pendingCreatedSessions: pendingCreatedSessions }; } };'
  return new Function(body)()
}

test('A-page: a deferred boot keeps the previous lists and paints no ungrouped bucket', () => {
  const fixture = {
    workspaces: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }],
    summaries: [row('a', 1000), row('orphan', 1000), row('stale-1', 1000)],
    pendingCreatedSessions: [{ workspaceId: 'w1', sessionId: 'archived-not-yet-known' }],
    archivedSessionIds: ['stale-1'],
    hiddenWsSessionIds: [],
  }
  const page = pageSandbox(fixture)
  page.applyBootData({
    ws: { items: fixture.workspaces, idListsDeferred: true, hiddenWsDeclared: false },
    sess: { items: fixture.summaries }
  })
  const state = page.state()
  assert.equal(state.hiddenWsListed, true, 'deferred ⇒ 名单语义在场但成员未知 ⇒ fail-closed')
  assert.deepEqual(state.archivedSessionIds, ['stale-1'], '上一份名单被保留，不被清空（按旧状态渲染）')
  assert.equal(state.pendingCreatedSessions.length, 1, '名单未到前不做 pending-created 去重（不误删、不误拼）')
  const cards = page.ungroupedCards()
  assert.equal(cards.some((c) => String(c.workspaceId ?? '') === ''), false,
    '名单未到时未分组桶不画：已归档/隐藏行不会被误显示为未归类')
})

test('B-page: a classified answer replaces the bucket and the archive arm', () => {
  const fixture = {
    workspaces: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }],
    summaries: [row('a', 1000), row('orphan', 1000), row('arch-1', 1000)],
    archivedSessionIds: [],
  }
  const page = pageSandbox(fixture)
  page.applyBootData({
    ws: {
      items: fixture.workspaces,
      ungroupedSessionIds: ['orphan'],
      archivedUnclaimedIds: ['arch-1'],
      hiddenWsDeclared: true,
    },
    sess: { items: fixture.summaries }
  })
  const state = page.state()
  assert.deepEqual(state.archivedSessionIds, ['arch-1'], '归档臂读到的是 archivedUnclaimedIds')
  assert.deepEqual(state.serverUngroupedIds, ['orphan'], '服务端桶原样存下')
  assert.equal(state.hiddenWsListed, true, 'hiddenWsDeclared ⇒ 屏蔽位成立')
  const cards = page.ungroupedCards()
  const bucket = cards.find((c) => c.ungrouped === true)
  assert.ok(bucket, '未分组桶恢复成卡')
  assert.deepEqual(bucket.sessionIds, ['orphan'], '桶成员就是桥侧算好的那一份（已归档、隐藏成员都被减掉）')
})

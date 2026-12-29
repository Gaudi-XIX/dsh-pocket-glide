// 判据（2026-12-14 用户派单）：性能改动必须带同一份数据、同一口径的前后可复算字节读数。
// 本文件是 `workspace.list` 刷新腿载荷瘦身（change 2026-12-12-perf-pocket-ws-payload-slim）
// 的读数与守门文件：canonical 夹具 + 两条腿各量一次 + 结构不变量 + 坏数据四形态。
//
// 夹具按 design「Verification Plan 一」，并按现网读数校正两处（证据见 changes/<本卡>/tests/ws-payload-before.txt）：
// ① catalogue = 3,660 个工作区成员 + 30 条真未归属 + 5 条「归档且在 catalogue」= 3,695 行，
//    与现网 `list read ids=1 host=1 rows=3695` 逐字同量级；隐藏工作区的 957 条成员只在
//    工作区快照里（session.list 行集不含它们——`hiddenSessionIdsOf` 正是为此从快照折叠）。
//    design 记的 4,652 = 3,695 + 957，把隐藏成员算进了行集，boot 的桶因此会多出 957 条。
// ② 工作区成员 id 取短形（`w0-00000`）：design 记的 `items` 40,529 B 就是这个量级；换成 44×'x' 的
//    长 id 后 items 单条就是 201 KB，429,598 B / ≤45,000 B 两个读数都不成立。两张全量名单与
//    未分组桶仍用真机字节量级的长 id（44×'x'）：归档 55 字符 / 隐藏成员 53 字符 / 未归属 54 字符。
import test from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge, BOOT_PAYLOAD_CAP_BYTES } from '../lib/bridge.js'
import { mobilePageAssets } from '../lib/pages.js'

const pad = (prefix, i) => prefix + String(i).padStart(5, '0') + '-' + 'x'.repeat(44)
const member = (w, i) => 'w' + w + '-' + String(i).padStart(5, '0')
const row = (sessionId, updatedAt) => ({ sessionId, updatedAt, blank: false })

const ARCHIVED = 5782
const HIDDEN = 957
const WORKSPACES = 4
const PER_WORKSPACE = 915
const ORPHANS = 30
const ARCHIVED_IN_CATALOGUE = 5
const CATALOGUE = 3695
const HIDDEN_WS = 'ws-hidden'
// 改造前读数（同一夹具、同一命令，改动前工作树 HEAD 50244e7e 实测）：
// wsListBefore=429602（propose 期 429,598 B，差 4 B 是夹具标题/路径字节），
// bootBefore=390974（boot 侧零改动 ⇒ 恒定，即下方 BOOT_BEFORE 常量）。
const WS_LIST_BEFORE = 429602
const BOOT_BEFORE = 390974
// 2026-12-24：首屏新增工作区级 noSyncWsIds（本夹具无不同步工作区 ⇒ 空数组），
// boot 只允许增加这一个必要字段的字节数，其它内容不回退。
const NOSYNC_FIELD_BYTES = Buffer.byteLength(',"noSyncWsIds":[]')
const WS_LIST_TARGET = 45000

const pageRecord = (seq) => ({ seq, event: { type: 'user/message', time: Date.now() - 60000, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] }, stream: 'x', header: 'h', meta: 'm' } } })

function makeFixture() {
  const now = Date.now()
  const archived = Array.from({ length: ARCHIVED }, (_, i) => pad('stale', i))
  const hiddenIds = Array.from({ length: HIDDEN }, (_, i) => pad('hid', i))
  const visibleItems = []
  const items = []
  for (let w = 0; w < WORKSPACES; w += 1) {
    const ids = Array.from({ length: PER_WORKSPACE }, (_, i) => member(w, i))
    visibleItems.push({ workspaceId: 'w' + w, title: 'WS ' + w, path: 'F:\\ws' + w, sessionIds: ids })
    for (const id of ids) items.push(row(id, now - 1000))
  }
  const orphanIds = Array.from({ length: ORPHANS }, (_, i) => pad('orph', i))
  for (const id of orphanIds) items.push(row(id, now - 1000))
  for (const id of archived.slice(0, ARCHIVED_IN_CATALOGUE)) items.push(row(id, now - 1000))
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.pendingQuestions = new Map()
  bridge.noteSavings = () => {}
  bridge.mobileAssetBodies = () => ({ urls: {} })
  bridge.workspaceSnapshot = {
    items: [...visibleItems, { workspaceId: HIDDEN_WS, title: 'DS Bot', path: 'F:\\workspace\\demo-bot', sessionIds: hiddenIds }],
    pinnedSessionIds: [],
    archivedSessionIds: archived
  }
  bridge._sessionListValue = { at: now, result: { ok: true, value: { items } } }
  bridge.botWorkspaceCache = { at: now, id: HIDDEN_WS }
  bridge.refreshBotWorkspaceId = async () => HIDDEN_WS
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  bridge.cachedSessionList = async () => ({ ok: true, value: { items } })
  bridge.invokeHarness = async (endpoint) => {
    if (String(endpoint).includes('session/events')) {
      return { ok: true, value: { records: Array.from({ length: 12 }, (_, i) => pageRecord(i + 1)), hasMore: false } }
    }
    return { ok: false, error: 'not stubbed' }
  }
  return { bridge, archived, hiddenIds, items, visibleItems, orphanIds }
}

const bytesOf = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')

test('canonical 夹具：catalogue 3,695 行 = 3,660 成员 + 30 未归属 + 5 归档在册（现网 rows=3695 同量级）', () => {
  const { items, archived, hiddenIds } = makeFixture()
  assert.equal(items.length, CATALOGUE)
  assert.equal(archived.length, ARCHIVED)
  assert.equal(hiddenIds.length, HIDDEN)
  assert.equal(PER_WORKSPACE * WORKSPACES + ORPHANS + ARCHIVED_IN_CATALOGUE, CATALOGUE)
})

test('workspace.list 回包：两表下线，回包 ≤ 45,000 B（改造前 429,602 B）', async () => {
  const { bridge } = makeFixture()
  const answer = await bridge.forwardRpc('workspace.list', {})
  assert.equal(answer.ok, true)
  const after = bytesOf(answer)
  console.log('wsListBefore=' + WS_LIST_BEFORE + ' wsListAfter=' + after + ' saved=' + (WS_LIST_BEFORE - after))
  assert.ok(after <= WS_LIST_TARGET, '改造后 ' + after + ' B ≤ 目标 ' + WS_LIST_TARGET + '（改造前 ' + WS_LIST_BEFORE + ' B）')
  assert.equal('archivedSessionIds' in answer.value, false, '全量归档名单不再随刷新腿下发')
  assert.equal('hiddenSessionIds' in answer.value, false, '全量隐藏名单不再随刷新腿下发')
  assert.ok(answer.value.items.length > 0, 'items 照旧是列表内容')
  assert.equal(answer.value.ungroupedSessionIds.length, ORPHANS, '桶里恰 30 条')
  assert.equal(answer.value.archivedUnclaimedIds.length, ARCHIVED_IN_CATALOGUE, '归档且未归属恰 5 条')
})

test('三件分类结果的取值：桶只含真未归属、小排除集只含归档在册、声明位在场', async () => {
  const { bridge, hiddenIds, orphanIds, archived } = makeFixture()
  const answer = await bridge.forwardRpc('workspace.list', {})
  assert.deepEqual(answer.value.ungroupedSessionIds, orphanIds, '桶 = 30 条 orph*，隐藏成员与归档行都不在内')
  assert.deepEqual(answer.value.archivedUnclaimedIds, archived.slice(0, ARCHIVED_IN_CATALOGUE), '小排除集 = 5 条「归档且在 catalogue」')
  assert.equal(answer.value.hiddenWsDeclared, true, '「有被屏蔽工作区」这一半信号仍随包（不含成员）')
  const json = JSON.stringify(answer)
  assert.equal(json.includes(hiddenIds[HIDDEN - 1]), false, '最后一条隐藏成员 id 不在回包里')
  assert.equal(json.includes(archived[ARCHIVED - 1]), false, '最后一条归档 id 不在回包里')
})

test('内部快照不被出货面改写：archived 5,782 条、隐藏工作区 957 条一字不动', async () => {
  const { bridge } = makeFixture()
  await bridge.forwardRpc('workspace.list', {})
  assert.equal(bridge.workspaceSnapshot.archivedSessionIds.length, ARCHIVED)
  assert.equal(bridge.workspaceSnapshot.items.find((w) => w.workspaceId === HIDDEN_WS).sessionIds.length, HIDDEN)
})

test('两腿桶同集合：boot 首帧的未分组项与刷新回包的桶排序后逐字相等', async () => {
  const { bridge } = makeFixture()
  const answer = await bridge.forwardRpc('workspace.list', {})
  const boot = await bridge.buildMobileBoot()
  const bootBucket = (boot.ws.items || []).find((item) => item && String(item.workspaceId ?? '') === '')
  assert.ok(bootBucket, 'boot 首发包仍用 workspaceId 空串的合成项下发桶（D6：boot 侧形状不动）')
  assert.deepEqual(
    bootBucket.sessionIds.slice().sort(),
    answer.value.ungroupedSessionIds.slice().sort(),
    '两条腿算的是一个桶（同一份 unclaimedSessionIds）'
  )
})

test('boot 首发包不回退：字节只增加工作区级 noSyncWsIds 字段', async () => {
  const { bridge } = makeFixture()
  const boot = await bridge.buildMobileBoot()
  const after = bytesOf(boot)
  console.log('bootBefore=' + BOOT_BEFORE + ' bootAfter=' + after + ' delta=' + (after - BOOT_BEFORE))
  assert.deepEqual(boot.noSyncWsIds, [], '无不同步工作区时显式发空列表')
  assert.equal(after - BOOT_BEFORE, NOSYNC_FIELD_BYTES,
    'boot 差值只等于新增 noSyncWsIds 字段（改造前 ' + BOOT_BEFORE + ' B，改造后 ' + after + ' B）')
  assert.equal(boot.ws.idListsDeferred, true, '首发包侧「名单推迟」标记仍在')
  assert.ok(after > Buffer.byteLength('{}') && BOOT_PAYLOAD_CAP_BYTES === 300000, 'cap 常量不得改动')
})

// ---------------------------------------------------------------------------
// 页侧消费面（design「三、坏数据/旧格式」四条形态）：applyBootData 是唯一的列表入口，
// 页面持什么状态、会不会画错桶，都在这一层判。
// ---------------------------------------------------------------------------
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
    'let serverUngroupedIds=' + JSON.stringify(seed.serverUngroupedIds ?? null) + ';',
    'let archivedSessionIds=' + JSON.stringify(seed.archivedSessionIds || []) + ';',
    'let hiddenWsListed=' + (seed.hiddenWsListed === true) + ';',
    'let pendingCreatedSessions=' + JSON.stringify(seed.pendingCreatedSessions || []) + ';',
    'let sessionSummaries=' + JSON.stringify(seed.sessionSummaries || []) + ';',
    'let workspaces=[];',
    'let pinnedSessionIds=[];',
    'let bootListPartial=false,listFull=false;',
    'let subagentRowsByParent=[];',
    'let bootSettings=null,busyEnter="queue",performanceUsage="detailed",teamState=null,ih=false;',
    'let activeSession=null,subagentView=null;',
    'let pendingQuestion=null;',
    'const expandedWsIds=new Set();',
    'const noSyncWsIds=new Set();',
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
    ' state: function () { return { archivedSessionIds: archivedSessionIds, serverUngroupedIds: serverUngroupedIds,' +
    ' hiddenWsListed: hiddenWsListed, pendingCreatedSessions: pendingCreatedSessions, workspaces: workspaces }; } };'
  return new Function(body)()
}

const bucketOf = (cards) => cards.find((card) => card.ungrouped === true)

test('页侧：新形状回包 —— 桶直接用服务端结果，小排除集进归档臂', () => {
  const page = pageSandbox({ sessionSummaries: [row('a', 1000), row('orphan', 1000)] })
  page.applyBootData({ ws: { items: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }], ungroupedSessionIds: ['orphan'], archivedUnclaimedIds: ['arch-1'] }, sess: { items: [] } })
  const state = page.state()
  assert.deepEqual(state.serverUngroupedIds, ['orphan'], '服务端桶原样存下')
  assert.deepEqual(state.archivedSessionIds, ['arch-1'], '归档臂读的是 archivedUnclaimedIds')
  assert.equal(state.hiddenWsListed, false, '没有屏蔽工作区时 list 位为假')
  assert.deepEqual(bucketOf(page.ungroupedCards()).sessionIds, ['orphan'], '桶成员就是服务端那 1 条')
})

test('页侧：空数组是有效读数 —— 不画桶卡（即使页面上还有未归属行）', () => {
  const page = pageSandbox({ sessionSummaries: [row('a', 1000), row('orphan', 1000)] })
  page.applyBootData({ ws: { items: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }], ungroupedSessionIds: [], archivedUnclaimedIds: [] }, sess: { items: [] } })
  assert.equal(bucketOf(page.ungroupedCards()), undefined, '0 是有效读数：不画卡')
})

test('页侧：名单缺失（旧桥/旧形状）—— 走旧推导路径，不抛错', () => {
  const page = pageSandbox({ sessionSummaries: [row('a', 1000), row('orphan', 1000)] })
  page.applyBootData({ ws: { items: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }] }, sess: { items: [row('a', 1000), row('orphan', 1000)] } })
  assert.equal(page.state().serverUngroupedIds, null, '没给桶就保持「未知」')
  assert.deepEqual(bucketOf(page.ungroupedCards()).sessionIds, ['orphan'], '旧推导路径仍画得出真未归属行')
})

test('页侧：页面持旧形状名单 —— 旧值不清空、不参与新桶计算、pending 去重仍用旧值', () => {
  const page = pageSandbox({
    sessionSummaries: [row('a', 1000), row('orphan', 1000), row('arch-1', 1000)],
    archivedSessionIds: ['arch-1'],
    pendingCreatedSessions: [{ workspaceId: 'w1', sessionId: 'arch-1' }],
  })
  page.applyBootData({ ws: { items: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }] }, sess: { items: [row('a', 1000), row('orphan', 1000), row('arch-1', 1000)] } })
  const state = page.state()
  assert.deepEqual(state.archivedSessionIds, ['arch-1'], '旧名单不被清空')
  assert.deepEqual(state.pendingCreatedSessions, [], '旧名单仍供 pending-created 归档臂：已归档的新建行不再拼回')
  assert.deepEqual(bucketOf(page.ungroupedCards()).sessionIds, ['orphan'], '旧归档行不进桶')
})

test('页侧：上游答回非数组 —— 按「未知」处理，保持旧值且不抛错', () => {
  const page = pageSandbox({
    serverUngroupedIds: ['stable'],
    archivedSessionIds: ['keep-me'],
    sessionSummaries: [row('a', 1000), row('orphan', 1000)],
  })
  page.applyBootData({ ws: { items: [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }], ungroupedSessionIds: 'x', archivedUnclaimedIds: 5, hiddenWsDeclared: 'yes' }, sess: { items: [] } })
  const state = page.state()
  assert.deepEqual(state.serverUngroupedIds, ['stable'], '非数组不覆盖旧桶')
  assert.deepEqual(state.archivedSessionIds, ['keep-me'], '非数组不覆盖旧归档值')
  assert.equal(state.hiddenWsListed, false, '非布尔值不点亮屏蔽位')
  assert.deepEqual(bucketOf(page.ungroupedCards()).sessionIds, ['stable'], '桶仍用旧值，不 .filter/.map 抛错')
})

test('页侧：pending-created 去重每趟都跑 —— 手机侧新建行不会被下一趟刷掉，归档后恰好退场', () => {
  const page = pageSandbox({ pendingCreatedSessions: [{ workspaceId: 'w1', sessionId: 'new-1' }] })
  const items = [{ workspaceId: 'w1', title: 'WS', path: 'F:\\ws', sessionIds: ['a'] }]
  page.applyBootData({ ws: { items, ungroupedSessionIds: [], archivedUnclaimedIds: [] }, sess: { items: [] } })
  assert.deepEqual(page.state().workspaces[0].sessionIds, ['new-1', 'a'], '第一趟：新建行拼回它的工作区')
  page.applyBootData({ ws: { items, ungroupedSessionIds: [], archivedUnclaimedIds: [] }, sess: { items: [] } })
  assert.deepEqual(page.state().workspaces[0].sessionIds, ['new-1', 'a'], '第二趟：仍在，且只拼一条（不重复堆叠）')
  assert.equal(page.state().pendingCreatedSessions.length, 1, '还没落地就仍挂账')
  page.applyBootData({ ws: { items, ungroupedSessionIds: [], archivedUnclaimedIds: ['new-1'] }, sess: { items: [] } })
  assert.deepEqual(page.state().pendingCreatedSessions, [], '归档一条即销账')
  assert.deepEqual(page.state().workspaces[0].sessionIds, ['a'], '销账后不再拼回')
})

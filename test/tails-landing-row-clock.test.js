// 收卡出口统一受新门约束（2026-12-24 判据 ui-sync-flow-ready）：
// ovPendingSettle 不再直接隐藏遮罩，只把 qp 出口交给统一收卡门 gKick；
// 实际收卡 gD 在隐藏前刷新可见行钟与未读态，并停表/收阶梯/发 bootRelease 诊断。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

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

const PENDING = extractArrow(SHIPPED, 'ovPendingSettle')
const ENTER = extractArrow(SHIPPED, 'ovEnter')

function pendingRunner({ ids = [], rows = [], qp = true, hidden = false } = {}) {
  const kicks = []
  const fn = new Function('ovPendBlk', 'ovPendIds', 'sessionSummaries', 'qp', 'bootOv', 'gKick', `${PENDING}\nreturn ovPendingSettle`)
  const pend = fn(
    (p) => { const list = p && p.sess && Array.isArray(p.sess.pendingIds) ? p.sess.pendingIds : ids; return list.some((id) => !rows.some((r) => r.sessionId === id)) },
    ids, rows, qp, { hidden }, (trigger) => kicks.push(trigger)
  )
  return { pend, kicks }
}

test('ovPendingSettle 只委托统一收卡门，不直接隐藏也不新增请求', () => {
  const { pend, kicks } = pendingRunner({ rows: [{ sessionId: 'a' }] })
  pend()
  assert.deepEqual(kicks, ['pending'], 'qp 出口把触发权交给统一门')
  const { pend: hidden } = pendingRunner({ rows: [], hidden: true })
  const kicks2 = []
  const fn = new Function('ovPendBlk', 'ovPendIds', 'sessionSummaries', 'qp', 'bootOv', 'gKick', `${PENDING}\nreturn ovPendingSettle`)
  fn(() => false, [], [], true, { hidden: true }, (t) => kicks2.push(t))()
  assert.deepEqual(kicks2, [], '卡已收起后不再触发')
  void hidden
})

test('ovEnter 同样只委托统一收卡门', () => {
  const kicks = []
  const fn = new Function('ovPendBlk', 'ovPendingSettle', 'gKick', `${ENTER}\nreturn ovEnter`)
  fn(() => false, () => {}, (t) => kicks.push(t))()
  assert.deepEqual(kicks, ['enter'])
})
test('gD 收卡前复核当前门仍全成：刷新可见行钟与未读态，停慢表/停轮询并上报 bootRelease 详情', () => {
  const calls = { clocks: [], badges: [], slow: 0, poll: 0, mode: [], clear: 0, diag: null }
  const rows = [{ getAttribute: () => 'a' }]
  const documentStub = { querySelectorAll: (sel) => (sel === '#workspaces .task-row[data-id]' ? rows : []) }
  const bootOv = { hidden: false }
  const src = extractArrow(SHIPPED, 'gD')
  const gD = new Function(
    'bootOv', 'tS', 'visibleRowsReady', 'oP', 'bootPollStop', 'tMode', 'gC', 'tStat', 'gK', 'syncRowClock', 'refreshUnreadBadges', 'document', 'ovRelT', 'zT',
    `${src}\nreturn gD`
  )(
    bootOv, { row2Done: true }, () => true,
    () => { calls.slow += 1 }, () => { calls.poll += 1 },
    (v) => { calls.mode.push(v) }, () => { calls.clear += 1 },
    () => ({ v: 84, f: 84, e: 0, m: 0, x: 0 }),
    (trigger, st) => { calls.diag = { trigger, st } },
    (id) => { calls.clocks.push(id) }, (id) => { calls.badges.push(id) }, documentStub, 0, () => {}
  )
  gD('pending')
  assert.equal(bootOv.hidden, true)
  assert.deepEqual(calls.clocks, ['a'], '隐藏前刷新行钟')
  assert.deepEqual(calls.badges, ['a'], '隐藏前刷新未读态')
  assert.equal(calls.slow, 1)
  assert.equal(calls.poll, 1)
  assert.equal(src.indexOf('ovLadder'), -1, '收卡器不再 halt 已撤的阶梯')
  assert.deepEqual(calls.mode, [false], '离开收卡门后清掉门控/失败态')
  assert.equal(calls.clear, 1, '清掉失败态 DOM')
  assert.deepEqual(calls.diag, { trigger: 'pending', st: { v: 84, f: 84, e: 0, m: 0, x: 0 } })
})

test('gD 在行2未定稿、当前门回落或已隐藏时不收卡', () => {
  const run = ({ hidden = false, confirmed = true, ready = true } = {}) => {
    const bootOv = { hidden }
    let cleared = 0
    const src = extractArrow(SHIPPED, 'gD')
    const gD = new Function(
      'bootOv', 'tS', 'visibleRowsReady', 'oP', 'bootPollStop', 'tMode', 'gC', 'tStat', 'gK', 'syncRowClock', 'refreshUnreadBadges', 'document', 'ovRelT',
      `${src}\nreturn gD`
    )(bootOv, { row2Done: confirmed }, () => ready, () => {}, () => {}, () => {}, () => { cleared += 1 }, () => ({ v: 84, f: 84, e: 0, m: 0, x: 0 }), () => {}, () => {}, () => {}, { querySelectorAll: () => [] }, 0)
    gD('settle')
    return { hidden: bootOv.hidden, cleared }
  }
  assert.ok(SHIPPED.indexOf('const gD=trigger=>{if(!bootOv||bootOv.hidden||!tS.row2Done||!visibleRowsReady())return;') >= 0, 'gD 到点先复核定稿与当前门')
  assert.deepEqual(run({ confirmed: false }), { hidden: false, cleared: 0 }, '行2未稳定定稿：到点也不收卡')
  assert.deepEqual(run({ ready: false }), { hidden: false, cleared: 0 }, '当前门回落（如新 hold/pending/新行）：到点撤手')
  assert.deepEqual(run({ hidden: true }), { hidden: true, cleared: 0 }, '已隐藏时不重复收卡')
})

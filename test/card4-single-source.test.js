// fix-pocket-landing-card4-single-source：同步过渡卡第四格「N 条消息」单一填法。
//
// 缺陷（真机 15 vs 0）：第四格原有两个写入方——embedded 文档由桥侧
// buildMobileBoot 一次算好；壳文档写 null，页侧 reentryTails 自算（吃壳内裁剪
// 行集 + 空集写假 0）。两个入口因此可以各说各话。
//
// 修复后契约：
//   1. 桥侧是唯一填法——embedded 与 `/?revalidate=1` 壳文档的
//      stageSummary.messages 出自同一次 preloadMessageCount 计算（判据①②）；
//   2. 壳仍不下发 tails 包（字节契约不变），只多发这个数字；
//   3. 采集 incomplete 时两形状都是 null（留白），页面不再有写 0 的路径（判据⑤）。
//
// harness 沿 test/reentry-shell-cache.test.js 范式：真桥 + 假 harness。
import test from 'node:test'
import assert from 'node:assert/strict'
import { startBridge, httpFetch } from './helpers.js'

const ROSTER_MAIN = { id: 'b-main', name: '主 Bot' }
const ROSTER_OTHERS = [{ id: 'b2', name: '副 Bot' }]
const ROSTER_ROOMS = [{ id: 'r1', name: '群一' }]
const ROSTER_SESSIONS = ['s-main', 's-other-1', 's-room-1']
const ROSTER_ROWS = ROSTER_SESSIONS.map((sessionId) => ({ sessionId, updatedAt: Date.now() - 60_000, projections: { asOfSeq: 10 } }))
const ROSTER_VALUE = {
  workspaceId: 'w-bot',
  mainBotIds: [ROSTER_MAIN.id],
  bots: [ROSTER_MAIN, ...ROSTER_OTHERS],
  rooms: ROSTER_ROOMS,
}

function embeddedBoot(html) {
  const match = html.match(/window\.__POCKET_BOOT__=([\s\S]*?)<\/script>/)
  return match ? JSON.parse(match[1]) : null
}

function pageRecord() {
  return { seq: 1, event: { type: 'user/message', time: Date.now() - 60_000, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'x' }] }, stream: 'x', header: 'h', meta: 'm' } } }
}

async function readyBridge({ tailsFail = false } = {}) {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) =>
        pathname === '/api/session/list' ? { ok: true, value: { items: ROSTER_ROWS } }
        : pathname === '/api/session/page' ? (tailsFail ? { ok: false, error: { code: 'boom' } } : { ok: true, value: { records: [pageRecord()], hasMore: false } })
        : undefined,
      botRespond: (endpoint) => (endpoint === 'state' ? { ok: true, value: ROSTER_VALUE } : undefined),
    },
  })
  t.bridge.workspaceSnapshot = {
    items: [{ workspaceId: 'w-mine', name: 'Mine', paths: [], sessionIds: ROSTER_SESSIONS }],
    pinnedSessionIds: [],
    hiddenWorkspaceIds: [],
  }
  const cookie = await t.pairMobile()
  await httpFetch(t.base + '/', { headers: { cookie } })
  return { t, cookie }
}

const bootOf = async (t, cookie, url) =>
  embeddedBoot(await (await httpFetch(t.base + url, { headers: { cookie } })).text())

test('card4 embedded and shell documents share one number from one fill', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const embedded = await bootOf(t, cookie, '/')
    const shell = await bootOf(t, cookie, '/?revalidate=1')
    assert.ok(embedded && shell, '两种文档都带 boot')
    assert.ok('tails' in embedded, 'embedded 带 tails 包')
    assert.ok(!('tails' in shell), '壳仍不下发 tails 包（字节契约不变）')
    assert.equal(typeof embedded.stageSummary.messages, 'number', 'embedded 第四格是本次算出的数')
    assert.equal(shell.stageSummary.messages, embedded.stageSummary.messages,
      '壳与 embedded 第四格同源同数（判据①）')
    assert.notEqual(shell.stageSummary.messages, null, '采集健康时壳也有真值，不再是恒 null')
  } finally {
    await t.stop()
  }
})

test('card4 incomplete tails leave the cell blank in both shapes, never fake 0', async () => {
  const { t, cookie } = await readyBridge({ tailsFail: true })
  try {
    const embedded = await bootOf(t, cookie, '/')
    const shell = await bootOf(t, cookie, '/?revalidate=1')
    assert.equal(embedded.stageSummary.messages, null, 'incomplete 时 embedded 留白（既有契约）')
    assert.equal(shell.stageSummary.messages, null, 'incomplete 时壳同样留白，不写假 0（判据⑤）')
  } finally {
    await t.stop()
  }
})

test('card4 the page script has no second fill for the messages cell', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const shell = await (await httpFetch(t.base + '/?revalidate=1', { headers: { cookie } })).text()
    const src = shell.match(/<script[^>]*src="([^"]+app\.js[^"]*)"/)
    assert.ok(src, '壳文档带 app.js 资产')
    const appJs = await (await httpFetch(t.base + src[1], { headers: { cookie } })).text()
    // 页脚本对第四格只剩 ovData 的阶梯读（从 stageSummary.messages 读入 ovState），
    // 不允许任何自算写入（旧「空集写 0 / 求和写格」两条已删，判据②页侧）。
    const writes = appJs.match(/ovState\[3\]=/g) || []
    assert.equal(writes.length, 1, 'ovState[3] 只剩 ovData 阶梯读这一处，无自算写入')
    assert.match(appJs, /ovState\[3\]=num\(/, '唯一读路：stageSummary.messages 进阶梯')
    assert.doesNotMatch(appJs, /ovState\[3\]=0/, '假 0 写入已删（判据⑤）')
    assert.match(appJs, /reentryTails/, 'tailCache 预热腿仍在')
  } finally {
    await t.stop()
  }
})

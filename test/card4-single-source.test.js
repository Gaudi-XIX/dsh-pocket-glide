// fix-pocket-landing-card4-single-source：同步过渡卡第四格「N 条消息」单一填法。
//
// 缺陷（真机 15 vs 0）：第四格原有两个写入方——桥侧 buildMobileBoot 一次算好；
// 页侧重进尾巴腿自算（吃壳内裁剪行集 + 空集写假 0）。两个入口因此可以各说各话。
//
// 统一形状后契约（判据 6）：
//   1. 桥侧是唯一填法——所有文档（含 SW 后台 `/?revalidate=1`）都由同一段
//      buildMobileBoot 产出，stageSummary.messages 出自同一次 preloadMessageCount；
//   2. 尾巴包恒随文档下发（不再有尾巴开关关掉的壳档）；
//   3. 采集 incomplete 时 messages=null（留白），页面不再有写 0 的路径（判据⑤）。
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
        : pathname === '/api/session/events' ? (tailsFail ? { ok: false, error: { code: 'boom' } } : { ok: true, value: { records: [pageRecord()], hasMore: false } })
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

test('card4 every document carries one number from one fill, with tails always onboard', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const landing = await bootOf(t, cookie, '/')
    const revalidate = await bootOf(t, cookie, '/?revalidate=1')
    assert.ok(landing && revalidate, '两种导航都带 boot')
    assert.ok('tails' in landing, '落地文档带 tails 包')
    assert.ok('tails' in revalidate, 'SW 后台文档也带 tails 包（不再有尾巴开关关掉的壳档）')
    assert.equal(typeof landing.stageSummary.messages, 'number', '第四格是本次算出的数')
    assert.equal(revalidate.stageSummary.messages, landing.stageSummary.messages,
      '两趟导航第四格同源同数（判据①，同一段 buildMobileBoot）')
    assert.notEqual(landing.stageSummary.messages, null, '采集健康时有真值')
  } finally {
    await t.stop()
  }
})

test('card4 incomplete tails leave the cell blank, never fake 0', async () => {
  const { t, cookie } = await readyBridge({ tailsFail: true })
  try {
    const landing = await bootOf(t, cookie, '/')
    const revalidate = await bootOf(t, cookie, '/?revalidate=1')
    assert.equal(landing.stageSummary.messages, null, 'incomplete 时留白（既有契约）')
    assert.equal(revalidate.stageSummary.messages, null, 'incomplete 时同样留白，不写假 0（判据⑤）')
  } finally {
    await t.stop()
  }
})

test('card4 the page script has no second fill for the messages cell', async () => {
  const { t, cookie } = await readyBridge()
  try {
    const doc = await (await httpFetch(t.base + '/', { headers: { cookie } })).text()
    const src = doc.match(/<script[^>]*src="([^"]+app\.js[^"]*)"/)
    assert.ok(src, '文档带 app.js 资产')
    const appJs = await (await httpFetch(t.base + src[1], { headers: { cookie } })).text()
    // 两行卡不再有「第四格」：行2「已同步 N 条消息」的 N 只由 latestKeys 归并（bootLatestN）算出，
    // 旧的 n/m 自算（blk.f+e / tailsD）已撤，页内只有一套真实阶段读数 tS。
    assert.equal((appJs.match(/const tS=\{/g) || []).length, 1, '页内只有一套真实阶段读数')
    assert.equal((appJs.match(/ovState\[3\]=/g) || []).length, 0, '旧静态计数槽已撤，不再有第二套读数')
    assert.match(appJs, /function bootLatestN\(ids\)\{let n=0;/, 'N 由 latestKeys 归并的唯一函数算出')
    assert.match(appJs, /function bootReceived\(n\)/, '行2 文案由唯一函数生成')
    assert.match(appJs, /latestKeys\.set\(id,set\)/, 'N 只随吸收尾巴并入 latestKeys')
    assert.doesNotMatch(appJs, /const n=blk\.f\+blk\.e/, '旧 n/m 分子自算已撤')
    assert.doesNotMatch(appJs, /if\(blk\.v>tS\.tailsD\)/, '旧 n/m 分母记账已撤')
    assert.doesNotMatch(appJs, new RegExp(['reentry', 'Tails'].join('')), '重进尾巴腿已整体退役（判据 2）')
  } finally {
    await t.stop()
  }
})

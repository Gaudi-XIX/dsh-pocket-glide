// 桥侧：按需取会话标题（session.titles，卡片 2026-12-06-fix-pocket-listing-titles-on-demand）
//
// 这一档钉的是已实测的性质：
//   ① 会话日志是 zstd 帧的拼接，zlib.zstdDecompressSync 只解首帧 —— 真机文件上整文件解
//      得到 0 个 session/title 事件，切帧后 ≥1（负向对照，主路径不许改回整文件解压）；
//   ② 标题只落在第 2 帧也能取到（临时构造双帧文件，落 os.tmpdir()）；
//   ③ 缓存命中第二次 source==='cache'（按 stat 校验，不靠时间）；
//   ④ 无文件/无事件 → title:null 且仍 ok；⑤ items 去重、>12 截断；⑥ 非法入参 invalid-arguments。
//
// lib/bridge.js 的 readSessionTitles / readTitleRequest / splitZstdFrames / lastTitleInText
// 留在模块私有作用域（未 export），所以这里走真实 RPC 路径：POST /api/rpc,
// method='session.titles', payload={items:[{sessionId,workspacePath}]}。
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync,
} from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { httpFetch } from './helpers.js'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const TITLE_BATCH_MAX = 12
const INVALID_ARGUMENTS_CODE = '__bridge/invalid-arguments'
// 本机的 $DSH_HOME：必须在下面把 env 指去临时根之前读，否则 ① 会去扫临时目录。
const REAL_HOME = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')

const frameRanges = (bytes) => {
  const ranges = []
  let at = bytes.indexOf(MAGIC, 0)
  while (at !== -1) {
    const next = bytes.indexOf(MAGIC, at + MAGIC.length)
    ranges.push([at, next === -1 ? bytes.length : next])
    at = next
  }
  return ranges
}

const frameTexts = (bytes) => {
  const texts = []
  for (const [start, end] of frameRanges(bytes)) {
    try {
      texts.push(zlib.zstdDecompressSync(bytes.subarray(start, end)).toString('utf8'))
    } catch {
      // 和桥一样：坏一帧不牵连邻帧
    }
  }
  return texts
}

/** 一段文本里所有非空 session/title 事件（按出现顺序）。 */
const titlesIn = (text) => {
  const out = []
  for (const raw of String(text).split('\n')) {
    const line = raw.trim()
    if (line.length === 0 || line.charCodeAt(0) !== 0x7b) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type !== 'session/title') continue
    if (typeof event?.data?.title !== 'string') continue
    const trimmed = event.data.title.trim()
    if (trimmed.length > 0) out.push(trimmed)
  }
  return out
}

/** 负向对照用的「整文件解压」：只解首帧。解不出来就当 0 个事件。 */
const firstFrameText = (bytes) => {
  try {
    return zlib.zstdDecompressSync(bytes).toString('utf8')
  } catch {
    return ''
  }
}

/** '$DSH_HOME/sessions/<slug>/<id>/session.v4.jsonl.zstd' 的 slug → cwd。 */
const slugToWorkspace = (slug) => {
  if (!slug.startsWith('--') || !slug.endsWith('--')) return null
  const guess = slug.slice(2, -2).split('-').join('/')
  const parts = guess.split(/[\\/:]+/).filter((part) => part.length > 0)
  return '--' + parts.join('-') + '--' === slug ? guess : null
}

/** 真机样本扫描按 home 与形状条件缓存，避免重复读同一批日志。 */
const realTitleLogCache = new Map()
const findRealTitleLog = (home, { onlySessionDir = false, requireSecondFrame = true } = {}) => {
  const cacheKey = home + '\u0000' + (onlySessionDir ? '1' : '0') + (requireSecondFrame ? '1' : '0')
  if (!realTitleLogCache.has(cacheKey)) realTitleLogCache.set(cacheKey, findRealTitleLogUncached(home, onlySessionDir, requireSecondFrame))
  return realTitleLogCache.get(cacheKey)
}

/**
 * 找一个真机日志：默认至少两帧、切帧后能取到标题、而整文件解压取不到。
 * onlySessionDir 限定 `session-<id>/` 形状；requireSecondFrame=false 允许标题在首帧。
 * 找不到返回 null（机器上没有这样的会话日志时跳过硬性断言，不伪造样本）。
 */
const findRealTitleLogUncached = (home, onlySessionDir, requireSecondFrame) => {
  const sessions = join(home, 'sessions')
  let slugs
  try {
    slugs = readdirSync(sessions, { withFileTypes: true })
  } catch {
    return null
  }
  let scanned = 0
  let scannedBytes = 0
  for (const slugDir of slugs) {
    if (!slugDir.isDirectory()) continue
    const workspacePath = slugToWorkspace(slugDir.name)
    if (workspacePath === null) continue
    let ids
    try {
      ids = readdirSync(join(sessions, slugDir.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const idDir of ids) {
      if (!idDir.isDirectory()) continue
      if (onlySessionDir && !idDir.name.startsWith('session-')) continue
      const file = join(sessions, slugDir.name, idDir.name, 'session.v4.jsonl.zstd')
      let size
      try {
        size = statSync(file).size
      } catch {
        continue
      }
      if (size > 16 * 1024 * 1024) continue
      scanned += 1
      scannedBytes += size
      if (scanned > 400 || scannedBytes > 160 * 1024 * 1024) return null
      const bytes = readFileSync(file)
      if (frameRanges(bytes).length < 2) continue
      const splitTitles = titlesIn(frameTexts(bytes).join('\n'))
      if (splitTitles.length === 0) continue
      if (requireSecondFrame && titlesIn(firstFrameText(bytes)).length !== 0) continue
      return {
        file,
        sessionId: idDir.name,
        workspacePath,
        expected: splitTitles[splitTitles.length - 1],
      }
    }
  }
  return null
}

/**
 * 起一个只服务标题 RPC 的桥。helpers.startBridge 也能起桥，但 titleRootListing 在桥模块
 * 里缓存根目录 5 分钟，同一个模块实例没法在测试中途换一个 $DSH_HOME；按 home 用不同 URL
 * 导入各拿一份模块实例，缓存互不串味。
 */
async function startTitlesBridge(home, moduleKey = '', log = undefined) {
  const suffix = moduleKey ? '&key=' + encodeURIComponent(moduleKey) : ''
  const moduleUrl = new URL('../lib/bridge.js?home=' + encodeURIComponent(home) + suffix, import.meta.url).href
  const { LanMobileBridge } = await import(moduleUrl)
  process.env.DSH_HOME = home
  const bridge = new LanMobileBridge({
    harnessUrl: () => 'http://127.0.0.1:9',
    innerAuth: { ready: async () => undefined, invalidate: () => {} },
    locale: 'zh',
    port: 0,
    pairingPinStore: { load: () => ({}), save: () => true },
    botWorkspaceStore: null,
    tunnelLog: () => {},
    eventHoldMs: 0,
    log,
  })
  const snap = await bridge.start()
  const base = 'http://127.0.0.1:' + snap.port
  const token = new URL(snap.pairingUrl).searchParams.get('token')
  const paired = await httpFetch(base + '/pair?token=' + token, {
    headers: { 'user-agent': 'PocketTitles/1.0' },
  })
  assert.equal(paired.status, 302, 'pairing must hand the handset a cookie')
  const cookie = (paired.headers.get('set-cookie') ?? '').split(';')[0]
  return {
    home,
    base,
    cookie,
    stop: () => bridge.stop(),
    /** 一次 session.titles，返回 {status, body}。每次调用前把 $DSH_HOME 对回这座桥的根。 */
    async titles(items) {
      process.env.DSH_HOME = home
      const response = await httpFetch(base + '/api/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ method: 'session.titles', payload: { items } }),
      })
      return { status: response.status, body: await response.json() }
    },
    async raw(method, payload) {
      process.env.DSH_HOME = home
      const response = await httpFetch(base + '/api/rpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ method, payload }),
      })
      return { status: response.status, body: await response.json() }
    },
  }
}

// ---------------------------------------------------------------------------
// 临时数据根：两帧文件（标题只在第 2 帧）+ 单帧无标题文件
// ---------------------------------------------------------------------------
const tmpRoot = mkdtempSync(join(tmpdir(), 'pocket-session-titles-'))
const tmpHome = join(tmpRoot, 'home')
const TMP_WORKSPACE = 'T:/tmp'
const TMP_SLUG = '--T-tmp--'
const twoFrameId = 'sess-two-frames'
const noTitleId = 'sess-no-title'

const twoFrameFile = join(tmpHome, 'sessions', TMP_SLUG, twoFrameId, 'session.v4.jsonl.zstd')
const noTitleFile = join(tmpHome, 'sessions', TMP_SLUG, noTitleId, 'session.v4.jsonl.zstd')
const FIRST_FRAME_TEXT = JSON.stringify({ type: 'session/message', seq: 1, data: { text: '第一帧，没有标题' } })
const SECOND_FRAME_TEXT = JSON.stringify({ type: 'session/title', seq: 2, data: { title: '第二帧的标题' } })
const NO_TITLE_TEXT = JSON.stringify({ type: 'session/message', seq: 1, data: { text: '只有消息' } })

mkdirSync(join(tmpHome, 'sessions', TMP_SLUG, twoFrameId), { recursive: true })
mkdirSync(join(tmpHome, 'sessions', TMP_SLUG, noTitleId), { recursive: true })
const twoFrameBytes = Buffer.concat([
  zlib.zstdCompressSync(Buffer.from(FIRST_FRAME_TEXT + '\n', 'utf8')),
  zlib.zstdCompressSync(Buffer.from(SECOND_FRAME_TEXT + '\n', 'utf8')),
])
writeFileSync(twoFrameFile, twoFrameBytes)
writeFileSync(noTitleFile, zlib.zstdCompressSync(Buffer.from(NO_TITLE_TEXT + '\n', 'utf8')))

// 2026-12-06 卡 T1：另起一个工作区 slug，标题文件只落在它目录下 —— 证明「没给路径」是按 id
// 在 titleRootListing() 的目录集里兜底扫，不是退回 TMP_SLUG。
const TMP_OTHER_SLUG = '--T-other--'
const fallbackId = 'sess-fallback-title'
const onlyId = 'sess-fallback-only-id'
const fallbackFile = join(tmpHome, 'sessions', TMP_OTHER_SLUG, fallbackId, 'session.v4.jsonl.zstd')
const onlyIdFile = join(tmpHome, 'sessions', TMP_OTHER_SLUG, onlyId, 'session.v4.jsonl.zstd')
mkdirSync(join(tmpHome, 'sessions', TMP_OTHER_SLUG, fallbackId), { recursive: true })
mkdirSync(join(tmpHome, 'sessions', TMP_OTHER_SLUG, onlyId), { recursive: true })
writeFileSync(fallbackFile, twoFrameBytes)
writeFileSync(onlyIdFile, twoFrameBytes)

// c' 形状：无 workspacePath 时按 `session-<id>/session.v4.jsonl.zstd` 兜底。
// 再放一个错形状目录做负向守卫：里面虽有标题，也不许被 stat 路径枚举命中。
const cPrimeId = 'sess-cprime-title'
const cPrimeWrongId = 'sess-cprime-wrong-shape'
const cPrimeDir = join(tmpHome, 'sessions', TMP_OTHER_SLUG, 'session-' + cPrimeId)
const cPrimeWrongDir = join(tmpHome, 'sessions', TMP_OTHER_SLUG, 'session-' + cPrimeWrongId + '-bad')
mkdirSync(cPrimeDir, { recursive: true })
mkdirSync(cPrimeWrongDir, { recursive: true })
writeFileSync(join(cPrimeDir, 'session.v4.jsonl.zstd'), twoFrameBytes)
writeFileSync(join(cPrimeWrongDir, 'session.v4.jsonl.zstd'), twoFrameBytes)

const tmpBridge = await startTitlesBridge(tmpHome)

after(async () => {
  await tmpBridge.stop()
  console.log('titles test temp dir removed: ' + tmpRoot)
  rmSync(tmpRoot, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// ① 负向对照 + 真机文件经桥取到标题
// ---------------------------------------------------------------------------
test('① 真机会话日志：整文件解压只看首帧（0 个 title 事件），切帧后才取到标题；桥按真实 RPC 取回同一个标题', async (t) => {
  const found = findRealTitleLog(REAL_HOME)
  if (found === null) {
    t.skip('本机 ' + join(REAL_HOME, 'sessions') + ' 下没有「标题不在首帧」的多帧会话日志，跳过真机样本断言')
    return
  }

  const bytes = readFileSync(found.file)
  assert.ok(frameRanges(bytes).length >= 2, '样本日志必须是多帧拼接（单帧就证明不了切帧的必要性）')
  assert.deepEqual(titlesIn(firstFrameText(bytes)), [], '整文件 zstdDecompressSync 只解首帧：0 个 title 事件')
  const splitTitles = titlesIn(frameTexts(bytes).join('\n'))
  assert.ok(splitTitles.length >= 1, '切帧后必须能读到 title 事件')
  assert.equal(splitTitles[splitTitles.length - 1], found.expected)

  const bridge = await startTitlesBridge(REAL_HOME)
  try {
    const answer = await bridge.titles([{ sessionId: found.sessionId, workspacePath: found.workspacePath }])
    assert.equal(answer.status, 200)
    assert.equal(answer.body.ok, true)
    const rows = answer.body.value.items
    assert.equal(rows.length, 1)
    assert.equal(rows[0].sessionId, found.sessionId)
    assert.equal(rows[0].title, found.expected, '桥必须取到日志里最后一个 session/title')
    assert.equal(rows[0].source, 'log', '第一次读这座桥的缓存：必须来自日志')
  } finally {
    await bridge.stop()
  }
})

// ---------------------------------------------------------------------------
// ② 标题只在第 2 帧
// ---------------------------------------------------------------------------
test('② 标题只出现在第 2 帧（临时 zstd 文件）：切帧后取到；同文件整文件解压仍是 0 个 title 事件', async () => {
  assert.equal(frameRanges(twoFrameBytes).length, 2, '临时样本必须是两帧')
  assert.deepEqual(titlesIn(firstFrameText(twoFrameBytes)), [], '整文件解压只解首帧：第 1 帧没有标题')
  assert.deepEqual(titlesIn(frameTexts(twoFrameBytes)[1]), ['第二帧的标题'], '第 2 帧确有标题')

  const answer = await tmpBridge.titles([{ sessionId: twoFrameId, workspacePath: TMP_WORKSPACE }])
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, true)
  assert.deepEqual(answer.body.value.items, [
    { sessionId: twoFrameId, title: '第二帧的标题', source: 'log' },
  ])
})

// ---------------------------------------------------------------------------
// ③ 缓存
// ---------------------------------------------------------------------------
test('③ 缓存：同一 id 连问两次，第二次 source 必须是 cache（按 stat 校验，不是按时间）', async () => {
  const first = await tmpBridge.titles([{ sessionId: twoFrameId, workspacePath: TMP_WORKSPACE }])
  assert.equal(first.status, 200)
  assert.equal(first.body.value.items[0].title, '第二帧的标题')

  const second = await tmpBridge.titles([{ sessionId: twoFrameId, workspacePath: TMP_WORKSPACE }])
  assert.equal(second.status, 200)
  assert.equal(second.body.ok, true)
  assert.equal(second.body.value.items[0].source, 'cache')
  assert.equal(second.body.value.items[0].title, '第二帧的标题')
})

// ---------------------------------------------------------------------------
// ④ 无文件 / 无事件
// ---------------------------------------------------------------------------
test('④ 无文件或无事件的 id：title:null，整体仍 ok:true', async () => {
  const answer = await tmpBridge.titles([
    { sessionId: noTitleId, workspacePath: TMP_WORKSPACE },
    { sessionId: 'no-such-session-id', workspacePath: TMP_WORKSPACE },
    { sessionId: 'no-such-session-id', workspacePath: 'Z:/nowhere' },
  ])
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, true)
  const rows = answer.body.value.items
  assert.equal(rows.length, 2, '同一 id 只回一条（去重先于取标题）')
  for (const row of rows) {
    assert.equal(row.title, null, row.sessionId + ' 没有标题')
    assert.equal(row.source, 'log')
  }
})

// ---------------------------------------------------------------------------
// ⑤ items 去重与 >12 截断
// ---------------------------------------------------------------------------
test('⑤ items 去重且超过 12 条时只回前 12 个唯一 id（端点不是目录扫描）', async () => {
  const many = []
  for (let i = 0; i < 20; i += 1) {
    many.push({ sessionId: 'sess-' + i, workspacePath: TMP_WORKSPACE })
    if (i % 3 === 0) many.push({ sessionId: 'sess-' + i, workspacePath: TMP_WORKSPACE })
  }
  const answer = await tmpBridge.titles(many)
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, true)
  const rows = answer.body.value.items
  assert.equal(rows.length, TITLE_BATCH_MAX)
  assert.equal(new Set(rows.map((row) => row.sessionId)).size, TITLE_BATCH_MAX, '不许有重复 id')
  assert.deepEqual(rows.map((row) => row.sessionId),
    [...Array(TITLE_BATCH_MAX).keys()].map((i) => 'sess-' + i), '截断按请求顺序取前 12 个唯一 id')
})

// ---------------------------------------------------------------------------
// ⑥ 非法入参
// ---------------------------------------------------------------------------
test('⑥ 非法入参 → 400 + invalid-arguments；空 items 是空批次（ok:true, items:[]）', async () => {
  const badId = await tmpBridge.titles([{ sessionId: 123, workspacePath: TMP_WORKSPACE }])
  assert.equal(badId.status, 400)
  assert.equal(badId.body.ok, false)
  assert.equal(badId.body.errorCode, INVALID_ARGUMENTS_CODE)
  assert.match(String(badId.body.error), /sessionId/)

  const notObject = await tmpBridge.titles([null])
  assert.equal(notObject.status, 400)
  assert.equal(notObject.body.errorCode, INVALID_ARGUMENTS_CODE)
  assert.match(String(notObject.body.error), /objects/)

  const notArray = await tmpBridge.raw('session.titles', { items: 'nope' })
  assert.equal(notArray.status, 400)
  assert.equal(notArray.body.ok, false)
  assert.equal(notArray.body.errorCode, INVALID_ARGUMENTS_CODE)
  assert.match(String(notArray.body.error), /array/)

  const longPath = await tmpBridge.titles([{ sessionId: 'sess-x', workspacePath: 'p'.repeat(2000) }])
  assert.equal(longPath.status, 400)
  assert.equal(longPath.body.errorCode, INVALID_ARGUMENTS_CODE)
  assert.match(String(longPath.body.error), /workspacePath/)

  // 空集是 vacuous complete：没有非法入参，就没有可取的行 —— 不是错误。
  const empty = await tmpBridge.titles([])
  assert.equal(empty.status, 200)
  assert.equal(empty.body.ok, true)
  assert.deepEqual(empty.body.value.items, [])
})
// ---------------------------------------------------------------------------
// ⑦ 空串＝未提供：按 id 兜底定位（2026-12-06 卡 T1；旧壳发空串不许整批 400）
// ---------------------------------------------------------------------------
test('⑦ workspacePath 为空串按未提供处理：按 sessionId 在目录集兜底命中标题', async () => {
  const blank = await tmpBridge.titles([{ sessionId: fallbackId, workspacePath: '' }])
  assert.equal(blank.status, 200, '空串不是非法入参：旧壳还发空串，不许据此整批 400')
  assert.equal(blank.body.ok, true)
  assert.deepEqual(blank.body.value.items, [
    { sessionId: fallbackId, title: '第二帧的标题', source: 'log' },
  ], '标题文件在另一个 slug 目录下，兜底扫目录集才取得到')
})

test('⑧ 缺 workspacePath 键也按未提供处理：命中后由缓存给同一标题', async () => {
  const absent = await tmpBridge.titles([{ sessionId: fallbackId }])
  assert.equal(absent.status, 200)
  assert.equal(absent.body.ok, true)
  assert.equal(absent.body.value.items[0].sessionId, fallbackId)
  assert.equal(absent.body.value.items[0].title, '第二帧的标题')
  assert.equal(absent.body.value.items[0].source, 'cache', '第二次问同一个 id 走缓存')
})

test('⑨ 只给 sessionId：按目录集＋id 形状在磁盘上现找并现读', async () => {
  const hit = await tmpBridge.titles([{ sessionId: onlyId }])
  assert.equal(hit.status, 200)
  assert.equal(hit.body.ok, true)
  assert.deepEqual(hit.body.value.items, [
    { sessionId: onlyId, title: '第二帧的标题', source: 'log' },
  ], '没进过缓存的新 id 也必须现读，source 不是 cache')
})

test('⑩ 无 workspacePath 的 session- 目录兜底：命中真名；错形状目录必须不命中', async () => {
  const real = findRealTitleLog(REAL_HOME, { onlySessionDir: true, requireSecondFrame: false })
  if (real !== null) {
    const logs = []
    const bridge = await startTitlesBridge(REAL_HOME, 'cprime', (level, message) => logs.push({ level, message }))
    try {
      const hit = await bridge.titles([{ sessionId: real.sessionId }])
      assert.equal(hit.status, 200)
      assert.equal(hit.body.ok, true)
      const row = hit.body.value.items[0]
      assert.equal(row.sessionId, real.sessionId)
      assert.equal(row.title, real.expected, '真实 session- 目录必须经无 workspacePath 兜底取到标题')
      assert.equal(row.source, 'log', '无 workspacePath 且无缓存，必须现读日志')
      const line = logs.find((entry) => entry.level === 'info' && entry.message.startsWith('session.titles items='))
      assert.ok(line, '成功路径必须记一条 info 级 session.titles 计数')
      assert.match(line.message, /^session\.titles items=1 found=1 ms=\d+$/, '日志只含短标量，不含标题')
    } finally {
      await bridge.stop()
    }
  } else {
    const hit = await tmpBridge.titles([{ sessionId: cPrimeId }])
    assert.equal(hit.status, 200)
    assert.equal(hit.body.ok, true)
    assert.deepEqual(hit.body.value.items, [
      { sessionId: cPrimeId, title: '第二帧的标题', source: 'log' },
    ], '临时 home 只放 session-<id> 形状，仍须经兜底取到标题')
  }

  const wrong = await tmpBridge.titles([{ sessionId: cPrimeWrongId }])
  assert.equal(wrong.status, 200)
  assert.equal(wrong.body.ok, true)
  assert.deepEqual(wrong.body.value.items, [
    { sessionId: cPrimeWrongId, title: null, source: 'log' },
  ], '错形状目录里有标题也不能命中：stat 路径形状必须精确')
})

test('⑪ 兜底定位未命中：title:null、仍 ok:true，绝不造名字', async () => {
  const answer = await tmpBridge.titles([{ sessionId: 'no-such-fallback-id' }])
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, true)
  const rows = answer.body.value.items
  assert.equal(rows.length, 1)
  assert.equal(rows[0].sessionId, 'no-such-fallback-id')
  assert.equal(rows[0].title, null)
  assert.equal(rows[0].source, 'log')
})

// 2026-11-26 — session.tails 增量水印协议（页侧）。
// 从 renderMobilePage 出货文本切出尾巴缓存块与 requestVisibleTails 真源码执行，
// 只替 localStorage / contentBlocks / eventSeq / noteSessionMessageAt / rpc 等外部依赖。
// 2026-11-26 统一形状：重进尾巴腿整条退役，第四格数字恒来自桥侧
// stageSummary.messages；本档改为守卫仍存活的 requestVisibleTails（可见行尾巴腿）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderMobilePage } from '../lib/pages.js'

const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const KEY = 'dsh_pocket_tail_base'
const AT = 1_760_000_000_000

function script() {
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((source) => source.includes('function absorbTail('))
  assert.ok(block, '出货页里找不到 absorbTail 定义')
  return block
}

function tailSource() {
  const source = script()
  const start = source.indexOf('const TAIL_TEXT_LIMIT=')
  assert.ok(start >= 0, '找不到尾巴缓存块起点')
  const marker = 'function tailHave(ids){'
  const at = source.indexOf(marker)
  assert.ok(at >= 0, '找不到 tailHave')
  const end = source.indexOf('\n', at)
  return source.slice(start, end < 0 ? source.length : end)
}

function functionSource(name) {
  const source = script()
  const start = source.indexOf(name)
  assert.ok(start >= 0, '找不到 ' + name)
  let depth = 0
  let quote = null
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(name + ' 的括号没配平')
}

const TAIL_SRC = tailSource()
const REQUEST_SRC = functionSource('function requestVisibleTails(')
const TFRESH_SRC = functionSource('function tFresh(')
const TCAN_SRC = functionSource('function tCan(')
const ROWSTAMP_SRC = functionSource('function rowStampOf(')

function eventSeq(entry) {
  const e = entry && (entry.event || entry)
  const s = e && e.seq
  return typeof s === 'number' ? s : -1
}

function rec(seq, text) {
  return {
    event: {
      seq,
      type: 'user/message',
      time: AT + seq,
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }
    }
  }
}

function tailEnv(seed = {}) {
  const store = new Map(Object.entries(seed))
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  }
  const notes = []
  const build = new Function(
    'localStorage', 'contentBlocks', 'eventSeq', 'noteSessionMessageAt', 'sessionSummaries',
    // 屏尺另有专测（test/screen-fill-window.test.js）；这一档只验水印形状，落包不裁。
    'const trimTo=(pack)=>pack\n' + TAIL_SRC + '\nreturn {tailCache,tailArmedAt,tailHave,absorbTail,loadTailBase,saveTailBase,tailPack,extractTail,TAIL_BASE_MAX,TAIL_BASE_KEY}'
  )
  const api = build(
    localStorage,
    (blocks) => (Array.isArray(blocks) ? blocks : []).map((b) => ({ kind: b.type, text: b.text })),
    eventSeq,
    (id, time) => notes.push([id, time]),
    []
  )
  return { ...api, store, notes, base: () => JSON.parse(store.get(KEY) || '{}') }
}

const baseEntry = (pack, u = AT) => ({ text: 'saved', time: AT, pack, filled: true, u })

test('localStorage base restores into tailCache and tailArmedAt on startup', () => {
  const events = [rec(1, 'one'), rec(2, 'two')]
  const env = tailEnv({ [KEY]: JSON.stringify({ s1: baseEntry(events, 777) }) })
  assert.equal(env.tailCache.get('s1').filled, true)
  assert.deepEqual(env.tailCache.get('s1').pack, events)
  assert.equal(env.tailArmedAt.s1, 777)
  assert.deepEqual(env.tailHave(['s1']), { s1: { s: 2, n: 2, f: 1, u: 777 } })
})

test('saveTailBase evicts in insertion order at TAIL_BASE_MAX=12', () => {
  const env = tailEnv()
  assert.equal(env.TAIL_BASE_MAX, 12)
  for (let i = 0; i < 15; i += 1) env.saveTailBase('s' + i, baseEntry([rec(1, 'x')], i + 1))
  const keys = Object.keys(env.base())
  assert.equal(keys.length, 12)
  assert.equal(keys[0], 's3', 'the oldest three bases are gone')
  assert.equal(keys[11], 's14')
  assert.deepEqual(env.base().s14.u, 15)
})

test('full and delta land on the same key with the same shape', () => {
  const events = [rec(1, 'a'), rec(2, 'b'), rec(3, 'c'), rec(4, 'd')]
  const full = tailEnv()
  full.absorbTail('s1', { updatedAt: AT, seq: AT, events, hasMore: false }, 0)
  const delta = tailEnv()
  delta.absorbTail('s1', { updatedAt: AT, seq: AT, events: events.slice(0, 2), hasMore: false }, 0)
  delta.absorbTail('s1', { updatedAt: AT, seq: AT, delta: events.slice(2), base: { s: 2, n: 2, f: 1 }, hasMore: false }, 0)
  const a = full.tailCache.get('s1')
  const b = delta.tailCache.get('s1')
  assert.deepEqual(Object.keys(a).sort(), ['at', 'filled', 'lmAt', 'pack', 'text', 'time'])
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort())
  assert.equal(a.filled, true)
  assert.equal(b.filled, true)
  assert.equal(a.text, b.text)
  assert.equal(a.time, b.time)
  assert.equal(full.tailArmedAt.s1, AT)
  assert.equal(delta.tailArmedAt.s1, AT)
  assert.deepEqual(delta.notes.at(-1), ['s1', a.time])
  assert.deepEqual(Object.keys(delta.base().s1).sort(), ['filled', 'pack', 'text', 'time', 'u'])
  assert.equal(delta.base().s1.u, AT)
})

test('equal: merged delta pack deep-equals the full path pack', () => {
  const events = [rec(1, 'a'), rec(2, 'b'), rec(3, 'c'), rec(4, 'd')]
  const full = tailEnv()
  full.absorbTail('s1', { updatedAt: AT, seq: AT, events, hasMore: false }, 0)
  const delta = tailEnv()
  delta.absorbTail('s1', { updatedAt: AT, seq: AT, events: events.slice(0, 2), hasMore: false }, 0)
  delta.absorbTail('s1', { updatedAt: AT, seq: AT, delta: events.slice(2), base: { s: 2, n: 2, f: 1 }, hasMore: false }, 0)
  assert.deepEqual(delta.tailCache.get('s1').pack, full.tailCache.get('s1').pack)
  assert.deepEqual(delta.base().s1.pack, full.base().s1.pack)
})

test('evicted local pack with a surviving base is NOT marked filled — next round re-pulls without have', () => {
  const events = [rec(1, 'a'), rec(2, 'b'), rec(3, 'c')]
  const seed = tailEnv()
  seed.absorbTail('s1', { updatedAt: AT, events, hasMore: false })
  const baseBefore = seed.base().s1

  // Simulate TAIL_CACHE_MAX eviction: pack is gone from the Map, localStorage base stays.
  // tailEnv(seed) seeds the localStorage store keyed by TAIL_BASE_KEY and loadTailBase()
  // restores it on construction — so seed only the base, then evict the in-memory pack.
  const delta = tailEnv({ [KEY]: JSON.stringify({ s1: baseBefore }) })
  assert.ok(delta.tailCache.get('s1'), 'base restored into the Map on construction')
  delta.tailCache.delete('s1')
  delete delta.tailArmedAt['s1']
  assert.equal(delta.tailCache.get('s1'), undefined, 'local pack was evicted')
  assert.ok(delta.base().s1, 'but the persisted base is still there')
  delta.absorbTail('s1', {
    updatedAt: AT,
    delta: [rec(4, 'd')],
    base: { s: 3, n: 3, f: 1 },
    hasMore: false,
  })
  assert.equal(delta.tailCache.get('s1'), undefined, 'no filled pack is written from a delta without a local pack')
  assert.equal(delta.tailArmedAt['s1'], undefined, 'and the armed stamp is cleared so the next round does not skip')
  assert.deepEqual(delta.base().s1, baseBefore, 'the persisted base is left untouched for the full re-pull')
  assert.equal(Object.prototype.hasOwnProperty.call(delta.tailHave(['s1']), 's1'), false, 'next round sends no have for this session')
})

test('one shipped session.tails call site ships have:tailHave; the re-entry leg is retired', () => {
  const exported = [...SHIPPED.matchAll(/rpc\('session\.tails',\{sessions:(\w+),have:tailHave\(\1\)\}/g)]
  assert.equal(exported.length, 1, '统一形状后只剩 requestVisibleTails 的可见行尾巴腿')
  assert.deepEqual(exported.map((m) => m[1]), ['batch'])
  assert.equal(SHIPPED.includes(['function reentry', 'Tails('].join('')), false, '重进尾巴腿整条退役（第四格归桥侧 stageSummary.messages）')
  // 桥侧 boot 块里的 bgTails 调用点也一并核对：两处都还在，且都带 have。
  const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
  const all = [...source.matchAll(/rpc\('session\.tails',\{sessions:(\w+),have:tailHave\(\1\)\}/g)]
  assert.equal(all.length, 2, 'lib/pages.js 里 requestVisibleTails 与 boot 侧各一处')
  assert.deepEqual(all.map((m) => m[1]), ['batch', 'ids'])
})

test('requestVisibleTails passes have on the wire and never writes the fourth cell', async () => {
  assert.ok(!/\b(?:value|v)?\.?messages\s*=/.test(REQUEST_SRC), 'page must not write messages')
  assert.ok(!REQUEST_SRC.includes('value.messages'), 'page does not consume the bridge messages cell')
  const calls = []
  const build = new Function(
    'activeSession', 'tailRound', 'sessionSummaries', 'tailPending', 'tailArmedAt', 'tailFailed', 'tailCache', 'tailSettled',
    'TAIL_RETRY_MAX', 'TAIL_ROUNDS_MAX', 'TAIL_BATCH_MAX', 'TAIL_REQUEUE_MAX',
    'rpc', 'tailHave', 'absorbTail',
    ROWSTAMP_SRC + '\n' + TCAN_SRC + '\n' + TFRESH_SRC + '\nlet tHold=false,tSeq=0;const tJobs=new Set(),tTerm=e=>e===\'no-cursor\'||e===\'subagent\'||e===\'unknown\';function tFail(){}\n' + REQUEST_SRC + '\nreturn requestVisibleTails'
  )
  const fn = build(
    '', Promise.resolve(), [{ sessionId: 's1', updatedAt: 5, projections: { asOfSeq: 5 } }], new Set(), {}, {}, new Map(), {},
    3, 8, 10, 2,
    (method, payload) => {
      calls.push({ method, payload })
      return Promise.resolve({ tails: {} })
    },
    (ids) => ({ s1: { s: 2, n: 2, f: 1, u: 9 } }),
    () => {}
  )
  const host = { querySelectorAll: () => [{ getAttribute: () => 's1' }] }
  await fn(host)
  assert.equal(calls.length, 1, 'one tails rpc for the visible row')
  assert.equal(calls[0].method, 'session.tails')
  assert.deepEqual(calls[0].payload.sessions, ['s1'])
  assert.deepEqual(calls[0].payload.have, { s1: { s: 2, n: 2, f: 1, u: 9 } })
})

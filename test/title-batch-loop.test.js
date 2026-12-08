// 页侧标题补齐的批量上限回归（2026-12-08 真机 73 行只拉到 24 行打回）
//
// 真机主 BOT 卡 73 行、titleMissing() 每批最多 12 个；ensureTitles() 必须循环
// 拉到 titleMissing() 为空，而不是发完一批就 render。这里用 73 个临时 ph 行
// （sessionSummaries 故意为空，模拟 BOT part 行）直接跑真身函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

function extract(source, name) {
  const start = source.indexOf('async function ' + name + '(') !== -1
    ? source.indexOf('async function ' + name + '(')
    : source.indexOf('function ' + name + '(')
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

function harness(rows, answer) {
  const calls = []
  const body = [
    'const TITLE_BATCH_MAX=12;',
    'let titleFlight=null;',
    'let b=0;',
    'const L={untitled:"未命名会话"};',
    'let rendered=[];',
    extract(SHIPPED, 'paintTitle'),
    extract(SHIPPED, 'titleMissing'),
    extract(SHIPPED, 'titleFor'),
    'const renderWorkspaces=()=>{rendered=rows.map(r=>titleFor(r))};',
    extract(SHIPPED, 'ensureTitles'),
    'return {ensureTitles,titleMissing,titleFor,renderWorkspaces,rendered:()=>rendered,b:()=>b};',
  ].join('\n')
  const rpc = async (method, payload, timeout) => {
    calls.push({ method, items: payload.items, timeout })
    return { items: answer(payload.items, calls.length) }
  }
  const api = new Function('sessionTitleCache', 'sessionSummaries', 'rpc', 'rows', body)(
    new Map(), [], rpc, rows,
  )
  return { api, calls }
}

const botRows = (n) => Array.from({ length: n }, (_, i) => ({
  sessionId: 'bot:' + i,
  updatedAt: 0,
  blank: true,
  missingSummary: true,
}))

test('73 行 BOT 卡：ensureTitles 循环拉完所有批，渲染后 unnamed=0', async () => {
  const rows = botRows(73)
  const { api, calls } = harness(rows, (items) => items.map((it) => ({ sessionId: it.sessionId, title: '真名-' + it.sessionId })))
  await api.ensureTitles(rows)
  const rendered = api.rendered()
  assert.ok(calls.length >= 3, '73 行至少需要 3 批，实际 ' + calls.length)
  assert.ok(calls.every((c) => c.method === 'session.titles' && c.timeout === 7000), '每批都走 session.titles 且 7000ms')
  assert.ok(calls.every((c) => c.items.length <= 12), '每批不超过 TITLE_BATCH_MAX')
  assert.equal(calls.reduce((n, c) => n + c.items.length, 0), 73, '73 行全部进入请求')
  assert.equal(rendered.length, 73, '渲染仍是 73 行')
  assert.equal(rendered.filter((t) => t === '未命名会话').length, 0, '批完后不允许再有「未命名会话」')
})

test('桥连续空答时循环有上界：批数 = ceil(rows/12)+2，不会死循环', async () => {
  const rows = botRows(30)
  const { api, calls } = harness(rows, () => [])
  await api.ensureTitles(rows)
  assert.equal(calls.length, Math.ceil(30 / 12) + 2, '空答时只跑到上界就停')
  assert.equal(api.rendered().filter((t) => t === '未命名会话').length, 30, '没拿到标题就保持未命名，不编造')
})

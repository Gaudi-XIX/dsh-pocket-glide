// T3 S2-3：session.history 单列 20 秒超时档，其余 method 档位不变。
// 页面脚本在模板字符串里无法直接 import，按本仓 house pattern 从渲染产物抽真表达式，
// 用 new Function 真算四种 method 的 budget（行为级断言，不是字符串匹配）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })
const SOURCE = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
const RPC_TIMEOUT_MS = 12000
const RPC_SLOW_TIMEOUT_MS = 180000

function budgetExpression() {
  const fnAt = js.indexOf('async function rpc(')
  assert.notEqual(fnAt, -1, 'the rendered script must carry rpc()')
  const at = js.indexOf('const cap=', fnAt)
  const end = js.indexOf(';', at)
  assert.ok(at > fnAt && end > at, 'rpc() must carry the budget selection expression')
  return js.slice(at + 'const cap='.length, end)
}

function budgetFor() {
  return new Function(
    'method', 'timeoutMs', 'RPC_TIMEOUT_MS', 'RPC_SLOW_TIMEOUT_MS',
    `return ${budgetExpression()}`,
  )
}

test('session.history gets its own 20 s budget; every other method keeps its tier', () => {
  const budget = budgetFor()
  assert.equal(budget('session.history', undefined, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 20000)
  assert.equal(budget('session.list', undefined, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 12000)
  assert.equal(budget('file.upload', undefined, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 180000)
  assert.equal(budget('command.execute', undefined, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 180000)
  assert.equal(budget('session.prompt', undefined, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 180000)
})

test('an explicit timeoutMs still overrides every tier', () => {
  const budget = budgetFor()
  assert.equal(budget('session.history', 4321, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 4321)
  assert.equal(budget('session.list', 5000, RPC_TIMEOUT_MS, RPC_SLOW_TIMEOUT_MS), 5000)
})

test('the two timeout constants stay literally unchanged', () => {
  assert.ok(
    SOURCE.includes('const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000,STREAM_DOWN_GRACE_MS=8000,STREAM_DOWN_COOLDOWN_MS=300000,STREAM_DOWN_STABLE_MS=20000;'),
    'the constant line must stay byte-for-byte identical',
  )
  assert.equal((SOURCE.match(/RPC_TIMEOUT_MS=12000/g) || []).length, 1, 'the literal appears exactly once')
})

test('the stage landing second rpc path is untouched', () => {
  // :3992 的 FETCH_TIMEOUT_MS 路径不受影响：按出现次数计数。2026-11-18 R1 起配对页
  // 不再预取 /api/boot（跳转前不 await 四腿），原配对页那两处预载 fetch 随同移除，
  // 实测 18 → 15（git diff：-bootFetch 1 处、-ready=Promise.all([shellReady 2 处）；
  // 2026-11-19 D4 再把重连页的 boot 腿删掉（-bootFetch 1 处、-withTimeout(fetch 2 处），
  // 实测 15 → 12；共享段的常量、rpc、verifyPin、awaitPairConfirmation 一字未动。
  assert.equal((SOURCE.match(/FETCH_TIMEOUT_MS/g) || []).length, 12, 'FETCH_TIMEOUT_MS occurrences reflect the R1 + D4 removals')
  assert.ok(
    SOURCE.includes("const rpc=async(method,payload={},quiet)=>{"),
    'the stage-path rpc still exists with its own signature',
  )
})

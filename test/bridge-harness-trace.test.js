// 桥对宿主的调用诊断：每次 invokeHarnessCall 记一行可 grep 的 trace，含
// traceId/received/forwardStart/firstByte/end/queueMs/abort；失败行与 trace 行同 id。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LanMobileBridge } from '../lib/bridge.js'

function makeBridge(respond) {
  const lines = []
  const bridge = new LanMobileBridge({
    harnessUrl: () => 'http://harness.invalid',
    innerAuth: { ready: async () => undefined, invalidate() {} },
    pairingPinStore: { load: () => ({}), save: () => true },
    botWorkspaceStore: null,
    tunnelLog: () => {},
    log: (level, message) => lines.push({ level, message }),
  })
  const requests = []
  bridge.harnessFetch = async (_url, init) => {
    const body = JSON.parse(String(init.body))
    requests.push(body)
    return respond(body)
  }
  return { bridge, lines, requests }
}

const TRACE_RE = /^harness call traceId=([0-9a-f-]+) endpoint=(\S+) received=(\d+) forwardStart=(\d+) firstByte=(\d+) end=(\d+) queueMs=(\d+) abort=(\d+)$/

function parseTrace(lines) {
  const line = lines.find((entry) => entry.message.startsWith('harness call traceId='))
  assert.ok(line, `no harness trace line in: ${lines.map((entry) => entry.message).join(' | ')}`)
  const match = line.message.match(TRACE_RE)
  assert.ok(match, `trace line does not carry every required field: ${line.message}`)
  const [, traceId, endpoint, received, forwardStart, firstByte, end, queueMs, abort] = match
  return {
    level: line.level,
    message: line.message,
    traceId,
    endpoint,
    received: Number(received),
    forwardStart: Number(forwardStart),
    firstByte: Number(firstByte),
    end: Number(end),
    queueMs: Number(queueMs),
    abort: Number(abort),
  }
}

test('harness call trace: a successful host call carries all timing fields and the request traceId', async () => {
  const { bridge, lines, requests } = makeBridge((body) => new Response(
    JSON.stringify({ rpcId: body.rpcId, result: { ok: true, value: { items: [] } } }),
    { status: 200 },
  ))
  const result = await bridge.invokeHarnessCall('session/list', { secret: 'DO_NOT_LOG_ME' })
  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  const trace = parseTrace(lines)
  assert.equal(trace.level, 'info')
  assert.equal(trace.endpoint, 'session/list')
  assert.equal(trace.traceId, requests[0].rpcId, 'the trace id is the same correlation id sent to the host')
  assert.ok(trace.received <= trace.forwardStart, 'received precedes forwardStart')
  assert.ok(trace.forwardStart <= trace.firstByte, 'forwardStart precedes firstByte')
  assert.ok(trace.firstByte <= trace.end, 'firstByte precedes end')
  assert.equal(trace.queueMs, trace.forwardStart - trace.received)
  assert.ok(trace.queueMs >= 0)
  assert.equal(trace.abort, 0)
  for (const { message } of lines) {
    assert.equal(message.includes('DO_NOT_LOG_ME'), false, 'call arguments never enter the log')
  }
})

test('harness call trace: an aborted host call is marked abort=1 and shares traceId with the failure line', async () => {
  const { bridge, lines, requests } = makeBridge(() => {
    const error = new Error('signal timed out')
    error.name = 'TimeoutError'
    throw error
  })
  const result = await bridge.invokeHarnessCall('session/history', { sessionId: 's1', secret: 'DO_NOT_LOG_ME' })
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, '__bridge/transport')
  const trace = parseTrace(lines)
  assert.equal(trace.abort, 1)
  assert.equal(trace.firstByte, 0, 'no response arrived')
  assert.equal(trace.endpoint, 'session/history')
  assert.equal(trace.traceId, requests[0].rpcId)
  assert.ok(trace.received <= trace.forwardStart && trace.forwardStart <= trace.end)
  assert.equal(trace.queueMs, trace.forwardStart - trace.received)
  const failure = lines.find((entry) => entry.message.startsWith('harness transport failed'))
  assert.ok(failure, 'the transport failure line is still written')
  assert.ok(failure.message.includes(`rpcId=${requests[0].rpcId}`), 'existing rpcId correlation is retained')
  assert.ok(failure.message.includes(`traceId=${trace.traceId}`), 'the failure line carries the same traceId')
  assert.ok(failure.message.includes('abort=1'))
  for (const { message } of lines) {
    assert.equal(message.includes('DO_NOT_LOG_ME'), false, 'rejected arguments never enter the log')
  }
})

test('harness call trace: an HTTP refusal records firstByte and correlates with the answered line', async () => {
  const { bridge, lines, requests } = makeBridge(() => new Response('gateway', { status: 502 }))
  const result = await bridge.invokeHarnessCall('session/list', {})
  assert.equal(result.errorCode, '__bridge/transport')
  const trace = parseTrace(lines)
  assert.equal(trace.abort, 0)
  assert.ok(trace.firstByte > 0 && trace.firstByte >= trace.forwardStart, 'headers arrived before the refusal was classified')
  assert.equal(trace.traceId, requests[0].rpcId)
  const answered = lines.find((entry) => entry.message.startsWith('harness answered 502'))
  assert.ok(answered)
  assert.ok(answered.message.includes(`traceId=${trace.traceId}`))
})

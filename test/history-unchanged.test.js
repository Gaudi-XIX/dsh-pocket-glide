// S2-2: history answers stop carrying event bytes once the session's own stream
// already painted them. The signal is the collector's frame seq (a PEEK, so the
// phone's own poller is untouched), compared against our last-answer water mark.
// What must stay true:
//   1. the first healthy poll pays one full answer and records a baseline;
//   2. a second poll with no new frame answers {unchanged:true} with NO events;
//   3. a new frame makes the next poll pay full again;
//   4. a beforeSeq pull-older NEVER answers unchanged (it is a different cursor);
//   5. a missing / down / failed / replaced collector fails open to the full page;
//   6. an unchanged answer still carries throughSeq + hasMore;
//   7. the page consumes value.unchanged on the applyHistory chain, not as an
//      empty page that would blank what the stream already painted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { LanMobileBridge } from '../lib/bridge.js'

const bridgeSource = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')
const pagesSource = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')

function userRecord(text, time) {
  return { seq: 1, event: { type: 'user/message', time, data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text }] }, stream: 'x', header: 'h', meta: 'm' } } }
}

// A minimal stand-in for createSessionEventCollector: poll() is a PEEK that
// returns the CURRENT frame seq regardless of what cursor it was handed.
function makeCollector({ generation = 'gen-1', connected = true, failure = null, seq = 0 } = {}) {
  return {
    generation,
    state: () => ({ connected, failure }),
    poll: () => ({ events: [], latestSeq: seq, overflow: false }),
    touch: () => {},
    idleMs: () => 0,
    stop: () => {},
  }
}

function makeHistoryBridge({ collector = null, hasMore = false } = {}) {
  const bridge = Object.create(LanMobileBridge.prototype)
  bridge.logs = []
  bridge.log = () => {}
  bridge.locale = () => 'zh'
  bridge.now = () => Date.now()
  bridge.noteSavings = () => {}
  bridge.cachedSettings = async () => ({ ok: true, value: {} })
  // These three record-keeping methods touch internal buckets; stub them so the
  // test exercises the answer wiring, not the telemetry serialization.
  bridge.noteRecordSavings = () => {}
  bridge.noteSessionFilePaths = () => {}
  bridge.noteHistoryAttempt = () => {}
  const notes = []
  bridge.noteHistoryAnswer = (events, unchanged) => { notes.push({ events, unchanged }) }
  const pageCalls = []
  bridge._pageCalls = pageCalls
  bridge.invokeHarness = async (endpoint, args) => {
    assert.equal(endpoint, 'session/events')
    pageCalls.push(args.request)
    return { ok: true, value: { records: [userRecord('hello', Date.now())], hasMore } }
  }
  bridge.cachedSessionList = async () => ({
    ok: true,
    value: { items: [{ sessionId: 's1', updatedAt: 1, projections: { asOfSeq: 42 } }] },
  })
  bridge.sessionEventCollectors = new Map()
  // The witness owns this bucket lazily; seed it empty so "never written" is
  // distinguishable from "not present on this prototype-only bridge".
  bridge._historyUnchangedSeq = new Map()
  if (collector) bridge.sessionEventCollectors.set('s1', collector)
  return { bridge, notes, pageCalls }
}

const read = (bridge, extra = {}) => bridge.readSessionHistory({ sessionId: 's1', maxMessages: 30, allowUnchanged: true, ...extra })

test('first healthy poll pays one full answer and records the collector baseline', async () => {
  const collector = makeCollector({ seq: 0 })
  const { bridge, notes, pageCalls } = makeHistoryBridge({ collector })
  const result = await read(bridge)
  assert.equal(result.ok, true)
  assert.ok(Array.isArray(result.value.events), 'the full answer still carries events')
  assert.equal(result.value.throughSeq, 42, 'the explicit Host cursor is on the answer')
  assert.equal(notes.length, 1)
  assert.equal(notes[0].unchanged, false)
  assert.deepEqual(bridge._historyUnchangedSeq.get('s1'), { generation: 'gen-1', seq: 0 })
  assert.equal(pageCalls.length, 1, 'the Host page is still fetched — we only drop answer bytes')
})

test('a second poll with no new frame answers unchanged with no events', async () => {
  const collector = makeCollector({ seq: 0 })
  const { bridge, notes } = makeHistoryBridge({ collector })
  await read(bridge) // baseline
  const result = await read(bridge)
  assert.equal(result.ok, true)
  assert.equal(result.value.unchanged, true)
  assert.equal(result.value.events, undefined, 'the unchanged answer omits events entirely')
  assert.equal(result.value.throughSeq, 42)
  assert.equal(result.value.hasMore, false)
  assert.equal(notes[1].unchanged, true)
  assert.deepEqual(notes[1].events, [], 'noteHistoryAnswer sees an empty event list')
})

test('a new frame makes the next poll pay full again and moves the water mark', async () => {
  let seq = 0
  const collector = makeCollector()
  collector.poll = () => ({ events: [], latestSeq: seq, overflow: false })
  const { bridge, notes } = makeHistoryBridge({ collector })
  await read(bridge) // baseline at seq 0
  seq = 1
  const result = await read(bridge)
  assert.equal(result.value.unchanged, undefined, 'a changed stream is not marked unchanged')
  assert.ok(Array.isArray(result.value.events))
  assert.equal(notes[1].unchanged, false)
  assert.equal(bridge._historyUnchangedSeq.get('s1').seq, 1)
})

test('a beforeSeq pull-older never answers unchanged', async () => {
  const collector = makeCollector({ seq: 0 })
  const { bridge } = makeHistoryBridge({ collector })
  await read(bridge) // baseline; a following no-frame poll WOULD be unchanged
  const result = await read(bridge, { beforeSeq: 10 })
  assert.equal(result.value.unchanged, undefined, 'beforeSeq is a different cursor; it always gets the full page')
  assert.ok(Array.isArray(result.value.events))
})

test('a missing collector fails open to the full page', async () => {
  const { bridge } = makeHistoryBridge({ collector: null })
  const result = await read(bridge)
  assert.equal(result.value.unchanged, undefined)
  assert.ok(Array.isArray(result.value.events))
  assert.equal(bridge._historyUnchangedSeq.get('s1'), undefined, 'no collector leaves no water mark')
})

test('a down or failed follow fails open on every poll', async () => {
  for (const opts of [{ connected: false }, { failure: 'boom' }]) {
    const { bridge } = makeHistoryBridge({ collector: makeCollector({ ...opts, seq: 0 }) })
    await read(bridge)
    const result = await read(bridge)
    assert.equal(result.value.unchanged, undefined, JSON.stringify(opts))
    assert.equal(bridge._historyUnchangedSeq.get('s1'), undefined, 'a degraded follow clears the water mark')
  }
})

test('a replaced collector (new generation) fails open even at the same seq', async () => {
  const first = makeCollector({ generation: 'g1', seq: 5 })
  const { bridge } = makeHistoryBridge({ collector: first })
  await read(bridge) // baseline 5 / g1
  bridge.sessionEventCollectors.set('s1', makeCollector({ generation: 'g2', seq: 5 }))
  const result = await read(bridge)
  assert.equal(result.value.unchanged, undefined, 'seq numbers are not shared across collector generations')
  assert.deepEqual(bridge._historyUnchangedSeq.get('s1'), { generation: 'g2', seq: 5 })
})

test('an unreadable seq fails open', async () => {
  const collector = makeCollector({ seq: 0 })
  collector.poll = () => ({ events: [], latestSeq: undefined, overflow: false })
  const { bridge } = makeHistoryBridge({ collector })
  const result = await read(bridge)
  assert.equal(result.value.unchanged, undefined)
  assert.ok(Array.isArray(result.value.events))
})

test('an unchanged answer still carries hasMore when the page has more', async () => {
  const collector = makeCollector({ seq: 0 })
  const { bridge } = makeHistoryBridge({ collector, hasMore: true })
  await read(bridge)
  const result = await read(bridge)
  assert.equal(result.value.unchanged, true)
  assert.equal(result.value.hasMore, true, 'hasMore survives the short-circuit')
  assert.equal(result.value.throughSeq, 42)
})

test('without opt-in the witness is neither consulted nor advanced', async () => {
  const collector = makeCollector({ seq: 0 })
  const { bridge } = makeHistoryBridge({ collector })
  await read(bridge) // establish the baseline at seq 0 through the opt-in helper
  assert.deepEqual(bridge._historyUnchangedSeq.get('s1'), { generation: 'gen-1', seq: 0 })

  const first = await read(bridge, { allowUnchanged: false })
  const second = await read(bridge, { allowUnchanged: false })
  assert.equal(first.value.unchanged, undefined, 'the first default-off read is full')
  assert.ok(Array.isArray(first.value.events))
  assert.equal(second.value.unchanged, undefined, 'the second default-off read is full too')
  assert.ok(Array.isArray(second.value.events))
  assert.deepEqual(bridge._historyUnchangedSeq.get('s1'), { generation: 'gen-1', seq: 0 }, 'the stored baseline is untouched')

  const optedIn = await read(bridge)
  assert.equal(optedIn.value.unchanged, true, 'the original baseline still decides unchanged after two non-opt-in reads')

  const { bridge: fresh } = makeHistoryBridge({ collector: makeCollector({ seq: 0 }) })
  await read(fresh, { allowUnchanged: false })
  await read(fresh, { allowUnchanged: false })
  assert.equal(fresh._historyUnchangedSeq.has('s1'), false, 'no opt-in means the Map is never written')
})

test('the unchanged gate is opt-in only', () => {
  assert.ok(bridgeSource.includes('const unchanged = fields.allowUnchanged === true && this.historyUnchangedWitness(sessionId, beforeSeq)'),
    'the gate must require an explicit opt-in before consulting the witness')
  assert.ok(!bridgeSource.includes('const unchanged = this.historyUnchangedWitness(sessionId, beforeSeq)'),
    'the old unconditional gate must be gone')
})
// A call/definition argument list is small enough to slice mechanically: walk the
// source from the opening paren, skipping quoted spans, until the paren closes.
function balancedSpan(text, openIndex) {
  let depth = 0
  let quote = ''
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i += 1
      else if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '(') depth += 1
    else if (c === ')') {
      depth -= 1
      if (depth === 0) return { start: openIndex + 1, end: i }
    }
  }
  return null
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length
}

function productionSources() {
  const sources = []
  for (const dir of ['../lib/', '../client/']) {
    for (const name of readdirSync(new URL(dir, import.meta.url)).sort()) {
      if (!name.endsWith('.js')) continue
      sources.push({
        file: `${dir.slice(3)}${name}`,
        text: readFileSync(new URL(name, new URL(dir, import.meta.url)), 'utf8'),
      })
    }
  }
  return sources
}

// Production must never opt in: only a caller that will paint the events may ask
// for the unchanged answer, and the one such caller is the test helper above.
// Grep alone cannot carry this (the gate's own `fields.allowUnchanged === true`
// would match it), so the guard slices every real call site's argument list and
// exempts the definition body by position, not by "the file mentions the word".
test('no production call site opts into the unchanged answer', () => {
  const sources = productionSources()

  const definitions = []
  const directCalls = []
  const rpcCalls = []
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/readSessionHistory\s*\(/g)) {
      const open = match.index + match[0].length - 1
      const span = balancedSpan(text, open)
      assert.ok(span, `${file}:${lineOf(text, match.index)}: unclosed readSessionHistory( argument list`)
      const prefix = text.slice(0, match.index)
      if (/\basync\s*$/.test(prefix)) definitions.push({ file, text, span })
      else if (/\.\s*$/.test(prefix)) directCalls.push({ file, text, line: lineOf(text, match.index), args: text.slice(span.start, span.end) })
      else assert.fail(`${file}:${lineOf(text, match.index)}: readSessionHistory occurrence is neither the definition nor a method call`)
    }
    for (const match of text.matchAll(/rpc\(\s*'session\.history'/g)) {
      const open = text.indexOf('(', match.index)
      const span = balancedSpan(text, open)
      assert.ok(span, `${file}:${lineOf(text, match.index)}: unclosed rpc('session.history') argument list`)
      rpcCalls.push({ file, text, line: lineOf(text, match.index), args: text.slice(span.start, span.end) })
    }
  }

  assert.equal(definitions.length, 1, 'expected exactly one readSessionHistory definition')
  assert.ok(directCalls.length >= 1, `expected the bridge's own readSessionHistory call sites, found ${directCalls.length}`)
  assert.ok(rpcCalls.length >= 1, `expected the page's session.history rpc call sites, found ${rpcCalls.length}`)

  for (const site of [...directCalls, ...rpcCalls]) {
    assert.ok(!site.args.includes('allowUnchanged'),
      `${site.file}:${site.line}: a production call site passes allowUnchanged; only a caller that paints the events may opt in`)
  }

  // The gate lives inside readSessionHistory's body; comments may name the key.
  // Anything else (a stored option, a passthrough, a helper default) fails here.
  const definition = definitions[0]
  const bodyOpen = definition.text.indexOf('{', definition.span.end)
  const bodyClose = balancedBrace(definition.text, bodyOpen)
  assert.ok(bodyOpen > 0 && bodyClose > bodyOpen, 'readSessionHistory body not found')
  const gateExpr = 'fields.allowUnchanged === true'
  const gateAt = definition.text.indexOf(gateExpr, bodyOpen)
  assert.ok(gateAt > bodyOpen && gateAt < bodyClose,
    'the opt-in gate must sit inside readSessionHistory, not at a call site or helper default')
  const gateKeyAt = gateAt + 'fields.'.length

  let gateCount = 0
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/allowUnchanged/g)) {
      const lineStart = text.lastIndexOf('\n', match.index) + 1
      const lineEnd = text.indexOf('\n', match.index)
      const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd).trim()
      const inComment = line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')
      const isGate = file === definition.file && match.index === gateKeyAt
      if (isGate) gateCount += 1
      assert.ok(inComment || isGate,
        `${file}:${lineOf(text, match.index)}: unexpected allowUnchanged reference outside the opt-in gate and its comments`)
    }
  }
  assert.equal(gateCount, 1, 'the opt-in gate must be the only executable reference to the key')
})

function balancedBrace(text, openIndex) {
  let depth = 0
  let quote = ''
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i += 1
      else if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

test('bridge builds the unchanged answer in-band and keeps both noteHistoryAnswer call sites', () => {
  assert.ok(bridgeSource.includes('this.noteHistoryAnswer([], true)'),
    'the unchanged branch must record an empty answer')
  assert.ok(bridgeSource.includes('this.noteHistoryAnswer(events, false)'),
    'the full-answer call site must remain')
  const unchanged = bridgeSource.indexOf('unchanged: true')
  assert.ok(unchanged >= 0, 'the unchanged answer branch is gone')
  const throughSeq = bridgeSource.indexOf('throughSeq,', unchanged)
  const hasMore = bridgeSource.indexOf('hasMore: value.hasMore === true', unchanged)
  assert.ok(throughSeq > unchanged && hasMore > unchanged,
    'the unchanged answer still carries throughSeq and hasMore')
  assert.ok(bridgeSource.includes('historyUnchangedWitness(sessionId, beforeSeq)'),
    'the fail-open decision is wired into the answer path')
})

test('the page consumes value.unchanged on the applyHistory chain', () => {
  const at = pagesSource.indexOf('value.unchanged')
  assert.ok(at >= 0, 'the page has no unchanged consumption branch')
  const applyAt = pagesSource.indexOf('applyHistory(value,pending,initial)', at)
  assert.ok(applyAt > at && applyAt - at < 200,
    'the unchanged branch sits immediately before applyHistory, not on a different path')
})

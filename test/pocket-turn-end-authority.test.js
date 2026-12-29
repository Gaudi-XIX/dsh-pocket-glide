// 2026-12-29 live report: 「会话已经停止了，聊天页运行计时仍继续走，主页该会话仍显示
// 『正在运行』，让该会话的完成/终止消息提醒显示不出来。」 — one cause, three symptoms.
//
// Root cause (lib/pages.js): updateRunning() fed every turn boundary to
// noteTurnBoundary() — whose turn/end closes the run, clears the elapsed stamps
// and rearms nothing — and then unconditionally re-opened the run from the
// chat's own cached sessionSummaries row (`if(rw?.running||rw?.descendantRunning)
// turnRunningOpen=true`). That row was read when the chat opened and the page
// never reloads the catalogue while the reader stays inside, so after a turn/end
// the snapshot row outvoted the fresher event every frame: the clock kept
// ticking, the stop button stayed, the home row kept taskState 'running' and
// wsFlagOf swallowed the finished-unread notice. Nothing was wrong with the
// bridge's notify path — while the phone page is live the bridge deliberately
// does not push, so the page's own row/notice has to be right.
//
// The fix (same file): a cached row may only speak for the run when it is
// stamped at/after the newest turn/end the page applied (projections.asOfSeq in
// the event seq space, else updatedAt on the host clock), and an optimistic send
// mark can never outvote a boundary. A fresh boundary writes the row at once,
// and one narrowed host read of that row brings descendantRunning (T10) and the
// stamps back; a host read older than the row held may not walk them backwards.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const { js } = mobilePageAssets({ locale: 'zh' })

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

const START_NOW = 9_000_000

// The run-state slice with the page's own globals: the chat's snapshot row, the
// optimistic send mark and the turn/end stamps all live in page scope, so the
// sandbox hands them a home and lets the real functions run against synthetic
// rows and log records.
const buildSandbox = ({ summaries = [], items = [] } = {}) => {
  const names = [
    'eventSeq', 'eventTimeOf', 'noteHostClock', 'hostNowAt', 'hostSpanSince',
    'clearAwaitingTurn', 'armAwaitingTurn', 'expireAwaitingTurn',
    'noteTurnBoundary', 'updateRunning', 'rowOutranksTurnEnd',
    'clearTurnRunningWatch', 'expireTurnRunning', 'confirmTurnRunning',
    'finishTurnConfirm', 'watchTurnRunning',
    'rowStampOf', 'rowBeforeBoundary', 'rowReadOlder', 'mergeActiveRowState', 'reconcileOpenRow', 'stopPendingSend',
    'taskState', 'wsFlagOf',
  ]
  const body = names.map((name) => extractFunction(js, name)).join('\n')
  const make = new Function(
    'summaries',
    'items',
    `
    let now = ${START_NOW}; const Date = { now: () => now }
    const AWAITING_TURN_MAX_MS = 9000, TURN_RUNNING_IDLE_MAX_MS = 600000
    let activeSession = 's1', awaitingTurnSeq = null, awaitingTurnTimer = null
    let agentRunning = false, lastHistoryKey = '', stopPending = false
    let turnRunningSeq = -1, turnRunningOpen = false, turnRunningSeenSeq = -1
    let turnRunningTimer = null, turnRunningConfirming = false, pendingQuestion = null
    let hostClockAt = 0, hostClockLocalAt = 0
    let turnElapsedHostStart = 0, turnElapsedShown = 0, turnElapsedTurn = null, turnRetry = null
    let sessionSummaries = summaries, pendingSendAt = new Map(), optimisticRunning = new Set()
    let turnRunningClosedSeq = -1, turnRunningClosedAt = 0, turnRunningBoundaryAt = 0
    let openRowReadAt = 0, openRowReadId = null
    let hostItems = items, deferReads = false, pendingReads = []
    const calls = [], turnRetryMax = new Map()
    const setTimeout = () => 1, clearTimeout = () => {}
    function syncPromptUi() {}
    function syncTurnStatus() {}
    function schedulePoll() {}
    function stopTurnStatusTimer() {}
    function isSessionUnread() { return true }
    function isNoticeUnread() { return true }
    function readOpenedMap() { return {} }
    const openedAtLedgerReady = true, UNREAD_RECENCY_MS = 15 * 60 * 1000
    function rpc(method, payload) { calls.push({ method, payload }); if (deferReads) return new Promise((resolve) => pendingReads.push({ resolve })); return Promise.resolve({ items: hostItems }) }
    ${body}
    return {
      update(events) { updateRunning(events) },
      confirm(seen) { confirmTurnRunning(seen) },
      setItems(next) { hostItems = next },
      setHostItems(next) { hostItems = next },
      advance(ms) { now += ms },
      markOptimistic(id) { pendingSendAt.set(id, now); optimisticRunning.add(id) },
      settle: () => new Promise((resolve) => setImmediate(resolve)),
      calls,
      setDefer(value) { deferReads = value === true },
      flush(next) { const queued = pendingReads.splice(0); for (const entry of queued) entry.resolve({ items: next }) },
      merge(id, summary) { mergeActiveRowState(id, summary) },
      taskStateOf(id = 's1') { const row = sessionSummaries.find((item) => item && item.sessionId === id); return taskState(row) },
      row(id = 's1') { return sessionSummaries.find((item) => item && item.sessionId === id) || null },
      summaries() { return sessionSummaries },
      optimistic(id = 's1') { return optimisticRunning.has(id) },
      pendingMark(id = 's1') { return pendingSendAt.has(id) },
      state: () => ({ turnRunningOpen, agentRunning, turnRunningSeq, turnElapsedHostStart, turnElapsedTurn, turnRunningClosedSeq, turnRunningClosedAt, stopPending }),
    }
  `,
  )
  return make(summaries, items)
}

const turnStart = (seq, time, turn = 1) => ({ event: { seq, time, type: 'turn/start', data: { turn } } })
const turnEnd = (seq, time, turn = 1) => ({ event: { seq, time, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } } })
const chunkAt = (seq, time) => ({ event: { seq, time, type: 'assistant/chunk', data: {} } })

// A row read when the chat opened: it still claims the run, but every stamp it
// carries is older than the turn/end that followed.
const snapshotRow = (over = {}) => ({ sessionId: 's1', running: true, descendantRunning: false, updatedAt: 1000, blank: false, awaitingQuestion: false, ...over })

test('TURN-1 a fresh turn/end closes the run even though the cached row still says running', () => {
  const row = snapshotRow()
  const box = buildSandbox({ summaries: [row] })
  box.update([turnStart(1, 1000), chunkAt(2, 2000), turnEnd(5, 5000)])
  const state = box.state()
  assert.equal(state.turnRunningOpen, false, 'the event is the authority: the run is over')
  assert.equal(state.agentRunning, false, 'no run flag means no stop button, no thinking line')
  assert.equal(state.turnElapsedHostStart, 0, 'the elapsed clock is cleared')
  assert.equal(state.turnElapsedTurn, null, 'and with it the turn key the retry cap reads')
  assert.equal(box.row().running, false, "the page's own row stops claiming running for the home list")
  assert.equal(box.pendingMark(), false, 'the send mark that belonged to the settled turn is gone')
  assert.equal(box.optimistic(), false, 'and so is the optimistic claim')
})

test('TURN-2 a replayed window cannot resurrect the run through the cached row', () => {
  const box = buildSandbox({ summaries: [snapshotRow()] })
  const events = [turnStart(1, 1000), turnEnd(5, 5000)]
  box.update(events)
  box.update(events)
  box.update([chunkAt(6, 6000)])
  assert.equal(box.state().turnRunningOpen, false, 'every later frame still reads the closed turn')
  const update = js.slice(js.indexOf('function updateRunning(events)'), js.indexOf('function todoProgress('))
  assert.ok(!update.includes('if(rw?.running||rw?.descendantRunning)turnRunningOpen=true'), 'the unconditional row override is gone from the shipped page')
  assert.ok(update.includes('rowOutranksTurnEnd(rw)'), 'the gate compares the row with the turn/end stamp')
})

test('TURN-3 a latest turn/start still opens the run', () => {
  const box = buildSandbox({ summaries: [snapshotRow({ running: false })] })
  box.update([turnStart(10, 7000)])
  assert.equal(box.state().turnRunningOpen, true, 'a newer turn/start reopens the run')
  assert.equal(box.state().agentRunning, true)
  assert.equal(box.row().running, true, 'and the row follows the event')
})

test('TURN-4 a host row stamped after the turn/end restores the run', () => {
  const bySeq = buildSandbox({ summaries: [snapshotRow({ projections: { asOfSeq: 6 } })] })
  bySeq.update([turnEnd(5, 5000)])
  assert.equal(bySeq.state().turnRunningOpen, true, 'asOfSeq 6 postdates the end seq 5 — the host still runs it')
  const byClock = buildSandbox({ summaries: [snapshotRow({ updatedAt: 5000 })] })
  byClock.update([turnEnd(5, 5000)])
  assert.equal(byClock.state().turnRunningOpen, true, 'updatedAt at the end stamp is the host row that replaced the end')
  const stale = buildSandbox({ summaries: [snapshotRow({ updatedAt: 4000 })] })
  stale.update([turnEnd(5, 5000)])
  assert.equal(stale.state().turnRunningOpen, false, 'a row older than the end cannot reopen it')
})

test('TURN-5 T10 keeps the parent running while a descendant still works', () => {
  const box = buildSandbox({ summaries: [snapshotRow({ running: false, descendantRunning: true, updatedAt: 1000 })] })
  box.update([turnStart(1, 1000), turnEnd(5, 5000)])
  assert.equal(box.state().turnRunningOpen, true, 'the parent turn ended, the subtree did not')
  assert.equal(box.state().agentRunning, true, 'the home row and the bar stay in the running state')
})

test('TURN-6 an optimistic send mark cannot outvote a turn/end', () => {
  const row = snapshotRow({ updatedAt: START_NOW - 20_000 })
  const box = buildSandbox({ summaries: [row] })
  box.markOptimistic('s1')
  box.update([turnEnd(5, 5000)])
  assert.equal(box.state().turnRunningOpen, false, 'our own claim is not host truth once the log ends the turn')
  assert.equal(box.pendingMark(), false)
})

test('TURN-7 the narrowed host read carries descendantRunning and stamps back into the row', async () => {
  const box = buildSandbox({
    summaries: [snapshotRow()],
    items: [{ sessionId: 's1', running: false, descendantRunning: true, updatedAt: 6000, projections: { asOfSeq: 6 } }],
  })
  box.update([turnStart(1, 1000), turnEnd(5, 5000)])
  await box.settle()
  const row = box.row()
  assert.equal(row.running, false, 'the event already ended the main turn')
  assert.equal(row.descendantRunning, true, 'the host row says a descendant still runs (T10 keeps the run)')
  assert.equal(row.updatedAt, 6000, 'the row stamp moves to the host reading')
  assert.equal(row.projections.asOfSeq, 6, 'and so does the watermark, so the row can outrank the next end')
  assert.equal(box.calls.filter((call) => call.method === 'session.list').length, 1, 'exactly one narrowed read, asked for that session only')
  assert.deepEqual(box.calls.find((call) => call.method === 'session.list').payload, { sessionIds: ['s1'] })
  box.update([])
  assert.equal(box.state().turnRunningOpen, true, 'the next frame reads the refreshed row, so the run stays up while the child works')
})

test('TURN-8 a host read cannot end a run the row already postdates', async () => {
  const box = buildSandbox({ summaries: [snapshotRow({ running: true, updatedAt: 900, projections: { asOfSeq: 90 } })] })
  box.update([turnStart(80, 800)])
  assert.equal(box.state().turnRunningOpen, true)
  box.update([chunkAt(91, 900)])
  assert.equal(box.state().turnRunningOpen, true)
  assert.equal(box.row().projections.asOfSeq, 90, 'the watermark only moves forward')
})

test('TURN-9 the idle host verdict writes the row back too (the 10-minute backstop path)', async () => {
  const box = buildSandbox({
    summaries: [snapshotRow()],
    items: [{ sessionId: 's1', running: false, descendantRunning: false }],
  })
  box.update([turnStart(1, 1000)])
  box.confirm(1)
  await box.settle()
  const row = box.row()
  assert.equal(row.running, false, 'a host that says nothing is running ends the row claim')
  assert.equal(row.descendantRunning, false, 'the descendant aggregate does not outlive the consult')
})

test('TURN-10 after the stop the home row reads done and the finished-unread notice appears', () => {
  const box = buildSandbox({ summaries: [{ sessionId: 's1', running: true, blank: false, errors: false }] })
  const live = box.summaries()[0]
  assert.equal(box.state().turnRunningOpen, false)
  const { taskState, wsFlagOf } = (() => {
    const names = ['taskState', 'wsFlagOf']
    const body = names.map((name) => extractFunction(js, name)).join('\n')
    const make = new Function(
      `
      function isSessionUnread() { return true }
      function isNoticeUnread() { return true }
      function readOpenedMap() { return {} }
      function lastMessageAtOf() { return 0 }
      const openedAtLedgerReady = true, UNREAD_RECENCY_MS = 15 * 60 * 1000
      ${body}
      return { taskState, wsFlagOf }
    `,
    )
    return make()
  })()
  live.running = true
  assert.equal(taskState(live), 'running', 'a still-running row is what swallowed the notice before')
  assert.equal(wsFlagOf(live, {}, null), null, 'running vetoes the finished-unread notice')
  live.running = false
  assert.equal(taskState(live), 'done', 'the stopped session reads done')
  assert.equal(wsFlagOf(live, {}, null), 'wsNewDone', 'so the finished-unread notice can appear')
})

test('TURN-12 a read that left before a newer turn/start cannot end the new run', async () => {
  // The narrowed read is issued on a turn/end; while it is in flight the host starts
  // the next turn. The read describes the old turn, so it must not overwrite the row
  // (the chat timer is event-driven and stays open — the home row went done, split).
  const row = snapshotRow({ updatedAt: 1000, projections: { asOfSeq: 50 } })
  const box = buildSandbox({ summaries: [row] })
  box.setDefer(true)
  box.update([turnEnd(80, 8000)])
  assert.equal(box.state().turnRunningOpen, false, 'the end closes the turn')
  assert.equal(box.row().running, false, 'and the row stops claiming it')
  assert.equal(box.calls.filter((call) => call.method === 'session.list').length, 1, 'one read left for that row')
  box.update([turnStart(85, 8500)])
  assert.equal(box.state().turnRunningOpen, true, 'the next turn opens the run again')
  assert.equal(box.row().running, true)
  box.flush([{ sessionId: 's1', running: false, descendantRunning: false, updatedAt: 8100, projections: { asOfSeq: 80 } }])
  await box.settle()
  assert.equal(box.row().running, true, 'asOfSeq 80 predates boundary seq 85: the read is dropped whole')
  assert.equal(box.row().projections.asOfSeq, 50, 'and it moves no stamp')
  assert.equal(box.taskStateOf(), 'running', 'the home row keeps the new run')
  box.update([chunkAt(86, 8600)])
  assert.equal(box.taskStateOf(), 'running', 'an ordinary frame does not fall back to done')
  assert.equal(box.state().turnRunningOpen, true)
})

test('TURN-13 a read issued before the turn/end cannot resurrect running', async () => {
  const row = snapshotRow({ updatedAt: 1000, projections: { asOfSeq: 50 } })
  const box = buildSandbox({ summaries: [row] })
  box.update([turnEnd(80, 8000)])
  assert.equal(box.row().running, false)
  assert.equal(box.taskStateOf(), 'done')
  box.merge('s1', { sessionId: 's1', running: true, descendantRunning: false, updatedAt: 7000, projections: { asOfSeq: 60 } })
  assert.equal(box.row().running, false, 'asOfSeq 60 predates the end seq 80: nothing is written')
  assert.equal(box.row().projections.asOfSeq, 50, 'the held watermark stays where it was')
  assert.equal(box.taskStateOf(), 'done', 'the home row stays done')
  box.merge('s1', { sessionId: 's1', running: true, descendantRunning: false, updatedAt: 9000 })
  assert.equal(box.row().running, true, 'an updatedAt-only read stamped after the boundary still merges')
  assert.equal(box.row().updatedAt, 9000, 'and the stamp moves forward')
})

test('TURN-14 a read at the boundary still merges its descendant flag and stamps', async () => {
  // Equal stamp must merge: the host row that replaced the turn/end carries the
  // descendant aggregate the chat needs for T10, and the watermark that lets the
  // row outrank the close on later frames.
  const row = snapshotRow({ updatedAt: 1000, projections: { asOfSeq: 50 } })
  const box = buildSandbox({ summaries: [row] })
  box.update([turnEnd(80, 8000)])
  box.merge('s1', { sessionId: 's1', running: false, descendantRunning: true, updatedAt: 8000, projections: { asOfSeq: 80 } })
  const stored = box.row()
  assert.equal(stored.running, false)
  assert.equal(stored.descendantRunning, true, 'the descendant aggregate is written')
  assert.equal(stored.updatedAt, 8000, 'the reading stamp is taken')
  assert.equal(stored.projections.asOfSeq, 80, 'and the watermark, so the row can outrank the close')
  box.update([])
  assert.equal(box.state().turnRunningOpen, true, 'so the run stays up while the child works')
  assert.equal(box.taskStateOf(), 'running')
})

test('TURN-11 the turn/end stamps themselves are single-source in the shipped page', () => {
  const mark = js.slice(js.indexOf('function noteTurnBoundary(entry)'), js.indexOf('function rowOutranksTurnEnd(row)'))
  assert.ok(mark.includes('turnRunningClosedSeq='), 'a turn/end records the seq it closed at')
  assert.ok(mark.includes('turnRunningClosedAt='), 'and the host stamp it carried')
  assert.ok(mark.includes('turnElapsedHostStart=0'), 'the elapsed stamps still clear on the same branch')
  const close = js.slice(js.indexOf('function reconcileOpenRow(boundary)'), js.indexOf('function openSessionSettings'))
  assert.ok(close.includes("rpc('session.list',{sessionIds:[id]})"), 'the boundary triggers one narrowed host read')
})
/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Sessions are only flagged unread within a bounded window — and since card
 * 2026-10-14-feature-pocket-手机八问收敛 (user ruling m00073) that window is the
 * single「this session still counts as alive」boundary: the same 24h decides
 * whether a row shows on the landing list, carries a red dot and joins the
 * preload set. Older activity is historical backlog: it still shows as
 * finished, but never as "go look now".
 *
 * A ledger entry is positive proof of a read; its ABSENCE is not proof of
 * anything (the phone may be newly paired, or its localStorage wiped), so the
 * absent-entry case falls back to recency: a conversation that finished within
 * the last 24 hours and was never opened on this phone counts as waiting,
 * anything older stays quiet. Without the bound a wiped ledger would light up
 * every row the workspace ever produced.
 *
 * lib/pages.js carries the matching literal (RECENT_WINDOW_MS) for the landing
 * script and pins the two with an equality test — change both together.
 */
export const UNREAD_RECENCY_MS = 24 * 60 * 60 * 1000

/**
 * Whether `row` counts as 推进完了但还没有读 for one device's ledger.
 *
 * A running row is never "unread" (it is counted as running by the caller); a
 * row with no activity timestamp has nothing to be behind on. With a positive
 * ledger entry the test is exact: activity newer than the last open. Without
 * one, recency decides — see `UNREAD_RECENCY_MS`.
 *
 * @param {Record<string, unknown>} row
 * @param {unknown} openedAt the row's ledger timestamp for THIS device
 * @param {number} nowMs
 * @param {number} recencyMs
 * @returns {boolean}
 */
export function isRowUnread(row, openedAt, nowMs, recencyMs = UNREAD_RECENCY_MS) {
  if (!row || row.running === true) return false
  const updatedAt = typeof row.updatedAt === 'number' ? row.updatedAt : 0
  if (updatedAt <= 0) return false
  const opened = typeof openedAt === 'number' && Number.isFinite(openedAt) && openedAt > 0 ? openedAt : 0
  if (!opened) return nowMs - updatedAt < recencyMs
  return updatedAt > opened
}

/**
 * Session-list rows as the phone needs them.
 *
 * A harness row carries a `projections.values` blob holding the session's whole
 * turn history (`prompt`/`response` per turn), the subagent catalogue and more —
 * measured live at ~1 MB for the list, which the phone re-downloaded on every
 * pairing (the 2026-10-01 "stuck after the last step" report: the document was
 * 878 KB because of it).
 *
 * The phone renders a row from: sessionId, workspaceId, updatedAt, the state
 * flags, agentPreset, and five projection values (title, todos, model
 * selection, permissions, imageLimits). Anything else is kept only while it is
 * small — a short string, a number, a boolean — so an undocumented flag still
 * survives while the history blobs do not.
 *
 * `permissions` ({currentValue}) and `imageLimits` ({maxImageBytes,…}) were the
 * two small OBJECT values the page reads and could never see: the non-allowlist
 * path asks `isSmallRowValue`, which only accepts null/number/boolean/short
 * string, so an object is dropped whatever its size. The host emits both on
 * every row (verified against its typert schemas, 2026-10-14), so the phone was
 * silently showing no current permission and falling back to conservative
 * attachment ceilings forever — reported as "the permission switch does nothing"
 * and "image upload fails".
 */
// `botName` is not a Host projection: the bridge derives it from ds-bot's own
// roster and writes it onto the row before compaction (see botNamesForSessions
// in bridge.js), so the phone can tell which rows are parts of one Bot. It rides
// this allowlist for the same reason `permissions` does — the page reads it.
export const SESSION_ROW_VALUE_KEYS = new Set(['title', 'sessionTitle', 'session.title', 'todos', 'modelSelection', 'permissions', 'imageLimits', 'botName'])
export const SESSION_ROW_TEXT_LIMIT = 200
// The allowlist above names keys by INTENT, not by size: `todos` and
// `modelSelection` are structured values, so the string cap never touched them
// and they went to the phone whole (measured: a 3000-entry `todos` array and a
// 2061-byte `modelSelection` both arrived intact, by reference). They are now
// bounded by shape as well — the array is cut to a page, every nested string to
// the same 200 characters, and a nested object to a byte budget — while the
// fields the phone actually reads (`item.content` / `item.status`, and
// `next.{provider,model,reasoningEffort}`) survive as they are.
export const SESSION_ROW_ARRAY_MAX = 50
export const SESSION_ROW_OBJECT_BYTES = 1024
export const SESSION_ROW_DEPTH_MAX = 3

/**
 * Which Bot owns which Session, from ds-bot's own roster (`state.json`).
 *
 * One long conversation becomes several Sessions (ds-bot parts.js), and the
 * phone folds those parts back into one row. Until 2026-10-23 it folded by
 * title + working directory, because no Bot identity rides a Host row. That
 * breaks twice: a part that ran in another folder (a Bot that cd'd while
 * working elsewhere) and a Bot
 * renamed after the part was created both leave an extra row behind.
 *
 * ds-bot already keys every part by its owning Bot, so the bridge reads that
 * roster and stamps `botName` on the row. A missing/moved/unreadable state file
 * yields an empty map: the phone then falls back to its old title + folder fold,
 * which is exactly the behaviour before this change — never worse.
 *
 * @param {unknown} state parsed `~/.dsh/bot/state.json`
 * @returns {Map<string, string>} sessionId -> Bot display name
 */
export function botSessionNamesFromState(state) {
  /** @type {Map<string, string>} */
  const names = new Map()
  if (!isRecord(state) || !isRecord(state.bots)) return names
  for (const bot of Object.values(state.bots)) {
    if (!isRecord(bot)) continue
    const name = typeof bot.name === 'string' ? bot.name.trim() : ''
    if (!name) continue
    const segments = Array.isArray(bot.segments) ? bot.segments : []
    for (const segment of segments) {
      const sessionId = isRecord(segment) && typeof segment.sessionId === 'string' ? segment.sessionId : ''
      if (sessionId) names.set(sessionId, name)
    }
    // The live part is normally the last segment, but a state file written
    // mid-move can carry it only here; stamping both costs one Set per Bot.
    if (typeof bot.sessionId === 'string' && bot.sessionId !== '') names.set(bot.sessionId, name)
  }
  return names
}

function isSmallRowValue(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return true
  return typeof value === 'string' && value.length <= SESSION_ROW_TEXT_LIMIT
}

/**
 * Copy one allowlisted value with every dimension bounded. Strings are cut to
 * `SESSION_ROW_TEXT_LIMIT`, arrays to `SESSION_ROW_ARRAY_MAX` entries, objects to
 * `SESSION_ROW_OBJECT_BYTES`, and nesting to `SESSION_ROW_DEPTH_MAX`. Returns
 * `undefined` for a value that has no bounded form (a function, a symbol, or
 * anything past the depth limit), which the caller drops.
 *
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
function boundedRowValue(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, SESSION_ROW_TEXT_LIMIT)
  if (isSmallRowValue(value)) return value
  if (depth >= SESSION_ROW_DEPTH_MAX) return undefined
  if (Array.isArray(value)) {
    return value.slice(0, SESSION_ROW_ARRAY_MAX).map((entry) => {
      const bounded = boundedRowValue(entry, depth + 1)
      return bounded === undefined ? null : bounded
    })
  }
  if (isRecord(value)) {
    /** @type {Record<string, unknown>} */
    const kept = {}
    let bytes = 2
    for (const [key, inner] of Object.entries(value)) {
      const bounded = boundedRowValue(inner, depth + 1)
      if (bounded === undefined) continue
      const size = key.length + JSON.stringify(bounded).length + 4
      if (bytes + size > SESSION_ROW_OBJECT_BYTES) continue
      bytes += size
      kept[key] = bounded
    }
    return kept
  }
  return undefined
}

export function compactRowValues(values) {
  if (!isRecord(values)) return values
  /** @type {Record<string, unknown>} */
  const kept = {}
  for (const [key, value] of Object.entries(values)) {
    if (SESSION_ROW_VALUE_KEYS.has(key)) {
      const bounded = boundedRowValue(value)
      if (bounded !== undefined) kept[key] = bounded
      continue
    }
    if (isSmallRowValue(value)) kept[key] = value
  }
  return kept
}

/**
 * @param {unknown} items
 * @returns {unknown}
 */
/**
 * Derive `descendantRunning` for every non-subagent row from the raw session
 * list: a subagent row (origin === 'subagent') with a parentSessionId whose
 * `running` is true marks its parent. The host reports running per session
 * only (`summaryFor()`), so a lead parked in `running:false` while its child
 * works would otherwise read as finished — the false-green-check report
 * (2026-10-08, docs/agents-visibility-and-false-done-20261008.md §3). One
 * implementation lives here and feeds the three row consumers (the
 * `session.list` RPC, `buildMobileBoot`, and the notify tick), so the page's
 * status pill and the phone notification can never disagree about what
 * "still working" means. The flag is a plain boolean, so the small-row
 * whitelist carries it to the phone untouched.
 *
 * Aggregation walks the whole descendant chain, mirroring the host's own rule
 * for the same question: `runningDescendants()` in dsh-subagent builds a
 * childrenOf map from `parentSession`, starts at the row in question, BFS out,
 * and counts a child when its agent is running — so a grandchild working while
 * its immediate parent has already parked also keeps the root alive. Rows are
 * never mutated: the session list is cached, so a parent is shallow-copied only
 * when a child marks it — a stale `descendantRunning` must never outlive the
 * tick that produced it.
 *
 * The same walk also carries the subtree's newest activity stamp into
 * `descendantUpdatedAt` (2026-12-29): the landing row's clock, its sort key, the
 * workspace head time and the unread/recency judgement all read the newer of
 * the row's own stamps and this value. A parent's `updatedAt` only moves for
 * its own traffic, so without it a working child — or a child that just
 * finished — left the home row showing an older time and never moved it up the
 * list. A finished child keeps its stamp in the list, so the parent's clock
 * holds the last activity instead of rewinding when the child settles.
 *
 * @param {unknown} items raw host session rows (not yet compacted)
 * @returns {unknown} the same list with descendantRunning/descendantUpdatedAt added to parents
 */
export function applyDescendantRunning(items) {
  if (!Array.isArray(items)) return items
  /** @type {Array<{ index: number, item: Record<string, unknown> }>} */
  const indexed = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (isRecord(item) && typeof item.sessionId === 'string') indexed.push({ index, item })
  }
  const positionBySessionId = new Map(indexed.map((entry) => [entry.item.sessionId, entry.index]))
  /** @type {Map<string, string[]>} parentSessionId → child sessionIds */
  const childrenByParent = new Map()
  for (const { index, item } of indexed) {
    if (item.origin !== 'subagent') continue
    const parentSessionId = item.parentSessionId
    if (typeof parentSessionId !== 'string' || parentSessionId === '' || parentSessionId === item.sessionId) continue
    if (positionBySessionId.get(parentSessionId) === index) continue
    const list = childrenByParent.get(parentSessionId)
    if (list) list.push(item.sessionId)
    else childrenByParent.set(parentSessionId, [item.sessionId])
  }
  // No subagent row at all → nothing to aggregate: answer with the very array.
  // It is the cached list every tick reads, so the walk is paid only when a
  // tree actually exists.
  if (childrenByParent.size === 0) return items
  /** @type {Map<number, { running: boolean, at: number }>} */
  const marks = new Map()
  for (const { index, item } of indexed) {
    const direct = childrenByParent.get(item.sessionId)
    if (direct === undefined) continue
    // BFS one subtree; `visited` guards a parentSession cycle in a hand-edited
    // list (the host does the same). One traversal answers both questions: does
    // any descendant run, and what is the newest activity stamp in the subtree.
    /** @type {Set<string>} */
    const visited = new Set([item.sessionId])
    const queue = [...direct]
    let running = false
    let at = 0
    while (queue.length > 0) {
      const childId = /** @type {string} */ (queue.shift())
      if (visited.has(childId)) continue
      visited.add(childId)
      const childIndex = positionBySessionId.get(childId)
      if (childIndex === undefined) continue
      const child = indexed[childIndex].item
      if (child.running === true) running = true
      const stamp = Number(child.updatedAt) || 0
      if (stamp > at) at = stamp
      const grandchildren = childrenByParent.get(childId)
      if (grandchildren) queue.push(...grandchildren)
    }
    if (running || at > 0) marks.set(index, { running, at })
  }
  if (marks.size === 0) return items
  return items.map((item, index) => {
    const mark = marks.get(index)
    if (mark === undefined) return item
    const marked = { ...item }
    // A running row needs no flag of its own (the pill reads its own `running`);
    // only a parked ancestor gets the aggregate, as before.
    if (mark.running && item.running !== true) marked.descendantRunning = true
    if (mark.at > 0) marked.descendantUpdatedAt = mark.at
    return marked
  })
}

export function compactSessionRows(items) {
  if (!Array.isArray(items)) return items
  return items.map((item) => {
    if (!isRecord(item)) return item
    /** @type {Record<string, unknown>} */
    const row = {}
    for (const [key, value] of Object.entries(item)) {
      if (key === 'projections') continue
      if (isSmallRowValue(value)) row[key] = value
    }
    // Error signal must survive compaction (user report 2026-10-12: a session
    // that died on the host showed a green check on the phone). The common
    // error shape is a long `lastError` prose string, which fails
    // isSmallRowValue — the field was dropped whole, taskState read the row as
    // done, and the phone's green check contradicted the bridge's own notify
    // check (which reads the RAW row) pushing "出错了" for that same session.
    // Whatever else is dropped, a row the host flags as errored carries a
    // bounded lastError in the very field the phone's taskState already reads,
    // so the compact row can never disagree with the raw one about "errored".
    const errored = item.error != null || item.status === 'error' || (typeof item.lastError === 'string' && item.lastError !== '')
    if (errored && !row.error && !row.lastError && row.status !== 'error') {
      const prose = typeof item.lastError === 'string' && item.lastError !== ''
        ? item.lastError
        : typeof item.error === 'string' && item.error !== '' ? item.error : 'error'
      row.lastError = prose.slice(0, SESSION_ROW_TEXT_LIMIT)
    }
    const projections = item.projections
    if (isRecord(projections)) {
      /** @type {Record<string, unknown>} */
      const kept = {}
      if (typeof projections.asOfSeq === 'number') kept.asOfSeq = projections.asOfSeq
      if (typeof projections.updatedAt === 'number') kept.updatedAt = projections.updatedAt
      if (isRecord(projections.values)) kept.values = compactRowValues(projections.values)
      else if (projections.values !== undefined) kept.values = projections.values
      row.projections = kept
    } else if (projections !== undefined) {
      row.projections = projections
    }
    return row
  })
}

/**
 * Record fields the phone provably never reads, measured on production data
 * (a 200-record window of a real session: 785 KB total).
 *
 *  - `stream`:  the replayed token stream of a finished turn (592 KB, 75%) — the
 *               live channel carries tokens separately, and the client's
 *               renderer only ever looks at `assistant/chunk` records.
 *  - `meta`:    a tool result's file-match snippets (61 KB, 8%) — the client
 *               reads only `message.content[].toolCallId/isError/content`.
 *  - `header`:  the full request header incl. every tool schema (50 KB, 6%) —
 *               no client code touches a record's `header`.
 *
 * Dropping exactly these keeps the painted transcript byte-identical (verified
 * by rendering the same session from both shapes) while cutting ~90% of the
 * bytes the phone pulls for every session it opens.
 */
export const PHONE_RECORD_DROP_KEYS = ['stream', 'header', 'meta']

/**
 * Tool payloads demoted to a title on the phone (user ruling 2026-10-20 m01424⑤:
 * 「工具只保留标题，反正内容全部不加载，也别让用户能点」).
 *
 * A tool call's `arguments` and a tool result's `content` are the two largest
 * things in a transcript once the stream/header/meta are gone: one read of a
 * source file ships the whole file as the result body, and the matching call
 * ships the path again. The phone renders neither — the fold header shows the
 * activity category ("已读取文件"), and the body is opt-in. So they travel no
 * more, on every path that carries records to a phone: the boot tails, the
 * history pages, and the live SSE snapshot.
 *
 * What survives is the identity the renderer matches on: the call `id` /
 * `toolCallId`, the tool `name`, and the failure flag. Drop those and every
 * tool would sit at "running" forever, which is worse than fat — the state the
 * cluster reads (`done` / `error`) comes from the result record arriving at all,
 * not from its body. That is why this deletes bodies and never whole records.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function stripToolPayload(value) {
  if (!isRecord(value)) return value
  /** @type {Record<string, unknown>} */
  const out = { ...value }
  // `changed` spans both shapes (the message-block walk below and the flat
  // `arguments`/`args`/`result` keys), so it must live outside the `if`.
  let changed = false
  const message = isRecord(value.message) ? value.message : null
  if (message && Array.isArray(message.content)) {
    /** @type {unknown[]} */
    const content = []
    for (const block of message.content) {
      if (isRecord(block) && block.type === 'tool-call') {
        const { arguments: _args, ...rest } = block
        content.push(rest)
        changed = true
        continue
      }
      if (isRecord(block) && block.type === 'tool-result') {
        const { content: _body, ...rest } = block
        content.push({ ...rest, content: [] })
        changed = true
        continue
      }
      content.push(block)
    }
    if (changed) out.message = { ...message, content }
  }
  // `tool/call` also rides as a flat record (`data.callId` + `data.arguments`);
  // the same body appears in both shapes depending on the host's version.
  for (const key of ['arguments', 'args', 'result']) {
    if (key in out) {
      delete out[key]
      changed = true
    }
  }
  if (!changed) return value
  return out
}

/**
 * Strip the phone-invisible bulk from one harness record without mutating it.
 *
 * @param {unknown} record
 * @returns {unknown}
 */
function compactPhoneRecord(record) {
  if (!isRecord(record)) return record
  /** @type {Record<string, unknown>} */
  const compact = { ...record }
  if (isRecord(record.event)) compact.event = compactPhoneRecord(record.event)
  if (isRecord(record.data)) {
    /** @type {Record<string, unknown>} */
    let data = { ...record.data }
    for (const key of PHONE_RECORD_DROP_KEYS) delete data[key]
    // Only the records that actually speak about tools pay for the walk; a
    // text-only transcript row is handed over untouched.
    const kind = String((isRecord(record.event) ? record.event.type : record.type) || '').toLowerCase()
    if (kind.startsWith('tool/') || hasToolBlock(data)) data = stripToolPayload(data)
    compact.data = data
  }
  return compact
}

/** Quick shape probe: does this record's message carry a tool block at all? */
function hasToolBlock(data) {
  const content = isRecord(data) && isRecord(data.message) ? data.message.content : null
  if (!Array.isArray(content)) return false
  return content.some((block) => isRecord(block) && (block.type === 'tool-call' || block.type === 'tool-result'))
}

/**
 * Drop the records a phone already has (sequence <= sinceSeq) from the arrays of
 * one SSE frame. Single durable events are always forwarded: a page-wide
 * watermark may be stale for this very session, and swallowing `turn/end` or
 * `assistant/message` costs far more than repeating one frame the client already
 * dedupes by seq (2026-10-02 audit, P0-A).
 *
 * @param {unknown} frame
 * @param {number} sinceSeq
 * @returns {unknown}
 */
export function stripRecordsThrough(frame, sinceSeq) {
  if (!isRecord(frame) || !(sinceSeq >= 0)) return frame
  const seqOf = (entry) => {
    const event = isRecord(entry) && isRecord(entry.event) ? entry.event : entry
    const seq = isRecord(event) ? event.seq : undefined
    return typeof seq === 'number' ? seq : Infinity
  }
  const keep = (list) => list.filter((entry) => seqOf(entry) > sinceSeq)
  if (Array.isArray(frame.records)) {
    const records = keep(frame.records)
    return records.length === frame.records.length ? frame : { ...frame, records }
  }
  if (Array.isArray(frame.events)) {
    const events = keep(frame.events)
    return events.length === frame.events.length ? frame : { ...frame, events }
  }
  return frame
}

/**
 * @param {unknown} records
 * @returns {unknown}
 */
export function compactSessionRecords(records) {
  if (!Array.isArray(records)) return records
  return records.map((record) => compactPhoneRecord(record))
}

/**
 * Compact one SSE frame: a `snapshot` carries the page records, an `event`
 * carries a single record (possibly wrapped).
 *
 * @param {unknown} frame
 * @returns {unknown}
 */
export function compactSessionFrame(frame) {
  if (!isRecord(frame)) return frame
  /** @type {Record<string, unknown>} */
  const compact = { ...frame }
  if (Array.isArray(frame.records)) compact.records = compactSessionRecords(frame.records)
  if (Array.isArray(frame.events)) compact.events = compactSessionRecords(frame.events)
  if (isRecord(frame.event)) compact.event = compactPhoneRecord(frame.event)
  return compact
}

/**
 * @typedef {{ items: unknown[] } & Record<string, unknown>} WorkspaceSnapshot
 */

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isWorkspaceSnapshot(value) {
  return isRecord(value) && Array.isArray(value.items)
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function workspaceIdOf(value) {
  if (!isRecord(value) || typeof value.workspaceId !== 'string' || value.workspaceId.length === 0) return undefined
  return value.workspaceId
}

/**
 * Fold one `workspace/follow` frame into the snapshot `workspace.list` serves.
 *
 * The Host has no unary workspace read. The opening frame is a full baseline;
 * later frames are increments. Increments that arrive before a baseline are
 * ignored, because there is no projection to apply them to.
 * @param {unknown} snapshot
 * @param {Record<string, unknown>} frame
 * @returns {unknown}
 */
export function applyWorkspaceFollowFrame(snapshot, frame) {
  if (frame.type === 'baseline') return isWorkspaceSnapshot(frame.value) ? frame.value : snapshot
  const current = isWorkspaceSnapshot(snapshot) ? snapshot : undefined
  if (current === undefined) return snapshot
  if (frame.type === 'upsert') {
    const workspaceId = workspaceIdOf(frame.workspace)
    if (workspaceId === undefined || !isRecord(frame.workspace)) return snapshot
    const items = current.items.slice()
    const index = items.findIndex((item) => workspaceIdOf(item) === workspaceId)
    if (index >= 0) items[index] = frame.workspace
    else items.push(frame.workspace)
    return { ...current, items }
  }
  if (frame.type === 'remove') {
    const workspaceId = typeof frame.workspaceId === 'string' ? frame.workspaceId : undefined
    if (workspaceId === undefined || workspaceId.length === 0) return snapshot
    return {
      ...current,
      items: current.items.filter((item) => workspaceIdOf(item) !== workspaceId)
    }
  }
  if (frame.type === 'order' && Array.isArray(frame.workspaceIds)) {
    const rank = new Map()
    for (const [index, id] of frame.workspaceIds.entries()) {
      if (typeof id === 'string' && id.length > 0) rank.set(id, index)
    }
    const items = current.items.slice().sort((left, right) => {
      const leftRank = rank.get(workspaceIdOf(left) ?? '')
      const rightRank = rank.get(workspaceIdOf(right) ?? '')
      return (leftRank ?? Number.MAX_SAFE_INTEGER) - (rightRank ?? Number.MAX_SAFE_INTEGER)
    })
    return { ...current, items }
  }
  if (frame.type === 'archived' && Array.isArray(frame.archivedSessionIds)) {
    return { ...current, archivedSessionIds: frame.archivedSessionIds.slice() }
  }
  if (frame.type === 'pinned' && Array.isArray(frame.pinnedSessionIds)) {
    // Same fold as `archived` above: the Host broadcasts the full pinned id set
    // on every pin/unpin, so the frame replaces the field rather than patching it.
    // The `Array.isArray` guard keeps an older-shaped frame (no such field) a
    // no-op instead of a throw, and an absent field never writes `undefined` over
    // the ids the baseline carried.
    return { ...current, pinnedSessionIds: frame.pinnedSessionIds.slice() }
  }
  return snapshot
}

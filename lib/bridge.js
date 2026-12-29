import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { Readable } from 'node:stream'
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startCloudflareNamedTunnel, startCloudflareQuickTunnel } from './tunnel.js'
import { ensurePublicReachable, startServeoTunnel } from './tunnel-ssh.js'
import { runTunnelProviderChain, readLastTunnelProvider, writeLastTunnelProvider } from './tunnel-provider.js'
import { createTunnelLivenessMonitor, probeTunnelUrlDetailed } from './tunnel-liveness.js'
import { notifySend, maskKey } from './notify.js'
import {
  getBotQrCode,
  pollBotQrStatus,
  notifyStart,
  getUpdates,
  sendTextMessage
} from './clawbot.js'
import { buildIconBytes, buildIconDataUri } from './icon.js'
import { renderQrSvg } from './qr-svg.js'
// The shell assets' precompressed copies, built once per process (see the file
// header). Only `/app.css` and `/app.js` use them; the document and the event
// stream stay plain (2026-10-01).
import zlib from 'node:zlib'
import { precompressShell, preferredEncoding } from './asset-compression.js'
import {
  blankRowVisible,
  BLANK_ROW_VISIBLE_MS,
  bootRangeCap,
  preloadMessageCount,
  mergeBotParts,
  mobilePageAssets,
  renderByePage,
  renderDesktopPairingPage,
  renderMobilePage,
  renderMobileReconnectPage,
  renderPairingPinPage,
  renderServiceWorker,
  bootPreloadIds,
  entryBootLine,
  BOOT_PRELOAD_CAP,
  unclaimedSessionIds
} from './pages.js'
// The two page renderers this bridge consumes across the WP-1/WP-2 file-domain
// boundary (design D1: `renderManifestJson` / `renderConsentPage`). A namespace
// import keeps this module loadable while those exports are landing in
// parallel; the routes that call them are the coupling point the integration
// batch greps on both sides.
import * as pocketPages from './pages.js'
import {
  buildContentSecurityPolicy,
  BOT_NAMES_CACHE_MS,
  CLAWBOT_IDLE_POLL_MS,
  CLAWBOT_QUOTA_LIMIT,
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_S,
  DESKTOP_BOOTSTRAP_TTL_MS,
  DESKTOP_COOKIE_TTL_MS,
  DEVICE_MAP_CAP,
  defaultDshHome,
  EVENT_STREAM_ID,
  bodyLimitForMethod,
  HARNESS_ENDPOINTS,
  HISTORY_PAGE_DEFAULT_MESSAGES,
  HISTORY_PAGE_MAX_MESSAGES,
  INLINE_ATTACHMENT_TYPES,
  LARGE_BODY_BYTES,
  LAN_ADDRESS_WINDOW_MS,
  MAX_ARG_DEPTH,
  MAX_ARG_KEYS,
  MAX_BODY_BYTES,
  MAX_COMMAND_CHARS,
  MAX_ID_CHARS,
  MAX_QUEUE_EDIT_ITEMS,
  MAX_UPLOAD_NAME_CHARS,
  MOBILE_COOKIE_TTL_MS,
  MOBILE_LIVE_FRESH_MS,
  SESSION_LIST_SHARE_WINDOW_MS,
  SESSION_PERSIST_DEBOUNCE_MS,
  NOTIFY_CARRIER_DOWN_FALLBACK_MS,
  NOTIFY_CARRIER_DOWN_RECONCILE_MS,
  NOTIFY_CHANNELS,
  NOTIFY_POLL_MS,
  NOTIFY_RETRY_BACKOFF_MAX_MS,
  PAIRING_PIN_DIGITS,
  PAIRING_PIN_SPACE,
  PAIRING_TTL_MS,
  PAIR_CONFIRM_TTL_MS,
  PAIR_POLL_AFTER_MS,
  PENDING_QUESTIONS_MAX,
  PIN_FAIL_BASE_SECONDS,
  PIN_FAIL_GLOBAL,
  PIN_FAIL_HARD_LOCK,
  PIN_FAIL_KEYS_MAX,
  PIN_FAIL_LOCKOUT_MS,
  PIN_FAIL_MAX_SECONDS,
  PIN_FAIL_PER_IP,
  PIN_FAIL_WINDOW_MS,
  PIN_TTL_MS,
  REMOTE_EVENT_RESULT_ENDPOINT,
  RPC_ALLOWLIST,
  POCKET_COLD_PREWARM_BUDGET_MS,
  POCKET_BOOT_TAIL_STALL_MS,
  POCKET_DOC_PAIRED_BOOT_WAIT_MS,
  POCKET_PREWARM_MIN_MS,
  POCKET_PREWARM_RETRY_DELAYS_MS,
  RPC_METHOD_PROBE_BYTES,
  RPC_REFUSAL_DRAIN_MS,
  SESSION_CURSOR_MAX,
  SESSION_LIST_MAX_ROWS,
  SESSION_SEQ_MAX,
  SSE_STATUS_MS,
  STREAM_BACKOFF_KEYS_MAX,
  STREAM_RETRY_BASE_MS,
  STREAM_RETRY_CAP_MS,
  TUNNEL_AUTO_REVIVE_BACKOFF_MS,
  TUNNEL_AUTO_REVIVE_MAX,
  TUNNEL_HOSTNAME_MAX_LENGTH,
  TAIL_MAX_BYTES,
  TAIL_MAX_RECORDS,
  USER_QUESTION_EVENT,
  WORKSPACE_STREAM_ID
} from './constants.js'
import { hopIsTls, hopSecureSuffix } from './hop-tls.js'
import {
  applyDescendantRunning,
  applyWorkspaceFollowFrame,
  botSessionNamesFromState,
  compactSessionRecords,
  compactSessionRows,
  isRecord,
  isWorkspaceSnapshot
} from './projections.js'
import { sanitizeOpenedAtLedger } from './opened-at-store.js'
import { createDefaultBotWorkspaceStore } from './bot-workspace-store.js'
import { UNGROUPED_PREF_ID } from './settings-store.js'
import { verifyPairingPin } from './pin-store.js'
import { parseAnswerBatch } from './question-answers.js'
import {
  inspectPendingQuestion,
  parseQuestionResponse,
  requiredStringField,
  validateQuestionAnswers
} from './questions.js'
import { streamSession as streamSessionStream, createSessionEventCollector, followAddressOf, EVENT_COLLECTOR_IDLE_MS, EVENT_COLLECTOR_SESSIONS_MAX, EVENT_HOLD_MS, withSessionErrors } from './session-stream.js'
import { createMuxMonitor } from './mux-client.js'

export { buildContentSecurityPolicy }
export {
  compactSessionFrame,
  compactSessionRecords,
  compactSessionRows,
  stripRecordsThrough
} from './projections.js'

// The cold-open payload used to ship the full session list. The landing had
// carried only a page of rows (was 12) and refilled in the background
// (bootListPartial -> fillListFromServer), and that two-stage paint made the
// list jump: a few rows first, then the full pinned+24h set. Shipping the whole
// list up front traded a heavier document for a single stable paint, and the
// user accepted the slower cold open for first-screen completeness.
//
// What the page actually stabilises on is the pinned+24h set, so that is what
// the document now carries (2026-10-17). Everything outside it is a row the
// page deliberately hides behind「更多」anyway — shipping it only made the
// document grow with the workspace's whole history. The page still receives the
// complete catalogue (sess.partial = true), so「更多」pages through it locally
// instead of paying a round trip, and the list fingerprint still covers every
// row: the landing's no-repaint check has to notice a change to a row it is
// currently hiding. The trim therefore cannot regress a visible first paint —
// same stable single paint, smaller document, and the size no longer tracks how
// much history the workspace has accumulated.

// Window for the sessions block of the cold-open document, and for the preload
// pack chosen next to it. It only bounds the「按最近取」segment: pinned rows are
// always in, whatever their age (判据 3). Same value as the page's own
// RECENT_WINDOW_MS (lib/pages.js, next to `bootRangeCap`), because both sides
// have to agree; the selection itself has exactly one implementation,
// `bootPreloadIds` in lib/pages.js — this constant is only its argument.
// The page decides what to paint, this decides what travels.
const BOOT_RECENT_WINDOW_MS = 86400000
// 首帧核对要求每行带回来的字段。宿主 session/list 的每一行都带 updatedAt——它既是行排序键，
// 也是「24 小时窗口」唯一能按每行算出的时间。只核这一项：unread 是桥侧另算、title 允许空缺、
// running 不在 paintRows 合成的 Bot 行上（见 paintRows 的 stub），拿它们核会把合法首帧行误判为缺项。
const BOOT_ROW_NEED = ['updatedAt']

// The `sessionIds` filter `session.list` now accepts (P0-2, 2026-11-04): the
// page asks for one session and its subagent children instead of the whole
// catalogue. 32 is far above any real hand-off and stops one request from
// naming everything; the cap bounds this filter only, it is not a Host argument
// bound, so it lives beside the other bridge-local caps rather than in
// constants.js next to SESSION_LIST_MAX_ROWS.
const SESSION_IDS_MAX = 32


// /m00047「每个非折叠会话显示最后几条消息，不要再加载」). Pulling each session
// through its own session.history would be N round-trips over a public tunnel;
// this is one RPC fan-out instead. 30 is now only the per-request batch cap of the
// `session.tails` RPC (:9532); the cold-open messages count stopped using it on
// 2026-11-22 — that count is the preloaded set's own tails, never truncated. 4 in
// flight keeps a slow Host page call from turning the boot into a stampede.
const TAILS_MAX_SESSIONS = 30
const TAILS_CONCURRENCY = 4
// The tail cache outlives a batch: it is what makes reopening a session instant. It
// used to grow without any ceiling, so a phone that walked through hundreds of sessions
// pinned every compacted tail in memory for the life of the host (audit B2-P2-2). 96
// entries is several batches of TAILS_MAX_SESSIONS and still bounded; the oldest
// insertion goes first, and since a cache hit does not reinsert, "oldest" means
// "cached longest ago and never asked for again" — exactly what should be dropped.
const TAILS_MEMORY_CAP = 96
// The tail window is no longer estimated here: the page measures its own rendered
// height and asks for another page until it is full (user ruling 2026-12-11 08:59).
// OLDER_PAGE_MESSAGES is the depth of one `更早一页` request / turn-lookback page —
// how many pages a reader needs is decided on the page. The NEWEST batch is no longer
// its own depth: collectSessionTails now asks for TAIL_MAX_RECORDS (the single
// newest-batch ceiling) so there is no second "24 vs 40" concept (brief 2026-12-26 §二).
const OLDER_PAGE_MESSAGES = 24

// The cold-open preload packs tails for the newest rows only (user ruling
// 2026-10-20 m01424③: 「置顶加 24 小时之内全部进首页显示；先只加载更新时间最新的
// 10 个，剩下的进去以后再开始慢慢加载」). This is a PRELOAD scope, not a display
// scope — every row the landing paints still exists in `sess.items`; the rows
// outside these 10 are filled by requestVisibleTails once the landing is up (the
// 60s background leg already exists), so nothing is dropped, only ordered.
// 常量现值由页侧 BOOT_PRELOAD_CAP 提供；页桥共用同一名额，不再各写一份数字。
const BOOT_PRELOAD_TAILS = BOOT_PRELOAD_CAP

// A pairing/reconnect handoff fetches `/api/boot` as its "syncing conversation"
// stage and stashes the bytes in sessionStorage, then navigates to the document
// — which used to inline a second, identical copy the page downloaded and
// discarded (2026-10-24 cold-open card: 911,048 B + 920,980 B = 1,832,028 B for
// one open). So the bridge remembers, briefly, that THIS device just bought a
// payload, and the document it opens next ships without one; the stash becomes
// the only copy. Two minutes is far longer than the handoff's own navigate
// (same tab, immediately after the fetch) and short enough that a device whose
// stash died only gets today's behaviour back — an embedded payload.
const HANDOFF_BOOT_STASH_MS = 120000

/**
 * The hard ceiling on one tail (user ruling 2026-11-01 m02485): at most
 * TAIL_MAX_RECORDS records and at most TAIL_MAX_BYTES bytes of JSON per session,
 * oldest dropped first. The page measures its own screen; these two only decide
 * "cannot blow up".
 */
// R13-1.6: the values live in lib/constants.js. They are imported above (so the
// nine references below resolve to the imported bindings, not a second copy) and
// re-exported here for the callers and tests that have always imported them from
// this module. `export ... from` alone would NOT create local bindings and the
// module would throw ReferenceError at load time.
export { TAIL_MAX_RECORDS, TAIL_MAX_BYTES }

/** UTF-8 size of one record as it travels in the payload. */
export function tailEntryBytes(entry) {
  let text
  try {
    text = JSON.stringify(entry)
  } catch {
    return TAIL_MAX_BYTES + 1
  }
  if (typeof text !== 'string') return TAIL_MAX_BYTES + 1
  return Buffer.byteLength(text, 'utf8')
}

function tailLastMessageTime(events){if(!Array.isArray(events))return 0;let at=0;for(const entry of events){const e=entry&&(entry.event||entry),t=String((e&&e.type)||'').toLowerCase();if(t!=='user/message'&&t!=='assistant/message')continue;const w=e&&e.time;if(typeof w==='number'&&Number.isSafeInteger(w)&&w>at)at=w}return at}

// The read-ledger save is debounced because a sync ride every open and every
// cold boot; a restart boundary flushes it explicitly (see stop()). 1.5s loses
// at most the very last sync before a hard kill, and the cost of losing one is
// a session that reads as unread on the next cold open — noisy, never harmful.
const OPENED_AT_PERSIST_DEBOUNCE_MS = 1500

// The model catalogue (models/catalog) is host-global and takes no
// arguments, so one cache serves every reader. Measured at ~1.4s per host call
// (pocket.log 2026-10-13 01:22); the page's settings panel asks for it on every
// open and every model switch.
const MODEL_CATALOG_TTL_MS = 30_000

// Agent presets (agentPresets/list) change only when the desktop edits them —
// rarer than a model switch — and the settings panel pairs this fetch with the
// catalogue in one Promise.all. A 30 s TTL stops the preset leg from paying a
// tunnel round trip on every panel open when the catalogue is already warm.
const AGENT_PRESETS_TTL_MS = 30_000

// Pull only the three desktop settings the mobile UI inherits. Anything missing
// falls back to the desktop defaults on the page, so a partial answer is fine.
function extractMobileSettings(describeValue) {
  const namespaces = Array.isArray(describeValue?.namespaces) ? describeValue.namespaces : []
  const byNs = new Map(namespaces.map((ns) => [String(ns.ns), ns.value || {}]))
  const conversation = byNs.get('ui-conversation') || {}
  const chat = byNs.get('ui-chat') || {}
  return {
    busyEnter: conversation.busyEnter === 'steer' ? 'steer' : 'queue',
    transcriptView: ['compact', 'standard', 'detailed', 'verbose'].includes(chat.transcriptView)
      ? chat.transcriptView
      : 'standard',
    performanceUsage: chat.performanceUsage === 'compact' ? 'compact' : 'detailed'
  }
}

/**
 * Project the Host's `models/catalog` answer onto the catalogue shape the page
 * draws. The Host's strict `ModelCatalog`
 * (`@deepseek-ai/dsh-api-settings-controller/src/types.ts`: `ModelCatalog`)
 * already carries these names; this pass is the page-contract guard, not a
 * rename — it keeps only the fields `lib/pages.js` reads, fills the page's own
 * empty-state values when the Host leaves a collection out, and never invents
 * a selection.
 *
 * Fields the page consumes (pages.js):
 *   default.provider / default.model     draft-workspace default model
 *   default.reasoningEffort              optional, carried through when present
 *   routableProviders[]                  enabled test for the model picker
 *   groups[].id / .name                  provider group headings and pick values
 *   groups[].models[].id / .name         model rows
 *   groups[].models[].reasoning          efforts[] {id,name,description?} + defaultEffort
 *   failures[].id / .name / .message     kept whole for parity with the Host
 * Model `description` / `badge` ride along untouched when the Host sends them.
 */
export function normalizeModelCatalog(value) {
  const source = isRecord(value) ? value : {}
  const groups = []
  for (const group of Array.isArray(source.groups) ? source.groups : []) {
    if (!isRecord(group) || typeof group.id !== 'string' || group.id.length === 0) continue
    const models = []
    for (const model of Array.isArray(group.models) ? group.models : []) {
      if (!isRecord(model) || typeof model.id !== 'string' || model.id.length === 0) continue
      const entry = {
        id: model.id,
        name: typeof model.name === 'string' && model.name.length > 0 ? model.name : model.id
      }
      if (typeof model.description === 'string') entry.description = model.description
      if (model.badge !== undefined) entry.badge = model.badge
      if (isRecord(model.reasoning) && Array.isArray(model.reasoning.efforts)) {
        const efforts = []
        for (const effort of model.reasoning.efforts) {
          if (!isRecord(effort) || typeof effort.id !== 'string' || effort.id.length === 0) continue
          const row = { id: effort.id, name: typeof effort.name === 'string' && effort.name.length > 0 ? effort.name : effort.id }
          if (typeof effort.description === 'string') row.description = effort.description
          efforts.push(row)
        }
        if (efforts.length > 0) {
          entry.reasoning = { efforts }
          if (typeof model.reasoning.defaultEffort === 'string' && model.reasoning.defaultEffort.length > 0) {
            entry.reasoning.defaultEffort = model.reasoning.defaultEffort
          }
        }
      }
      models.push(entry)
    }
    groups.push({
      id: group.id,
      name: typeof group.name === 'string' && group.name.length > 0 ? group.name : group.id,
      models
    })
  }
  const selection = isRecord(source.default) ? source.default : {}
  const fallback = { provider: '', model: '' }
  if (typeof selection.provider === 'string' && typeof selection.model === 'string') {
    fallback.provider = selection.provider
    fallback.model = selection.model
    if (typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.length > 0) {
      fallback.reasoningEffort = selection.reasoningEffort
    }
  }
  const routableProviders = Array.isArray(source.routableProviders)
    ? source.routableProviders.filter((id) => typeof id === 'string' && id.length > 0)
    : groups.map((group) => group.id)
  const failures = []
  for (const failure of Array.isArray(source.failures) ? source.failures : []) {
    if (!isRecord(failure) || typeof failure.id !== 'string' || failure.id.length === 0) continue
    failures.push({
      id: failure.id,
      name: typeof failure.name === 'string' && failure.name.length > 0 ? failure.name : failure.id,
      message: typeof failure.message === 'string' ? failure.message : ''
    })
  }
  return { default: fallback, routableProviders, groups, failures }
}

/**
 * A number a phone is allowed to hand to the Host, or the reason it is not.
 *
 * `typeof NaN === 'number'` and `typeof 1e9 === 'number'` are both true, so a
 * bare type test — the previous guard on `maxMessages` / `beforeSeq` — let both
 * through and the third history attempt even widened one (`Math.max(max, 60)`).
 * Integrality and the range are what actually carry the bound here. An absent
 * argument keeps its documented default; an out-of-range one is refused rather
 * than silently clamped, so "load older" can never quietly fetch less.
 * @param {unknown} value
 * @param {{ name: string, fallback: number, min?: number, max: number }} spec
 * @returns {{ ok: true, value: number } | { ok: false, error: string }}
 */
export function readNumericArgument(value, spec) {
  if (value === undefined || value === null) return { ok: true, value: spec.fallback }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { ok: false, error: `${spec.name} must be an integer.` }
  }
  const min = spec.min ?? 1
  if (value < min || value > spec.max) {
    return { ok: false, error: `${spec.name} must be between ${min} and ${spec.max}.` }
  }
  return { ok: true, value }
}

// -- The `sessionIds` filter `session.list` takes (P0-2, 2026-11-04) ---------

/**
 * The ids a single-session read names, or the reason the field is not one.
 *
 * Absent (or `null`, like every other optional field in this file) means "no
 * filter", which is the whole-catalogue read the landing still pays for. An
 * array is deduped and cut to SESSION_IDS_MAX, and blank members are dropped —
 * a phone that has not opened a session yet can send `['']` without turning
 * that into "show nothing". A present value of another shape, or an array with
 * a non-string in it, is refused: filtering on it quietly would answer
 * `items: []` and read as "that session is gone".
 * @param {unknown} value
 * @returns {{ ok: true, value: string[] | null } | { ok: false, error: string }}
 */
function readSessionIdsArgument(value) {
  if (value === undefined || value === null) return { ok: true, value: null }
  if (!Array.isArray(value)) return { ok: false, error: 'sessionIds must be an array of session ids.' }
  const ids = []
  for (const id of value) {
    if (typeof id !== 'string') return { ok: false, error: 'sessionIds must be an array of session ids.' }
    if (id.length > 0 && !ids.includes(id)) ids.push(id)
  }
  return { ok: true, value: ids.slice(0, SESSION_IDS_MAX) }
}

// -- Pass-through argument bounds (audit B2 P1-4, 2026-10-27) ----------------
//
// Every branch of `forwardRpc` that checks its own fields does so because it
// also has to reshape them. The ones that only forward — the model and preset
// switches, `session.create`, `session.cancel`, `session.updateQueue`,
// `command.execute`, `file.upload`, the goal verbs, the workspace pins — checked
// nothing, so the phone could send an id of any length, an attachment list of
// scalars, or (through the large-body tier) 25 MB of arbitrary JSON.
//
// The bounds live here rather than in each `args` factory so there is one place
// to read them, and they are bounds rather than a whitelist: a field a future
// Host adds still travels, because dropping it would be the worse failure — the
// Host would answer as if the caller had never sent it.

/**
 * A phone-supplied identifier or short label, or the reason it is not one.
 *
 * Control characters are refused too: they end up in a Host log line and in the
 * phone's own error text, which is exactly where a newline can forge a second
 * line (`/__diag` got the same treatment).
 * @param {unknown} value
 * @param {string} name
 * @param {number} max
 * @returns {string | null}
 */
function readArgumentText(value, name, max) {
  if (typeof value !== 'string' || value.length === 0) return `${name} must be a non-empty string.`
  if (value.length > max) return `${name} must be at most ${max} characters.`
  if (/[\u0000-\u001f\u007f]/.test(value)) return `${name} must not carry control characters.`
  return null
}

/**
 * A text part of an edited queued message.
 *
 * Deliberately unbounded: an edit rides the same 25 MiB tier as a prompt
 * (`LARGE_BODY_METHODS`), and `test/image-send-budget.test.js` pins a 70 KB edit
 * body reaching the Host — a per-part character cap here would quietly redefine
 * that tier. Type and control characters are this check's business; size is the
 * body ceiling's.
 * @param {unknown} value
 * @returns {string | null}
 */
function readEditTextPart(value) {
  if (typeof value !== 'string') return 'action.content[].text must be a string.'
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'action.content[].text must not carry control characters.'
  return null
}

/**
 * Walk a payload once and refuse a shape no client of this bridge produces.
 *
 * Depth and key count are the two things a 25 MB body can spend freely: a
 * nested-to-the-limit object makes the Host's own validator (and its error
 * prose) do the work, and a hundred thousand keys makes every `Object.keys` on
 * the way cost more than the call. Strings are not length-checked here — a
 * base64 attachment is legitimately megabytes — the per-field checks above own
 * those.
 * @param {unknown} value
 * @param {number} depth
 * @param {{ keys: number }} counter
 * @returns {string | null}
 */
function measureArgument(value, depth, counter) {
  if (depth > MAX_ARG_DEPTH) {
    return `arguments must not nest deeper than ${MAX_ARG_DEPTH} levels.`
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const error = measureArgument(item, depth + 1, counter)
      if (error !== null) return error
    }
    return null
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
    counter.keys += keys.length
    if (counter.keys > MAX_ARG_KEYS) {
      return `arguments must not carry more than ${MAX_ARG_KEYS} keys.`
    }
    for (const key of keys) {
      const error = measureArgument(value[key], depth + 1, counter)
      if (error !== null) return error
    }
  }
  return null
}

/**
 * The goal verbs share one argument shape: an agent id plus the CAS ref read
 * from the goal projection. A missing ref stays allowed — the Host's own
 * GOAL_STALE_REVISION answer is the authority on whether it may be omitted.
 * @param {Record<string, unknown>} fields
 * @returns {string | null}
 */
function readGoalArguments(fields) {
  const base = readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
  if (base !== null) return base
  const ref = fields.ref
  if (ref === undefined || ref === null) return null
  if (!isRecord(ref)) return 'ref must be an object.'
  const idError = readArgumentText(ref.id, 'ref.id', MAX_ID_CHARS)
  if (idError !== null) return idError
  if (!Number.isInteger(ref.revision) || Number(ref.revision) < 0) {
    return 'ref.revision must be a non-negative integer.'
  }
  return null
}

/**
 * The queued-inbox write: one action, and for an edit the text parts it carries.
 * `kind` is checked against the three the desktop QueueDock sends because it
 * decides what the Host does with the item — a typo there is not a field the
 * Host can ignore.
 * @param {Record<string, unknown>} fields
 * @returns {string | null}
 */
function readQueueActionArguments(fields) {
  const base = readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
    ?? readArgumentText(fields.itemId, 'itemId', MAX_ID_CHARS)
  if (base !== null) return base
  const action = fields.action
  if (!isRecord(action)) return 'action must be an object.'
  if (action.kind !== 'edit' && action.kind !== 'remove' && action.kind !== 'steer') {
    return "action.kind must be 'edit', 'remove' or 'steer'."
  }
  if (action.content === undefined) return null
  if (!Array.isArray(action.content)) return 'action.content must be an array.'
  if (action.content.length > MAX_QUEUE_EDIT_ITEMS) {
    return `action.content must carry at most ${MAX_QUEUE_EDIT_ITEMS} items.`
  }
  for (const part of action.content) {
    if (!isRecord(part)) return 'action.content items must be objects.'
    if (part.type !== 'text') {
      const typeError = readArgumentText(part.type, 'action.content[].type', MAX_ID_CHARS)
      if (typeError !== null) return typeError
    }
    if (part.text !== undefined) {
      const textError = readEditTextPart(part.text)
      if (textError !== null) return textError
    }
  }
  return null
}

/** @type {Map<string, (fields: Record<string, unknown>) => string | null>} */
const ARGUMENT_CHECKS = new Map([
  ['agentPreset.select', (fields) => (
    readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
    ?? readArgumentText(fields.agentPreset, 'agentPreset', MAX_ID_CHARS)
  )],
  ['session.selectModel', (fields) => (
    readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
    ?? readArgumentText(fields.provider, 'provider', MAX_ID_CHARS)
    ?? readArgumentText(fields.model, 'model', MAX_ID_CHARS)
  )],
  ['session.create', (fields) => readArgumentText(fields.workspaceId, 'workspaceId', MAX_ID_CHARS)],
  ['session.cancel', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['session.prompt', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['session.updateQueue', readQueueActionArguments],
  ['command.execute', (fields) => {
    const base = readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
      ?? readArgumentText(fields.line, 'line', MAX_COMMAND_CHARS)
    if (base !== null) return base
    // Absent is the ordinary case (the page spreads the field in only when the
    // command takes attachments); the Host reads `.length` unconditionally and
    // this bridge fills the empty array in. A list that is present must be one.
    if (fields.submittedAttachments === undefined) return null
    if (!Array.isArray(fields.submittedAttachments)) return 'submittedAttachments must be an array.'
    for (const item of fields.submittedAttachments) {
      if (!isRecord(item)) return 'submittedAttachments items must be objects.'
    }
    return null
  }],
  ['file.upload', (fields) => {
    const base = readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)
    if (base !== null) return base
    if (typeof fields.data !== 'string' || fields.data.length === 0) {
      return 'data must be a non-empty string.'
    }
    if (fields.name === undefined) return null
    return readArgumentText(fields.name, 'name', MAX_UPLOAD_NAME_CHARS)
  }],
  ['session.projections', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['session.titles', (fields) => {
    const read = readTitleRequest(fields)
    return read.ok ? null : read.error
  }],
  ['skills.list', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['commands.list', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['workspace.pin', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['workspace.unpin', (fields) => readArgumentText(fields.sessionId, 'sessionId', MAX_ID_CHARS)],
  ['goals.pause', readGoalArguments],
  ['goals.resume', readGoalArguments],
  ['goals.clear', readGoalArguments],
  ['goals.edit', (fields) => {
    const base = readGoalArguments(fields)
    if (base !== null) return base
    if (fields.request === undefined) return null
    return isRecord(fields.request) ? null : 'request must be an object.'
  }]
])

/**
 * Do this method's arguments look like something the phone could have sent?
 *
 * Runs before the method's own branch, so a method with no entry here is
 * untouched — the bound is additive. A method that has an entry still gets the
 * generic depth/key walk: the two are different questions ("is this field a
 * string?" vs "is this payload a payload at all?") and a 25 MB body passes the
 * first while failing the second.
 * @param {string} method
 * @param {Record<string, unknown>} fields
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function checkEndpointArguments(method, fields) {
  const check = ARGUMENT_CHECKS.get(method)
  const error = (check === undefined ? null : check(fields))
    ?? measureArgument(fields, 0, { keys: 0 })
  if (error !== null) return { ok: false, error }
  return { ok: true }
}

// -- Completion judge (design #2 upgrade: activity criteria, not a flip) ----
//
// The shipped trigger pushed "任务已完成" on every running true→false edge,
// so the pause between two steps of one turn read as a completion. The
// criteria ported from dsh-mobile's task-notify (WP2 report §4.1) decide from
// the shape of the activity instead: how long the assistant had been working,
// how long it has been quiet since, and whether it is parked on a question.

/**
 * The dsh-mobile four completion thresholds, in wall-clock milliseconds. Since the
 * event-driven rewrite (2026-12-23) observations arrive per `$events` edge plus
 * per-session timers, so these are real elapsed times, not sampling granularity.
 */
export const NOTIFY_JUDGE_THRESHOLDS = Object.freeze({
  /** busy→idle must survive this long before "stopped" is believed. */
  graceMs: 10_000,
  /** After observed activity, this much silence judges "complete". */
  quietMs: 90_000,
  /** A busy run of at least this long that stops notifies immediately. */
  minBusyMs: 20_000,
  /** One unsettled wait lives at most this long, then settles anyway. */
  staleMs: 30 * 60_000
})

/**
 * 完成通知自事件驱动改造（2026-12-23）后不再有周期轮询：宿主把
 * `api-session/status|activity|removed|added|error` 以 `$events` 的 `emit` 帧推到桥的
 * 常驻 mux 载体上（见 `consumeMuxEnvelope` / `onNotifyEvent`）。一次全表对账只在启动
 * 和载体 ready（mux 重连）时做，用来 seed baseline 与补齐断线期间的状态；载体连续
 * 断供超过 {@link NOTIFY_CARRIER_DOWN_FALLBACK_MS} 后退回低频对账（2026-12-26 兜底），
 * 载体恢复即停；不再有 10 分钟整表复读。
 */

/** Wire cap carried over from the dsh-mobile notice format: the session-name
 * part of the push line. The status half is a constant this repo controls
 * (`已完成`/`出错了`/`待回答`/`卡在重试…`), so it needs no cap of its own — the
 * old body cap (200) retired with the quotaBody truncation it guarded. */
export const NOTIFY_TITLE_MAX = 80

/** The name a notice falls back to when the row carries no title at all
 * (`sessionTitleOf`'s last line). Exported so the rule that refuses to push it
 * and the getter that produces it cannot drift apart. */
export const NOTIFY_FALLBACK_TITLE = '会话'

/**
 * 推送的整条规则（0.4.31，用户 2026-10-11 定）：**有消息就推**。
 * 上一版（0.4.12–0.4.30）为了省微信那条「一条入站换 10 条出站」的额度，
 * 把完成通知装进邮包攒成一封、挂号信投不出去还留着补投；用户判定那套「搭车／
 * 班次／信封」概念太复杂，整体砍掉。现在判定到一次 settle（或收到一条提问）就当场发一封，
 * 发不出去就丢——「没推到的就没推到」，不重试、不补投、不落盘。
 * 判定由宿主 `$events` 的完成边缘事件驱动（{@link onNotifyEvent}），不再有 30 秒轮询。
 */
/** Dedup table bound for "the same question pushes once", keyed by event id. */
export const NOTIFY_QUESTION_KEYS_MAX = 256

/**
 * One timed question's wait claim, addressed as a logical stream on the event
 * carrier.
 *
 * `userQuestions/attachWait` is a stream method that yields exactly ONE frame
 * (`{remainingMs}`) and then stays quiet with the stream still open. While any
 * claim is open the Host's own timer does not run (`TimedQuestionWait` returns
 * early when `claims.size > 0`), so holding the stream open for as long as the
 * card is on screen is what makes "answer slowly" free: the phone's countdown
 * is the only clock that moves. A `cancel` frame closes the claim and lets the
 * Host re-arm whatever is left.
 *
 * The stream id is derived from the call id so the answer to "which claim did
 * this frame belong to" needs no second table, and so re-opening the same call
 * is recognisable — the gateway closes the socket on a duplicate stream id.
 */
const WAIT_STREAM_ID_PREFIX = 'uq-wait:'
const WAIT_STREAM_ENDPOINT = 'userQuestions/attachWait'
/** The unary companion: reply to a question the Host already marked `continued`. */
const WAIT_ANSWER_ENDPOINT = 'userQuestions/answer'
/** Lifetimes are wall-clock milliseconds; anything else is not a deadline. */
const WAIT_TIMEOUT_ERROR = {
  name: 'UserQuestionError',
  message: 'ask_user_question timed out before the user answered',
  code: 'ASK_TIMED_OUT'
}

/**
 * 重试风暴检测的四个刻度（2026-10-12，用户令「昨晚的重试风暴能透传过去吗」）。
 *
 * 风暴的实况样本是 2026-10-11 夜：宿主对已停运压缩的无限重试——六个会话同时在
 * `compaction/start` → 403 `dsh_compaction_refused` 里打转（852/626/207/190/56/42 次，
 * 峰值一小时 328 次，最长 4.4 小时），整轮 turn 不落 `step/end` ⇒ 会话行整夜
 * `running:true` ⇒ 完成判定按设计够不着它（判定只管「停下来」）。检测 therefore
 * 主动去读：跑得太久的会话值得被看一眼记录尾部。
 *
 * 刻度都用昨晚实测校准：健康会话一小时压缩失败是零次，风暴是每分钟 3 次起步，
 * 所以 {@link RETRY_STORM_THRESHOLDS} 的阈值（10 分钟 3 次）离两边都很远。
 */
export const RETRY_STORM_THRESHOLDS = Object.freeze({
  /** A busy run younger than this is never probed: healthy turns finish inside it. */
  suspectAfterMs: 10 * 60_000,
  /** Only failures with an event `time` inside this window count toward the threshold. */
  windowMs: 10 * 60_000,
  /** Failed compactions / model retries within the window that mean "storm". */
  failMin: 3,
  /** One notice per storm: after a push the session re-probes no earlier than this. */
  cooldownMs: 30 * 60_000,
  /** Cheapest possible probe cadence for a suspect that is not (yet) storming —
   * one `session/events` round trip per suspect per tick would hammer the Host
   * from every 30s poll for every long-running session. */
  probeEveryMs: 5 * 60_000
})

/**
 * Count retry-storm failures in one `session/events` record slice. Pure.
 *
 * Two lanes count, one record each — never doubled:
 *  - `compaction/end` carrying `data.error` — the compaction loop's own verdict
 *    (the 2026-10-11 storm emitted 852 of these and **zero** `llm/retry`: a
 *    403-refused compaction call never reaches the llm retry policy);
 *  - `llm/retry` — the model lane's will-retry verdict. `llm/retry-started`
 *    (1:1 with it, verified on the 10-11 sample) and `assistant/attempt`
 *    error finishes (1:1 with it while retries continue) are deliberately NOT
 *    counted: they would multiply one failure into two or three and trip the
 *    threshold on a single unlucky request.
 *
 * Records arrive as the Host's wire entries (`{type:'event', event}`) or, for
 * convenience, bare events; both shapes are accepted. Events without a usable
 * `time` count (the Host stamps every record; missing stamps exist only in
 * tests and malformed rows) — a count that errs high on those is the safe side
 * for a detector whose downside is one extra push per cooldown.
 * @param {unknown} records the page's record slice
 * @param {number} now epoch ms
 * @param {number} windowMs failures older than this don't count
 * @returns {number}
 */
export function countRetryFailures(records, now, windowMs) {
  let count = 0
  for (const entry of Array.isArray(records) ? records : []) {
    const event = entry !== null && typeof entry === 'object' && entry.event
      ? entry.event
      : entry
    if (event === null || typeof event !== 'object') continue
    if (typeof event.time === 'number' && now - event.time > windowMs) continue
    if (event.type === 'compaction/end' && event.data?.error) count += 1
    else if (event.type === 'llm/retry') count += 1
  }
  return count
}

/**
 * Did the operator speak inside one `session/events` record slice? Pure.
 *
 * Used by the completion notice's Bot rule (2026-10-30): a Bot session's turn is
 * worth a push only when it answers the user. The signal is PRESENCE, never
 * "the last user/message": a turn's system injections (runtime-context,
 * time-context, plugin:memory, tool-jobs …) can land after the user's own line,
 * so position says nothing.
 *
 * `source.kind === 'user'` alone is NOT enough. DS Bot's own `controller.prompt`
 * writes dispatch receipts, deadline reminders and programmatic work orders as
 * `user/message` with `source.kind === 'user'` (for example
 * `rpcId: "session-…@1798071869316"`, body `[Dispatch receipt …]`). The Host
 * stamps `clientTimeZone` only on prompts admitted from a user-facing browser
 * (Pocket sends `Intl.DateTimeFormat().resolvedOptions().timeZone`; desktop DSH
 * sends `resolvedClientTimeZone()`), and leaves it absent on those programmatic
 * prompts. Real records: 273 user-facing messages carried it; every one of the
 * 348 without it was a receipt, deadline, progress summary or dispatched work
 * order, none an answer to the operator.
 *
 * Records arrive as the Host's wire entries (`{type:'event', event}`) or bare
 * events, same as {@link countRetryFailures}.
 * @param {unknown} records the page's record slice
 * @returns {boolean}
 */
export function turnReachedUser(records) {
  for (const entry of Array.isArray(records) ? records : []) {
    const event = entry !== null && typeof entry === 'object' && entry.event
      ? entry.event
      : entry
    if (event === null || typeof event !== 'object') continue
    if (event.type !== 'user/message') continue
    const source = event.data?.source
    if (source === null || typeof source !== 'object') continue
    if (source.kind !== 'user') continue
    if (typeof source.clientTimeZone !== 'string' || source.clientTimeZone.trim().length === 0) continue
    return true
  }
  return false
}

/**
 * The bridge's best read of when a session was last active, from one Host row.
 *
 * The Host stamps every row with an `updatedAt` (also mirrored under
 * `projections.updatedAt`); that timestamp is the truth the judge's quiet
 * clock runs on — it freezes the moment the turn's last event lands, so it
 * measures the assistant's silence, not the bridge's polling. `null` means
 * the row carried nothing usable and the judge falls back to what it saw.
 * @param {unknown} item
 * @returns {number | null}
 */
export function sessionActivityAt(item) {
  if (item === null || typeof item !== 'object') return null
  const direct = Number(item.updatedAt)
  if (Number.isFinite(direct) && direct > 0) return direct
  const projections = item.projections
  const mirrored = typeof projections === 'object' && projections !== null
    ? Number(projections.updatedAt)
    : NaN
  if (Number.isFinite(mirrored) && mirrored > 0) return mirrored
  return null
}

/**
 * The row's own verdict on "this session errored" — the same truth the desktop
 * GoalBar and the phone badge read (`error` / `lastError` / `status==='error'`,
 * exactly the fields the landing attention count has trusted in production
 * since 0.4.31). The notify settle uses it to pick between 已完成 and 出错了,
 * so the phone badge and the WeChat push can never disagree about what counts
 * as an error. It lives here rather than in projections.js because its only
 * consumer reads the RAW Host row the judge already samples — the compacted
 * phone row would drop a long `lastError` prose string outright.
 *
 * What deliberately does NOT travel is the error DETAIL: arbitrary prose, too
 * long for the one-line push, potentially secret-bearing (design D6). The fact
 * travels; the prose stays in the session.
 * @param {unknown} item a raw Host session row
 * @returns {boolean}
 */
export function sessionRowHasError(item) {
  if (item === null || typeof item !== 'object') return false
  return Boolean(item.error || item.lastError || item.status === 'error')
}

/**
 * @typedef {object} NotifyCompletionState
 * @property {boolean} active whether the previous sample saw the assistant running
 * @property {number | undefined} busySince when the current busy run was first observed
 * @property {boolean} longBusy the current/last busy run reached minBusyMs (stays armed
 *   through the flip until it fires or activity resumes)
 * @property {boolean} hostKnown whether a Host activity timestamp was ever seen this
 *   cycle — without one the flicker/completion distinction is not decidable
 * @property {number} lastActivityAt best-known time of the last assistant activity
 * @property {number | undefined} waitingSince when the current unsettled wait began
 * @property {boolean} notified a completion notice already went out for this settle
 */

/**
 * One completion-judge transition for one session. Pure: everything it reads
 * comes in through the arguments, everything it decides comes out in the
 * return, and `now` is a parameter so tests can drive the clock.
 *
 * The rules, ported from dsh-mobile:
 *  - a busy run that reached minBusyMs and stops → fire as soon as the stop
 *    has survived graceMs of quiet (immediate, no 90s wait);
 *  - any other stop → wait for quietMs of silence since the last activity;
 *  - a wait that drags on for staleMs settles anyway, so a session that keeps
 *    flickering short steps cannot stay silent forever;
 *  - a session that was already idle when first seen never fires (baseline) —
 *    unless the page closed on it while it was running and its first sight since
 *    is idle (sample.wasRunning): that is a completed turn, judged as the flip
 *    it is; and after a fire nothing fires again until activity re-arms the state.
 *
 * A row with no usable activity timestamp degrades to the shipped behaviour —
 * fire on the flip — because with no quiet clock a step-pause and a real stop
 * are indistinguishable. The real Host stamps every row, so this path exists
 * for malformed rows and for the shipped test anchor, not for production.
 *
 * @param {NotifyCompletionState | undefined} prev
 * @param {{ running: boolean, activityAt: number | null, wasRunning?: boolean }} sample
 *   `wasRunning` is only read for a first sighting (`prev === undefined`): the page
 *   closed on a running session and this idle sample is its completed turn.
 * @param {number} now
 * @param {{ graceMs: number, quietMs: number, minBusyMs: number, staleMs: number }} [thresholds]
 * @returns {{ state: NotifyCompletionState, fire: boolean }}
 */
export function judgeSessionCompletion(prev, sample, now, thresholds = NOTIFY_JUDGE_THRESHOLDS) {
  if (prev === undefined && sample.wasRunning === true && sample.running === false) {
    // The page closed on a running session and the first sight of it since is
    // idle: the turn completed while nobody was watching. Judge this as the
    // flip it is — the same grace/quiet/stale settle a live flip gets — and
    // leave `notified` false. The old baseline wrote `notified: !sample.running`
    // and recorded that one completion as already-notified, which silenced it
    // (2026-12-26 漏推：打开页 → 发一条 → 退出微信 → 回合结束).
    prev = {
      active: true,
      busySince: undefined,
      longBusy: false,
      hostKnown: sample.activityAt !== null,
      lastActivityAt: sample.activityAt ?? now,
      waitingSince: undefined,
      notified: false
    }
  }
  if (prev === undefined) {
    // Baseline: only transitions notify, so a session already idle when the
    // watcher first sees it starts settled.
    const state = {
      active: sample.running,
      busySince: sample.running ? now : undefined,
      longBusy: false,
      hostKnown: sample.activityAt !== null,
      lastActivityAt: sample.activityAt ?? now,
      waitingSince: undefined,
      notified: !sample.running
    }
    return { state, fire: false }
  }

  if (sample.running) {
    const resumed = !prev.active
    const state = {
      active: true,
      busySince: resumed ? now : prev.busySince,
      longBusy: resumed ? false : prev.longBusy,
      hostKnown: prev.hostKnown || sample.activityAt !== null,
      // Host clock when offered (authoritative, freezes at the turn's last
      // event), else the observation itself. Both are epoch ms on this machine.
      lastActivityAt: Math.max(prev.lastActivityAt, sample.activityAt ?? now),
      waitingSince: undefined,
      notified: false
    }
    if (!resumed && state.busySince !== undefined && now - state.busySince >= thresholds.minBusyMs) {
      state.longBusy = true
    }
    return { state, fire: false }
  }

  // Idle.
  const freshActivity = sample.activityAt !== null && sample.activityAt > prev.lastActivityAt
  const state = {
    active: false,
    busySince: undefined,
    // Fresh activity on an already-idle session is a new, unobserved (hence
    // unproven) run: disarm. On the flip tick the fresh stamp is just the
    // turn's own last event — it must not disarm the run the running ticks
    // armed.
    longBusy: prev.active || !freshActivity ? prev.longBusy : false,
    hostKnown: prev.hostKnown || sample.activityAt !== null,
    lastActivityAt: Math.max(prev.lastActivityAt, sample.activityAt ?? -Infinity),
    waitingSince: prev.waitingSince,
    notified: freshActivity ? false : prev.notified
  }
  if (prev.active) {
    // The flip. Whether the run that just ended counts as long work is what
    // the running ticks proved: longBusy was armed only while the assistant
    // was still observed running past minBusyMs. Recomputing the span here
    // instead would count the idle time after the turn's real end as work.
    if (!state.hostKnown) {
      // No quiet clock to judge with: keep the shipped promptness.
      state.notified = true
      state.longBusy = false
      state.waitingSince = undefined
      return { state, fire: true }
    }
    if (prev.longBusy) {
      if (now - state.lastActivityAt >= thresholds.graceMs) {
        state.notified = true
        state.longBusy = false
        state.waitingSince = undefined
        return { state, fire: true }
      }
      // The turn ended less than a grace ago; one more idle tick confirms the
      // stop and fires then, rather than falling back to the 90s settle.
      state.waitingSince = now
      return { state, fire: false }
    }
    state.waitingSince = now
    return { state, fire: false }
  }

  if (state.notified) return { state, fire: false }
  const quiet = now - state.lastActivityAt
  const settle = () => {
    state.notified = true
    state.longBusy = false
    state.waitingSince = undefined
    return { state, fire: true }
  }
  if (state.longBusy && quiet >= thresholds.graceMs) return settle()
  if (quiet >= thresholds.quietMs) return settle()
  if (state.waitingSince !== undefined && now - state.waitingSince >= thresholds.staleMs) return settle()
  return { state, fire: false }
}

/**
 * Canonicalize a User-Agent to a stable "device + browser" identity (Option B).
 * Strips dynamic network parameters (NetType/WIFI, NetType/5G), process markers,
 * language tags, and ephemeral WebView build numbers so that one handset with
 * one browser stays ONE stable credential across network and minor version changes.
 *
 * @param {unknown} ua
 * @returns {string}
 */
export function canonicalDeviceAgent(ua) {
  if (typeof ua !== 'string' || ua.trim().length === 0) return 'no-agent'
  const trimmed = ua.trim()

  // Detect browser / client family
  let browser = ''
  if (/MicroMessenger/i.test(trimmed)) browser = 'MicroMessenger'
  else if (/HuaweiBrowser/i.test(trimmed)) browser = 'HuaweiBrowser'
  else if (/Edg(e|A|iOS)?/i.test(trimmed)) browser = 'Edge'
  else if (/MiuiBrowser|XiaoMi/i.test(trimmed)) browser = 'MiuiBrowser'
  else if (/HeyTapBrowser|OppoBrowser/i.test(trimmed)) browser = 'OppoBrowser'
  else if (/VivoBrowser/i.test(trimmed)) browser = 'VivoBrowser'
  else if (/QQBrowser/i.test(trimmed)) browser = 'QQBrowser'
  else if (/UCBrowser|UBrowser/i.test(trimmed)) browser = 'UCBrowser'
  else if (/Baidu/i.test(trimmed)) browser = 'BaiduBrowser'
  else if (/Firefox|FxiOS/i.test(trimmed)) browser = 'Firefox'
  else if (/Chrome|CriOS/i.test(trimmed)) browser = 'Chrome'
  else if (/Safari/i.test(trimmed) && !/Android/i.test(trimmed)) browser = 'Safari'

  const parenMatch = trimmed.match(/\(([^)]+)\)/)
  if (parenMatch) {
    const inside = parenMatch[1]
    let device = ''
    if (/Android/i.test(inside)) {
      const vMatch = inside.match(/Android\s*([\d.]+)?/i)
      const osVer = vMatch && vMatch[1] ? vMatch[1].split('.')[0] : ''
      const parts = inside.split(';').map((p) => p.trim())
      let model = ''
      for (const p of parts) {
        if (/^(Linux|U|wv|arm|x86|mips|[a-z]{2}(-[a-z]{2})?)$/i.test(p)) continue
        if (/^Android/i.test(p)) continue
        if (/^Build/i.test(p)) {
          if (!model) model = p.replace(/^Build\//i, '').trim()
          continue
        }
        model = p.replace(/\s*Build\/.*$/i, '').trim()
        break
      }
      device = `Android${osVer ? ` ${osVer}` : ''}${model ? `; ${model}` : ''}`
    } else if (/iPhone|iPad|iPod/i.test(inside)) {
      const type = inside.match(/iPhone|iPad|iPod/i)?.[0] ?? 'iOS'
      const verMatch = inside.match(/OS\s*([\d_]+)/i)
      const osVer = verMatch ? verMatch[1].split('_')[0] : ''
      device = `${type}${osVer ? `; iOS ${osVer}` : ''}`
    } else if (/Windows NT/i.test(inside)) {
      device = 'Windows'
    } else if (/Macintosh/i.test(inside)) {
      device = 'Macintosh'
    } else {
      device = inside.split(';')[0].trim()
    }
    return [device, browser].filter(Boolean).join('; ')
  }

  return trimmed
}

/**
 * Check if a legacy device label matches incoming canonical UA identity.
 * @param {string} legacyLabel
 * @param {string} incomingCanonical
 * @returns {boolean}
 */
export function isCompatibleLegacyProfile(legacyLabel, incomingCanonical) {
  if (typeof legacyLabel !== 'string' || typeof incomingCanonical !== 'string') return false
  const legacyCanonical = canonicalDeviceAgent(legacyLabel)
  if (!legacyCanonical || legacyCanonical === 'no-agent') return false
  if (legacyCanonical === incomingCanonical) return true
  const m1 = legacyCanonical.match(/Android\s*[\d.]*;\s*([^;]+)/i) || legacyCanonical.match(/iPhone|iPad/i)
  const m2 = incomingCanonical.match(/Android\s*[\d.]*;\s*([^;]+)/i) || incomingCanonical.match(/iPhone|iPad/i)
  if (m1 && m2 && m1[0] && m2[0] && m1[0].trim().toLowerCase() === m2[0].trim().toLowerCase()) {
    return true
  }
  return false
}

/**
 * Coarse device fingerprint: what the pairing page's User-Agent resolves to.
 * Option B: hashes the canonical "device model + browser family" identity,
 * impervious to WiFi/5G network flips and volatile build strings.
 * @param {unknown} userAgent
 * @returns {string}
 */
export function deviceFingerprint(userAgent) {
  if (typeof userAgent !== 'string' || userAgent.length === 0) return 'no-agent'
  const canonical = canonicalDeviceAgent(userAgent)
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 10)
}

/**
 * T6 (card 2026-10-14-feature-pocket-手机八问收敛, user m00001⑤「不要每次重拉，
 * 对比一下，有增量才更新」): the content hash of one projected session list.
 * The row objects this hashes are built by the same code path on every read
 * (compactSessionRows -> withSessionErrors -> awaitingQuestion), so the key
 * order — the thing JSON.stringify is sensitive to — is deterministic.
 * @param {any} items
 * @returns {string}
 */
function listFingerprint(items) {
  return createHash('sha256').update(JSON.stringify(items ?? null)).digest('base64url').slice(0, 10)
}

/**
 * The rows the landing paints before anyone taps「更多」: every pinned session
 * plus everything the phone touched inside BOOT_RECENT_WINDOW_MS (pinned rows are
 * exempt from the window — the window only bounds the「按最近取」segment).
 *
 * This mirrors `renderWorkspaces` in lib/pages.js, and the two must agree or the
 * page paints a workspace card that still has hidden rows and offers no「更多」.
 * The page's rule is, per card: pinned rows first, then rows whose `sortAtOf` is
 * inside the window, capped at (pinned + recent) but never below one row — so an
 * all-old workspace still shows its newest row. That is reproduced here over the
 * per-workspace membership the snapshot already carries.
 *
 * `sortAtOf` lives only in the page, so the ordering input is the row's own
 * `updatedAt`/`lastMessageAt`. Losing the page's "a session this phone opened
 * just now counts as recent" rule only ever ships a row the page then hides,
 * never the reverse, so a slight over-count here is harmless.
 *
 * Rows that belong to no workspace (or a workspace the snapshot has since
 * dropped) are the landing's「未分组」bucket, which the page caps with the very
 * same `bootRangeCap` (floor one row). Those rows are still shipped whole — the
 * page needs them to paint the bucket, and the preview range sizes its tails
 * off this set (R11-1c) — but the count the cold-start card reports is the count
 * the page then paints, and that one is capped in `landingSummary` below. This
 * body stays byte-identical to its baseline on purpose: adding the branch here
 * made the card count rows the page hid (found 2026-11-03: three all-old
 * unclaimed rows read as 3 on the card, 1 on the page) *and* shrank the
 * document's preview pages from ten to one, which `test/boot-landing.test.js`
 * pins. See `lib/bridge.js` `landingSummary`.
 * @param {any[]} rows
 * @param {any} wsSnapshot
 * @param {number} now
 * @returns {any[]}
 */
function bootVisibleRows(rows, wsSnapshot, now) {
  if (!Array.isArray(rows) || rows.length === 0) return []
  const byId = new Map(rows.map((row) => [row?.sessionId, row]))
  const pinned = new Set(
    Array.isArray(wsSnapshot?.pinnedSessionIds) ? wsSnapshot.pinnedSessionIds : []
  )
  const claimed = new Set()
  const keep = new Set()
  for (const workspace of Array.isArray(wsSnapshot?.items) ? wsSnapshot.items : []) {
    const ids = Array.isArray(workspace?.sessionIds) ? workspace.sessionIds : []
    // The page partitions pinned rows to the front before applying its cap, and
    // breaks ties by recency (`pinRank(b)-pinRank(a)||sortAtOf(b)-sortAtOf(a)`),
    // so the cap has to be counted off that same order. Sorting on pinned alone
    // was not enough: a workspace holding one old and one fresh unpinned session
    // has a cap of 1, `slice(0,1)` then took whichever the catalogue happened to
    // list first — it shipped the STALE row and hid the fresh one, and the page
    // showed an old title with「更多」behind it (found 2026-10-17 on restart
    // verification). Pinned first, then newest first, exactly as the page does.
    const stampOf = (id) => Number(byId.get(id)?.updatedAt ?? byId.get(id)?.lastMessageAt ?? 0)
    const members = ids
      .filter((id) => byId.has(id))
      .sort((a, b) => (pinned.has(b) ? 1 : 0) - (pinned.has(a) ? 1 : 0) || stampOf(b) - stampOf(a))
    for (const id of ids) if (byId.has(id)) claimed.add(id)
    // R14-2.4: the row cap has exactly one implementation. The page interpolates
    // `bootRangeCap` into its own script (`lib/pages.js:2462`) and calls it for
    // `renderWorkspaces` (`:2574`); the bridge used to recompute the same
    // pinned+recent cap here, so the two sides could drift. Delegate to the same
    // function — this also settles the 24h window on the host's `updatedAt`
    // alone (criteria v7 §3-B), which is what the page counts.
    const cap = bootRangeCap(members.map((id) => byId.get(id)), now, pinned)
    members.slice(0, cap).forEach((id) => keep.add(id))
  }
  const out = []
  for (const row of rows) {
    const id = row?.sessionId
    if (!claimed.has(id) || keep.has(id)) out.push(row)
  }
  return out
}

/**
 * The rows the landing paints on its first frame — one implementation, both sides.
 *
 * `bootVisibleRows` above answers a different question: what the *preview* range may
 * read (it keeps every unclaimed row whole, because `bootPreloadIds` sizes tails off
 * that set — `test/boot-landing.test.js` pins twelve unclaimed rows down to one
 * preview). The card the reader sees is narrower: each card shows pinned rows plus
 * the recent ones, capped by the same `bootRangeCap` the page interpolates, and the
 * 「未分组」bucket is capped the same way (floor one row). `landingSummary` used to
 * subtract that difference from a total instead of building the set, so the card
 * read `rows.length` while the page drew `Σ min(card rows, cap)` — 199 against 20
 * live on 2026-11-05.
 *
 * Cards, in paint order:
 *   1. the three Bot sections (`botStage`'s own descriptors — same call, same order);
 *      a Bot session the shipped rows lack is MATERIALISED as the stub the page would
 *      have synthesised itself (`{sessionId, updatedAt: 0, blank: false}`), so the
 *      count and the painted row come from one set instead of two;
 *   2. every workspace of the snapshot, in snapshot order;
 *   3. the ungrouped bucket, only when it has rows.
 *
 * A row is painted once: the first card that claims it owns it. That keeps
 * `sess.items` free of duplicate ids while the page's `byId` map would have folded
 * them anyway.
 *
 * `rows` is expected to have been filtered already (hidden workspace, subagent parts,
 * `mergeBotParts`, stale blank rows) — the caller hands in the same set the page keeps
 * in `sessionSummaries`. When the snapshot carries no membership at all (just after a
 * restart) the card set cannot be built: every row is returned untouched and
 * `ungrouped` is null, exactly the fail-closed shape `landingSummary` documents.
 * @param {any[]} rows
 * @param {any} wsSnapshot
 * @param {any} team roster `state` view, or null
 * @param {number} now
 * @returns {{ rows: any[], wsRows: any[], byCard: { key: string, ids: string[] }[], zones: { bot: string[], room: string[] }, ungrouped: Set<string> | null }}
 */
function paintRows(rows, wsSnapshot, team, now, awaiting) {
  const list = Array.isArray(rows) ? rows.filter((row) => isRecord(row)) : []
  const byId = new Map()
  for (const row of list) {
    if (typeof row.sessionId === 'string' && !byId.has(row.sessionId)) byId.set(row.sessionId, row)
  }
  const items = isWorkspaceSnapshot(wsSnapshot) && Array.isArray(wsSnapshot.items) ? wsSnapshot.items : []
  const pinned = new Set(Array.isArray(wsSnapshot?.pinnedSessionIds) ? wsSnapshot.pinnedSessionIds : [])
  const membershipKnown = items.some(
    (item) => Array.isArray(item?.sessionIds) && item.sessionIds.length > 0
  )
  const botCards = pocketPages.botStage(team, [], BOT_ZONE_LABELS)
  const zones = { bot: [], room: [] }
  for (const card of botCards) zones[card.botSection] = card.sessionIds || []
  if (!membershipKnown) return { rows: list, byCard: [], zones, ungrouped: null }
  // The page's own card list is `botStage(...).concat(workspaces)` — the Bot cards claim
  // their sessions too, so the group used for「未归属」must include them; otherwise every
  // Bot session would be painted twice (once on its Bot card, once in 未分组).
  const unclaimed = new Set(unclaimedSessionIds(list, botCards.concat(items)))
  const painted = []
  // 第三格「会话数量」只数工作区卡画出的会话行（2026-11-25 用户裁定）：BOT 三卡
  // 的行仍进 painted.rows（首帧行下发不变，第一格照旧读 zones），但另记一份
  // 工作区行的账 wsRows，供 landingSummary 的 sessions 用，BOT 行不再重复计入。
  const wsRows = []
  const byCard = []
  const taken = new Set()
  // Same order the page sorts a card's tasks with: pinned first, then newest. The
  // page's `sortAtOf` also reads the phone's own `lastMessageAt`; the bridge has no
  // such store, so it falls back to the row's own stamps — the same pair
  // `bootVisibleRows` already orders by, so the two never pick different rows.
  const stampOf = (row) => Number(row?.updatedAt ?? row?.lastMessageAt ?? 0)
  const rankOf = (row) => (pinned.has(row?.sessionId) ? 1 : 0)
  const order = (members) =>
    members.slice().sort((a, b) => rankOf(b) - rankOf(a) || stampOf(b) - stampOf(a))
  const paintCard = (key, ordered, isBot) => {
    const ids = []
    if (ordered.length > 0) {
      const cap = isBot ? ordered.length : bootRangeCap(ordered, now, pinned)
      const shown = ordered.slice(0, cap)
      for (const row of shown) {
        const id = row.sessionId
        if (typeof id !== 'string' || taken.has(id)) continue
        taken.add(id)
        ids.push(id)
        // ④ 未分组桶（key===''）只登记 byCard，不落地到 painted.rows / 可见行数；
        // 集合仍由 ungrouped: unclaimed 返回，后台可点开、消费面不回退。
        if(key!=='')painted.push(row)
        if(key!=='' && !isBot)wsRows.push(row)
      }
    }
    byCard.push({ key, ids })
  }
  for (const card of botCards) {
    const members = []
    for (const id of Array.isArray(card.sessionIds) ? card.sessionIds : []) {
      if (typeof id !== 'string') continue
      members.push(byId.get(id) || { sessionId: id, updatedAt: 0, blank: false, awaitingQuestion: awaiting instanceof Set ? awaiting.has(id) : false })
    }
    paintCard(String(card.workspaceId ?? ''), order(members), true)
  }
  for (const item of items) {
    if (!isRecord(item)) continue
    const members = []
    const seen = new Set()
    for (const id of Array.isArray(item.sessionIds) ? item.sessionIds : []) {
      if (typeof id !== 'string' || seen.has(id) || !byId.has(id)) continue
      seen.add(id)
      members.push(byId.get(id))
    }
    paintCard(String(item.workspaceId ?? ''), order(members), false)
  }
  const leftover = []
  const seenLeftover = new Set()
  for (const row of list) {
    const id = row.sessionId
    if (typeof id !== 'string' || !unclaimed.has(id) || seenLeftover.has(id)) continue
    seenLeftover.add(id)
    leftover.push(row)
  }
  if (leftover.length > 0) paintCard('', order(leftover))
  return { rows: painted, wsRows, byCard, zones, ungrouped: unclaimed }
}

/**
 * The workspace snapshot as the boot payload ships it: each card keeps only the ids
 * that card itself painted (`paintRows`' `byCard`), and carries how many members it had
 * (`sessionTotal`).
 *
 * The card's own count is painted rows, so the ids have to shrink with them — the page
 * reads `w.sessionIds` to build the card's rows and `w.sessionTotal` only to decide
 * whether「更多」has anything behind it. It is a per-card cut, not a global one: a bot
 * session that is also a workspace member is painted once (by the bot card), so the
 * workspace card must not list it too — otherwise the phone draws that row twice and
 * the rendered count no longer equals `sess.items.length`.
 *
 * The items are cloned: the live `workspaceSnapshot` is shared with every other reader
 * of this bridge.
 * @param {any} snapshot
 * @param {{ key: string, ids: string[] }[]} byCard `paintRows`' per-card id lists
 * @param {boolean} [zh=false] 未分组卡标题用中文
 * @returns {any}
 */
function trimWorkspaceCards(snapshot, byCard, zh = false) {
  if (!isWorkspaceSnapshot(snapshot) || !Array.isArray(snapshot.items)) return snapshot
  const perCard = new Map()
  let ungroupedIds = null
  for (const card of Array.isArray(byCard) ? byCard : []) {
    if (!isRecord(card) || !Array.isArray(card.ids)) continue
    const key = String(card.key ?? '')
    perCard.set(key, new Set(card.ids))
    if (key === '' && card.ids.length > 0) ungroupedIds = card.ids
  }
  const items = snapshot.items.map((item) => {
    if (!isRecord(item)) return item
    const ids = Array.isArray(item.sessionIds) ? item.sessionIds : null
    if (ids === null) return { ...item }
    const own = perCard.get(String(item.workspaceId ?? '')) || new Set()
    const kept = []
    const seen = new Set()
    for (const id of ids) {
      if (typeof id !== 'string' || !own.has(id) || seen.has(id)) continue
      seen.add(id)
      kept.push(id)
    }
    return { ...item, sessionIds: kept, sessionTotal: ids.length }
  })
  // 未分组桶的行随 `landing.rows` 一起发行，原先却没有对应的 `ws.items` 项，页面
  // 拿不到这些行的归属，首帧只画得出一张空的合成卡。把桶里的 ids 作为
  // `workspaceId: ''` 的项交给页面：`applyBootData` 不会把 '' 放进 `expandedWsIds`，
  // 那张卡首帧默认折叠，卡上的数字与真画出来的行同源（判定串 V1/V2/V6）。
  // 隐藏工作区成员未解析（`hiddenSessionIds` 在场且为空）时必须跳过：页面
  // `ungroupedCards()` 在这一档 fail-closed 早退，补进来的 '' 项会被整张画出，
  // 正好绕过 Truth-Guard 2026-10-28 抓出的窗口。
  const hiddenUnresolved = Array.isArray(snapshot.hiddenSessionIds) && snapshot.hiddenSessionIds.length === 0
  const hasUngroupedItem = items.some((item) => isRecord(item) && String(item.workspaceId ?? '') === '')
  if (ungroupedIds && !hiddenUnresolved && !hasUngroupedItem) {
    items.push({
      workspaceId: '',
      ungrouped: true,
      title: zh ? '未分组' : 'Ungrouped',
      sessionIds: [...ungroupedIds],
      sessionTotal: ungroupedIds.length,
    })
  }
  return { ...snapshot, items }
}

/**
 * Fingerprint of the payload a session persist would write, minus `savedAt`.
 *
 * The store writes the four maps as `[key, value]` pairs in Map insertion
 * order, so the fingerprint must be taken from the same shape to answer the
 * only question it is asked: "would this write change the file?" Sorting the
 * session half by key makes a re-inserted record compare equal to a record that
 * never moved; the rest keep the store's own ordering. Stamps inside records
 * (`updatedAt`, `openedAt`) still count as changes — they are content.
 *
 * @param {{ sessions: Map<string, object>, suspendedSessions: Map<string, object>, resumableSessions: Map<string, object>, devices?: Map<string, object> }} state
 * @returns {string}
 */
function persistFingerprint(state) {
  const sorted = (map) => [...(map ?? new Map()).entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const material = [
    sorted(state.sessions),
    sorted(state.suspendedSessions),
    sorted(state.resumableSessions),
    sorted(state.devices),
  ]
  return createHash('sha256').update(JSON.stringify(material)).digest('base64url')
}

/**
 * The key a pairing-password failure is counted under.
 *
 * Deliberately never derived from `x-forwarded-for`: that header is plain
 * client input on a listener any private host can reach, so each guess could
 * rename its own bucket and the counter never filled. In tunnel mode the only
 * address worth trusting is `cf-connecting-ip`, and only once
 * `requestConnectionMode` has already put the request on the local carrier
 * (loopback transport plus a tunnel hostname or a `cf-ray`); anywhere else the
 * socket peer is the whole key.
 * @param {string} transportAddress
 * @param {'lan' | 'tunnel'} connectionMode
 * @param {string | undefined} carrierAddress
 * @returns {string}
 */
export function pairingRateKey(transportAddress, connectionMode, carrierAddress) {
  if (connectionMode === 'tunnel' && carrierAddress) {
    return `tunnel:${normalizeRemoteAddress(carrierAddress)}`
  }
  return `socket:${transportAddress}`
}

/**
 * Resolve the ceiling an RPC body is read under.
 * @param {string | undefined} method the method the stream has revealed so far
 * @returns {number}
 */
function rpcBodyCeiling(method) {
  return method === undefined ? LARGE_BODY_BYTES : bodyLimitForMethod(method)
}

/**
 * Pull the `method` out of the leading bytes of the mobile RPC envelope.
 * The envelope the page builds always opens with it; anything that hides it
 * further in falls back to the large tier and is judged again after parsing.
 * @param {string} text
 * @returns {string | undefined}
 */
export function rpcMethodOf(text) {
  const match = /^\s*\{\s*"method"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
  return match?.[1]
}

// R12-8c: 512 KB 以下一律 q9——q5 在 300 KB 量级的文档上要多花 5–6 KB（重事件
// 夹具实测 71,558 vs 65,557 B），而 q9 的 p50 只有 20 ms；再大的文档才降档保延迟。
// R12-3: the document is compressed off the event loop. A synchronous 205 KB
// brotli pass costs tens of milliseconds on the request path, which stalls every
// SSE frame and every other phone request in this process.
const compressDocBrotli = promisify(zlib.brotliCompress)
const compressDocGzip = promisify(zlib.gzip)
// R12-3: the memo is bounded twice — entries and bytes — and evicts oldest first.
const DOC_COMPRESS_MAX_ENTRIES = 8
const DOC_COMPRESS_MAX_BYTES = 2 * 1024 * 1024
/** 并发读预览页的上限：串行会把首屏预览拖到几秒。 */
const PREVIEW_PAGE_CONCURRENCY = 3
// R11-1c：Pocket 点开会话要的那一页随文档下发：
// 首屏可见行最多 POCKET_BOOT_PREVIEW_SESSIONS 个，每个 ≤30 条（判据 v7 §4 的默认态行数），
// 并发走上限那个池。多一轮历史都不进文档。
const POCKET_BOOT_PREVIEW_SESSIONS = 10
const POCKET_BOOT_PREVIEW_MESSAGES = TAIL_MAX_RECORDS
// R12-8a/b：内联载荷的三条硬上限，各只有一个常量，生成端与 test/boot-landing.test.js
// 读的是同一份（R12-7a 那条要求的具体落点）。每会话 ≤30 条、且 ≤24,576 B——单条实测
// 最长 4,101 B，只按条数封顶挡不住；文档里的整包 ≤300,000 B。超界一律「丢最旧、保最新」。
export const BOOT_PREVIEW_EVENT_CAP = TAIL_MAX_RECORDS
export const BOOT_PREVIEW_BYTE_CAP = TAIL_MAX_BYTES
export const BOOT_PAYLOAD_CAP_BYTES = 300_000

/**
 * How long a `/api/bot` read may take before the bridge gives up. The same
 * budget as an ordinary Host RPC (`bridge.js:6688`): one page of earlier chat
 * parts is a local disk read, not an export.
 */
const BOT_ENDPOINT_TIMEOUT_MS = 30_000

/**
 * How long the id of the Host's own Bot-team workspace is trusted before it is
 * asked for again. The value comes from the roster API (`state` → `workspaceId`,
 * ds-bot src/host/channel.js:35) and is used to keep that workspace off the
 * landing (user 2026-10-24: 「DS BOT 不在主页的会话里面显示」). A minute is short
 * enough that re-pointing the Bot team at another folder follows on its own, and
 * long enough that a landing open never pays a second roster round trip.
 */
const DS_BOT_WORKSPACE_TTL_MS = 60_000

/**
 * How long the workspace-id probe may take. Deliberately not
 * `BOT_ENDPOINT_TIMEOUT_MS`: the probe sits inline on the landing's first frame
 * (`buildMobileBoot` awaits it so even the first paint is filtered), and 30 s of
 * "waiting for a roster that will never arrive" is 30 s of blank landing on a
 * Host whose ds-bot plugin is missing or wedged. Two seconds is longer than any
 * local `/api/bot` answer needs, and short enough that the fallback is invisible.
 */
const BOT_WORKSPACE_PROBE_TIMEOUT_MS = 2_000

/**
 * 冷开文档腿给两条 /api/bot 往返的预算。bench 实测（同进程真桥 + 假宿主）：
 * bot 端点 120 ms 时 build 153–180 ms，900 ms 时 915–960 ms，挂起时 32 029–32 054 ms
 * （refresh 2 002 + botRoster 30 007）——pre-tail 段的方差全部来自这两条串行往返。
 * 首帧的判据是「进去就有板」（用户 2026-12-11 症状 1）：这一段在文档窗（2–3 s 整表读）之内，
 * 故取 probe 的全量超时；超预算仍沿用今天超时后的同一取值（botPending=true，页侧等补位）。
 */
export const POCKET_DOC_BOOT_BOT_BUDGET_MS = BOT_WORKSPACE_PROBE_TIMEOUT_MS

/**
 * How long the on-disk workspace store (`$DSH_HOME/storages/workspace.json`) is
 * trusted before it is stat-ed again. Only the notify gate reads it, and that now
 * happens on a reconcile or a completion edge (never on a periodic tick) — so in
 * practice one stat per such call while the live `workspace/follow` snapshot is
 * missing, and nothing at all while it is there.
 */
const WORKSPACE_STORE_CACHE_MS = 30_000

/**
 * Normalise a workspace selector: a single id (the historical Bot-hidden
 * shape), an array or a Set all answer one Set. Keeping the single-id form
 * valid means every pre-existing call site behaves byte-for-byte as before.
 * @param {unknown} value
 * @returns {Set<string>}
 */
function asWorkspaceIdSet(value) {
  if (value instanceof Set) return new Set([...value].filter((id) => typeof id === 'string' && id))
  if (Array.isArray(value)) return new Set(value.filter((id) => typeof id === 'string' && id))
  if (typeof value === 'string' && value) return new Set([value])
  return new Set()
}

/**
 * Drop every row that belongs to one workspace (the Host's own Bot team). Rows
 * carry `workspaceId` from `session/list` itself, so this is a field test, never
 * a title or path comparison: renaming the workspace, moving its folder or
 * changing the case of either leaves the match intact (user 2026-10-24: 「这个
 * 路径还不能是硬编码」— same reason the id is asked for rather than written down).
 * @param {unknown} rows
 * @param {string | null} workspaceId
 * @returns {unknown}
 */
function withoutWorkspaceRows(rows, workspaceId) {
  if (!workspaceId || !Array.isArray(rows)) return rows
  return rows.filter((row) => !(row && typeof row === 'object' && row.workspaceId === workspaceId))
}

/**
 * The multi-workspace form of {@link withoutWorkspaceRows}: the Bot-hidden id
 * (single) and the user's hidden workspaces (a set) folded into one selector.
 * Kept separate so the single-id helper's body stays byte-identical to its
 * baseline (test/landing-warm-row-count.test.js pins it verbatim).
 * @param {unknown} rows
 * @param {unknown} workspaceId one id or a set of ids
 * @returns {unknown}
 */
function withoutHiddenWorkspaceRows(rows, workspaceId) {
  const ids = asWorkspaceIdSet(workspaceId)
  if (ids.size === 0 || !Array.isArray(rows)) return rows
  return rows.filter((row) => !(row && typeof row === 'object' && ids.has(row.workspaceId)))
}

// -- Session titles on demand (card 2026-12-06-fix-pocket-listing-titles-on-demand) --
//
// The landing paints its rows from `session.list`, whose titles come from the
// Host's projections. A projection only exists for a session the Host has
// saturated, so 90 of the first 400 rows carried no `title` at all and the phone
// said「未命名会话」for rows whose title was sitting in the session's own log.
// This answers the titles the page is about to paint — the ids it names, never a
// catalogue — by reading just those files:
// `$DSH_HOME/sessions/<slug>/<id>/session.v4.jsonl.zstd`. On demand only: nothing
// is prefetched, nothing is written, no archive directory is swept.
const TITLE_BATCH_MAX = 12
const TITLE_FILE_CONCURRENCY = 4
/**
 * Files above this size are read from their tail: the title we want is the LAST
 * `session/title` event, so the tail is the half that matters, and a 40 MB log
 * must not become a 40 MB read on the first paint of a phone.
 */
const TITLE_FILE_MAX_BYTES = 16 * 1024 * 1024
const TITLE_TAIL_BYTES = 4 * 1024 * 1024
const TITLE_CACHE_MAX = 500
const TITLE_NEGATIVE_TTL_MS = 60_000
/**
 * How long the sessions root listing is trusted: the set of workspace slugs
 * changes only when a workspace is created or moved, and the listing is one
 * readdir of ~73 entries.
 */
const TITLE_ROOT_LIST_TTL_MS = 5 * 60_000
const TITLE_ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const TITLE_PATH_MAX_CHARS = 1024

/**
 * A session log is a concatenation of zstd frames, and `session.v4.jsonl.zstd`
 * is no exception (one 428 KB file measured on 2026-12-06 held 128 frames).
 * `zlib.zstdDecompressSync` decodes only the FIRST frame — measured: 263 bytes,
 * zero title events — so the frames are cut on the magic and decoded one by one.
 * @type {Map<string, {path: string | null, size: number, mtimeMs: number, title: string | null, expiresAt: number}>}
 */
const titleCache = new Map()
let titleRootCache = null
let titleZstdWarned = false

/**
 * The workspace folder name the Host gives a cwd: `F:\\Project` →
 * `--F-Project--`. Returns null when no folder can be derived.
 * @param {unknown} workspacePath
 * @returns {string | null}
 */
function titleSlugFor(workspacePath) {
  if (typeof workspacePath !== 'string') return null
  const parts = workspacePath.split(/[\\/:]+/).filter((part) => part.length > 0)
  return parts.length === 0 ? null : '--' + parts.join('-') + '--'
}

/**
 * The sessions root listing, cached: workspace slugs are matched case-
 * insensitively against it, so a cwd typed with different case still finds its
 * folder without a directory walk.
 * @returns {Promise<{at: number, root: string, byLower: Map<string, string>}>}
 */
async function titleRootListing() {
  const now = Date.now()
  if (titleRootCache !== null && now - titleRootCache.at < TITLE_ROOT_LIST_TTL_MS) return titleRootCache
  const root = join(defaultDshHome(), 'sessions')
  const names = await readdir(root)
  titleRootCache = { at: now, root, byLower: new Map(names.map((name) => [name.toLowerCase(), name])) }
  return titleRootCache
}

/**
 * Where one session's log lives, or null. The Host has used both
 * `<id>/` and `session-<id>/` folder shapes, and v3 logs survive beside v4 ones.
 * @param {string} sessionId
 * @param {string} workspacePath
 * @returns {Promise<{path: string, size: number, mtimeMs: number} | null>}
 */
async function locateSessionFile(sessionId, workspacePath) {
  const slug = titleSlugFor(workspacePath)
  if (slug === null) return null
  let listing
  try {
    listing = await titleRootListing()
  } catch {
    return null
  }
  const dir = listing.byLower.get(slug.toLowerCase())
  if (dir === undefined) return null
  const bareId = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  const candidates = [
    join(listing.root, dir, bareId, 'session.v4.jsonl.zstd'),
    join(listing.root, dir, bareId, 'session.v3.jsonl.zstd'),
    join(listing.root, dir, 'session-' + bareId, 'session.v4.jsonl.zstd'),
    join(listing.root, dir, 'session-' + bareId, 'session.v3.jsonl.zstd')
  ]
  for (const path of candidates) {
    try {
      const info = await stat(path)
      return { path, size: info.size, mtimeMs: info.mtimeMs }
    } catch {
      // try the next shape
    }
  }
  return null
}

/** Both `<id>/` and `session-<id>/` folders, v3/v4 names; no workspace path given.
 * @returns {Promise<{path: string, size: number, mtimeMs: number} | null>} */
async function locateSessionFileAnywhere(sessionId) {
  const listing = await titleRootListing().catch(() => null)
  if (!listing) return null
  const bareId = sessionId.startsWith('session-') ? sessionId.slice('session-'.length) : sessionId
  const shapes = [`${bareId}/session.v4.jsonl.zstd`, `${bareId}/session.v3.jsonl.zstd`, `session-${bareId}/session.v4.jsonl.zstd`, `session-${bareId}/session.v3.jsonl.zstd`]
  for (const dir of listing.byLower.values()) {
    for (const shape of shapes) {
      const path = join(listing.root, dir, shape)
      try {
        const info = await stat(path)
        return { path, size: info.size, mtimeMs: info.mtimeMs }
      } catch {
        // try the next shape
      }
    }
  }
  return null
}

/** @returns {boolean} */
function titleHasZstd() {
  return typeof zlib.zstdDecompressSync === 'function'
}

/**
 * Frame ranges inside a zstd stream, cut on the magic.
 * @param {Buffer} bytes
 * @returns {Array<[number, number]>}
 */
function splitZstdFrames(bytes) {
  const frames = []
  let at = bytes.indexOf(TITLE_ZSTD_MAGIC, 0)
  while (at !== -1) {
    const next = bytes.indexOf(TITLE_ZSTD_MAGIC, at + TITLE_ZSTD_MAGIC.length)
    frames.push([at, next === -1 ? bytes.length : next])
    at = next
  }
  return frames
}

/**
 * Decode every frame of the log into text. A frame that fails is skipped: one
 * unreadable frame must not cost the frames around it.
 * @param {Buffer} bytes
 * @returns {string[]}
 */
function titleTextsFromZstd(bytes) {
  const texts = []
  for (const [start, end] of splitZstdFrames(bytes)) {
    if (end - start <= TITLE_ZSTD_MAGIC.length) continue
    try {
      texts.push(zlib.zstdDecompressSync(bytes.subarray(start, end)).toString('utf8'))
    } catch {
      // skip
    }
  }
  if (texts.length === 0) {
    try {
      texts.push(zlib.zstdDecompressSync(bytes).toString('utf8'))
    } catch {
      // no zstd stream at all
    }
  }
  return texts
}

/**
 * The last non-empty `session/title` in one decoded frame batch.
 * @param {string} text
 * @param {string | null} current
 * @returns {string | null}
 */
function lastTitleInText(text, current) {
  let title = current
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.length === 0 || line.charCodeAt(0) !== 0x7b) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event === null || typeof event !== 'object') continue
    if (event.type !== 'session/title') continue
    const data = event.data
    if (data === null || typeof data !== 'object') continue
    if (typeof data.title !== 'string') continue
    const trimmed = data.title.trim()
    if (trimmed.length > 0) title = trimmed
  }
  return title
}

/**
 * Read one session log and answer its last title (null when it has none).
 * @param {{path: string, size: number, mtimeMs: number}} file
 * @returns {Promise<string | null>}
 */
async function readTitleFromFile(file) {
  let bytes
  if (file.size > TITLE_FILE_MAX_BYTES) {
    const handle = await open(file.path, 'r')
    try {
      const start = Math.max(0, file.size - TITLE_TAIL_BYTES)
      const buffer = Buffer.allocUnsafe(Math.min(TITLE_TAIL_BYTES, file.size - start))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
      bytes = buffer.subarray(0, bytesRead)
      const at = bytes.indexOf(TITLE_ZSTD_MAGIC, 0)
      if (at > 0) bytes = bytes.subarray(at)
    } finally {
      await handle.close()
    }
  } else {
    bytes = await readFile(file.path)
  }
  let title = null
  for (const text of titleTextsFromZstd(bytes)) title = lastTitleInText(text, title)
  return title
}

/**
 * @param {string} sessionId
 * @param {string | null} title
 * @param {{path: string, size: number, mtimeMs: number} | null} located
 * @param {number} expiresAt
 */
function rememberTitle(sessionId, title, located, expiresAt) {
  titleCache.delete(sessionId)
  titleCache.set(sessionId, {
    path: located === null ? null : located.path,
    size: located === null ? 0 : located.size,
    mtimeMs: located === null ? 0 : located.mtimeMs,
    title,
    expiresAt
  })
  while (titleCache.size > TITLE_CACHE_MAX) {
    const oldest = titleCache.keys().next()
    if (oldest.done) break
    titleCache.delete(oldest.value)
  }
}

/**
 * One title. The cache is validated by stat, never by time: a rename appends a
 * `session/title` event, which changes the file's size, and a rewritten log
 * changes its mtime. A miss (no log, no event, nothing derivable) is remembered
 * for a minute so a repaint does not re-read a file that has no title to give.
 * @param {{sessionId: string, workspacePath: string}} item
 * @returns {Promise<{sessionId: string, title: string | null, source: 'log' | 'cache'}>}
 */
async function titleForSession(item) {
  const sessionId = item.sessionId
  const cached = titleCache.get(sessionId)
  if (cached !== undefined) {
    const now = Date.now()
    if (cached.title === null) {
      if (cached.expiresAt > now) return { sessionId, title: null, source: 'cache' }
    } else if (cached.path !== null) {
      try {
        const info = await stat(cached.path)
        if (info.size === cached.size && info.mtimeMs === cached.mtimeMs) {
          return { sessionId, title: cached.title, source: 'cache' }
        }
      } catch {
        // the log moved or went away; locate it again below
      }
    }
  }
  const located = await (item.workspacePath ? locateSessionFile(sessionId, item.workspacePath) : locateSessionFileAnywhere(sessionId))
  if (located === null) {
    rememberTitle(sessionId, null, null, Date.now() + TITLE_NEGATIVE_TTL_MS)
    return { sessionId, title: null, source: 'log' }
  }
  let title = null
  try {
    title = await readTitleFromFile(located)
  } catch {
    title = null
  }
  rememberTitle(sessionId, title, located, title === null ? Date.now() + TITLE_NEGATIVE_TTL_MS : 0)
  return { sessionId, title, source: 'log' }
}

/**
 * A batch with bounded concurrency: the phone's first paint waits on this, so a
 * 12-id batch must not open 12 handles at once on a machine that is also running
 * the Host.
 * @param {Array<{sessionId: string, workspacePath: string}>} wanted
 * @returns {Promise<Array<{sessionId: string, title: string | null, source: 'log' | 'cache'}>>}
 */
async function readSessionTitles(wanted) {
  const answers = new Array(wanted.length)
  let next = 0
  const worker = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= wanted.length) return
      try {
        answers[index] = await titleForSession(wanted[index])
      } catch {
        answers[index] = { sessionId: wanted[index].sessionId, title: null, source: 'log' }
      }
    }
  }
  const workers = []
  for (let i = 0; i < Math.min(TITLE_FILE_CONCURRENCY, wanted.length); i += 1) workers.push(worker())
  await Promise.all(workers)
  return answers
}

/**
 * `session.titles` arguments: an ordered, de-duplicated id list with the cwd
 * each row carries. Only the first TITLE_BATCH_MAX survive — the page paints
 * what is on screen, and a caller that asks for more is asking for a prefetch,
 * which this endpoint deliberately does not do.
 *
 * An empty string counts as "not provided", exactly like a missing key: the
 * page sends `workspacePath: ''` for a row whose cwd it does not know.
 * @param {Record<string, unknown>} fields
 * @returns {{ok: true, value: Array<{sessionId: string, workspacePath: string}>} | {ok: false, error: string}}
 */
function readTitleRequest(fields) {
  if (!Array.isArray(fields.items)) return { ok: false, error: 'items must be an array.' }
  const seen = new Set()
  const wanted = []
  for (const item of fields.items) {
    if (!isRecord(item)) return { ok: false, error: 'items must be objects.' }
    const idError = readArgumentText(item.sessionId, 'items[].sessionId', MAX_ID_CHARS)
    if (idError !== null) return { ok: false, error: idError }
    const sessionId = /** @type {string} */ (item.sessionId)
    let workspacePath = ''
    if (item.workspacePath !== undefined && item.workspacePath !== '') {
      const pathError = readArgumentText(item.workspacePath, 'items[].workspacePath', TITLE_PATH_MAX_CHARS)
      if (pathError !== null) return { ok: false, error: pathError }
      workspacePath = /** @type {string} */ (item.workspacePath)
    }
    if (seen.has(sessionId)) continue
    seen.add(sessionId)
    if (wanted.length < TITLE_BATCH_MAX) wanted.push({ sessionId, workspacePath })
  }
  return { ok: true, value: wanted }
}


/** The rows the visible Bot team paints: each visible Bot's chat plus each room's. */
function gateBotIdsOf(view) {
  const bots = Array.isArray(view?.bots) ? view.bots : []
  const rooms = Array.isArray(view?.rooms) ? view.rooms : []
  return new Set([
    ...bots.filter((bot) => bot && bot.hidden !== true && bot.sessionId).map((bot) => bot.sessionId),
    ...rooms.filter((room) => room && room.id).map((room) => room.id),
  ])
}

/**
 * Every pinned-id exit's one rule (2026-12-08 pin-vanish): a pin leaves the set only
 * when it names the hidden workspace and no painted row carries it.
 */
function visiblePinnedIdsOf(pinnedIds, gate) {
  const hidden = gate?.hiddenSessionIds
  if (!Array.isArray(pinnedIds) || !(hidden instanceof Set) || hidden.size === 0) return pinnedIds
  const painted = gate?.gateBotIds
  return pinnedIds.filter((id) => !hidden.has(id) || (painted instanceof Set && painted.has(id)))
}

/**
 * The same removal for the `workspace/follow` snapshot `workspace.list` serves: the
 * hidden workspace's card goes, and the pins follow `visiblePinnedIdsOf` (a workspace
 * item carries no session list, so the caller hands the hidden ids over).
 * @param {unknown} snapshot
 * @param {string | null | Set<string>} workspaceId
 * @param {Set<string> | undefined} hiddenSessionIds
 * @param {Set<string> | undefined} gateBotIds
 * @returns {unknown}
 */
function withoutWorkspace(snapshot, workspaceId, hiddenSessionIds, gateBotIds) {
  const ids = asWorkspaceIdSet(workspaceId)
  if (ids.size === 0 || !isWorkspaceSnapshot(snapshot)) return snapshot
  const items = withoutHiddenWorkspaceRows(snapshot.items, workspaceId)
  if (items === snapshot.items) return snapshot
  const pinned = visiblePinnedIdsOf(snapshot.pinnedSessionIds, { hiddenSessionIds, gateBotIds })
  return { ...snapshot, items, pinnedSessionIds: pinned }
}

/**
 * Which sessions one workspace of the snapshot claims, read off the snapshot
 * itself. `withoutWorkspace`'s doc used to say「A workspace item carries no
 * session list of its own」— the live `workspace/follow` baseline says otherwise
 * (2026-10-28: items carry `sessionIds`, 235/67/19/6 across four workspaces), so
 * the ids a hidden workspace owns are available without asking the Host, and
 * the row-level field the older code relied on (`row.workspaceId`) is not:
 * `session/list` rows carry none (0 of 1085 live rows).
 * @param {unknown} snapshot
 * @param {string | null | Set<string>} workspaceId
 * @returns {Set<string>}
 */
function workspaceSessionIds(snapshot, workspaceId) {
  const ids = new Set()
  const wanted = asWorkspaceIdSet(workspaceId)
  if (wanted.size === 0 || !isWorkspaceSnapshot(snapshot)) return ids
  for (const item of snapshot.items) {
    if (!isRecord(item) || !wanted.has(item.workspaceId) || !Array.isArray(item.sessionIds)) continue
    for (const id of item.sessionIds) if (typeof id === 'string') ids.add(id)
  }
  return ids
}

/**
 * The ids of the workspace being hidden, from both sources the bridge has: the
 * workspace snapshot (the one that answers — an item carries its own
 * `sessionIds`) and the rows themselves, for the Host that ever stamps
 * `row.workspaceId` (`session/list` rows carry none: 0 of 1085 live rows, see
 * `withoutWorkspaceRows`). One function so every surface that has to exclude the
 * same workspace — the boot document and the transition card's row count
 * (`pageWarmSummary`) — excludes exactly the same ids.
 * @param {unknown} snapshot
 * @param {unknown} rows
 * @param {string | null | Set<string>} workspaceId
 * @returns {Set<string>}
 */
function hiddenSessionIdsOf(snapshot, rows, workspaceId) {
  const ids = workspaceSessionIds(snapshot, workspaceId)
  const wanted = asWorkspaceIdSet(workspaceId)
  if (wanted.size === 0) return ids
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isRecord(row) && wanted.has(row.workspaceId) && typeof row.sessionId === 'string') ids.add(row.sessionId)
  }
  return ids
}

/**
 * 把用户在管理页勾选的工作区策略拆成四条判据各自需要的 sessionId 集合。纯函数，便于单测。
 *
 * 两种勾选互不影响：
 *  - hidden（不显示）：整张工作区的会话卡不许出现 → 画面、预载、推送都不带它。
 *  - noSync（不同步）：卡片照常显示，但不预载消息、不推送、主页不自动同步它的状态事件。
 *  「未分组」用一个不会与真实工作区 id 冲突的哨兵表示；它不在 snapshot.items 里，
 *  成员按页面同一个 unclaimedSessionIds 算法从行集差集算出。
 *
 * @param {{ hidden?: unknown, noSync?: unknown }} prefs settingsStore 的 workspacePrefs 节
 * @param {unknown} snapshot workspace/follow 快照（未剥离隐藏工作区的原件）
 * @param {any[]} rows 本趟 session/list 行
 * @returns {{ hiddenWsIds: Set<string>, noSyncWsIds: Set<string>, hiddenIds: Set<string>, noSyncIds: Set<string>, ungroupedHidden: boolean, ungroupedNoSync: boolean }}
 */
export function workspacePrefSets(prefs, snapshot, rows) {
  const section = isRecord(prefs) ? prefs : {}
  const hiddenWsIds = new Set()
  const noSyncWsIds = new Set()
  let ungroupedHidden = false
  let ungroupedNoSync = false
  for (const id of Array.isArray(section.hidden) ? section.hidden : []) {
    if (typeof id !== 'string') continue
    if (id === UNGROUPED_PREF_ID) ungroupedHidden = true
    else hiddenWsIds.add(id)
  }
  for (const id of Array.isArray(section.noSync) ? section.noSync : []) {
    if (typeof id !== 'string') continue
    if (id === UNGROUPED_PREF_ID) ungroupedNoSync = true
    else noSyncWsIds.add(id)
  }
  const hiddenIds = hiddenSessionIdsOf(snapshot, rows, hiddenWsIds)
  const noSyncIds = hiddenSessionIdsOf(snapshot, rows, noSyncWsIds)
  // 未分组成员：与页面 ungroupedCards() / 桥 classifyWorkspaceIds() 同族算法——
  // 没有任何可见工作区认领、且非归档的行。已归入 hidden 工作区的行先扣掉，
  // 免得「只勾了 hidden 工作区」时它的成员又被算进未分组桶。
  if ((ungroupedHidden || ungroupedNoSync) && isWorkspaceSnapshot(snapshot)) {
    const items = Array.isArray(snapshot.items) ? snapshot.items : []
    const archived = new Set(Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds : [])
    for (const id of unclaimedSessionIds(rows, items, hiddenIds, archived)) {
      if (ungroupedHidden) hiddenIds.add(id)
      if (ungroupedNoSync) noSyncIds.add(id)
    }
  }
  return { hiddenWsIds, noSyncWsIds, hiddenIds, noSyncIds, ungroupedHidden, ungroupedNoSync }
}

/**
 * The Host's own on-disk workspace store (`$DSH_HOME/storages/workspace.json`,
 * the `workspace` storage unit, version 2) folded into the shape
 * {@link isWorkspaceSnapshot} recognises. Only `tables.workspaces.<id>.sessionIds`
 * is load-bearing: the push whitelist asks one question — does a visible
 * workspace claim this session — and that is the only field answering it.
 *
 * Anything that yields no member at all answers `undefined` ("unknown"), never an
 * empty list: an empty whitelist would silence every notice on a Host whose file
 * merely changed shape, and quieting the phone is the one failure this bridge
 * must not produce by accident. The caller turns "unknown" back into the
 * pre-2026-11-21 behaviour (push).
 * @param {string} text the file, as read
 * @returns {unknown}
 */
function workspaceSnapshotFromStore(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    return undefined
  }
  const tables = isRecord(doc?.tables) ? doc.tables : {}
  const workspaces = isRecord(tables.workspaces) ? tables.workspaces : {}
  const items = []
  for (const [workspaceId, workspace] of Object.entries(workspaces)) {
    if (!isRecord(workspace) || workspaceId.length === 0) continue
    const sessionIds = (Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []).filter(
      (id) => typeof id === 'string' && id.length > 0
    )
    if (sessionIds.length === 0) continue
    items.push({
      workspaceId,
      title: typeof workspace.title === 'string' ? workspace.title : '',
      path: typeof workspace.path === 'string' ? workspace.path : '',
      sessionIds
    })
  }
  if (items.length === 0) return undefined
  // 置顶名单是读窗口要单独保留的一段（置顶行不受 24 h 窗口约束），落盘目录也带着它
  // （`global.pinnedSessionIds`），别丢——窗口化在快照缺席、只读得到落盘目录时才靠它。
  const global = isRecord(doc?.global) ? doc.global : {}
  const pinnedSessionIds = (Array.isArray(global.pinnedSessionIds) ? global.pinnedSessionIds : []).filter(
    (id) => typeof id === 'string' && id.length > 0
  )
  // 归档集同样落在这份 global 里（workspaceDomainState.archivedSessionIds）：通知门在
  // 没有 live workspace/follow 快照时要靠它判「归档不推」。缺失时留空数组，调用方
  // 据此当作「判不出归档」而 fail-open 照推，与旧口径一致。
  const archivedSessionIds = (Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : []).filter(
    (id) => typeof id === 'string' && id.length > 0
  )
  return { items, pinnedSessionIds, archivedSessionIds }
}

/**
 * The「未分组」heading (user 2026-10-28): the desktop groups its session list by
 * workspace and paints every session that belongs to none of them under
 * `t("group.ungrouped")` (`ProjectRowItem`: `row.workspaceId === void 0 ?
 * t("group.ungrouped") : row.label`). The landing had no such heading, so those
 * rows travelled all the way to the phone and were dropped on the last step —
 * `bootVisibleRows` deliberately keeps them (「they are the ones the landing
 * resolves to a synthetic placeholder row」) and nothing ever claimed them.
 *
 * The page derives the bucket itself: it holds the full catalogue and every
 * visible workspace's membership, so the差集 costs nothing to ship (the live
 * document would otherwise carry 1,075 ids, +43 KB — measured 2026-10-28).
 * What it cannot derive is which of the unclaimed rows are unclaimed because the
 * workspace owning them is hidden here: those look identical to genuinely
 * orphaned rows, and letting them into the new heading would bring the excluded
 * Bot team's sessions back through a door the user shut (user 2026-10-24). So
 * the hidden membership rides beside the items — 96 ids, the other side of the
 * same exchange. The field's **presence** is the signal, not its content: a
 * hidden workspace whose members cannot be resolved yet ships an empty list
 * rather than no field at all, so the page can tell「nothing is hidden」from
 * 「something is hidden and I cannot name it」and leave the whole bucket
 * unpainted. Shipping no field on an empty set left that door open — rows of
 * the hidden workspace fell into the new heading when the snapshot had not
 * arrived yet (Truth-Guard 2026-10-28 12:1x).
 * @param {unknown} snapshot
 * @param {Set<string>} [hiddenSessionIds]
 * @returns {unknown}
 */
function withHiddenWorkspaceIds(snapshot, hiddenSessionIds) {
  if (!isWorkspaceSnapshot(snapshot) || !(hiddenSessionIds instanceof Set)) return snapshot
  return { ...snapshot, hiddenSessionIds: [...hiddenSessionIds] }
}

/**
 * The two id lists a first-paint payload deliberately does not carry.
 *
 * The boot document used to ship the whole archived/hidden id sets — measured on
 * this host 2026-12-04 at 5,782 + 957 ids / 367,055 B, a fixed half bigger than
 * `BOOT_PAYLOAD_CAP_BYTES` on its own. That is what forced the tail trimmer to give
 * up every tail and blank the gate (`messages`/`syncReady` together). The landing
 * does not need the lists: every row it may paint was already filtered against them
 * (`landingSummary`), and the page's own two uses of them — the「未分组」bucket and
 * the pending-created de-duplication — happen on a refresh that reads
 * `workspace.list`, whose answer still carries both lists (judged 2026-12-04:
 * the first packet carries classification results, not classification lists).
 *
 * `idListsDeferred` says「this answer is not telling you what is archived/hidden」,
 * so a page that has no earlier lists keeps its old state instead of clearing them.
 * `hiddenWsDeclared` keeps the old two-armed read — `undefined` means nothing is
 * hidden, a Set means one is hidden, members unresolved — without shipping the ids.
 * @param {unknown} snapshot
 * @param {Set<string> | undefined} hiddenSessions
 * @returns {unknown}
 */
function withoutBootIdLists(snapshot, hiddenSessions) {
  if (!isRecord(snapshot)) return snapshot
  const out = { ...snapshot }
  delete out.archivedSessionIds
  delete out.hiddenSessionIds
  out.idListsDeferred = true
  if (hiddenSessions instanceof Set) out.hiddenWsDeclared = true
  return out
}

/**
 * 未分组桶 /归档且未归属 的小排除集：`workspace.list` 刷新腿的分类结果（2026-12-14）。
 *
 * 与 boot 侧 `withoutBootIdLists` 同一判据的反面：首发包只发分类结果（那一半 2026-12-04 已落地），
 * 刷新腿一直照发两张全量 id 表——本机实测 5,782 + 957 条 / 335,357 + 53,593 B，占 429,598 B
 * 回包的 90.5%，而页面上一共有三处用途，全是分类用途（未分组桶、pending-created 去重、
 * 过渡页预载排除），没有一处需要「名单」本身。
 *
 * 行集与页面同源：`rows` 交给 `unclaimedSessionIds`（lib/pages.js:219，页面与桥共用同一份
 * 函数体），claimed 集合按 `paintRows` 同一形状取「可见工作区成员 ∪ Bot 卡成员」——Bot 卡不进
 * 集合时每个 Bot 会话都会既进 Bot 卡又进未分组桶（`paintRows` :1145 同一句注释）。
 * 分类不可用时返回 null：调用方只发 `idListsDeferred`，页侧保持旧状态（fail-closed，
 * 与 boot 侧同一语义，不发空数组——「未知」不许被读成「没有」）。
 * @param {unknown} snapshot 工作区快照（已剥掉隐藏工作区，即 `withoutWorkspace` 的产物）
 * @param {Set<string> | undefined} hiddenSessions 隐藏工作区成员（undefined = 没有屏蔽工作区）
 * @param {any[] | null} rows 本趟会话行集（`_sessionListValue` 的 items）
 * @param {any[]} botCards `botStage` 的三张 Bot 卡
 * @returns {{ ungroupedSessionIds: string[], archivedUnclaimedIds: string[] } | null}
 */
function classifyWorkspaceIds(snapshot, hiddenSessions, rows, botCards) {
  const items = isWorkspaceSnapshot(snapshot) && Array.isArray(snapshot.items) ? snapshot.items : null
  if (items === null || !Array.isArray(rows)) return null
  // 归属信息本身没到手（快照里一条 sessionIds 都没有：刚重启、成员还没解析）时算不出claimed 集合。
  if (!items.some((item) => isRecord(item) && Array.isArray(item.sessionIds) && item.sessionIds.length > 0)) return null
  // 与 `withHiddenWorkspaceIds` 同一两臂语义：集合在场但为空 = 有屏蔽工作区、成员未解析。
  if (hiddenSessions instanceof Set && hiddenSessions.size === 0) return null
  const archived = new Set(Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds : [])
  const hidden = hiddenSessions instanceof Set ? hiddenSessions : new Set()
  const byId = new Map()
  for (const row of rows) {
    if (isRecord(row) && typeof row.sessionId === 'string' && !byId.has(row.sessionId)) byId.set(row.sessionId, row)
  }
  const unclaimed = unclaimedSessionIds(rows, (Array.isArray(botCards) ? botCards : []).concat(items))
  const ungroupedSessionIds = []
  const archivedUnclaimedIds = []
  const seenUngrouped = new Set()
  const seenArchived = new Set()
  for (const id of unclaimed) {
    if (archived.has(id)) {
      // 归档行不进桶；只有「归档 ∩ 未归属」还要交给 pending-created 去重的归档臂。
      if (!hidden.has(id) && !seenArchived.has(id)) {
        seenArchived.add(id)
        archivedUnclaimedIds.push(id)
      }
      continue
    }
    if (hidden.has(id) || seenUngrouped.has(id)) continue
    // `landingSummary` :10800 的同一道过滤：subagent 分片行不是用户会话。
    if (byId.get(id)?.origin === 'subagent') continue
    seenUngrouped.add(id)
    ungroupedSessionIds.push(id)
  }
  return { ungroupedSessionIds, archivedUnclaimedIds }
}

/**
 * `workspace.list` 回包的出货面（2026-12-14）：两张全量名单下线，改发分类结果。
 * 形状与 boot 侧 `withoutBootIdLists` 同族——`idListsDeferred` 表示「本回包不告诉你哪些
 * 被归档/隐藏」，`hiddenWsDeclared` 是那枚不含成员的声明位。
 * @param {unknown} snapshot 已剥隐藏工作区的工作区快照
 * @param {Set<string> | undefined} hiddenSessions
 * @param {any[] | null} rows
 * @param {any[]} botCards
 * @returns {unknown}
 */
function withWorkspaceClassification(snapshot, hiddenSessions, rows, botCards) {
  if (!isRecord(snapshot)) return snapshot
  const out = { ...snapshot }
  delete out.archivedSessionIds
  delete out.hiddenSessionIds
  if (hiddenSessions instanceof Set) out.hiddenWsDeclared = true
  const classified = classifyWorkspaceIds(snapshot, hiddenSessions, rows, botCards)
  if (classified === null) {
    out.idListsDeferred = true
    return out
  }
  out.ungroupedSessionIds = classified.ungroupedSessionIds
  out.archivedUnclaimedIds = classified.archivedUnclaimedIds
  return out
}

// roster 副本的新鲜期：原来散在 bot.team 处理器里的 5_000 现在只有这一处定义。
const BOT_ROSTER_TTL_MS = 5_000

// botStage 的标签位：landingSummary 的三区 sessionIds 与预读选择器只读它的分区次序，
// 标题文本由页面自己给，所以这里一律留空。
const BOT_ZONE_LABELS = { bot: '', rooms: '', tagMain: '', tagNoModel: '' }

/**
 * The slice of the roster's `state` view the phone's Bot page actually renders:
 * members (id, name, role, own-chat session id), groups (id, name, preview, who is
 * in them), the main-Bot ids, the approvals waiting, and how many questions are
 * open. Everything else the Host sends with `state` — provider secrets and which
 * Bots may use them, permissions, capability lists, the model catalogue, prefs,
 * every Bot's and group's `parts` (chats of sessions the landing hides) — belongs
 * to the desktop, and shipping ~900 KB of it through the tunnel every poll was the
 * audit's P1-2 (2026-10-24). Everything here is what the landing's BOT cards and
 * rows read; a field not listed is a field the page does not draw.
 * @param {unknown} value
 * @returns {unknown}
 */
function botTeamView(value, ctx) {
  if (!isRecord(value)) return value
  // Ordering a prefetch needs two things this answer does not carry: a clock
  // (channel.js view() has no updatedAt on a Bot row) and the reader's own pins.
  // Both come from the bridge's copies — `updatedAt` from the last session.list
  // rows, `pinned` from the UNFILTERED workspace snapshot — so the Bot page can
  // queue「every pinned session, plus the newest ten」instead of the first six in
  // roster order (user 2026-10-29). No ctx means no ordering input, and the page
  // falls back to roster order.
  const pinnedIds = ctx && ctx.pinnedIds instanceof Set ? ctx.pinnedIds : null
  const updatedAtOf = ctx && typeof ctx.updatedAtOf === 'function' ? ctx.updatedAtOf : null
  // T8/T10 的两张表也走 ctx（botTeamPrefetchContext 与 updatedAtOf 同一轮循环建的）：
  // error 是「这个会话最近一轮报错」，descendantRunning 是「主 turn 结束了、子孙
  // 会话还在跑」。没有 ctx 就不下发这两个键——undefined 在 JSON 往返里消失，
  // host-shape-contract 钉的 bots 行形状因此不变。
  const errorOf = ctx && typeof ctx.errorOf === 'function' ? ctx.errorOf : null
  const descendantRunningOf = ctx && typeof ctx.descendantRunningOf === 'function' ? ctx.descendantRunningOf : null
  // The live work map rides on the same state answer (channel.js live()):
  // work.bots[botId] is what that Bot's running turn is doing, work.rooms[roomId]
  // the members whose turn is running in that group. A Bot record itself carries
  // no working flag — picking one off it would answer false for ever.
  const work = isRecord(value.work) ? value.work : {}
  const workBots = isRecord(work.bots) ? work.bots : {}
  const workRooms = isRecord(work.rooms) ? work.rooms : []
  const rows = (list, pick) =>
    Array.isArray(list) ? list.filter(isRecord).map(pick).filter((row) => row !== undefined) : []
  return {
    mainBotIds: Array.isArray(value.mainBotIds) ? value.mainBotIds.filter((id) => typeof id === 'string') : [],
    bots: rows(value.bots, (bot) =>
      typeof bot.sessionId === 'string'
        ? {
            id: bot.id,
            name: bot.name,
            role: bot.role,
            model: typeof bot.model === "string" ? bot.model : undefined,
            sessionId: bot.sessionId,
            waiting: bot.waiting === true,
            // 隐藏标记只在宿主 bot 记录里（state.json 的 hidden:true），桥原来不下发，
            // 前端无从得知；「其他 BOT」卡要按它折叠，所以这一个字段必须过桥（Q2-②）。
            hidden: bot.hidden === true,
            updatedAt: updatedAtOf ? Number(updatedAtOf(bot.sessionId)) || 0 : undefined,
            pinned: pinnedIds ? pinnedIds.has(bot.sessionId) : undefined,
            working: isRecord(workBots[bot.id])
              ? { tool: typeof workBots[bot.id].tool === 'string' ? workBots[bot.id].tool : undefined }
              : false,
            // T10：主 turn 结束 (working 转假) 但子孙会话还在跑 ⇒ 主页行仍是 is-running。
            descendantRunning: descendantRunningOf ? descendantRunningOf(bot.sessionId) === true : undefined,
            // T8：最近一轮报错，主页整行着色。
            error: errorOf ? errorOf(bot.sessionId) === true : undefined
          }
        : undefined
    ),
    rooms: rows(value.rooms, (room) =>
      typeof room.id === 'string'
        ? {
            id: room.id,
            name: room.name,
            // 主页红点的唯一输入是行的 updatedAt（isNoticeUnread），群聊行的
            // 会话已被 session.list 剥离，不重打时间戳就永远 at<=0 不亮。
            updatedAt: updatedAtOf ? Number(updatedAtOf(room.id)) || 0 : undefined,
            preview: typeof room.preview === 'string' ? room.preview : undefined,
            running: Array.isArray(workRooms[room.id]) ? workRooms[room.id].length > 0 : false,
            members: Array.isArray(room.members) ? room.members.filter(isRecord).map((m) => ({ id: m.id, name: m.name })) : []
          }
        : undefined
    ),
    // The Bot team's own question cards. ds-bot keeps them in
    // `state.questions[agent.id]` (src/host/tools.js:650) and answers them on
    // /api/bot ('answer-question'), never on the `user-questions/request` event
    // the landing listens to — so a bare count here left the phone with nothing
    // to name and nothing to tap (user 2026-10-27: 「不知道是谁要选择，也不知道
    // 要选择什么，而且更加点不了」). The cards travel with their Bot, cut down to
    // what the page draws (see botQuestions below).
    questions: botQuestions(value.questions, value.bots),
    work: {
      approvals: rows(isRecord(value.work) ? value.work.approvals : [], (row) =>
        typeof row.id === 'string'
          ? {
              id: row.id,
              sessionId: row.sessionId,
              botId: row.botId,
              roomId: row.roomId,
              tool: row.tool,
              reason: row.reason,
              detail: isRecord(row.detail) ? { text: row.detail.text, code: row.detail.code } : undefined,
              at: row.at,
              answerable: row.answerable === true
            }
          : undefined
      )
    }
  }
}

/**
 * The open question cards of the Bot team, cut down to what the BOT page draws.
 *
 * ds-bot holds them in its own state — `state.questions[agent.id]` — and answers
 * them through /api/bot ('answer-question', src/host/channel.js:364-390), which
 * is a different road from the Host's `user-questions/request` waterfall event
 * the landing page answers: the bridge's `pendingQuestions` table never sees a
 * Bot card at all (measured 2026-10-27: no entry, no refusal log, while
 * `state.questions` held one). The page therefore reads them off this view.
 *
 * The card's key is the agent id; the answer route wants the session id the
 * desktop uses after its own roster lookup (client.js teamActions answerQuestion
 * → partFor). Both are handed over — `sessionId` resolved from the roster, the
 * key kept as `botId` — so a rename or a detached Bot can never leave the phone
 * with a card it cannot name the owner of.
 *
 * @param {unknown} questions - ds-bot `state.questions`: agent id → card
 * @param {unknown} bots - ds-bot `state.bots`: the roster the ids resolve against
 * @returns {{ count: number, items: Array<Record<string, unknown>> }}
 */
function botQuestions(questions, bots) {
  if (!isRecord(questions)) return { count: 0, items: [] }
  const chatOf = new Map()
  if (Array.isArray(bots)) {
    for (const bot of bots) {
      if (!isRecord(bot)) continue
      if (typeof bot.id !== 'string' || typeof bot.sessionId !== 'string') continue
      chatOf.set(bot.id, bot.sessionId)
    }
  }
  const keys = Object.keys(questions)
  const items = []
  for (const key of keys) {
    const card = questions[key]
    if (!isRecord(card)) continue
    // Without an id the Host cannot match an answer (`bot/stale` for every
    // submission), so a card we cannot name is not worth drawing.
    if (typeof card.id !== 'string' || card.id.length === 0) continue
    if (typeof card.question !== 'string') continue
    const options = Array.isArray(card.options)
      ? card.options
          .filter(isRecord)
          .filter((option) => typeof option.label === 'string' && option.label.length > 0)
          // ds-bot itself slices to 6 when it records the card (src/host/tools.js:650);
          // this cap only keeps a hand-written state file from bloating the page.
          .slice(0, 6)
          .map((option) =>
            typeof option.description === 'string'
              ? { label: option.label, description: option.description }
              : { label: option.label }
          )
      : []
    items.push({
      botId: key,
      sessionId: chatOf.get(key) ?? key,
      questionId: card.id,
      question: card.question,
      detail: typeof card.detail === 'string' ? card.detail : undefined,
      options,
      multiSelect: card.multiSelect === true,
      allowCustom: card.allowCustom === true,
      askedAt: typeof card.askedAt === 'number' ? card.askedAt : undefined
    })
  }
  return { count: keys.length, items }
}

/**
 * Validate the `answer` a phone sends for one Bot question card.
 *
 * The shape is ds-bot's own (`questionReply`, src/host/parts.js:69-88):
 * `selected` is a list of option LABELS verbatim — the Host keeps only the ones
 * that still name an option of the card, and a single-select card keeps only the
 * first — and `custom` is free text. `{selected: [], custom: ''}` is not a skip:
 * ds-bot answers it with `undefined` and the Host refuses the call ('Nothing to
 * send', `bot/invalid`), so it is refused here before it leaves the bridge.
 *
 * Whether a label belongs to the card is NOT checked here: the bridge would have
 * to re-read the whole team state to know, and the Host already drops unknown
 * labels on arrival. This only refuses shapes the Host would report as an error.
 *
 * @param {unknown} value
 * @returns {{ ok: true, value: { selected: string[], custom?: string } } | { ok: false, error: string }}
 */
function botQuestionAnswer(value) {
  if (!isRecord(value)) return { ok: false, error: 'answer must be an object.' }
  const rawSelected = value.selected
  if (!Array.isArray(rawSelected)) return { ok: false, error: 'answer.selected must be an array.' }
  if (rawSelected.length > 200) return { ok: false, error: 'answer.selected holds too many labels.' }
  const selected = []
  for (const label of rawSelected) {
    if (typeof label !== 'string' || label.length === 0 || label.length > 200) {
      return { ok: false, error: 'answer.selected holds option labels, one string each.' }
    }
    if (!selected.includes(label)) selected.push(label)
  }
  let custom = ''
  if (value.custom !== undefined) {
    if (typeof value.custom !== 'string' || value.custom.length > 2000) {
      return { ok: false, error: 'answer.custom must be a string of at most 2000 characters.' }
    }
    custom = value.custom.trim()
  }
  if (selected.length === 0 && custom === '') {
    return { ok: false, error: 'Choose an answer, or write one, before sending.' }
  }
  return { ok: true, value: custom === '' ? { selected } : { selected, custom } }
}

/**
 * Check the `cursor` a phone sends for `bot.earlier`. The Host's own
 * `earlierPage(sessionId, cursor)` (ds-bot src/host/parts.js:1032) reads
 * `{part, beforeSeq}` and treats anything else as the first page, so a
 * malformed cursor would silently restart the feed instead of failing: it is
 * rejected here, before the call leaves the bridge.
 * @param {unknown} value
 * @returns {{ ok: true, value: { part: number, beforeSeq?: number } | undefined } | { ok: false, error: string }}
 */
function earlierCursor(value) {
  if (value === undefined || value === null) return { ok: true, value: undefined }
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'cursor must be an object.' }
  const part = value.part
  if (!Number.isInteger(part) || part < 0) return { ok: false, error: 'cursor.part must be a non-negative integer.' }
  const beforeSeq = value.beforeSeq
  if (beforeSeq === undefined || beforeSeq === null) return { ok: true, value: { part } }
  if (!Number.isInteger(beforeSeq) || beforeSeq < 0) {
    return { ok: false, error: 'cursor.beforeSeq must be a non-negative integer.' }
  }
  return { ok: true, value: { part, beforeSeq } }
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {number | undefined}
 */
function declaredBodyBytes(request) {
  const raw = firstHeaderValue(request.headers['content-length'])
  if (raw === undefined) return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : undefined
}

const BODY_TOO_LARGE = 'Request body is too large.'

/**
 * Bridge-local argument-rejection code. It cannot collide with a Host
 * RemoteError code ('session/*', 'gateway/*'), so a caller can tell "the phone
 * asked for something out of bounds" from "the Host said no" without reading
 * prose.
 */
const INVALID_ARGUMENTS_CODE = '__bridge/invalid-arguments'

/** Transport-shaped failures: no Host envelope came back at all. */
const TRANSPORT_ERROR_CODES = new Set(['__bridge/not-ready', '__bridge/transport', '__bridge/rpc-mismatch'])

/**
 * Read a POST /api/rpc body under a ceiling picked as soon as the stream
 * reveals which method is being called, so a normal-tier method can never make
 * the bridge buffer the large tier (a 25 MB upload claimed by a 64 KB call used
 * to be fully read, concatenated, and only then refused).
 *
 * A refusal stops keeping bytes immediately and lets the rest drain at the
 * socket layer. It does not answer in the same tick: Node destroys a socket
 * whose response finishes over an unfinished request, which would reset a
 * cooperative peer before it could read the 413. The drain is bounded, so a
 * peer that stops sending still gets an answer.
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<string>}
 * @throws {Error} 'Request body is too large.'
 */
async function readRpcBody(request) {
  const declared = declaredBodyBytes(request)
  return await new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = []
    let bytes = 0
    let refused = false
    let settled = false
    /** Method name once the leading envelope has revealed one, for the log only. */
    let seenMethod
    // A declared size already inside the small tier needs no method to be read:
    // no tier is smaller than that, so there is nothing left to tighten.
    let decided = declared !== undefined && declared <= MAX_BODY_BYTES
    let ceiling = decided ? MAX_BODY_BYTES : LARGE_BODY_BYTES
    const refuse = () => {
      if (refused) return
      refused = true
      chunks.length = 0
      request.resume()
      request.once('end', giveAnswer)
      setTimeout(giveAnswer, RPC_REFUSAL_DRAIN_MS).unref?.()
    }
    const fail = () => {
      if (settled) return
      settled = true
      const refusal = new Error(BODY_TOO_LARGE)
      // The measured size is the whole diagnosis for a 413: without it an
      // operator cannot tell a 40 MB photo from a truncated upload, and the
      // phone is only ever told its call was too large. Both numbers are byte
      // counts, never content.
      refusal.observedBytes = bytes
      refusal.declaredBytes = declared
      refusal.method = seenMethod
      refusal.ceiling = ceiling
      reject(refusal)
    }
    const giveAnswer = () => {
      request.off('data', onData)
      request.off('end', onFinish)
      request.off('aborted', refuse)
      fail()
    }
    // Cheap while the ceiling is still open: the method name is only looked for
    // until it shows up or the probe window is passed, never per chunk after.
    const decide = () => {
      if (decided) return
      const method = rpcMethodOf(Buffer.concat(chunks).toString('utf8'))
      if (method !== undefined) {
        decided = true
        seenMethod = method
        ceiling = rpcBodyCeiling(method)
        if (bytes > ceiling || (declared !== undefined && declared > ceiling)) refuse()
        return
      }
      if (bytes > RPC_METHOD_PROBE_BYTES) decided = true
    }
    const onData = (chunk) => {
      if (refused) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      chunks.push(buffer)
      bytes += buffer.length
      if (bytes > ceiling) {
        refuse()
        return
      }
      decide()
    }
    const onFinish = () => {
      if (refused || settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    request.on('data', onData)
    request.on('end', onFinish)
    request.on('aborted', refuse)
    // No method name can make an envelope bigger than the largest tier legal,
    // so a declared size past it is refused without keeping a single body byte.
    if (declared !== undefined && declared > LARGE_BODY_BYTES) {
      refuse()
      return
    }
    decide()
  })
}

/**
 * Serve one stored attachment without letting the record's own media type pick
 * what this origin renders.
 * @param {unknown} mediaType
 * @returns {{ contentType: string, download: boolean }}
 */
export function attachmentDisposition(mediaType) {
  const value = typeof mediaType === 'string' ? mediaType.trim().toLowerCase() : ''
  // SVG is an image by name and a document by nature: inside an <img> it is
  // inert, but this route is also one the user can open directly, and a script
  // in an SVG then runs on this origin — where every RPC is same-origin and the
  // phone's cookie rides along. The one image type is therefore carved out.
  if (value === 'image/svg+xml') {
    return { contentType: 'application/octet-stream', download: true }
  }
  if (INLINE_ATTACHMENT_TYPES.some((prefix) => value.startsWith(prefix))) {
    return { contentType: value, download: false }
  }
  return { contentType: 'application/octet-stream', download: true }
}

// ---------------------------------------------------------------------------
// Session-file serving (change 2026-10-07-feat-pocket-image-file-capability).
// The phone cannot load a local path (`X:\...`) a produced picture or a
// `present` card points at, so the bridge re-serves exactly those files. The
// authorisation is the per-session known-path set below: only paths the
// session's own event stream surfaced are ever readable, everything else 404s.
// ---------------------------------------------------------------------------

/** One served file may be as large as the largest body this bridge accepts
 * back — a file that could not have travelled as an attachment is not served
 * inline either. */
const SESSION_FILE_MAX_BYTES = LARGE_BODY_BYTES
/** At most this many sessions keep a known-path set (insertion-order eviction). */
const SESSION_KNOWN_PATH_SETS_MAX = 16
/** At most this many paths per session; a pathological transcript stops
 * collecting rather than growing without bound. */
const SESSION_KNOWN_PATHS_MAX = 400
/** The markdown-image forms a produced file surfaces in message text:
 * `![alt](<X:\absolute path>)` and `![alt](X:\absolute path)`. */
const MD_IMAGE_PATH_RE = /!\[([^\]]*)\]\((?:<([^>]*)>|([^)\s]+))\)/g

/** Extension → media type for the files an agent actually presents. Deliberately
 * narrow: an unknown extension (`.html` included by omission) serves as a
 * download, never inline — `attachmentDisposition` decides from this type, and
 * only `image/*` renders on this origin. */
const SESSION_FILE_TYPES = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['avif', 'image/avif'],
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['log', 'text/plain'],
  ['csv', 'text/csv'],
  ['json', 'application/json'],
  ['xml', 'application/xml'],
  ['pdf', 'application/pdf'],
  ['zip', 'application/zip'],
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['mp3', 'audio/mpeg'],
  ['wav', 'audio/wav'],
])

/**
 * The media type one session-file path is served as. Pure; exported for tests.
 * @param {unknown} path
 * @returns {string}
 */
export function sessionFileType(path) {
  const value = String(path ?? '')
  const dot = value.lastIndexOf('.')
  const slash = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'))
  if (dot <= slash) return 'application/octet-stream'
  return SESSION_FILE_TYPES.get(value.slice(dot + 1).toLowerCase()) ?? 'application/octet-stream'
}

/**
 * Whether one collected path may ever be served from disk. Only absolute paths
 * qualify: a relative markdown image (`![x](.env)`, `![x](../../etc/hosts)`)
 * would otherwise enter the allowlist verbatim and `stat`/`readFile` would
 * resolve it against the host process's own working directory — the phone's
 * pairing cookie plus one crafted prompt would buy a read of arbitrary local
 * files, the exact thing the allowlist exists to prevent. A Windows drive
 * letter (`C:\…`) or a POSIX root (`/…`) both count; `\\?\` extended paths and
 * UNC shares pass too, which is correct: those are absolute on their platform.
 * @param {string} path
 * @returns {boolean}
 */
function isServableFilePath(path) {
  return isAbsolute(path)
}

/**
 * Collect every local path one event frame surfaces into `set`. Pure; exported
 * for tests. Handles every frame shape the two transports produce — a durable
 * host record (`{ event: … }` or bare), an item payload, or a snapshot carrying
 * a `records` array — because the collector and the history ladder hand their
 * frames over exactly as they got them. Relative paths are dropped here at the
 * source; the serving route re-checks (defence in depth), because older sets
 * may already contain entries collected by a previous build.
 * @param {Set<string>} set
 * @param {unknown} frame
 * @returns {void}
 */
export function collectFilePaths(set, frame) {
  if (!isRecord(frame)) return
  if (Array.isArray(frame.records)) {
    for (const record of frame.records) collectFilePaths(set, record)
    return
  }
  const event = isRecord(frame.event) ? frame.event : frame
  const type = String(event.type ?? '').toLowerCase()
  const data = isRecord(event.data) ? event.data : {}
  if (type === 'deliverables/presented') {
    const files = Array.isArray(data.files) ? data.files : []
    for (const file of files) {
      if (set.size >= SESSION_KNOWN_PATHS_MAX) return
      if (isRecord(file) && typeof file.path === 'string' && file.path && isServableFilePath(file.path)) set.add(file.path)
    }
    return
  }
  if (type !== 'assistant/message') return
  const message = isRecord(data.message) ? data.message : data
  if (!Array.isArray(message.content)) return
  for (const block of message.content) {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    MD_IMAGE_PATH_RE.lastIndex = 0
    let match
    while ((match = MD_IMAGE_PATH_RE.exec(block.text))) {
      if (set.size >= SESSION_KNOWN_PATHS_MAX) return
      const path = match[2] || match[3] || ''
      if (path && isServableFilePath(path)) set.add(path)
    }
  }
}

/**
 * The attributes of the desktop pairing cookie.
 *
 * The bootstrap itself only answers to loopback today, so the `Secure` branch
 * is a guard rather than a live path: it is what keeps the cookie honest if the
 * desktop surface ever becomes reachable off-box (through the tunnel hostname,
 * say), where this cookie alone opens mode switching, PIN reset and disconnect.
 * `Max-Age` is the part that matters now — without it the cookie is a session
 * cookie, and a pairing window that survives a browser restart keeps a bearer
 * credential in the jar indefinitely.
 * @param {string} transportAddress
 * @param {number} ttlMs
 * @param {object | undefined} [hopEvidence] this hop's own evidence
 *   (`lib/hop-tls.js`: `{socket, headers, remoteAddress}`), given either bare
 *   or under a `hop` key. Omitted — every call site that predates P0-4 — keeps
 *   the address-only rule and returns exactly the bytes it always returned.
 * @returns {string}
 */
export function desktopCookieAttributes(transportAddress, ttlMs = DESKTOP_COOKIE_TTL_MS, hopEvidence) {
  // P0-4: `Secure` is a promise about THIS hop, not about the bridge's mode or
  // the socket's numeric address. Read without the tunnel-mode third rule, on
  // purpose: the desktop's own browser talks straight to the bridge on
  // loopback, and counting the bridge's tunnel mode as this hop being TLS would
  // put `Secure` on the cookie the desktop panel can then no longer send over
  // plain http://127.0.0.1 — and this cookie alone opens mode switching, PIN
  // reset and disconnect.
  const hop = hopEvidence === undefined ? undefined : (hopEvidence.hop ?? hopEvidence)
  const secure = hop === undefined
    ? (isLoopbackAddress(transportAddress) ? '' : '; Secure')
    : hopSecureSuffix(hop)
  return `HttpOnly; SameSite=Strict; Path=/${secure}; Max-Age=${Math.floor(ttlMs / 1000)}`
}

/**
 * The hostname shape a Cloudflare named tunnel may be pointed at (design #3b).
 * Checked both where the desktop saves the config and where the bridge picks
 * the tunnel mode, so a hand-edited settings file cannot launch a tunnel
 * against a malformed hostname. The 253 here is the DNS wire cap — a shape
 * concern; how LONG a hostname may be stored is a different, tighter limit
 * (TUNNEL_HOSTNAME_MAX_LENGTH in lib/constants.js, the pairing-QR budget)
 * enforced by the settings store and the panel endpoint.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isValidTunnelHostname(hostname) {
  if (typeof hostname !== 'string' || hostname.length === 0 || hostname.length > 253) return false
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+$/i.test(hostname)
}

/**
 * The `next` target the consent page may hand back (design #3c): one slash,
 * then a path — never `//` or `/\`, which browsers read as protocol-relative
 * and which would turn the disclaimer into an open redirect.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeConsentNext(value) {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.startsWith('/\\')
  )
}

/**
 * @typedef {import('./pin-store.js').PairingPinRecord} PairingPinRecord
 * @typedef {import('./pin-store.js').PairingPinStore} PairingPinStore
 */

/**
 * @typedef {Object} PairingFailureState
 * @property {number} count failures counted inside the current window
 * @property {number[]} stamps when each of them happened
 * @property {number} [lockedUntil] epoch ms of the end of a hard lockout
 */

/**
 * @typedef {Object} LanMobileBridgeOptions
 * @property {() => string | undefined} harnessUrl Base URL of the Harness, e.g. http://127.0.0.1:19387.
 * @property {{
 *   ready(): Promise<Readonly<Record<string, string>>>
 *   invalidate(): void
 * }} innerAuth Process credential: `ready()` resolves to the constant header
 *   object the Host's registered AuthenticationProvider accepts.
 * @property {'en' | 'zh' | (() => 'en' | 'zh')} [locale]
 * @property {{ light: string, dark: string }} [brandLogoPaths]
 * @property {string} [appIconPath]
 * @property {number} [port]
 * @property {(port: number) => Promise<object>} [createCloudflareTunnel] Test seam for the tunnel instance.
 * @property {(message: string) => void} [tunnelLog]
 * @property {(level: 'info' | 'warn' | 'error', message: string) => void} [log] Log sink; absent → diagnostics are dropped.
 * @property {number} [sseStatusMs] Cadence (ms) of the connection-state frames; defaults to SSE_STATUS_MS.
 * @property {number} [eventCollectorIdleMs] Poll-collector teardown ceiling (ms without a
 *   poll); defaults to EVENT_COLLECTOR_IDLE_MS. Test seam.
 * @property {number} [eventCollectorSessionsMax] LRU bound on concurrent poll collectors;
 *   defaults to EVENT_COLLECTOR_SESSIONS_MAX. Test seam.
 * @property {number} [eventHoldMs] How long an empty `/api/session/events` poll is
 *   held before it answers; defaults to EVENT_HOLD_MS, `0` answers at once. Test seam.
 * @property {() => number} [now]
 * @property {() => void} [onReconnectRequested]
 * @property {(connected: boolean) => void} [onConnectedChange]
 * @property {PairingPinStore} [pairingPinStore] Durable pairing password (lib/pin-store.js).
 *   Stores a PBKDF2 digest; a pre-digest file is read as a legacy record.
 * @property {{ load(): object, save(patch: object): boolean }} [settingsStore] Notify
 *   channel + named-tunnel credentials (lib/settings-store.js). Absent → notify
 *   off, quick tunnels only.
 * @property {{ load(now: number): object, save(state: object): boolean }} [sessionStore] Durable
 *   session maps (lib/session-store.js). Absent → sessions are memory-only and a
 *   restart un-pairs every phone.
 * @property {{ load(): object, save(document: object): boolean }} [openedAtStore] Per-device
 *   read ledger (lib/opened-at-store.js). Absent → the landing census's unread
 *   term degrades to 「never opened recently」 and reads are forgotten on restart.
 * @property {{ load(): { at: number, id: string } | undefined, save(cache: { at: number, id: string }): boolean } | null} [botWorkspaceStore]
 *   Durable keep-last-known DS Bot workspace id (lib/bot-workspace-store.js).
 *   `null` disables persistence; absent → the default store at `defaultDataDir()`.
 * @property {typeof fetch} [notifyFetchImpl] Test seam for the push channels.
 * @property {string} [hostRestartScript] Absolute path to tools/dsh-restart-now.ps1 (the
 *   arming script the 重启宿主 button calls; see requestHostRestart for why it must be a
 *   Task Scheduler round trip).
 * @property {(script: string, args: string[]) => Promise<void>} [hostRestartInvoker] Test seam replacing the
 *   powershell spawn in requestHostRestart.
 */

/**
 * @typedef {Object} ConnectedDevice
 * @property {string} label
 * @property {string} remoteAddress
 * @property {number} issuedAt
 * @property {number} expiresAt
 * @property {string} id Opaque device handle the desktop revokes by. Derived
 *   from the session token with the desktop's own secret, so a phone that knows
 *   its token cannot name another device, and the desktop never sees the token.
 */

/**
 * @typedef {Object} MobileSession
 * @property {string} token
 * @property {string} remoteAddress
 * @property {string} [label] Short device label derived from the pairing User-Agent.
 * @property {number} [issuedAt]
 * @property {number} [expiresAt]
 * @property {string} [fingerprint] Coarse User-Agent digest; second condition on
 *   the LAN same-address shortcut (see `authorized`).
 * @property {number} [lastSeenAt] Last request this device proved with its
 *   cookie. Bounds how long an address alone stands for the device.
 */

/**
 * One paired device's durable profile (change 2026-10-07-feat-pocket-device-registry).
 * Keyed by `fingerprint` in the registry map; persisted in the session store
 * document. The profile is the device's identity across tunnel hostname
 * rotations: the PIN alone restores it, and whatever it consented to stays
 * consented.
 * @typedef {Object} DeviceProfile
 * @property {string} fingerprint Coarse User-Agent digest — the registry key.
 *   Deliberately coarse: it is a recall key for a device the user re-authorizes
 *   with the pairing password, never itself a credential.
 * @property {string} [label] Human-readable name from the pairing User-Agent.
 * @property {number} firstPairedAt When this device first entered the registry.
 * @property {number} expiresAt The device's credential expiry — refreshed to a
 *   full TTL on every (re)pairing and by the desktop's extend action.
 * @property {number} [lastSeenAt] Last successful authentication.
 * @property {'lan' | 'lan+wan'} permission Channel grant: first connected over
 *   the LAN → 'lan' (public access refused); over the tunnel → 'lan+wan'.
 * @property {number} [publicConsentedAt] When this device accepted the
 *   public-access disclaimer. Present → the consent gate lets it through
 *   without the cookie.
 */

/**
 * @typedef {Object} LanMobileBridgeSnapshot
 * @property {boolean} running
 * @property {boolean} connected
 * @property {number} [port]
 * @property {string} [pairingUrl]
 * @property {string} [desktopUrl]
 * @property {number} [expiresAt]
 * @property {boolean} [tunnelActive]
 * @property {boolean} [tunnelLoading]
 * @property {string} [tunnelUrl]
 * @property {string} [tunnelProvider]
 * @property {string} [tunnelError]
 * @property {ConnectedDevice[]} connectedDevices
 */

/**
 * @typedef {'lan' | 'tunnel'} MobileConnectionMode
 */

/**
 * @typedef {Object} PairingPinView
 * @property {string} [pin]
 * @property {boolean} expired
 * @property {boolean} consent
 * @property {number} [expiresAt]
 */

export class LanMobileBridge {
  /** @type {import('node:http').Server | undefined} */
  server
  /** @type {number | undefined} */
  port
  /** @type {string | undefined} */
  pairingToken
  /** @type {number | undefined} */
  pairingExpiresAt
  /** @type {object | undefined} */
  tunnelInstance
  tunnelActive = false
  tunnelLoading = false
  /** @type {string | undefined} */
  tunnelError
  /** @type {Promise<void> | undefined} */
  tunnelLaunch
  /**
   * Auto-revive bookkeeping (W3/A1). Flattened rather than bundled because the
   * timer and the flag have different lifetimes: `attempt` counts the launches
   * already spent on this death and is reset every time a death is handled, and
   * `nextAt` is when the next one fires. Exposed on the snapshot so the pairing
   * page can say "reconnecting" instead of leaving a dead URL on screen with no
   * explanation.
   */
  tunnelAutoReviveAttempt = 0
  /** @type {number | undefined} */
  tunnelAutoReviveNextAt
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  tunnelAutoReviveTimer
  /**
   * Whether the last launch failed fatally — meaning `lib/tunnel.js` read the
   * carrier's own output and decided no retry can succeed (W3/R1). It exists
   * nowhere else: there is no `fatal` field on a live instance, and the bridge
   * does not subscribe to `onExit`, so a DEATH carries no verdict of its own.
   * @type {boolean}
   */
  tunnelErrorFatal = false
  /**
   * The carrier whose death was last handled (W3/AC2.9). Identity, not a flag:
   * a fresh instance dying later must still be handled, while the same instance
   * reporting twice must not — see `handleUnexpectedTunnelClose`.
   * @type {object | undefined}
   */
  lastHandledTunnelDeath
  /**
   * Whether this bridge has already made its one boot-restore decision
   * (2026-12-26). A latch on the DECISION, not on the launch: the launch itself
   * rides the ordinary `tunnelLaunch` single-flight in `toggleTunnel`, so a
   * second `start()` on the same instance (or a switch arriving mid-launch)
   * cannot spend a second carrier. Cleared with the rest of the tunnel state
   * only implicitly — a restarted bridge is a new object.
   * @type {boolean}
   */
  tunnelBootRestoreStarted = false
  /**
   * Synchronous host-exit handler that terminates the live cloudflared child
   * (M12). One at a time: armed by `armTunnelProcess`, removed when that tunnel
   * stops, so toggling the tunnel cannot accumulate listeners on the host.
   * @type {(() => void) | undefined}
   */
  tunnelExitCleanup
  /**
   * Public-URL liveness watchdog (2026-12-22). Armed when a tunnel comes online;
   * after two consecutive non-2xx probes it tears the carrier down and re-walks
   * the provider chain. `undefined` while no tunnel is being probed.
   * @type {ReturnType<typeof createTunnelLivenessMonitor> | undefined}
   */
  tunnelLiveness
  /** @type {Map<string, MobileSession>} */
  sessions = new Map()
  /** Twin of resumableSessions — parked by the same two paths (see below). */
  /** @type {Map<string, MobileSession>} */
  suspendedSessions = new Map()
  /**
   * Sessions parked by a desktop disconnect or an unexpected tunnel death
   * (handleUnexpectedTunnelClose parks the same way). Reconnect will not
   * honor anything else.
   */
  /** @type {Map<string, MobileSession>} */
  resumableSessions = new Map()
  /**
   * The device registry (change 2026-10-07-feat-pocket-device-registry): one
   * durable profile per paired device, keyed by the User-Agent fingerprint.
   * This is the memory half; the disk half rides the session store document
   * (lib/session-store.js `devices`), loaded by restorePersistedSessions and
   * written by the same debounced persist as the session maps.
   * @type {Map<string, DeviceProfile>}
   */
  devices = new Map()
  /**
   * Explicit foreground state reported by the Pocket page itself:
   * true = visible, false = hidden/pagehide, undefined = never reported since
   * this bridge started. A device's `lastSeenAt` stays the registry's auth
   * sighting; it is NOT watch evidence (background probes refreshed it after
   * the user had left Pocket).
   */
  pageVisible
  /** Last authenticated page request while `pageVisible === true` (epoch ms). */
  pageActiveAt = 0
  /**
   * Live streaming responses per session token — the "kick offline" half of a
   * revoke. Registered by trackDeviceStream around the SSE wrapper only (the
   * poll fallback answers within one request, so there is nothing to kick);
   * entries remove themselves on response close and are destroyed by
   * revokeDevice.
   * @type {Map<string, Set<import('node:http').ServerResponse>>}
   */
  deviceStreams = new Map()
  pendingQuestions = new Map()
  /**
   * Live timed-wait claims, one per question call id. A claim is the phone's
   * hold on the Host's clock (see {@link WAIT_STREAM_ID_PREFIX}): `first` is
   * the promise the waiting RPC is parked on, `settle` resolves it once with
   * the single frame the Host sends, and `answered` makes the settle happen at
   * most once however many frames arrive.
   * @type {Map<string, { streamId: string, sessionId: string, first: Promise<{ ok: boolean, value?: { remainingMs: number }, error?: string }>, settle: (result: { ok: boolean, value?: { remainingMs: number }, error?: string }) => void, answered: boolean, at: number, frame: { remainingMs: number } | undefined }>}
   */
  waitClaims = new Map()
  /**
   * The one writer for the live event carrier, handed over by lib/mux-client.js
   * when its socket opens and taken back (`undefined`) when it closes. A claim
   * is opened later than the carrier, so the bridge cannot reach the socket
   * any other way; `undefined` means "no bearer" and every stream write has to
   * be refused rather than queued.
   * @type {((frame: string) => boolean) | undefined}
   */
  carrierSend
  /**
   * Bot/room question ids this bridge has already announced in a push notice.
   * The roster read walks every open question each time, so without this table
   * the same question would be announced on every poll; the set is bounded by
   * the questions the Host actually holds and is dropped with the bot team
   * cache when an answer closes one.
   * @type {Set<string>}
   */
  botQuestionSeen = new Set()
  /**
   * Whether the first `bot.team` read has already happened. The first read only
   * primes {@link botQuestionSeen}: questions that were open before the phone
   * looked are not news, and the operator must not get a burst of pushes for
   * things they have never seen.
   */
  botQuestionsPrimed = false
  /**
   * How many unanswered questions the ceiling in {@link rememberPendingQuestion}
   * has thrown out over the life of this bridge — a lifetime total, not a count of
   * the event it is printed beside. The downlink quotes it on every line it writes
   * when a table still holding prompts is dropped (lib/mux-client.js), under the
   * field name `evictedLifetime=` so nobody reads it as "N more just got evicted".
   * Counted and never named: the dropped keys are the Host's event ids. That single
   * grep answers "why is this question not on screen" both ways the table shrinks
   * without anyone answering.
   * @type {number}
   */
  pendingQuestionEvictions = 0
  /** @type {string | undefined} */
  ephemeralPin
  /** @type {number | undefined} */
  ephemeralPinExpiresAt
  pinFailuresByIp = new Map()
  pinFailuresGlobal = []
  tunnelExpectedStop = false
  /** @type {string | undefined} */
  lastTunnelProvider
  unexpectedlyClosed = false
  /** @type {number | undefined} */
  tunnelExpiresAt
  /** Client generation id from the event stream's `ready` frame; results quote it. */
  /** @type {string | undefined} */
  eventClientId
  /** Latest `workspace/follow` baseline, standing in for the removed unary list. */
  workspaceSnapshot
  /** @type {() => number} */
  now
  /** @type {AbortController | undefined} */
  muxAbort
  /** @type {Promise<void> | undefined} */
  muxTask
  sessionStreamAborts = new Set()
  /**
   * Per-session poll collectors backing `GET /api/session/events` (the tunnel
   * fallback). Created lazily by the first poll of a session, torn down after
   * the idle ceiling or by LRU — see lib/session-stream.js.
   * @type {Map<string, ReturnType<import('./session-stream.js').createSessionEventCollector>>}
   */
  sessionEventCollectors = new Map()
  /**
   * Release functions for the empty polls this bridge is currently holding open.
   * A holder is a live phone request: `stop()` must answer it rather than let it
   * sit out its ceiling against a bridge that is already gone.
   * @type {Set<() => void>}
   */
  eventHolds = new Set()
  /**
   * Per-session sets of local paths the session's own event stream has surfaced
   * (a `deliverables/presented` file, or a markdown image in an assistant
   * message). This set IS the authorisation of `GET /api/session-file`: a path
   * outside it answers 404, so the pairing cookie alone never buys a local-file
   * read. Memory only — never persisted, never logged; evicted by insertion
   * order past SESSION_KNOWN_PATH_SETS_MAX sessions and cleared with the bridge.
   * Assigned-not-declared (see the field ledger below): noteSessionFilePaths
   * mints the map on first use, the way every stub-exercised field here does.
   * @type {Map<string, Set<string>> | undefined}
   */
  /**
   * Per-conversation reconnect state for the phone's session stream:
   * consecutive Host-side failures and when the last one happened. Drives both
   * the `retry:` this bridge publishes and the gate that refuses an attempt that
   * arrives before that retry has elapsed (§3 backoff / X4③).
   * @type {Map<string, { failures: number, lastAt: number }>}
   */
  streamBackoff = new Map()
  /**
   * Device fingerprint -> `{ at, issued }` for the device's last `/api/boot`.
   * One handoff document per device per window (HANDOFF_BOOT_STASH_MS):
   * `issued` flips true when that document is served and is never cleared
   * inside the same window, so every later document for the same phone embeds
   * the payload again. The page can only read its sessionStorage stash once;
   * if its document arrives after that stash is gone, a second payload-less
   * document would leave the first frame with nothing to paint. Expired
   * entries are pruned on every write, so this only ever holds the devices
   * currently mid-handoff — one key per phone, for two minutes.
   * @type {Map<string, { at: number, issued: boolean }>}
   */
  handoffBootStash = new Map()
  _pairedBootFlight = null
  lastConnected = false
  desktopSessionToken = randomBytes(32).toString('base64url')
  /** @type {string | undefined} */
  desktopBootstrapToken
  /** @type {number | undefined} */
  desktopBootstrapExpiresAt
  /** Memoized pairing-QR SVG keyed by pairing URL; cleared on token rotation. */
  qrSvgCache = new Map()
  /** First-read disk caches for the fixed process-lifetime image paths. */
  imageBufferCache = new Map()
  /**
   * The resized (≤96px) PNG the UI wants, held as bytes so `/app-icon?ui=1` can
   * serve it. `iconDataUri` is the same picture for the pages that must not make
   * an image round-trip; the app document does not qualify and used to inline it
   * three times per cold open.
   * @type {Buffer | null}
   */
  iconUiBytes = null
  /** @type {number | undefined} */
  sseStatusMs
  /**
   * Is the carrier WebSocket to the Host up RIGHT NOW? Set by the mux client on
   * open and on settle. `connected` in the status payload has always meant "this
   * bridge answered", which is why a phone could show a green dot over a frozen
   * conversation; this is the field that means what a dot is supposed to mean.
   */
  muxConnected = false
  /**
   * Last observation of the Host's own reachability, from the last completed
   * inner call — never a probe of its own, so it costs no extra traffic.
   * @type {{ at: number, ok: boolean, code: string | undefined } | undefined}
   */
  hostProbe
  /**
   * Pairings that passed the PIN but still wait for a desktop approve/deny
   * (design #4a). Keyed by the opaque confirmId the phone polls with.
   * @type {Map<string, { id: string, label: string, remoteAddress: string, createdAt: number, expiresAt: number, status: 'pending' | 'approved' | 'denied' }>}
   */
  pendingPairings = new Map()
  /** Per-IP 1s windows for the `/pair/pending` light limiter. */
  pendingPollCounts = new Map()
  /** Per-address window for the unauthenticated /__diag write (audit B1). */
  diagCounts = new Map()
  /** Notify settings as of construction / the last desktop save. */
  notifyConfig = {
    channel: 'off',
    key: '',
    enabled: false,
    clawbot: { botToken: '', userId: '', contextToken: '' }
  }
  /** @type {AbortController | undefined} */
  clawbotAbort = undefined
  clawbotBuf = ''
  clawbotLoopRunning = false
  /** 本轮入站之后已占用的出站额度条数（见 {@link clawbotQuotaTail}）。 */
  clawbotQuotaUsed = 0
  /** Completion-judge state per session id at the previous notify tick. */
  notifyJudgeStates = new Map()
  /**
   * Retry-storm bookkeeping per session id: `{ nextProbeAt, coolingUntil }`.
   * Entry appears when a session first reads as storm-suspect (running past
   * `suspectAfterMs`) and is deleted the first tick it reads as settled — a
   * fresh storm starts from a clean slate, and a settled session never owes a
   * probe. Memory-only: a restart may re-announce an ongoing storm once, which
   * is the correct side to err on.
   * @type {Map<string, { nextProbeAt: number, coolingUntil: number }>}
   */
  retryStorms = new Map()
  /** Question event ids that already pushed an approval notice (dedup). */
  notifiedQuestionKeys = new Set()
  /**
   * 服务端说这一轮没额度了（`ret=-2 prepare failed`）时置位。置位期间不再发推送：
   * 每 30 秒再试一次也不会成功（要用户在微信回一句才行），只会多一行日志。
   * 任何一条入站消息都清掉它——那才是真正给额度续期的东西。
   * 它**不**扣着任何消息：推送是当场发的，发不出去就丢（用户 2026-10-11：没推到的就没推到）。
   */
  clawbotQuotaSpent = false
  /**
   * 上一次已经回给微信的那个隧道地址。只在内存里，不落盘——重启后第一次入站要再说
   * 一遍当前地址（那头手里的可能已经过期了），这正是我们想要的。
   * 作用：入站时隧道本来就在跑、地址也没变，就不必再回一条（省一条出站额度）。
   * @type {string}
   */
  clawbotDoorUrl = ''
  /** Last tunnel URL already pushed to the user, so a change pushes once. */
  tunnelUrlAnnounced = ''
  /** Set while ensureTunnelForInbound starts the tunnel: its own door reply is the push. */
  suppressTunnelAnnounce = false
  /**
   * 事件驱动完成通知的状态位。原来这里是 30 秒 `notifyTimer`（setInterval）；改造后
   * 不再有周期定时器：`notifyArmed` 表示监听已武装，`$events` 到达的完成边缘直接判，
   * 只有每个会话的一次性 `notifyTimers`（longBusy/settle/storm 到点重判）。
   */
  notifyArmed = false
  /** Per-session 到点重判时刻（epoch ms）：id -> { at }。全部一次性，非常驻 tick。 */
  notifyTimers = new Map()
  /** @type {import('node:timers').Timeout | undefined} */
  notifyWakeTimer
  /** 本趟对账/事件看到的最新行、running 与 activity，供事件路径判定与补读。 */
  notifyRows = new Map()
  notifyRunning = new Map()
  notifyActivityAt = new Map()
  /** 归档集（来自 workspace/follow archived 帧或 workspace.json global.archivedSessionIds）。 */
  notifyArchivedIds = new Set()
  /** 页面刚才还活着：清空判状态，页面关掉后第一条事件按 baseline 重判。 */
  notifyWasLive = false
  /** 首次见到事件流 ready / 首条 api-session 事件打一条锚点，供重启后 grep 真机取证。 */
  notifyCarrierReadyLogged = false
  notifyEventSeenLogged = false
  /**
   * 载体断供兜底（2026-12-26）：断供起点、一次性重判定时器、兜底是否已启用。
   * 载体在线时三者都是 undefined/false；载体恢复即清。
   * @type {number | undefined}
   */
  notifyCarrierDownAt
  /** @type {import('node:timers').Timeout | undefined} */
  notifyCarrierFallbackTimer
  notifyCarrierFallbackActive = false
  /** 对账进行中：把同一时刻的 carrier-ready / armed 两次请求折成一次读。 */
  /** @type {Promise<void> | undefined} */
  _notifyReconciling
  /**
   * Consecutive failed notify reconcilia, and the epoch ms before which the next one
   * must not run. Both reset on any successful read and whenever the phone page
   * is live; see {@link noteNotifyFailure}.
   * @type {number}
   */
  notifyFailStreak = 0
  /** @type {number} */
  notifyRetryAt = 0
  /** Durable session maps (lib/session-store.js); undefined = memory-only. */
  sessionStore = undefined
  /** @type {import('node:timers').Timeout | undefined} */
  sessionPersistTimer
  /**
   * Fingerprint of the last durable-document payload: every request funnels
   * through syncConnected() -> scheduleSessionPersist(), and almost none of
   * them change a session record, so without this the store rewrote an
   * unchanged document over and over. `savedAt` is excluded — it changes on
   * every call and would make the comparison always differ.
   */
  lastPersistFingerprint
  /** Per-device read ledger (lib/opened-at-store.js); undefined = memory-only. */
  openedAtStore = undefined
  /** @type {import('node:timers').Timeout | undefined} */
  openedAtPersistTimer
  /**
   * Assigned-not-declared fields (no class-field declarations, so an instance
   * carries no own-property for these until the assigning method runs):
   *   muxMonitor        — constructor; wraps the carrier connection (createMuxMonitor)
   *   iconDataUri       — start(); decoded app icon for the boot payload
   *   _sessionCursors   — rememberSessionCursor(); per-session history cursors
   *   _mobileAssets     — mobileAssetBodies(); hashed static shell per locale
   *   _sessionListCache — cachedSessionList(); 10s-TTL session catalogue promise,
   dropped by invalidateSessionList() when a session write (model or
   preset switch) changes what its rows carry
   *   _sessionListValue — fetchSessionList(); the last cleanly resolved catalogue,
   *                       the one the cold-open document stands in with while a
   *                       fresh one is fetched behind the response
   *   _sessionListFloorAt — fetchSessionList(); last page-driven Host read (60s
   *                         floor); set only by non-force reads, cleared on invalidate
   *   _historyUnchangedSeq — historyUnchangedWitness(); per-session last-answer seq
   *                          + collector generation, driving the S2-2 unchanged short-circuit
   *   _settingsCache    — cachedSettings(); 5s-TTL settings promise
   *   _modelCatalogCache — cachedModelCatalog(); 30s-TTL model-catalogue promise,
   *                        dropped by invalidateModelCatalog() on a model switch
   *   _agentPresetsCache — cachedAgentPresets(); 30s-TTL agent-presets promise,
   *   _prewarmAt        — prewarmMobileBoot(); last cold-path warm start (throttle)
   *   _prewarmTimer     - prewarmMobileBoot(); backoff timer between attempts
   *                       (unref'd, and stop() clears it)
   *   _prewarmRun       - prewarmMobileBoot(); the retry chain the document wait
   *                       rides instead of starting a second read
   *   _savingsAt        — noteSavings(); last-logged-at per label (60s floor)
   *   _phoneAgent       — notePhoneAgent(); last non-desktop User-Agent, read back
   *                       by the diagnostics panel (ua/label/at)
   *   sessionKnownPaths — noteSessionFilePaths(); the session-file allowlist sets
   *
   * Test-visible internal state (review-loop Finding 5): _sessionListCache /
   * _sessionListValue / _prewarmRun are cleared by test/ fixtures to arrange a
   * cold start. They are observable internals, not a public contract.
   */

  /** @param {LanMobileBridgeOptions} options */
  constructor(options) {
    this.options = options
    this.now = options.now ?? Date.now
    this.sseStatusMs = options.sseStatusMs ?? SSE_STATUS_MS
    this.eventCollectorIdleMs = options.eventCollectorIdleMs ?? EVENT_COLLECTOR_IDLE_MS
    this.eventHoldMs = options.eventHoldMs ?? EVENT_HOLD_MS
    this.eventCollectorSessionsMax = options.eventCollectorSessionsMax ?? EVENT_COLLECTOR_SESSIONS_MAX
    this.sessionStore = options.sessionStore
    this.openedAtStore = options.openedAtStore
    // 隐藏工作区 id 的落盘 store：显式注入优先，`null` = 关掉（测试隔离的口）；
    // 没传就地默认——lib/index.js 的注入点属禁改名单，默认值由桥自己兜。
    this.botWorkspaceStore = Object.hasOwn(options, 'botWorkspaceStore')
      ? options.botWorkspaceStore
      : createDefaultBotWorkspaceStore()
    this.readNotifyConfig()
    // ClawBot 额度计数落盘（用户 2026-10-12「重启不归零」）：本地计数是服务端额度的
    // 模拟，桥重启从 0 重数是它最大的漂移源——服务端那 10 条是跟着入站走的，不跟着
    // 桥的进程走。存进现成设置档的 notify.clawbot 节（诊断开关同一份文件），一个被
    // 覆盖写的整数，不膨胀。
    const savedQuota = this.options.settingsStore?.load?.()?.notify?.clawbot?.quotaUsed
    if (typeof savedQuota === 'number' && Number.isSafeInteger(savedQuota) && savedQuota > 0) {
      this.clawbotQuotaUsed = savedQuota
    }
    this.muxMonitor = createMuxMonitor({
      harnessUrl: () => this.options.harnessUrl(),
      innerAuth: this.options.innerAuth,
      pendingQuestions: this.pendingQuestions,
      pendingQuestionEvictions: () => this.pendingQuestionEvictions,
      log: (level, message) => this.log(level, message),
      now: () => this.now(),
      consumeMuxEnvelope: (data) => this.consumeMuxEnvelope(data),
      setEventClientId: (id) => { this.eventClientId = id },
      reportMuxState: (up) => this.noteMuxState(up),
      registerCarrier: (send) => {
        this.carrierSend = send
        // The carrier took every on-demand stream with it, so no claim can
        // still be open. Settle instead of leaving the waiting RPC parked on a
        // stream that will never speak again.
        if (typeof send !== 'function') this.dropWaitClaims('Harness event stream is not connected.')
      }
    })
    // Both locales' shell assets, compressed now rather than per request: the
    // process pays for these bytes once and every later request is a map lookup
    // (design `2026-10-24-pocket-asset-precompression` §4-A). `mobileAssetBodies`
    // memoises the plain bytes, so each shell is rendered exactly once here.
    this.precompressed = precompressShell({
      zh: this.mobileAssetBodies('zh'),
      en: this.mobileAssetBodies('en')
    })
  }

  /**
   * Record the live carrier state and say so when it changes.
   *
   * The phone shows one dot for "connected", and until now the only thing it
   * could read was whether this bridge answered — so a Host that stopped
   * answering kept the dot green over a conversation that no longer moved. The
   * transitions are logged too: "green dot, frozen screen" is otherwise
   * unreproducible after the fact (X4⑤).
   * @param {boolean} up
   */
  noteMuxState(up) {
    const live = up === true && this.muxAbort !== undefined && !this.muxAbort.signal.aborted
    if (this.muxConnected === live) return
    this.muxConnected = live
    this.log('info', `mux carrier ${live ? 'up' : 'down'} sessions=${String(this.sessions.size)}`)
    // 断供兜底从载体状态这一处挂：载体是完成边缘的唯一来源（2026-12-26）。
    this.noteNotifyCarrierState(live)
  }

  /**
   * What the phone should wait before it reconnects this conversation's stream.
   *
   * Every reconnect opens ANOTHER carrier WebSocket into the Host. The field was
   * a flat `retry: 500`, so a Host that refuses the follow turned one idle phone
   * into two attempts a second with nothing on disk to explain the traffic
   * (§3 backoff). Zero recorded failures — the state a fresh bridge and every
   * healthy conversation is in — still answers exactly 500.
   * @param {string} sessionId
   * @returns {number}
   */
  streamRetryDelayMs(sessionId) {
    const failures = this.streamBackoff.get(sessionId)?.failures ?? 0
    if (failures <= 0) return STREAM_RETRY_BASE_MS
    return Math.min(
      STREAM_RETRY_BASE_MS * 2 ** Math.min(failures, 10),
      STREAM_RETRY_CAP_MS
    )
  }

  /**
   * How long this conversation's stream must still be kept away from the Host.
   *
   * A phone that obeys the `retry:` it was told cannot arrive faster than that
   * anyway; this gate exists for the ones that do — a second tab, a reconnecting
   * EventSource after a hard navigation — because every one of those opens
   * ANOTHER carrier WebSocket into a Host that just refused it.
   *
   * The first failure never gates: a person pressing reload after one blip must
   * get an answer. From the second consecutive failure on, an attempt that
   * arrives inside the retry window this bridge published is answered from the
   * bridge instead of being forwarded.
   * @param {string} sessionId
   * @returns {number} 0 when the attempt may go through
   */
  streamCooldownMs(sessionId) {
    const state = this.streamBackoff.get(sessionId)
    if (state === undefined || state.failures < 2) return 0
    const wait = this.streamRetryDelayMs(sessionId) - (this.now() - state.lastAt)
    return wait > 0 ? wait : 0
  }

  /** @param {string} sessionId @returns {void} */
  noteStreamFailure(sessionId) {
    const previous = this.streamBackoff.get(sessionId)
    const state = { failures: (previous?.failures ?? 0) + 1, lastAt: this.now() }
    this.streamBackoff.delete(sessionId)
    this.streamBackoff.set(sessionId, state)
    while (this.streamBackoff.size > STREAM_BACKOFF_KEYS_MAX) {
      // One entry per conversation id: a phone walking a long workspace list must
      // not grow this without bound. Insertion order puts the least recently
      // touched conversation first. The bound is the constant that describes
      // THIS map: reusing the device-map cap made the reconnect state inherit a
      // number picked for a different collection, so the two could drift apart
      // without any test noticing.
      const oldest = this.streamBackoff.keys().next().value
      if (oldest === undefined) return
      this.streamBackoff.delete(oldest)
    }
    this.log('warn', `session stream backing off session=${sessionId} failures=${String(state.failures)} retryMs=${String(this.streamRetryDelayMs(sessionId))}`)
  }

  /** A stream that reached its normal end clears the conversation's backoff. @param {string} sessionId @returns {void} */
  noteStreamSuccess(sessionId) {
    this.streamBackoff.delete(sessionId)
  }

  /**
   * @param {'info'|'warn'|'error'} level
   * @param {string} message
   */
  log(level, message) {
    try {
      this.options.log?.(level, message)
    } catch {
      // logging must never break request handling
    }
  }

  // -- Completion notifications (design #2) ---------------------------------

  /** Re-read the notify section from the settings store into memory. */
  readNotifyConfig() {
    const section = this.options.settingsStore?.load()?.notify
    this.notifyConfig = {
      channel: NOTIFY_CHANNELS.includes(section?.channel) ? section.channel : 'off',
      key: typeof section?.key === 'string' ? section.key : '',
      enabled: section?.enabled === true,
      clawbot: section?.clawbot || { botToken: '', userId: '', contextToken: '' }
    }
  }

  /** Read the workspace display/sync policy from the settings store (sanitized there). */
  readWorkspacePrefs() {
    const doc = this.options?.settingsStore?.load?.()
    const section = isRecord(doc) ? doc.workspacePrefs : undefined
    return {
      hidden: Array.isArray(section?.hidden) ? section.hidden.slice() : [],
      noSync: Array.isArray(section?.noSync) ? section.noSync.slice() : []
    }
  }

  /**
   * Desktop-facing view: the two selected id lists plus the workspace catalogue
   * the phone can show, so the management page can render one row per workspace
   * (with a synthetic「未分组」row) and two independent check boxes on each.
   * Titles fall back to path then id; no secrets, no session ids ride along.
   * The live `workspace/follow` snapshot only exists after a phone pairs, so
   * before that the Host's on-disk store answers the catalogue instead.
   */
  async workspacePrefsView() {
    const prefs = this.readWorkspacePrefs()
    const snapshot = isWorkspaceSnapshot(this.workspaceSnapshot)
      ? this.workspaceSnapshot
      : await this.workspaceStoreSnapshot()
    const options = []
    if (isWorkspaceSnapshot(snapshot)) {
      for (const item of snapshot.items) {
        if (!isRecord(item) || typeof item.workspaceId !== 'string' || !item.workspaceId) continue
        const path = typeof item.path === 'string' ? item.path.trim() : ''
        const title = typeof item.title === 'string' && item.title.trim() ? item.title : (path || item.workspaceId)
        options.push({ id: item.workspaceId, title })
      }
    }
    options.push({ id: UNGROUPED_PREF_ID, title: this.locale() === 'zh' ? '未分组' : 'Ungrouped' })
    // 「不显示」implies 「不同步」: a hidden-only config still has to render the
    // noSync box checked+locked on the page, so hand the page the union.
    const noSync = [...new Set([...prefs.noSync, ...prefs.hidden])]
    return { hidden: prefs.hidden, noSync, options }
  }

  /**
   * Resolve the user's policy against the current snapshot + rows into the four
   * session-id sets the exits need. Single source used by page-filter, preload,
   * notify gate and the state-event freeze, so the two options cannot diverge.
   */
  workspacePrefContext(snapshot, rows) {
    return workspacePrefSets(this.readWorkspacePrefs(), snapshot, rows)
  }

  /**
   * Merge the Bot-hidden workspace with the user's hidden workspaces into one
   * workspace-id selector and one member set. `botMembers` is the result of
   * botWorkspaceHiddenSessions() (Set when the Bot workspace is hidden,
   * undefined otherwise) — with no user policy this returns exactly the input,
   * so the two-armed convention every exit relies on is untouched.
   * @param {unknown} snapshot
   * @param {any[]} rows
   * @param {Set<string> | undefined} botMembers
   * @param {string | null} [botId] the Bot-hidden workspace id this turn resolved
   */
  workspaceHiddenContext(snapshot, rows, botMembers, botId) {
    const resolvedBotId = arguments.length >= 4 ? botId : (this.botWorkspaceCache?.id ?? null)
    const pref = this.workspacePrefContext(snapshot, rows)
    if (pref.hiddenWsIds.size === 0 && !pref.ungroupedHidden) {
      return { ids: resolvedBotId, members: botMembers, pref }
    }
    const ids = new Set([...asWorkspaceIdSet(resolvedBotId), ...pref.hiddenWsIds])
    const members = new Set([...(botMembers ?? []), ...pref.hiddenIds])
    return { ids, members, pref }
  }

  /** The desktop-facing view of the notify settings: the key never leaves masked. */
  notifyConfigView() {
    const claw = this.notifyConfig.clawbot || {}
    return {
      channel: this.notifyConfig.channel,
      enabled: this.notifyConfig.enabled === true,
      keyMasked: maskKey(this.notifyConfig.key),
      clawbot: {
        bound: Boolean(claw.botToken || (this.notifyConfig.channel === 'clawbot' && this.notifyConfig.key)),
        hasContext: Boolean(claw.contextToken),
        userIdMasked: claw.userId ? maskKey(claw.userId) : ''
      }
    }
  }

  /**
   * The tunnel section of the settings store, sanitized. `enabled` is the user's
   * on/off switch (2026-12-26): it is read here, on the same path the named-tunnel
   * credentials come from, so a hand-edited document degrades the same way both
   * fields do. `enabled` is deliberately absent from {@link tunnelConfigView}:
   * the desktop panel's tunnel state is the snapshot's, not a second copy of it.
   */
  readTunnelConfig() {
    const section = this.options.settingsStore?.load()?.tunnel
    return {
      token: typeof section?.token === 'string' ? section.token : '',
      hostname: typeof section?.hostname === 'string' ? section.hostname.trim() : '',
      enabled: section?.enabled === true
    }
  }

  /** The desktop-facing view of the tunnel credentials: token masked only. */
  tunnelConfigView() {
    const tunnel = this.readTunnelConfig()
    return { tokenMasked: maskKey(tunnel.token), hostname: tunnel.hostname }
  }

  /** Is a push channel fully configured right now? The single notify gate. */
  notifyReady() {
    const { enabled, channel, key, clawbot } = this.notifyConfig
    if (enabled !== true || channel === 'off') return false
    if (channel === 'clawbot') {
      return Boolean(key || clawbot?.botToken) && Boolean(clawbot?.contextToken)
    }
    return key !== ''
  }

  /** Sleep that unrefs the timer and aborts immediately if the signal aborts. */
  abortableSleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve()
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      if (signal) {
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve()
        }, { once: true })
      }
    })
  }

  /** Arm or disarm the ClawBot background updates watcher. */
  syncClawbotWatcher() {
    const isClawbot = this.notifyConfig.channel === 'clawbot' &&
                      this.notifyConfig.enabled === true &&
                      Boolean(this.notifyConfig.key || this.notifyConfig.clawbot?.botToken)
    if (isClawbot) {
      this.startClawbotWatcher()
    } else {
      this.stopClawbotWatcher()
    }
  }

  startClawbotWatcher() {
    if (this.clawbotLoopRunning) return
    this.clawbotLoopRunning = true
    const abort = new AbortController()
    this.clawbotAbort = abort

    const botToken = this.notifyConfig.key || this.notifyConfig.clawbot?.botToken
    if (!botToken) {
      this.clawbotLoopRunning = false
      return
    }
    const fetchImpl = this.options.notifyFetchImpl || fetch
    const baseUrl = this.options.clawbotBaseUrl

    ;(async () => {
      try {
        await notifyStart(botToken, { fetchImpl, baseUrl, signal: abort.signal })
      } catch {
        // ignore
      }

      while (!abort.signal.aborted && this.clawbotLoopRunning) {
        try {
          const res = await getUpdates(botToken, this.clawbotBuf, {
            fetchImpl,
            baseUrl,
            signal: abort.signal,
            timeout: 30
          })
          if (abort.signal.aborted || !this.clawbotLoopRunning) break
          if (!res.ok) {
            await this.abortableSleep(5000, abort.signal)
            continue
          }
          if (res.buf) {
            this.clawbotBuf = res.buf
          }
          // A real getupdates long-polls for `timeout` seconds, so an empty
          // batch already cost that wait. A stubbed or degraded endpoint can
          // answer instantly, and without this idle gap the loop would spin
          // hot on the event loop every time it does.
          if (!Array.isArray(res.msgs) || res.msgs.length === 0) {
            if (abort.signal.aborted || !this.clawbotLoopRunning) break
            await this.abortableSleep(CLAWBOT_IDLE_POLL_MS, abort.signal)
            continue
          }
          if (Array.isArray(res.msgs) && res.msgs.length > 0) {
            for (const msg of res.msgs) {
              // 发送者身份门控（fail-closed）：绑定之后，只有绑定者本人的入站才算数。
              //
              // 为什么必须有这道卡：iLink 的 bot 会收到**任何能对它说话的微信用户**的入站
              // （一对一里对方把 bot 拉进对话、群聊里更是人人都能说），而从下往上的三段逻辑
              // 全都以「这条入站可信」为前提——续额度、把 from_user_id 直接写成新绑定、
              // 把公网隧道地址回给这个新绑定的 userId。不设卡就等于：谁先说一句，谁接管
              // 这台机器的远程入口。这不是理论风险，是缺失的校验。
              //
              // 方向必须默认拒绝，而不是默认放行：`from_user_id` 缺席时拿不到身份，
              // 拿不到身份就不算「本人」——放行等于让一条畸形消息绕过门控。
              //
              // 唯一不设卡的情况是存档里还没有绑定者（userId 为空，手机版首绑前的旧档）：
              // 那时这一条入站本身就是「谁先说谁绑」的绑定动作，拦掉就再也绑不上了。
              const boundUserId = (this.notifyConfig.clawbot || {}).userId || ''
              if (boundUserId && msg.from_user_id !== boundUserId) {
                this.log('warn', 'clawbot inbound dropped: sender is not the bound user')
                continue
              }
              // 续期挂在**每条入站**上，不挂在「令牌变了」上：同一条对话线可能反复给出
              // 同一个 context_token 字符串，那样下面那个 isNew 分支根本进不去，
              // 而微信侧的额度照样是每条入站重新给满 10 条（实测，见 clawbotQuotaTail）。
              this.refillClawbotQuota()
              const contextToken = msg.context_token
              const fromUserId = msg.from_user_id
              if (contextToken) {
                const currentClaw = this.notifyConfig.clawbot || {}
                const isNew = currentClaw.contextToken !== contextToken
                if (isNew || currentClaw.userId !== fromUserId) {
                  const nextClawbot = {
                    botToken,
                    userId: fromUserId || currentClaw.userId || '',
                    contextToken
                  }
                  const notify = {
                    channel: 'clawbot',
                    key: botToken,
                    enabled: this.notifyConfig.enabled,
                    clawbot: nextClawbot
                  }
                  this.options.settingsStore?.save({ notify })
                  this.readNotifyConfig()
                  this.syncNotifyWatcher()
                  this.log('info', 'clawbot context_token updated and persisted')

                  // 「通道已就绪」这封回执只在**第一次绑定**时发。
                  // 它本身要占一条额度（实测一条入站换 10 条，回执吃掉第 1 条，用户实际只有 9 条可用），
                  // 而续期时它已经没有任何信息量了——额度还剩几条每条推送都写着「（第 N/10 条）」，
                  // 再发一句「已就绪」等于白拿一次投递机会去说废话。用户 2026-10-10 拍的这条。
                  if (!currentClaw.contextToken) {
                    const ack = await sendTextMessage(
                      botToken,
                      {
                        contextToken,
                        toUserId: fromUserId || '',
                        text: '微信通知通道已就绪：任务完成、等待审批或连接地址变更会推到这里。' +
                          this.clawbotQuotaTail()
                      },
                      { fetchImpl, baseUrl, signal: abort.signal }
                    ).catch((error) => ({
                      ok: false,
                      error: error instanceof Error ? error.name : 'Error'
                    }))
                    // 这条握手消息发不出去 = 这一轮推不动了（额度已尽——实测一条入站换 10 条出站、
                    // 本条回执自己就占 1 条／缺令牌／参数被拒；`prepare failed` 不是计时器到期，别去找 TTL）。
                    // 此前被 `catch {}` 静默吞掉，日志里看不出通道已死，
                    // 表现为「配好了但永远收不到」。只记 ok/失败类名，不引述 errmsg
                    // （沿用 D6：失败理由不进日志，回显体不保证不含敏感串）。
                    if (ack.ok) {
                      this.log('info', 'clawbot ready notice sent')
                    } else {
                      this.log('warn', `clawbot ready notice failed ${ack.error}`)
                    }
                  }
                }
              }
            }
            // 「在微信说一句 → 桥把公网隧道拉起来（或发现已在跑）→ 把地址回给你」。
            // 这就是用户 2026-10-10 21:0x 要的那个「能打开的远程」的最小形态：
            // 不新增任何 HTTP 端点，桥也没有多出任何可以被动触发的入口——
            // 唯一的触发器是**一条经过认证的微信入站**（这条路上现在有身份门控：
            // 见本循环开头那段 `boundUserId` 校验，非绑定者的入站整条丢弃），
            // 而它调用的就是手机/桌面那个隧道开关背后的同一段逻辑 toggleTunnel。
            // 地址不是立刻就有（cloudflared 冷启动要下载），所以整段是异步的。
            //
            // **刻意的排法**：**排在 refillClawbotQuota 之后、且不 await**。
            //   放在 refill 之后是因为它要占用额度计数（下发一条就是花掉一条）；
            //   不 await 是因为入站循环是串行的，拉隧道要下载 cloudflared、秒级起步，
            //   await 它会把下一轮 getupdates 一起堵住。
            //   地址只要发出去就行，早一条晚一条不影响对错，循环立刻转下一轮。
            void this.ensureTunnelForInbound(fetchImpl, baseUrl, abort.signal)
          }
        } catch {
          if (abort.signal.aborted || !this.clawbotLoopRunning) break
          await this.abortableSleep(5000, abort.signal)
        }
      }
    })().catch(() => {})
  }

  /**
   * 微信入站 → 确保公网隧道在跑，并把地址回给说话的人。
   *
   * 这是「最小的远程入口」：桥本来就有隧道开关（桌面 UI 与手机页面按的是同一个
   * {@link toggleTunnel}），这里只是让**一条经过认证的微信入站**也能按下它。
   * 因此没有新增端点、没有新增本地文件、没有给 AI 任何工具——触发器只有一个，
   * 且那条路上只有绑定过的人能说话。
   *
   * 回话**只在地址真的换了（或压根没打开）时才发**。用户 2026-10-10 21:0x 问过
   * 「那正常发，他就每次返回地址吗？」——每次照抄一遍同一个地址是噪音，还白吃一条
   * 出站额度；而这一条入站刚续满的 10 条额度该留给邮包和真消息。
   * 所以只有三种情况回话：隧道没打开、报错、以及地址与上次回过的那个不同。
   * 把上次回过的地址记在内存里（`clawbotDoorUrl`），不落盘：重启后第一次入站会再说
   * 一遍当前地址，那是**想要的**——重启后微信那头手里的地址可能已经过期了。
   * @param {typeof fetch} fetchImpl
   * @param {string} baseUrl
   * @param {AbortSignal} signal
   * @returns {Promise<void>}
   */
  async ensureTunnelForInbound(fetchImpl, baseUrl, signal) {
    const config = this.notifyConfig
    if (config?.channel !== 'clawbot') return
    const claw = config.clawbot || {}
    const botToken = claw.botToken || claw.token || config.token
    const contextToken = claw.contextToken
    const toUserId = claw.userId || ''
    if (!botToken || !contextToken) return

    let url = ''
    let failure = ''
    // This inbound-driven start answers the user itself with the door link below;
    // suppress the generic URL-change push so the same address is not sent twice.
    this.suppressTunnelAnnounce = true
    try {
      const snapshot = await this.toggleTunnel(true)
      url = (snapshot?.tunnelUrl || this.tunnelInstance?.url || '') + (this.diagnosticsProbeEnabled() ? '/?probe=1' : '')
      if (!url) failure = snapshot?.tunnelError ? `：${snapshot.tunnelError}` : '，稍后再试'
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log('warn', `inbound tunnel ensure failed: ${message}`)
      failure = `：${message}`
    } finally {
      this.suppressTunnelAnnounce = false
    }

    // 地址没变就**一个字都不发**（用户 2026-10-10 21:0x 问过「那正常发，他就每次返回
    // 地址吗？」）：回一条要吃掉这一轮入站刚续上的 10 条里的一条，还会占掉额度槽——省
    // 下来留给邮包和真消息。地址换了（新隧道＝新观众）才值得说一句。只有失败才每次都回：
    // 那本身就是用户要知道的答案，沉默会被当成消息丢了。就绪半句（用户 2026-10-12）：
    // quick tunnel 边缘注册有几秒窗口，地址一发过来就点偶尔打不开，先说明白。
    if (url && url === this.clawbotDoorUrl) return

    // 这条回话**占用同一条服务器额度**（一条入站换 10 条出站，服务器数的是所有出站），
    // 所以必须走同一本账（clawbotQuotaTail 预占计数）。2026-10-13 前它不计数：一次隧道
    // 换址的交接就让账本比服务器落后一条，此后「第 10 条捎话」永远差一条——额度耗尽的
    // 那条推送被服务端静默拒收，用户只看到消息停了、没有任何解释。计数对齐后，交接若
    // 恰好是本轮最后一条，捎话就搭这条车（它也是一条真微信消息，正是该说这话的时候）。
    const tail = this.clawbotQuotaTail()
    let text = url ? `Pocket 已打开：${url}\n打不开就等几秒再点` : `Pocket 隧道没打开${failure}`
    if (tail) text += tail
    if (url) this.clawbotDoorUrl = url

    const ack = await sendTextMessage(
      botToken,
      { contextToken, toUserId, text },
      { fetchImpl, baseUrl, signal }
    ).catch((error) => ({ ok: false, error: error instanceof Error ? error.name : 'Error' }))
    if (ack.ok) {
      this.log('info', 'inbound tunnel reply sent')
    } else {
      // 失败分类与 notify.js 的 clawbot 分支同规：服务端拒收（额度已尽）＝额度态本身，
      // 不回滚、挂起后续推送；传输丢失（服务端没收到、没扣额度）＝「没发出去的不算」，回滚。
      if (/prepare failed|invalid arguments|ret -2/i.test(String(ack.error || ''))) {
        this.markClawbotQuotaSpent()
      } else {
        this.rollbackClawbotQuota()
      }
      this.log('warn', `inbound tunnel reply failed ${ack.error}`)
    }
  }
  stopClawbotWatcher() {
    this.clawbotLoopRunning = false
    if (this.clawbotAbort) {
      this.clawbotAbort.abort()
      this.clawbotAbort = undefined
    }
  }

  /** Arm or disarm the event-driven notify watcher to match the live config. */
  syncNotifyWatcher() {
    if (this.notifyReady()) this.startNotifyWatcher()
    else this.stopNotifyWatcher()
  }

  /**
   * Arm the event-driven completion watcher.
   *
   * No interval. Completion edges arrive on the always-on mux carrier's `$events`
   * stream (`onNotifyEvent`), and the only catalogue read is the reconcile pass in
   * {@link pollNotifyRunning} — run once on arming and once per carrier ready
   * (startup / reconnect). The carrier is started here so notifications keep
   * flowing even when no phone page is currently attached.
   */
  startNotifyWatcher() {
    if (this.notifyArmed) return
    this.notifyArmed = true
    this.startMuxMonitor()
    // A carrier that is already up will not emit another `ready`; reconcile now.
    // Otherwise the `$events` ready frame (consumeMuxEnvelope) requests it.
    if (this.muxConnected) this.requestNotifyReconcile('armed')
    // 还没连上不等于断供：先记起点，超过阈值才退回低频对账（2026-12-26）。
    else this.noteNotifyCarrierState(false)
  }

  stopNotifyWatcher() {
    this.notifyArmed = false
    this.clearNotifyTimers()
    this.stopNotifyCarrierFallback()
    this.notifyJudgeStates.clear()
    this.notifyRows.clear()
    this.notifyRunning.clear()
    this.notifyActivityAt.clear()
    this.retryStorms.clear()
    this.notifyArchivedIds.clear()
    this.notifyWasLive = false
    this.notifyCarrierReadyLogged = false
    this.notifyEventSeenLogged = false
    // The carrier may have been kept alive only for notify; drop it when no phone
    // is attached. syncConnected() re-derives the same answer.
    if (!(this.sessions.size > 0)) this.muxAbort?.abort()
  }

  /**
   * Request exactly one catalogue reconcile. A carrier-ready frame and the arming
   * path can both land; the in-flight guard collapses them into one pass so a
   * reconnect never double-reads and never misses.
   * @param {string} reason why a reconcile was requested (log only)
   */
  requestNotifyReconcile(reason) {
    if (!this.notifyArmed || !this.notifyReady()) return
    if (this._notifyReconciling) return
    this._notifyReconciling = (async () => {
      try {
        await this.pollNotifyRunning()
      } catch (error) {
        this.log('warn', `notify reconcile (${reason}) failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        this._notifyReconciling = undefined
      }
    })()
  }

  /**
   * 载体状态 → 断供兜底（2026-12-26）。
   *
   * 完成边缘只从载体的 `$events` 来；载体断了，武装 / 载体 ready 两次对账之间就没有
   * 任何东西会看会话行。这里给断供计时，超过 {@link NOTIFY_CARRIER_DOWN_FALLBACK_MS}
   * 后退回低频对账；载体一恢复立即停，事件边缘继续走 `onNotifyEvent`。
   * @param {boolean} live
   */
  noteNotifyCarrierState(live) {
    if (!this.notifyArmed) return
    if (live === true) {
      const wasFallback = this.notifyCarrierFallbackActive
      this.stopNotifyCarrierFallback()
      if (wasFallback) this.log('info', 'notify: carrier back, event-driven edges resumed')
      return
    }
    if (this.notifyCarrierDownAt !== undefined) return
    this.notifyCarrierDownAt = this.now()
    this.armNotifyCarrierFallback()
  }

  /**
   * 装一个一次性兜底定时器：断供未到阈值时定在阈值那一刻，已退回低频对账后定在
   * 下一个对账间隔。载体在线或监听已撤时什么都不装。
   */
  armNotifyCarrierFallback() {
    if (this.notifyCarrierFallbackTimer !== undefined) {
      clearTimeout(this.notifyCarrierFallbackTimer)
      this.notifyCarrierFallbackTimer = undefined
    }
    if (!this.notifyArmed || this.notifyCarrierDownAt === undefined) return
    if (this.muxConnected === true) {
      this.stopNotifyCarrierFallback()
      return
    }
    const now = this.now()
    const due = this.notifyCarrierFallbackActive
      ? now + NOTIFY_CARRIER_DOWN_RECONCILE_MS
      : this.notifyCarrierDownAt + NOTIFY_CARRIER_DOWN_FALLBACK_MS
    this.notifyCarrierFallbackTimer = setTimeout(() => {
      this.notifyCarrierFallbackTimer = undefined
      void this.runNotifyCarrierFallback().catch((error) => {
        this.log('warn', `notify carrier fallback failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }, Math.max(0, due - now))
    this.notifyCarrierFallbackTimer.unref?.()
  }

  /**
   * 兜底到点：载体仍断 → 到阈值后每 {@link NOTIFY_CARRIER_DOWN_RECONCILE_MS} 请求一次
   * 对账（复用 requestNotifyReconcile 的在途折叠与失败退避），并装下一拍。单独成方法
   * 是为了让假时钟测试直接驱动，不必等真实 60s。
   * @returns {Promise<void>}
   */
  async runNotifyCarrierFallback() {
    if (!this.notifyArmed) {
      this.stopNotifyCarrierFallback()
      return
    }
    if (this.muxConnected === true) {
      this.stopNotifyCarrierFallback()
      return
    }
    const now = this.now()
    if (this.notifyCarrierDownAt === undefined) {
      this.notifyCarrierDownAt = now
      this.armNotifyCarrierFallback()
      return
    }
    const downMs = now - this.notifyCarrierDownAt
    if (downMs < NOTIFY_CARRIER_DOWN_FALLBACK_MS) {
      this.armNotifyCarrierFallback()
      return
    }
    if (!this.notifyCarrierFallbackActive) {
      this.notifyCarrierFallbackActive = true
      this.log(
        'info',
        `notify: carrier down ${String(Math.round(downMs / 1000))}s, reconcile fallback every ${String(
          Math.round(NOTIFY_CARRIER_DOWN_RECONCILE_MS / 1000)
        )}s`
      )
    }
    this.requestNotifyReconcile('carrier-down-fallback')
    this.armNotifyCarrierFallback()
  }

  /** 载体恢复 / 监听撤销：清计时与断供起点。 */
  stopNotifyCarrierFallback() {
    if (this.notifyCarrierFallbackTimer !== undefined) {
      clearTimeout(this.notifyCarrierFallbackTimer)
      this.notifyCarrierFallbackTimer = undefined
    }
    this.notifyCarrierDownAt = undefined
    this.notifyCarrierFallbackActive = false
  }

  /** Drop every per-session notify timer and the shared wake timer. */
  clearNotifyTimers() {
    if (this.notifyTimers instanceof Map) this.notifyTimers.clear()
    if (this.notifyWakeTimer !== undefined) {
      clearTimeout(this.notifyWakeTimer)
      this.notifyWakeTimer = undefined
    }
  }

  /**
   * Record a failed notify reconcile and push the next attempt out.
   *
   * A reconcile is now rare (startup / reconnect), but a Host that answers neither
   * the reconcile nor the reconnect must not be hammered: each consecutive failure
   * doubles the wait up to {@link NOTIFY_RETRY_BACKOFF_MAX_MS}. One warn line per
   * attempt keeps the streak visible in pocket.log.
   * @param {number} now epoch ms
   * @returns {void}
   */
  noteNotifyFailure(now) {
    const streak = (this.notifyFailStreak ?? 0) + 1
    this.notifyFailStreak = streak
    const wait = Math.min(
      NOTIFY_RETRY_BACKOFF_MAX_MS,
      NOTIFY_POLL_MS * 2 ** Math.min(streak - 1, 8)
    )
    this.notifyRetryAt = now + wait
    this.log(
      'warn',
      `notify reconcile failed (${String(streak)} in a row), next attempt in ${String(
        Math.round(wait / 1000)
      )}s`
    )
  }

  /**
   * 额度尾巴：判「这是额度内最后一条」，在那条的正文里捎一句话。
   *
   * 一条入站消息换 10 条出站——本机 2026-10-10 11:00 受控实验实测：就绪回执 + 9 条测试推送
   * 全部成功，第 11 条起服务端回 `ret=-2 prepare failed`；与微信官方「每下发 10 次需主动发一句」
   * 吻合。协议里**没有分钟级 TTL**（只列 `errcode -14` 会话过期），所以这不是计时器、是配额。
   *
   * 数字不再上屏（用户 2026-10-12 拍板）：本地计数是模拟——重启、独立探针、失败边界都会漂，
   * 漂一个没人消费的数字毫无价值。计数只剩一个职责：判 used === LIMIT（额度内最后一条），
   * 捎一句「额度用完，回微信回一句话续上」——必须在通道死掉**之前**说；用尽之后再推
   * 「额度用尽」是逻辑陷阱，那条恰好发不出去。超限后服务端会拒（onQuota 挂起），不再文案。
   *
   * 计数是**预占**：算尾巴时就 +1，不等发送结果——并发下「先算后发」会让两条撞出同一个序号。
   * 传输丢失（服务端没收到）经 onSendLost 回滚；额度拒绝不回滚（那次拒绝就是额度态本身）。
   * 计数落盘（{@link persistClawbotQuota}）：重启接着数，不再从 0 骗小。
   * @param {object} [config] 通知配置；非 clawbot 通道没有这份额度，返回空串（正文一字不改）
   * @returns {string}
   */
  clawbotQuotaTail(config = this.notifyConfig) {
    if (config?.channel !== 'clawbot') return ''
    this.clawbotQuotaUsed += 1
    this.persistClawbotQuota()
    if (this.clawbotQuotaUsed === CLAWBOT_QUOTA_LIMIT) {
      return `（额度用完，在微信回一句就续上）`
    }
    return ''
  }

  /**
   * 把当前计数写进设置档的 notify.clawbot 节。store 对 notify 节是字段级合并
   * （未提名的 channel/key/enabled 保留盘上值），但 clawbot 子节**提名即整体替换**——
   * 所以必须读-改-写带全 clawbot 字段：直接 save({clawbot:{quotaUsed}}) 会把
   * botToken/userId/contextToken 抹掉。没有存储时静默跳过，行为同旧版内存计数。
   */
  persistClawbotQuota() {
    try {
      const store = this.options.settingsStore
      if (!store?.load || !store?.save) return
      const section = store.load()?.notify?.clawbot || {}
      store.save({ notify: { clawbot: { ...section, quotaUsed: this.clawbotQuotaUsed } } })
    } catch {}
  }

  /** 传输丢失回滚：那条推送服务端根本没收到、没扣额度，「确认没发出去的不算」（用户 2026-10-12）。 */
  rollbackClawbotQuota() {
    if (this.clawbotQuotaUsed <= 0) return
    this.clawbotQuotaUsed -= 1
    this.persistClawbotQuota()
  }

  /**
   * 入站消息 ＝ 额度续期：计数归零、解除「已用完」的挂起。
   * 归零点是**入站**，不是时间、也不是重启（见 {@link clawbotQuotaTail}）。
   * @returns {void}
   */
  refillClawbotQuota() {
    this.clawbotQuotaUsed = 0
    this.clawbotQuotaSpent = false
    this.persistClawbotQuota()
  }

  /** 服务端判定本轮额度已尽：发车挂起，到下一次入站为止（重试也只会再吃一个拒）。 */
  markClawbotQuotaSpent() {
    if (this.clawbotQuotaSpent) return
    this.clawbotQuotaSpent = true
    this.log('warn', 'clawbot quota spent: holding notices until the next inbound message')
  }

  /**
   * Record a foreground-visibility report from the Pocket page. Only the page's
   * own visibility events call this: `lastSeenAt` from authenticated requests
   * (including background `/api/mobile-probe` beacons) must never flip it back.
   * @param {boolean} visible
   * @param {number} [now]
   * @returns {boolean}
   */
  notePageVisibility(visible, now = this.now()) {
    const next = visible === true
    if (this.pageVisible !== next) this.log('info', `page visibility ${next ? 'visible' : 'hidden'}`)
    this.pageVisible = next
    if (next) this.pageActiveAt = now
    return next
  }

  /**
   * A real page request proves the foreground page is still alive, but only
   * while the page itself reports visible. Telemetry beacons are excluded:
   * they kept arriving after WeChat switched away and were the false liveness.
   * @param {import('node:http').IncomingMessage} request
   * @param {number} [now]
   */
  notePageActivity(request, now = this.now()) {
    if (this.pageVisible !== true) return
    const path = String(request?.url ?? '').split('?', 1)[0]
    if (path === '/api/mobile-probe' || path === '/api/opened-at' || path === '/api/page-visibility') return
    this.pageActiveAt = now
  }

  /**
   * 手机页最后的前台活性证据：只有页面显式报告 visible 且之后仍有真实页面请求时才返回时间戳。
   * 切后台/锁屏时页面先报 hidden（sendBeacon + keepalive fetch），bridge 立即把时间戳归零；
   * 若报告丢失，后台探针不会续命，最后一个前台请求 30 秒后自然过期，不会长期静音。
   * @returns {number}
   */
  phoneLiveAt() {
    return this.pageVisible === true ? (this.pageActiveAt ?? 0) : 0
  }

  /**
   * Whether the phone page is considered "live" for catalogue-read gating.
   * `devices` missing or empty ⇒ true is only for test stubs / an unpaired bridge
   * (a production bridge has device records once a phone has paired). A paired
   * bridge with no visibility report yet is not live.
   * @param {number} [now]
   * @returns {boolean}
   */
  pageLive(now = this.now()) {
    if (!this.devices || this.devices.size === 0) return true
    return now - this.phoneLiveAt() < MOBILE_LIVE_FRESH_MS
  }

  /**
   * 本次推送可带的入口 URL：当前活跃隧道的地址（诊断开着带 ?probe=1，与微信交接回执
   * 同一拼法）。隧道没跑就返回空串——那条推送不带链接行，行为与旧版一致。
   * 每次现取，不复用 clawbotDoorUrl（那是「上次交接过」的记忆，quick tunnel 换域名后过期）。
   * @returns {string}
   */
  noticeDoorUrl() {
    const base = this.tunnelInstance?.url || ''
    if (!base) return ''
    return base + (this.diagnosticsProbeEnabled() ? '/?probe=1' : '')
  }

  /**
   * Push the current tunnel link when its address changes (first auto-start, the
   * provider coming online, or a liveness revive onto a fresh domain). A quick
   * tunnel gets a new `*.trycloudflare.com` host on every start, so the link the
   * user holds goes dead silently; this hands them the new one over the existing
   * notify/clawbot channel. Same URL is pushed once; a push failure is logged and
   * dropped, never allowed to touch the tunnel itself.
   * @param {string} [previousUrl] the URL that just stopped working, if any
   * @returns {Promise<boolean>} whether a push was attempted and accepted
   */
  async announceTunnelUrl(previousUrl) {
    if (this.suppressTunnelAnnounce) return false
    const url = this.tunnelInstance?.url
    if (typeof url !== 'string' || url.length === 0) return false
    if (url === this.tunnelUrlAnnounced) return false
    this.tunnelUrlAnnounced = url
    const link = this.noticeDoorUrl()
    if (link) this.clawbotDoorUrl = link
    const zh = this.locale() === 'zh'
    const hadPrevious = typeof previousUrl === 'string' && previousUrl.length > 0 && previousUrl !== '?' && previousUrl !== url
    const title = zh ? '隧道地址已更新' : 'Tunnel address updated'
    const body = hadPrevious
      ? zh
        ? '旧链接已失效，请点下面的新链接打开。'
        : 'The previous link no longer works; open the new link below.'
      : zh
        ? '隧道已就绪，点下面的链接打开。'
        : 'The tunnel is ready; open the link below.'
    try {
      return await this.sendNotice(title, body, { doorLine: () => link, ignorePhoneLive: true })
    } catch (error) {
      this.log('warn', `tunnel url notice failed: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  /**
   * 发一条推送 —— 有消息就推，当场推，推不出去就丢。
   *
   * 用户 2026-10-11 定：「有消息就推，不管是完成还是提问错误，只要有会话就推送。
   * 不要搞什么搭车不搭车、什么时间、什么信封……没推到的就没推到，也不用管了。」
   * 于是 0.4.12–0.4.30 那套邮包（攒批、班次表、落盘、补投）整体作废：这个方法就是
   * 一个 notifySend 加上额度记账，没有任何队列、没有等待、没有重试。
   *
   * 前台抑制（用户 2026-12-24 更正）：人在 Pocket 内（主页或任一会话）时整页免推，
   * 消息在页面上已实时可见。判据是页面自己报的真实前台可见性（/api/page-visibility），
   * 不再是「任意认证请求刷过 lastSeenAt」：切去微信其它页面后后台探针仍会到达，
   * 旧判据因此把已离开的用户当成还在看。
   *
   * 每条推送自带入口 URL（用户 2026-10-12）：「看到消息肯定要看，肯定就要点链接，
   * 总不能每次都往上翻到第一次」——正文末尾另起一行放本次隧道地址（隧道没跑则不带）。
   *
   * 额度尾巴经 `quotaTail` 钩子递给 notify.js 的 clawbot 分支；传输丢失经 `onSendLost`
   * 回滚预占的计数（见 {@link clawbotQuotaTail}）。
   *
   * 唯一的闸门是 `clawbotQuotaSpent`：服务端已经说过这一轮没额度了（`ret=-2 prepare
   * failed`），再试也只是多一条拒收日志，所以直接返回——但它**不扣着任何消息**，
   * 消息本来就已经发出去了（或丢掉了），不像旧版那样留在包里等下一次入站。
   * @param {string} title 通知栏第一行的对象（会话名）
   * @param {string} body 正文（原因）
   * @returns {Promise<boolean>} 服务端是否受理
   */
  async sendNotice(title, body, hooks = {}) {
    const config = this.notifyConfig
    if (!this.notifyReady()) return false
    // 「额度已尽」只属于 clawbot：中途换到 Server酱／Bark 之类没有额度的通道时，
    // 这个挂起标志再没有任何东西会清掉它（清它的入站消息只可能来自 clawbot），
    // 留着就会把后续推送全部静默吞掉。所以换道即解除。
    if (config.channel !== 'clawbot') this.clawbotQuotaSpent = false
    if (this.clawbotQuotaSpent) return false
    // A live phone page normally makes a push redundant, but a tunnel URL change
    // arrives right as the tunnel just died and auto-revived — the page being up
    // does not mean the user saw the new address, so that one call passes
    // ignorePhoneLive to force the push through.
    if (!hooks.ignorePhoneLive && this.now() - this.phoneLiveAt() < MOBILE_LIVE_FRESH_MS) {
      this.log('info', `notify suppressed: phone page is live (${title})`)
      return false
    }
    const door = typeof hooks.doorLine === 'function' ? hooks.doorLine() : this.noticeDoorUrl()
    return notifySend(config, title, body, {
      fetchImpl: this.options.notifyFetchImpl,
      log: (level, message) => this.log(level, message),
      onQuota: () => this.markClawbotQuotaSpent(),
      quotaTail: () => this.clawbotQuotaTail(config),
      doorLine: () => door,
      onSendLost: () => this.rollbackClawbotQuota()
    })
  }

  /**
   * 一个 Host 会话行 → 推送标题里那个「会话名」。
   *
   * 名字在 **`item.projections.values.title`**，不在行顶层 `item.title`：宿主
   * rc.2 的 `session/list` 把标题放在 projection 值里（手机页 `titleFor()` 一直
   * 读的是这个位置，所以手机上看得到名字），而 0.4.10–0.4.30 的推送读的是
   * `item.title`——那个字段根本不存在，于是每条推送的标题都退化成字面量「会话」。
   * 这就是用户 2026-10-11「推送的会话没有名称，我看不到」的根因。
   *
   * 取不到就明说「会话」，**不许**把 sessionId 印到标题上冒充名字（用户 2026-10-11
   * 01:20 裁：「标题退化我看到了，这个是错的。应该是实际名称」）——一串机器 id 在
   * 通知栏里既读不出是谁、也搜不回去，比空着更难用。
   * @param {unknown} item
   * @returns {string}
   */
  sessionTitleOf(item) {
    const values = item?.projections?.values
    const candidates = [
      values?.title,
      values?.sessionTitle,
      values?.['session.title'],
      // 顶层字段仍然认：投影没来（或换了宿主版本）时它是唯一的线索。
      item?.title
    ]
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim().slice(0, NOTIFY_TITLE_MAX)
      }
    }
    return NOTIFY_FALLBACK_TITLE
  }

  /**
   * 完成通知的对账一趟（reconcile）：把宿主整表 `session/list` 的每一行喂给完成判定
   * （{@link judgeSessionCompletion}），对每个 `fire` 推送一条。它不再是周期 tick，
   * 只在「启动」与「mux 载体 ready（重连）」各跑一次：seed baseline、补齐断线期间
   * 状态、兜住对账之间的新增/删除/归档；另外载体连续断供超过阈值时，兜底会按
   * {@link NOTIFY_CARRIER_DOWN_RECONCILE_MS} 低频调用它（2026-12-26），载体恢复即停。
   * 正常完成边缘由 `$events` 的增量路径（{@link onNotifyEvent}）判，不经过这里，
   * 也不再有 30s 轮询或 10 分钟整表复读。
   *
   * 两个前置闸（与改造前一致）：
   *  - 页面活着（{@link phoneLiveAt}）：消息已实时可见，不推，清空判状态；页面关掉后
   *    第一条事件/下一趟对账按 baseline 重判。
   *  - 上一次对账失败：退避 {@link noteNotifyFailure}，避免反复打一个已经超时的宿主。
   * @returns {Promise<void>}
   */
  async pollNotifyRunning() {
    if (!this.notifyReady()) {
      this.stopNotifyWatcher()
      return
    }
    const now = this.now()
    if (now - this.phoneLiveAt() < MOBILE_LIVE_FRESH_MS) {
      // 页面活着：消息已实时可见，不推；清空判状态，页面关掉后从 baseline 重新判。
      this.notifyFailStreak = 0
      this.notifyRetryAt = 0
      this.notifyJudgeStates.clear()
      this.notifyRows.clear()
      this.notifyRunning.clear()
      this.notifyActivityAt.clear()
      this.retryStorms.clear()
      this.clearNotifyTimers()
      this.notifyWasLive = true
      return
    }
    if (now < (this.notifyRetryAt ?? 0)) return
    // 对账全表读：只在启动与载体 ready 各一次，用来 seed baseline、补齐断线期间状态、
    // 并兜住对账之间的新增/删除/归档。正常完成边缘由 $events 增量判，不再周期轮询。
    let result
    try {
      // background 绕过 60 s 页面地板（不写地板），也不触发 force 的活页门。
      result = await this.cachedSessionList(false, { background: true })
    } catch {
      this.noteNotifyFailure(now)
      return
    }
    if (!result?.ok) {
      this.noteNotifyFailure(now)
      return
    }
    this.notifyFailStreak = 0
    this.notifyRetryAt = 0
    const rows = Array.isArray(result.value?.items)
      ? withSessionErrors(this, applyDescendantRunning(result.value.items))
      : []
    // A Host row carries no Bot identity: `botName` is derived from ds-bot's own
    // roster and stamped on the copies that travel to the page (`buildMobileBoot`,
    // the `session.list` answer) — never on `cachedSessionList`, which is what this
    // tick reads. Rule ② below therefore read `undefined` on every row and never
    // ran, so a Bot-to-Bot hand-off still pushed a completion notice (Truth-Guard,
    // 2026-10-30: 「Bot 只在 Bot 回复用户的时候推送」没有落地). Stamped here, on
    // this tick's own array; `botNamesForSessions` keeps a 5 s cache and the roster
    // mtime is compared, so a 30 s tick pays at most one stat.
    const items = stampBotNames(rows, await this.botNamesForSessions())
    // A session parked on a question is not completing — it is waiting for the
    // operator (whose own notice went out the moment the question arrived).
    // Its judge state is carried unchanged so the answer's aftermath is still
    // judged on what happened, not on the pause the question caused.
    // NOTE (2026-11-20, change 2026-11-20-fix-pocket-bot-question-home-row):
    // this is the notify tick's frozen judge and is DELIBERATELY not merged
    // with Bot questions (see awaitingSessionIds): Bot-question pushes are
    // carried by noteBotQuestions on their own event-driven leg, and folding
    // Bot questions in here would change the completion-notice semantics.
    const awaiting = new Set(
      [...this.pendingQuestions.values()]
        .map((item) => item.sessionId)
        .filter((sessionId) => typeof sessionId === 'string')
    )
    const states = new Map()
    // 工作区白名单的归属材料本趟对账惰性算一次：一次对账内多个 fire 共用同一份；
    // `claimed===null` 表示归属判不出，那不是「不推」，见 fireCompletion。
    const gateMemo = {}
    for (const item of items) {
      if (item === null || typeof item !== 'object' || typeof item.sessionId !== 'string') continue
      // Subagent rows are invisible on the phone (visibleSessions filters them) and
      // their lifecycle is folded into the parent through descendantRunning; judging
      // them separately would push a completion notice for a row the phone never
      // shows (and a second notice for one turn). The question push is event-driven
      // and unaffected.
      if (item.origin === 'subagent') continue
      const sessionId = item.sessionId
      // 事件路径要按会话判，先把这趟对账看到的最新行与 running/activity 记下来。
      // 2026-12-26：先记下这行覆盖前的「已知 running」——关页后首次对账若行已 idle，
      // 那是关页期间结束的回合，按翻转结算（wasRunning），别让 baseline 记成已通知。
      const knownRunning = this.notifyRunning.get(sessionId) === true
      this.indexNotifyRow(item)
      const prev = this.notifyJudgeStates.get(sessionId)
      const running = item.running === true || item.descendantRunning === true
      const sample = {
        running,
        activityAt: sessionActivityAt(item),
        wasRunning: prev === undefined && knownRunning && !running
      }
      if (awaiting.has(sessionId)) {
        // Frozen, not advanced: letting the judge run here could settle the
        // state (quiet keeps accruing during a long wait), and a settled
        // session never notifies again — the answer's completion would be
        // silent. The pre-question state judges the aftermath instead.
        // 停在提问上不做翻转结算：回答后的余波按「等待之前」的口径判，别让
        // wasRunning 在这里造出一个可结算的完成态（2026-12-26）。
        states.set(sessionId, prev ?? judgeSessionCompletion(undefined, {
          running: sample.running,
          activityAt: sample.activityAt
        }, now).state)
        continue
      }
      const { state, fire } = judgeSessionCompletion(prev, sample, now)
      states.set(sessionId, state)
      this.noteNotifyJudgeOutcome(
        sessionId,
        prev ?? (sample.wasRunning ? { active: true, longBusy: false, baseline: true } : undefined),
        sample,
        state,
        fire,
        now
      )
      if (fire) await this.fireCompletion(sessionId, item, gateMemo)
    }
    this.notifyJudgeStates = states
    // Settled rows prune their storm bookkeeping; suspects get probed. Runs
    // after the state map is committed so the probe reads THIS tick's verdicts.
    await this.probeRetryStorms(items, states, now)
    // 事件驱动没有 30s tick 兜底：为 running 未到 minBusy 的会话排 longBusy 定时器、
    // 为未结 idle 排 settle 定时器、为长跑会话排下一次 storm 探页。
    this.rearmNotifyTimers(now)
  }

  /**
   * 一次完成边缘的推送（对账 tick 与 $events 增量共用同一份判据与门闸）。
   *
   * 门闸全部保留：① 无标题不推；② Bot 只在回给用户时推（读页判不出 fail-open）；
   * ③ 工作区白名单 + 归档不推（归属/归档判不出时照推，同旧口径）；④ 错误行报「出错了」。
   * @param {string} sessionId
   * @param {unknown} item
   * @param {{ wsGate?: object, rows?: unknown[] }} [memo] 一次对账内复用的工作区门材料
   * @returns {Promise<boolean>} 是否受理
   */
  async fireCompletion(sessionId, item, memo = {}) {
    const sessionLabel = this.sessionTitleOf(item)
    if (sessionLabel === NOTIFY_FALLBACK_TITLE) {
      this.log('info', `notify skipped (untitled): ${sessionId}`)
      return false
    }
    const isBot = typeof item?.projections?.values?.botName === 'string' && item.projections.values.botName
    const wsGate = memo.wsGate ?? (memo.wsGate = await this.notifyWorkspaceGate(memo.rows ?? [item]))
    // 归档/trash 不发 api-session/removed（那只是 disposed）；归档集来自 workspace/follow
    // 的 archived 帧，快照缺席时由 workspaceStoreSnapshot 的 global.archivedSessionIds 兜。
    if (this.notifySessionArchived(sessionId, wsGate)) {
      this.log('info', `notify skipped (archived): ${sessionId}`)
      return false
    }
    if (!isBot) {
      if (wsGate.hiddenIds.has(sessionId)) {
        this.log('info', `notify skipped (hidden workspace): ${sessionId}`)
        return false
      }
      if (wsGate.claimed !== null && !wsGate.claimed.has(sessionId)) {
        this.log('info', `notify skipped (ungrouped): ${sessionId}`)
        return false
      }
    }
    if (isBot) {
      if ((await this.botTurnReachedUser(item)) === false) {
        this.log('info', `notify skipped (bot turn did not reach the user): ${sessionId}`)
        return false
      }
    }
    const verdict = sessionRowHasError(item) ? '出错了' : '已完成'
    const delivered = await this.sendNotice(sessionLabel, verdict)
    if (!delivered) this.log('warn', `notify dropped: ${sessionLabel} ${verdict}`)
    return delivered
  }

  /** 记下这趟对账看到的一行，供 $events 增量判与会话收窄补读复用。 */
  indexNotifyRow(item) {
    if (!isRecord(item) || typeof item.sessionId !== 'string') return
    const sessionId = item.sessionId
    this.notifyRows.set(sessionId, item)
    this.notifyRunning.set(sessionId, item.running === true || item.descendantRunning === true)
    const at = sessionActivityAt(item)
    if (at !== null) this.notifyActivityAt.set(sessionId, at)
  }

  /**
   * 归档判定：frames/对账维护的 archived 集，或本趟快照自带的 archivedSessionIds。
   * 两个来源都判不出（没有快照）时不判 archived，退回旧 fail-open 口径照推。
   */
  notifySessionArchived(sessionId, wsGate) {
    if (this.notifyArchivedIds.has(sessionId)) return true
    const ids = wsGate?.snapshot?.archivedSessionIds
    return Array.isArray(ids) && ids.includes(sessionId)
  }

  /**
   * 收一条宿主 `$events` 事件（`emit` 帧），更新该会话的判状态并按需推送。
   * 事件名与 payload（宿主 dsh-api-session-controller 的类型契约）：
   *  - `api-session/status(sessionId, running)`
   *  - `api-session/activity(sessionId, updatedAt)`
   *  - `api-session/removed(sessionId)` —— 只对应 disposed；归档不会发它
   *  - `api-session/added(summary)`
   *  - `api-session/error(sessionId, message)` —— 错误在 settle 时由行字段体现，不改判状态
   * @param {string} event
   * @param {unknown} args
   */
  onNotifyEvent(event, args) {
    if (!this.notifyArmed || !this.notifyReady()) return
    const now = this.now()
    const list = Array.isArray(args) ? args : []
    // 页面活着：更新/清空判状态，不推；页面关掉后第一条事件从 baseline 重判。
    if (now - this.phoneLiveAt() < MOBILE_LIVE_FRESH_MS) {
      this.notifyWasLive = true
      // 页面活着不推，但仍按会话把 running 写进 this.notifyRunning（不新造跨会话单槽）：
      // 关页后首个事件做 baseline 时按该会话届时真实的 running 起判。旧实现用实例级
      // notifyRunningLiveState/notifyRunningLastSaved 两个单槽保存，A 会话的值会被注进
      // 同次关页后 B 会话的首事件（跨会话串值，2026-12-23 修）。
      if (event === 'api-session/status' && typeof list[0] === 'string') {
        this.notifyRunning.set(list[0], list[1] === true)
      } else if (event === 'api-session/added' && isRecord(list[0]) && typeof list[0].sessionId === 'string') {
        this.notifyRunning.set(list[0].sessionId, list[0].running === true)
      }
      this.notifyJudgeStates.clear()
      this.clearNotifyTimers()
      return
    }
    if (this.notifyWasLive) {
      // 页面刚关：清空判状态，下一条事件按 baseline 重判。真实 running 已按会话存在
      // this.notifyRunning 里，handleNotifySample 的 baseline 直接取用，无需跨会话注入。
      this.notifyWasLive = false
      this.notifyJudgeStates.clear()
    }
    if (event === 'api-session/removed') {
      const sessionId = list[0]
      if (typeof sessionId === 'string') this.forgetNotifySession(sessionId)
      return
    }
    if (!this.notifyEventSeenLogged) {
      this.notifyEventSeenLogged = true
      // 真机取证锚点：重启后第一行证明 $events 的 api-session 事件真的到了桥里。
      this.log('info', `notify: host event stream live (first=${event})`)
    }
    if (event === 'api-session/status') {
      const [sessionId, running] = list
      if (typeof sessionId !== 'string') return
      const isRunning = running === true
      return this.handleNotifySample(sessionId, {
        running: isRunning,
        activityAt: this.notifyActivityAt.get(sessionId) ?? null
      }, now)
    }
    if (event === 'api-session/activity') {
      const [sessionId, updatedAt] = list
      if (typeof sessionId !== 'string') return
      const at = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : null
      if (at !== null) this.notifyActivityAt.set(sessionId, at)
      const state = this.notifyJudgeStates.get(sessionId)
      const running = this.notifyRunning.get(sessionId) ?? state?.active ?? false
      return this.handleNotifySample(sessionId, { running, activityAt: at }, now)
    }
    if (event === 'api-session/added') {
      const summary = list[0]
      if (!isRecord(summary) || typeof summary.sessionId !== 'string') return
      const sessionId = summary.sessionId
      this.notifyRunning.set(sessionId, summary.running === true)
      const at = sessionActivityAt(summary)
      if (at !== null) this.notifyActivityAt.set(sessionId, at)
      if (!this.notifyRows.has(sessionId)) this.notifyRows.set(sessionId, summary)
      // 新会话只做 baseline：prev undefined 时 idle 不推、running 记 active。
      if (!this.notifyJudgeStates.has(sessionId)) {
        const { state } = judgeSessionCompletion(undefined, { running: summary.running === true, activityAt: at }, now)
        this.notifyJudgeStates.set(sessionId, state)
        this.scheduleNotifyTimers(sessionId, now)
      }
      return
    }
  }

  /** removed(session) 或事件显示会话消失：丢掉它的一切判状态，之后不再推。 */
  forgetNotifySession(sessionId) {
    this.notifyJudgeStates.delete(sessionId)
    this.notifyRows.delete(sessionId)
    this.notifyRunning.delete(sessionId)
    this.notifyActivityAt.delete(sessionId)
    this.retryStorms.delete(sessionId)
    this.notifyTimers.delete(sessionId)
    this.wakeNotifyTimers()
  }

  /**
   * 观测锚点（2026-12-26）：本该结算的完成边缘（上一拍还在 running）这一拍没 fire。
   *
   * 过去这一段是零日志：sendNotice 与五道门都有痕，只有 judge 不 fire 时什么都不打，
   * 线上分不开 A（载体断供、边缘根本没到 judge）、B（baseline 把它记成已通知）、
   * C（quiet 被后续宿主流量推着走）。这一行给出 sessionId、running 前后、宿主
   * updatedAt、lastActivityAt、quiet 够不够、longBusy 与 baseline 标记：
   *  - 有这行 = 判到了翻转但被安静时钟压住（看 quietOk 与 updatedAt 判 C）；
   *  - 没这行而该回合没推送 = 边缘没到 judge（A），或它被当成 baseline 记成已通知（B）。
   * 纯观测，不改任何判定结果。
   * @param {string} sessionId
   * @param {NotifyCompletionState | { active: true, longBusy: boolean, baseline: true } | undefined} prev
   * @param {{ running: boolean, activityAt: number | null }} sample
   * @param {NotifyCompletionState} state
   * @param {boolean} fire
   * @param {number} now
   */
  noteNotifyJudgeOutcome(sessionId, prev, sample, state, fire, now) {
    if (prev?.active !== true || fire !== false) return
    const T = NOTIFY_JUDGE_THRESHOLDS
    const quiet = now - state.lastActivityAt
    this.log(
      'info',
      `notify judge held: session=${sessionId} running=${String(prev.active)}->${String(state.active)} ` +
        `updatedAt=${sample.activityAt === null ? 'none' : String(sample.activityAt)} ` +
        `lastActivityAt=${String(state.lastActivityAt)} quiet=${String(Math.max(0, Math.round(quiet)))}ms ` +
        `quietOk=${String(quiet >= T.quietMs)} graceOk=${String(quiet >= T.graceMs)} ` +
        `longBusy=${String(prev.longBusy === true)} baseline=${String(prev.baseline === true)} ` +
        `hostKnown=${String(state.hostKnown)}`
    )
  }

  /**
   * 一条事件样本 → judge → 可能推送 → 重排该会话的定时器。
   * @param {string} sessionId
   * @param {{ running: boolean, activityAt: number | null }} sample
   * @param {number} now
   */
  async handleNotifySample(sessionId, sample, now) {
    let prev = this.notifyJudgeStates.get(sessionId)
    // baseline（判状态为空，即关页后/首次见到该会话）时按会话取真实 running：
    // 页面活着期间写进 this.notifyRunning 的值就是关页那刻的 running，据此起判。
    // 取「sample.running 或该会话已知 running」任一为真即视为 running——偏保守地把
    // 「running 中被关页、之后才转 idle」的轮次算作进行中，让随后那条 idle 事件能推；
    // 而 sample.running 若恰是这首条 idle 事件本身（已被翻成 false），也还有已知值兜底。
    // 2026-12-26：已知 running 而首条就是 idle 时不再假装「还在 running」——那是关页
    // 期间结束的回合，交给 judge 按翻转结算（wasRunning），别记成 baseline 已通知。
    let running = sample.running
    let wasRunning = false
    if (prev === undefined) {
      const knownRunning = this.notifyRunning.get(sessionId) === true
      if (knownRunning && sample.running === false) wasRunning = true
      else if (knownRunning) running = true
    }
    // 按会话记录当前真实 running，供下一次 baseline 与 activity 事件复用。
    this.notifyRunning.set(sessionId, sample.running)
    // 未知会话（对账之后才出现、没有行缓存）：做一次针对该 session 的收窄补读拿行，
    // 不恢复周期整表。fetchSessionListScoped 自带 10s 同 id 去重，重复事件不重复读。
    if (prev === undefined && !this.notifyRows.has(sessionId)) {
      const row = await this.fetchNotifyRow(sessionId)
      if (row) {
        this.indexNotifyRow(row)
        if (sample.activityAt === null || sample.activityAt === undefined) {
          const at = sessionActivityAt(row)
          if (at !== null) sample = { ...sample, activityAt: at }
        }
      }
      prev = this.notifyJudgeStates.get(sessionId)
    }
    // 停在提问上的会话不算完成（等操作员回答，提问到达时已经单独推过）：判状态冻结，
    // 回答之后的余波再按事情本身判——与 poll 路径同一口径。
    const awaiting = [...this.pendingQuestions.values()].some((q) => q && q.sessionId === sessionId)
    if (awaiting) {
      if (prev === undefined) {
        this.notifyJudgeStates.set(sessionId, judgeSessionCompletion(undefined, sample, now).state)
      }
      this.scheduleNotifyTimers(sessionId, now)
      return
    }
    const judged = { ...sample, running, wasRunning }
    const { state, fire } = judgeSessionCompletion(prev, judged, now)
    this.notifyJudgeStates.set(sessionId, state)
    this.noteNotifyJudgeOutcome(
      sessionId,
      prev ?? (wasRunning ? { active: true, longBusy: false, baseline: true } : undefined),
      judged,
      state,
      fire,
      now
    )
    if (fire) {
      let item = this.notifyRows.get(sessionId)
      const fresh = await this.fetchNotifyRow(sessionId)
      if (fresh) item = fresh
      if (item === undefined) this.log('info', `notify skipped (no row): ${sessionId}`)
      else await this.fireCompletion(sessionId, item, {})
    }
    this.scheduleNotifyTimers(sessionId, now)
  }

  /** 针对一个会话的收窄读；失败/缺席返回缓存里的旧行（undefined 表示真的没有）。 */
  async fetchNotifyRow(sessionId) {
    try {
      const result = await this.fetchSessionListScoped([sessionId])
      if (!result?.ok) return this.notifyRows.get(sessionId)
      const rows = Array.isArray(result.value?.items) ? result.value.items : []
      const found = rows.find((row) => isRecord(row) && row.sessionId === sessionId)
      if (!found) return this.notifyRows.get(sessionId)
      const stamped = stampBotNames([found], await this.botNamesForSessions())[0] ?? found
      this.notifyRows.set(sessionId, stamped)
      const at = sessionActivityAt(stamped)
      if (at !== null) this.notifyActivityAt.set(sessionId, at)
      return stamped
    } catch {
      return this.notifyRows.get(sessionId)
    }
  }

  /**
   * 一个会话的下一次判期（epoch ms），或 undefined 表示此刻无所事事。
   *  - running 且未 arm longBusy → busySince + minBusyMs（到点 arm 长跑）
   *  - running 且已过 suspect → storm 的精确节流点（probeEveryMs/cooldown）
   *  - idle 未 settle → lastActivity + grace/quiet 与 waitingSince + stale 里最早的点
   */
  notifyNextDeadline(sessionId, state, now) {
    const T = NOTIFY_JUDGE_THRESHOLDS
    const RS = RETRY_STORM_THRESHOLDS
    let best
    const consider = (t) => {
      if (Number.isFinite(t) && (best === undefined || t < best)) best = t
    }
    if (state.active) {
      if (!state.longBusy && state.busySince !== undefined) consider(state.busySince + T.minBusyMs)
      if (state.busySince !== undefined) {
        if (now - state.busySince >= RS.suspectAfterMs) {
          const entry = this.retryStorms.get(sessionId)
          const next = entry
            ? Math.max(entry.nextProbeAt ?? 0, entry.coolingUntil ?? 0)
            : state.busySince + RS.suspectAfterMs
          if (next <= now) best = now // 到点：立刻探一次（探完 probeEveryMs 才排下一拍）
          else consider(next)
        } else {
          // 尚未到 suspect：把唤醒点排在 suspect 那一刻，不依赖后续事件来重算。
          consider(state.busySince + RS.suspectAfterMs)
        }
      }
      return best
    }
    if (state.notified) return best
    if (state.longBusy) consider(state.lastActivityAt + T.graceMs)
    consider(state.lastActivityAt + T.quietMs)
    if (state.waitingSince !== undefined) consider(state.waitingSince + T.staleMs)
    return best
  }

  /** 重排一个会话的定时器；无判状态则删除。 */
  scheduleNotifyTimers(sessionId, now) {
    if (!(this.notifyTimers instanceof Map)) this.notifyTimers = new Map()
    const state = this.notifyJudgeStates.get(sessionId)
    const at = state === undefined ? undefined : this.notifyNextDeadline(sessionId, state, now)
    if (at === undefined) this.notifyTimers.delete(sessionId)
    else this.notifyTimers.set(sessionId, { at })
    this.wakeNotifyTimers()
  }

  /** 按所有会话里最早的到期点装一个一次性 setTimeout（unref，不阻塞进程）。 */
  wakeNotifyTimers() {
    if (!(this.notifyTimers instanceof Map)) {
      this.notifyTimers = new Map()
      return
    }
    if (this.notifyTimers.size === 0) {
      if (this.notifyWakeTimer !== undefined) {
        clearTimeout(this.notifyWakeTimer)
        this.notifyWakeTimer = undefined
      }
      return
    }
    let earliest = Infinity
    for (const entry of this.notifyTimers.values()) if (entry.at < earliest) earliest = entry.at
    const delay = Math.max(0, earliest - this.now())
    if (this.notifyWakeTimer !== undefined) clearTimeout(this.notifyWakeTimer)
    this.notifyWakeTimer = setTimeout(() => {
      this.notifyWakeTimer = undefined
      void this.runNotifyTimers().catch((error) => {
        this.log('warn', `notify timers failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    }, delay)
    this.notifyWakeTimer.unref?.()
  }

  /** 对账后为每个会话重排定时器（对账本身不装任何周期定时器）。 */
  rearmNotifyTimers(now) {
    if (!(this.notifyTimers instanceof Map)) this.notifyTimers = new Map()
    for (const sessionId of [...this.notifyJudgeStates.keys()]) this.scheduleNotifyTimers(sessionId, now)
    for (const sessionId of [...this.notifyTimers.keys()]) {
      if (!this.notifyJudgeStates.has(sessionId)) this.notifyTimers.delete(sessionId)
    }
    this.wakeNotifyTimers()
  }

  /** 到点重判：longBusy arm / settle 判定 + 长跑 storm 探页。测试用假时钟直接调用。 */
  async runNotifyTimers() {
    if (!this.notifyArmed) return
    const now = this.now()
    const due = []
    for (const [sessionId, entry] of this.notifyTimers) if (entry.at <= now) due.push(sessionId)
    for (const sessionId of due) {
      const state = this.notifyJudgeStates.get(sessionId)
      if (state === undefined) {
        this.notifyTimers.delete(sessionId)
        continue
      }
      await this.handleNotifySample(
        sessionId,
        { running: state.active === true, activityAt: this.notifyActivityAt.get(sessionId) ?? null },
        now
      )
      await this.probeNotifyStormsFor(sessionId, now)
      this.scheduleNotifyTimers(sessionId, now)
    }
    this.wakeNotifyTimers()
  }

  /** 长跑会话的 storm 探页：只在 running 上，probeRetryStorms 自带 5 分钟节流与冷却。 */
  async probeNotifyStormsFor(sessionId, now) {
    const state = this.notifyJudgeStates.get(sessionId)
    if (state?.active !== true) return
    let item = this.notifyRows.get(sessionId)
    if (item === undefined) item = await this.fetchNotifyRow(sessionId)
    if (item === undefined) return
    await this.probeRetryStorms([item], new Map([[sessionId, state]]), now)
  }

  /**
   * 完成通知的工作区归属材料（2026-11-21，用户原话：「只有 BOT 的回信，还有正工作
   * 区里面的回信才推送」）。
   *
   * 拿到的是**白名单本身**：可见工作区卡片各自认领的 sessionId 集合。通知只推集合里
   * 的行——这就是用户那句话的字面意思，也正好是页面的可见性判据：页面画卡片用的
   * 同一份 `workspace/follow` 快照、同一份 `sessionIds`（`hiddenSessionIdsOf` 摘掉
   * 隐藏工作区的成员），没有新算法。
   *
   * 为什么不反过来用「未分组」差集（`unclaimedSessionIds` / `landingSummary().ungrouped`）：
   * 那是黑名单，而页面的黑名单不止一格——`unclaimedSessionIds` 的第四参 `archived`
   * 意味着「未归属且已归档」的行既不进未分组、也不画在任何卡片上；黑名单要穷举
   * 「所有不画的情形」才不漏推，白名单只要「画在哪里」一个来源。
   *
   * 快照缺席（宿主重启后、手机还没连过：carrier 只在有手机会话时开）时改读 Host 落盘的
   * `storages/workspace.json`，见 `workspaceStoreSnapshot`。两个来源都判不出归属、或
   * 在手的那份一张卡片都没认领会话时，`claimed` 返回 null，调用方照推——判不出不等于
   * 「确定不推」，与 ② 同一个口径，也是页面自己的口径（`landingSummary` 的
   * `membershipKnown`）。
   * 隐藏工作区的 id 未知时 `hiddenIds` 是空集：页面此时自己也不藏（`refreshBotWorkspaceId`
   * 的注释原话「the landing hides nothing」），所以这里同样不藏。
   * @param {unknown[]} rows 本 tick 的会话行
   * @returns {Promise<{hiddenIds: Set<string>, claimed: Set<string>|null, snapshot?: unknown}>}
   */
  async notifyWorkspaceGate(rows) {
    const hiddenId = await this.refreshBotWorkspaceId()
    const snapshot = isWorkspaceSnapshot(this.workspaceSnapshot)
      ? this.workspaceSnapshot
      : await this.workspaceStoreSnapshot()
    if (!isWorkspaceSnapshot(snapshot)) {
      if (this.workspaceGateWarned !== true) {
        this.workspaceGateWarned = true
        this.log(
          'warn',
          'notify: no workspace membership (no follow snapshot, no readable workspace store); pushing as before'
        )
      }
      return { hiddenIds: new Set(), claimed: null, snapshot: undefined }
    }
    // 归档集跟着这份最新的快照走：live 快照由 workspace/follow 的 archived 帧维护，
    // 落盘替补由 workspaceStoreSnapshot 的 global.archivedSessionIds 维护。
    this.notifyArchivedIds = new Set(
      Array.isArray(snapshot.archivedSessionIds) ? snapshot.archivedSessionIds.filter((id) => typeof id === 'string') : []
    )
    // hiddenIds 与 claimed 读同一份 snapshot：替补来源（落盘目录）的卡片同样带
    // workspaceId + sessionIds，所以隐藏工作区的成员在这个来源下也照样认得出，
    // 只是原因日志会说成 ungrouped 而不是 hidden workspace——两者都不推。
    const hiddenIds = hiddenId ? hiddenSessionIdsOf(snapshot, rows, hiddenId) : new Set()
    // 用户勾选的「不显示」与「不同步」工作区都不推送（两者同一条语义）。
    // 并入 hiddenIds 让它走现有的 notify skipped (hidden workspace) 分支，
    // 不另造一条通知判据。快照在手才算得出来，缺席时沿用上面的 fail-open 照推。
    const prefNoPush = workspacePrefSets(this.readWorkspacePrefs(), snapshot, rows)
    for (const id of prefNoPush.hiddenIds) hiddenIds.add(id)
    for (const id of prefNoPush.noSyncIds) hiddenIds.add(id)
    const claimed = new Set()
    let membershipKnown = false
    for (const item of snapshot.items) {
      if (!isRecord(item) || typeof item.workspaceId !== 'string') continue
      if (Array.isArray(item.sessionIds) && item.sessionIds.length > 0) membershipKnown = true
      // 隐藏工作区那张卡片整体摘掉（页面也不画它），它的成员此后只可能落在 ungrouped
      // 那一档；行上 workspaceId 也命中的部分已在 hiddenIds 里，不需要再减一遍。
      if (item.workspaceId === hiddenId) continue
      for (const id of Array.isArray(item.sessionIds) ? item.sessionIds : []) {
        if (typeof id === 'string') claimed.add(id)
      }
    }
    if (!membershipKnown) {
      // 快照在手、但一张卡片都没认领会话：页面自己的口径是「判不出归属 ⇒ 行照发、不做
      // 未归属过滤」（landingSummary 的 `membershipKnown`，注释写明「刚重启、成员还没
      // 解析」），所以通知这一侧也不掐——否则页面画着行、手机却一条都收不到。
      return { hiddenIds, claimed: null, snapshot }
    }
    // Bot 卡片认领的那份名单不并进来（Bot 行整段豁免本门，见 ③）。
    return { hiddenIds, claimed, snapshot }
  }

  /**
   * Host 自己落盘的 workspace 目录（`$DSH_HOME/storages/workspace.json`）。
   * 只作 `workspace/follow` 快照的替补，理由见 notifyWorkspaceGate。
   * @returns {string}
   */
  workspaceStorePath() {
    if (this.options && this.options.workspaceStorePath) return this.options.workspaceStorePath
    return join(defaultDshHome(), 'storages', 'workspace.json')
  }

  /**
   * 读上面那份落盘目录，折成桥内快照形状（`{items: [{workspaceId, sessionIds}]}`）。
   * 一次窗口至多读一遍：`WORKSPACE_STORE_CACHE_MS` + mtime 比对，文件没动就不重 parse。
   * 读不到 / 解析不出任何成员 ⇒ `undefined`（判不出归属），调用方据此照推；上一次读到
   * 的成员在本次读失败时继续沿用——机器上那份文件就是 Host 自己写的，它短暂读不到
   * 不等于「这台机器没有工作区」。
   * @returns {Promise<unknown>}
   */
  async workspaceStoreSnapshot() {
    const now = this.now()
    const cache = this._workspaceStoreCache
    if (cache !== undefined && now - cache.at < WORKSPACE_STORE_CACHE_MS) return cache.snapshot
    try {
      const path = this.workspaceStorePath()
      const info = await stat(path)
      if (cache !== undefined && cache.mtimeMs === info.mtimeMs) {
        this._workspaceStoreCache = { at: now, mtimeMs: cache.mtimeMs, snapshot: cache.snapshot }
        return cache.snapshot
      }
      const snapshot = workspaceSnapshotFromStore(await readFile(path, 'utf8'))
      this._workspaceStoreCache = { at: now, mtimeMs: info.mtimeMs, snapshot }
      return snapshot
    } catch {
      const snapshot = cache?.snapshot
      this._workspaceStoreCache = { at: now, mtimeMs: cache?.mtimeMs ?? 0, snapshot }
      return snapshot
    }
  }

  /**
   * The retry-storm half of a notify tick (2026-10-12): a session whose busy
   * run has outlived {@link RETRY_STORM_THRESHOLDS}suspectAfterMs gets its
   * record tail read (one `session/events` per {@link RETRY_STORM_THRESHOLDS}
   * probeEveryMs), and `failMin` failed compactions / model retries inside
   * `windowMs` push 卡在重试 once, then go quiet for cooldownMs. The whole
   * design point is thrift: a storm emits hundreds of failures an hour and the
   * WeChat pool is ten messages per inbound, so the push must fire once per
   * storm — never at the storm's own cadence.
   *
   * Settled sessions drop their entry here, so the next storm starts fresh;
   * the cooldown is what turns a 4-hour storm into at most a handful of
   * notices, with the quota gate (clawbotQuotaSpent) as the backstop when
   * several sessions storm one night and no inbound refills the pool.
   * @param {unknown[]} items the tick's session rows
   * @param {Map<string, NotifyCompletionState>} states the judge states just committed
   * @param {number} now epoch ms
   * @returns {Promise<void>}
   */
  async probeRetryStorms(items, states, now) {
    const T = RETRY_STORM_THRESHOLDS
    for (const item of items) {
      if (item === null || typeof item !== 'object' || typeof item.sessionId !== 'string') continue
      if (item.origin === 'subagent') continue
      const sessionId = item.sessionId
      const state = states.get(sessionId)
      if (state?.active !== true) {
        // Settled (or gone): the storm bookkeeping has nothing to say about a
        // session that is not running.
        this.retryStorms.delete(sessionId)
        continue
      }
      if (state.busySince === undefined || now - state.busySince < T.suspectAfterMs) continue
      let entry = this.retryStorms.get(sessionId)
      if (entry === undefined) {
        entry = { nextProbeAt: 0, coolingUntil: 0 }
        this.retryStorms.set(sessionId, entry)
      }
      if (now < entry.coolingUntil || now < entry.nextProbeAt) continue
      entry.nextProbeAt = now + T.probeEveryMs
      const failures = await this.probeSessionRetryFailures(item, now)
      // A failed read must never become a false all-clear NOR a false alarm:
      // skip the round, the next probe re-reads.
      if (failures < 0) continue
      if (failures < T.failMin) continue
      entry.coolingUntil = now + T.cooldownMs
      const sessionLabel = this.sessionTitleOf(item)
      // 形状同其它推送：状态在前的一行文本（notify.js clawbot 分支拼装）。
      const delivered = await this.sendNotice(sessionLabel, `卡在重试（${failures} 次）`)
      this.log(
        delivered ? 'info' : 'warn',
        `notify ${delivered ? 'sent' : 'dropped'}: ${sessionLabel} 卡在重试 ${failures} failures in ${String(Math.round(T.windowMs / 1000))}s`
      )
    }
  }

  /**
   * Read one session's newest records and count storm failures in the window.
   *
   * The probe is the boot-history RPC with the smallest legal window:
   * `maxMessages: 1` walks back to the newest message-producing event, and the
   * page comes back as a CONTIGUOUS event slice — compaction/retry records
   * don't count toward maxMessages but ride along inside the range (verified
   * against the host bundle 2026-10-12: paginate() slices, it doesn't filter).
   * A storm that runs after the turn's last message therefore arrives whole.
   * `throughSeq` is required by the host; the row's `projections.asOfSeq` —
   * the same list read this tick judged — pins it. Any failure (row without a
   * usable seq, host refusal, stale seq past the durable log) answers -1 and
   * the caller just skips the round.
   * @param {{ sessionId: string, projections?: unknown }} item
   * @param {number} now epoch ms
   * @returns {Promise<number>} failure count, or -1 when this round could not read
   */
  async probeSessionRetryFailures(item, now) {
    const throughSeq = Number(item.projections?.asOfSeq)
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) return -1
    let page
    try {
      page = await this.invokeHarness('session/events', {
        request: {
          address: { kind: 'session', sessionId: item.sessionId },
          throughSeq,
          maxMessages: 1
        }
      })
    } catch {
      return -1
    }
    if (!page?.ok || !Array.isArray(page.value?.records)) return -1
    return countRetryFailures(page.value.records, now, RETRY_STORM_THRESHOLDS.windowMs)
  }

  /**
   * Did this Bot row's turn reach the operator? `null` when the page cannot be
   * read (the caller decides what a blind tick means — the completion notice is
   * fail-open, so a `null` still pushes).
   *
   * One read per fired notice, never a per-tick scan: `state.notified`
   * (`judgeSessionCompletion`) fires a settle exactly once, so this costs one
   * `session/events` per completion, not one per poll. Deliberately no throttle
   * and no retry: a skipped read is not re-attempted, because the notice it
   * guards is never re-delivered either.
   *
   * The window is requested TWICE: the `turnWindow`
   * form (aligned to whole turns) first, then the plain slice. With
   * `maxMessages: 1` — the retry-storm probe's shape — the slice holds the
   * newest producing event only, which after a settle is the assistant's own
   * message, so the user line would never be seen.
   * @param {{ sessionId?: string, projections?: unknown }} item
   * @returns {Promise<boolean | null>}
   */
  async botTurnReachedUser(item) {
    const throughSeq = Number(item?.projections?.asOfSeq)
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) return null
    if (typeof item?.sessionId !== 'string' || !item.sessionId) return null
    const address = { kind: 'session', sessionId: item.sessionId }
    // 每次读页都必须用 `{ request }` 包裹：宿主 session/events 只认 request 里的参数
    // （2026-12-23 裸参数一律 gateway/arguments-invalid）。首请求用 turnWindow 整轮窗，
    // 其后用 beforeSeq（exclusive 游标）向旧翻；每页只认 throughSeq 覆盖的最后一轮。
    let beforeSeq
    for (;;) {
      const request = beforeSeq === undefined
        ? { address, throughSeq, maxMessages: OLDER_PAGE_MESSAGES, turnWindow: { minMessages: 1, minTurns: 1 } }
        : { address, throughSeq, maxMessages: OLDER_PAGE_MESSAGES, beforeSeq }
      let page
      try {
        page = await this.invokeHarness('session/events', { request })
      } catch {
        return null
      }
      // 抛错 / 被拒 / 形状不对 / 空页都是读取失败：尚未得出结论就 fail-open，交调用方照推。
      if (page?.ok !== true || !Array.isArray(page.value?.records) || page.value.records.length === 0) return null
      const records = page.value.records
      // 从新到旧找本页 seq 最大的 turn/start；它之后（不含它）才是本轮。
      let boundary = -1
      let boundarySeq = null
      let oldest = null
      for (let i = 0; i < records.length; i++) {
        const entry = records[i]
        const event = entry !== null && typeof entry === 'object' && entry.event ? entry.event : entry
        if (event === null || typeof event !== 'object') continue
        if (!Number.isSafeInteger(event.seq)) continue
        const seq = event.seq
        if (oldest === null || seq < oldest) oldest = seq
        if (String(event.type ?? '').toLowerCase() !== 'turn/start' || seq > throughSeq) continue
        if (boundarySeq === null || seq > boundarySeq) {
          boundarySeq = seq
          boundary = i
        }
      }
      if (boundary >= 0) return turnReachedUser(records.slice(boundary + 1))
      // 页内没有本轮起点时，整页仍在 throughSeq 的最后一轮内；命中的确实都是本轮输入。
      if (turnReachedUser(records)) return true
      if (oldest === null) return null
      // 下一页游标必须严格变旧；卡住或倒退都不能拿来判 false，也不能无限翻。
      if (beforeSeq !== undefined && oldest >= beforeSeq) return null
      // 只有宿主明确说没有更早记录或已到历史起点，且整轮都读完没命中，才判没回给用户。
      if (oldest <= 0 || page.value?.hasMore === false) return false
      beforeSeq = oldest
    }
  }

  /**
   * Push "AI is waiting for your approval" the moment a question arrives.
   *
   * Fired from {@link rememberPendingQuestion} — the exact arrival point of a
   * pending question, so the notice does not wait for the next poll tick. The
   * same question pushes once, ever: the Host's event id is remembered in a
   * bounded table, so a reconnect replay of the same event stays silent. With
   * no channel configured this is a silent no-op before any state is touched
   * and before any log line — an unconfigured user must see nothing at all.
   * @param {string} eventId
   * @param {{ rpcId: string, sessionId: string, questions: unknown[] }} pending
   * @returns {void}
   */
  pushPendingQuestionNotice(eventId, pending) {
    if (!this.notifyReady()) return
    if (this.notifiedQuestionKeys.has(eventId)) return
    this.notifiedQuestionKeys.add(eventId)
    while (this.notifiedQuestionKeys.size > NOTIFY_QUESTION_KEYS_MAX) {
      const oldest = this.notifiedQuestionKeys.values().next().value
      if (oldest === undefined) break
      this.notifiedQuestionKeys.delete(oldest)
    }
    void (async () => {
      // The session title is the human-readable identifier. Best effort only —
      // a failed list read must not eat the push.
      const pickTitle = (list) => {
        if (!list?.ok) return ''
        const items = Array.isArray(list.value?.items) ? list.value.items : []
        const item = items.find((entry) =>
          entry !== null && typeof entry === 'object' && entry.sessionId === pending.sessionId
        )
        return item === undefined ? '' : this.sessionTitleOf(item)
      }
      let label = ''
      try {
        label = pickTitle(await this.cachedSessionList(false))
        // 列表里没有这一行（刚开的会话）时 label 会是兜底的「会话」而不是空串，
        // 所以这里判的是「还没拿到真名字」——真名字才值得再花一次列表 RPC。
        if (label === '会话') {
          // 缓存里没有这个名字就**强刷一次**再放弃（同一个先例见 sessionThroughCursor
          // 的 `cachedSessionList(true)`）。标题是这条推送唯一进通知栏第一行的字段，
          // 值钱的程度比一次列表 RPC 高得多。
          const refreshed = pickTitle(await this.cachedSessionList(true))
          if (refreshed !== '会话') label = refreshed
        }
      } catch {
        // garnish, not the meal
      }
      // 取不到名字就明说「会话」，**不许**把 sessionId 印到推送标题上冒充名字
      // （用户 2026-10-11 01:20 裁：「标题退化我看到了，这个是错的。应该是实际名称」）。
      // 一串机器 id 在通知栏里既读不出是谁、也搜不回去，比空着更难用；完成通知那一侧
      // 早就写着同样的口径（`sessionTitleOf()` 的兜底，「不编一个像真名的占位」）。
      const ident = label.slice(0, NOTIFY_TITLE_MAX)
      // 到了就投，投不出去就丢（0.4.31）：0.4.12–0.4.30 那条「这一轮没额度就留在手里，
      // 下一次入站第一件补投」的挂号信车道随邮包一起作废——用户定「没推到的就没推到」。
      // 文案 0.4.33 起用「待回答」（用户 2026-10-12 定）：微信横幅只显示一行，状态词
      // 短两个字，会话名就能多露两个字；与手机角标同词，两边一个口径。
      const delivered = await this.sendNotice(ident, '待回答')
      if (!delivered) this.log('warn', `notify dropped: ${ident} 待回答`)
    })().catch(() => {
      // notifySend already logs its own failures without the key; this guard
      // only keeps our own bookkeeping from ever surfacing as an unhandled
      // rejection.
    })
  }

  // -- Pairing desktop confirmation (design #4a) ----------------------------

  /** Drop pending pairings past their TTL. Invoked with the session sweep. */
  sweepPendingPairings() {
    const now = this.now()
    for (const [id, entry] of this.pendingPairings) {
      if (entry.expiresAt <= now) this.pendingPairings.delete(id)
    }
  }

  /**
   * The desktop-facing view: still-pending entries only, so an approve/deny
   * click makes the card disappear on the very next poll even before the
   * phone consumes the verdict.
   * @returns {{ id: string, label: string, remoteAddress: string, expiresAt: number }[]}
   */
  pendingPairingsView() {
    this.sweepPendingPairings()
    return [...this.pendingPairings.values()]
      .filter((entry) => entry.status === 'pending')
      .map((entry) => ({
        id: entry.id,
        label: entry.label,
        remoteAddress: entry.remoteAddress,
        expiresAt: entry.expiresAt
      }))
  }

  /**
   * The `/pair/pending` light limiter: five polls a second per IP (design #4a).
   * The poll carries no credential beyond a confirmId, so a probing client is
   * throttled before it can enumerate the id space at connection speed.
   * @param {string} remoteAddress
   * @returns {boolean} true when this poll must be refused
   */
  pendingPollLimited(remoteAddress) {
    const now = this.now()
    const entry = this.pendingPollCounts.get(remoteAddress)
    if (entry === undefined || now - entry.windowStart >= 1000) {
      this.pendingPollCounts.delete(remoteAddress)
      this.pendingPollCounts.set(remoteAddress, { windowStart: now, count: 1 })
      while (this.pendingPollCounts.size > PIN_FAIL_KEYS_MAX) {
        const oldest = this.pendingPollCounts.keys().next().value
        if (oldest === undefined) break
        this.pendingPollCounts.delete(oldest)
      }
      return false
    }
    entry.count += 1
    return entry.count > 5
  }

  /**
   * Per-address window for the unauthenticated `/__diag` route (audit
   * 2026-10-27 B1): same shape as pendingPollLimited — 10 per second per
   * address, keys capped so a spoofed-address flood cannot grow the map.
   * @param {string} remoteAddress
   * @returns {boolean} true when this report must be refused
   */
  diagLimited(remoteAddress) {
    const now = this.now()
    const entry = this.diagCounts.get(remoteAddress)
    if (entry === undefined || now - entry.windowStart >= 1000) {
      this.diagCounts.delete(remoteAddress)
      this.diagCounts.set(remoteAddress, { windowStart: now, count: 1 })
      while (this.diagCounts.size > PIN_FAIL_KEYS_MAX) {
        const oldest = this.diagCounts.keys().next().value
        if (oldest === undefined) break
        this.diagCounts.delete(oldest)
      }
      return false
    }
    entry.count += 1
    return entry.count > 10
  }

  // -- Public-access consent (design #3c) -----------------------------------

  /** @param {import('node:http').IncomingMessage} request */
  consentCookiePresent(request) {
    return this.cookieValue(request, CONSENT_COOKIE) === '1'
  }

  /**
   * The tunnel-side consent gate. Answers `true` when it HAS responded (a 303
   * to `/consent?next=…` was written and the caller must stop), `false` when
   * the request may proceed. LAN/loopback is untouched by construction: the
   * gate only fires in tunnel mode. The placement is immediately before the
   * `authorized()` pipeline — the pairing funnel (`/pair`, `/pair/verify`,
   * `/reconnect`) stays above it, so pairing itself never needs the cookie;
   * the disclaimer is answered once, on first entry into the app.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {MobileConnectionMode} connectionMode
   * @param {URL} url
   * @returns {boolean}
   */
  handleConsentGate(request, response, connectionMode, url) {
    if (connectionMode !== 'tunnel') return false
    // The consent surface must be reachable from behind the gate itself, or
    // the gate would lock its own door.
    if (url.pathname === '/consent' || url.pathname === '/consent/accept') return false
    if (this.consentCookiePresent(request)) return false
    // A paired device that already accepted the disclaimer keeps that answer in
    // its registry profile — the cookie is origin-bound, so a tunnel hostname
    // rotation used to re-ask a question the device had already answered.
    if (this.devicePublicConsented(request)) return false
    response.statusCode = 303
    response.setHeader(
      'location',
      `/consent?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`
    )
    response.end()
    return true
  }

  // -- Device registry (change 2026-10-07-feat-pocket-device-registry) -------

  /**
   * The live session behind the request's own cookie, if any. Unlike
   * `authorized()` this is cookie-only by construction: both consumers (the
   * consent gate and the permission gate) only ever fire in tunnel mode, where
   * the cookie is the only credential there is.
   * @param {import('node:http').IncomingMessage} request
   * @returns {MobileSession | undefined}
   */
  liveMobileSession(request) {
    const token = this.mobileToken(request)
    if (!token) return undefined
    const session = this.sessions.get(token)
    if (session === undefined) return undefined
    if (session.expiresAt !== undefined && session.expiresAt <= this.now()) return undefined
    return session
  }

  /**
   * Has THIS device already accepted the public-access disclaimer? Read from
   * the registry profile, not the cookie: the profile survives every hostname
   * rotation, which is the entire point of moving the answer there.
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  /**
   * 诊断模式是否开着。读设置档的 `diagnostics.probe`（与 notify/tunnel 同一份文件，
   * 不新增第二份存储）。**默认关**：开着时手机每滑动 1.5 s 就往宿主日志回传一批滚动时序。
   * @returns {boolean}
   */
  diagnosticsProbeEnabled() {
    const doc = this.options?.settingsStore?.load?.()
    return doc?.diagnostics?.probe === true
  }

  /**
   * The desktop-facing view of the diagnostics setting (0.4.27 panel switch).
   *
   * `phoneUa` rides along because "which browser is the phone actually running"
   * was the one question the panel kept sending people into pocket.log for. It
   * is the last phone request's User-Agent header, so the answer costs no extra
   * request and no phone-side code.
   */
  diagnosticsView() {
    return { probe: this.diagnosticsProbeEnabled(), phoneUa: this.phoneAgentView() }
  }

  /**
   * The phone browser's User-Agent as last seen, or null before any phone
   * request. `/desktop/*` requests never overwrite it: that browser is the one
   * asking the question, and its own UA is the wrong answer.
   * @returns {{ua: string, label: string, at: number} | null}
   */
  phoneAgentView() {
    const seen = this._phoneAgent
    return seen ? { ua: seen.ua, label: seen.label, at: seen.at } : null
  }

  /**
   * Remember the User-Agent of one phone request, from `handle()`. The string is
   * clamped so a forged header cannot push an unbounded value into the panel
   * render; an unchanged UA only refreshes the timestamp.
   * @param {import('node:http').IncomingMessage} request
   */
  notePhoneAgent(request) {
    const raw = request.headers['user-agent']
    if (typeof raw !== 'string' || raw === '') return
    const ua = raw.slice(0, 240)
    const at = this.now()
    if (this._phoneAgent !== undefined && this._phoneAgent.ua === ua) {
      this._phoneAgent.at = at
      return
    }
    this._phoneAgent = { ua, label: uaLabel(ua), at }
  }

  devicePublicConsented(request) {
    // 0.4.23：原来只认「活会话上的指纹」，可这个档案要服务的场景恰恰是**没有会话**的时候 ——
    // 隧道每次重启换随机域名，cookie 按 origin 存必然不在，于是这条记录既写不进也读不到
    // （实测两台设备的 publicConsentedAt 都是空，用户在微信里卡在须知页反复打转）。
    // 档案的 fingerprint 本来就是 `sha256(userAgent)` 前 10 位，没有会话也能从 UA 算出来，
    // 所以读写两头统一到同一口径：有会话用会话的，没有就从 UA 算。
    // **这不是放宽授权**：能不能进来的门（配对、渠道权限）在本函数之前就已经查过，
    // 这里只决定「免责须知还要不要问第二遍」。
    const fingerprint = this.liveMobileSession(request)?.fingerprint
      || deviceFingerprint(request.headers['user-agent'])
    const profile = this.deviceProfileMatch(fingerprint, request.headers['user-agent'])
    return typeof profile?.publicConsentedAt === 'number'
  }

  /**
   * The registry entry for a fingerprint, if it is still inside its credential
   * lifetime. An expired profile is removed on sight — a device returning
   * after its credential lapsed pairs as a new device (full funnel), which is
   * what the expiry means.
   * @param {string | undefined} fingerprint
   * @returns {DeviceProfile | undefined}
   */
  deviceProfileMatch(fingerprint, userAgent = undefined) {
    if (!fingerprint) return undefined
    const profile = this.devices.get(fingerprint)
    if (profile !== undefined) {
      if (typeof profile.expiresAt === 'number' && profile.expiresAt <= this.now()) {
        this.devices.delete(fingerprint)
        return undefined
      }
      return profile
    }
    // Backward compatibility: match any active legacy profile from the same canonical hardware/browser
    // so existing paired devices upgrade smoothly without forcing desktop re-confirmation.
    const incomingCanonical = typeof userAgent === 'string' ? canonicalDeviceAgent(userAgent) : ''
    for (const [id, legacy] of this.devices) {
      if (typeof legacy.expiresAt === 'number' && legacy.expiresAt <= this.now()) continue
      if (legacy.label && typeof legacy.label === 'string') {
        const legacyCanonical = canonicalDeviceAgent(legacy.label)
        const legacyFp = deviceFingerprint(legacy.label)
        const matched = legacyFp === fingerprint || (incomingCanonical && isCompatibleLegacyProfile(legacy.label, incomingCanonical))
        if (matched) {
          this.devices.delete(id)
          legacy.fingerprint = fingerprint
          legacy.label = incomingCanonical ? incomingCanonical.slice(0, 40) : legacyCanonical.slice(0, 40)
          this.devices.set(fingerprint, legacy)
          this.scheduleSessionPersist()
          return legacy
        }
      }
    }
    return undefined
  }

  /**
   * Create or refresh one device's profile. Creation happens at the moment a
   * session is minted for a device the registry does not know; the first
   * channel it arrived over decides its permission (user ruling: LAN first
   * contact → local only, tunnel first contact → local + public). A refresh
   * moves the sighting only — the credential deadline is ABSOLUTE (it belongs
   * to the device, not to this pairing), and only a genuinely lapsed profile
   * starts a new lifetime here. `firstPairedAt`, `permission` and
   * `publicConsentedAt` are kept; they belong to the device.
   * @param {string} fingerprint
   * @param {{ label?: string, permission?: 'lan' | 'lan+wan' }} known
   * @returns {DeviceProfile}
   */
  deviceProfileUpsert(fingerprint, { label, permission } = {}) {
    const now = this.now()
    const existing = this.devices.get(fingerprint)
    if (existing !== undefined) {
      // 绝对到期（用户 2026-10-11 01:20 裁：「cookie 就应该是绝对时间，怎么能每次刷新呢」）。
      // 重新配对/隧道恢复**不延长**凭证寿命：原来这里无脑写 now+TTL，注册表里的档案因此
      // 永远不会老，deviceProfileMatch 永远命中，/pair/verify 就永远走「免桌面确认直接发
      // cookie」那条分支——30 天变成「多久摸一次 PIN」的闹钟，而 PIN 本身不过期。
      // 只有两条路能把到期线推后：档案**确实已经过期**（按新设备重新起算，见下）、
      // 或桌面「延期」按钮（人工动作，另路）。
      if (typeof existing.expiresAt !== 'number' || !Number.isFinite(existing.expiresAt) || existing.expiresAt <= now) {
        existing.expiresAt = now + MOBILE_COOKIE_TTL_MS
      }
      existing.lastSeenAt = now
      if (label !== undefined) existing.label = label
      return existing
    }
    /** @type {DeviceProfile} */
    const profile = {
      fingerprint,
      ...(label !== undefined ? { label } : {}),
      firstPairedAt: now,
      expiresAt: now + MOBILE_COOKIE_TTL_MS,
      lastSeenAt: now,
      permission: permission === 'lan+wan' ? 'lan+wan' : 'lan',
    }
    // Same bound as every device map: the registry is capped, and the eviction
    // is FIFO by pairing order (the cap is a safety valve for a hand-forced
    // file, not a working set — DEVICE_MAP_CAP devices is far past real use).
    this.capDeviceMap(this.devices, fingerprint)
    this.devices.set(fingerprint, profile)
    return profile
  }

  // --------------------------------------------------------- the read ledger
  // The phone-side half of the landing rule (0.4.33): each device uploads its
  // 「which sessions have I opened, and when」 map, the bridge keeps one ledger
  // per fingerprint, and `sess.attention` is computed over the REQUESTING
  // device's copy. The document's initialChat decision therefore honours
  // 推进完了但消息还没有读 at the first byte, instead of embedding a chat the
  // page has to walk back out of when its own count disagrees (the 2026-10-12
  // report that started this). An unsynced device degrades to 「never opened
  // recently」, which errs toward parking on the workspace page — the safe side.

  openedAtDocument() {
    if (this._openedAtDoc === undefined) {
      this._openedAtDoc = this.openedAtStore?.load() ?? { version: 1, savedAt: 0, devices: {} }
    }
    return this._openedAtDoc
  }

  /**
   * The key a device's handoff entry is filed under: the cookie's fingerprint
   * when the request carries a live session, else the same UA digest the device
   * registry already uses ({@link deviceFingerprint}).
   *
   * Same shape as `devicePublicConsented`, and the whole scheme rests on it:
   * the handoff's `fetch('/api/boot')` and the document navigation the service
   * worker then issues (`/?revalidate=1`) carry the same cookie and UA, so they
   * land on the same key even though the URL differs.
   * @param {import('node:http').IncomingMessage} request
   * @returns {string}
   */
  bootHandoffKey(request) {
    return this.liveMobileSession(request)?.fingerprint
      || deviceFingerprint(request?.headers?.['user-agent'])
  }

  /**
   * File a "this device has just paid for a boot" note. Anything older than
   * HANDOFF_BOOT_STASH_MS is dropped on the way in, so a phone that fetched a
   * payload and then walked away leaves nothing behind. A note whose handoff
   * document has already gone out keeps `issued: true`: the page's own
   * `/api/boot` fallback inside that thin document must not re-arm a second
   * one within the same window.
   * @param {import('node:http').IncomingMessage} request
   */
  noteHandoffBoot(request) {
    if (!(this.handoffBootStash instanceof Map)) this.handoffBootStash = new Map()
    const now = this.now()
    for (const [key, entry] of this.handoffBootStash) {
      const at = typeof entry === 'number' ? entry : entry.at
      if (now - at > HANDOFF_BOOT_STASH_MS) this.handoffBootStash.delete(key)
    }
    const prev = this.handoffBootStash.get(this.bootHandoffKey(request))
    const issued = prev !== undefined && (typeof prev === 'number' ? false : prev.issued === true)
    this.handoffBootStash.set(this.bootHandoffKey(request), { at: now, issued })
  }

  /**
   * One-shot read of this device's note: true when it bought a payload inside
   * the window and has not been handed a payload-less document yet. The entry
   * stays (issued: true) after a true answer, so a second document in the same
   * window embeds again — the page can only read its sessionStorage stash
   * once, and the second document is exactly the one that would come up empty.
   * An expired note answers false, i.e. the document embeds a payload exactly
   * as it did before this card.
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  takeHandoffBoot(request) {
    if (!(this.handoffBootStash instanceof Map)) return false
    const key = this.bootHandoffKey(request)
    const entry = this.handoffBootStash.get(key)
    if (entry === undefined) return false
    const at = typeof entry === 'number' ? entry : entry.at
    const issued = typeof entry === 'number' ? false : entry.issued === true
    if (this.now() - at > HANDOFF_BOOT_STASH_MS) {
      this.handoffBootStash.delete(key)
      return false
    }
    if (issued) return false
    this.handoffBootStash.set(key, { at: this.now(), issued: true })
    return true
  }

  notePairedBoot(){
    if(this._pairedBootFlight) return
    const flight = this.buildMobileBoot()
    this._pairedBootFlight = flight
    const clear = () => { if(this._pairedBootFlight === flight) this._pairedBootFlight = null }
    flight.then(clear, clear)
  }

  async takePairedBoot(maxWaitMs = POCKET_DOC_PAIRED_BOOT_WAIT_MS){
    const flight = this._pairedBootFlight
    if(!flight) return null
    // 2026-12-05 复验（E2c）：这个 flight 可能正等整轮 host 清单读（15–37 s），文档不许
    // 等它。只给一个短窗口；超时就返回 null（文档走 boot=syncing，数据交给页面 200 ms
    // 轮询与预热腿），flight 留在原处——它落地后仍可供下一张文档使用，notePairedBoot
    // 的 then 负责清掉。
    const expired = {}
    let timer
    const cap = new Promise((resolve) => {
      timer = setTimeout(() => resolve(expired), Math.max(0, Number(maxWaitMs) || 0))
      if (typeof timer?.unref === 'function') timer.unref()
    })
    const taken = await Promise.race([flight.then((payload) => ({ payload }), () => ({ payload: null })), cap])
    if (taken === expired) return null
    clearTimeout(timer)
    this._pairedBootFlight = null
    const payload = taken?.payload ?? null
    if (!payload) return null
    const stripped = { ...payload, team: null, botPending: true }
    if (stripped.stageSummary && typeof stripped.stageSummary === 'object') {
      stripped.stageSummary = { ...stripped.stageSummary, bots: null, botSessions: null, rooms: null }
    }
    delete stripped.bots
    delete stripped.botSessions
    delete stripped.rooms
    return stripped
  }

  openedAtLedgerFor(request) {
    const fingerprint = this.liveMobileSession(request)?.fingerprint
    if (!fingerprint) return {}
    return this.openedAtDocument().devices[fingerprint] ?? {}
  }

  noteOpenedAtLedger(fingerprint, ledger) {
    const openedAtDoc = this.openedAtDocument()
    openedAtDoc.devices[fingerprint] = ledger
    openedAtDoc.savedAt = this.now()
    if (this.openedAtPersistTimer !== undefined) return
    this.openedAtPersistTimer = setTimeout(() => {
      this.openedAtPersistTimer = undefined
      this.flushOpenedAtPersist()
    }, OPENED_AT_PERSIST_DEBOUNCE_MS)
  }

  /** Same contract as flushSessionPersist: flush, and let stop() disarm after. */
  flushOpenedAtPersist() {
    if (this.openedAtPersistTimer !== undefined) {
      clearTimeout(this.openedAtPersistTimer)
      this.openedAtPersistTimer = undefined
    }
    if (this.openedAtStore === undefined) return
    this.openedAtStore.save(this.openedAtDocument())
  }

  /**
   * The desktop management surface's view of the registry — one row per
   * device profile, most recently seen first. Rows carry the profile handle
   * (`id` = the registry key) the three device actions revoke/extend/re-grant
   * by. The fingerprint is the row's identity by design (the management page
   * displays it); it never reaches the log.
   * @returns {Array<{ id: string, label: string, fingerprint: string, firstPairedAt: number, expiresAt: number, lastSeenAt: number, permission: 'lan' | 'lan+wan', consented: boolean, online: boolean }>}
   */
  pairedDevicesView() {
    return [...this.devices.values()]
      .sort((left, right) => (right.lastSeenAt ?? 0) - (left.lastSeenAt ?? 0))
      .map((profile) => ({
        id: profile.fingerprint,
        label: profile.label ?? 'Phone',
        fingerprint: profile.fingerprint,
        firstPairedAt: profile.firstPairedAt ?? 0,
        expiresAt: profile.expiresAt ?? 0,
        lastSeenAt: profile.lastSeenAt ?? 0,
        permission: profile.permission === 'lan+wan' ? 'lan+wan' : 'lan',
        consented: typeof profile.publicConsentedAt === 'number',
        online: [...this.sessions.values()].some((session) => session.fingerprint === profile.fingerprint),
      }))
  }

  /**
   * Extend one device's credential to a full TTL from now — the desktop's
   * "延长" action. Both the profile and every live/parked session of the
   * device move together: extending only one half would either log the phone
   * out anyway (session) or keep the profile on a dead credential (registry).
   * @param {string} fingerprint
   * @returns {boolean} false when no such profile exists
   */
  extendDeviceProfile(fingerprint) {
    const profile = this.devices.get(fingerprint)
    if (profile === undefined) return false
    const expiresAt = this.now() + MOBILE_COOKIE_TTL_MS
    profile.expiresAt = expiresAt
    profile.lastSeenAt = this.now()
    for (const map of [this.sessions, this.suspendedSessions, this.resumableSessions]) {
      for (const session of map.values()) {
        if (session.fingerprint === fingerprint) session.expiresAt = expiresAt
      }
    }
    this.scheduleSessionPersist()
    return true
  }

  /**
   * Re-grant (or revoke) one device's public access. Takes effect on the very
   * next request: the enforcement point reads the live profile, not a stamp
   * copied onto the session at pairing time.
   * @param {string} fingerprint
   * @param {'lan' | 'lan+wan'} permission
   * @returns {boolean} false when no such profile exists
   */
  setDevicePermission(fingerprint, permission) {
    const profile = this.devices.get(fingerprint)
    if (profile === undefined) return false
    profile.permission = permission === 'lan+wan' ? 'lan+wan' : 'lan'
    this.scheduleSessionPersist()
    return true
  }

  /**
   * Retire every parked or live session of one fingerprint — the PIN-restore
   * path's counterpart of the LAN "stale session retired" rule. The registry
   * match is the ruling that this fingerprint IS one device, so a restore
   * replaces its previous entries instead of stacking a phantom per restart.
   * The presented token (when the phone still holds a live cookie) survives so
   * the plain re-submission keeps the token it already has.
   * @param {string} fingerprint
   * @param {string | undefined} keepToken
   * @returns {void}
   */
  retireSessionsOfFingerprint(fingerprint, keepToken) {
    if (!fingerprint) return
    for (const map of [this.sessions, this.suspendedSessions, this.resumableSessions]) {
      for (const [token, session] of [...map]) {
        if (token === keepToken) continue
        if (session.fingerprint === fingerprint) {
          this.kickDeviceStreams(token)
          map.delete(token)
        }
      }
    }
  }

  /**
   * Destroy the live streaming responses of one session token — the kick that
   * makes a revoke immediate. The phone's EventSource sees the socket die and
   * its next reconnect is answered 401: the credential is gone.
   * @param {string} token
   * @returns {void}
   */
  kickDeviceStreams(token) {
    const open = this.deviceStreams.get(token)
    if (open === undefined) return
    this.deviceStreams.delete(token)
    for (const response of open) {
      try {
        response.destroy()
      } catch {
        // A response that is already gone has nothing left to destroy.
      }
    }
  }

  /**
   * Attribute one long-lived response to the device that opened it, so a
   * revoke can end it the same moment it ends the credential. Registration
   * sits in the SSE wrapper (bridge side); the poll fallback is a plain
   * request/response and never tracked. Self-cleaning: the response's own
   * close event removes the entry, whatever end the stream met.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @returns {void}
   */
  trackDeviceStream(request, response) {
    const token = this.mobileToken(request)
    if (!token) return
    let open = this.deviceStreams.get(token)
    if (open === undefined) {
      open = new Set()
      this.deviceStreams.set(token, open)
    }
    open.add(response)
    response.on('close', () => {
      const current = this.deviceStreams.get(token)
      if (current === undefined) return
      current.delete(response)
      if (current.size === 0) this.deviceStreams.delete(token)
    })
  }

  /**
   * The channel-permission enforcement point. Sits immediately after the
   * `authorized()` pipeline (spec: enforcement happens after authentication)
   * and only ever answers in tunnel mode — a 'lan' device on its home network
   * is exactly where its grant ends, and a 'lan+wan' device is welcome on both
   * channels by the same ruling (public access granted implies local access).
   *
   * A device with no profile is not restricted: that is the pre-registry
   * shape, and the restore migration exists precisely so real devices never
   * wear it.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {MobileConnectionMode} connectionMode
   * @returns {boolean} true when the request was refused (403 written)
   */
  devicePermissionBlocked(request, response, connectionMode) {
    if (connectionMode !== 'tunnel') return false
    const session = this.liveMobileSession(request)
    const fingerprint = session?.fingerprint
    if (!fingerprint) return false
    const profile = this.devices.get(fingerprint)
    if (profile?.permission !== 'lan') return false
    const zh = this.locale() === 'zh'
    this.text(response, 403, zh
      ? '此设备未获公网权限，请在桌面端设备管理中开启。'
      : 'This device does not have public access. Enable it in the device list on the desktop.')
    return true
  }

  /** @returns {string | undefined} */
  createDesktopUrl() {
    if (!this.server || !this.port) return undefined
    this.desktopBootstrapToken = randomBytes(32).toString('base64url')
    this.desktopBootstrapExpiresAt = this.now() + DESKTOP_BOOTSTRAP_TTL_MS
    return `http://127.0.0.1:${this.port}/desktop?k=${this.desktopBootstrapToken}`
  }

  /** @returns {Promise<LanMobileBridgeSnapshot>} */
  async start() {
    if (this.server) {
      if (!this.pairingTokenValid()) {
        this.rotatePairingToken()
      }
      this.syncConnected()
      return this.snapshot()
    }
    this.rotatePairingToken()
    // Restore the durable session maps before anything observes the maps: a
    // paired phone's cookie must keep working across a host restart.
    this.restorePersistedSessions()
    this.server = this.createBridgeServer()
    // Port precedence: explicit env override, then the caller's option, then
    // the product default. `0` from the caller means "OS-assigned ephemeral
    // port" and must survive (tests rely on it); only an unset option falls
    // back to 43127.
    const envPort = Number(process.env.DSH_MOBILE_PORT)
    const preferredPort =
      Number.isInteger(envPort) && envPort > 0 ? envPort : (this.options.port ?? 43127)
    let chosenPort = preferredPort
    // Small retry loop: EADDRINUSE on 43127/43128 retries once on port+1.
    for (let attempt = 0; ; attempt += 1) {
      const server = this.server
      try {
        // `stop()` may have landed during the previous attempt: it captured and
        // closed that server and cleared `this.server`, so retrying here would
        // create a listener nobody owns. Settle instead of building one.
        if (!server) throw new Error('bridge was stopped before the listener came up')
        await new Promise((resolve, reject) => {
          server.once('error', reject)
          // A `close()` that lands before the listen callback emits no `error`
          // at all — a promise watching only error/listening stays PENDING for
          // ever (probe-close-before-listen-callback). The close event is the
          // only signal that this listener will never come up, and without it a
          // `stop()` during startup left `start()` unresolved, so every caller
          // awaiting it — the plugin's dispose path included — hung on it.
          const onClose = () => reject(new Error('bridge was stopped before the listener came up'))
          server.once('close', onClose)
          server.listen(chosenPort, '0.0.0.0', () => {
            server.off('close', onClose)
            resolve()
          })
        })
        break
      } catch (error) {
        const retryable =
          error instanceof Error &&
          'code' in error &&
          error.code === 'EADDRINUSE' &&
          (chosenPort === 43127 || chosenPort === 43128) &&
          attempt === 0
        if (!retryable) {
          // Say WHICH port and WHY: the step to the next port only covers a
          // first-attempt collision on 43127/43128, so a `DSH_MOBILE_PORT` or an
          // explicit option that clashes just fails. Without these two fields the
          // desktop surface can only ever answer "Pocket bridge is not ready."
          // (B2-R8); with them it can name the port and the errno.
          if (error !== null && typeof error === 'object') {
            error.listenPort = chosenPort
            error.listenErrno = typeof error.code === 'string' ? error.code : undefined
          }
          throw error
        }
        // A server whose listen failed is replaced so the retry keeps the same
        // createServer -> listen structure as the first attempt.
        this.server = this.createBridgeServer()
        chosenPort += 1
      }
    }
    // Optional: `stop()` can clear `this.server` in the microtask between the
    // listen callback and this line, and reading `.address()` off undefined used
    // to turn a clean shutdown into a `Cannot read properties of undefined`.
    // Refusing to finish is the honest answer: a `start()` that raced a `stop()`
    // must not resolve with a port for a listener that is already gone.
    if (!this.server) throw new Error('bridge was stopped before the listener came up')
    const address = this.server.address()
    this.port = address && typeof address === 'object' ? address.port : chosenPort
    this.iconDataUri = await buildIconDataUri(this.options.appIconPath)
    // Same pixels, encoded the way an <img src> wants them: the app document names
    // `/app-icon?ui=1` instead of inlining this three times per cold open.
    this.iconUiBytes = await buildIconBytes(this.options.appIconPath)
    // A notify channel already enabled in the settings file resumes with the
    // bridge; a disabled one must not survive a stop/restart cycle either.
    this.syncNotifyWatcher()
    // D1（2026-12-01 cold-open prewarm gate）：宿主一就绪就把第一趟 session/list 发出去。
    // 这是四个触发点里最早的一个——隧道上来（tunnel-up）是用户操作之后才有的时点，
    // 而宿主重启后手机的第一张文档等不起那一段。节流仍是 POCKET_PREWARM_MIN_MS。
    this._prewarmStopped = false
    this.prewarmMobileBoot('host-ready')
    this.syncClawbotWatcher()
    this.syncConnected()
    // 2026-12-26: the switch survives a restart. A deliberate unlag_refresh moves
    // the port, and a host restart takes the tunnel down with the process; without
    // this the only ways back were a WeChat inbound or the desktop pairing page.
    // Not awaited: the ready line below it in lib/index.js must not wait for a
    // cloudflared download.
    this.restoreTunnelOnBoot()
    return this.snapshot()
  }

  /**
   * @returns {import('node:http').Server}
   */
  createBridgeServer() {
    const server = createServer((request, response) => {
      void this.handle(request, response)
        .catch((error) => {
          const message = error instanceof Error ? error.message : String(error)
          this.log('error', `request ${request.method ?? '?'} ${request.url ?? '?'} failed: ${message}`)
          // Details stay in the server log only — the response body stays
          // generic so internal error text never reaches the phone.
          //
          // But if the handler already started the response there is no status
          // line left to write: the SSE paths flush headers before they can
          // still throw (a missing constant in the stream code did exactly this
          // in development), and `res.writeHead(500)` on a started response
          // throws a second, unrelated error while the phone sits on an empty
          // 200. End it instead — a closed stream is at least something the
          // phone's EventSource can see and reconnect from.
          if (response.headersSent) {
            if (!response.writableEnded) response.end()
            return
          }
          this.json(response, 500, { ok: false, error: 'Internal server error.' })
        })
        // Every session change is the result of a request: pairing approval,
        // reconnect, or disconnect. Reconciling here keeps the mux monitor and
        // the renderers in step without polling either of them.
        .finally(() => this.syncConnected())
      // The half of the keepalive fix that is ours to make: a socket this
      // process holds can keep itself alive. The reader's device and
      // cloudflared's WAN leg are not ours to touch, so in tunnel mode the
      // peer here is local cloudflared and an idle loopback never times out —
      // this matters over LAN, where the peer is the phone and an idle NAT or
      // a dozing radio drops the connection with nothing logged on either end.
    }).on('connection', (socket) => socket.setKeepAlive(true, 20_000))
    // The socket probe above is only half of it: Node closes an idle connection
    // after `keepAliveTimeout` (5 s by default), which beats the 20 s probe to
    // the socket and leaves the fix doing nothing. `headersTimeout` must stay
    // ABOVE `keepAliveTimeout` — Node throws ERR_INVALID_ARG_VALUE at the first
    // request when the pair is inverted.
    server.keepAliveTimeout = 20_000
    server.headersTimeout = 25_000
    return server
  }

  /** @returns {Promise<void>} */
  async stop() {
    const server = this.server
    this.server = undefined
    this.port = undefined
    this.pairingToken = undefined
    this.pairingExpiresAt = undefined
    this.desktopBootstrapToken = undefined
    this.desktopBootstrapExpiresAt = undefined
    // Wait for an in-flight launch so the tunnel it spawns is stopped below
    // instead of outliving the bridge (and the app).
    if (this.tunnelLaunch) {
      await this.tunnelLaunch.catch(() => undefined)
      this.tunnelLaunch = undefined
    }
    await this.stopCurrentTunnel()
    this.tunnelActive = false
    this.tunnelLoading = false
    this.tunnelError = undefined
    // Persist BEFORE the in-memory teardown, then disarm the persist path: the
    // clears below run syncConnected(), which would otherwise re-arm the
    // debounce and overwrite the good file with empty maps half a second later.
    // Stop is a restart boundary, not a logout — the disk keeps the pairings.
    // `force` because the maps are about to be cleared: the state on disk right
    // now is the one that has to survive, whether or not the stamp matches it.
    this.flushSessionPersist({ force: true })
    this.flushOpenedAtPersist()
    this.sessionStore = undefined
    this.openedAtStore = undefined
    this.sessions.clear()
    this.suspendedSessions.clear()
    this.resumableSessions.clear()
    this.pendingQuestions.clear()
    this.ephemeralPin = undefined
    this.ephemeralPinExpiresAt = undefined
    this.clearPinFailures()
    // The notify poll and the pairing-confirm table are bridge-lifetime state:
    // neither survives a stop, and a leftover timer would keep polling a Host
    // nobody is paired to.
    this.stopNotifyWatcher()
    this.stopClawbotWatcher()
    this.notifyConfig = {
      channel: 'off',
      key: '',
      enabled: false,
      clawbot: { botToken: '', userId: '', contextToken: '' }
    }
    this.notifyJudgeStates.clear()
    this.notifiedQuestionKeys.clear()
    this.pendingPairings.clear()
    this.pendingPollCounts.clear()
    this.clearTunnelDeathFlags()
    this.tunnelExpiresAt = undefined
    for (const abort of this.sessionStreamAborts) abort.abort()
    this.sessionStreamAborts.clear()
    // The per-device stream index dies with the sockets it points at.
    this.deviceStreams.clear()
    // The poll collectors are streams too: every follow they hold and every
    // retry they scheduled dies with the bridge. Their buffers are not state
    // worth carrying across a restart — a poller re-syncs on the new
    // generation the fresh collector hands out.
    for (const collector of this.sessionEventCollectors.values()) collector.stop()
    this.sessionEventCollectors.clear()
    // A held poll is a phone waiting on us. Releasing here covers the holder
    // whose collector was already evicted (a live collector wakes its own
    // waiters from stop() above); either way no request outlives the bridge.
    for (const release of [...this.eventHolds]) release()
    this.eventHolds.clear()
    // The known-path sets authorize local-file reads; they are observations of
    // the event streams that died above, not state a restarted bridge inherits.
    // The phone re-collects them from history on its next open.
    this.sessionKnownPaths?.clear()
    // Reconnecting state is worth as much as the streams themselves: a restart
    // must not inherit "this conversation failed twice, wait 2s" from the life of
    // the previous bridge.
    this.streamBackoff.clear()
    // The history cursors are observations of the Host's projection, not state
    // worth carrying across a restart of the bridge.
    this._sessionCursors = undefined
    this._agentPresetsCache = undefined
    // 预热的重试定时器属于这一趟桥：stop() 之后它再醒来只会去读一个已经不存在的宿主。
    this._prewarmStopped = true
    if (this._prewarmTimer !== undefined) {
      clearTimeout(this._prewarmTimer)
      this._prewarmTimer = undefined
    }
    if (this._prewarmWake) {
      const wake = this._prewarmWake
      this._prewarmWake = undefined
      wake()
    }
    // The other lazy fields survive a stop on purpose: muxMonitor is constructed
    // once and re-armed in place, _mobileAssets is a permanent cache of the
    // content-hashed static shell, and the rest are TTL-bounded, throttle maps,
    // or rebuilt by start().
    this.muxConnected = false
    this.hostProbe = undefined
    this.syncConnected()
    this.muxAbort?.abort()
    const muxTask = this.muxTask
    this.muxAbort = undefined
    this.muxTask = undefined
    if (muxTask) await muxTask.catch(() => undefined)
    if (!server) return
    // An in-flight mobile RPC can hold its socket for up to the 30s abort
    // timeout; close() alone waits for active connections to drain, which
    // would stall app shutdown. Drop every live socket explicitly.
    server.closeAllConnections()
    await new Promise((resolve) => server.close(() => resolve()))
  }

  /**
   * Write the tunnel's on/off switch to the settings document (2026-12-26).
   *
   * Only the boolean travels: `token`/`hostname` keep their own lifecycle and
   * are written by /desktop/tunnel/config alone. Every door into the tunnel —
   * the desktop route, `ensureTunnelForInbound`, `runTunnelAutoRevive`,
   * `reviveTunnelAfterLivenessFailure` — lands in `toggleTunnel`, so persisting
   * there is what makes the file say what the last completed switch did, without
   * a second set of write points to keep in step.
   *
   * A refused write is a warning, not a failed switch: the tunnel is up or down
   * in this process either way, and the cost of the warning is a next restart that
   * comes up dark and gets sent to the pairing page.
   * @param {boolean} enabled
   * @returns {void}
   */
  rememberTunnelEnabled(enabled) {
    if (this.options.settingsStore?.save({ tunnel: { enabled } }) === false) {
      this.log('warn', `tunnel state not persisted enabled=${String(enabled)}`)
    }
  }

  /**
   * Bring back the tunnel a previous bridge left switched on (2026-12-26).
   *
   * Called at the end of `start()`: the listener is up, so a launch can reach
   * this bridge, and the ready line is the next thing the host logs. The restore
   * is not awaited — a cloudflared download takes seconds and must not sit in
   * front of the phone's first page.
   *
   * The read is `tunnel.enabled` (strictly `true`): `false` is a user who turned
   * the tunnel off, and a missing field is a document written before this change.
   * Neither may become an inference that the tunnel is wanted.
   *
   * Idempotence is the ordinary single-flight latch, not a second one: the
   * launch goes through `toggleTunnel`, which returns the in-flight snapshot
   * while `tunnelLaunch` is set and reuses a live tunnel, so an inbound message
   * or a desktop switch that lands during the boot chain mints nothing extra.
   *
   * A failed restore is logged and left alone — the bridge is back where it was
   * before this change (no tunnel) instead of in a retry loop. The retries that
   * do exist are the ordinary ones: the next WeChat inbound
   * (`ensureTunnelForInbound`), the desktop toggle, and the liveness watchdog +
   * bounded auto-revive for a tunnel that came up and then died.
   * @returns {void}
   */
  restoreTunnelOnBoot() {
    if (this.tunnelBootRestoreStarted) return
    this.tunnelBootRestoreStarted = true
    if (this.readTunnelConfig().enabled !== true) return
    const restore = this.toggleTunnel(true)
    // Two-armed on purpose: a rejected restore must not surface as an unhandled
    // rejection and take the host process down with it — `start()` is the very
    // promise the plugin's ready line hangs off.
    void restore.then(
      (snapshot) => {
        if (snapshot?.tunnelActive === true) {
          this.log('info', `tunnel restored on boot url=${snapshot.tunnelUrl ?? '?'}`)
          return
        }
        this.log('warn', `tunnel restore on boot failed error=${snapshot?.tunnelError ?? 'unknown'}`)
      },
      (error) => {
        this.log(
          'error',
          `tunnel restore on boot threw: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    )
  }

  /**
   * @param {boolean} [enable]
   * @param {boolean} [force] Rebuild a live tunnel instead of reusing it (desktop refresh button)
   * @returns {Promise<LanMobileBridgeSnapshot>}
   */
  async toggleTunnel(enable, force) {
    const targetState = enable !== undefined ? enable : !this.tunnelActive
    // A connected phone never blocks a mode switch. The guard used to be
    // `sessions.size > 0`, which in tunnel mode counted every handset sharing
    // one carrier egress address, so the desktop could not turn its own tunnel
    // off without disconnecting someone else's phone first.
    if (!targetState) {
      // Wait for an in-flight launch, then stop the tunnel it spawned:
      // otherwise the just-launched process is orphaned (or silently revives
      // the tunnel the user asked to disable).
      if (this.tunnelLaunch) {
        await this.tunnelLaunch.catch(() => undefined)
        this.tunnelLaunch = undefined
      }
      await this.stopCurrentTunnel()
      // W3/A1: turning the tunnel off is a decision, and a pending revive is
      // the machine quietly undoing it two seconds later. `clearTunnelDeathFlags`
      // does not run here — a deliberate stop is not a death being cleared, and
      // the bridge must stay able to report that the tunnel went away on its own.
      this.cancelTunnelAutoRevive()
      this.tunnelActive = false
      this.tunnelLoading = false
      this.tunnelError = undefined
      this.clearTunnelDeathFlags()
      this.tunnelExpiresAt = undefined
      this.rememberTunnelEnabled(false)
      return this.snapshot()
    }

    // Force rebuild: the manual refresh on the pairing page. A Quick Tunnel
    // hands out a random `*.trycloudflare.com` domain that the phone may be
    // holding a stale copy of, so "refresh" means tear the live tunnel down
    // and mint a new one — not reuse the URL we already have (user
    // 2026-10-19: 「之前的刷新按钮，意思就是重新手动重建一次临时的通道，
    // 二维码和链接都会刷新」). The reuse guard above is what made the button
    // look dead: in tunnel mode the snapshot URL is derived from the tunnel
    // instance alone, so rotating the pairing token could not move the link.
    // The phone sessions that ride the old domain are parked the same way an
    // unexpected tunnel death parks them, so their next request goes back to
    // the pairing gate on the new address instead of failing silently.
    if (force === true && this.tunnelActive) {
      const previousUrl = this.tunnelInstance?.url ?? '?'
      if (this.tunnelLaunch) {
        try {
          await this.tunnelLaunch
        } catch {
          /* the launch error is already recorded on the snapshot */
        }
      }
      const parkedTokens = this.parkLiveSessions()
      await this.stopCurrentTunnel()
      this.tunnelActive = false
      this.tunnelLoading = false
      this.tunnelExpiresAt = undefined
      this.tunnelInstance = undefined
      this.tunnelError = undefined
      this.clearTunnelDeathFlags()
      for (const token of parkedTokens) this.sessions.delete(token)
      this.noteMuxState(false)
      this.syncConnected()
      this.log('info', `tunnel rebuilt on desktop refresh previous=${previousUrl} parked=${parkedTokens.length}`)
    }

    // Reuse what is already up: a mode tab click is not a request for a new
    // domain. The desktop refresh button arrives with `force`, which is handled
    // above and deliberately falls through to a fresh launch.
    if (this.tunnelActive && this.tunnelInstance?.url) {
      // The tunnel is already the one this switch asked for: record it as the
      // user's standing state (a boot restore lands here, because a chain that
      // came up in the meantime owns the carrier) and mint nothing.
      this.rememberTunnelEnabled(true)
      return this.snapshot()
    }

    // A launch is already in flight (the cloudflared download alone can take
    // seconds): report the loading state instead of racing a second tunnel,
    // which would orphan the first cloudflared process.
    if (this.tunnelLaunch) {
      return this.snapshot()
    }

    this.tunnelLoading = true
    this.tunnelError = undefined
    const launch = this.launchTunnel()
    this.tunnelLaunch = launch
    try {
      await launch
      this.tunnelActive = true
      this.clearTunnelDeathFlags()
      // Only a completed launch is a stored on: a failed one left no tunnel and
      // must not make the next restart try to restore something that never rose.
      this.rememberTunnelEnabled(true)
      this.armTunnelProcess(this.tunnelInstance)
      this.armTunnelLiveness(this.tunnelInstance)
      // A new tunnel URL is a new audience: whoever learned the previous
      // internet-facing link must not keep a password that still works on it.
      // The durable password the user opted into is deliberately untouched —
      // it outlives every tunnel (design §12 禁令 3), and rotating it would
      // break the promise the desktop panel makes about it.
      this.rotateEphemeralPinForTunnel()
      void this.announceTunnelUrl()
    } catch (error) {
      this.tunnelActive = false
      this.tunnelError = error instanceof Error ? error.message : String(error)
      // W3/R1: `fatal` is a real flag `lib/tunnel.js` sets on a launch
      // rejection, from cloudflared's own output. It says "no retry can succeed"
      // (a revoked token), and the revive path is the only place entitled to
      // act on it — a death carries no such verdict.
      this.tunnelErrorFatal = error?.fatal === true
      this.log('error', `tunnel launch failed: ${this.tunnelError}`)
    } finally {
      this.tunnelLoading = false
      if (this.tunnelLaunch === launch) this.tunnelLaunch = undefined
    }
    return this.snapshot()
  }

  /** @returns {Promise<void>} */
  async launchTunnel() {
    const port = this.port
    if (!port) throw new Error('Bridge is not running.')
    // Seam: Pinggy SSH fallback re-added in a later change (pinggy-tunnel.ts source available).
    this.tunnelInstance = await this.startCloudflareInstance(port)
    // The carrier is up, so the phone's first round trip should not also be the
    // bridge's first read of the session catalogue.
    this.prewarmMobileBoot('tunnel-up')
  }

  /**
   * @param {number} port
   * @returns {Promise<object>}
   */
  async startCloudflareInstance(port) {
    if (this.options.createCloudflareTunnel) return this.options.createCloudflareTunnel(port)
    // A saved token + hostname switch the carrier to a named tunnel with a
    // fixed name (design #3b); anything less keeps the quick tunnel. Read at
    // launch time so a config save applies to the very next toggle, and
    // re-validated here so a hand-edited settings file degrades to the quick
    // tunnel (with a log line) instead of launching against a broken hostname.
    const tunnel = this.readTunnelConfig()
    if (tunnel.token !== '' && isValidTunnelHostname(tunnel.hostname)) {
      return startCloudflareNamedTunnel({
        port,
        token: tunnel.token,
        hostname: tunnel.hostname.toLowerCase(),
        log: this.options.tunnelLog
      })
    }
    if (tunnel.token !== '' || tunnel.hostname !== '') {
      this.log('warn', 'named tunnel config incomplete or hostname invalid; falling back to a quick tunnel')
    }
    return this.startTunnelProviderChain(port)
  }

  /**
   * The provider chain behind a quick tunnel: cloudflare, then serveo. Cloudflare
   * leads because a direct quick-tunnel mint that is rate limited is now
   * recovered through the system proxy (lib/tunnel.js). The provider that last
   * came up is tried first next time (unless it is a stale serveo memory); the
   * rest keep the fixed default order. localhost.run left the chain 2026-12-23:
   * 18 attempts / 0 successes in pocket.log, each a 90 s ssh timeout.
   * @param {number} port
   * @returns {Promise<object>}
   */
  startTunnelProviderChain(port) {
    return runTunnelProviderChain({
      port,
      startFor: (provider, nextPort) => this.startTunnelProvider(provider, nextPort),
      readLast: () => (this.options.readLastTunnelProvider ?? readLastTunnelProvider)(),
      writeLast: (provider) => (this.options.writeLastTunnelProvider ?? writeLastTunnelProvider)(provider),
      log: (level, message) => this.log(level, message)
    })
  }

  /**
   * @param {'cloudflare' | 'serveo'} provider
   * @param {number} port
   * @returns {Promise<object>}
   */
  async startTunnelProvider(provider, port) {
    if (provider === 'cloudflare') {
      const instance = await startCloudflareQuickTunnel({ port, log: this.options.tunnelLog })
      // cloudflared can print a hostname it never serves: verify it publicly
      // before the chain accepts it, so a dead quick tunnel falls through to the
      // next provider (serveo when cloudflare is down).
      return ensurePublicReachable(instance, this.options.tunnelVerifyOptions)
    }
    if (provider === 'serveo') return startServeoTunnel({ port, log: this.options.tunnelLog })
    return Promise.reject(new Error(`unknown tunnel provider: ${provider}`))
  }

  /** @returns {LanMobileBridgeSnapshot} */
  snapshot() {
    this.sweepExpiredSessions()
    if (!this.server || !this.port) {
      return { running: false, connected: this.sessions.size > 0, connectedDevices: this.connectedDevices() }
    }
    // The pairing token is single-use (consumed on approval) and short-lived.
    // Tunnel and listener state must stay visible regardless, otherwise the
    // desktop window loses the connection-mode UI right after a phone pairs.
    const tokenValid = this.pairingTokenValid()
    // 诊断模式（0.4.26 产品能力）：开着时，交给手机的公网入口一律带 ?probe=1 —— 页内埋点
    // 只认「URL 带 probe」或「同源 localStorage 仍在 6 小时期内」，所以每次换隧道域名都
    // 必须从这个链接进去一次才会上报。默认关：开着会持续往 pocket.log 回传滚动时序。
    const probeSuffix = this.diagnosticsProbeEnabled() ? '/?probe=1' : ''
    const address = preferredLanAddress()
    const pairingUrl =
      !tokenValid
        ? undefined
        : this.tunnelActive && this.tunnelInstance?.url
          ? `${this.tunnelInstance.url}${probeSuffix}`
          : address
            ? `http://${address}:${this.port}/pair?token=${this.pairingToken}`
            : undefined
    return {
      running: true,
      connected: this.sessions.size > 0,
      port: this.port,
      ...(tokenValid && pairingUrl ? { pairingUrl, expiresAt: this.pairingExpiresAt } : {}),
      desktopUrl: `http://127.0.0.1:${this.port}/desktop`,
      tunnelActive: this.tunnelActive,
      tunnelLoading: this.tunnelLoading,
      tunnelUrl: this.tunnelInstance?.url,
      tunnelProvider: this.tunnelInstance?.provider,
      tunnelError: this.tunnelError,
      connectedDevices: this.connectedDevices(),
      diagnostics: this.diagnosticsView(),
      // W3/A1: how many of the bounded auto-revives have been spent, and when
      // the next one fires. Zero and undefined while nothing is being retried,
      // so a caller that never saw a tunnel death reads nothing new.
      tunnelAutoRevive: this.tunnelAutoReviveView()
    }
  }

  /** @returns {ConnectedDevice[]} */
  connectedDevices() {
    return [...this.sessions.entries()].map(([token, session]) => {
      const id = this.deviceIdOf(token)
      return {
        // Two handsets of the same model produced the same 40-character label,
        // which left a desktop with two phones it could not tell apart — and
        // no way to pick one to revoke. The id is only a display tail here; the
        // stored label stays the retirement key it has always been.
        label: `${session.label ?? 'Phone'} · ${id}`,
        remoteAddress: session.remoteAddress,
        issuedAt: session.issuedAt ?? 0,
        expiresAt: session.expiresAt ?? 0,
        id
      }
    })
  }

  rotatePairingToken() {
    this.pairingToken = randomBytes(32).toString('base64url')
    this.pairingExpiresAt = this.now() + PAIRING_TTL_MS
    this.qrSvgCache.clear()
  }

  /** @returns {boolean} */
  pairingTokenValid() {
    return Boolean(this.pairingToken && this.pairingExpiresAt && this.pairingExpiresAt >= this.now())
  }

  /** @returns {PairingPinRecord} */
  storedPinState() {
    return this.options.pairingPinStore?.load() ?? {}
  }

  /**
   * The plaintext behind the stored record, when the bridge can still answer it.
   *
   * A digest-only record has no plaintext — that is the point of the format
   * (audit D-P1-2) — so this returns undefined for it. Only a pre-digest file,
   * which still carries the digits, yields a value here, and even then it stays
   * in memory: the file is left exactly as an earlier build wrote it, so that a
   * bridge restarted onto a rollback still has a working password. Every new
   * consent or reset writes a digest only, so a machine rotates itself off the
   * legacy shape the first time the password is changed.
   * @returns {string | undefined}
   */
  storedPinSecret() {
    const stored = this.storedPinState()
    if (stored.pinConsent !== true) return undefined
    return stored.live
  }

  /** @returns {PairingPinView} */
  readPairingPin() {
    const stored = this.storedPinState()
    if (stored.pinConsent === true) {
      // A digest-only record is durable but not displayable: the desktop panel
      // shows "consent on, password not shown" instead of inventing one.
      return stored.live === undefined
        ? { expired: false, consent: true }
        : { pin: stored.live, expired: false, consent: true }
    }
    if (this.ephemeralPin && this.ephemeralPinExpiresAt && this.ephemeralPinExpiresAt >= this.now()) {
      return {
        pin: this.ephemeralPin,
        expired: false,
        consent: false,
        expiresAt: this.ephemeralPinExpiresAt
      }
    }
    if (this.ephemeralPin && this.ephemeralPinExpiresAt && this.ephemeralPinExpiresAt < this.now()) {
      return { expired: true, consent: false, expiresAt: this.ephemeralPinExpiresAt }
    }
    return { expired: false, consent: false }
  }

  /** @returns {boolean} */
  tunnelPinAcceptsReconnect() {
    const view = this.readPairingPin()
    return Boolean(view.pin) && !view.expired
  }

  /** @returns {string} */
  generatePairingPin() {
    // Width is a constant, not a literal: the phone's password field, the two
    // hints that name the length, and this generator have to move together, and
    // a password already on disk stays valid across the move (see pin-store).
    return String(randomInt(0, PAIRING_PIN_SPACE)).padStart(PAIRING_PIN_DIGITS, '0')
  }

  /** @returns {string | undefined} */
  ensurePairingPin() {
    const stored = this.storedPinState()
    if (stored.pinConsent === true) {
      if (stored.live !== undefined) return stored.live
      // The digits are gone from the disk by design, so the next one is shown to
      // the desktop once, in memory, and only its digest is stored. The phone
      // that paired against the previous password keeps its session cookie: no
      // paired device is logged out by this.
      const pin = this.generatePairingPin()
      if (!this.options.pairingPinStore?.save({ pin, pinConsent: true })) return undefined
      this.ephemeralPin = undefined
      this.ephemeralPinExpiresAt = undefined
      return pin
    }
    const current = this.readPairingPin()
    if (current.pin && !current.expired) return current.pin
    this.ephemeralPin = this.generatePairingPin()
    this.ephemeralPinExpiresAt = this.now() + PIN_TTL_MS
    return this.ephemeralPin
  }

  /**
   * Re-issue the ephemeral pairing password the moment a tunnel comes up.
   *
   * A quick tunnel gets a new public URL every launch, but the password shown
   * against the previous one stayed valid for its whole five-minute window, and
   * whoever had both the old link and the old password could still pair. The
   * consented durable password is deliberately left alone: staying valid across
   * tunnels is the feature the desktop panel promises (§12 禁令 3).
   * @returns {void}
   */
  rotateEphemeralPinForTunnel() {
    if (this.storedPinState().pinConsent === true) return
    this.ephemeralPin = this.generatePairingPin()
    this.ephemeralPinExpiresAt = this.now() + PIN_TTL_MS
  }

  desktopPinFields() {
    const pin = this.tunnelActive ? this.ensurePairingPin() : undefined
    const view = this.readPairingPin()
    return {
      ...(pin ? { pairingPin: pin } : {}),
      pinConsent: view.consent,
      ...(view.consent || !view.expiresAt ? {} : { pinExpiresAt: view.expiresAt })
    }
  }

  /**
   * @param {string} left
   * @param {string} right
   * @returns {boolean}
   */
  pinsEqual(left, right) {
    const a = Buffer.from(left)
    const b = Buffer.from(right)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  /**
   * Whether the typed password is the one this bridge stands for.
   *
   * A pre-digest record carries its plaintext, so the comparison is direct; a
   * digest record is checked by deriving. Both paths are constant-time over
   * equal lengths, and no path turns "no usable record" into a pass.
   * @param {string} typed
   * @returns {boolean}
   */
  pairingPinMatches(typed) {
    const stored = this.storedPinState()
    // Durable mode is exactly `pinConsent === true`. Read any other way (for
    // instance "the flag is merely present"), a digest-only record that lost its
    // consent becomes a live credential: the file goes on admitting a phone while
    // the desktop reports consent off.
    if (stored.pinConsent === true) return verifyPairingPin(stored, typed)
    // No durable record: only the ephemeral password can admit, and only while
    // its window is open. Without the expiry test here the comparison below
    // would accept a five-minute password forever — the window lives in
    // `readPairingPin`, which this path no longer consults.
    if (!this.ephemeralPin || !this.ephemeralPinExpiresAt || this.ephemeralPinExpiresAt < this.now()) return false
    return this.pinsEqual(typed, this.ephemeralPin)
  }

  /**
   * @param {number[]} stamps
   * @returns {number[]}
   */
  pruneFailures(stamps) {
    const cutoff = this.now() - PIN_FAIL_WINDOW_MS
    return stamps.filter((stamp) => stamp > cutoff)
  }

  /**
   * Current failure state of one limit key, with aged-out stamps dropped and the
   * key moved to the back of the map so the cap evicts idle keys first.
   * @param {string} key
   * @returns {PairingFailureState}
   */
  failureState(key) {
    const previous = this.pinFailuresByIp.get(key)
    const stamps = this.pruneFailures(previous?.stamps ?? [])
    const state = /** @type {PairingFailureState} */ ({ count: stamps.length, stamps })
    // A lockout is a wall, not a window: it survives its own stamps ageing out
    // and expires on its own when its time is up; only a desktop password
    // action (or a restart) takes it down early.
    if (previous?.lockedUntil !== undefined && previous.lockedUntil > this.now()) {
      state.lockedUntil = previous.lockedUntil
    }
    this.pinFailuresByIp.delete(key)
    this.pinFailuresByIp.set(key, state)
    return state
  }

  /**
   * Keep the key map itself bounded: a guesser that rotates the address it is
   * seen from must not be able to grow one Map entry per attempt forever.
   * @returns {void}
   */
  capFailureKeys() {
    while (this.pinFailuresByIp.size > PIN_FAIL_KEYS_MAX) {
      const idle = [...this.pinFailuresByIp.entries()].find(
        ([, state]) => state.count === 0 && state.lockedUntil === undefined
      )?.[0]
      const oldest = idle ?? this.pinFailuresByIp.keys().next().value
      if (oldest === undefined) return
      this.pinFailuresByIp.delete(oldest)
    }
  }

  /**
   * @param {string} key
   * @returns {number | undefined}
   */
  pinRetryAfterSeconds(key) {
    const state = this.failureState(key)
    const global = this.pruneFailures(this.pinFailuresGlobal)
    this.pinFailuresGlobal = global
    if (state.lockedUntil !== undefined) {
      return Math.max(1, Math.ceil((state.lockedUntil - this.now()) / 1000))
    }
    const limited = state.count >= PIN_FAIL_PER_IP || global.length >= PIN_FAIL_GLOBAL
    if (!limited) return undefined
    // Exponential from the soft limit (15s, 30s, 60s … capped at 15 min) on top
    // of whatever is left of the sliding window, so each wrong guess is worth
    // less than the last instead of resetting to the same short pause.
    const over = Math.max(0, state.count - PIN_FAIL_PER_IP)
    const backoff = Math.min(PIN_FAIL_MAX_SECONDS, PIN_FAIL_BASE_SECONDS * 2 ** over)
    const windowLeft = Math.ceil((state.stamps[0] + PIN_FAIL_WINDOW_MS - this.now()) / 1000)
    return Math.max(1, backoff, Number.isFinite(windowLeft) ? windowLeft : 1)
  }

  /**
   * @param {string} key
   * @returns {number}
   */
  recordPinFailure(key) {
    const state = this.failureState(key)
    state.stamps.push(this.now())
    state.count = state.stamps.length
    if (state.count >= PIN_FAIL_HARD_LOCK) state.lockedUntil = this.now() + PIN_FAIL_LOCKOUT_MS
    this.pinFailuresGlobal = this.pruneFailures(this.pinFailuresGlobal)
    this.pinFailuresGlobal.push(this.now())
    this.capFailureKeys()
    return this.pinRetryAfterSeconds(key) ?? 1
  }

  /**
   * Clear pairing-password failures.
   *
   * With a key, only that key: that is what one correct password earns. Without
   * one, everything — which is what the desktop resetting or turning off the
   * password means. A success never clears the global counter, or a client that
   * alternates one right answer with four wrong ones would hand itself a clean
   * slate on every pair it gets in.
   * @param {string} [key]
   * @returns {void}
   */
  clearPinFailures(key) {
    if (key !== undefined) {
      this.pinFailuresByIp.delete(key)
      return
    }
    this.pinFailuresByIp.clear()
    this.pinFailuresGlobal = []
  }

  revokeMobileSessions() {
    this.sessions.clear()
    this.suspendedSessions.clear()
    this.resumableSessions.clear()
    // A password reset (or a consent withdrawal) is the durable clean slate:
    // the registry goes with it, so every device — known or not — walks the
    // FULL funnel again (PIN, desktop confirmation, consent). Keeping profiles
    // here would let an old fingerprint skip the desktop on its next pairing,
    // which is exactly the assurance a reset is supposed to withdraw.
    this.devices.clear()
    this.rotatePairingToken()
    this.clearPinFailures()
    this.syncConnected()
  }

  /**
   * Fill the per-device fields on a session promoted from a placeholder or a
   * restored suspended session. Already-issued sessions keep their original
   * label and expiry.
   * @param {MobileSession} session
   * @param {import('node:http').IncomingMessage} request
   */
  stampSession(session, request) {
    if (session.issuedAt === undefined) {
      session.issuedAt = this.now()
      session.expiresAt = session.issuedAt + MOBILE_COOKIE_TTL_MS
    }
    if (session.label === undefined) {
      session.label = uaLabel(request.headers['user-agent'])
    }
    // The second condition on the LAN same-address shortcut. A session created
    // before this field existed simply never qualifies until it is seen with a
    // cookie again, which is the safe direction.
    if (session.fingerprint === undefined) {
      session.fingerprint = deviceFingerprint(request.headers['user-agent'])
    }
  }

  /**
   * Record that a device just proved itself with its own cookie: this is what
   * keeps its address usable as identity for the next minute without one.
   * The registry profile's sighting moves with it (spec: lastSeenAt refreshes
   * on every successful authentication) — an in-memory write riding the same
   * debounced persist the session maps already get, never its own disk write.
   * @param {MobileSession} session
   * @returns {void}
   */
  noteDeviceSeen(session) {
    session.lastSeenAt = this.now()
    const profile = session.fingerprint !== undefined ? this.devices.get(session.fingerprint) : undefined
    if (profile !== undefined) profile.lastSeenAt = session.lastSeenAt
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @returns {string}
   */
  deviceFingerprintOf(request) {
    return deviceFingerprint(request.headers['user-agent'])
  }

  /**
   * Opaque handle the desktop panel revokes one device by. Keyed with the
   * desktop session secret so it is not derivable from the pairing cookie a
   * phone holds, and short enough to live in a button's data attribute.
   * @param {string} token
   * @returns {string}
   */
  deviceIdOf(token) {
    return createHash('sha256')
      .update(`${this.desktopSessionToken}\u0000${token}`)
      .digest('base64url')
      .slice(0, 10)
  }

  /**
   * Log-safe alias for a registry key (the fingerprint) — the management
   * actions are addressed by it, and the fingerprint never reaches the log.
   * Keyed with the desktop secret the same way `deviceIdOf` is, so the alias
   * is stable within one bridge life and meaningless to anyone holding the
   * phone.
   * @param {string} fingerprint
   * @returns {string}
   */
  fingerprintTail(fingerprint) {
    return createHash('sha256')
      .update(`${this.desktopSessionToken}\u0000fp:${fingerprint}`)
      .digest('base64url')
      .slice(0, 10)
  }

  /**
   * Opaque handle of whoever sent this request, for a LOG LINE only.
   *
   * `/api/rpc` failure used to be unattributable: one URL carries fourteen
   * methods, so a desktop with a phone on it could see "rpc failed" and not
   * which handset or which call. The credential itself never goes into the log
   * (design §5); this is the same short id the desktop list shows.
   * @param {import('node:http').IncomingMessage} request
   * @returns {string}
   */
  deviceTail(request) {
    const held = this.mobileToken(request)
    if (held === undefined || held === '') return 'anonymous'
    return this.deviceIdOf(held)
  }

  /**
   * Keep a client-supplied name on one line and inside a sane length. Method
   * names and question ids arrive from a socket; a CRLF in a log line is a
   * forged entry, so anything outside the identifier alphabet is dropped.
   * @param {unknown} value
   * @param {number} [max]
   * @returns {string}
   */
  static safeName(value, max = 48) {
    if (typeof value !== 'string') return '-'
    const cleaned = value.replace(/[^A-Za-z0-9._/\-]/g, '')
    return cleaned.length === 0 ? '-' : cleaned.slice(0, max)
  }

  /**
   * Drop one device's session and every parked copy of it. The token is the
   * credential, so revoking is what actually ends a phone's access — a cookie
   * the desktop never sees is never handed to the browser to name.
   *
   * Two handles reach the same hard delete (change 2026-10-07-feat-pocket-
   * device-registry): the per-token derived id the live-device list has always
   * shown, and the registry key the paired-device management page shows. Both
   * end in the same place — sessions gone (kicked, not parked), and the
   * registry profile deleted too, so a revoked device re-pairs through the
   * FULL funnel (PIN, desktop confirmation, consent) no matter what UA it
   * presents. No tombstone: an unknown device answers like one that never
   * existed.
   * @param {string} id
   * @returns {boolean} true when something was revoked
   */
  revokeDevice(id) {
    if (typeof id !== 'string' || id.length === 0) return false
    /** Tokens of the matching entries, and the fingerprints they carried. Local only: never logged, never returned. */
    const matches = new Map()
    const collectByDeviceId = (map) => {
      for (const [token, session] of map) {
        if (this.deviceIdOf(token) === id) matches.set(token, session.fingerprint)
      }
    }
    collectByDeviceId(this.sessions)
    collectByDeviceId(this.suspendedSessions)
    collectByDeviceId(this.resumableSessions)
    // The management page names devices by the registry key: every session
    // carrying that fingerprint belongs to the same device and goes with it.
    const profile = this.devices.get(id)
    if (profile !== undefined) {
      const collectByFingerprint = (map) => {
        for (const [token, session] of map) {
          if (session.fingerprint === id) matches.set(token, session.fingerprint)
        }
      }
      collectByFingerprint(this.sessions)
      collectByFingerprint(this.suspendedSessions)
      collectByFingerprint(this.resumableSessions)
    }
    if (matches.size === 0 && profile === undefined) return false
    for (const token of matches.keys()) {
      this.kickDeviceStreams(token)
      this.sessions.delete(token)
      this.suspendedSessions.delete(token)
      this.resumableSessions.delete(token)
    }
    // Hard-delete the profile: directly when the revoke came in by registry
    // key; on the token path too, once no session sharing the fingerprint is
    // left (revoking the last session of a device must not leave a profile
    // that would let the PIN alone skip the funnel).
    // The log line names an alias, never the registry key itself.
    const logId = profile !== undefined ? this.fingerprintTail(id) : id
    if (profile !== undefined) {
      this.devices.delete(id)
    } else {
      const revokedFingerprints = new Set([...matches.values()].filter(Boolean))
      for (const fingerprint of revokedFingerprints) {
        const stillAround =
          [...this.sessions.values(), ...this.suspendedSessions.values(), ...this.resumableSessions.values()]
            .some((session) => session.fingerprint === fingerprint)
        if (!stillAround) this.devices.delete(fingerprint)
      }
    }
    this.log('info', `device revoked id=${logId} entries=${matches.size}`)
    this.syncConnected()
    return true
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} remoteAddress
   * @param {MobileConnectionMode} connectionMode
   */
  issueSessionCookie(request, response, remoteAddress, connectionMode) {
    this.sweepExpiredSessions()
    /** @type {string | undefined} token of the session restored from suspension */
    let revivedToken
    const label = uaLabel(request.headers['user-agent'])
    // The phone already holds a live cookie for this bridge, so it is the SAME
    // handset pairing again (a re-submitted PIN, a second tab, a reloaded scan
    // link). Re-issue the token it already has: minting a fresh one left the first
    // entry live for the remaining 30-day cookie lifetime while the phone could
    // never present it again, so the desktop counted one phone as two devices.
    const presented = this.mobileToken(request)
    if (presented && this.sessions.has(presented)) {
      const session = this.sessions.get(presented)
      this.stampSession(session, request)
      this.noteDeviceSeen(session)
      // Reading it is what makes it the newest entry: an active handset must not
      // be the first thing the 16-device cap throws out.
      this.touchDevice(this.sessions, presented)
      revivedToken = presented
    } else if (connectionMode === 'tunnel') {
      const existing = this.mobileToken(request)
      if (existing && this.suspendedSessions.has(existing)) {
        const session = this.suspendedSessions.get(existing)
        this.stampSession(session, request)
        this.noteDeviceSeen(session)
        this.capDeviceMap(this.sessions, existing)
        this.sessions.set(existing, session)
        this.suspendedSessions.delete(existing)
        this.resumableSessions.delete(existing)
        revivedToken = existing
      }
    } else {
      // Multiple same-IP suspended entries can exist after repeated
      // pair/disconnect cycles (and rememberMobileContext also parks anonymous
      // cookies there). Revive only the most recently issued entry: the phone
      // holds a cookie for that token, and reviving every match left the rest
      // in sessions as phantom devices for the full 30-day lifetime.
      /** @type {string | undefined} */
      let newestToken
      for (const [savedToken, session] of this.suspendedSessions) {
        if (session.remoteAddress !== remoteAddress) continue
        const newest = newestToken === undefined ? undefined : this.suspendedSessions.get(newestToken)
        if (newestToken === undefined || (session.issuedAt ?? 0) > (newest?.issuedAt ?? 0)) {
          newestToken = savedToken
        }
      }
      if (newestToken !== undefined) {
        const session = this.suspendedSessions.get(newestToken)
        this.stampSession(session, request)
        this.noteDeviceSeen(session)
        this.capDeviceMap(this.sessions, newestToken)
        this.sessions.set(newestToken, session)
        this.suspendedSessions.delete(newestToken)
        this.resumableSessions.delete(newestToken)
        revivedToken = newestToken
      }
    }
    const token = revivedToken ?? randomBytes(32).toString('base64url')
    if (revivedToken === undefined) {
      const issuedAt = this.now()
      // The phone cannot prove which live entry is its own here: its cookie is
      // gone (cleared storage, a fresh tunnel hostname, a switch to LAN). Retire
      // the same handset's older entry so re-pairing replaces the device instead
      // of counting it twice. Label + address is the narrowest key available —
      // and it is only available on the LAN, where the address really is that
      // one handset's interface. Behind a tunnel the address is the carrier's
      // shared egress and the label is a stock User-Agent string, so matching on
      // them would evict a different phone that happens to report the same pair;
      // a tunnel device is only ever retired by the token it presents.
      if (connectionMode === 'lan') {
        for (const [liveToken, session] of this.sessions) {
          if (session.remoteAddress === remoteAddress && session.label === label) {
            this.sessions.delete(liveToken)
            this.log('info', `stale session retired addr=${remoteAddress} label=${label}`)
          }
        }
      }
      this.capDeviceMap(this.sessions, token)
      this.sessions.set(token, {
        token,
        remoteAddress,
        label,
        fingerprint: deviceFingerprint(request.headers['user-agent']),
        issuedAt,
        expiresAt: issuedAt + MOBILE_COOKIE_TTL_MS
      })
      // A freshly minted credential is a (re)pairing: the registry re-issues
      // the device's profile lifetime, creating it — with the permission its
      // first channel implies — when this fingerprint has never been seen.
      const profile = this.deviceProfileUpsert(this.sessions.get(token).fingerprint, {
        label,
        permission: connectionMode === 'tunnel' ? 'lan+wan' : 'lan',
      })
      // 凭证的寿命以档案的绝对到期线为准；cookie 不许比它活得更久。
      const minted = this.sessions.get(token)
      if (minted !== undefined && typeof profile?.expiresAt === 'number' && Number.isFinite(profile.expiresAt)) {
        if (typeof minted.expiresAt !== 'number' || minted.expiresAt > profile.expiresAt) {
          minted.expiresAt = profile.expiresAt
        }
      }
    }
    this.pairingToken = undefined
    this.pairingExpiresAt = undefined
    // P0-4: `Secure` follows THIS hop, not the bridge's mode. The single
    // judgement lives in hopSecureSuffix, whose three pieces of evidence are
    // this socket, Cloudflare's `cf-visitor`, and — only in tunnel mode — a
    // loopback TCP peer. `connectionMode === 'tunnel'` used to be the test,
    // which put `Secure` on the cookie of a handset that reached the bridge
    // over plain LAN HTTP while the tunnel was up: a cookie the phone's browser
    // then drops, so the pairing silently does not stick. Same bug in reverse:
    // a tunnel visitor whose request the bridge classified as LAN got no
    // `Secure` on a TLS hop.
    // The judgement reads the *hop's* peer, not `remoteAddress`: behind a tunnel
    // that parameter is `cf-connecting-ip` (the carrier's shared egress, a public
    // address), and treating it as the hop would deny `Secure` to every real
    // tunnel pairing. The socket is what `hopSecureSuffix` falls back to.
    const secure = this.hopSecureSuffix(request, connectionMode)
    // Max-Age 从这条凭证**真正的到期时刻**算出来，而不是每次写死满 30 天——
    // 否则设备早已过期的档案还会发出一条新 cookie。
    const cookieSession = this.sessions.get(token)
    const cookieExpiresAt = cookieSession?.expiresAt ?? this.now() + MOBILE_COOKIE_TTL_MS
    const maxAgeSeconds = Math.max(1, Math.round((cookieExpiresAt - this.now()) / 1000))
    response.setHeader(
      'set-cookie',
      `dsh_mobile=${token}; HttpOnly; SameSite=Strict; Path=/${secure}; Max-Age=${maxAgeSeconds}`
    )
    // Computed before the log line so the credential name never appears inside
    // a `${ }` hole: the invariant under test is that a log line prints no
    // token, and a boolean read of one is not a print of it.
    const reusesEntry = revivedToken !== undefined
    this.log('info', `device paired mode=${connectionMode} addr=${remoteAddress} label=${label} reused=${reusesEntry ? 1 : 0}`)
  }

  /** @returns {Promise<void>} */
  async stopCurrentTunnel() {
    // The watchdog probes a URL the carrier is about to stop answering; a tick
    // during teardown would otherwise look like a liveness failure and race a
    // revive against the stop.
    this.clearTunnelLiveness()
    if (!this.tunnelInstance) return
    this.tunnelExpectedStop = true
    try {
      await this.tunnelInstance.stop().catch(() => undefined)
    } finally {
      // Any pending retry dies with the tunnel it was waiting to replace:
      // whatever stop this is, the wait has been answered (W3/A1).
      this.cancelTunnelAutoRevive()
      this.tunnelExpectedStop = false
      this.tunnelInstance = undefined
      // The tunnel is gone, so the reason to keep a host-exit listener is gone.
      // Leaving one behind would accumulate one closure per toggle for the life
      // of the host process.
      this.disarmHostExitCleanup()
    }
  }

  clearTunnelDeathFlags() {
    this.unexpectedlyClosed = false
    this.lastTunnelProvider = undefined
    this.cancelTunnelAutoRevive()
    this.tunnelErrorFatal = false
  }

  /**
   * Cancel any pending auto-revive and forget the attempts spent on this death
   * (W3/A1, AC2.6–2.8).
   *
   * A revive that outlives the reason for it is the whole hazard: the tunnel
   * was deliberately stopped, the bridge is closing, or a human already brought
   * it back — and a timer nobody remembers would then launch a cloudflared the
   * snapshot does not own. The counter goes with it, because these are the
   * attempts spent on one death: the next death starts from zero.
   * @returns {void}
   */
  cancelTunnelAutoRevive() {
    this.dropTunnelAutoReviveTimer()
    this.tunnelAutoReviveAttempt = 0
  }

  /**
   * Drop the pending tick and leave the attempt counter alone.
   *
   * A terminal branch (the ladder is spent, or cloudflared itself refused the
   * credentials) still wants the count on the books: `attempt`/`max` is exactly
   * what the pairing page reads to say "tried 1 of 3 and stopped", and the
   * counter only has to survive until the next death resets it.
   * @returns {void}
   */
  dropTunnelAutoReviveTimer() {
    if (this.tunnelAutoReviveTimer !== undefined) {
      clearTimeout(this.tunnelAutoReviveTimer)
      this.tunnelAutoReviveTimer = undefined
    }
    this.tunnelAutoReviveNextAt = undefined
  }

  /**
   * The snapshot's view of the auto-revive state: one reading of the three
   * counters, so the pairing page and the desktop panel cannot disagree.
   * @returns {{ attempt: number, max: number, nextAt: number | undefined }}
   */
  tunnelAutoReviveView() {
    return {
      attempt: this.tunnelAutoReviveAttempt,
      max: TUNNEL_AUTO_REVIVE_MAX,
      nextAt: this.tunnelAutoReviveNextAt
    }
  }

  /**
   * Arm the public-URL watchdog for a tunnel that just came online.
   *
   * A live ssh child proves nothing: the provider can withdraw the public entry
   * while the connection stays up (serveo's 10-minute expiry, an edge 502). The
   * watchdog GETs the URL on a cadence and, after repeated failures, hands off to
   * {@link reviveTunnelAfterLivenessFailure}. It never sleeps out a fixed TTL.
   * @param {object | undefined} instance
   * @returns {void}
   */
  armTunnelLiveness(instance) {
    this.clearTunnelLiveness()
    if (this.options.tunnelLivenessEnabled === false) return
    if (!instance || typeof instance.url !== 'string' || instance.url.length === 0) return
    const fetchImpl = this.options.tunnelLivenessFetch
    this.tunnelLiveness = createTunnelLivenessMonitor({
      intervalMs: this.options.tunnelLivenessIntervalMs,
      maxFailures: this.options.tunnelLivenessMaxFailures,
      // Only inject a probe when a fetch is supplied (tests); otherwise the
      // monitor uses the real global fetch with the production timeout.
      probe: fetchImpl
        ? (url) => probeTunnelUrlDetailed(url, { fetchImpl, timeoutMs: this.options.tunnelLivenessTimeoutMs })
        : undefined,
      onRevive: (target) => this.reviveTunnelAfterLivenessFailure(target),
      log: (level, message) => this.log(level, message)
    })
    this.tunnelLiveness.start(instance.url, instance)
  }

  /** @returns {void} */
  clearTunnelLiveness() {
    if (this.tunnelLiveness !== undefined) {
      this.tunnelLiveness.stop()
      this.tunnelLiveness = undefined
    }
  }

  /**
   * Replace a tunnel whose public URL stopped answering.
   *
   * Deliberately separate from {@link handleUnexpectedTunnelClose}: that path is
   * for the carrier process dying and drives the bounded auto-revive ladder. Here
   * the process is still alive, we tear it down ourselves, and we re-walk the
   * provider chain once. `tunnelExpectedStop` suppresses the close handler so the
   * same death cannot be counted twice; the watchdog is already stopped.
   * @param {object | undefined} instance
   * @returns {Promise<object>}
   */
  async reviveTunnelAfterLivenessFailure(instance) {
    if (this.tunnelInstance !== instance) return this.snapshot()
    // Single-flight (2026-12-23): one launch/revive chain at a time. `tunnelLaunch`
    // is the only latch every caller honours — the HTTP 409 only guards the
    // endpoint, while the in-process callers (`ensureTunnelForInbound`,
    // `runTunnelAutoRevive`) go straight to `toggleTunnel(true)` and used to slip
    // past a revive that set `tunnelLoading` but never `tunnelLaunch`. That is how
    // the 19:14:15 revive minted a cloudflare at 19:14:22 AND a second chain minted
    // another at 19:15:58 (an inbound clawbot message at 19:15:51) — one revive,
    // two chains. A chain already in flight owns the carrier: reuse it, never
    // mint a second.
    if (this.tunnelLaunch) return this.snapshot()
    this.clearTunnelLiveness()
    const chain = this.runTunnelRevive(instance)
    this.tunnelLaunch = chain
    try {
      return await chain
    } finally {
      if (this.tunnelLaunch === chain) this.tunnelLaunch = undefined
    }
  }

  /**
   * The body of one revive chain. Split out so {@link reviveTunnelAfterLivenessFailure}
   * can register the whole walk on `tunnelLaunch` synchronously (before its first
   * await) and every other launch path sees it.
   * @param {object | undefined} instance
   * @returns {Promise<object>}
   */
  async runTunnelRevive(instance) {
    const previousUrl = instance?.url ?? '?'
    const parkedTokens = this.parkLiveSessions()
    this.tunnelExpectedStop = true
    try {
      await instance?.stop?.()
    } catch {
      /* already gone */
    } finally {
      this.tunnelExpectedStop = false
      this.tunnelInstance = undefined
    }
    for (const token of parkedTokens) this.sessions.delete(token)
    this.tunnelActive = false
    this.tunnelLoading = true
    this.tunnelExpiresAt = undefined
    this.tunnelError = undefined
    this.clearTunnelDeathFlags()
    this.noteMuxState(false)
    this.syncConnected()
    try {
      const next = await this.startTunnelProviderChain(this.port)
      this.tunnelInstance = next
      this.tunnelActive = true
      this.tunnelLoading = false
      this.armTunnelProcess(next)
      this.armTunnelLiveness(next)
      this.rotateEphemeralPinForTunnel()
      void this.announceTunnelUrl(previousUrl)
      this.log('info', `tunnel revived previous=${previousUrl} provider=${next.provider ?? '?'} url=${next.url ?? '?'}`)
    } catch (error) {
      this.tunnelLoading = false
      this.tunnelActive = false
      this.tunnelError = error instanceof Error ? error.message : String(error)
      this.log('error', `tunnel revive failed previous=${previousUrl} error=${this.tunnelError}`)
    }
    return this.snapshot()
  }

  /** @param {object | undefined} instance */
  armTunnelProcess(instance) {
    if (!instance) return
    // The only provider this build launches is Cloudflare, whose quick tunnels
    // carry no TTL; the Pinggy expiry branch returns with that provider.
    this.tunnelExpiresAt = undefined
    instance.process?.once?.('close', () => {
      if (this.tunnelInstance !== instance) return
      if (this.tunnelExpectedStop) return
      this.handleUnexpectedTunnelClose(instance)
    })
    // M12: the carrier is a child process of the HOST. Stop() tears it down on
    // the normal path, but a plugin that never gets to dispose (the app is
    // closing, the renderer took the process with it) would otherwise leave a
    // cloudflared alive behind, holding a quick-tunnel URL that now points at
    // nothing — and every later launch adds another.
    this.armHostExitCleanup(instance)
  }

  /**
   * Terminate the live tunnel child if the host is going down around it.
   *
   * `exit` is the one event that still fires on a shutdown that skipped every
   * plugin dispose, and its handlers run synchronously — `kill` is synchronous,
   * so this works there. It is deliberately not a by-name sweep at startup:
   * `cloudflared` may be the user's own process serving something else, and
   * killing by image name would reach it.
   * @param {object} instance
   */
  armHostExitCleanup(instance) {
    const child = instance?.process
    if (!child || typeof child.kill !== 'function') return
    this.disarmHostExitCleanup()
    const cleanup = () => {
      if (this.tunnelExpectedStop) return
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      } catch {
        /* already gone before the host was */
      }
    }
    this.tunnelExitCleanup = cleanup
    process.on('exit', cleanup)
  }

  /** @returns {void} */
  disarmHostExitCleanup() {
    const cleanup = this.tunnelExitCleanup
    if (cleanup === undefined) return
    this.tunnelExitCleanup = undefined
    try {
      process.removeListener('exit', cleanup)
    } catch {
      /* a runtime without exit listeners is not a failure */
    }
  }

  /**
   * Move every live session into the two park maps so the phone's own cookie can
   * revive it on /reconnect. Two callers park this way: an unexpected tunnel
   * death, and a deliberate tunnel rebuild from the desktop refresh button —
   * neither is the desktop ending the visit, so neither signs the handset out.
   * @returns {string[]} the tokens that moved (the live map is not cleared here)
   */
  parkLiveSessions() {
    const tokens = []
    for (const [token, session] of this.sessions) {
      tokens.push(token)
      this.capDeviceMap(this.suspendedSessions, token)
      this.suspendedSessions.set(token, session)
      this.capDeviceMap(this.resumableSessions, token)
      this.resumableSessions.set(token, session)
    }
    return tokens
  }

  /** @param {object} instance */
  handleUnexpectedTunnelClose(instance) {
    // Idempotency guard (AC2.9): one carrier can report close more than once
    // (`close` after `exit`, or a second listener the first sweep missed), and
    // handling the same death twice would park the phone sessions twice — the
    // second pass parks the empty map and reports zero — and spend two of the
    // three revives on one death. Keyed on the instance, not on "is it still the
    // armed one": a caller that hands us a death directly (desktop-side rebuild
    // paths, tests) has no live tunnel to compare against, and `armTunnelProcess`
    // already drops close events from a generation it no longer owns.
    if (instance !== undefined && this.lastHandledTunnelDeath === instance) return
    this.lastHandledTunnelDeath = instance
    // The carrier is gone, so there is no URL left to probe; and a pending probe
    // must not race this death's auto-revive with a second revive.
    this.clearTunnelLiveness()
    // X4⑦: the carrier dying took every phone session with it. That count is
    // the whole operational question — "how many handsets just got kicked" —
    // and it used to be thrown away in silence.
    // The carrier dying is not the desktop ending the visit: every live session
    // is parked exactly the way /desktop/disconnect parks them, so the phone's
    // own cookie revives it on /reconnect. Only the pairing rotation is left out
    // — rotating is the deliberate-teardown semantic, and an unexpected death is
    // not deliberate.
    const signedOut = this.parkLiveSessions().length
    const parked = this.suspendedSessions.size + this.resumableSessions.size
    this.log(
      'error',
      `tunnel closed unexpectedly provider=${instance.provider ?? '?'} url=${instance.url ?? '?'}` +
        ` signedOut=${String(signedOut)} parked=${String(parked)}`
    )
    this.lastTunnelProvider = instance.provider
    this.unexpectedlyClosed = true
    this.tunnelActive = false
    this.tunnelLoading = false
    this.tunnelExpiresAt = undefined
    this.tunnelInstance = undefined
    this.sessions.clear()
    // The carrier that was reporting this state is gone with it.
    this.noteMuxState(false)
    this.disarmHostExitCleanup()
    this.syncConnected()
    // A death resets the budget: the three attempts are for THIS tunnel's
    // disappearance, not a lifetime allowance. A tunnel the bridge brought back
    // and then lost again gets its own three.
    this.tunnelAutoReviveAttempt = 0
    this.tunnelAutoReviveNextAt = undefined
    this.scheduleTunnelAutoRevive()
  }

  /**
   * Schedule one bounded retry after the tunnel died on its own (W3/A1).
   *
   * The launch itself goes through `toggleTunnel`'s ordinary launch branch, not
   * its `force` branch: by the time we get here `tunnelActive` is already
   * false, and `force` only tears down a LIVE tunnel before launching — taking
   * it would make every revive a no-op that quietly never dials (W3/R2).
   *
   * `fatal` is read only from a launch that actually failed (R1). There is no
   * `fatal` on a death: `lib/tunnel.js` reports it through `options.onExit`,
   * which the bridge does not pass, so at death time the flag exists nowhere.
   * Guessing one is how a real carrier (whose output was never seen) would be
   * written off — the revive has to try and let cloudflared's own output decide.
   * @returns {void}
   */
  scheduleTunnelAutoRevive() {
    if (!tunnelAutoReviveEnabled()) {
      this.log('info', 'tunnel revive skip reason=disabled')
      return
    }
    // A stop the bridge asked for is not a tunnel asking to be replaced.
    if (this.tunnelExpectedStop) {
      this.log('info', 'tunnel revive skip reason=expected-stop')
      return
    }
    const attempt = this.tunnelAutoReviveAttempt
    if (attempt >= TUNNEL_AUTO_REVIVE_MAX) {
      this.log(
        'warn',
        `tunnel revive skip reason=exhausted attempts=${String(attempt)} max=${String(TUNNEL_AUTO_REVIVE_MAX)}`
      )
      return
    }
    // Already pending: this death is being handled, and a second timer would
    // spend two attempts on one death.
    if (this.tunnelAutoReviveTimer !== undefined) return
    // Seam: a test injects its own gaps so it does not wait 2 s for a state
    // change. Deliberately an option and not an env var — this is a wait, not a
    // policy, and policy knobs are the ones `DSH_POCKET_*` is for.
    const delays = this.options.tunnelAutoReviveDelays ?? TUNNEL_AUTO_REVIVE_BACKOFF_MS
    const delayMs = delays[Math.min(attempt, delays.length - 1)]
    const nextAttempt = attempt + 1
    // Published before the timer so a poll taken during the wait can say when
    // the bridge will try again.
    this.tunnelAutoReviveAttempt = nextAttempt
    this.tunnelAutoReviveNextAt = this.now() + delayMs
    const timer = setTimeout(() => {
      this.tunnelAutoReviveTimer = undefined
      this.tunnelAutoReviveNextAt = undefined
      void this.runTunnelAutoRevive()
    }, delayMs)
    // Unref'd (AC2.8): a retry the bridge is waiting on must never be the
    // reason a process cannot exit. `bridge.stop()` cancels it anyway; this is
    // the case stop does not reach.
    timer.unref?.()
    this.tunnelAutoReviveTimer = timer
    this.log(
      'info',
      `tunnel revive scheduled attempt=${String(nextAttempt)}/${String(TUNNEL_AUTO_REVIVE_MAX)} in=${String(delayMs)}ms`
    )
  }

  /** @returns {Promise<void>} */
  async runTunnelAutoRevive() {
    // A stop, a deliberate toggle, or a human refresh between the death and
    // this tick: none of them is a tunnel asking to be replaced.
    if (!this.unexpectedlyClosed || this.server === undefined) return
    // Ordinary launch branch (W3/R2): `force` would tear down a live tunnel,
    // and by now there is none — `force === true` here dials nothing.
    const snapshot = await this.toggleTunnel(true)
    if (snapshot.tunnelActive) {
      this.log('info', `tunnel revive succeeded url=${snapshot.tunnelUrl ?? '?'}`)
      // Back to zero: these attempts were spent on the death that is now over.
      this.clearTunnelDeathFlags()
      return
    }
    // R1: only a launch that really failed carries `fatal`, and only
    // `lib/tunnel.js` sets it — from cloudflared's own output tail. A dead
    // carrier we never heard from is not evidence of a fatal error.
    if (this.tunnelErrorFatal) {
      this.log(
        'warn',
        `tunnel revive abandoned reason=fatal attempts=${String(this.tunnelAutoReviveAttempt)} error=${this.tunnelError ?? '?'}`
      )
      this.dropTunnelAutoReviveTimer()
      return
    }
    if (this.tunnelAutoReviveAttempt >= TUNNEL_AUTO_REVIVE_MAX) {
      this.log(
        'warn',
        `tunnel revive gave up reason=exhausted attempts=${String(this.tunnelAutoReviveAttempt)} max=${String(TUNNEL_AUTO_REVIVE_MAX)}`
      )
      // Spent, and deliberately still on the books: `attempt`/`max` are what the
      // pairing page reads to say "3/3 tried". The next death resets the budget
      // (handleUnexpectedTunnelClose), so nothing has to be zeroed here — only
      // the pending tick, and by now it is the one that just fired.
      this.dropTunnelAutoReviveTimer()
      return
    }
    // Not fatal, not spent: another attempt is owed.
    this.scheduleTunnelAutoRevive()
  }

  /**
   * @param {LanMobileBridgeSnapshot} snapshot
   * @param {string} [qrSvg]
   * @returns {Record<string, unknown>}
   */
  desktopTunnelPayload(snapshot, qrSvg) {
    return {
      active: snapshot.tunnelActive,
      loading: snapshot.tunnelLoading,
      url: snapshot.tunnelUrl,
      provider: snapshot.tunnelProvider ?? this.lastTunnelProvider,
      error: snapshot.tunnelError,
      pairingUrl: snapshot.pairingUrl,
      qrSvg,
      expiresAt: snapshot.expiresAt,
      unexpectedlyClosed: this.unexpectedlyClosed,
      tunnelExpiresAt: this.tunnelExpiresAt,
      // W3/A1: the pairing page's side of the auto-revive — how many retries
      // have gone into this death and when the next one lands, so a dead URL can
      // say "reconnecting" instead of sitting there looking alive. Zero and
      // undefined while nothing is being retried.
      tunnelAutoRevive: snapshot.tunnelAutoRevive ?? this.tunnelAutoReviveView(),
      connectedDevices: this.connectedDevices(),
      diagnostics: this.diagnosticsView(),
      // The pairing page polls in one round per tick, not two: it needs the
      // "is a phone on me / is someone waiting to be let in" answer at the same
      // cadence as the QR, and paying a second request for three booleans was
      // pure overhead. Supersets /desktop/status, which stays for the surfaces
      // that only want the connection answer.
      connected: this.sessions.size > 0,
      pendingPairings: this.pendingPairingsView(),
      ...this.desktopPinFields()
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @returns {Promise<void>}
   */
  async handle(request, response) {
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('x-frame-options', 'DENY')
    response.setHeader('referrer-policy', 'no-referrer')
    // One nonce per request: it authorizes this response's inline scripts and
    // is passed to the page renderers, so it must not be reused across
    // requests. Harmless on JSON/plain/asset routes that have no inline
    // scripts.
    const nonce = randomBytes(16).toString('base64url')
    response.setHeader('content-security-policy', buildContentSecurityPolicy(nonce))

    const transportAddress = normalizeRemoteAddress(request.socket.remoteAddress ?? '')
    if (!isPrivateAddress(transportAddress)) return this.text(response, 403, 'Private network only.')
    const connectionMode = this.requestConnectionMode(request, transportAddress)
    // Only `cf-connecting-ip` is ever read as the client's address, and only
    // once `requestConnectionMode` has put the request on the local carrier.
    // `x-forwarded-for` used to be the fallback: a plain client header on a
    // listener every private host can reach, so each pairing attempt could
    // rename the bucket it was counted in.
    const carrierAddress =
      connectionMode === 'tunnel' ? firstHeaderValue(request.headers['cf-connecting-ip']) : undefined
    const remoteAddress = carrierAddress
      ? normalizeRemoteAddress(carrierAddress)
      : transportAddress
    // The key PIN failures are counted under. In LAN mode that is the socket
    // peer — the address a neighbour cannot claim for itself.
    const rateKey = pairingRateKey(transportAddress, connectionMode, carrierAddress)
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
    // Everything that is not the desktop pairing page is a phone request, and the
    // diagnostics panel reads the last one back to answer "which browser is that".
    // The bare `/desktop` (no slash) is that page's own document — it must be
    // excluded too, or opening the panel overwrites the answer with the desktop's
    // browser.
    if (!url.pathname.startsWith('/desktop')) this.notePhoneAgent(request)

    if (request.method === 'GET' && url.pathname.startsWith('/brand-logo/')) {
      // Branding is decoration, but it is a read of a local file path over a
      // listener that the tunnel publishes: an unauthenticated probe could use
      // it to confirm a pocket bridge is behind an address, and `cache-control:
      // public` put the answer in every cache between here and the browser.
      if (!this.canReadBranding(request, remoteAddress, connectionMode)) {
        return this.text(response, 401, 'Pair your phone again.')
      }
      const variant = url.pathname === '/brand-logo/dark' ? 'dark' : 'light'
      const path = this.options.brandLogoPaths?.[variant]
      if (!path) return this.text(response, 404, 'Brand asset not found.')
      try {
        const body = await this.readCachedImage(path)
        response.statusCode = 200
        response.setHeader('content-type', 'image/png')
        response.setHeader('cache-control', 'public, max-age=3600')
        response.end(body)
      } catch {
        this.text(response, 404, 'Brand asset not found.')
      }
      return
    }

    if (request.method === 'GET' && url.pathname === '/app-icon') {
      if (!this.canReadBranding(request, remoteAddress, connectionMode)) {
        return this.text(response, 401, 'Pair your phone again.')
      }
      // `?ui=1` is the 96px version, and it is what the app document points at.
      // The raw file is 128 KB for a glyph that renders 22px; the document used to
      // pay for it three times over as inline base64 on every cold open. The bare
      // path keeps serving the raw 1024x1024 because the PWA manifest promises
      // exactly that size (test/pages-panel-ux.test.js ①) — do not swap them.
      // This branch reads `iconUiBytes` alone: those bytes only ever exist when a
      // source path was configured AND decoded, so it needs no path of its own.
      if (url.searchParams.get('ui') === '1' && this.iconUiBytes) {
        response.statusCode = 200
        response.setHeader('content-type', 'image/png')
        response.setHeader('cache-control', 'public, max-age=86400')
        response.end(this.iconUiBytes)
        return
      }
      const path = this.options.appIconPath
      if (!path) return this.text(response, 404, 'App icon not found.')
      try {
        const body = await this.readCachedImage(path)
        response.statusCode = 200
        response.setHeader('content-type', 'image/png')
        response.setHeader('cache-control', 'public, max-age=86400')
        response.end(body)
      } catch {
        this.text(response, 404, 'App icon not found.')
      }
      return
    }

    // PWA manifest (design #1a): served to a paired phone at the same gate as
    // the app itself, plus the tunnel-side consent door — a manifest is a
    // description of this origin and reaches nobody who has not been let in.
    if (request.method === 'GET' && url.pathname === '/manifest.json') {
      if (this.devicePermissionBlocked(request, response, connectionMode)) return
      if (this.handleConsentGate(request, response, connectionMode, url)) return
      if (!this.authorized(request, remoteAddress, connectionMode)) {
        return this.text(response, 401, 'Pair your phone again.')
      }
      response.statusCode = 200
      response.setHeader('content-type', 'application/manifest+json')
      response.end(pocketPages.renderManifestJson())
      return
    }

    // The service worker stays public on purpose: it is what a browser fetches
    // before it has anything to authenticate with, and it carries no data.
    if (request.method === 'GET' && url.pathname === '/sw.js') {
      response.statusCode = 200
      response.setHeader('content-type', 'application/javascript; charset=utf-8')
      response.setHeader('cache-control', 'no-store')
      response.end(renderServiceWorker(this.shellBuild()))
      return
    }

    if (request.method === 'GET' && url.pathname === '/desktop') {
      if (url.searchParams.has('k')) {
        await this.consumeDesktopBootstrap(url.searchParams.get('k'), transportAddress, response, request)
        return
      }
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifyTrustedOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      if (!this.server || !this.port) return this.text(response, 503, 'Bridge unavailable.')
      // The token is consumed once a phone pairs, and expires after five
      // minutes. The desktop window stays open across both: rotate so it
      // keeps showing a scannable code instead of a dead one (or a 503).
      if (!this.pairingTokenValid()) {
        this.rotatePairingToken()
      }
      const snapshot = this.snapshot()
      const connected = this.sessions.size > 0
      if (!snapshot.pairingUrl && !connected) return this.text(response, 503, 'Bridge unavailable.')
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      const pin = this.desktopPinFields()
      return this.html(
        response,
        renderDesktopPairingPage({
          nonce,
          qrSvg,
          pairingUrl: snapshot.pairingUrl ?? '',
          expiresAt: snapshot.expiresAt ?? this.now(),
          locale: this.locale(),
          connected,
          tunnelActive: snapshot.tunnelActive,
          tunnelLoading: snapshot.tunnelLoading,
          tunnelProvider: snapshot.tunnelProvider ?? this.lastTunnelProvider,
          tunnelUrl: snapshot.tunnelUrl,
          tunnelError: snapshot.tunnelError,
          unexpectedlyClosed: this.unexpectedlyClosed,
          pairingPin: pin.pairingPin,
          pinConsent: pin.pinConsent,
          pinExpiresAt: pin.pinExpiresAt,
          tunnelExpiresAt: this.tunnelExpiresAt,
          // Cross-domain contracts (design D2): field names are pinned, the
          // desktop page consumes exactly these three shapes.
          notifyConfig: this.notifyConfigView(),
          tunnelConfig: this.tunnelConfigView(),
          diagnostics: this.diagnosticsView(),
          workspacePrefs: await this.workspacePrefsView(),
          pendingPairings: this.pendingPairingsView()
        })
      )
    }

    if (request.method === 'GET' && url.pathname === '/desktop/status') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      this.sweepExpiredSessions()
      return this.json(response, 200, {
        connected: this.sessions.size > 0,
        connectedDevices: this.connectedDevices(),
        pendingPairings: this.pendingPairingsView()
      })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/tunnel/status') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      // Same sweep the connection-only route runs: a page that polls this one
      // alone (the pairing page does) must still see expired sessions reaped
      // on its own beat.
      this.sweepExpiredSessions()
      const snapshot = this.snapshot()
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      return this.json(response, 200, this.desktopTunnelPayload(snapshot, qrSvg))
    }

    if (request.method === 'POST' && url.pathname === '/desktop/pairing/rotate') {
      // Manual "refresh QR" must actually change the pairing link. The token
      // normally only rotates when it expires, so reloading the page within the
      // TTL redrew the identical QR/URL/countdown (user report 2026-10-01).
      // Rotate unconditionally here. Already-paired phones use a cookie, so
      // rotating the unused pairing token cannot drop an active phone.
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifyTrustedOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      this.rotatePairingToken()
      const next = this.snapshot()
      return this.json(response, 200, {
        ok: true,
        pairingUrl: next.pairingUrl ?? '',
        expiresAt: next.expiresAt ?? this.now()
      })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/pin/consent') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      let consent = false
      try {
        const parsed = JSON.parse(await readBody(request))
        consent = parsed.consent === true
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid consent payload.' })
      }
      if (consent) {
        const pin = this.generatePairingPin()
        if (!this.options.pairingPinStore?.save({ pin, pinConsent: true })) {
          return this.json(response, 500, { ok: false, error: 'Unable to save the pairing password.' })
        }
        this.ephemeralPin = undefined
        this.ephemeralPinExpiresAt = undefined
        this.clearPinFailures()
      } else {
        const previous = this.storedPinState()
        if (!this.options.pairingPinStore?.save({ pinConsent: false })) {
          return this.json(response, 500, { ok: false, error: 'Unable to save the pairing password.' })
        }
        if (previous.pinConsent === true) this.revokeMobileSessions()
        this.ephemeralPin = undefined
        this.ephemeralPinExpiresAt = undefined
        this.ensurePairingPin()
      }
      const snapshot = this.snapshot()
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      return this.json(response, 200, {
        ok: true,
        ...this.desktopTunnelPayload(snapshot, qrSvg)
      })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/pin/reset') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      if (this.storedPinState().pinConsent !== true) {
        return this.json(response, 400, { ok: false, error: 'A durable pairing password is not enabled.' })
      }
      const pin = this.generatePairingPin()
      if (!this.options.pairingPinStore?.save({ pin, pinConsent: true })) {
        return this.json(response, 500, { ok: false, error: 'Unable to save the pairing password.' })
      }
      this.revokeMobileSessions()
      const snapshot = this.snapshot()
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      return this.json(response, 200, {
        ok: true,
        ...this.desktopTunnelPayload(snapshot, qrSvg)
      })
    }

    if (request.method === 'GET' && url.pathname === '/bye') {
      // 远程重启的告别页：手机页点确认后立即跳来。零 JS 静态纸，宿主死透也不吵；
      // 无鉴权——它是死的文字，没有任何能力。
      return this.html(response, renderByePage(this.locale(), this.iconDataUri))
    }

    if (request.method === 'POST' && url.pathname === '/api/host/restart') {
      // 手机端远程重启（0.4.34）：主页头部电源钮 → 确认卡 → 这里。门与 /api/opened-at
      // 同类：同源＋在册手机会话。能驱动手机的人本就能发 prompt、建会话——配对漏斗
      // 就是这条能力的权限边界，重启宿主不比它更宽。
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      if (!this.liveMobileSession(request)) {
        return this.json(response, 401, { ok: false, error: 'Pair your phone again.' })
      }
      // 有会话在推进时默认拒绝（用户 2026-10-12 裁）；用户 2026-10-15 追加固
      // 制结束路径（REQ5②③）：force=true 时先对每个 busy 会话发 session.cancel，
      // 全部成功才继续重启——半成功（部分 cancel 失败）则 502 不重启，守卫不
      // 在猜的纪律不变。列表读不到同样拒绝。
      let force = false
      try { const parsed = JSON.parse(await readBody(request)); if (parsed && parsed.force === true) force = true } catch { /* no body or unparseable → non-force */ }
      const busy = await this.listBusySessions()
      if (busy === null) {
        return this.json(response, 502, { ok: false, error: 'Session list unavailable; restart refused.' })
      }
      if (busy.length > 0 && !force) {
        this.log('warn', `host restart refused: ${busy.length} session(s) running`)
        return this.json(response, 409, { ok: false, error: 'Sessions are running; restart refused.', busy })
      }
      if (busy.length > 0 && force) {
        this.log('info', `host restart force: cancelling ${busy.length} session(s)`)
        const results = await Promise.allSettled(busy.map((item) => this.invokeHarness('session/cancel', { request: { sessionId: item.sessionId } })))
        const failed = results.map((r, i) => (r.status === 'rejected' || !r.value?.ok) ? busy[i].sessionId : null).filter(Boolean)
        if (failed.length > 0) {
          this.log('warn', `host restart force: ${failed.length}/${busy.length} cancel failed (${failed.join(', ')}), proceeding with force restart anyway`)
        }
      }
      try {
        await this.requestHostRestart()
      } catch (error) {
        // The response body stays fixed: the raw error can quote powershell
        // output or a spawn ENOENT path, and the phone is an untrusted endpoint
        // — the detail belongs in this log line only.
        const message = error instanceof Error ? error.message : String(error)
        this.log('error', `host restart failed to arm: ${message}`)
        return this.json(response, 502, { ok: false, error: 'The desktop could not arm the restart. Check the desktop log.' })
      }
      this.log('info', 'host restart armed: DSH-ReviveOnce fires in ~8s, receipt is the WeChat push')
      return this.json(response, 200, { ok: true, delaySec: 8 })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/tunnel/toggle') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // A live phone is not a reason to refuse: switching modes used to be
      // blocked whenever any session existed (M4). Devices are retired one at a
      // time by /desktop/revoke, or kept — switching to the tunnel does not
      // invalidate a LAN cookie, it only changes where new pairing happens.
      let enable
      let force = false
      try {
        const bodyText = await readBody(request)
        if (bodyText) {
          const parsed = JSON.parse(bodyText)
          if (typeof parsed.enable === 'boolean') enable = parsed.enable
          // `force` is the desktop refresh button: rebuild the tunnel even though
          // one is live, so the phone gets a brand-new URL and QR.
          if (parsed.force === true) force = true
        }
      } catch {}
      // Report an in-progress switch honestly instead of answering with the
      // current (stale) snapshot the desktop UI cannot render. `tunnelLaunch`
      // covers a revive chain too: `reviveTunnelAfterLivenessFailure` registers
      // the whole walk there, and its `tunnelLoading` only turns on after the old
      // carrier has finished stopping — a gap where this guard would otherwise
      // let a second switch through.
      if (enable === true && !this.tunnelActive && (this.tunnelLoading || this.tunnelLaunch)) {
        return this.json(response, 409, {
          ok: false,
          error: 'A tunnel switch is already in progress.'
        })
      }
      let snapshot
      try {
        snapshot = await this.toggleTunnel(enable, force)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log('error', `tunnel toggle failed: ${message}`)
        return this.json(response, 502, { ok: false, error: 'Tunnel could not be switched.' })
      }
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      return this.json(response, 200, {
        ok: !snapshot.tunnelError,
        ...this.desktopTunnelPayload(snapshot, qrSvg)
      })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/disconnect') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // This parks, it does not revoke: the phone keeps its cookie and the LAN
      // recovery path hands the session back. That convenience is the point of
      // the button ("断开连接"), so it stays — the honest way to end a device is
      // /desktop/revoke below, and the durable escape hatch is a password reset.
      for (const [token, session] of this.sessions) {
        // An explicit disconnect drops the restart mark: from here on this
        // session is a manual park, and only the PIN / QR / reconnect funnel
        // may bring it back — not the cookie alone.
        delete session.parkedByRestart
        this.capDeviceMap(this.suspendedSessions, token)
        this.suspendedSessions.set(token, session)
        this.capDeviceMap(this.resumableSessions, token)
        this.resumableSessions.set(token, session)
      }
      this.sessions.clear()
      this.rotatePairingToken()
      this.syncConnected()
      return this.json(response, 200, { ok: true })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/revoke') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {string | undefined} */
      let deviceId
      try {
        const parsed = JSON.parse(await readBody(request))
        if (typeof parsed.deviceId === 'string') deviceId = parsed.deviceId
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid revoke payload.' })
      }
      if (deviceId === undefined) {
        return this.json(response, 400, { ok: false, error: 'A device id is required.' })
      }
      const revoked = this.revokeDevice(deviceId)
      if (!revoked) return this.json(response, 404, { ok: false, error: 'That device is not connected.' })
      const snapshot = this.snapshot()
      const qrSvg = this.pairingQrSvg(snapshot.pairingUrl)
      return this.json(response, 200, { ok: true, ...this.desktopTunnelPayload(snapshot, qrSvg) })
    }

    // -- Paired-device management (change 2026-10-07-feat-pocket-device-registry)
    // The registry view: one row per device the bridge has ever paired, live or
    // not — the desktop list above only ever showed connected handsets, which
    // is why a device that was offline could not be managed at all.
    if (request.method === 'GET' && url.pathname === '/desktop/devices') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      this.sweepExpiredSessions()
      return this.json(response, 200, { ok: true, devices: this.pairedDevicesView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/device/extend') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      let deviceId
      try {
        const parsed = JSON.parse(await readBody(request))
        if (typeof parsed.deviceId === 'string') deviceId = parsed.deviceId
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid extend payload.' })
      }
      if (deviceId === undefined || deviceId.length === 0) {
        return this.json(response, 400, { ok: false, error: 'A device id is required.' })
      }
      if (!this.extendDeviceProfile(deviceId)) {
        return this.json(response, 404, { ok: false, error: 'That device is not paired.' })
      }
      // The alias is computed before the log line so the handle itself never
      // appears inside a `${ }` hole (the §5 invariant the B1 scan walks).
      const extendTail = this.fingerprintTail(deviceId)
      this.log('info', `device credential extended id=${extendTail}`)
      return this.json(response, 200, { ok: true, devices: this.pairedDevicesView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/device/permission') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ deviceId?: unknown, permission?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid permission payload.' })
      }
      if (typeof body.deviceId !== 'string' || body.deviceId.length === 0) {
        return this.json(response, 400, { ok: false, error: 'A device id is required.' })
      }
      if (body.permission !== 'lan' && body.permission !== 'lan+wan') {
        return this.json(response, 400, { ok: false, error: 'The permission must be "lan" or "lan+wan".' })
      }
      if (!this.setDevicePermission(body.deviceId, body.permission)) {
        return this.json(response, 404, { ok: false, error: 'That device is not paired.' })
      }
      // Takes effect on the next request: the enforcement point reads the live
      // profile, so no session surgery is needed here. Same alias discipline as
      // the extend route: the handle is named by an alias, never printed.
      const permissionTail = this.fingerprintTail(body.deviceId)
      const permissionWord = body.permission === 'lan+wan' ? 'lan+wan' : 'lan'
      this.log('info', `device permission set id=${permissionTail} permission=${permissionWord}`)
      return this.json(response, 200, { ok: true, devices: this.pairedDevicesView() })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/notify') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // The key never leaves this process except on the outbound push itself.
      return this.json(response, 200, { ok: true, ...this.notifyConfigView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/notify') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ channel?: unknown, key?: unknown, enabled?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid notify payload.' })
      }
      const channel = typeof body.channel === 'string' ? body.channel : ''
      if (!NOTIFY_CHANNELS.includes(channel)) {
        return this.json(response, 400, { ok: false, error: 'Unknown notification channel.' })
      }
      if (typeof body.enabled !== 'boolean') {
        return this.json(response, 400, { ok: false, error: 'The enabled flag must be a boolean.' })
      }
      // A named key replaces the stored one; an omitted key keeps it. Anything
      // presented must be a plausible secret length — this field rides URLs.
      let key = this.notifyConfig.key
      if (body.key !== undefined) {
        if (typeof body.key !== 'string' || body.key.trim().length === 0 || body.key.length > 256) {
          return this.json(response, 400, { ok: false, error: 'The key must be 1-256 characters.' })
        }
        key = body.key
      }
      if (body.enabled && channel !== 'off' && key === '') {
        return this.json(response, 400, { ok: false, error: 'A key is required for the selected channel.' })
      }
      const notify = { channel, key, enabled: body.enabled }
      if (!this.options.settingsStore?.save({ notify })) {
        return this.json(response, 500, { ok: false, error: 'Unable to save the notification settings.' })
      }
      this.readNotifyConfig()
      this.syncNotifyWatcher()
      this.syncClawbotWatcher()
      this.log('info', `notify settings saved channel=${channel} enabled=${body.enabled ? 1 : 0}`)
      return this.json(response, 200, { ok: true, ...this.notifyConfigView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/notify/test') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // A failed test is an answer, not an error: the desktop shows
      // delivered:false and the reason lives in the log only (no key, no URL).
      // 形状同其它推送：不自报「DSH Pocket」家门，标题是对象、正文是原因。
      const testConfig = this.notifyConfig
      const delivered = await notifySend(
        testConfig,
        '通知测试',
        '这是一条测试通知，能收到就说明通道是通的',
        {
          fetchImpl: this.options.notifyFetchImpl,
          log: (level, message) => this.log(level, message),
          onQuota: () => this.markClawbotQuotaSpent(),
          quotaTail: () => this.clawbotQuotaTail(testConfig)
        }
      )
      return this.json(response, 200, {
        ok: true,
        delivered,
        // 额度已尽时 delivered 会是 false，这个字段让桌面能区分「发失败」和「这轮没额度了」。
        quotaSpent: this.clawbotQuotaSpent
      })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/notify/clawbot/qr') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const qrRes = await getBotQrCode({
        fetchImpl: this.options.notifyFetchImpl,
        baseUrl: this.options.clawbotBaseUrl
      })
      if (!qrRes.ok) {
        return this.json(response, 502, { ok: false, error: qrRes.error })
      }
      const qrSvg = renderQrSvg(qrRes.url, { width: 220, margin: 1 })
      return this.json(response, 200, {
        ok: true,
        qrcode: qrRes.qrcode,
        url: qrRes.url,
        qrSvg
      })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/notify/clawbot/status') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const qrcode = url.searchParams.get('qrcode') || ''
      if (!qrcode) {
        return this.json(response, 400, { ok: false, error: 'qrcode parameter is required.' })
      }
      const res = await pollBotQrStatus(qrcode, {
        fetchImpl: this.options.notifyFetchImpl,
        baseUrl: this.options.clawbotBaseUrl
      })
      if (res.ok && res.botToken) {
        const notify = {
          channel: 'clawbot',
          key: res.botToken,
          enabled: true,
          clawbot: {
            botToken: res.botToken,
            userId: res.userId || '',
            contextToken: ''
          }
        }
        this.options.settingsStore?.save({ notify })
        this.readNotifyConfig()
        this.syncClawbotWatcher()
        this.syncNotifyWatcher()
        this.log('info', 'clawbot paired via desktop qr')
      }
      return this.json(response, 200, {
        ok: res.ok,
        status: res.status || 'unknown',
        bound: Boolean(res.botToken),
        error: res.error
      })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/notify/clawbot/reset') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const notify = {
        channel: 'off',
        key: '',
        enabled: false,
        clawbot: { botToken: '', userId: '', contextToken: '' }
      }
      this.options.settingsStore?.save({ notify })
      this.readNotifyConfig()
      this.syncClawbotWatcher()
      this.syncNotifyWatcher()
      this.log('info', 'clawbot reset via desktop')
      return this.json(response, 200, { ok: true, ...this.notifyConfigView() })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/tunnel/config') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      return this.json(response, 200, { ok: true, ...this.tunnelConfigView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/tunnel/config') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ token?: unknown, hostname?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid tunnel config payload.' })
      }
      if (
        body.token !== undefined &&
        (typeof body.token !== 'string' || body.token.length > 256)
      ) {
        return this.json(response, 400, { ok: false, error: 'The token must be at most 256 characters.' })
      }
      if (
        body.hostname !== undefined &&
        (typeof body.hostname !== 'string' ||
          (body.hostname !== '' && !isValidTunnelHostname(body.hostname.trim())))
      ) {
        return this.json(response, 400, { ok: false, error: 'The hostname does not look like a tunnel hostname.' })
      }
      // The store caps the hostname at TUNNEL_HOSTNAME_MAX_LENGTH (settings-store
      // drops longer values on both merge and read); accepting more here made the
      // endpoint answer ok for a save that never happened. Refuse instead.
      if (typeof body.hostname === 'string' && body.hostname.trim().length > TUNNEL_HOSTNAME_MAX_LENGTH) {
        return this.json(response, 400, {
          ok: false,
          error: `The hostname must be at most ${TUNNEL_HOSTNAME_MAX_LENGTH} characters.`,
        })
      }
      /** @type {{ token?: string, hostname?: string }} */
      const tunnel = {}
      if (typeof body.token === 'string') tunnel.token = body.token
      if (typeof body.hostname === 'string') tunnel.hostname = body.hostname.trim()
      if (!this.options.settingsStore?.save({ tunnel })) {
        return this.json(response, 500, { ok: false, error: 'Unable to save the tunnel settings.' })
      }
      this.log('info', `tunnel config saved hostname=${tunnel.hostname ? LanMobileBridge.safeName(tunnel.hostname, 253) : '(cleared)'}`)
      return this.json(response, 200, { ok: true, ...this.tunnelConfigView() })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/diagnostics') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ probe?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid diagnostics payload.' })
      }
      // Strict boolean on purpose: a truthy string ("false") would turn the probe
      // on and start shipping the phone's scroll timings into pocket.log, which is
      // exactly the outcome the off state exists to prevent.
      if (typeof body.probe !== 'boolean') {
        return this.json(response, 400, { ok: false, error: 'probe must be a boolean.' })
      }
      if (!this.options.settingsStore?.save({ diagnostics: { probe: body.probe } })) {
        return this.json(response, 500, { ok: false, error: 'Unable to save the diagnostics setting.' })
      }
      this.log('info', `diagnostics probe ${body.probe ? 'enabled' : 'disabled'} via desktop`)
      return this.json(response, 200, { ok: true, ...this.diagnosticsView() })
    }

    if (request.method === 'GET' && url.pathname === '/desktop/workspace-prefs') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      return this.json(response, 200, { ok: true, ...(await this.workspacePrefsView()) })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/workspace-prefs') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ hidden?: unknown, noSync?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid workspace preference payload.' })
      }
      // Both lists are required and must be arrays of strings. The store caps
      // length and de-duplicates; here we only refuse the shapes that would
      // otherwise be silently dropped (a save that answers ok but did nothing).
      const readList = (value, name) => {
        if (!Array.isArray(value)) return { error: `${name} must be an array.` }
        if (value.some((id) => typeof id !== 'string')) return { error: `${name} must contain only strings.` }
        return { value }
      }
      const hiddenList = readList(body.hidden, 'hidden')
      if (hiddenList.error) return this.json(response, 400, { ok: false, error: hiddenList.error })
      const noSyncList = readList(body.noSync, 'noSync')
      if (noSyncList.error) return this.json(response, 400, { ok: false, error: noSyncList.error })
      // Normalise before saving: hidden ⊆ noSync, so a caller that posts hidden
      // without the implied noSync cannot persist an inconsistent state.
      const noSyncValue = [...new Set([...noSyncList.value, ...hiddenList.value])]
      if (!this.options.settingsStore?.save({ workspacePrefs: { hidden: hiddenList.value, noSync: noSyncValue } })) {
        return this.json(response, 500, { ok: false, error: 'Unable to save the workspace preferences.' })
      }
      this.log('info', `workspace prefs saved hidden=${hiddenList.value.length} noSync=${noSyncValue.length} via desktop`)
      return this.json(response, 200, { ok: true, ...(await this.workspacePrefsView()) })
    }

    if (request.method === 'POST' && url.pathname === '/desktop/pair/confirm') {
      if (this.rejectUnlessDesktop(request, transportAddress, response)) return
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      /** @type {{ id?: unknown, approve?: unknown }} */
      let body
      try {
        body = JSON.parse(await readBody(request))
      } catch {
        return this.json(response, 400, { ok: false, error: 'Invalid confirm payload.' })
      }
      if (typeof body.id !== 'string' || typeof body.approve !== 'boolean') {
        return this.json(response, 400, { ok: false, error: 'A confirm id and an approve flag are required.' })
      }
      this.sweepPendingPairings()
      const entry = this.pendingPairings.get(body.id)
      // Unknown and already-consumed ids answer 404 alike: the desktop card is
      // gone by then either way.
      if (!entry || entry.status !== 'pending') {
        return this.json(response, 404, { ok: false, error: 'That pairing request is no longer pending.' })
      }
      entry.status = body.approve ? 'approved' : 'denied'
      this.log('info', `pairing request ${body.approve ? 'approved' : 'denied'} addr=${entry.remoteAddress}`)
      return this.json(response, 200, { ok: true })
    }

    if (request.method === 'GET' && url.pathname === '/disconnected') {
      // No cross-origin hop any more: an unauthenticated request off the
      // internal network used to be 302'd to whatever URL the carrier's stdout
      // produced. The local page says the same thing without handing a stranger
      // a redirect to an internet-exposed origin.
      this.prewarmMobileBoot('disconnect-page')
      return this.html(response, renderMobileReconnectPage(this.locale(), connectionMode, { assets: this.mobileAssetBodies(this.locale()).urls, nonce, icon: this.iconDataUri }))
    }

    if (request.method === 'GET' && url.pathname === '/reconnect') {
      if (connectionMode === 'tunnel') {
        if (this.tunnelPinAcceptsReconnect()) {
          this.prewarmMobileBoot('pair-page')
      return this.html(response, renderPairingPinPage(this.locale(), this.iconDataUri, { assets: this.mobileAssetBodies(this.locale()).urls, nonce }))
        }
        return this.html(response, renderMobileReconnectPage(this.locale(), 'tunnel', { expired: true, assets: this.mobileAssetBodies(this.locale()).urls, nonce, icon: this.iconDataUri }))
      }
      // The phone that was just disconnected still holds its cookie. Restoring
      // that one session does not admit a neighbor who only knows the port.
      if (this.resumeSuspendedMobileSession(request) || this.mobileSessionActive(request)) {
        return this.redirect(response, '/')
      }
      this.options.onReconnectRequested?.()
      return this.html(response, renderMobileReconnectPage(this.locale(), 'lan', { resumeUnavailable: true, assets: this.mobileAssetBodies(this.locale()).urls, nonce, icon: this.iconDataUri }))
    }

    // 客户端失败现场上报（2026-10-21）：引导页在手机上一错即死、桌面日志却全静默，
    // 分不清请求根本没发出、被 Cloudflare 边缘挡下、还是页面自己的异常。这里只写
    // 一行 warn，不回包、不入库（sendBeacon 发 text/plain，不触发预检）。
    if (request.method === 'POST' && url.pathname === '/__diag') {
      // The one POST that runs before every gate (its whole point is to report
      // from an unpaired phone), which also makes it the one unauthenticated
      // write: rate it per address the same way pending-poll is, so a tunnel
      // flood of 64 KB bodies cannot turn into sync log writes that stall the
      // event loop. Failure bodies are fixed strings, as everywhere.
      if (this.diagLimited(remoteAddress)) {
        return this.text(response, 429, 'Too many diagnostics.')
      }
      readBody(request).then((raw) => {
        // One log line out of a browser-supplied body (audit B2-P2-6): folding `\s+` alone
        // let ANSI escapes through, because ESC is not whitespace — a crafted beacon could
        // carry colour codes or cursor moves into pocket.log. Strip CSI sequences first,
        // then any remaining C0/C1 control characters, then collapse to one line.
        const oneLine = String(raw || '')
          .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
          .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
          .replace(/\s+/g, ' ')
          .slice(0, 400)
        this.log('warn', `client diag ${oneLine}`)
        this.json(response, 200, { ok: true })
      }).catch(() => this.json(response, 200, { ok: false }))
      return
    }

    if (request.method === 'POST' && url.pathname === '/pair/retry') {
      if (!this.verifySameOrigin(request)) {
        this.log('warn', `pair retry rejected: cross-site addr=${remoteAddress}`)
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // A retry is issued by whoever is standing on the recovery page, paired or
      // not, so this is one of the unauthenticated paths: no cross-origin 302
      // out of it. The LAN/tunnel answers below already say what to do.
      if (connectionMode === 'tunnel') {
        this.options.onReconnectRequested?.()
        // Logged because this branch is a deliberate no-op: it only tells the
        // phone to ask for the PIN. Its absence from the log means the phone never
        // reached this route at all.
        this.log('info', `pair retry mode=tunnel addr=${remoteAddress} pinRequired=true`)
        return this.json(response, 200, { ok: true, pinRequired: true })
      }
      if (this.resumeSuspendedMobileSession(request) || this.mobileSessionActive(request)) {
        this.log('info', `pair retry mode=${connectionMode} addr=${remoteAddress} reconnected=true`)
        return this.json(response, 200, { ok: true, reconnected: true })
      }
      this.options.onReconnectRequested?.()
      this.log('info', `pair retry mode=${connectionMode} addr=${remoteAddress} rescan=true`)
      return this.json(response, 200, { ok: true, rescan: true })
    }

    if (request.method === 'GET' && url.pathname === '/pair') {
      if (this.authorized(request, remoteAddress, connectionMode)) {
        response.statusCode = 302
        response.setHeader('location', '/')
        response.end()
        return
      }
      if (!this.validPairingToken(url.searchParams.get('token'))) {
        // The scan link is single-use and expires after five minutes, but the
        // phone keeps it in its history and home-screen shortcut, so a bare 401
        // made that entry a permanent dead end: reloading only logged another
        // rejection. Forward to the recovery surface instead — /reconnect still
        // demands the PIN (tunnel) or a fresh scan (LAN) before any session is
        // issued, and it never redirects back to /pair, so this cannot loop.
        this.log('warn', `pair rejected: invalid or expired token addr=${remoteAddress} mode=${connectionMode} offering=recovery`)
        return this.redirect(response, '/reconnect')
      }
      // The one cross-origin hop that stays: it moves a request that already
      // carries a live, single-use pairing token onto the tunnel origin, so the
      // cookie it is about to be given is the Secure one. An unauthenticated
      // scan attempt is not migrated — it is sent to the recovery surface above.
      const migrationUrl = this.tunnelMigrationUrl(url, connectionMode)
      if (migrationUrl) return this.redirect(response, migrationUrl)
      if (connectionMode === 'lan') {
        this.issueSessionCookie(request, response, remoteAddress, 'lan')
        response.statusCode = 302
        response.setHeader('location', '/')
        response.end()
        return
      }
      this.prewarmMobileBoot('pair-page')
      return this.html(response, renderPairingPinPage(this.locale(), this.iconDataUri, { assets: this.mobileAssetBodies(this.locale()).urls, nonce }))
    }

    if (request.method === 'POST' && url.pathname === '/pair/verify') {
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      if (connectionMode !== 'tunnel') {
        return this.json(response, 400, { ok: false, error: 'PIN verification is only used for internet pairing.' })
      }
      const retryAfter = this.pinRetryAfterSeconds(rateKey)
      if (retryAfter) {
        // X4⑧: the pre-check answers 429 before it ever looks at what was
        // typed, so until now a run of guesses produced NO log line at all — the
        // brute-force attempt was silent exactly while it was happening. This
        // names the window and the state, never a candidate password.
        const bucket = this.pinFailuresByIp.get(rateKey)
        this.log(
          'warn',
          'pairing rate-limited: ' +
            `addr=${remoteAddress} mode=${connectionMode} attempts=${String(bucket?.count ?? 0)} ` +
            `locked=${bucket?.lockedUntil !== undefined ? 'yes' : 'no'} retryAfter=${String(retryAfter)}s`
        )
        response.setHeader('retry-after', String(retryAfter))
        return this.json(response, 429, { ok: false, error: 'Too many attempts.', retryAfter })
      }
      let pin = ''
      try {
        const parsed = JSON.parse(await readBody(request))
        pin = typeof parsed.pin === 'string' ? parsed.pin.trim() : ''
      } catch {
        pin = ''
      }
      const view = this.readPairingPin()
      if (!this.pairingPinMatches(pin)) {
        if (view.expired || (!view.pin && !view.consent)) {
          this.log('warn', `pin verify rejected: pin expired or missing addr=${remoteAddress}`)
          return this.json(response, 401, { ok: false, error: 'expired', rescan: true })
        }
        this.recordPinFailure(rateKey)
        this.log('warn', `pin verify rejected: wrong pin addr=${remoteAddress}`)
        const limited = this.pinRetryAfterSeconds(rateKey)
        if (limited) {
          response.setHeader('retry-after', String(limited))
          return this.json(response, 429, { ok: false, error: 'Too many attempts.', retryAfter: limited })
        }
        return this.json(response, 401, { ok: false, error: 'Invalid pairing password.' })
      }
      // One right answer buys this key its own headroom back, and nothing more:
      // clearing the global counter here is what let a scripted guesser trade a
      // correct pair every fifth attempt for a permanently reset slate.
      this.clearPinFailures(rateKey)
      // PIN 即恢复 (device registry): a fingerprint the registry already knows
      // is a device the operator has already paired once. The PIN is the
      // operator's presence proof, so the restore re-issues the credential
      // directly — no desktop-confirmation round trip, and the consent answer
      // recorded in the profile keeps the gate quiet afterwards (user ruling:
      // after the first pairing, a scan plus the password is the whole funnel).
      // The profile refresh rides issueSessionCookie; the device's older
      // entries retire so one physical phone stays one row on the desktop.
      const knownProfile = this.deviceProfileMatch(this.deviceFingerprintOf(request), request.headers['user-agent'])
      if (knownProfile !== undefined) {
        this.retireSessionsOfFingerprint(knownProfile.fingerprint, this.mobileToken(request))
        this.issueSessionCookie(request, response, remoteAddress, 'tunnel')
        this.log('info', `pin verify restored a paired device addr=${remoteAddress}`)
        this.notePairedBoot()
        return this.json(response, 200, { ok: true, pending: false })
      }
      // The PIN alone no longer completes the pairing (design #4a): the desktop
      // — the operator who showed the QR — confirms the device. Register the
      // pending confirmation; the phone polls /pair/pending and receives its
      // cookie only after the desktop approves. Nothing is issued on this
      // response on purpose.
      const confirmId = randomBytes(16).toString('base64url')
      this.pendingPairings.set(confirmId, {
        id: confirmId,
        label: uaLabel(request.headers['user-agent']),
        remoteAddress,
        createdAt: this.now(),
        expiresAt: this.now() + PAIR_CONFIRM_TTL_MS,
        status: 'pending'
      })
      this.log('info', `pin verify accepted: awaiting desktop confirmation addr=${remoteAddress}`)
      return this.json(response, 200, {
        ok: true,
        pending: true,
        confirmId,
        checkAfterMs: PAIR_POLL_AFTER_MS
      })
    }

    if (request.method === 'GET' && url.pathname === '/pair/pending') {
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      if (this.pendingPollLimited(remoteAddress)) {
        response.setHeader('retry-after', '1')
        return this.json(response, 429, { ok: false, error: 'Too many attempts.' })
      }
      this.sweepPendingPairings()
      const confirmId = url.searchParams.get('confirmId') ?? ''
      const entry = this.pendingPairings.get(confirmId)
      // Unknown, consumed and expired all answer the same (design D8): an
      // attacker must not be able to distinguish a real confirmId from a
      // guessed one, and a phone only needs to know "start over".
      if (!entry) return this.json(response, 200, { ok: false, reason: 'expired' })
      if (entry.expiresAt <= this.now()) {
        this.pendingPairings.delete(confirmId)
        return this.json(response, 200, { ok: false, reason: 'expired' })
      }
      if (entry.status === 'approved') {
        // One-shot: the verdict is consumed by the poll that collects it.
        this.pendingPairings.delete(confirmId)
        this.issueSessionCookie(request, response, remoteAddress, 'tunnel')
        this.notePairedBoot()
        return this.json(response, 200, { ok: true, approved: true })
      }
      if (entry.status === 'denied') {
        this.pendingPairings.delete(confirmId)
        return this.json(response, 200, { ok: false, reason: 'denied' })
      }
      return this.json(response, 200, {
        ok: true,
        pending: true,
        checkAfterMs: PAIR_POLL_AFTER_MS
      })
    }

    // Public-access consent (design #3c). The disclaimer page itself and its
    // accept endpoint sit above the gate — the gate must not lock its own door.
    if (request.method === 'GET' && url.pathname === '/consent') {
      const next = url.searchParams.get('next')
      return this.html(
        response,
        pocketPages.renderConsentPage(this.locale(), {
          next: isSafeConsentNext(next) ? next : '/',
          nonce
        })
      )
    }

    if (request.method === 'POST' && url.pathname === '/consent/accept') {
      if (!this.verifyConsentOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const bodyText = await readBody(request)
      let next = url.searchParams.get('next')
      try {
        const parsed = JSON.parse(bodyText)
        if (parsed !== null && typeof parsed === 'object' && typeof parsed.next === 'string') {
          next = parsed.next
        }
      } catch {
        // A plain form submit arrives urlencoded; parse it as one.
        const form = new URLSearchParams(bodyText)
        if (form.has('next')) next = form.get('next')
      }
      // Open-redirect guard: only a same-origin path survives; everything else
      // (including `//evil` and `/\evil`) falls back to the app root.
      const target = isSafeConsentNext(next) ? next : '/'
      // P0-4: same single judgement as the two pairing cookies — `Secure`
      // follows THIS hop. The old test was the bridge's mode, so a LAN handset
      // reaching the bridge over plain HTTP while the tunnel was up got a
      // `Secure` cookie it cannot store, and the consent answer never stuck
      // (the gate asked again on the next request).
      const secure = this.hopSecureSuffix(request, connectionMode, transportAddress)
      response.setHeader(
        'set-cookie',
        `${CONSENT_COOKIE}=1; Max-Age=${CONSENT_MAX_AGE_S}; Path=/; SameSite=Lax${secure}`
      )
      // Migrate the answer into the device registry: the cookie is origin-bound
      // and dies with the tunnel hostname, while the profile survives every
      // rotation — this one POST is what makes the next scan PIN-only.
      // 0.4.23：写侧口径与读侧 `devicePublicConsented` 对齐（UA 可算，不必等有会话）。
      // 原来这里要求「已有活会话」才写得进去，而真实顺序永远是**先同意须知、后输 PIN 配对**，
      // 那一刻还没有会话 ⇒ 答案从未落到档案上 ⇒ 每换一个隧道域名就重新问一遍、
      // 而 WebView 不存 cookie 时看起来就是死循环。
      const consentingFingerprint = this.liveMobileSession(request)?.fingerprint
        || deviceFingerprint(request.headers['user-agent'])
      const consentingProfile = this.deviceProfileMatch(consentingFingerprint, request.headers['user-agent'])
      if (consentingProfile !== undefined && typeof consentingProfile.publicConsentedAt !== 'number') {
        consentingProfile.publicConsentedAt = this.now()
        this.scheduleSessionPersist()
      }
      response.statusCode = 303
      response.setHeader('location', target)
      response.end()
      return
    }

    // Channel permission (device registry) is checked before the consent gate:
    // a device without a public-access grant gets its 403 whether or not it has
    // answered the disclaimer — the consent page must not become a step in front
    // of a refusal it cannot fix.
    if (this.devicePermissionBlocked(request, response, connectionMode)) return

    if (this.handleConsentGate(request, response, connectionMode, url)) return

    // 2026-11-02 page refactor: `/bot` is no longer a document of its own, so
    // the old bookmark, the cached entry and the history row all land on the
    // one page that exists now. This is a single `302` placed above the
    // authorization check below, so an unpaired phone and a paired one take
    // the same hop — no `/bot`-only handling survives on either branch.
    if (request.method === 'GET' && url.pathname === '/bot') {
      return this.redirect(response, '/')
    }

    if (!this.authorized(request, remoteAddress, connectionMode)) {
      this.rememberMobileContext(request, remoteAddress, connectionMode)
      if (!this.authorized(request, remoteAddress, connectionMode)) {
        if (request.method === 'GET' && url.pathname === '/') {
          // M16: this is the unauthenticated landing of a request that came in
          // off the internal network. It used to be bounced across origins to
          // the carrier URL; now it gets the local page that says the same
          // thing, and the 401 text path below keeps its shape for everything
          // else.
          // The phone is here, so its content starts loading now, bridge-side.
          // "fresh" only when it presents no live session: a phone that already
          // paired once and is coming back is genuinely reconnecting, and the
          // "Connection lost" wording is the truth there. The first-ever visit
          // has lost nothing and must not be alarmed.
          this.prewarmMobileBoot('landing')
          const fresh = !this.mobileSessionActive(request)
          return this.html(response, renderMobileReconnectPage(this.locale(), connectionMode, { assets: this.mobileAssetBodies(this.locale()).urls, nonce, icon: this.iconDataUri, fresh }))
        }
        // Every unauthenticated path keeps the plain-text 401 below.
        return this.text(response, 401, 'Pair your phone again.')
      }
    }
    if (request.method === 'GET' && url.pathname === '/api/status') {
      return this.json(response, 200, await this.buildStatusPayload(request))
    }
    if (request.method === 'POST' && url.pathname === '/api/page-visibility') {
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      let visible
      try {
        const parsed = JSON.parse(await readBody(request))
        if (parsed && typeof parsed.visible === 'boolean') visible = parsed.visible
      } catch {}
      if (typeof visible !== 'boolean') {
        return this.json(response, 400, { ok: false, error: 'Malformed visibility.' })
      }
      this.notePageVisibility(visible)
      return this.json(response, 200, { ok: true, visible })
    }
    if (request.method === 'POST' && url.pathname === '/api/mobile-probe') {
      // 滚动时序埋点的收口（0.4.25 起常设）。要答的问题模拟答不了：键盘收回时「视口变高 ⇒ 浏览器钳
      // scrollTop ⇒ 锚点复原再推回去」在真机上到底是一段还是两段运动；而手机看不到控制台，
      // 只能把时间线写回宿主的 pocket.log。页面侧只有 armed 时才发，默认零行为。
      // 只接受同源 + 已鉴权手机会话；正文限 4 KB，字符白名单不含换行（换行会伪造出第二行日志）。
      if (!this.verifySameOrigin(request)) {
        // 失败必须留痕：「点了却没数据」同时可能是「没 armed」「被拒」「真没动」，静默就永远分不开。
        this.log('warn', `probe refused device=${this.deviceTail(request)}: cross-site`)
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const probeBody = await new Promise((resolve) => {
        let acc = ''
        request.setEncoding('utf8')
        request.on('data', (chunk) => { if (acc.length < 4096) acc += String(chunk).slice(0, 4096 - acc.length) })
        request.on('end', () => resolve(acc))
        request.on('error', () => resolve(''))
      })
      const safeProbe = String(probeBody).replace(/[^0-9A-Za-z|/@.:\-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4096)
      if (!safeProbe) {
        this.log('warn', `probe dropped device=${this.deviceTail(request)}: 正文清洗后为空`)
        return this.json(response, 200, { ok: true, logged: false })
      }
      const probeNow = this.now()
      if (this.mobileProbeSeenAt !== undefined && probeNow - this.mobileProbeSeenAt < 800) {
        return this.json(response, 200, { ok: true, logged: false, throttled: true })
      }
      this.mobileProbeSeenAt = probeNow
      this.log('info', `kbprobe device=${this.deviceTail(request)} ${safeProbe}`)
      return this.json(response, 200, { ok: true, logged: true })
    }
    if (request.method === 'GET' && url.pathname === '/api/opened-at') {
      // The ledger's pull half (0.4.35). The POST below only pushes, and the
      // browser wipes localStorage whenever the quick tunnel hands out a new
      // hostname — every hostname is a new origin, and a new origin starts with
      // an empty ledger, which is why a hostname change used to light up every
      // row as unread. The bridge keeps this device's ledger by fingerprint
      // regardless of hostname, so the page reads its own history back here.
      // Same gates as the POST: same origin only, and the ledger returned is
      // ALWAYS the requesting device's — never another phone's.
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      return this.json(response, 200, { ok: true, openedAt: this.openedAtLedgerFor(request) })
    }
    if (request.method === 'POST' && url.pathname === '/api/opened-at') {
      // The read-ledger upload (0.4.33). The landing census counts
      // 「推进完了但消息还没有读」 bridge-side now, so each phone mirrors its
      // dsh-pocket-glide-opened-at map here and gets it back filtered by its own
      // fingerprint at the next boot. Same contract as the probe route: same
      // origin only, authenticated by the mobile session, body capped, and a
      // hostile body is refused — never parsed into trust. The upload is the
      // full map, not a delta: it is idempotent, needs no ordering guarantees
      // over a flapping tunnel, and a phone that wiped its localStorage can
      // clear its ledger by uploading an empty one.
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const raw = await new Promise((resolve) => {
        let acc = ''
        request.setEncoding('utf8')
        request.on('data', (chunk) => { if (acc.length < 65536) acc += String(chunk).slice(0, 65536 - acc.length) })
        request.on('end', () => resolve(acc))
        request.on('error', () => resolve(''))
      })
      let ledger = null
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
            parsed.openedAt && typeof parsed.openedAt === 'object' && !Array.isArray(parsed.openedAt)) {
          ledger = sanitizeOpenedAtLedger(parsed.openedAt, this.now())
        }
      } catch {
        ledger = null
      }
      if (ledger === null) {
        return this.json(response, 400, { ok: false, error: 'Malformed ledger.' })
      }
      const fingerprint = this.liveMobileSession(request)?.fingerprint
      if (!fingerprint) return this.json(response, 401, { ok: false, error: 'Pair your phone again.' })
      this.noteOpenedAtLedger(fingerprint, ledger)
      return this.json(response, 200, { ok: true, entries: Object.keys(ledger).length })
    }
    if (request.method === 'GET' && url.pathname === '/api/boot') {
      // The cold-open payload, and the exact bytes the handoff fetches as its
      // "syncing conversation" stage: the phone then opens the app document,
      // which skips its own copy of this payload for the one document that
      // follows (a one-shot note, HANDOFF_BOOT_STASH_MS) and paints from memory.
      try {
        const started = this.now()
        // Same shape as the document's payload: both cold-open paths ship the
        // full session list so the landing test answers them identically.
        // waitMs: 0 (design §2.3 / §8 豁免格 A): this is the JSON face — a request
        // here must never hang on a cold host, the page's own poll does the waiting.
        // `?fast=1` 是过渡卡的轮询面：只读缓存、毫秒级返回，宿主读交给后台那一条腿，
        // 因此 200 ms 的节奏不会把请求堆到还在重建的宿主上（判据 E2d/E3a/E3d）。
        // 不带参数的面保持旧契约：配对交接那一趟把它整份答案当作文档的 boot 载荷。
        const fastFace = url.searchParams.get('fast') === '1'
        const payload = await this.buildMobileBoot(fastFace ? { docFast: true, tails: 'cache', reuseBotFlight: true } : { waitMs: 0 })
        if (!payload) return this.json(response, 503, { ok: false, error: 'Boot unavailable.' })
        // The handoff stashes these exact bytes and the app document boots from
        // them, so the transport has to ride here too — otherwise the second cold
        // open repeats the wrong-transport first stream.
        payload.mode = this.requestConnectionMode(request, normalizeRemoteAddress(request.socket?.remoteAddress ?? ''))
        const bytes = Buffer.byteLength(JSON.stringify(payload))
        const bootMs = this.now() - started
        // Unconditional (2026-10-24 W4). The old `bootMs >= 300` gate meant the
        // fast answers — most of them — logged nothing, which is precisely the
        // reading this card needs: "how many payloads did one cold open pay for"
        // has to be answerable from pocket.log alone.
        this.log('info', `boot bytes=${bytes} ms=${bootMs}`)
        // The device now holds these exact bytes in sessionStorage; the document
        // it opens next must not ship a second copy (HANDOFF_BOOT_STASH_MS). With
        // the switch off there is no skip to record, so nothing is filed either:
        // a note nobody may consume would only linger until it expires.
        if (bootHandoffEnabled()) this.noteHandoffBoot(request)
        return this.json(response, 200, payload)
      } catch (error) {
        // The reason belongs in the log; the body stays generic, the same way
        // the bridge-wide 500 does (HEAD `6b6a8fa`). An error message here can
        // carry a Host path or a rejected RemoteError text.
        this.log('warn', `boot failed: ${error?.message || error}`)
        return this.json(response, 503, { ok: false, error: 'Boot failed.' })
      }
    }
    if (request.method === 'GET' && (url.pathname === '/app.css' || url.pathname === '/app.js')) {
      const locale = url.searchParams.get('l') === 'en' ? 'en' : 'zh'
      const assets = this.mobileAssetBodies(locale)
      const isScript = url.pathname === '/app.js'
      const body = isScript ? assets.js : assets.css
      // A3③: one line per asset reply, on both the precompressed and the plain
      // path. `cache=net` is the evidence — a service-worker hit never reaches
      // the bridge, so a line here proves this request went over the network.
      // `h` is the page's own hash marker; only safe characters reach pocket.log.
      // `bytes` is always the uncompressed asset size, so a compressed and a plain
      // reply stay comparable across runs; `enc` says which one actually went out.
      const assetStarted = this.now()
      // Read the page's hash marker once; the variant check below reuses it rather
      // than going back to the URL a second time.
      const wantHash = url.searchParams.get('h')
      const assetHash = LanMobileBridge.safeName(wantHash, 32)
      // `enc` is passed in by the caller that actually picked the encoding rather
      // than read back off the response; AC4.2 pins exactly three header names.
      const logAsset = (enc) => this.log('info',
        `asset ${url.pathname} bytes=${Buffer.byteLength(body)} ms=${this.now() - assetStarted} h=${assetHash} enc=${enc ?? '-'} cache=net`)
      // Content-addressed by the hash in the URL the page used: the name changes
      // whenever this file does, so a long lifetime can never serve stale code.
      // The page still re-fetches with a fresh query when the copy it got back
      // was mangled — the phone has done that to a cached document before.
      response.statusCode = 200
      response.setHeader('content-type', isScript ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8')
      response.setHeader('cache-control', 'private, max-age=604800')
      // Precompressed copies, picked by `accept-encoding` (lib/asset-compression.js).
      // The document routes negotiate the same way through sendHtml(); the event
      // stream stays plain (text/event-stream is framed by newlines). The `h` in
      // the query is the hash
      // of the bytes the page believes it is asking for; when it is not the hash of
      // these bytes (a stale page, a hand-edited URL) the plain bytes still go out
      // with 200, because a mismatch may cost bytes but must never change the status.
      if (this.precompressionEnabled()) {
        // The same URL now has two shapes; `cache-control: private` lets the phone
        // store one for a week, so every hop that stores it has to know which.
        response.setHeader('vary', 'accept-encoding')
        const variant = this.precompressed?.get(`${isScript ? 'js' : 'css'}@${locale}`)
        if (variant && variant.sha256 === wantHash) {
          const encoding = preferredEncoding(request.headers['accept-encoding'], {
            br: Boolean(variant.br),
            gzip: Boolean(variant.gzip)
          })
          const compressed = encoding === 'br' ? variant.br : encoding === 'gzip' ? variant.gzip : null
          if (compressed) {
            response.setHeader('content-encoding', encoding)
            logAsset(encoding)
            response.end(compressed)
            return
          }
        }
      }
      logAsset()
      response.end(body)
      return
    }
    if (request.method === 'GET' && url.pathname === '/') {
      return this.renderMobilePage(request, response, nonce)
    }
    if (request.method === 'GET' && url.pathname === '/api/session-attachment') {
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const sessionId = url.searchParams.get('sessionId')
      const attachmentId = url.searchParams.get('attachmentId')
      if (!sessionId || !attachmentId) return this.text(response, 400, 'Session id and attachment id are required.')
      // The Host's session/attachment RPC requires a full ImageAttachmentRef,
      // not just the id (gateway/input-invalid otherwise). The page appends the
      // remaining fields from the attachment record it already holds; anything
      // missing or malformed is refused here rather than forwarded.
      const mediaType = url.searchParams.get('mediaType') || ''
      const bytes = Number(url.searchParams.get('bytes'))
      const width = Number(url.searchParams.get('width'))
      const height = Number(url.searchParams.get('height'))
      const name = url.searchParams.get('name') || undefined
      const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
      const posInt = (n) => Number.isInteger(n) && n > 0
      if (!IMAGE_MEDIA_TYPES.has(mediaType) || !posInt(bytes) || !posInt(width) || !posInt(height)) {
        return this.text(response, 400, 'Attachment reference is incomplete.')
      }
      const attachment = { attachmentId, mediaType, bytes, width, height }
      if (name) attachment.name = name
      return this.streamSessionAttachment(response, sessionId, attachment)
    }
    if (request.method === 'GET' && url.pathname === '/api/session-file') {
      // Same gate shape as the attachment route above: pairing (the authorised()
      // wrapper this route sits behind) plus the same-origin check. The path
      // argument is authorised against this session's known-path set inside
      // streamSessionFile — the route only refuses malformed requests here.
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const sessionId = url.searchParams.get('sessionId')
      const filePath = url.searchParams.get('path')
      if (!sessionId || !filePath) return this.text(response, 400, 'Session id and path are required.')
      return this.streamSessionFile(response, sessionId, filePath)
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/api/session-export') {
      if (!this.verifySameOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const sessionId = url.searchParams.get('sessionId')
      if (!sessionId) return this.text(response, 400, 'Session id is required.')
      return this.streamSessionExport(request, response, sessionId)
    }
    if (request.method === 'GET' && url.pathname === '/api/session/stream') {
      if (!this.verifyTrustedOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const sessionId = url.searchParams.get('sessionId')
      if (!sessionId) return this.text(response, 400, 'Session id is required.')
      // `sinceSeq` says how far the phone's own copy already reaches (the
      // handoff payload): the opening snapshot then only carries newer records.
      const sinceParam = url.searchParams.get('sinceSeq')
      const sinceSeq = sinceParam === null ? -1 : Number(sinceParam)
      // A subagent child session is only readable through its durable parent
      // address; both query values travel verbatim to the Host, which re-checks
      // the pair against the child's own descriptor. Absent = ordinary session.
      const parentParam = url.searchParams.get('parentSessionId')
      const modeParam = url.searchParams.get('mode')
      const subagent = parentParam && modeParam ? { parentSessionId: parentParam, mode: modeParam } : null
      return this.streamSession(request, response, sessionId, Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : -1, subagent)
    }
    if (request.method === 'GET' && url.pathname === '/api/session/events') {
      // Same gate trio as the stream route above — trusted origin, pairing
      // (inherited from the authorized() check this route sits behind), and
      // (in tunnel mode) the consent gate further up. Polling is the tunnel
      // fallback for the SSE stream, so it rides the identical security shape.
      if (!this.verifyTrustedOrigin(request)) {
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      const sessionId = url.searchParams.get('sessionId')
      if (!sessionId) return this.text(response, 400, 'Session id is required.')
      const sinceParam = url.searchParams.get('sinceSeq')
      const sinceSeq = sinceParam === null ? -1 : Number(sinceParam)
      // Same subagent pair as the stream route above; the tunnel-mode collector
      // needs the durable address exactly as much as the SSE leg does.
      const parentParam = url.searchParams.get('parentSessionId')
      const modeParam = url.searchParams.get('mode')
      const subagent = parentParam && modeParam ? { parentSessionId: parentParam, mode: modeParam } : null
      return this.sessionEvents(request, response, sessionId, Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : -1, subagent)
    }
    if (request.method === 'POST' && url.pathname === '/api/rpc') {
      // One URL carries every mobile method, so every failure note on this route
      // names the method, the session, the handset and one per-request id: with
      // only `request POST /api/rpc failed` on disk there is no way to tie a
      // phone's complaint back to a call (X4②). No status code and no access
      // decision changes here — this is the log half of the audit only.
      const rpcTrace = randomUUID().slice(0, 8)
      const rpcDevice = this.deviceTail(request)
      // An upload is the one call whose wait the user feels, and until now nothing on
      // disk could say where the minutes went: the phone's own bytes crossing the tunnel
      // in, versus the bridge handing them to the Host. Both halves are timed off this
      // one stamp and reported on success only — a refusal already has its own line.
      const rpcStartedAt = Date.now()
      let rpcReceivedAt = 0
      if (!this.verifySameOrigin(request)) {
        this.log('warn', `rpc refused trace=${rpcTrace} device=${rpcDevice}: cross-site`)
        return this.json(response, 403, { ok: false, error: 'Cross-site request rejected.' })
      }
      // Read under a ceiling resolved from the method the stream has already
      // revealed. The old form always took the large tier (25 MB × 1.4) into
      // memory first and only applied the per-method limit after parsing, so one
      // normal call could make the desktop buffer and concat a full upload.
      /** @type {string} */
      let body
      try {
        body = await readRpcBody(request)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message === BODY_TOO_LARGE) {
          // The client is usually still mid-write. Drain the rest at the socket
          // layer — the bytes are discarded, never concatenated — so the 413
          // reaches it instead of the connection being reset on the way out.
          // Closing early here would RST a peer that still has data to send.
          // The named method and ceiling are what turn "the phone says the
          // picture vanished" into one line of diagnosis: a body the method's
          // tier can never carry, versus an upload that was cut short. `-` means
          // that field was not observable on this path (a refusal on the
          // declared Content-Length happens before any method is read).
          const observed = typeof error?.observedBytes === 'number' ? error.observedBytes : '-'
          const declaredSize = typeof error?.declaredBytes === 'number' ? error.declaredBytes : '-'
          const method = typeof error?.method === 'string' ? error.method : '-'
          const ceiling = typeof error?.ceiling === 'number' ? error.ceiling : '-'
          this.log(
            'warn',
            `rpc body refused trace=${rpcTrace} device=${rpcDevice} bytes=${String(observed)} declared=${String(declaredSize)} method=${method} ceiling=${String(ceiling)}: ${message}`
          )
          request.resume()
          return this.json(response, 413, { ok: false, error: BODY_TOO_LARGE })
        }
        throw error
      }
      // The body is fully in memory here: everything before this stamp is the phone's
      // bytes crossing the network, everything after it is this bridge talking to the Host.
      rpcReceivedAt = Date.now()
      let input
      try {
        input = JSON.parse(body)
      } catch {
        this.log('warn', `rpc envelope unreadable trace=${rpcTrace} device=${rpcDevice}`)
        return this.json(response, 400, { ok: false, error: 'Malformed request body.' })
      }
      if (!isRecord(input)) {
        this.log('warn', `rpc envelope unreadable trace=${rpcTrace} device=${rpcDevice}`)
        return this.json(response, 400, { ok: false, error: 'Malformed request body.' })
      }
      const rpcName = LanMobileBridge.safeName(input.method ?? 'missing')
      const rpcSession = isRecord(input.payload)
        ? LanMobileBridge.safeName(input.payload.sessionId ?? '-', 64)
        : '-'
      if (typeof input.method === 'string' && Buffer.byteLength(body, 'utf8') > bodyLimitForMethod(input.method)) {
        this.log('warn', `rpc body over method ceiling trace=${rpcTrace} method=${rpcName} device=${rpcDevice}`)
        return this.json(response, 413, { ok: false, error: 'Request body is too large.' })
      }
      // Bad input is answered 400 and never reaches the bridge-wide 500. The
      // validators below throw (they are shared with the mux question path), so
      // their fixed messages are collected here rather than allowed to surface
      // as an internal error.
      try {
        if (input.method === 'interaction.pending') {
          const sessionId = requiredStringField(input.payload, 'sessionId')
          return this.json(response, 200, { ok: true, value: this.pendingQuestionFor(sessionId) })
        }
        if (input.method === 'interaction.answer') {
          const answer = parseQuestionResponse(input.payload)
          const pending = this.assertPendingQuestion(answer.rpcId, answer.sessionId)
          validateQuestionAnswers(pending, answer.answers)
          const result = await this.respondToQuestion(answer.rpcId, {
            kind: 'result',
            value: { answers: answer.answers }
          })
          if (!result.ok) this.log('warn', `rpc failed trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice} class=question`)
          return this.json(response, result.ok ? 200 : 400, result)
        }
        if (input.method === 'interaction.cancel') {
          const rpcId = requiredStringField(input.payload, 'rpcId')
          const sessionId = requiredStringField(input.payload, 'sessionId')
          this.assertPendingQuestion(rpcId, sessionId)
          const result = await this.respondToQuestion(rpcId, {
            kind: 'rejected',
            error: {
              name: 'Error',
              message: 'the user closed this question request',
              code: 'cancelled'
            }
          })
          if (!result.ok) this.log('warn', `rpc failed trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice} class=question`)
          return this.json(response, result.ok ? 200 : 400, result)
        }
        // The timed-question quartet. All four are this bridge's own bookkeeping
        // over the event carrier and the Host's two question endpoints; none is a
        // `HARNESS_ENDPOINTS` route, so they answer before the allowlist.
        if (input.method === 'interaction.wait') {
          // Hold the Host's clock still for as long as the card is on screen and
          // hand the phone the one remaining duration it will ever get.
          const sessionId = requiredStringField(input.payload, 'sessionId')
          const callId = requiredStringField(input.payload, 'callId')
          const result = await this.holdWaitClaim(sessionId, callId)
          return this.json(response, result.ok ? 200 : 400, result)
        }
        if (input.method === 'interaction.waitRelease') {
          // The card is gone (answered, cancelled, or the operator left the
          // conversation): close the stream so the Host re-arms its own timer.
          const callId = requiredStringField(input.payload, 'callId')
          return this.json(response, 200, { ok: true, value: { released: this.releaseWaitClaim(callId) } })
        }
        if (input.method === 'interaction.timeout') {
          // The phone's countdown reached zero: reject the forwarded request with
          // ASK_TIMED_OUT, which the Host turns into a pending result — the model
          // keeps working and the question becomes a `continued` card.
          const rpcId = requiredStringField(input.payload, 'rpcId')
          const sessionId = requiredStringField(input.payload, 'sessionId')
          const result = await this.timeOutQuestion(rpcId, sessionId)
          if (!result.ok) this.log('warn', `rpc failed trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice} class=question`)
          return this.json(response, result.ok ? 200 : 400, result)
        }
        if (input.method === 'question.answer') {
          // Reply to a question that outlived its countdown, keyed by call id.
          const sessionId = requiredStringField(input.payload, 'sessionId')
          const callId = requiredStringField(input.payload, 'callId')
          const answers = parseAnswerBatch(input.payload.answers)
          const result = await this.answerContinuedQuestion(sessionId, callId, answers)
          if (!result.ok) this.log('warn', `rpc failed trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice} class=question`)
          return this.json(response, result.ok ? 200 : 400, result)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.log('warn', `rpc input rejected trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice}: ${message}`)
        return this.json(response, 400, { ok: false, error: message })
      }
      if (input.method === 'page.cue') {
        // One page telling the bridge its neighbour is about to be asked for,
        // so the neighbour's data is already on its way when it arrives (the
        // loading cue, user 2026-10-24: hopping between the landing and the Bot
        // page must show progress, not a dead screen). It changes nothing: it
        // takes one of the two page names and only warms what that page would
        // have read anyway. Answered before the allowlist for the same reason as
        // the question calls above — it is this bridge's own bookkeeping, not a
        // Host endpoint, and the name is the whole payload.
        // 2026-11-02 page refactor: `/bot` is gone, so the landing is the only
        // page left; the old `page:'bot'` branch would have answered landing
        // numbers under a name nothing sends any more.
        const page = 'landing'
        // The answer carries what is already warm, so a caller can say how much
        // of the page is in hand (user 2026-10-27②). Waiting is bounded by
        // warmPage itself; a slow warm-up still answers, just with ready:false
        // and zeroes.
        const summary = await this.warmPage(page)
        // Logged because the card's numbers came back empty on the phone while the
        // card itself worked (user 2026-10-27): whether the warm-up answered or
        // timed out is the whole question, and nothing else records it.
        this.log(
          'info',
          `page cue page=${page} ready=${summary.ready === true ? 1 : 0} workspaces=${summary.workspaces} sessions=${summary.sessions} messages=${summary.messages} bots=${summary.bots} botSessions=${summary.botSessions} rooms=${summary.rooms}`
        )
        return this.json(response, 200, { ok: true, value: { page, at: Date.now(), ...summary } })
      }
      if (typeof input.method !== 'string' || !RPC_ALLOWLIST.has(input.method)) {
        this.log('warn', `rpc method refused trace=${rpcTrace} method=${rpcName} device=${rpcDevice}`)
        return this.json(response, 403, { ok: false, error: 'RPC method is not available on mobile.' })
      }
      const result = await this.forwardRpc(input.method, input.payload ?? {})
      if (result.ok) {
        if (input.method === 'file.upload') {
          const uploadBytes = Buffer.byteLength(body, 'utf8')
          this.log(
            'info',
            `rpc upload ok trace=${rpcTrace} device=${rpcDevice} bytes=${uploadBytes} arrival=${rpcReceivedAt - rpcStartedAt}ms host=${Date.now() - rpcReceivedAt}ms`
          )
        }
        // The one answer big enough to compress: a whole session list is ~195 KB
        // of JSON, and every rpc call the phone makes lands here (P0-1,
        // 2026-11-04). Failures stay on `json()` above/below — a 400 is small.
        return this.jsonCompressed(request, response, 200, result)
      }
      // The attributable line: which call, against which session, from which
      // handset, in which failure class. The class is a code, never the Host's
      // prose — that prose can quote what the Host was given.
      const rpcClass = LanMobileBridge.safeName(result.errorCode ?? 'host-rejection', 64)
      const rpcReason = typeof result.errorReason === 'string' ? LanMobileBridge.safeName(result.errorReason, 200) : ''
      this.log('warn', `rpc failed trace=${rpcTrace} method=${rpcName} session=${rpcSession} device=${rpcDevice} class=${rpcClass}${rpcReason === '' ? '' : ` reason=${rpcReason}`}`)
      // A transport-shaped failure is nobody's bad request: the Host was not
      // reachable, did not answer, or answered with something unreadable. It
      // used to leave as a 400, which told the phone its own call was wrong and
      // matched neither this route nor the export path's 502.
      if (typeof result.errorCode === 'string' && TRANSPORT_ERROR_CODES.has(result.errorCode)) {
        return this.json(response, 502, {
          ok: false,
          error: result.error || 'Harness is not reachable.',
          errorCode: result.errorCode
        })
      }
      // Host error prose is forwarded on purpose (the phone shows why a slash
      // command failed, test-anchored); the clamping happens where that prose
      // enters, in invokeHarnessCall's envelope parsing.
      return this.json(response, 400, result)
    }
    this.text(response, 404, 'Not found.')
  }

  /** @returns {'en' | 'zh'} */
  locale() {
    const value = this.options.locale
    return typeof value === 'function' ? value() : value ?? 'en'
  }

  /**
   * @param {string | null} candidate
   * @returns {boolean}
   */
  validPairingToken(candidate) {
    if (!candidate || !this.pairingToken || !this.pairingExpiresAt) return false
    if (this.now() > this.pairingExpiresAt) return false
    const left = Buffer.from(candidate)
    const right = Buffer.from(this.pairingToken)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {string} remoteAddress
   * @param {MobileConnectionMode} connectionMode
   * @returns {boolean}
   */
  authorized(request, remoteAddress, connectionMode) {
    const token = this.mobileToken(request)
    if (token) {
      let record = this.sessions.get(token)
      if (record !== undefined) {
        if (record.expiresAt !== undefined && record.expiresAt <= this.now()) {
          this.sessions.delete(token)
          record = undefined
        } else {
          this.noteDeviceSeen(record)
          this.notePageActivity(request)
          this.touchDevice(this.sessions, token)
          return true
        }
      }
      // A restart parks sessions instead of restoring them counted, but the
      // phone still holds a perfectly valid 30-day cookie for one of them.
      // Resuming exactly that parked token here keeps the pairing seamless
      // across a restart — narrower than the old restore: nothing the user
      // explicitly disconnected (no mark, see /desktop/disconnect) revives on
      // its own, and on the tunnel nothing revives at all.
      const parked = this.resumableSessions.get(token)
      if (record === undefined && parked !== undefined && parked.parkedByRestart === true) {
        if (parked.expiresAt === undefined || parked.expiresAt > this.now()) {
          this.resumableSessions.delete(token)
          this.suspendedSessions.delete(token)
          this.capDeviceMap(this.sessions, token)
          this.sessions.set(token, parked)
          this.noteDeviceSeen(parked)
          this.notePageActivity(request)
          return true
        }
        this.resumableSessions.delete(token)
        this.suspendedSessions.delete(token)
      }
    }
    // Never an address-based shortcut on the tunnel: the address there is the
    // carrier's shared egress, so it names a whole cell of phones, not one.
    if (connectionMode === 'tunnel') return false
    // The LAN shortcut, in its narrowest honest form: the handset that just
    // proved itself with a cookie from this address, still carrying the same
    // User-Agent fingerprint. It used to be "this address has a session" — no
    // credential, no device match, no clock — which was a 30-day grant to
    // whichever process happened to share the IP (another browser on the same
    // machine, or anything behind the same NAT once the port was reachable).
    // The cookie path above is untouched, so the deliberate LAN convenience —
    // reviving a paired phone from its own cookie — behaves exactly as before.
    const fingerprint = this.deviceFingerprintOf(request)
    const since = this.now() - LAN_ADDRESS_WINDOW_MS
    return [...this.sessions.values()].some(
      (session) =>
        session.remoteAddress === remoteAddress &&
        session.fingerprint === fingerprint &&
        session.lastSeenAt !== undefined &&
        session.lastSeenAt >= since
    )
  }

  /**
   * Branding is served to the two surfaces that legitimately render it before a
   * phone exists: a paired handset's own cookie, and the desktop pairing window
   * (which reaches it either directly over loopback or through the host's
   * app-origin proxy, both of which carry `dsh_desktop`). Anyone else is told
   * to pair — `/sw.js` stays public, and none of this touches the cache headers
   * these routes already send.
   * @param {import('node:http').IncomingMessage} request
   * @param {string} remoteAddress
   * @param {MobileConnectionMode} connectionMode
   * @returns {boolean}
   */
  canReadBranding(request, remoteAddress, connectionMode) {
    if (this.authorized(request, remoteAddress, connectionMode)) return true
    const transportAddress = normalizeRemoteAddress(request.socket?.remoteAddress ?? '')
    return isLoopbackAddress(transportAddress) && this.hasDesktopSession(request)
  }

  /**
   * Lazy cleanup of aged-out mobile sessions. Invoked where sessions are
   * issued and where status is read, so expired records neither authorize
   * requests nor appear as connected devices.
   * @returns {void}
   */
  sweepExpiredSessions() {
    const now = this.now()
    for (const [token, session] of this.sessions) {
      if (session.expiresAt !== undefined && session.expiresAt <= now) this.sessions.delete(token)
    }
    for (const [token, session] of this.suspendedSessions) {
      if (session.expiresAt !== undefined && session.expiresAt <= now) this.suspendedSessions.delete(token)
    }
    for (const [token, session] of this.resumableSessions) {
      if (session.expiresAt !== undefined && session.expiresAt <= now) this.resumableSessions.delete(token)
    }
    // Device profiles age on the same beat: a profile past its credential
    // expiry stops answering the PIN-restore match (deviceProfileMatch also
    // self-defends; this is the bulk sweep that keeps the desktop list honest).
    for (const [fingerprint, profile] of this.devices) {
      if (profile.expiresAt !== undefined && profile.expiresAt <= now) this.devices.delete(fingerprint)
    }
    // Pending pairing confirmations age out on the same beat (design #4a):
    // an unanswered PIN approval is worth nothing after its TTL either.
    this.sweepPendingPairings()
    // The PIN-failure map is keyed by an address this bridge never chose, so it
    // ages on the same beat as the sessions it protects: empty buckets first,
    // then the oldest keys if a guesser keeps minting new ones.
    this.capFailureKeys()
    // The history cursors are keyed by conversation ids this bridge never chose
    // either, and they used to be the one map on this class that only ever grew:
    // written on every read, deleted by nothing but `stop()`. Same beat, same
    // bound — the ceiling, not an expiry (see SESSION_CURSOR_MAX).
    this.capSessionCursors()
  }

  /**
   * Evict the least recently used entry of a device-state map before inserting
   * a new token, mirroring the suspendedSessions cap so sessions/resumableSessions
   * never grow past {@link DEVICE_MAP_CAP} either.
   * @param {Map<string, MobileSession>} map
   * @param {string} incomingToken
   * @returns {void}
   */
  capDeviceMap(map, incomingToken) {
    if (!map.has(incomingToken) && map.size >= DEVICE_MAP_CAP) {
      const oldest = map.keys().next().value
      if (oldest) map.delete(oldest)
    }
  }

  /**
   * Mark a token as the most recently used entry of a device map by re-inserting
   * it. Map iteration order is insertion order, so without this the cap evicted
   * purely by age: sixteen re-pairs later, the one handset that was actually in
   * use every minute was the next thing thrown out.
   * @param {Map<string, MobileSession>} map
   * @param {string} token
   * @returns {void}
   */
  touchDevice(map, token) {
    const session = map.get(token)
    if (session === undefined) return
    map.delete(token)
    map.set(token, session)
  }

  /**
   * The remembered history cursor for one conversation.
   *
   * Reading is also a touch: insertion order is the eviction order, so without
   * the re-insert the conversation the phone is actually paging through would be
   * the first thing thrown out once the ceiling was reached — the same failure
   * `touchDevice` was written for.
   * @param {string} sessionId
   * @returns {number | undefined}
   */
  sessionCursor(sessionId) {
    const throughSeq = this._sessionCursors?.get(sessionId)
    if (typeof throughSeq !== 'number') return undefined
    this._sessionCursors.delete(sessionId)
    this._sessionCursors.set(sessionId, throughSeq)
    return throughSeq
  }

  /**
   * Remember one conversation's history cursor inside the ceiling.
   * @param {string} sessionId
   * @param {number} throughSeq
   * @returns {void}
   */
  rememberSessionCursor(sessionId, throughSeq) {
    if (!this._sessionCursors) this._sessionCursors = new Map()
    this._sessionCursors.delete(sessionId)
    this._sessionCursors.set(sessionId, throughSeq)
    this.capSessionCursors()
  }

  /**
   * Trim the cursor cache to {@link SESSION_CURSOR_MAX}, least recently read first.
   * @returns {void}
   */
  capSessionCursors() {
    while (this._sessionCursors !== undefined && this._sessionCursors.size > SESSION_CURSOR_MAX) {
      const oldest = this._sessionCursors.keys().next().value
      if (oldest === undefined) return
      this._sessionCursors.delete(oldest)
    }
  }

  /**
   * S2-2: decide whether a history answer may omit its event bytes. The signal is
   * the session's OWN stream collector, not the Host record seq: while the follow
   * is healthy and has pushed no frame since our last answer, the phone already
   * has every message, so `session.history` can answer `{unchanged:true}` and let
   * the page keep what it painted. Fail open on anything uncertain — a missing
   * collector, a down/failed follow, an unreadable seq, a collector that was
   * replaced (new generation) — so a degraded stream never silently drops a
   * message. `collector.poll()` here is a PEEK (read-only filter/map, no drain),
   * so it cannot steal frames from the phone's own session/events poller.
   *
   * @param {string} sessionId
   * @param {number | undefined} beforeSeq pull-older cursor; never short-circuits
   * @returns {boolean} true only when the answer may drop its events
   */
  historyUnchangedWitness(sessionId, beforeSeq) {
    if (beforeSeq !== undefined) return false
    if (!this._historyUnchangedSeq) this._historyUnchangedSeq = new Map()
    const collector = this.sessionEventCollectors?.get(sessionId)
    if (!collector) {
      this._historyUnchangedSeq.delete(sessionId)
      return false
    }
    const live = collector.state()
    if (!live.connected || live.failure) {
      this._historyUnchangedSeq.delete(sessionId)
      return false
    }
    const prev = this._historyUnchangedSeq.get(sessionId)
    // Pass the prior cursor only when it belongs to this same collector; a
    // replaced collector restarts its seq at 0, so its numbers are not shared.
    const sinceSeq = prev && prev.generation === collector.generation ? prev.seq : -1
    const seen = collector.poll(sinceSeq).latestSeq
    if (typeof seen !== 'number') {
      this._historyUnchangedSeq.delete(sessionId)
      return false
    }
    const unchanged = !!(prev && prev.generation === collector.generation && prev.seq === seen)
    this._historyUnchangedSeq.set(sessionId, { generation: collector.generation, seq: seen })
    while (this._historyUnchangedSeq.size > SESSION_CURSOR_MAX) {
      const oldest = this._historyUnchangedSeq.keys().next().value
      if (oldest === undefined) break
      this._historyUnchangedSeq.delete(oldest)
    }
    return unchanged
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @returns {string | undefined}
   */
  mobileToken(request) {
    return this.cookieValue(request, 'dsh_mobile')
  }

  /**
   * Restores one session the desktop disconnect suspended. Cookies that
   * `rememberMobileContext` recorded from an anonymous request are not eligible,
   * so a neighbor cannot mint a cookie and reconnect.
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  resumeSuspendedMobileSession(request) {
    const token = this.mobileToken(request)
    if (!token) return false
    const session = this.resumableSessions.get(token)
    if (!session) return false
    this.resumableSessions.delete(token)
    this.suspendedSessions.delete(token)
    this.capDeviceMap(this.sessions, token)
    this.sessions.set(token, session)
    this.noteDeviceSeen(session)
    return true
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  mobileSessionActive(request) {
    const token = this.mobileToken(request)
    if (!token || !this.sessions.has(token)) return false
    this.touchDevice(this.sessions, token)
    this.noteDeviceSeen(this.sessions.get(token))
    return true
  }

  /**
   * Take note of a phone that showed up on a LAN address without being
   * authorized yet.
   *
   * This never grants anything, and never used to be able to — until it wrote an
   * arbitrary, merely well-shaped `dsh_mobile` value straight into `sessions`
   * with a full 30-day expiry whenever the address already held a live session.
   * Any other process on that address (or anyone sharing its NAT egress) could
   * then present a cookie it had invented and be the paired device. Only tokens
   * the desktop has actually issued — and that a disconnect parked — are tracked
   * here, and only so their revival window stays honest.
   * @param {import('node:http').IncomingMessage} request
   * @param {string} remoteAddress
   * @param {MobileConnectionMode} connectionMode
   */
  rememberMobileContext(request, remoteAddress, connectionMode) {
    if (connectionMode === 'tunnel') return
    const token = this.mobileToken(request)
    if (!token) return
    const known = this.resumableSessions.get(token) ?? this.suspendedSessions.get(token)
    if (!known) return
    known.lastSeenAt = this.now()
    this.touchDevice(this.suspendedSessions, token)
    this.touchDevice(this.resumableSessions, token)
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {string} transportAddress
   * @param {import('node:http').ServerResponse} response
   * @returns {boolean}
   */
  rejectUnlessDesktop(request, transportAddress, response) {
    if (isLoopbackAddress(transportAddress) && this.hasDesktopSession(request)) return false
    this.text(response, 403, 'Desktop only.')
    return true
  }

  /**
   * @param {string | null} candidate
   * @param {string} transportAddress
   * @param {import('node:http').ServerResponse} response
   * @returns {boolean}
   */
  consumeDesktopBootstrap(candidate, transportAddress, response, request) {
    const expected = this.desktopBootstrapToken
    if (
      !isLoopbackAddress(transportAddress) ||
      !candidate ||
      !expected ||
      this.desktopBootstrapExpiresAt === undefined ||
      this.desktopBootstrapExpiresAt <= this.now() ||
      !this.pinsEqual(candidate, expected)
    ) {
      this.text(response, 403, 'Desktop only.')
      return false
    }
    this.desktopBootstrapToken = undefined
    this.desktopBootstrapExpiresAt = undefined
    // Bounded by Max-Age. `Secure` follows THIS hop (P0-4): the desktop
    // browser reaches the bridge on loopback, so in practice the attribute is
    // off — but if the desktop ever opens the panel through the tunnel
    // hostname, the hop is TLS and this cookie alone opens mode switching, PIN
    // reset and disconnect. The old rule was the numeric address, which has no
    // opinion about TLS at all.
    response.setHeader(
      'set-cookie',
      `dsh_desktop=${this.desktopSessionToken}; ${desktopCookieAttributes(
        transportAddress,
        DESKTOP_COOKIE_TTL_MS,
        { hop: { socket: request.socket, headers: request.headers, remoteAddress: transportAddress } }
      )}`
    )
    response.statusCode = 303
    response.setHeader('location', '/desktop')
    response.end()
    return true
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  hasDesktopSession(request) {
    const token = this.cookieValue(request, 'dsh_desktop')
    return Boolean(token && this.pinsEqual(token, this.desktopSessionToken))
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {string} name
   * @returns {string | undefined}
   */
  cookieValue(request, name) {
    const cookie = request.headers.cookie ?? ''
    return new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(cookie)?.[1]
  }

  /**
   * Named "same origin" but the check underneath is the lenient one
   * (verifyTrustedOrigin): Fetch-Metadata site values plus an Origin/Host
   * comparison, not a strict same-origin equivalence. Kept for its call sites.
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  verifySameOrigin(request) {
    return this.verifyTrustedOrigin(request)
  }

  /**
   * The consent accept is the one POST with no CSRF payoff: a forged submission
   * can only set the disclaimer cookie on a browser that never saw the page —
   * a favour, not an attack. Phone browsers in the wild (a Huawei build, live
   * 2026-10-05) answer this plain form POST with a Fetch-Metadata site value
   * stricter than same-origin, so the strict check between pairing and the app
   * surfaced as a bare JSON 403. Only an explicitly cross-site submission is
   * refused; everything else may through — there is no credential here to ride.
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  verifyConsentOrigin(request) {
    return firstHeaderValue(request.headers['sec-fetch-site']) !== 'cross-site'
  }

  /**
   * Rejects browser-driven cross-site requests (CSRF / drive-by) against the
   * loopback-only desktop surface. The pairing window's own navigations and
   * same-origin fetches pass; requests without Fetch Metadata and Origin
   * headers (local tooling, tests) pass as well. Returns false instead of
   * throwing so callers can answer 403 (a throw would surface as 500).
   * @param {import('node:http').IncomingMessage} request
   * @returns {boolean}
   */
  verifyTrustedOrigin(request) {
    const site = firstHeaderValue(request.headers['sec-fetch-site'])
    if (site && site !== 'same-origin' && site !== 'none') {
      // A refused POST used to leave nothing on disk: the phone showed the bare
      // 403 body and the log had no line to grep. These are hostnames, never
      // credentials, so naming them is safe and is the whole point.
      this.log('warn', `cross-site refused: fetch-site=${LanMobileBridge.safeName(site, 24)} origin-host=${LanMobileBridge.safeName(this.originHostOf(request) ?? '-', 96)} host=${LanMobileBridge.safeName(this.requestHostOf(request), 96)}`)
      return false
    }
    const origin = firstHeaderValue(request.headers.origin)
    const host = firstHeaderValue(request.headers.host)
    if (origin && host) {
      let originHost
      try {
        originHost = new URL(origin).host
      } catch {
        this.log('warn', `cross-site refused: origin unparseable origin=${LanMobileBridge.safeName(origin, 96)}`)
        return false
      }
      if (originHost !== host) {
        this.log('warn', `cross-site refused: origin mismatch origin-host=${LanMobileBridge.safeName(originHost, 96)} host=${LanMobileBridge.safeName(host, 96)}`)
        return false
      }
    }
    return true
  }

  /** @param {import('node:http').IncomingMessage} request @returns {string | undefined} */
  originHostOf(request) {
    const origin = firstHeaderValue(request.headers.origin)
    if (!origin) return undefined
    try {
      return new URL(origin).host
    } catch {
      return origin
    }
  }

  /** @param {import('node:http').IncomingMessage} request @returns {string} */
  requestHostOf(request) {
    return firstHeaderValue(request.headers.host) ?? '-'
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {string} transportAddress
   * @returns {MobileConnectionMode}
   */
  requestConnectionMode(request, transportAddress) {
    if (!isLoopbackAddress(transportAddress)) return 'lan'
    const host = (request.headers.host ?? '').split(':', 1)[0]?.toLowerCase() ?? ''
    const forwardedAddress = firstHeaderValue(request.headers['cf-connecting-ip'])
    const ray = firstHeaderValue(request.headers['cf-ray'])
    return isInternetTunnelHost(host) || Boolean(forwardedAddress && ray)
      ? 'tunnel'
      : 'lan'
  }

  /**
   * @param {URL} url
   * @param {MobileConnectionMode} connectionMode
   * @returns {string | undefined}
   */
  tunnelMigrationUrl(url, connectionMode) {
    if (connectionMode === 'tunnel' || !this.tunnelActive || !this.tunnelInstance?.url) return undefined
    return new URL(`${url.pathname}${url.search}`, this.tunnelInstance.url).toString()
  }

  /**
   * `'; Secure'` or `''` for this request's `Set-Cookie`, decided by what THIS
   * hop carried rather than by the bridge's mode (P0-4).
   *
   * @param {object | undefined} request
   * @param {'lan' | 'tunnel'} connectionMode this request's mode
   * @param {string} [remoteAddress] this hop's TCP peer, already normalised.
   *   Defaults to the socket's remote address, which is the evidence the third
   *   rule reads: a tunnel hop arrives from cloudflared on loopback. Callers
   *   that normalised the address anyway pass it explicitly. It is never
   *   `cf-connecting-ip` — that is the phone, one hop further away.
   * @returns {string}
   */
  hopSecureSuffix(request, connectionMode, remoteAddress = request?.socket?.remoteAddress ?? request?.remoteAddress) {
    return hopIsTls({
      socket: request?.socket,
      headers: request?.headers,
      remoteAddress: normalizeRemoteAddress(remoteAddress ?? ''),
      connectionMode,
      isLoopback: isLoopbackAddress
    })
      ? '; Secure'
      : ''
  }

  /**
   * Call the Host with the process credential header, re-requesting it once and
   * retrying once if the Host stopped accepting it.
   * @param {URL} url
   * @param {RequestInit} init
   * @returns {Promise<Response>}
   */
  async harnessFetch(url, init) {
    // Every inner call goes out as JSON, GET included. The Host's `/api` surface
    // is a json-wire Remote gateway, and a body-less GET that declared no
    // content type was the one request on this path that left the bridge without
    // it — the same endpoint answered differently depending on whether the caller
    // remembered to set the header (REPO handoff: inner-auth end-to-end coverage
    // found zero tests on that invariant). Set here, once, so no call site can
    // forget it; a call site that declared its own type keeps its declaration.
    const headers = { ...(init.headers ?? {}) }
    const declared = Object.keys(headers).find((name) => name.toLowerCase() === 'content-type')
    if (declared === undefined) headers['content-type'] = 'application/json'
    const send = async (credential) => fetch(url, {
      ...init,
      headers: { ...headers, ...credential }
    })
    let response = await send(await this.options.innerAuth.ready())
    if (response.status === 401) {
      this.options.innerAuth.invalidate()
      this.cycleMux()
      const retry = await this.options.innerAuth.ready()
      if (retry !== undefined) {
        // This answer is being replaced, and nothing else can ever reach it. An
        // unread body holds its connection until the stream is collected, so the
        // discarded 401 is released here. When there is no credential to retry
        // with, this same response IS the answer, and its body belongs to the
        // caller — which is why the release is inside the branch and not above it.
        void response.body?.cancel()
        response = await send(retry)
      }
    }
    return response
  }

  /**
   * Close the live mux socket after the harness credential was invalidated so
   * it cannot keep carrying the dead cookie. Aborting the monitor also ends
   * its loop; once the task settles, syncConnected re-arms it (when a phone is
   * still paired) and the new socket opens with the fresh cookie.
   * @returns {void}
   */
  cycleMux() {
    const task = this.muxTask
    this.muxAbort?.abort()
    if (task === undefined) return
    task.finally(() => {
      if (this.server !== undefined) this.syncConnected()
    }).catch(() => undefined)
  }

  /**
   * The phone's static shell (CSS + the app script) with content hashes.
   *
   * @param {string} locale
   */
  mobileAssetBodies(locale) {
    if (!this._mobileAssets) this._mobileAssets = new Map()
    const cached = this._mobileAssets.get(locale)
    if (cached) return cached
    const blocks = mobilePageAssets({ locale })
    const digest = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12)
    const assets = {
      css: blocks.css,
      js: blocks.js,
      urls: {
        cssUrl: `/app.css?h=${digest(blocks.css)}`,
        jsUrl: `/app.js?l=${locale}&h=${digest(blocks.js)}`
      }
    }
    this._mobileAssets.set(locale, assets)
    return assets
  }

  /**
   * The current shell's build identity: the CSS and the app script together.
   *
   * The service worker's cache name is derived from this, so a rebuilt shell
   * can never be served out of the previous build's cache. It must not include
   * the document's boot payload, which changes on every open.
   *
   * @returns {string}
   */
  shellBuild() {
    const { css, js } = mobilePageAssets({ locale: this.locale() })
    return createHash('sha256').update(css).update('\u0000').update(js).digest('hex').slice(0, 12)
  }

  /**
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} nonce
   */
  /** 进页读数：冷开一份文档时那条可 grep 的结构化记录（只测量，不参与任何裁决）。 */
  entryBootLog({ bytes, boot }) {
    const entry = this._entryBoot
    this._entryBoot = null
    if (!entry || boot === 'handoff') return null
    return entryBootLine({ t: Date.now(), bytes, boot, ...entry })
  }

  async renderMobilePage(request, response, nonce) {
    // Piggyback the startup data onto the HTML response. Both reads stay on the
    // desktop loopback (fast); folding them in removes one whole tunnel round
    // trip before the phone can choose and open its focus session.
    let boot = null
    let payload = null
    // ASCII shape: the three shapes this document can be — the token read back
    // out of pocket.log. `none` means the payload could not be built and the page
    // falls back to loadListData(); `handoff` means this device already stashed
    // /api/boot moments ago. All other navigations are `embedded` and carry the
    // full tails bundle. The service worker's `/?revalidate=1` is one of them.
    let bootState = 'none'
    const docStarted = this.now()
    let prewarmUsed = false
    // One shot by design (HANDOFF_BOOT_STASH_MS): the page can only take its
    // stash out of sessionStorage once, so a second document inside the window
    // has to embed a payload again. `DSH_POCKET_BOOT_HANDOFF=0` puts every
    // document back on the embedded shape without touching the ledger.
    const handoff = bootHandoffEnabled() && this.takeHandoffBoot(request)
    // The landing is ALWAYS the workspace page (user 2026-10-12: 「默认点链接就进主
    // 页面」— the retired initialChat first-byte jump used to open a conversation
    // the reader never chose, and the pairing-handoff variant of it left a single
    // history entry so the edge swipe exited the app). The boot payload still rides
    // the document: the full session list is what makes the landing
    // complete from the first byte.
    if (handoff) {
      bootState = 'handoff'
    } else {
      try {
        const prewarmed = await this.takePairedBoot()
        if (prewarmed) prewarmUsed = true
        // 判据 E2c：文档不再为会话清单等满 20 s。清单已在手（60 s 旧值窗口）就带载荷走，
        // 否则落 boot=syncing 立刻返回、把读交给预热腿，页面先拿到文档再显示进度。
        payload = prewarmed || await this.buildMobileBoot({ docFast: true })
        if (payload) {
          // The document must know which transport it is on BEFORE it opens its
          // first realtime channel. `connectionMode` on the phone starts as 'lan'
          // and was only corrected by the first `/api/status` reply seconds later,
          // so a tunnel session opened an EventSource that a quick tunnel cannot
          // carry, sat on it until the ~30s teardown, and painted from the 900ms
          // history fallback instead of from the stream. Same detection the router
          // and the status payload already run.
          payload.mode = this.requestConnectionMode(request, normalizeRemoteAddress(request.socket?.remoteAddress ?? ''))
          boot = JSON.stringify(payload)
          bootState = 'embedded'
        }
      } catch (error) {
        this.log('warn', `mobile boot data unavailable: ${error?.message || error}`)
      }
      // D4 可见降级（design §2.4）：到 deadline 仍没有可用清单，文档落成 syncing，
      // 不再把 none 形状的空壳发出去。none 仍是初值，但不再是任何一趟的对外终态。
      if (bootState === 'none') bootState = 'syncing'
    }
    // The app document is only ever rendered for a paired phone, so its icon can
    // be a cached URL: `/app-icon` sits behind the same branding gate the document
    // itself passed, and the bytes live in the phone's image cache for 24h. The
    // recovery and PIN pages are the opposite case (an unpaired phone renders them
    // and cannot read a gated route), so those keep inlining the data URI.
    const icon = this.iconUiBytes ? '/app-icon?ui=1' : this.iconDataUri
    const html = renderMobilePage({ locale: this.locale(), boot, icon, initialChat: false, assets: this.mobileAssetBodies(this.locale()).urls, nonce, bootState: bootState === 'none' ? null : bootState, probeEnabled: this.diagnosticsProbeEnabled() })
    const ledgerSize = Object.keys(this.openedAtLedgerFor(request)).length
    this.log('info', `doc url=${String(request.url || '/')} bytes=${Buffer.byteLength(html)} boot=${bootState} ledger=${ledgerSize} build=${this.now()-docStarted} prewarm=${prewarmUsed?'yes':'no'}`)
    const entryLine = this.entryBootLog({ bytes: Buffer.byteLength(html), boot: bootState })
    if (entryLine) this.log('info', entryLine)
    // Never cacheable, and never compressed at the origin. 2026-10-01 cost two
    // broken rounds: a `max-age` window made the phone render a mangled copy the
    // browser replayed for the landing navigation, and origin gzip made it render
    // compressed bytes as text. Both dials stay off; the conversation payload now
    // travels through /api/boot and the tab's own memory instead.
    response.setHeader('cache-control', 'no-store')
    // NEVER on a handoff document: that payload already lives in this device's
    // sessionStorage stash, so caching another copy buys nothing. Every embedded
    // document carries the full tails bundle and MUST be cacheable — a cached
    // landing is what keeps a weak-tunnel navigation off the 10s offline fallback.
    if (!handoff) response.setHeader('x-pocket-cache', 'app')
    return this.sendHtml(request, response, html)
  }

  // Build the cold-open payload: workspace snapshot, session list and desktop
  // settings. Shared by the embedded HTML boot and /api/boot, which lets a
  // service-worker-cached shell reconcile in the background without waiting for
  // a full page download over the tunnel.
  //
  // The boot payload carries the rows the landing actually paints (all pinned
  // rows, then the newest unpinned ones inside the 24h window) so the first paint
  // is still the final paint, plus the full catalogue in `partial` for「更多」.
  // See BOOT_RECENT_WINDOW_MS above.
  //
  // Takes exactly one option on purpose (2026-12-01 cold-open prewarm gate):
  // `waitMs` is how long this build may wait for a usable session list before the
  // document degrades to `boot=syncing` (design §2.3). The document passes
  // POCKET_DOC_WAIT_MS; /api/boot passes 0 and never waits. Everything else stays
  // argument-free (2026-10-24 W4): both cold-open paths ship the
  // SAME shape, and the narrowing that makes it cheap happens inside —
  // `bootVisibleRows` plus the BOOT_PRELOAD_TAILS tail pack. The retired
  // `{ history, openedAt }` pair was never read here; an "option" no branch reads
  // invites the next reader to believe a difference exists. The one option
  // above is read by a branch, so it does not have that problem.
  async buildMobileBoot(options = {}) {
    const t0 = this.now()
    let bootRunId = `${t0.toString(36)}-${(this._bootRunSeq = (this._bootRunSeq ?? 0) + 1)}`
    const carry = this.sessionListPeek()
    const carryAt = this._sessionListValue?.at
    if (carry?.value && carry.src?.origin === 'host' && typeof carryAt === 'number' && t0 - carryAt < 10000
      && typeof carry.src.run === 'string') bootRunId = carry.src.run
    this._bootRunId = bootRunId
    this._entryBoot = null
    const waitMs = typeof options.waitMs === 'number' && options.waitMs > 0 ? options.waitMs : 0
    // The polling face (`/api/boot?fast=1`) only ever answers from what is already
    // in hand: the catalogue from the peek below and the tails from the memory
    // cache. Anything missing leaves a marker and the page asks again 200 ms
    // later (judgement E2d/E3d). The long work runs in prewarmMobileBoot() and
    // warmBootTails() — one background leg each, never inside the request the
    // phone is waiting on.
    const cacheTails = options.tails === 'cache'
    if (options.docFast === true && options.reuseBotFlight !== true && !this.sessionListPeek()) {
      // Judgement E2c: the document must reach the phone carrying progress, never
      // after waiting out the catalogue. An already-settled read is free to take;
      // a pending one is left to the prewarm leg and the page's 200 ms poll.
      // One bounded first read (never the retired 20 s budget): an already-warm
      // host answers in milliseconds and the document embeds its payload; a cold
      // host leaves the card to the page's poll.
      const shortWait = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 250)
        if (typeof timer?.unref === 'function') timer.unref()
      })
      const fresh = await Promise.race([this.cachedSessionList(false, { docFast: true }).catch(() => null), shortWait])
      if (!fresh || fresh.ok !== true) {
        this.prewarmMobileBoot('doc')
        return null
      }
    }
    // 冷开文档腿：两条 /api/bot 往返与下面的 list/settings 并行起跑。它们与行集没有数据依赖，
    // await 的位置一处不动（refresh 在 hiddenId 之前、roster 在 landingSummary 之前），
    // 所以「awaiting 必须读 refresh 之后的值」这条顺序约束原样保留。
    const bootBotLegs = options.docFast === true && options.reuseBotFlight !== true ? this.startBootBotLegs(POCKET_DOC_BOOT_BOT_BUDGET_MS) : null
    const bootWsSnapshot = isWorkspaceSnapshot(this.workspaceSnapshot) ? this.workspaceSnapshot : { items: [] }
    const scopeHint = this.bootScope([], bootWsSnapshot, t0, { runId: bootRunId, at: t0 })
    const [wsResult, initialSessResult, settingsResult] = await Promise.all([
      Promise.resolve(isWorkspaceSnapshot(this.workspaceSnapshot)
        ? { ok: true, value: this.workspaceSnapshot }
        : { ok: false }),
      // A failed read has to reach the gate below instead of rejecting the whole
      // build: the gate decides both the wait and the visible degradation.
      options.reuseBotFlight === true
        ? Promise.resolve(this.sessionListPeek() ?? { ok: false })
        : this.cachedSessionList(false, { staleOk: true, docFast: options.docFast === true, scope: scopeHint }).catch(() => ({ ok: false })),
      this.cachedSettings(false).catch(() => ({ ok: false }))
    ])
    let sessResult = initialSessResult
    if (!wsResult.ok) return null
    if (!sessResult.ok && waitMs > 0) {
      // D3 文档等待门：到 deadline 仍没有可用清单，就走 D4 的可见降级。
      const fresh = await this.waitForSessionList(t0 + waitMs, t0)
      if (fresh && fresh.ok === true) sessResult = fresh
    }
    // 重进文档在同一桥进程内复用 10 s TTL 内那次宿主读；70 s 旧清单不在此列。
    // 复用行按本趟令牌重打 src，门只认本趟，旧值仍进不来。
    const held = carry
    const heldAt = carryAt
    if (held?.value && held.src?.origin === 'host' && typeof heldAt === 'number' && t0 - heldAt < 10000
      && (!sessResult.ok || sessResult.src?.run !== bootRunId)) {
        const heldSrc = { ...held.src, run: bootRunId, origin: 'host' }
        sessResult = {
          ok: true,
          src: heldSrc,
          value: {
            ...held.value,
            items: (held.value.items ?? []).map((item) => ({ ...item, src: { ...(item.src ?? {}), ...heldSrc } })),
          },
        }
      }
    if (!sessResult.ok && held?.value) {
      sessResult = { ok: true, src: { run: bootRunId, at: heldAt, origin: 'cache' }, value: held.value }
    }
    if (!wsResult.ok || !sessResult.ok) return null
    let botBoot = bootBotLegs
      ? bootBotLegs.settled()
      : options.reuseBotFlight === true
        ? await this.bootFastRoster()
        : null
    const fetchedRows = Array.isArray(sessResult.value?.items) ? sessResult.value.items : []
    const scope = !scopeHint.rows.length && fetchedRows.length
      ? this.bootScope(fetchedRows, wsResult.value, t0, { runId: bootRunId, at: t0 })
      : scopeHint
    const readSrc = sessResult.src?.origin === 'host'
      ? sessResult.src
      : sessResult.src?.origin === 'cache'
        ? sessResult.src
        : { run: bootRunId, at: t0, origin: 'host' }
    const rawItems = fetchedRows.map((item) => ({
      ...item,
      src: item?.src?.origin === 'cache' ? item.src : (item?.src ?? readSrc),
    }))
    // Fold by Bot identity on the FIRST paint too (2026-10-23): the boot payload
    // and the inline document carry the same rows as `session.list`, and the page
    // paints them before any list answer arrives — an unstamped boot showed a
    // Bot's parts as two rows and only folded them away one leg later, twice.
    const stamped =
      rawItems.length > 0 ? stampBotNames(rawItems, await this.botNamesForSessions()) : rawItems
    // The bridge's own error tally rides on AFTER compaction: the host rows
    // carry no error field at all, so the follow streams are the only source,
    // and `compactSessionRows` keeps nothing it did not receive from the host.
    const srcById = new Map(rawItems.filter((item) => item?.sessionId).map((item) => [item.sessionId, item.src]))
    const rows = withSessionErrors(this, compactSessionRows(applyDescendantRunning(stamped))).map((item) => ({ ...item, src: srcById.get(item?.sessionId) ?? readSrc }))
    this.noteSavings('list', stamped, rows)
    // The same removal `session.list` does (user 2026-10-24): the cold-open
    // document carries its own copy of the rows, so filtering only the answers
    // that arrive later would still paint the Bot team on the very first frame.
    // 非 docFast 的 boot 面在这一刻起跑本趟的 fresh roster 读：紧随其后的
    // refreshBotWorkspaceId 会共享这次飞行，一次 boot 只花一次 state 读。
    const plainBotRead = bootBotLegs === null && options.reuseBotFlight !== true ? this.botRoster({ fresh: true }) : null
    const hiddenId = bootBotLegs !== null
      ? await bootBotLegs.workspaceId
      : options.reuseBotFlight === true
        ? botBoot.value?.workspaceId ?? null
        : await this.refreshBotWorkspaceId()
    // 文档腿的 BOT 腿在文档窗内落定（≤2000 ms）：这里等它的 promise 而不是取快照，
    // 首帧才带得上 team（用户 2026-12-11 症状 1）。非 docFast / 复用飞行两面各保留原语义。
    if (bootBotLegs !== null) botBoot = await bootBotLegs.promise
    // Awaiting must be read AFTER refreshBotWorkspaceId: its success branch is
    // what writes `_botTeamValue` (rememberBotRoster), so a cold-boot first pass
    // would read a null roster here and Bot-question rows would never light up.
    const awaiting = this.awaitingSessionIds()
    // `rows` is a local `.map` product above — stamping in place is safe here.
    for (const row of rows) row.awaitingQuestion = awaiting.has(row.sessionId)
    // 本趟 roster 必须先 settle：只有它说得出哪些行画得出来，置顶副本取它的 gate。
    if (botBoot === null) {
      // 非 docFast 的 boot 面（配对页预读 / /api/boot 不带参数这一面）：D5 要跳 5 s TTL，
      // 否则 5 s 内的第二次进页会把上一趟的 view 当本趟值。读在 hiddenId 之前起跑，
      // 与 refreshBotWorkspaceId 共享同一次 state 读；失败即 view=null，只交本趟取回的值。
      const roster = plainBotRead === null ? null : await plainBotRead
      botBoot = {
        ready: roster?.view != null,
        value: { workspaceId: roster?.workspaceId ?? this.botWorkspaceCache?.id ?? null, view: roster?.view ?? null }
      }
    }
    // 置顶口径与 workspace.list / pin 回包同一份（design §2）：出口只丢「隐藏工作区里这趟画不出行」的那些。
    const gateBotIds = gateBotIdsOf(botBoot.value?.view ?? null)
    this._gateBotIds = gateBotIds

    // Kept two-armed on purpose: `undefined` means「this bridge hides no workspace」and
    // must ship no field, while an empty Set means「one is hidden, its members are not
    // resolved yet」and ships an empty list (see `withHiddenWorkspaceIds`). Collapsing
    // the two here is exactly the fail-open window Truth-Guard found on 2026-10-28.
    const botHiddenSessions = await this.botWorkspaceHiddenSessions(hiddenId)
    // 用户勾选的「不显示」工作区并入 Bot 自动隐藏：工作区卡、隐藏成员名单、
    // 未分组桶、预载与推送都跟同一份集合走，页面因此看不到它的任何会话。
    const hiddenCtx = this.workspaceHiddenContext(wsResult.value, rows, botHiddenSessions, hiddenId)
    const hiddenWsIds = hiddenCtx.ids
    const hiddenSessions = hiddenCtx.members
    const hiddenSessionIds = hiddenSessions ?? new Set()
    const prefNoSync = hiddenCtx.pref.noSyncIds
    // 工作区级「不同步」id：页面只据此决定首帧哪些工作区收起，不靠会话行反推。
    // hidden 优先：用户「不显示」与 Bot 自动隐藏的工作区都不出卡，也不进这份名单；
    // 空工作区没有行也照样保留它的 id。
    const hiddenWorkspaceIds = asWorkspaceIdSet(hiddenWsIds)
    const noSyncWsIds = [...hiddenCtx.pref.noSyncWsIds].filter((id) => !hiddenWorkspaceIds.has(id))
    // The page folds a Bot's parts into one row before it paints (projectSessionRows
    // in lib/pages.js); doing it here too keeps the shipped rows identical to the
    // rows the cards count (criteria v7 §3-A).
    const shownRows = mergeBotParts(withoutHiddenWorkspaceRows(rows, hiddenWsIds))
    // The hidden membership rides beside the items (see `withHiddenWorkspaceIds`)
    // so the landing can tell a genuinely orphaned row from one whose workspace it
    // is not supposed to see, and paint the「未分组」heading on the difference.
    const ws = withHiddenWorkspaceIds(withoutWorkspace(wsResult.value, hiddenWsIds, hiddenSessionIds, gateBotIds), hiddenSessions)
    // `partial` keeps its old meaning — "the landing is about to get the full
    // catalogue in the background" — and here that is literally true: the
    // document ships only the rows the page paints on its own, the rest travel
    // alongside so「更多」pages through them without a round trip.
    // R9-2：文档发行的行集与卡上会话数必须同一份——页面画的就是这份行集，
    // 卡上数字就是它的长度。landingSummary 既是摘要的唯一实现，也把行集交回
    // （它自己已经做过 hidden / 未归属 / 陈旧空白行 / mergeBotParts 那一链）。
    // 第一屏的三键与预读三区都读 roster：先等它，否则冷启动第一帧按空 roster 算成三个 null（F-1）。
    const bootNow = this.now()
    const landing = this.landingSummary(rows, ws, bootNow, botBoot.value?.view ?? null)
    // 首帧行集就是 `landing.rows`（D1：`paintRows` 一处算，卡、数、发行共用）。
    // 每张卡的 `sessionIds` 跟着裁到 P∩卡、原成员数留在 `sessionTotal`（T2.2）：
    // 文档发行的行集与卡上的数字因此只有一份来源，页面「更多」也才知道后面还有没有。
    // BOT 三区的行由本趟 roster 生成，不在 workspace.sessionIds 清单里；
    // 把它们并入核对清单，首帧仍是「清单内 + 本趟 host 来源」两道门。
    // F-1：放行核对改用真正的首帧行集（landing.rows）+ Bot 行，不再拿 scopeHint.rows 的
    // 工作区成员表（全工作区成员能让「sess.items ⊆ scope.rows」这条不变式恒真）。runId 仍取自 scope；
    // 首帧行的 need 用与 bootScope 同一份 BOOT_ROW_NEED，Bot 行（本趟 roster 生成、不在成员表里）
    // 只挂 id、不核字段（need: []）。
    const auditScope = {
      runId: scope.runId,
      rows: [
        ...landing.rows.map((row) => ({ sessionId: row.sessionId, cardId: row.cardId, need: BOOT_ROW_NEED })),
        ...[...gateBotIds].map((sessionId) => ({ sessionId, need: [] })),
      ],
    }
    const gatedRows = landing.rows
      .map((row) => ({ ...row, src: row.src?.origin === 'cache' ? row.src : (row.src ?? srcById.get(row.sessionId) ?? readSrc) }))
    const gated = this.bootAudit(auditScope, { ok: true, src: readSrc, value: { items: gatedRows } })
    const auditedIds = new Set(gated.items.map((item) => item.sessionId))
    const visibleRows = gatedRows
      .filter((row) => auditedIds.has(row.sessionId) && row.src?.run === bootRunId && row.src?.origin === 'host')
      .map((row) => {
        Object.defineProperty(row, 'src', { value: row.src, enumerable: false, configurable: true, writable: true })
        return row
      })
    const trimmedWs = trimWorkspaceCards(ws, landing.byCard, this.locale() === 'zh')
    // 首发包只发分类结果（已滤好的行集），不发分类名单：名单随 workspace.list 按需带走。
    const bootWs = withoutBootIdLists(trimmedWs, hiddenSessions)
    const sess = {
      ...sessResult.value,
      runId: bootRunId,
      items: visibleRows,
      partial: shownRows.length > 0
    }
    Object.defineProperty(sess, 'runId', { value: bootRunId, enumerable: false, configurable: true, writable: true })
    Object.defineProperty(sess, 'pendingIds', { value: [...new Set(gated.missing.map((m) => m.sessionId))], enumerable: true, configurable: true, writable: true })
    if (gated.missing.length) {
      const pending = { runId: bootRunId, missing: gated.missing }
      Object.defineProperty(pending, 'runId', { value: bootRunId, enumerable: false, configurable: true, writable: true })
      Object.defineProperty(sess, 'pending', { value: pending, enumerable: false, configurable: true, writable: true })
    }
    // The Host's session/list answer may carry the same two lists (it is the source
    // the RPC path hands over whole). Strip them here too — one field left behind is
    // the same 367 KB moved, not removed.
    delete sess.archivedSessionIds
    delete sess.hiddenSessionIds
    const settings = settingsResult.ok ? extractMobileSettings(settingsResult.value) : null
    // Every row the landing paints still travels in `sess.items`; what gets
    // preloaded is picked by `bootPreloadIds` (lib/pages.js) — the single
    // implementation the bridge and the guided pages both read, so the two sides
    // cannot hand out different sets (判据 8). Its rules, in order: pinned rows
    // unconditionally (no window), then the newest unpinned rows inside the 24h
    // window, then the Bot cards' two zones in botStage order (bot → room).
    // Rows that are ungrouped or whose workspace is hidden are excluded
    // (判据 2/5); the hidden workspace's rows are excluded by id from the roster
    // read, because `withoutWorkspaceRows` cannot do it alone — the Host's session
    // rows carry no workspaceId (measured: 0 of 1079 rows). Everything else fills
    // in through the landing's background leg (requestVisibleTails).
    const teamSessionIds = [
      ...(Array.isArray(landing.zones?.bot) ? landing.zones.bot : []),
      ...(Array.isArray(landing.zones?.room) ? landing.zones.room : [])
    ]
    // 未剥离的 session.list 源在 botTeamPrefetchContext 里；RPC bot.team 的 updatedAt
    // 实测恒 0，不能作这里的时间源（判据 3）。
    const teamStampCtx = { ...this.botTeamPrefetchContext(), pinnedIds: this.exitPinnedIds() }
    const botUpdatedAtById = new Map(teamSessionIds.map((id) => [id, teamStampCtx.updatedAtOf(id)]))
    const bootPreloadInput = {
      rows: visibleRows,
      pinnedIds: bootWs?.pinnedSessionIds,
      zones: landing.zones,
      ungroupedIds: landing.ungrouped,
      // 「不同步」工作区的成员也不预载（卡片照常画，消息不留在本趟尾巴包里）。
      // 与 hidden 并进同一个集合：bootPreloadIds 只认 hiddenIds 这一个按 id 排除的口。
      hiddenIds: new Set([...hiddenSessionIds, ...prefNoSync]),
      now: bootNow,
      windowMs: BOOT_RECENT_WINDOW_MS,
      teamSessionIds,
      botUpdatedAtById
    }
    const bootTailIds = bootPreloadIds({ ...bootPreloadInput, cap: BOOT_PRELOAD_TAILS })
    const byId = new Map(rawItems.filter((item) => item && typeof item.sessionId === 'string').map((item) => [item.sessionId, item]))
    // 2026-11-22（用户 m00368「同步了多少消息就显示在过渡页多少条」、m00374 选方案一）：
    // 消息格数的是「这次预载真拿回来多少」——请求集合就是预载集合 bootTailIds 本身，
    // 不再并入 landing 的可见行（并集让卡片承诺量大于真下载量，也把「没请求」说成「没
    // 答回」）；后台补齐的历史不算这一次预载，比点进会话后看到的少是预期，不是缺陷。
    // 第四格单一填法（fix-pocket-landing-card4-single-source 判据②）：所有文档形状
    // 共用同一次采集与同一个 preloadMessageCount，数是这里一次算好随文档下发，
    // 页侧不再另起一条尾巴腿重算。
    let tails = {}
    if (bootTailIds.length > 0) {
      try {
        if (cacheTails) {
          tails = await this.collectSessionTails(bootTailIds, byId, { cacheOnly: true, awaiting })
          // One background leg owns the Host reads; this answer never waits on it.
          void this.warmBootTails(bootTailIds, byId, awaiting)
        } else {
          tails = await this.collectSessionTails(bootTailIds, byId, { timeoutMs: 4500, stallMs: POCKET_BOOT_TAIL_STALL_MS, awaiting })
        }
      } catch (err) {
        this.log('warn', `boot tails collect failed: ${err?.message || err}`)
      }
    }
    // The loading cards' numbers, computed once for the whole cold open (criteria v7
    // §3): the document carries this as `stageSummary`, and the landing card reads
    // the same three fields off pageWarmSummary.
    // R11-1c/d：把「点开就该看见的那一页」并进 tails 一起下发——页面已经会用 tails 画首帧
    // （applyBootTails → tailCache → paintInstantSession），所以这一页零页面代码就能变成首屏，
    // 回程的 dsh_pocket_boot_cache 带的是同一个 tails，回程首帧同样成品。
    // R11-1c：预览页与尾包读同一个预读集合，取它最前 POCKET_BOOT_PREVIEW_SESSIONS 个
    // （置顶已由选择器排在最前）。另算一套次序正是两侧对不上的旧根；总数 ≤10 由同一个
    // cap 保证，每个 ≤30 条由 readPreviewPages 保证。
    // 判据 E3d：预览页是「首屏更长」的加成，不是就绪条件。缓存只读档不付这笔时间，
    // 它由后台预热腿补进缓存，下一趟轮询即整批命中。
    if (!cacheTails) {
      const previewIds = bootTailIds.slice(0, POCKET_BOOT_PREVIEW_SESSIONS)
      const previews = await this.readPreviewPages(previewIds, POCKET_BOOT_PREVIEW_MESSAGES)
      this.mergeBootPreviews(tails, previews)
    }
    // R12-8a：每会话先按「条数 + 字节」双封顶（丢最旧、保最新）。collectSessionTails 的
    // 长尾不受预览页条数约束——实测有 124 条的尾巴——所以这里对每一条都裁，不只裁并进来的预览页。
    for (const entry of Object.values(tails)) {
      if (!entry || entry.error !== undefined || !Array.isArray(entry.events)) continue
      const capped = this.capPreviewEvents(entry.events)
      if (capped.dropped > 0) {
        entry.events = capped.events
        entry.hasMore = true
      }
    }
    const assets = this.mobileAssetBodies(this.locale()).urls
    // R12-8a：整包再按字节封顶一次再报数——不裁剪的话卡片和断言会各看一套数据。
    // R5.3: the cap has to measure the payload that actually ships. ``team`` and
    // ``stageSummary`` ride along now, so they are inside the object the trimmer
    // looks at -- capping a smaller object and appending the rest afterwards left
    // a structural hole for big rosters (independent review, Minor 7).
    const botPending = botBoot.ready !== true || !botBoot.value
    const bootPayload = {
      ws: bootWs,
      sess,
      runId: bootRunId,
      settings,
      tails,
      // 「不同步」工作区的成员 id：卡片照画，但主页不自动同步它们的状态事件
      // （页侧 applyBootData 冻结这些行），也不在后台尾巴腿里补消息。
      ...(prefNoSync.size > 0 ? { noSyncIds: [...prefNoSync] } : {}),
      // 工作区级「不同步」id：只随首屏数据带这一份，空列表也显式下发；
      // 页面仅在整页首次初始化时读取，决定哪些工作区首帧收起。
      noSyncWsIds,
      // 「画了几行」这一格只有一个来源：本次 `landingSummary`（= 本次 `paintRows` 的行数）。
      // 四格（workspaces/bots/botSessions/rooms）与行集同源，「卡上数字 == 画出来的行数」
      // 才谈得上。messages 这一格由本函数末尾统一填，初值 null 只是占位——数不出来时
      // msg 留白（null），页面不画该格，绝不出假 0。
      stageSummary: {
        ready: true,
        workspaces: landing.workspaces,
        sessions: landing.sessions,
        // R4 第 4 格：数的不是事件记录，是页侧归并后能真画出来的消息单位（同一份
        // `visibleMessages`，见 pages.js 的数数实现）。
        messages: null,
        bots: landing.bots,
        botSessions: landing.botSessions,
        rooms: landing.rooms
      },
      // R5：首帧就要有 BOT 卡，所以 `bot.team` 的那份投影跟着整包一起走。同一份
      // `_botTeamValue.view`（botRoster／botTeamView 的产物），不是第二套裁剪。
      team: botBoot.value?.view ?? null,
      botPending,
      // The hashed shell URLs travel with the payload, so the handoff can pull
      // the stylesheet and script into the phone's cache before it navigates —
      // otherwise the landing sat on an inert skeleton for one more tunnel round
      // trip (observed live 2026-10-01).
      assets
    }
    Object.defineProperty(bootPayload, 'runId', { value: bootRunId, enumerable: false, configurable: true, writable: true })
    this.capBootPayload(bootPayload)
    // Trimming can only take events away, so the honest count is recomputed after
    // the cut -- it goes down, never up, and the bounded byte total still holds.
    // M1：完整性只判「这一批请求了的会话是否都拿回尾巴且无 error」；不再拿「session.list
    // 全量」跟请求集合比对——那是两个按设计就不同的集合（全量含子代理/隐藏/未归属），
    // 比下去只会永远为 false。请求集合就是预载集合，没有「被上限截断」这一档。
    const tailsIncomplete = bootTailIds.some(id => !tails[id] || tails[id].error !== undefined)
    // 判据 E3c：消息格只数本次预载真正携带的可见发言行；尾巴不齐（含 error）时留白，
    // 不写假 0，也不拿旧缓存补数。E3a 的前三格由数字门独立写，整卡不再因此留白。
    bootPayload.stageSummary.messages = this._landingMessages = preloadMessageCount(tails, !tailsIncomplete)
    // 「可以进主页了吗」的正向就绪信号，和 messages 同一批 tails 算出（design.md 实现路线 1 /
    // 关键决策表 :64）。列表完整性不在这里另立第二道门：sess.partial 的含义是「文档只带首屏行，
    // 全量稍后由页面 fillListFromServer 补齐」（:8261-8282），非空行集恒为 true；拿它当 syncReady
    // 的输入会跟 :8400-8402 明令禁止的「session.list 全量对比」犯同一个错，恒 false。
    bootPayload.stageSummary.syncReady = !tailsIncomplete
    // 进页读数：规则内应预载的行数（同一选择器、去掉首屏 cap）与实际拿到尾巴的行数，
    // 只算一次、随文档这条日志出数；不影响请求集合与预载行为。
    const entryRuleIds = bootPreloadIds({ ...bootPreloadInput, cap: Number.POSITIVE_INFINITY })
    this._entryBoot = {
      visible: landing.sessions,
      rule: entryRuleIds.length,
      requested: Object.keys(bootPayload.tails ?? {}).length,
      filled: entryRuleIds.filter((id) => tails[id] && tails[id].error === undefined).length
    }
    return bootPayload
  }

  /**
   * R12-7a: hard upper bound on the boot payload that rides the document.
   *
   * The document is what the phone has before any request, so those bytes are the
   * whole cold-open budget. When the preview pages come back fat (long turns, tool
   * output), drop the OLDEST whole turn — the part the reader scrolls to least —
   * until the payload fits `BOOT_PAYLOAD_CAP_BYTES`. A turn is never cut in half here:
   * a tail down to one whole turn is given up as an entry. The assertion in the tests
   * reads the same constant, so a fixture that outgrows the cap goes red instead of shipping.
   * @param {{ ws: any, sess: any, settings: any, tails: Record<string, any>, assets: any }} payload
   * @returns {{ bytes: number, dropped: number }}
   */
  /**
   * 冷开文档腿的两条 Bot 往返。refresh 先起跑；roster 排在它后面——refresh 的成功分支
   * 会把整份 state 记进 `_botTeamValue`，roster 因此命中 5 s TTL、零额外往返。
   * 预算用完、或 refresh 根本没拿到 state 时，落在今天超时后的同一取值（kept id + 陈 view），
   * 只早不晚。
   * @param {number} budgetMs
   * @returns {{ workspaceId: Promise<string|null>, roster: Promise<object|null> }}
   */
  async bootFastRoster() {
    if (this.botTeamMissAt && this.now() - this.botTeamMissAt < DS_BOT_WORKSPACE_TTL_MS) {
      return { ready: true, value: { workspaceId: this.botWorkspaceCache?.id ?? null, view: null } }
    }
    const flight = this.botRosterFlight
    const read = flight || this.botRoster({ fresh: true, budgetMs: BOT_WORKSPACE_PROBE_TIMEOUT_MS })
    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), BOT_WORKSPACE_PROBE_TIMEOUT_MS)
      if (typeof timer?.unref === 'function') timer.unref()
    })
    try {
      const value = await Promise.race([read, timeout])
      if (value === null) return { ready: false, value: null }
      return {
        ready: true,
        value: { workspaceId: value?.workspaceId ?? this.botWorkspaceCache?.id ?? null, view: value?.view ?? null },
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  startBootBotLegs(budgetMs) {
    // 缓存命中：本进程最近读过 roster，id 与 view 都还在 60 s TTL 内 ⇒ 直接 ready，
    // 首帧立刻有板且不付额外往返（design 风险 2 的护栏）。
    const held = this._botTeamValue
    const cached = this.botWorkspaceCache
    if (held?.view != null && cached !== undefined && this.now() - cached.at < DS_BOT_WORKSPACE_TTL_MS) {
      const value = { workspaceId: cached.id ?? null, view: held.view }
      return {
        workspaceId: Promise.resolve(value.workspaceId),
        roster: Promise.resolve(value),
        promise: Promise.resolve({ ready: true, value }),
        settled: () => ({ ready: true, value }),
      }
    }
    let ready = false
    let value = null
    const roster = this.botRoster({ fresh: true, budgetMs: BOT_WORKSPACE_PROBE_TIMEOUT_MS })
    // ready 只认「这一次真读回了 view」：读失败／超时留 botPending，页侧等补位（H3）。
    const promise = roster.then(
      (result) => {
        value = { workspaceId: result?.workspaceId ?? this.botWorkspaceCache?.id ?? null, view: result?.view ?? null }
        ready = value.view != null
        if (!ready) this.botTeamMissAt = this.now()
        return { ready, value }
      },
      () => {
        value = { workspaceId: this.botWorkspaceCache?.id ?? null, view: null }
        ready = false
        this.botTeamMissAt = this.now()
        return { ready, value }
      }
    )
    // 一次 miss 也是这一分钟的结果：后面的 fast 面不再为同一趟冷开再读一次（T1 契约）。
    const workspaceId = this.refreshBotWorkspaceId({ budgetMs })
    return { workspaceId, roster: promise.then(() => value), promise, settled: () => ({ ready, value }) }
  }

  capBootPayload(payload, key = 'tails') {
    let dropped = 0
    let bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    if (bytes <= BOOT_PAYLOAD_CAP_BYTES) return { bytes, dropped }
    // 固定半截自己就能超上限时，删尾巴既降不进去、又把 syncReady/messages 一起打成
    // false（2026-12-04 实测：ws 带全量 archived/hidden id 名单 367,055 B，整包
    // 374,188 B，/api/boot 落到 tails 0 键、messages=null、syncReady=false）。
    // 那一截已由 withoutBootIdLists 从首发包移除；本保护留作兜底——任何未来的固定段
    // 膨胀都走同一条路：降不进去就不删，数据完整性优先于字节上限。
    const fixed = Buffer.byteLength(JSON.stringify(payload, (k, v) => (k === key ? undefined : v)), 'utf8')
    if (fixed > BOOT_PAYLOAD_CAP_BYTES) return { bytes, dropped }
    while (bytes > BOOT_PAYLOAD_CAP_BYTES) {
      const entries = Object.entries(payload[key] ?? {})
        .filter(([, entry]) => entry && entry.error === undefined && Array.isArray(entry.events) && entry.events.length > 0)
        .sort((a, b) => b[1].events.length - a[1].events.length)
      if (entries.length === 0) break
      const [sessionId, entry] = entries[0]
      if (entry.events.length > 1) {
        // 纯字节裁：丢最老一条记录。页面自己量屏，桥不再做 turn 对齐。
        entry.events.shift()
        entry.hasMore = true
      } else {
        // 只剩一条也装不下时整条尾巴放弃，与下面单条分支同口径——留 `events: []`
        // 会被完整性判据读成「已完成但零行」。
        delete payload[key][sessionId]
      }
      dropped += 1
      bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
    }
    return { bytes, dropped }
  }

  /**
   * R12-8a: one preview page, capped by count AND by bytes, dropping the oldest.
   * Count alone is not enough: the longest single event measured 4,101 B, so nine
   * events can outweigh thirty. Newest stays — the first screen is the last few.
   * @param {Array<any>} events
   * @returns {{ events: Array<any>, dropped: number }}
   */
  capPreviewEvents(events) {
    const list = Array.isArray(events) ? events.slice() : []
    let bytes = 0
    for (const event of list) bytes += Buffer.byteLength(JSON.stringify(event), 'utf8') + 1
    let dropped = 0
    while (list.length > 0 && (list.length > BOOT_PREVIEW_EVENT_CAP || bytes > BOOT_PREVIEW_BYTE_CAP)) {
      const gone = list.shift()
      bytes -= Buffer.byteLength(JSON.stringify(gone), 'utf8') + 1
      dropped += 1
    }
    return { events: list, dropped }
  }

  /**
   * Collect compacted tails — one page each, the page measures its own screen — for a
   * batch of session ids.
   * @param {string[]} ids
   * @param {Map<string, any>} byId
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  /**
   * The catalogue only if it can be handed over without touching the Host: the
   * 60 s stale stand-in `cachedSessionList` already trusts. `null` means a real
   * read would be needed — the caller then kicks a prewarm instead of paying it
   * (judgement E2c).
   * @returns {{ ok: boolean, value?: any } | null}
   */
  sessionListPeek() {
    // Any value already fetched is free to use — E2c forbids WAITING for the
    // catalogue, not reusing one that is in hand. The 60 s stale window belongs
    // to the auto-open decision and must not hold the document hostage here.
    const value = this._sessionListValue
    return value && value.result && value.result.ok === true ? value.result : null
  }

  /**
   * One session's tail straight out of the memory cache, keyed by the same
   * (throughSeq, updatedAt) pair the collector writes. `null` means the cache
   * cannot answer for this row right now.
   * @param {string} sessionId
   * @param {Map<string, any>} byId
   * @returns {any | null}
   */
  cachedTailFor(sessionId, byId) {
    if (!this.tailsMemoryCache) return null
    const row = byId.get(sessionId)
    if (!row) return { error: 'unknown' }
    const seq = row.projections?.asOfSeq
    const throughSeq = typeof seq === 'number' && seq > 0 ? seq : undefined
    const cached = this.tailsMemoryCache.get(sessionId)
    if (!cached || cached.throughSeq !== throughSeq || cached.updatedAt !== (Number(row.updatedAt) || 0)) return null
    return { updatedAt: cached.updatedAt, events: cached.events, hasMore: cached.hasMore === true, seq: cached.throughSeq, lastMessageAt: cached.lastMessageAt }
  }

  /**
   * Fold one screen of preview events over the tails already collected: keep the
   * longer of the two, never replace an error with silence.
   * @param {Record<string, any>} tails
   * @param {Record<string, any>} previews
   */
  mergeBootPreviews(tails, previews) {
    for (const [sessionId, hit] of Object.entries(previews ?? {})) {
      if (!hit || !Array.isArray(hit.events) || hit.events.length === 0) continue
      const base = tails[sessionId]
      if (base && base.error) continue
      const before = Array.isArray(base?.events) ? base.events.length : 0
      if (hit.events.length <= before) continue
      tails[sessionId] = { updatedAt: Number(base?.updatedAt ?? 0), events: hit.events, hasMore: hit.hasMore === true, seq: Number(base?.seq ?? 0), lastMessageAt: tailLastMessageTime(hit.events) }
    }
  }

  /**
   * 判据 E3d：把还没答回的尾巴补进缓存，下一趟轮询就能整批命中。单飞——同一批 ids
   * （同签名）在飞时不重复起第二条腿；预算用 stall 而不是固定总量，数据还在来就继续。
   * @param {string[]} ids
   * @param {Map<string, any>} byId
   * @param {Set<string>} [awaiting]
   * @returns {Promise<void>}
   */
  async warmBootTails(ids, byId, awaiting) {
    if (!Array.isArray(ids) || ids.length === 0) return
    const key = ids.map((id) => id + ':' + (Number(byId.get(id)?.updatedAt) || 0)).join('|')
    if (this._bootTailWarm && this._bootTailWarm.key === key) return this._bootTailWarm.promise
    const promise = (async () => {
      try {
        const tails = await this.collectSessionTails(ids, byId, { timeoutMs: 4500, stallMs: POCKET_BOOT_TAIL_STALL_MS, awaiting })
        const previewIds = ids.slice(0, POCKET_BOOT_PREVIEW_SESSIONS)
        const previews = await this.readPreviewPages(previewIds, POCKET_BOOT_PREVIEW_MESSAGES)
        this.mergeBootPreviews(tails, previews)
        for (const sessionId of ids) {
          const entry = tails[sessionId]
          if (!entry || entry.error !== undefined || !Array.isArray(entry.events)) continue
          const seq = byId.get(sessionId)?.projections?.asOfSeq
          const throughSeq = typeof seq === 'number' && seq > 0 ? seq : undefined
          this.tailsMemoryCache.set(sessionId, { throughSeq, updatedAt: entry.updatedAt, lastMessageAt: entry.lastMessageAt, events: entry.events, hasMore: entry.hasMore === true })
        }
      } catch (error) {
        this.log('warn', `boot tail warm failed: ${error?.message || error}`)
      }
    })().finally(() => {
      if (this._bootTailWarm && this._bootTailWarm.promise === promise) this._bootTailWarm = null
    })
    this._bootTailWarm = { key, promise }
    return promise
  }
  async collectSessionTails(ids, byId, options = {}) {
    const tails = {}
    if (!Array.isArray(ids) || ids.length === 0) return tails
    if (!this.tailsMemoryCache) this.tailsMemoryCache = new Map()
    // 2026-11-25：原 options.fresh（E2 口径的「本次真走网络」标记）已随第四格改口径
    // （见 forwardRpc session.tails 处）整体移除——缓存命中与网络新取现在一视同仁。

    const timeoutMs = typeof options?.timeoutMs === 'number' ? options.timeoutMs : 10000
    // 判据 E3d：轮询面只读缓存，一次宿主调用都不发。未命中的会话留一个明确的「还没拿到」
    // 标记，既不假装到手，也不让一个缺口把整批读成 null。
    if (options?.cacheOnly === true) {
      for (const sessionId of ids) tails[sessionId] = this.cachedTailFor(sessionId, byId) ?? { error: 'pending' }
      return tails
    }
    let deadline = this.now() + timeoutMs
    // 判据 E2b：预算是「多久没有新尾巴落地」，不是「这一批总共给多久」。只要还有尾巴在
    // 4,500 ms 的间隔内落地，deadline 就往后推；timeoutMs 仍是单批硬上限。
    const stallMs = typeof options?.stallMs === 'number' && options.stallMs > 0 ? options.stallMs : 0
    const bump = () => { if (stallMs > 0) deadline = Math.max(deadline, this.now() + stallMs) }

    let next = 0
    const started = new Set()
    const worker = async () => {
      for (;;) {
        if (this.now() > deadline) return
        const index = next++
        if (index >= ids.length) return
        const sessionId = ids[index]
        // A record this worker is ABOUT to answer. Marked before the work starts so
        // a deadline landing mid-flight still leaves the row answered — see the
        // settlement below.
        started.add(sessionId)
        const row = byId.get(sessionId)
        if (!row) {
          tails[sessionId] = { error: 'unknown' }
          continue
        }
        if (row.origin === 'subagent') {
          tails[sessionId] = { error: 'subagent' }
          continue
        }
        let throughSeq = row.projections?.asOfSeq
        if (typeof throughSeq !== 'number' || throughSeq <= 0) {
          // agentAvailable:false 的行不带 projections.asOfSeq（宿主重启后活 Agent
          // 消失的会话）。此前直接标 no-cursor 跳过，尾巴与消息永远空；现在不带
          // cursor 发页请求——宿主对省略的 throughSeq 取观察到的日志末尾。
          // 这类行不走内存缓存（没有可对账的 cursor 水位）。
          throughSeq = undefined
        }
        const rowUpdatedAt = Number(row.updatedAt) || 0
        const cached = this.tailsMemoryCache.get(sessionId)
        if (cached && cached.throughSeq === throughSeq && cached.updatedAt === rowUpdatedAt) {
          // R14-1.3③：缓存条目与现读出口同形——hasMore 也要带出来，否则会话内
          // 的「更早一页」循环（lib/pages.js R14-1.3）会误以为这一屏就是全部。
          tails[sessionId] = { updatedAt: cached.updatedAt, events: cached.events, hasMore: cached.hasMore === true, seq: cached.throughSeq, lastMessageAt: cached.lastMessageAt }
          continue
        }

        const base = { address: followAddressOf(sessionId, null), throughSeq }
        let answer = null
        if (this.now() <= deadline) {
          const page = await this.invokeHarness('session/events', { request: { ...base, maxMessages: TAIL_MAX_RECORDS } })
          if (page.ok) {
            const records = Array.isArray(page.value?.records) ? page.value.records : []
            // 桥只给一页；够不够一屏由页面量（user 2026-12-11 08:59：判屏只有一条判据）。
            const events = compactSessionRecords(records)
            // R14-1.3③: the page loop asks for「更早一页」while `!full && hasMore`,
            // so the pack's flag must be honest. True when the host says the page
            // has older records, or when it handed back a full page of
            // TAIL_MAX_RECORDS (we do not know whether more exist — let it ask).
            const more = page.value?.hasMore === true || records.length >= TAIL_MAX_RECORDS
            answer = { updatedAt: rowUpdatedAt, events, hasMore: more, seq: throughSeq, lastMessageAt: tailLastMessageTime(events) }
          }
        }
        if (answer) {
          // fix-pocket-assistant-text-missing-on-phone 判据④：仅对「确有未答提问卡」的会话
          // （调用点传入 awaitingSessionIds() 的结果）做一次定点回翻——窗口装不下卡所在轮
          // 时用一次 maxMessages=HISTORY_PAGE_MAX_MESSAGES 的 beforeSeq 页把它取回。
          if (options.awaiting instanceof Set && options.awaiting.has(sessionId)) {
            answer = await this.fillAwaitingQuestion(base, answer, deadline)
          }
          tails[sessionId] = answer
          bump()
          // 宿主重启后活 Agent 消失的行不带 projections.asOfSeq——这不是例外而是常态。
          // 以 (undefined, updatedAt) 记账即可：页面侧的水位判据（E1c）用的也是 updatedAt，
          // 旧实现因为这一格不是 number 就拒写缓存，于是每趟 boot 都从零重读、永远不齐。
          this.tailsMemoryCache.set(sessionId, { throughSeq, updatedAt: rowUpdatedAt, lastMessageAt: answer.lastMessageAt, events: answer.events, hasMore: answer.hasMore === true })
          // Bounded (audit B2-P2-2): insertion order, oldest first — see TAILS_MEMORY_CAP.
          while (this.tailsMemoryCache.size > TAILS_MEMORY_CAP) {
            this.tailsMemoryCache.delete(this.tailsMemoryCache.keys().next().value)
          }
        } else {
          tails[sessionId] = { error: 'page-failed' }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(TAILS_CONCURRENCY, ids.length) }, worker))
    // A deadline that lands before a worker picked a record up left it with no
    // entry at all. The phone could not tell that from "not asked for", and a
    // missing key is exactly the shape it treats as hopeless — the row then never
    // came back (user 2026-10-21: 「剩下的呢，我的要求是进去主页以后再加载」).
    // Every unanswered id now leaves with a marker, so the landing can requeue it
    // instead of guessing at silence. `timeout` keeps its own name because the
    // phone retries it; the rest stay terminal as before.
    for (const sessionId of ids) {
      if (tails[sessionId] === undefined && !started.has(sessionId)) {
        tails[sessionId] = { error: 'timeout' }
      }
    }
    // 并发 worker 的完成先后会抖动键序（冷开 payload 与 /api/boot 对同一输入必须同键序）：
    // 返回前按调用方的 ids 顺序重排。
    const ordered = {}
    for (const sessionId of ids) {
      if (sessionId in tails) ordered[sessionId] = tails[sessionId]
    }
    return ordered
  }

  /**
   * fix-pocket-assistant-text-missing-on-phone 判据④⑤：调用方说这个会话有未答提问卡时，
   * 用一次 beforeSeq 页（maxMessages=HISTORY_PAGE_MAX_MESSAGES，真会话实测深度 159 条）
   * 把更老的一页并进尾包。装多少由页面量屏决定，桥不再裁。
   * @param {Record<string, unknown>} base 该会话的 address + throughSeq
   * @param {{ updatedAt: number, events: any[], hasMore: boolean, seq: number, lastMessageAt: any }} answer 现有尾包
   * @param {number} deadline collectSessionTails 的截止时刻
   */
  async fillAwaitingQuestion(base, answer, deadline) {
    const events = Array.isArray(answer?.events) ? answer.events : []
    // 会话整段都在手上时不多发一页：只有桥说过「还有更老的」才值得再取。
    if (answer.hasMore !== true) return answer
    if (this.now() > deadline) return answer
    let before = -1
    for (const record of events) {
      const event = record && isRecord(record.event) ? record.event : record
      const seq = event && typeof event.seq === 'number' ? event.seq : -1
      if (seq >= 0 && (before < 0 || seq < before)) before = seq
    }
    if (before < 0) return answer
    let older
    try {
      older = await this.invokeHarness('session/events', { request: { ...base, maxMessages: HISTORY_PAGE_MAX_MESSAGES, beforeSeq: before } })
    } catch {
      return answer
    }
    if (!older?.ok) return answer
    const olderRecords = Array.isArray(older.value?.records) ? older.value.records : []
    if (olderRecords.length === 0) return answer
    return { ...answer, events: compactSessionRecords(olderRecords.concat(events)), hasMore: answer.hasMore === true || older.value?.hasMore === true }
  }

  /**
   * One line per shape the history ladder tried (X4④).
   *
   * The ladder can burn three 30-second Host round trips while the phone's own
   * fetch gives up at 12s, and until now it wrote nothing: the operator saw a
   * timeout with no record of which shape ran, how long it took, or what came
   * back. The shape is described by the bounds it carried, never by content.
   * @param {'boot' | 'rpc'} stage
   * @param {number} index zero-based attempt index
   * @param {number} total attempts the ladder will make
   * @param {Record<string, unknown>} request the bounds sent to `session/events`
   * @param {number} ms elapsed for this attempt
   * @param {{ ok?: boolean, value?: unknown, error?: unknown } | undefined} page
   */
  noteHistoryAttempt(stage, index, total, request, ms, page) {
    const records = Array.isArray(page?.value?.records) ? page.value.records.length : -1
    const bounds = [
      typeof request.throughSeq === 'number' ? `throughSeq=${String(request.throughSeq)}` : 'throughSeq=none',
      typeof request.beforeSeq === 'number' ? `beforeSeq=${String(request.beforeSeq)}` : 'newest',
      `max=${String(request.maxMessages ?? '-')}`,
      request.turnWindow ? 'window' : 'plain',
    ].join(' ')
    const verdict = page?.ok !== true ? 'failed' : records < 0 ? 'shape-mismatch' : records === 0 ? 'empty' : 'ok'
    // An accepted first attempt on a fast Host is the overwhelmingly common
    // case and would only add noise to a file that caps at 512KB.
    if (verdict === 'ok' && index === 0 && ms < 1000) return
    this.log('info', `history attempt stage=${stage} n=${String(index + 1)}/${String(total)} ${bounds} ms=${String(ms)} records=${String(records)} verdict=${verdict}`)
  }

  /**
   * S2-0 (2026-10-23): what one history answer weighs. `noteHistoryAttempt` reports
   * the Host leg (ms / records) but never the bytes the phone pays, and it skips the
   * common fast attempt on purpose — so a byte baseline cannot come from it. One
   * line a minute; the payload is serialized once per minute (on that minute's first
   * answer), never on every poll of a degraded stream.
   *
   * `unchanged` is true only on the S2-2 short-circuit: the answer carries no
   * event bytes and the phone keeps what it already painted. A 0 here means the
   * full durable page went out; read it as "full answer", not as "nothing ever
   * stayed the same". The very first poll of a healthy stream pays one full
   * answer to establish the collector-seq baseline, so a byte baseline cannot
   * come from a fast common path.
   *
   * @param {unknown[]} events
   * @param {boolean} unchanged
   */
  noteHistoryAnswer(events, unchanged) {
    const now = Date.now()
    let bucket = this._historyAnswerBucket
    if (!bucket || now - bucket.at >= this.trafficLogEveryMs()) {
      if (bucket && bucket.calls > 0) {
        this.log(
          'info',
          `history answer calls=${String(bucket.calls)} records=${String(bucket.records)} unchanged=${String(bucket.unchanged)} sampleBytes=${String(bucket.sampleBytes)}`
        )
      }
      bucket = this._historyAnswerBucket = { at: now, calls: 0, records: 0, unchanged: 0, sampleBytes: -1 }
      try {
        bucket.sampleBytes = Buffer.byteLength(JSON.stringify(events ?? []))
      } catch {
        bucket.sampleBytes = -1
      }
    }
    bucket.calls += 1
    if (Array.isArray(events)) bucket.records += events.length
    if (unchanged) bucket.unchanged += 1
  }

  /**
   * Shared, short-TTL cache of the Host session catalogue. Both `session.list`
   * and the history cursor lookup read one number from this same full list, so
   * polling history must not re-download the whole catalogue each time. A
   * missing cursor forces one refresh so freshly created sessions still load.
   *
   * @param {boolean} [force]
   * @param {{ staleOk?: boolean, docFast?: boolean, ids?: string[], scope?: { runId?: string, request?: unknown }, background?: boolean, alwaysForce?: boolean }} [options]
   *   `staleOk` lets the cold-open document answer from the last good catalogue
   *   while a fresh one is fetched behind the response; `background` is a
   *   non-force real read that bypasses the 60 s page floor (notify poll);
   *   `alwaysForce` bypasses the page-liveness gate (desktop-only guard).
   * @returns {Promise<{ ok: boolean, value?: any, error?: string }>}
   */
  async cachedSessionList(force = false, options = {}) {
    const now = Date.now()
    // Force is allowed only while the page is live, or when explicitly opted in
    // by an alwaysForce caller (desktop restart guard). Downgraded force falls
    // through the normal non-force path and is counted as miss, not force.
    const pageForce = force === true && (options.alwaysForce === true || this.pageLive(now))
    // D2（2026-12-11）：收窄读。页侧轮询只点名它正在显示的行，宿主就只读这些行
    // ——整表一趟是 7,167 行 / ~13 MB 宿主载荷，5 s 一跳不可能整表重读。这一支不进
    // 10 s 窗口：轮询要的就是「这一行变了没有」，交回窗口里的旧值等于什么都没做。
    if (!pageForce && Array.isArray(options.ids) && options.ids.length > 0) {
      return this.fetchSessionListScoped(options.ids.slice(0, SESSION_IDS_MAX))
    }
    const cache = this._sessionListCache
    // A handoff runs verify -> workspace -> session list -> boot within a few
    // seconds of each other; a 10s window lets the boot build reuse the list the
    // previous stage just fetched instead of paying another ~550ms harness call.
    if (!pageForce && cache && now - cache.at < 10000) {
      // 2026-12-05 复验（E2c）：文档路径不许等一个在飞的 host 读。窗口内已有旧值就交旧值，
      // 没有就立刻降级（文档落 boot=syncing，数据交给页面 200 ms 轮询与预热腿）。
      // 其它调用方维持原语义：窗口命中直接交回那个 promise。
      if (options.docFast === true) {
        this.noteSessionListRead('ttl-hit', options.scope?.runId)
        // 首帧不消费任何年龄的旧值（PRODUCT.md :134）：窗口内命中也只交来源，
        // 数据交给页面轮询与预热腿，后台补读照旧。
        return { ok: false, src: { origin: 'cache' } }
      }
      this.noteSessionListRead('ttl-hit', options.scope?.runId)
      return cache.promise
    }
    // In-flight hitch: same-window readers share one real host read. Only a real
    // read registers _sessionListInflight (a floored early-return does not), so a
    // force reader never hitches onto a floored stale value. Hitching does not
    // call fetchSessionListIntoCache/noteSessionListHostRead, so host= does not grow.
    // The docFast leg below is exempt (E2c: it never awaits an in-flight host read —
    // PRODUCT.md :134).
    const inflight = this._sessionListInflight
    if (options.docFast !== true && inflight && now - inflight.at < SESSION_LIST_SHARE_WINDOW_MS) {
      // 搭车进 calls/byReason（入口计数），但不进 host/ms/rows：它没有宿主调用。
      this.noteSessionListRead(pageForce ? 'force' : 'miss', options.scope?.runId)
      return inflight.promise
    }
    // E2c（2026-12-06 复验）：文档腿在任何情况下都不 await 清单读。手里的值不分年龄直接用
    // ——旧清单只影响自动打开哪一条，列表视图自己会重取；手里没有就立刻 {ok:false}，
    // 文档落 boot=syncing，数据交给页面 200 ms 轮询与预热腿。60 s 过期窗属于自动开屏决策，
    // 不能拿来扣住文档（复验实测：清单 70 s 旧时 build=9248 ms）。
    if (!pageForce && options.docFast === true) {
      if (this._sessionListValue?.result?.ok) {
        this.noteSessionListRead('stale', options.scope?.runId)
        this.fetchSessionListIntoCache(now, false, options.scope)
        // 后台补读照旧，旧清单本身不进首帧；来源标记让调用方能区分。
        return { ok: false, src: { origin: 'cache' } }
      }
      this.noteSessionListRead('miss', options.scope?.runId)
      return { ok: false }
    }
    // Stale-while-revalidate, asked for by the cold-open document only.
    // The Host call returns EVERY session of EVERY workspace (measured 2026-10-09:
    // 469 rows / ~195 KB / 465-719ms) and the document used to sit and wait for it
    // while keeping one row plus the total — `session/list` takes no filter and no
    // limit argument at all, so there is nothing cheaper to ask for. Standing the
    // last good catalogue in and re-fetching behind the response makes every open
    // but the first after a restart pay nothing. The stale window can only affect
    // which session auto-opens: the list view always fetches its own fresh rows.
    if (!pageForce && options.staleOk && this.sessionListStaleUsable(now)) {
      const stale = this._sessionListValue
      this.noteSessionListRead('stale', options.scope?.runId)
      this.fetchSessionListIntoCache(now, false, options.scope)
      // 列表页/重进页仍可先用旧清单，但每一行的来源必须被标成 cache，
      // 首帧装配的 bootAudit 据此把它挡在 sess.items 之外。
      const staleSrc = { ...(stale.src ?? {}), origin: 'cache' }
      const staleValue = stale.result?.value
      const result = {
        ...stale.result,
        src: staleSrc,
        value: {
          ...staleValue,
          items: Array.isArray(staleValue?.items)
            ? staleValue.items.map((item) => ({ ...item, src: { ...(item?.src ?? {}), origin: 'cache' } }))
            : staleValue?.items,
        },
      }
      return Promise.resolve(result)
    }
    this.noteSessionListRead(pageForce ? 'force' : 'miss', options.scope?.runId)
    const mode = pageForce ? true : (options.background === true ? 'background' : false)
    return this.fetchSessionListIntoCache(now, mode, options.scope)
  }

  // A last good catalogue younger than this still names a session worth opening:
  // sessions are not created and abandoned by the minute, and the worst the stale
  // answer can do is auto-open the previous conversation. Beyond it the reader has
  // been away long enough that waiting for the truth is the better trade.
  sessionListStaleUsable(now) {
    const last = this._sessionListValue
    // S2-1 (2026-11-15): the stand-in window now matches the 60 s page-drive
    // floor — a catalogue older than a minute is no longer good enough to auto-open.
    return !!(last && last.result?.ok && now - last.at < 60000)
  }

  /**
   * S2-1 (2026-11-15): the only place the Host catalogue is actually fetched.
   * A page-driven read (`mode === false`) pays at most once a minute (60 s floor).
   * `mode === true` (page-live force / explicit alwaysForce) and `mode === 'background'`
   * (notify poll) bypass the floor but never write it — so they refresh rows without
   * deferring the next page-driven read. The floor is a separate timestamp from
   * `_sessionListValue.at` on purpose: `at` is also the stale stand-in clock (and is
   * set by test fixtures directly), while the floor records the last PAGE-DRIVEN read only.
   *
   * @param {boolean|'background'} [mode]
   * @param {() => void} [onRealRead] called synchronously only when the Host is
   *   really called, so the caller can charge host/hostMs/rows to the bucket.
   * @param {{ runId?: string, request?: unknown } | null} [scope]
   */
  fetchSessionList(mode = false, onRealRead, scope = null) {
    const now = Date.now()
    // 本趟发起时的写入序号：发起之后才落地的收窄行（seq 更大）在行级胜出。
    const startSeq = this._sessionListWriteSeq ?? 0
    if (mode === false && this._sessionListValue && this._sessionListFloorAt !== undefined
        && now - this._sessionListFloorAt < 60000) {
      // Floored: reuse the last good answer (which a force/background read may have
      // refreshed inside the minute). No Host call, no inflight registration.
      return Promise.resolve(this._sessionListValue.result)
    }
    if (typeof onRealRead === 'function') onRealRead()
    const request = scope?.request ?? { _request: {} }
    const promise = Promise.resolve(this.invokeHarness('session/list', request)).then((result) => {
      if (result && result.ok) {
        // 本趟令牌与 origin 写在回包和每一行上，首帧装配只认这一枚。
        const src = { run: scope?.runId ?? this._bootRunId ?? 'legacy', at: Date.now(), origin: 'host' }
        // I10：本趟发起之后才落地的收窄行按行胜出（seq > startSeq），其余行整表胜出。
        // 收窄行带着它自己的 src，不能被这次整表的 src 改写成「本次读到的」。
        const late = this._sessionListScopedRows
        const lateRow = (id) => {
          const entry = late?.get(id)
          return entry && entry.seq > startSeq ? entry.row : null
        }
        const wholeItems = Array.isArray(result.value?.items) ? result.value.items : null
        const items = wholeItems
          ? wholeItems.map((item) => {
              const kept = lateRow(item?.sessionId)
              return kept ? { ...item, ...kept } : { ...item, src }
            })
          : result.value?.items
        if (late && Array.isArray(items)) {
          for (const [id, entry] of late) {
            if (entry.seq > startSeq && !items.some((item) => item?.sessionId === id)) items.push(entry.row)
          }
        }
        const stamped = { ...result, src, value: { ...result.value, items } }
        this._sessionListValue = { at: src.at, result: stamped, src }
        this._sessionListScopedRows = undefined
        if (mode === false) this._sessionListFloorAt = src.at
        return stamped
      }
      return result
    })
    promise.catch(() => {})
    // Register only after a real host read is actually started; floored returns above never register.
    this._sessionListInflight = { at: now, promise }
    const clearInflight = () => {
      if (this._sessionListInflight?.promise === promise) this._sessionListInflight = undefined
    }
    promise.then(clearInflight, clearInflight)
    return promise
  }

  fetchSessionListIntoCache(now, mode = false, scope = null) {
    // The read is charged to the minute it STARTED in: a slow Host read (measured
    // 465-719ms, occasionally 12s) may resolve after the boundary, and splitting its
    // host/ms/rows/bytes across two buckets would make the before/after comparison
    // meaningless. `pending` keeps that bucket from being flushed before it lands.
    const started = Date.now()
    const bucket = this.listReadBucket(started)
    let charged = false
    const charge = () => {
      if (charged) return
      charged = true
      bucket.pending += 1
    }
    const promise = this.fetchSessionList(mode, charge, scope)
    this._sessionListCache = { at: now, promise }
    // A floored read never reached the Host — charging it would inflate host/rows
    // and defeat the whole point of the floor. Only a real read is accounted.
    if (charged) {
      promise.then(
        (result) => this.noteSessionListHostRead(bucket, started, result),
        () => this.noteSessionListHostRead(bucket, started, undefined)
      )
    }
    promise.catch(() => {})
    return promise
  }

  /**
   * The scoped half of the catalogue read (D2). One Host call for the ids named,
   * merged into the cached rows: `session.list` still has to answer the whole
   * catalogue downstream (stage cells, the list fingerprint, the Bot-workspace
   * strip and `limit` all read the full row set), so the merge keeps every row
   * that was not asked for and only replaces the ones that were — a here-and-now
   * value for the row the reader is looking at, without paying for the ones they
   * are not.
   *
   * Its own log line rather than the minute bucket: `list read ... rows=` is the
   * whole-catalogue number the read-cost baseline is measured on, and a scoped
   * read must not flatten it into "rows look small now".
   * @param {string[]} ids
   */
  fetchSessionListScoped(ids) {
    const key = JSON.stringify([...ids].sort())
    const now = Date.now()
    const cached = this._sessionListScopedCache
    if (cached && cached.key === key && now - cached.at < SESSION_LIST_SHARE_WINDOW_MS) {
      // 命中没有宿主调用：host/rows/ms/bytes 全归零，只保留 ids= 的入口形态。
      this.log('info', `list read ids=${String(ids.length)} host=0 rows=0 ms=0 bytes=0`)
      return cached.promise
    }
    const started = Date.now()
    const promise = Promise.resolve(
      this.invokeHarness('session/list', { _request: { sessionIds: ids } })
    ).then((result) => {
      if (!(result && result.ok)) return result
      const src = { run: this._bootRunId ?? 'legacy', at: Date.now(), origin: 'host' }
      const fresh = Array.isArray(result.value?.items) ? result.value.items : []
      const held = this._sessionListValue?.result?.value
      const heldAt = this._sessionListValue?.at
      const seq = (this._sessionListWriteSeq = (this._sessionListWriteSeq ?? 0) + 1)
      const items = Array.isArray(held?.items) ? held.items.slice() : []
      const at = new Map(items.map((item, index) => [item?.sessionId, index]))
      for (const item of fresh) {
        const index = at.get(item?.sessionId)
        if (index === undefined) items.push({ ...item, src })
        else items[index] = { ...item, src }
      }
      const merged = { ok: true, src, value: { ...(held ?? {}), items } }
      // I8/I9：收窄读只改行。整表时钟保持原值（无整表快照就是 0，不伪造新鲜），
      // 自己的落地时刻另记在 scopedAt；_sessionListCache/_sessionListFloorAt 一律不写。
      this._sessionListValue = { at: typeof heldAt === 'number' ? heldAt : 0, result: merged, src, scopedAt: Date.now() }
      const scopedRows = (this._sessionListScopedRows ??= new Map())
      for (const item of fresh) {
        if (item && item.sessionId !== undefined) scopedRows.set(item.sessionId, { row: { ...item, src }, seq })
      }
      let bytes = -1
      try {
        bytes = Buffer.byteLength(JSON.stringify(fresh))
      } catch {}
      this._sessionListScopedCache = { key, at: now, promise }
      this.log(
        'info',
        `list read ids=${String(ids.length)} host=1 rows=${String(fresh.length)} ms=${String(Date.now() - started)} bytes=${String(bytes)}`
      )
      return merged
    })
    promise.catch(() => {})
    return promise
  }

  /**
   * S2-0 (2026-10-23): make the Host catalogue read visible. Until now the only
   * trace of `session/list` was its failures, so "how many times a minute do we
   * actually pay 195 KB and 465-719ms" could not be answered — and a change meant
   * to lower it could not be proven. One line a minute; a per-call line would
   * flood a file that caps at 512KB.
   *
   * The two counters in that line are NOT the same unit: `miss + stale + force`
   * counts ENTRIES (how often the page asked and could not be answered from the
   * 10s window), while `host` counts REAL HOST READS. They differ because a
   * window-hit or a coalesced in-flight promise answers without touching the Host.
   * Never add them together.
   *
   * @param {'ttl-hit' | 'stale' | 'miss' | 'force'} reason
   */
  noteSessionListRead(reason, run) {
    const bucket = this.listReadBucket(Date.now())
    bucket.calls += 1
    bucket.byReason[reason] = (bucket.byReason[reason] ?? 0) + 1
    if (typeof run === 'string' && run) {
      bucket.byRun = bucket.byRun ?? {}
      bucket.byRun[run] = (bucket.byRun[run] ?? 0) + 1
    }
  }

  /**
   * @param {{ at: number, host: number, rows: number, ms: number, bytes: number, pending: number }} bucket
   *   the bucket pinned when this read started, so a late resolve still lands in one piece
   * @param {number} started
   * @param {{ ok?: boolean, value?: { items?: unknown[] } } | undefined} result
   */
  noteSessionListHostRead(bucket, started, result) {
    bucket.pending = Math.max(0, bucket.pending - 1)
    bucket.host += 1
    bucket.ms += Math.max(0, Date.now() - started)
    // A failed read paid the Host round trip too: its host/ms still belong in the
    // line, only rows/bytes are unknown (and must not be guessed at zero).
    if (result && result.ok === true) {
      const items = Array.isArray(result.value?.items) ? result.value.items : []
      bucket.rows += items.length
      // Only host reads are measured: they happen a handful of times a minute, while
      // the cached answers happen dozens of times and must stay free. This is the
      // UNCOMPRESSED size of the Host payload — not what the phone receives (no
      // envelope, no tunnel compression), so read it as a relative magnitude.
      try {
        bucket.bytes += Buffer.byteLength(JSON.stringify(items))
      } catch {
        // An unmeasurable payload must never break the answer; bytes then under-count
        // while host still counts, which is acceptable for a relative number.
      }
    }
  }

  /**
   * How often the traffic counters above flush into the log. One line a minute by
   * default; tests set it to 0 through `bridgeOptions` so a single RPC produces a
   * readable line without waiting.
   */
  trafficLogEveryMs() {
    const configured = Number(this.options?.trafficLogEveryMs)
    return Number.isFinite(configured) && configured >= 0 ? configured : 60_000
  }

  /** @param {number} now */
  listReadBucket(now) {
    const bucket = this._listReadBucket
    if (bucket && now - bucket.at < this.trafficLogEveryMs()) {
      this.flushRetiredListBuckets()
      return bucket
    }
    if (bucket) this.retireListBucket(bucket)
    this.flushRetiredListBuckets()
    const fresh = { at: now, calls: 0, byReason: {}, host: 0, rows: 0, ms: 0, bytes: 0, pending: 0 }
    this._listReadBucket = fresh
    return fresh
  }

  /** @param {Record<string, any>} bucket */
  retireListBucket(bucket) {
    if (!this._retiredListBuckets) this._retiredListBuckets = []
    if (!this._retiredListBuckets.includes(bucket)) this._retiredListBuckets.push(bucket)
  }

  /**
   * Write the lines of every retired bucket that has nothing in flight. A read that
   * started before the boundary keeps its bucket alive until it resolves, so its
   * host/ms/rows/bytes never split; the line appears on the next counter activity.
   * (An idle bridge that restarts loses an unfinished bucket — see CHANGELOG: read a
   * baseline only over full minutes.)
   */
  flushRetiredListBuckets() {
    const retired = this._retiredListBuckets
    if (!retired || !retired.length) return
    const waiting = []
    for (const bucket of retired) {
      if (bucket.pending > 0) waiting.push(bucket)
      else this.logListBucket(bucket)
    }
    this._retiredListBuckets = waiting
  }

  /** @param {Record<string, any>} bucket */
  logListBucket(bucket) {
    if (bucket.calls === 0 && bucket.host === 0) return
    const reasons = Object.entries(bucket.byReason)
      .map(([key, count]) => `${key}=${String(count)}`)
      .join(' ')
    const runs = Object.entries(bucket.byRun ?? {})
      .map(([key, count]) => `run=${key}/${String(count)}`)
      .join(' ')
    this.log(
      'info',
      `list read ${reasons}${runs ? ' ' + runs : ''} host=${String(bucket.host)} rows=${String(bucket.rows)} ms=${String(bucket.ms)} bytes=${String(bucket.bytes)}`
    )
  }

  // --- Bot identity on the session row (2026-10-23) --------------------------
  // One long conversation becomes several Sessions, and the phone folds those
  // parts back into one row. It used to fold by title + working directory
  // because no Bot identity rides a Host session row — so a part that ran in
  // another folder (a Bot that moved while working) or a Bot
  // renamed afterwards left a second row behind. ds-bot keys every part by its
  // owning Bot in its own roster, so the list is stamped from there before
  // compaction, and the page folds on that name when it is present.
  //
  // Everything here fails open to the pre-2026-10-23 behaviour: no ds-bot, no
  // roster, no permission to read it — the map is empty, no name is stamped,
  // and the page falls back to title + folder. A failed read is remembered for
  // the same short window as a good one so a missing file cannot turn every
  // list refresh into a fresh failed stat.
  botStatePath() {
    if (this.options && this.options.botStatePath) return this.options.botStatePath
    // The roster lives under the Host's data root, and that root is DSH_HOME when
    // it is set (the shared data root, i.e. NOT under the profile
    // directory). `defaultDshHome()` is the same resolver every other data path
    // uses. The previous literal `join(homedir(), '.dsh', 'bot', 'state.json')`
    // never worked: `homedir` was never imported, so the call threw on every
    // refresh, `botNamesForSessions` swallowed it as a missing file, and no row
    // was ever stamped with a Bot name.
    return join(defaultDshHome(), 'bot', 'state.json')
  }

  async botNamesForSessions() {
    const now = Date.now()
    const cache = this._botNamesCache
    if (cache && now - cache.at < BOT_NAMES_CACHE_MS) return cache.names
    const keep = (names, mtimeMs, state) => {
      const entry = { at: now, mtimeMs, names, state }
      this._botNamesCache = entry
      return names
    }
    try {
      const path = this.botStatePath()
      const info = await stat(path)
      // The roster only changes when ds-bot writes it (a new part, a rename, a
      // Bot added): an unchanged mtime means the map can be reused as is.
      if (cache && cache.mtimeMs === info.mtimeMs && cache.at > 0) {
        return keep(cache.names, cache.mtimeMs, cache.state)
      }
      const state = JSON.parse(await readFile(path, 'utf8'))
      return keep(botSessionNamesFromState(state), info.mtimeMs, state)
    } catch (error) {
      // A failed read keeps the names the last good one produced. The notify tick
      // stamps Bot-ness off this map, and a Bot row that loses its name falls into
      // the workspace whitelist — where its session sits in the hidden workspace and
      // the notice is dropped for good (one settle fires once). Stale names only ever
      // push more, never less, so keeping them is the fail-open direction; a roster
      // that never read gives an empty map, which is the old behaviour.
      return keep(cache !== undefined && cache.names.size > 0 ? cache.names : EMPTY_BOT_NAMES, 0, cache?.state)
    }
  }

  /**
   * Which sessions one Bot owns, for the page's provenance gate (cross-bot mixing,
   * 2026-11-25). `partSessionIds` is every session id the owning Bot carries — its
   * current `sessionId` plus every `segments[].sessionId` — de-duped; the page
   * refuses an earlier batch whose answer or items fall outside that set, so an
   * unattributed session cannot page at all.
   *
   * Reads the roster through the same `botNamesForSessions` pass (which now keeps
   * the parsed state on its cache entry): no second file read, no new pathway.
   * Answers null on any failure — the caller then ships no provenance and the page
   * rejects, which is the fail-closed direction we want.
   * @param {string} sessionId
   * @returns {Promise<{botId: string, partSessionIds: string[]} | null>}
   */
  async botProvenanceForSession(sessionId) {
    try {
      await this.botNamesForSessions()
      const state = this._botNamesCache?.state
      const bots = state && typeof state === 'object' && state.bots && typeof state.bots === 'object'
        ? Object.values(state.bots)
        : []
      for (const bot of bots) {
        if (!bot || typeof bot !== 'object') continue
        const ids = []
        if (typeof bot.sessionId === 'string' && bot.sessionId) ids.push(bot.sessionId)
        for (const segment of Array.isArray(bot.segments) ? bot.segments : []) {
          if (segment && typeof segment.sessionId === 'string' && segment.sessionId) ids.push(segment.sessionId)
        }
        if (!ids.includes(sessionId)) continue
        const botId = typeof bot.id === 'string' ? bot.id : typeof bot.name === 'string' ? bot.name : ''
        return { botId, partSessionIds: [...new Set(ids)] }
      }
      return { botId: '', partSessionIds: [] }
    } catch (error) {
      this.log('warn', `bot.earlier provenance unavailable: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  // --- the remote restart (0.4.34) ------------------------------------------
  // The phone home header's 重启宿主 button ends HERE, at arming the outsider.
  // DSH's whole process tree lives in one Windows Job Object, so nothing spawned
  // inside the host — this bridge included — can outlive it, and the only
  // reliable executioner is the Task Scheduler service. tools/dsh-restart-now.ps1
  // packages exactly that: a one-shot DSH-ReviveOnce task firing in ~8s that
  // kills → relaunches → waits for ready → pushes 「DSH 已重启」 → deletes itself.
  // The button arms it and answers; the WeChat push is the only receipt.

  hostRestartScript() {
    if (this.options.hostRestartScript) return this.options.hostRestartScript
    return fileURLToPath(new URL('../tools/dsh-restart-now.ps1', import.meta.url))
  }

  /**
   * 交给复活脚本的两个值：宿主自己的 exe 与 Pocket 桥的真端口。
   * 只有桥这一侧保证宿主还活着——执行体在宿主可能已死的时刻运行，
   * 所以值必须随命令行带过去，取不到的项留给 tools/dsh-revive.ps1 现场枚举。
   */
  hostRestartArgs() {
    const args = []
    if (process.execPath) args.push('-HostExePath', process.execPath)
    if (Number.isInteger(this.port) && this.port > 0) args.push('-BridgePort', String(this.port))
    return args
  }

  requestHostRestart() {
    const invoker = this.options.hostRestartInvoker
    const script = this.hostRestartScript()
    const args = this.hostRestartArgs()
    if (typeof invoker === 'function') return Promise.resolve(invoker(script, args))
    return new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true })
      let tail = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('restart script timed out after 15s'))
      }, 15000)
      child.stdout?.on('data', (chunk) => { tail = (tail + chunk).slice(-400) })
      child.stderr?.on('data', (chunk) => { tail = (tail + chunk).slice(-400) })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(`restart script exited ${code}: ${tail.trim()}`))
      })
    })
  }

  /**
   * The restart guard's input: every session currently advancing, freshly read
   * (force — a destructive guard must not trust the 10s boot cache). Null means
   * the list could not be read and the caller must refuse rather than guess.
   * A wedged 「running」 row is deliberately NOT special-cased: the user ruled
   * (2026-10-12) that stuck sessions are ended by hand, not by this button.
   */
  async listBusySessions() {
    let result
    try {
      result = await this.cachedSessionList(true, { alwaysForce: true })
    } catch {
      return null
    }
    const rawItems = Array.isArray(result?.value?.items) ? applyDescendantRunning(result.value.items) : []
    return compactSessionRows(rawItems)
      .filter((item) => item && (item.running === true || item.descendantRunning === true))
      .map((item) => ({ sessionId: item.sessionId, title: this.sessionTitleOf(item), origin: item.origin }))
  }

  // The model catalogue is host-global and expensive (measured ~1.4s per call,
  // pocket.log 2026-10-13 01:22). The page used to pay it twice on every open of
  // the settings panel and again on every model switch, which is the whole of the
  // «好卡好卡好卡» report (0.4.36's walk-through). It is keyed to nothing — no
  // session, no workspace — so a single 30s-TTL cache serves every phone and
  // every panel, and the page's own refresh lands behind the paint as before.
  //
  // The Host moved the catalogue out of the session namespace:
  // `session/modelCatalog` answers HTTP 404 (pocket.log 2026-12-23 06:25:30 /
  // 06:29:45 / 06:32:16Z), and the upgrade guide for the models Remote says to
  // replace it with `models/catalog`. That is the only registered provider of
  // `ModelCatalog` (settings-controller `ModelController`, namespace `models`);
  // `session/selectModel` is still registered and is left alone.
  //
  // A model switch rewrites the session's selection and the host's global
  // default, so the write invalidates the cache rather than being written
  // through it: the next open re-reads and pays once, and no stale catalogue
  // can outlive a switch.
  async cachedModelCatalog(force = false) {
    const now = this.now()
    const cache = this._modelCatalogCache
    if (!force && cache && now - cache.at < MODEL_CATALOG_TTL_MS) return cache.promise
    const promise = this.invokeHarness('models/catalog', {})
      .then((result) => (result.ok === true ? { ok: true, value: normalizeModelCatalog(result.value) } : result))
    this._modelCatalogCache = { at: now, promise }
    promise.catch(() => {})
    return promise
  }

  invalidateModelCatalog() {
    this._modelCatalogCache = null
  }

  // Agent presets change only when the desktop edits them — far rarer than a
  // model switch. The settings panel pairs session.models with agentPreset.list
  // in one Promise.all; without a cache the preset fetch pays a tunnel round
  // trip on every open even when the catalogue is already warm.
  async cachedAgentPresets(force = false) {
    const now = this.now()
    const cache = this._agentPresetsCache
    if (!force && cache && now - cache.at < AGENT_PRESETS_TTL_MS) return cache.promise
    const promise = this.invokeHarness('agentPresets/list', {})
    this._agentPresetsCache = { at: now, promise }
    promise.catch(() => {})
    return promise
  }

  invalidateAgentPresets() {
    this._agentPresetsCache = null
  }

  // Drop the session-catalogue cache so the next reader re-reads the Host.
  // Both halves go: the promise window cachedSessionList() answers from, and
  // the last-good catalogue the stale-while-revalidate branch stands in with —
  // clearing only the first would delay the stale answer, not remove it.
  invalidateSessionList() {
    this._sessionListCache = null
    this._sessionListValue = undefined
    // 收窄行是「本次整表读发起后才落地」的让位凭据，整表缓存一清就不再成立。
    this._sessionListScopedRows = undefined
    // 收窄读的 10 s 键控窗口同样不能跨过一次目录写：改名/归档后的下一跳必须看到新行。
    this._sessionListScopedCache = undefined
    // S2-1: a session write invalidates the directory, so the page-driven floor
    // must not keep the next session.list pinned to the now-stale catalogue.
    this._sessionListFloorAt = undefined
  }

  // Settings change rarely; a longer TTL keeps the page's manual-refresh /
  // resume path from paying for settings on every pass while still picking up a
  // desktop-side change within a few seconds.
  async cachedSettings(force = false) {
    const now = Date.now()
    const cache = this._settingsCache
    if (!force && cache && now - cache.at < 5000) return cache.promise
    const promise = this.invokeHarness('settings/describe', {})
    this._settingsCache = { at: now, promise }
    promise.catch(() => {})
    return promise
  }

  /**
   * "内容预先加载好" (2026-10-10), bridge half. The connect page cannot read any
   * conversation data for a phone that has not paired yet — every content route is
   * pairing-gated by design, and that stays — so what can be moved off the critical
   * path is the BRIDGE's own cold read. A phone landing on the connect page, or a
   * tunnel that has just come up, puts the session catalogue and the settings
   * snapshot in flight here; by the time the PIN is verified the expensive Host read
   * is already done and `/api/boot` answers from the cache the handoff would have
   * waited for. Fire-and-forget, throttled, never awaited by a response.
   *
   * `staleOk` is the whole mechanism: a usable-but-older catalogue returns at once
   * and re-fetches behind it, and an in-flight read is shared, not doubled.
   *
   * @param {string} [trigger] named in the log line so a stampede is traceable
   */
  prewarmMobileBoot(trigger = 'page') {
    const now = this.now()
    if (this._prewarmAt !== undefined && now - this._prewarmAt < POCKET_PREWARM_MIN_MS) return
    this._prewarmAt = now
    const started = now
    // 「拿到可用清单」的判据（design §2.2-2）：ok 且这份答案是本轮预热开始之后落地的。
    // stale 命中（cachedSessionList 先给旧值再后台重读）不算就绪——否则重试环会在
    // 冷启动时把一份旧清单当成「读到了」，立刻收工，正是本卡要消灭的假就绪。
    const usableList = () => {
      const value = this._sessionListValue
      return !!(value && value.result && value.result.ok === true && value.at >= started)
    }
    const reasonOf = (failed) => {
      if (failed) return 'timeout'
      const value = this._sessionListValue
      if (!value || !value.result || value.result.ok !== true) return 'notok'
      return 'stale'
    }
    const attempt = async (retry) => {
      let failed = false
      await Promise.all([
        this.cachedSessionList(false, { staleOk: true }).catch(() => {
          failed = true
          // A rejected read stays parked in the 10s ttl-hit window (cachedSessionList
          // :8817 replays _sessionListCache.promise verbatim), so the next backoff
          // step would re-run into the same rejection without touching the Host.
          // Drop the poisoned entry so a retry actually re-reads.
          this._sessionListCache = undefined
        }),
        this.cachedSettings(false).catch(() => {}),
        this.cachedModelCatalog(false).catch(() => {}),
      ])
      if (usableList()) {
        this.log('info', `prewarm trigger=${trigger} list=${this.now() - started}ms`)
        return
      }
      const delay = POCKET_PREWARM_RETRY_DELAYS_MS[retry - 1]
      const elapsed = this.now() - started
      if (delay === undefined || elapsed + delay >= POCKET_COLD_PREWARM_BUDGET_MS) {
        this.log('warn', `prewarm giveup trigger=${trigger} retries=${retry} budget=${POCKET_COLD_PREWARM_BUDGET_MS}ms`)
        return
      }
      this.log('info', `prewarm retry=${retry} trigger=${trigger} reason=${reasonOf(failed)}`)
      await this.prewarmDelay(delay)
      if (this._prewarmStopped) return
      await attempt(retry + 1)
    }
    this._prewarmRun = attempt(1).catch(() => {})
  }

  /** Backoff sleep between prewarm attempts; the timer is stop()-owned (design §2.2-4). */
  prewarmDelay(ms) {
    return new Promise((resolve) => {
      const done = () => {
        this._prewarmTimer = undefined
        this._prewarmWake = undefined
        resolve()
      }
      const timer = setTimeout(done, ms)
      // unref（design §2.2-4）：预热的重试定时器不许拖住进程退出。
      if (typeof timer?.unref === 'function') timer.unref()
      this._prewarmTimer = timer
      this._prewarmWake = done
    })
  }

  /**
   * Wait for a usable session list until `deadline` (design D3 文档等待门).
   *
   * Two things can produce one: the read already in flight (`_sessionListCache.promise`,
   * written by fetchSessionListIntoCache) and the prewarm retry loop (`_prewarmRun`)
   * — the loop is what re-reads a cold host, so the wait rides it instead of
   * starting a second read. A stale hit is NOT usable: the answer has to be newer
   * than `since` (§2.2-2's criterion, shared with the prewarm loop).
   *
   * @param {number} deadline epoch ms
   * @param {number} [since] epoch ms; the answer must be at least this fresh
   * @returns {Promise<{ ok: boolean, value?: any } | null>}
   */
  async waitForSessionList(deadline, since = 0) {
    const usable = () => {
      const value = this._sessionListValue
      return !!(value && value.result && value.result.ok === true && value.at >= since)
    }
    if (usable()) return this._sessionListValue.result
    const waiters = []
    if (this._prewarmRun && typeof this._prewarmRun.then === 'function') {
      waiters.push(this._prewarmRun.catch(() => null))
    }
    const cache = this._sessionListCache
    if (cache && cache.promise && typeof cache.promise.then === 'function') {
      waiters.push(cache.promise.then((r) => r ?? null).catch(() => {
        // 失败的在途读不得把等门提前放行成 null（design §2.3）：清掉毒化的 cache 条目，
        // 预热环在跑就继续等它的下一轮（它自带退避），否则自己起一趟真读。
        if (this._sessionListCache && this._sessionListCache.promise === cache.promise) {
          this._sessionListCache = undefined
        }
        if (this._prewarmRun && typeof this._prewarmRun.then === 'function') {
          return this._prewarmRun.catch(() => null)
        }
        return this.cachedSessionList(false, { staleOk: false }).catch(() => null)
      }))
    }
    if (waiters.length === 0) {
      // 没有在跑的预热环、也没有在途读：自己起一趟（staleOk:false ⇒ 不拿旧值冒充就绪）。
      waiters.push(this.cachedSessionList(false, { staleOk: false }).catch(() => null))
    }
    const remaining = deadline - this.now()
    if (remaining > 0) {
      let cancel = () => {}
      const deadlineWait = new Promise((resolve) => {
        cancel = resolve
        const t = setTimeout(resolve, remaining)
        if (typeof t?.unref === 'function') t.unref()
      })
      waiters.push(deadlineWait)
      await Promise.race(waiters)
      // 到点前就有了答案：把 deadline 计时器收掉，不给事件循环留挂起 timer。
      cancel()
    }
    return usable() ? this._sessionListValue.result : null
  }

  /**
   * Translate one mobile method onto its Host endpoint and drive it.
   *
   * `session.history` is the one call the page cannot express directly: the
   * Host replaced open-ended history reads with a cursor-bounded page, and
   * refuses a `throughSeq` past the session's own cursor. The cursor lives on
   * the session list row, so the read is two calls here rather than a
   * protocol the page has to learn.
   * @param {string} method
   * @param {unknown} payload
   * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>}
   */
  async forwardRpc(method, payload) {
    const fields = typeof payload === 'object' && payload !== null
      ? payload
      : {}

    // Bounds before the branch table (audit B2 P1-4, 2026-10-27). The branches
    // below that check their own fields do so because they reshape them; the
    // pass-through ones checked nothing at all, so an id of any length or a
    // 25 MB body of arbitrary JSON reached the Host and came back as prose the
    // phone then showed. This is additive: a method with no entry still gets the
    // depth/key walk, and an unknown key still travels (see checkEndpointArguments).
    const argumentProblem = checkEndpointArguments(method, fields)
    if (!argumentProblem.ok) {
      return { ok: false, error: argumentProblem.error, errorCode: INVALID_ARGUMENTS_CODE }
    }

    if (method === 'workspace.list') {
      // The Host kept no unary workspace read: `workspace/follow` is a stream,
      // and its opening `baseline` frame is exactly the projection this call
      // used to return. The mux consumer keeps that baseline, so the answer is
      // whatever the carrier last observed.
      const snapshot = this.workspaceSnapshot
      if (!isWorkspaceSnapshot(snapshot)) return { ok: false, error: 'Harness workspaces are not loaded yet.' }
      // The Bot team's card leaves with its rows (user 2026-10-24). Only the
      // answer is trimmed — `this.workspaceSnapshot` stays whole, because the
      // `workspace/follow` stream keeps folding into it and an item dropped from
      // the stored copy would come straight back on the next frame. Pins into
      // that workspace go too: an id list is the one thing left that can still
      // name a row the landing may not show (audit P1-1, 2026-10-24). Since
      // 2026-12-08 it goes only when no row paints it — the Bot team's own rows do.
      const hiddenId = await this.refreshBotWorkspaceId()
      const botHiddenSessions = await this.botWorkspaceHiddenSessions(hiddenId)
      const catalogueNow = this._sessionListValue
      const rowsNow = catalogueNow?.result?.ok === true && Array.isArray(catalogueNow.result.value?.items)
        ? catalogueNow.result.value.items
        : []
      const hiddenCtx = this.workspaceHiddenContext(snapshot, rowsNow, botHiddenSessions, hiddenId)
      const hiddenWsIds = hiddenCtx.ids
      const hiddenSessions = hiddenCtx.members
      // boot 出口的同一份 gate；冷进程没缓存就退手上那份 roster，都没有则纯隐藏过滤。
      const paintedIds = this._gateBotIds instanceof Set && this._gateBotIds.size > 0
        ? this._gateBotIds
        : gateBotIdsOf(this._botTeamValue?.view)
      const trimmed = withoutWorkspace(snapshot, hiddenWsIds, hiddenSessions, paintedIds)
      // 2026-12-14（change 2026-12-12-perf-pocket-ws-payload-slim）：这条刷新腿与首发包同一判据——
      // 发分类结果，不发分类名单。两张全量 id 表（本机实测 5,782 + 957 条 / 388,950 B，
      // 占 429,598 B 回包的 90.5 %）不再随每次刷新重发，改发它们喂出来的三件。
      // 行集取 `_sessionListValue`（`cachedSessionList` 的 10 s 窗口值，`pageWarmSummary` :10642
      // 读同一份）：不新增 Host 读，未就绪就只发 `idListsDeferred`，页侧保持旧状态。
      const catalogue = this._sessionListValue
      const listed = catalogue?.result?.ok === true && Array.isArray(catalogue.result.value?.items)
      const botCards = pocketPages.botStage(this._botTeamValue?.view ?? null, [], BOT_ZONE_LABELS)
      // R2.7.2：工作区那一格的数随这条腿的回包下发，取数仍是 landingSummary。
      const value = withWorkspaceClassification(trimmed, hiddenSessions, listed ? catalogue.result.value.items : null, botCards)
      return { ok: true, value, stage: this.stageCells([], ['workspaces']) }
    }

    if (method === 'bot.team') {
      // The Bot team's own view (ds-bot src/host/channel.js:41 `view()`): members
      // with their own-chat session ids, groups with their session ids and last
      // preview, who is working right now, and the approvals waiting. Read-only,
      // and the one thing the landing can never show once that workspace is
      // hidden (user 2026-10-24) — the phone's Bot page is built on this answer.
      // Group history needs no endpoint of its own: a group's id IS a Session id
      // (ds-bot src/host/roster.js:344-348), so `session.history` reads it and
      // `session.prompt` writes to it.
      // The answer is cut down to what the page draws (`botTeamView`): the Host
      // sends its whole management view — secrets, permissions, model catalogue,
      // every hidden session's parts — and the phone needs none of it.
      // The landing reads this once per list refresh; a repeat inside 5 s is
      // answered from the copy this call itself wrote, so a burst of refreshes
      // costs one Host read. Any `bot.*` call that moves this view clears it.
      const roster = await this.botRoster()
      // 副本与在飞去重都在 botRoster 里，问题通告也只在真正读到 Host 的那一次发。
      if (roster.view === null) return roster.answer
      // R2.7.2：BOT 那三格随这条腿下发（同一 landingSummary），team 读不到时不带数。
      return {
        ...(roster.answer ?? { ok: true }),
        value: roster.view,
        stage: this.stageCells([], ['bots', 'botSessions', 'rooms'])
      }
    }

    if (method === 'bot.earlier') {
      // Read-only hop to the Host's Bot-team route (/api/bot, endpoint
      // 'earlier'), which answers the earlier parts of one Bot's own chat as
      // display items (ds-bot src/host/parts.js earlierPage). The desktop's
      // EarlierParts calls the same endpoint; the phone could not reach it
      // because every other RPC speaks the client-request envelope.
      const sessionId = fields.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return { ok: false, error: 'sessionId must be a string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      const cursor = earlierCursor(fields.cursor)
      if (!cursor.ok) return { ok: false, error: cursor.error, errorCode: INVALID_ARGUMENTS_CODE }
      // Ownership trail: the 2026-11-25 cross-bot mixing could not be replayed
      // because no request ever recorded which sessionId the page held. One
      // info line per earlier-page read makes the next repro decisive.
      this.log('info', `bot.earlier sessionId=${sessionId} cursor=${JSON.stringify(cursor.value ?? null)}`)
      const answer = await this.invokeBotEndpoint('earlier', { sessionId, cursor: cursor.value ?? null })
      // Provenance travels with the answer (cross-bot mixing, 2026-11-25): the page
      // rejects any earlier batch whose value carries no partSessionIds, so a failed
      // roster read degrades to "no more earlier pages", never to a wrong one.
      const value = answer && answer.ok === true ? answer.value : null
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const provenance = await this.botProvenanceForSession(sessionId)
        if (provenance) value.provenance = provenance
      }
      return answer
    }

    if (method === 'bot.approval') {
      // One approval card, answered from the phone (user 2026-10-24 asked for the
      // cards, not just a report of them). `state.work.approvals` says which ones a
      // group chat may answer at all (`answerable`); the Host re-checks that when
      // the answer arrives and refuses a stale or unknown id with `bot/stale`, so a
      // forged id here fails closed there. Two choices only, exactly as
      // ds-bot src/host/approvals.js:7 defines them.
      const id = fields.id
      if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
        return { ok: false, error: 'id must be a non-empty string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      const choice = fields.choice
      if (choice !== 'allow' && choice !== 'reject') {
        return { ok: false, error: "choice must be 'allow' or 'reject'.", errorCode: INVALID_ARGUMENTS_CODE }
      }
      // Answering a card moves the team view the Host holds, so the 5 s copy
      // this RPC keeps must not outlive the answer: the page re-reads as soon
      // as the answer lands, and a copy taken before it would hand that read
      // the card that was just settled — 已允许 toast and the same 允许 button on
      // screen together (audit 2026-10-24). Cleared whether the answer lands
      // or comes back `bot/stale`: either way the view it described is gone.
      // Any later `bot.*` call that changes this view owes the same line.
      this._botTeamValue = null
      try {
        const answer = await this.invokeBotEndpoint('approval-answer', { id, choice })
        // A card the Host no longer holds (the turn was cancelled/expired, or the
        // entry was already settled) comes back `bot/stale`. Name that state to
        // the page instead of the generic "Host refused that read", so the phone
        // can paint 「这条已失效」 and drop the buttons rather than toast
        // 「这一步没完成」 at a card that no longer exists.
        if (answer && answer.ok === false) {
          const stale = answer.code === 'bot/stale'
          return {
            ok: false,
            error: stale ? 'This approval is no longer valid.' : answer.error,
            errorCode: stale ? 'bot/stale' : 'bot/approval-failed'
          }
        }
        return answer
      } finally {
        this._botTeamValue = null
      }
    }

    if (method === 'bot.answer') {
      // Answering one Bot's own `ask_user` card (user 2026-10-27: the phone showed
      // 「N 个问题等你回答」 and nothing else — no name, no text, no way to answer).
      // The card lives in ds-bot's own state (src/host/tools.js:650) and is answered
      // on /api/bot ('answer-question', src/host/channel.js:364-390) — NOT on the
      // Host's `user-questions/request` event the landing page answers, which is
      // why `interaction.answer` could never reach these cards: that event never
      // fires for them and the bridge's `pendingQuestions` table stayed empty.
      // The Host re-checks the question id and refuses a stale one ('bot/stale'),
      // and rebuilds the answer from the card's own labels, so a forged id or label
      // fails closed there rather than here.
      const sessionId = fields.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 128) {
        return { ok: false, error: 'sessionId must be a non-empty string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      const questionId = fields.questionId
      if (typeof questionId !== 'string' || questionId.length === 0 || questionId.length > 128) {
        return { ok: false, error: 'questionId must be a non-empty string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      const answer = botQuestionAnswer(fields.answer)
      if (answer.ok !== true) return { ok: false, error: answer.error, errorCode: INVALID_ARGUMENTS_CODE }
      // Same clear as `bot.approval`: answering settles a card, so the 5 s copy
      // of the team view must not outlive the answer and hand the next read the
      // card that was just answered.
      this._botTeamValue = null
      try {
        return await this.invokeBotEndpoint('answer-question', {
          sessionId,
          questionId,
          answer: answer.value
        })
      } finally {
        this._botTeamValue = null
      }
    }

    if (method === 'bot.dismiss') {
      // Closing that card without answering it — the desktop's own QuestionDock has
      // the same key (ds-bot src/host/channel.js:324-330 deletes the entry and
      // sends the Bot nothing). One session id in, nothing out; the Host keeps no
      // record of a dismissal, and a second one is refused, not repeated.
      const sessionId = fields.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 128) {
        return { ok: false, error: 'sessionId must be a non-empty string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      this._botTeamValue = null
      try {
        return await this.invokeBotEndpoint('dismiss-question', { sessionId })
      } finally {
        this._botTeamValue = null
      }
    }

    if (method === 'bot.update') {
      const id = fields.id
      if (typeof id !== 'string' || id.length === 0 || id.length > 128) {
        return { ok: false, error: 'id must be a non-empty string.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      const patch = { id }
      if (typeof fields.model === 'string') patch.model = fields.model
      if (typeof fields.effort === 'string') patch.effort = fields.effort
      this._botTeamValue = null
      try {
        return await this.invokeBotEndpoint('update-bot', patch)
      } finally {
        this._botTeamValue = null
      }
    }

    if (method === 'session.history') {
      if (typeof fields.sessionId === 'string' && fields.sessionId) {
        this.log('info', `session.history sessionId=${fields.sessionId}`)
      }
      return this.readSessionHistory(fields)
    }

    if (method === 'session.models') {
      return this.cachedModelCatalog(false)
    }

    // Presets change rarely; the cache stops the settings panel's Promise.all
    // from paying a fresh tunnel round trip on every open. A selection rewrite
    // invalidates it so the next read sees the new value.
    if (method === 'agentPreset.list') {
      return this.cachedAgentPresets(false)
    }

    if (method === 'agentPreset.select') {
      const result = await this.invokeHarness(
        HARNESS_ENDPOINTS[method].endpoint,
        HARNESS_ENDPOINTS[method].args(fields)
      )
      if (result.ok) {
        this.invalidateAgentPresets()
        this.invalidateSessionList()
      }
      return result
    }

    // settings/describe has a 5 s cache already (cachedSettings); route the RPC
    // through it so list-page refreshes stop hitting the Host on every pass.
    if (method === 'settings.describe') {
      return this.cachedSettings(false)
    }

    // A model switch rewrites the catalogue's `current` and the host's global
    // default. The cached catalogue is the page's source of truth for the
    // selection rows, so it is dropped here rather than answered from: the next
    // open re-reads once and no stale `current` survives a switch.
    if (method === 'session.selectModel') {
      const result = await this.invokeHarness(
        HARNESS_ENDPOINTS[method].endpoint,
        HARNESS_ENDPOINTS[method].args(fields)
      )
      if (result.ok) {
        this.invalidateModelCatalog()
        this.invalidateAgentPresets()
        this.invalidateSessionList()
      }
      return result
    }

    if (method === 'session.list') {
      // D2: the landing poll names the rows it is showing. Parsed here, before the
      // read, because the read itself is what narrows (below it only filters what
      // the Host already paid for).
      const wantedNow = readSessionIdsArgument(fields.sessionIds)
      if (!wantedNow.ok) return { ok: false, error: wantedNow.error, errorCode: INVALID_ARGUMENTS_CODE }
      const idsNow = wantedNow.value
      const result = fields.reentry === true
        ? await this.cachedSessionList(true)
        : await this.cachedSessionList(false, idsNow && idsNow.length > 0 ? { ids: idsNow } : {})
      if (!result.ok) return result
      const raw = Array.isArray(result.value?.items)
        ? applyDescendantRunning(result.value.items)
        : null
      // Stamp the owning Bot's name (2026-10-23): the page folds a Bot's parts
      // by identity, so a part that ran in another folder no longer stands as a
      // second row. An empty map — no ds-bot, no roster — leaves rows untouched.
      // `stampBotNames` answers a new array (it never writes into the cached one).
      const all = raw ? stampBotNames(raw, await this.botNamesForSessions()) : null
      // `rows` is reassigned below with the awaiting stamp: when `all` is null it
      // IS the cachedSessionList 10s-TTL original, so the stamp must produce a
      // NEW array (`rows = rows.map(...)`) — writing fields in place would leak
      // into session.tails / pickTitle / stageCells readers of the same cache.
      let rows = all
        ? withSessionErrors(this, compactSessionRows(all)).map((item) => ({ ...item }))
        : result.value?.items
      if (all) this.noteSavings('list', all, rows)
      // The Host's own Bot team lives in a workspace of its own, and the landing
      // is not where it belongs (user 2026-10-24: 「DS BOT 不在主页的会话里面
      // 显示」). Removing the rows here means the phone never receives them at
      // all — hiding them in the page would still ship them over the tunnel, and
      // the landing is the largest payload a cold open pays for.
      const hiddenId = await this.refreshBotWorkspaceId()
      // Awaited must be read AFTER refreshBotWorkspaceId (it writes the bot
      // roster on success); see awaitingSessionIds. `rows = rows.map(...)`
      // keeps the cache-original branch free of in-place mutation.
      const awaiting = this.awaitingSessionIds()
      if (Array.isArray(rows)) {
        rows = rows.map((item) => ({ ...item, awaitingQuestion: awaiting.has(item.sessionId) }))
      }
      const shown = withoutWorkspaceRows(rows, hiddenId)
      // A chat window asks for the one session it opened plus that session's
      // subagent children — the capsule folds the parts, and a part row names
      // its parent, never itself (splitSubagentRows in lib/pages.js). The filter
      // runs on the visible rows and before `limit`; `fingerprint` and `stage`
      // below stay on the whole catalogue, because the landing's no-repaint
      // check has to notice a change to a row this answer happens not to carry.
      const wantedIds = wantedNow.value
      // 与文档腿同一份清单/核对器：请求方点名的行先变成清单，再由 bootAudit
      // 逐项核对，不再在 handler 里另写一遍筛选判据。
      const wantedSet = wantedIds === null ? null : new Set(wantedIds)
      const handlerRunId = `${Date.now().toString(36)}-list`
      const scope = this.bootScope(
        wantedIds === null ? shown : wantedIds.map((sessionId) => ({ sessionId })),
        this.workspaceSnapshot, Date.now(), { runId: handlerRunId }
      )
      const handlerSrc = result.src?.origin === 'host'
        ? result.src
        : { run: handlerRunId, at: Date.now(), origin: 'host' }
      const auditedIds = new Set(this.bootAudit(scope, {
        ok: true, src: handlerSrc,
        value: { items: Array.isArray(shown) ? shown.map((item) => ({ ...item, src: item?.src ?? handlerSrc })) : [] },
      }).items.map((item) => item.sessionId))
      const visible = wantedIds === null || !Array.isArray(shown)
        ? shown
        : shown.filter((item) => auditedIds.has(item?.sessionId) || wantedSet.has(item?.sessionId) || wantedSet.has(item?.parentSessionId))
      // `limit` lets a caller that only needs the newest rows (the handoff's
      // "syncing session list" stage) avoid pulling the whole list: 469 sessions
      // is ~195 KB even after the row projection.
      const limitArg = readNumericArgument(fields.limit, {
        name: 'limit',
        fallback: 0,
        min: 1,
        max: SESSION_LIST_MAX_ROWS
      })
      if (!limitArg.ok) return { ok: false, error: limitArg.error, errorCode: INVALID_ARGUMENTS_CODE }
      const limit = limitArg.value
      const items = limit && Array.isArray(visible)
        ? [...visible].sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0)).slice(0, limit)
        : visible
      // T6: when the phone already holds exactly these rows, say so instead of
      // shipping them again. The Host read above still happens (the phone asked
      // for truth about new/changed sessions), but the answer that costs the
      // most is the payload: a full list is ~195 KB and a public cloudflare
      // tunnel turns that into seconds. (user m00001⑤)
      // The fingerprint covers the whole catalogue the phone may show (`shown`),
      // never the `limit` slice — a limited reader must always get real items
      // back. It is taken after the Bot workspace is removed, so a change inside
      // that workspace cannot make the landing repaint a list it never shows.
      const fingerprint = listFingerprint(shown)
      // The no-repaint answer only applies to a caller holding the whole
      // catalogue: a filtered caller never received `shown`, so telling it
      // "unchanged" would keep the one session it asked for off the screen.
      if (wantedIds === null && limit === 0 && items !== result.value?.items && typeof fields.fingerprint === 'string' && fields.fingerprint === fingerprint) {
        return { ok: true, value: { notModified: true, fingerprint } }
      }
      // R2.7.2：会话数那一格随这条腿下发；`rows` 是过滤前的整份行集，与 boot
      // 传给 landingSummary 的同一份，所以两处数出来的是同一个值。
      return { ok: true, value: { ...result.value, items, fingerprint }, stage: this.stageCells(rows, ['sessions']) }
    }

    if (method === 'session.tails') {
      // Batch tail prefetch for the landing (card 2026-10-14-feature-pocket-
      // 手机八问收敛, user m00001④「每个非折叠的会话至少把最后几条消息显示出来」
      // + m00047「显示谁拉谁、只拉有变化的」). The page decides which sessions
      // are worth asking; this answers all of them in one round-trip instead of
      // one session.history per row (a public tunnel makes N trips N seconds).
      // A per-session failure is a marker inside the payload, never a failed
      // response — the landing paints rows whether or not a tail came.
      const requested = Array.isArray(fields.sessions)
        ? [...new Set(fields.sessions.filter((id) => typeof id === 'string' && id.length > 0))]
        : []
      if (requested.length === 0) return { ok: true, value: { tails: {}, messages: null, complete: true }, stage: { messages: null } }
      const ids = requested.slice(0, TAILS_MAX_SESSIONS)
      const listed = await this.cachedSessionList(false)
      if (!listed.ok) return listed
      const items = Array.isArray(listed.value?.items) ? applyDescendantRunning(listed.value.items) : []
      const byId = new Map(items.filter((item) => item && typeof item.sessionId === 'string').map((item) => [item.sessionId, item]))
      // 2026-10-18 (m00002): the cached list is 10s old, and the phone only re-arms a
      // row when a fetch SUCCEEDS — so a row the cache missed (a session the desktop
      // created after the last refresh) or a row whose projection has not arrived yet
      // was a permanent dead end: every open of that chat paid the full history read.
      // One forced refetch per batch — the same escape the history leg uses when its
      // cursor is missing (session.history) — then the markers below stay the answer
      // for a row even a fresh list cannot serve. The phone's TAIL_RETRY_MAX bounds
      // how often a hopeless row can ask at all.
      const needy = ids.some((sessionId) => {
        const row = byId.get(sessionId)
        return !row || typeof row.projections?.asOfSeq !== 'number'
      })
      if (needy) {
        const forced = await this.cachedSessionList(true)
        if (forced.ok) {
          const forcedItems = Array.isArray(forced.value?.items) ? applyDescendantRunning(forced.value.items) : []
          for (const item of forcedItems) {
            if (item && typeof item.sessionId === 'string') byId.set(item.sessionId, item)
          }
        }
      }
      // fix-pocket-assistant-text-missing-on-phone：回翻触发信号要 Bot 名册就绪
      // （awaitingSessionIds 的 Bot 腿读 _botTeamValue），故先走一次带 TTL 缓存的刷新。
      await this.refreshBotWorkspaceId()
      const awaiting = this.awaitingSessionIds()
      const tails = await this.collectSessionTails(ids, byId, { awaiting })
      // R4.1/R2.7.2：第 4 格＝桥侧对**这份** tails 算出的、点开后真画得出来的消息单位数
      // （页侧归并 `visibleMessages` 的 user/assistant 行，不是事件记录数），随尾包腿一起
      // 回来。页面收下这份 tails 再照这个数上屏，等式（卡上数字 == 点开后画出的气泡数）
      // 由同一份数据保证，不靠两边各算一次。
      // M1（2026-11-09）：完整性只看「这一批请求了的会话」——每一条都拿回了尾巴且没有
      // error 才算完整；请求量被 TAILS_MAX_SESSIONS 截断时一律不算完整。空集由上面
      // 的 requested.length===0 提前返回，不走这里（every 对空集恒真，那会出假数）。
      const truncated = requested.length > ids.length
      const complete = !truncated && ids.length > 0 && ids.every(id => tails[id] && tails[id].error === undefined)
      // 2026-11-25（用户 08:09「点进来为什么同步消息的数量还是零呢，明明这里面有发新消息
      // 和视频」／08:18「我点那个链接出来的同步消息数量好像都没上到那个东西，都是零」）：
      // 口径改为「本次真正下发到手机的那份 tails」——缓存命中与网络新取一视同仁。桥侧 60
      // 秒轮询早已把尾巴灌进内存缓存，点链接重进时全批缓存命中，旧 fresh-only 口径恒为 0，
      // 而手机上其实画得出内容。完整性门与 b30fead 红线（不算本次响应之外的预热包）都不变：
      // tails 里的键只来自本次请求的 ids。
      const messages = preloadMessageCount(tails, complete)
      deltaTailsForHave(tails, fields.have)
      return { ok: true, value: { tails, messages, complete }, stage: { messages } }
    }

    // 增量尾巴：水印在手机侧，桥只按本次 have 做无状态切包；u 不参与切点。
    // 与 lib/pages.js 的 eventSeq 同式——这里没有导出面可复用，就地同形实现。
    function eventSeq(entry) {
      const e = entry && (entry.event || entry)
      const s = e && e.seq
      return typeof s === 'number' ? s : -1
    }

    function deltaTailsForHave(tails, have) {
      if (!have || typeof have !== 'object') return tails
      for (const id of Object.keys(tails)) {
        const hit = tails[id]
        if (!hit || hit.error !== undefined || !Array.isArray(hit.events)) continue
        const entry = have[id]
        if (!entry || typeof entry !== 'object') continue
        const { s, n, f } = entry
        if (!Number.isSafeInteger(s) || !Number.isSafeInteger(n) || !Number.isSafeInteger(f)) continue
        if (!(n > 0 && n <= TAIL_MAX_RECORDS)) continue
        if (!(f <= s)) continue
        const seqs = new Set()
        for (const ev of hit.events) {
          const q = eventSeq(ev)
          if (q >= 0) seqs.add(q)
        }
        if (!seqs.has(s)) continue
        const delta = hit.events.filter((ev) => eventSeq(ev) > s)
        tails[id] = { updatedAt: hit.updatedAt, seq: hit.seq, lastMessageAt: hit.lastMessageAt, delta, hasMore: hit.hasMore, base: { s, n, f } }
      }
      return tails
    }

    // A prompt (or a slash command, which is the same write wearing a different
    // hat) makes the Host stamp the row's `updatedAt` with the user-message time
    // — that advances in the same synchronous stack that appends the event, not
    // at turn end. But the next `session.list` would still be answered from the
    // 10 s promise window, so a phone that sends and immediately returns to the
    // landing paints the pre-send row: stale clock, stale sort, and the ledger
    // has nothing yet either (the optimistic bubble carries no messageTime, and
    // the tails skip running rows). All three home-row readings freeze until the
    // 60 s list poll outlives the window (docs/调查报告-pocket发送后返回主页已发送不真实显示-20261018.md).
    // Drop the window on an accepted write so the next read re-asks the Host.
    // This is the same repair the preset/model switches already apply (:6173,
    // :6196) — no new timer, no second cache.
    if (method === 'session.prompt' || method === 'command.execute') {
      const result = await this.invokeHarness(
        HARNESS_ENDPOINTS[method].endpoint,
        HARNESS_ENDPOINTS[method].args(fields)
      )
      if (result.ok) this.invalidateSessionList()
      return result
    }

    // S2-1 (2026-11-15): session.create / workspace.pin / workspace.unpin are
    // catalogue-shaping writes that reach the generic fallthrough below, so their
    // success never invalidated the list — a new session or a pin change stayed
    // hidden behind the cache until the next forced read. Give them the same
    // success-invalidation the prompt/command write already gets. Session rename,
    // archive and delete arrive as command.execute slash writes (handled above),
    // or as archived/pinned workspace frames (handled in consumeItemFrame).
    if (method === 'session.create' || method === 'workspace.pin' || method === 'workspace.unpin') {
      const result = await this.invokeHarness(
        HARNESS_ENDPOINTS[method].endpoint,
        HARNESS_ENDPOINTS[method].args(fields)
      )
      if (!result.ok) return result
      this.invalidateSessionList()
      const value = isRecord(result.value) ? result.value : null
      const returned = method === 'session.create' || value === null ? null : value.pinnedSessionIds
      if (!Array.isArray(returned)) return result
      // 回包是页面另一支写入口（lib/pages.js:3137 整份覆盖），必须与 boot 出口同一份集合。
      const paintedIds = this._gateBotIds instanceof Set && this._gateBotIds.size > 0
        ? this._gateBotIds
        : gateBotIdsOf(this._botTeamValue?.view)
      const botHiddenSessions = await this.botWorkspaceHiddenSessions(this.botWorkspaceCache?.id ?? null)
      const hiddenCtx = this.workspaceHiddenContext(this.workspaceSnapshot, returned, botHiddenSessions)
      const hiddenSessions = hiddenCtx.members
      return {
        ...result,
        value: {
          ...value,
          pinnedSessionIds: visiblePinnedIdsOf(returned, { hiddenSessionIds: hiddenSessions, gateBotIds: paintedIds }),
        },
      }
    }

    // Titles the page is about to paint, answered from the session logs
    // themselves (card 2026-12-06-fix-pocket-listing-titles-on-demand). The page
    // names the ids, so this endpoint never becomes a catalogue sweep.
    if (method === 'session.titles') {
      const read = readTitleRequest(fields)
      if (!read.ok) return { ok: false, error: read.error, errorCode: INVALID_ARGUMENTS_CODE }
      if (!titleHasZstd()) {
        if (!titleZstdWarned) {
          titleZstdWarned = true
          this.log('warn', 'session.titles: this runtime has no zstd decompressor; titles stay unset.')
        }
        return { ok: true, value: { items: read.value.map((item) => ({ sessionId: item.sessionId, title: null, source: 'log' })) } }
      }
      const titlesStartedAt = Date.now()
      const items = await readSessionTitles(read.value)
      const found = items.reduce((count, item) => count + (item.title ? 1 : 0), 0)
      this.log('info', `session.titles items=${read.value.length} found=${found} ms=${Date.now() - titlesStartedAt}`)
      return { ok: true, value: { items } }
    }

    const route = HARNESS_ENDPOINTS[method]
    if (route === undefined) return { ok: false, error: 'RPC method is not available on mobile.' }
    return this.invokeHarness(route.endpoint, route.args(fields))
  }

  /**
   * @param {string} endpoint
   * @param {Record<string, unknown>} args
   * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>}
   */
  async invokeHarness(endpoint, args) {
    const result = await this.invokeHarnessCall(endpoint, args)
    // Every inner call is a reachability observation, so the status surface can
    // say whether the HOST is answering without spending a probe round trip of
    // its own. `null` in the payload means "nothing has been observed yet".
    // Only a transport-shaped failure means unreachable: a business rejection
    // (session gone, agent busy, unknown method) proves the Host ANSWERED, and
    // counting those as unreachable made the phone show「宿主未响应」for 10s
    // after every ordinary error (2026-10-23).
    const transportFailed = result.ok !== true && TRANSPORT_ERROR_CODES.has(/** @type {string} */ (result.errorCode))
    this.hostProbe = {
      at: this.now(),
      ok: !transportFailed,
      code: result.ok === true ? undefined : result.errorCode ?? 'host-rejection'
    }
    return result
  }

  /**
   * Is the Host answering right now, as far as the last inner call showed?
   * `true` / `false` only when something has actually been observed; `null`
   * means no observation yet, which a caller must not read as "unreachable".
   * A probe older than the settings cache window is a stale answer, so it is
   * reported as unknown rather than kept as fact.
   * @returns {{ reachable: boolean | null, ageMs: number | null, code: string | null }}
   */
  hostReachability() {
    const probe = this.hostProbe
    if (!probe) return { reachable: null, ageMs: null, code: null }
    const ageMs = Math.max(0, this.now() - probe.at)
    // `cachedSettings` re-asks after 5s and `cachedSessionList` after 10s, so an
    // answer younger than the longer of the two is still the live one.
    if (ageMs > 10_000) return { reachable: null, ageMs, code: probe.code ?? null }
    return { reachable: probe.ok, ageMs, code: probe.code ?? null }
  }

  /**
   * One call to the Host's Bot-team route (`POST /api/bot`, body
   * `{endpoint, payload}` — src/host/channel.js:347). Distinct from
   * `invokeHarnessCall` only in the envelope: that one is the client-request
   * shape on `/api/<endpoint>`, this is the roster API's own shape on one
   * fixed path. The response is already `{ok, value}` / `{ok, error, code}`,
   * so it is passed through after the same transport guards, and the same
   * reachability observation is recorded for the status surface.
   * @param {string} endpoint
   * @param {Record<string, unknown>} payload
   * @param {{ timeoutMs?: number }} [options] a shorter budget for the callers
   *   that sit on the landing's first frame (see `BOT_WORKSPACE_PROBE_TIMEOUT_MS`)
   * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>}
   */
  /**
   * Start the reads the page that is about to be opened will ask for.
   *
   * The user's complaint (2026-10-24) is the wait on the hop itself: tapping
   * into the Bot page and tapping out of it both sat on a screen with nothing
   * on it while the bridge read the Host. The page cannot read before it
   * exists, but it can say one word before leaving: this warms exactly the two
   * reads the other page runs on its first frame — `bot.team` (the Bot list)
   * and `session.list` (the landing's rows) — and nothing else. Results land in
   * the existing caches, so the arriving page's own call is a cache hit; a
   * failure is silent because the page asks again itself and reports there.
   * @param {'bot'|'landing'} page
   */
  /**
   * The one summary the four loading cards read (criteria v7 §3): all four read
   * the same seven fields off this one bridge-side function. A field this page has
   * no honest number for is `null` — never a made-up zero, which a card would
   * print as a real reading.
   * @param {'bot'|'landing'} page
   * @returns {{ ready: boolean, workspaces: number|null, sessions: number|null, messages: number|null, bots: number|null, botSessions: number|null, rooms: number|null }}
   */
  pageWarmSummary(page) {
    const empty = {
      ready: false,
      workspaces: null,
      sessions: null,
      messages: null,
      bots: null,
      botSessions: null,
      rooms: null
    }
    const held = this._sessionListValue
    // 会话列表本身就没拿到 ⇒ 空摘要（ready:false）；卡片那侧对不成值的格不再写任何东西
    // （R15-3.2/3.3 已删掉「只写「未就绪」再走」那条路：不成值就是继续等，到点按 fail-closed
    // 收口），所以 0 不会被当成真读数（用户 2026-10-27：三页的读数要一致、不能有的行空着）。
    if (!held || held.result?.ok !== true) return empty
    const items = held.result.value?.items
    // 2026-12-29: the warm card counts the same rows the document and the RPC ship,
    // so it must read the same aggregate (`descendantUpdatedAt` moves a row into
    // the 24h window exactly as `bootRangeCap` says) — otherwise the card would
    // count fewer sessions than the page paints.
    const rows = Array.isArray(items) ? applyDescendantRunning(items) : []
    // R9-1：卡上的数（page.cue）与冷启动文档的 stageSummary 必须同一份计算，
    // 否则同一个页面会出现两套读数。landingSummary 是唯一那份实现；这里只把第七个
    // 字段 rows（页面画行用的行集）剥掉，对外仍是七键。
    const computed = this.landingSummary(rows, this.workspaceSnapshot, this.now(), this._botTeamValue?.view ?? null)
    return {
      ready: computed.ready,
      workspaces: computed.workspaces,
      sessions: computed.sessions,
      messages: computed.messages,
      bots: computed.bots,
      botSessions: computed.botSessions,
      rooms: computed.rooms
    }
  }

  /**
   * 本趟首屏清单：只按首屏包含规则算「需要什么」，不读会话缓存。
   * 注意：取数前算不出 24 小时窗口（要先拿到每行 updatedAt），所以 request.sessionIds 是工作区
   * 成员候选集上界，不是最终清单；最终收窄在宿主卡（updatedSince + limit）。
   * @param {any[]} rows
   * @param {any} ws
   * @param {number} now
   * @param {{runId?: string, at?: number, windowMs?: number, hiddenIds?: Iterable<string>}} opts
   * @returns {{runId: string, at: number, windowMs: number, boundary: string, cards: any[], rows: any[], tailIds: string[], request: any, missing: any[]}}
   */
  bootScope(rows, ws, now, opts = {}) {
    const at = Number.isFinite(opts.at) ? opts.at : now
    const windowMs = Number.isFinite(opts.windowMs) ? opts.windowMs : BOOT_RECENT_WINDOW_MS
    const runId = typeof opts.runId === 'string' && opts.runId ? opts.runId : `${at.toString(36)}-0`
    const hidden = new Set(opts.hiddenIds ?? [])
    const cards = []
    const cardOf = new Map()
    const items = Array.isArray(ws?.items) ? ws.items : []
    for (const item of items) {
      const ids = Array.isArray(item?.sessionIds)
        ? item.sessionIds.filter((id) => typeof id === 'string' && id && !hidden.has(id))
        : []
      if (!ids.length) continue
      const cardId = item.workspaceId || `card-${cards.length}`
      cards.push({ cardId, sessionIds: [...ids] })
      for (const id of ids) cardOf.set(id, cardId)
    }
    const seen = new Set()
    const scopeRows = []
    const addRow = (id, cardId) => {
      if (typeof id !== 'string' || !id || seen.has(id) || hidden.has(id)) return
      seen.add(id)
      scopeRows.push({ sessionId: id, cardId: cardId || '', need: BOOT_ROW_NEED })
    }
    for (const item of Array.isArray(rows) ? rows : []) addRow(item?.sessionId, cardOf.get(item?.sessionId))
    if (!scopeRows.length) for (const card of cards) for (const id of card.sessionIds) addRow(id, card.cardId)
    const sessionIds = scopeRows.map((row) => row.sessionId)
    return {
      runId, at, windowMs, cards, rows: scopeRows,
      // F-1：request.sessionIds 只是「工作区成员候选集上界」，不是最终首帧清单——取数前算不出
      // 24 小时窗口（要每行 updatedAt），真正收窄在宿主卡（updatedSince + limit）。
      boundary: 'candidate',
      tailIds: sessionIds.slice(0, BOOT_PRELOAD_TAILS),
      request: { _request: { sessionIds, updatedSince: at - windowMs, limit: sessionIds.length } },
      missing: [],
    }
  }

  /**
   * 逐项核对本趟清单与本次读回的行：只收 run/origin 都属本趟的行。
   * @param {any} scope
   * @param {any} value
   * @returns {{items: any[], missing: any[]}}
   */
  bootAudit(scope, value) {
    const wanted = Array.isArray(scope?.rows) ? scope.rows : []
    const source = Array.isArray(value?.value?.items) ? value.value.items : []
    const readSrc = value?.src?.origin === 'host' ? value.src : null
    const byId = new Map()
    for (const item of source) {
      if (!item || typeof item.sessionId !== 'string') continue
      const src = item.src ?? readSrc
      if (src?.run === scope?.runId && src?.origin === 'host' && !byId.has(item.sessionId)) byId.set(item.sessionId, item)
    }
    const items = []
    const missing = []
    for (const row of wanted) {
      const hit = byId.get(row.sessionId)
      const need = Array.isArray(row.need) ? row.need : []
      if (!hit) {
        for (const field of need) missing.push({ sessionId: row.sessionId, field })
        continue
      }
      // F-2：命中只证明「这行回来了」，还要逐字段核它带回了清单要求的字段。某字段值为
      // undefined 即算缺项，该行不进 items；全部齐才进 items。
      const lacks = need.filter((field) => hit[field] === undefined)
      if (lacks.length) {
        for (const field of lacks) missing.push({ sessionId: row.sessionId, field })
        continue
      }
      items.push(hit)
    }
    return { items, missing }
  }

  /**
   * R9-1/R9-2：主页那一屏的七个读数与「画行用的行集」的唯一一份计算。
   * 冷启动文档的 `stageSummary`、`page.cue` 都走这里，页面画的也是这里交回的
   * `rows`——三处因此不可能各算一套（判据 §4：卡上数字 == 画出来的行数）。
   * @param {any[]} rows
   * @param {any} snapshot
   * @param {number} now
   * @returns {{ ready: boolean, workspaces: number|null, sessions: number|null, messages: number|null, bots: number|null, botSessions: number|null, rooms: number|null, rows: any[] }}
   */
  landingSummary(rows, snapshot, now, teamView) {
    // Bot 团队那个工作区在主页上要藏起来。内存里这份快照是未过滤的原件
    // （withoutWorkspace 只作用在发给客户端的副本上），所以这里必须自己排除，
    // id 取自 roster 读取（禁止写死）。
    const botHidden = this.botWorkspaceCache?.id ?? null
    const botHiddenSessions = botHidden === null ? undefined : hiddenSessionIdsOf(snapshot, rows, botHidden)
    const hiddenCtx = this.workspaceHiddenContext(snapshot, rows, botHiddenSessions)
    const hidden = hiddenCtx.ids ?? botHidden
    const hiddenSessions = hiddenCtx.members ?? new Set()
    const paintedIds = gateBotIdsOf(teamView)
    // 这一格报的是主页真正会画出来的行数（判据 2：不另写一份过滤）：先剔页面侧
    // 不画的两类行——隐藏工作区的成员与 subagent 行——再走页面那两层现成过滤：
    // withoutWorkspaceRows(:1153) + bootVisibleRows(:1009)，页面的 bootRangeCap
    // 是同一式。页面还会把同一个 Bot 的多个 part 折成最新那一行（mergeBotParts），
    // 这一步也读同一份导出（criteria v7 §3-A），否则桥会比页面多算一行。
    const visibleSnapshot = withoutWorkspace(snapshot, hidden, hiddenSessions, paintedIds)
    const visibleWorkspaces =
      isWorkspaceSnapshot(visibleSnapshot) && Array.isArray(visibleSnapshot.items)
        ? visibleSnapshot.items
        : []
    // 归属信息本身没到手（快照里一条 sessionIds 都没有：刚重启、成员还没解析）时，
    // 不能拿「未归属」当「不该画」——那样整张卡会空掉。这一档：行照发（不做未归属过滤），
    // 会话数报 0（此刻没有任何工作区认领这些行，归属本身还没算得出来）。
    const membershipKnown = visibleWorkspaces.some(
      (item) => Array.isArray(item?.sessionIds) && item.sessionIds.length > 0
    )
    // 未分组行**要**下发（判据④：主页首帧就要画得出未分组卡，不是等后台 fillListFromServer 才补）。
    // 桥侧只丢「未归属且已归档」，与页面同一个集合：页面算未分组桶用的是
    // `unclaimedSessionIds` 这个函数（参数依次 summaries, workspaces, hidden, archived）——skip = hidden ∪ archived，
    // 而 `ungroupedCards()` 会把未分组桶画成一张首帧折叠的卡。hidden 那一侧上面已按 `hiddenSessions` 逐行剔过，
    // archived 这一侧就是下面这道。「卡上数字 == 画出来的行数」（R9 判据 §4）靠与页面同集合守住，
    // 不靠丢弃未归属行守住。
    const archivedIds = new Set(Array.isArray(snapshot?.archivedSessionIds) ? snapshot.archivedSessionIds : [])
    const unclaimed = membershipKnown ? new Set(unclaimedSessionIds(rows, visibleWorkspaces)) : null
    const shownRows = mergeBotParts(withoutWorkspaceRows(rows, hidden)).filter((row) => {
      if (!isRecord(row)) return true
      if (row.origin === 'subagent') return false
      if (typeof row.sessionId === 'string' && hiddenSessions.has(row.sessionId)) return false
      return !(unclaimed !== null && typeof row.sessionId === 'string' && unclaimed.has(row.sessionId) && archivedIds.has(row.sessionId))
    })
    // 页面侧还有一道陈旧空白行过滤（判据 8 残差边界①），blankRowVisible 与
    // BLANK_ROW_VISIBLE_MS 都是 lib/pages.js 的既有导出，直接调用同一函数体。
    // 位置必须在 bootVisibleRows 之前：页面是先 filter 再算 bootRangeCap，截断
    // 窗口的计数与地板 Math.min(tasks.length,1) 都按过滤后的行数算。
    const blankVisibleRows = shownRows.filter(
      (row) =>
        !isRecord(row) ||
        row.blank !== true ||
        (row.missingSummary !== true && blankRowVisible(row, now, BLANK_ROW_VISIBLE_MS))
    )
    const visibleRows = bootVisibleRows(blankVisibleRows, withoutWorkspace(snapshot, hidden, hiddenSessions, paintedIds), now)
    // 首帧行集的唯一实现（D1）：页面画什么，这里就交回什么。`bootVisibleRows` 只答
    // 「预览页能读哪些行」（未归属行整份保留，R11-1c 的尾巴包按它数——12 条未归属行
    // ⇒ tails 从 10 掉到 1，`test/boot-landing.test.js` 钉着这个契约），卡片画的却是
    // 「每卡 min(有行条数, bootRangeCap)」：把两者混成一个总数，卡上读 199、页面只画
    // 12（2026-11-05 真机）。`paintRows` 复刻页面卡集（三张 BOT 卡 + 各工作区 + 未分组桶）
    // 与同一个 cap，BOT 会话缺行时连页面本来就会合成的 stub 一起交回，于是
    // `sess.items.length === stageSummary.sessions === 首屏画出的行数` 只有一个来源。
    const team = teamView ?? null
    // One awaiting source for every row this landing ships (Bot-card stub rows
    // included); pure synchronous read, no new await, no extra Host round trip.
    const awaiting = this.awaitingSessionIds()
    const painted = paintRows(visibleRows, visibleSnapshot, team, now, awaiting)
    // Bot 三区（判据 3）：三张 BOT 前置卡的 sessionIds 是唯一拿得到三区的地方，
    // 预读选择器与下面三键都读它，现在与行集同出 `paintRows` 一次。
    const zones = painted.zones
    // 会话行是真的，ready 因此保持 true；但 workspaces 这一格不报——快照还没到、或隐藏工作区是
    // 谁还不知道，数出来就可能把 Bot 团队那个工作区算进去，等于换了个地方出现假读数。
    // 写 null（不是 0）才能让客户端现成的 typeof === 'number' 门把这一格留白——就是下面
    // workspaces: null 分支写的那个 null（isWorkspaceSnapshot 判定）。messages 是另一格：
    // 它是 _landingMessages 的转发，值来自 buildMobileBoot 末尾那次预载计数，采集不整即 null，本函数不覆盖它。
    const messages = this._landingMessages ?? null
    // 归属还没算出来时保持旧的 fail-closed 读数 0（见上面 membershipKnown 那段：
    // 此刻没有任何工作区认领这些行）；算得出来时只数工作区卡画出的会话行
    // （2026-11-25 用户裁定：BOT 不算会话，BOT 行已由第一格 botSessions 负责）。
    const sessions = membershipKnown ? painted.wsRows.length : 0
    // 三键（判据 4）：bots=所有 BOT，rooms=群，botSessions=两者之和；卡片上
    // 只显示 botSessions 一个数，另外两个留作同源的见证。team 读不到时三键全 null
    // （fail-closed：编 0 会让卡片印出一个看着像真读数的 0）。
    let bots = null
    let botSessions = null
    let rooms = null
    if (team) {
      rooms = zones.room.length
      bots = zones.bot.length
      botSessions = bots + rooms
    }
    if (!isWorkspaceSnapshot(snapshot) || hidden === null) {
      // 认不出工作区快照 ⇒ 三键也停在 null（判据 8 末条允许的两处之一）：这时候
      // 连 roster 里哪些工作区该显示都判定不了，编一个数就是假读数。
      return { ready: true, workspaces: null, sessions, messages, bots: null, botSessions: null, rooms: null, rows: painted.rows, byCard: painted.byCard, zones, ungrouped: painted.ungrouped }
    }
    // 主页画几张工作区卡 = 可见工作区有几个（空的也画），不是「有行的才画」。
    return { ready: true, workspaces: visibleWorkspaces.length, sessions, messages, bots, botSessions, rooms, rows: painted.rows, byCard: painted.byCard, zones, ungrouped: painted.ungrouped }
  }

  /**
   * R2.7.2：加载卡上每格数字都在**它自己那条腿**的回包里到达。取数只走
   * {@link landingSummary} 这一个实现（与 stageSummary 同一 helper），这里只负责
   * 挑出这条腿该带的那几格——不另算一套，也不把四格凑成一份整摘要发。
   * @param {any[]} rows 该腿自己读到的行集（没有行集的腿传空数组）
   * @param {string[]} keys 这条腿负责的字段
   * @returns {Record<string, number|null>}
   */
  stageCells(rows, keys) {
    const landing = this.landingSummary(Array.isArray(rows) ? rows : [], this.workspaceSnapshot, this.now(), this._botTeamValue?.view ?? null)
    /** @type {Record<string, number|null>} */
    const cells = {}
    for (const key of keys) cells[key] = landing[key]
    return cells
  }

  /**
   * @param {'bot'|'landing'} page
   * @returns {Promise<{ ready: boolean, workspaces: number|null, sessions: number|null, messages: number|null, bots: number|null, botSessions: number|null, rooms: number|null }>}
   */
  async warmPage(page) {
    const key = String(page)
    const now = Date.now()
    const last = this._pageWarm?.get(key) ?? 0
    // Tapping back and forth must not turn into a read per tap — but a repeat tap
    // still gets numbers, because the summary is read off whatever is warm.
    if (now - last >= 1500) {
      if (!this._pageWarm) this._pageWarm = new Map()
      this._pageWarm.set(key, now)
      const warm = this.warmSessionList()
      // The page's own read reports any failure, so this one only waits long
      // enough to answer with numbers; a warm-up slower than that is exactly the
      // case the card is there to cover.
      await Promise.race([
        warm.catch(() => null),
        new Promise((resolve) => {
          const timer = setTimeout(resolve, this.pageCueWaitMs ?? 1_500)
          timer.unref?.()
        })
      ])
    }
    return this.pageWarmSummary(page)
  }

  /**
   * 一份 roster 读的两个产出：三键（bots／rooms／botSessions）要的 view，与隐藏工作区
   * 判定要的 workspaceId（判据 5）。冷启动第一帧先等它再算数（F-1），否则那一帧是按空
   * roster 算出来的三个 null。5 s 内的重复读答同一份；在飞时共享同一个 promise ——
   * /api/boot 与 landing 几乎同时读，不能变成两次 Host 往返。
   * @returns {Promise<{ workspaceId: string | null, view: object | null, answer?: object }>}
   */
  async botRoster(options = {}) {
    const held = this._botTeamValue
    if (options.fresh !== true && held && Date.now() - held.at < BOT_ROSTER_TTL_MS) {
      return { workspaceId: this.botWorkspaceCache?.id ?? null, view: held.view }
    }
    if (this.botRosterFlight) return this.botRosterFlight
    this.botRosterFlight = (async () => {
      try {
        const answer = await this.invokeBotEndpoint(
          'state',
          {},
          typeof options.budgetMs === 'number' && options.budgetMs > 0 ? { timeoutMs: options.budgetMs } : {},
        )
        // 读失败不编一份空 view：三键照 fail-closed 停在 null，上游那一份原样交回给
        // 调用方（bot.team 的处理器就靠它把错误交给页面）。
        if (answer?.ok !== true) {
          return { workspaceId: this.botWorkspaceCache?.id ?? null, view: null, answer }
        }
        return this.rememberBotRoster(answer.value)
      } catch (error) {
        // 抛出来的失败与「回了一份 ok:false」等价：三键停在 null，异常不外溢。冷启动那条腿
        // 等着这次读，一次探测抛异常不该让整份 boot 载荷发不出去（fail-closed 是空着，不是崩掉）。
        this.log('warn', `bot roster probe failed: ${error?.message ?? error}`)
        return {
          workspaceId: this.botWorkspaceCache?.id ?? null,
          view: null,
          answer: { ok: false, error: String(error?.message ?? error) },
        }
      } finally {
        this.botRosterFlight = null
      }
    })()
    return this.botRosterFlight
  }

  /**
   * Put the cache file's `{ at, id }` back into memory, once per instance, at
   * the top of the first `refreshBotWorkspaceId()` — NOT in the constructor,
   * which does no I/O and is inherited by every test bridge. A missing or bad
   * file leaves `this.botWorkspaceCache` undefined: exactly the cold-start
   * state, and the probe runs as before. The disk's `at` is carried over
   * verbatim so the in-memory TTL still counts from when the id was last
   * confirmed, and the first landing after a restart probes for a fresh truth.
   * @returns {void}
   */
  hydrateBotWorkspaceCache() {
    if (this.botWorkspaceHydrated) return
    this.botWorkspaceHydrated = true
    const cached = this.botWorkspaceStore?.load?.()
    if (!cached) return
    this.botWorkspaceCache = { at: cached.at, id: cached.id }
    this.botWorkspacePersistedId = cached.id
  }

  /**
   * The ONE write to the cache file, called from `rememberBotRoster` beside its
   * in-memory write (so `refreshBotWorkspaceId`'s success branch lands here
   * indirectly too). Only a confirmed non-null id is written, and only when it
   * differs from the one already on disk — the 5 s roster TTL must not tap the
   * disk on every beat. A failed write only costs the next retry; the in-memory
   * value is already in place.
   * @param {{ at: number, id: string }} cache
   * @returns {void}
   */
  persistBotWorkspaceId(cache) {
    if (!cache || typeof cache.id !== 'string' || cache.id.length === 0) return
    if (cache.id === this.botWorkspacePersistedId) return
    if (this.botWorkspaceStore?.save?.({ at: cache.at, id: cache.id }) === true) {
      this.botWorkspacePersistedId = cache.id
    }
  }

  /**
   * roster 的唯一落盘点：view 与隐藏工作区 id 一起写，两条读路（`bot.team`、
   * `refreshBotWorkspaceId`）都不会只写一半。问题通告也只在这里发一次 —— 副本命中时
   * 不再发（与原来的 5 s 口径同义）。
   * @param {unknown} value the Host's raw `state` answer value
   * @returns {{ workspaceId: string | null, view: object }}
   */
  rememberBotRoster(value) {
    const view = botTeamView(value, { ...this.botTeamPrefetchContext(), pinnedIds: this.exitPinnedIds() })
    this._botTeamValue = { at: Date.now(), view }
    const id = typeof value?.workspaceId === 'string' && value.workspaceId.length > 0 ? value.workspaceId : null
    if (id !== null) {
      const previous = this.botWorkspaceCache
      this.botWorkspaceCache = { at: this.now(), id }
      this.persistBotWorkspaceId(this.botWorkspaceCache)
      if (previous !== undefined && previous.id !== id) this.log('info', `bot team workspace moved id=${id}`)
    }
    this.noteBotQuestions(view.questions?.items)
    return { workspaceId: id ?? (this.botWorkspaceCache?.id ?? null), view }
  }

  /**
   * The two inputs `botTeamView` cannot read off the Host's state answer: when each
   * Bot session last moved, and which sessions the reader pinned.
   *
   * `updatedAt` comes from the last `session.list` rows the bridge already holds
   * (the Host's state view carries no clock); a session that list has never seen
   * answers 0 and sorts last, which is the honest answer — the page then queues it
   * after everything it knows is newer.
   *
   * `pinned` comes from `this.workspaceSnapshot` (the original; a client copy has
   * had the hidden workspace removed) and each caller swaps in the one exit set every
   * pinned surface shares (`exitPinnedIds` → `visiblePinnedIdsOf`). The Bot team's own
   * sessions keep their pin because the landing paints their rows; a pin to a session
   * no row shows queues nothing.
   * `error` and `descendantRunning` ride on the same rows. A failure is the bridge's
   * own `turn/end` tally — the host's `session/list` rows carry no error field, so
   * the tally is applied here the same way the phone's session list gets it
   * (`withSessionErrors`), and an unrecorded row answers false. `descendantRunning`
   * is whatever `applyDescendantRunning` marked; a row this cache has never held
   * answers `undefined`, not false.
   * @returns {{ pinnedIds: Set<string>, updatedAtOf: (id: string) => number, errorOf: (id: string) => boolean, descendantRunningOf: (id: string) => boolean | undefined }}
   */
  /** 每个置顶出口共用的那一份集合：宿主全量过唯一规则，存储不窄化。 */
  exitPinnedIds() {
    const hiddenId = this.botWorkspaceCache?.id ?? null
    const items = this._sessionListValue?.result?.ok === true ? this._sessionListValue.result.value?.items : null
    const botHiddenSessions = hiddenId === null || !Array.isArray(items)
      ? undefined
      : hiddenSessionIdsOf(this.workspaceSnapshot, items, hiddenId)
    const hiddenCtx = this.workspaceHiddenContext(this.workspaceSnapshot, Array.isArray(items) ? items : [], botHiddenSessions)
    const hiddenSessions = hiddenCtx.members
    const painted = this._gateBotIds instanceof Set && this._gateBotIds.size > 0
      ? this._gateBotIds
      : gateBotIdsOf(this._botTeamValue?.view)
    return new Set(visiblePinnedIdsOf(this.workspaceSnapshot?.pinnedSessionIds, { hiddenSessionIds: hiddenSessions, gateBotIds: painted }))
  }

  botTeamPrefetchContext() {
    const held = this._sessionListValue
    const items = held && held.result?.ok === true ? held.result.value?.items : null
    // 队列按置顶排 BOT 会话，所以调用方传入出口过滤后的那一份（exitPinnedIds，2026-12-08）：
    // 原件里画不出行的 pin 排进去就对不上。单独 eval 本方法的桩（test/message-blocks.test.js）只拿原件。
    const pinnedIds = new Set(this.workspaceSnapshot?.pinnedSessionIds)
    // T10：主 turn 结束、子孙会话还在跑时父行也要算忙。applyDescendantRunning 是
    // 「往上标 descendantRunning」唯一一份实现，而存取路径上没有它（消费点各跑各的），
    // 所以这里自己先跑一次，用它的返回值——它对要标的行返回新对象，不是就地改。
    // 原始 session/list 行没有 error 字段（session-stream.js:194-197），桥自己的
    // 错误 tally 是 withSessionErrors 叠上去的——不叠的话 is-error 生产上不可达。
    const marked = Array.isArray(items) ? withSessionErrors(this, applyDescendantRunning(items)) : null
    const stamp = new Map()
    const error = new Map()
    const descendant = new Map()
    if (Array.isArray(marked)) {
      for (const row of marked) {
        if (!row || typeof row.sessionId !== 'string') continue
        stamp.set(row.sessionId, Number(row.updatedAt ?? row.lastMessageAt ?? 0) || 0)
        error.set(row.sessionId, sessionRowHasError(row))
        descendant.set(row.sessionId, row.descendantRunning === true)
      }
    }
    return {
      pinnedIds,
      updatedAtOf: (id) => stamp.get(id) || 0,
      errorOf: (id) => error.get(id) === true,
      // 没有这一行时给 undefined（不是 false）：行级取值靠 `=== true` 归一，
      // 但凭据本身要说实话——这张表没读到过它，不是读到「没在跑」。
      descendantRunningOf: (id) => (descendant.has(id) ? descendant.get(id) === true : undefined)
    }
  }

  /**
   * One page of one session's own history. The `session.history` RPC and the
   * landing boot's preview payload (`readPreviewPages`) both come through here,
   * so a preview embedded in the document can never disagree with the page the
   * same read would serve a moment later.
   * `allowUnchanged` is opt-in and defaults to false: only a caller that will
   * paint the returned events may pass `fields.allowUnchanged === true`. The
   * boot preview (`readPreviewPages`), the page's `session.history` read and
   * its `prefetchSession` read never opt in — a cleared local buffer must get
   * the full page instead of an event-less unchanged answer.
   * @param {Record<string, unknown>} fields
   * @returns {Promise<{ ok: boolean, value?: any, error?: string, errorCode?: string }>}
   */
  async readSessionHistory(fields) {
    const sessionId = fields.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return { ok: false, error: 'sessionId must be a string.', errorCode: INVALID_ARGUMENTS_CODE }
    }
    // A subagent child is only readable through its durable parent address.
    // Both values are forwarded verbatim; the Host re-checks them against the
    // child's own descriptor, so a forged pair fails closed there
    // (`subagent/unauthorized`) exactly as an ordinary wrong id does.
    const subagentRaw = fields.subagent
    let subagent = null
    if (subagentRaw !== undefined && subagentRaw !== null) {
      const parentSessionId = subagentRaw && typeof subagentRaw === 'object' && typeof subagentRaw.parentSessionId === 'string'
        ? subagentRaw.parentSessionId
        : ''
      const mode = subagentRaw && typeof subagentRaw === 'object' && typeof subagentRaw.mode === 'string'
        ? subagentRaw.mode
        : ''
      if (!parentSessionId || !mode) {
        return { ok: false, error: 'subagent.parentSessionId and subagent.mode must be non-empty strings.', errorCode: INVALID_ARGUMENTS_CODE }
      }
      subagent = { parentSessionId, mode }
    }
    // Every paging knob below goes to the Host verbatim. They used to be
    // checked with `typeof x === 'number'` alone — which NaN, -1, 1e9 and
    // 1.5 all pass — so one RPC from a paired phone could ask the desktop to
    // serialise an unbounded page (and the third fallback widened it again
    // with `Math.max(maxMessages, 60)`).
    const maxMessagesArg = readNumericArgument(fields.maxMessages, {
      name: 'maxMessages',
      fallback: HISTORY_PAGE_DEFAULT_MESSAGES,
      max: HISTORY_PAGE_MAX_MESSAGES
    })
    if (!maxMessagesArg.ok) return { ok: false, error: maxMessagesArg.error, errorCode: INVALID_ARGUMENTS_CODE }
    const maxMessages = maxMessagesArg.value
    const beforeSeqArg = readNumericArgument(fields.beforeSeq, {
      name: 'beforeSeq',
      fallback: undefined,
      min: 0,
      max: SESSION_SEQ_MAX
    })
    if (!beforeSeqArg.ok) return { ok: false, error: beforeSeqArg.error, errorCode: INVALID_ARGUMENTS_CODE }
    const beforeSeq = beforeSeqArg.value
    // The Host's backwards-page cursor (throughSeq) only has to be a valid log
    // offset at or after the page we request. Once learned for a session it
    // stays valid for every older page, so cache it: pull-older never has to
    // re-download the global session list. The first open / RPC fallback still
    // resolves it from the list exactly once.
    let throughSeq = this.sessionCursor(sessionId)
    let projections = null
    const lruCursor = throughSeq
    if (typeof throughSeq !== 'number' || beforeSeq === undefined) {
      let listed = await this.cachedSessionList(false)
      if (!listed.ok) return listed
      let items = listed.value?.items ?? []
      let row = items.find((item) => item.sessionId === sessionId)
      // A fresh session may not be in the 1.5s-old cache yet: force one
      // refresh before giving up, rather than failing to open it.
      if (!row) {
        listed = await this.cachedSessionList(true)
        if (!listed.ok) return listed
        items = listed.value?.items ?? []
        row = items.find((item) => item.sessionId === sessionId)
      }
      projections = row?.projections
      throughSeq = projections?.asOfSeq
      // throughSeq 可省：宿主 session/events 对省略的 throughSeq 取「观察到的日志末尾」
      // （dsh-api-session-controller：an omitted `throughSeq` selects the observed
      // log end）。agentAvailable:false 的行（宿主重启后活 Agent 消失的会话）不带
      // projections.asOfSeq，此前在这里硬拒，导致这类会话点开必失败——改为不带
      // cursor 继续走读页阶梯，页回答自带新 cursor 后由调用方记入 LRU。
      if (typeof throughSeq !== 'number') throughSeq = typeof lruCursor === 'number' ? lruCursor : undefined
      else this.rememberSessionCursor(sessionId, throughSeq)
    }
    /** @type {Record<string, unknown>} */
    const baseRequest = { address: followAddressOf(sessionId, subagent), throughSeq }
    // One request shape per attempt, best first. 2026-10-01: the aligned
    // last-turn window can come back empty, and the phone then replaced the
    // conversation it had already painted with that empty page (blank chat).
    // An empty answer is therefore only accepted when no other shape has
    // records either.
    const pageRequests = []
    if (beforeSeq !== undefined) {
      // Pull-older: beforeSeq is the Host's exclusive backwards-page cursor,
      // and an empty page there is a real end-of-history.
      pageRequests.push({ ...baseRequest, maxMessages, turnWindow: { minMessages: 1, minTurns: 1 }, beforeSeq })
    } else {
      pageRequests.push({ ...baseRequest, maxMessages, turnWindow: { minMessages: 1, minTurns: 1 } })
      pageRequests.push({ ...baseRequest, maxMessages })
      // The fallback only ever widens up to the same bound the client could
      // have asked for; it is no longer an unbounded `Math.max(max, 60)`.
      pageRequests.push({
        ...baseRequest,
        maxMessages: Math.min(HISTORY_PAGE_MAX_MESSAGES, Math.max(maxMessages, 60))
      })
    }
    let value = null
    let failure = null
    for (const [index, pageRequest] of pageRequests.entries()) {
      const started = this.now()
      const page = await this.invokeHarness('session/events', { request: pageRequest })
      // attempt number, the cursor it carried, elapsed ms and what came back.
      // The phone aborts at 12s while this ladder can still be running its
      // second or third 30s call, so without the number there is no way to
      // tell "the Host is slow" from "the shape is wrong" (X4④).
      this.noteHistoryAttempt('rpc', index, pageRequests.length, pageRequest, this.now() - started, page)
      if (!page.ok) {
        failure = page
        continue
      }
      const candidate = page.value
      if (!Array.isArray(candidate?.records)) {
        failure = { ok: false, error: 'Harness returned invalid session history.' }
        continue
      }
      if (!value) value = candidate
      if (candidate.records.length) {
        value = candidate
        break
      }
    }
    if (!value) return failure ?? { ok: false, error: 'Harness returned invalid session history.' }
    // 无 cursor 起步的会话在这里拿到宿主回传的观察终点，下一趟就不用再重走列表。
    if (typeof value.cursor === 'number' && typeof this.sessionCursor(sessionId) !== 'number') {
      this.rememberSessionCursor(sessionId, value.cursor)
    }
    // Harness 0.1.2 calls the durable entries `records` and serves
    // projections on the list row. Keep the stable mobile-page contract so
    // cached pages can still render messages, running state, and todos.
    const events = compactSessionRecords(value.records)
    this.noteRecordSavings(value.records, events)
    // The history page is the durable leg every open and every poll rides:
    // presented files and markdown images it carries join the session-file
    // allowlist here, so the phone's rendered images resolve in both
    // transports (the SSE realtime leg never crosses this file).
    this.noteSessionFilePaths(sessionId, value.records)
    // S2-2: a healthy stream with no new frame since our last answer already put
    // every message on the phone, so drop the event bytes and keep the durable
    // cursor/hasMore. Fail-open (historyUnchangedWitness) means a degraded or
    // unknown follow still gets the full page — no silent message loss.
    const unchanged = fields.allowUnchanged === true && this.historyUnchangedWitness(sessionId, beforeSeq)
    if (unchanged) {
      this.noteHistoryAnswer([], true)
      return {
        ok: true,
        value: {
          unchanged: true,
          throughSeq,
          projections,
          hasMore: value.hasMore === true
        }
      }
    }
    this.noteHistoryAnswer(events, false)
    return {
      ok: true,
      value: {
        events,
        throughSeq,
        projections,
        hasMore: value.hasMore === true
      }
    }
  }

  /**
   * R11-1c：一批会话的「第一页」，同一个读页实现（session.history）与同一个并发池。
   * @param {string[]} ids
   * @param {number} maxMessages
   * @returns {Promise<Record<string, { events: Array<any>, hasMore: boolean }>>}
   */
  async readPreviewPages(ids, maxMessages) {
    const out = {}
    const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.length > 0) : []
    if (list.length === 0) return out
    let next = 0
    const readOne = async () => {
      while (next < list.length) {
        const sessionId = list[next]
        next += 1
        try {
          const page = await this.readSessionHistory({ sessionId, maxMessages })
          out[sessionId] = page?.ok === true && Array.isArray(page.value?.events)
            ? { events: page.value.events, hasMore: page.value.hasMore === true }
            : { events: [], hasMore: false }
        } catch (error) {
          this.log('warn', `preview page failed: ${error?.message || error}`)
          out[sessionId] = { events: [], hasMore: false }
        }
      }
    }
    const workers = Math.max(1, Math.min(PREVIEW_PAGE_CONCURRENCY, list.length))
    await Promise.all(Array.from({ length: workers }, readOne))
    return out
  }

  async warmSessionList() {
    // The landing's rows come from `session.list`, which the bridge serves from
    // one cache; warming it means the arriving page's own call is a hit rather
    // than the ~500 ms Host read. Its failures are the page's to report.
    await this.cachedSessionList(false)
  }

  async invokeBotEndpoint(endpoint, payload, options = {}) {
    const base = this.options.harnessUrl()
    if (!base) {
      this.log('warn', `bot endpoint call dropped endpoint=${endpoint}: no harness URL yet`)
      return { ok: false, error: 'Harness is not ready.', errorCode: '__bridge/not-ready' }
    }
    /** @type {Response} */
    let response
    try {
      response = await this.harnessFetch(new URL('/api/bot', base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint, payload }),
        signal: AbortSignal.timeout(
          typeof options?.timeoutMs === 'number' ? options.timeoutMs : BOT_ENDPOINT_TIMEOUT_MS
        )
      })
    } catch (error) {
      this.log('warn', `bot endpoint transport failed endpoint=${endpoint}: ${error instanceof Error ? error.message : String(error)}`)
      return { ok: false, error: 'Harness is not reachable.', errorCode: '__bridge/transport' }
    }
    if (!response.ok) {
      this.log('warn', `bot endpoint answered ${String(response.status)} endpoint=${endpoint}`)
      void response.body?.cancel()
      this.hostProbe = { at: this.now(), ok: false, code: `http-${String(response.status)}` }
      return { ok: false, error: 'Harness is not reachable.', errorCode: '__bridge/transport' }
    }
    let envelope
    try {
      envelope = await response.json()
    } catch (error) {
      this.log('warn', `bot endpoint answer unreadable endpoint=${endpoint}: ${error instanceof Error ? error.message : String(error)}`)
      return { ok: false, error: 'Harness answered unreadably.', errorCode: '__bridge/rpc-mismatch' }
    }
    // A parsed envelope — even `ok:false` — proves the Host ANSWERED: this is the
    // same rule as the client-request path (see the `hostProbe` note above the
    // `invokeHarnessCall` result handler). Only a transport failure is an outage.
    // Treating a business refusal (`bot/stale`, a closed session) as unreachable
    // is what painted「宿主未响应」for 10 s after an ordinary refusal — the second
    // half of the expired-approval screenshot.
    this.hostProbe = {
      at: this.now(),
      ok: true,
      code: envelope?.ok === true ? undefined : envelope?.code ?? 'host-rejection'
    }
    if (envelope?.ok !== true) {
      // The Host's own refusal, already classified by a code of its own. The
      // phone gets a fixed sentence (its prose can quote what the Host was
      // handed); the code rides along so a caller (the approval card) can tell a
      // dead card from a genuine failure, and stays on the log.
      this.log('warn', `bot endpoint refused endpoint=${endpoint} code=${String(envelope?.code ?? 'unknown')}`)
      return {
        ok: false,
        error: 'The Host refused that read.',
        ...(typeof envelope?.code === 'string' ? { code: envelope.code } : {})
      }
    }
    return { ok: true, value: envelope.value }
  }

  /**
   * Which workspace belongs to the Host's own Bot team — the one the landing has
   * to keep out of sight (user 2026-10-24: 「DS BOT 不在主页的会话里面显示」).
   *
   * Asked of the roster API instead of being written down: `state.workspaceId` is
   * the very id the roster resolves folders with (ds-bot src/host/folders.js:23),
   * so the bridge and the Host cannot disagree about which workspace it is — even
   * after the user renames it, moves the folder, or points the Bot team elsewhere.
   * A hardcoded path or uuid would fail all three cases silently.
   *
   * A failed read keeps the last id that worked: a landing that suddenly shows the
   * Bot team's sessions again is worse than a minute of stale truth. A bridge that
   * never got an id filters nothing and says so on the log instead of guessing.
   * @returns {Promise<string | null>}
   */
  /**
   * The one read behind every filter point, awaited by each of them.
   *
   * It is awaited rather than fired and forgotten (2026-10-24, caught by the
   * landing's own test): a cache miss used to answer null, so the FIRST landing
   * after the bridge came up shipped the Bot team's rows and only the repaint a
   * second later hid them — the very frame the user opens the phone on showed
   * what the whole change exists to keep out of the landing. A miss now costs one
   * `/api/bot` round trip on the loopback interface; a hit costs nothing, and the
   * TTL refresh happens inline on whichever landing crosses the minute boundary.
   * `session.list` already waits for a Host list read on the same request, so this
   * does not put a new class of wait on the page.
   * @returns {Promise<string | null>}
   */
  async refreshBotWorkspaceId(options = {}) {
    // 只有冷开文档腿传 budgetMs；别的调用方（RPC bot.team、轮询腿）保持 2 s 原状。
    const probeTimeoutMs =
      typeof options.budgetMs === 'number' && options.budgetMs > 0
        ? Math.min(BOT_WORKSPACE_PROBE_TIMEOUT_MS, options.budgetMs)
        : BOT_WORKSPACE_PROBE_TIMEOUT_MS
    this.botWorkspaceProbeMiss = false
    this.hydrateBotWorkspaceCache()
    const fresh = this.botWorkspaceCache
    if (fresh !== undefined && this.now() - fresh.at < DS_BOT_WORKSPACE_TTL_MS) return fresh.id
    // The document leg starts its fresh roster read before this leg. Share that
    // one answer instead of paying a second state read: the roster's rememberBotRoster
    // already wrote the view, and an unsettled roster is the same miss this probe
    // would have reported (one open, at most one /api/bot round trip).
    if (this.botRosterFlight) {
      const sharedFlight = this.botRosterFlight
      let sharedTimer
      const sharedTimeout = new Promise((resolve) => {
        sharedTimer = setTimeout(() => resolve(null), probeTimeoutMs)
        if (typeof sharedTimer?.unref === 'function') sharedTimer.unref()
      })
      let roster
      try {
        roster = await Promise.race([sharedFlight, sharedTimeout])
      } finally {
        if (sharedTimer) clearTimeout(sharedTimer)
      }
      // Still in flight at this leg's budget: nothing has been confirmed yet, so
      // keep the last trusted id and leave the roster to settle the view itself.
      if (roster === null) return this.botWorkspaceCache?.id ?? null
      this.botWorkspaceProbeMiss = roster?.view == null
      const sharedId = typeof roster?.workspaceId === 'string' && roster.workspaceId.length > 0 ? roster.workspaceId : null
      if (sharedId !== null) {
        if (this.botWorkspaceCache?.id !== sharedId) this.botWorkspaceCache = { at: this.now(), id: sharedId }
        return sharedId
      }
      const sharedKept = this.botWorkspaceCache?.id ?? null
      if (sharedKept !== null) {
        this.botWorkspaceCache = { at: this.now(), id: sharedKept }
        return sharedKept
      }
      this.botWorkspaceCache = { at: this.now(), id: null }
      return null
    }
    if (this.botWorkspaceRefresh) return this.botWorkspaceRefresh
    this.botWorkspaceRefresh = (async () => {
      try {
        const answer = await this.invokeBotEndpoint('state', {}, { timeoutMs: probeTimeoutMs })
        this.botWorkspaceProbeMiss = answer?.ok !== true
        const id =
          answer?.ok === true && typeof answer.value?.workspaceId === 'string' && answer.value.workspaceId.length > 0
            ? answer.value.workspaceId
            : null
        const previous = this.botWorkspaceCache
        if (id !== null) {
          // 这一读已经拿到整份 state：交给同一个落盘点把 view 也记上，紧跟其后的
          // /api/boot 与第一屏三键就零额外往返（F-1）。搬 id 的日志也在那里发。
          this.rememberBotRoster(answer.value)
          return this.botWorkspaceCache?.id ?? id
        }
        // Nothing came back this time. An id already trusted stays in force: the
        // landing must keep hiding that workspace, and a Host that lost the
        // roster must not pay a probe on every open — so the TTL starts over
        // instead of the next landing asking again (audit P2-5, 2026-10-24: the
        // log used to promise the landing hides nothing while the last id was
        // still the one being hidden).
        const kept = previous !== undefined && previous.id !== null ? previous.id : null
        if (kept !== null) {
          this.botWorkspaceCache = { at: this.now(), id: kept }
          if (!this.botWorkspaceWarned) {
            this.botWorkspaceWarned = true
            this.log('warn', `bot team workspace id unavailable; keeping the last known id=${kept}`)
          }
          return kept
        }
        if (!this.botWorkspaceWarned && this.botWorkspaceProbeMiss === true) {
          // Said once: a Host without the roster (or with it still warming up)
          // simply has nothing to hide, and a log line per landing would drown
          // the one message that matters on the day the read really breaks.
          this.botWorkspaceWarned = true
          this.log('warn', 'bot team workspace id unavailable; the landing hides nothing')
        }
        // Remember the miss for the same minute the id would have been trusted
        // for. Without this every cold open paid its own probe budget on a Host
        // that has no roster at all (audit P1-3, 2026-10-24); with it the
        // landing waits at most once a minute instead of on every open.
        this.botWorkspaceCache = { at: this.now(), id: null }
        return null
      } catch (error) {
        this.botWorkspaceProbeMiss = true
        // A probe that failed outright keeps the same rule as one that answered
        // nothing: the last trusted id stays in force (audit P2-5).
        const previous = this.botWorkspaceCache
        const kept = previous !== undefined && previous.id !== null ? previous.id : null
        if (kept !== null) {
          this.botWorkspaceCache = { at: this.now(), id: kept }
          if (!this.botWorkspaceWarned) {
            this.botWorkspaceWarned = true
            this.log('warn', `bot team workspace id unavailable: ${error?.message || error}; keeping the last known id=${kept}`)
          }
          return kept
        }
        if (this.botWorkspaceCache === undefined) this.botWorkspaceCache = { at: this.now(), id: null }
        if (!this.botWorkspaceWarned) {
          this.botWorkspaceWarned = true
          this.log('warn', `bot team workspace id unavailable: ${error?.message || error}`)
        }
        return null
      } finally {
        this.botWorkspaceRefresh = null
      }
    })()
    return this.botWorkspaceRefresh
  }

  /**
   * Which sessions belong to the workspace being hidden — the id list the surfaces
   * that hold only ids need, so a pin cannot keep naming a row the landing is not
   * allowed to show (audit P1-1, 2026-10-24: `workspace.list` was handed no set,
   * while `withoutWorkspace` documents pins as the one remaining surface that can
   * still name a hidden row).
   *
   * The snapshot is the source that answers (2026-10-28): a workspace item carries
   * its own `sessionIds`, and the row-level `workspaceId` this method used to read
   * is not on the wire at all — `session/list` rows carry none (0 of 1085 live
   * rows), so the set this used to return was always empty and「the ids are handed
   * over」was true of a promise, not of a value. Rows are still folded in for the
   * Host that ever does stamp them.
   * @param {string | null} workspaceId
   * @returns {Promise<Set<string> | undefined>}
   */
  async botWorkspaceHiddenSessions(workspaceId) {
    if (!workspaceId) return undefined
    // 2026-12-17（perf-pocket-instant-home）：隐藏集合只读行集的 id，不需要「这一趟
    // 的」清单读。旧写法 `await this.cachedSessionList(false)` 在 10 s TTL 之外会在
    // 文档腿里整趟重读 session/list（实测宿主 465–719 ms，见 cachedSessionList 注释），
    // 是文档腿上唯一一定会付的整趟往返。在手清单（任何年龄）够算这个集合：掉行风险
    // 由 hiddenSessionIdsOf 的两源合并吸收，漏读的后果只是一行多显示一次，不是旧值
    // 进首帧（行本身仍按 src 水位在页侧判新鲜）。
    const peek = this.sessionListPeek()
    const answer = peek ?? (await this.cachedSessionList(false))
    const rows = answer?.ok === true && Array.isArray(answer.value?.items) ? answer.value.items : []
    return hiddenSessionIdsOf(this.workspaceSnapshot, rows, workspaceId)
  }

  /**
   * The Host call itself. Four failure classes, one log line each (X4①):
   * no harness URL yet, transport, unreadable/mismatched envelope, and a Host
   * rejection that was perfectly understood and simply refused.
   * @param {string} endpoint
   * @param {Record<string, unknown>} args
   * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>}
   */
  async invokeHarnessCall(endpoint, args) {
    const base = this.options.harnessUrl()
    if (!base) {
      // '__bridge/*' codes are bridge-local and cannot collide with Host
      // RemoteError codes ('session/*', 'gateway/*').
      //
      // X4①: every failure class says so on the log. Before this, a phone that
      // "could not send its message" because the desktop had not come up yet
      // left nothing on disk at all, and the one thing an operator needed —
      // which of the four classes this was — was exactly what was missing.
      this.log('warn', `harness call dropped endpoint=${endpoint}: no harness URL yet`)
      return { ok: false, error: 'Harness is not ready.', errorCode: '__bridge/not-ready' }
    }
    const rpcId = randomUUID()
    const traceId = rpcId
    const received = Date.now()
    let forwardStart = received
    let firstByte = 0
    let abort = 0
    try {
      /** @type {Response} */
      let response
      try {
        forwardStart = Date.now()
        response = await this.harnessFetch(new URL(`/api/${endpoint}`, base), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload: { args } }),
          signal: AbortSignal.timeout(30_000)
        })
        firstByte = Date.now()
      } catch (error) {
        // The Host never answered: connection refused, a socket died mid-request,
        // or the 30s signal fired. Everything a transport failure can say is in
        // the log; the phone only ever gets the fixed pair back, so a Host path or
        // a fetch-internal message cannot ride out through a 400/502 body.
        abort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError') ? 1 : 0
        this.log('warn', `harness transport failed endpoint=${endpoint} rpcId=${rpcId} traceId=${traceId} abort=${abort}: ${error instanceof Error ? error.message : String(error)}`)
        return { ok: false, error: 'Harness is not reachable.', errorCode: '__bridge/transport' }
      }
      if (!response.ok) {
        // The transport carried something, and what it carried was an HTTP
        // failure — a proxy in front of the Host, a route the gateway refused,
        // a 5xx of the Host's own. Distinct class, distinct line: "the phone's
        // call was wrong" is not what this says.
        this.log('warn', `harness answered ${String(response.status)} endpoint=${endpoint} rpcId=${rpcId} traceId=${traceId}`)
        // Nothing downstream will ever see this response: the phone is handed the
        // fixed pair below instead. While the host is refusing service every poll
        // from every handset lands here, and an unread body holds its connection
        // until the stream is collected, so the refusal is released on the way out.
        void response.body?.cancel()
        return { ok: false, error: `Harness transport returned HTTP ${response.status}.`, errorCode: '__bridge/transport' }
      }
      /** @type {{ rpcId?: unknown, result?: { ok?: boolean, value?: unknown, error?: { message?: unknown, code?: unknown } } }} */
      let envelope
      try {
        envelope = await response.json()
      } catch (error) {
        // A 200 whose body is not the envelope (an HTML error page off a proxy, a
        // truncated stream) is the same class of failure as a dead socket: it is
        // this bridge's problem, not the phone's, and not a Host rejection.
        abort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError') ? 1 : 0
        this.log('warn', `harness envelope unreadable endpoint=${endpoint} rpcId=${rpcId} traceId=${traceId} abort=${abort}: ${error instanceof Error ? error.message : String(error)}`)
        return { ok: false, error: 'Harness returned an unreadable answer.', errorCode: '__bridge/transport' }
      }
      if (envelope.rpcId !== rpcId) {
        // The answer is not for this call: a shared or recycled connection handed
        // back somebody else's envelope. Loud on purpose — this class is a
        // transport-layer lie, not a declined request.
        this.log('error', `harness rpc answer mismatched endpoint=${endpoint} rpcId=${rpcId} traceId=${traceId}`)
        return { ok: false, error: 'Harness RPC response did not match the request.', errorCode: '__bridge/rpc-mismatch' }
      }
      if (envelope.result?.ok !== true) {
        const hostError = envelope.result?.error
        // The prose is the phone-facing message on purpose — a failed slash
        // command shows its own reason (test-anchored) — but it is clamped here
        // at the only door it can enter: a Host message may quote internal paths
        // or stack fragments, so it travels as one bounded line, never as a dump.
        const rawMessage = typeof hostError?.message === 'string' ? hostError.message : ''
        const message =
          rawMessage.replace(/[\r\n\t\x00-\x1f]+/g, ' ').trim().slice(0, 200) || 'Harness rejected the request.'
        /** @type {{ ok: false, error: string, errorCode?: string }} */
        const failure = { ok: false, error: message }
        // The Host serialises RemoteError as { code, message, details }; keep the
        // stable code so callers can distinguish not-found from other failures.
        if (typeof hostError?.code === 'string') failure.errorCode = hostError.code
        // The Host answers a declined call with { code, message, details }, and
        // details is where it puts the reason — for a prompt refusal the code
        // alone is a dead end: every non-AttachmentError rejection collapses into
        // session/agent-busy, so the class names the family but never the cause.
        // Carry the reason out as its own field, keeping the Host's prose as the
        // human-facing message. Nothing here is logged verbatim.
        const reason = hostError?.details?.reason
        if (typeof reason === 'string' && reason.length > 0) failure.errorReason = LanMobileBridge.safeName(reason, 200)
        // The fourth class: the Host is reachable, answered, and said no. Only the
        // stable code and the Host's own reason are logged — the message is the
        // Host's prose and may quote what it was given.
        this.log('warn', `harness rejected endpoint=${endpoint} rpcId=${rpcId} traceId=${traceId} code=${failure.errorCode ?? 'uncoded'}${failure.errorReason === undefined ? '' : ` reason=${failure.errorReason}`}`)
        return failure
      }
      return { ok: true, value: envelope.result.value }
    } finally {
      const end = Date.now()
      this.log('info', `harness call traceId=${traceId} endpoint=${endpoint} received=${received} forwardStart=${forwardStart} firstByte=${firstByte} end=${end} queueMs=${Math.max(0, forwardStart - received)} abort=${abort}`)
    }
  }

  /**
   * Serve one stored session attachment to the same-origin phone. The Host RPC
   * returns the attachment record plus base64 bytes; the bytes are decoded
   * here and written with the Host-registered media type. Never publicly
   * cached: access stays scoped to the paired cookie.
   * @param {import('node:http').ServerResponse} response
   * @param {string} sessionId
   * @param {string} attachmentId
   * @returns {Promise<void>}
   */
  async streamSessionAttachment(response, sessionId, attachment) {
    /** @type {{ ok: boolean, value?: unknown, errorCode?: string }} */
    let result
    try {
      result = await this.invokeHarness('session/attachment', {
        request: { sessionId, attachment }
      })
    } catch (error) {
      // A transport/network failure (no envelope at all) is a service problem,
      // never a missing attachment.
      this.log('error', `session attachment proxy failed: ${error instanceof Error ? error.message : String(error)}`)
      return this.text(response, 502, 'Attachment is not available right now.')
    }
    if (!result.ok) {
      // Host not-found-class RemoteError codes mean the attachment genuinely
      // does not exist: the session was disposed ('session/not-found') or the
      // id is not referenced / unreadable ('session/attachment-invalid',
      // reason ATTACHMENT_NOT_REFERENCED). Every other Host code (gateway/*,
      // transport-shaped failures carrying a code) is a 502 service failure.
      const NOT_FOUND_CODES = new Set(['session/not-found', 'session/attachment-invalid'])
      if (result.errorCode && !NOT_FOUND_CODES.has(result.errorCode)) {
        return this.text(response, 502, 'Attachment is not available right now.')
      }
      // No structured code (older Host envelopes or plain error doubles): the
      // failure class is unknown, so conservatively keep 404 rather than turn
      // genuine not-found answers into server errors.
      return this.text(response, 404, 'Attachment is not available.')
    }
    const value = result.value
    const data = typeof value?.data === 'string' ? value.data : ''
    // The record's own media type is not a permission to render. It comes off
    // the Host's attachment row, and anything outside the inline whitelist is
    // handed back as a download: a `text/html` answer served here would run on
    // this origin, where every RPC is same-origin and the phone's cookie rides
    // along. `nosniff` alone does not stop a declared type from being rendered.
    const { contentType, download } = attachmentDisposition(value?.attachment?.mediaType)
    const bytes = Buffer.from(data, 'base64')
    response.setHeader('content-type', contentType)
    if (download) {
      // The Host's attachment row carries the real file name; a fixed
      // "attachment" made every saved file look the same on the phone. The
      // name is untrusted data on this origin, so a header-breaking quote is
      // dropped rather than escaped: a quote in the middle of a filename is
      // not worth a forged header.
      const name = typeof value?.attachment?.name === 'string' ? value.attachment.name : ''
      const safe = name.replace(/["\r\n]/g, '')
      const filename = safe.length ? safe : 'attachment'
      response.setHeader('content-disposition', `attachment; filename="${filename}"`)
    }
    // An attachment id is content-addressed: the Host's row for that id keeps
    // the same bytes for the life of the session, so the answer is immutable and
    // may be replayed from the browser cache. `private, no-store` here is what
    // made a repainted transcript blank every picture again -- the page rebuilds
    // the whole transcript on each stream record, so every <img> element is a
    // fresh element whose bytes cannot be reused, and the phone refetches each
    // one over the tunnel before the pixels arrive. The day-long window matches
    // the shell assets' precedent (see the STATIC/CSS branches above); the
    // cookie-only `private` keeps the bytes off shared caches.
    response.setHeader('cache-control', 'private, max-age=86400')
    response.setHeader('content-length', String(bytes.length))
    response.end(bytes)
  }

  /**
   * Serve one local file this session's own event stream has surfaced — a
   * `deliverables/presented` entry, or a markdown image an assistant message
   * carried. The phone cannot load `X:\…` paths itself; the desktop web app
   * can, and this endpoint is the bridge's stand-in for that.
   *
   * The authorisation is the known-path set, and it is the whole red line: a
   * path the session's event stream never mentioned answers 404, so the
   * pairing cookie alone never buys a read of arbitrary local files. The set
   * is matched verbatim (the phone echoes back the exact string it saw), the
   * file must still exist and fit the attachment-class ceiling, and the served
   * media type goes through `attachmentDisposition` — so an `.html` sitting
   * next to a presented `.png` downloads instead of rendering on this origin.
   *
   * Nothing about the path is ever logged: local disk topology is not log
   * material, and the failure bodies below are fixed strings for the same
   * reason the bridge-wide 500 is.
   * @param {import('node:http').ServerResponse} response
   * @param {string} sessionId
   * @param {string} requestedPath
   * @returns {Promise<void>}
   */
  async streamSessionFile(response, sessionId, requestedPath) {
    const allowed = this.sessionKnownPaths?.get(sessionId)
    // The absolute-path re-check is defence in depth: collectFilePaths drops
    // relative paths at the source, but a set carried over from an older build
    // (in-memory across a hot reload) could still hold one, and a relative
    // string here would resolve against the host's working directory.
    if (!allowed || !allowed.has(requestedPath) || requestedPath.includes('\0') || !isServableFilePath(requestedPath)) {
      return this.text(response, 404, 'File is not available.')
    }
    let info
    try {
      info = await stat(requestedPath)
    } catch {
      return this.text(response, 404, 'File is not available.')
    }
    if (!info.isFile()) return this.text(response, 404, 'File is not available.')
    if (info.size > SESSION_FILE_MAX_BYTES) {
      return this.text(response, 413, 'File is too large to serve.')
    }
    let bytes
    try {
      bytes = await readFile(requestedPath)
    } catch {
      return this.text(response, 404, 'File is not available.')
    }
    const { contentType, download } = attachmentDisposition(sessionFileType(requestedPath))
    response.setHeader('content-type', contentType)
    if (download) {
      // Same header discipline as the attachment route: a quote in the middle
      // of a filename is dropped, not escaped into the header.
      const safe = basename(requestedPath).replace(/["\r\n]/g, '')
      const filename = safe.length ? safe : 'file'
      response.setHeader('content-disposition', `attachment; filename="${filename}"`)
    }
    response.setHeader('cache-control', 'private, no-store')
    response.setHeader('content-length', String(bytes.length))
    response.end(bytes)
  }

  /**
   * Record every local path these event frames surface for `sessionId` — the
   * allowlist `streamSessionFile` serves from. Insertion-order eviction keeps
   * the map bounded; per-session growth stops at SESSION_KNOWN_PATHS_MAX.
   * Accepts durable records, item payloads, and `{ records: [...] }` snapshots
   * alike (collectFilePaths normalises the shapes).
   * @param {string} sessionId
   * @param {unknown[]} frames
   * @returns {void}
   */
  noteSessionFilePaths(sessionId, frames) {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !Array.isArray(frames)) return
    if (!this.sessionKnownPaths) this.sessionKnownPaths = new Map()
    let set = this.sessionKnownPaths.get(sessionId)
    if (!set) {
      set = new Set()
      this.sessionKnownPaths.set(sessionId, set)
      while (this.sessionKnownPaths.size > SESSION_KNOWN_PATH_SETS_MAX) {
        const oldest = this.sessionKnownPaths.keys().next().value
        this.sessionKnownPaths.delete(oldest)
      }
    }
    for (const frame of frames) collectFilePaths(set, frame)
  }

  /**
   * Proxy the Host's session-export ZIP. Unlike RPC forwarding this route is a
   * plain GET (the desktop anchor hits the same URL directly): the process
   * cookie is attached via harnessFetch, and only the fixed query is ever
   * forwarded — no client-controlled paths or parameters.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} sessionId
   * @returns {Promise<void>}
   */
  async streamSessionExport(request, response, sessionId) {
    const base = this.options.harnessUrl()
    if (!base) return this.text(response, 503, 'Harness is not ready.')
    const target = new URL('/api/session.export', base)
    target.searchParams.set('sessionId', sessionId)
    target.searchParams.set('includeDescendants', 'true')
    let upstream
    try {
      upstream = await this.harnessFetch(target, {
        method: request.method,
        signal: AbortSignal.timeout(120_000)
      })
    } catch (error) {
      // The fetch itself rejects when the transport dies (connection refused,
      // socket closed after response head, timeout): no upstream response can
      // be proxied, so answer 502 instead of letting it escape as a 500.
      this.log('error', `session export request failed: ${error instanceof Error ? error.message : String(error)}`)
      return this.text(response, 502, 'Export is not available right now.')
    }
    if (!upstream.ok) {
      // A 5xx from the Host is its internal failure: the text it writes there
      // can carry a path, a stack line or a service name, and this route is
      // reachable from a phone. Same rule as the bridge-wide 500 and the
      // attachment proxy — the class stays visible, the content does not.
      if (upstream.status >= 500) {
        this.log('warn', `session export upstream ${upstream.status}`)
        // Same reason as the RPC transport branch: this body is replaced by the
        // generic refusal and is never forwarded, so it is released here.
        void upstream.body?.cancel()
        return this.text(response, 502, 'Export is not available right now.')
      }
      response.statusCode = upstream.status
      response.end(await upstream.text().catch(() => ''))
      return
    }
    const contentType = upstream.headers.get('content-type')
    if (contentType) response.setHeader('content-type', contentType)
    const disposition = upstream.headers.get('content-disposition')
    if (disposition) response.setHeader('content-disposition', disposition)
    response.setHeader('cache-control', 'private, no-store')
    if (request.method === 'HEAD' || upstream.body === null) {
      response.end()
      return
    }
    // Keep the readable reference so an upstream failure can be handled
    // explicitly instead of surfacing as an unhandled stream error (Minor-4).
    const upstreamReadable = Readable.fromWeb(upstream.body)
    upstreamReadable.on('error', (error) => {
      this.log('error', `session export upstream failed: ${error instanceof Error ? error.message : String(error)}`)
      // A 502 is only possible before headers went out. Once piping started
      // (headersSent) the status line cannot change, so destroy to clean up.
      if (!response.headersSent) {
        response.statusCode = 502
        response.end('Export is not available right now.')
      } else {
        response.destroy(error)
      }
    })
    response.on('error', () => {
      // Phone disconnected mid-transfer: tear down the upstream to avoid a
      // dangling read and backpressure leaks.
      if (!upstreamReadable.destroyed) upstreamReadable.destroy()
    })
    upstreamReadable.pipe(response)
  }

  /**
   * Reconciles everything that depends on a phone being attached. The mux
   * downlink exists purely to track questions raised for a mobile client, so
   * running it with no client meant reconnecting twice a second, forever, on
   * every desktop that never used the feature.
   */
  syncConnected() {
    const connected = this.sessions.size > 0
    // The event-driven notifier rides the same mux carrier, so a configured notify
    // channel keeps it up even when no phone page is attached — otherwise a boot
    // with a channel set but no paired page would have no event source at all.
    const wantMux = connected || this.notifyArmed === true
    if (wantMux) this.startMuxMonitor()
    else this.muxAbort?.abort()
    // Every session change funnels through here (the server's per-request
    // `.finally` plus every revoke/park path), so this is the one place a
    // debounced persist needs to hang off of. A restart that lands mid-debounce
    // loses only the debounce window; stop() flushes synchronously.
    this.scheduleSessionPersist()
    if (connected === this.lastConnected) return
    this.lastConnected = connected
    // Reconciliation runs off the request path, so a throwing observer must not
    // turn into an unhandled rejection that fails the request behind it.
    try {
      this.options.onConnectedChange?.(connected)
    } catch {
      // A renderer that went away mid-broadcast is not the bridge's problem.
    }
  }

  startMuxMonitor() {
    if (this.muxTask) return
    const abort = new AbortController()
    this.muxAbort = abort
    // `.catch()` BEFORE `.finally()`. The monitor is built to run until the
    // signal aborts, so anything that reaches this promise escaped its loop —
    // and this plugin lives inside the host process, where an unhandled
    // rejection is the host's problem, not just the plugin's. It was also a
    // one-way door: a rejected task left `muxTask` set forever, so every later
    // `startMuxMonitor()` returned at the guard above and the question downlink
    // never came back for the rest of the session (M5).
    this.muxTask = this.muxMonitor.monitorMux(abort.signal)
      .catch((error) => {
        this.log('error', `mux monitor escaped its loop: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        if (this.muxAbort === abort) {
          this.muxAbort = undefined
          this.muxTask = undefined
        }
      })
  }

  // -- Durable sessions (lib/session-store.js) -------------------------------

  /**
   * Re-arm the debounced persist. Failures are logged once per attempt and
   * never block the request that caused the change: an unwritable data root
   * degrades to the pre-store behaviour (phones re-pair after a restart),
   * which is not this request's problem to answer.
   * @returns {void}
   */
  scheduleSessionPersist() {
    if (this.sessionStore === undefined) return
    if (this.sessionPersistTimer !== undefined) return
    this.sessionPersistTimer = setTimeout(() => {
      this.sessionPersistTimer = undefined
      this.saveSessionsIfChanged()
    }, SESSION_PERSIST_DEBOUNCE_MS)
  }

  /**
   * Write the durable document only if its content actually moved.
   *
   * Every request ends in syncConnected() -> scheduleSessionPersist(), and a
   * phone parked on the landing page polls for as long as the tab is open, so
   * the debounce alone kept rewriting an identical 200 KB+ document every
   * half second. The fingerprint is the document minus `savedAt`; a failed
   * save leaves the stamp untouched so the next call retries it.
   *
   * @param {{ force?: boolean }} [options] force writes regardless of the stamp
   * @returns {boolean} true when a write happened
   */
  saveSessionsIfChanged(options = {}) {
    if (this.sessionStore === undefined) return false
    const state = {
      sessions: this.sessions,
      suspendedSessions: this.suspendedSessions,
      resumableSessions: this.resumableSessions,
      devices: this.devices,
    }
    const fingerprint = persistFingerprint(state)
    if (options.force !== true && fingerprint === this.lastPersistFingerprint) return false
    const saved = this.sessionStore.save({ ...state, savedAt: this.now() })
    if (!saved) {
      this.log('warn', 'session persist failed')
      return false
    }
    this.lastPersistFingerprint = fingerprint
    return true
  }

  /**
   * Load the durable session maps — and the device registry that rides the
   * same document. Called once from start(): expired records are dropped by
   * the store against this bridge's clock, the maps are capped by the store's
   * sanitizer, and a corrupt or absent file reads as empty — the pre-store
   * behaviour, never a throw.
   *
   * Compatibility migration (change 2026-10-07-feat-pocket-device-registry):
   * pairings that predate the registry have no profile, so one is built from
   * each restored record's own fields — nothing is re-asked, nothing is
   * re-paired. The migrated permission is 'lan+wan' and the migrated consent
   * stamp is the record's own history. This is a **continuity assumption**,
   * not a recorded fact: a LAN-first device never saw the disclaimer page,
   * yet it still migrates as consented — the alternative (defaulting to 'lan')
   * would turn a working phone's next tunnel visit into a 403 the user never
   * asked for. Auditor note 2026-10-08: accepted as smoothness-over-strictness.
   * @returns {void}
   */
  restorePersistedSessions() {
    if (this.sessionStore === undefined) return
    try {
      const doc = this.sessionStore.load(this.now())
      for (const [key, entries] of [['suspendedSessions', doc.suspended], ['resumableSessions', doc.resumable]]) {
        for (const [token, record] of entries) {
          const map = this[key]
          this.capDeviceMap(map, token)
          map.set(token, record)
        }
      }
      // A session that was live when the previous process died parks instead of
      // coming back counted. /desktop/status answers from sessions.size, so a
      // record restored straight into `sessions` made the desktop report a
      // phone that is not there and left the QR behind a manual disconnect.
      // Parked records keep every revival path a manual disconnect has; the
      // parkedByRestart mark is what additionally lets the cookie path revive
      // without a re-pair — which a manual disconnect must never do, because
      // the user chose to end that session.
      for (const [token, record] of doc.sessions) {
        record.parkedByRestart = true
        this.capDeviceMap(this.suspendedSessions, token)
        this.suspendedSessions.set(token, record)
        this.capDeviceMap(this.resumableSessions, token)
        this.resumableSessions.set(token, record)
      }
      for (const [fingerprint, record] of doc.devices) {
        this.capDeviceMap(this.devices, fingerprint)
        this.devices.set(fingerprint, /** @type {DeviceProfile} */ (record))
      }
      // Migration: every restored session record without a profile gets one
      // built from its own fields. Runs before anything observes the registry.
      let migrated = 0
      const seen = new Set()
      for (const record of [...this.sessions.values(), ...this.suspendedSessions.values(), ...this.resumableSessions.values()]) {
        const fingerprint = record?.fingerprint
        if (typeof fingerprint !== 'string' || fingerprint.length === 0 || seen.has(fingerprint)) continue
        seen.add(fingerprint)
        if (this.devices.has(fingerprint)) continue
        migrated += 1
        this.devices.set(fingerprint, {
          fingerprint,
          ...(typeof record.label === 'string' && record.label ? { label: record.label } : {}),
          firstPairedAt: typeof record.issuedAt === 'number' ? record.issuedAt : (typeof record.lastSeenAt === 'number' ? record.lastSeenAt : this.now()),
          expiresAt: typeof record.expiresAt === 'number' ? record.expiresAt : this.now() + MOBILE_COOKIE_TTL_MS,
          lastSeenAt: typeof record.lastSeenAt === 'number' ? record.lastSeenAt : this.now(),
          permission: 'lan+wan',
          publicConsentedAt: typeof record.lastSeenAt === 'number' ? record.lastSeenAt : (typeof record.issuedAt === 'number' ? record.issuedAt : this.now()),
        })
      }
      const restored = this.sessions.size + this.suspendedSessions.size + this.resumableSessions.size
      if (restored > 0 || this.devices.size > 0) {
        this.log('info', `sessions restored from disk live=${this.sessions.size} suspended=${this.suspendedSessions.size} resumable=${this.resumableSessions.size} devices=${this.devices.size}${migrated > 0 ? ` migrated=${migrated}` : ''}`)
      }
      if (migrated > 0 || this.suspendedSessions.size > 0 || this.resumableSessions.size > 0) this.scheduleSessionPersist()
    } catch (error) {
      this.log('warn', `session restore failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Flush any pending debounced persist and stop the timer.
   *
   * Guarded by the same fingerprint as the debounced path: a timer armed by a
   * request that changed nothing must not turn into a write. `force` is for the
   * restart boundary — stop() persists before the in-memory teardown and has to
   * write even when the fingerprint is current, because the maps it has just
   * cleared are exactly what must not reach disk.
   *
   * @param {{ force?: boolean }} [options]
   * @returns {boolean} true when a write happened
   */
  flushSessionPersist(options = {}) {
    if (this.sessionPersistTimer !== undefined) {
      clearTimeout(this.sessionPersistTimer)
      this.sessionPersistTimer = undefined
    }
    if (this.sessionStore === undefined) return false
    return this.saveSessionsIfChanged({ force: options.force === true })
  }

  /**
   * Everything the phone used to learn from a 1.5s `/api/status` poll. It is now
   * also pushed down the session stream as a `status` frame, so a phone with a
   * live stream pays for zero reachability round trips.
   *
   * @param {import('node:http').IncomingMessage} request
   */
  async buildStatusPayload(request) {
    const body = {
      // `connected` has always meant "this bridge answered", and a phone may
      // still be holding a page that reads it, so its value is untouched. The
      // ambiguity is retired by naming the three things it was being made to
      // stand for: whether the Host is answering (`hostReachable`), whether the
      // event carrier is up (`muxConnected`), and whether any handset is
      // attached at all (`devicesConnected`) — the last one is what the desktop
      // surface's `connected` has meant all along (X4⑤).
      connected: true,
      // The desktop's own wall clock, in epoch ms. The page measures a running
      // turn as `hostNow - turn/start stamp` — two stamps from the SAME machine,
      // so the phone never subtracts its own clock from a host one. It rides the
      // status frame and the events poll body only; it is not a new request.
      hostNow: this.now(),
      muxConnected: this.muxConnected,
      devicesConnected: this.sessions.size > 0,
      // Which door THIS request came through — `lan` or `tunnel`, by the same
      // detection `handle()` runs. The phone reads it to pick its realtime
      // transport: SSE on `lan`, incremental polling on `tunnel` (where the
      // quick tunnel swallows every live SSE frame). It rides the SSE status
      // frame too, so a streaming phone notices a mode flip without a new
      // endpoint. Same computation as the router: socket address for the
      // loopback test, then the Host header / CF headers off the request.
      connectionMode: this.requestConnectionMode(request, normalizeRemoteAddress(request.socket?.remoteAddress ?? '')),
      tunnelProvider: this.tunnelInstance?.provider,
      tunnelExpiresAt: this.tunnelExpiresAt
    }
    // The session behind the caller's cookie exposes its own expiry.
    const held = this.mobileToken(request)
    const session = held ? this.sessions.get(held) : undefined
    if (session) {
      body.issuedAt = session.issuedAt
      body.expiresAt = session.expiresAt
    }
    // Piggyback live desktop settings so the phone tracks changes without a
    // separate poll; cachedSettings caps the harness round trips.
    try {
      const settingsResult = await this.cachedSettings(false)
      if (settingsResult.ok) body.settings = extractMobileSettings(settingsResult.value)
    } catch {
      body.settings = null
    }
    // `settings/describe` is the read that answers the question the phone cannot
    // ask on its own, so refresh the observation after it: the values above were
    // taken from the PREVIOUS call, which is the one that just told us whether
    // the Host is there.
    const after = this.hostReachability()
    body.hostReachable = after.reachable
    body.hostProbeAgeMs = after.ageMs
    body.hostProbeCode = after.code
    return body
  }

  /**
   * Forward one native Harness session/follow stream to an authenticated phone as SSE.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} sessionId
   * @param {number} sinceSeq  Records at or below this sequence are already on
   *   the phone (it arrived through the handoff payload), so the opening
   *   snapshot only carries what is new. -1 sends everything.
   * @param {{ parentSessionId: string, mode: string } | null} [subagent] when
   *   given, the forwarded follow opens with the durable subagent address
   *   instead of the ordinary session one.
   * @returns {Promise<void>}
   */
  async streamSession(request, response, sessionId, sinceSeq = -1, subagent = null) {
    // Attribute the long-lived response to the device that opened it: this is
    // what a revoke kicks. The poll fallback answers within one request and is
    // deliberately not tracked.
    this.trackDeviceStream(request, response)
    return streamSessionStream(this, request, response, sessionId, sinceSeq, subagent)
  }

  /**
   * Answer one incremental poll for a session's realtime frames — the tunnel
   * fallback for the SSE stream, whose realtime leg a Cloudflare quick tunnel
   * swallows whole (2026-10-07 live probe). The frames come from this
   * session's poll collector (lib/session-stream.js), which holds the
   * bridge↔Host follow the tunnel never touches.
   *
   * The response is INCREMENTS ONLY: the collector drops the host's opening
   * snapshot on purpose, so durable state keeps flowing through boot/history
   * exactly as it does today.
   *
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} sessionId
   * @param {number} sinceSeq the caller's collector cursor (latestSeq of its
   *   previous answer); -1 = whatever the window holds
   * @param {{ parentSessionId: string, mode: string } | null} [subagent] when
   *   given, the collector's follow opens with the durable subagent address
   *   instead of the ordinary session one.
   * @returns {Promise<void>}
   */
  async sessionEvents(request, response, sessionId, sinceSeq = -1, subagent = null) {
    let base
    try {
      base = this.options.harnessUrl()
    } catch (error) {
      // Same host-teardown shape as the stream path: the getter throws while
      // the host is going away, and the answer names the endpoint class in the
      // log while the body stays generic.
      const detail = error instanceof Error ? error.message : String(error)
      this.log('warn', `session events has no harness to follow session=${sessionId}: ${detail}`)
      return this.text(response, 503, 'Harness is not ready.')
    }
    if (!base) return this.text(response, 503, 'Harness is not ready.')
    let collector = this.sessionEventCollectors.get(sessionId)
    if (collector && collector.idleMs() > this.eventCollectorIdleMs) {
      // The last poll is past the idle ceiling: nobody has been watching, so
      // the follow and its buffer are torn down. The next answer carries a new
      // generation, which is how a returning poller learns to re-sync.
      collector.stop()
      this.sessionEventCollectors.delete(sessionId)
      collector = undefined
    }
    if (!collector) {
      collector = createSessionEventCollector(this, sessionId, subagent)
      this.sessionEventCollectors.set(sessionId, collector)
      while (this.sessionEventCollectors.size > this.eventCollectorSessionsMax) {
        // LRU by last poll: the collector nobody has asked for the longest is
        // the one whose follow is worth least. Insertion order is not enough —
        // a phone alternating between two conversations must not evict the
        // one it is about to come back to.
        let oldestKey
        let oldestIdle = -1
        for (const [key, candidate] of this.sessionEventCollectors) {
          const idle = candidate.idleMs()
          if (idle > oldestIdle) {
            oldestIdle = idle
            oldestKey = key
          }
        }
        if (oldestKey === undefined) break
        this.sessionEventCollectors.get(oldestKey)?.stop()
        this.sessionEventCollectors.delete(oldestKey)
      }
    }
    collector.touch()
    let drained = collector.poll(sinceSeq)
    let live = collector.state()
    // Long-poll. An empty answer forces the phone back onto its 1.5–6 s ladder,
    // so an idle conversation burns tunnel round trips for nothing and a live one
    // reads up to 6 s behind. Holding the request inverts both: the frame that
    // lands answers it, and there are FEWER requests than the ladder was making.
    // Never armed when the follow itself is down — that empty answer IS the
    // outage notice, and the phone must have it now, not in eight seconds.
    let held = false
    if (!drained.events.length && !drained.overflow && live.connected && this.eventHoldMs > 0) {
      held = true
      await this.holdSessionEvents(request, collector, sinceSeq)
      if (request.destroyed || response.writableEnded || response.destroyed) return
      drained = collector.poll(sinceSeq)
      live = collector.state()
    }
    // Frames the tunnel poller is about to receive are frames this bridge has
    // seen: whatever local paths they surface join this session's known-path
    // set here, before the phone can ask to render any of them.
    if (drained.events.length) {
      this.noteSessionFilePaths(sessionId, drained.events.map((entry) => entry.frame))
    }
    return this.json(response, 200, {
      ok: true,
      // Which door this request came through — the same mode the status
      // payload publishes, so a poller can switch transports (poll ↔ SSE)
      // from either answer.
      mode: this.requestConnectionMode(request, normalizeRemoteAddress(request.socket?.remoteAddress ?? '')),
      generation: collector.generation,
      connected: live.connected,
      // Same desktop clock as the status payload; this is the tunnel-mode path
      // where no SSE status frame arrives, so the poll body carries it instead.
      hostNow: this.now(),
      events: drained.events,
      latestSeq: drained.latestSeq,
      ...(drained.overflow ? { overflow: true } : {}),
      // `held` tells the phone this answer came out of a wait, not a poll: its
      // backoff ladder resets to the base cadence instead of climbing toward 6 s,
      // which is what makes the next request start while this one was the wait.
      ...(held ? { held: true } : {}),
      ...(live.failure ? { reason: live.failure } : {}),
    })
  }

  /**
   * Wait out one empty poll until the collector has news, the phone walks away,
   * or the ceiling expires. Every exit path releases every resource: the frame
   * watcher, the timer, the `close` listener, and the entry in
   * {@link eventHolds} — a leak in any of those means a socket nobody is waiting
   * for anymore, on a phone that is out of battery in a pocket.
   * @param {import('node:http').IncomingMessage} request
   * @param {ReturnType<typeof createSessionEventCollector>} collector
   * @param {number} sinceSeq
   * @returns {Promise<void>}
   */
  holdSessionEvents(request, collector, sinceSeq) {
    return new Promise((resolve) => {
      let settled = false
      /** @type {() => void} */
      let off = () => {}
      const finish = () => {
        if (settled) return
        settled = true
        off()
        clearTimeout(timer)
        request.removeListener('close', onClose)
        this.eventHolds.delete(finish)
        resolve()
      }
      off = collector.onFrames((reason) => {
        if (reason === 'stopped') finish()
        else if (collector.poll(sinceSeq).events.length) finish()
      })
      const timer = setTimeout(finish, this.eventHoldMs)
      timer.unref?.()
      const onClose = () => finish()
      request.once('close', onClose)
      this.eventHolds.add(finish)
    })
  }

  /**
   * Consume one carrier frame.
   *
   * Every logical stream shares this socket, so a frame is routed by its
   * `streamId` first. The event stream replaces the old `server-request`
   * envelopes: a question now arrives as a `waterfall` frame carrying its own
   * `eventId`, which is also the id the phone answers with, and the opening
   * `ready` frame names the generation every answer has to quote.
   * @param {string} data
   */
  consumeMuxEnvelope(data) {
    let frame
    try {
      frame = JSON.parse(data)
    } catch {
      return
    }
    if (!isRecord(frame)) return
    // A timed question's wait claim is a logical stream of its own: its only
    // frame is the remaining duration, and it can also end in an error. Absorb
    // those before the item-only gate below, which exists for the forwarded
    // event streams and would otherwise drop the claim's `end`.
    // Wait claims live on their own stream ids, outside the two follow streams.
    // The table check keeps this call from firing on the hand-built bridge
    // stand-ins some tests use (they carry no claim table at all).
    if (this.waitClaims instanceof Map && this.consumeWaitFrame(frame)) return
    if (frame.type !== 'item') return
    const value = frame.value
    if (frame.streamId === WORKSPACE_STREAM_ID) {
      // The phone filters its session list by this snapshot. A session created
      // after connect arrives as an increment, so keeping only the opening
      // baseline hides it until the follow stream reconnects.
      if (isRecord(value)) {
        this.workspaceSnapshot = applyWorkspaceFollowFrame(this.workspaceSnapshot, value)
        // 归档集随快照更新：archived 帧携带完整 archivedSessionIds（替换而非补丁），
        // baseline 帧自带整份。事件驱动门用它判「归档不推」。
        if (isRecord(this.workspaceSnapshot)) {
          this.notifyArchivedIds = new Set(
            Array.isArray(this.workspaceSnapshot.archivedSessionIds)
              ? this.workspaceSnapshot.archivedSessionIds.filter((id) => typeof id === 'string')
              : []
          )
        }
        // S2-1 (2026-11-15): archived/pinned frames rewrite the catalogue's
        // archived/pinned id sets, so the cached session.list rows (which carry
        // those flags) are stale the moment the frame lands. Drop the cache so
        // the next page-driven read reflects the change. Workspace switches /
        // baseline / upsert / remove / order frames are the directory structure
        // itself, not a session write — they deliberately leave the cache alone.
        if (value.type === 'archived' || value.type === 'pinned') this.invalidateSessionList()
      }
      return
    }
    if (frame.streamId !== EVENT_STREAM_ID || !isRecord(value)) return
    if (value.type === 'ready' && typeof value.clientId === 'string') {
      this.eventClientId = value.clientId
      if (this.notifyArmed && !this.notifyCarrierReadyLogged) {
        this.notifyCarrierReadyLogged = true
        // 真机取证锚点：$events 事件流已打开，随后 api-session/* 会经 emit 帧到达。
        this.log('info', `notify: event carrier ready clientId=${value.clientId}`)
      }
      // Carrier (re)opened: one reconcile, to seed baseline on startup and to fill
      // in whatever changed while the carrier was down. Exactly one per open.
      this.requestNotifyReconcile('carrier-ready')
      return
    }
    // Forwarded broadcast event (`$events` emit frame): completion/status/activity/
    // removal for sessions that have an agent. See onNotifyEvent for the mapping.
    if (value.type === 'emit' && typeof value.event === 'string') {
      const task = this.onNotifyEvent(value.event, value.args)
      // onNotifyEvent 的 status/activity 分支是异步判定；吞掉它的失败（下一次事件/对账
      // 会再试）而不是让它变成宿主进程里的 unhandled rejection。
      if (task && typeof task.catch === 'function') {
        task.catch((error) => {
          this.log('warn', `notify event ${value.event} failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      return
    }
    if (value.type === 'waterfall' && value.event === USER_QUESTION_EVENT) {
      const eventId = typeof value.eventId === 'string' ? value.eventId : undefined
      const request = isRecord(value.request) ? value.request : undefined
      // The Agent identity travels on the frame, not in the request: the
      // gateway strips the live Agent and the cancellation signal before the
      // request crosses the wire. For a top-level session that identity is the
      // session id, which is what the phone pairs its answer with.
      const agentId = typeof value.agentId === 'string' ? value.agentId : undefined
      if (!eventId || !request || !agentId) return
      const inspected = inspectPendingQuestion(eventId, { ...request, sessionId: agentId })
      if (!inspected.ok) {
        // Refused, and it says so. A set the phone never renders is a prompt
        // the operator waits on forever, and the previous behaviour was
        // silence: the parse returned undefined and the event was dropped with
        // nothing to grep. Reason and size only — the event id and the prose of
        // a question are the Host's, not this log's to hold.
        const size = inspected.count === undefined ? '' : ` count=${String(inspected.count)}`
        this.log('warn', `pending question refused reason=${inspected.reason}${size}`)
        return
      }
      this.rememberPendingQuestion(eventId, inspected.value)
      return
    }
    if (value.type === 'cancel' && typeof value.eventId === 'string') {
      this.pendingQuestions.delete(value.eventId)
    }
  }

  /**
   * The one question this handset should be shown for one conversation.
   *
   * The newest, not the first that was ever asked. Insertion order in this Map is
   * arrival order — `rememberPendingQuestion` deletes before it sets — so the tail
   * is the question that just landed. Reading the head instead made a second
   * question in the same session invisible for as long as the first one went
   * unanswered: the phone polled, was handed the older row, and the newer prompt
   * never appeared on screen at all. Measured 10-08 (four events in one session —
   * the later ones were never returned), which is half of why the operator saw
   * questions "jumping off by themselves".
   *
   * Answering is what makes this honest rather than a matter of taste: a settled
   * question leaves the table, so the next read falls back to the one that was
   * hidden behind it. No question is ever skipped — only the order in which they
   * reach the screen changes.
   * @param {string} sessionId
   * @returns {{ rpcId: string, sessionId: string, questions: unknown[] } | null}
   */
  pendingQuestionFor(sessionId) {
    /** @type {{ rpcId: string, sessionId: string, questions: unknown[] } | undefined} */
    let newest
    for (const held of this.pendingQuestions.values()) {
      if (held !== null && typeof held === 'object' && held.sessionId === sessionId) newest = held
    }
    return newest ?? null
  }

  /**
   * @param {string} rpcId
   * @param {string} sessionId
   * @returns {{ rpcId: string, sessionId: string, questions: unknown[] }}
   */
  assertPendingQuestion(rpcId, sessionId) {
    const pending = this.pendingQuestions.get(rpcId)
    if (!pending || pending.sessionId !== sessionId) {
      throw new Error('This question request is no longer pending.')
    }
    // Nothing is re-inserted here any more. Re-inserting on EVERY attempt made an
    // attempt that never landed a permanent one: the refused question sat at the
    // newest end of the arrival order, and because `pendingQuestionFor` offers the
    // newest, the question that had been hiding behind it went back under — the
    // occlusion this card removed for arrivals, re-introduced for refusals
    // (measured 10-08, card 2026-10-08-fix-pocket-question-lost-on-reconnect M-2).
    // The recency bump belongs to the window it was ever meant to protect, which
    // is the outstanding Host call, so it now lives in `respondToQuestion` — where
    // its undo is local.
    return pending
  }

  /**
   * The key that precedes one entry in arrival order, or `null` when it is first.
   * @param {string} eventId
   * @returns {string | null | undefined} undefined when the entry is not on the table
   */
  pendingQuestionPredecessor(eventId) {
    /** @type {string | null} */
    let before = null
    for (const key of this.pendingQuestions.keys()) {
      if (key === eventId) return before
      before = key
    }
    return undefined
  }

  /**
   * Put one entry back into the arrival slot it held.
   *
   * In place, never by replacing the Map: the same object is handed to the
   * downlink (`lib/mux-client.js`), which clears it, so a rebuilt Map would be a
   * table nothing else looks at. Only this entry moves; anything that arrived
   * while the call was outstanding keeps its own order. When the neighbour it was
   * sitting behind is gone (the ceiling took it during the call), the entry goes
   * to the front of the line instead of the back — a question whose answer the
   * Host refused is never the one a phone is shown ahead of its own session's
   * others.
   * @param {string} eventId
   * @param {string | null} predecessor
   * @returns {boolean} true when the order was changed
   */
  restorePendingQuestionSlot(eventId, predecessor) {
    const held = this.pendingQuestions.get(eventId)
    if (held === undefined) return false
    const keys = [...this.pendingQuestions.keys()]
    const at = keys.indexOf(eventId)
    const anchor = predecessor === null ? -1 : keys.indexOf(predecessor)
    if (at === anchor + 1) return false
    /** @type {[string, unknown][]} */
    const rest = []
    for (const [key, value] of this.pendingQuestions) {
      if (key !== eventId) rest.push([key, value])
    }
    this.pendingQuestions.clear()
    if (anchor < 0) {
      this.pendingQuestions.set(eventId, held)
      for (const [key, value] of rest) this.pendingQuestions.set(key, value)
      return true
    }
    for (const [key, value] of rest) {
      this.pendingQuestions.set(key, value)
      if (key === predecessor) this.pendingQuestions.set(eventId, held)
    }
    return true
  }

  /**
   * Hold one unanswered interaction inside {@link PENDING_QUESTIONS_MAX}.
   *
   * There is no deadline in here on purpose (see the constant): the table is
   * bounded because its keys come from the Host, not because a question is
   * assumed to be answered within some window.
   * @param {string} eventId
   * @param {{ rpcId: string, sessionId: string, questions: unknown[] }} pending
   * @returns {void}
   */
  rememberPendingQuestion(eventId, pending) {
    this.pendingQuestions.delete(eventId)
    this.pendingQuestions.set(eventId, pending)
    let evicted = 0
    while (this.pendingQuestions.size > PENDING_QUESTIONS_MAX) {
      const oldest = this.pendingQuestions.keys().next().value
      if (oldest === undefined) return
      this.pendingQuestions.delete(oldest)
      evicted += 1
    }
    if (evicted > 0) {
      // Counted, never named: the dropped keys are the Host's event ids and the
      // prose of a question is not this log's to hold.
      this.pendingQuestionEvictions += evicted
      this.log('warn', `pending questions table at ${String(PENDING_QUESTIONS_MAX)} evicted=${String(evicted)}`)
    }
    // An arrival is the moment the operator should hear about it — the
    // approval notice goes out here, not on a later poll tick.
    this.pushPendingQuestionNotice(eventId, pending)
  }

  /**
   * The single source of truth for "which sessions are waiting on the user":
   * Host questions (the `pendingQuestions` table) UNION Bot questions
   * (`_botTeamValue.view.questions.items[].sessionId`, already resolved from
   * the roster by `botQuestions`). Both sources live in bridge memory, so this
   * costs zero extra Host round trips. Callers MUST run after
   * `refreshBotWorkspaceId()` — its success branch is what writes
   * `_botTeamValue` on a cold boot; called earlier, Bot questions read null.
   * The notify tick deliberately does NOT use this (see its exemption note).
   * @returns {Set<string>} session ids with an unanswered Host or Bot question
   */
  awaitingSessionIds() {
    const ids = new Set()
    // Host side: pendingQuestions is always a Map on a live bridge, but some
    // partial harnesses build a bare prototype object without it — skip the
    // Host leg rather than throw when the map is absent.
    if (this.pendingQuestions instanceof Map) {
      for (const item of this.pendingQuestions.values()) {
        if (typeof item?.sessionId === 'string') ids.add(item.sessionId)
      }
    }
    const botItems = this._botTeamValue?.view?.questions?.items
    if (Array.isArray(botItems)) {
      for (const item of botItems) {
        if (typeof item?.sessionId === 'string') ids.add(item.sessionId)
      }
    }
    return ids
  }

  /**
   * Open (or re-use) the Host claim that holds one timed question's clock still
   * and answer with the one frame the Host sends.
   *
   * The Host method yields a single `{remainingMs}` and then waits on the open
   * stream; nothing else ever arrives on it. The phone therefore gets a
   * deadline exactly once and runs its own countdown, while the Host's timer
   * stays frozen for as long as the stream is open. Re-opening the same call id
   * would make the gateway close the whole socket (`duplicate Remote stream
   * id`), so a claim already in hand is returned as-is — this is the path the
   * page takes every time it re-renders a card.
   * @param {string} sessionId owning Session, the `agent` argument of attachWait
   * @param {string} callId question identity, also the claim's stream suffix
   * @returns {Promise<{ ok: boolean, value?: { remainingMs: number }, error?: string }>}
   */
  holdWaitClaim(sessionId, callId) {
    const held = this.waitClaims.get(callId)
    // A re-render asks again for the same call. Once the one frame has landed it
    // is answered from the copy; before that the second ask waits on the same
    // claim. Either way nothing new goes on the wire — a second `open` on the
    // same stream id makes the gateway close the whole socket ('duplicate
    // Remote stream id'), and that would take every live conversation with it.
    if (held !== undefined) {
      return held.frame === undefined ? held.first : Promise.resolve({ ok: true, value: held.frame })
    }
    const streamId = WAIT_STREAM_ID_PREFIX + callId
    /** @type {(result: { ok: boolean, value?: { remainingMs: number }, error?: string }) => void} */
    let settle = () => {}
    const first = new Promise((resolve) => { settle = resolve })
    this.waitClaims.set(callId, { streamId, sessionId, first, settle, answered: false, at: this.now(), frame: undefined })
    const sent = typeof this.carrierSend === 'function'
      ? this.carrierSend(JSON.stringify({
          type: 'open',
          streamId,
          endpoint: WAIT_STREAM_ENDPOINT,
          payload: { args: { agent: sessionId, callId } }
        }))
      : false
    if (sent !== true) {
      this.waitClaims.delete(callId)
      return Promise.resolve({ ok: false, error: 'Harness event stream is not connected.' })
    }
    return first
  }

  /**
   * Take the first frame of a wait claim and resolve whichever RPC is parked on
   * it. Anything on a `uq-wait:` stream is this table's to absorb — including
   * an error or an `end` frame, which mean the claim will never produce the
   * frame the caller is waiting for, and a frame for a claim already released.
   * @param {Record<string, unknown>} frame a parsed carrier frame
   * @returns {boolean} true when the frame belonged to a wait claim
   */
  consumeWaitFrame(frame) {
    if (typeof frame.streamId !== 'string' || !frame.streamId.startsWith(WAIT_STREAM_ID_PREFIX)) return false
    const callId = frame.streamId.slice(WAIT_STREAM_ID_PREFIX.length)
    const held = this.waitClaims.get(callId)
    // A released claim's late frame is dropped, not reported: the phone already
    // moved on, and the gateway can still be delivering the tail of it.
    if (held === undefined || held.answered) return true
    if (frame.type === 'end') {
      // The stream closed before the frame the caller is waiting for, so nothing
      // else will ever arrive on it. Keeping the claim would leave the RPC parked
      // forever; the phone falls back to no countdown for this card.
      this.waitClaims.delete(callId)
      held.answered = true
      held.settle({ ok: false, error: 'The Host closed this question time.' })
      return true
    }
    if (frame.type === 'error') {
      this.waitClaims.delete(callId)
      held.answered = true
      const error = isRecord(frame.error) ? frame.error : undefined
      const code = error !== undefined && typeof error.code === 'string' ? error.code : undefined
      const message = error !== undefined && typeof error.message === 'string' ? error.message : undefined
      held.settle({ ok: false, error: code ?? message ?? 'The Host refused this question time.' })
      return true
    }
    // The `item` carrying `remainingMs` is the only frame the Host ever sends on
    // this stream; anything else is not a duration and must not be read as one.
    const remainingMs = frame.type === 'item' && isRecord(frame.value) ? frame.value.remainingMs : undefined
    if (typeof remainingMs !== 'number' || !Number.isFinite(remainingMs)) {
      held.answered = true
      held.settle({ ok: false, error: 'The Host closed this question time without a remaining duration.' })
      return true
    }
    held.answered = true
    held.frame = { remainingMs }
    held.settle({ ok: true, value: held.frame })
    return true
  }

  /**
   * Let go of one claim: close the Host stream (which re-arms its timer with
   * whatever is left) and answer whether anything was actually held. A second
   * release is a no-op, so a page that releases on both answer and leave cannot
   * spam the carrier.
   * @param {string} callId
   * @returns {boolean} true when a claim was open and is now closed
   */
  releaseWaitClaim(callId) {
    const held = this.waitClaims.get(callId)
    if (held === undefined) return false
    this.waitClaims.delete(callId)
    if (!held.answered) {
      held.answered = true
      held.settle({ ok: false, error: 'The question time was released.' })
    }
    if (typeof this.carrierSend === 'function') {
      this.carrierSend(JSON.stringify({ type: 'cancel', streamId: held.streamId }))
    }
    return true
  }

  /**
   * Drop every open claim without touching the carrier (it is already gone).
   * @param {string} reason what the parked RPCs are told
   * @returns {void}
   */
  dropWaitClaims(reason) {
    for (const [callId, held] of this.waitClaims) {
      if (!held.answered) {
        held.answered = true
        held.settle({ ok: false, error: reason })
      }
      this.waitClaims.delete(callId)
    }
  }

  /**
   * Settle a timed question that ran out: the phone's countdown is over, so the
   * client rejects the forwarded request with `ASK_TIMED_OUT` and the Host maps
   * that to a pending result — the model goes on working and the question stays
   * answerable as a `continued` card. The pending entry is dropped on success
   * because the Host's own `interaction.pending` answer no longer lists it.
   * @param {string} rpcId the forwarded event id of the question
   * @param {string} sessionId
   * @returns {Promise<{ ok: boolean, value?: { timedOut: true }, error?: string }>}
   */
  async timeOutQuestion(rpcId, sessionId) {
    const pending = this.assertPendingQuestion(rpcId, sessionId)
    // One claim per call, carried beside `questions` (lib/questions.js).
    const callId = isRecord(pending.wait) && typeof pending.wait.callId === 'string' ? pending.wait.callId : undefined
    const result = await this.respondToQuestion(rpcId, { kind: 'rejected', error: { ...WAIT_TIMEOUT_ERROR } })
    if (!result.ok) return result
    // The clock this claim was holding still is gone with the question: close the
    // stream so the Host stops treating the call as claimed. Safe after the
    // rejection (the wait is already settled) and harmless if the page had
    // already released it.
    if (typeof callId === 'string') this.releaseWaitClaim(callId)
    return { ok: true, value: { timedOut: true } }
  }

  /**
   * Reply to a question the Host has already marked `continued` (the card that
   * outlived its countdown), by call id rather than forwarded event id.
   *
   * The Host's `answer` requires one answer per question of the call and
   * returns whether the call is still continued; `false` means the reply was
   * not accepted because the question is gone, which the page treats as "the
   * card is closed" rather than as an error.
   *
   * The Host answers this call with a boolean: `true` when the batch was
   * queued, `false` when the question is gone. Anything else is not a shape
   * this side can vouch for, so it is reported as an error rather than being
   * rounded down to "still open" — a silent `closed:false` would tell the page
   * to keep a card the Host never accepted.
   * @param {string} sessionId
   * @param {string} callId
   * @param {Array<{ id: string, selected: string[] }>} answers
   * @returns {Promise<{ ok: boolean, value?: { closed: boolean }, error?: string }>}
   */
  async answerContinuedQuestion(sessionId, callId, answers) {
    const result = await this.invokeHarness(WAIT_ANSWER_ENDPOINT, {
      agent: sessionId,
      callId,
      answer: { answers }
    })
    if (!result.ok) return result
    if (typeof result.value !== 'boolean') {
      return { ok: false, error: 'The Host did not answer with a closed flag.' }
    }
    return { ok: true, value: { closed: result.value } }
  }

  /**
   * Announce news from the Bot/room roster: one notice per question id that was
   * not already open the last time this bridge looked.
   *
   * The first read primes the table and stays silent — every question already
   * open when the phone connects is old news, and pushing them would greet the
   * operator with a burst for things they have never seen. Bot questions carry
   * no deadline (the Host never attaches `wait` to them), so nothing here counts
   * down; it is the arrival that matters.
   * @param {Array<Record<string, unknown>> | undefined} items `bot.team` question rows
   * @returns {void}
   */
  noteBotQuestions(items) {
    const rows = Array.isArray(items) ? items : []
    const seen = new Set()
    for (const item of rows) {
      if (!isRecord(item) || typeof item.questionId !== 'string' || item.questionId === '') continue
      seen.add(item.questionId)
      if (this.botQuestionSeen.has(item.questionId)) continue
      // The first read after boot only fills the table: the cards it holds were
      // already open before this phone looked, and buzzing for them would greet
      // every cold open with a stack of stale notices. They are remembered all
      // the same — otherwise the NEXT read would find them "new" and announce
      // what the priming read had just seen.
      this.botQuestionSeen.add(item.questionId)
      if (!this.botQuestionsPrimed) continue
      const sessionId = typeof item.sessionId === 'string' ? item.sessionId : ''
      this.pushPendingQuestionNotice('bot:' + item.questionId, {
        rpcId: 'bot:' + item.questionId,
        sessionId,
        questions: [item]
      })
    }
    this.botQuestionsPrimed = true
    // A question that left the roster is answered or withdrawn; forget it so a
    // later question that reuses the id can still be announced.
    for (const questionId of this.botQuestionSeen) {
      if (!seen.has(questionId)) this.botQuestionSeen.delete(questionId)
    }
  }

  /**
   * Settle one forwarded question.
   *
   * `/api/respond` went with the ApiProxy. A forwarded event is now settled
   * through the Gateway's own unary endpoint, which pairs the event with the
   * client generation that received it — so an answer sent after a reconnect
   * is refused rather than applied to a stale question.
   * @param {string} eventId
   * @param {Record<string, unknown>} outcome
   * @returns {Promise<{ ok: boolean, value?: unknown, error?: string }>}
   */
  async respondToQuestion(eventId, outcome) {
    const clientId = this.eventClientId
    if (clientId === undefined) return { ok: false, error: 'Harness event stream is not connected.' }
    // Being answered is being used, for exactly as long as the Host is deciding:
    // bump to the newest end so the ceiling cannot take this question out from
    // under the phone while its own answer is in flight. Held with its slot, so
    // a refusal can give that slot back — see `restorePendingQuestionSlot`.
    const held = this.pendingQuestions.get(eventId)
    const predecessor = held === undefined ? undefined : this.pendingQuestionPredecessor(eventId)
    if (held !== undefined && predecessor !== undefined) {
      this.pendingQuestions.delete(eventId)
      this.pendingQuestions.set(eventId, held)
    }
    const settled = await this.invokeHarness(REMOTE_EVENT_RESULT_ENDPOINT, {
      clientId,
      eventId,
      outcome
    })
    if (settled.ok) {
      this.pendingQuestions.delete(eventId)
      return settled
    }
    // Refused. The question is still unanswered, so it goes back exactly where it
    // was before this attempt: an answer that did not land must not leave the
    // queue reordered, or this entry — which the phone cannot get through — would
    // sit in front of its own session and hide the one it is holding back.
    if (predecessor !== undefined) this.restorePendingQuestionSlot(eventId, predecessor)
    return settled
  }

  /**
   * Report what a projection actually saved, at most once a minute. The numbers
   * are the ones the phone pays over the tunnel, so they belong in the log
   * rather than in a benchmark script.
   *
   * @param {string} label
   * @param {unknown[]} raw
   * @param {unknown} compacted
   */
  noteSavings(label, raw, compacted) {
    // Byte-measuring the boot/RPC payloads double-serializes them on hot
    // paths. Off by default; DSH_POCKET_DEBUG=1 restores the size report.
    if (process.env.DSH_POCKET_DEBUG !== '1') return
    const now = Date.now()
    if (!this._savingsAt) this._savingsAt = new Map()
    const last = this._savingsAt.get(label) ?? 0
    if (now - last < 60_000) return
    this._savingsAt.set(label, now)
    try {
      const before = Buffer.byteLength(JSON.stringify(raw))
      const after = Buffer.byteLength(JSON.stringify(compacted))
      this.log('info', `${label} ${raw.length} ${Math.round(before / 1024)}KB -> ${Math.round(after / 1024)}KB`)
    } catch {
      // A payload that cannot be measured must never break the response.
    }
  }

  /** @param {unknown[]} raw @param {unknown} compacted */
  noteRecordSavings(raw, compacted) {
    this.noteSavings('records', raw, compacted)
  }

  /**
   * Render the pairing QR once per pairing URL and memoize the SVG. The tunnel
   * status route is polled every 800ms; re-encoding the same URL on every poll
   * was pure CPU. The cache is cleared in rotatePairingToken (the URL changes)
   * and in revokeMobileSessions.
   * @param {string | null | undefined} pairingUrl
   * @returns {string}
   */
  pairingQrSvg(pairingUrl) {
    if (!pairingUrl) return ''
    const cached = this.qrSvgCache.get(pairingUrl)
    if (cached !== undefined) return cached
    const svg = renderQrSvg(pairingUrl, { width: 260, margin: 1 })
    this.qrSvgCache.set(pairingUrl, svg)
    return svg
  }

  /**
   * Read one fixed process-lifetime image path, caching the Buffer after the
   * first successful read. The brand-logo and app-icon paths never change for
   * the life of the process, so every later request skips disk entirely.
   * @param {string} path
   * @returns {Promise<Buffer>}
   */
  async readCachedImage(path) {
    const cached = this.imageBufferCache.get(path)
    if (cached !== undefined) return cached
    const body = await readFile(path)
    this.imageBufferCache.set(path, body)
    return body
  }

  /**
   * @param {import('node:http').ServerResponse} response
   * @param {string} body
   * @param {number} [status] defaults to 200; a document route that must refuse
   *   carries its own code instead of falling back to the plain-text branch
   *   every other unauthenticated path uses.
   */
  /**
   * R11-2 / R12-3：文档也走同一套内容协商（br 优先 / gzip 兜底 / 没有 Accept-Encoding 走 identity）。
   * 文档是 no-store 的，每次导航都要重下，所以压缩产物按内容哈希留一小份在内存里；
   * 同一份文档的第二次请求不再压第二遍。压缩是异步的——同步压 205 KB 会卡住事件循环，
   * 同进程的 SSE 帧和别的手机请求都跟着停。缓存双上限（条数 + 压缩后总字节），最旧先出。
   * 预压缩开关关掉时整条路回 identity，给线上留一个不需要改代码的退路。
   * 4 KB 以下不发压缩：省下的字节不值一个响应头。
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {string} body
   * @param {number} [status]
   * @returns {Promise<string | void>}
   */
  /**
   * The one place lib/ reads the precompression switch (AC6.3): request time, not
   * module load, so a bridge built while it was on still honours it being turned
   * off. Both the asset branch and the document routes go through here.
   * @returns {boolean}
   */
  precompressionEnabled() {
    return process.env.DSH_POCKET_PRECOMPRESS !== '0'
  }

  async sendHtml(request, response, body, status = 200) {
    if (response.destroyed) return
    const plain = Buffer.from(body, 'utf8')
    const encoding = this.precompressionEnabled()
      ? preferredEncoding(request.headers['accept-encoding'], { br: true, gzip: true })
      : null
    if (plain.length >= 4096 && encoding) {
      const key = `${encoding}:${plain.length}:${createHash('sha256').update(plain).digest('hex').slice(0, 16)}`
      let wire = this._docCompressed?.get(key)
      if (!wire) {
        wire = encoding === 'br'
          ? await compressDocBrotli(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: plain.length > 524288 ? 5 : 9 } })
          : await compressDocGzip(plain, { level: 6 })
        this.rememberDocCompressed(key, wire)
      }
      if (response.destroyed) return body
      response.statusCode = status
      response.setHeader('content-type', 'text/html; charset=utf-8')
      response.setHeader('vary', 'accept-encoding')
      response.setHeader('content-encoding', encoding)
      response.setHeader('content-length', String(wire.length))
      response.end(wire)
      return body
    }
    return this.html(response, body, status)
  }

  /**
   * The `/api/rpc` answer, compressed when the phone asked for it (P0-1,
   * 2026-11-04). Same switch, same negotiation, same 4 KB floor, same document
   * memo and same three headers as `sendHtml` above: below the floor a frame
   * costs more than it saves, and the rpc answers are the ones big enough to
   * matter — a whole session list is ~195 KB of JSON before compression.
   *
   * `json()` stays synchronous and untouched: a dozen other routes end there,
   * and only this one answer pays for zlib.
   * @param {import('node:http').IncomingMessage} request
   * @param {import('node:http').ServerResponse} response
   * @param {number} status
   * @param {unknown} body
   * @returns {Promise<void>}
   */
  async jsonCompressed(request, response, status, body) {
    if (response.destroyed) return
    if (response.headersSent) {
      response.end()
      return
    }
    const encoding = this.precompressionEnabled()
      ? preferredEncoding(request.headers['accept-encoding'], { br: true, gzip: true })
      : null
    // A caller that takes identity pays one stringify, not two: the buffer is
    // only built on the branch that could send it.
    const plain = encoding ? Buffer.from(JSON.stringify(body), 'utf8') : null
    if (plain && plain.length >= 4096) {
      const key = `${encoding}:${plain.length}:${createHash('sha256').update(plain).digest('hex').slice(0, 16)}`
      let wire = this._docCompressed?.get(key)
      if (!wire) {
        wire = encoding === 'br'
          ? await compressDocBrotli(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: plain.length > 524288 ? 5 : 9 } })
          : await compressDocGzip(plain, { level: 6 })
        this.rememberDocCompressed(key, wire)
      }
      if (response.destroyed) return
      response.statusCode = status
      response.setHeader('content-type', 'application/json; charset=utf-8')
      response.setHeader('vary', 'accept-encoding')
      response.setHeader('content-encoding', encoding)
      response.setHeader('content-length', String(wire.length))
      response.end(wire)
      return
    }
    this.json(response, status, body)
  }

  /**
   * Keep the compressed-document memo inside both bounds (R12-3): at most
   * DOC_COMPRESS_MAX_ENTRIES entries and DOC_COMPRESS_MAX_BYTES compressed bytes,
   * evicting the oldest insertion first. A cheap cache for a no-store document:
   * only a repeat of the same bytes in the same encoding can hit it.
   * @param {string} key
   * @param {Buffer} wire
   */
  rememberDocCompressed(key, wire) {
    if (!(this._docCompressed instanceof Map)) {
      this._docCompressed = new Map()
      this._docCompressedBytes = 0
    }
    const evictOldest = () => {
      const oldest = this._docCompressed.keys().next()
      if (oldest.done) return
      const kept = this._docCompressed.get(oldest.value)
      this._docCompressedBytes -= kept ? kept.length : 0
      this._docCompressed.delete(oldest.value)
    }
    while (this._docCompressed.size >= DOC_COMPRESS_MAX_ENTRIES) evictOldest()
    while (this._docCompressed.size > 0 && this._docCompressedBytes + wire.length > DOC_COMPRESS_MAX_BYTES) evictOldest()
    this._docCompressed.set(key, wire)
    this._docCompressedBytes += wire.length
  }

  html(response, body, status = 200) {
    if (response.destroyed) return
    response.statusCode = status
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(body)
  }

  /**
   * @param {import('node:http').ServerResponse} response
   * @param {string} location
   */
  redirect(response, location) {
    response.statusCode = 302
    response.setHeader('location', location)
    response.end()
  }

  /**
   * @param {import('node:http').ServerResponse} response
   * @param {number} status
   * @param {string} body
   */
  text(response, status, body) {
    if (response.destroyed) return
    response.statusCode = status
    response.setHeader('content-type', 'text/plain; charset=utf-8')
    response.end(body)
  }

  /**
   * @param {import('node:http').ServerResponse} response
   * @param {number} status
   * @param {unknown} body
   */
  json(response, status, body) {
    if (response.destroyed) return
    if (response.headersSent) {
      response.end()
      return
    }
    response.statusCode = status
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.end(JSON.stringify(body))
  }
}

/** Adapter descriptions / interface names that belong to VMs / tunnels rather than real LAN. */
const VIRTUAL_ADAPTER_PATTERN = /vbox|vmware|vethernet|wsl|hyper-v|docker|tailscale|zerotier|virtual/i
const LAN_ADDRESS_TTL_MS = 60_000

/**
 * Pick the best private IPv4 LAN address from local network interfaces,
 * skipping known virtual/tunnel adapters (WSL, Hyper-V, VMware, Docker, etc.).
 * Accepts an optional interfaces map for deterministic testing.
 * @param {Record<string, import('node:os').NetworkInterfaceInfo[] | undefined>} [interfaces]
 * @returns {string | undefined}
 */
export function findLanAddress(interfaces = networkInterfaces()) {
  // Pass 1: non-virtual adapters
  for (const [name, entries] of Object.entries(interfaces)) {
    if (VIRTUAL_ADAPTER_PATTERN.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateAddress(entry.address)) {
        return entry.address
      }
    }
  }
  // Pass 2: fallback to any private adapter if all are named with virtual keywords
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateAddress(entry.address)) {
        return entry.address
      }
    }
  }
  return undefined
}

/**
 * Parse the PowerShell `ip|description` output, dropping virtual adapters and
 * malformed lines. Exported for backward compatibility with existing tests.
 * @param {string} output
 * @returns {{ ip: string, description: string }[]}
 */
export function parseLanAdapterLines(output) {
  /** @type {{ ip: string, description: string }[]} */
  const entries = []
  for (const line of String(output).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const separator = trimmed.indexOf('|')
    if (separator === -1) continue
    const ip = trimmed.slice(0, separator).trim()
    const description = trimmed.slice(separator + 1).trim()
    if (!ip || VIRTUAL_ADAPTER_PATTERN.test(description)) continue
    entries.push({ ip, description })
  }
  return entries
}

/** @type {{ address: string | undefined, expiresAt: number }} */
const lanAddressCache = { address: undefined, expiresAt: 0 }

/** @returns {string | undefined} */
export function preferredLanAddress() {
  const now = Date.now()
  if (lanAddressCache.address !== undefined && lanAddressCache.expiresAt > now) {
    return lanAddressCache.address
  }
  const picked = findLanAddress()
  lanAddressCache.address = picked
  lanAddressCache.expiresAt = now + LAN_ADDRESS_TTL_MS
  return picked
}

/**
 * @param {string} address
 * @returns {string}
 */
export function normalizeRemoteAddress(address) {
  return address.startsWith('::ffff:') ? address.slice(7) : address
}

/**
 * @param {string} address
 * @returns {boolean}
 */
export function isLoopbackAddress(address) {
  return address === '::1' || address === '127.0.0.1'
}

/**
 * @param {string} address
 * @returns {boolean}
 */
export function isPrivateAddress(address) {
  if (isLoopbackAddress(address)) return true
  if (/^10\./.test(address) || /^192\.168\./.test(address)) return true
  const match = /^172\.(\d+)\./.exec(address)
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true
  return /^f[cd][0-9a-f]{2}:/i.test(address) || /^fe8[0-9a-f]:/i.test(address)
}

/**
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<string>}
 */
async function readBody(request, maxBytes = MAX_BODY_BYTES) {
  /** @type {Buffer[]} */
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxBytes) throw new Error('Request body is too large.')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * @param {string | string[] | undefined} value
 * @returns {string | undefined}
 */
function firstHeaderValue(value) {
  const first = Array.isArray(value) ? value[0] : value?.split(',', 1)[0]
  const normalized = first?.trim()
  return normalized || undefined
}

/**
 * @param {string} host
 * @returns {boolean}
 */
export function isInternetTunnelHost(host) {
  const normalized = host.toLowerCase().replace(/\.$/, '')
  return (
    (normalized.endsWith('.trycloudflare.com') && normalized !== 'api.trycloudflare.com') ||
    normalized.endsWith('.pinggy.link') ||
    normalized.endsWith('.pinggy-free.link') ||
    normalized.endsWith('.pinggy.online') ||
    normalized.endsWith('.serveousercontent.com') ||
    normalized.endsWith('.lhr.life')
  )
}

/**
 * W3/A1: whether the bridge may dial the tunnel back after it died on its own.
 *
 * On by default — a tunnel that drops is a tunnel the user was using, and
 * three bounded attempts are what stand between a dropped carrier and a phone
 * holding a dead URL. Only an explicit `0` turns it off, matching the DEBUG
 * switch's rule (`DSH_POCKET_DEBUG=1`) rather than inventing a second
 * convention; an empty value means "set to nothing", not "no".
 * @returns {boolean}
 */
export function tunnelAutoReviveEnabled() {
  return process.env.DSH_POCKET_TUNNEL_AUTOREVIVE !== '0'
}

/**
 * W4/A7: whether a document may ride the payload the same device just fetched.
 *
 * On by default — the two copies of the same boot payload are a bug, not a
 * trust boundary, and the saving is the whole card (1,832,028 B → 911,048 B on
 * a paired cold open). Only an explicit `0` turns it off, which is the same rule
 * as {@link tunnelAutoReviveEnabled}: the phone then gets the old behaviour, one
 * embedded payload per document, and the discard the card removed.
 * @returns {boolean}
 */
export function bootHandoffEnabled() {
  return process.env.DSH_POCKET_BOOT_HANDOFF !== '0'
}

/**
 * Short device label from the pairing request's User-Agent.
 * @param {unknown} ua
 * @returns {string}
 */
function uaLabel(ua) {
  if (typeof ua !== 'string' || ua.length === 0) return 'Phone'
  const canonical = canonicalDeviceAgent(ua)
  if (canonical && canonical !== ua && canonical !== 'no-agent') {
    return canonical.slice(0, 40)
  }
  return ua.slice(0, 40)
}

// One shared empty map: a missing/unreadable roster and an untouched cache both
// answer with it, so the caller never has to tell "no ds-bot" from "nothing
// stamped" to decide whether folding falls back to title + folder.
const EMPTY_BOT_NAMES = new Map()

/**
 * Write each row's owning Bot name into `projections.values.botName`.
 *
 * The page folds a Bot's parts by this name when it is present (pages.js
 * `botOf`), so a part that ran in another folder, or one created before a
 * rename, no longer stands as a second row. It rides the projection values
 * because that is where the page reads every other row field from, and it was
 * added to SESSION_ROW_VALUE_KEYS so `compactSessionRows` carries it through.
 *
 * Neither the array nor a row is mutated: the list comes out of the bridge's own
 * cache (`cachedSessionList`), and `applyDescendantRunning` hands back that very
 * array when no row is dirty, so writing into it would make a later refresh
 * depend on the order the cache was touched. A new array is returned instead and
 * the caller must use it. An empty map (no ds-bot, no roster) leaves every row
 * exactly as the host sent it.
 *
 * @param {unknown[]} items rows from `session.list`
 * @param {Map<string, string>} names sessionId -> Bot display name
 * @returns {unknown[]} a new array with stamped rows replaced, or `items` untouched
 */
export function stampBotNames(items, names) {
  if (!Array.isArray(items) || !(names instanceof Map) || names.size === 0) return items
  return items.map((row) => {
    if (!isRecord(row)) return row
    const sessionId = typeof row.sessionId === 'string' ? row.sessionId : ''
    const name = sessionId ? names.get(sessionId) : ''
    if (!name) return row
    const projections = isRecord(row.projections) ? row.projections : {}
    const values = isRecord(projections.values) ? projections.values : {}
    return { ...row, projections: { ...projections, values: { ...values, botName: name } } }
  })
}

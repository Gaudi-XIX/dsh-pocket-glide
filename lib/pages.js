import { LARGE_BODY_BYTES, LARGE_BODY_METHODS, MAX_BODY_BYTES, PAIR_CONFIRM_TTL_MS, PAIR_POLL_AFTER_MS, TAIL_MAX_RECORDS, toolActivityCategory } from './constants.js'
import { UNREAD_RECENCY_MS } from './projections.js'
/**
 * @typedef {'en' | 'zh'} Locale
 */
/**
 * @typedef {object} MobilePageOptions
 * @property {Locale} locale
 * @property {string} [nonce]
 */
/**
 * @typedef {object} PendingCreatedSession
 * @property {string} workspaceId
 * @property {string} sessionId
 */
/**
 * @typedef {object} PendingWorkspace
 * @property {string} [workspaceId]
 * @property {string[]} [sessionIds]
 */
/**
 * @typedef {object} PendingServerWorkspace
 * @property {unknown} [sessionIds]
 */
/**
 * @typedef {object} ConnectedDevice
 * @property {string} [id]
 * @property {string} label
 * @property {string} remoteAddress
 * @property {number} expiresAt
 */
/**
 * @typedef {object} DesktopPairingPageOptions
 * @property {string} qrSvg
 * @property {string} pairingUrl
 * @property {number} expiresAt
 * @property {Locale} locale
 * @property {boolean} connected
 * @property {boolean} [tunnelActive]
 * @property {boolean} [tunnelLoading]
 * @property {('cloudflare' | 'pinggy')} [tunnelProvider]
 * @property {string} [tunnelUrl]
 * @property {string} [tunnelError]
 * @property {boolean} [unexpectedlyClosed]
 * @property {string} [pairingPin]
 * @property {boolean} [pinConsent]
 * @property {number} [pinExpiresAt]
 * @property {{channel?: string, enabled?: boolean, keyMasked?: string}} [notifyConfig]
 * @property {{tokenMasked?: string, hostname?: string}} [tunnelConfig]
 * @property {{id: string, label?: string, remoteAddress?: string, expiresAt?: number}[]} [pendingPairings]
 * @property {string} [nonce]
 */
/**
 * Keep a phone-created session in its workspace until the follow snapshot
 * lists or archives it. Each workspace reload replaces the local list with
 * the server snapshot, so an id the server has not caught up to has to be
 * spliced in again.
 */
export function applyPendingCreatedSessions(
  workspaces,
  pending,
  serverItems,
  archivedIds
) {
  const stillPending = []
  for (const item of pending) {
    const seen = serverItems.some((workspace) => (
      Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(item.sessionId)
    )) || archivedIds.includes(item.sessionId)
    if (seen) continue
    const workspace = workspaces.find((candidate) => candidate.workspaceId === item.workspaceId)
    const sessionIds = workspace?.sessionIds
    if (workspace && Array.isArray(sessionIds) && !sessionIds.includes(item.sessionId)) {
      workspace.sessionIds = [item.sessionId, ...sessionIds]
    }
    stillPending.push({ workspaceId: item.workspaceId, sessionId: item.sessionId })
  }
  return stillPending
}
// Optimistic creation (#4c): a tap on "+" must show a row at once, so the id is
// minted locally and spliced to the front of the workspace. Both organs are
// exported and inlined into the page via `.toString()` — same pattern as
// applyPendingCreatedSessions above.
/** Insert a provisional id at the front of a sessionIds array. Pure. */
export function spliceProvisionalSession(sessionIds, localId) {
  const ids = Array.isArray(sessionIds) ? sessionIds : []
  return [localId, ...ids.filter((id) => id !== localId)]
}
/** Replace the provisional id with the real one in place; a realId the server
 * already lists wins and only the ghost is removed. Pure. */
export function reconcileProvisionalSession(sessionIds, localId, realId) {
  const ids = Array.isArray(sessionIds) ? sessionIds : []
  if (ids.includes(realId)) return ids.filter((id) => id !== localId)
  return ids.map((id) => (id === localId ? realId : id))
}
// ---- Process narration (change 2026-10-07-feat-pocket-process-render-overhaul)
// The phone narrates a turn with the Host desktop's own verb language instead of
// raw tool names. The name→category mapping lives in lib/constants.js
// (toolActivityCategory, a verbatim port of the Host's activity()); the three
// organs below are its render-side partners: they split an edit into red/green
// line rows, condense one tool call into a one-line summary, and merge a turn's
// consecutive same-category calls into one cluster card. All are exported and
// inlined into the page via `.toString()` — the applyPendingCreatedSessions
// pattern — so they must stay dependency-free and browser-safe.
/** Merge a turn's ordered process blocks into render cards: consecutive
 * same-category tool calls become one cluster; questions and subagents stay
 * one card each (an approval and a delegation are events, not batch work to
 * count); a reasoning block passes through as its own entry and breaks a run,
 * matching the desktop's activity list. Each entry carries the original block
 * index so the fold's expansion-state keys stay stable across repaints.
 * `categorize` is injected (toolActivityCategory) to keep this pure. Pure. */
/** One flat process line for a turn of tool work: "已读取文件 3 次，正在修改文件".
 * Counts aggregate per category in first-appearance order, a lone call never
 * shows a count, a failed category carries its failure mark, and the verbs of
 * whatever is still running come last. The phone shows exactly one shape for
 * process narration — this line exists to prove the agent is still working,
 * and it is deliberately not tappable. Pure. */
export function processLineText(rows, labels) {
  const list = Array.isArray(rows) ? rows : []
  const table = labels || {}
  const verbs = table.verbs || {}
  const dones = table.done || {}
  const sep = typeof table.sep === 'string' && table.sep ? table.sep : '，'
  const countText = (n) => String(table.count == null ? '{count} 次' : table.count).replace('{count}', String(n))
  const failText = (n) => String(table.failedTemplate == null ? '失败 {count} 次' : table.failedTemplate).replace('{count}', String(n))
  const order = []
  const seen = new Map()
  const running = []
  for (const row of list) {
    if (!row || !row.category) continue
    if (row.running) {
      const verb = verbs[row.category] || verbs.tools || ''
      if (verb) running.push(verb)
      continue
    }
    const bucket = seen.get(row.category)
    if (bucket) {
      bucket.count += row.count || 1
      bucket.failed = bucket.failed || !!row.failed
      if (row.failed) bucket.broken = (bucket.broken || 0) + (row.broken || 1)
      continue
    }
    const entry = { category: row.category, count: row.count || 1, failed: !!row.failed, broken: row.failed ? (row.broken || 1) : 0 }
    seen.set(row.category, entry)
    order.push(entry)
  }
  const done = order.map((entry) => {
    const word = dones[entry.category] || dones.tools || entry.category
    // Without a breakdown the mark can only say "this entry broke", never how
    // many of its calls did: defaulting to the whole count printed
    // "5 次（失败 5 次）" on the first failed row (2026-10-22, m02802).
    const broken = entry.broken === undefined ? (entry.failed ? 1 : 0) : entry.broken
    const suffix = entry.count > 1 ? ' ' + countText(entry.count) : ''
    const mark = broken > 0 ? '（' + failText(broken) + '）' : ''
    return word + suffix + mark
  })
  return done.concat(running).join(sep)
}
/** A blank row is listable only while it is fresh. A chat created moments ago
 * must stay on the list until its first message projects a title, but a
 * days-old empty shell (a desktop new-chat nobody ever typed into) is noise —
 * the R1-audit exemption that made real blank rows visible surfaced exactly
 * those, one unnamed row per workspace (reported live 2026-10-05). An
 * unparsable stamp reads as stale, so a row the page synthesized with no real
 * updatedAt never passes; a running session is never hidden by its age.
 * `freshWindowMs` comes in as an argument (BLANK_ROW_VISIBLE_MS) so the organ
 * stays pure and inlines verbatim. Pure. */
export function blankRowVisible(summary, nowMs, freshWindowMs) {
  if (summary.provisional || summary.running) return true
  const stamp = typeof summary.updatedAt === 'number'
    ? summary.updatedAt
    : Date.parse(summary.updatedAt)
  return Number.isFinite(stamp) && nowMs - stamp < freshWindowMs
}
/** Session ids that no visible workspace claims — the members of the「未分组」
 * bucket, and the rows the phone draws outside every card. Pure, and the single
 * calculation both sides read: the page (`ungroupedCards`) and the bridge's
 * warm-up counts (`pageWarmSummary`) must not answer "does this row belong to a
 * workspace" differently (判据 1, A===B: 过渡卡第 2 格显示的会话数必须与 Pocket
 * 主页实际渲染的会话行数相同). Excluded sets arrive as arguments, exactly the
 * three the page used to build inline: hidden-workspace members, archived
 * sessions, and the caller's own fail-closed guard (see `ungroupedCards`).
 * `summaries` is the page's `sessionSummaries` (or the Host's `session/list`
 * rows on the bridge side — both carry `sessionId`). Pure. */
export function unclaimedSessionIds(summaries, workspaces, hidden = [], archived = []) {
  const claimed = new Set()
  for (const w of workspaces || []) for (const id of (w && w.sessionIds) || []) claimed.add(id)
  const skip = new Set([...hidden, ...archived])
  // 这一份是页面与桥两侧共用的唯一算法，出货前会被注入进页面脚本，所以写得紧凑：
  // 每多一个字节都直接吃掉壳字节预算的余量（test/mobile-assets.test.js 的硬底）。
  return (summaries || []).map((s) => (s && s.sessionId) || '')
    .filter((id) => typeof id === 'string' && id && !claimed.has(id) && !skip.has(id))
}
/** Who a session belongs to (cross-bot attribution, 2026-11-25). Pure: reads only
 * its argument object, so the page, the bridge side and the tests can run the exact
 * same copy. `team` is `teamState` (bots[].sessionId/name), `summaries` is
 * `sessionSummaries` (rows carrying projections.values.botName for bot parts).
 * kind: 'bot' (own primary session) | 'part' (a bot-part row) | 'foreign' (a row
 * with no bot attribution) | 'unknown' (nowhere — the host list no longer has it). */
export function sessionOwnership(input){const id=input&&typeof input.sessionId==='string'?input.sessionId:'';const team=input&&input.team;const summaries=input&&Array.isArray(input.summaries)?input.summaries:[];if(!id)return{botName:'',kind:'unknown'};if(team&&Array.isArray(team.bots))for(const bot of team.bots)if(bot&&bot.sessionId===id&&typeof bot.name==='string'&&bot.name)return{botName:bot.name,kind:'bot'};const row=summaries.find(s=>s&&s.sessionId===id);if(row){const p=row.projections&&row.projections.values||{};const bn=typeof p.botName==='string'?p.botName:'';return bn?{botName:bn,kind:'part'}:{botName:'',kind:'foreign'}}return{botName:'',kind:'unknown'}}
/** The session's long-running goal state, straight out of the Host projection
 * registry (`values.goal` — the same values the desktop GoalBar reads, carried
 * identically by history pages, stream snapshots and session/projections).
 * Null when the session has no goal. Pure. */
/**
 * Paint the three Bot cards and dress their rows. One pass decides both: which
 * Bot belongs in which section (main → other → rooms, the order the list must
 * keep — 判据 2), and what a Session row carries that *session.list* does not.
 * The cards are plain descriptors; `renderWorkspaces` owns the markup, so a Bot
 * card and a workspace card cannot drift apart. Rows fold into the one row
 * table: a Session the list already has keeps its own *updatedAt* / *running* /
 * *error* and only gains the small label, and one the list lacks is appended as
 * a stub — that is what keeps a card from painting empty on the boot payload,
 * whose *sess.items* is narrower than the RPC answer. A failed *bot.team* read
yields no cards at all; a read that did land yields every section, empty ones
included, so an absent group shows as an empty card rather than as silence.
 * @param {unknown} team - the `bot.team` answer
 * @param {Array<Record<string, unknown>>} summaries - the row table, folded in place
 * @param {{bot: string, rooms: string, tagMain: string, tagNoModel: string}} labels
 * @returns {Array<{botSection: string, workspaceId: string, title: string, sessionIds: string[]}>}
 */
export function botStage(team,summaries,labels){const cards=[];if(!team||typeof team!=='object')return cards;const real=Array.isArray(team.bots)||Array.isArray(team.rooms)||Array.isArray(team.mainBotIds);const rows=summaries||[];const main=new Set((Array.isArray(team.mainBotIds)?team.mainBotIds:[]).map(String));const ids={bot:[],room:[]};const byId=new Map();for(const row of rows)if(row&&row.sessionId)byId.set(row.sessionId,row);const put=(id,name,tag,ref,busy,stamp)=>{let row=byId.get(id);if(!row){row={sessionId:id,updatedAt:0,blank:false};rows.push(row);byId.set(id,row)}if(typeof stamp==='number'&&stamp>0&&!(typeof row.updatedAt==='number'&&row.updatedAt>0))row.updatedAt=stamp;row.botTag=tag;const values=(row.projections=row.projections||{}).values||(row.projections.values={});if(name&&!values.title&&!values.sessionTitle)values.title=name;const cut=ref?ref.indexOf('/'):-1;if(cut>0&&!values.modelSelection)values.modelSelection={next:{provider:ref.slice(0,cut),model:ref.slice(cut+1)}};if(busy&&row.running!==true)row.running=true};for(const bot of team.bots||[]){if(!bot||bot.hidden===true||!bot.sessionId)continue;const isMain=main.has(String(bot.id)),role=bot.role?String(bot.role):'',ref=typeof bot.model==='string'?bot.model:'';ids.bot.push(bot.sessionId);put(bot.sessionId,bot.name,isMain?labels.tagMain:role||(ref?'':labels.tagNoModel),ref,bot.working===true||bot.descendantRunning===true,bot.updatedAt);}for(const room of team.rooms||[]){if(!room||!room.id)continue;ids.room.push(room.id);put(room.id,room.name,'','',room.running===true,room.updatedAt)}const title={bot:labels.bot,room:labels.rooms};const hiddenBots=(team.bots||[]).filter(b=>b&&b.hidden===true&&b.sessionId);for(const section of['bot','room']){if(real)cards.push({botSection:section,workspaceId:'bot:'+section,title:title[section],sessionIds:ids[section],hiddenBots:section==='bot'?hiddenBots:[]})}return cards}
export function goalOf(projections) {
  const values = projections && projections.values
  const goal = values && values.goal
  return goal && goal.goal ? goal : null
}
/** The queued (inbox) user messages a running session will consume on its next
 * turn, from the same projection registry the desktop QueueDock reads
 * (`values.inbox['next-turn']`). Rows are render-ready: text joins the text
 * blocks, images/files count theirs. `managed` marks rows that carry the
 * Host's real MessageId — only those may be edited/recalled/steered through
 * session.updateQueue; a synthesized fallback id (`q0`…, for items the Host
 * sent bare) is display-only. Items the Host types as loose JSON are dropped,
 * not thrown, when malformed; an item with only unrenderable blocks is
 * dropped with them. Pure. */
export function queuedRowsOf(projections) {
  const values = projections && projections.values
  const inbox = values && values.inbox
  const items = inbox && Array.isArray(inbox['next-turn']) ? inbox['next-turn'] : []
  const rows = []
  for (const item of items) {
    const content = item && Array.isArray(item.content) ? item.content : null
    if (!content) continue
    const row = {
      id: String(item.id != null ? item.id : 'q' + rows.length),
      managed: item.id != null,
      text: '',
      images: 0,
      files: 0,
    }
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') row.text += (row.text ? '\n' : '') + block.text
      else if (block.type === 'image') row.images += 1
      else if (block.type === 'file') row.files += 1
    }
    if (row.text || row.images || row.files) rows.push(row)
  }
  return rows
}
// Shared with the pairing page's shell pre-warm: after PIN verification the
// phone pre-fetches the app document into this cache under this key, so the
// post-pairing navigation is served instantly instead of re-downloading the
// whole HTML over the tunnel. Both literals must stay in sync.
//
// `SW_CACHE_NAME` is only the fallback: the bridge renders the worker with the
// digest of the current shell, so the cache name changes whenever this file
// does. A fixed name would keep the old document in Cache Storage across an
// update — activate() only evicts keys that differ from its own — and the phone
// would be served the previous build once more after a restart (observed live
// 2026-10-02: the fixed page was on disk but the phone kept painting the old
// one). Anything that is not a safe literal falls back to the name below.
const SW_CACHE_NAME = 'pocket-v3'
const SW_SHELL_KEY = '/__shell__'
// Tab-scoped handoff slot: the pairing page fetches the conversation payload
// (workspaces + session list + the focus turn) and leaves the JSON here; the app
// document picks it up on its first frame. Keeping it in the tab's own memory
// means no browser cache, no service worker and no second payload download stand
// between the handoff and the conversation being on screen.
const POCKET_BOOT_KEY = 'dsh-pocket-glide-boot'
// Set once the browser has refused the shell worker, so later opens in the same
// tab stop paying for a registration that cannot succeed.
const POCKET_NO_SW_KEY = 'dsh-pocket-glide-no-sw'
// (A `SESSION_LIST_PREFETCH = 30` constant used to live here and was sent to the
// bridge as `session.list {limit}`. The bridge never read that field — its handler
// answers from the cached list in full — so the stage script only *claimed* to pull
// 30 rows. Audit C-P1-4: constant and parameter are gone rather than left lying; real
// byte saving needs a paged list, which is an open item of its own.)
// How long a message-less (blank:true) session stays a visible row on the
// workspace list. The R1-audit exemption made real blank rows visible so a chat
// created on this phone stays on screen until its first message projects a
// title — but it also surfaced days-old empty shells the desktop leaves behind
// (a new-chat nobody ever typed into), one unnamed row per workspace (reported
// live 2026-10-05). Freshness is the discriminant: a just-created chat is fresh,
// an abandoned shell is not. A phone cannot produce one by tapping "+" any more
// (the "+" opens a draft, the session is minted on first use), so the window
// only bridges create→first projection, so five minutes is ample.
export const BLANK_ROW_VISIBLE_MS = 5 * 60 * 1000
/** One greppable line per cold-open document (进页读数，只测量). Lives here so the
 * bridge log and its test read one implementation. */
export function entryBootLine({ t, bytes, boot, visible, filled, rule, requested }) {
  return `entry doc t=${t} bytes=${bytes} shape=${boot} visible=${visible} preload=${filled}/${rule} requested=${requested}`
}
/** The 24h window answers one question on both sides of the tunnel: is this row
 * part of the next screen? The landing splice and the bridge's cached counts
 * must read the same number, so it is defined once here and injected into the
 * page script by literal value (the asset regex `/RECENT_WINDOW_MS=(\d+)/`
 * keeps it a plain number). */
export const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000
/** Cold-open tail count shared by both sides of the tunnel. The bridge aliases
 * this value as BOOT_PRELOAD_TAILS; both guided pages inject it as a plain
 * number, so no injected script needs an out-of-scope import. */
export const BOOT_PRELOAD_CAP = 10
/** The client default folder before 2026-10-19; a session that left it may sit
 * in any folder. Shared by the page's fold and the bridge's cached counts. */
export const MERGE_LEGACY_FOLDER = /\/\.dsh\/bot\/workspace$/
/** First-screen default row count of one workspace card: pinned + everything
 * updated inside {@link RECENT_WINDOW_MS}, at least one row. It is also the
 * pull range, so both sides must read it from this one function. The window
 * moves on the host stamps only — the row's own `updatedAt` or the newer
 * `descendantUpdatedAt` the bridge aggregated from a subagent tree (criteria
 * v7 §3-B); the phone's local last-message ledger orders rows and stamps their
 * clock, nothing more. Pure. */
export function bootRangeCap(tasks, now, pinned) {
  let p = 0, r = 0
  for (const s of tasks) {
    const at = s ? Math.max(typeof s.updatedAt === 'number' ? s.updatedAt : 0, Number(s.descendantUpdatedAt) || 0) : 0
    if (pinned.has(s && s.sessionId)) p += 1
    else if (at >= now - RECENT_WINDOW_MS) r += 1
  }
  return Math.max(p + r, Math.min(tasks.length, 1))
}
/** Cold-open preload scope (criteria v2 判据 1–4): the sessions whose tail pack
 * rides the cold-open document. One implementation for both sides of the tunnel
 * — the bridge measures its own list with it and the guided pages measure
 * theirs — so the two cannot hand out different sets. Workspace part = every
 * pinned row (a pin is a promise, 2026-10-29) ∪ the newest unpinned rows inside
 * the window, the cap bounding only that unpinned tail. Bot part = every main
 * zone row inside the window (main is the user's own Bot: it never consumes a
 * cap slot), then room→other rows inside the window, room+other sharing `cap`.
 * The hidden workspace's rows, subagent rows and unclaimed rows never travel.
 * Pure: one input, one answer. Injected into the page script by
 * `.toString()`, so the body must stay self-contained.
 * @param {{ rows?: any[], pinnedIds?: Iterable<string>, zones?: { main?: string[], other?: string[], room?: string[] }, ungroupedIds?: Iterable<string>, hiddenIds?: Iterable<string>, now: number, windowMs?: number, cap?: number }} input
 * @returns {string[]} */
export function bootPreloadIds(input) {
  const o=input||{}, arr=x=>Array.isArray(x)?x:[]
  const rs=arr(o.rows), pin=new Set(o.pinnedIds||[]), ung=new Set(o.ungroupedIds||[])
  const hid=new Set(o.hiddenIds||[]), tm=new Set(o.teamSessionIds||[])
  const st=o.botUpdatedAtById||null, now=Number(o.now)||0
  const win=typeof o.windowMs==='number'?o.windowMs:864e5
  const cap=typeof o.cap==='number'?o.cap:10, fl=now-win
  const stamp=id=>{if(!st||typeof id!=='string')return 0;const v=st instanceof Map?st.get(id):st[id];return typeof v==='number'?v:0}
  const at=it=>{const s=it?stamp(it.sessionId):0;return s>0?s:(it&&typeof it.updatedAt==='number'?it.updatedAt:0)}
  const inWin=(id,it)=>{if(typeof id!=='string'||!id)return false;const s=stamp(id),t=s>0?s:(it&&typeof it.updatedAt==='number'?it.updatedAt:0);return t>0&&t>=fl}
  const by=new Map()
  for(const it of rs)if(it&&typeof it.sessionId==='string'&&it.sessionId)by.set(it.sessionId,it)
  const ok=it=>{if(!it)return false;const id=it.sessionId;if(typeof id!=='string'||!id||it.origin==='subagent'||ung.has(id)||(hid.has(id)&&!tm.has(id)))return false;return true}
  const ids=[],seen=new Set(),put=id=>{if(seen.has(id))return;seen.add(id);ids.push(id)}
  const z=o.zones||{}, bot=arr(z.bot), room=arr(z.room)
  const zi=new Set([...bot,...room])
  const nw=rs.filter(ok).slice().sort((x,y)=>at(y)-at(x))
  for(const it of nw)if(pin.has(it.sessionId))put(it.sessionId)
  let fresh=0
  for(const it of nw){if(fresh>=cap)break;if(pin.has(it.sessionId)||!inWin(it.sessionId,it)||zi.has(it.sessionId))continue;put(it.sessionId);fresh++}
  const add=id=>{const it=by.get(id),isTeam=tm.has(id);if(typeof id!=='string'||!id||seen.has(id)||(!isTeam&&hid.has(id))||!inWin(id,it)||(it?!ok(it):!isTeam))return false;put(id);return true}
  for(const id of bot)add(id)
  let zc=0
  for(const id of room){if(zc>=cap)break;if(add(id))zc++}
  return ids
}
/** Fold the older parts of one Bot's conversation into the newest one. The
 * page paints through this and the bridge's cached counts read it too, so the
 * card and the painted rows cannot disagree about how many Bots are showing
 * (criteria v7 §3-A). Pure. */
export function mergeBotParts(items) {
  const list=Array.isArray(items)?items:[]
  const valuesOf=row=>row&&row.projections&&row.projections.values&&typeof row.projections.values==='object'?row.projections.values:{}
  const titleOf=row=>{const v=valuesOf(row);const t=v.title||v.sessionTitle||v['session.title'];return typeof t==='string'?t.trim():''}
  const folderOf=row=>{const v=valuesOf(row);const dir=typeof v.workingDirectory==='string'?v.workingDirectory:'';return dir.replace(/[\\/]+$/,'').replace(/\\/g,'/').toLowerCase()}
  const atOf=row=>typeof row.updatedAt==='number'?row.updatedAt:0
  const botOf=row=>{const v=valuesOf(row);const b=v.botName;return typeof b==='string'?b.trim():''}
  const keyOf=(title,folder)=>folder+'\u0000'+title
  const titlesOf=new Map(),newestOf=new Map(),newestBot=new Map(),partsOf=new Map(),clockAtOf=new Map()
  for(const row of list){
    if(!row||row.origin==='subagent')continue
    const bot=botOf(row)
    if(bot){const held=newestBot.get(bot);if(!held||atOf(row)>atOf(held))newestBot.set(bot,row);let parts=partsOf.get(bot);if(!parts){parts=new Set();partsOf.set(bot,parts)}if(typeof row.sessionId==='string'&&row.sessionId)parts.add(row.sessionId);if(row.partClockKnown===true&&typeof row.partLastMessageAt==='number'&&Number.isFinite(row.partLastMessageAt)&&row.partLastMessageAt>=0){const prior=clockAtOf.get(bot);if(prior===undefined||row.partLastMessageAt>prior)clockAtOf.set(bot,row.partLastMessageAt)}continue}
    const title=titleOf(row),folder=folderOf(row)
    if(!title||folder==='')continue
    const key=keyOf(title,folder),held=newestOf.get(key)
    if(!held||atOf(row)>atOf(held))newestOf.set(key,row)
    const seen=titlesOf.get(title)
    if(!seen||atOf(row)>atOf(seen))titlesOf.set(title,row)
  }
  for(const[bot,survivor]of newestBot){if(!survivor)continue;const parts=partsOf.get(bot);const ids=parts?[...parts].sort():[];const known=clockAtOf.has(bot);survivor.partSessionIds=ids;survivor.botClockKnown=known;survivor.botLastMessageAt=known?clockAtOf.get(bot):0;survivor.botUpdatedAt=atOf(survivor)}
  const aboveOf=folder=>{const parts=folder.split('/'),out=[];for(let i=1;i<parts.length;i+=1)out.push(parts.slice(0,i).join('/'));return out}
  const folds=row=>{
    const bot=botOf(row)
    if(bot){const held=newestBot.get(bot);return !!(held&&held!==row)}
    const title=titleOf(row),folder=folderOf(row)
    if(!title||folder==='')return false
    const at=atOf(row)
    if(newestOf.get(keyOf(title,folder))!==row)return true
    for(const above of aboveOf(folder)){const held=newestOf.get(keyOf(title,above));if(held&&atOf(held)>=at)return true}
    if(MERGE_LEGACY_FOLDER.test('/'+folder)){const held=titlesOf.get(title);if(held&&held!==row&&atOf(held)>at)return true}
    return false
  }
  return list.filter(row=>!row||row.origin==='subagent'||!folds(row))
}
/** Count the chat messages a tail bundle carries: one place, both sides. The
 * page's cold-start card and the bridge's cached counts must report the same
 * number for the same tails (criteria v7 §3: `messages` has ONE implementation,
 * the inline loop that used to sit in the overlay is gone).
 *
 * 2026-11-22 起这个尾包就是「这一次预载」的那批尾巴（桥侧 `bootTailIds`）。它数的是记录
 * 条数，不等于卡上那个数——卡数的是归并后的可读气泡条数（`countVisibleMessageUnits` 过
 * 一遍归并，同一步的多条 assistant 记录并成一个），两处各数各的、各有各的用途。Pure. */
export function countTailMessages(tails) {
  let n = 0
  if (!tails || typeof tails !== 'object') return 0
  for (const key of Object.keys(tails)) {
    const tail = tails[key]
    if (!tail || tail.error || !Array.isArray(tail.events)) continue
    for (const entry of tail.events) {
      const e = entry && (entry.event || entry)
      const t = String((e && e.type) || '').toLowerCase()
      if (t === 'user/message' || t === 'assistant/message') n += 1
    }
  }
  return n
}
/**
 * The one wordmark row every connection-flavoured surface wears: the icon, the
 * product name, and the line that has always belonged to this product.
 *
 * It lives here because the landing, the pairing page, the reconnect page and
 * both transition cards are supposed to look like one product — and they had
 * drifted into three visually different cards. The line itself was the worst of
 * it: it sat in each page's text table as `brandLine` and nothing ever rendered
 * it, so the line the user remembers (user 2026-10-27③: 「pocket 启动页面，原来那个
 * curiouser 没有了」) was dead text. One function, five callers, no drift.
 * @param {string|null} icon already escaped (or a literal route) — callers own
 *   the escaping because two of them hand in a pre-escaped value.
 * @returns {string}
 */
export function transitionBrandRow(icon = null) {
  const mark = icon
    ? `<img src="${icon}" alt="" style="width:22px;height:22px;border-radius:5px;object-fit:cover">`
    : ''
  // Two lines, by name only (user 2026-10-27: 「这个命名可能要改一下，现在不是叫 dsh
  // Pocket DS Pocket DS bot 吗？就叫 Pocket 和 BOT」/「有这个提示了，但是应该是另起
  // 一行」): the product is `Pocket`, the neighbouring page is `BOT`, and the line
  // sits under the name rather than next to it. The wrapping is inline because the
  // three pages that show it own three different stylesheets — one function, one
  // layout, and no CSS byte the shell budget has to pay for.
  return `<div class="brand" style="flex-wrap:wrap">${mark}<span>Pocket</span><em style="flex-basis:100%;text-align:center">Curiouser and curiouser!</em></div>`
}
/**
 * 阶梯的四行读数，三页（启动页、重连页、两张过渡卡）同一套契约——用户 2026-10-27：
 * 「你把这 3 个页面全部要统一改掉……进入某一行之前，和那一行完成以后，后面的提示都是
 * 一样的……每一行都是要完全完成以后才是划横线」。三条不变量：
 *
 *   ① 行一渲染就有读数：计数行写「0 + 单位」，状态行写起始文案，右侧永远不留空
 *      （旧写法里有的行写数字、有的行写空、有的行写「已就绪」，读起来是三套逻辑）。
 *      例外只有 `blank` 行：出生不留白——等轮到自己、真值到手那一刻
 *      才由阶梯写进去（判据 R2：没值就继续滚，不预填）；另两张卡维持 ①；
 *   ② 阶梯进入某行，这一行的读数当场开始轮换，真值一到立刻定稿——不等这一行走完；
 *   ③ 划线是「这行读完了」的记号：读数没定稿就不划线，定稿那一刻补划。
 *
 * 引导页那一侧的同款实现在 `sharedStageScript()`（契约相同，注入方式不同：那两张页
 * 整份 HTML 由本文件渲染，这两张卡的脚本分别内联在主页文档与 bot 页里）。
 * `blank: true` 的行留白：不写占位读数，等这一行的真值一次写成（判据 R14-3.2/3 禁止先画 0
 * 再改真值）。ladderScript 的挂载兜底认 `data-blank="1"` 跳过它。
 * @param {Array<{label: string, unit?: string|((zh: boolean) => string), start?: string|((zh: boolean) => string), blank?: boolean}>} rows
 * @param {boolean} zh
 * @returns {string}
 */
export function stageRowsMarkup(rows, zh) {
  return rows
    .map((row, index) => {
      const unit = typeof row.unit === 'function' ? row.unit(Boolean(zh)) : String(row.unit ?? '')
      const blank = row.blank === true
      const ready = row.ready === true
      const hidden = row.hidden === true
      const start = ready ? (typeof row.start === 'function' ? row.start(Boolean(zh)) : String(row.start ?? '')) : blank ? '' : typeof row.start === 'function' ? row.start(Boolean(zh)) : String(row.start ?? '0' + unit)
      const active = index === 0 ? ' is-active' : ''
      // 行外观（.boot-step / .boot-step-label / .bsc）沿用旧阶梯；data-k 只是给页内定位哪一行用的暗号。
      return (
        '<div class="boot-step' +
        active +
        '"' +
        (hidden ? ' hidden' : '') +
        '><span class="boot-step-label">' +
        escapeHtml(row.label) +
        '</span><span class="bsc" data-unit="' +
        escapeHtml(unit) +
        '"' +
        (row.key ? ' data-k="' + escapeHtml(row.key) + '"' : '') +
        (row.prog ? ' data-prog="1"' : '') +
        (blank ? ' data-blank="1"' : '') +
        ' style="margin-left:auto;font-size:12px;opacity:.8;font-variant-numeric:tabular-nums">' +
        escapeHtml(start) +
        '</span></div>'
      )
    })
    .join('')
}
/**
 * 三张过渡卡（冷启动 #bootOverlay、主页 → BOT、BOT → Pocket）共用的逐行阶梯驱动器。
 *
 * `stageRowsMarkup()` 只管静态行；这一份管行与行之间的时序，且三张卡用的是同一个函数、
 * 只是参数不同（用户 2026-10-27：三处逻辑统一，不要每一处都去维护）。推进规则就是用户
 * 2026-11-18 那句朴素判据的直译——「拿到一行任务，它所需要的数据显示出来就过，那就下一行」：
 * 每一拍只推一行，这一行拿到自己的真值（`lock(i)` 不是 null）才写文字并定稿，没值就停在
 * 这一行继续滚，不跳过、不预填、不定稿成空白；下一行要等下一拍才点亮，所以任意两行的定稿
 * 至少隔一个 stepMs——那是下限，不是上限，真实等待多久就等多久。末行由 `settleLast()`
 * 交进来，只在前四行全部定稿之后才写；写完即交棒——末行就是「已就绪」，判据 E2b 量的是
 * 就绪到下卡 ≤400 ms（2026-12-06 复验：原先停 dwellMs=500，六趟实测 501–506 ms）。末行还
 * 没就绪时停 notReadyDwellMs（缺省＝dwellMs）。
 *
 * 没值的行不写空白定稿（`mark()` 见 null 直接返回）：留白＝还没读到，与读到的 0 是两回事。
 *
 * 计时全部是链式 setTimeout、扫描用真 clearTimeout（`clearInterval` 在测试替身里被
 * 置空，用 setInterval 的写法在替身下推不动）；读数完全不经过 requestAnimationFrame
 * （替身里的 rAF 不执行回调，拿它锁值会永久卡死）。
 * @returns {string} 可直接内联进页面脚本（主脚本或 bootstrap 都行）的源码
 */
export function ladderScript() {
  return `function ladderRun(c){var R=c.rows||[],L=R.length-1,lock=c.lock,stepMs=c.stepMs||200,holdMs=c.dwellMs||500,readyText=c.readyText,offMs=c.notReadyDwellMs==null?holdMs:c.notReadyDwellMs,onDone=c.onDone,i=0,stop=0,over=0,beatTimer=0,dwellTimer=0,lastAt=null;
function el(k){var r=R[k];return r&&r.querySelector?r.querySelector('.bsc'):null}
function unit(e){return e&&e.dataset&&e.dataset.unit||''}
function stopScan(e){if(e&&e._scan){clearTimeout(e._scan);e._scan=null}}
function mark(k,v){var e=el(k);if(!e||e._final===true||v==null)return;stopScan(e);if(!(e.dataset&&e.dataset.prog==='1'))e.textContent=''+v+unit(e);e._final=true;e._shown=v;if(R[k])R[k]._final=true}
function sweep(a){for(var k=0;k<R.length;k++){var r=R[k];if(!r||!r.classList)continue;r.classList.toggle('is-active',k===a);r.classList.toggle('is-done',k<a&&r._final===true)}}
function roll(k){var e=el(k);if(!e||e._final===true||e._scan)return;var tick=function(){e._scan=null;if(e._final===true)return;e._scan=setTimeout(tick,48)};e._scan=setTimeout(tick,48)}
function take(k){var v=typeof lock==='function'?lock(k):null;if(v!=null)mark(k,v);var e=el(k);return !!e&&e._final===true}
function finish(){if(over||stop)return;over=1;var h=el(L)&&el(L).textContent===readyText?0:offMs;sweep(R.length);if(h<=0){if(!stop&&onDone)onDone()}else dwellTimer=setTimeout(function(){if(!stop&&onDone)onDone()},h)}
function beat(){if(stop||over)return;if(i<L){if(c.skip&&c.skip(i)){i+=1;beatTimer=setTimeout(beat,stepMs);return}if(c.allow&&!c.allow(i)){beatTimer=setTimeout(beat,stepMs);return}sweep(i);roll(i);if(take(i))i+=1;beatTimer=setTimeout(beat,stepMs);return}if(lastAt!=null){sweep(L);mark(L,lastAt);if(el(L)&&el(L)._final===true)finish()}}
for(var k=0;k<R.length;k++)roll(k)
sweep(0);beatTimer=setTimeout(beat,stepMs);
return{halt:function(){stop=1;if(beatTimer)clearTimeout(beatTimer);if(dwellTimer)clearTimeout(dwellTimer);for(var k=0;k<R.length;k++)stopScan(el(k));sweep(R.length)},settleLast:function(v){if(over||stop)return;lastAt=v;if(i>=L){sweep(L);mark(L,v);if(el(L)&&el(L)._final===true)finish()}}}}`;
}
/**
 * 消息正文的 markdown 渲染（三个纯函数）。Pocket 落地页的消息流与 BOT 页的消息正文
 * 都从这一份源码取（`markdownScript()` 出货，页内不留第二份副本）——两份并存的漂移
 * 正是本次要消灭的问题。
 *
 * 书写形态即出货形态：注入的是 `.toString()` 的运行时字符串值，所以这里不写整行
 * `//` 注释（出货侧 `stripAssetComments` 会剥掉整行注释并逐行 trim），也不写反引号
 * （`test/asset-comment-strip.test.js` 钉的前提）。值里出现反引号或 `${` 本身不会断
 * 外层模板（插值在解析阶段已闭合），真正的约束只是拼出来的页内 JS 要能 parse。
 *
 * 图片内嵌不在模块侧定死：页内可定义 `mdImageHook(path)`，返回假值＝这条图片语法留
 * 原文。Pocket 页用它查会话已知文件（读页内 `activeSession` / `knownPathsOf`），BOT
 * 页不定义即自然降级，与「路径不在已知集合」的既有表现一致。
 */
function inlineMarkdown(text){const hook=typeof mdImageHook==='function'&&mdImageHook,found=[];let source=String(text??'').replace(/!\[([^\]]*)\]\((?:<([^>]*)>|([^)\s]+))\)/g,function(match,alt,bracketed,bare){const path=bracketed||bare||'';if(!hook||!hook(path))return match;found.push('<img class="md-image" loading="lazy" data-lightbox="image" data-name="'+esc(baseNameOf(path))+'" data-path="'+esc(path)+'" src="'+sessionFileUrl(path)+'" alt="'+esc(alt||baseNameOf(path))+'">');return '\u0001'+found.length+'\u0001'});let html=esc(source).replace(/\x60([^\x60]+)\x60/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\[([^\]]+)\]\((https?:\/\/[^ )]+)\)/g,'<a href="$2" target="_blank" rel="noreferrer">$1</a>');if(found.length)html=html.replace(/\u0001(\d+)\u0001/g,(m,i)=>found[Number(i)-1]||m);return html}
function tableCells(line){let value=line.trim();if(value.startsWith('|'))value=value.slice(1);if(value.endsWith('|'))value=value.slice(0,-1);return value.split('|').map(cell=>cell.trim())}
function markdown(text){const lines=String(text||'').split('\n');let html='',code=false,list=false;const closeList=()=>{if(list){html+='</ul>';list=false}};for(let i=0;i<lines.length;i++){const line=lines[i];if(line.trim().startsWith(String.fromCharCode(96,96,96))){closeList();html+=code?'</code></pre>':'<pre><code>';code=!code;continue}if(code){html+=esc(line)+'\n';continue}const next=lines[i+1]||'',separator=next.trim().replace(/^\||\|$/g,'').split('|');if(line.includes('|')&&separator.length>0&&separator.every(cell=>/^\s*:?-{3,}:?\s*$/.test(cell))){closeList();const headers=tableCells(line);html+='<div class="table-wrap"><table><thead><tr>'+headers.map(cell=>'<th>'+inlineMarkdown(cell)+'</th>').join('')+'</tr></thead><tbody>';i+=2;while(i<lines.length&&lines[i].includes('|')&&lines[i].trim()){html+='<tr>'+tableCells(lines[i]).map(cell=>'<td>'+inlineMarkdown(cell)+'</td>').join('')+'</tr>';i++}i--;html+='</tbody></table></div>';continue}const heading=line.match(/^(#{1,3})\s+(.+)$/);if(heading){closeList();const level=heading[1].length;html+='<h'+level+'>'+inlineMarkdown(heading[2])+'</h'+level+'>';continue}const bullet=line.match(/^[-*]\s+(.+)$/);if(bullet){if(!list){html+='<ul>';list=true}html+='<li>'+inlineMarkdown(bullet[1])+'</li>';continue}closeList();if(line.trim())html+='<p>'+inlineMarkdown(line)+'</p>'}closeList();if(code)html+='</code></pre>';return html}
/**
 * 一条提问的正文骨架。Pocket 落地页的提问卡与 BOT 页的提问卡都从这一份源码出货
 * （`questionCardScript()`），页内不留第二份副本——两份并存的漂移正是本次要消灭的问题
 * （用户 2026-10-27：BOT 页的提问只有一行「N 个问题等你回答」，不知道谁问、问什么、
 * 也点不了）。
 *
 * 两页的差异不写进第二份 markup，而由 `opts` 的数据表达：收起键、上一题、自定义输入、
 * 错误行各自可关；BOT 页关掉它们，落地页全开。动作全走 `data-question-action` /
 * `data-option-index`，由各页自己的委托监听器解释。
 *
 * 书写形态即出货形态（同 `markdownScript()`）：函数体里的整行 `//` 注释会被
 * `stripAssetComments` 剥掉，所以注释不占出货字节；页内只依赖 `esc`、`markdown`
 * 与调用方传进来的 `opts`（不依赖本模块的其它东西）。
 *
 * @param {{question: string, detail?: string, header?: string, multiSelect?: boolean, options?: Array<{label: string, description?: string}>}} question
 * @param {{selected?: string[], custom?: string}} draft
 * @param {number} index - which question of the set is on screen
 * @param {number} total
 * @param {{labels: Record<string, string>, mark?: string, collapsed?: boolean, last?: boolean, busy?: boolean, collapse?: boolean, cancel?: boolean, previous?: boolean, custom?: boolean, customId?: string, error?: boolean, errorId?: string}} opts
 * @returns {string}
 */
function questionCardHtml(question, draft, index, total, opts) {
  // question 是 Host 那一侧的提问对象，draft 是这一页正在编的答案；opts 决定这一页开哪几件。
  const o = opts || {}
  const labels = o.labels || {}
  const list = Array.isArray(question.options) ? question.options : []
  const selected = draft && Array.isArray(draft.selected) ? draft.selected : []
  const multi = question.multiSelect === true
  const collapsed = o.collapsed === true
  const customId = o.customId || 'questionCustom'
  let html = '<div class="question-shell' + (collapsed ? ' is-collapsed' : '') + '">'
  html += '<div class="question-top"><span class="question-mark">' + (o.mark || '') + '</span>'
  html += '<div class="question-context"><strong>' + esc(question.header || labels.questionNeeded) + '</strong>'
  html += '<span>' + esc((index + 1) + ' / ' + total + ' ' + labels.questionProgress) + '</span></div>'
  if (o.collapse) html += '<button class="question-toggle" data-question-action="collapse" aria-expanded="' + (!collapsed) + '" aria-label="' + esc(labels.questionCollapse) + '"><span class="question-chevron">▾</span></button>'
  // The Host's clock, held by this card (see `holdWaitClaim`). It sits in the head
  // row rather than the actions so a one-line countdown never pushes the buttons
  // apart on a narrow screen; the text is decided by the caller, which alone knows
  // whether the claim is running, frozen under a finger, or kept.
  if (o.countdown) html += '<span class="question-countdown" data-question-countdown>' + esc(o.countdown) + '</span>'
  if (o.cancel !== false) html += '<button class="question-close" data-question-action="cancel" aria-label="' + esc(labels.cancelQuestions) + '">×</button>'
  html += '</div><div class="question-body"><h2 class="question-title">' + esc(question.question) + '</h2>'
  if (question.detail) html += '<div class="question-detail markdown">' + markdown(question.detail) + '</div>'
  if (list.length) {
    html += '<div class="question-options' + (multi ? ' multi' : '') + '">'
    for (let at = 0; at < list.length; at += 1) {
      const option = list[at]
      const label = String(option.label || '')
      // 标签末尾的「(Recommended) / (推荐)」不留在标签里，另起一枚徽标。
      const hit = /\s*\((Recommended|推荐)\)\s*$/i.exec(label)
      const text = hit ? label.slice(0, hit.index).trim() : label
      const picked = selected.indexOf(label) >= 0
      html += '<button class="question-option' + (picked ? ' selected' : '') + '" data-option-index="' + at + '"><span class="option-control">' + (picked ? '✓' : '') + '</span><span class="option-copy"><span class="option-label">' + esc(text) + (hit ? '<span class="recommendation">' + labels.recommended + '</span>' : '') + '</span>' + (option.description ? '<span class="option-description">' + esc(option.description) + '</span>' : '') + '</span></button>'
    }
    html += '</div>'
  }
  if (o.custom !== false) html += '<label class="custom-label" for="' + esc(customId) + '">' + labels.customAnswer + '</label><textarea id="' + esc(customId) + '" class="question-custom" placeholder="' + esc(labels.customPlaceholder) + '">' + esc((draft && draft.custom) || '') + '</textarea>'
  html += '</div>'
  if (o.error !== false) html += '<div id="' + esc(o.errorId || 'questionError') + '" class="question-error"></div>'
  html += '<div class="question-actions">'
  if (o.previous === true && index > 0) html += '<button data-question-action="previous">' + labels.previous + '</button>'
  else if (o.cancel !== false) html += '<button data-question-action="cancel">' + labels.cancelQuestions + '</button>'
  // 跳过与提交在同一段字面量里紧贴：手上误点的距离就是两个按钮之间的距离。
  // 「慢慢回答」排在 spacer 之后、跳过之前：它拿走的是时间，不是这次提交，
  // 所以既不能插进 skip/continue 之间（那会把两个紧贴的按钮拆开），也不能
  // 顶到最左边去和取消并排（那是另一件事，误点代价更大）。
  html += '<span class="spacer"></span>'
  if (o.takeTime) html += '<button data-question-action="take-time">' + esc(labels.takeTime) + '</button>'
  html += '<button data-question-action="skip">' + labels.skip + '</button><button class="submit-answer" data-question-action="continue">' + esc(o.busy === true ? labels.answering : (o.last === true ? labels.submitAnswer : labels.next)) + '</button>'
  html += '</div></div>'
  return html
}
/**
 * 提问卡左侧那枚图标（与落地页 `activityIcon('tool')` 同一枚）。一处定义，两个页面脚本
 * 都从这里取——BOT 页原本连图标都没有，正是这张卡「不知道谁在问」的一部分。
 * @type {string}
 */
export const QUESTION_MARK = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="1.75" y="2.25" width="10.5" height="9.5" rx="2" stroke="currentColor" stroke-width="1.15"/><path d="m4 5 1.5 1.5L4 8M7.5 8h2.5" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/></svg>'
/**
 * 那一个纯函数的出货源码：两个页面脚本各取一份，同一来源。
 * @returns {string}
 */
export function questionCardScript() {
  return questionCardHtml.toString()
}
/**
 * 上面三个纯函数的出货源码，给页面脚本内联（Pocket 落地页与 BOT 页各取一份，同一来源）。
 * @returns {string}
 */
export function markdownScript() {
  return [inlineMarkdown, tableCells, markdown].map((fn) => fn.toString()).join('\n')
}
/**
/**
 * 过渡卡与「更早」族的文案唯一来源（判据 R15-4.5）：副标题、**五行**行集（label/unit）、
 * 末行两档状态词、「更早的对话」那一族的按钮与分隔行。PIN 连接页在表前加一行「正在连接服务器」
 * 共六行、断线重连页五行，两面都不许自带副本（判据 7：行标签逐字同源，否则行序会各漂一套）。
 * 冷启动卡 `#bootOverlay` 只从本表取两行行名与两条「已同步」读数，不再用五行行集。
 * `已就绪`／`ready` 也必须带 `zh` 分支——落地前 en 侧末格写的是中文（判据 R15-4.3）。
 * @param {boolean} zh
 * @returns {{enterPocket: string, preparing: string,
 *   stageLabels: string[], stageUnits: string[],
 *   stageRows: Array<{label: string, unit?: string, start?: string}>,
 *   earlierParts: string, earlierPartsLoading: string, earlierMore: string}}
 */
export function transitionCopy(zh) {
  const on = Boolean(zh)
  const preparing = on ? '准备中' : 'preparing'
  // 判据 7 的五行：BOT 与群在首行（主页那张卡第一格数的就是它），三个数据行按后端的取数
  // 次序（工作区→会话列表→消息数量），最后一行是准备页面的状态行。
  const stageLabels = on
    ? ['同步 BOT 与群', '同步工作区', '同步会话列表', '同步最新消息', '准备页面']
    : ['Syncing bots & groups', 'Syncing workspace', 'Syncing session list', 'Syncing latest messages', 'Preparing page']
  const stageUnits = on
    ? [' 个 BOT 与群', ' 个工作区', ' 个会话', ' 条消息', '']
    : [' bots & groups', ' workspaces', ' sessions', ' messages', '']
  return {
    enterPocket: on ? '正在进入 Pocket' : 'Entering Pocket',
    // D4 可见降级（2026-12-01 cold-open 卡 design §2.4）：boot=syncing 时卡上的唯一文案，
    // 桥侧文档等待门（POCKET_DOC_WAIT_MS=20_000，pocket.log 2026-12-01 04:14 读数）到期后落这句。
    hostStarting: on ? '宿主正在启动，正在同步对话列表…（会自动继续）' : 'The host is starting — the conversation list is syncing; it will carry on by itself.',
    // 会话内同步页标题与慢速/失败/地址失效文案（四页统一，与旧 .card/.boot-step 同口径）。
    syncing: on ? '正在同步最新消息' : 'Syncing latest messages',
    slowSyncing: on ? '网络较慢，仍在同步最新消息…会自动继续' : 'The network is slow — still syncing latest messages; it will carry on by itself.',
    chatFailTitle: on ? '没能同步最新消息' : 'Could not sync messages',
    chatFail: on ? '最新消息没能同步出来' : 'The latest messages could not load',
    chatStale: on ? '连接地址失效了：请回电脑前，在 Pocket 里重新获取地址。' : 'The link has expired. Go back to the computer and get a new address in Pocket.',
    retry: on ? '重试' : 'Retry',
    preparing,
    // 冷启动卡两行：行1 报已同步的对话数 K/N（名单落地才定 N），行2 报已同步的消息条数 X。
    bootList: on ? '同步对话列表' : 'Syncing conversations',
    bootLatest: on ? '同步最新消息' : 'Syncing latest messages',
    receivedN: on ? '已同步 {n} 条消息' : 'Synced {n} messages',
    receivedKn: on ? '已同步 {k}/{n} 个对话' : 'Synced {k}/{n} conversations',
    stageLabels,
    stageUnits,
    stageRows: stageRowsOf(stageLabels, stageUnits, preparing),
    earlierParts: on ? '更早的对话' : 'Earlier conversation',
    earlierPartsLoading: on ? '正在加载更早的对话…' : 'Loading earlier conversation…',
    earlierMore: on ? '加载更早的对话' : 'Load earlier conversation',
  }
}
/**
 * 冷态回程三句（判据 C1，2026-11-06 首帧裁决卡）：`/bye` 与主页首帧失败面共用这一份
 * 来源，任何一处改字两处一起变。字符串允许 `<b>`，调用方按 HTML 插入。
 * @param {boolean} zh
 * @returns {string[]}
 */
function coldReturnLines(zh) {
  return zh
    ? ['宿主重启成功后将推送消息。',
       '<b>任意回复</b>获得本轮公网地址。']
    : ['A push arrives once the host has restarted.',
       "Reply <b>anything</b> in WeChat for this round's public address."]
}
/**
 * @param {boolean} zh
 * @returns {string}
 */
function coldReturnHtml(zh) {
  return coldReturnLines(zh).map((line) => '<p>' + line + '</p>').join('')
}
/**
 * 首帧裁决（判据 N1/N2/N4 与 C1/C3）。这段脚本走文档、不进 `mobilePageAssets`
 * ——壳资产只收**最后一个** `<script>`，所以它是零预算的落点（壳余量只剩几百字节）。
 * 它做四件事：①薄文档（`boot=handoff`）取不到 stash 时立即自取 `/api/boot`，把
 * promise 挂到 `globalThis.__fB`，由壳启动段 await；②在 6 s / 10 s 到时必落
 * painted 或 failed，靠 MutationObserver + 壳置的 `__d` 标记提前收口；③失败面
 * 按冷/热分家（冷态只给「怎么拿新地址」指引入口并藏起刷新钮，热态给重试钮）；
 * ④经 `navigator.sendBeacon('/__diag')` 记一行 `first frame`，供手机端远程判案；
 * ⑤出生即显形的冷启动卡在这里过一道正向就绪门（syncReady===true 加六格真数）：门过才
 * 出生即记 `card=` 时刻；门不过（无 payload、messages=null、syncReady=false）保持卡在场
 * 并记 `card=pending`，由异步段继续判，绝不在这里同步收卡（本次同步闸修复）。MutationObserver
 * 盯 hidden 的老观察者在出生可见下永不触发，已随前卡退役（2026-11-19 fix-pocket-link-entry-frame-removal）。
 * @param {boolean} zh
 * @param {string} nonceAttr
 * @returns {string}
 */
function firstFrameScript(zh, nonceAttr, syncing) {
  const text = {
    fail: zh ? '会话列表没有刷出来' : 'The session list did not load',
    retry: zh ? '重试' : 'Try again',
    help: zh ? '怎么拿新地址' : 'How to get the new address'
  }
  // D4：boot=syncing 的可见文案，唯一来源 transitionCopy（design §2.4）。只在 syncing
  // 文档里内嵌——embedded 文档不携带这句，可见降级才是按形状命名的。
  if (syncing) text.host = transitionCopy(zh).hostStarting
  return `<script${nonceAttr}>(function(){
var S=window.__POCKET_BOOT_STATE__||'';
var T=${scriptJson(text)};
var COLD=${scriptJson(coldReturnLines(zh))};
var settled=false,help=null;
function saw(){return !!globalThis.__d}
function rows(){return document.querySelectorAll('#workspaces .task-row').length}
function modeName(){try{if(typeof handoffBoot!=='undefined'&&handoffBoot)return'stash'}catch(e){}if(S==='handoff'||S==='embedded')return S;return window.__POCKET_BOOT__?'embedded':'none'}
function hit(){try{var f=document.querySelector('#workspaces .task-row');if(!f)return'none';var b=f.getBoundingClientRect(),e=document.elementFromPoint(b.left+Math.min(24,b.width/2),b.top+b.height/2);return e&&(e===f||f.contains(e))?'inRow':'overlay'}catch(e){return'none'}}
var cardMs=null,cardPending=false;
try{var ov=document.getElementById('bootOverlay');if(ov&&!ov.hidden){var sm=null,pk=null;try{pk=JSON.parse(sessionStorage.getItem(${scriptJson(POCKET_BOOT_KEY)})||'null')}catch(e){}if(!(pk&&pk.ws&&pk.sess)){try{pk=window.__POCKET_BOOT__||JSON.parse(sessionStorage.getItem('dsh_pocket_boot_cache')||'null')}catch(e){pk=window.__POCKET_BOOT__}}sm=pk&&pk.stageSummary;var ok=!!sm&&sm.ready===true&&sm.syncReady===true;['workspaces','sessions','bots','botSessions','rooms'].forEach(function(k){ok=ok&&typeof sm[k]==='number'});ok=ok&&typeof sm.messages==='number';if(ok){cardMs=Math.round(performance.now())}else{cardPending=true;cardMs=null}}}catch(e){}
var nt=performance.getEntriesByType('navigation')[0]||0;
var eOf=()=>{var n=performance.now()|0;if(!window.__f)window.__f=n;return ' r='+(nt.responseStart|0)+' f='+window.__f}
function diag(v,r,entry){try{if(!navigator.sendBeacon)return;var x='';try{var B=window.__POCKET_BOOT__,si=B&&B.sess&&B.sess.items,te=B&&B.team,tn=te?(Array.isArray(te)?te.length:Object.keys(te).length):0,sc=[].map.call(document.scripts||[],function(s){return s.src||'inline'}).join(',');x=' sess='+(si?si.length:0)+' team='+tn+' ready='+document.readyState+' boot='+(B?(B.sess?'yes':'bare'):'no')+' scripts='+sc}catch(e){}navigator.sendBeacon('/__diag',JSON.stringify({tag:'first frame',detail:'rows='+r+' verdict='+v+' mode='+modeName()+' ms='+Math.round(performance.now())+' hit='+hit()+(entry?eOf():'')+x+' card='+(cardMs!==null?cardMs:(cardPending?'pending':'none'))}))}catch(e){}}
function fail(){
  var box=document.getElementById('firstFrameVerdict');if(!box)return;
  box.textContent='';
  var p=document.createElement('p');p.textContent=T.fail;box.appendChild(p);
  var b=document.createElement('button');b.type='button';b.className='older-row';
  if(saw()){b.textContent=T.retry;b.onclick=function(){box.hidden=true;box.textContent='';try{refreshList(true)}catch(e){}}}
  else{
    b.textContent=T.help;
    help=document.createElement('div');help.hidden=true;help.style.cssText='margin-top:8px;color:var(--m);font-size:12.5px;line-height:1.7';
    help.innerHTML=COLD.map(function(l){return'<p style="margin:0 0 4px">'+l+'</p>'}).join('');
    b.onclick=function(){help.hidden=!help.hidden};
  }
  box.appendChild(b);if(help)box.appendChild(help);box.hidden=false;
}
function settle(force){
  if(settled)return;
  var r=rows();
  if(!force&&r===0&&saw())return;
  settled=true;
  if(r>0){diag('painted',r,true);return}
  if(S==='syncing'){var bn=document.getElementById('bootNote');if(bn)bn.textContent=T.host;diag('syncing',r);return}
  if(cardMs!==null||cardPending){diag('card',r);return}
  diag('failed',r);fail();
}
function maybe(){if(!settled&&rows()>0)settle()}
window.__fB=(function(){
  if(S!=='handoff')return null;
  try{if(sessionStorage.getItem(${scriptJson(POCKET_BOOT_KEY)})!==null)return null}catch(e){}
  if(window.__POCKET_BOOT__)return null;
  var p=typeof fetch==='function'?fetch('/api/boot',{cache:'no-store'}).then(function(r){return r&&r.ok?r.json():null}).catch(function(){return null}):null;
  return p?Promise.race([p,new Promise(function(r){setTimeout(function(){r(null)},4500)})]):null;
})();
var limit=(function(){try{var c=navigator.connection,ty=c&&c.effectiveType;return ty&&ty!=='4g'?10000:6000}catch(e){return 6000}})();
setTimeout(function(){settle(true)},Math.max(0,limit-performance.now()));
try{if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',maybe);else maybe()}catch(e){}
try{var ob=new MutationObserver(maybe);ob.observe(document.documentElement,{childList:true,subtree:true})}catch(e){}
})();</script>`
}
/**
 * 把一份文案表摊成行集：末行是文案格（`unit: ''`、`start` 为自己的占位词），前面每一格
 * 都是数字格（`blank: true`，摘要未到一律留白，判据 R15-1.1）。行数由表长决定、这里不写死，
 * 所以表从四行变五行时三面一起变，不会有一面漏改。
 * @param {string[]} labels
 * @param {string[]} units
 * @param {string} preparing
 * @returns {Array<{label: string, unit?: string, start?: string}>}
 */
export function stageRowsOf(labels, units, preparing) {
  return labels.map((label, index) =>
    index === labels.length - 1
      ? { label, unit: '', start: preparing }
      : { label, unit: units[index], blank: true }
  )
}
/**
 * @param {boolean} zh
 * @returns {Array<{label: string, unit?: string, start?: string}>}
 */
export function botToPocketRows(zh) {
  return transitionCopy(zh).stageRows
}
/**
 * 冷启动卡（#bootOverlay）只有两行：同步对话列表 / 同步最新消息。
 * 右侧两条读数：行 1「已同步 K/N 个对话」（名单落地前 —），行 2「已同步 X 条消息」；两行首帧都在、初始都 —。
 * @param {boolean} zh
 * @returns {Array<{key: string, label: string}>}
 */
export function bootPocketRows(zh) {
  const tx = transitionCopy(zh)
  // 只两行（交底 2026-12-26）：行名从过渡卡表取；K/N 与 X 由 tSay() 现算写入，这里只出骨架。
  return [
    { key: 'list', label: tx.bootList },
    { key: 'latest', label: tx.bootLatest }
  ]
}
/** 冷启动卡的两行静态骨架：两行首帧都在、初始都 —；第一行出生即亮，第二行等名单落地。 */
export function bootStepsMarkup(labels, escFn) {
  return labels.map((label, i) => '<div class="boot-step' + (i ? '' : ' is-active') + '"><span class="boot-step-label">' + escFn(label) + '</span><span class="boot-tail">—</span></div>').join('')
}
/**
 * The PWA manifest served at /manifest.json. Icon sizes must describe what the
 * /app-icon route actually serves — the raw appIconPath file, whose real pixel
 * size was measured at apply time (2026-10-05, 1024x1024) — so a device does
 * not reject the install for a lie. If the bundled icon ever changes, measure
 * again and change the literal here and in the manifest test together.
 */
export function renderManifestJson() {
  return JSON.stringify({
    name: 'DSH Pocket',
    short_name: 'Pocket',
    start_url: '/',
    display: 'standalone',
    theme_color: '#141416',
    background_color: '#141416',
    icons: [{ src: '/app-icon', sizes: '1024x1024', type: 'image/png', purpose: 'any' }]
  })
}
export function renderServiceWorker(build) {
  // App-shell cache. Only documents carrying the x-pocket-cache marker are
  // stored, so reconnect/pair pages never replace the shell. The app document
  // itself is network-first — `/` below answers from the offline page when the
  // network is gone — so the cached shell only answers the OTHER navigations.
  // API and pairing routes always pass through to the network.
  const cacheName =
    typeof build === 'string' && /^[a-z0-9][a-z0-9._-]{0,47}$/i.test(build)
      ? `pocket-${build}`
      : SW_CACHE_NAME
  // The offline page is a string, not a route: the bridge serves no /offline.html,
  // so the worker precaches the document itself at install time. Zero external
  // resources (no icon, no font, no script beyond the inline reconnect watcher) —
  // a page shown precisely because the network is gone must not need it.
  const offlineHtml =
    '<!doctype html><html lang="zh"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<meta name="theme-color" content="#141416"><title>DSH Pocket</title>' +
    '<style>:root{color-scheme:dark}html,body{height:100%}body{margin:0;display:grid;place-items:center;background:#141416;color:#f5f5f6;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;text-align:center;padding:24px}' +
    '.brand{font-size:13px;font-weight:600;opacity:.7;letter-spacing:.01em}h1{margin:14px 0 6px;font-size:19px;font-weight:650}p{margin:0;color:#95979d;font-size:13.5px}' +
    'button{margin-top:22px;height:44px;padding:0 26px;border:1px solid #303034;border-radius:12px;background:#1d1d20;color:#f5f5f6;font:inherit;font-weight:600}' +
    'button:active{background:#29292d}</style></head><body><main>' +
    '<div class="brand">DSH Pocket</div><h1>网络不可用</h1>' +
    '<p>可能是 Pocket 地址已失效，请用微信里最新的一条链接打开<br>The Pocket link may have expired — open the latest link from WeChat.</p>' +
    '<button type="button" id="retryBtn" hidden onclick="location.reload()">重试 Retry</button>' +
    '</main><script>function pocketOfflineSync(){var off=navigator.onLine===false,b=document.getElementById("retryBtn");if(b)b.hidden=!off}try{pocketOfflineSync()}catch(e){}addEventListener("online",function(){location.reload()});addEventListener("offline",function(){try{pocketOfflineSync()}catch(e){}})<\/script></body></html>'
  return `// DSH Pocket service worker
const V='${cacheName}', SHELL='${SW_SHELL_KEY}', OFFLINE='/__offline__', APP_JS='/app.js', APP_CSS='/app.css';
// 一次 shell 复验最多等这么久（与页面侧 FETCH_TIMEOUT_MS 同额度）：公网隧道在手机
// 休眠/切后台后常出现「连接被边缘吃掉、请求既不回也不报错」，没有上界的 await 会让
// 整次导航停在转圈上——那就是「关掉 App 再进卡死」的形态。
const SHELL_WAIT_MS=10000;
const BYPASS=/^\\/(api|pair|desktop|reconnect|disconnected|consent|bye|bot)(\\/|$)/;
const OFFLINE_HTML=${JSON.stringify(offlineHtml)};
self.addEventListener('install',(event)=>{event.waitUntil((async()=>{const cache=await caches.open(V);await cache.put(OFFLINE,new Response(OFFLINE_HTML,{headers:{'content-type':'text/html; charset=utf-8'}}));for(const p of [APP_JS,APP_CSS]){try{const r=await fetch(p);if(r.ok)await cache.put(p,r.clone())}catch(e){}}})());self.skipWaiting()});
self.addEventListener('activate',(event)=>{event.waitUntil((async()=>{const keys=await caches.keys();await Promise.all(keys.filter((k)=>k!==V).map((k)=>caches.delete(k)));await self.clients.claim()})())});
// 缓存对象现在是完整 embedded 文档（自带 tails），不再是无尾巴的骨架；上限按
// 骨架 21,144 B + 整包硬闸 300,000 B + 余量取 400,000（tools/measure-skeleton.mjs 实测）。
// hasRows 判据不变：空包（只有七键摘要）写入缓存会让下次重进原样读出空白页。
const SHELL_MAX_CHARS=400000;
const REVALIDATE_MIN_MS=60000;
// 壳的淘汰只靠龄期：写入时刻由 storeShell 写进头里，readShell 按它判命中，不读缓存的
// 任何隐含时间。60 s 与上一行的 REVALIDATE_MIN_MS 同窗——还在用的壳必定仍处在后台
// 复验周期内；比这更旧的一律当 miss 走网络（弱网冷开也不许回退上一份快照）。
const SHELL_MAX_AGE_MS=60000;
let lastRevalidateAt=0;
function hasRows(text){return typeof text==='string'&&text.includes('"ws":')&&text.includes('"sess":{"items":[{"')}
// 命中三件齐：有行、龄期头可解析、龄期未超窗。缺一即 miss。
async function readShell(){
  const c=await caches.open(V),h=await c.match(SHELL);if(!h)return null;
  const t=await h.clone().text().catch(()=>'');if(!hasRows(t))return null;
  const at=Number(h.headers.get('x-pocket-shell-at'));
  if(!Number.isFinite(at)||at<=0)return null;
  if(Date.now()-at>SHELL_MAX_AGE_MS)return null;
  return h
}
// 写缓存挂在 fetch 的原始 promise 上（D7）：导航等不等得到它、有没有超时退出，
// 都不影响这一次真的落盘——三连重进能收敛靠的就是这一条。
async function storeShell(r){try{if(!r||!r.ok||!r.headers||r.headers.get('x-pocket-cache')!=='app')return;const t=await r.clone().text();if(!hasRows(t)||t.length>SHELL_MAX_CHARS)return;const c=await caches.open(V),at=Date.now();await c.put(SHELL,new Response(t,{status:200,headers:{'content-type':'text/html; charset=utf-8','x-pocket-cache':'app','x-pocket-shell-at':String(at)}}))}catch{}}
async function revalidateShell(){
  // 节流只压后台 revalidate 的频次（≤1 次/分钟）：窗内的壳照旧直接交回，不发第二次
  // 整包请求（老账「40 秒 5 次」的收口）；超窗的壳与 readShell 同一判据按 miss 处理，
  // 冷开不许拿上一份快照顶替。缓存里还没有可用文档时不节流，首次导航必须真去取一趟。
  if(lastRevalidateAt&&Date.now()-lastRevalidateAt<REVALIDATE_MIN_MS){const cached=await readShell();if(cached)return cached}
  const pending=fetch('/?revalidate=1',{cache:'no-store'}).then((res)=>{if(res.url&&new URL(res.url).pathname==='/consent'){const e=new Error('consent gate');e.consentGate=true;throw e}storeShell(res).catch(()=>{});lastRevalidateAt=Date.now();return res});pending.catch(()=>{});const res=await Promise.race([pending,new Promise((_,rej)=>setTimeout(rej,SHELL_WAIT_MS))]);return res}
async function offlineFallback(){const cache=await caches.open(V);return (await cache.match(OFFLINE))||new Response('offline',{status:503})}
self.addEventListener('fetch',(event)=>{
  const req=event.request;if(req.method!=='GET')return;
  const url=new URL(req.url);if(url.origin!==self.location.origin||BYPASS.test(url.pathname))return;
  // The app document is owned by the navigate branch below (shell) and by the
  // browser cache the handoff fills — a generic Cache Storage hit here could
  // hand the page a document from an earlier pairing.
  if(url.pathname==='/'){
    // K1/K2: a stored shell — rows included — answers the re-entry at once, no round trip.
    // K3: the refresh runs beside the navigation, and every successful fetch is stored even
    // when this navigation already timed out, so repeated re-entries converge on the newest
    // shell. Only the worker's own probe (?revalidate=1) goes straight to the network.
    // K4: no stored rows → fetch once (bounded), else the offline page; an empty shell is
    // never substituted — it paints nothing, which is the hang this contract ends.
    if(/[?&]revalidate=1(?:&|$)/.test(url.search)){
      event.respondWith((async()=>{try{const res=await revalidateShell();if(res.ok)return res}catch{}return offlineFallback()})());
      return;
    }
    event.respondWith((async()=>{
      const cached=await readShell();
      if(cached){event.waitUntil(revalidateShell().catch(()=>{}));return cached}
      try{const res=await revalidateShell();if(res.ok)return res}catch{}
      return offlineFallback();
    })());
    return;
  }
  if(req.mode==='navigate'){
    event.respondWith((async()=>{
      const cached=await readShell();
      event.waitUntil(revalidateShell().catch(()=>{}));
      if(cached)return cached;
      try{return await revalidateShell()}catch{return offlineFallback()}
    })());
    return;
  }
  if(url.pathname===APP_JS||url.pathname===APP_CSS){
    const t0=performance.now();
    event.respondWith((async()=>{
      const cache=await caches.open(V);const hit=await cache.match(req,{ignoreSearch:true,ignoreVary:true});
      if(hit){
        const bytes=hit.headers.get('content-length')||'',h=url.searchParams.get('h')||url.searchParams.get('l')||'',ms=Math.round(performance.now()-t0);
        const detail='asset '+url.pathname+' bytes='+bytes+' ms='+ms+' h='+h+' cache=sw';
        event.waitUntil(fetch('/__diag',{method:'POST',body:JSON.stringify({tag:'asset',detail:detail})}).catch(()=>{}));
        return hit;
      }
      try{
        const res=await fetch(req);
        if(res.ok)cache.put(req,res.clone());
        return res;
      }catch(e){return new Response('',{status:503})}
    })());
    return;
  }
  event.respondWith((async()=>{
    const cache=await caches.open(V);const hit=await cache.match(req);
    const network=fetch(req).then((res)=>{if(res.ok&&req.method==='GET')cache.put(req,res.clone());return res}).catch(()=>hit);
    return hit||network;
  })());
});`
}
/**
 * JSON safe to place inside an inline <script> body.
 *
 * A session summary, a title or a copy string that happens to contain
 * `</script>` would otherwise close the tag early and spill the rest of the
 * payload onto the screen as text — which is exactly what happened on
 * 2026-10-01, when a session summary quoted this plugin's own source. JSON has
 * no `<` outside string literals, so escaping it keeps the value identical
 * while making the markup unambiguous. U+2028/9 are escaped for the same
 * reason (line separators are legal in JSON strings but not in JS source).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function scriptJson(value) {
  return escapeScriptJson(JSON.stringify(value))
}
/**
 * @param {string} json
 * @returns {string}
 */
function escapeScriptJson(json) {
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
/** @type {Map<string, { css: string, js: string, document: string }>} */
const mobileAssetCache = new Map()
/**
 * The document's two static blocks as the phone downloads them: pulled out of a
 * real render rather than duplicated, then stripped of the comments that only
 * explain the source to a reader (see {@link stripAssetComments}). The inline
 * render keeps those comments, so the asset is no longer byte-identical to the
 * inline block — it is identical up to that strip, and test/mobile-assets.test.js
 * pins both halves of that claim.
 *
 * The measured weights and the per-locale ceiling are deliberately not recorded
 * here — they live in test/mobile-assets.test.js (ASSET_BUDGET_BYTES, its
 * minimum-headroom assertion, and the live-value assertion message). Raise the
 * ceiling there when the shell must grow.
 *
 * @param {{locale?: string}} [options]
 * @returns {{ css: string, js: string, document: string }}
 */export function mobilePageAssets(options = {}) {
  const locale = options.locale === 'en' ? 'en' : 'zh'
  const cached = mobileAssetCache.get(locale)
  if (cached) return cached
  const blocks = mobileBlocks(locale)
  const assets = {
    css: stripAssetComments(blocks.css, 'css'),
    js: stripAssetComments(sliceShipped(blocks.js), 'js'),
    document: blocks.document
  }
  mobileAssetCache.set(locale, assets)
  return assets
}
const SHIP_START = '<!--ship-strip-->', SHIP_END = '<!--ship-strip-end-->', NEWLINE_CH = String.fromCharCode(10)
/** Drop the source-only comment block between the two ship-strip markers. */
function sliceShipped(js) {
  const a = js.indexOf(SHIP_START), b = js.indexOf(SHIP_END)
  if (a < 0 || b < a) return js
  const lineA = js.lastIndexOf(NEWLINE_CH, a) + 1, lineB = js.indexOf(NEWLINE_CH, b) + 1
  return js.slice(0, lineA) + js.slice(lineB)
}
/** @type {Map<string, { css: string, js: string, document: string }>} */
const mobileBlockCache = new Map()
function mobileBlocks(locale) {
  const cached = mobileBlockCache.get(locale)
  if (cached) return cached
  const document = renderMobileDocument({ locale })
  const css = document.match(/<style>([\s\S]*?)<\/style>/)
  const scripts = [...document.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  const blocks = {
    css: css ? css[1] : '',
    js: scripts.length ? scripts[scripts.length - 1][1] : '',
    document
  }
  mobileBlockCache.set(locale, blocks)
  return blocks
}
/**
 * The marker that keeps a comment in the shipped bytes: a whole-line comment
 * carrying it survives {@link stripAssetComments}. It exists because one shipped
 * comment is a real contract — the pointer test/send-pending-ledger.test.js asks
 * for — and a blanket strip would delete the only copy that travels with the
 * code.
 *
 * @type {string}
 */
export const SHIPPED_COMMENT_KEEP = '@keep'
/**
 * Remove from a shipped block the comments that carry no behaviour, and nothing
 * else.
 *
 * Two kinds only. CSS loses its block comments and line wrapping (newlines + the
 * indentation they carry; the surrounding spaces that separate tokens survive).
 * The app script loses every line whose first non-blank characters open a comment
 * unless the line carries SHIPPED_COMMENT_KEEP. Deliberately left alone:
 *
 *  - JS block comments. A naive block-comment pattern is fooled by the
 *    '__bridge/*' text inside a line comment and eats ~29.8 KB of real code,
 *    while the genuine blocks weigh only 626 B.
 *  - Trailing comments (25 of them). Cutting a line at its first comment marker
 *    is safe on today's bytes but nothing in the language rules it in later.
 *
 * Whole-line removal is safe because the shipped script contains no backticks and
 * no line-continuation backslashes, so no string literal spans a newline and a
 * comment marker at the start of a line cannot sit inside one.
 * test/asset-comment-strip.test.js asserts that premise against the real bytes,
 * so a violation reds there instead of quietly corrupting the shell.
 *
 * @param {string} source
 * @param {'css' | 'js'} kind
 * @returns {string}
 */
function compactShippedJs(source) {
  const lines = source.split('\n')
  const out = []
  let inBlock = false
  const words = new Set(['return','typeof','case','in','of','new','delete','void','throw','else','do','yield','await','instanceof'])
  const regexAfter = new Set(['=', '(', '[', ',', ';', ':', '!', '&', '|', '?', '{', '}', '+', '-', '*', '%', '^', '~', '<', '>'])
  const isId = (ch) => /[A-Za-z0-9_$]/.test(ch)
  for (const line of lines) {
    if (line.includes(SHIPPED_COMMENT_KEEP)) { out.push(line.trim()); continue }
    let code = ''
    let quote = ''
    let prev = ''
    let lastWord = ''
    let i = 0
    while (i < line.length) {
      const c = line[i]
      const n = line[i + 1]
      if (inBlock) {
        if (c === '*' && n === '/') { inBlock = false; i += 2 } else i += 1
        continue
      }
      if (quote) {
        code += c
        if (c === '\\') { code += line[i + 1] || ''; i += 2; continue }
        if (c === quote) quote = ''
        i += 1
        continue
      }
      if (c === "'" || c === '"') { quote = c; code += c; prev = c; lastWord = ''; i += 1; continue }
      if (c === '/' && n === '/') { break }
      if (c === '/' && n === '*') { inBlock = true; i += 2; continue }
      if (c === '/' && (prev === '' || regexAfter.has(prev) || words.has(lastWord))) {
        let j = i + 1
        let inClass = false
        while (j < line.length) {
          const d = line[j]
          if (d === '\\') { j += 2; continue }
          if (d === '[') inClass = true
          else if (d === ']') inClass = false
          else if (d === '/' && !inClass) { j += 1; break }
          j += 1
        }
        code += line.slice(i, j)
        i = j
        prev = '/'
        lastWord = ''
        continue
      }
      if (c === ' ' || c === '\t') {
        let j = i
        while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1
        const before = code[code.length - 1] || ''
        const after = line[j] || ''
        const need = (isId(before) && isId(after)) || (before === '+' && after === '+') || (before === '-' && after === '-') || (before === '/' && after === '/') || (isId(before) && after === '.') || (before === '.' && isId(after))
        if (need) code += ' '
        i = j
        continue
      }
      code += c
      if (isId(c)) {
        if (!isId(prev)) lastWord = c
        else lastWord += c
        prev = c
      } else {
        prev = c
        lastWord = ''
      }
      i += 1
    }
    out.push(code.trim())
  }
  return out.join('\n')
}

export function stripAssetComments(source, kind) {
  if (kind === 'css') return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n[ \t]*/g, '')
  const kept = []
  for (const line of source.split('\n')) {
    if (!line.includes(SHIPPED_COMMENT_KEEP) && /^[ \t]*\/\//.test(line)) continue
    kept.push(line)
  }
  return compactShippedJs(kept.join('\n'))
}
/**
 * The app document. With `assets` the two static blocks are referenced instead
 * of inlined, so a repeat open only pays for the markup and the boot payload —
 * and a bootstrap snippet re-fetches either block when the cached copy arrived
 * mangled (the phone has done exactly that to an HTML document before).
 *
 * @param {{locale: string, boot?: string|null, icon?: string|null, assets?: {jsUrl: string, cssUrl: string}|null, nonce?: string}} options
 */
export function renderMobilePage({ locale, boot = null, icon = null, assets = null, nonce = null, bootState = null, probeEnabled = null }) {
  // 判据 R15-4.5：这一份 bootstrap 里的卡片文案与文档那侧同取模块级 transitionCopy(zh)
  // ——纯函数两处各自求值，不是抄两份字面量，三张卡因此不可能一边改了一边没改。
  const zh = /^zh/i.test(String(locale || ''))
  const tx = transitionCopy(zh)
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : ''
  // 阶梯源码只注一次，位置固定在 head：head 内联经典脚本顶层的 function 声明本身就是全局，
  // app.js 与 bootstrap 都取得到，不需要 window 挂载，也不需要第二份副本
  // （21,000 B 裸壳上限钉在 test/handoff-boot-dedup.test.js）。
  const document = renderMobileDocument({ locale, boot, icon, nonce, bootState, probeEnabled })
  if (!assets) return document
  const style = document.match(/<style>[\s\S]*?<\/style>/)
  const scripts = [...document.matchAll(/<script(?:\s[^>]*)?>[\s\S]*?<\/script>/g)]
  const main = scripts.length ? scripts[scripts.length - 1] : null
  if (!style || !main) return document
  // 带 assets 的文档把 app.js / app.css 交给缓存（`?h=` 是内容摘要），缓存命中一份损坏的
  // 副本时页面会静默空转：app.js 没跑完就没有 `__pocketAppReady`，样式没生效就没有 `--brand`。
  // 这一小段 bootstrap 是那条自查回退口（判据 R15-4.6，见 test/mobile-assets.test.js
  // 「the split document is small and keeps the per-open data inline」）：两者各自缺一次就
  // 各补一次带 `&fresh=` 的重新拉取。它只在文档里，不进 css/js 字节账。
  const bootstrap = [
    `<script${nonceAttr}>(function(){`,
    `var js=${JSON.stringify(assets.jsUrl)},css=${JSON.stringify(assets.cssUrl)};`,
    'var bust="&fresh="+Date.now();',
    'var styled=getComputedStyle(document.documentElement).getPropertyValue("--z").trim().length>0;',
    'if(window.__pocketAppReady!==true&&!window.__S){var s=document.createElement("script");s.src=js+bust;document.body.appendChild(s)}',
    'if(!styled){var l=document.createElement("link");l.rel="stylesheet";l.href=css+bust;document.head.appendChild(l)}',
    '})()</script>'
  ].join('')
  return document
    .replace(style[0], `<link rel="stylesheet" href="${assets.cssUrl}">`)
    .replace(main[0], `<script src="${assets.jsUrl}" onerror="if(window.__pocketBootErr)window.__pocketBootErr({target:this,type:'error'})"></script>${bootstrap}`)
}
// The page's merge, written once for both callers.
//
// `visibleMessages` decides which host records become a drawn unit, and the loading
// card's message count must equal what a tap draws (user 2026-11-01: 数字必须等于点进去
// 真画出来的量). Counting it a second way, from record types, is what made the card
// say 15 while the phone painted 8. So the merge lives here at module scope: the bridge
// calls `countVisibleMessageUnits` on the tails it ships, and `renderMobilePage` injects
// this same source into the shipped script through `.toString()` — the pattern every
// shared helper in this file uses — so the page still carries it, byte for byte.
//
// `L` / `turnRetryMax` are here only because the merge closes over
// them. The server never renders labels (a `turn-error` row is not a bubble and is
// filtered out) and never retries a turn, so the maps stay empty on this side.
const L = {}
const jr=new Set()
const turnRetryMax = new Map()
function turnKeyOf(record){const source=record&&(record.event||record),t=source&&source.turn;return t===undefined||t===null?'':String(t)}
function stepKey(d){return turnKeyOf(d)+':'+String(d.step)}
function contentBlocks(content){return(Array.isArray(content)?content:[]).flatMap((block,bi)=>{if(block?.type==='text'&&block.text)return[{kind:'text',text:block.text,_bi:bi}];if(block?.type==='reasoning'&&block.text)return[{kind:'reasoning',text:block.text,_bi:bi}];if(block?.type==='tool-call')return[{kind:'tool',id:block.id,name:block.name,args:block.arguments,status:'running',_bi:bi}];if(block?.type==='image'&&block.attachment)return[{kind:'image',attachment:block.attachment,offloaded:block.offloaded===true,_bi:bi}];if(block?.type==='image'&&block.data)return[{kind:'image',inline:{mediaType:block.mediaType||'',data:block.data},name:block.name||'image',_bi:bi}];if(block?.type==='file'&&block.attachment)return[{kind:'file',attachment:block.attachment,_bi:bi}];return[]})}
function eventSeq(entry){const e=entry&&(entry.event||entry);const s=e&&e.seq;return typeof s==='number'?s:-1}
function visibleMessages(events){if(typeof noteSessionPaths==='function')noteSessionPaths(events);const out=[],steps=new Map(),turns=new Map();let seqOf=-1,hq=null;const eventTime=record=>{const source=record&&(record.event||record),t=source&&source.time;return typeof t==='number'&&Number.isSafeInteger(t)&&t>0?t:undefined};function ensureTurn(d){const key=turnKeyOf(d),existing=turns.get(key);if(existing)return existing;const created={nodes:[],closed:false,key:key,_seq:seqOf};turns.set(key,created);out.push({turn:created});return created}function jb(d){const key=stepKey(d);if(!steps.has(key)){const node={role:'assistant',blocks:[],streaming:true,_step:d.step,_seq:seqOf};steps.set(key,node);ensureTurn(d).nodes.push(node)}return steps.get(key)}for(const entry of events){seqOf=eventSeq(entry);const e=entry.event||entry,d=e.data||{},t=String(e.type||'').toLowerCase();if(t==='turn/start'){const turn=ensureTurn(d);turn.started=true;turn.closed=false;hq=turn;continue}if(t==='user/message'){const message=d.message||d;if(message.source?.kind==='user'){const blocks=contentBlocks(message.content).filter(block=>block.kind==='text'||block.kind==='image'||block.kind==='file');if(blocks.length){const row={role:'user',blocks,_seq:seqOf,messageTime:eventTime(e),_msgKey:'u:'+seqOf};if(hq&&hq.started&&!hq.closed){row._inTurn=true;(hq.steers||(hq.steers=[])).push({seq:seqOf,time:eventTime(e),row:row})}else out.push(row)}}else{const s=message.source;if(s&&s.kind==='bot'){if(!s.deferred&&!s.resumed&&!s.retried&&['request','reply','report','stopped'].indexOf(String(s.role||''))>=0){const who=String(s.senderName||s.name||'');if(who){out.push({role:'event',blocks:[{kind:'divider',text:who}],peer:s.senderSessionId,_seq:seqOf})}}}}continue}if(t==='deliverables/presented'){const files=Array.isArray(d.files)?d.files.filter(f=>f&&typeof f.path==='string'&&f.path):[];if(files.length)out.push({role:'assistant',blocks:[{kind:'presented',files}],_seq:seqOf});continue}if(t==='assistant/chunk'){const chunk=d.chunk||{};if(chunk.type!=='text-delta'&&chunk.type!=='reasoning-delta')continue;const node=jb(d),kind=chunk.type==='text-delta'?'text':'reasoning',qh=kind+':'+String(chunk.index??0);let block=node.blocks.find(item=>item?._streamKey===qh);if(!block){block={kind,text:'',_streamKey:qh,_seq:seqOf,_time:eventTime(e),_bi:(typeof chunk.index==='number'?chunk.index:0)};node.blocks.push(block)}block.text+=chunk.text||chunk.delta||'';continue}if(t==='assistant/message'){const node=jb(d),turn=ensureTurn(d),wu=eventTime(e),blocks=contentBlocks(d.message?.content).map(block=>({...block,_seq:seqOf,_time:wu}));node.blocks=blocks;node.streaming=false;node.messageTime=eventTime(e);turn.usage=d.usage;continue}if(t==='tool/call'){const node=jb(d);if(!node.blocks.some(block=>block?.kind==='tool'&&block.id===d.callId))node.blocks.push({kind:'tool',id:d.callId,name:d.name,args:d.arguments,status:'running',_seq:seqOf,_time:eventTime(e)});continue}if(t==='tool/result'){const node=jb(d),message=d.message||{},content=Array.isArray(message.content)?message.content:[],inner=content.find(block=>block?.type==='tool-result'),id=message.toolCallId||message.source?.callId||inner?.toolCallId||d.callId;let tool=id?node.blocks.find(block=>block?.kind==='tool'&&block.id===id):node.blocks.slice().reverse().find(block=>block?.kind==='tool'&&block.status==='running');if(!tool){tool={kind:'tool',id:id||'tool',name:d.name||message.name||'tool',args:'',status:'running',_seq:seqOf,_time:eventTime(e)};node.blocks.push(tool)}const failed=d.error||d.isError||message.isError||inner?.isError;tool.status=failed?'error':'done';const rows=(inner?(inner.content||[]):content).filter(block=>block?.type==='text'&&typeof block.text==='string');tool.result=rows.map(block=>block.text).join('\n');node.streaming=false}if(t==='turn/end'){const turn=ensureTurn(d),reason=d.reason||{},kind=String(reason.kind||'completed');let label='',detail='';if(kind==='error'){label=L.turnError;detail=reason.error?.message||reason.error?.code||'';const jv=turnKeyOf(d);const retried=jv?turnRetryMax.get(jv):undefined;if(retried){turnRetryMax.delete(jv);detail=L.retryFailed.replace('{n}',String(retried))+(detail||'')}}else if(kind==='aborted'){label=L.turnAborted;detail=reason.reason?.message||''}else if(kind==='blocked'){label=L.turnBlocked}else if(kind==='max-tokens'){label=L.turnMaxTokens}else if(kind==='interrupted'){label=L.turnInterrupted}if(label){out.push({role:'turn-error',blocks:[{kind:'turn-error',label,detail}]})}turn.closed=true;hq=null}}
  const rendered=[];for(const item of out){if(item.role==='user'){rendered.push(item);continue}if(item.role==='turn-error'||item.role==='event'){rendered.push(item);continue}if(item.role==='assistant'&&!item.turn){rendered.push(item);continue}const turn=item.turn,live=!turn.closed;let group=[],segment=0,lastText=-1,lastTime=undefined,uw=0,row=null;
const push=block=>{if(!row){row={role:"assistant",turnProcess:true,turnKey:turn.key,segment,blocks:group,streaming:live,_seq:turn._seq};rendered.push(row)}group.push(block)};
const jw=done=>{if(!row)return;row.streaming=done?false:live;row=null;group=[];segment+=1};
  // A steered (queued) message is spliced into the turn the host was already
// running, so it belongs where it arrived: the transcript is cut there — one
// process card above the bubble, a new one below — instead of the bubble being
// dragged over the whole turn's work (2026-10-22 live report: 「他把我后面补充
// 的消息，就顶到了思考条和工具条之上去了」) or left under the final answer.
// Ordering uses the host's own record stamps on both sides, falling back to seq
// when a record carries none; no phone clock is involved.
const steers=(turn.steers||[]).slice().sort((a,b)=>a.seq-b.seq);let jm=0;const kz=(seq,time)=>{while(jm<steers.length){const steer=steers[jm];let leads;if(typeof time==='number'&&time>0&&typeof steer.time==='number'&&steer.time>0)leads=steer.time===time?(typeof seq==='number'&&typeof steer.seq==='number'&&steer.seq<seq):steer.time<time;else leads=typeof seq==='number'&&seq>=0&&typeof steer.seq==='number'&&steer.seq>=0&&steer.seq<seq;if(!leads)return;jw(true);rendered.push(steer.row);jm+=1}};
// Reasoning shares the turn's process card with its tools (user 2026-12-14:
// default folded, tap to read), so one turn draws one aggregate card.
for(const node of turn.nodes){const jx=live&&!!node.streaming;const list=node.blocks||[];kz(node._seq,list[0]&&list[0]._time);for(let bi=0;bi<list.length;bi+=1){const block=list[bi];if(!block)continue;kz(block._seq,block._time);if(block.kind==="tool"||block.kind==="reasoning"){push(block);continue}if((block.kind==="text"&&block.text)||block.kind==="image"||block.kind==="file"){const message={role:"assistant",streaming:jx,blocks:[block],_seq:node._seq,messageTime:node.messageTime,openKey:turn.key+"#think"+uw++};const bidx=typeof block._bi==="number"?block._bi:bi;const tkey=turn.key==null?"":String(turn.key);const stp=node._step;if(tkey&&stp!==undefined&&stp!==null){message._msgKey="a:"+tkey+":"+stp+":"+bidx}else{const src=typeof block._seq==="number"?block._seq:(typeof node._seq==="number"?node._seq:0);message._msgKey="afb:"+src+":"+bi}lastText=rendered.push(message)-1;lastTime=node.messageTime}}}jw(false);while(jm<steers.length){rendered.push(steers[jm].row);jm+=1}if(lastText>=0){rendered[lastText].messageTime=lastTime}}
  return orderUserBubblesByTime(rendered).filter(message=>message.blocks?.length)}
  function orderUserBubblesByTime(a){const ok=v=>typeof v==='number'&&v>0;for(let i=a.length-1;i>0;i-=1){const at=a[i].messageTime;if(a[i].role!=='user'||!ok(at)||a[i]._inTurn||jr.has(a[i]._seq))continue;let d=-1,w=false,j=i-1;while(j>=0){const r=a[j];if(r.role==='user'){if(ok(r.messageTime)){w=true;if(r.messageTime<=at){d=j+1;break}}j-=1;continue}let s=j;while(s>0&&a[s-1].role!=='user')s-=1;let e=j,h=false;for(let p=j;p>=s;p-=1){if(!ok(a[p].messageTime))continue;w=true;if(a[p].messageTime<=at){d=e+1;h=true;break}e=p-1}if(h)break;j=s-1}const o=j+1;if(d<0&&w)d=0;if(d>=0){while(d<i&&!ok(a[d].messageTime))d+=1;if(d>=i)d=o}if(d>=0&&d!==i)a.splice(d,0,a.splice(i,1)[0])}return a}
/**
 * A drawn message row (brief §6.2): a user bubble, or an assistant reply line.
 * Folded process cards (turnProcess), presented-file cards, dividers and turn
 * errors are not messages and are never counted.
 */
function isMessageRow(row){if(!row)return false;if(row.role==='user')return true;if(row.role!=='assistant')return false;if(row.turnProcess===true)return false;const bs=Array.isArray(row.blocks)?row.blocks:[];for(const b of bs){if(!b)continue;if(b.kind==='text'&&b.text)return true;if(b.kind==='image'||b.kind==='file')return true}return false}
/**
 * Stable message-row keys for one session: session id + the row's own identity
 * (`_msgKey`). A step split across the newest tail and an older page, and a
 * streaming chunk versus its final message, share one key (brief §6.3).
 */
function messageKeys(sessionId,events){const out=new Set();for(const row of visibleMessages(events)){if(!isMessageRow(row))continue;if(row._msgKey)out.add(sessionId+'|'+row._msgKey)}return out}
/**
 * R4：冷启动预载消息数（stageSummary.messages）——本次冷启动预载的这批尾巴实际携带的用户可读
 * 消息条数（change 2026-11-23-fix-pocket-preload-count-truth，用户 2026-11-23 拍板
 * 改口径：数字与文案「N 条消息」同名同义，不再按屏折算）。
 *
 * 唯一取数路径就是这一条：桥侧 `capBootPayload` 按字节裁下的尾巴归并成 `visibleMessages`
 * （页面真正拿来画的那一份），数它的气泡行就是包里携带的条数——所以卡上的数与点开
 * 看到的同源，与屏像素彻底脱钩。`turn-error` / `event` 行不是可读气泡，不计；计数
 * 单位是消息条（text/image/file 等用户可读气泡），不是屏单位。
 *
 * `preloaded set` 指这一次冷启动预载的那批会话（桥侧 `bootTailIds`）：后台补齐、上下翻页
 * 拿回的历史都不算这一次预载。
 */
export function countVisibleMessageUnits(tails) {
  if (!tails || typeof tails !== 'object') return 0
  let total = 0
  for (const key of Object.keys(tails)) {
    const tail = tails[key]
    if (!tail || tail.error || !Array.isArray(tail.events)) continue
    for (const row of visibleMessages(tail.events)) {
      if (row && (row.role === 'user' || row.role === 'assistant')) total += 1
    }
  }
  return total
}
// 「这次预加载了多少条消息」的唯一口径，数的是这一次预载的那批尾巴（桥侧 `bootTailIds`）。
// 「没数完」只剩一种：请求了的会话没答回或带着 error——没有「被 30 截断」这一档了
// （2026-11-22 用户拍板：同步了多少就显示多少，宁可偏小）。
// 没数完、没有参与预载的会话时一律留白（null），该读数宁可不出也不写一个看着像真读数的
// 0；真有 0 条仍写 0（实测值）。R2.7：卡上读数只许来自桥下发的同一次投影——页面不自算，
// 自算的那一套正是数字对不上的根（49 vs 4、4 vs 6、4 vs 64，见 2026-10-21 用户原话）。
export function preloadMessageCount(tails, complete) {
  if (complete !== true) return null
  if (!tails || typeof tails !== 'object') return null
  if (Object.keys(tails).length === 0) return null
  return countVisibleMessageUnits(tails)
}
/**
 * @param {{locale: string, boot?: string|null, icon?: string|null, nonce?: string|null}} options
 */
function renderMobileDocument({ locale, boot = null, icon = null, nonce = null, bootState = null, probeEnabled = null }) {
  const zh = /^zh/i.test(String(locale || ''))
  // 三张过渡卡的文案唯一来源（判据 R15-4.5）：副标题与末格值在这一份表里取值，
  // 客户端脚本注入同一份 JSON，仓里因此不可能有第二套文案。
  const tx = transitionCopy(zh)
  // The icon lands inside src="…" attributes in several spots below; callers
  // pass a bridge-built data URI, but the parameter is sanitized once here so
  // a stray quote cannot break out of the attribute anywhere (audit C-P1-5).
  const safeIcon = icon ? escapeHtml(String(icon)) : null
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : ''
  // 诊断开关（V9–V12）：服务端把本次装载的权威开关放进 head 的第一个内联脚本，
  // 复用同一个 <script> 而不是再加一份包装（薄文档 21,000 B 上限）。
  // __P=1 开、__P=0 关；没有这个变量＝这份文档没带开关（静态资产页），客户端
  // 回落到 URL + 6 小时凭据的老规则。__S 是「app.js 已经开始执行」的哨兵，
  // 由应用的第一条语句置位，bootstrap 用它避免首份脚本中途出错时再注入第二份。
  const probeInit = typeof probeEnabled === 'boolean' ? `var __P=${probeEnabled ? '1' : '0'};` : ''
  const bootScript = boot
    ? `<script${nonceAttr}>window.__POCKET_BOOT__=${escapeScriptJson(boot)}</script>`
    : ''
  // 判据 N2（2026-11-06 首帧裁决卡）：文档形状必须对页面外显。薄文档（boot=handoff）
  // 没有 payload，页面若只能靠「有没有 __POCKET_BOOT__」猜，就分不清「薄文档」与
  // 「普通无数据文档」，也就无从在 stash 缺失时立刻自取 /api/boot（见 bootstrap 里
  // handoffDoc && !handoff 那一段）。只发形状名，不带任何数据。
  const bootStateName = bootState ? String(bootState) : ''
  const bootStateScript = bootStateName
    ? `<script${nonceAttr}>window.__POCKET_BOOT_STATE__=${escapeScriptJson(JSON.stringify(bootStateName))}</script>`
    : ''
  // A document that ships its own list rows paints the landing from the first byte:
  // nothing is left to "connect to" before the reader can act, so it must not open
  // on the connecting dot/copy. Only documents without boot data keep that state;
  // the bare static page (mobilePageAssets renders it with no boot) is unchanged.
  // 判据 C2（首帧裁决卡）：薄文档同样是「数据已付过账、正在路上」，不是通道未连，
  // 因此首帧也不许挂「正在连接」——否则热态页面顶栏在真机上长期停在连接文案。
  const readyBoot = (typeof boot === 'string' && boot.includes('"ws":') && boot.includes('"sess":')) || bootStateName === 'handoff'
  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head>
  <script${nonceAttr}>${probeInit}(function(){
var report=function(e){try{e=e||{};var t=e.target||{},src=t.src||t.href||e.filename||'',msg=e.message||e.type||'',d='src='+src+' msg='+msg+' ready='+document.readyState;if(navigator.sendBeacon)navigator.sendBeacon('/__diag',JSON.stringify({tag:'bootErr',detail:d}))}catch(_){}};
window.__pocketBootErr=report;
window.onerror=function(m,s,l,c,e){report(e||{message:m,filename:s})};
window.addEventListener('error',function(e){report(e)},true);
})();</script>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-visual">
  <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)">
  <meta name="theme-color" content="#141416" media="(prefers-color-scheme:dark)">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="DSH Pocket">
  <link rel="icon" href="${safeIcon || '/app-icon'}">
  <link rel="apple-touch-icon" href="${safeIcon || '/app-icon'}">
  <link rel="manifest" href="/manifest.json">
  <title>DSH Pocket</title>
  <style>
:root{color-scheme:light;--sab:env(safe-area-inset-bottom);--fm:ui-monospace,SFMono-Regular,Menlo,monospace;--p:#fff;--k:#18191c;--y:#6b7076;--w:#e5e7eb;--b:1px solid var(--w);--e:1px solid color-mix(in srgb,#e34d59 35%,var(--l));--m:var(--y);--s:var(--s1);--h:var(--v);--l:var(--w);--i:var(--k);--a:var(--p);--q:var(--z);--c:var(--c1);--d:var(--g1);--c1:#fff;--v:#f2f3f5;--s1:#f7f7f5;--z:#4d6bfe;--g1:#c62f3c;--pinRowBg:#f2f5ff;--pinRowLine:#c9d5ff;--t1:0px;--j:0px;--g:0px;--f:64px;--mw:min(300px,calc(100vw - 28px));--sat:env(safe-area-inset-top);--r:rotate(360deg);--bs:0 2px 10px #0000001f}
/* 2026-10-28 主按钮统一反色（DESIGN.md「The Inverted Primary Rule」）：这里原先把 primary
系控件覆盖成「品牌蓝底 + 白字」（深色 3.22:1，不达 AA）的五条规则已删；反色值改由
:841 button.primary 的 --k/--p 自动得出（深色 #f5f5f6 底 / #141416 字 = 16.89:1）。
浅色规则一字未动。判据见历史样式设计记录。 */
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--p:#141416;--k:#f5f5f6;--y:#95979d;--w:#303034;--c1:#1d1d20;--v:#29292d;--s1:#202023;--z:#6f86ff;--g1:#ff9ba1;--pinRowBg:#1b1d2b;--pinRowLine:#3a4270}.composer .primary:disabled{background:var(--s1);border-color:var(--w);color:var(--y);box-shadow:none}.primary.cancel{background:color-mix(in srgb,var(--g1) 16%,var(--c1));border-color:color-mix(in srgb,var(--g1) 42%,var(--w));color:var(--g1)}.settings-trigger[aria-expanded=true]{border-color:var(--z);background:var(--v);color:var(--z)}.question-option.selected{border-color:var(--z);background:color-mix(in srgb,var(--z) 10%,var(--s1))}.toast{background:#232428;color:var(--k);border:1px solid var(--w);box-shadow:0 4px 16px #00000059}}
*{box-sizing:border-box}html,body{height:100%;overflow:hidden}body{margin:0;background:var(--a);color:var(--i);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
button,input,textarea,select{font:inherit}.shell{max-width:760px;height:var(--app-height,100dvh);margin:auto;padding:calc(6px + var(--sat)) 14px calc(8px + var(--sab));display:flex;flex-direction:column}
header{height:48px;display:flex;flex:none;align-items:center;justify-content:space-between;padding:0 3px}.brand{font-size:15px;font-weight:600;display:flex;align-items:center;gap:8px}.status{width:8px;height:8px;border-radius:50%;margin-right:4px;background:#35a867;box-shadow:0 0 0 0 #35a8676b;animation:connectedPulse 1.8s ease-out infinite}.status.connecting{background:var(--m);animation:none}.status.error-state{background:#e34d59;animation:none}.status.degraded{background:#c08400;animation:none}.status-text{flex:none;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:1.25;color:var(--m);text-align:right}@keyframes connectedPulse{70%{box-shadow:0 0 0 7px #35a86700}100%{box-shadow:0 0 0 0 #35a86700}}
.view{display:none;min-height:0}.view.active{display:flex;flex:1;flex-direction:column}.toolbar{display:flex;flex:none;gap:8px;align-items:center;padding:12px 0}.toolbar select{flex:1;min-width:0}#sessionsView{padding-top:2px}.switch-overlay{position:fixed;inset:0;background:var(--a);z-index:99;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px;text-align:center}.switch-overlay[hidden]{display:none}.switch-overlay .card{width:100%;max-width:340px}.switch-overlay .brand{justify-content:center;margin:0;font-size:13px;font-weight:600;opacity:.8}.switch-overlay .brand em{font-style:normal;font-weight:500;opacity:.75}.switch-overlay h1{font-size:24px;font-weight:600;margin:0 0 8px;color:var(--i)}.switch-overlay p{margin:0;color:var(--m);font-size:14px}.boot-steps{margin:18px auto 0;text-align:left}.boot-step{display:flex;align-items:center;color:var(--m);opacity:.4;transition:opacity .2s ease,color .2s ease;font-size:13px;padding:6px 0}.boot-step.is-active{opacity:1;color:var(--i);font-weight:600}.boot-step.is-done{opacity:.6;color:var(--m)}.boot-step.is-done .boot-step-label{text-decoration:line-through;text-decoration-color:var(--q);text-decoration-thickness:1.5px}.boot-step-label{flex:1}.boot-step.is-active::before{content:'';flex:none;width:13px;height:13px;margin-right:9px;border:2px solid var(--l);border-top-color:var(--q);border-radius:50%;animation:bspin .7s linear infinite}.boot-step:not(.is-active){padding-left:22px}@keyframes bspin{to{transform:var(--r)}}#bootOverlay{touch-action:none}.boot-tail{margin-left:auto;font-size:12px;opacity:.85;font-variant-numeric:tabular-nums}#bootOverlay .card{position:relative}#bootOverlay #bootNote,#bootOverlay #bootFail{position:absolute;left:0;right:0;top:100%;margin:12px 0 0}#bootOverlay #bootFail{color:var(--d);font-size:13px;line-height:1.5}#syncOverlay .sync-error{margin:12px 0 0;color:var(--d);font-size:13px}#syncOverlay .older-row{display:block;margin:12px auto 0}.workspaces{display:grid;grid-auto-rows:min-content;gap:10px;flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:2px 0 74px;transition:opacity .18s ease}.workspaces.is-refreshing{opacity:.55}.ws-card{border:var(--b);border-radius:16px;background:var(--c);overflow:hidden}.ws-head{display:flex;align-items:center;gap:2px}.ws-toggle{flex:1;min-width:0;display:flex;align-items:center;gap:7px;text-align:left;background:#0000;border:0;padding:11px 4px 11px 12px}.ws-chevron{flex:none;display:grid;place-items:center;color:var(--m);transition:transform .2s ease}.ws-card.expanded .ws-chevron{transform:rotate(90deg)}.ws-name{min-width:0;flex:1;font-size:15px;font-weight:620;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left}.ws-last{flex:none;display:grid;place-items:center}.ws-last svg{width:16px;height:16px}.ws-last.is-running{color:var(--q)}.ws-last.is-done{color:#35a867}.ws-last.is-blank{color:var(--m)}.ws-last.is-awaiting{color:#c08400}.ws-last.is-unknown{color:var(--m)}.ws-last.is-error{color:var(--d)}.ws-last-time{flex:none;color:var(--m);font-size:11px;font-variant-numeric:tabular-nums}.ws-flags{flex:none;display:flex;align-items:center;gap:6px;min-width:0;max-width:60%}.ws-status{flex:none;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.35;white-space:nowrap}.ws-status.is-new{color:#35a867;background:#35a8671f}.ws-status.is-awaiting{color:#c08400;background:#c0840021}.ws-status.is-error{color:var(--d);background:#dc50501f}.msg-tail{display:block;margin-top:6px;color:var(--y);font-size:11px;line-height:1.4;font-variant-numeric:tabular-nums}.message.user .msg-tail{text-align:right}.ws-new{flex:none;display:grid;place-items:center;width:44px;height:44px;margin-right:9px;border-radius:50%;border:var(--b);background:var(--s);color:var(--i)}.ws-new:active{background:var(--h)}.ws-body{display:none;padding:0 9px 10px}.ws-card.expanded .ws-body{display:block}.task-list{display:grid;gap:7px}.task-line{display:flex;align-items:center;gap:4px;min-width:0}.task-line>.task-row{flex:1;min-width:0}.task-pin{flex:none;display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:8px;padding:0;background:#0000;color:var(--y)}.task-pin:active{background:var(--v);color:var(--k)}.task-pin.is-pinned{color:#fff;background:var(--z);box-shadow:0 1px 3px #0000002e}.task-pin.is-pinned:active{background:var(--z);color:#fff}.task-pin.is-pinned svg path{fill:currentColor;stroke-width:2.2}.task-pin:disabled{opacity:.5;pointer-events:none}.task-row.is-pinned-row{background:var(--pinRowBg);border-color:var(--pinRowLine)}.task-row.is-pinned-row .task-status{color:var(--z)}.task-row{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;text-align:left;border:1px solid #0000;border-radius:12px;padding:9px 10px;background:var(--s)}.task-row:active{background:var(--h)}.task-status{flex:none;align-self:flex-start;height:20.25px;display:grid;place-items:center;width:26px;border-radius:50%}.task-copy{min-width:0;flex:1;display:grid;grid-template-columns:1fr auto;align-items:center}.task-copy strong{min-width:0;font-size:13.5px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.task-copy time{grid-column:1/-1;display:block;margin-top:1px;color:var(--m);font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.task-row.is-running .task-status{color:var(--q)}.task-row.is-done .task-status{color:#35a867}.task-row.is-blank .task-status{color:var(--m)}.task-row.is-error{background:color-mix(in srgb,#e34d59 10%,var(--s))}.task-row.is-error .task-status,.task-row.is-error .task-copy strong{color:var(--d)}.task-row.is-awaiting{background:#fdf3d3}.task-row.is-awaiting .task-status{color:#c08400}.is-running .spin{animation:spin .8s linear infinite}@media (prefers-color-scheme:dark){.task-row.is-awaiting{background:#c98a042b}.task-row.is-awaiting .task-copy strong{color:#f0c56b}}.ws-empty{padding:13px 10px;color:var(--m);font-size:12px;line-height:1.5;text-align:center}body.chat-open header{display:none}body.chat-open .shell{padding:var(--sat) 14px 0}#chatView{position:relative}.chat-toolbar{position:absolute;inset:0 0 auto;z-index:2;min-height:44px;padding:0;background:#0000;pointer-events:none}.back{display:grid;place-items:center;flex:none;width:44px;height:44px;border:var(--b)!important;border-radius:50%;padding:0!important;background:var(--c)!important;box-shadow:0 2px 8px #0000000f;pointer-events:auto}.back:hover{background:var(--h)!important}.back svg{display:block}
select,button,textarea{border:var(--b);background:var(--c);color:var(--i);border-radius:10px;padding:10px 12px}button{cursor:pointer;-webkit-tap-highlight-color:#0000}button:hover{background:var(--h)}button.primary{display:flex;align-items:center;justify-content:center;gap:6px;flex:none;min-width:68px;height:44px;border:1px solid var(--k);border-radius:13px;padding:0 11px 0 13px;background:var(--k);color:var(--p);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--p) 10%,#0000),0 2px 5px #00000024;transition:transform .14s ease,opacity .14s ease,box-shadow .14s ease}.primary svg{display:block;flex:none}.primary:hover:not(:disabled){background:var(--k);opacity:.88;transform:translateY(-1px)}.primary:active:not(:disabled){transform:translateY(0);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--p) 8%,#0000),0 1px 2px #0000001f}.primary:disabled{cursor:default;border-color:var(--w);background:var(--s1);color:var(--y);box-shadow:none}button.quiet{background:#0000}
.messages{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;overflow-anchor:none;display:flex;flex-direction:column;gap:0;padding:18px 4px}.messages.cv .msg-hist{content-visibility:auto;contain-intrinsic-size:auto 56px}.chat-open .messages{padding-top:4px;padding-bottom:calc(var(--f) + var(--j) + var(--g) + var(--t1))}.messages::before{content:'';flex:none;margin-top:auto}.message{max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--i);line-height:1.65}.message.user{align-self:flex-end;max-width:82%;background:var(--h);border-radius:22px;padding:9px 15px;margin:8px 0 14px}.message.assistant{align-self:stretch;padding:0 4px;margin:0}.message.assistant+.message.assistant{margin-top:12px}.message .role{display:none}
.markdown{white-space:normal}.markdown>*:first-child{margin-top:0}.markdown>*:last-child{margin-bottom:0}.markdown p{margin:0 0 10px}.markdown h1,.markdown h2,.markdown h3{line-height:1.3;margin:18px 0 8px}.markdown h1{font-size:22px}.markdown h2{font-size:19px}.markdown h3{font-size:16px}.markdown ul{margin:8px 0;padding-left:22px}.markdown pre{overflow:auto;background:var(--h);border:var(--b);border-radius:10px;padding:12px;font:13px/1.55 var(--fm)}.markdown code{background:var(--h);border-radius:5px;padding:2px 5px;font:13px var(--fm)}.markdown pre code{padding:0;background:none}.markdown a{color:var(--q)}.table-wrap{width:100%;overflow-x:auto;margin:10px 0}.markdown table{width:100%;min-width:420px;border-collapse:collapse;font-size:13px;line-height:1.5}.markdown th,.markdown td{padding:9px 10px;border:var(--b);text-align:left;vertical-align:top}.markdown th{background:var(--h);font-weight:600}.thinking{position:relative;margin:0;white-space:normal}.thinking summary{position:relative;min-height:34px;list-style:none;border-radius:6px;padding:5px 2px;color:var(--i);font-size:14px;line-height:24px;display:flex;align-items:flex-start;overflow:hidden}.thinking summary{cursor:pointer}.thinking summary:hover{background:var(--h)}.thinking summary::-webkit-details-marker{display:none}.activity-leading{width:16px;height:16px;display:grid;place-items:center;flex:none;margin-right:6px;color:var(--m)}.activity-leading svg{display:block}.activity-title{flex:none;font-weight:400}.activity-dot{width:2px;height:2px;margin:0 8px;border-radius:50%;background:var(--m);opacity:.7;flex:none}.activity-summary{position:relative;min-width:0;flex:1;color:var(--m);}.activity-chevron{width:16px;height:16px;display:grid;place-items:center;flex:none;color:var(--m);transition:transform .14s ease}.thinking[open] .activity-chevron{transform:rotate(90deg)}.thinking-body{padding:3px 0 7px 22px;color:var(--m);font-size:13px;line-height:22px}.process-line[data-state=error] .activity-leading{color:var(--d)}.thinking[data-state=running] .activity-summary:after{content:'';position:absolute;inset:0 auto 0 -240px;width:240px;pointer-events:none;background:linear-gradient(90deg,#0000,color-mix(in srgb,var(--a) 72%,#0000),#0000);animation:activitySweep 2.6s ease-out infinite}.streaming:after{content:' ';display:inline-block;width:6px;height:15px;margin-left:2px;vertical-align:-2px;background:var(--q);animation:pulse .7s infinite alternate}.turn-status{height:26px;display:inline-flex;align-items:center;margin:0 4px 6px;pointer-events:none;color:#0000;-webkit-text-fill-color:#0000;background:linear-gradient(90deg,var(--q) 0%,var(--q) 40%,color-mix(in srgb,var(--q) 35%,var(--a)) 50%,var(--q) 60%,var(--q) 100%);background-position:100% 0;background-size:250% 100%;-webkit-background-clip:text;background-clip:text;font-size:14px;font-weight:600;white-space:nowrap;animation:deepDiveShimmer 1.8s linear infinite}.thinking[data-live] .activity-title,.process-line[data-live] .activity-title{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere;color:#0000;-webkit-text-fill-color:#0000;background:linear-gradient(90deg,var(--q) 0%,var(--q) 40%,color-mix(in srgb,var(--q) 35%,var(--a)) 50%,var(--q) 60%,var(--q) 100%);background-position:100% 0;background-size:250% 100%;-webkit-background-clip:text;background-clip:text;animation:deepDiveShimmer 1.8s linear infinite}
.process-line{position:relative;display:flex;align-items:flex-start;min-height:24px;white-space:normal;color:var(--m);font-size:14px;line-height:24px}.process-line .activity-title,.thinking summary .activity-title{flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere}.thinking-body .process-line{font-size:13px;line-height:22px}.thinking-body .tool-target{margin-left:6px;min-width:0;opacity:.75}.turn-status[data-warn="1"]{background:linear-gradient(90deg,#b7791f 0%,#b7791f 40%,color-mix(in srgb,#b7791f 35%,var(--a)) 50%,#b7791f 60%,#b7791f 100%)}
/* Process narration line (2026-10-21): one flat, non-tappable line per run
of tool work — "已读取文件 3 次，正在修改文件". The tool cards, the
per-call rows, the raw-details fold and the red/green diff rows were
removed together with the four display tiers the desktop handed down. */
#messages.pulling,#messages.animating{will-change:transform}#messages.animating{transition:transform .24s cubic-bezier(.22,1,.36,1)}#pullHint{position:absolute;left:0;right:0;top:8px;z-index:3;display:flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 16px;color:var(--m);font-size:12px;line-height:1.4;text-align:center;pointer-events:none;opacity:0;transform:translateY(-6px);transition:opacity .18s ease,transform .18s ease}#pullHint.visible{opacity:1;transform:translateY(0)}#pullHint.armed{color:var(--z)}#pullHint .older-spin{display:none}#pullHint.loading .older-spin{display:inline-block}#pullHint.visible+#messages>.older-row{display:none}
[hidden]{display:none!important}.message:empty{display:none}.composer{position:fixed;z-index:2;left:50%;bottom:0;transform:translateX(-50%) translateY(calc(-1*var(--kb,0px)));will-change:transform;width:min(760px,100%);padding:10px 14px calc(5px + var(--sab));background:linear-gradient(to bottom,#0000 0%,color-mix(in srgb,var(--p) 55%,#0000) 38%,var(--p) 100%);pointer-events:none}.composer-inner{min-height:58px;display:flex;gap:8px;align-items:flex-end;border:var(--b);border-radius:23px;padding:8px 8px 8px 16px;background:var(--c1);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--p) 70%,#0000),0 2px 8px #0000000f,0 14px 34px #0000000f;pointer-events:auto;transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease}.composer-inner:focus-within{border-color:color-mix(in srgb,var(--k) 28%,var(--w));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--p) 72%,#0000),0 3px 10px #00000014,0 18px 38px #00000014}.composer textarea{flex:1;height:44px;min-height:44px;max-height:150px;overflow-y:auto;resize:none;border:0;outline:0;border-radius:0;padding:9px 0;background:transparent;color:var(--k);caret-color:var(--z);font-size:16px;letter-spacing:-.01em}.composer textarea::placeholder{color:var(--y);opacity:.68}.composer .primary,.primary.cancel{width:44px;min-width:44px;border-radius:50%;padding:0;background:var(--k);border-color:var(--k)}.settings-trigger{display:grid;place-items:center;width:44px;min-width:44px;height:44px;border-radius:50%;padding:0;background:var(--s);color:var(--m)}.settings-trigger[aria-expanded=true]{border-color:var(--k);background:var(--k);color:var(--p)}.session-settings{position:absolute;right:8px;bottom:calc(76px + var(--t1));width:min(350px,calc(100vw - 28px));max-height:min(62vh,470px);overflow-y:auto;border:var(--b);border-radius:18px;padding:15px;background:var(--c);box-shadow:0 8px 26px #0000001a,0 24px 60px #0000001f;pointer-events:auto}.settings-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}.settings-head strong{font-size:15px;font-weight:650}.settings-close{display:grid;place-items:center;width:44px;height:44px;border:0;border-radius:50%;padding:0;background:#0000;color:var(--m);font-size:20px;line-height:1}.setting-field{display:block;margin-top:12px}.setting-field>span{display:block;margin:0 2px 5px 13px;color:var(--m);font-size:11px;font-weight:600;letter-spacing:.03em}.setting-pick{width:100%;height:46px;display:flex;align-items:center;gap:8px;padding:0 12px 0 13px;border:var(--b);border-radius:13px;background:var(--s);color:var(--i);font-size:15px;font-weight:550;letter-spacing:-.01em;text-align:left}.setting-pick>span{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.setting-pick i{flex:none;width:6px;height:6px;border-right:1.6px solid var(--m);border-bottom:1.6px solid var(--m);transform:rotate(45deg) translateY(-3px)}.setting-pick:active{background:var(--h)}.setting-pick[aria-expanded=true]{border-color:color-mix(in srgb,var(--i) 32%,var(--l));background:var(--c)}.setting-pick[aria-expanded=true] i{transform:rotate(225deg) translateY(-3px)}.setting-pick[disabled]{opacity:.55}.setting-list{margin-top:6px;max-height:min(42vh,300px);overflow-y:auto;border:var(--b);border-radius:13px;background:var(--c)}.setting-group{display:block;padding:9px 12px 3px;color:var(--m);font-size:11px;font-weight:600}.setting-opt{width:100%;min-height:44px;display:flex;align-items:center;gap:8px;padding:0 12px;border:0;border-top:var(--b);border-radius:0;background:#0000;color:var(--k);font-size:15px;text-align:left}.setting-group:first-child,.setting-group+.setting-opt,.setting-opt:first-child{border-top:0}.setting-opt:active{background:var(--v)}.setting-opt.is-on{color:var(--z);font-weight:600}.setting-opt.is-on::after{content:'✓';margin-left:auto;font-size:13px}.setting-note{margin:5px 2px 0;color:var(--m);font-size:11px;line-height:1.4}.setting-value{display:block;margin:0 2px 0 13px;color:var(--i);font-size:15px;font-weight:550;letter-spacing:-.01em}.settings-error{min-height:17px;margin-top:7px;color:var(--d);font-size:11px}.settings-loading{padding:14px 2px;color:var(--m);font-size:12px}.todo-dock{display:flex;flex-direction:column-reverse;align-items:flex-end;gap:6px;width:max-content;max-width:var(--mw);margin:0 0 8px auto;pointer-events:none}.goal-bar{flex:none;display:flex;flex-direction:column;gap:6px;margin:44px 0 6px;border:var(--b);border-radius:14px;background:var(--s);padding:9px 12px}.subagent-bar{position:fixed;right:12px;top:calc(6px + var(--sat));z-index:3;display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:var(--mw)}.subagent-head{display:flex;align-items:center;gap:6px;max-width:100%;min-height:32px;padding:6px 10px;background:var(--c);border:var(--b);border-radius:999px;box-shadow:var(--bs);text-align:left}.subagent-head:active{background:var(--h)}.subagent-chevron{flex:none;color:var(--m);transition:transform .2s ease}.subagent-head[aria-expanded="true"] .subagent-chevron{transform:rotate(90deg)}.subagent-pulse{flex:none;width:8px;height:8px;border-radius:50%;background:var(--m)}.subagent-head.has-running .subagent-pulse{background:var(--q);animation:pulse 1.1s ease-in-out infinite alternate}.subagent-head.has-error .subagent-pulse{background:var(--d)}.subagent-head.has-error.has-running .subagent-pulse{background:var(--d)}.subagent-title{display:none;font-size:13px;font-weight:620;color:var(--i);}.subagent-head[aria-expanded="true"] .subagent-title{display:block}.subagent-live{color:var(--q);font-size:11.5px;font-weight:600;white-space:nowrap}.subagent-err{flex:none;color:var(--d);font-size:11.5px;font-weight:600;white-space:nowrap}.subagent-rows{display:grid;grid-template-columns:minmax(0,1fr);gap:2px;padding:6px;width:var(--mw);max-height:min(52vh,340px);overflow-y:auto;overflow-x:hidden;touch-action:pan-y;overscroll-behavior:contain;border:var(--b);border-radius:14px;background:var(--c);box-shadow:0 8px 28px #0000002e}.subagent-row{display:flex;align-items:center;gap:8px;width:100%;min-width:0;max-width:100%;min-height:38px;padding:6px 8px;border:0;border-radius:10px;background:var(--s);text-align:left;overflow:hidden}.subagent-row:active{background:var(--h)}.subagent-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--m)}.subagent-row.is-running .subagent-dot{background:var(--q);animation:pulse 1.1s ease-in-out infinite alternate}.subagent-row.is-unknown .subagent-dot{background:var(--q);opacity:.5}.subagent-row.is-error .subagent-dot{background:var(--d)}.subagent-label{min-width:0;flex:1;font-size:13px;color:var(--i);}.subagent-row time{flex:none;color:var(--y);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}.subagent-note{flex:none;margin:6px 0 0;padding:7px 12px;color:var(--m);font-size:12px;text-align:center}body.subagent-open #composer,body.subagent-open #questionComposer{display:none}.subagent-stop{position:fixed;right:18px;bottom:calc(18px + var(--sab));z-index:3;height:44px;box-shadow:0 4px 14px #0000002e;display:grid;place-items:center}.subagent-stop:active{transform:scale(.94)}body.subagent-open .messages{padding-bottom:calc(72px + env(safe-area-inset-bottom))}body.subagent-open .scroll-anchors{bottom:calc(72px + env(safe-area-inset-bottom))}.goal-bar.is-blocked{border-color:var(--d)}.goal-phase{flex:none;font-size:11px;color:var(--q);border:var(--b);border-radius:999px;padding:1px 8px}.goal-phase.is-blocked{color:var(--d)}.goal-head{display:flex;align-items:center;gap:8px;min-width:0}.goal-fold{flex:none;display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:8px;background:#0000;color:var(--m);pointer-events:auto}.goal-fold svg{transition:transform .16s ease}.goal-bar.is-folded .goal-fold svg{transform:rotate(180deg)}.goal-text{min-width:0;font-size:13px;font-weight:620;letter-spacing:-.01em;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;pointer-events:auto}.goal-bar.is-folded .goal-text{display:none}.goal-back{flex:none;display:grid;place-items:center;width:30px;height:30px;border:0;border-radius:8px;background:#0000;color:var(--m);pointer-events:auto}.goal-back[disabled]{opacity:.4}.goal-rounds{flex:none;color:var(--m);font-size:11px;font-variant-numeric:tabular-nums}.goal-actions{flex:none;display:flex;gap:2px;align-items:center;margin-left:auto;justify-content:flex-end}.goal-bar .queue-edit-box{width:100%;min-height:40px;max-height:40vh;overflow-y:auto;resize:none;border:var(--b);border-radius:10px;background:var(--c1);color:var(--k);padding:8px 9px;font:inherit;font-size:13px;line-height:1.5;pointer-events:auto}.queue-dock{flex:none;margin:0 0 8px;border:var(--b);border-radius:14px;background:var(--s);overflow:hidden;pointer-events:none}.queue-header{display:flex;gap:7px;align-items:center;padding:8px 12px 0}.queue-title{font-size:12.5px;font-weight:620}.queue-list{display:grid;gap:6px;max-height:180px;overflow-y:auto;padding:7px 12px 9px;pointer-events:none}.queue-item{min-width:0;display:flex;gap:7px;align-items:baseline;border:var(--b);border-radius:10px;padding:6px 9px;background:var(--c)}.queue-text{min-width:0;flex:1;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.queue-chip{flex:none;color:var(--m);font-size:11px}.queue-actions{flex:none;display:flex;gap:2px}.queue-act{flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:8px;border:0;background:#0000;color:var(--m);pointer-events:auto}.queue-act:active{background:var(--h);color:var(--i)}.queue-act.is-danger{color:var(--d)}.queue-act[disabled]{opacity:.4}.composer .queue-edit-box{width:100%;min-height:64px;resize:vertical;border:1px solid var(--w);border-radius:10px;background:var(--c1);color:var(--k);padding:8px 9px;font:inherit;font-size:13px;line-height:1.45;pointer-events:auto}.queue-edit-row{display:flex;gap:8px;justify-content:flex-end;padding:2px 1px 0}.queue-item.is-editing{display:block}.queue-edit-btn{border:var(--b);border-radius:9px;background:var(--s1);color:var(--k);padding:5px 14px;font:inherit;font-size:12.5px;pointer-events:auto}.queue-edit-btn[data-queue-action=cancel]{color:var(--y)}.queue-edit-btn.is-primary{color:var(--k);font-weight:650}.queue-edit-btn[disabled]{opacity:.4}.todo-header{display:flex;align-items:center;gap:6px;height:44px;max-width:100%;border:var(--b);border-radius:999px;padding:0 12px;background:var(--c);box-shadow:var(--bs);text-align:left;pointer-events:auto}.todo-header:active{background:var(--h)}
.todo-progress{min-width:0;flex:1;color:var(--m);font-size:12px;}.todo-lead{display:grid;place-items:center;width:16px;height:16px;flex:none;color:var(--m)}.todo-chevron{display:grid;place-items:center;flex:none;color:var(--m);transition:transform .2s ease}.todo-header[aria-expanded=true] .todo-chevron{transform:rotate(90deg)}.todo-title{font-size:13px;font-weight:600;min-width:0}.todo-list{display:grid;gap:2px;max-height:min(52vh,340px);overflow-y:auto;overflow-x:hidden;touch-action:pan-y;overscroll-behavior:contain;margin:0;padding:6px;width:var(--mw);list-style:none;border:var(--b);border-radius:14px;background:var(--c);box-shadow:0 8px 28px #0000002e;pointer-events:none}.todo-item{min-width:0;display:flex;align-items:center;gap:9px;color:var(--m);font-size:13px}.todo-item[data-status=in_progress]{color:var(--i)}.todo-glyph{display:grid;place-items:center;width:16px;height:16px;flex:none}.todo-item[data-status=completed] .todo-glyph{color:#35a867}.todo-item[data-status=in_progress] .todo-glyph{color:var(--q);animation:spin 1s linear infinite}.todo-content{min-width:0;}.primary[hidden]{display:none}.question-composer{position:absolute;z-index:3;inset:auto 0 0;padding:10px 0 5px;pointer-events:none}.question-shell{max-height:min(70vh,580px);display:flex;flex-direction:column;border:var(--b);border-radius:23px;background:var(--c);box-shadow:0 4px 16px #00000014,0 22px 54px #0000001a;overflow:hidden;pointer-events:auto}.question-top{display:flex;align-items:center;gap:9px;flex:none;padding:13px 16px 10px;border-bottom:1px solid var(--l)}.question-mark{display:grid;place-items:center;width:24px;height:24px;border-radius:8px;background:var(--s);color:var(--i)}.question-context{min-width:0;flex:1}.question-context strong{display:block;font-size:13px;font-weight:650}.question-context span{display:block;color:var(--m);font-size:11px}.question-close,.question-toggle{width:44px;height:44px;display:grid;place-items:center;border:0;border-radius:50%;padding:0;background:var(--s);color:var(--i);font-size:19px;line-height:1}.question-chevron{font-size:15px;line-height:1;font-weight:700}.question-shell.is-collapsed .question-chevron{transform:rotate(180deg)}.question-shell.is-collapsed .question-body,.question-shell.is-collapsed .question-error,.question-shell.is-collapsed .question-actions{display:none}body.question-open.question-collapsed .messages{padding-bottom:var(--question-h,120px)}.question-body{min-height:0;overflow-y:auto;padding:14px 16px 4px}.question-title{margin:0;font-size:17px;line-height:1.45;letter-spacing:-.015em;font-weight:620}.question-detail{margin-top:7px;color:var(--m);font-size:13px}.question-options{display:grid;gap:7px;margin-top:13px}.question-option{width:100%;display:flex;align-items:flex-start;gap:10px;border:var(--b);border-radius:13px;padding:10px 11px;background:var(--c1);text-align:left}.question-option.selected{border-color:var(--k);background:var(--s1)}.option-control{display:grid;place-items:center;width:19px;height:19px;flex:none;margin-top:1px;border:1px solid var(--y);border-radius:50%;font-size:11px}.multi .option-control{border-radius:6px}.question-option.selected .option-control{border-color:var(--k);background:var(--k);color:var(--p)}.option-copy{min-width:0;flex:1}.option-label{display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:14px}.recommendation{border-radius:999px;background:var(--s);color:var(--m);padding:1px 6px;font-size:10px}.option-description{display:block;margin-top:2px;color:var(--m);font-size:12px;line-height:1.45}.custom-label{display:block;margin:13px 1px 5px;color:var(--m);font-size:11px;font-weight:600}.question-custom{width:100%;min-height:54px;max-height:110px;resize:vertical;border:var(--b);border-radius:13px;padding:10px 11px;background:var(--s);outline:none}.question-custom:focus{border-color:color-mix(in srgb,var(--i) 35%,var(--l))}.question-error{min-height:18px;padding:5px 16px 0;color:var(--d);font-size:11px}.question-actions{display:flex;align-items:center;gap:7px;flex:none;padding:8px 12px 12px}.question-actions button{height:38px;padding:0 12px;border-radius:11px}.question-actions .spacer{flex:1}.question-countdown{flex:none;font-variant-numeric:tabular-nums;font-size:12px;line-height:1;padding:3px 7px;border-radius:999px;background:var(--chip-bg,#7f7f7f24);color:var(--y,#6b7280);white-space:nowrap}.question-actions .submit-answer{border-color:var(--k);background:var(--k);color:var(--p);font-weight:600}.question-actions button:disabled{opacity:.45;cursor:default}.question-open .messages{padding-bottom:min(64vh,520px)}.error{color:var(--g1);font-size:13px;margin:8px 0}#chatError{position:fixed;left:50%;bottom:calc(var(--f) + var(--j) + var(--g) + var(--t1));transform:translateX(-50%);z-index:4;width:max-content;max-width:min(688px,calc(100% - 28px));margin:0;padding:9px 40px 9px 13px;border:var(--e);border-radius:13px;background:color-mix(in srgb,#e34d59 9%,var(--c));color:#d23b47;font-size:12.5px;line-height:1.45;word-break:break-word;box-shadow:0 6px 18px #00000014}#chatError:empty{display:none}body.subagent-open #chatError{bottom:calc(72px + env(safe-area-inset-bottom))}.reconnect-bar{position:fixed;left:0;right:0;top:0;z-index:3;padding:calc(4px + var(--sat)) 14px 4px;text-align:center;font-size:11.5px;line-height:1.4;color:var(--m);background:color-mix(in srgb,var(--p) 70%,transparent);border-bottom:1px solid var(--l);pointer-events:none}.turn-error-bubble{display:flex;gap:9px;align-items:flex-start;margin:10px 0;padding:11px 13px;border:var(--e);background:color-mix(in srgb,#e34d59 9%,var(--c));border-radius:14px;color:#d23b47}.turn-error-bubble svg{flex:none;margin-top:1px}.turn-error-text{display:flex;flex-direction:column;gap:2px;min-width:0}.turn-error-title{font-size:14px;font-weight:600}.turn-error-detail{font-size:13px;line-height:1.45;word-break:break-word;opacity:.85}.toast{position:fixed;left:50%;top:calc(64px + var(--sat));z-index:5;transform:translate(-50%,-8px);background:var(--k);color:var(--p);border-radius:999px;padding:6px 11px;font-size:12px;opacity:0;pointer-events:none;transition:.18s ease}.toast.show{opacity:1;transform:translate(-50%,0)}@keyframes pulse{to{opacity:.35}}@keyframes spin{to{transform:var(--r)}}@keyframes activitySweep{0%{left:-240px}90%,to{left:100%}}@keyframes deepDiveShimmer{to{background-position:0 0}}@media(display-mode:standalone){.chat-open .messages{padding-bottom:calc(var(--f) + var(--j) + var(--g) + var(--t1))}.chat-open.question-open .messages{padding-bottom:min(64vh,520px)}.composer,.question-composer{padding-bottom:calc(5px + var(--sab))}}@media(prefers-reduced-motion:reduce){.skeleton,.status,.head-icon.spinning svg,.older-spin,.is-running .spin,.thinking[data-state=running] .activity-summary:after,.turn-status,.thinking[data-live] .activity-title,.process-line[data-live] .activity-title,.todo-item[data-status=in_progress] .todo-glyph{animation:none}.composer-inner,.primary,.plus-sheet,.ws-chevron,#pullHint,#messages.animating{transition:none}.boot-step.is-active::before{animation:none}}
/* Keep the popover anchored to its trigger; composer docks may grow behind it. */
/* body class queue-open (renderQueueDock) has no CSS consumer by design: the queue dock reserves its height via --g only (parent-card decision, do not re-litigate); todo-open below IS consumed by the .messages padding rules. */
#composer .session-settings{z-index:1;bottom:calc(76px + var(--j) + var(--g) + var(--t1))}
.tunnel-warn{margin:4px 16px 0;padding:0;background:#0000;color:var(--m);font-size:11px;line-height:1.3;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
body.tunnel-warn-open{--t1:18px}
.messages .turn-status{align-self:flex-start;flex:none;margin:3px 4px}
/* "load earlier" affordance: the transcript is paged by records, not by
screenfuls, so a short page still needs an explicit way to pull more. */
.older-row{flex:none;align-self:center;min-height:44px;margin:2px 0 10px;padding:7px 15px;border:var(--b);border-radius:999px;background:var(--s);color:var(--m);font-size:12px;line-height:1.4;white-space:nowrap}
.older-row:active{background:var(--h);color:var(--i)}
.older-row[disabled]{cursor:default;opacity:.72}
.older-spin{display:none;width:11px;height:11px;margin-right:6px;border:1.7px solid var(--l);border-top-color:var(--m);border-radius:50%;vertical-align:-1px;animation:olderSpin .7s linear infinite}
.older-row.busy .older-spin{display:inline-block}
@keyframes olderSpin{to{transform:var(--r)}}
.earlier-feed{flex:none;display:flex;flex-direction:column}
.earlier-divider{display:flex;align-items:center;gap:8px;margin:10px 2px 6px;color:var(--m);font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.earlier-divider::before,.earlier-divider::after{content:'';flex:1;height:1px;background:var(--l)}
.earlier-event{display:inline-block;padding:2px 8px;border:var(--b);border-radius:999px;color:var(--m);font-size:11px}
.earlier-msg{opacity:.92}
/* 10-15 撤 CV：读数见 flow 卡 design §2.1；重试走 .cv 门。*/
.scroll-anchors{position:fixed;right:12px;bottom:calc(var(--f) + var(--j) + var(--g) + var(--t1) + 16px);z-index:2;transform:translateY(calc(-1*var(--kb,0px)));display:grid;gap:8px;justify-items:end;pointer-events:none}
.anchor-fab{pointer-events:auto;padding:0;display:grid;place-items:center;width:38px;height:38px;border:var(--b);border-radius:999px;background:var(--c);color:var(--i);box-shadow:var(--bs);opacity:0;visibility:hidden;transform:translateY(4px);transition:opacity .12s ease,transform .12s ease,visibility .12s ease}
.anchor-fab.show{opacity:1;visibility:visible;transform:none}
.anchor-fab:active{background:var(--h)}
@media(prefers-reduced-motion:reduce){.anchor-fab{transition:none}.workspaces{transition:none}}
/* Session unread dot (same change): a row whose last activity postdates the last
time this phone opened that session, excluding the focused and running ones.
One 6px token-coloured dot on the status glyph. */
.task-status{position:relative}
.task-row.is-unread .task-status::after{content:'';position:absolute;top:-2px;right:-3px;width:6px;height:6px;border-radius:50%;background:var(--d)}
.older-row.is-unread{position:relative}
.older-row.is-unread::after{content:'';position:absolute;top:calc(50% - 3px);right:9px;padding:3px;border-radius:50%;background:var(--d)}
.loading-failed{display:grid;gap:10px;place-items:center;margin:auto;padding:18px 10px;color:var(--m);font-size:13px;text-align:center}
.loading-failed p{margin:0}
/* content sticks to the bottom via the .messages::before margin-top:auto spacer */
.head-expiry{flex:none;margin-left:2px;padding:2px 7px;border-radius:999px;background:var(--s);color:var(--m);font-size:10px;line-height:1.5;white-space:nowrap;font-variant-numeric:tabular-nums}
.head-icon{flex:none;display:grid;place-items:center;width:44px;height:44px;border:0;border-radius:50%;background:#0000;color:var(--m);padding:0}
.head-icon:active{background:var(--h);color:var(--i)}
.head-icon.spinning svg{animation:headSpin .55s linear infinite}
@keyframes headSpin{to{transform:var(--r)}}
.plus-trigger{display:grid;place-items:center;width:44px;min-width:44px;height:44px;border-radius:50%;padding:0;background:var(--s);color:var(--m)}
.plus-trigger:active{background:var(--h)}
.draft-strip{display:flex;gap:8px;overflow-x:auto;padding:0 2px 8px;pointer-events:auto}
.draft-strip:empty{display:none;padding:0}
.draft-card{position:relative;flex:none;width:64px;height:64px;border:var(--b);border-radius:12px;background:var(--s);overflow:hidden}
.draft-card img{width:100%;height:100%;object-fit:cover;display:block}
.draft-file{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:100%;height:100%;padding:6px;color:var(--i)}
.draft-file svg{width:22px;height:22px;color:var(--m);flex:none}
.draft-file .draft-file-name{max-width:56px;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.draft-meta{position:absolute;left:0;right:0;bottom:0;padding:2px 3px;font-size:9px;color:#fff;background:#00000073;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.draft-remove{position:absolute;top:3px;right:3px;width:26px;height:26px;border:0;border-radius:50%;padding:0;background:#0000008c;color:#fff;font-size:13px;line-height:26px;text-align:center}
.draft-state{position:absolute;inset:0;display:grid;place-items:center;background:#0000006b;color:#fff;font-size:10px;text-align:center;padding:4px}
.draft-card.is-uploading{border-color:var(--q);cursor:default}
.draft-card.is-uploading .draft-file{opacity:.35}
.draft-progress{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;background:#10121699;overflow:hidden}
.draft-progress.has-value::before{content:"";position:absolute;left:0;bottom:0;top:0;width:var(--p,0%);background:#4d6bfe80;transition:width .18s linear}
.draft-progress>*{position:relative;z-index:1}
.draft-ring{width:15px;height:15px;border:2px solid #ffffff4d;border-top-color:#fff;border-radius:50%;animation:draftspin .8s linear infinite;flex:none}
@keyframes draftspin{to{transform:var(--r)}}
.draft-progress-pct{font-size:12px;font-weight:700;color:#fff;line-height:1}
.draft-progress-pct:empty{display:none}
.draft-progress-bytes{font-size:8.5px;line-height:1.2;color:#ffffffdb;white-space:nowrap;max-width:60px;overflow:hidden;text-overflow:ellipsis}
.draft-done{position:absolute;right:2px;top:2px;display:grid;place-items:center;width:14px;height:14px;border-radius:50%;background:#22a06b;color:#fff;z-index:2}
.draft-done svg{width:9px;height:9px}
.draft-chip-row{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.draft-chip{display:inline-flex;align-items:center;padding:1px 8px;border:var(--b);border-radius:999px;background:var(--s);color:var(--m);font-size:11px;line-height:1.5}
.draft-card.is-failed{border-color:#e34d59}.draft-card.is-failed .draft-state{background:#e34d5947}
.plus-overlay{position:fixed;z-index:5;inset:0;background:#00000057;display:none}
.plus-overlay.open{display:block}
.plus-sheet{position:fixed;z-index:6;left:50%;bottom:0;transform:translate(-50%,105%);width:min(520px,100%);max-height:min(82vh,640px);display:flex;flex-direction:column;border-radius:20px 20px 0 0;padding:10px 14px calc(10px + var(--sab));background:var(--a);box-shadow:0 -10px 40px #0000002e;transition:transform .22s ease}
.plus-sheet.open{transform:translate(-50%,0)}
.host-overlay{position:fixed;inset:0;z-index:7;background:#00000066;opacity:0;pointer-events:none;transition:opacity .18s ease}.host-overlay.open{opacity:1;pointer-events:auto}.host-card{position:fixed;z-index:8;left:50%;top:50%;transform:translate(-50%,-46%);width:min(430px,calc(100vw - 28px));max-height:min(78vh,560px);overflow-y:auto;border:var(--b);border-radius:18px;padding:16px;background:var(--c);box-shadow:0 10px 34px #00000033;opacity:0;pointer-events:none;transition:transform .18s ease,opacity .18s ease}.host-card.open{transform:translate(-50%,-50%);opacity:1;pointer-events:auto}.host-title{margin:0 0 8px;font-size:15.5px;font-weight:650}.host-truths{margin:0;padding-left:18px;color:var(--m);font-size:12.5px;line-height:1.65}.host-busy{margin-top:10px;padding:9px 11px;border:var(--e);border-radius:11px;background:color-mix(in srgb,#e34d59 9%,var(--c));color:var(--d);font-size:12px;line-height:1.5;word-break:break-word}.host-busy ul{margin:5px 0 0;padding:0;list-style:none}.host-busy li{display:block;margin-top:3px;padding-left:10px;border-left:2px solid color-mix(in srgb,#e34d59 45%,var(--l));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.host-force{display:block;width:100%;margin-top:8px;height:38px;border-radius:11px;border:var(--e);background:#0000;color:var(--d);font:inherit;font-size:13px;font-weight:600;cursor:pointer}.host-force:disabled{opacity:.5;cursor:default}.host-actions{display:flex;gap:8px;margin-top:13px}.host-actions button{flex:1;height:44px;display:inline-flex;align-items:center;justify-content:center;border-radius:12px;border:var(--b);background:var(--s);color:var(--i);font:inherit;font-weight:600;cursor:pointer}.host-actions button:disabled{opacity:.5}.host-actions .is-danger{background:var(--d);border-color:var(--d);color:#fff}button.is-danger .host-spin{border-color:#ffffff59;border-top-color:#fff}.host-status{margin-top:9px;color:var(--m);font-size:12px;line-height:1.5}.host-spin{display:inline-block;width:13px;height:13px;border:2px solid var(--l);border-top-color:var(--m);border-radius:50%;vertical-align:-2px;animation:headSpin .7s linear infinite}
.plus-handle{width:36px;height:4px;border-radius:2px;background:var(--l);margin:2px auto 10px}
.plus-search-open{display:flex;align-items:center;gap:7px;width:100%;height:44px;border:var(--b);border-radius:12px;padding:0 12px;background:var(--s);color:var(--m);font-size:14px;text-align:left}
.plus-search-open svg{flex:none}
.plus-search-open[hidden]{display:none}
.plus-search-row{display:flex;align-items:center;gap:8px}
.plus-search-row[hidden]{display:none}
.plus-search-row .plus-filter{flex:1;min-width:0}
.plus-search-cancel{flex:none;min-width:44px;min-height:44px;border:0;background:#0000;color:var(--m);font-size:14px;padding:6px 4px}
.plus-filter{width:100%;height:44px;border:var(--b);border-radius:12px;padding:0 12px;background:var(--s);color:var(--i);outline:0}
.plus-body{overflow-y:auto;margin-top:10px}
.plus-section-title{font-size:12px;font-weight:600;color:var(--m);padding:8px 4px 4px}
.plus-row{display:flex;align-items:center;gap:11px;width:100%;text-align:left;border:0;border-radius:13px;padding:10px 10px;background:#0000;color:var(--i)}
.plus-row:active{background:var(--h)}
.plus-row-icon{flex:none;display:grid;place-items:center;width:30px;height:30px;color:var(--i)}
.plus-row-icon svg{width:21px;height:21px}
.plus-row-title{flex:none;font-size:15px}
.plus-row-desc{flex:1;min-width:0;text-align:right;color:var(--m);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.plus-empty{padding:22px 4px;color:var(--m);font-size:13px;text-align:center}
.plus-back{display:inline-flex;align-items:center;gap:4px;min-height:44px;border:0;background:#0000;color:var(--m);padding:4px;font-size:13px}
.plus-row-danger{color:var(--d)}
.attach-image{margin:7px 0}.attach-image img{display:block;max-width:230px;width:100%;min-height:96px;border-radius:13px;border:var(--b)}.attach-gone{display:inline-flex;align-items:center;max-width:100%;border:1px dashed var(--l);border-radius:12px;padding:7px 10px;color:var(--m);font-size:12px}
.attach-file{display:inline-flex;align-items:center;gap:7px;max-width:100%;border:var(--b);border-radius:12px;padding:8px 11px;margin:5px 0;color:var(--i);text-decoration:none}
.attach-file-open{background:var(--c);cursor:pointer;-webkit-tap-highlight-color:#0000}
.attach-file-open:active{background:var(--row-active, #7f7f7f14)}
.attach-file svg{flex:none}.attach-file-name{font-size:13px;}.attach-file-bytes{flex:none;font-size:11px;color:var(--m)}.attach-file-action{flex:none;display:inline-flex;align-items:center;margin-left:2px;color:var(--m)}
/* Image/file capability (2026-10-07-feat-pocket-image-file-capability):
the lightbox, the inline text-attachment preview, markdown images the
session-file route serves, and the presented-file cards. Tokens only. */
.md-image{display:block;max-width:230px;width:100%;margin:7px 0;min-height:96px;border-radius:13px;border:var(--b)}
.md-image-fallback{display:inline-block;max-width:100%;margin:5px 0;border:1px dashed var(--l);border-radius:12px;padding:7px 10px;color:var(--m);font-size:12px;overflow-wrap:anywhere}
.presented-desc{display:block;margin:2px 2px 6px;color:var(--m);font-size:11.5px;line-height:1.45;max-width:230px}
.attach-file-desc{display:block;max-width:180px;margin:1px 0 0;color:var(--m);font-size:11px;line-height:1.4;white-space:normal}
.attach-preview{display:block;width:100%;max-width:520px;margin:4px 0 8px;border:var(--b);border-radius:12px;background:var(--s);overflow:hidden}
.attach-preview pre{max-height:300px;margin:0;padding:10px 12px;overflow:auto;overflow-wrap:anywhere;white-space:pre;color:var(--i);font:12px/1.55 var(--fm)}
.attach-preview-bar{display:flex;gap:6px;align-items:center;border-top:1px solid var(--l);padding:7px 9px;background:var(--c)}
.attach-preview-bar button,.attach-preview-bar a{flex:none;display:inline-flex;align-items:center;gap:4px;min-height:32px;border:var(--b);border-radius:9px;padding:0 11px;background:var(--s);color:var(--i);font-size:12px;text-decoration:none}
.attach-preview-bar button:active,.attach-preview-bar a:active{background:var(--h)}
.attach-preview-state{flex:1;min-width:0;color:var(--m);font-size:11px;text-align:right}
.lightbox{position:fixed;z-index:9;inset:0;height:100dvh;display:flex;flex-direction:column;background:#000000f0}
.lightbox[hidden]{display:none}
.lightbox-stage{flex:1;min-height:0;overflow:auto;display:grid;place-items:center}
.lightbox-stage img{display:block;max-width:100%;max-height:100%;object-fit:contain}
.lightbox.zoomed .lightbox-stage{display:block}
.lightbox.zoomed .lightbox-stage img{max-width:none;max-height:none}
.lightbox-text{max-width:100%;margin:0;padding:14px;color:#f5f5f6;font:12.5px/1.6 var(--fm);white-space:pre;overflow-wrap:anywhere}
.lightbar{flex:none;display:flex;gap:8px;align-items:center;padding:10px 14px calc(10px + var(--sab))}
.lightbar-name{flex:1;min-width:0;color:#fff;opacity:.82;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lightbar button,.lightbar a{flex:none;display:inline-flex;align-items:center;gap:5px;min-height:40px;border:1px solid #ffffff47;border-radius:11px;padding:0 13px;background:#ffffff1a;color:#fff;font-size:13px;text-decoration:none}
.lightbar button:active,.lightbar a:active{background:#ffffff33}
.lightbar .lightbox-close{min-width:40px;padding:0;font-size:18px;justify-content:center}
/* Image/file capability fullsheet rows reuse the message chip rules above; the duplicate run was removed 2026-12-24 (ui-pocket-time-system-20261224 预算同批瘦身). */
.slash-menu{position:absolute;left:0;right:0;bottom:calc(76px + var(--t1));z-index:4;max-height:min(46vh,340px);overflow-y:auto;background:var(--c);border:var(--b);border-radius:15px;box-shadow:0 -8px 30px #00000029;padding:5px;pointer-events:auto}
.slash-menu[hidden]{display:none}
.slash-row{display:flex;align-items:center;gap:9px;width:100%;min-height:44px;text-align:left;border:0;border-radius:11px;padding:11px 10px;background:#0000;color:var(--i)}
.slash-row.active,.slash-row:active{background:var(--h)}
.slash-row-name{flex:none;font-size:14px;font-weight:600}
.slash-row-desc{flex:1;min-width:0;color:var(--m);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.slash-row-kind{flex:none;font-size:10px;color:var(--m);border:var(--b);border-radius:6px;padding:1px 5px}
.slash-empty{padding:16px 6px;color:var(--m);font-size:13px;text-align:center}
/* The chat notice is dismissible, not a wall: it carries its own tap target on the
right end, so clearing it never has to wait for a frame that may never arrive, and
it yields the floor while a question composer owns the bottom band. Hiding by rule
(not by JS) keeps the empty-banner :empty collapse above intact. */
.chat-open #chatError{pointer-events:auto;cursor:pointer}
.chat-open #chatError::after{content:'\\00d7';position:absolute;top:50%;right:4px;transform:translateY(-50%);display:grid;place-items:center;width:26px;height:26px;border-radius:50%;background:var(--h);color:var(--m);font-size:16px;line-height:1}
body.question-open #chatError{display:none}
/* 过渡卡的失败行（2026-10-29 起；2026-11-02 R15-8.1 改口径）：卡片不再到点无条件放行，
桥没答复时就把原因写在这儿，随即由 cardFail() 收卡并离场（不再留在原页）。
默认 hidden，只在 cardFail() 里显形；不动 .switch-overlay p 那条通用规则。 */
    .switch-overlay 
  .activity-summary,.thinking-body .tool-target,.todo-progress,.todo-title,.subagent-title,.subagent-label,.todo-content,.attach-file-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style>
  <script${nonceAttr}>${stripAssetComments(ladderScript() + '\n' + questionCardScript(), 'js')}</script>
</head>
<body><main class="shell">
  <div id="toast" class="toast" role="status"></div>
  <div id="syncOverlay" class="switch-overlay" hidden></div>
  <header><div class="brand"><img src="${safeIcon || '/app-icon'}" alt="" style="width:22px;height:22px;border-radius:5px;object-fit:cover"><span>Pocket</span></div><div class="head-right" style="display:flex;align-items:center;gap:5px"><span id="deviceExpiry" class="head-expiry" hidden></span><button id="hostRestart" class="head-icon" aria-label="${zh ? '远程重启宿主' : 'Restart host'}"><svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.6V6.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M11.7 3.2a5.3 5.3 0 1 1-7.4 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button><div id="status" class="status${readyBoot ? '' : ' connecting'}" role="status" aria-label="${readyBoot ? (zh ? '状态' : 'Status') : zh ? '正在连接' : 'Connecting'}"></div><span id="statusText" class="status-text" aria-hidden="true">${readyBoot ? '' : zh ? '正在连接' : 'Connecting'}</span></div></header>
  <section id="sessionsView" class="view active">
    <div id="bootOverlay" class="switch-overlay">${transitionBrandRow(safeIcon || '/app-icon')}<div class="card"><h1>${tx.enterPocket}</h1><div class="boot-steps show">${bootStepsMarkup(bootPocketRows(Boolean(zh)).map((r) => r.label), escapeHtml)}</div><p id="bootNote"></p><div id="bootFail" class="boot-fail" hidden></div></div></div><div id="workspaces" class="workspaces"></div><div id="firstFrameVerdict" class="error" hidden></div><div id="listError" class="error" role="status" aria-live="polite"></div>
  </section>
  <section id="chatView" class="view">
    <div class="toolbar chat-toolbar"><button id="back" class="quiet back" aria-label="${zh ? '返回会话列表' : 'Back to sessions'}"><svg width="20" height="20" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10.5 3L5.5 8L10.5 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><div id="reconnectBar" class="reconnect-bar" role="status" aria-live="polite" hidden></div>
    <div id="goalBar" class="goal-bar" hidden></div>
    <div id="subagentNote" class="subagent-note" hidden></div>
    <div id="pullHint" class="pull-hint" role="status" aria-live="polite"></div><div id="messages" class="messages"></div><div id="scrollAnchors" class="scroll-anchors"><button id="jumpPrompt" class="anchor-fab" type="button" aria-label="${zh ? '上一条回答' : 'Previous answer'}"><svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 13V3M8 3 4.6 6.4M8 3l3.4 3.4" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button id="jumpLatest" class="anchor-fab" type="button" aria-label="${zh ? '回到最新消息' : 'Back to the latest'}"><svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v10M8 13 4.6 9.6M8 13l3.4-3.4" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><div id="subagentBar" class="subagent-bar" hidden></div><div id="chatError" class="error" role="status" aria-live="polite" aria-label="${zh ? '提示，轻点右侧关闭' : 'Notice, tap the right side to dismiss'}"></div>
    <div id="questionComposer" class="question-composer" hidden></div>
    <div id="composer" class="composer"><div id="sessionSettings" class="session-settings" hidden></div><section id="todoDock" class="todo-dock" aria-label="${zh ? '任务' : 'To-dos'}" hidden></section><div id="queueDock" class="queue-dock" hidden></div><div id="draftStrip" class="draft-strip" aria-label="${zh ? '附件草稿' : 'Attachment drafts'}"></div><div id="slashMenu" class="slash-menu" role="listbox" aria-label="${zh ? '指令与技能' : 'Commands and skills'}" hidden></div><div class="composer-inner"><button id="plus" class="plus-trigger" aria-label="${zh ? '添加文件或调用指令' : 'Add files or invoke a command'}" aria-haspopup="dialog" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 3.5v11M3.5 9h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button><textarea id="prompt" rows="1" aria-label="${zh ? '消息输入框' : 'Message input'}" placeholder="${zh ? '给智能体发消息' : 'Message the agent'}"></textarea><button id="settings" class="settings-trigger" aria-label="${zh ? '会话设置' : 'Session settings'}" aria-expanded="false"><svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3 5h7M13 5h2M3 13h2M8 13h7M10 3v4M6 11v4" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"/></svg></button><button id="send" class="primary" aria-label="${zh ? '发送' : 'Send'}" disabled><svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 12V4M8 4 4.75 7.25M8 4l3.25 3.25" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg></button><button id="cancel" class="primary cancel" aria-label="${zh ? '停止生成' : 'Stop generating'}" hidden><svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor"/></svg></button></div><div id="tunnelWarn" class="tunnel-warn" hidden></div></div><button id="subagentCancel" class="primary cancel subagent-stop" type="button" aria-label="${zh ? '停止子代理任务' : 'Stop subagent task'}" hidden><svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor"/></svg></button>
  </section>
</main>
<div id="hostOverlay" class="host-overlay" hidden></div>
<div id="hostCard" class="host-card" role="dialog" aria-modal="true" aria-label="${zh ? '确认远程重启' : 'Confirm remote restart'}" hidden><h2 class="host-title">${zh ? '确认远程重启' : 'Confirm remote restart'}</h2><ol class="host-truths"><li>${zh ? '点确认后约 8 秒，桌面端整体关闭。' : 'Confirming closes the desktop within ~8s.'}</li><li>${zh ? '重启约 1–2 分钟，期间所有会话中断（会话记录不丢）。' : 'The restart takes 1-2 minutes; every open session is interrupted (records are kept).'}</li><li>${zh ? '点下去本页立即退出，浏览器不让关就跳告别页。' : 'This page exits right away; a goodbye page takes over if the browser refuses to close.'}</li><li>${zh ? '这里没有「成功」提示——唯一回执是微信推送。' : 'There is no success message here - the only receipt is the WeChat push.'}</li><li>${zh ? '推送标题是 DSH 已重启，没收到＝还在重启或失败了。' : 'Its title is DSH 已重启; no push means still restarting or failed.'}</li><li>${zh ? '推送发不出去＝微信额度用完。' : 'No push also means the WeChat quota is spent.'}</li><li>${zh ? '在微信里任意回复获得本轮公网地址。' : 'Reply anything in WeChat to get this round\'s public address.'}</li><li>${zh ? '重启后隧道默认关着，手机要连回来就靠这句回复。' : 'The tunnel is down after a restart, and that reply is how the phone reconnects.'}</li></ol><div id="hostBusy" class="host-busy" hidden></div><button id="hostForce" type="button" class="host-force" hidden>${zh ? '强制结束这些会话并重启' : 'Force-stop them and restart'}</button><div class="host-actions"><button id="hostCancel" type="button">${zh ? '取消' : 'Cancel'}</button><button id="hostGo" type="button" class="is-danger">${zh ? '确认重启' : 'Restart now'}</button></div><div id="hostStatus" class="host-status"></div></div>
<div id="plusOverlay" class="plus-overlay" hidden></div>
<div id="plusSheet" class="plus-sheet" role="dialog" aria-modal="true" aria-label="${zh ? '添加文件或调用指令' : 'Add files or invoke a command'}" hidden><div class="plus-handle"></div><button id="plusSearchOpen" class="plus-search-open" type="button" data-plus-search-open><svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.2" stroke="currentColor" stroke-width="1.5"/><path d="m12.1 12.1 3.1 3.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span>${zh ? '搜索指令与文件' : 'Search commands and files'}</span></button><div id="plusSearchRow" class="plus-search-row" hidden><input id="plusFilter" class="plus-filter" type="search" aria-label="${zh ? '搜索指令与文件' : 'Search commands and files'}" placeholder="${zh ? '搜索…' : 'Search…'}"><button id="plusSearchCancel" class="plus-search-cancel" type="button" data-plus-search-cancel>${zh ? '取消' : 'Cancel'}</button></div><div id="plusBody" class="plus-body"></div></div>
<div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="${zh ? '图片查看' : 'Image viewer'}" hidden><div class="lightbox-stage" data-lightbox-stage><img id="lightboxImg" alt="" hidden><pre id="lightboxText" class="lightbox-text" hidden></pre></div><div class="lightbar"><span id="lightboxName" class="lightbar-name"></span><button id="lightboxCopy" type="button" hidden>${zh ? '复制' : 'Copy'}</button><a id="lightboxSave" download hidden>${zh ? '保存' : 'Save'}</a><button id="lightboxClose" type="button" class="lightbox-close" aria-label="${zh ? '关闭' : 'Close'}">×</button></div></div>
<input id="filePickerImage" type="file" accept="image/*" multiple aria-hidden="true" tabindex="-1" style="position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0"><input id="filePickerAny" type="file" multiple aria-hidden="true" tabindex="-1" style="position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0">
${bootScript}
${bootStateScript}
${firstFrameScript(zh, nonceAttr, bootStateName === 'syncing')}
<script${nonceAttr}>
var __S=1;${applyPendingCreatedSessions.toString()}
const SCLR=' stroke-linecap="round" stroke-linejoin="round"',SW16=' stroke="currentColor" stroke-width="1.6"';
const BLANK_ROW_VISIBLE_MS=${BLANK_ROW_VISIBLE_MS}
const UNREAD_RECENCY_MS=${UNREAD_RECENCY_MS}
${blankRowVisible.toString()}
${unclaimedSessionIds.toString()}
${sessionOwnership.toString()}
${botStage.toString()}
${goalOf.toString()}
${queuedRowsOf.toString()}
${toolActivityCategory.toString()}
${processLineText.toString()}
const L=${scriptJson({
    untitled: zh ? '未命名会话' : 'Untitled session'
    ,unknownSession: zh ? '这条会话已不在宿主列表里，无法打开' : 'This session is no longer in the host list and cannot be opened'
    ,hostBusyRefuse: zh ? '有会话正在推进，已拒绝重启。以下会话将被强制结束：' : 'Sessions are still running; restart refused. These will be force-stopped: '
    ,hostGoAction: zh ? '确认重启' : 'Restart now'
    ,hostForceAction: zh ? '强制重启' : 'Force restart'
    ,hostFailed: zh ? '重启任务注册失败' : 'Could not arm the restart'
    ,hostRestarting: zh ? '正在重启…' : 'Restarting…'
    ,failed: zh ? '这一步没完成，请重试' : 'That did not go through — try again.',
    running: zh ? '运行中' : 'Running',
    toolCount: zh ? '{count} 次' : '{count} times'
    /* Process narration copy — the Host desktop's own stepProcess verb table
       (app.asar i18n `message.stepProcess.*`, extracted 2026-10-07), quoted
       verbatim so the phone speaks the same language as the desktop panel. */
    ,stepVerbs: {
        read: zh ? '正在读取文件' : 'Reading files'
        ,readImage: zh ? '正在读取图片' : 'Reading images'
        ,write: zh ? '正在写入文件' : 'Writing files'
        ,search: zh ? '正在搜索代码' : 'Searching code'
        ,edit: zh ? '正在编辑文件' : 'Editing files'
        ,commands: zh ? '正在运行命令' : 'Running commands'
        ,code: zh ? '正在运行代码' : 'Running code'
        ,webSearch: zh ? '正在搜索网页' : 'Searching the web'
        ,webFetch: zh ? '正在访问网页' : 'Visiting web pages'
        ,subagents: zh ? '正在协调子智能体' : 'Coordinating subagents'
        ,plan: zh ? '正在更新计划' : 'Updating the plan'
        ,questions: zh ? '等待你的操作' : 'Waiting for your action'
        ,tools: zh ? '正在调用工具' : 'Calling tools'
    }
    ,stepDone: {
        read: zh ? '已读取文件' : 'Read files'
        ,readImage: zh ? '已读取图片' : 'Read images'
        ,write: zh ? '已写入文件' : 'Wrote files'
        ,search: zh ? '已搜索代码' : 'Searched code'
        ,edit: zh ? '修改了文件' : 'Edited files'
        ,commands: zh ? '执行了命令' : 'Ran commands'
        ,code: zh ? '运行了代码' : 'Ran code'
        ,webSearch: zh ? '已搜索网页' : 'Searched the web'
        ,webFetch: zh ? '已访问网页' : 'Visited web pages'
        ,subagents: zh ? '已协调子智能体' : 'Coordinated subagents'
        ,plan: zh ? '更新了计划' : 'Updated the plan'
        ,questions: zh ? '向用户提出了问题' : 'Asked questions'
        ,tools: zh ? '已调用工具' : 'Called tools'
    }
    ,ungrouped: zh ? '未分组' : 'Ungrouped'
    ,bot: zh ? 'BOT' : 'BOT'
    ,rooms: zh ? '群聊' : 'Group chats'
    ,tagMain: ''
    ,tagNoModel: zh ? '等模型' : 'No model'
    ,approvalAllow: zh ? '允许' : 'Allow'
    ,approvalReject: zh ? '拒绝' : 'Reject'
    ,approvalPc: zh ? '这条要在电脑上回答' : 'Answer this on the computer'
    ,approvalExpired: zh ? '这条已失效' : 'Expired'
    ,approvalFailed: zh ? '审批没有提交成功' : 'Approval failed — try again.'
    ,approvalTool: zh ? '工具请求' : 'Tool request'
    ,noWorkspaces: zh ? '暂无工作区，请先在 Pocket 里创建第一个工作区。' : 'No workspaces yet. Create your first workspace in Pocket.'
    ,newChat: zh ? '新建对话' : 'New chat'
    ,noTasksHint: zh ? '还没有对话，点右上角 + 新建一个' : 'No chats yet. Tap + to start one.'
    ,emptySection: zh ? '{name}暂无内容' : '{name}: nothing yet'
    ,moreRows: zh ? '还有 {n} 条' : '{n} more'
    ,hiddenBots: zh ? '显示 {n} 个隐藏 BOT' : 'Show {n} hidden BOTs'
    ,hiddenBotsHide: zh ? '收起隐藏 BOT' : 'Hide hidden BOTs'
    /* The workspace-head notice (0.4.31). Three states are worth interrupting
       for, and they are read in the order written below — error first, because a
       broken turn is the one notice that must never hide behind a quieter one.
       The 4th state the user named (2026-10-16, 需要提权) has no signal to ride:
       the Host's session/list row carries running/blank/error only, the phone's
       mux stream does not forward approval/request, and the permissions
       projection is the current preset name, not a pending prompt. Adding it
       would need a Host-side event, which this plugin is not allowed to touch. */
    ,wsNewDone: zh ? '新完成' : 'New'
    ,wsQuestion: zh ? '待回答' : 'Question'
    ,wsError: zh ? '有错误' : 'Error'
    ,refreshed: zh ? '已刷新' : 'Updated'
    ,questionNeeded: zh ? '需要你的回答' : 'Your input is needed'
    ,questionProgress: zh ? '个问题' : 'questions'
    ,customAnswer: zh ? '或者输入其他回答' : 'Or enter another answer'
    ,customPlaceholder: zh ? '输入你的回答…' : 'Type your answer…'
    ,skip: zh ? '跳过' : 'Skip'
    ,previous: zh ? '上一个' : 'Back'
    ,next: zh ? '下一个' : 'Next'
    ,submitAnswer: zh ? '提交回答' : 'Submit answers'
    ,questionCollapse: zh ? '收起提问' : 'Collapse question'
    ,cancelQuestions: zh ? '取消这次提问' : 'Cancel this request'
    ,chooseAnswer: zh ? '请选择一个选项、输入回答，或跳过。' : 'Choose an option, enter an answer, or skip.'
    ,chooseAnswerMulti: zh ? '可选择多个选项、输入回答，或跳过。' : 'You can select multiple options, enter an answer, or skip.'
    ,recommended: zh ? '推荐' : 'Recommended'
    ,answering: zh ? '正在提交…' : 'Submitting…'
    // Timed questions. The countdown names the time left; the other three are the
    // three ways it can stop (kept by hand, expired, or a card that survived its
    // own deadline). 「慢慢回答」is what the phone says, not what the Host calls it.
    ,takeTime: zh ? '慢慢回答' : 'Take my time'
    ,questionTimeKept: zh ? '不催，慢慢来' : 'No rush'
    ,questionContinued: zh ? '已继续工作，仍可回答' : 'Working again; still answerable'
    ,questionTimeLeft: zh ? '剩余 {m}:{s}' : '{m}:{s} left'
    // The fourth stop, and the only one the reader did not ask for: once the answer
    // surface has been touched, the card stops counting on its own (desktop calls
    // this state editing). 「慢慢回答」 is still the deliberate one.
    ,questionEngaged: zh ? '正在作答，已停表' : 'Answering; clock stopped'
    // A late answer the Host has already closed: the card is stale, not the phone.
    ,questionLateClosed: zh ? '这道提问已经结束了，回答没有送出去。' : 'This question has already closed; the answer was not sent.'
    ,presetStandard: zh ? '标准模式' : 'Standard mode'
    ,presetCode: zh ? 'PTC 模式' : 'PTC mode'
    ,presetMinimal: zh ? '极简模式' : 'Minimal mode'
    ,presetCordis: zh ? '创造模式' : 'Creator mode'
    ,customPreset: zh ? '自定义' : 'Custom'
    ,sessionSettings: zh ? '会话设置' : 'Session settings'
    ,preset: zh ? '预设' : 'Preset'
    ,model: zh ? '模型' : 'Model'
    ,reasoningEffort: zh ? '思考强度' : 'Reasoning effort'
    ,reasoningEffortFixed: zh ? '由桌面端指定' : 'Set by the desktop app'
    ,presetLocked: zh ? '发送首条消息后，预设将锁定。' : 'Preset is locked after the first message.'
    ,presetEditable: zh ? '仅可在发送第一条消息前更改。' : 'Can be changed before the first message only.'
    ,settingsLoading: zh ? '正在读取模型与 Preset…' : 'Loading models and presets…'
    ,settingsUpdated: zh ? '会话设置已更新' : 'Session settings updated'
    // 草稿态的选中项只进缓冲、当场不发 RPC（会话还不存在），谎报「已更新」＝用户以为切了
    // 而运行中的会话没动（BUG-2 报障原话「更新切换模型好像不行」）。
    ,settingsPending: zh ? '已选定，会话开始后生效' : 'Selected; takes effect once the session starts'
    ,noModels: zh ? '当前没有可选模型' : 'No models are available'
    ,todoTitle: zh ? '任务' : 'To-dos'
    ,queueCount: zh ? '排队消息 {n} 条' : '{n} queued message(s)'
    ,queueImage: zh ? '图片' : 'image'
    ,queueFile: zh ? '文件' : 'file'
    ,queueUnrenderable: zh ? '[图片/文件]' : '[image/file]'
    ,queueEdit: zh ? '编辑' : 'Edit'
    ,queueSave: zh ? '保存' : 'Save'
    ,queueCancel: zh ? '取消' : 'Cancel'
    ,queueRemove: zh ? '撤回' : 'Recall'
    ,queueSteer: zh ? '立刻发送' : 'Send now'
    ,queueEditFailed: zh ? '编辑失败' : 'Edit failed'
    ,queueRemoveFailed: zh ? '撤回失败' : 'Recall failed'
    ,queueSteerFailed: zh ? '发送失败' : 'Send failed'
    ,subagentTitle: zh ? '子智能体' : 'Subagents'
    ,subagentLabelFallback: zh ? '未命名子代理' : 'Unnamed subagent'
    ,subagentRunningCount: zh ? '{n} 运行中' : '{n} running'
    ,subagentErrorCount: zh ? '{n} 出错' : '{n} failed'
    ,subagentRunningFor: zh ? '已运行 ' : 'Running for '
    ,subagentUnknownCount: zh ? '{n} 状态未知' : '{n} unconfirmed'
    ,subagentJustNow: zh ? '不到 1 分钟' : 'under a minute'
    ,subagentMinutes: zh ? '{n} 分钟' : '{n} min'
    ,subagentHours: zh ? '{h} 小时 {m} 分' : '{h} h {m} min'
    ,subagentReadonly: zh ? '子代理会话 · 只读' : 'Subagent session · read-only'
    ,goalPhaseActive: zh ? '进行中' : 'active'
    ,goalPhasePaused: zh ? '已暂停' : 'paused'
    ,goalPhaseBlocked: zh ? '受阻' : 'blocked'
    ,goalPhaseComplete: zh ? '已完成' : 'complete'
    ,goalRoundUnit: zh ? ' 轮' : ''
    ,goalPause: zh ? '暂停' : 'Pause'
    ,goalResume: zh ? '恢复' : 'Resume'
    ,goalClear: zh ? '清除' : 'Clear'
    ,goalCancel: zh ? '取消' : 'Cancel'
    ,goalFold: zh ? '收起/展开' : 'Expand/Collapse'
    ,goalPaused: zh ? '目标已暂停' : 'Goal paused'
    ,goalResumed: zh ? '目标已恢复' : 'Goal resumed'
    ,goalEdited: zh ? '目标已更新' : 'Goal updated'
    ,goalCleared: zh ? '目标已清除' : 'Goal cleared'
    ,goalActionFailed: zh ? '目标操作失败' : 'Goal action failed'
    ,goalEditFailed: zh ? '目标编辑失败' : 'Goal edit failed'
    ,pinSession: zh ? '置顶会话' : 'Pin session'
    ,unpinSession: zh ? '取消置顶' : 'Unpin session'
    ,pinnedNotice: zh ? '已置顶' : 'Pinned'
    ,unpinnedNotice: zh ? '已取消置顶' : 'Unpinned'
    ,pinFailed: zh ? '置顶操作失败' : 'Pin failed'
    ,todoDone: zh ? '已完成' : 'completed'
    ,todoActive: zh ? '进行中' : 'in progress'
    ,todoPending: zh ? '待处理' : 'pending'
    ,think: zh ? '思考' : 'Think'
    ,processSep: zh ? '，' : ', '
    ,retryError: zh ? '模型报错，正在重试 {retry}/{max}' : 'Model error, retrying {retry}/{max}'
    ,retryFailed: zh ? '重试 {n} 次后失败：' : 'Failed after {n} retries: '
    ,toolFailedCount: zh ? '失败 {count} 次' : '{count} failed'
    ,close: zh ? '关闭' : 'Close'
    ,durHour: zh ? '小时' : 'h '
    ,durMin: zh ? '分' : 'm '
    ,durSec: zh ? '秒' : 's'
    ,deepDivingFor: zh ? '深度求索中，用时{duration} ···' : 'Deep diving, {duration} ···'
    ,deepDiving: zh ? '深度求索中' : 'Deep diving'
    ,stopping: zh ? '正在停止…' : 'Stopping…'
    ,turnError: zh ? '运行出错' : 'Error'
    ,turnAborted: zh ? '已取消' : 'Canceled'
    ,turnBlocked: zh ? '被拦截，未能执行' : 'Blocked'
    ,turnMaxTokens: zh ? '已达到长度上限' : 'Maximum length reached'
    ,turnInterrupted: zh ? '被打断' : 'Interrupted'
    ,streamFailure: zh ? '连接中断' : 'Connection lost'
    ,streamFailBackoff: zh ? '连接中断：宿主暂时不接受这个流。' : 'Connection lost: the Host is not accepting this stream yet.'
    ,streamFailTransport: zh ? '连接中断：连不上宿主的会话流。' : 'Connection lost: the session stream could not reach the Host.'
    ,streamFailHost: zh ? '连接中断：远端流失败。' : 'Connection lost: the remote stream failed.'
    ,plusPermissionLoading: zh ? '正在读取权限预设…' : 'Loading permission presets…'
    ,plusExportDone: zh ? '导出已开始下载' : 'Export download started'
    ,plusExportFailed: zh ? '导出失败' : 'Export failed'
    ,bootListPartial: zh ? '列表只载入了一部分，正在重试…' : 'Only part of the list loaded, retrying…'
    ,plusSectionAdd: zh ? '添加' : 'Add'
    ,plusSectionCommands: zh ? '指令' : 'Commands'
    ,plusBack: zh ? '返回' : 'Back'
    ,plusFile: zh ? '文件' : 'File'
    ,plusFileDesc: zh ? '添加图片或其他文件' : 'Add images or other files'
    ,plusGoal: zh ? '目标' : 'Goal'
    ,plusGoalDesc: zh ? '设置或查看长期任务目标' : 'Set or review the long-running goal'
    ,plusPlan: zh ? '计划' : 'Plan'
    ,plusPlanDesc: zh ? '进入或退出计划模式' : 'Enter or leave plan mode'
    ,plusFeedback: zh ? '反馈' : 'Feedback'
    ,plusFeedbackDesc: zh ? '发送关于当前会话的反馈' : 'Send feedback about this session'
    ,plusCompact: zh ? '压缩' : 'Compact'
    ,plusCompactDesc: zh ? '压缩以上对话内容' : 'Compact the conversation above'
    ,plusPermission: zh ? '权限' : 'Permission'
    ,plusPermissionDesc: zh ? '控制 AI 能自己做多少事：只读 / 工作区可写 / 完全放开' : 'Control how much the AI can do on its own: read-only / workspace-write / full access'
    ,plusModel: zh ? '模型' : 'Model'
    ,plusModelDesc: zh ? '选择模型与推理强度' : 'Choose model and reasoning effort'
    ,plusExport: zh ? '下载日志' : 'Export log'
    ,plusExportDesc: zh ? '将当前会话内容导出为 ZIP' : 'Export this session as a ZIP'
    ,plusCurrentPermission: zh ? '查看当前权限' : 'View current permission'
    ,plusRowCurrent: zh ? '使用中' : 'in use'
    ,plusNoMatch: zh ? '未找到匹配项' : 'No matching item'
    ,draftUploading: zh ? '上传中…' : 'Uploading…'
    ,draftFailed: zh ? '失败，点此重试' : 'Failed, tap to retry'
    ,draftRemove: zh ? '移除附件' : 'Remove attachment'
    ,attachTooMany: zh ? '附件数量超出上限' : 'Too many attachments'
    ,attachTooLarge: zh ? '附件大小超出上限，请换用更小的文件后重试' : 'Attachment is too large. Try a smaller file.'
    ,attachBadType: zh ? '不支持的附件类型' : 'Unsupported attachment type'
    ,fileChip: zh ? '文件' : 'File'
    ,imageChip: zh ? '图片' : 'Images'
    ,imageGone: zh ? '图片已过期，无法显示' : 'Image expired and cannot be shown'
    /* Image/file capability (2026-10-07-feat-pocket-image-file-capability):
       the lightbox, the text-attachment preview and the presented-file cards. */
    ,save: zh ? '保存' : 'Save'
    ,copy: zh ? '复制' : 'Copy'
    ,copied: zh ? '已复制' : 'Copied'
    ,copyFailed: zh ? '复制失败' : 'Copy failed'
    ,viewAll: zh ? '查看全部' : 'View all'
    ,previewLoading: zh ? '正在加载预览…' : 'Loading preview…'
    ,previewFailed: zh ? '预览加载失败' : 'Preview failed'
    ,previewFile: zh ? '预览文件' : 'Preview file'
    ,attachNotAccepted: zh ? '/{command} 不接受附件，请先移除附件' : '/{command} does not accept attachments; remove them first'
    ,plusExportRunning: zh ? '正在准备导出…' : 'Preparing export…'
    ,slashKindCommand: zh ? '命令' : 'Command'
    ,slashKindSkill: zh ? '技能' : 'Skill'
    ,slashEmpty: zh ? '没有匹配的指令' : 'No matching command'
    ,slashLoading: zh ? '正在加载…' : 'Loading…'
    ,slashFailed: zh ? '指令目录加载失败' : 'Could not load the command list'
    ,commandFailed: zh ? '指令执行失败' : 'Command failed'
    ,olderMore: zh ? '加载更多消息' : 'Load earlier messages'
    ,olderLoading: zh ? '正在加载更早的消息…' : 'Loading earlier messages…'
    ,olderStart: zh ? '已经是最早的消息了' : 'Start of the conversation'
    ,olderExhausted: zh ? '没有更多消息了' : 'No earlier messages'
    /* 判据 R15-4.5/R15-6.3：这一族文案的唯一来源是模块级的 transitionCopy(zh)，
       会话页的按钮/分隔行/toast 都从同一份表取（客户端脚本注入同一份 JSON），
       不可能再各写一套；「读不到更早的记录：」是本轮新收进表的一格。 */
    ,earlierParts: tx.earlierParts
    // 与 earlierParts 族同源：模块级 transitionCopy 的 12s 中性文案（会话内阶段 1 与首屏 bootNote 共用）。
    ,enterPocket: tx.enterPocket
    ,receivedN: tx.receivedN
    ,receivedKn: tx.receivedKn
    // D4（2026-12-01 cold-open 卡）：boot=syncing 的卡上文案与冷态回程三句都走唯一来源
    // （transitionCopy / coldReturnLines，design §2.4）。
    ,hostStarting: tx.hostStarting
    ,eImg: zh ? '图片 × ' : 'images × '
    ,pullHint: zh ? '下拉加载更早的消息' : 'Pull down to load earlier messages'
    ,pullRelease: zh ? '松开即可加载更早的消息' : 'Release to load earlier messages'
    ,requestTimeout: zh ? '请求超时了，没有完成' : 'The request timed out before it finished.'
    ,loadFailed: zh ? '消息没能加载出来' : 'Messages could not be loaded'
    ,syncingMessages: tx.syncing
    ,slowSyncing: tx.slowSyncing
    ,bootList: tx.bootList
    ,bootLatest: tx.bootLatest
    ,chatFailTitle: tx.chatFailTitle
    ,chatFail: tx.chatFail
    ,chatStale: tx.chatStale
    ,retry: tx.retry
    ,disconnectedRetry: zh ? '连接已断开，正在重试…' : 'Connection lost, retrying…'
    ,streamDownTunnel: zh ? '隧道地址连不上，正在自动重试…' : 'The tunnel address is not reachable, retrying on its own…'
    ,tunnelGone: zh ? '隧道地址连不上：请回电脑前在 Pocket 重新获取地址' : 'The tunnel address is not reachable. Get a fresh one at the computer.'
    ,streamDownHost: zh ? '桌面端处理较慢，正在等它回应…' : 'The desktop is slow to answer; still waiting…'
    ,streamDownFailed: zh ? '桌面端没有响应，这次没有完成，请重试' : 'The desktop did not answer; this did not complete — try again.'
    ,streamDownBackground: zh ? '会话被移到后台，回到前台会自动继续' : 'This chat moved to the background; it resumes when you return'
    /* Named reasons (fix-pocket-disconnect-copy): the bridge stamps every failure
       family with a stable errorCode; these are the sentences for the ones a reader
       can act on. Codes outside the map keep the generic copy below. */
    ,codeSessionGone: zh ? '该会话已在电脑端关闭，回到列表看看其他会话吧' : 'This chat was closed on the desktop. Pick another one from the list.'
    ,codeAgentBusy: zh ? '电脑端正在这个会话里忙碌，请稍后再试' : 'The desktop is still busy with this chat. Try again in a moment.'
    ,codeHostStarting: zh ? '桌面端正在启动，正在等它就绪…' : 'The desktop is starting up; waiting for it to be ready…'
    ,codeQuestionClosed: zh ? '这条提问已经关闭了' : 'This question was already closed.'
    ,statusConnected: zh ? '已连接' : 'Connected'
    ,statusDisconnected: zh ? '已断开' : 'Disconnected'
    ,statusReconnecting: zh ? '重连中' : 'Reconnecting'
    ,statusDegraded: zh ? '宿主未响应' : 'Host unreachable'
    ,tunnelWarn: zh ? '隧道地址约 {n} 分钟后失效，请及时收尾' : 'This remote link expires in about {n} min. Finish up soon.'
    ,deviceExpiry: zh ? '授权至 {time}' : 'Authorized until {time}'
    ,clockMd: zh ? '{m}月{d}日' : '{m}/{d}'
    ,clockYmd: zh ? '{y}年{m}月{d}日' : '{y}-{m}-{d}'
  })};
  const HISTORY_POLL_ACTIVE_MS=1500,HISTORY_POLL_IDLE_MS=3000,HISTORY_POLL_IDLE_CAP_MS=5000,hx=150,gq=250,AWAITING_TURN_MAX_MS=9000,TURN_RUNNING_IDLE_MAX_MS=600000,SEND_TRUST_MS=30000;
  // A request that never settles used to freeze the whole page: the history poll
  // kept its busy flag and never rescheduled. Every call now has its own budget.
  const RPC_TIMEOUT_MS=12000,RPC_SLOW_TIMEOUT_MS=180000,STREAM_DOWN_GRACE_MS=8000,STREAM_DOWN_COOLDOWN_MS=300000,STREAM_DOWN_STABLE_MS=20000;
  // 会话内加载三态阶梯不另开计时器：它搭在骨架屏 watchdog（armSkeletonWatchdog）的 5s 自链上，
  // 第 15s 原地换中性文案、第 20s 给唯一重试块。见 test/transcript-slot.test.js。
  // 「不限时」也是档位之一：0 就是它。超时只用来识别死连接并由网络自己报错，绝不用来
  // 替用户决定「等够了」（用户 2026-11-18：等不到就弹「请重试」，人能做的只有重试，
  // 而不点它下一轮也会自己恢复——提示不带来任何新动作，只添一次焦虑）。
  const RPC_NO_TIMEOUT=0;
// Cap for the persisted expansion state (turn folds plus thinking/tool blocks).
const TURN_OPEN_STATE_MAX=400;
// S13/S14F/SCC 与 FILE_SVG 同行是有意的：goal-queue/stop-pending 沙箱以
// 「startsWith('const FILE_SVG=')」整行取这簇 SVG 常量，换行或移位会静默让它们 ReferenceError。
const FILE_SVG='<svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M10 2.5H5.2A1.7 1.7 0 0 0 3.5 4.2v9.6c0 .94.76 1.7 1.7 1.7h7.6c.94 0 1.7-.76 1.7-1.7V7L10 2.5Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.8 2.8v4.3h4.1" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',SPIN_SVG='<svg class="spin" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="5.4" stroke="currentColor" stroke-width="2" stroke-dasharray="24 8" stroke-linecap="round"/></svg>',STOP_SVG='<svg width="14" height="14" viewBox="0 0 14 14"><rect x="2" y="2" width="10" height="10" rx="2" fill="currentColor"/></svg>',X_SVG='<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';const S13=' width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">';const S14F=' width="14" height="14" viewBox="0 0 14 14" fill="none">';const SCC='stroke="currentColor"';
const LIST_ROWS_MAX=25,LIST_POLL_MS=5000;
// LIST_ROWS_MAX is RETIRED as a display cap (2026-10-14 手机八问收敛: the 24h
// window is the only limit, see renderWorkspaces). It stays on the declaration
// line above because test/nav-reload.test.js pins the three caps living
// together as named constants; do not wire it back into the cap.
// The expanded workspace card lists conversations from the last 24 hours by
// default (card 2026-10-14-feature-pocket-手机八问收敛, user ruling m00073 — this
// replaced the old 12h display window AND the 48h unread window, which are now
// ONE boundary: inside it a row shows, may carry a red dot and joins the
// preload; outside it waits behind the「更多 N 行」row); lib/projections.js
// exports the matching UNREAD_RECENCY_MS and a test pins the two equal.
// A flat literal on purpose: the render sandboxes scrape this value out of the
// built asset with /RECENT_WINDOW_MS=(\d+)/ — keep it a plain number.
const RECENT_WINDOW_MS=${RECENT_WINDOW_MS};
// How many hidden rows one tap of「更多」discloses (user, 2026-10-17: 10 is
// enough; the old behaviour was all of them at once). Keep it a plain number —
// the built asset is checked against /MORE_ROWS=(\d+)/.
const MORE_ROWS=10;
// At most this many notices ride the workspace head (there are only three kinds).
// 2026-10-20: the cap used to be 2, which silently dropped the third kind whenever
// a workspace had all three at once — exactly the 用户裁定「只要这个工作区里面有以下内容，
// 都要显示出来：1. 未读的新消息 2. 未读的错误 3. 提问」. Three kinds at three badges is the
// whole band; a fourth would start pushing the workspace name around.
const WS_FLAGS_MAX=3;
// Live SSE window bound. Records older than the cap are dropped from the front, so a
// long session cannot grow the resident event array without limit. The paging flags are
// deliberately untouched: olderHasMore still says whether the host has more history, and
// clearing it here would strand the dropped records with no way to fetch them back.
const STREAM_EVENTS_CAP=2000;
// 草稿态（新建对话，还没发第一条消息）没有会话可问，模型那一格只能靠目录自己答。
// 这份数字是「目录还能不能信」的判据，口径跟桥侧 MODEL_CATALOG_TTL_MS 同源（30s）：
// 比桥缓存更近的一笔读，只会把同一份缓存再答一次。判据在 ensureDraftModelCatalog。
const DRAFT_CATALOG_TTL_MS=30*1000;
  let cg=null;
  let idlePollMs=HISTORY_POLL_IDLE_MS;
  // Pull-older window: pages older than the live SSE window, merged by seq.
  let olderEvents=[],olderHasMore=false,olderBusy=false,olderExhausted=false,streamTrimmed=false
  // Earlier parts of this session's conversation. When a long chat hands off to a
  // fresh part, the host keeps the earlier parts as their own sessions and the page
  // shows only the newest one. The bot.earlier bridge endpoint pages those in, newest
  // first, so the transcript reads as one continuous conversation again. The feed is
  // its own axis: it is not merged into olderEvents (those are raw records keyed by
  // seq, and parts share no seq space) and is never painted into the stream.
  let earlierPages=[],earlierCursor=null,earlierDone=false,earlierBusy=false,earlierStartedFor=null,earlierGen=0,earlierBotOwned=false,earlierProbePage=null,earlierProbePromise=null
  // One stream watermark per session id. The host numbers records with an offset inside
  // a single session log, so a page-wide watermark silences the very next conversation
  // it gets reused for: that session's snapshot is filtered to nothing and its committed
  // turn/end never reaches the phone (2026-10-02 audit, P0-A).
  const streamWatermarks=new Map()
  function streamWatermark(sessionId){const held=streamWatermarks.get(sessionId);return typeof held==='number'?held:-1}
  // Whether anything of this session has been painted yet. Every recovery path below
  // keys off it: while the transcript is empty the live stream is not allowed to be the
  // only source of truth (2026-10-02 audit, P0-B).
  function transcriptHasContent(){return Boolean(streamEvents.length||olderEvents.length)}
  // Resolves true when the live SSE first frame lands; openSession waits on it
  // so the first screen is not also fetched over RPC unless the stream is slow.
  let streamSnapshotReady=null,markStreamSnapshot=()=>{}
  // A second arm before the first snapshot landed used to overwrite the resolver and
   // strand the openSession await on its 900ms fallback; settling the previous promise
   // as false lets that await fall through to the history fetch it already schedules.
   function settleStreamSnapshot(ok){markStreamSnapshot(ok)}
   function armStreamSnapshot(){settleStreamSnapshot(false);streamSnapshotReady=new Promise(resolve=>{markStreamSnapshot=(ok)=>{markStreamSnapshot=()=>{};resolve(ok)}})}
   // Half-open stream (audit S-R3-3): a tunnel that quietly stops forwarding leaves the page
   // believing the stream is alive, frozen on its last frame while /api/status still answers
   // green. The only periodic frame the page can see is the 30s status one (the 15s keepalive
   // is a comment frame the browser never surfaces), so the floor is two status cycles: any
   // shorter and a healthy idle chat gets torn down and re-opened every half minute.
   const SSE_KEEPALIVE_MS=15000,STREAM_STALE_MS=SSE_KEEPALIVE_MS*4;
   let bootListPartial=false,bootSettings=null,lastStreamFrameAt=0,streamDownNoticeShown=false,streamDownGraceTimer=null,streamDownRearmAt=0,streamStaleTimer=null,streamRetryTimer=null,tunnelLinkActive=false,importantErrorActive=false,openPrefetch=null,listFingerprint='',ovPendIds=[];
   // 会话内加载阶梯的失败状态：只记不画（空转写不进红条，等阶梯自己给一次重试机会）。
   let lastTranscriptErr=null;
   // One notice per drop, not one per retry: the latch closes again on the first frame that
   // proves the stream is delivering, and that frame also retires the copy it answered.
   // The bridge stamps every failure family with a stable errorCode (its own '__bridge/*'
   // set plus the Host's RemoteError codes — X4-9 carried the field this far, the page
   // only now reads it). This map turns the families a reader can act on into a real
   // sentence; anything outside it keeps the copy it had, with the four generic tiers
   // below untouched as the fallback.
   const STREAM_CODE_COPY={'session/not-found':'codeSessionGone','session/agent-busy':'codeAgentBusy','__bridge/not-ready':'codeHostStarting','cancelled':'codeQuestionClosed'};
   function streamCodeCopy(code){const key=code&&STREAM_CODE_COPY[code];return key?L[key]:''}
   function isStreamCodeCopy(text){const value=String(text||'');if(!value)return false;for(const code in STREAM_CODE_COPY){if(L[STREAM_CODE_COPY[code]]===value)return true}return false}
   function streamDownCopy(){if(document.hidden)return L.streamDownBackground;return tunnelLinkActive?L.streamDownTunnel:L.streamDownHost}
   // The reconnect notice is the thin bar atop the chat; an error keeps the red banner by
   // the composer, and neither writes the other's copy. A tunnel drops a frame every ~30s,
   // so frames wait a grace window out first; a request that already failed says so instead.
   function notifyStreamDown(copy){if(streamDownNoticeShown||streamDownGraceTimer)return;streamDownGraceTimer=setTimeout(()=>{streamDownGraceTimer=null;paintStreamDown(copy)},STREAM_DOWN_GRACE_MS)}
   function paintStreamDown(copy){if(streamDownNoticeShown||Date.now()<streamDownRearmAt)return false;streamDownNoticeShown=true;streamDownRearmAt=Date.now()+STREAM_DOWN_COOLDOWN_MS;const bar=$('reconnectBar');if(bar){bar.textContent=copy||streamDownCopy();bar.hidden=false}setStatusCopy(L.statusReconnecting);return true}
   function noteStreamRecovery(){if(streamDownGraceTimer!==null){clearTimeout(streamDownGraceTimer);streamDownGraceTimer=null}const wq=streamDownNoticeShown||importantErrorActive;streamDownNoticeShown=false;if(!wq)return;streamDownRearmAt=Math.max(streamDownRearmAt,Date.now()+STREAM_DOWN_STABLE_MS);importantErrorActive=false;const bar=$('reconnectBar');if(bar&&isStreamDownCopy(bar.textContent)){bar.textContent='';bar.hidden=true}setStatusCopy(L.statusConnected)}
   function clearStreamStaleWatch(){if(streamStaleTimer!==null)clearInterval(streamStaleTimer);streamStaleTimer=null;if(streamRetryTimer!==null)clearTimeout(streamRetryTimer);streamRetryTimer=null}
   // Past the threshold: drop the stream, hand the transcript back to the RPC poll, say it once,
   // and try the stream again on the same bound. Closing it is what the audit asked for, but the
   // copy says the page is retrying — with nothing re-opening it that line would be a lie. One
   // attempt per stale bound is the calmest cadence that still heals a half-open tunnel by itself.
   function armStreamRetry(sessionId){streamRetryTimer=setTimeout(()=>{streamRetryTimer=null;if(activeSession!==sessionId||sessionStream||document.hidden)return;openSessionStream(sessionId)},STREAM_STALE_MS)}
   function armStreamStaleWatch(sessionId){clearStreamStaleWatch();lastStreamFrameAt=Date.now();streamStaleTimer=setInterval(()=>{if(activeSession!==sessionId){clearStreamStaleWatch();return}if(document.hidden){lastStreamFrameAt=Date.now();return}if(streamConnected&&Date.now()-lastStreamFrameAt>STREAM_STALE_MS){notifyStreamDown();closeSessionStream(true);schedulePoll();armStreamRetry(sessionId)}},SSE_KEEPALIVE_MS)}
  let activeSession=null,pendingSendAt=new Map(),pendingSend=new Map(),optimisticRunning=new Set(),poll=null,sessionStream=null,streamConnected=false,streamEvents=[],streamProjections=null,streamRenderFrame=null,streamNeedsFullPaint=false,streamRevision=0,pendingSyncTimer=null,workspaces=[],presets=[],sessionSummaries=[],archivedSessionIds=[],hiddenWsListed=false,serverUngroupedIds=null,pinnedSessionIds=[],pinBusy=new Set(),pendingCreatedSessions=[],kr=0,lastHistoryKey='',lastDurableMessages=[],optimisticPrompts=[],agentRunning=false,awaitingTurnSeq=null,awaitingTurnTimer=null,turnRunningSeq=-1,turnRunningOpen=false,turnRunningSeenSeq=-1,turnRunningTimer=null,turnRunningConfirming=false,turnRunningClosedSeq=-1,turnRunningClosedAt=0,turnRunningBoundaryAt=0,questionCollapsed=false,pendingQuestion=null,questionIndex=0,questionDrafts={},questionMounted=null,questionBusy=false,sessionBlank=true,currentPreset=null,sessionSelection=null,modelCatalog=null,modelCatalogAt=0,settingsPick='',settingsBusy=false,currentTodos=[],todoExpanded=false,tokenStream=null,turnOpenState=new Map(),expandedWsIds=new Set(),revealedLists=new Map(),ih=false,currentGoal=null,queuedTurn=[],queueBusy=false,queueEditing=null,queueEditText='',goalBusy=false,goalEditing=false,goalEditText='',goalFolded=false,bz=false,stopPending=false,projectionsSyncTimer=null,hostClockAt=0,hostClockLocalAt=0,turnElapsedHostStart=0,turnElapsedShown=0,turnElapsedTurn=null,turnRetry=null,turnRetryMax=new Map(),turnStatusTimer=null,jr=new Set(),approvalDone=new Set(),stopPendingTimer=null,busyEnter='queue',performanceUsage='detailed',composerDrafts=[],subagentCatalog=null,subagentView=null,subagentExpanded=false,subagentTicker=null,subagentRowsByParent=new Map(),relayPeers=null,teamState=null,questionTimer=null,claimedWaits=new Set(),teamReadAt=0,noSyncIds=new Set(),noSyncWsIds=new Set(),freezeNoSyncNext=false;
const $=id=>document.getElementById(id);
// The bridge labels every failure family with errorCode; the page read none of them,
// so a desktop that is not reachable and a request the bridge refused both rendered as
// the same generic failure (audit X4-9). A known family names its tier, an unknown one
// keeps the bridge's own words, and a body that is not JSON falls back on the status.
const BRIDGE_TRANSPORT_CODES=['__bridge/not-ready','__bridge/transport','__bridge/rpc-mismatch'];
function rpcFailure(body,status){const code=typeof body?.errorCode==='string'?body.errorCode:'';const transport=BRIDGE_TRANSPORT_CODES.includes(code)||status===502||status===503;const detail=typeof body?.error==='string'&&body.error?body.error:L.failed;const e=new Error(transport?L.streamDownFailed:detail);e.transport=transport;e.errorCode=code;return e}
// 45s of silence, not 45s of elapsed time: a 20MB file crawling on a weak link is still
// working, and killing it is exactly the "it froze" the user cannot tell apart from a real
// stall. The hard cap only bounds the pathological case.
const qn=45000;
// fetch() cannot report upload progress at all, so the one call the phone watches a bar
// fill for takes the XMLHttpRequest path: its upload events are the bytes actually
// leaving the device. Every other call stays on fetch.
function rpcUpload(method,payload,onProgress,timeoutMs){
  if(typeof XMLHttpRequest!=='function')return rpc(method,payload,timeoutMs);
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    let lastByteAt=Date.now(),qp=null,settled=false;
    const stop=()=>{if(qp!==null)clearInterval(qp);qp=null};
    const fail=(kind,cause)=>{if(settled)return;settled=true;stop();const e=new Error(kind==='timeout'?L.requestTimeout:'');if(kind==='timeout')e.timeout=true;else e.disconnected=true;if(cause)e.cause=cause;reject(e)};
    xhr.open('POST','/api/rpc',true);
    xhr.setRequestHeader('content-type','application/json');
    if(onProgress)xhr.upload.onprogress=(ev)=>{lastByteAt=Date.now();if(!ev.lengthComputable)return;try{onProgress(Math.min(ev.loaded,ev.total),ev.total)}catch{}};
    // Upload bytes are only half the wait: handing the body to the host and getting a
    // receipt back emits no progress at all, so the last byte restarts the stall clock and
    // the response phase gets its own full window.
    xhr.upload.onload=()=>{lastByteAt=Date.now()};
    xhr.onload=()=>{
      if(settled)return;
      if(String(xhr.responseURL||'').indexOf('/consent')>=0){settled=true;stop();const e=new Error('');e.consentGate=true;reject(e);location.replace('/consent?next=/');return}
      if(xhr.status===401){fail('network',null);return}
      let j=null;try{j=JSON.parse(xhr.responseText||'null')}catch{}
      if(xhr.status>=400||!j||!j.ok){if(settled)return;settled=true;stop();reject(rpcFailure(j,xhr.status));return}
      settled=true;stop();resolve(j.value);
    };
    xhr.onerror=()=>fail('network',new Error('upload transport error'));
    xhr.ontimeout=()=>fail('timeout',null);
    xhr.onabort=()=>fail('timeout',null);
    xhr.timeout=timeoutMs||RPC_SLOW_TIMEOUT_MS*4;
    qp=setInterval(()=>{if(Date.now()-lastByteAt>=qn)xhr.abort()},5000);
    try{xhr.send(JSON.stringify({method,payload}))}catch(cause){fail('network',cause)}
  });
}
const HPOST={method:'POST',headers:{'content-type':'application/json'}};
async function rpc(method,payload={},timeoutMs){const read=RPC_READS.includes(method);const cap=typeof timeoutMs==='number'?timeoutMs:(method==='session.history'?20000:method==='file.upload'||method==='command.execute'||method==='session.prompt'?RPC_SLOW_TIMEOUT_MS:RPC_TIMEOUT_MS);for(let attempt=0;;attempt++){const controller=typeof AbortController==='function'?new AbortController():null;const timer=controller&&cap>0?setTimeout(()=>controller.abort(),cap):null;let r;try{r=await fetch('/api/rpc',{...HPOST,body:JSON.stringify({method,payload}),...(controller?{signal:controller.signal}:{})})}catch(cause){const aborted=!!(controller&&controller.signal.aborted);const e=new Error(aborted?L.requestTimeout:'');e.disconnected=!aborted;e.timeout=aborted;e.cause=cause;throw e}finally{if(timer!==null)clearTimeout(timer)}if(r.url&&new URL(r.url).pathname==='/consent'){const e=new Error('');e.consentGate=true;location.replace('/consent?next=/');throw e}if(r.status===401){const e=new Error('');e.disconnected=true;throw e}let j;try{j=await r.json()}catch{j=null}if(!r.ok||!j||!j.ok){const e=rpcFailure(j,r.status);if(read&&!attempt&&e.transport)continue;if(read&&e.transport&&rpcStrike(method)<3)e.quiet=true;throw e}if(read)rpcClear(method);return j.value}}
// S2-4 read-method retry + strike bucket. Helpers live here so the house sandbox, which
// slices from function rpc( to function isStreamDownCopy(, still sees them.
const RPC_READS='session.list session.history session.tails session.titles session.projections session.models agentPreset.list workspace.list bot.team bot.earlier settings.describe commands.list skills.list permissionPresets.catalog interaction.pending'.split(' ');
const rpcFails=new Map();
function rpcStrike(method){const now=Date.now(),b=rpcFails.get(method),n=b&&now-b.at<1e4?b.n+1:1;rpcFails.set(method,{at:now,n});return n}
function rpcClear(method){rpcFails.delete(method)}
// A dropped stream and a turn the desktop failed both explain themselves, and the next
// successful poll must not erase them: that pair of erasures is what made a disconnect
// invisible (P0-C). importantErrorActive is the flag the recovery path releases.
function isStreamDownCopy(text){const value=String(text||'');return value===L.disconnectedRetry||value===L.streamDownTunnel||value===L.streamDownHost||value===L.streamDownFailed||value===L.streamDownBackground}
function importantChatCopy(text){return isStreamDownCopy(text)||isStreamCodeCopy(text)||String(text||'').indexOf(L.streamFailure)===0}
// The bridge sends a locale-free reason; its English message is diagnosis only.
// Every branch still starts with L.streamFailure, because importantChatCopy() keys off
// that prefix to decide whether a clean poll is allowed to erase the line — except a
// code the map knows, which names the reason in plain words instead (and stays standing
// because the failure listener marks it important).
function streamFailureCopy(frame){const code=frame&&frame.code;if(code&&frame.reason==='host-error'&&STREAM_CODE_COPY[code])return L[STREAM_CODE_COPY[code]];const known={backoff:L.streamFailBackoff,transport:L.streamFailTransport,'host-error':L.streamFailHost};const copy=known[frame&&frame.reason]||(frame&&frame.message)||L.streamFailure;return copy+(frame&&frame.code?' ('+frame.code+')':'')}
// A standing chat notice used to be permanent: it only left when a stream frame proved
// recovery, and the drop that painted it often delivered no further frame at all. Three
// exits now exist — the frame (unchanged), a 90s deadline armed right here, and a tap on
// the banner's right end. The deadline and the tap both ask the transient guard instead of
// assigning text, so the "no bare erasure" rule the disconnect audit pinned stays true.
// The deadline is written as a literal so this function stays extractable by the notice
// sandboxes, which own the page flags but not a module-scope constant.
function showError(id,error,fallback){if(error?.quiet)return;const conn=!!(error&&(error.timeout||error.transport||error.disconnected));if(conn){
    if(id==='listError'){void checkConnection();return}if(id==='chatError'){const shown=error?.disconnected?paintStreamDown(streamConnected&&Date.now()-lastStreamFrameAt<30000?L.streamDownHost:L.disconnectedRetry):paintStreamDown();if(shown||streamDownNoticeShown)return}}const text=error?.disconnected?L.disconnectedRetry:streamCodeCopy(error?.errorCode)||error?.message||fallback||L.failed;$(id).textContent=text;if(id==='chatError'){importantErrorActive=!!(error?.disconnected||error?.important)||importantChatCopy(text);const painted=text;if(importantErrorActive&&typeof setTimeout==='function'){const deadline=setTimeout(()=>{const el=$('chatError');if(el&&el.textContent===painted)dismissChatNotice(el,null,{force:true})},90000);if(typeof deadline?.unref==='function')deadline.unref()}}}
function clearTransientError(id){if(id==='chatError'&&importantErrorActive)return;const el=$(id);if(el)el.textContent=''}
// The notice's right end doubles as its dismiss control. #chatError stays a plain content
// element (the empty-banner collapse and its structural lock both depend on it being
// empty when there is nothing to say), so the affordance is CSS and this only reads where
// the tap landed. The 90s deadline enters through the same door with force, because it has
// no pointer to locate and its own caller already proved the copy is the one it armed for:
// one function decides every exit, so the "no bare erasure" rule lives in one place.
let chatErrorTapZone=false;
function dismissChatNotice(el,event,options){if(!options?.force){if(!chatErrorTapZone)return;const box=el&&typeof el.getBoundingClientRect==='function'?el.getBoundingClientRect():null;const x=event&&event.clientX;if(!box||typeof x!=='number'||x<box.right-40)return}importantErrorActive=false;clearTransientError('chatError');setStatusCopy(L.statusConnected)}
${turnKeyOf.toString()}
${stepKey.toString()}
${contentBlocks.toString()}
${eventSeq.toString()}
// Host clock values never meet the phone's wall clock: the only thing the page
// takes from an event stamp is a span between two of them (turn start -> newest
// record), and it spends that span on its own clock. Two machines' absolute
// clocks are never subtracted here, which is why a skewed host cannot pin the
// status the way the old elapsed-start comparison did.
// The elapsed clock measures only the host's own readings: the host stamps
// turn/start on its machine, and subtracting the phone's wall clock from that
// stamp let any skew past a second pin a bogus duration (or pin it forever).
// The span also never walks backwards — a repaint or a re-entry can hand back
// an older host stamp, but the shown value only grows (2026-10-22 口径,
// restored verbatim from 0b13261b^ by ui-pocket-time-system-20261224). While a
// clock is running the reading never shows 0秒: a turn is at least one second
// old the moment its first host-stamped tick lands, so the exit floors the
// reading at 1000 ms (the missing-start early return still yields 0, which is
// what drops the status line back to the bare phrase).
function runningElapsedMs(){if(turnElapsedHostStart<=0)return 0;const now=hostNowAt();if(now<turnElapsedHostStart)return 0;const span=now-turnElapsedHostStart;if(span>turnElapsedShown)turnElapsedShown=span;return Math.max(1000,turnElapsedShown)}
function eventTimeOf(entry){const e=entry&&(entry.event||entry),t=e&&e.time;return typeof t==='number'&&Number.isSafeInteger(t)&&t>0?t:0}
// The elapsed counter is the desktop's own clock, carried over the pipes that are
// already open (2026-10-22, user ruling: 「直接把那个时间传到手机」). Two carriers
// hand it down and neither is a new request: the hostNow field on the bridge's
// SSE status frame (every 30s on lan) and on every /api/session/events answer
// (tunnel mode, 1.5-6s). A turn's duration is then one host stamp minus another —
// the running turn's own turn/start stamp — so it is right on the very first
// paint after a re-entry and it cannot rewind. The phone contributes nothing but
// the tick between two readings: hostNow becomes a local base pair, and the
// display is that base plus however long ago it landed. No host stamp is ever
// compared with Date.now().
function noteHostClock(value){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<=0)return;if(value<=hostClockAt)return;hostClockAt=value;hostClockLocalAt=Date.now()}
function hostNowAt(){if(hostClockAt<=0)return 0;const tick=Date.now()-hostClockLocalAt;return hostClockAt+(tick>0?tick:0)}
// A projection stamp such as a subagent row's createdAt is the desktop's clock too,
// so "running for N minutes" measures it against the same reading instead of the
// phone's wall clock (the last cross-machine subtraction on this page, removed 2026-10-22).
function hostSpanSince(stamp){const now=hostNowAt();return now>stamp?now-stamp:0}
// Records that carry no seq keep the position at which they arrived instead of
// being appended after the whole transcript, which made them jump below newer
// turns. Their key is anchored to the seq immediately before them plus a share
// of the run position, so the same record keeps the same key no matter what
// else is merged alongside it (the old cursor key moved when history was
// prepended). Duplicate seqs are still dropped (first occurrence wins).
function mergeEntries(list){const map=new Map(),rows=[];let anchor=-1,run=0;for(let i=0;i<list.length;i+=1){const entry=list[i],s=eventSeq(entry);if(s>=0){if(map.has(s))continue;map.set(s,entry);anchor=s;run=0;rows.push({key:s,entry});continue}run+=1;rows.push({key:anchor+0.5*(run/(run+1)),entry})}rows.sort((a,b)=>a.key-b.key);mergeEntries.lastKeys=rows.map(row=>row.key);return rows.map(row=>row.entry)}
// Older pages (pull-older) sit below the live SSE snapshot window; merged by seq.
// One frame paints the transcript and then judges the running turn from the same
// window, so the merge ran twice per frame on every streamed token. The result is
// cached against the exact inputs it was built from: the two source arrays by
// identity plus the revision counter the stream bumps on every record. Any of
// them moving recomputes; nothing else does.
function windowEvents(){const key=olderEvents.length+':'+streamEvents.length+':'+(typeof streamRevision==='number'?streamRevision:'-');if(windowEvents._key===key&&windowEvents._older===olderEvents&&windowEvents._stream===streamEvents){windowEvents.hits=(windowEvents.hits||0)+1;return windowEvents._rows}windowEvents._key=key;windowEvents._older=olderEvents;windowEvents._stream=streamEvents;windowEvents.misses=(windowEvents.misses||0)+1;windowEvents._rows=mergeEntries(olderEvents.concat(streamEvents));return windowEvents._rows}
${visibleMessages.toString()}
${isMessageRow.toString()}
${messageKeys.toString()}
  // A steered (queued) message is spliced into the turn that was already
  // running, so the host hands it the newest seq and mergeEntries — which orders
  // strictly by seq — leaves it at the very bottom of the transcript, under the
  // answer that was streaming when the user wrote it (user 2026-10-19, with a
  // screenshot: a 19:02 bubble drawn below the 19:04 reply). The seq is the
  // host's call and cannot be rewritten here, but the message's own clock rides
  // along with it, so a user bubble whose stamp precedes a stamped row above it
  // moves back up to where it was written.
  //
  // It moves past whole units, not rows. A stamped answer and the clock-less rows
  // hanging off it — the attachment card (presented files keep no stamp of their
  // own), the process card, a turn error — travel together: the bubble lands above
  // or below such a unit, never inside it. Comparing rows one at a time is what
  // produced the 2026-10-20 report (the attachment of the previous answer shown
  // above a freshly written bubble): the first version made a clock-less row a
  // wall, so the bubble never got past the running turn's process card; the second
  // (a5dd642) made it transparent, so the bubble slid in between an answer and its
  // own attachment. Neither says where a message belongs — the unit does. A run
  // with no clock in it is still transparent, and with no clock above the bubble
  // at all nothing moves and seq order stands.
${orderUserBubblesByTime.toString()}
function mdImageHook(path){const known=knownPathsOf(activeSession);return!!(known&&known.has(path))}
${markdownScript()}
function activityIcon(kind){return kind==='think'?'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 1.75a4 4 0 0 0-2.66 6.98c.43.38.66.88.66 1.4v.12h4v-.12c0-.52.23-1.02.66-1.4A4 4 0 0 0 7 1.75Z" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/><path d="M5.4 12h3.2M5.75 10.25h2.5" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"/></svg>':'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><rect x="1.75" y="2.25" width="10.5" height="9.5" rx="2" stroke="currentColor" stroke-width="1.15"/><path d="m4 5 1.5 1.5L4 8M7.5 8h2.5" stroke="currentColor" stroke-width="1.15"'+SCLR+'/></svg>'}
function activityChevron(){return'<span class="activity-chevron" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="m4.5 2.5 3.5 3.5-3.5 3.5" stroke="currentColor" stroke-width="1.25"'+SCLR+'/></svg></span>'}
function reasoningSummary(text,streaming){const lines=String(text||'').split('\\n').map(line=>line.trim()).filter(Boolean);return lines.length?(streaming?lines[lines.length-1]:lines[0]):L.running}
// Expansion state used to survive for the turn fold only, so a thinking or tool block the
// user had opened snapped shut on the next repaint. Both kinds now share one key space,
// with turn: / block: prefixes keeping the two namespaces apart. The map is capped so a
// long conversation cannot keep growing it, and the oldest entry goes first.
function rememberOpenState(key,open){if(!key)return;turnOpenState.set(key,open);const max=typeof TURN_OPEN_STATE_MAX==='number'?TURN_OPEN_STATE_MAX:400;while(turnOpenState.size>max){const oldest=turnOpenState.keys().next().value;turnOpenState.delete(oldest)}}
// Webviews built on the older WebKit toggle path refuse to flip a native
// <details> whose <summary> is display:flex — and every fold header on this page
// is flex. Desktop chrome is unaffected, which is exactly the reported shape:
// folds tap fine on the desktop browser but "点开没反应" on the phone. The
// desktop client does not rely on the native toggle either — its process-group
// header is a button with an onClick driver — so this page drives the flip the
// same way: a delegated tap on a summary preventDefaults the native action (on
// healthy browsers that suppression is what avoids a native+manual double flip)
// and sets .open by hand. The toggle listener above then records the state, so
// the manual flip survives the next repaint just like a native one.
function bindOpenState(root){root.querySelectorAll('details.thinking').forEach(el=>{if(el.dataset.openBound)return;el.dataset.openBound='1';el.addEventListener('toggle',()=>rememberOpenState(el.dataset.openKey,el.open))});const box=root.closest?root.closest('#messages'):null;if(box&&!box.dataset.summaryTapBound){box.dataset.summaryTapBound='1';box.addEventListener('click',event=>{if(event.defaultPrevented)return;const summary=event.target&&event.target.closest?event.target.closest('summary'):null;if(!summary||!box.contains(summary))return;const details=summary.parentElement;if(!details||details.tagName!=='DETAILS')return;event.preventDefault();details.open=!details.open;if(typeof rememberOpenState==='function'&&details.dataset.openKey!==undefined)rememberOpenState(details.dataset.openKey,details.open)})}}
  // An image whose attachment the host has already dropped used to render as an
  // empty string, and the rule that hides an empty message then took the whole row
  // out of the transcript: a history message that was only a picture simply
  // vanished. It leaves a named chip in its place now.
// The Host's session/attachment RPC requires a full image reference (strict
// schema: attachmentId + mediaType + bytes + width + height) — a bare id is
// rejected with gateway/input-invalid. The attachment record the page already
// holds carries every field; append them all.
function attachmentUrl(a){a=a||{};let u='/api/session-attachment?sessionId='+encodeURIComponent(activeSession||'')+'&attachmentId='+encodeURIComponent(a.attachmentId||'');if(a.mediaType)u+='&mediaType='+encodeURIComponent(a.mediaType);if(a.bytes)u+='&bytes='+a.bytes;if(a.width)u+='&width='+a.width;if(a.height)u+='&height='+a.height;if(a.name)u+='&name='+encodeURIComponent(a.name);return u}
function renderBlock(block,streaming,openKey){if(!block)return'';if(block.kind==='turn-error')return'<div class="turn-error-bubble"><svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M9 5v4.4" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="9" cy="12.1" r=".95" fill="#fff"/></svg><span class="turn-error-text"><span class="turn-error-title">'+esc(block.label)+'</span>'+(block.detail?'<span class="turn-error-detail">'+esc(block.detail)+'</span>':'')+'</span></div>';if(block.kind==='text')return'<div class="markdown'+(streaming?' streaming':'')+'">'+markdown(block.text)+'</div>';if(block.kind==='attachment-summary')return'<div class="draft-chip-row">'+(Array.isArray(block.chips)?block.chips:[]).filter(Boolean).map((bit)=>'<span class="draft-chip">'+esc(String(bit))+'</span>').join('')+'</div>';if(block.kind==='event')return'<span class="earlier-event"'+(block.role?' data-role="'+esc(String(block.role))+'"':'')+'>'+esc(String(block.text||''))+'</span>';if(block.kind==='divider')return'<div class="earlier-divider"><span>'+esc(block.text)+'</span></div>';if(block.kind==='approval')return'<div class="question-shell"><div class="question-top"><div class="question-context"><strong>'+esc(block.head)+'</strong>'+(block.body?'<span>'+esc(block.body)+'</span>':'')+'</div></div><div class="question-body">'+(block.yes?'<div class="question-options"><button type="button" class="question-option" data-approve="'+esc(block.id)+'" data-choice="allow">'+esc(L.approvalAllow)+'</button><button type="button" class="question-option" data-approve="'+esc(block.id)+'" data-choice="reject">'+esc(L.approvalReject)+'</button></div>':(block.expired?'<div class="question-detail">'+esc(L.approvalExpired)+'</div>':'<div class="question-detail">'+esc(L.approvalPc)+'</div>'))+'</div></div>';if(block.kind==='reasoning'){const state=streaming?'running':'ok',held=typeof turnOpenState==='undefined'?undefined:turnOpenState.get(openKey),open=held===true;return'<details class="thinking"'+(open?' open':'')+' data-open-key="'+esc(openKey||'')+'" data-state="'+state+'"><summary><span class="activity-leading">'+activityIcon('think')+'</span><span class="activity-title">'+L.think+'</span><span class="activity-dot" aria-hidden="true"></span><span class="activity-summary">'+esc(reasoningSummary(block.text,streaming))+'</span>'+activityChevron()+'</summary><div class="thinking-body markdown'+(streaming?' streaming':'')+'">'+markdown(block.text)+'</div></details>'}if(block.kind==='tool')return renderProcessLine({category:toolActivityCategory(block.name),items:[{block,index:-1}]},streaming);if(block.kind==='image'){const a=block.attachment||{};if(block.inline&&block.inline.data)return'<div class="attach-image"><img loading="lazy" data-lightbox="image" data-name="'+esc(block.name||'image')+'" src="data:'+esc(block.inline.mediaType||'image/png')+';base64,'+block.inline.data+'" alt="'+esc(block.name||'image')+'"></div>';if(block.offloaded||!a.attachmentId)return'<div class="attach-image attach-gone"><span>'+esc(L.imageGone)+'</span></div>';return'<div class="attach-image"><img loading="lazy" data-lightbox="image" data-name="'+esc(a.name||'image')+'" src="'+attachmentUrl(a)+'" alt="'+esc(a.name||'image')+'"></div>'}if(block.kind==='file'){const a=block.attachment||{},chip=()=>'<span class="attach-file-name">'+esc(a.name||L.fileChip)+'</span>'+(a.bytes?'<span class="attach-file-bytes">'+formatBytes(a.bytes)+'</span>':'');if(a.attachmentId){if(isTextualAttachment(a))return'<button type="button" class="attach-file attach-file-open" data-file-preview="'+esc(a.attachmentId)+'" data-file-name="'+esc(a.name||L.fileChip)+'" aria-label="'+esc(L.previewFile)+'">'+FILE_SVG+chip()+'<span class="attach-file-action" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8Z" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="1.9" stroke="currentColor" stroke-width="1.3"/></svg></span></button>';return'<a class="attach-file attach-file-open" href="'+attachmentUrl(a)+'" download>'+FILE_SVG+chip()+'<span class="attach-file-action" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 16 16" fill="none"><path d="M8 3v8M8 11 4.5 7.5M8 11l3.5-3.5" stroke="currentColor" stroke-width="1.4"'+SCLR+'/></svg></span></a>'}return'<span class="attach-file">'+FILE_SVG+chip()+'</span>'}if(block.kind==='presented'){const files=Array.isArray(block.files)?block.files:[],cards=[];for(const f of files){const p=f&&typeof f.path==='string'?f.path:'';if(!p)continue;const name=baseNameOf(p),desc=f&&typeof f.description==='string'?f.description:'';if(isImagePath(p)){cards.push('<figure class="attach-image presented-image"><img loading="lazy" data-lightbox="image" data-name="'+esc(name)+'" data-path="'+esc(p)+'" src="'+sessionFileUrl(p)+'" alt="'+esc(desc||name)+'">'+(desc?'<figcaption class="presented-desc">'+esc(desc)+'</figcaption>':'')+'</figure>')}else{cards.push('<a class="attach-file presented-file" href="'+sessionFileUrl(p)+'" download="'+esc(name)+'">'+FILE_SVG+'<span class="attach-file-name">'+esc(name)+'</span>'+(desc?'<span class="attach-file-desc">'+esc(desc)+'</span>':'')+'</a>')}}return cards.length?'<div class="presented-group">'+cards.join('')+'</div>':''}return''}
// ---- Image/file capability organs (2026-10-07-feat-pocket-image-file-capability).
// Pure name/type helpers for the attachment cards, the presented-file cards and
// the markdown-image rewrite. They sit between renderBlock and renderProcessLine
// on purpose: the renderer sandboxes slice exactly that window, so anything the
// image/file branches call must travel with it. sessionFileUrl reads
// activeSession the way renderBlock's attachment links already do.
function baseNameOf(path){const value=String(path||''),cut=Math.max(value.lastIndexOf('\\\\'),value.lastIndexOf('/'));return cut>=0?value.slice(cut+1):value}
function extOf(path){const name=baseNameOf(path),dot=name.lastIndexOf('.');return dot>0?name.slice(dot+1).toLowerCase():''}
const IMAGE_FILE_EXTS=['png','jpg','jpeg','gif','webp','bmp','avif'];
function isImagePath(path){return IMAGE_FILE_EXTS.includes(extOf(path))}
const TEXT_FILE_EXTS=['txt','md','markdown','json','xml','yml','yaml','toml','ini','cfg','conf','csv','tsv','log','js','mjs','cjs','ts','tsx','jsx','css','scss','html','htm','sh','bash','zsh','bat','cmd','ps1','py','rb','php','java','c','h','cpp','hpp','cs','go','rs','swift','kt','sql','diff','patch','env'];
function isTextualAttachment(attachment){const media=String((attachment&&attachment.mediaType)||'').toLowerCase();if(media){if(media.indexOf('text/')===0)return true;if(media==='application/json'||media==='application/xml'||media==='application/javascript'||media==='application/x-sh'||media==='application/sql')return true;if(/\\+(json|xml)$/.test(media))return true;return false}return TEXT_FILE_EXTS.includes(extOf((attachment&&attachment.name)||''))}
function sessionFileUrl(path){return '/api/session-file?sessionId='+encodeURIComponent(activeSession)+'&path='+encodeURIComponent(path)}
function processRows(blocks){
  const order=[],seen=new Map()
  for(const block of blocks||[]){
    if(!block||block.kind!=='tool')continue
    const category=toolActivityCategory(block.name)
    if(pendingQuestion&&category==='questions'&&block.status==='running'&&block.name==='ask_user_question')continue
    let row=seen.get(category)
    if(!row){row={category:category,done:0,running:false,failed:0};seen.set(category,row);order.push(row)}
    if(block.status==='running')row.running=true
    else{row.done+=1;if(block.status==='error')row.failed+=1}
  }
  const rows=[]
  for(const row of order){if(row.done>0)rows.push({category:row.category,count:row.done,running:false,failed:row.failed,broken:row.failed});if(row.running)rows.push({category:row.category,count:0,running:true})}
  return rows
}
function toolTarget(a){let o=a;if(typeof o==='string')try{o=JSON.parse(o)}catch(e){o=null}let v='';if(o&&typeof o==='object')for(const k of ['file_path','path','command','pattern','query','url','description','prompt','name'])if(typeof o[k]==='string'&&o[k]){v=o[k];break}return v.length>64?v.slice(0,64)+'…':v}
// The process card's clock comes from the host _time stamps the blocks already
function processCardHtml(blocks,streaming,openKey){const b=(blocks||[]).filter(Boolean);if(!b.length)return'';const o={verbs:L.stepVerbs||{},done:L.stepDone||{},sep:L.processSep,count:L.toolCount,failedTemplate:L.toolFailedCount},tools=b.filter(x=>x.kind==='tool'),thinks=b.filter(x=>x.kind==='reasoning'),rows=processRows(tools),title=processLineText(rows,o)||L.think,running=tools.some(x=>x.status==='running'),failed=tools.some(x=>x.status==='error'),state=running?'running':failed?'error':'ok',live=streaming&&running;const strip=s=>{const i=s.indexOf('>');return i<0?'':s.slice(i+1,-6)},cells=tools.map(x=>{const h=processLineHtml([{category:toolActivityCategory(x.name),count:1,running:x.status==='running',failed:x.status==='error'}],false),t=toolTarget(x.args);return t?h.replace('</div>','<span class="tool-target">'+esc(t)+'</span></div>'):h}).join('');let sum=strip(processLineHtml(rows,false));if(!sum)sum=activityIcon('tool')+'<span class="activity-title">'+esc(title)+'</span>';sum+=activityChevron();return'<details class="thinking"'+(turnOpenState.get(openKey)===true?' open':'')+' data-open-key="'+esc(openKey||'')+'" data-state="'+state+'"'+(live?' data-live="1"':'')+'><summary>'+sum+'</summary><div class="thinking-body">'+thinks.map(x=>'<div class="markdown'+(streaming?' streaming':'')+'">'+markdown(x.text)+'</div>').join('')+cells+'</div></details>'}
function processLineHtml(rows,live){const a=rows||[],line=processLineText(a,{verbs:L.stepVerbs||{},done:L.stepDone||{},sep:L.processSep,count:L.toolCount,failedTemplate:L.toolFailedCount});if(!line)return'';const state=a.some(r=>r&&r.running)?'running':a.some(r=>r&&r.failed)?'error':'done';return'<div class="process-line" data-state="'+state+'"'+(live&&state==='running'?' data-live="1"':'')+'><span class="activity-leading">'+activityIcon('tool')+'</span><span class="activity-title">'+esc(line)+'</span></div>'}
function renderProcessLine(cluster,streaming){
  const items=cluster&&Array.isArray(cluster.items)?cluster.items:[]
  if(!items.length)return''
  const blocks=items.map(item=>item&&item.block).filter(Boolean)
  if(!blocks.length)return''
  if(pendingQuestion&&cluster.category==='questions'&&blocks.length===1&&blocks[0].status==='running'&&blocks[0].name==='ask_user_question')return''
  const running=blocks.some(block=>block.status==='running'),failed=blocks.some(block=>block.status==='error')
  return processLineHtml([{category:cluster.category,count:blocks.length,running:running,failed:failed}],streaming)
}
function renderMessage(message){
  if(message.turnProcess){const all=(message.blocks||[]).filter(Boolean);if(!all.length)return'';return '<div class="message assistant'+(message._history?' msg-hist':'')+'">'+processCardHtml(all,message.streaming,message.turnKey+'#'+message.segment+'#agg')+'</div>'}
  const blocks=message.blocks.filter(Boolean);if(message.role==='turn-error')return blocks.map(block=>renderBlock(block,false)).join('');return'<div class="message'+(message._history?' msg-hist':'')+' '+message.role+(message._earlier?' earlier-msg':'')+'">'+blocks.map((block,index)=>renderBlock(block,message.streaming&&index===blocks.length-1,index?message.openKey+':'+index:message.openKey)).join('')+renderMessageTail(message)+'</div>'}
  function formatElapsed(ms){const sec=Math.max(0,Math.floor((Number(ms)||0)/1000)),hour=Math.floor(sec/3600),min=Math.floor((sec%3600)/60),rest=sec%60;let out='';if(hour)out+=hour+L.durHour;if(sec>=60)out+=min+L.durMin;out+=rest+L.durSec;return out}
  function pad2(n){return String(n).padStart(2,'0')}
  function formatMessageClock(time,now){const at=new Date(Number(time)),ref=new Date(now??Date.now()),clock=pad2(at.getHours())+':'+pad2(at.getMinutes());const qz=at.getFullYear()===ref.getFullYear();if(qz&&at.getMonth()===ref.getMonth()&&at.getDate()===ref.getDate())return clock;if(qz)return L.clockMd.replace('{m}',String(at.getMonth()+1)).replace('{d}',String(at.getDate()))+' '+clock;return L.clockYmd.replace('{y}',String(at.getFullYear())).replace('{m}',String(at.getMonth()+1)).replace('{d}',String(at.getDate()))+' '+clock}
  function renderMessageTail(message){const clock=(message.messageTime&&!message.streaming)?formatMessageClock(message.messageTime):'';return clock?'<span class="msg-tail"><span class="msg-clock">'+esc(clock)+'</span></span>':''}
  // The composer used to force a reflow on every keystroke: write the minimum height,
  // read scrollHeight back, then write the real height. The height only needs revisiting
  // when the text crosses a wrap tier, so the last tier and the fact that a height was
  // written at all are remembered on the function itself. A tier is 16 characters — under
  // one CJK line at the composer's width, so the height can never lag a full line behind
  // the text. Same-tier keystrokes now touch no layout, while shrinking still crosses a
  // tier and re-measures (one read, as before).
  function syncPromptUi(){const prompt=$('prompt'),text=prompt.value,tier=text.length?Math.ceil(text.length/16):0;if(!syncPromptUi._wrote||syncPromptUi._tier!==tier){syncPromptUi._wrote=true;syncPromptUi._tier=tier;prompt.style.height='40px';prompt.style.height=Math.min(150,Math.max(40,prompt.scrollHeight))+'px'}const wy=!!text.trim();const vc=!!readyDrafts().length;const canSend=wy||vc;$('send').hidden=agentRunning&&!canSend;const cancel=$('cancel');cancel.hidden=!agentRunning||canSend;if(cancel._stopping!==stopPending){cancel._stopping=stopPending;cancel.innerHTML=stopPending?SPIN_SVG:STOP_SVG}cancel.disabled=stopPending;$('send').disabled=!canSend;const subStop=$('subagentCancel');if(subStop){const visible=!!subagentView&&agentRunning;subStop.hidden=!visible;if(visible){if(subStop._stopping!==stopPending){subStop._stopping=stopPending;subStop.innerHTML=stopPending?SPIN_SVG:STOP_SVG}subStop.disabled=stopPending}}if(typeof syncComposerHeight==='function')syncComposerHeight()}
  // The thinking status used to be retired by comparing the host's own turn/start
  // stamp with the phone's wall clock. The host stamps that time on its own machine
  // (the session log does it on append), so any skew past a second left the status
  // pinned forever — with it the send and cancel buttons stayed inverted and the
  // history poll stayed locked at its active rate. Retirement is a monotonic
  // quantity now: the send records the newest seq in this session's log and the
  // first turn boundary above that seq ends the wait. No clock from two machines is
  // ever compared, and the timer below clears the flag unconditionally in case that
  // boundary never arrives.
  function clearAwaitingTurn(){awaitingTurnSeq=null;if(awaitingTurnTimer!==null){clearTimeout(awaitingTurnTimer);awaitingTurnTimer=null}}
  function armAwaitingTurn(seq){awaitingTurnSeq=seq;if(awaitingTurnTimer!==null)clearTimeout(awaitingTurnTimer);awaitingTurnTimer=setTimeout(expireAwaitingTurn,AWAITING_TURN_MAX_MS)}
  // A steer joins the turn that is already open, so the host answers it with no
  // new turn/start — the awaiting clock then times out while the turn is still
  // running. Wiping the run here is what restarted the elapsed counter every time
  // the reader typed mid-turn (2026-10-22: 深度思考中… 1m04s upstairs, 23s downstairs,
  // same turn) and what dropped the stop button seconds after it was tapped.
  function expireAwaitingTurn(){awaitingTurnTimer=null;awaitingTurnSeq=null;if(turnRunningOpen){syncPromptUi();syncTurnStatus();if(activeSession)schedulePoll();return}turnRunningSeq=-1;turnRunningOpen=false;agentRunning=false;stopPending=false;lastHistoryKey='';turnElapsedHostStart=0;turnElapsedShown=0;turnElapsedTurn=null;turnRetry=null;stopTurnStatusTimer();syncPromptUi();syncTurnStatus();if(activeSession)schedulePoll()}
  // Bounded retirement for the turn high-water below: the mark never expires alone, so a stalled turn would pin the phone on thinking.
  function clearTurnRunningWatch(){if(turnRunningTimer!==null){clearTimeout(turnRunningTimer);turnRunningTimer=null}}
  // A silent log is not proof the turn ended. 2026-10-13 live report: 「运行时间比较长了以后…
  // 右下角按道理应该是停止按钮的，就变成发送按钮了，在手机上就不能停止会话了」. A long tool call or
  // a busy subagent can go quiet past TURN_RUNNING_IDLE_MAX_MS while the host still works, and
  // retiring on silence alone took the stop button away — the one control that could still end
  // the turn. So the bound now triggers a consult of the host's own row instead of a verdict:
  // running per the host keeps the turn open (and re-arms the watch), and only a host that says
  // nothing is running — or a consult that failed — retires it. agentRunning stays true across
  // the round trip, so there is no flicker either way.
  function expireTurnRunning(){clearTurnRunningWatch();if(pendingQuestion!==null||awaitingTurnSeq!==null){if(turnRunningOpen)turnRunningTimer=setTimeout(expireTurnRunning,TURN_RUNNING_IDLE_MAX_MS);return}if(!turnRunningOpen||turnRunningConfirming)return;if(turnRunningSeenSeq>turnRunningSeq)turnRunningSeq=turnRunningSeenSeq;turnRunningConfirming=true;confirmTurnRunning(turnRunningSeenSeq)}
  function confirmTurnRunning(seenAtStart){rpc('session.list',{sessionIds:[activeSession]}).then((value)=>{const rows=value&&Array.isArray(value.items)?value.items:[];let busy=false;for(const item of rows){if(!item||item.sessionId!==activeSession)continue;if(item.running===true||item.descendantRunning===true)busy=true}finishTurnConfirm(seenAtStart,busy)}).catch(()=>finishTurnConfirm(seenAtStart,false))}
  function finishTurnConfirm(seenAtStart,busy){turnRunningConfirming=false;if(!turnRunningOpen)return;if(turnRunningSeenSeq>seenAtStart){watchTurnRunning(turnRunningSeenSeq);return}if(busy){watchTurnRunning(turnRunningSeenSeq);if(activeSession)schedulePoll();return}turnRunningOpen=false;stopPending=false;agentRunning=awaitingTurnSeq!==null;const cr=sessionSummaries.find(s=>s&&s.sessionId===activeSession);if(cr){cr.running=false;cr.descendantRunning=false}lastHistoryKey='';turnElapsedHostStart=0;turnElapsedShown=0;turnElapsedTurn=null;turnRetry=null;stopTurnStatusTimer();syncPromptUi();syncTurnStatus();if(activeSession)schedulePoll()}
  function watchTurnRunning(maxSeq){if(maxSeq>turnRunningSeenSeq){turnRunningSeenSeq=maxSeq;clearTurnRunningWatch()}if(!turnRunningOpen||awaitingTurnSeq!==null||pendingQuestion!==null){clearTurnRunningWatch();return}if(turnRunningTimer===null)turnRunningTimer=setTimeout(expireTurnRunning,TURN_RUNNING_IDLE_MAX_MS)}
  // Turn high-water: a boundary seen once survives window trimming.
  function noteTurnBoundary(entry){const event=entry.event||entry,type=String(event.type||'').toLowerCase();if(type!=='turn/start'&&type!=='turn/end')return;const seq=eventSeq(entry);let fresh=true;if(seq>=0){if(seq<turnRunningSeq)return;fresh=seq>turnRunningSeq;turnRunningSeq=seq}turnRunningOpen=type==='turn/start';const boundaryTime=eventTimeOf(entry);if(boundaryTime>0)turnRunningBoundaryAt=boundaryTime;if(turnRunningOpen){clearTurnRunningWatch();turnRunningSeenSeq=turnRunningSeq;if(fresh)stopPending=false;const started=event.data&&event.data.turn!==undefined?event.data.turn:event.turn,startedKey=started===undefined||started===null?'':String(started);if(!turnElapsedHostStart||turnElapsedTurn!==startedKey){turnElapsedTurn=startedKey;turnElapsedHostStart=eventTimeOf(entry);turnElapsedShown=0;turnRetry=null}}else{turnRunningClosedSeq=seq>=0?seq:turnRunningClosedSeq;if(boundaryTime>0)turnRunningClosedAt=boundaryTime;turnElapsedHostStart=0;turnElapsedShown=0;turnElapsedTurn=null;turnRetry=null}}
    // The cached row's own stamp decides whether it may still speak for the run:
  // compared in the event seq space when it carries projections.asOfSeq, else in
  // the host clock (updatedAt against the turn/end stamp). No comparable stamp
  // means it cannot be shown to postdate the close, so the boundary wins.
  function rowOutranksTurnEnd(row){const seq=Number(row&&row.projections&&row.projections.asOfSeq);if(Number.isSafeInteger(seq)&&seq>0&&turnRunningClosedSeq>=0)return seq>=turnRunningClosedSeq;const at=Number(row&&row.updatedAt);if(Number.isSafeInteger(at)&&at>0&&turnRunningClosedAt>0)return at>=turnRunningClosedAt;return false}
  // A host read is not automatically the newest word: a narrowed read can land
  // after a newer turn boundary was already applied (the read left before it).
  // Compared in one domain only — asOfSeq against the boundary seq space, updatedAt
  // against the boundary stamp — never one domain against the other. A read that
  // predates the newest applied boundary is dropped whole; equal/newer merges.
  function rowBeforeBoundary(read){const seq=Number(read&&read.projections&&read.projections.asOfSeq);if(Number.isSafeInteger(seq)&&seq>0)return turnRunningSeq>=0&&seq<turnRunningSeq;const at=Number(read&&read.updatedAt);return Number.isSafeInteger(at)&&at>0&&turnRunningBoundaryAt>0&&at<turnRunningBoundaryAt}
function updateRunning(events){let jz=false,maxSeq=-1,hostLatest=0,pushBoundary=null,rowOptimistic=optimisticRunning.has(activeSession);for(const entry of events){const seq=eventSeq(entry);if(seq>maxSeq)maxSeq=seq;const hostAt=eventTimeOf(entry);if(hostAt>hostLatest)hostLatest=hostAt;const event=entry.event||entry,t=String(event.type||'').toLowerCase();if(t!=='turn/start'&&t!=='turn/end')continue;const markBefore=turnRunningSeq;noteTurnBoundary(entry);if(turnRunningSeq!==markBefore)pushBoundary=t;if(awaitingTurnSeq!==null&&eventSeq(entry)>awaitingTurnSeq)jz=true}if(jz)clearAwaitingTurn();if(pushBoundary)reconcileOpenRow(pushBoundary);
const rw=typeof sessionSummaries!=='undefined'&&activeSession?sessionSummaries.find(s=>s?.sessionId===activeSession):null;
// The newest record in the batch is the freshest desktop stamp in hand, so it re-bases
// the host clock even before a status frame arrives (2026-10-22). Re-entering restarts
// nothing: the running turn's start stamp and this reading come off the same clock, so
// the span is complete on the first paint and only ever moves forward.
if(hostLatest>0)noteHostClock(hostLatest);if(rw?.updatedAt>hostLatest)noteHostClock(rw.updatedAt);const rowClosedKnown=turnRunningClosedSeq>=0||turnRunningClosedAt>0;if(rw&&(rw.descendantRunning===true||(rw.running===true&&!rowOptimistic&&(!rowClosedKnown||rowOutranksTurnEnd(rw)))))turnRunningOpen=true;watchTurnRunning(maxSeq);if(turnRunningOpen&&!turnElapsedHostStart)turnElapsedHostStart=rw?.updatedAt||hostLatest;agentRunning=turnRunningOpen||awaitingTurnSeq!==null;if(!agentRunning)stopPending=false;syncPromptUi();syncTurnStatus()}
  function updateGoal(projections){const next=goalOf(projections);if(!next||!currentGoal||!next.goal||!currentGoal.goal||next.goal.id!==currentGoal.goal.id)goalFolded=false;currentGoal=next;renderGoalBar()}
  function updateQueue(projections){queuedTurn=queuedRowsOf(projections);if(queueEditing!==null)return;renderQueueDock()}
  // Bar data: the parent's subagentCatalog projection (label/createdAt/mode,
  // the desktop CatalogDropdown rows) + child rows for running/error state.
  function updateSubagents(projections){const values=projections&&projections.values;subagentCatalog=values&&Array.isArray(values.subagentCatalog)?values.subagentCatalog:null;renderSubagentBar()}
  function subagentRowOf(childId){const rows=subagentRowsByParent.get(activeSession);if(!rows)return null;for(const row of rows){if(row&&row.sessionId===childId)return row}return null}
  // The boot snapshot need not carry every child row, so a parent can have a catalog
  // and still have no child rows on the phone. Pull the full list once per opened
  // session in that case (the bridge answers from its 10s window, so a repeat open is
  // cheap); at most one extra request per session.
  let dz=null;
  function refreshSubagentRowsIfNeeded(){if(subagentView||!activeSession)return;if(subagentRowsByParent.has(activeSession))return;if(dz===activeSession)return;dz=activeSession;void refreshActiveSessionSummary().catch(()=>{})}
  // The row feeding the parent's own status: the bridge marks it descendantRunning when
  // ANY row in the whole subtree runs (lib/projections.js applyDescendantRunning), which
  // is the host's own rule. Read here so the bar can say something about children it
  // cannot see individually. (2026-10-18)
  function parentRowOfActive(){for(const row of sessionSummaries){if(row&&row.sessionId===activeSession)return row}return null}
  // A child row that is missing from subagentRowsByParent proves nothing. No list the
  // phone reads promises every child row, so a child that has been quiet for a while is
  // absent even while it is working
  // (a long-running worker refreshes its row only at turn end) — and an external worker
  // may have no session row at all. Absent therefore stays "unknown": it never renders as
  // the parent being done, and while the parent carries descendantRunning it renders as
  // working (there IS a running descendant, we just cannot tell which one). (2026-10-18)
  function subagentStateOf(entry){const row=subagentRowOf(entry.id);if(!row){const parent=parentRowOfActive();return parent&&parent.descendantRunning===true?'unknown':'idle'}if(row.lastError||row.error||row.status==='error')return 'error';return row.running===true?'running':'idle'}
  function subagentDurationText(ms){if(!(ms>=0))return '';const minutes=Math.floor(ms/60000);if(minutes<1)return L.subagentJustNow;if(minutes<60)return L.subagentMinutes.replace('{n}',String(minutes));const hours=Math.floor(minutes/60);return L.subagentHours.replace('{h}',String(hours)).replace('{m}',String(minutes-hours*60))}
  function stopSubagentTicker(){if(subagentTicker!==null){clearInterval(subagentTicker);subagentTicker=null}}
  function startSubagentTicker(){if(subagentTicker!==null)return;subagentTicker=setInterval(()=>{const host=$('subagentBar');if(!host||host.hidden){stopSubagentTicker();return}const nodes=host.querySelectorAll('[data-subagent-elapsed]');for(const node of nodes){const created=Number(node.dataset.subagentElapsed);if(created>0)node.textContent=L.subagentRunningFor+subagentDurationText(hostSpanSince(created))}},30000)}
  function renderSubagentBar(){const host=$('subagentBar');if(!host)return;const entries=subagentCatalog;if(subagentView||!activeSession||!Array.isArray(entries)||!entries.length){host.hidden=true;host.innerHTML='';stopSubagentTicker();return}
    let fq=0,jc=0,hk=0;const ranked=entries.map(entry=>({entry,state:subagentStateOf(entry)}));for(const item of ranked){if(item.state==='running')fq++;else if(item.state==='error')jc++;else if(item.state==='unknown')hk++}
    // Order: running band, then error band, then idle; newest createdAt first inside each band.
    // The catalog arrives createdAt-ascending because the desktop CatalogDropdown is read
    // with a mouse and appends downward. On the phone the row you came for is the one that
    // just started, so it has to sit at the top of the popover (2026-10-13).
    const RANK={running:0,unknown:1,error:2,idle:3};const created=entry=>entry&&typeof entry.createdAt==='number'?entry.createdAt:0;
    ranked.sort((a,b)=>RANK[a.state]-RANK[b.state]||created(b.entry)-created(a.entry));
    const rj='<svg class="subagent-chevron"'+S13+'<path d="M6 3.5L10.5 8L6 12.5" '+SCC+' stroke-width="1.5"'+SCLR+'/></svg>';
    const rows=ranked.map(item=>{const entry=item.entry,state=item.state;if(!entry||typeof entry.id!=='string')return '';const label=typeof entry.label==='string'&&entry.label?entry.label:L.subagentLabelFallback;const at=created(entry);let time='';if(at){if(state==='running')time=L.subagentRunningFor+subagentDurationText(hostSpanSince(at));else time=formatMessageClock(at)}
      return '<button class="subagent-row is-'+state+'" data-subagent-open="'+esc(entry.id)+'"><span class="subagent-dot" aria-hidden="true"></span><span class="subagent-label">'+esc(label)+'</span><time'+(state==='running'&&at?' data-subagent-elapsed="'+esc(String(at))+'"':'')+'>'+esc(time)+'</time></button>'}).join('');
    host.hidden=false;
    // The head dot must go blue even when no individual child row can be pinned:
    // the parent's own descendantRunning flag (bridge aggregate) proves a running
    // descendant exists somewhere in the subtree, even if the boot 30-row window
    // cut that child off. (m00053①, 2026-10-18)
    const mh=parentRowOfActive();const pz=!!(mh&&mh.descendantRunning===true);
    host.innerHTML='<button class="subagent-head'+(fq||hk||pz?' has-running':'')+(jc?' has-error':'')+'" type="button" data-subagent-toggle aria-expanded="'+(subagentExpanded?'true':'false')+'">'+rj+'<span class="subagent-pulse" aria-hidden="true"></span><span class="subagent-title">'+esc(L.subagentTitle)+' '+esc(String(entries.length))+'</span>'+(fq?'<span class="subagent-live">'+esc(L.subagentRunningCount.replace('{n}',String(fq)))+'</span>':(hk?'<span class="subagent-live">'+esc(L.subagentUnknownCount.replace('{n}',String(hk)))+'</span>':''))+(jc?'<span class="subagent-err">'+esc(L.subagentErrorCount.replace('{n}',String(jc)))+'</span>':'')+'</button>'+(rows?'<div class="subagent-rows"'+(subagentExpanded?'':' hidden')+'>'+rows+'</div>':'');
    if(fq&&subagentExpanded)startSubagentTicker();else stopSubagentTicker()}
  // P1-6 L3 capsule：bot 转发行的「谁在转发」胶囊。paintMessages 每帧按当前
  // transcript 重建 relayPeers（peer=发送 bot id，label=divider 上的名字），
  // 点行经 data-relay-peer 打开那个 bot 的会话（bots[].sessionId，不是发送行自己的）。
  function relayCap(box){let h='';for(const p of relayPeers.values())h+='<button class="subagent-row" data-relay-peer="'+esc(p.sessionId)+'">'+esc(p.name)+'</button>';if(h)h='<div class="relay-rows">'+h+'</div>';const c=box.querySelector('.relay-rows');if(!h){if(c)c.remove();return}if(c)c.outerHTML=h;else box.insertAdjacentHTML('afterbegin',h)}
  function openSubagentSession(entry){if(!activeSession||subagentView)return;if(!entry||typeof entry.id!=='string'||!entry.id)return;const parentSessionId=activeSession;const mode=typeof entry.mode==='string'&&entry.mode?entry.mode:'unknown';const label=typeof entry.label==='string'&&entry.label?entry.label:L.subagentLabelFallback;void openSession(entry.id,label,false,true,{subagent:{parentSessionId,mode}})}
  function renderGoalBar(){const host=$('goalBar'),goal=currentGoal;host.hidden=!goal;if(!goal){goalFolded=false;host.classList.remove('is-editing');host.innerHTML='';return}const inner=goal.goal||{},phase=String(inner.phase||'active'),blocked=phase==='blocked',vd={active:L.goalPhaseActive,paused:L.goalPhasePaused,blocked:L.goalPhaseBlocked,complete:L.goalPhaseComplete},reason=inner.blockedReason&&inner.blockedReason.message||'',busy=goalBusy,editing=goalEditing;if(phase==='complete'){host.classList.remove('is-editing');host.hidden=true;host.innerHTML='';return}const mq='<svg'+S13+'<path d="M5.5 3v10M10.5 3v10"'+SW16+' stroke-linecap="round"/></svg>',lq='<svg'+S13+'<path d="M4.5 2.8v10.4L12.6 8 4.5 2.8Z" '+SCC+' stroke-width="1.5" stroke-linejoin="round"/></svg>',GOAL_CLEAR_SVG=X_SVG,qb='<svg'+S13+'<path d="m4 6 4 4 4-4" '+SCC+' stroke-width="1.5"'+SCLR+'/></svg>',qc='<svg'+S13+'<path d="M10.5 3.5 5.5 8l5 4.5"'+SW16+''+SCLR+'/></svg>',rounds='<span class="goal-rounds">'+esc((goal.roundsStarted!=null?goal.roundsStarted:'?')+' / '+(inner.maxGoalRounds!=null?inner.maxGoalRounds:'?')+L.goalRoundUnit)+'</span>';if(editing){host.classList.add('is-editing');host.innerHTML='<div class="goal-head"><button class="goal-back" data-goal-action="cancel" aria-label="'+esc(L.goalCancel)+'"'+(busy?' disabled':'')+'>'+qc+'</button><span class="goal-phase'+(blocked?' is-blocked':'')+'"'+(reason?' title="'+esc(reason)+'"':'')+'>'+esc(vd[phase]||phase)+'</span>'+rounds+'</div><textarea class="queue-edit-box" data-goal-edit-text>'+esc(goalEditText)+'</textarea>';return}host.classList.remove('is-editing');host.classList.toggle('is-folded',goalFolded);const acts='<span class="goal-actions"><button class="goal-fold" data-goal-action="fold" aria-label="'+esc(L.goalFold)+'">'+qb+'</button>'+(phase==='active'?'<button class="queue-act" data-goal-action="pause" aria-label="'+esc(L.goalPause)+'"'+(busy?' disabled':'')+'>'+mq+'</button>':'')+(phase==='paused'||phase==='blocked'?'<button class="queue-act" data-goal-action="resume" aria-label="'+esc(L.goalResume)+'"'+(busy?' disabled':'')+'>'+lq+'</button>':'')+'<button class="queue-act is-danger" data-goal-action="clear" aria-label="'+esc(L.goalClear)+'"'+(busy?' disabled':'')+'>'+GOAL_CLEAR_SVG+'</button></span>';host.innerHTML='<div class="goal-head"><span class="goal-phase'+(blocked?' is-blocked':'')+'"'+(reason?' title="'+esc(reason)+'"':'')+'>'+esc(vd[phase]||phase)+'</span>'+rounds+acts+'</div><div class="goal-text" data-goal-action="edit">'+esc(inner.objective||'')+'</div>'}
  // GoalBar verbs — the desktop GoalDock's pause / resume / edit / clear, through
  // the goals.* RPCs. The CAS ref is read from the goal projection at call time
  // ({id,revision} off currentGoal.goal); a stale ref is the Host's guard, not
  // ours — success re-pulls the projections so the bar shows the Host's answer.
  async function goalAction(verb,successLabel,failLabel){if(goalBusy||!activeSession)return;const inner=currentGoal&&currentGoal.goal;if(!inner||inner.id==null||inner.revision==null)return;const owner=activeSession;goalBusy=true;renderGoalBar();try{await rpc('goals.'+verb,{sessionId:owner,ref:{id:inner.id,revision:inner.revision}});if(goalEditing){goalEditing=false;goalEditText=''}if(activeSession===owner){await fetchProjectionsNow(owner);showToast(successLabel)}}catch(e){showToast(failLabel+(e&&e.message?' · '+e.message:''))}finally{goalBusy=false;if(activeSession===owner)renderGoalBar()}}
  // 编辑框随内容长高：脚本现算高度，超过 CSS 的 max-height:40vh 后由 overflow-y 接管滚动。
  // 每次都重量、不做短路——长段落在框内软换行时不增加行数，按行数记状态会漏。先压到 0 再读
  // scrollHeight，否则高度为 auto 的 textarea 会按默认行数撑出两行；末尾补边框占位（border-box
  // 下 scrollHeight 不含边框）。光标移到末尾只在打开时做一次，放进这里会让每敲一个字就跳到结尾。
  function goalEditGrow(box){if(!box)return;const frame=box.offsetHeight-box.clientHeight;box.style.height='0px';box.style.height=(box.scrollHeight+frame)+'px'}
  function startGoalEdit(){if(goalBusy)return;const inner=currentGoal&&currentGoal.goal;if(!inner)return;goalEditing=true;goalEditText=inner.objective||'';renderGoalBar();const box=$('goalBar').querySelector('[data-goal-edit-text]');if(box){box.focus();goalEditGrow(box);box.setSelectionRange(box.value.length,box.value.length)}}
  function cancelGoalEdit(){if(goalBusy)return;goalEditing=false;goalEditText='';renderGoalBar()}
  function saveGoalEdit(){if(goalBusy||!goalEditing)return;const text=goalEditText.trim();const inner=currentGoal&&currentGoal.goal;if(!inner||inner.id==null||inner.revision==null)return;if(!text){cancelGoalEdit();return}goalBusy=true;renderGoalBar();void rpc('goals.edit',{sessionId:activeSession,ref:{id:inner.id,revision:inner.revision},request:{objective:text}}).then(async()=>{goalEditing=false;goalEditText='';goalBusy=false;showToast(L.goalEdited);if(activeSession)await fetchProjectionsNow(activeSession)}).catch(e=>{goalBusy=false;showToast(L.goalEditFailed+(e&&e.message?' · '+e.message:''));renderGoalBar()})}
  function renderQueueDock(){const host=$('queueDock'),rows=queuedTurn,visible=rows.length>0;host.hidden=!visible;document.body.classList.toggle('queue-open',visible);if(!visible){host.innerHTML='';syncQueueHeight(host);return}const uk='<svg'+S13+'<path d="M8 13V3M8 3 3.8 7.2M8 3l4.2 4.2" '+SCC+' stroke-width="1.5"'+SCLR+'/></svg>',vf='<svg'+S13+'<path d="m11.3 2.2 2.5 2.5L6.4 12.1l-3.2.7.7-3.2 7.4-7.4Z" '+SCC+' stroke-width="1.4" stroke-linejoin="round"/></svg>',REMOVE_SVG=X_SVG;host.innerHTML='<div class="queue-header"><span class="queue-title">'+esc(L.queueCount.replace('{n}',String(rows.length)))+'</span></div><div class="queue-list">'+rows.map(row=>{if(queueEditing===row.id){return '<div class="queue-item is-editing"><textarea class="queue-edit-box" data-queue-edit-text>'+'\\n'+esc(queueEditText)+'</textarea><div class="queue-edit-row"><button class="queue-edit-btn" data-queue-action="cancel"'+(queueBusy?' disabled':'')+'>'+esc(L.queueCancel)+'</button><button class="queue-edit-btn is-primary" data-queue-action="save" data-id="'+esc(row.id)+'"'+(queueBusy||!queueEditText.trim()?' disabled':'')+'>'+esc(L.queueSave)+'</button></div></div>'}const acts=!row.managed||queueBusy?'':'<span class="queue-actions"><button class="queue-act" data-queue-action="steer" data-id="'+esc(row.id)+'" aria-label="'+esc(L.queueSteer)+'">'+uk+'</button>'+(!row.images&&!row.files?'<button class="queue-act" data-queue-action="edit" data-id="'+esc(row.id)+'" aria-label="'+esc(L.queueEdit)+'">'+vf+'</button>':'')+'<button class="queue-act is-danger" data-queue-action="remove" data-id="'+esc(row.id)+'" aria-label="'+esc(L.queueRemove)+'">'+REMOVE_SVG+'</button></span>';return '<div class="queue-item"><span class="queue-text">'+esc(row.text||L.queueUnrenderable)+'</span>'+(row.images?'<span class="queue-chip">'+esc(row.images+' '+L.queueImage)+'</span>':'')+(row.files?'<span class="queue-chip">'+esc(row.files+' '+L.queueFile)+'</span>':'')+acts+'</div>'}).join('')+'</div>';const queueList=host.querySelector('.queue-list');if(queueList)queueList.style.pointerEvents=queueList.scrollHeight>queueList.clientHeight+1?'auto':'none';syncQueueHeight(host)}
  function fetchProjectionsNow(sessionId){return rpc('session.projections',{sessionId}).then((value)=>{if(activeSession!==sessionId)return;streamProjections=value;updateGoal(value);updateQueue(value);updateSubagents(value);refreshPlusPermission();
  // A card whose deadline the Host has already settled lives only in this
    // projection (§D3), so every projection read re-derives the card. It runs last:
    // the paint above must land even if the card path is absent from a sandbox.
    syncPendingQuestion(pendingQuestion&&!pendingQuestion.bot&&pendingQuestion.sessionId===sessionId?pendingQuestion:null)}).catch(()=>{})}
  function scheduleProjectionsSync(sessionId){if(projectionsSyncTimer!==null)return;projectionsSyncTimer=setTimeout(()=>{projectionsSyncTimer=null;if(activeSession===sessionId)void fetchProjectionsNow(sessionId)},gq)}
  // Queue row management — the desktop QueueDock's edit / recall / steer,
  // through session.updateQueue. One action in flight at a time; the dock's
  // buttons disable while queueBusy. Success re-pulls the projections so the
  // count and rows reflect the Host's answer, not a guess.
  // A queued action splices the item into the live turn, so the transcript has
  // to move with it — not just the dock. Until 2026-10-19 this only refreshed
  // the projections, which left the bubble waiting for the next realtime frame:
  // over a tunnel that is up to 6s of poll backoff plus the round trip, which is
  // the "点发送后显示非常之慢" report. Poll once immediately (tunnel mode; the
  // LAN SSE leg delivers the frame on its own) and let the history read repaint
  // the durable side in the same breath.
  async function queueAction(itemId,action,failLabel){if(queueBusy||!activeSession||!itemId)return;const owner=activeSession;queueBusy=true;renderQueueDock();try{await rpc('session.updateQueue',{sessionId:owner,itemId,action});if(queueEditing===itemId){queueEditing=null;queueEditText=''}if(activeSession===owner){await fetchProjectionsNow(owner);if(connectionMode==='tunnel')scheduleEventPoll(0);lastHistoryKey='';void loadHistory(false,true)}}catch(e){showToast(failLabel+(e&&e.message?' · '+e.message:''))}finally{queueBusy=false;if(activeSession===owner)renderQueueDock()}}
  function startQueueEdit(itemId){const row=queuedTurn.find(item=>item.id===itemId);if(!row||!row.managed||queueBusy)return;queueEditing=itemId;queueEditText=row.text;renderQueueDock();const box=$('queueDock').querySelector('[data-queue-edit-text]');if(box)box.focus()}
  function cancelQueueEdit(){if(queueBusy)return;queueEditing=null;queueEditText='';renderQueueDock()}
  function saveQueueEdit(){if(queueBusy||queueEditing===null)return;const text=queueEditText.trim();if(!text)return;queueAction(queueEditing,{kind:'edit',content:[{type:'text',text}]},L.queueEditFailed)}
  function todoProgress(){const done=currentTodos.filter(item=>item.status==='completed').length,active=currentTodos.filter(item=>item.status==='in_progress').length,pending=currentTodos.length-done-active;return[(done?done+' '+L.todoDone:''),(active?active+' '+L.todoActive:''),(pending?pending+' '+L.todoPending:'')].filter(Boolean).join(' · ')}
  function uq(status){if(status==='completed')return'<svg'+S14F+'<circle cx="7" cy="7" r="6" '+SCC+' stroke-width="1.2"/><path d="m4 7 2 2 4-4" '+SCC+' stroke-width="1.2"'+SCLR+'/></svg>';if(status==='in_progress')return'<svg'+S14F+'<path d="M7 1a6 6 0 1 1-5.2 3" '+SCC+' stroke-width="1.2" stroke-linecap="round"/></svg>';return'<svg'+S14F+'<circle cx="7" cy="7" r="6" '+SCC+' stroke-width="1.2" stroke-dasharray="2.4 2.4"/></svg>'}
  // The dock is a pill floating above the composer, so the transcript only has
  // to reserve the pill itself; the expanded card overlays the transcript like
  // the subagent rows do, which is why the dock is never a flex child that grows.
  function syncTodoHeight(host){document.body.style.setProperty('--todo-h',host.hidden?'0px':(host.querySelector('.todo-header')?52:0)+'px')}
  function syncQueueHeight(host){document.body.style.setProperty('--queue-h',host.hidden?'0px':(host.offsetHeight+10)+'px')}
  // The composer is the band the notice floats above, and that band is not a constant: a
  // growing textarea (or a mounted dock) moves it under the notice's feet. Measure it and
  // publish it as --composer-h, the same variable the transcript clearance and the notice
  // anchor both spend, so the two can never disagree. The docks are deliberately NOT
  // counted: --todo-h/--queue-h/--tunnel-warn-h already reserve them separately, and
  // #composer is a flex column whose height grows upward with each mounted child, so
  // offsetHeight would hand the notice a band that has already been paid for. Only a real
  // change is written, so an idle screen costs nothing.
  function syncComposerHeight(){const host=$('composer');if(!host)return;const inner=host.querySelector('.composer-inner');if(!inner)return;const cs=getComputedStyle(host);const px=inner.offsetHeight+(parseFloat(cs.paddingTop)||0)+(parseFloat(cs.paddingBottom)||0);if(!(px>0)||px===syncComposerHeight._px)return;syncComposerHeight._px=px;document.body.style.setProperty('--composer-h',px+'px')}
  // The pill is anchored to the composer's right edge, so the expanded card has
  // to be measured from the pill down, not from the dock's own top.
  function renderTodoDock(){const host=$('todoDock'),visible=currentTodos.length>0;host.hidden=!visible;document.body.classList.toggle('todo-open',visible);document.body.classList.toggle('todo-expanded',visible&&todoExpanded);if(!visible){host.innerHTML='';syncTodoHeight(host);return}const chevron=todoExpanded?'m3.5 5 3.5 3.5L10.5 5':'m3.5 9 3.5-3.5L10.5 9';host.innerHTML='<button class="todo-header" aria-expanded="'+todoExpanded+'"><span class="todo-lead"><svg'+S14F+'<path d="M4.75 3h7M4.75 7h7M4.75 11h7M2 3h.01M2 7h.01M2 11h.01" '+SCC+' stroke-width="1.2" stroke-linecap="round"/></svg></span><span class="todo-title">'+L.todoTitle+'</span><span class="todo-progress">'+esc(todoProgress())+'</span><span class="todo-chevron"><svg'+S14F+'<path d="'+chevron+'" '+SCC+' stroke-width="1.2"'+SCLR+'/></svg></span></button>'+(todoExpanded?'<ul class="todo-list">'+currentTodos.map(item=>'<li class="todo-item" data-status="'+esc(item.status)+'"><span class="todo-glyph">'+uq(item.status)+'</span><span class="todo-content">'+esc(item.content)+'</span></li>').join('')+'</ul>':'');const kc=host.querySelector('.todo-list');if(kc)kc.style.pointerEvents=kc.scrollHeight>kc.clientHeight+1?'auto':'none';syncTodoHeight(host)}
  function updateTodos(projections){const value=projections?.values?.todos;if(value===null)currentTodos=[];else if(Array.isArray(value))currentTodos=value.filter(item=>item&&typeof item.content==='string'&&['pending','in_progress','completed'].includes(item.status));renderTodoDock()}
  function presetLabel(preset){const builtIn={standard:L.presetStandard,code:L.presetCode,minimal:L.presetMinimal,cordis:L.presetCordis,ptc:L.presetCode};const name=preset.trust==='system'&&builtIn[preset.id]?builtIn[preset.id]:preset.name||preset.id;return preset.trust==='user'?name+' · '+L.customPreset:name}
  function presetIsLocked(){return!sessionBlank||optimisticPrompts.length>0}
  function closeSessionSettings(){settingsPick='';$('sessionSettings').hidden=true;$('sessionSettings').innerHTML='';$('settings').setAttribute('aria-expanded','false')}
  function normalizeSelection(value){if(!value||typeof value.provider!=='string'||!value.provider||typeof value.model!=='string'||!value.model)return null;const reasoningEffort=typeof value.reasoningEffort==='string'&&value.reasoningEffort?value.reasoningEffort:'';return{provider:value.provider,model:value.model,...(reasoningEffort?{reasoningEffort}:{})}}
  function modelSelectionOf(projections){const selection=projections&&projections.values&&projections.values.modelSelection;return normalizeSelection(selection&&selection.next)}
// SessionSummary carries no agentPreset (host typert.host.js SessionSummary) —
// the value lives only in the session projection map (string|null). Three-state:
// undefined = no projection data seen, null = projected "no preset", string = id.
function agentPresetOf(projections){const v=projections&&projections.values;return v&&typeof v.agentPreset==='string'?v.agentPreset:(v&&v.agentPreset===null?null:undefined)}
  function sameModelSelection(left,right){return!!left&&!!right&&left.provider===right.provider&&left.model===right.model&&(left.reasoningEffort||'')===(right.reasoningEffort||'')}
  function showSessionModel(selection){const next=normalizeSelection(selection);if(!next||sameModelSelection(sessionSelection,next))return;sessionSelection=next;if(!$('sessionSettings').hidden)renderSessionSettings()}
  function currentSelection(){return sessionSelection??{}}
  function modelEntryOf(provider,model){const group=(modelCatalog?.groups||[]).find(item=>item.id===provider);return{group,model:(group?.models||[]).find(item=>item.id===model)}}
  function effortsOf(entry){return entry?.model?.reasoning?.efforts||[]}
  function effortValue(entry){const ids=effortsOf(entry).map(item=>item.id),chosen=currentSelection().reasoningEffort||'';return ids.includes(chosen)?chosen:(entry?.model?.reasoning?.defaultEffort||ids[0]||'')}
  function effortLabel(entry){const id=effortValue(entry);return fieldText(effortsOf(entry).find(item=>item.id===id)?.name,id)}
  // 思考强度在这一端是只读的（2026-10-16 用户裁定）。它本来就不是本地偏好：宿主
  // selectionFor() 在每次 system-prompt/assemble 时用 model/selection 事件重算
  // picked，桌面端的模型菜单在关闭时就会提交一次（selectionOf 用本地快照/
  // 目录 defaultEffort 补值），所以手机上选完约 2 秒就被桌面那一笔盖回去——
  // session-191fcc40 seq=22 15:30:00 medium → seq=23 15:30:02 high，qoder 线
  // session-8226f15b seq=6338→6339 同形。给一个注定被覆盖的按钮，比不给更糟。
  // 值仍然照实显示（含另一端改成别的档），来源写在标签的括号里。
  // The native select popup is the phone OS's own sheet: no CSS reaches it, and on
  // Android it arrives as a bare white list (live report 2026-10-10, twice: "仍然很丑,
  // 好像没改"). The fields are therefore a styled button plus an in-page list, so the
  // group headings, the row type and the current choice all belong to this page.
  function settingsHead(){return'<div class="settings-head"><strong>'+L.sessionSettings+'</strong><button class="settings-close" data-settings-close aria-label="'+L.close+'">×</button></div>'}
  function pickRows(field){const current=currentSelection();if(field==='model')return (modelCatalog.groups||[]).map(group=>'<span class="setting-group">'+esc(fieldText(group.name,group.id))+'</span>'+(group.models||[]).map(model=>'<button type="button" class="setting-opt'+(group.id===current.provider&&model.id===current.model?' is-on':'')+'" data-value="'+esc(group.id+'\u001f'+model.id)+'">'+esc(fieldText(model.name,model.id))+'</button>').join('')).join('');const qt=presets.find(item=>item.id===currentPreset)||presets.find(item=>item.isDefault)||presets[0];return presets.map(item=>'<button type="button" class="setting-opt'+(item===qt?' is-on':'')+'" data-value="'+esc(item.id)+'">'+esc(presetLabel(item))+'</button>').join('')}
  // All three lists ship in the DOM, hidden until their field opens. The first cut
  // rebuilt the whole panel on every tap (settingsPick → renderSessionSettings), and that
  // rebuild is what made 模型 vanish the moment it was tapped (live report 2026-10-10:
  // 「模型一点就消失了」) — the list itself was fine, the re-render was not. A tap must never
  // touch markup that is already on screen and working.
  function settingReadonlyHtml(label,current){return'<div class="setting-field"><span>'+label+'</span><span class="setting-value">'+esc(current||'—')+'</span></div>'}
  function settingFieldHtml(field,label,current){return'<div class="setting-field"><span>'+label+'</span><button type="button" class="setting-pick" data-pick="'+field+'" aria-expanded="false"><span>'+esc(current||'—')+'</span><i aria-hidden="true"></i></button><div class="setting-list" data-field="'+field+'" data-built="" hidden></div></div>'}
  function togglePickField(field){settingsPick=settingsPick===field?'':field;for(const node of $('sessionSettings').querySelectorAll('[data-pick],[data-field]')){if(node.dataset.field===undefined)node.setAttribute('aria-expanded',node.dataset.pick===settingsPick);else{if(settingsPick===node.dataset.field&&node.dataset.built!=='1'){node.innerHTML=pickRows(node.dataset.field);node.dataset.built='1'}node.hidden=node.dataset.field!==settingsPick}}}
  function applyPick(field,value){const picked=settingsPick;settingsPick='';if(!value||!picked)return;if(picked==='preset'){void selectPreset(value);return}void selectModel(modelEntryOf.apply(null,value.split('\u001f')))}
  function syncSettingsControls(){const note=$('presetNote');if(note)note.textContent=presetIsLocked()?L.presetLocked:L.presetEditable;const routable=(modelCatalog?.routableProviders?.length??0)>0||modelCatalog?.routable===true;for(const node of $('sessionSettings').querySelectorAll('[data-pick]')){const vj=node.dataset.pick==='preset';node.disabled=settingsBusy||(vj?presetIsLocked():!routable)}}
  // Catalogue labels arrive from the Host verbatim, and a padded or doubled-space
  // name reads as a gap inside the field (live report 2026-10-10: "字体还空了两格").
  // One collapse+trim pass, with the id as the fallback so a blank name never
  // renders an empty row. The regex is written with a doubled backslash because it
  // ships inside a template literal — a single one arrives as the letter s (and
  // \s already covers the full-width space U+3000).
  function fieldText(value,fallback){const clean=String(value??'').replace(/\\s+/g,' ').trim();return clean||String(fallback??'')}
  function renderSessionSettings(){const host=$('sessionSettings');if(!modelCatalog){host.innerHTML=settingsHead()+'<div class="settings-loading">'+L.settingsLoading+'</div>';return}const current=draftModelSelection()||draftDefaultSelection()||currentSelection(),entry=modelEntryOf(current.provider,current.model),presetId=currentPreset||(!activeSession&&draftPending&&draftPending.preset)||null,preset=presetId?(presets.find(item=>item.id===presetId)||{id:presetId,trust:'system'}):(presets.find(item=>item.isDefault)||null);host.innerHTML=settingsHead()+settingFieldHtml('model',L.model,fieldText(entry.model?.name,current.model))+((effortsOf(entry).length)?settingReadonlyHtml(L.reasoningEffort,L.reasoningEffortFixed+'：'+effortLabel(entry)):'')+settingFieldHtml('preset',L.preset,preset?presetLabel(preset):'')+'<div id="presetNote" class="setting-note"></div><div id="settingsError" class="settings-error" role="status" aria-live="polite">'+(!modelCatalog.groups?.length?L.noModels:'')+'</div>';syncSettingsControls()}
  function visibleSessions(items){return (Array.isArray(items)?items:[]).filter(item=>item&&item.origin!=='subagent')}
  // Optimistic running mark (2026-10-13). Sending a prompt returns long before
  // the host publishes running:true on its session row, and the bridge answers
  // the next session.list from a 10-second cache — so leaving the chat right
  // after sending showed the row as it was BEFORE the send (a green check). The
  // mark re-adds running:true to that row for a short trust window (SEND_TRUST_MS,
  // just past the bridge cache TTL) so the list reads 进行中 immediately. Once a
  // host read says running:true the host owns the truth and the mark is dropped;
  // after the trust window a host read that says not-running is taken as honest
  // (the cache can no longer be stale-with-respect-to the send). The 10-minute
  // watchdog horizon is the backstop so a leaked mark cannot linger forever. The
  // mark never applies to the chat the reader is currently in — there the live
  // event log and the stop button are the truth.
  function markRowRunning(id){if(!id)return;pendingSendAt.set(id,Date.now());optimisticRunning.add(id);const row=sessionSummaries.find(s=>s&&s.sessionId===id);if(row)row.running=true;else sessionSummaries.unshift({sessionId:id,updatedAt:Date.now(),running:true,blank:false,awaitingQuestion:false})}
  // The optimistic running mark is a lie with an expiry: it says 进行中 for
  // SEND_TRUST_MS so a reader who leaves right after sending does not see the
  // pre-send row. Once the send itself failed there is no turn to be running,
  // so the mark is dropped by hand — the host will report it as idle anyway.
  function stopPendingSend(id){if(id){pendingSendAt.delete(id);optimisticRunning.delete(id)}else{pendingSendAt.clear();optimisticRunning.clear()}}
  function applyRunningMarks(rows){if(!pendingSendAt.size&&!pendingSend.size)return rows;const now=Date.now();for(const row of rows){if(!row)continue;if(pendingSend.get(row.sessionId)?.failed)row.error=true;const at=pendingSendAt.get(row.sessionId);if(at===undefined)continue;if(row.running===true){pendingSendAt.delete(row.sessionId);optimisticRunning.delete(row.sessionId);continue}if(activeSession===row.sessionId)continue;if(now-at>TURN_RUNNING_IDLE_MAX_MS){pendingSendAt.delete(row.sessionId);continue}if(now-at>SEND_TRUST_MS)continue;row.running=true}return rows}
  // 每个 part 自己的最后一条消息时间：session.tails 的 lastMessageAt 是页侧唯一能读到「这个 part 多新」的数（BOT 会话会分段，宿主 updatedAt 只反映当前段）。只在桥给了这个键时写，未知不写——0 不是「没有消息」的证据。
  const partClock=new Map();
  function withPartClocks(rows){if(!Array.isArray(rows))return rows;if(typeof partClock==='undefined'||!partClock||typeof partClock.get!=='function')return rows;return rows.map(row=>{const hit=row&&typeof row.sessionId==='string'?partClock.get(row.sessionId):null;if(!hit)return row;return Object.assign({},row,{partLastMessageAt:hit.at,partClockKnown:hit.known===true})})}
  const instantPrior=new Set(),partShown=new Set();
  function sisterPartOf(id){const row=sessionSummaries.find(s=>s&&s.sessionId===id);const parts=row&&Array.isArray(row.partSessionIds)?row.partSessionIds:[];let pick=null,pickAt=-1;for(const pid of parts){if(typeof pid!=='string'||!pid||pid===id)continue;const hit=tailCache.get(pid);if(!hit||!Array.isArray(hit.pack)||!hit.pack.length)continue;const clock=typeof partClock!=='undefined'&&partClock&&typeof partClock.get==='function'?partClock.get(pid):null;const at=clock&&clock.known===true&&Number.isFinite(clock.at)?clock.at:0;if(at>pickAt||(at===pickAt&&pick!==null&&pid<pick)){pick=pid;pickAt=at}}return pick}
  function projectSessionRows(items){const pw=globalThis.__pw=new Map();for(const row of items||[]){if(row&&typeof row.cwd==='string'&&row.cwd)pw.set(row.sessionId,row.cwd)}return applyRunningMarks(visibleSessions(mergeBotParts(typeof withPartClocks==='function'?withPartClocks(items):items)))}
  // One long conversation moves to a fresh Session at a context line (ds-bot
  // parts.js: a Bot's id is the Session id of its first part and never changes,
  // while the current part lives at bot.sessionId). Every part of one Bot
  // carries the same title and the same working directory, so one Bot showed as
  // two or three rows and the phone had no way to tell they were one
  // conversation.
  //
  // Parts of one Bot sort together in the Host list, so a single pass over the
  // RAW list (before the subagent rows are filtered out, which is what keeps a
  // pair adjacent when a subagent row sits between them) folds a part into the
  // newest part that shares its title and its working directory. Title and
  // folder are the only keys the phone carries: neither botId nor a part
  // number rides a session row.
  //
  // A row folds away only when a newer row of the same title exists in its own
  // folder, or at a folder ABOVE it (a Bot that moved its workspace up), or —
  // for the pre-2026-10-19 client default folder — in any other folder. The
  // newest row of every (title, folder) group always stands, so a shared folder
  // never swallows a neighbour's rows. Rows without a title (a draft, a session
  // still unnamed) are never folded.
  const MERGE_LEGACY_FOLDER=${MERGE_LEGACY_FOLDER}
  // A Bot's row carries botName; those fold by that name alone (one Bot is one
  // conversation whatever folder it ran in). Everything else folds by title + folder.
  ${mergeBotParts.toString()}
  // Subagent rows stay hidden from the list but feed the subagent bar
  // (running/lastError travel on the session.list row), keyed by parent.
  function splitSubagentRows(items){const rows=new Map();for(const item of (Array.isArray(items)?items:[])){if(item&&item.origin==='subagent'&&typeof item.parentSessionId==='string'&&item.parentSessionId){const list=rows.get(item.parentSessionId);if(list)list.push(item);else rows.set(item.parentSessionId,[item])}}return rows}
  // session.list is served from the bridge 10s window and rows are never re-read
  // while a chat is open, so a switch is pushed into the row too (test W-1).
  function sessionRowValues(id){let r=sessionSummaries.find(s=>s&&s.sessionId===id);if(!r){r={sessionId:id,updatedAt:Date.now(),blank:false,awaitingQuestion:false};sessionSummaries.unshift(r)}const p=r.projections=(r.projections&&typeof r.projections==="object")?r.projections:{};return p.values=(p.values&&typeof p.values==="object")?p.values:{}}
  async function refreshActiveSessionSummary(){if(!activeSession)return;const id=activeSession;const value=await rpc('session.list',{sessionIds:[id]}),summary=(value.items||[]).find(item=>item.sessionId===id);if(summary){mergeActiveRowState(id,summary);sessionBlank=summary.blank;currentPreset=agentPresetOf(summary.projections)||currentPreset;subagentRowsByParent=splitSubagentRows(value.items);if(!subagentView)renderSubagentBar()}syncSettingsControls()}
  // The open chat keeps its own row in sessionSummaries: the list was read when
  // the chat opened and the page does not reload the catalogue while it stays
  // inside, so that row is a snapshot. A host read of the one row is the freshest
  // status in hand — write it back so the home row, the unread notice and the chat
  // agree. Only status fields and stamps move; the row set stays boot's. A read
  // stamped older than the row already held may not walk status or stamps
  // backwards (2026-12-29: the snapshot row overwrote a fresh turn/end).
  function rowReadOlder(read,held){const rs=Number(read&&read.projections&&read.projections.asOfSeq),hs=Number(held&&held.projections&&held.projections.asOfSeq);if(Number.isSafeInteger(rs)&&rs>0&&Number.isSafeInteger(hs)&&hs>0)return rs<hs;if(Number.isSafeInteger(rs)&&rs>0||Number.isSafeInteger(hs)&&hs>0)return false;const ra=Number(read&&read.updatedAt),ha=Number(held&&held.updatedAt);return Number.isSafeInteger(ra)&&ra>0&&Number.isSafeInteger(ha)&&ha>0&&ra<ha}
  function mergeActiveRowState(id,summary){if(!id||!summary)return;const row=sessionSummaries.find(s=>s&&s.sessionId===id);if(!row||rowReadOlder(summary,row)||rowBeforeBoundary(summary))return;row.running=summary.running===true;row.descendantRunning=summary.descendantRunning===true;if(summary.running===true)optimisticRunning.delete(id);const at=Number(summary.updatedAt);if(Number.isSafeInteger(at)&&at>0&&at>(Number(row.updatedAt)||0))row.updatedAt=at;const seq=Number(summary.projections&&summary.projections.asOfSeq);if(Number.isSafeInteger(seq)&&seq>0){const held=Number(row.projections&&row.projections.asOfSeq);if(!(held>0)||seq>held)row.projections=row.projections&&typeof row.projections==='object'?{...row.projections,asOfSeq:seq}:{asOfSeq:seq}}
  }
  // A fresh turn boundary is the newest word on the open session's own turn: the
  // chat's snapshot row may predate it by the whole turn. Apply the event to that
  // row at once (the home row must stop claiming running), retire the optimistic
  // send mark that belonged to the settled turn, and pull one narrowed host read
  // of just that row for descendantRunning and the stamps. Deduped so a burst of
  // boundary frames cannot stack host reads.
  let openRowReadAt=0,openRowReadId=null;
  function reconcileOpenRow(boundary){if(!activeSession)return;const id=activeSession;const row=sessionSummaries.find(s=>s&&s.sessionId===id);if(row){if(boundary==='turn/start')row.running=true;else if(!rowOutranksTurnEnd(row))row.running=false}if(boundary!=='turn/end')return;stopPendingSend(id);const now=Date.now();if(openRowReadId===id&&now-openRowReadAt<500)return;openRowReadId=id;openRowReadAt=now;rpc('session.list',{sessionIds:[id]}).then((value)=>{const items=value&&Array.isArray(value.items)?value.items:[];const summary=items.find(item=>item&&item.sessionId===id);if(summary)mergeActiveRowState(id,summary)}).catch(()=>{})}
  // The catalog refresh runs BEHIND the panel: openSessionSettings paints the
  // cached catalog immediately (with the fresh current selection read off the
  // session projection) and only a cache-less first open shows the loading
  // shell. Before 0.4.36's walk-through report («好卡好卡好卡») every tap paid
  // two tunnel round trips before anything appeared — the 0.4.32 handover's
  // item ①, landed here.
  //
  // The catalog is host-global (session/modelCatalog takes no session), so it
  // also survives openSession/startDraftChat: re-nulling on every chat entry
  // put each visit's first open back behind the shell while the host answers
  // (measured ~1.4s per call, pocket.log 2026-10-13 01:22). Pinned by
  // pages-state-reset S-2.
  async function refreshSessionSettings(sessionId){
    try{
      const [models,presetValue]=await Promise.all([rpc('session.models',{sessionId}),rpc('agentPreset.list',{})])
      // 草稿态读目录时 sessionId=null，而 activeSession 也是 null —— 这一条守卫必须放行
      // 草稿（2026-10-25 用户 m00001：否则目录读回来就被丢掉，模型格永远是横杠）；
      // 活跃会话那条仍然只认自己那一次读，晚到的旧答复不许覆盖新会话的目录。
      if(sessionId!==null&&activeSession!==sessionId)return
      modelCatalog=models
      modelCatalogAt=Date.now()
      presets=(presetValue.presets||[]).filter(preset=>!preset.broken)
      const summary=sessionSummaries.find(item=>item.sessionId===sessionId)
      if(summary){sessionBlank=summary.blank;currentPreset=agentPresetOf(summary.projections)||currentPreset}
      const selected=modelSelectionOf(summary&&summary.projections)||modelSelectionOf(streamProjections)
      if(selected)showSessionModel(selected)
      if($('sessionSettings').hidden)return
      renderSessionSettings()
    }catch(e){
      // A failed refresh keeps the stale catalog on screen — tearing it down to
      // show an error would punish the reader for a flaky tunnel. Only the
      // cache-less first open takes the old error path.
      if(activeSession!==sessionId||modelCatalog)return
      modelCatalog={default:{provider:'',model:''},routableProviders:[],groups:[],failures:[]}
      modelCatalogAt=Date.now()
      renderSessionSettings();showError('settingsError',e)
    }
  }
  // 草稿态开设置不建会话（幽灵会话入口，见上方 draftPending 注释）：目录本就是宿主
  // 全局的，问得到；选中项进缓冲。sessionId=null＝还在草稿里。
  // 草稿态也要读一遍目录（2026-10-25 用户 m00001：新建对话里模型那一格是横杠）。
  // 草稿没有会话投影可回落，那一格只能靠目录自己答；而桥对 session.models 有 30s 缓存，
  // 所以「目录为空 / 上一次读到目录已过 MODEL_CATALOG_TTL_MS」时必须重读一次，
  // 否则桥只会把同一份缓存再答一次、页面反复画同一个空值。重读是静默的，见 startDraftChat。
  async function openSessionSettings(){if(!$('sessionSettings').hidden){closeSessionSettings();return}const sessionId=activeSession||null;if(!sessionId&&!draftWorkspaceId)return;$('sessionSettings').hidden=false;$('settings').setAttribute('aria-expanded','true');settingsPick='';const summary=sessionSummaries.find(item=>item.sessionId===sessionId);if(modelCatalog){showSessionModel(draftModelSelection());currentPreset=draftAgentPreset()||currentPreset}renderSessionSettings();refreshDraftCatalog();void refreshSessionSettings(sessionId)}
  async function selectPreset(next){if(settingsBusy||presetIsLocked())return;if(!next||next===draftAgentPreset())return;if(!activeSession){draftSetPreset(next);return}const previous=currentPreset;settingsBusy=true;syncSettingsControls();try{const value=await rpc('agentPreset.select',{sessionId:activeSession,agentPreset:next});currentPreset=typeof value==='string'?value:currentPreset;renderSessionSettings();showToast(L.settingsUpdated)}catch(e){showError('settingsError',e);await refreshActiveSessionSummary().catch(()=>{})}finally{settingsBusy=false;syncSettingsControls()}}
  async function selectModel(entry){if(settingsBusy)return;const provider=entry?.group?.id,model=entry?.model?.id;if(!provider||!model)return;if(!activeSession){draftSetModel(entry);return}const team=typeof teamState!=='undefined'&&teamState?teamState:null;const wz=team&&Array.isArray(team.bots)?team.bots:[];let bot=null;for(const bx of wz)if(bx&&bx.sessionId===activeSession&&bx.id){bot=bx;break}settingsBusy=true;syncSettingsControls();try{let selected;if(bot){await rpc('bot.update',{id:bot.id,model:provider+'/'+model,sessionId:activeSession});await loadListData().catch(()=>{});selected=normalizeSelection({provider,model})}else{const value=await rpc('session.selectModel',{sessionId:activeSession,provider,model});selected=normalizeSelection(value&&value.selected)||normalizeSelection({provider,model})}if(selected){showSessionModel(selected);const v=sessionRowValues(activeSession);v.modelSelection={...v.modelSelection,next:{...selected}}}renderSessionSettings();showToast(L.settingsUpdated)}catch(e){showError('settingsError',e);syncSettingsControls()}finally{settingsBusy=false;syncSettingsControls()}}
  function durableUserPromptText(message){const block=(message.blocks||[]).find(item=>item&&item.kind==='text');return block?String(block.text||''):''}
  // A send whose copies match on words alone is not the same send: two photo-only
  // messages are both the empty prompt. Every send -- the echo and the durable
  // copy alike -- is reduced to one fingerprint: its text plus the image and file
  // counts it declared, so the retirement test can tell an echo from a lookalike.
  // Header only, on purpose: the Host rewrites an echoed image (normalized copy,
  // fresh attachment id), so comparing attachment ids would never match.
  function promptShape(message){let images=0,files=0,text=String((message&&message.text)||'');for(const block of (message&&message.blocks)||[]){if(!block)continue;if(block.kind==='text'){if(!text)text=String(block.text||'')}else if(block.kind==='image')images+=1;else if(block.kind==='file')files+=1}for(const chip of (message&&message.chips)||[]){if(!chip)continue;const count=Number(String(chip).replace(/[^0-9]/g,''));if(!count)continue;if(String(chip).indexOf('图')>=0||String(chip).toLowerCase().indexOf('image')>=0)images+=count;else files+=count}return images+'|'+files+'|'+text.length+'|'+text}
    // <!--ship-strip-->
  // A locally echoed prompt is placed where it belongs in seq order instead of
  // being appended below an answer that is already streaming, and it is retired
  // as soon as the durable copy of that send lands. The old text tally retired on
  // a count comparison, which broke on a repeated prompt ("继续"): once its earlier
  // copy had scrolled out of the history page the count stayed low, the echo was
  // never retired, and it stayed pinned underneath its own answer.
  // Retirement is deliberately narrow now: a durable copy replaces the echo only
  // when it is the ONLY candidate, and only when the send knew where in this
  // session's own log it sat (a watermark of seq >= 0). From an empty buffer the
  // watermark is -1, which makes every earlier turn look like a candidate — so a
  // prompt repeated from history ("继续") used to erase the echo that had just been
  // sent, and once erased it never came back. The -1 case still retires, but only
  // when the transcript held none of that text at send time: the first message of a
  // conversation nobody has typed into yet, and nothing else. The watermark the
  // candidate test runs against is not frozen at send time either: every paint
  // moves it up to the newest copy of that text the phone has actually seen, so a
  // kept echo still retires the moment something strictly newer arrives (two quick
  // sends of the same prompt, or the reveal above followed by its own copy). The
  // gate below reads the pre-paint value, never the advanced one.
  //
  // Retirement is shape-aware now. The old test compared texts alone, so two
  // photo-only sends (both the empty prompt, both carrying one image) counted as
  // each other: whichever copy landed later retired whichever echo was still
  // alive, and then the next frame -- one that had not yet seen the newer copy --
  // resurrected it. That is the "photo disappears, photo comes back" flicker the
  // phone showed on 2026-10-20 while sending two pictures in one turn. The
  // fingerprint also carries the image and file count, so a lookalike no longer
  // retires a send it does not belong to.
  //
  // The watermark still advances per frame, but it advances in a local variable
  // rather than on the item: writing item.afterSeq back made the floor drift
  // under the very gate that reads it, so a kept echo could flip between kept
  // and retired as new frames arrived. The local newest floor is computed from the
  // candidates this call can see and committed to the item only when the echo is
  // kept, so the next frame asks "is there anything strictly newer than what I
  // have already retired against?" against a floor the item itself keeps stable.
  // Without that advance a kept echo never retires: a third same-text message
  // would hold matches at 2 or 3 on every frame forever.
    // <!--ship-strip-end-->
  function messagesWithOptimistic(durable){function approvalRows(){const team=typeof teamState!=='undefined'&&teamState?teamState:null;const out=[],ap=team&&team.work&&team.work.approvals;if(!Array.isArray(ap))return out;for(const row of ap){if(!row||typeof row.id!=='string'||!row.id)continue;if(row.sessionId&&row.sessionId!==activeSession)continue;let who='';const bots=team&&Array.isArray(team.bots)?team.bots:[];for(const b of bots)if(b&&b.id===row.botId){who=String(b.name||'');break}const done=approvalDone.has(row.id);out.push({role:'event',blocks:[{kind:'approval',id:row.id,head:(who?who+' · ':'')+(row.tool||L.approvalTool),body:(row.detail&&typeof row.detail.text==='string'&&row.detail.text)||row.reason||'',yes:row.answerable===true&&!done,expired:done}],_seq:-1})}return out}lastDurableMessages=durable;optimisticPrompts=optimisticPrompts.filter(item=>{const shape=promptShape(item);let matches=0,newest=item.afterSeq??-1,rs=-1;for(const message of durable){if(message.role!=='user'||promptShape(message)!==shape)continue;const seq=message._seq??-1;if(seq>newest)newest=seq;if(seq>(item.afterSeq??-1))matches+=1,rs=seq}if(matches===1&&(item.afterSeq>=0||item.sameTextAtSend===0)){jr.add(rs);return false}item.afterSeq=newest;return true});if(!optimisticPrompts.length)return durable.slice().concat(approvalRows());const out=durable.slice();for(const item of optimisticPrompts){if(item.queued)continue;let index=out.findIndex(message=>(message._seq??-1)>item.afterSeq);if(index<0)index=out.length;out.splice(index,0,{role:'user',blocks:[{kind:'text',text:item.text},...(item.images&&item.images.length?item.images.map(im=>({kind:'image',inline:im})):[]),...(item.chips&&item.chips.length?[{kind:'attachment-summary',chips:item.chips}]:[])],optimistic:true})}return out.concat(approvalRows())}
  function latestEventSeq(){let max=-1;for(const entry of windowEvents()){const s=eventSeq(entry);if(s>max)max=s}return max}
  // Paint from the live buffer so a send can only ever add to what is on screen.
  // The old code repainted from lastDurableMessages, a snapshot taken by the
  // previous history merge, which is what made earlier messages vanish.
  function currentTranscript(){const live=visibleMessages(windowEvents());return live.length?live:lastDurableMessages}
  // Three honest states, never two names for one: more to ask (the host says so,
  // or nothing is painted yet and no page has been refused) -> olderMore; a real
  // page came back with nothing older while the transcript is still empty ->
  // olderExhausted; the same refusal over a painted transcript means the reader is
  // at the first message -> olderStart.
  function olderButtonHtml(){if(!activeSession)return'';const earlierMore=!!earlierCursor&&!earlierDone;if(!olderHasMore&&!olderEvents.length&&transcriptHasContent()&&!earlierMore&&!streamTrimmed)return'';const busy=olderBusy||olderRunBusy,canAsk=olderHasMore||(!transcriptHasContent()&&!olderExhausted)||earlierMore||streamTrimmed,label=busy?L.olderLoading:canAsk?L.olderMore:transcriptHasContent()?L.olderStart:L.olderExhausted;return'<button class="older-row'+(busy?' busy':'')+'" data-older="1"'+(busy||!canAsk?' disabled':'')+'><span class="older-spin" aria-hidden="true"></span>'+esc(label)+'</button>'}
  function statusLabel(){if(stopPending)return L.stopping;const spent=runningElapsedMs(),timer=spent>0?L.deepDivingFor.replace('{duration}',formatElapsed(spent)):'';if(turnRetry&&turnRetry.retry)return L.retryError.replace('{retry}',String(turnRetry.retry)).replace('{max}',String(turnRetry.max))+timer;return timer||L.deepDiving}
  function statusLineHtml(){const warn=turnRetry?' data-warn="1"':'';return '<div class="turn-status" role="status" aria-live="polite"'+warn+'>'+esc(statusLabel())+'</div>'}
  function syncTurnStatusLabel(){const box=$('messages'),line=box?box.querySelector('.turn-status'):null;if(!line)return;const text=statusLabel();if(line.textContent!==text)line.textContent=text;const warn=turnRetry?'1':'';if(warn){if(line.dataset.warn!==warn)line.dataset.warn=warn}else if(line.dataset.warn)delete line.dataset.warn}
  function noteLlmRetry(data){const payload=data||{},retry=Number(payload.retry);if(!Number.isFinite(retry)||retry<=0)return;const max=Number(payload.maxRetries);turnRetry={retry:retry,max:Number.isFinite(max)&&max>0?max:retry};const key=payload.turn===undefined||payload.turn===null?(turnElapsedTurn||''):String(payload.turn);if(key)turnRetryMax.set(key,turnRetry.max);syncTurnStatus()}
  function stopTurnStatusTimer(){if(turnStatusTimer!==null){clearInterval(turnStatusTimer);turnStatusTimer=null}}
  function startTurnStatusTimer(){if(turnStatusTimer!==null)return;turnStatusTimer=setInterval(()=>{const box=$('messages'),line=box?box.querySelector('.turn-status'):null;if(!line){stopTurnStatusTimer();return}syncTurnStatusLabel()},1000)}
  // Paint one host display item (parts.js earlierPage shape: kind bot|user|answer|event|divider)
  // as a plain message row the transcript reader can already style.
  // One plain row per host item paintEarlierFeed puts on screen, so the rows handed
  // to paintMessages line up with the .message nodes already in the box.
  function earlierRowMessage(item){if(!item)return null;const kind=item.kind;if(kind==='divider'){const when=item.time?formatMessageClock(item.time):'';return{role:'event',_earlier:true,blocks:[{kind:'divider',text:(when?when+' · ':'')+L.earlierParts}]}}if(kind==='user'){const at=Number.isSafeInteger(item.time)&&item.time>0?item.time:0;return{role:'user',_earlier:true,messageTime:at,blocks:[{kind:'text',text:String(item.text||'')}].concat(item.images>0?[{kind:'text',text:'['+L.eImg+item.images+']'}]:[])}}if(kind==='answer'){const qs=(Array.isArray(item.questions)?item.questions:[]).map(String),as=(Array.isArray(item.answers)?item.answers:[]).map(a=>String(typeof a==='string'?a:JSON.stringify(a)));const at=Number.isSafeInteger(item.time)&&item.time>0?item.time:0;return{role:'assistant',_earlier:true,messageTime:at,blocks:[{kind:'text',text:qs.concat(as).filter(Boolean).join('\\n\\n')}]}}if(kind==='event'){const role=item.role||'';return{role:'event',_earlier:true,blocks:[{kind:'event',role:role,text:(item.name||'')+(item.roomId?' · '+item.roomId:'')}]}}return item.text?{role:'assistant',_earlier:true,blocks:[{kind:'text',text:String(item.text)}]}:null}
  function earlierItemHtml(item){const m=earlierRowMessage(item);return m?renderMessage(m):''}
  // Earlier parts arrive newest page first, and each page is internally
  // oldest→newest (the Host's displayItems keeps record order). The feed is
  // therefore kept as a list of pages in fetch order and painted pages-reversed,
  // items-forward — which is exactly oldest→newest top to bottom.
  function earlierRowsHtml(){if(!earlierPages.length)return'';return earlierPages.slice().reverse().map(items=>items.map(earlierItemHtml).join('')).join('')}
  function earlierPartsHtml(){const rows=earlierRowsHtml();return rows?'<div class="earlier-feed">'+rows+'</div>':''}
  async function fetchEarlierPage(){if(earlierBusy||earlierDone||!activeSession)return false;if(!earlierBotOwned||!earlierBotSession(activeSession))return false;const sid=activeSession,gen=earlierGen;earlierBusy=true;paintEarlierFeed();try{if(earlierProbePromise){try{await earlierProbePromise}catch(e){}}const cached=earlierProbePage&&earlierProbePage.sid===sid?earlierProbePage:null;if(cached)earlierProbePage=null;const value=cached?{items:cached.items,cursor:cached.cursor,provenance:cached.provenance}:await rpc('bot.earlier',{sessionId:sid,cursor:earlierCursor});if(activeSession!==sid||gen!==earlierGen)return false;const items=Array.isArray(value&&value.items)?value.items:[];/*provenance 守卫（cross-bot 串号，2026-11-25）：桥侧为每次 earlier 返回附上 provenance.partSessionIds——这一会话所属 bot 的全部会话号。没有它、请求号不在其中、或批次里出现名单外的 sessionId，整批拒收（无归属的会话不许分页）。*/const prov=value&&value.provenance,provIds=prov&&Array.isArray(prov.partSessionIds)?prov.partSessionIds:null;if(!provIds){console.warn('[pocket] earlier batch rejected (no provenance)',sid);return false}if(provIds.indexOf(sid)<0){console.warn('[pocket] earlier batch rejected (provenance-miss)',sid);return false}if(items.some(it=>it&&it.sessionId&&provIds.indexOf(it.sessionId)<0)){console.warn('[pocket] earlier batch rejected (provenance)',sid);return false}/*跨 BOT 隔离由上一条 provenance 成员判定负责：名单外的 sessionId 整批拒收，同 BOT 的姊妹 part 因此放行。*/earlierCursor=value&&value.cursor?value.cursor:null;earlierDone=!earlierCursor;if(typeof partShown!=='undefined'&&partShown&&typeof partShown.add==='function')for(const it of items)if(it&&typeof it.sessionId==='string'&&it.sessionId)partShown.add(it.sessionId);if(items.length){const fresh=typeof instantPrior!=='undefined'&&instantPrior&&typeof instantPrior.has==='function'?items.filter(it=>!(it&&it.seq!=null&&instantPrior.has(it.seq))):items;earlierPages=earlierPages.concat([fresh])}return items.length>0}catch(e){showError('chatError',e);earlierDone=true;return false}finally{if(gen===earlierGen)earlierBusy=false;paintEarlierFeed()}}
  // Prepending above the reader must not move what they are looking at, so the
  // feed is grown by height delta — the same compensation fetchOlderPage uses.
  function paintEarlierFeed(){const box=$('messages');if(!box)return;const rows=earlierRowsHtml();let host=box.querySelector(':scope > .earlier-feed');if(!rows){if(host)host.remove();return}const prevHeight=box.scrollHeight,prevTop=box.scrollTop;const btn=box.querySelector(':scope > .older-row');if(!host){host=document.createElement('div');host.className='earlier-feed';const anchor=btn||box;anchor.insertAdjacentElement(btn?'afterend':'afterbegin',host)}else if(btn&&btn.nextElementSibling!==host){btn.insertAdjacentElement('afterend',host)}host.innerHTML=rows;box.scrollTop=prevTop+Math.max(0,box.scrollHeight-prevHeight);if(typeof programmaticScroll==='function')programmaticScroll();if(typeof readTranscriptAnchor==='function')transcriptAnchor=readTranscriptAnchor(box)}
  function earlierBotSession(session){if(!session||typeof sessionOwnership!=='function')return false;const own=sessionOwnership({sessionId:session,team:typeof teamState==='undefined'?null:teamState,summaries:typeof sessionSummaries==='undefined'?[]:sessionSummaries});return !!own&&(own.kind==='bot'||own.kind==='part')}
  // 打开即探（2026-12-08）：打开 BOT 会话时先探一页更早分段，拿到 cursor 后 older-row
  // 立刻可点，「还有更早的消息」不用等屏满才成立。探测只暂存、不上屏：cursor 一旦跨过
  // 这一页，丢掉 items 就漏页，交给 fetchEarlierPage 先消费它（D2）。失败只 warn + 认穷，
  // 不弹聊天错误条——探测是锦上添花，不能因此打断打开会话。
  async function probeEarlierParts(){if(!earlierBotOwned||!activeSession)return;if(earlierProbePromise)return earlierProbePromise;const session=activeSession,gen=earlierGen;earlierProbePromise=(async()=>{try{const value=await rpc('bot.earlier',{sessionId:session,cursor:null});if(activeSession!==session||gen!==earlierGen)return;const items=Array.isArray(value&&value.items)?value.items:[];/*provenance 守卫与 fetchEarlierPage 同三条：探测批同样要能证明归属，否则拒收。*/const prov=value&&value.provenance,provIds=prov&&Array.isArray(prov.partSessionIds)?prov.partSessionIds:null;if(!provIds){console.warn('[pocket] earlier probe rejected (no provenance)',session);earlierDone=true;return}if(provIds.indexOf(session)<0){console.warn('[pocket] earlier probe rejected (provenance-miss)',session);earlierDone=true;return}if(items.some(it=>it&&it.sessionId&&provIds.indexOf(it.sessionId)<0)){console.warn('[pocket] earlier probe rejected (provenance)',session);earlierDone=true;return}const cursor=value&&value.cursor?value.cursor:null;earlierProbePage={sid:session,items:items,cursor:cursor,provenance:prov};earlierCursor=cursor;earlierDone=!cursor;renderOlderButton()}catch(e){earlierDone=true;console.warn('[pocket] earlier probe failed',e)}finally{earlierProbePromise=null}})();return earlierProbePromise}
  function startEarlierParts(){if(earlierStartedFor===activeSession)return;earlierStartedFor=activeSession;earlierPages=[];earlierCursor=null;earlierDone=false;earlierProbePage=null;earlierBotOwned=earlierBotSession(activeSession);void ensureTranscriptFilled();if(earlierBotOwned)void probeEarlierParts()}
  function resetEarlierParts(){earlierPages=[];earlierCursor=null;earlierDone=false;earlierBusy=false;earlierStartedFor=null;earlierGen++;earlierBotOwned=false;earlierProbePage=null;earlierProbePromise=null;if(typeof instantPrior!=='undefined'&&instantPrior&&typeof instantPrior.clear==='function')instantPrior.clear();if(typeof partShown!=='undefined'&&partShown&&typeof partShown.clear==='function')partShown.clear()}
  function measureRows(render,messages,box){if(!messages||!messages.length)return messages.length;const need=(box&&box.clientHeight||0)*1.15;if(!(need>0))return messages.length;try{const p=document.createElement("div");p.style.cssText="position:absolute;left:-99999px;top:0;display:flex;flex-direction:column;width:100vw;visibility:hidden";(document.body||document.documentElement).appendChild(p);try{render(p,messages);const k=p.children;if(!k||!k.length)return -1;let u=0,f=messages.length;for(let i=k.length-1;i>=0;i--){u+=k[i].getBoundingClientRect().height||0;if(u>=need){f=k.length-i;break}}measuredTotal=u>0?u:0;measuredNeed=need;return u>0?Math.max(1,Math.min(f,messages.length)):-1}finally{p.remove()}}catch(e){console.warn('[pocket] measureRows',e);return -1}}
  async function fillScreen(load,merge,box){let acc=merge(null);for(let i=0;i<8;i+=1){if(qj(acc,box))break;const page=await load(acc);if(!page)break;const fresh=Array.isArray(page.events)?page.events.length:Array.isArray(page.records)?page.records.length:0;acc=merge(page)||acc;if(page.more!==true){acc.done=true;break}if(!fresh)break}return acc}
  function trimTo(pack){const rows=visibleMessages(pack),n=measureRows((t,r)=>paintMessages(t,r,{sideEffects:false}),rows,{clientHeight:($('messages')||{}).clientHeight||innerHeight||0});return n<=0||n>=rows.length?pack:pack.slice(rows.length-n)}
// 贴底目标=内容底：问答卡只在 .messages 上加 padding-bottom，内容底不随卡开合移动。
// 旧写法 scrollTop=scrollHeight 把读者多搬一个预留量下去，卡一开一合就跳一格。
// 预留量的三个常量与 CSS 同出处 lib/pages.js:1315：
//   .question-open .messages{padding-bottom:min(64vh,520px)} -> 0.64 与 520
//   body.question-open.question-collapsed .messages{padding-bottom:var(--question-h,120px)} -> 120
// el 是滚动容器；预留量由 body 的类与 --question-h 决定，不看容器几何（卡有多高要渲染才知道）。
function questionReserve(el){
  const body=document.body;
  if(!body.classList.contains('question-open'))return 0;
  if(body.classList.contains('question-collapsed'))return parseFloat(body.style.getPropertyValue('--question-h'))||120;
  return Math.min(Math.round(innerHeight*0.64),520);
}
function tailScrollTop(box){return Math.max(0,box.scrollHeight-questionReserve(box)-box.clientHeight)}
function paintMessages(box,messages,opts={}){box=box||$('messages');if(!box)return;if(box&&box.id==='messages')transcriptOwner=activeSession;const stickToBottom=opts.sticky===undefined?false:opts.sticky,effects=opts.sideEffects!==false;if(effects){if(opts.agentRunning!==undefined)agentRunning=opts.agentRunning;if(opts.followStream!==undefined)followStream=opts.followStream}const status=agentRunning&&!pendingQuestion?statusLineHtml():'';if(effects&&typeof markHistoryTail==='function')markHistoryTail(messages);if(effects&&typeof noteSessionMessageAt==='function'&&typeof lastMessageTimeOf==='function')noteSessionMessageAt(activeSession,lastMessageTimeOf(messages));if(effects&&typeof isNearBottom==='function'&&typeof followStream!=='undefined'&&followStream&&!isNearBottom(box)){followStream=false;if(typeof probeMark==='function')probeMark('br')}
// R3（m00002/m00134）：贴底分支必须让位于 keepAnchor 复原，判据只看实时几何、不看 followStream（它可能已被上一帧解锁）。现场读数与完整理由见 docs/HANDOFF-手机页跳跃-loadOlder连补重画-20261024.md §13.3(1)。
const readerAway=typeof isNearBottom==='function'&&!isNearBottom(box);
if(effects&&!readerAway&&typeof noteSessionOpened==='function')noteSessionOpened(activeSession,Date.now());
if(effects&&!readerAway&&typeof noteSessionOpened==='function'&&typeof partShown!=='undefined'&&partShown&&partShown.size&&typeof partShown.forEach==='function')for(const pid of partShown)noteSessionOpened(pid,Date.now())
const keepAnchor=(!stickToBottom&&skipAnchorOnce!==true&&typeof followStream!=='undefined'&&followStream===false)?readTranscriptAnchor(box):null;skipAnchorOnce=false;
// R2（重入闪烁）：快照帧→追平帧之间不再整屏 innerHTML 覆盖——消息行按上一次画的行 html 逐位比对，
// 只改变化的行、尾部新增行追加，节点身份保持；附属物 older-row/status 走既有幂等件，earlier 区
// 不进增量门——它由 paintEarlierFeed 自己幂等重画（自带高差补偿，这里再兜一次就双重补偿）。
// 首画、measureRows 离屏测量、增量门不过（行数对不上/空集）仍走一次整屏赋值。
const prevHeight=box.scrollHeight,prevTop=box.scrollTop;
const rowHtml=messages.map(renderMessage);
const patched=typeof paintDiff==='function'&&paintDiff(box,rowHtml);if(!patched)box.innerHTML=olderButtonHtml()+earlierPartsHtml()+(messages.length?messages.map(renderMessage).join(''):'')+status;if(status)startTurnStatusTimer();else stopTurnStatusTimer();if(typeof relayPeers!=='undefined'){relayPeers=new Map();for(const row of messages)if(row?.role==='event'&&row.peer){const b=(teamState?.bots||[]).find(x=>x?.id===row.peer);if(b?.sessionId){const who=b;relayPeers.set(row.peer,who)}}relayCap(box)}pr={box,h:rowHtml};if(typeof hideOverlayIfContent==='function')hideOverlayIfContent();if(typeof bindOpenState==='function')bindOpenState(box);if(typeof paintProbe==='function')paintProbe(messages.length,(box.clientWidth>0?1:0)|(typeof subagentView==='undefined'?0:(subagentView?2:0))|(stickToBottom?4:0)|(typeof followStream==='undefined'?0:(followStream?16:0)));if(stickToBottom&&!readerAway){if(typeof followStream!=='undefined')followStream=true;if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=typeof tailScrollTop==='function'?tailScrollTop(box):box.scrollHeight;if(typeof probeMark==='function')probeMark('bt');if(typeof settleTailStick==='function')settleTailStick(box,4)}else if(!readerAway&&(typeof followStream==='undefined'?box.scrollHeight-box.scrollTop-box.clientHeight<90:followStream)){if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=typeof tailScrollTop==='function'?tailScrollTop(box):box.scrollHeight;if(typeof probeMark==='function')probeMark('bf');if(typeof settleTailStick==='function')settleTailStick(box,4)}else if(keepAnchor&&patched){if(typeof programmaticScroll==='function')programmaticScroll();restoreTranscriptAnchor(box,keepAnchor)}else if(!patched){box.scrollTop=prevTop+(box.scrollHeight-prevHeight);if(typeof programmaticScroll==='function')programmaticScroll()};if(typeof syncScrollAnchors==='function')syncScrollAnchors()}
  function renderOlderButton(){const box=$('messages'),current=box.querySelector(':scope > .older-row'),html=olderButtonHtml();if(!html){if(current)current.remove();return}if(current){if(current.outerHTML!==html)current.outerHTML=html;return}const prevHeight=box.scrollHeight,prevTop=box.scrollTop;box.insertAdjacentHTML('afterbegin',html);box.scrollTop=prevTop+(box.scrollHeight-prevHeight);if(typeof programmaticScroll==='function')programmaticScroll()}
  let fillBusy=false,olderRunBusy=false;
  // 分页按 records 不按屏（30 records 常不足一个 turn）；只在内容不足一屏时跑，不会打扰正在往上读的人。完整理由见 HANDOFF §13.3(2)。
  // 补页充分性判据（R14-1.1/1.2/2.1 全文）见 HANDOFF §13.4(a) 与本卡 design 附录 A。
  function qj(messages){if(!messages||!messages.length)return false;const box=$('messages'),h=(box&&box.clientHeight)||window.innerHeight||0;if(!h)return false;let n;try{n=measureRows((t,r)=>paintMessages(t,r,{sideEffects:false}),messages,{clientHeight:h})}catch(e){}return(!(n>0)?Math.min(messages.length,Math.ceil(h/56)):n)<messages.length}
  function transcriptFilled(){return qj(visibleMessages(windowEvents()),$('messages'))}
  // 判据 2 的「够一屏」＝渲染高度到 measureRows 的同一阈值（取等号），
  // 或已拉到最早。qj 量的是「严格超过一屏」，裁到恰好一屏的包在 qj 下恒假，不能拿它否决。
  function screenFull(messages){if(!messages||!messages.length)return false;const h=($('messages')&&$('messages').clientHeight)||innerHeight||0;if(!h)return true;let n=0;try{n=measureRows((t,r)=>paintMessages(t,r,{sideEffects:false}),messages,{clientHeight:h})}catch(e){}return !(n>0)||measuredTotal>=measuredNeed}
  function tailTopProven(id,stamp){const c=tailCache.get(id);return !!(c&&c.filled===true&&c.top>0&&c.top===stamp)}
  async function ensureTranscriptFilled(){if(fillBusy||!activeSession||kr)return;fillBusy=true;try{await fillScreen(async()=>{if(olderHasMore||!transcriptHasContent())return {more:olderHasMore&&await fetchOlderPage()};return earlierDone?null:{more:!earlierDone&&await fetchEarlierPage()}},()=>messagesWithOptimistic(visibleMessages(windowEvents())),$('messages'))}finally{fillBusy=false}}
  // R14-1.7：基准 seq 必须是「与最新记录连续的那一段的最小 seq」——取全集合最小
  // seq 在长回合形状下（seq 1 + 86..123）永远进不了缺口，补拉会一直拉回同一条。
  function qk(events){const seqs=[];for(let i=0;i<events.length;i+=1){const seq=eventSeq(events[i]);if(seq>=0)seqs.push(seq)}if(!seqs.length)return -1;seqs.sort((a,b)=>a-b);let best=seqs[seqs.length-1];for(let i=seqs.length-2;i>=0;i-=1){if(seqs[i]===best-1)best=seqs[i];else if(seqs[i]<best-1)break}return best}
  function oldestEventSeq(){return qk(windowEvents())}
  function olderUserCount(){return visibleMessages(windowEvents()).filter(message=>message.role==='user').length}
  async function fetchOlderPage(){if(olderBusy||!activeSession||streamTrimmed||(!olderHasMore&&transcriptHasContent()))return false;const box=$('messages'),sessionId=activeSession,anchorSeq=oldestEventSeq();try{olderBusy=true;renderOlderButton();const prevHeight=box.scrollHeight,prevTop=box.scrollTop;
  // No anchor means nothing painted yet, not nothing older: pull the head page.
const value=await olderPage(sessionId,anchorSeq);if(activeSession!==sessionId)return false;const records=Array.isArray(value.events)?value.events:[];olderEvents=mergeEntries(records.concat(olderEvents));olderHasMore=value.hasMore===true;if(!olderHasMore){olderExhausted=true;streamTrimmed=false}const durable=visibleMessages(windowEvents()),messages=messagesWithOptimistic(durable);if(typeof olderRunBusy==='undefined'||!olderRunBusy){skipAnchorOnce=true;paintMessages($('messages'), messages, {sticky: false, sideEffects: true});box.scrollTop=prevTop+(box.scrollHeight-prevHeight);if(typeof programmaticScroll==='function')programmaticScroll();transcriptAnchor=readTranscriptAnchor(box);settleOlderShift(box,transcriptAnchor,4)}return true}catch(e){showError('chatError',e);return false}finally{olderBusy=false;try{renderOlderButton()}catch(e){showError('chatError',e)}try{paintEarlierFeed()}catch(e){showError('chatError',e)}}}
  // 甲方案：只插新增老消息，已有节点不销毁（不重排 ⇒ 不必事后对位）。false=退回整屏重画，兜底不能删。详见 HANDOFF §13.2。
  function olderKey(m){return m.turn?'t'+m.turn.key+m.turn.nodes.length:'s'+m._seq+m.role}
  // R2：位置式比对上一次画的行 html（paintDiff）；行数必须等长才敢增量。全文见 HANDOFF §13.4(b) 与本卡 design 附录 A。
  let pr=null;
  // 附属物走既有幂等件：renderOlderButton 只在 outerHTML 变了才替换（重入追平时 older
  // 按钮从无到有是常态，不能因此丢节点身份）；syncTurnStatus 自己算 label/增删行，计时器幂等。
  // 新行插在末行之后（afterend），天然落在 turn-status 之前，不必挪状态行。
  function paintDiff(box,html){if(!pr||pr.box!==box)return false;const rows=box.querySelectorAll(':scope > .message'),n=rows.length;if(!n||n!==pr.h.length)return false;if(html.length>n)rows[n-1].insertAdjacentHTML('afterend',html.slice(n).join(''));for(let i=0;i<n;i+=1){if(i>=html.length)rows[i].remove();else if(pr.h[i]!==html[i])rows[i].outerHTML=html[i]}renderOlderButton();syncTurnStatus();return true}
  // Render first, mark after: the new rows then keep real heights instead of CV 56px.
  function paintOlder(added,box,next){const rows=box.querySelectorAll(':scope > .message');if(!added.length||!rows.length)return false;rows[0].insertAdjacentHTML('beforebegin',added.map(renderMessage).join(''));if(typeof markHistoryTail==='function')markHistoryTail(next);if(typeof bindOpenState==='function')bindOpenState(box);if(typeof paintProbe==='function')paintProbe(next.length,(box.clientWidth>0?1:0)|(typeof subagentView==='undefined'?0:(subagentView?2:0))|(typeof followStream==='undefined'?0:(followStream?16:0)));return true}
  // A page is 30 raw records — often not one bubble — so keep pulling to an earlier message.
  function requestMore(){if(olderHasMore||!transcriptHasContent()||streamTrimmed)return loadOlder();return fetchEarlierPage()}
  async function loadOlder(){if(olderRunBusy||!activeSession||(!olderHasMore&&transcriptHasContent()))return false;const before=olderUserCount(),beforeRecords=windowEvents().length,deadline=Date.now()+12000,oldKeys=messagesWithOptimistic(visibleMessages(windowEvents())).map(olderKey);let pages=0;try{
  olderRunBusy=true;renderOlderButton();while(activeSession&&(olderHasMore||!transcriptHasContent())&&Date.now()<deadline){if(!await fetchOlderPage())break;pages+=1;
  if(windowEvents().length===beforeRecords)break;if(olderUserCount()>before)break}}
  finally{try{if(pages>0){const box=$('messages'),prevHeight=box.scrollHeight,prevTop=box.scrollTop,next=messagesWithOptimistic(visibleMessages(windowEvents())),keys=next.map(olderKey),grown=keys.length-oldKeys.length,added=grown>0&&oldKeys.every((k,i)=>keys[grown+i]===k)?next.slice(0,grown):[];if(!paintOlder(added,box,next)){skipAnchorOnce=true;paintMessages($('messages'), next, {sticky: false, sideEffects: true});transcriptAnchor=readTranscriptAnchor(box);settleOlderShift(box,transcriptAnchor,4)}box.scrollTop=prevTop+(box.scrollHeight-prevHeight);if(typeof programmaticScroll==='function')programmaticScroll()}}catch(e){showError('chatError',e)}finally{olderRunBusy=false;void ensureTranscriptFilled();try{renderOlderButton()}catch(e){showError('chatError',e)}try{paintEarlierFeed()}catch(e){showError('chatError',e)}}}return pages>0}
  function syncTurnStatus(){const box=$('messages'),current=box.querySelector('.turn-status'),visible=agentRunning&&!pendingQuestion,label=statusLabel();if(visible&&!current)box.insertAdjacentHTML('beforeend',statusLineHtml());else if(!visible&&current)current.remove();else if(visible&&current&&current.textContent!==label)current.textContent=label;if(!visible)stopTurnStatusTimer();else{startTurnStatusTimer();syncTurnStatusLabel()}}
  function patchLastStreamMessage(messages){const box=$('messages'),nodes=box.querySelectorAll(':scope > .message'),index=messages.length-1,message=messages[index];if(!message||(message.role==='event'?index!==nodes.length:message.role!=='assistant'||index!==nodes.length-1)){paintMessages($('messages'), messages, {sticky: false, sideEffects: true});return}
// 返工③五轮（m03791 现场遥测）：流式每帧都走这里，贴底却只看 followStream 这个布尔——
// 读者手动上滑后它可能仍是 true（programmaticScroll 每帧把 250ms 静默窗续期，滚动监听里的
// 重判永不执行），于是每吐一个 token 就把人拽回底（日志 jk +1296 / +7165 现场）。
// 换帧前先用原始几何量一次：已经离开底部就当场关掉跟随并记锚点，这一帧不再贴底。
const near=typeof isNearBottom==='function'?isNearBottom(box):true;if(!near&&typeof followStream!=='undefined'&&followStream){followStream=false;if(typeof readTranscriptAnchor==='function')transcriptAnchor=readTranscriptAnchor(box);if(typeof probeMark==='function')probeMark('br')}const n=nodes[index],ph=renderMessage(message);n?n.outerHTML=ph:box.insertAdjacentHTML('beforeend',ph);bindOpenState(box);syncTurnStatus();const stick=typeof followStream==='undefined'||followStream;if(stick){if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=typeof tailScrollTop==='function'?tailScrollTop(box):box.scrollHeight;if(typeof probeMark==='function')probeMark('bp')}if(typeof syncScrollAnchors==='function')syncScrollAnchors()}
  function questionDraft(question){return questionDrafts[question.id]||(questionDrafts[question.id]={selected:[],custom:'',skipped:false,pick:undefined})}
  function renderQuestionComposer(){const host=$('questionComposer'),composer=$('composer');if(!pendingQuestion||!pendingQuestion.questions?.length){questionCollapsed=false;questionMounted=null;host.hidden=true;composer.hidden=false;document.body.classList.remove('question-open');document.body.classList.remove('question-collapsed');host.innerHTML='';syncQuestionTicker();return}questionIndex=Math.max(0,Math.min(questionIndex,pendingQuestion.questions.length-1));const question=pendingQuestion.questions[questionIndex],draft=questionDraft(question);host.hidden=false;composer.hidden=true;document.body.classList.add('question-open');if(questionCollapsed)document.body.classList.add('question-collapsed');else document.body.classList.remove('question-collapsed');const key=questionMountKey(pendingQuestion);if(questionMounted&&questionMounted.key===key&&host.querySelector('#questionCustom'))paintQuestionCardState(host,question,draft);else mountQuestionCard(host,question,draft);document.body.style.setProperty('--question-h',host.offsetHeight+'px');syncQuestionTicker()}
  // Mount/paint split: the whole-card innerHTML rebuild happens exactly once per
  // card identity (new card, page turn, re-mount); every later arrival on the same
  // card only syncs state bits in place, so the custom-answer textarea keeps its
  // node, its value, its selection and the phone keyboard. Helpers live between
  // renderQuestionComposer and pendingCardFor — a region no grab/slice test cuts.
  function questionMountKey(pending){if(!pending)return '';const identity=pending.bot?'bot:'+(pending.questionId||''):(pending.continued?'cont:'+((pending.wait&&pending.wait.callId)||''):'rpc:'+(pending.rpcId||''));return (pending.sessionId||'')+'|'+identity+'|'+questionIndex}
  function mountQuestionCard(host,question,draft){host.innerHTML=questionCardHtml(question,draft,questionIndex,pendingQuestion.questions.length,{collapsed:questionCollapsed,mark:activityIcon('tool'),labels:L,last:questionIndex===pendingQuestion.questions.length-1,busy:questionBusy,custom:true,error:true,collapse:true,previous:true,customId:'questionCustom',errorId:'questionError',countdown:countdownText(pendingQuestion.countdown),takeTime:pendingQuestion.continued!==true&&!!pendingQuestion.countdown});host.querySelectorAll('button').forEach(button=>{button.disabled=questionBusy});questionMounted={key:questionMountKey(pendingQuestion)};applyQuestionDraft(host,question,draft)}
  function applyQuestionDraft(host,question,draft){const custom=host.querySelector('#questionCustom');if(custom)custom.value=draft.custom||'';paintQuestionCardState(host,question,draft)}
  function paintQuestionCardState(host,question,draft){const shell=host.querySelector('.question-shell');if(shell)shell.classList.toggle('is-collapsed',questionCollapsed===true);const list=Array.isArray(question.options)?question.options:[];host.querySelectorAll('[data-option-index]').forEach(option=>{const at=Number(option.dataset.optionIndex),label=list[at]?String(list[at].label||''):'',picked=draft.selected.indexOf(label)>=0;option.classList.toggle('selected',picked);const control=option.querySelector('.option-control');if(control)control.textContent=picked?'✓':''});host.querySelectorAll('button').forEach(button=>{button.disabled=questionBusy});const submit=host.querySelector('.submit-answer');if(submit)submit.textContent=questionBusy?L.answering:(questionIndex===pendingQuestion.questions.length-1?L.submitAnswer:L.next);const error=host.querySelector('.question-error');if(error)error.textContent=draft.error||'';const cdText=countdownText(pendingQuestion&&pendingQuestion.countdown),cdNode=host.querySelector('.question-countdown');if(cdText&&!cdNode){const close=host.querySelector('.question-close');if(close){const span=document.createElement('span');span.className='question-countdown';span.setAttribute('data-question-countdown','');span.textContent=cdText;close.parentNode.insertBefore(span,close)}}else if(!cdText&&cdNode){cdNode.parentNode.removeChild(cdNode)}else if(cdText&&cdNode){cdNode.textContent=cdText}const takeTime=pendingQuestion&&pendingQuestion.continued!==true&&!!pendingQuestion.countdown,ttNode=host.querySelector('[data-question-action="take-time"]');if(takeTime&&!ttNode){const skip=host.querySelector('[data-question-action="skip"]');if(skip){const button=document.createElement('button');button.setAttribute('data-question-action','take-time');button.textContent=L.takeTime;skip.parentNode.insertBefore(button,skip)}}else if(!takeTime&&ttNode){ttNode.parentNode.removeChild(ttNode)}}
  // One card, from whichever source actually holds it. The live request comes
  // first (it is the only one that can still be answered on the Host's own
  // waterfall); a request that outlived its deadline survives only as a
  // projection row with state 'continued'; a Bot's own question never travels
  // that waterfall at all and is only in the Bot view. Identity is the question-id
  // sequence plus wait.callId; rpcId only follows along through Object.assign.
  function pendingCardFor(pending,proj,team,sessionId){if(pending&&Array.isArray(pending.questions)&&pending.questions.length&&(!pending.sessionId||pending.sessionId===sessionId))return pending;const uq=proj&&proj.values&&proj.values.userQuestions,active=uq&&Array.isArray(uq.active)?uq.active:[];for(const row of active){if(!row||row.state!=='continued'||typeof row.callId!=='string')continue;const qs=Array.isArray(row.questions)?row.questions.filter(q=>q&&typeof q.id==='string'&&typeof q.question==='string'):[];if(!qs.length)continue;return{rpcId:'uq:'+row.callId,sessionId:String(sessionId||''),continued:true,wait:{callId:row.callId,timed:true},questions:qs}}const items=team&&team.questions&&Array.isArray(team.questions.items)?team.questions.items:[];for(const it of items){if(!it||!it.questionId||!it.question)continue;if(it.sessionId===sessionId||it.botId===sessionId)return{rpcId:'bot:'+it.questionId,sessionId:String(it.sessionId||sessionId||''),questionId:String(it.questionId),bot:true,questions:[it]}}return null}
  // The label under the head row. Three stops, in the order they can happen: the
  // clock is running, the reader asked for time (paused), or the deadline passed
  // and the model went on (continued) — that last one is a card you can still
  // answer, so it must never be painted as an error.
  function countdownText(cd){if(!cd)return '';if(cd.continued)return L.questionContinued;if(cd.paused)return L.questionTimeKept;if(cd.held==='engage')return L.questionEngaged;const total=Math.max(0,Math.ceil(cd.remainingMs/1000)),m=Math.floor(total/60),s=total%60;return L.questionTimeLeft.replace('{m}',String(m)).replace('{s}',s<10?'0'+String(s):String(s))}
  // The state machine, driven by an injected clock so a test can push it to any
  // instant. The Host's own timer is stopped for as long as the claim is open, so
  // nothing here can be taken away by the Host while this card is on screen: the
  // only way time runs out is this function deciding it has.
  function questionHeldStop(cd){return cd.held==='engage'||cd.held==='held'||cd.paused===true}
  function questionTick(now){const card=pendingQuestion;if(!card||!card.countdown)return null;const cd=card.countdown;if(questionHeldStop(cd))return Object.assign({},cd,{fired:false});if(!cd.running||!Number.isFinite(cd.deadline))return Object.assign({},cd,{fired:false});const left=cd.deadline-now;if(left>0){cd.remainingMs=left;return cd}cd.remainingMs=0;cd.running=false;cd.continued=true;card.continued=true;if(!cd.fired){cd.fired=true;void rpc('interaction.timeout',{rpcId:card.rpcId,sessionId:card.sessionId}).catch(()=>{});releaseQuestionWait(card)}return cd}
  function paintQuestionCountdown(){const node=document.querySelector('[data-question-countdown]');if(!node)return;const text=countdownText(pendingQuestion&&pendingQuestion.countdown);if(text&&node.textContent!==text)node.textContent=text}
  // One interval for the whole page, armed only while a clock is actually
  // running and the tab is visible; every stop path clears it, so a card that is
  // gone never leaves a timer behind.
  function syncQuestionTicker(){const cd=pendingQuestion&&pendingQuestion.countdown,need=!!(cd&&cd.running&&Number.isFinite(cd.deadline)&&!document.hidden);if(!need){if(questionTimer!==null){clearInterval(questionTimer);questionTimer=null}return}if(questionTimer!==null)return;questionTimer=setInterval(()=>{if(document.hidden)return;questionTick(Date.now());paintQuestionCountdown();if(!pendingQuestion||!pendingQuestion.countdown||!pendingQuestion.countdown.running)syncQuestionTicker()},1000)}
  // Take the Host's clock. The claim lives exactly as long as the card does: it is
  // opened once per call id, kept while the card is on screen (that is what makes
  // the Host stop counting), and closed when the card leaves.
  function engageQuestion(){const card=pendingQuestion,callId=card&&card.wait&&typeof card.wait.callId==='string'?card.wait.callId:'';if(!card||card.bot||card.continued||!callId||claimedWaits.has(callId))return;claimedWaits.add(callId);void rpc('interaction.wait',{sessionId:card.sessionId,callId}).then((value)=>{if(pendingQuestion!==card)return;const remainingMs=value&&Number.isFinite(value.remainingMs)?Math.max(0,value.remainingMs):0;if(!remainingMs)return;const running=!document.hidden;card.countdown={running,paused:false,continued:false,fired:false,remainingMs,deadline:running?Date.now()+remainingMs:undefined};renderQuestionComposer()}).catch(()=>{claimedWaits.delete(callId)})}
  function releaseQuestionWait(card){const callId=card&&card.wait&&typeof card.wait.callId==='string'?card.wait.callId:'';if(!callId||!claimedWaits.has(callId))return;claimedWaits.delete(callId);void rpc('interaction.waitRelease',{callId}).catch(()=>{})}
  // A finger in the answer box means the reader is working on it: freeze the
  // reading where it stands (the claim already stopped the Host, so freezing the
  // local end costs nothing) and start it again when the focus leaves. The held
  // field names WHY it is frozen, so a resume can tell the reader's own two stops apart.
  function holdQuestionFocus(){const card=pendingQuestion,cd=card&&card.countdown;if(!cd)return;if(cd.running&&Number.isFinite(cd.deadline))cd.remainingMs=Math.max(0,cd.deadline-Date.now());cd.held='focus';cd.running=false;cd.deadline=undefined;syncQuestionTicker();paintQuestionCountdown()}
  // Only a pointer/focus stop resumes on leaving. An engaged card and a 「慢慢回答」
  // card are both permanent — that is the whole difference between the three stops.
  function releaseQuestionFocus(){const card=pendingQuestion,cd=card&&card.countdown;if(!cd||cd.paused||cd.continued||cd.fired||cd.running||cd.held==='engage'||cd.held==='held')return;cd.held='';cd.running=true;cd.deadline=Date.now()+Math.max(0,cd.remainingMs);syncQuestionTicker()}
  // 「慢慢回答」: the same freeze, made permanent and deliberate. Nothing goes on
  // the wire — the open claim is already what keeps the Host from counting, and
  // closing it here would hand the card back to a clock the reader just refused.
  function takeQuestionTime(){const card=pendingQuestion,cd=card&&card.countdown;if(!card||!cd||cd.continued)return;if(cd.running&&Number.isFinite(cd.deadline))cd.remainingMs=Math.max(0,cd.deadline-Date.now());cd.running=false;cd.paused=true;cd.held='held';cd.deadline=undefined;syncQuestionTicker();renderQuestionComposer()}
  function syncPendingQuestion(next){const card=pendingCardFor(next||null,streamProjections,teamState,activeSession),prev=pendingQuestion,keyOf=c=>c?((c.questions||[]).map(q=>q.id).join(',')+'|'+((c.wait&&c.wait.callId)||'')):'';if(keyOf(prev)!==keyOf(card)){if(prev)releaseQuestionWait(prev);pendingQuestion=card;questionIndex=0;questionDrafts={};questionBusy=false;renderQuestionComposer();if(card)engageQuestion();return}if(!card)return;
    // Same card: refresh what it says, but keep the live countdown and never
    // repaint under a finger that is typing (the poll runs every few seconds).
    const countdown=prev.countdown,wasContinued=prev.continued===true;Object.assign(prev,card);if(countdown)prev.countdown=countdown;if(wasContinued||(countdown&&countdown.continued))prev.continued=true;if(prev.continued!==wasContinued)renderQuestionComposer()}
  function advanceQuestion(skip=false){if(!pendingQuestion||questionBusy)return;const question=pendingQuestion.questions[questionIndex],draft=questionDraft(question);draft.custom=String($('questionCustom')?.value||'').trim();if(skip){draft.selected=[];draft.custom='';draft.skipped=true}else{draft.skipped=false;if(!draft.selected.length&&!draft.custom){$('questionError').textContent=question.multiSelect?L.chooseAnswerMulti:L.chooseAnswer;return}}if(questionIndex<pendingQuestion.questions.length-1){questionIndex+=1;renderQuestionComposer()}else submitQuestionAnswers()}
  async function submitQuestionAnswers(){if(!pendingQuestion||questionBusy)return;questionBusy=true;renderQuestionComposer();const current=pendingQuestion;const answers=current.questions.map(question=>{const draft=questionDraft(question),raw=draft.custom||'',customText=raw.trim();let selected;if(!question.multiSelect){if(draft.pick==='custom'&&customText)selected=[customText];else if(draft.pick==='option')selected=draft.selected;else selected=raw?[]:draft.selected}else selected=draft.selected;return{id:question.id,selected,...(raw?{custom:raw}:{})}});try{if(current.bot){const a=answers[0]||{selected:[]};if(a.selected.length||a.custom)await rpc('bot.answer',{sessionId:current.sessionId,questionId:current.questionId,answer:{selected:a.selected,...(a.custom?{custom:a.custom}:{})}});else await rpc('bot.dismiss',{sessionId:current.sessionId});await loadListData().catch(()=>{})}else if(current.continued&&current.wait&&typeof current.wait.callId==='string'){const late=await rpc('question.answer',{sessionId:current.sessionId,callId:current.wait.callId,answers:answers.map(a=>({id:a.id,selected:a.selected}))});if(late&&late.closed===false)throw new Error(L.questionLateClosed)}else await rpc('interaction.answer',{rpcId:current.rpcId,sessionId:current.sessionId,answers});lastHistoryKey='';await loadHistory(false)}catch(e){showError('questionError',e)}finally{questionBusy=false;renderQuestionComposer()}}
  async function cancelQuestionRequest(){if(!pendingQuestion||questionBusy)return;questionBusy=true;renderQuestionComposer();const current=pendingQuestion;try{if(current.bot){await rpc('bot.dismiss',{sessionId:current.sessionId});await loadListData().catch(()=>{})}else await rpc('interaction.cancel',{rpcId:current.rpcId,sessionId:current.sessionId});lastHistoryKey='';await loadHistory(false)}catch(e){showError('questionError',e)}finally{questionBusy=false;renderQuestionComposer()}}
function mergeScopedRows(prev,items){const by=new Map(prev.map(s=>[s.sessionId,s]));return items.map(s=>{const p=by.get(s.sessionId);if(!p)return s;const a=rowStampOf(p),b=rowStampOf(s);return a>b||a===b&&(p.updatedAt||0)>(s.updatedAt||0)?p:s}).concat(prev.filter(s=>!items.some(x=>x.sessionId===s.sessionId)))}
async function loadListData(visibleOnly){const _freeze=freezeNoSyncNext;freezeNoSyncNext=false;const ids=visibleOnly?titleRowsOnScreen().map(s=>s.sessionId):[],sessReq=ids.length?{sessionIds:ids}:(listFingerprint?{fingerprint:listFingerprint}:{});const [qv,sessValue,settingsValue,kv]=await Promise.all([rpc('workspace.list'),rpc('session.list',sessReq),rpc('settings.describe',{}).catch(()=>null),rpc('bot.team',{}).catch(()=>null)]);if(ids.length)sessValue.items=mergeScopedRows(sessionSummaries,sessValue.items);applyBootData({ws:qv,sess:sessValue,settings:settingsValue?extractMobileSettings(settingsValue):null,team:kv,freezeNoSync:_freeze===true})}
// 列表指纹必须跨文档活着：桥只有在手机说得出「上一份列表是什么」时才回
// notModified 并省掉整份载荷（本机实测 6835 行 / 33 MB，用户 m00001⑤ 的隧道账）。
// 从 BOT 切回 Pocket 是一次全新文档导航，内存里的指纹归零，于是每一趟都全量重拉
// ——这正是「从 BOT 返回 Pocket 要等很久」（用户 2026-10-27）。写进 sessionStorage
// 是它唯一的持久形态；启动处会把它认回来，首拉就是一次「和上次一样」的确认。
function setListFingerprint(v){if(v&&typeof v==='string'){listFingerprint=v;try{sessionStorage.setItem('dsh_pocket_list_fp',v)}catch{}}}
function applyBootData(b){const ws=b.ws||{},sessInput=b.sess||{},idDefer=ws.idListsDeferred===true;if(listFull&&(sessInput.partial||idDefer)){const t=b.team instanceof Object;if(bwp&&(b.botPending===false||t)){bwp=false;if(t)teamState=b.team;workspaces=botStage(teamState,sessionSummaries,L).concat(workspaces);}return}if(typeof sessInput.fingerprint==='string'&&sessInput.fingerprint)setListFingerprint(sessInput.fingerprint);if(Array.isArray(sessInput.pendingIds))ovPendIds=sessInput.pendingIds.slice();if(Array.isArray(b.noSyncIds))noSyncIds=new Set(b.noSyncIds);if(Array.isArray(b.noSyncWsIds))noSyncWsIds=new Set(b.noSyncWsIds);if(b.mode==='tunnel'||b.mode==='lan')setConnectionMode(b.mode);const serverItems=ws.items||[],archivedIds=Array.isArray(ws.archivedUnclaimedIds)?ws.archivedUnclaimedIds:archivedSessionIds;serverUngroupedIds=Array.isArray(ws.ungroupedSessionIds)?ws.ungroupedSessionIds:serverUngroupedIds;workspaces=serverItems.map(w=>({...w,sessionIds:[...(Array.isArray(w.sessionIds)?w.sessionIds:[])]}));
hiddenWsListed=idDefer?true:ws.hiddenWsDeclared===true;pendingCreatedSessions=${applyPendingCreatedSessions.name}(workspaces,pendingCreatedSessions,serverItems,archivedIds);archivedSessionIds=archivedIds;pinnedSessionIds=Array.isArray(ws.pinnedSessionIds)?ws.pinnedSessionIds.slice():[];const _prev=sessionSummaries;if(!(sessInput.notModified===true)){subagentRowsByParent=splitSubagentRows(sessInput.items);sessionSummaries=projectSessionRows(sessInput.items);bootListPartial=sessInput.partial===true;tListDeferred=idDefer;if(!bootListPartial&&!tListDeferred)listFull=true;if(activeSession&&!subagentView)renderSubagentBar()};if(b.freezeNoSync&&noSyncIds.size){const _byId=new Map(_prev.map(s=>[s.sessionId,s]));sessionSummaries=sessionSummaries.map(s=>noSyncIds.has(s.sessionId)&&_byId.has(s.sessionId)?_byId.get(s.sessionId):s)};if(b.tails)applyBootTails(b.tails);if(b.settings){bootSettings=b.settings;busyEnter=b.settings.busyEnter==='steer'?'steer':'queue';performanceUsage=b.settings.performanceUsage==='compact'?'compact':'detailed'}const st=b.botPending===false||b.team&&typeof b.team==='object';if(b.botPending===true)bwp=true;else if(st)bwp=false;teamState=('team' in b)?(b.team&&typeof b.team==='object'?b.team:null):teamState;workspaces=botStage(teamState,sessionSummaries,L).concat(workspaces);if(activeSession)syncPendingQuestion(pendingQuestion&&pendingQuestion.bot?null:pendingQuestion);if(!ih){for(const w of workspaces)if(!w.ungrouped){const id=String(w.workspaceId??'');if(w.botSection||!noSyncWsIds.has(id))expandedWsIds.add(id)}if(st)ih=true}globalThis.__d=1}
${taskGlyph.toString()}
function taskState(s){if(s.error||s.lastError||s.status==='error')return'error';if(s.awaitingQuestion)return'awaiting';if(s.running||s.descendantRunning)return'running';if(s.blank)return'blank';return'done'}
    // <!--ship-strip-->
// The workspace head used to mirror the newest row's state, which made "running"
// swallow everything: one busy chat in a workspace hid the fact that another chat
// there had finished unread, was waiting on an answer, or had failed. The head now
// reports the three notices worth interrupting for, in that priority order —
// error over question over finished-unread — and a workspace with none of them
// falls through to the running/completed glyph below (see wsGlyphOf).
// 三种提醒各按自己的口径（用户 2026-10-20 裁定，m00623）：「只要这个工作区里面有以下内容，
// 都要显示出来：1. 未读的新消息 2. 未读的错误 3. 提问」＋「(a) 提问：理论上讲，提问不分已读
// 未读，只要有提问就都要显示出来。(b) 错误和已完成：肯定是分已读和未读的」。所以提问徽标
// 不设已读门禁（只排 activeId：人正在那个会话里回答，徽标不该再喊），错误与已完成都过未读
// 门禁。「不能把错误改成已完成」与「不能一直显示错误」是两个概念：前者是行的状态（taskState
// 照旧返回 error、行的红字形不撤），后者是头的提醒（读过即静）。
// isSessionUnread 与 isNoticeUnread 现在只差一件事：blank 不提醒。
// running 否决已从谓词里搬走（2026-11-20 裁定）：报错的那一轮宿主经常仍把行标成 running
// （turn/end 的 error 不落 running=false），谓词开头 return false 会让徽标与行红点一起消失——
// 用户 2026-10-20 真机复验「专门挑了一个错误的对话，它报错了，我没读，工作区标题栏上面不显示」
// 正是这个洞；同一行又被 wsRunning 算成「正在进行」，于是第二条报告「有已完成的消息还显示正在
// 进行中」是同源症状。running 否决只该管「新完成」提醒（还在忙就别喊完成了）：这条判定写在
// 消费者 wsFlagOf 上（先判 state!=='running' 再问未读），谓词只回答「读没读」。
    // <!--ship-strip-end-->
function isNoticeUnread(summary,lastOpenedAt,activeId){if(!summary)return false;if(summary.sessionId&&summary.sessionId===activeId)return false;const parts=Array.isArray(summary.partSessionIds)?summary.partSessionIds:null;if(parts&&parts.length){const map=readOpenedMap();return parts.some(pid=>{if(!pid||pid===activeId)return false;const clock=typeof partClock!=='undefined'&&partClock&&typeof partClock.get==='function'?partClock.get(pid):null;const pen=clock&&clock.known===true?Number(clock.at)||0:(typeof lastMessageAtOf==='function'?lastMessageAtOf({sessionId:pid}):0);if(!(pen>0))return false;const open=typeof map[pid]==='number'&&map[pid]>0?map[pid]:0;if(!open)return openedAtLedgerReady&&Date.now()-pen<UNREAD_RECENCY_MS;return pen>open})}const at=Math.max(lastMessageAtOf(summary),Number(summary.descendantUpdatedAt)||0,typeof summary.updatedAt==='number'?summary.updatedAt:0);if(at<=0)return false;const opened=typeof lastOpenedAt==='number'&&Number.isFinite(lastOpenedAt)&&lastOpenedAt>0?lastOpenedAt:0;if(!opened)return openedAtLedgerReady&&Date.now()-at<UNREAD_RECENCY_MS;return at>opened}
function wsFlagOf(s,openedAt,activeId){const state=taskState(s),at=openedAt[s.sessionId]||0;if(state==='error'){if(isNoticeUnread(s,at,activeId))return'wsError';return null}if(state==='awaiting'){if(s.sessionId&&s.sessionId===activeId)return null;return'wsQuestion'}if(state!=='running'&&isSessionUnread(s,at,activeId))return'wsNewDone';return null}
function wsFlagClass(flag){return flag==='wsError'?'error':(flag==='wsQuestion'?'awaiting':'new')}
function wsFlagRank(flag){return flag==='wsError'?0:(flag==='wsQuestion'?1:2)}
function wsFlagsOf(tasks,openedAt,activeId){const found={};for(const s of tasks){const flag=wsFlagOf(s,openedAt,activeId);if(flag&&!(flag in found))found[flag]=s}return Object.keys(found).map(flag=>({flag,at:Number(found[flag].updatedAt)||0})).sort((a,b)=>wsFlagRank(a.flag)-wsFlagRank(b.flag)||b.at-a.at).slice(0,WS_FLAGS_MAX)}
// 2026-10-16 用户裁定（工作区头徽标四态）：「"需要回答"、"问题有错误"和"正在进行"还有需要
// 提权这 4 个状态，有哪个就上哪个，也不只是上一个」＋「只有当工作区里面任何一个对话都已经
// 完成了，并且不在这 3 个状态里面时，才会显示"已完成"」。
// 「正在进行」与「已完成」不是同级的第四态，而是一对**互斥的兜底**：只要工作区里还有一行在跑，
// 头就不许报完成（旧的 taskState(tasks[0]) 只看最新那一行，最新行 done、别处 running 就画绿
// 勾——用户报的就是这个）。没有任何行在跑时才轮到绿勾，且此时语义为「整个工作区都完成了」。
// 运行态不吃 isSessionUnread：未读与否是「要不要提醒你」的问题，与「还在不在跑」无关。
// 2026-10-20 用户裁定：兜底只有两态——「有正在进行的对话」或「整个工作区完全没有正在进行的
// 对话」。旧的回落 states[0] 会让混态工作区画出 error／awaiting 字形，那是「行」的形状漏到了
// 「头」上，头不该有第三种说法；错在哪一行、有没有新回答，都由上面的徽标说。全空白工作区按
// 用户同一裁定保留空白虚线（不算完成：新会话还没投影出摘要，说它完成了是撒谎）。
function wsRunning(tasks){return tasks.some(s=>taskState(s)==='running')}
function wsGlyphOf(tasks){if(!tasks.length)return null;if(wsRunning(tasks))return'running';const states=tasks.map(taskState);if(states.every(s=>s==='done'))return'done';if(states.every(s=>s==='blank'))return'blank';return'done'}
function wsFlagHtml(flags){return flags.map(item=>'<span class="ws-status is-'+wsFlagClass(item.flag)+'">'+esc(L[item.flag])+'</span>').join('')}
// A blank row is only a ghost when this page synthesized it (missingSummary:true).
// A session created on this phone is blank:true too (ensureSession) — filtering
// every blank row made the new chat invisible until the server projected a summary.
// But a real blank row also goes stale: the desktop's abandoned new-chat shells
// surfaced as one unnamed row per workspace, so blankRowVisible hides a blank
// older than BLANK_ROW_VISIBLE_MS (non-blank rows never reach that rule).
// ---- Session unread dot (2026-10-07-feat-pocket-smart-scroll-anchors).
// A row is unread when its last activity postdates the highest position THIS phone has
// actually seen in that session. The opened-at ledger lives in localStorage (session ids
// and timestamps only, never logged) and is stamped from exactly one place: paintMessages,
// on a frame that renders while the reader is still glued to the bottom. Opening a session
// and walking back to the list no longer stamp anything —「点进去就算读过／离开就算读到最新」
// 正是本卡要修的假清除：人还没看到那条，红点就不该没。The write is monotonic (max with the
// stored value) so re-reading older history never rewinds it, and the map is capped so a
// long-lived install cannot grow the ledger unbounded. Running no longer vetoes the dot
// (a failed turn still reports running, which used to erase the reminder); blank and
// currently-focused sessions never show it.
const UNREAD_OPEN_KEY='dsh-pocket-glide-opened-at',UNREAD_OPEN_MAX=200;
function readOpenedMap(){try{const raw=localStorage.getItem(UNREAD_OPEN_KEY);if(!raw)return{};const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return{};const out={};for(const key of Object.keys(parsed)){const value=parsed[key];if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)out[key]=value}return out}catch{return{}}}
function pruneOpenedMap(map){const keys=Object.keys(map);if(keys.length<=UNREAD_OPEN_MAX)return map;const kept=keys.sort((a,b)=>map[b]-map[a]).slice(0,UNREAD_OPEN_MAX),out={};for(const key of kept)out[key]=map[key];return out}
function noteSessionOpened(sessionId,at){if(!sessionId||typeof sessionId!=='string')return;if(!Number.isSafeInteger(at)||at<1)return;try{const map=readOpenedMap();map[sessionId]=Math.max(map[sessionId]||0,at);localStorage.setItem(UNREAD_OPEN_KEY,JSON.stringify(pruneOpenedMap(map)))}catch{}scheduleOpenedMapSync()}
function isSessionUnread(s,a,i){return !(s&&s.blank)&&isNoticeUnread(s,a,i)}
// 红点补画：判据与列表渲染同源（isSessionUnread），但探 DOM 看这一行现在带没带
// is-unread——该亮而未亮才重绘列表，避免 renderWorkspaces→requestVisibleTails→
// absorbTail→renderWorkspaces 成环。openedAt 是 renderWorkspaces 的局部量，这里自取。
function refreshUnreadBadges(id){const row=typeof document!=='undefined'&&document.querySelector?document.querySelector('.task-row[data-id="'+id+'"]'):null;if(!row)return;const s=sessionSummaries.find(x=>x&&x.sessionId===id);if(!s)return;const openedAt=typeof readOpenedMap==='function'?readOpenedMap():{};const want=typeof isSessionUnread==='function'&&isSessionUnread(s,openedAt[id]||0,activeSession);if(want===row.classList.contains('is-unread'))return;renderWorkspaces()}
// The ledger syncs UP to the bridge (POST /api/opened-at, 0.4.33): the cold-open
// census counts 「推进完了但还没有读」 bridge-side now, over the ledger THIS device
// last uploaded, keyed by its fingerprint. Fire-and-forget with a 2s debounce and
// a 60s backoff after a failure — the page's own copy stays the live truth and
// the landing takes max(own, bridge), so a lost sync can only make the bridge
// overcount (park on the workspace page), never blind-jump.
let openedAtSyncTimer=null,openedAtSyncFailAt=0;
function syncOpenedMapNow(){if(Date.now()-openedAtSyncFailAt<60000)return;try{fetch('/api/opened-at',{...HPOST,body:JSON.stringify({openedAt:readOpenedMap()}),keepalive:true}).then((response)=>{if(!response.ok)openedAtSyncFailAt=Date.now()}).catch(()=>{openedAtSyncFailAt=Date.now()})}catch{openedAtSyncFailAt=Date.now()}}
function scheduleOpenedMapSync(){if(openedAtSyncTimer)return;openedAtSyncTimer=setTimeout(()=>{openedAtSyncTimer=null;syncOpenedMapNow()},2000)}
function flushOpenedMapSync(){if(openedAtSyncTimer===null)return;clearTimeout(openedAtSyncTimer);openedAtSyncTimer=null;syncOpenedMapNow()}
// The pull half (0.4.35): the upload above only pushes, but the browser keeps
// localStorage PER ORIGIN — every quick-tunnel hostname change is a new origin
// with an empty ledger, which lit up every row as unread. The bridge keeps this
// device's ledger by fingerprint regardless of hostname, so boot reads it back
// and max-merges: an older bridge entry never downgrades a newer local stamp,
// and lost history is restored. Nothing for the reader to tap or confirm — the
// dots are simply the real read state again after the merge.
// 「先默认全灭，台账到手再亮」（用户 2026-10-12 裁定）：本地台账缺失时，「从未打开＋近期完成」
// 的未读推断一律悬置——那不只是圆点噪音，空台账还会把手机侧冷开普查推过阈值，桥明明知道
// 不拥挤、页面却多停一次主页。所以三态（推进中/错误/提问）照数，未读推断等 pull 落定（成败
// 都算落定，失败即按推断放行），本地台账非空则开局即就绪。悬置只作用于渲染与推断，不写任何
// 「已读」标记——真新设备（桥上也没有台账）在落定后仍按 48h 规则亮起。
let openedAtLedgerReady=false;
function mergeOpenedMapFromBridge(remote){const local=readOpenedMap();if(!remote||typeof remote!=='object'||Array.isArray(remote))return local;const merged={};for(const [key,value] of Object.entries(remote)){if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)merged[key]=value}for(const key of Object.keys(local)){if(typeof merged[key]!=='number'||merged[key]<local[key])merged[key]=local[key]}try{localStorage.setItem(UNREAD_OPEN_KEY,JSON.stringify(pruneOpenedMap(merged)))}catch{}return merged}
async function pullOpenedMapRemote(){const vp=openedAtLedgerReady;let settled=false;const settle=()=>{if(settled)return;settled=true;openedAtLedgerReady=true;if(!vp&&!document.body.classList.contains('chat-open')){const so=titleRowsOnScreen();rt(so)}};try{const response=await fetch('/api/opened-at',{cache:'no-store'});if(response.ok){const body=await response.json();if(body&&typeof body.openedAt==='object'&&body.openedAt!==null){mergeOpenedMapFromBridge(body.openedAt);scheduleOpenedMapSync()}}}catch{}settle()}
// The row clock is the LAST MESSAGE's clock, not the host row's updatedAt
// (user's call 2026-10-12: "对话里的每一条消息上都有时间了…直接读取对话下方显示的最后一个消息的时间").
// Those two differ constantly — updatedAt moves on tool traffic, todos and
// projections too, and it freezes the moment a turn's last event lands, so the
// list kept answering "when did anything happen here" while the reader was
// asking "when was the last thing said". The Host row carries no message time
// (there is no such field, and the per-turn history blob is dropped before the
// row is shipped), so the only place that knows it is this phone, which already
// paints every bubble with its clock: paintMessages stamps the last non-streaming
// message time here, and a session this phone never opened falls back to
// updatedAt — never to a blank.
// 第 4 波补一条地板（用户本轮判据「末次时间不许等尾巴」）：行钟 = max(本机记忆, 服务端
// updatedAt)。记忆表只在尾巴落包时写高，尾巴未到前它就是上一次记住的旧值；服务端
// updatedAt 是这一行的真值，取 max 使尾巴到货前后显示的是同一个数（不再等、不再跳）。
// 排序仍用同一个键：两边现在都以服务端真值为地板，行序与行钟不会再各说一套。
const LAST_MESSAGE_KEY='dsh-pocket-glide-last-msg-at',LAST_MESSAGE_MAX=200;
let lastMessageAt=readLastMessageMap();
function readLastMessageMap(){try{const raw=localStorage.getItem(LAST_MESSAGE_KEY);if(!raw)return{};const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return{};const out={};for(const key of Object.keys(parsed)){const value=parsed[key];if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)out[key]=value}return out}catch{return{}}}
function pruneLastMessageMap(map){const keys=Object.keys(map);if(keys.length<=LAST_MESSAGE_MAX)return map;const kept=keys.sort((a,b)=>map[b]-map[a]).slice(0,LAST_MESSAGE_MAX),out={};for(const key of kept)out[key]=map[key];return out}
function noteSessionMessageAt(sessionId,time){if(!sessionId||typeof sessionId!=='string')return;const at=typeof time==='number'&&Number.isSafeInteger(time)&&time>0?time:0;if(!at)return;try{if((lastMessageAt[sessionId]||0)>=at)return;const map=readLastMessageMap();map[sessionId]=at;localStorage.setItem(LAST_MESSAGE_KEY,JSON.stringify(pruneLastMessageMap(map)))}catch{}finally{lastMessageAt[sessionId]=at}typeof syncRowClock==='function'&&syncRowClock(sessionId)}
function syncRowClock(id){const t=timeFor(sessionSummaries.find(s=>s&&s.sessionId===id));if(!t)return;const el=document.querySelector('.task-row[data-id="'+id+'"] time');if(!el)return;const n=el.firstChild;if(n&&n.nodeType===3&&n.nodeValue!==t)n.nodeValue=n.nodeValue.replace(/.*?(?= ·|$)/,t)}
function botRowClock(row){if(!row||!Array.isArray(row.partSessionIds)||!row.partSessionIds.length)return null;if(row.botClockKnown!==true)return null;const at=Number(row.botLastMessageAt);return Number.isFinite(at)&&at>0?at:null}
function lastMessageAtOf(summary){const clock=typeof botRowClock==='function'?botRowClock(summary):null;if(clock!==null)return clock;const id=summary&&summary.sessionId;if(!id)return 0;const map=typeof lastMessageAt==='object'&&lastMessageAt?lastMessageAt:{};const at=map[id];return typeof at==='number'&&Number.isSafeInteger(at)&&at>0?at:0}
// One clock drives both the sort and the stamp. Sorting on updatedAt while
// stamping last-message times put a row older than the one under it at the top.
function sortAtOf(s){if(!s)return 0;const clock=typeof botRowClock==='function'?botRowClock(s):null,d=Number(s.descendantUpdatedAt)||0;return clock!==null?Math.max(clock,d):Math.max(lastMessageAtOf(s),d,Number(s.updatedAt)||0)}
// 行的水印戳：projections.asOfSeq 每条事件前进，宿主 updatedAt 不随 Bot 回复前进。
// 没有投影水印时必须退回 updatedAt——否则占位行每帧都判「没盖过章」，补拉闸永不关闭。
function rowStampOf(row){const n=Number(row&&row.projections&&row.projections.asOfSeq);if(Number.isSafeInteger(n)&&n>0)return n;const u=Number(row&&row.updatedAt);return Number.isSafeInteger(u)&&u>0?u:0}
function pinRank(s){if(!s)return 0;return Array.isArray(pinnedSessionIds)&&pinnedSessionIds.includes(s.sessionId)?1:0}
// 首屏默认可见行数＝置顶＋24h 内更新（RECENT_WINDOW_MS），至少一行。抽成函数是因为
// 它同时是「补拉范围」的唯一口径（用户 2026-10-21 m02339：拉取只停在主页显示的那些会话），
// 两处各算一遍迟早漂移。
${bootRangeCap.toString()}
${bootStepsMarkup.toString()}
// Which bubble's clock the row inherits: the LAST one that is finished. A bubble
// still streaming has no settled clock of its own yet — the live tail would
// otherwise stamp the row with a time the reader cannot see on any message.
function lastMessageTimeOf(messages){if(!Array.isArray(messages))return 0;for(let i=messages.length-1;i>=0;i--){const message=messages[i];if(!message||message.streaming)continue;const at=message.messageTime;if(typeof at==='number'&&Number.isSafeInteger(at)&&at>0)return at}return 0}
// Landing row tails (card 2026-10-14-feature-pocket-手机八问收敛 T5; user
// m00001④「每个非折叠的会话至少把最后几条消息显示出来」+ m00047「显示谁拉谁、
// 只拉有变化的」; 2026-10-14 m02164① 改判：**预取不显示**——主页行不渲染尾文本，
// 只在登录/渲染后把窗口内会话的尾消息拉进缓存，供点开会话时首屏直接有最后几条）。
// 用户原话：「我要你做的是，在登录的时候，把时间限制以内的会话，每个会话的对话消息
// 提前加载几条，而不是让你显示到主页上」。缓存命中在 openSession 首屏使用；
// 主页行只有标题、时钟与状态点，不再多一行消息文本。
// 2026-10-15 m01005 再改判：这一包不是「一行摘要」，是**单独的预载包**——旧代码在
// tailCache.set 只留 {text,time}、把记录当场丢掉，所以点进去仍要等一次全量加载
// （m00925「为什么点进会话不是秒开」）。现在整包留记录，openSession 先画它。
const TAIL_TEXT_LIMIT=160;
// 预载包的条数上限。R13：一屏装几条改由端上用首屏同一套渲染函数真实排版量出来
// （measurePocketRows），桥侧只留两道硬上限防爆：TAIL_MAX_RECORDS=40 条 /
// TAIL_MAX_BYTES=24,576 B。这里保留同名同值作为第二道保险（构建期插值成纯数字，
// 资产正则可核对，见 test/tail-ceilings.test.js）。
const TAIL_PACK_MAX=${TAIL_MAX_RECORDS};
// 预载包现在装的是完整记录（一条 assistant/message 可能带工具输出与子代理转录），
// 所以 tailCache 自己也要有上限（用户 m00002② 红线：「不能造成非常大的净加载量」）。
// 按插入顺序驱逐最旧的包；包一走，它的 armed/ready 水位（以及同代终态/失败计数）一起清掉，
// 下一次候选循环才能为这一行重新发包——只删包不撤水位就是 M-2 的永不重拉僵尸。
// 覆盖集里的行例外：那是本 boot 真预载、闸必须等它收敛的那一批，赶走就永远凑不齐（M-1 同族）。
const TAIL_CACHE_MAX=128;
// 失败重试封顶：失败不再盖戳（见 requestVisibleTails），而主页每 60s 重画一次，一个永远
// 失败的会话会变成每分钟一次的翻页长跑；故失败另记计数，到 TAIL_RETRY_MAX 停手，
// updatedAt 一变即清零重来。
const TAIL_RETRY_MAX=3;
// （本次同步闸修复第 2 波 / Major-1）终态标记，按行戳键控：桥对「这行没有可取的尾巴」的
// 确定性答复（no-cursor／subagent／unknown）与「取不到就到此为止」的有界放弃（page-failed
// 到 TAIL_RETRY_MAX）都记在这里。它**不**往 tailCache 塞空包——poolHit 与 paintInstantSession
// 把「有包」当真去画，塞空壳就是画空屏——只在 visibleRowsReady 里豁免这一行。
const tailCache=new Map(),tailArmedAt={},tailReadyAt={},tailDom={},tailPending=new Set(),tailFailed={},tailSettled={};
let tGate=false,tHold=false,tNet=false,tSeq=0,lr=-1,bwp=false,landingHealDone=false,measuredTotal=-1,measuredNeed=-1;
const tJobs=new Set(),tTerm=e=>e==='no-cursor'||e==='subagent'||e==='unknown';
function tMode(on){tGate=on;if(!on)tHold=tNet=false}
function tHoldOn(){if(tGate)tHold=true}
function tReset(){tNet=tHold=false;for(const k in tailFailed)delete tailFailed[k]}
function tFail(id,err){const s=sessionSummaries.find(r=>r&&r.sessionId===id),st=rowStampOf(s);if(!(st>0))return;const p=tailFailed[id],c=p&&p.stamp===st?p.count+1:1;tailFailed[id]={stamp:st,count:c};if(err&&(err.transport||err.disconnected))tNet=true;if(c>=TAIL_RETRY_MAX)tHoldOn()}
function tFresh(id,st){const c=tailCache.get(id),r=sessionSummaries.find(x=>x&&x.sessionId===id);return tailArmedAt[id]===st&&c&&c.filled&&tailReadyAt[id]===st&&!(r&&c.at>0&&c.at<(r.updatedAt||0))?c:null}
// 可参与尾巴同步的真实行：必须有行戳，且不是 titleRowsOnScreen 为收窄读保留的 noTitle 占位，也不是合成幽灵行。
// tStat / bootVisibleIds / requestVisibleTails 三处共用这一条判据：没有行戳的行既不算可见待同步，也不发尾巴请求。
function tCan(s){return s&&!s.noTitle&&!s.missingSummary&&rowStampOf(s)>0}
function tStat(){const o={v:0,f:0,e:0,m:0,x:0,tunnel:false,bot:{v:0,f:0,e:0,m:0},ws:{v:0,f:0,e:0,m:0}};for(const bot of[false,true]){const a=bot?o.bot:o.ws,seen=new Set();for(const s of titleRowsOnScreen(bot)){const id=s&&s.sessionId;if(!id||seen.has(id)||!bot&&noSyncIds.has(id)||!tCan(s))continue;seen.add(id);a.v++;o.v++;const st=rowStampOf(s),q=tailFailed[id];if(tFresh(id,st)){a.f++;o.f++}else if(tailSettled[id]===st){a.e++;o.e++}else{a.m++;o.m++;if(q&&q.stamp===st&&q.count>=TAIL_RETRY_MAX)o.x++}}}o.tunnel=connectionMode==='tunnel'&&tNet;return o}
function tSyncNow(){const s=tStat();const listed=(lr>0||lr>=0&&!s.v)&&!bwp&&!bootListPartial&&!tListDeferred&&!ovPendIds.some(id=>!sessionSummaries.some(x=>x&&x.sessionId===id));return{s,listed,all:listed&&!s.m&&!tHold}}
function visibleRowsReady(){return tSyncNow().all}
// 两行同步页的账本（2026-12-30 起行1 报 K/N）：名单落地时冻结快照会话 id（tIds），K=快照里 bootLatestReady
// 数、只增，N 整趟不变（重试也不动）；行2 的 X=latestKeys 之和、只增、定稿冻结。放行门不读这些数。
const tS={on:false,row1Done:false,row2Done:false,latestN:0,frozenN:null,settleT:0,confirm:0,tIds:null,tK:0};
let tSyncHook=null,tListDeferred=false,listFull=false;
// 行 2「同步最新消息 → 已同步 X 条消息」：X = 各可见会话 latestKeys 大小之和（首次到达并入，只增）；
// latestKeys 的键来自 messageKeys()，流式→最终、跨页同一 step 共用同一身份，不重复计数。
let latestKeys=new Map();
// 把一份最新批里的消息行键并入 latestKeys（只增、幂等）。缓存水合、已有新鲜尾巴、absorbTail 都走这一处。
function seedLatestKeys(id,pack){if(typeof messageKeys!=='function'||typeof latestKeys==='undefined'||!latestKeys||typeof latestKeys.get!=='function'||!Array.isArray(pack))return;let ks=null;try{ks=messageKeys(id,pack)}catch(e){}if(!ks||typeof ks[Symbol.iterator]!=='function')return;let set=latestKeys.get(id);if(!set){set=new Set();latestKeys.set(id,set)}for(const k of ks)set.add(k)}
// 参与自动同步的可见行：与 tStat/requestVisibleTails 同一套过滤——BOT 与非 BOT 的屏上可见行按 id
// 去重；非 BOT 跳过 noSyncIds（BOT 行不按 noSyncIds 排除）；只取 rowStampOf>0 的行。
function bootVisibleIds(){const ids=[],seen=new Set();const add=bot=>{if(typeof titleRowsOnScreen!=='function')return;for(const s of titleRowsOnScreen(bot)){const id=s&&s.sessionId;if(!id||seen.has(id)||!tCan(s))continue;if(!bot&&noSyncIds.has(id))continue;seen.add(id);ids.push(id)}};add(false);add(true);return ids}
// 行 2 判据是纯函数：st>0 且（新鲜尾巴 tFresh 非空，不要求 full；或 tailSettled 同盖行戳）。
function bootLatestReady(id){const s=sessionSummaries.find(r=>r&&r.sessionId===id);const st=rowStampOf(s);if(!(st>0))return false;return !!tFresh(id,st)||tailSettled[id]===st}
function bootLatestN(ids){let n=0;for(const id of ids){const set=latestKeys.get(id);if(set)n+=set.size}return n}
function bootReceived(n){return String((typeof L!=='undefined'&&L.receivedN)||'{n}').replace('{n}',String(n))}
function bootKn(k,n){return ((typeof L!=='undefined'&&L.receivedKn)||'').replace('{k}',k).replace('{n}',n)}
function bootRows(ov,k,n,x,on,done){const r=ov.querySelectorAll?ov.querySelectorAll('.boot-step'):[];for(const i of[0,1])if(r[i]){const e=r[i],q=e.querySelector('.boot-tail'),c=e.classList,v=i?on&&!done:!done,t=i?(done||on&&x>0?bootReceived(x):'—'):k<0?'—':bootKn(done?n:k,n);c.toggle('is-active',v);c.toggle('is-done',done);q&&q.textContent!==t&&(q.textContent=t)}}
function tSay(blk){
  if(!tS.on)return;
  const ov=$('bootOverlay');if(!ov)return;
  const now=tSyncNow();
  tS.row1Done=now.listed&&!(tS.hold1>0);if(tS.hold1>0)tS.hold1=0;
  if(tS.row2Done&&!now.all){tS.row2Done=false;tS.frozenN=null;tS.confirm=0;if(tS.settleT){clearTimeout(tS.settleT);tS.settleT=0}}
  if(!tS.row2Done){if(now.all){if(!tS.settleT)tS.settleT=setTimeout(()=>{tS.settleT=0;tS.confirm=1;tSay()},350)}else{tS.confirm=0;if(tS.settleT){clearTimeout(tS.settleT);tS.settleT=0}}}
  const ids=typeof bootVisibleIds==='function'?bootVisibleIds():[];
  if(typeof seedLatestKeys==='function')for(const id of ids){const st=rowStampOf(sessionSummaries.find(r=>r&&r.sessionId===id)),c=st>0?tFresh(id,st):null;if(c&&Array.isArray(c.pack))seedLatestKeys(id,c.pack)}
  if(tS.tIds||tS.row1Done)tS.tK=Math.max(tS.tK,(tS.tIds=tS.tIds||ids).filter(bootLatestReady).length)
  const n=typeof bootLatestN==='function'?bootLatestN(ids):0,N=(tS.tIds||[]).length;
  if(!tS.row2Done&&tS.confirm&&now.all){tS.confirm=0;tS.row2Done=true;tS.frozenN=n}
  tS.latestN=tS.frozenN!=null?tS.frozenN:n;
  bootRows(ov,tS.row1Done?tS.tK:-1,N,tS.latestN,tS.row1Done,tS.row2Done)
  if(typeof tSyncHook==='function')tSyncHook();
}
const tIdle=()=>tJobs.size?Promise.all([...tJobs]).then(tIdle):Promise.resolve();
const TAIL_BASE_KEY='dsh_pocket_tail_base';
const TAIL_BASE_MAX=12;
// 热重载恢复的是与 absorbTail 落包同一份事实：条目 filled、带 lmAt（存的就是 lastAt），
// armed 与 ready 同盖一个水位——水位 u 即服务端 throughSeq，等于行戳就是这包正好覆盖这一
// 行戳，故置 ready 是同一事实的补齐，不是放宽判据（存储时间与行上时间不一致仍会被重拉）。
function loadTailBase(){try{const raw=localStorage.getItem(TAIL_BASE_KEY);if(!raw)return;const parsed=JSON.parse(raw);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return;for(const[id,e]of Object.entries(parsed)){if(!e||typeof e!=='object'||!Array.isArray(e.pack)||typeof e.text!=='string'||typeof e.time!=='number')continue;const pack=tailPack(e.pack),armed=typeof e.u==='number'?e.u:0;tailCache.set(id,{text:e.text,time:e.time,pack,filled:true,lmAt:e.time,at:e.time});tailArmedAt[id]=armed;tailReadyAt[id]=armed;if(typeof seedLatestKeys==='function')seedLatestKeys(id,pack)}}catch{}}
function tailBaseHas(id){try{const raw=localStorage.getItem(TAIL_BASE_KEY);if(!raw)return false;const parsed=JSON.parse(raw);return !!(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&parsed[id]&&Array.isArray(parsed[id].pack))}catch{return false}}
function saveTailBase(id,entry){try{const raw=localStorage.getItem(TAIL_BASE_KEY);const parsed=raw?JSON.parse(raw):{};const base=parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};delete base[id];base[id]={text:entry.text,time:entry.time,pack:entry.pack,filled:true,u:entry.u||0};const keys=Object.keys(base);if(keys.length>TAIL_BASE_MAX){for(const old of keys){if(Object.keys(base).length<=TAIL_BASE_MAX)break;delete base[old]}}localStorage.setItem(TAIL_BASE_KEY,JSON.stringify(base))}catch{}}
loadTailBase();
// Row tail line — the declared reader of {@link TAIL_TEXT_LIMIT} (kept as the transcript's tail extractor API).
function extractTail(events){const empty={text:'',time:0};if(!Array.isArray(events))return empty;let text='',time=0;for(const entry of events){const e=entry&&(entry.event||entry),d=(e&&e.data)||{},t=String((e&&e.type)||'').toLowerCase();if(t!=='user/message'&&t!=='assistant/message')continue;if(t==='user/message'&&!(d.message&&d.message.source&&d.message.source.kind==='user'))continue;const blocks=contentBlocks(d.message&&d.message.content);const line=blocks.filter(b=>b&&b.kind==='text').map(b=>String(b.text||'')).join(' ').replace(/\\s+/g,' ').trim();if(!line)continue;text=line.length>TAIL_TEXT_LIMIT?line.slice(0,TAIL_TEXT_LIMIT)+'…':line;const at=e&&e.time;time=typeof at==='number'&&Number.isSafeInteger(at)&&at>0?at:0}if(!text)return empty;return{text,time}}
// 预载包本身（m01005①）：按 seq 从旧到新排，从最新那条往回取到 TAIL_PACK_MAX 为止，
// 更老的不要。无 seq 的记录留尾部（桥发的 session/events 记录一律带 seq，防御用）。
// 正常载荷由桥侧按屏裁好，这里只兜住「桥发多了」这一种异常。
function tailPack(events){if(!Array.isArray(events))return[];const rows=[];for(let i=0;i<events.length;i+=1)rows.push({entry:events[i],index:i,seq:eventSeq(events[i])});const keyed=rows.filter(row=>row.seq>=0);keyed.sort((a,b)=>a.seq-b.seq||a.index-b.index);const ordered=keyed.concat(rows.filter(row=>row.seq<0));return ordered.slice(Math.max(0,ordered.length-TAIL_PACK_MAX)).map(row=>row.entry)}
// 这里落地的包同样算「已填」（filled 的语义＝这一行的 tail 答案已到手，含空页答案）：
// 冷启动文档自带 tails 的可见行被 tailArmedAt 挡住不再重拉，不置就永远写不出「已就绪」。
// 2026-12-25 真机回归：不带 seq 的吸收（往旧处加深同一个包）水位沿用已盖的 tailArmedAt；
// 若改由事件 seq 重算，armed 会掉出 rowStampOf(asOfSeq) 的序号空间，fresh 判据（tFresh/entry tl）失配把行打回补取循环。
function absorbTail(id,hit){if(!hit||hit.error)return;const prev=tailCache.get(id),pf=prev?.full;let pack,extracted;if(Array.isArray(hit.delta)&&hit.base&&typeof hit.base==='object'){const local=tailCache.get(id);if(!(local&&Array.isArray(local.pack)&&local.pack.length)){if(tailBaseHas(id)){delete tailArmedAt[id];return}return}pack=tailPack(local.pack.concat(hit.delta))}else{pack=tailPack(hit.events)}pack=trimTo(pack);extracted=extractTail(pack);extracted.pack=pack;extracted.filled=true;tailCache.set(id,extracted);
// 无 asOfSeq 的行，水位是 updatedAt；尾巴的 seq 是序号，不能直接盖成水位。
const r=sessionSummaries.find(x=>x.sessionId===id),tm=r&&!(r.projections?.asOfSeq>0)&&r.updatedAt>0,dom=tm?0:1;
let stamp=tm?r.updatedAt:hit.seq;
if(!Number.isSafeInteger(stamp)||stamp<=0)stamp=(dom?hit.base&&hit.base.s:0)||(tailDom[id]===dom?tailArmedAt[id]:0);
if(!Number.isSafeInteger(stamp)||stamp<=0){let best=-1;for(const ev of pack){const q=eventSeq(ev);if(q>best)best=q}stamp=best>0?best:0}if(tailDom[id]===dom&&stamp<tailArmedAt[id]){if(prev)tailCache.set(id,prev);return 0}tailArmedAt[id]=stamp;tailReadyAt[id]=stamp;tailDom[id]=dom;if(!pack.length)extracted.full=stamp;else{const want=prev?.pack||[];const covered=!want.length||want.every((ev)=>pack.some((nv)=>eventSeq(nv)===eventSeq(ev)));if(pf===stamp&&covered)extracted.full=stamp;const pt=prev?.top;if(pt===stamp&&covered)extracted.top=stamp}delete tailFailed[id];delete tailSettled[id];if(tHold&&tGate&&!tStat().x)tHold=false;if(typeof hit.lastMessageAt==='number'&&Number.isFinite(hit.lastMessageAt)&&hit.lastMessageAt>=0&&typeof partClock!=='undefined'&&partClock&&typeof partClock.set==='function')partClock.set(id,{at:hit.lastMessageAt,known:true});const lastAt=Number(hit.lastMessageAt)>0?Number(hit.lastMessageAt):extracted.time;if(lastAt>0)noteSessionMessageAt(id,lastAt);typeof syncRowClock==='function'&&syncRowClock(id);extracted.lmAt=lastAt;extracted.at=Math.min(+hit.updatedAt||0,(lastAt||1/0)+(pack.reduce((m,ev)=>Math.max(m,eventSeq(ev)),-1)>=stamp?1/0:60000))||lastAt;saveTailBase(id,{text:extracted.text,time:lastAt,pack,filled:true,u:tailArmedAt[id]});if(tailCache.size>TAIL_CACHE_MAX){for(const oldest of tailCache.keys()){if(tailCache.size<=TAIL_CACHE_MAX)break;tailCache.delete(oldest);delete tailSettled[oldest];delete tailFailed[oldest];delete tailArmedAt[oldest];delete tailReadyAt[oldest]}}if(typeof seedLatestKeys==='function')seedLatestKeys(id,pack);typeof refreshUnreadBadges==='function'&&refreshUnreadBadges(id);if(typeof chatSyncRows==='function')chatSyncRows();if(typeof tSay==='function'&&tS.on)tSay();return 1}
function applyBootTails(tails){if(!tails||typeof tails!=='object')return;for(const[id,hit]of Object.entries(tails)){if(!hit||hit.error){const e=hit&&hit.error;if(tTerm(e)){const s=sessionSummaries.find(r=>r&&r.sessionId===id),st=rowStampOf(s);if(st>0)tailSettled[id]=st}else tFail(id,e||'page-failed');continue}absorbTail(id,hit)}if(typeof tSay==='function'&&tS.on)tSay()}
function tailHave(ids){const out={};if(!Array.isArray(ids))return out;for(const id of ids){const hit=tailCache.get(id);if(!hit||!Array.isArray(hit.pack)||!hit.pack.length)continue;let max=-1,min=-1;for(const ev of hit.pack){const q=eventSeq(ev);if(q<0)continue;if(max<0||q>max)max=q;if(min<0||q<min)min=q}if(max<0)continue;out[id]={s:max,n:hit.pack.length,f:min<0?max:min,u:tailArmedAt[id]||0}}return out}
// 首屏每行的尾包预取。运行中会话也预取（2026-10-19）：旧版把 running 整个跳过，于是
// 点进正在跑的会话时 tailCache 里没有它的包，paintInstantSession 画不出内容、只剩骨架屏
//「正在加载消息」——用户 m00002「预载一屏消息，或者至少一轮最后一个回复」。运行态不动主页、
// 尾包只是给点进去的那一下用的，故不设限；正在读的那一行仍被 activeSession 挡住。
// 每批 10 个：桥的 collectSessionTails 有 4500ms 总截止（4 路并发，公网一页 465–719ms），
// 一次三十个必有一大半没轮到；现在桥给没轮到的写 {error:'timeout'}，这里按 timeout 回队。
const TAIL_BATCH_MAX=10;
const TAIL_ROUNDS_MAX=6;
const TAIL_REQUEUE_MAX=4;
let tailRound=Promise.resolve();
function requestVisibleTails(host){
  if(activeSession||!host||!host.querySelectorAll||tHold)return tailRound;
  const byId=new Map(sessionSummaries.map(s=>[s.sessionId,s])),ids=[],seen=new Set();
  const scan=(bot,rows)=>{for(const s of rows){const id=s&&s.sessionId;if(!id||seen.has(id)||id===activeSession||tailPending.has(id)||(!bot&&typeof noSyncIds!=='undefined'&&noSyncIds.has(id)))continue;seen.add(id);const row=byId.get(id);if(!tCan(row))continue;const st=rowStampOf(row);if(tailSettled[id]===st)continue;const c=tFresh(id,st);if(c&&(!(Number(c.lmAt||0)>0)||typeof lastMessageAtOf!=='function'||Number(c.lmAt||0)===lastMessageAtOf(row))){continue}const f=tailFailed[id];if(f&&Number(f.stamp||0)===st&&f.count>=TAIL_RETRY_MAX)continue;ids.push(id)}};
  const real=typeof titleRowsOnScreen==='function';if(real){scan(true,titleRowsOnScreen(true));scan(false,titleRowsOnScreen(false))}else scan(false,[...host.querySelectorAll('.task-row[data-id]')].map(r=>({sessionId:r.getAttribute('data-id')})));
  if(!ids.length){if(typeof tSay==='function'&&tS.on)tSay();return tailRound}
  // 这一轮真正要取的行（scan 里已剔除新鲜包、tFresh 命中与到顶终态的行）；tSay 重算两行状态。
  if(typeof tSay==='function'&&tS.on)tSay()
  const stampOf=id=>rowStampOf(byId.get(id)),requeue=new Map();let round=0,inflight=0;
  // 并发上限 2 批（2026-12-26）：每批一次隧道往返 3–6 秒，纯串行会把等待叠成 6 批。
  const p=new Promise(res=>{let done=0;const settle=()=>{if(done)return;done=1;if(typeof tSay==='function'&&tS.on)tSay();res()};const pump=()=>{if(activeSession||tHold)return settle();while(inflight<2&&ids.length&&round<TAIL_ROUNDS_MAX){round++;const batch=ids.splice(0,TAIL_BATCH_MAX);if(!batch.length)break;inflight++;const bst={};for(const id of batch){tailPending.add(id);bst[id]=stampOf(id)}tSeq+=1;rpc('session.tails',{sessions:batch,have:tailHave(batch)},60000).then(v=>{const tails=(v&&v.tails)||{};for(const id of batch){if(bst[id]!==stampOf(id))continue;const hit=tails[id];if(!hit||hit.error){const err=hit&&hit.error;if(tTerm(err)){tailSettled[id]=stampOf(id);continue}if(err==='timeout'){const n=(requeue.get(id)||0)+1;requeue.set(id,n);if(n<=TAIL_REQUEUE_MAX){ids.push(id);continue}}tFail(id,err||'page-failed');continue}absorbTail(id,hit);requeue.delete(id)}},err=>{for(const id of batch)if(bst[id]===stampOf(id))tFail(id,err||'page-failed')}).then(()=>{for(const id of batch)tailPending.delete(id);if(typeof tSay==='function'&&tS.on)tSay();inflight--;pump()})}if(!inflight)settle()};pump()});
  tJobs.add(p);p.then(()=>tJobs.delete(p),()=>tJobs.delete(p));return tailRound=p
}
// 首屏渲染完不必等 60s 列表轮询：主页一画出来就先补一轮（用户 2026-10-21 同一句要求：
// 「进去主页以后再加载」）。done 只保证「首屏那一轮」在渲染之后立即发生，之后的接续轮次
// 由 renderWorkspaces 每次重画时的 requestVisibleTails 接管。
let hw=false;
function requestTailBootRound(host){if(hw||!host)return;hw=true;requestVisibleTails(host)}
// R14-1.3/1.5：一个会话的凑屏循环（端上执行，桥只供页）。取包→折信封→折叠→逐行量高
// →不足一屏且 hasMore 为真就要更早一页（与 fetchOlderPage 同一形状：session.history、
// 30 条/页、beforeSeq 用 R14-1.7 的连续段基准；这里按会话号而不是 activeSession，冷启动
// 卡期间还没有会话被打开）→重复。五条终止条件：满一屏／到记录头／页数到 8（8×30=240
// 条）／这一页没新增（防 polling treadmill）／请求没成功。结果写回 tailCache，点开直接取用。
// One older page for one session: the live transcript's pull-older and the
// chat's ensureTranscriptFilled share it. A negative anchor means nothing loaded
// yet, so pull the head page; otherwise it is the seq this session's own segment
// has to be continued from (R14-1.7).
let tailDefer=[],tailDrainBusy=0;
// 点入期间让隧道给当前首屏：跨会话的 session.history 全经 olderPage，点入到当前会话首屏
// 满屏（screenFull 或 tailTopProven，与判据 2 同一口径）之间只入队不发；满屏后一次只放一个、
// 逐个排空。复用 activeSession 与既有满屏判据，不另造会话活跃态。
function tailHold(){if(!activeSession)return false;const id=activeSession;return!(screenFull(visibleMessages(windowEvents()))||tailTopProven(id,rowStampOf(sessionSummaries.find(r=>r?.sessionId===id)||{})))}
function tailDrain(){if(tailDrainBusy||!tailDefer.length)return;tailDrainBusy=1;const j=tailHold()?null:tailDefer.shift();if(!j)return void(tailDrainBusy=0);j[0]().then(j[1],j[2]).then(()=>{tailDrainBusy=0;tailDrain()})}
function olderPage(id,anchor,bypass){if(!bypass&&activeSession&&id!==activeSession&&typeof tailDrain==='function'){let ok,no,p=new Promise((a,b)=>{ok=a;no=b});tailDefer.push([()=>olderPage(id,anchor,1),ok,no]);tailDrain();return p}return rpc('session.history',{sessionId:id,maxMessages:30,...(anchor<0?{}:{beforeSeq:anchor}),...(subagentView?{subagent:subagentView}:{})})}

// 点入会话页的下一页预取（2026-12-25）：首帧尾巴包画完、screenFull 还没成立时，在
// requestAnimationFrame 之后发一次同源续页（同一 sessionId 的 session.history），请求本身不等它，
// 首帧渲染不被挡住。结果先落内存 npCache，不立刻入列表；到达后三个条件全过才落屏：还在这一页、
// 仍未满屏、读者没滚动（scrollTop 与发请求时同一个值）——否则整页丢弃。落屏走既有 messages 列表
// （olderEvents），不新开层；滚动锁交给 paintMessages 既有的高差补偿（prevTop+(scrollHeight-prevHeight)），
// 视口不动（PRODUCT 第 3 条）；这里不另写 scrollTop，出货页的补偿写点仍是既有那 14 处。
// 一次打开只预取一页（npApex），不预取第三页；满屏即停（PRODUCT 第 4 条：要什么拿什么，按屏补）。
let npS=null,npSeq=0,npArmed=null,npCache=null,npApex=0;
function primeNextPage(id,box){
  if(!id)return null;
  if(npS!==id){npS=id;npSeq+=1;npArmed=null;npCache=null;npApex=0}
  if(npArmed)return null;
  const gen=npSeq;
  const fire=()=>{
    if(gen!==npSeq||activeSession!==id)return;
    if(npApex>=1)return;
    const b=box||$('messages');
    if(!b)return;
    if(screenFull(visibleMessages(windowEvents())))return;
    const anchor=qk(windowEvents());
    const armed={id:id,gen:gen,anchor:anchor,top:Number(b.scrollTop)||0,promise:null};
    npArmed=armed;
    npApex+=1;
    let p;
    try{p=olderPage(id,anchor)}catch(e){if(npArmed===armed)npArmed=null;return}
    armed.promise=p;
    Promise.resolve(p).then(value=>{if(gen!==npSeq||npArmed!==armed)return;npCache={id:id,gen:gen,anchor:anchor,top:armed.top,value:value};applyPrimedPage()},()=>{if(npArmed===armed)npArmed=null});
  };
  requestAnimationFrame(()=>{try{fire()}catch(e){}});
  return true
}
function applyPrimedPage(){
  const hit=npCache;
  if(!hit)return false;
  npCache=null;
  npArmed=null;
  if(hit.gen!==npSeq||activeSession!==hit.id)return false;
  const box=$('messages');
  if(!box)return false;
  if(screenFull(visibleMessages(windowEvents())))return false;
  if(!(Number(box.scrollTop)===Number(hit.top)))return false;
  const value=hit.value,records=Array.isArray(value&&value.events)?value.events:[];
  if(!records.length)return false;
  olderEvents=mergeEntries(records.concat(olderEvents));
  olderHasMore=value.hasMore===true;
  skipAnchorOnce=true;
  paintMessages(box,messagesWithOptimistic(visibleMessages(windowEvents())),{sticky:false,sideEffects:true});
  if(typeof readTranscriptAnchor==='function')transcriptAnchor=readTranscriptAnchor(box);
  return true
}
// The desktop's「未分组」heading (host group.ungrouped): sessions of no workspace
// at all. The page works the bucket out itself — the catalogue is already in hand
// and so are the cards' memberships — because shipping the ids instead would put
// another 1,075 of them (43 KB, measured on the live document) into every boot.
// What the bridge does have to say is which sessions belong to the workspace it
// hides (hiddenSessionIds): those rows look exactly like unclaimed ones here, and
// letting them into a card under a new heading would leak the exclusion the user
// asked for. Archived rows stay out, as they do on the desktop.
// 桥侧说「有被屏蔽的工作区，但成员还没解析出来」（字段在、集合空）时，整个桶不画：
// 那些行与真正无归属的行长得一模一样，画出来等于把用户关掉的那扇门又打开。
// 这是 Truth-Guard 2026-10-28 12:1x 抓出的 fail-open 窗口——hiddenSessionIds 只在
// 集合非空时才下发，于是「没有屏蔽工作区」与「有屏蔽、但成员未知」在页面这一侧不可分。
function ungroupedCards(){
  // 2026-12-14：桶由桥侧算好随 workspace.list 回包下发（ungroupedSessionIds）——0 条是有效读数
  // （不画卡），不是「未知」。名单（archived/hidden 全量 id 表）已不再上线，页面不再自己推导归属。
  // 桶缺席（旧桥/旧页面形状）才回退旧推导路径；hiddenWsListed 时整个桶不画（Truth-Guard 2026-10-28：
  // 屏蔽工作区的行与真无归属的行长得一样，画出来等于把用户关掉的那扇门又打开）。
  // 归属计算仍收在「unclaimedSessionIds」一处：桥侧 pageWarmSummary 读同一个函数。
  const ids=Array.isArray(serverUngroupedIds)?serverUngroupedIds:(hiddenWsListed?null:unclaimedSessionIds(sessionSummaries,workspaces,[],archivedSessionIds))
  return ids&&ids.length?workspaces.concat([{ungrouped:true,sessionIds:ids,title:L.ungrouped}]):workspaces
}
function renderWorkspaces(){
  const host=$('workspaces')
  // 三张 BOT 前置卡就是这一份列表里的普通条目（botStage 把它们摊进 workspaces，同一模板、
  // 同一交互、同一套展开状态，判据 2/3）；"+" 只对工作区有意义，BOT 卡不画它。
  // 「未分组」照画——它仍是 unclaimedSessionIds 算出的那个桶（桥侧计数读同一个函数）。
  // ④「未分组」整卡落地：桶仍由 ungroupedCards() 算出（桥侧计数读同一函数），
  // 首帧默认折叠（intent §3.1 D2），卡头带会话数量。
  const cards=ungroupedCards()
  if(!cards.length){host.innerHTML='<div class="ws-empty">'+esc(L.noWorkspaces)+'</div>';lr=0;return}const PIN_SVG='<svg'+S13+'<path d="M8 1.8v8.4M4.6 5.6 8 2l3.4 3.6M9.6 7.4 12 12.6M6.4 7.4 4 12.6M3.2 14h9.6" stroke="currentColor" stroke-width="1.4"'+SCLR+'/></svg>';const openedAt=typeof readOpenedMap==='function'?readOpenedMap():{};const byId=new Map(sessionSummaries.map(s=>[s.sessionId,s]));const html=cards.map(w=>{const tasks=cardTasks(w,byId);const flags=wsFlagsOf(tasks,openedAt,activeSession),sb=wsFlagHtml(flags);const latest=flags.length?null:wsGlyphOf(tasks);const vq=String(w.workspaceId??'');const expanded=expandedWsIds.has(vq);
// Default view = EVERY row touched inside RECENT_WINDOW_MS (24h — card
// 2026-10-14-feature-pocket-手机八问收敛, user ruling m00073/m00001③:「至少要
// 把每一个非折叠的会话显示出来」). The old LIST_ROWS_MAX=25 ceiling is retired:
// it hid live conversations behind「更多」for no benefit, and the host-side
// projection whitelist already bounds what one row costs. Floor: one row (the
// newest conversation of an all-old workspace is always visible).「更多」
// (revealedLists) is the way back through the window edge, which the user kept
// on purpose (m00057).
//
// It pages now instead of expanding (user, 2026-10-17:「一次全量有可能真的会卡
// 住，每次加载10条差不多」). Each tap discloses MORE_ROWS at a time, and the
// value stored in revealedLists is the running total disclosed so far. Expanding
// to the whole table in one tap meant building every row of a workspace that may
// hold hundreds, all in one synchronous innerHTML pass on a phone — the very
// stall the window exists to avoid, triggered by the control meant to help.
// sortAtOf, not updatedAt: a session this phone opened 30 minutes ago reads as
// recent even if the host row carries a stale stamp. W=7: sortAtOf now takes
// max(remembered message time, host updatedAt), so a newer server stamp is the
// floor and the row clock never waits for the tail to land.
const lg=bootRangeCap(tasks,Date.now(),new Set(tasks.filter(s=>pinRank(s)===1).map(s=>s.sessionId)));const mv=revealedLists.get(vq)||0;
const hb=w.botSection==='bot'?(w.hiddenBots||[]):[],hs=hb.length&&revealedLists.get(vq+'#hidden')?1:0;const cap=w.botSection?tasks.length:Math.max(lg,mv||0);
const vu=wsHeadTimeAt(tasks),sz=vu>0?formatMessageClock(vu):'';
// Which row's clock the head inherits. NOT tasks[0]: the tasks array is ordered
// pinned first and only then by recency (pinRank(b)-pinRank(a)||sortAtOf(b)-sortAtOf(a)),
// so tasks[0] IS the oldest pinned row whenever a workspace holds one — pin a
// two-day-old conversation and the header clock jumps back two days (user,
// 2026-10-20:「如果我置顶了比如前天的会话，它就会只显示前天的时间」). Pinning is a
// reading-order override, not a statement about when the workspace last spoke,
// so the header takes the newest row by TIME, ignoring the pin. Rows the head
// must not borrow a clock from are already excluded upstream: blank rows are
// filtered out of tasks, and timeFor returns '' for a missing summary.
function wsHeadTimeAt(tasks){let at=0;for(const s of tasks){const stamp=sortAtOf(s);if(stamp>at)at=stamp}return at}
const shown=expanded?tasks.slice(0,cap):[],rest=(w.sessionTotal??tasks.length)-shown.length;return'<article class="ws-card'+(expanded?' expanded':'')+'" data-ws="'+esc(vq)+'"><div class="ws-head"><button class="ws-toggle" data-action="toggle" aria-expanded="'+expanded+'"><span class="ws-chevron"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="m5 3 4.5 4L5 11"'+SW16+''+SCLR+'/></svg></span><span class="ws-name">'+esc(w.title||w.path)+'</span>'+(w.ungrouped?'<span class="ws-last-time">'+esc(w.sessionTotal??tasks.length)+'</span>':(sb?'<span class="ws-flags">'+sb+'</span>':(latest?'<span class="ws-last is-'+latest+'">'+taskGlyph(latest)+'</span>':''))+(sz?'<span class="ws-last-time">'+esc(sz)+'</span>':''))+'</button>'+(w.botSection||w.ungrouped?'':'<button class="ws-new" data-action="new" aria-label="'+esc(L.newChat)+'"><svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3.5V12.5M3.5 8H12.5"'+SW16+' stroke-linecap="round"/></svg></button>')+'</div><div class="ws-body"><div class="task-list">'+((w.botSection||expanded)&&tasks.length===0?(w.botSection?'<div class="ws-empty" data-empty-section="'+esc(w.botSection)+'">'+esc(L.emptySection.replace('{name}',w.title||''))+'</div>':'<div class="ws-empty">'+esc(L.noTasksHint)+'</div>'):shown.map(s=>{const state=taskState(s),own=sessionOwnership({sessionId:s.sessionId,team:teamState,summaries:sessionSummaries}),unread=typeof isSessionUnread==='function'&&isSessionUnread(s,openedAt[s.sessionId]||0,activeSession),pinned=pinRank(s)===1;return'<span class="task-line"><button class="task-row is-'+state+(unread?' is-unread':'')+(pinned?' is-pinned-row':'')+'" data-action="open" data-id="'+esc(s.sessionId)+'" data-bot="'+esc(own.botName||'')+'"'+(s.provisional?' title="'+esc(L.newChat)+'" aria-label="'+esc(L.newChat)+'"':'')+'><span class="task-status">'+taskGlyph(state)+'</span><span class="task-copy"><strong>'+esc(titleFor(s))+'</strong>'+(s.botTag?'<span class="ws-status">'+esc(s.botTag)+'</span>':'')+'<time>'+esc(timeFor(s))+(sessionModelLabel(s)?' · '+esc(sessionModelLabel(s)):'')+'</time></span></button><button class="task-pin'+(pinned?' is-pinned':'')+'" data-action="pin" data-pin="'+esc(s.sessionId)+'" aria-label="'+esc(pinned?L.unpinSession:L.pinSession)+'" aria-pressed="'+pinned+'"'+(pinBusy.has(s.sessionId)?' disabled':'')+'>'+PIN_SVG+'</button></span>'}).join('')+(rest?'<button class="older-row'+(tasks.slice(shown.length).some(s=>typeof isSessionUnread==='function'&&isSessionUnread(s,openedAt[s.sessionId],activeSession))?' is-unread':'')+'" data-action="more">'+esc(L.moreRows.replace('{n}',rest))+'</button>':'')+(hb.length?'<button class="older-row" data-action="hidden" data-hidden-toggle="1">'+esc((hs?L.hiddenBotsHide:L.hiddenBots).replace('{n}',String(hb.length)))+'</button>'+(hs?hb.map(b=>'<button class="task-row" data-action="open" data-id="'+esc(b.sessionId)+'">'+esc(b.name||b.sessionId)+'</button>').join(''):''):''))+'</div></div></article>'}).join('');lr=(html.match(/class="task-row/g)||[]).length;if(host.innerHTML!==html)host.innerHTML=html;requestTailBootRound(host);requestVisibleTails(host);if(tS.on)tSay()}
// 冷开自愈（first frame 的 hit=none + rows=0 那条）：载荷里明明有行、屏上一行都没画出来时，
// 重放同一份 boot 数据再画一遍；画出来就不再干等一张卡，门也能接着判各行。
function ensureLandingRows(){
  if(lr>0||listFull||landingHealDone)return false;
  const host=$('workspaces');
  if(host&&host.querySelector&&host.querySelector('.task-row'))return false;
  let boot=null;
  try{boot=window.__POCKET_BOOT__||null}catch(e){}
  if(!boot)try{boot=JSON.parse(sessionStorage.getItem('${POCKET_BOOT_KEY}')||'null')}catch(e){}
  if(!boot)try{boot=JSON.parse(sessionStorage.getItem('dsh_pocket_boot_cache')||'null')}catch(e){}
  if(!boot||!boot.sess||!Array.isArray(boot.sess.items)||!boot.sess.items.length)return false;
  landingHealDone=true;
  try{applyBootData(boot)}catch(e){return false}
  renderWorkspaces();
  const rows=host&&host.querySelectorAll?host.querySelectorAll('.task-row').length:0;
  try{navigator.sendBeacon('/__diag',JSON.stringify({tag:'bootRows',detail:'rows='+rows+' heal=1'}))}catch(e){}
  return rows>0
}
// Same markup, no repaint: innerHTML always rebuilds the nodes even when the
// string is identical, and the landing re-renders on every return and every
// background poll — repainting an unchanged list would fling the scroll to the
// top for no visible reason.
// Row clocks are the same absolute 24h formatMessageClock the transcript uses
// (user, 2026-10-13: fold bar + red-dot rows unified to 24h — no "x hours ago").
// No special "just now" for a running session: a row whose updatedAt ticks with
// each turn simply keeps rolling forward like any other clock.
function timeFor(s){if(!s)return'';if(s.missingSummary)return'';const at=sortAtOf(s);return at>0?formatMessageClock(at):''}
// "+" opens a DRAFT, it does not create a session. Creating one on the tap is
// what left an untitled row nobody could get rid of: tap "+", never type a
// message, walk back — and a real session sat on the Host regardless. A draft
// costs nothing; ensureSession() mints the session at the first real action.
let draftWorkspaceId=null,draftEnsurePromise=null;
// 草稿未定项缓冲（2026-10-15 幽灵会话）：草稿态调设置绝不建会话。旧写法 openSessionSettings
// 无条件 ensureSession()——只改设置就返回的草稿会在宿主盘上落一个零消息的空会话（实证
// session-10f1f2b6-…：只有 permission/preset 与 command/done，主页留一个「未命名对话」），
// 而宿主没有删会话的接口。选择先进缓冲，物化时由 applyDraftPending 一次性补发。
let draftPending=null;
function draftPendingEnsure(){if(!draftPending)draftPending={preset:null,model:null,permission:null};return draftPending}
function draftPendingDrop(){draftPending=null}
function draftAgentPreset(){const base=agentPresetOf(streamProjections);return !activeSession&&draftPending&&draftPending.preset?draftPending.preset:(base===undefined?null:base)}
// 缓冲只代表草稿：会话已打开时它必须让位给该会话自己的选择（否则草稿里选过的模型会盖住
// 运行中会话的面板——用户报障「切换模型好像不行」）。会话态读 sessionSelection（单一事实
// 源），streamProjections 只是投影还没落上选择时的最后退路。
function draftModelSelection(){if(!activeSession&&draftPending&&draftPending.model)return{...draftPending.model};return sessionSelection??modelSelectionOf(streamProjections)}
// 默认模型那一格（2026-10-25 用户 m00001：「初始对话默认的模型点开是个横杠」）。草稿没有
// 会话投影，draftModelSelection() 的两路都是空，于是 modelEntryOf 查不到目录项、fieldText
// 只拿到空 → 画横杠。目录（宿主全局）里的 default 就是这道缺口的答案；再退一步取目录第一项，
// 目录里一个模型都没有时仍然返回 null，让面板说「当前没有可选模型」而不是编一个名字。
function draftDefaultSelection(){if(activeSession)return null;const provider=modelCatalog?.default?.provider||modelCatalog?.groups?.[0]?.id||'',model=modelCatalog?.default?.model||modelCatalog?.groups?.[0]?.models?.[0]?.id||'';return provider&&model?{provider,model}:null}
// 与 runCommandLine 同一条 command.execute 路（宿主返回 {kind,text} 裁决），区别只在
// 落点是草稿：权限只能这么设——宿主没有独立的 setPermission RPC（见 renderPlusPermission）。
// 草稿态选权限预设：只进缓冲，不下发。宿主 command.execute 要 agentId，草稿没有会话，
// 用空串既可能命中错的 agent、也可能报错；而真正要落到会话上得等物化之后。所以草稿里
// 这一步就是「记下用户选了什么」，由 applyDraftPending 在会话生成时统一补发。
function draftSetPermission(name){if(!name)return;draftPendingEnsure().permission=name;showToast(L.settingsPending)}
// 草稿态没有会话可下发的三项先记在缓冲里（权限走 command.execute，见上）。缺会话时
// 由物化路径统一 flush：见 ensureSession 里 applyDraftPending 的调用。
function draftSetPreset(next){if(!next||next===draftAgentPreset())return;draftPendingEnsure().preset=next;renderSessionSettings();showToast(L.settingsPending)}
function draftSetModel(entry){const provider=entry?.group?.id,model=entry?.model?.id;if(!provider||!model)return;draftPendingEnsure().model={provider,model};renderSessionSettings();showToast(L.settingsPending)}
async function applyDraftPending(sessionId){const pending=draftPending;if(!pending||!sessionId)return;try{if(pending.preset){try{await rpc('agentPreset.select',{sessionId,agentPreset:pending.preset})}catch(e){showError('chatError',e)}}if(pending.model){try{await rpc('session.selectModel',{sessionId,...pending.model})}catch(e){showError('chatError',e)}}if(pending.permission){try{const handed=await rpc('command.execute',{sessionId,line:'/permission '+pending.permission});const result=handed&&handed.result;if(result&&result.kind==='error')showError('chatError',new Error(String(result.text||L.commandFailed)))}catch(e){showError('chatError',e)}}}finally{draftPendingDrop()}}
// 新建对话先把模型目录读起来（2026-10-25 用户 m00001）：草稿没有会话投影可回落，目录一旦
// 为空或过期，设置面板里「模型」那一格就是横杠。这里静默读一次（不建会话、不画错、不打
// toast）——桥侧有 30s 缓存且自己有兜底，失败最坏也只是回到原来的横杠，且用户点开面板时
// refreshSessionSettings 还会再读一遍。目录跨会话保留，所以这一笔通常只付一次。
// 30s 与桥侧 MODEL_CATALOG_TTL_MS 同源：比这更近的一笔桥只会把同一份缓存再答一次。
function ensureDraftModelCatalog(){if(modelCatalog&&modelCatalog.groups?.length&&Date.now()-modelCatalogAt<DRAFT_CATALOG_TTL_MS)return;refreshSessionSettings(null).catch(()=>{})}
// 面板打开那一下再兜一层：目录为空或已过 TTL 就前台重读（同一条静默路径，不建会话）。
// 两次读之间只差「谁来触发」，所以共用一个谓词；判据不成立时不发请求——活跃会话那条
// 路径本来就是每次打开都读（refreshSessionSettings(sessionId)），此处不改它。
function refreshDraftCatalog(){if(activeSession)return;if(modelCatalog&&modelCatalog.groups?.length&&Date.now()-modelCatalogAt<DRAFT_CATALOG_TTL_MS)return;void refreshSessionSettings(null)}
function startDraftChat(workspaceId){if(draftWorkspaceId)return;if(!workspaces.some(w=>w.workspaceId===workspaceId))return;expandedWsIds.add(workspaceId);if(activeSession)closeSessionStream();resetEarlierParts();stopListPoll();draftWorkspaceId=workspaceId;activeSession=null;sessionBlank=true;followStream=true;lastHistoryKey='';currentPreset=null;draftPendingDrop();closeSessionSettings();resetOptimisticMessages();syncPendingQuestion(null);composerDrafts=[];aj();syncPromptUi();document.body.classList.add('chat-open');$('sessionsView').classList.remove('active');$('chatView').classList.add('active');$('messages').innerHTML='';history.pushState({view:'chat',draft:workspaceId,title:L.newChat},'');ensureDraftModelCatalog()}
// Concurrent first actions (a multi-select upload fanning out, a tap racing a
// send) must share ONE in-flight create. The old draftBusy flag answered every
// follower with null and their work was dropped silently: multi-select kept
// only the first file and left no trace — no draft row, no error, no log.
async function ensureSession(){if(activeSession)return activeSession;const workspaceId=draftWorkspaceId;if(!workspaceId)return null;if(draftEnsurePromise)return draftEnsurePromise;draftEnsurePromise=(async()=>{let created=null;try{created=await rpc('session.create',{workspaceId})}catch(e){showError('chatError',e);return null}finally{draftEnsurePromise=null}if(!created||!created.sessionId)return null;const workspace=workspaces.find(w=>w.workspaceId===workspaceId);if(workspace&&!(workspace.sessionIds||[]).includes(created.sessionId))workspace.sessionIds=[created.sessionId,...(workspace.sessionIds||[])];if(!pendingCreatedSessions.some(item=>item.workspaceId===workspaceId&&item.sessionId===created.sessionId))pendingCreatedSessions.push({workspaceId,sessionId:created.sessionId});if(created.origin!=='subagent'&&!sessionSummaries.some(s=>s.sessionId===created.sessionId))sessionSummaries.push({sessionId:created.sessionId,updatedAt:Date.now(),blank:true,running:false,awaitingQuestion:false,agentPreset:created.agentPreset});draftWorkspaceId=null;activeSession=created.sessionId;
// The session stays blank until the first message is actually sent — send() and
// the durable-history paths flip it. Marking it false here is what locked the agent
// preset the instant a draft opened its settings panel, so a new chat could never be
// given a preset at all (2026-10-14: "那个+里的，可能整个都没有").
followStream=true;await applyDraftPending(created.sessionId);history.replaceState({view:'chat',sessionId:created.sessionId,title:L.untitled},'');openRealtime(created.sessionId);return created.sessionId})();return draftEnsurePromise}
// The handoff boot ships the visible rows with partial=true (bridge builds
// sess that way whenever rows exist), so a partial boot refills once — unless
// the boot object is the stash the PIN card handed off, which is the landing's
// single source of truth and needs no second read. The read carries the list
// fingerprint like every other list read: when nothing changed, the bridge
// answers notModified and the reader stops paying for bytes it already has.
async function fillListFromServer(opts){const reentry=!!(opts&&opts.reentry===true);try{const sessReq=listFingerprint?{fingerprint:listFingerprint}:{};if(reentry)sessReq.reentry=true;const [qv,sessValue,kv]=await Promise.all([rpc('workspace.list',undefined,reentry?RPC_NO_TIMEOUT:undefined),rpc('session.list',sessReq,reentry?RPC_NO_TIMEOUT:undefined),rpc('bot.team',{}).catch(()=>null)]);if(activeSession||draftWorkspaceId)return;const settings=bootSettings;applyBootData({ws:qv,sess:sessValue,settings,team:kv});bootListPartial=false;tListDeferred=false;listFull=true;await pt()}catch(e){if(reentry)throw e}}
// The landing swap used to be a hard cut: the stale snapshot sat there with no
// signal while the re-read travelled the tunnel, then the fresh rows popped in.
// beginListGlow marks user-initiated reads (back-navigation, manual refresh,
// tab return) — the spinner rides the header button and the list dims slightly;
// endListGlow keeps either on for at least 400ms so a fast read does not flash.
// The slow background poll stays fully invisible (it calls with quiet=true).
let fh=null,listGlowAt=0;
function beginListGlow(){if(fh){clearTimeout(fh);fh=null}listGlowAt=Date.now();$('workspaces').classList.add('is-refreshing')}
function endListGlow(){const finish=()=>{fh=null;$('workspaces').classList.remove('is-refreshing')};const wait=Math.max(0,400-(Date.now()-listGlowAt));if(wait<=0)finish();else fh=setTimeout(finish,wait)}
async function refreshList(showFeedback=false){beginListGlow();try{await loadListData();await pt();$('listError').textContent='';bootListPartial=false;if(showFeedback)showToast(L.refreshed);if(bootResettle)bootResettle()}catch(e){if(bootListPartial)showError('listError',{message:L.bootListPartial});else showError('listError',e)}finally{endListGlow()}}
// A tap on the refresh button is the only read the reader is waiting on, so it
// still goes through refreshList's spinner. Everything else that used to call it
// with showFeedback=false (back-navigation, tab return) moved to the quiet resume
// so those reads stay invisible.
// Background refresh for a tab that really was hidden. A tab that never hid —
// the link-opened cold open this page is built for — gets its first visibility
// event the moment it appears, and that one must not open anything.
let tabWasHidden=document.hidden;
let mw=0,resumeInFlight=false;
// A session that was sent to the background while its stream was half-dead comes back to
// a page that keeps reporting the outage it never disproved: a phone page suspended by
// the OS does not fire the transport error that would have re-opened the stream, and the
// stale watchdog deliberately freezes its clock while hidden. Re-arming here gives the
// returning reader a live stream instead of a notice nobody can answer. A stream that is
// still delivering frames is left exactly as it was.
function reopenSessionStream(){if(!activeSession)return;if(streamConnected&&Date.now()-lastStreamFrameAt<=STREAM_STALE_MS)return;closeSessionStream(true);openSessionStream(activeSession)}
// Coming back from the background only refreshes what the reader already chose
// (user 2026-10-12: 「默认点链接就进主页面」). The old auto-jump (hidden for over
// two minutes → straight into some conversation) threw a returning reader into
// a chat they never tapped, which is exactly the surprise this page retired
// everywhere else.
async function resumeOnReturn(quiet,scoped){if(resumeInFlight||activeSession||draftWorkspaceId)return;resumeInFlight=true;if(!quiet)beginListGlow();try{try{await loadListData(scoped)}catch(e){if(!quiet)showError('listError',e);return}await pt();$('listError').textContent='';if(bootResettle)bootResettle()}finally{if(!quiet)endListGlow();resumeInFlight=false}}
// Once the session poll stops (schedulePoll exits on !activeSession) the landing
// had no clock of its own: a row kept its exit-moment state and timestamp until
// the reader happened to switch tabs back. This slow poll re-renders the list
// while it is on screen — it must not touch a chat (guards below) and must not
// flash the error banner on a single missed read (quiet), the manual refresh
// button stays the place where failure is announced.
let listPoll=null;
function stopListPoll(){clearTimeout(listPoll);listPoll=null}
// 主页列表慢轮询（方案B按需恢复）：在会话内（activeSession）或草稿态时彻底停用，
// 避免聊天期间并发 RPC 挤占公网通道和宿主通信；返回主页时由 showSessionList 立即
// 触发 resumeOnReturn(true) 并重新挂上本链。
function startListPoll(){stopListPoll();if(typeof tailDrain==='function')tailDrain();freezeNoSyncNext=true;listPoll=setTimeout(()=>{listPoll=null;if(document.hidden||activeSession||draftWorkspaceId)return;checkConnection();void resumeOnReturn(true,true).finally(startListPoll)},LIST_POLL_MS)}
function showToast(message,ms){$('toast').textContent=message;$('toast').classList.add('show');clearTimeout(showToast.timer);const dwell=typeof ms==='number'?ms:1000;showToast.timer=setTimeout(()=>$('toast').classList.remove('show'),dwell)}
async function togglePin(id){if(!id||pinBusy.has(id))return;pinBusy.add(id);renderWorkspaces();const qm=pinnedSessionIds.includes(id);try{const value=await rpc(qm?'workspace.unpin':'workspace.pin',{sessionId:id});pinnedSessionIds=Array.isArray(value&&value.pinnedSessionIds)?value.pinnedSessionIds.slice():pinnedSessionIds;showToast(qm?L.unpinnedNotice:L.pinnedNotice)}catch(err){showToast(L.pinFailed)}finally{pinBusy.delete(id);renderWorkspaces()}}
// Card 2026-12-06-fix-pocket-listing-titles-on-demand. A row the Host has no
// projection for paints「未命名会话」even when its log holds a title; the bridge
// reads just the logs of the rows this page is about to paint, and these ids are
// that answer's page-side cache. On demand only: nothing is prefetched, and an
// empty string means "asked, there is no title" so a repaint never re-asks.
const sessionTitleCache=new Map();
// A fetched title lands on the row the renderer already holds, in the same field
// the Host's own projection uses — so the paint that follows needs no new lookup
// and titleFor() stays the one place a row's label is decided.
function paintTitle(row,title){if(!row||!title)return;if(!row.projections)row.projections={values:{}};if(!row.projections.values)row.projections.values={};row.projections.values.title=title}
const TITLE_BATCH_MAX=12;
let titleFlight=null;
const TITLE_FETCH_SAFE_CAP_MS=7500;
// 进页读数（只测量）：标题补齐完成时发第二条读段，不做任何裁决。
let b=0;
function eT(r){try{if(eT.d)return;const f=__f;if(!f||titleMissing(r)[0])return;eT.d=1;let n=0,c=0;for(const s of r)if(s&&s.sessionId){const id=s.sessionId,h=tailCache.get(id),st=rowStampOf(s);n++;if(h&&h.filled===true&&(tailArmedAt[id]||0)===st&&(tailReadyAt[id]||0)===st)c++}navigator.sendBeacon('/__diag','entry tl f='+f+' t='+performance.now()+' b='+b+' c='+c+'/'+n)}catch{}}
function titlesWithin(rows){let timer=null;const cap=new Promise(resolve=>{timer=setTimeout(resolve,TITLE_FETCH_SAFE_CAP_MS)});return Promise.race([ensureTitles(rows),cap]).finally(()=>{if(timer)clearTimeout(timer)}).then(()=>{eT(rows)})}const pt=async()=>{await titlesWithin(titleRowsOnScreen());renderWorkspaces()},rt=r=>{if(titleMissing(r).length)void titlesWithin(r).then(renderWorkspaces);else renderWorkspaces()}
function titleMissing(rows){const o=[],v=new Set();for(const s of Array.isArray(rows)?rows:[]){if(!s||typeof s.sessionId!=='string'||v.has(s.sessionId))continue;v.add(s.sessionId);if(s.noTitle)continue;const p=s.projections&&s.projections.values||{};if(p.title||p.sessionTitle||p['session.title'])continue;if(sessionTitleCache.has(s.sessionId)){paintTitle(s,sessionTitleCache.get(s.sessionId));continue}o.push(s);if(o.length>=TITLE_BATCH_MAX)break}return o}
async function ensureTitles(rows){if(titleFlight){await titleFlight;const rest=titleMissing(rows);if(rest.length)return ensureTitles(rest);return}const all=Array.isArray(rows)?rows:[],max=Math.ceil(all.length/TITLE_BATCH_MAX)+2;if(!titleMissing(all).length)return;titleFlight=(async()=>{try{for(let i=0;i<max;i++){const n=titleMissing(all);if(!n.length)break;b+=1;const v=await rpc('session.titles',{items:n.map(s=>{const p=typeof s.cwd==='string'&&s.cwd||globalThis.__pw?.get(s.sessionId);return p?{sessionId:s.sessionId,workspacePath:p}:{sessionId:s.sessionId}})},7000);for(const it of v&&Array.isArray(v.items)?v.items:[]){if(it&&typeof it.sessionId==='string'){const t=typeof it.title==='string'?it.title.trim():'';sessionTitleCache.set(it.sessionId,t);for(const row of sessionSummaries)if(row?.sessionId===it.sessionId)paintTitle(row,t)}}}}catch{}finally{titleFlight=null}})();await titleFlight;renderWorkspaces()}
// The rows renderWorkspaces() paints right now: the same card set, the same
// per-card row projection and the same cap (bootRangeCap / revealedLists) — one
// function, so a row that gets a title and a row that gets painted can never
// disagree about what "visible" means.
function cardTasks(w,byId){return (w.sessionIds||[]).map(id=>{const row=byId.get(id);if(row)return row;const ph={sessionId:id,updatedAt:0,blank:true,missingSummary:true};const c=typeof sessionTitleCache!=='undefined'&&sessionTitleCache.get(id)||'';if(c)ph.projections={values:{title:c}};const o=sessionOwnership({sessionId:id,team:teamState,summaries:sessionSummaries});if(o.botName&&!ph.projections)ph.projections={values:{title:o.botName}};return ph}).filter(s=>w.botSection||!s.blank||s.missingSummary!==true&&blankRowVisible(s,Date.now(),BLANK_ROW_VISIBLE_MS)).sort((a,b)=>pinRank(b)-pinRank(a)||(w.botSection?sortAtOf(b)-sortAtOf(a):Math.max(Number(b.updatedAt)||0,Number(b.descendantUpdatedAt)||0)-Math.max(Number(a.updatedAt)||0,Number(a.descendantUpdatedAt)||0)))}
function titleRowsOnScreen(bot){const byId=new Map(sessionSummaries.map(s=>[s.sessionId,s])),out=[];for(const w of ungroupedCards()){const vq=String(w.workspaceId??'');if(!expandedWsIds.has(vq)||bot!=null&&!!w.botSection!==bot)continue;const tasks=cardTasks(w,byId);const pin=new Set(tasks.filter(s=>pinRank(s)===1).map(s=>s.sessionId));const lg=bootRangeCap(tasks,Date.now(),pin),mv=revealedLists.get(vq)||0;const cap=w.botSection?tasks.length:Math.max(lg,mv||0);for(const s of tasks.slice(0,cap))if(s&&typeof s.sessionId==='string')out.push(s);if(!w.botSection)for(const id of w.sessionIds||[])if(!byId.has(id))out.push({sessionId:id,noTitle:1})}return out}
function titleFor(s){const p=s.projections&&s.projections.values||{};return p.title||p.sessionTitle||p['session.title']||L.untitled}
// Which model a session runs on already reaches the phone inside the row
// projection (modelSelection.next), so the list can say it without a request.
// The catalog is not loaded out here, so the provider/id pair is shown rather
// than the display name — the same form the desktop already prints; a row whose
// selection never arrived renders exactly the clock it always did.
function sessionModelLabel(s){const selection=normalizeSelection(s&&s.projections&&s.projections.values&&s.projections.values.modelSelection&&s.projections.values.modelSelection.next);return selection?fieldText(selection.provider+'/'+selection.model,''):''}
function extractMobileSettings(d){const namespaces=Array.isArray(d?.namespaces)?d.namespaces:[],byNs=new Map(namespaces.map(ns=>[String(ns.ns),ns.value||{}])),conversation=byNs.get('ui-conversation')||{},chat=byNs.get('ui-chat')||{};return{busyEnter:conversation.busyEnter==='steer'?'steer':'queue',performanceUsage:chat.performanceUsage==='compact'?'compact':'detailed'}}
  function applyInheritedSettings(s){if(!s)return false;const next={busyEnter:s.busyEnter==='steer'?'steer':'queue',performanceUsage:s.performanceUsage==='compact'?'compact':'detailed'},changed=next.busyEnter!==busyEnter||next.performanceUsage!==performanceUsage;if(!changed)return false;busyEnter=next.busyEnter;performanceUsage=next.performanceUsage;syncSettingsControls();if(activeSession&&lastDurableMessages.length)paintMessages($('messages'), messagesWithOptimistic(lastDurableMessages), {sticky: false, sideEffects: true});return true}
  function resetOptimisticMessages(){lastDurableMessages=[];optimisticPrompts=[];jr.clear();approvalDone.clear();clearAwaitingTurn();turnRunningSeq=-1;turnRunningClosedSeq=-1;turnRunningClosedAt=0;turnRunningBoundaryAt=0;turnRunningOpen=false;agentRunning=false;currentTodos=[];todoExpanded=false;goalFolded=false;renderTodoDock();currentGoal=null;queuedTurn=[];queueBusy=false;queueEditing=null;queueEditText='';goalBusy=false;goalEditing=false;goalEditText='';stopPending=false;renderGoalBar();renderQueueDock()}
  // The handoff snapshot is the only copy of the window the pairing payload covered, so
  // it is dropped only once the session it describes is the one being left — otherwise
  // the stale object lives on and repaints a conversation from a page that is older than
  // what the phone already holds. Releasing it any earlier (this ran unconditionally at
  // first) throws that window away before paintInstantSession ever sees it, and the
  // bridge has been told by the watermark not to send those records again.
  function closeSessionStream(keepBuffer){if(sessionStream)sessionStream.close();if(streamRenderFrame!==null)cancelAnimationFrame(streamRenderFrame);if(pendingSyncTimer!==null)clearTimeout(pendingSyncTimer);if(projectionsSyncTimer!==null)clearTimeout(projectionsSyncTimer);projectionsSyncTimer=null;clearSkeletonWatchdog();clearStreamStaleWatch();if(!keepBuffer){if(streamDownGraceTimer!==null)clearTimeout(streamDownGraceTimer);streamDownGraceTimer=null}if(typeof stopEventPolling==='function')stopEventPolling();sessionStream=null;tokenStream=null;streamConnected=false;if(!keepBuffer){streamEvents=[];olderEvents=[];olderHasMore=false;olderBusy=false;olderExhausted=false;streamTrimmed=false;streamProjections=null;sessionSelection=null}streamRenderFrame=null;streamNeedsFullPaint=false;streamRevision=0;if(typeof turnOpenState!=='undefined')turnOpenState.clear();turnRunningSeq=-1;turnRunningOpen=false;pendingSyncTimer=null;if(activeSession)streamWatermarks.delete(activeSession)}
  // 已显示的最新的 durable 事件回写尾巴缓存：不再是只读消费 tailCache，返回主页重进首帧就是刚才看到的对话；
  // 仍走 absorbTail 同一落包/盖戳/落盘/行钟路径。at 记本次确认时的行 updatedAt（或消息时间），供 tFresh 拦截旧包。
  function kT(){const r=sessionSummaries.find(x=>x&&x.sessionId===activeSession);if(r&&streamEvents.length)absorbTail(activeSession,{events:streamEvents,seq:rowStampOf(r),updatedAt:r.updatedAt})}
  function applyHistory(value,pending,initial){if(pending!==undefined)syncPendingQuestion(pending);if(streamConnected&&transcriptHasContent()){olderHasMore=olderExhausted?false:olderHasMore||value.hasMore===true}else{
    // Never let an empty page erase a conversation that is already on screen.
    // 2026-10-01: this fallback runs when the live stream has not delivered its
    // first snapshot within ~900ms; it used to assign the fetched events
    // unconditionally, so an empty history page blanked the chat the handoff had
    // just painted. The stream (and the next poll) still own the truth.
    const fetched=Array.isArray(value.events)?value.events:[];
    // Append-only. One history page carries the last 30 *records*, which is often
    // less than a single turn, so assigning it here collapsed a whole transcript
    // down to its newest message ("再发一条消息，前面的消息就突然不见了").
    if(fetched.length)streamEvents=mergeEntries(streamEvents.concat(fetched));
    if(fetched.length||!streamEvents.length)olderHasMore=olderExhausted?false:olderHasMore||value.hasMore===true}const events=windowEvents(),durable=visibleMessages(events);kT();if(durable.some(message=>message.role==='user'))sessionBlank=false;const messages=messagesWithOptimistic(durable);updateRunning(events);updateTodos(value.projections);updateGoal(value.projections);updateQueue(value.projections);updateSubagents(value.projections);
// 流式期的轮询只是核对：它手里那批 messages 比屏上少一截流（tokenStream 与还没合并的事件），
// 参与比键就永远判「变了」，于是一次安静的工具回合也变成每 250ms 整屏重建（盒子被清空重排，
// 手机上是整片闪）。流式期屏上那棵树归 flushStreamRender 管，这里只比除消息以外的状态。
const key=JSON.stringify([streamConnected&&agentRunning?null:messages,agentRunning,currentTodos,todoExpanded]);syncSettingsControls();showSessionModel(modelSelectionOf(value.projections));if(key!==lastHistoryKey){paintMessages($('messages'), messages, {sticky: initial, sideEffects: true});lastHistoryKey=key;idlePollMs=HISTORY_POLL_IDLE_MS}else if(typeof pendingFollowFrame==='boolean'&&pendingFollowFrame){if(typeof isNearBottom==='function')followStream=isNearBottom(qd());pendingFollowFrame=false}renderOlderButton();void ensureTranscriptFilled();try{paintEarlierFeed()}catch(e){showError('chatError',e)}}
  function flushStreamRender(sessionId){streamRenderFrame=null;if(activeSession!==sessionId)return;const durable=visibleMessages(windowEvents()),messages=messagesWithOptimistic(durable);if(tokenStream&&tokenStream.text)messages.push({role:'assistant',streaming:true,blocks:[{kind:'text',text:tokenStream.text}]});if(durable.some(message=>message.role==='user'))sessionBlank=false;updateRunning(windowEvents());syncSettingsControls();if(streamNeedsFullPaint)paintMessages($('messages'), messages, {sticky: false, sideEffects: true});else patchLastStreamMessage(messages);streamNeedsFullPaint=false;idlePollMs=HISTORY_POLL_IDLE_MS}
  // 轮询在流式期会把 applyHistory 的键复位成空串，下一拍必触发一次整屏重建——
  // 真机一回合 69 次工具、14 步串行，那片重建就是用户看到的闪（2026-10-22）。
  // 回合结束后由 applyHistory 自己按新内容判一次即可，这里不再强行作废。
  function queueStreamRender(sessionId,fullPaint){streamNeedsFullPaint=streamNeedsFullPaint||fullPaint;if(streamRenderFrame!==null)return;streamRenderFrame=requestAnimationFrame(()=>flushStreamRender(sessionId))}
  // The instant bubble is the ANSWER text only. The host's stream chunks are typed
  // — text-delta / reasoning-delta / tool-call-delta / usage … (dsh-client-ui-chat
  // isTokenDelta vocabulary) — and a reasoning-delta already owns its fold on this
  // page; letting it through here painted the raw chain of thought as a plain reply
  // bubble that retracted at turn end (live report 2026-10-13; the leaked text
  // exists on no durable session record — phone-side only). Untyped objects keep
  // the legacy tolerance.
  function tokenChunkText(value){if(typeof value==='string')return value;if(value&&typeof value==='object'){if(value.type!==undefined&&value.type!=='text-delta')return'';for(const key of ['text','delta','content']){if(typeof value[key]==='string')return value[key]}}return''}
  function schedulePendingSync(sessionId){if(pendingSyncTimer!==null)return;pendingSyncTimer=setTimeout(()=>{pendingSyncTimer=null;if(activeSession===sessionId)void rpc('interaction.pending',{sessionId}).then(syncPendingQuestion).catch(()=>{})},hx)}
  // Query suffix that turns the realtime endpoints into their subagent-address
  // shape while a subagent session is open; empty for ordinary sessions.
  function subagentQuery(){return subagentView?'&parentSessionId='+encodeURIComponent(subagentView.parentSessionId)+'&mode='+encodeURIComponent(subagentView.mode):''}
  function openSessionStream(sessionId){armStreamSnapshot();const sinceSeq=streamWatermark(sessionId);const source=new EventSource('/api/session/stream?sessionId='+encodeURIComponent(sessionId)+(sinceSeq>=0?'&sinceSeq='+sinceSeq:'')+subagentQuery());sessionStream=source;source.addEventListener('status',event=>{if(activeSession!==sessionId)return;let frame;try{frame=JSON.parse(event.data)}catch{return}lastStreamFrameAt=Date.now();noteStreamRecovery();applyLiveStatus(frame)});source.addEventListener('snapshot',event=>{if(activeSession!==sessionId)return;let frame;try{frame=JSON.parse(event.data)}catch{return}const incoming=frame.records||[];lastStreamFrameAt=Date.now();noteStreamRecovery();tokenStream=null;
  // A reconnect snapshot only carries the last turn window; replacing the
// buffer would erase every older turn ("前面的消息突然就不见了" on send).
// Always merge by seq: append-only records dedupe and stay ordered.
streamEvents=mergeEntries(streamEvents.concat(incoming));streamProjections=frame.projections;streamConnected=true;streamRevision+=1;syncPendingQuestion(pendingQuestion&&!pendingQuestion.bot&&pendingQuestion.sessionId===activeSession?pendingQuestion:null);applyHistory({events:streamEvents,projections:streamProjections,hasMore:frame.hasMore===true},pendingQuestion,false);markStreamSnapshot(incoming.length>0)});source.addEventListener('event',event=>{if(activeSession!==sessionId)return;lastStreamFrameAt=Date.now();noteStreamRecovery();let frame;try{frame=JSON.parse(event.data)}catch{return}applyStreamEventFrame(sessionId,frame)});
// The staleness clock is fed before the parse guard — a frame that is not JSON is
// still proof the stream is alive. The guard is also the P0 fix: this listener
// shipped reading an undeclared variable, so every token frame threw.
source.addEventListener('token',event=>{if(activeSession!==sessionId)return;lastStreamFrameAt=Date.now();noteStreamRecovery();let frame;try{frame=JSON.parse(event.data)}catch{return}applyTokenFrame(sessionId,frame)});source.addEventListener('failure',event=>{if(activeSession!==sessionId)return;let frame;try{frame=JSON.parse(event.data)}catch{return};showError('chatError',{message:streamFailureCopy(frame),transport:frame.reason!=='host-error',important:true})});source.onerror=()=>{streamConnected=false;markStreamSnapshot(false);tokenStream=null;notifyStreamDown();schedulePoll()}
   armStreamStaleWatch(sessionId)}
  // One body per frame kind, shared by both realtime transports (the SSE listeners
  // above and the tunnel poller below). Two divergent copies of this state machine are
  // how the same session would end up drawn differently depending on the door it came
  // through, so both call the very same functions.
  function applyTokenFrame(sessionId,frame){const kind=String(frame.type||'');if(kind==='start'){tokenStream={revision:frame.revision??null,text:'',seen:new Set()};return}if(kind==='chunk'){if(!tokenStream)tokenStream={revision:frame.revision??null,text:'',seen:new Set()};const key=String(frame.revision??'')+':'+String(frame.index??'');if(tokenStream.seen.has(key))return;tokenStream.seen.add(key);const piece=tokenChunkText(frame.chunk);if(piece){tokenStream.text+=piece;queueStreamRender(sessionId,false)}}else if(kind==='end'){const outcome=frame.outcome||null;const abandoned=!!outcome&&outcome.kind==='abandoned';tokenStream=null;if(abandoned)void loadHistory(false)}}
  // 一次工具回合里 69 次 tool/result、step/start 这些只是往最后一条消息里追内容，
  // 走 patchLastStreamMessage 换掉那一条就够——以前这里对除 assistant/chunk 之外的**每个事件**
  // 都要求整屏重建，真机上就是每 250ms 把整个 #messages 清空重排一次（用户看到的闪，2026-10-22）。
  const FULL_PAINT_STREAM_EVENTS=new Set(['turn/end','turn/start']);
  function applyStreamEventFrame(sessionId,frame){const entry=frame.event||frame,type=String(entry.type||'').toLowerCase();if(type==='model/selection')showSessionModel(entry.data);if(type==='llm/retry')noteLlmRetry(entry.data||entry);const seq=eventSeq(frame);if(seq>=0&&seq>streamWatermark(sessionId))streamWatermarks.set(sessionId,seq);streamEvents.push(frame);streamRevision+=1;if(streamEvents.length>STREAM_EVENTS_CAP)streamEvents=streamEvents.slice(streamEvents.length-STREAM_EVENTS_CAP);streamTrimmed=true;if(type==='user/message'||type==='assistant/message')kT();queueStreamRender(sessionId,FULL_PAINT_STREAM_EVENTS.has(type));if(type!=='assistant/chunk')schedulePendingSync(sessionId);if(type==='goal/change'||type==='agent/inbox/spliced'||type==='user/message'||type==='turn/start'||type==='turn/end')scheduleProjectionsSync(sessionId)}
  // --- Realtime over the tunnel: poll instead of stream (feat-pocket-stream-fallback).
  // A quick tunnel swallows every live SSE frame after the opening snapshot, so when
  // the bridge reports connectionMode:'tunnel' the page never opens an EventSource at
  // all; it polls the incremental events endpoint instead, and the history RPC stays
  // the durable backbone (it already runs while the stream looks connected). mode:'lan'
  // keeps the SSE path above byte-identical. The page script is a rendered string, so
  // these periods are literals; test/pages-tunnel-poll.test.js pins them to the card
  // contract (1.5s base, 6s cap).
  const EVENTS_POLL_BASE_MS=1500,EVENTS_POLL_MAX_MS=6000,EVENTS_FETCH_TIMEOUT_MS=10000,EVENTS_POLL_SLOW_MS=30000;
  let connectionMode='lan',eventPollTimer=null,eventPollSession=null,eventPollCursor=-1,eventPollGeneration=null,eventPollEmpty=0,bq=0,fz=false;
  function stopEventPolling(){pauseEventPolling();eventPollSession=null;eventPollCursor=-1;eventPollGeneration=null;eventPollEmpty=0;bq=0;fz=false}
  function pauseEventPolling(){if(eventPollTimer!==null){clearTimeout(eventPollTimer);eventPollTimer=null}}
  function scheduleEventPoll(delay){pauseEventPolling();if(!eventPollSession)return;eventPollTimer=setTimeout(()=>{eventPollTimer=null;const sessionId=eventPollSession;if(sessionId&&activeSession===sessionId)void pollSessionEvents(sessionId)},delay)}
  // The first screen still comes from the history RPC in this mode (the poll is
  // increments only), so the snapshot promise settles false immediately instead of
  // making openSession wait out its 900ms fallback.
  function openEventPolling(sessionId){stopEventPolling();eventPollSession=sessionId;armStreamSnapshot();settleStreamSnapshot(false);scheduleEventPoll(0)}
  function openRealtime(sessionId){if(connectionMode==='tunnel')openEventPolling(sessionId);else openSessionStream(sessionId)}
  // A mode flip must not blank the transcript: unlike closeSessionStream — which resets
  // the whole per-session state for a session about to be rebuilt — this swap keeps
  // every painted record and changes only the realtime leg underneath it.
  function setConnectionMode(mode){if((mode!=='lan'&&mode!=='tunnel')||mode===connectionMode)return;connectionMode=mode;if(mode==='tunnel'){if(sessionStream){sessionStream.close();sessionStream=null}clearStreamStaleWatch();streamConnected=false;tokenStream=null;if(activeSession)openEventPolling(activeSession)}else{stopEventPolling();if(activeSession)openSessionStream(activeSession)}}
  function reopenRealtime(){if(!activeSession)return;if(connectionMode==='tunnel'){if(eventPollSession===activeSession)scheduleEventPoll(0);return}reopenSessionStream()}
  async function pollSessionEvents(sessionId){
    if(!activeSession||sessionId!==activeSession||document.hidden||fz)return;
    fz=true;
    let raceTimer=null;
    try{
      // One AbortController per page is the mobile-assets pin, so the ceiling here is a
      // race, not an abort: a hung answer is abandoned and the next poll supersedes it.
      // The race timer is retired the moment the race settles — a timer per poll left
      // hanging would be churn on a phone that polls for hours.
      const response=await Promise.race([fetch('/api/session/events?sessionId='+encodeURIComponent(sessionId)+'&sinceSeq='+String(eventPollCursor)+subagentQuery(),{cache:'no-store'}),new Promise(resolve=>{raceTimer=setTimeout(()=>resolve(null),EVENTS_FETCH_TIMEOUT_MS)})]);
      if(activeSession!==sessionId||connectionMode!=='tunnel')return;
      if(!response)throw new Error('poll timeout');
      if(response.status===401){location.replace('/disconnected');return}
      if(response.url&&new URL(response.url).pathname==='/consent'){location.replace('/consent?next=/');return}
      if(!response.ok)throw new Error('events answered '+String(response.status));
      let body;try{body=await response.json()}catch{throw new Error('events body unreadable')}
      if(!body||body.ok!==true)throw new Error('events refused');
      noteHostClock(body.hostNow);
      const frames=Array.isArray(body.events)?body.events:[];
      let seenSeq=eventPollCursor;
      for(let i=0;i<frames.length;i+=1){const entry=frames[i];if(!entry||typeof entry.seq!=='number')continue;if(entry.seq>seenSeq)seenSeq=entry.seq;if(entry.kind==='token')applyTokenFrame(sessionId,entry.frame);else if(entry.kind==='event')applyStreamEventFrame(sessionId,entry.frame)}
      if(activeSession!==sessionId||connectionMode!=='tunnel')return;
      // 游标只跟到这一批真正带回的位置：latestSeq 是交换机此刻的最新序号，可能落在这一批还没送到的
      // 帧之后（模型/工具事件与 assistant/chunk 是两条记录流），直接跳过去会把中间那段永久漏在窗口外。
      // 一帧都没带回（心跳/held）时没有可比的对象，只好信 latestSeq。
      if(typeof body.latestSeq==='number'){
        const nextSeq=frames.length?seenSeq:body.latestSeq;
        if(nextSeq>eventPollCursor)eventPollCursor=nextSeq;
      }
      lastStreamFrameAt=Date.now();
      noteStreamRecovery();
      // Mode discovery rides every answer (card 1a): a flip to 'lan' retires the poller
      // in the same tick and hands realtime back to the SSE.
      if(typeof body.mode==='string')setConnectionMode(body.mode);
      // Re-sync triggers from the endpoint contract: a new collector generation (idle
      // teardown, LRU eviction, bridge restart), a trimmed window, or a poller that
      // just recovered from consecutive failures. The transcript is rebuilt from
      // history before cursors are trusted again.
      const resync=body.overflow===true||(eventPollGeneration!==null&&body.generation!==eventPollGeneration);
      const recovered=bq>=2;
      if(typeof body.generation==='string')eventPollGeneration=body.generation;
      bq=0;
      streamConnected=body.connected!==false;
      if(resync||recovered){streamConnected=false;lastHistoryKey='';void loadHistory(false)}
      // a held answer IS the wait, not a quiet spell
      eventPollEmpty=frames.length||body.held===true?0:eventPollEmpty+1;
    }catch(error){
      if(activeSession!==sessionId||connectionMode!=='tunnel')return;
      bq+=1;eventPollEmpty+=1;
      // Two strikes means the realtime leg cannot be trusted: drop the live-stream
      // flag so the history poll returns to its active cadence, and say the outage
      // once through the same notice every other drop uses.
      if(bq>=2){streamConnected=false;notifyStreamDown()}
    }finally{
      // The ceiling timer dies with the round, success or failure — a failed poll that
      // left it hanging would fire a resolve into an already-settled race forever.
      if(raceTimer!==null){clearTimeout(raceTimer);raceTimer=null}
      fz=false;
      if(eventPollSession===sessionId&&activeSession===sessionId&&!document.hidden)scheduleEventPoll(Math.min(EVENTS_POLL_BASE_MS*Math.pow(2,Math.min(Math.max(eventPollEmpty,bq),8)),bq>=3?EVENTS_POLL_SLOW_MS:EVENTS_POLL_MAX_MS));
    }
  }
  async function showSessionList(){openSeq+=1;delete document.body.dataset.reentryPending;hideSyncOverlay();closePlus();draftWorkspaceId=null;clearTimeout(poll);poll=null;closeSessionStream();resetEarlierParts();closeSessionSettings();activeSession=null;subagentView=null;subagentCatalog=null;subagentExpanded=false;stopSubagentTicker();renderSubagentBar();document.body.classList.remove('subagent-open');const sn=$('subagentNote');if(sn){sn.textContent='';sn.hidden=true}const sc=$('subagentCancel');if(sc)sc.hidden=true;resetOptimisticMessages();syncPendingQuestion(null);document.body.classList.remove('chat-open');$('chatView').classList.remove('active');$('sessionsView').classList.add('active');if(streamDownNoticeShown)noteStreamRecovery();
// Leaving a chat no longer holds the list hostage to three round trips. The old
// await refreshList(false) made the reader watch a spinner (plus a 400ms floor)
// before the rows were even tappable, which is the "一刷新整个页面都变了" report.
// The quiet resume paints nothing itself: the list is already on screen from the
// last visit, and the fresh read lands behind it. resumeOnReturn skips the glow,
// skips the error banner, and abandons the paint if the reader opened another
// session before the read came back (user 2026-10-15: 「刷新就在背后偷偷刷新呗，
// 先让用户再点呗」).
const listNow=titleRowsOnScreen();rt(listNow);void resumeOnReturn(true);startListPoll()}
function paintInstantHistory(events,projections){const durable=visibleMessages(events);if(durable.some(message=>message.role==='user'))sessionBlank=false;const messages=messagesWithOptimistic(durable);updateRunning(events);updateTodos(projections);updateGoal(projections);updateQueue(projections);updateSubagents(projections);syncSettingsControls();showSessionModel(modelSelectionOf(projections));lastHistoryKey=JSON.stringify([streamConnected&&agentRunning?null:messages,agentRunning,currentTodos,todoExpanded]);const box=$('messages');
// 整份画：measureRows 只判补拉，不裁行——已装内容必须首帧全在。
paintMessages(box, messages, {sticky: false, sideEffects: true})}
  // R2：paintMessages 后无条件贴盒底＝重复贴底或把读者拽回底，已删。
  function paintInstantSession(){
    let jd=tailCache.get(activeSession);
    const own=!!(jd&&jd.pack&&jd.pack.length);
    if(!own&&typeof sisterPartOf==='function'){const sister=sisterPartOf(activeSession);const sisterJd=sister?tailCache.get(sister):null;if(sisterJd&&Array.isArray(sisterJd.pack)&&sisterJd.pack.length){jd=sisterJd;if(typeof partShown!=='undefined'&&partShown&&typeof partShown.add==='function')partShown.add(sister);if(typeof instantPrior!=='undefined'&&instantPrior&&typeof instantPrior.add==='function')for(const ev of jd.pack){const q=eventSeq(ev);if(q>=0)instantPrior.add(q)}}}
    if(jd&&jd.pack&&jd.pack.length){streamEvents=mergeEntries(streamEvents.concat(jd.pack));if(!olderHasMore&&streamEvents.length>=STREAM_EVENTS_CAP)streamTrimmed=true;olderHasMore=true;paintInstantHistory(windowEvents(),streamProjections);return true}
    return false}
  function chatSyncRows(){const id=activeSession,s=id&&latestKeys.get(id),r=id&&bootLatestReady(id);bootRows($('syncOverlay'),r?1:-1,1,s?s.size:0,true,!!r)}
  function syncOverlayHtml(){const b='<button class="older-row" data-reload="1">'+esc(L.retry)+'</button>';return '<div class="card"><h1 id="chatSyncTitle">'+esc(L.syncingMessages)+'</h1><div id="chatSyncRail" class="boot-steps show">'+bootStepsMarkup([L.bootList,L.bootLatest],esc)+'</div><div data-chat-panel="slow" hidden><p>'+esc(L.slowSyncing)+'</p></div><div data-chat-panel="error" hidden><p class="sync-error">'+esc(L.chatFail)+'</p>'+b+'</div><div data-chat-panel="stale" hidden><p class="sync-error">'+esc(L.chatStale)+'</p>'+b+'</div></div>'}
  function setChatSyncState(state){const box=$('syncOverlay');if(!box)return;chatSyncRows();const bad=state==='error'||state==='stale',t=box.querySelector&&box.querySelector('#chatSyncTitle');if(t)t.textContent=bad?L.chatFailTitle:L.syncingMessages;if(box.querySelectorAll)for(const p of box.querySelectorAll('[data-chat-panel]'))p.hidden=p.getAttribute('data-chat-panel')!==state}
  function showSyncOverlay(){if(contentUp()){hideSyncOverlay();return}const box=$('syncOverlay');if(!box)return;if(!box.innerHTML)box.innerHTML=syncOverlayHtml();const br=$('bootOverlay')?.querySelector('.brand');if(br&&!box.querySelector('.brand'))box.insertBefore(br,box.firstChild);box.hidden=false;setChatSyncState('loading')}
  function hideSyncOverlay(){const box=$('syncOverlay');if(box)box.hidden=true;if(typeof tailDrain==='function')tailDrain()}
  function contentUp(){return transcriptHasContent()||!!$('messages')?.querySelector('.message:not(.earlier-msg)')}
  function hideOverlayIfContent(){if(contentUp()){hideSyncOverlay();if($('messages')?.querySelector('.message:not(.earlier-msg)'))odSet('painted_after_fetch')}}
  let od=null;
  function odSet(outcome){const d=od;if(!d||d.outcome)return;d.painted=outcome!=='timeout_retry';d.outcome=outcome;try{navigator.sendBeacon('/__diag',JSON.stringify({tag:'openDecision',detail:d}))}catch{}}
  let transcriptOwner=null;
  function clearTranscript(){const box=$('messages');if(box)box.innerHTML='';transcriptOwner=null}
  function showSyncOverlayFor(id){if(activeSession===id&&transcriptOwner!==id)showSyncOverlay()}
  function showTranscriptRetry(copy){if(!activeSession)return;const box=$('messages');if(!box.querySelector('.message:not(.earlier-msg)'))box.innerHTML='<div class="loading-failed">'+esc(copy||L.loadFailed)+'<button class="older-row" data-reload="1">'+esc(L.retry)+'</button></div>'}
  // 会话内加载三态：5s/10s 骨架等待，15s 切慢速面板（setChatSyncState('slow')），
  // 20s 给统一失败态与唯一重试（error / 隧道地址失效 stale）。计时搭在 armSkeletonWatchdog
  // 自己的 5s 自链上，不另开计时器；retryTranscriptLoad 清错误、切回 loading 并重新取数。
  function retryTranscriptLoad(){clearTransientError('chatError');importantErrorActive=false;lastTranscriptErr=null;const box=$('syncOverlay');if(box&&!box.hidden)setChatSyncState('loading');armSkeletonWatchdog(activeSession);void loadHistory(true,true)}
  function transcriptSlotLabel(state){if(!activeSession||transcriptHasContent()){hideSyncOverlay();return}if(state==='slow'){setChatSyncState('slow');return}const stale=connectionMode==='tunnel'&&lastTranscriptErr&&(lastTranscriptErr.transport||lastTranscriptErr.disconnected);const box=$('syncOverlay');if(box&&box.hidden)showSyncOverlay();setChatSyncState(stale?'stale':'error');odSet('timeout_retry')}
  async function openSession(id,title,fromHistory=false,pushHistory=true,opts=null){
  // Same-session re-entry while the live stream is already up must be a no-op:
// tearing down the EventSource mid-handshake and repainting the same transcript
// was the re-entry freeze (startup openSession + boot openSession raced).
if(activeSession===id&&streamConnected&&!fromHistory)return;clearTimeout(poll);stopListPoll();
// 归属守卫（cross-bot 串号，2026-11-25）：宿主列表里查不到这条会话（team 无此 bot、
// sessionSummaries 无此行）⇒ 这条 id 可能属于宿主已丢弃的会话，或页面从不该持有的号。
// 不画任何正文，只报一句「已不在宿主列表里」。opts.subagent 例外：子代理会话被
// visibleSessions 从 sessionSummaries 里剔出（origin==='subagent'），但它的归属是父会话，
// 点开子代理胶囊是页面自己的合法路径，不经这道门。
const own=sessionOwnership({sessionId:id,team:teamState,summaries:sessionSummaries});
if(own.kind==='unknown'&&!(opts&&opts.subagent)){closeSessionStream(false);activeSession=null;const ub=$('messages');if(ub)ub.innerHTML='<div class="wait-row">'+esc(L.unknownSession)+'</div>';return}
// 卡片归属校验（cross-bot 串号，2026-11-25）：从某个 Bot 卡点开时把卡片自报的 Bot 名带进来，
// 若这个 sessionId 的归属（state/roster）指向**另一个** Bot，就整条拒开——这正是「点设计 BOT
// 却返回路由 BOT 的消息」。own.botName 为空（外部/无主会话）不据此拦，交给标题前缀标明来源。
const expectBot=opts&&typeof opts.expectBot==='string'?opts.expectBot:'';
if(expectBot&&own.botName&&own.botName!==expectBot){console.warn('[pocket] bot card mismatch',expectBot,String(id),own.botName);closeSessionStream(false);activeSession=null;const mb=$('messages');if(mb)mb.innerHTML='<div class="wait-row">'+esc(L.unknownSession)+'</div>';return}
// 令牌真相在模块级 openSeq：真机与白盒沙箱共用同一个变量，不再从镜像读回。
// 不在函数里用 var 重新声明 openSeq —— 那会遮蔽模块令牌，令作废比较恒为假。
// 判据 2：收卡只等数据本身，没有「等尾巴腿」的门——点开会话恒直开。
// 后一次点击或返回列表会让令牌失效，先前的打开直接作废。
const seq=++openSeq;if(seq!==openSeq)return
// Handover on the way OUT (2026-10-14 m02164②: 「返回的时候为什么又要把这个会话加载
// 了？这不是已经加载好了的吗」). showSessionList stashes the transcript before it tears
// the stream down, but a session-to-session jump — the subagent capsule, or a history
// entry pointing at another chat — goes straight to closeSessionStream(), which empties
// streamEvents/olderEvents and drops the conversation on the floor; coming back had no
// choice but to fetch the page again. Stash it here the same way (LRU bound included)
// and stamp it, so returning can tell "just saw it" from "was here a while ago".
if(activeSession&&activeSession!==id)resetEarlierParts();closeSessionStream(activeSession===id);if(transcriptOwner!==id)clearTranscript();
// Only a user-initiated jump may add a history entry. An automatic boot/resume/
// reconcile jump must rewrite the current entry instead, otherwise a stale
// {view:'chat'} entry stays below the live one and the first back press just
// reopens the very session on screen.
subagentView=opts&&opts.subagent&&typeof opts.subagent.parentSessionId==='string'&&opts.subagent.parentSessionId?{parentSessionId:opts.subagent.parentSessionId,mode:typeof opts.subagent.mode==='string'&&opts.subagent.mode?opts.subagent.mode:'unknown'}:null;if(subagentView){const cr=(subagentRowsByParent.get(subagentView.parentSessionId)||[]).find(r=>r.sessionId===id);if(cr?.running===true){agentRunning=true;turnRunningOpen=true}}if(!fromHistory){const entry={view:'chat',sessionId:id,title:title||expectBot||L.untitled,...(subagentView?{subagent:subagentView}:{})};if(pushHistory)history.pushState(entry,'');else history.replaceState(entry,'')}activeSession=id;resetEarlierParts();if(typeof partShown!=='undefined'&&partShown&&typeof partShown.add==='function')partShown.add(id);lastTranscriptErr=null;const summary=sessionSummaries.find(item=>item.sessionId===id);sessionBlank=summary?.blank??true;followStream=true;currentPreset=agentPresetOf(summary?.projections)||null;closeSessionSettings();lastHistoryKey='';resetOptimisticMessages();resumeSend(id);syncPendingQuestion(null);composerDrafts=[];aj();subagentCatalog=null;subagentExpanded=false;stopSubagentTicker();renderSubagentBar();const subagentNote=$('subagentNote');if(subagentNote){subagentNote.textContent=subagentView?L.subagentReadonly:'';subagentNote.hidden=!subagentView}document.body.classList.add('chat-open');$('sessionsView').classList.remove('active');$('chatView').classList.add('active');document.body.classList.toggle('subagent-open',!!subagentView);
// R14-1.6：没命中（或命中的包还不足一屏）时首帧等这一行的凑屏跑完再画——等待期间容器空着、
// 不写任何占位，画出来即最终态。会话缓存里那趟上一次刚画过的活状态算命中，直接画（后续只许
// 向上补）；等待期间读者可能返回列表或另开一个会话，那就整趟作废，不画回来。
const entryToken=++kr,tv=tailCache.get(id);
od=null;
const poolHit=!!(tv&&tv.filled&&Array.isArray(tv.pack)&&tv.pack.length);
const poolStamp=rowStampOf(summary);
const poolFresh=poolHit&&poolStamp>0&&tFresh(id,poolStamp)===tv;// 新鲜＝水印盖在行戳上，且缓存确认时刻不早于行 updatedAt（旧包缺最新消息不算新鲜）
if(activeSession!==id){if(entryToken===kr)kr=0;return}
// 新鲜缓存立即画并收遮罩；行戳变了先画缓存再后台更新。
let painted=poolHit&&!sessionBlank&&paintInstantSession()&&!!$('messages').querySelector('.message');
od={sessionId:id,poolHit,poolFresh,poolStamp,tailReadyAt:tailReadyAt[id]||0,packEvents:tv?.pack?.length||0,painted,reason:!poolHit?'no_pool':sessionBlank?'blank_pack':poolFresh?'painted_first':'painted_from_cache'};
if(painted)odSet(od.reason);
if(painted||sessionBlank||tailPending.has(id))hideSyncOverlay();else showSyncOverlayFor(id);openRealtime(id);void fetchProjectionsNow(id);refreshSubagentRowsIfNeeded();startEarlierParts();
  // Arm the recovery timer BEFORE awaiting the first fetch: a hung socket used
  // to leave this await pending forever, so nothing ever retried.
  // The hold is taken before the first paint so a paint that lands while this
  // frame is still in flight cannot be wiped by the entry's own cleanup (the
  // full-screen repaint jitter). Its release is the finally below.
  armSkeletonWatchdog(id);
  try{
  // 行戳变了：缓存已上屏，后台更新；新鲜缓存不发 session.tails。
  // 无可用缓存才显示统一 #syncOverlay，取到第一条即收。
  if(painted&&!poolFresh&&!sessionBlank){
    void rpc('session.tails',{sessions:[id],have:tailHave([id])}).then(v=>{if(activeSession!==id)return;absorbTail(id,(v&&v.tails||{})[id]);if(paintInstantSession())hideSyncOverlay()}).catch(()=>{});
  }
  if(!painted&&!sessionBlank){
    if(poolHit)try{absorbTail(id,(await rpc('session.tails',{sessions:[id],have:tailHave([id])})).tails[id])}catch{}
    if(activeSession===id){painted=!!paintInstantSession()&&!!$('messages').querySelector('.message');if(painted){hideSyncOverlay();odSet('painted_after_fetch')}}
  }
  // Prefer the live SSE snapshot for the first screen; the RPC history is only
  // fetched when no frame can be read back. The wait below ends by a RESULT
  // arriving — the snapshot frame (markStreamSnapshot), the stream erroring, a
  // re-arm, or the skeleton watchdog deciding it cannot read one — not by a clock.
  // The old 900ms race this replaced was a made-up timing gate: it cut a healthy
  // but slow stream short, and on a half-open one it could not hand out a real
  // frame either (task card §2 A8: the ladder advances on results read back,
  // never on a fixed dwell).
  const firstFrame=await Promise.race([streamSnapshotReady,openPrefetch?.promise]);
  // A handover paint that is still fresh (the stamp written moments before
  // closeSessionStream in this very function) means the transcript on screen IS
  // what the phone had a second ago; the re-armed stream and the poll own anything
  // newer. Fetching the same page again is the "又要加载一遍" the reader reported
  // (2026-10-14 m02164②) — a whole tunnel round trip behind a screen already full.
  if(activeSession===id&&firstFrame!==true&&!painted)await loadHistory(true);
  schedulePoll()
  }finally{
    if(entryToken===kr){kr=0;painted||paintInstantHistory(windowEvents(),streamProjections);if(activeSession===id)hideSyncOverlay()}
    // 补齐要等 kr 放开之后才跑得到：ensureTranscriptFilled 开头遇到 kr 非零直接 return，旧调用在 try 里恒为 no-op。
    if(activeSession===id&&kr===0)void ensureTranscriptFilled()
  }}
function handleHistory(state){if(state?.view==='chat'&&state.sessionId){const entrySub=state.subagent&&typeof state.subagent.parentSessionId==='string'?state.subagent.parentSessionId:null;const hereSub=subagentView&&subagentView.parentSessionId?subagentView.parentSessionId:null;if(state.sessionId===activeSession&&entrySub===hereSub&&document.body.classList.contains('chat-open')){history.replaceState({view:'sessions'},'');showSessionList();return}openSession(state.sessionId,state.title,true,true,state.subagent?{subagent:state.subagent}:null);return}showSessionList()}
  function clearSkeletonWatchdog(){if(cg!==null)clearTimeout(cg);cg=null}
  // A blank skeleton is not a resting state. If nothing has painted after 5s the
  // first history fetch either lost its race or came back empty, so retry it up
  // to three times; the failure path renders an inline retry button instead.
  function armSkeletonWatchdog(sessionId,attempt=0){clearSkeletonWatchdog();if(attempt>3)return;cg=setTimeout(()=>{cg=null;if(activeSession!==sessionId)return;
// A half-open stream never sends its snapshot, so nothing else would ever settle the first-frame wait in openSession() — settle it here (a no-op once a frame already landed) and let the plain RPC path take the screen.
markStreamSnapshot(false);if(contentUp()){hideSyncOverlay();return}if(attempt===2)transcriptSlotLabel('slow');if(attempt>=3){transcriptSlotLabel('retry');return}if(attempt<1)void loadHistory(true,true);armSkeletonWatchdog(sessionId,attempt+1)},5000)}
  function schedulePoll(){clearTimeout(poll);poll=null;if(!activeSession||document.hidden)return;const delay=streamConnected?HISTORY_POLL_IDLE_CAP_MS:agentRunning||pendingQuestion?HISTORY_POLL_ACTIVE_MS:idlePollMs;poll=setTimeout(()=>{void loadHistory(false)},delay)}
  // The finger has chosen the row: ask for the transcript while the tap is still
  // travelling, so one tunnel RTT spends itself instead of the reader waiting on
  // it. Consumed by the first loadHistory of THAT session (keyed by id, dropped
  // after use), never fetched a second time beside the live stream.
  function prefetchSession(id){if(!id||id.startsWith('pending:')||openPrefetch?.sessionId===id||tailCache.get(id))return;const promise=rpc('session.history',{sessionId:id,maxMessages:30}).then((v)=>{if(v&&Array.isArray(v.events)&&v.events.length&&activeSession!==id){absorbTail(id,{events:v.events,updatedAt:(sessionSummaries.find(s=>s.sessionId===id)||{}).updatedAt||0})}return v}).catch(()=>null);openPrefetch={sessionId:id,at:Date.now(),promise}}
  let hJob=null,hKey=null;
  async function loadHistory(initial,force){const key=activeSession;if(!key)return;if(hJob&&hKey===key)return hJob;const job=hJob=lhJob(initial,force);hKey=key;job.then(()=>{if(hJob===job)hJob=null});return job}
  async function lhJob(initial,force){const owner=activeSession,revision=streamRevision;try{const sessionId=activeSession;let value=null,pending;if(streamConnected&&transcriptHasContent()){
  // The live SSE snapshot already painted the first screen; do not fetch the
        // same last-turn page a second time. Only refresh the pending question.
        pending=await rpc('interaction.pending',{sessionId})}else{const hist=()=>rpc('session.history',{sessionId,maxMessages:30,...(subagentView?{subagent:subagentView}:{})}),pref=openPrefetch&&openPrefetch.sessionId===sessionId&&Date.now()-openPrefetch.at<4000?openPrefetch:null;openPrefetch=null;[value,pending]=await Promise.all([pref?pref.promise.then((v)=>v??hist()):hist(),rpc('interaction.pending',{sessionId})])}if(activeSession!==sessionId)return;
        // The Bot team's questions never reach interaction.pending, so the card source
    // has to be refreshed on this same beat — one more RPC every few seconds, no
    // timer of its own (W7/D4). A failed read leaves the last view in place.
    if(Date.now()-teamReadAt>=5000){teamReadAt=Date.now();try{const team=await rpc('bot.team',{});if(activeSession===sessionId&&team&&typeof team==='object')teamState=team}catch(e){}}if(streamConnected&&transcriptHasContent()&&streamRevision!==revision){syncPendingQuestion(pending);return}if(value&&!value.unchanged)applyHistory(value,pending,initial);else syncPendingQuestion(pending);lastTranscriptErr=null;if(!streamConnected&&!agentRunning&&!pendingQuestion)idlePollMs=Math.min(Math.round(idlePollMs*1.5),HISTORY_POLL_IDLE_CAP_MS);clearTransientError('chatError')}catch(e){if(activeSession===owner){if(e&&e.errorCode==='session/agent-busy'){void showSessionList();return}const errCode=e&&e.errorCode?String(e.errorCode):'';if(errCode.lastIndexOf('subagent/',0)===0){void showSessionList();return}if(transcriptHasContent())showError('chatError',e);else lastTranscriptErr=e}}finally{schedulePoll()}}
const FALLBACK_IMAGE_LIMITS={maxImageBytes:10*1024*1024,maxImagesPerMessage:4,maxMessageImageBytes:25*1024*1024,mediaTypes:['image/png','image/jpeg','image/webp','image/gif']};
// The bridge reads every RPC body under a ceiling chosen by method, and a
// session.prompt (or file.upload / command.execute) is admitted up to
// LARGE_BODY_BYTES. The Host's own image limits are far larger — live probe
// 2026-10-06 on the shipping Host: maxImageBytes 20 MiB, maxImagesPerMessage
// 20, maxMessageImageBytes 200 MiB — so a draft set the Host would happily
// accept can still build a body the bridge refuses with a bare 413. That is
// exactly what the phone showed on 2026-10-06: the optimistic 「1 图片」 row
// appeared and then vanished, with only "rpc body refused … Request body is
// too large." left on disk. The ceiling is therefore injected here (one source
// of truth) and the effective limits are clamped to what this transport can
// actually carry.
const RPC_BODY_CEILING=${LARGE_BODY_BYTES};
const jf=${MAX_BODY_BYTES};
const kj=64*1024;
const RPC_BODY_BUDGET=RPC_BODY_CEILING-kj;
// The bridge admits a body by METHOD: everything outside this list is read
// under the 64 KB tier and refused above it (live-probed 2026-10-06: a 555 KB
// command.execute carrying one image attachment came back as a bare 413). The
// list is injected from lib/constants.js so the page can never build a body its
// own method cannot carry.
const RPC_LARGE_BODY_METHODS=${JSON.stringify([...LARGE_BODY_METHODS])};
function rpcBodyCeilingFor(method){return RPC_LARGE_BODY_METHODS.indexOf(method)>=0?RPC_BODY_CEILING:jf}
const km={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'};
// Android gallery picks can arrive with an empty type field; falling back to
// the extension keeps such a file out of the silent filter() drop below.
function imageMediaTypeOf(file){const declared=String(file?.type||'').toLowerCase();if(declared.startsWith('image/'))return declared;const name=String(file?.name||'');const dot=name.lastIndexOf('.');return dot<0?'':km[name.slice(dot+1).toLowerCase()]||''}
function base64Length(vx){return Math.ceil((Number(vx)||0)/3)*4}
function utf8Length(value){const text=String(value??'');let bytes=text.length;for(let index=0;index<text.length;index+=1){const code=text.charCodeAt(index);if(code>0x7f)bytes+=code>0x7ff?2:1}return bytes}
function encodedImageBytes(){return composerDrafts.filter(d=>d.kind==='image'&&d.status!=='removed').reduce((sum,d)=>sum+(typeof d.data==='string'&&d.data?d.data.length:base64Length(d.bytes)),0)}
function encodedPromptBytes(text){return encodedImageBytes()+utf8Length(text)+2048}
// Is a prompt past the request-body ceiling? (reader of {@link RPC_BODY_BUDGET})
function imageLimits(){const v=streamProjections?.values?.imageLimits;const merged=v&&typeof v==='object'?{...FALLBACK_IMAGE_LIMITS,...v}:FALLBACK_IMAGE_LIMITS;const jq=Math.max(1,Math.floor(RPC_BODY_BUDGET/4*3));return{...merged,maxImageBytes:Math.min(Number(merged.maxImageBytes)||jq,jq),maxMessageImageBytes:Math.min(Number(merged.maxMessageImageBytes)||jq,jq)}}
let draftSeq=0;
// One mapper for the whole too-large family: a bridge 413 says "Request body is
// too large." in English; the draft card and the chat error must both answer in
// the page language, with the next step attached. send() keeps its own branch
// shape (it must not drop e.disconnected when the failure is NOT too-large), but
// it sources the copy from here, so the regex is defined exactly once.
function attachFailureCopy(e){const message=String(e?.message||'');return /too large/i.test(message)?L.attachTooLarge:(message||L.failed)}
// Phase 1: validate every file (type, per-file size) without touching state.
function addImageDrafts(mx){const picked=Array.from(mx||[]).map(file=>({file,mediaType:imageMediaTypeOf(file)}));const images=picked.filter(item=>item.mediaType!=='');if(!picked.length)return;if(!images.length)throw new Error(L.attachBadType);const limits=imageLimits();const qe=composerDrafts.filter(d=>d.kind==='image'&&d.status!=='removed').length;if(qe+images.length>limits.maxImagesPerMessage)throw new Error(L.attachTooMany);
// Phase 2: walk the aggregate total, constructing draft objects but pushing
for(const item of images){if(limits.mediaTypes&&limits.mediaTypes.length&&!limits.mediaTypes.includes(item.mediaType))throw new Error(L.attachBadType);if(item.file.size>limits.maxImageBytes)throw new Error(L.attachTooLarge)}
// nothing until the whole batch is known to fit (atomic on failure).
let aggregate=composerDrafts.filter(d=>d.kind==='image'&&d.status!=='removed').reduce((s,d)=>s+(d.bytes||0),0);const accepted=[];for(const item of images){if(aggregate+item.file.size>limits.maxMessageImageBytes)throw new Error(L.attachTooLarge);aggregate+=item.file.size;accepted.push({id:'d'+(++draftSeq),kind:'image',status:'ready',name:item.file.name,mediaType:item.mediaType,bytes:item.file.size,file:item.file,data:null,thumb:null})}
// Phase 3: all validation passed — commit the drafts as one batch, render,
// then start readers. A failure above leaves composerDrafts untouched.
for(const draft of accepted)composerDrafts.push(draft);aj();for(const draft of accepted){const reader=new FileReader();reader.onload=()=>{const url=String(reader.result||'');const comma=url.indexOf(',');draft.thumb=url;draft.data=comma>=0?url.slice(comma+1):url;
// The picked size is the browser's word; the encoded length is a fact. A file
// whose reported size understates its bytes (an Android gallery pick) clears
// every check above and still builds a body the bridge refuses, so the real
// measurement is enforced here and the draft is dropped loudly instead of
// being sent into a 413 that only ever looked like "the picture vanished".
if(typeof draft.data==='string'&&encodedImageBytes()>RPC_BODY_BUDGET){composerDrafts=composerDrafts.filter(d=>d.id!==draft.id);aj();showError('chatError',new Error(L.attachTooLarge));return}aj()};reader.onerror=()=>{draft.status='failed';draft.error=attachFailureCopy(reader.error);aj();showError('chatError',new Error(draft.error))};reader.readAsDataURL(draft.file)}}
async function uploadGenericFile(file){if(!(await ensureSession()))return;const draft={id:'d'+(++draftSeq),kind:'file',status:'uploading',name:file.name,bytes:file.size,file,receiptId:null,transferred:0,total:base64Length(file.size)};composerDrafts.push(draft);aj();if(base64Length(file.size)>RPC_BODY_BUDGET){draft.status='failed';draft.error=L.attachTooLarge;aj();return}try{const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file)});const comma=dataUrl.indexOf(','),data=comma>=0?dataUrl.slice(comma+1):dataUrl;const value=await rpcUpload('file.upload',{sessionId:activeSession,data,name:file.name},(loaded,total)=>{mz(loaded,total,draft)});draft.receiptId=value.receiptId;draft.status='ready';draft.transferred=draft.total;aj()}catch(e){draft.status='failed';draft.error=attachFailureCopy(e);draft.transferred=0;aj()}}
function qf(mx){const files=Array.from(mx||[]);for(const file of files)void uploadGenericFile(file)}
function tj(id){const draft=composerDrafts.find(d=>d.id===id);if(!draft)return;draft.status='removed';composerDrafts=composerDrafts.filter(d=>d.id!==id);aj()}
function retryDraft(id){const draft=composerDrafts.find(d=>d.id===id);if(!draft)return;if(draft.kind==='image'){if(draft.status!=='failed')return;draft.status='ready';draft.error='';const reader=new FileReader();reader.onload=()=>{const url=String(reader.result||'');const comma=url.indexOf(',');draft.thumb=url;draft.data=comma>=0?url.slice(comma+1):url;if(typeof draft.data==='string'&&encodedImageBytes()>RPC_BODY_BUDGET){composerDrafts=composerDrafts.filter(d=>d.id!==draft.id);aj();showError('chatError',new Error(L.attachTooLarge));return}aj()};reader.onerror=()=>{draft.status='failed';draft.error=attachFailureCopy(reader.error);aj();showError('chatError',new Error(draft.error))};reader.readAsDataURL(draft.file);aj();return}if(draft.kind!=='file')return;if(!activeSession){void(async()=>{if(await ensureSession())retryDraft(id)})();return}if(base64Length(draft.bytes)>RPC_BODY_BUDGET){draft.status='failed';draft.error=L.attachTooLarge;aj();return}draft.status='uploading';draft.transferred=0;draft.total=base64Length(draft.bytes);aj();const dataFromReader=async()=>{const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(reader.error);reader.readAsDataURL(draft.file)});const comma=dataUrl.indexOf(',');return comma>=0?dataUrl.slice(comma+1):dataUrl};dataFromReader().then(data=>rpcUpload('file.upload',{sessionId:activeSession,data,name:draft.name},(loaded,total)=>{mz(loaded,total,draft)})).then(value=>{draft.receiptId=value.receiptId;draft.status='ready';draft.transferred=draft.total;aj()}).catch(e=>{draft.status='failed';draft.error=attachFailureCopy(e);draft.transferred=0;aj()})}
const gd='<svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M10 2.5H5.2A1.7 1.7 0 0 0 3.5 4.2v9.6c0 .94.76 1.7 1.7 1.7h7.6c.94 0 1.7-.76 1.7-1.7V7L10 2.5Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.8 2.8v4.3h4.1" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const vz='<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m2.6 6.2 2.3 2.3L9.4 3.6" stroke="currentColor" stroke-width="1.9"'+SCLR+'/></svg>';
function aj(){const host=$('draftStrip');if(!host)return;host.innerHTML=composerDrafts.map(d=>{const remove='<button type="button" class="draft-remove" data-draft-remove="'+esc(d.id)+'" aria-label="'+esc(L.draftRemove)+'">×</button>';if(d.status==='uploading'){const total=d.total>0?d.total:0,got=total?Math.min(d.transferred||0,total):0,pct=total?Math.floor(got*100/total):0;return'<div class="draft-card is-uploading" data-upload-id="'+esc(d.id)+'"><div class="draft-file">'+gd+'<span class="draft-file-name">'+esc(d.name)+'</span></div>'+'<div class="draft-progress'+(pct>0?' has-value':'')+'"'+(pct>0?' style="--p:'+pct+'%"':'')+'>'+'<span class="draft-ring" aria-hidden="true"></span>'+'<span class="draft-progress-pct">'+(total?pct+'%':'')+'</span>'+'<span class="draft-progress-bytes">'+(total?esc(formatBytes(got))+' / '+esc(formatBytes(total)):esc(L.draftUploading))+'</span></div>'+remove+'</div>'}if(d.kind==='image'){return'<div class="draft-card'+(d.status==='failed'?' is-failed':'')+'"'+(d.status==='failed'?' data-draft-retry="'+esc(d.id)+'" role="button" tabindex="0"':'')+'>'+(d.thumb?'<img src="'+d.thumb+'" alt="">':'')+(d.name?'<span class="draft-meta">'+esc(d.name)+'</span>':'')+(d.status==='failed'?'<span class="draft-state">'+esc(L.draftFailed)+'</span>':'')+remove+'</div>'}return'<div class="draft-card'+(d.status==='failed'?' is-failed':'')+'" data-draft-retry="'+esc(d.id)+'" role="button" tabindex="0"><div class="draft-file">'+gd+'<span class="draft-file-name">'+esc(d.name)+'</span></div>'+(d.status==='failed'?'<span class="draft-state">'+esc(L.draftFailed)+'</span>':'<span class="draft-done" aria-hidden="true">'+vz+'</span>')+remove+'</div>'}).join('')}
// Rewriting the strip on every upload tick would restart the spinner animation and throw the
// card's DOM away dozens of times a second — the stutter the progress display exists to
// disprove. Once the uploading card is on screen its numbers are patched in place; only a card
// that is not there yet (first tick, or a retry) rebuilds.
function mz(loaded,total,draft){if(!draft||draft.status!=='uploading')return;draft.transferred=loaded;if(total>0)draft.total=total;const size=draft.total>0?draft.total:0,got=size?Math.min(draft.transferred||0,size):0,pct=size?Math.floor(got*100/size):0;const card=$('draftStrip')?.querySelector('[data-upload-id="'+draft.id+'"]');if(!card){aj();return}const bar=card.querySelector('.draft-progress');if(bar){if(pct>0){bar.classList.add('has-value');bar.style.setProperty('--p',pct+'%')}const xj=bar.querySelector('.draft-progress-pct');if(xj)xj.textContent=size?pct+'%':'';const tz=bar.querySelector('.draft-progress-bytes');if(tz)tz.textContent=size?formatBytes(got)+' / '+formatBytes(size):L.draftUploading}}
function readyDrafts(){return composerDrafts.filter(d=>d.status==='ready')}
function validateImagesReady(){const drafts=readyDrafts();const images=drafts.filter(d=>d.kind==='image');if(images.some(d=>!d.data))throw new Error(L.draftUploading)}
function attachmentParts(){return readyDrafts().map(d=>d.kind==='image'?{type:'image',mediaType:d.mediaType,data:d.data,...(d.name?{name:d.name}:{})}:{type:'file',receiptId:d.receiptId})}
function submittedAttachmentParts(){return attachmentParts()}
function draftSummary(){const drafts=readyDrafts();if(!drafts.length)return[];const images=drafts.filter(d=>d.kind==='image').length,files=drafts.filter(d=>d.kind==='file').length;const bits=[];if(images)bits.push(images+' '+L.imageChip);if(files)bits.push(files+' '+L.fileChip);return bits}
function clearSentDrafts(){composerDrafts=[];aj()}
const PLUS_BACK_SVG='<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10.5 3L5.5 8L10.5 13" stroke="currentColor" stroke-width="1.5"'+SCLR+'/></svg>';
const PAGE_P24='<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">'
const PLUS_ICONS={
goal:PAGE_P24+'<circle cx="12" cy="12" r="8.2"'+SW16+'/><circle cx="12" cy="12" r="4.2"'+SW16+'/><circle cx="12" cy="12" r="1.3" fill="currentColor"/></svg>',
plan:PAGE_P24+'<rect x="5" y="4.5" width="14" height="15.5" rx="2.2"'+SW16+'/><path d="m8.4 11 1.4 1.4 2.6-2.7M8.4 16.4l1.4 1.4 2.6-2.7"'+SW16+''+SCLR+'/><path d="M14.5 9.5h2M14.5 14.9h2"'+SW16+' stroke-linecap="round"/></svg>',
feedback:PAGE_P24+'<path d="M4 6.7A2.2 2.2 0 0 1 6.2 4.5h11.6A2.2 2.2 0 0 1 20 6.7v7.1a2.2 2.2 0 0 1-2.2 2.2H9.4l-3.7 3 .1-3A2.2 2.2 0 0 1 4 13.8V6.7Z" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"/><path d="M8.5 10h7M8.5 13h4.6" stroke="currentColor" stroke-width="1.55" stroke-linecap="round"/></svg>',
compact:PAGE_P24+'<path d="M9 4v3.2c0 1-.8 1.8-1.8 1.8H4M20 9h-3.2c-1 0-1.8-.8-1.8-1.8V4M9 20v-3.2c0-1-.8-1.8-1.8-1.8H4M20 15h-3.2c-1 0-1.8.8-1.8 1.8V20"'+SW16+''+SCLR+'/></svg>',
permission:PAGE_P24+'<path d="M12 3.6 5 6.3v5.1c0 4.4 2.9 7.6 7 9 4.1-1.4 7-4.6 7-9V6.3l-7-2.7Z" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round"/><path d="m8.9 12 2.1 2.1 4-4.2"'+SW16+''+SCLR+'/></svg>',
model:PAGE_P24+'<rect x="6.5" y="6.5" width="11" height="11" rx="2"'+SW16+'/><path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3"'+SW16+' stroke-linecap="round"/></svg>',
export:PAGE_P24+'<path d="M12 4v10.5M12 4l-3.4 3.4M12 4l3.4 3.4"'+SW16+''+SCLR+'/><path d="M4.5 13.5v4.3c0 1 .8 1.7 1.7 1.7h11.6c1 0 1.7-.8 1.7-1.7v-4.3"'+SW16+' stroke-linecap="round"/></svg>'
};
let openSeq=0;
let plusView='root';
let plusPreviousFocus=null;
// Host permission defaults, kept so a sheet opened before the session projection
// lands still has something true to highlight (2026-10-16 live report: the sheet
// showed a bare em dash and lit no row at all). Both are filled from
// permissionPresets.catalog — see renderPlusPermission.
let permissionDefault='';
let permissionOptions=[];
// Set while a native file dialog is taking over from the sheet: the 230ms
// close timeout must NOT steal focus back, or the phone browser dismisses the
// just-opened file picker.
let plusSuppressFocusReturn=false;
// 远程重启（0.4.34）：主页头部的电源钮只武装、不等待——宿主几秒后就没了，页面没有
// 「成功」，唯一回执是微信推送（确认卡四条写明）。409 时亮出桥给的名单：硬拒，
// 卡死的会话由用户自己去桌面端结束（用户 2026-10-12 裁，没有强制口子）。
let dn=false;
function qg(){dn=false;$('hostOverlay').hidden=false;$('hostCard').hidden=false;$('hostBusy').hidden=true;$('hostBusy').textContent='';$('hostForce').hidden=true;$('hostForce').disabled=false;$('hostStatus').textContent='';$('hostStatus').hidden=true;$('hostCancel').disabled=false;const btn=$('hostGo');btn.disabled=false;btn.textContent=L.hostGoAction;requestAnimationFrame(()=>{$('hostOverlay').classList.add('open');$('hostCard').classList.add('open')})}
function jj(){$('hostOverlay').classList.remove('open');$('hostCard').classList.remove('open');setTimeout(()=>{$('hostOverlay').hidden=true;$('hostCard').hidden=true},200)}
async function confirmHostRestart(force=false){const busy=$('hostBusy'),status=$('hostStatus'),btn=$('hostGo'),jr=$('hostCancel'),wc=$('hostForce');btn.disabled=true;jr.disabled=true;busy.hidden=true;busy.textContent='';wc.hidden=true;status.textContent='';status.hidden=true;btn.innerHTML='<span class="host-spin" aria-label="'+L.hostRestarting+'"></span>';try{const r=await fetch('/api/host/restart',{...HPOST,body:JSON.stringify({force:force})});const j=await r.json().catch(()=>({ok:false}));if(j.ok){try{window.close()}catch{}setTimeout(()=>{location.replace('/bye')},350)}else if(j.busy&&j.busy.length){busy.innerHTML=L.hostBusyRefuse+'<ul>'+j.busy.map(b=>'<li>'+esc(b.title||b.sessionId)+'</li>').join('')+'</ul>';busy.hidden=false;dn=true;btn.disabled=false;jr.disabled=false;btn.textContent=L.hostForceAction}else{status.textContent=L.hostFailed+(j.error?' ('+esc(j.error)+')':'');status.hidden=false;btn.disabled=false;jr.disabled=false;btn.textContent=dn?L.hostForceAction:L.hostGoAction}}catch{status.textContent=L.hostFailed;status.hidden=false;btn.disabled=false;jr.disabled=false;btn.textContent=dn?L.hostForceAction:L.hostGoAction}}
$('hostRestart').addEventListener('click',qg);$('hostCancel').addEventListener('click',jj);$('hostOverlay').addEventListener('click',jj);$('hostGo').addEventListener('click',()=>{confirmHostRestart(dn)});$('hostForce').addEventListener('click',()=>{confirmHostRestart(true)})
function plusOpen(){return!$('plusSheet').hidden&&plusView!=='closing'}
// The search field is opt-in: opening the sheet must NOT focus an input, or
// Android raises the soft keyboard the moment the user taps "+". The collapsed
// affordance is a plain button; only a real tap swaps in #plusFilter and
// focuses it, which makes the IME intentional rather than incidental.
function plusSetSearch(shown){const row=$('plusSearchRow'),open=$('plusSearchOpen');if(row)row.hidden=!shown;if(open)open.hidden=!!shown;const filter=$('plusFilter');if(filter){filter.hidden=false;if(!shown)filter.value=''}}
function plusShowSearch(){plusSetSearch(true);renderPlusRoot();$('plusFilter').focus()}
function plusHideSearch(){plusSetSearch(false);renderPlusRoot()}
function wf(){return[
{id:'file',name:'file',icon:gd,title:L.plusFile,desc:L.plusFileDesc},
{id:'goal',name:'goal',icon:PLUS_ICONS.goal,title:L.plusGoal,desc:L.plusGoalDesc},
{id:'plan',name:'plan',icon:PLUS_ICONS.plan,title:L.plusPlan,desc:L.plusPlanDesc},
{id:'feedback',name:'feedback',icon:PLUS_ICONS.feedback,title:L.plusFeedback,desc:L.plusFeedbackDesc},
{id:'compact',name:'compact',icon:PLUS_ICONS.compact,title:L.plusCompact,desc:L.plusCompactDesc},
{id:'permission',name:'permission',icon:PLUS_ICONS.permission,title:L.plusPermission,desc:L.plusPermissionDesc},
{id:'model',name:'model',icon:PLUS_ICONS.model,title:L.plusModel,desc:L.plusModelDesc},
{id:'export',name:'export',icon:PLUS_ICONS.export,title:L.plusExport,desc:L.plusExportDesc}
]}
function rowHtml(row){return'<button class="plus-row'+(row.danger?' plus-row-danger':'')+'" data-plus-row="'+esc(row.id)+'"><span class="plus-row-icon">'+row.icon+'</span><span class="plus-row-title">'+esc(row.title)+'</span><span class="plus-row-desc">'+esc(row.desc)+'</span></button>'}
function renderPlusRoot(){const q=String($('plusFilter').value||'').trim().toLowerCase();const sections=[[L.plusSectionAdd,['file','goal','plan','feedback']],[L.plusSectionCommands,['compact','permission','model','export']]];const byId=new Map(wf().map(r=>[r.id,r]));let html='';for(const [title,ids] of sections){const rows=ids.map(id=>byId.get(id)).filter(r=>r&&(!activeSession||!DRAFT_HIDDEN_ROWS.has(r.id))&&(!q||((r.title+' '+r.desc+' '+(r.name||'')).toLowerCase().includes(q))));if(rows.length){html+='<div class="plus-section-title">'+esc(title)+'</div>'+rows.map(rowHtml).join('')}}if(!html)html='<div class="plus-empty">'+esc(L.plusNoMatch)+'</div>';$('plusBody').innerHTML=html}
function renderPlusFile(){plusView='file';plusSetSearch(false);$('plusBody').innerHTML='<button class="plus-back" data-plus-back>'+PLUS_BACK_SVG+'<span>'+esc(L.plusBack)+'</span></button><div class="plus-section-title">'+esc(L.plusFile)+'</div>'+rowHtml({id:'pick-image',icon:PAGE_P24+'<rect x="3.5" y="4.5" width="17" height="15" rx="2.2" stroke="currentColor" stroke-width="1.55"/><circle cx="8.6" cy="9.6" r="1.7" stroke="currentColor" stroke-width="1.5"/><path d="m4.6 17.5 5-5 3.6 3.6 2.4-2.4 3.8 3.8" stroke="currentColor" stroke-width="1.55"'+SCLR+'/></svg>',title:${scriptJson(zh ? '选择图片' : 'Choose images')},desc:${scriptJson(zh ? '从相册添加图片' : 'Add images from gallery')}})+rowHtml({id:'pick-any',icon:gd,title:${scriptJson(zh ? '选择文件' : 'Choose files')},desc:${scriptJson(zh ? '添加任意类型文件' : 'Add any file type')}})}
// The host answers session.projections with values.permissions.currentValue —
// the derived preset name. Before 2026-10-14 the page never read it, so the plus
// permission sheet showed a flat list with no indication of what was active, and
// a tap that DID land looked identical to one that was refused. Read the live
// snapshot first, then the session row (which the bridge now carries).
  function permissionCurrent(){const pending=!activeSession&&draftPending&&draftPending.permission;if(pending)return pending;const values=streamProjections&&streamProjections.values;const oq=values&&values.permissions&&typeof values.permissions.currentValue==='string'?values.permissions.currentValue:'';if(oq)return oq;const summary=Array.isArray(sessionSummaries)?sessionSummaries.find(item=>item&&item.sessionId===activeSession):null;const rowValues=summary&&summary.projections&&summary.projections.values;const uh=rowValues&&rowValues.permissions&&typeof rowValues.permissions.currentValue==='string'?rowValues.permissions.currentValue:'';if(uh)return uh;return permissionDefault}
// The host answers permissionPresets.catalog with {options, defaultOptions, defaultPreset}
// (dsh-permission-presets catalog()). The sheet used to keep only the options list and
// drop defaultPreset, so a freshly created session whose permission projection had not
// landed yet rendered an empty current value — and that shipped as a bare em dash with
// no row lit (live report 2026-10-16: 「权限…显示的都是个横杠」「点开权限后，没有任何
// 高亮」). The host default is the truth for "nothing pinned yet"; keeping it also makes
// the sheet answer before the projection does instead of claiming there is no default.
function renderPermissionSheet(options){const current=permissionCurrent();const rows=options.map(o=>({id:'preset:'+o.value,icon:PLUS_ICONS.permission,title:o.name||o.value,desc:(o.description||'')+(o.value===current?' · '+L.plusRowCurrent:''),danger:o.danger===true}));$('plusBody').innerHTML='<button class="plus-back" data-plus-back>'+PLUS_BACK_SVG+'<span>'+esc(L.plusBack)+'</span></button><div class="plus-section-title">'+esc(L.plusPermission)+'</div>'+rowHtml({id:'permission-current',icon:PLUS_ICONS.permission,title:L.plusCurrentPermission,desc:current||L.plusPermissionLoading})+rows.map(rowHtml).join('')}
// A permission event or a projection frame can land after the sheet is on screen; without
// this the list keeps the value it was drawn with, which is how "no highlight at all"
// survived the first few seconds of every session.
function refreshPlusPermission(){if(plusView!=='permission'||!permissionOptions.length)return;renderPermissionSheet(permissionOptions)}
async function renderPlusPermission(){plusView='permission';plusSetSearch(false);$('plusBody').innerHTML='<button class="plus-back" data-plus-back>'+PLUS_BACK_SVG+'<span>'+esc(L.plusBack)+'</span></button><div class="plus-section-title">'+esc(L.plusPermission)+'</div><div class="plus-empty">'+esc(L.plusPermissionLoading)+'</div>';let options=[];try{const value=await rpc('permissionPresets.catalog',{});if(Array.isArray(value?.options))options=value.options;permissionDefault=typeof value?.defaultPreset==='string'?value.defaultPreset:''}catch{}if(!options.length)options=[{value:'read-only',name:${scriptJson(zh ? '只读（推荐起步）' : 'Read-only (recommended)')},description:${scriptJson(zh ? '适合先看看 AI 的动作' : 'Watch what the agent does first')}},{value:'workspace-write',name:${scriptJson(zh ? '工作区可写' : 'Workspace write')},description:${scriptJson(zh ? 'AI 可以改工作区里的文件' : 'The agent can edit files in the workspace')}},{value:'danger-full-access',name:${scriptJson(zh ? '完全放开' : 'Full access')},description:${scriptJson(zh ? '不再询问，直接执行' : 'Acts without asking')},danger:true}];if(plusView!=='permission')return;permissionOptions=options;renderPermissionSheet(options)}
// The sheet is a modal: focus moves into it on open and Tab cycles inside it, so a
// phone keyboard cannot walk behind the overlay. Declarative functions, because the
// page tests splice named functions out of this script.
function sheetFocusables(){const sheet=$('plusSheet');if(!sheet)return [];return [...sheet.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el=>!el.closest('[hidden]'))}
function focusSheetStart(){const items=sheetFocusables();if(items.length)items[0].focus()}
function trapSheetFocus(event){const items=sheetFocusables();if(!items.length)return;const first=items[0],last=items[items.length-1],active=document.activeElement,inside=$('plusSheet').contains(active);if(event.shiftKey){if(active===first||!inside){event.preventDefault();last.focus()}}else if(active===last||!inside){event.preventDefault();first.focus()}}
function openPlus(){plusView='root';plusPreviousFocus=document.activeElement;$('plusFilter').value='';plusSetSearch(false);$('plusOverlay').hidden=false;$('plusSheet').hidden=false;requestAnimationFrame(()=>{$('plusOverlay').classList.add('open');$('plusSheet').classList.add('open');focusSheetStart()});$('plus').setAttribute('aria-expanded','true');renderPlusRoot()}
function closePlus(){const xb=plusView;plusView='closing';$('plusOverlay').classList.remove('open');$('plusSheet').classList.remove('open');$('plus').setAttribute('aria-expanded','false');setTimeout(()=>{if(plusView==='closing'){plusView=xb;$('plusOverlay').hidden=true;$('plusSheet').hidden=true;
// Restore focus to the opener only if it is still connected and the user
// has not placed focus elsewhere in the meantime. Suppressed while a native
// file dialog is taking over: stealing focus dismisses it on phones.
const opener=plusPreviousFocus;plusPreviousFocus=null;const suppress=plusSuppressFocusReturn;plusSuppressFocusReturn=false;if(!suppress&&(document.activeElement===document.body||document.activeElement===null)){try{opener?.focus()}catch{}}}},230)}
async function runCommandLine(line){try{const value=await rpc('command.execute',{sessionId:activeSession,line});const result=value&&value.result;
// The host answers a command with a verdict, not a silent 200:
// {commandId, result:{kind:'success'|'error', text}}. Dropping it whole is why
// tapping a permission preset in the "+" sheet looked like nothing happened —
// the switch had landed (or been refused) and only the chat stayed quiet
// (2026-10-14: "权限开关好像没用").
if(result&&result.kind==='error'){showError('chatError',new Error(String(result.text||L.commandFailed)));return}if(result&&typeof result.text==='string'&&result.text)showToast(result.text);await loadHistory(false)}catch(e){showError('chatError',e,L.commandFailed)}}
function fillSlashCommand(name){closePlus();const prompt=$('prompt');prompt.value='/'+name+' ';syncPromptUi();prompt.focus()}
async function exportSession(){closePlus();showToast(L.plusExportRunning);try{const response=await fetch('/api/session-export?sessionId='+encodeURIComponent(activeSession),{cache:'no-store'});if(!response.ok)throw new Error(L.plusExportFailed+' ('+response.status+')');const blob=await response.blob();const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='session-'+String(activeSession||'export')+'.zip';a.rel='noopener';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);showToast(L.plusExportDone,2200)}catch(e){showError('chatError',e)}}
// The sheet belongs to the chat view: a row that arrives after the view came down
  // (a stale tap, or a back gesture that left the chat) has no session to act on.
// 草稿态隐藏的行只剩**真的需要会话 id 才有意义**的三条（compact / 查看当前权限 / 导出
// 都要 agentId 或 activeSession）。goal/plan/feedback 只是往输入框里打字，model 走设置
// 面板（面板已草稿安全），permission 查的是宿主全局目录——按「不增设不解决痛点的限制」
// 一律保留。旧写法是给整抽屉加一道「没会话就先建一个」的门，等于用「建一个空会话」
// 当代价去点亮这些行——2026-10-15 主页幽灵会话就是这么来的（见 draftPending 注释）。
const DRAFT_HIDDEN_ROWS=new Set(['compact','permission-current','export']);async function dispatchPlusRow(id){if(!activeSession&&DRAFT_HIDDEN_ROWS.has(id))return;if(!activeSession&&id.startsWith('preset:')){const name=id.slice('preset:'.length);closePlus();draftSetPermission(name);return}if(id==='file'){renderPlusFile();return}if(id==='pick-image'){plusSuppressFocusReturn=true;closePlus();$('filePickerImage').click();return}if(id==='pick-any'){plusSuppressFocusReturn=true;closePlus();$('filePickerAny').click();return}if(id==='goal'||id==='plan'||id==='feedback'){fillSlashCommand(id);return}if(id==='compact'){closePlus();void runCommandLine('/compact');return}if(id==='permission'){void renderPlusPermission();return}if(id==='permission-current'){closePlus();void runCommandLine('/permission');return}if(id.startsWith('preset:')){const name=id.slice('preset:'.length);closePlus();void runCommandLine('/permission '+name);return}if(id==='model'){closePlus();openSessionSettings();return}if(id==='export'){exportSession()}}
// Send ordering/owner contract (2026-10-18/19) lives verbatim in the top header of test/send-pending-ledger.test.js. @keep
let sendBusy=false;const SEND_KEY='dsh-pocket-glide-send';
function stashSend(sid,item){if(item)pendingSend.set(sid,item);else pendingSend.delete(sid);try{item?localStorage.setItem(SEND_KEY+sid,JSON.stringify(item)):localStorage.removeItem(SEND_KEY+sid)}catch{}}
function stashTake(sid){const item=pendingSend.get(sid)||null;stashSend(sid,null);return item}
function resumeSend(id){let item=pendingSend.get(id)||null;if(!item)try{item=JSON.parse(localStorage.getItem(SEND_KEY+id))||null}catch{}stashTake(id);if(!item||Date.now()-(item.t||0)>6e5)return;if(!item.failed){optimisticPrompts=[item];return}const el=$('prompt');if(item.text&&!el.value){el.value=item.text;syncPromptUi();showToast(L.streamDownFailed,3e3)}}
async function send(){if(sendBusy)return;const promptEl=$('prompt');const text=promptEl.value.trim();const drafts=readyDrafts();if(!text&&!drafts.length)return;if(composerDrafts.some(d=>d.status==='uploading')){showToast(L.draftUploading);return}if(composerDrafts.some(d=>d.status==='failed')){showToast(L.draftFailed);return}try{validateImagesReady()}catch(e){showError('chatError',e);return}const fk=slashExecuteName(text);const parts=attachmentParts();const sendMethod=fk?'command.execute':'session.prompt';if(parts.length&&encodedPromptBytes(text)>rpcBodyCeilingFor(sendMethod)-2048){showError('chatError',new Error(L.attachTooLarge));return}if(fk&&!['goal','plan'].includes(fk)&&parts.length){showToast(L.attachNotAccepted.replace('{command}',fk));return}const sendMode=agentRunning?busyEnter:'queue';const readIntent=typeof followStream==='undefined'?true:followStream;const chips=draftSummary(),afterSeq=latestEventSeq(),sameTextAtSend=currentTranscript().reduce((count,message)=>count+(message.role==='user'&&durableUserPromptText(message)===text?1:0),0);const optimistic={id:String(Date.now())+Math.random(),text,chips,sameTextAtSend,afterSeq,t:Date.now(),images:drafts.filter(d=>d.kind==='image'&&d.data).map(d=>({mediaType:d.mediaType,data:d.data,name:d.name})),queued:agentRunning};optimisticPrompts.push(optimistic);sessionBlank=false;armAwaitingTurn(afterSeq);agentRunning=true;sendBusy=true;syncSettingsControls();promptEl.value='';syncPromptUi();paintMessages($('messages'), messagesWithOptimistic(currentTranscript(),true), {sticky: readIntent, sideEffects: true});lastHistoryKey='';try{const owner=activeSession||await ensureSession();if(!owner)throw new Error(L.failed);stashSend(owner,optimistic);markRowRunning(owner);try{if(fk){await rpc('command.execute',{sessionId:owner,line:text,...(parts.length&&['goal','plan'].includes(fk)?{submittedAttachments:submittedAttachmentParts()}:{})})}else{const content=[...(text?[{type:'text',text}]:[]),...parts];await rpc('session.prompt',{sessionId:owner,mode:sendMode,content,clientTimeZone:Intl.DateTimeFormat().resolvedOptions().timeZone})}}catch(e){stashTake(owner);optimisticPrompts=optimisticPrompts.filter(item=>item.id!==optimistic.id);if(activeSession===owner){clearAwaitingTurn();agentRunning=false;const copy=attachFailureCopy(e);if(copy===L.attachTooLarge)e=new Error(copy);showError('chatError',e);if(!promptEl.value)promptEl.value=text;paintMessages($('messages'), messagesWithOptimistic(currentTranscript(),true), {sticky: readIntent, sideEffects: true});await refreshActiveSessionSummary().catch(()=>{})}else{optimistic.failed=true;stashSend(owner,optimistic);showToast(L.streamDownFailed,3e3)}return}stashTake(owner);if(activeSession!==owner)return;clearSentDrafts();await loadHistory(false)}catch(e){optimisticPrompts=optimisticPrompts.filter(item=>item.id!==optimistic.id);clearAwaitingTurn();agentRunning=false;stopPendingSend(activeSession||undefined);showError('chatError',e);if(!activeSession){if(!promptEl.value)promptEl.value=text;paintMessages($('messages'), messagesWithOptimistic(currentTranscript(),true), {sticky: readIntent, sideEffects: true})}}finally{sendBusy=false;syncPromptUi();syncSettingsControls()}}
function formatBytes(n){n=Number(n)||0;if(n<1024)return n+' B';const units=['KB','MB','GB'];let v=n/1024,i=0;while(v>=1024&&i<units.length-1){v/=1024;i++}return v.toFixed(v<10?1:0)+' '+units[i]}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
// Slash menu: a "/" typed at a word boundary opens the merged catalog of host
// commands and skills. Host commands execute on the host (commands/execute,
// never reaching the model); skills stay plain text, because the skill tool
// intercepts the gesture in the prompt on the host side. Catalogs are cached
// briefly so typing does not refetch on every keystroke.
const qx=1500;
let slashCommands=[],slashSkills=[],slashCatalogReady=false,fj=false,jl=0,iw=null,slashGesture=null,dq=[],cn=0;
function slashBoundaryOk(draft,index){if(index===0)return true;const prev=draft.charAt(index-1);if(/\\s/.test(prev))return true;if(/[\\p{L}\\p{N}_]/u.test(prev))return false;return prev!=='/'&&prev!==':'}
function slashGestureAt(draft,caret){for(let index=caret-1;index>=0;index--){const char=draft.charAt(index);if(char==='/'){if(!slashBoundaryOk(draft,index))return null;const query=draft.slice(index+1,caret);if(/\\s/.test(query))return null;return{start:index,query:query,leading:draft.search(/\\S/)===index}}if(/\\s/.test(char))return null}return null}
// The host parses a command line with this exact shape; the page must agree on
// what counts as a command name or the menu and the runtime drift apart.
function slashCommandName(line){const match=line.match(/^\\/([a-z][a-z0-9_-]*)(?=$|[\\t\\n\\r ])/u);return match?match[1]:null}
function slashHasArgs(line){const trimmed=line.trim();const name=slashCommandName(trimmed);return !!name&&trimmed.slice(name.length+1).trim().length>0}
// Decision table (mirrors the desktop composer): a catalogued command with an
// input hint runs with whatever the user typed; a bare no-input command runs;
// a no-input command carrying trailing text falls through to a normal message,
// exactly like the desktop Enter handler.
function slashExecuteName(text){const trimmed=text.trim();const name=slashCommandName(trimmed);if(!name)return null;if(!slashCatalogReady)return name;const command=slashCommands.find(item=>item&&item.name===name);if(!command)return null;if(command.input)return name;return slashHasArgs(trimmed)?null:name}
function hg(){return Date.now()-jl>qx}
async function loadSlashCatalogs(){if(slashCatalogReady&&!hg())return;if(iw)return iw;const sessionId=activeSession;iw=(async()=>{const answers=await Promise.all([rpc('commands.list',{sessionId:sessionId}).catch(()=>null),rpc('skills.list',{sessionId:sessionId}).catch(()=>null)]);if(activeSession!==sessionId)return;const commands=answers[0];
// skills/list answers {skills:[…]}; commands/list answers the array itself.
const skills=answers[1]&&Array.isArray(answers[1].skills)?answers[1].skills:answers[1];if(Array.isArray(commands))slashCommands=commands.filter(item=>item&&typeof item==='object'&&typeof item.name==='string');if(Array.isArray(skills))slashSkills=skills.filter(item=>item&&typeof item==='object'&&typeof item.name==='string');if(Array.isArray(commands)||Array.isArray(skills)){slashCatalogReady=true;fj=false;jl=Date.now()}else fj=true})().finally(()=>{iw=null});return iw}
function slashBoundaryBonus(name,index){return index===0||name.charAt(index-1)==='-'||name.charAt(index-1)==='_'?8:0}
function slashAlignmentScore(name,query){if(query.length>name.length)return void 0;const fv=Number.NEGATIVE_INFINITY;let previous=Array(name.length).fill(fv);for(let index=0;index<name.length;index++)if(name.charAt(index)===query.charAt(0))previous[index]=1+slashBoundaryBonus(name,index)-index;for(let jy=1;jy<query.length;jy++){const current=Array(name.length).fill(fv);let left=fv,pq=fv,jg=fv;for(const [index,prior] of previous.entries()){if(pq!==fv)jg=Math.max(jg,pq+index-2);if(name.charAt(index)===query.charAt(jy)){const bonus=1+slashBoundaryBonus(name,index);let score=fv;if(left!==fv)score=left+bonus+4;if(jg!==fv)score=Math.max(score,jg+bonus+1-index);current[index]=score}pq=left;left=prior}previous=current}let best=fv;for(const score of previous)best=Math.max(best,score);return best===fv?void 0:best}
function slashRankByName(items,wg){const query=wg.toLowerCase();if(query==='')return items;const ranked=[];items.forEach((item,index)=>{const keys=item.label===void 0?[item.name]:[item.name,item.label];let prefix=false,score;for(const key of keys){const lower=String(key).toLowerCase();const keyScore=slashAlignmentScore(lower,query);if(keyScore===void 0)continue;prefix=prefix||lower.startsWith(query);score=score===void 0?keyScore:Math.max(score,keyScore)}if(score!==void 0)ranked.push({item:item,index:index,prefix:prefix,score:score})});ranked.sort((left,right)=>Number(right.prefix)-Number(left.prefix)||right.score-left.score||left.index-right.index);return ranked.map(match=>match.item)}
function slashMergeRows(query){const lj=slashRankByName(slashCommands,query).map(item=>({name:item.name,kind:'command',desc:String(item.description||''),hint:item.input&&item.input.hint?String(item.input.hint):''}));const taken=new Set(lj.map(row=>row.name));const uv=slashRankByName(slashSkills,query).filter(item=>!taken.has(item.name)).map(item=>({name:item.name,kind:'skill',desc:String(item.description||''),hint:''}));return lj.concat(uv)}
function gw(){const host=$('slashMenu');if(!dq.length){host.innerHTML='<div class="slash-empty">'+esc(slashCatalogReady?L.slashEmpty:fj?L.slashFailed:L.slashLoading)+'</div>';return}host.innerHTML=dq.map((row,index)=>'<button type="button" class="slash-row'+(index===cn?' active':'')+'" role="option" aria-selected="'+(index===cn)+'" data-slash-name="'+esc(row.name)+'" data-slash-kind="'+esc(row.kind)+'"><span class="slash-row-name">/'+esc(row.name)+'</span><span class="slash-row-desc">'+esc(row.desc||row.hint||'')+'</span><span class="slash-row-kind">'+esc(row.kind==='command'?L.slashKindCommand:L.slashKindSkill)+'</span></button>').join('')}
function gk(){$('slashMenu').hidden=true;slashGesture=null;dq=[];cn=0}
function refreshSlashMenu(){const prompt=$('prompt');const host=$('slashMenu');const gesture=slashGestureAt(prompt.value,prompt.selectionStart===null?prompt.value.length:prompt.selectionStart);slashGesture=gesture;if(!gesture||!activeSession){host.hidden=true;return}host.hidden=false;dq=slashMergeRows(gesture.query);cn=0;gw();if(!slashCatalogReady||hg()){void loadSlashCatalogs().then(()=>{if(host.hidden)return;const current=slashGestureAt(prompt.value,prompt.selectionStart===null?prompt.value.length:prompt.selectionStart);if(!current)return;slashGesture=current;dq=slashMergeRows(current.query);cn=0;gw()})}}
function pv(prompt){return prompt.selectionStart===null?prompt.value.length:prompt.selectionStart}
function kx(name){const prompt=$('prompt');const caret=pv(prompt);const gesture=slashGestureAt(prompt.value,caret);const start=gesture?gesture.start:Math.max(0,prompt.value.lastIndexOf('/'));prompt.value=prompt.value.slice(0,start)+'/'+name+' '+prompt.value.slice(caret);const next=start+name.length+2;try{prompt.setSelectionRange(next,next)}catch{}syncPromptUi();gk();prompt.focus()}
function pickSlashRow(name,kind){if(kind==='command'){const command=slashCommands.find(item=>item&&item.name===name);if(command&&!command.input){const prompt=$('prompt');const caret=pv(prompt);const gesture=slashGestureAt(prompt.value,caret);if(gesture){prompt.value=prompt.value.slice(0,gesture.start)+prompt.value.slice(caret);syncPromptUi()}gk();void runCommandLine('/'+name);return}}kx(name)}
function slashMenuKeydown(event){if($('slashMenu').hidden)return false;if(event.key==='Escape'){event.preventDefault();gk();return true}if(event.key==='ArrowDown'||event.key==='ArrowUp'){if(!dq.length)return false;event.preventDefault();cn=(cn+(event.key==='ArrowDown'?1:dq.length-1))%dq.length;gw();return true}if(event.key==='Enter'||event.key==='Tab'){const row=dq[cn];if(!row)return false;event.preventDefault();pickSlashRow(row.name,row.kind);return true}return false}
// Keyboard handling: only a real height change (keyboard show/hide) may resize
// the shell. visualViewport "scroll" fires many times while panning and must NOT
// relayout or fight the browser's own input scrolling (that was the focus jank).
let viewportRaf=0,lastAppHeight=0,viewportFillTimer=null,kbLastPx=0
const KB_DEAD_PX=4
// 0.4.22: Android/Chromium declares interactive-widget=resizes-visual, so the layout
// viewport (and 100dvh) stays put while the keyboard shows -- nothing is re-clamped
// and the transcript never jumps (resizes-content squeezed it, then the browser
// snapped back +56px at the end of the animation; docs/F真机判读-20261011.md).
// The composer stack lifts above the keyboard via --kb instead. Apple WebKit ignores
// interactive-widget entirely and keeps driving --app-height from visualViewport.
const appleTouchDevice=/iP(hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)
// 键盘抬起量：布局视口不再被压缩（resizes-visual），于是由我们把输入区整叠搬到键盘上方。
// offsetTop 也减掉：浏览器自己 pan 过视口时不能重复抬一次。iOS 不读它（那里 --app-height 已经缩过）。
function applyKeyboardLift(){const st=document.documentElement.style;if(appleTouchDevice){st.setProperty('--kb','0px');return}const vv=window.visualViewport;const px=vv?Math.max(0,Math.round(innerHeight-vv.height-vv.offsetTop)):0;if(px&&Math.abs(px-kbLastPx)<KB_DEAD_PX)return;kbLastPx=px;probeMark('kb');st.setProperty('--kb',px+'px')}
function applyViewportHeight(){viewportRaf=0;if(!appleTouchDevice)return;const viewport=window.visualViewport;const h=Math.round(viewport?.height||window.innerHeight);if(h&&h!==lastAppHeight){lastAppHeight=h;document.documentElement.style.setProperty('--app-height',h+'px')}}
// M21: a taller viewport (rotation, keyboard dismiss, split-screen change) leaves the
// transcript short of the bottom until the next stream event, and the fill loop only
// runs when something else calls it. Debounce once after the resize settles and ask it
// to top the viewport up. Feature-detected, not a driver: on a device whose layout
// viewport already tracks the keyboard this is a no-op whenever the transcript still
// overflows, and it never touches --app-height (that stays Apple-only above).
// 滚动时序埋点（0.4.25 起常设）：默认不动作，只有 URL 带 ?probe 或本地凭据仍在期内才记。
// 记的是「同一次键盘收放里，谁在动 scrollTop」：rz=视口变化那一拍，rs=锚点复原真写了 scrollTop，
// sc=一次真 scroll，on=已 armed。四者落在同一条时间线上，才分得清「一段运动」还是「钳一下再推一下」，
// 也才答得出「为什么没数据」。判据与踩坑全文在 docs/F真机判读-20261011.md。
// 标记必须持久化：本仓的 SW／离线路径会自己拿查询参数改写 URL（实测装的是 /?revalidate=1），
// 只看 location.search 会在第二次装载时失明。存一份 6 小时到期的凭据，到期自己消失，不用谁记得去关。
var PROBE_ON=false,probeBuf=[],hv=null,probeLastTop=null,probeLastAt=0,probeDropped=0,followReArmAllowedAt=0;
// 保真度三个旋钮（0.4.45 返工③：上一版「遥测显示稳定」不可信——甩动最密的开头段
// 正好在被挤掉的那一侧，跳发生在看不见的地方）。
// PROBE_MAX 30→120 —— 一次甩动的 scroll 事件几十条起步（实测 370ms 就满 30 条）。
//   上限不能再高：桥侧正文截 4096 字符、每条样本约 28 字符，300 条会整批被截掉，
//   那只是换了一种丢样。溢出不再静默——攒一条 'lost@累计' 样本，丢样本身成为可见事实。
// PROBE_FLUSH_MS 1500→900 —— 必须 **大于** 桥侧 800ms 的落盘节流（lib/bridge.js:4565），
//   否则连着两批被节流丢掉，等于又少一段时间线；900ms 保证相邻两批都不会撞闸。
const PROBE_MAX=120,PROBE_FLUSH_MS=900,PROBE_JUMP_PX=200,PROBE_JUMP_GAP_MS=250;
// 开关权威值只在带 probeEnabled 的文档里注入 head（var __P=0/1）；静态 /app.js、PIN 页、
// reconnect 页都没有它。这里取 window.__P 而不是裸 __P：裸标识符在未声明的作用域里抛
// ReferenceError，被同一行的 catch 吞掉，那些页面上的探针就恒关、凭据也不清（V9 不许
// 改成恒关）。undefined 由代码显式走老规则，不靠 catch 兜。
try{const a=window.__P,e=+(localStorage.getItem('pocketProbe')||0);if(a===1||a!==0&&(/[?&]probe/.test(location.search)||Date.now()<e)){PROBE_ON=true;localStorage.setItem('pocketProbe',String(Date.now()+216e5))}else localStorage.removeItem('pocketProbe')}catch{}
if(PROBE_ON)setTimeout(()=>probeMark('on'),300)
function probeMark(tag){if(!PROBE_ON)return;const b=$('messages');if(!b)return;const vv=window.visualViewport,perf=Math.round(performance.now()),top=Math.round(b.scrollTop);if(probeLastTop!==null&&perf-probeLastAt<PROBE_JUMP_GAP_MS&&Math.abs(top-probeLastTop)>=PROBE_JUMP_PX)probeBuf.push('jk@'+perf+'|'+(top-probeLastTop));probeLastTop=top;probeLastAt=perf;probeBuf.push(tag+'@'+perf+'|'+top+'|'+Math.round(b.scrollHeight)+'|'+b.clientHeight+'|'+Math.round(innerHeight)+'|'+Math.round(vv?vv.height:0)+'|'+Math.round(vv?vv.offsetTop:0)+'|'+(b.__readerScroll===undefined?'-':b.__readerScroll?1:0)+'|'+(Date.now()<followReArmAllowedAt?1:0));if(probeBuf.length>PROBE_MAX){probeBuf.shift();probeDropped++}if(hv===null)hv=setTimeout(probeSend,PROBE_FLUSH_MS)}
// pt＝整屏重绘的形状样本 pt@perf|n|prev|post|fl：n=这次传入条数，prev=上次真
// 画出的节点数（跨调用记账），post=这次 DOM 里的 .message 数；fl 位 1=容器可见、
// 2=子代理视图、4=调用方要求贴底、16=followStream 仍开。probeMark 只记几何，
// 形态 F（重绘后 sh 塌 0）与形态 I（同一会话暴缩 −909px）分不出成因：n>0 而
// post=0 ⇒ 渲染产物为空；post<prev ⇒ 数组真缩了；fl 无 1 ⇒ 整块是被换视图拆掉的。
function paintProbe(n,fl){if(typeof PROBE_ON==='undefined'||!PROBE_ON)return;const b=$('messages');if(!b||!probeBuf.push)return;const post=b.querySelectorAll(':scope > .message').length,prev=paintProbe._n|0;paintProbe._n=post;probeBuf.push('pt@'+Math.round(performance.now())+'|'+n+'|'+prev+'|'+post+'|'+(fl|0));if(probeBuf.length>PROBE_MAX){probeBuf.shift();probeDropped++}if(hv===null)hv=setTimeout(probeSend,PROBE_FLUSH_MS)}
function probeSend(){hv=null;if(!probeBuf.length)return;if(probeDropped)probeBuf.push('lost@'+probeDropped);const body=probeBuf.join(' ');probeBuf.length=0;try{fetch('/api/mobile-probe',{method:'POST',headers:{'content-type':'text/plain'},body}).catch(()=>{})}catch{}}
function scheduleViewportFill(){probeMark('rz');if(viewportFillTimer!==null)clearTimeout(viewportFillTimer);viewportFillTimer=setTimeout(()=>{viewportFillTimer=null;if(typeof ensureTranscriptFilled==='function')void ensureTranscriptFilled()},150)}
function scheduleViewport(){applyKeyboardLift();if(viewportRaf)return;if(!appleTouchDevice){scheduleViewportFill();return}viewportRaf=requestAnimationFrame(()=>{applyViewportHeight();scheduleViewportFill()})}
let pgVis=null;
function reportPageVisibility(force){const visible=typeof force==='boolean'?force:(document.visibilityState?document.visibilityState==='visible':!document.hidden);if(pgVis===visible)return;pgVis=visible;const body=JSON.stringify({visible}),url='/api/page-visibility';try{if(navigator.sendBeacon&&navigator.sendBeacon(url,body)&&visible)return}catch{}try{fetch(url,{...HPOST,body,keepalive:true}).catch(()=>{})}catch{}}
document.addEventListener('visibilitychange',()=>{syncQuestionVisibility();reportPageVisibility();if(document.hidden){tabWasHidden=true;mw=Date.now();clearTimeout(poll);poll=null;pauseEventPolling();stopListPoll();return}mw=0;idlePollMs=HISTORY_POLL_IDLE_MS;syncComposerHeight();reopenRealtime();if(activeSession){void loadHistory(false)}else{if(tabWasHidden)void resumeOnReturn();startListPoll()}void checkConnection()});
window.addEventListener('pageshow',event=>{reportPageVisibility();if(event.persisted&&!activeSession){mw=0;void resumeOnReturn()}});
// The ledger's last sync rides the page's last breath: keepalive fetch is the one
// request a browser completes after the document starts going away, and pagehide
// is the one signal that fires for both the app switch and the close.
window.addEventListener('pagehide',()=>{reportPageVisibility(false);flushOpenedMapSync()});
window.addEventListener('focus',()=>reportPageVisibility());
window.addEventListener('blur',()=>reportPageVisibility(false));
document.addEventListener('freeze',()=>reportPageVisibility(false));
document.addEventListener('resume',()=>reportPageVisibility());
reportPageVisibility();
window.visualViewport?.addEventListener('resize',scheduleViewport);window.addEventListener('resize',scheduleViewport);applyViewportHeight();applyKeyboardLift();
const CV_ON=(()=>{try{return !/[?&]cv=0/.test(location.search)&&(/[?&]cv=1/.test(location.search)||Date.now()<(+localStorage.getItem('pocketCv')||0))}catch{return false}})();
function applyContentVisibility(){const b=$('messages');if(!b||!CV_ON)return;try{localStorage.setItem('pocketCv',String(Date.now()+216e5))}catch{}if(!CSS.supports('content-visibility','auto')){probeMark('cvna');return}b.classList.add('cv')}
// F-01: 必须在 const CV_ON 之后调用——const 不提升，挂早了整段装配不执行。
applyContentVisibility();
history.replaceState({view:'sessions'},'');
// The landing is always the workspace list now (0.4.36「默认点链接就进主页面」):
// the document renders as the list view and the single replaceState entry below
// IS the anchor the back button and the edge swipe expect.
window.addEventListener('popstate',event=>handleHistory(event.state));
  $('workspaces').onclick=e=>{const card=e.target.closest('.ws-card');if(!card)return;const wsId=card.dataset.ws,btn=e.target.closest('button[data-action]');if(!btn)return;const action=btn.dataset.action;if(action==='new'){e.stopPropagation();if(wsId)startDraftChat(wsId)}else if(action==='toggle'){if(expandedWsIds.has(wsId))expandedWsIds.delete(wsId);else expandedWsIds.add(wsId);rt(titleRowsOnScreen())}else if(action==='more'){const rows=card.querySelectorAll('.task-row').length;revealedLists.set(wsId,(revealedLists.get(wsId)||rows)+MORE_ROWS);const revealed=titleRowsOnScreen();if(titleMissing(revealed).length)void titlesWithin(revealed).then(()=>renderWorkspaces());else renderWorkspaces()}else if(action==='pin'){e.stopPropagation();const rows=card.querySelectorAll('.task-row').length;if(wsId&&rows&&!revealedLists.has(wsId))revealedLists.set(wsId,rows);void togglePin(btn.dataset.pin)}else if(action==='hidden'){const k=wsId+'#hidden';if(revealedLists.get(k))revealedLists.delete(k);else revealedLists.set(k,1);renderWorkspaces()}else if(action==='open'){void openSession(btn.dataset.id,'',false,true,btn.dataset.bot?{expectBot:btn.dataset.bot}:null)}};
  $('workspaces').onpointerdown=e=>{const open=e.target.closest('button[data-action="open"]');if(open)prefetchSession(open.dataset.id)};
  // Pull-older: dragging down at the top edge loads the previous page. The list
  // follows the finger with resistance and springs back on release, and holds a
  // small offset while the page is in flight so the gesture stays acknowledged.
  // There is deliberately no ring above the list any more. Instead the hint row
  // above the list narrates the gesture itself: idle while pulling, armed once
  // releasing would accept, busy while a page is in flight, and when nothing
  // older can be asked for at all it names that end state instead of promising
  // a release that would fetch nothing.
  // The arming distance is short on purpose (live report 2026-10-10): at 72px of
  // damped travel the reader had to overshoot ~144px of finger, and a hard flick
  // that landed on the top edge still answered "keep pulling". 26px arms past the
  // finger jitter, and arming is one-way within a drag — only pushing the finger
  // back above its own start point cancels it.
  (()=>{const box=$('messages'),hint=$('pullHint'),THRESHOLD=26,MAXPULL=88,HOLD=44;let active=false,wj=0,pulled=0,ready=false;
  function hintText(state){if(!hint)return;if(!state){hint.className='pull-hint';hint.textContent='';return}const inert=!olderHasMore&&(transcriptHasContent()||olderExhausted),busy=state==='loading'&&!inert,armed=!inert&&state==='armed';hint.className='pull-hint visible'+(busy?' loading':armed?' armed':'');const html='<span class="older-spin" aria-hidden="true"></span><span>'+esc(inert?transcriptHasContent()?L.olderStart:L.olderExhausted:busy?L.olderLoading:armed?L.pullRelease:L.pullHint)+'</span>';if(hint.innerHTML!==html)hint.innerHTML=html}
  function setPull(px){box.style.transform=px?'translateY('+px+'px)':''}
  function settle(){hintText('');box.classList.add('animating');setPull(0);setTimeout(()=>{if(!active)box.classList.remove('animating')},320)}
  box.addEventListener('touchstart',e=>{if(active||olderBusy||olderRunBusy)return;if(box.scrollTop>0)return;if(!olderHasMore&&!olderEvents.length&&transcriptHasContent())return;active=true;wj=e.touches[0].clientY;pulled=0;ready=false;hintText('');box.classList.remove('animating');box.classList.add('pulling')},{passive:true});
  box.addEventListener('touchmove',e=>{if(!active)return;const dy=e.touches[0].clientY-wj;if(dy<=0){if(pulled){pulled=0;ready=false;setPull(0);hintText('')}return}pulled=Math.min(dy*.5,MAXPULL);if(pulled>=THRESHOLD)ready=true;hintText(ready?'armed':'idle');setPull(pulled)},{passive:true});
  function end(){if(!active)return;active=false;box.classList.remove('pulling');if(!ready||!olderHasMore&&(transcriptHasContent()||olderExhausted)){settle();return}ready=false;box.classList.add('animating');setPull(HOLD);hintText('loading');void loadOlder().finally(settle)}
  box.addEventListener('touchend',end,{passive:true});box.addEventListener('touchcancel',end,{passive:true});
  box.addEventListener('transitionend',()=>{if(!active)box.classList.remove('animating')})})();
  $('syncOverlay').onclick=e=>{if(e.target.closest&&e.target.closest('[data-reload]'))retryTranscriptLoad()};
  $('messages').onclick=e=>{const ap=e.target.closest('[data-approve]');if(ap){if(!ap.disabled){const aid=ap.getAttribute('data-approve');const btns=[...document.querySelectorAll('[data-approve="'+aid+'"]')];for(const b of btns)b.disabled=true;void rpc('bot.approval',{id:aid,choice:ap.getAttribute('data-choice')}).then(()=>{void loadListData().catch(()=>{})}).catch(er=>{const stale=er&&er.errorCode==='bot/stale';if(stale){approvalDone.add(aid);showToast(L.approvalExpired);void loadHistory(false)}else{for(const b of btns)b.disabled=false;showToast(L.approvalFailed)}})}return}const older=e.target.closest('[data-older]');if(older&&!older.disabled){void requestMore();return}if(e.target.closest('[data-reload]')){retryTranscriptLoad();return}}
  // ---- Scroll follow + dual anchors (2026-10-07-feat-pocket-smart-scroll-anchors).
  // followStream IS the state machine: while the reader sits within
  // SCROLL_FOLLOW_PX of the bottom the transcript sticks to every paint; one
  // scroll that leaves that band unlocks it, and only an explicit jump back (the
  // ↓ button, a send, or scrolling home) re-arms it. The decisions live in named
  // organs so the tests can run the table without a browser; this block only
  // wires them to the DOM. A touch drag produces scroll events like any other
  // scroll, so there is deliberately no separate touchmove listener.
  const SCROLL_FOLLOW_PX=120,JUMP_EDGE_PX=4,CV_TAIL_KEEP=8,JUMP_PROMPT_PAD_PX=54;
  // 重新进入跟随带要比「留在带内」严格得多（2026-10-22 用户口述「往上滑的时候已经停止了，
  // 但是屏幕在抖：往下抖一下、再往上抖一下」）。静止阅读时流式每帧把 scrollHeight 抬高几十
  // 像素，距底距离就在 120px 的带沿上反复穿越：一次程序性滚动的重判按 isNearBottom 把跟随
  // 重新打开 → 下一帧贴底（内容上移）→ 再下一帧锚点复原（内容下移），屏幕上就是连抖。
  // 真机遥测同日：jk 交替 ±286/±437/±466px、ts 钉底 154 次、rs 锚点复原 8 次。
  // 所以已经在跟随时仍用带宽判「是否离开」，已经停下时必须几乎贴到底才重新跟上——读者自己
  // 滑回底部能落到 24px 内，而流式把内容撑高 30px 不会把他重新粘住。
  const FOLLOW_REARM_PX=24;
  let followStream=true,fx=false,topEdgeArmed=true;
  function transcriptDistance(box){return box.scrollHeight-box.scrollTop-box.clientHeight}
  // A pixel band cannot mean "the reader left" on a tall transcript and a short one
  // alike (the comment further down says so for the buttons; isNearBottom never got
  // the same treatment). Two live readings made that concrete: the keyboard closing
  // grows the viewport by 285px while the reader sits still, and a re-layout moves
  // scrollHeight between 2115 and 4701 with scrollTop clamped along with it — either
  // one drops the distance under 120px and the next message sticks the reader to the
  // bottom (8 probes on 2026-10-11, worst 13042px). So the band is now "the shorter
  // of one screen and SCROLL_FOLLOW_PX", measured against the settled height rather
  // than the one that is about to be repainted: opening a conversation fetches 30
  // records and paints them, which can multiply scrollHeight by 2.2 AFTER the
  // distance was read, turning a real 338px-away reader into a "near bottom" one.
  // A short transcript whose entire scroll range is one screen has no position worth
  // defending, so it keeps the plain band.
  let lastDistance=0,lastScrollHeight=0;
  function settledTranscriptHeight(){const box=$('messages');return box&&box.scrollHeight?box.scrollHeight:lastScrollHeight}
  function qd(){return $('messages')}
  function isNearBottom(box){const dist=transcriptDistance(box);lastDistance=dist;lastScrollHeight=box.scrollHeight;const settled=settledTranscriptHeight();return dist<=Math.min(SCROLL_FOLLOW_PX,Math.round(settled/2))}
  // 「能不能重新开始跟随」比「还在不在带里」严：带内 120px 允许继续跟，停下后要回到 24px
  // 以内才重新跟上（带本身小于 24px 的短转录按带宽走，免得永远回不来）。
  function canRearmFollow(box){const dist=transcriptDistance(box);const settled=settledTranscriptHeight();const band=Math.min(SCROLL_FOLLOW_PX,Math.round(settled/2));return dist<=Math.min(FOLLOW_REARM_PX,band)}
  // The scroll listener re-arms followStream from the raw geometry. Only the reader's
  // own scroll may do that: a programmatic write (every paint, every anchor restore,
  // every settle loop) fires a real scroll event with the same trusted flag off, and
  // a re-layout clamping scrollTop fires a trusted one the reader never asked for.
  // Both used to re-arm follow behind his back. The window is 250ms, longer than the
  // longest settle chain in this file (settlePromptJump 4x100ms, settleOlderShift
  // 4x120ms), and a frame that arrives inside it is followed explicitly instead.
  let pendingFollowFrame=false,followReArmTimer=null;
  // 返工③（m03371 之后定位，代码可见）：本窗口的 250ms 只对「一条链只跑 tries 次」成立。
  // 流式期间 patchLastStreamMessage 每个 token 帧都调本函数（token 间隔 < 250ms），
  // settleTailStick 每 120ms 调一次——两条都在给自己无限续期。后果：滚动监听里
  // 「Date.now()>=followReArmAllowedAt」永不成立，followStream 冻在 true，读者上滑被
  // 下一帧拽回底＝橡皮筋（用户 m03049/m03290「到处乱飘」「点上下按钮也跳」）。
  // pendingFollowFrame 那面旗只在 applyHistory（历史轮询）里消费——纯滑动不产生新数据，
  // 没有 applyHistory，旗就永远躺在那儿。所以窗口到点必须自己醒一次。
  function programmaticScroll(){followReArmAllowedAt=Date.now()+250;if(followReArmTimer!==null)return;followReArmTimer=setTimeout(()=>{followReArmTimer=null;const live=typeof $==='function'?$('messages'):null;if(!live||typeof isNearBottom!=='function'||typeof followStream==='undefined')return;if(typeof probeMark==='function')probeMark('ra');followStream=followStream?isNearBottom(live):canRearmFollow(live);if(!followStream&&typeof readTranscriptAnchor==='function')transcriptAnchor=readTranscriptAnchor(live);pendingFollowFrame=false},280)}
  function answerAnchorEl(box){const rows=box.querySelectorAll(':scope > .message.assistant');for(let index=rows.length-1;index>=0;index-=1){const row=rows[index];if(row.querySelector('.process-line'))continue;if(anchorTopOf(box,row)<box.scrollTop-JUMP_EDGE_PX)return row}return null}
  function anchorTopOf(box,anchor){return anchor.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop}
    // <!--ship-strip-->
  // Each button is gated on ITS OWN target and neither displaces the other (the old
  // mutual exclusion swapped the identity of the tile mid-gesture: same spot,
  // opposite destination). ↑ is the nearest answer ABOVE the fold, so it stays as
  // long as there is somewhere left to climb to — it used to demand a full screen of
  // separation and vanished the moment the reader passed his last question. ↓ still
  // waits ANCHOR_LATEST_SCREENS because it jumps to the very end, and both keep the
  // 2026-10-09 gate that nothing lights on the bottom screen however tall the answer
  // is. Screens, not pixels: one pixel count cannot mean "the reader left" on a tall
  // transcript and a short one alike.
  // SUPERSEDES the two paragraphs above (user, 2026-10-10: 「别搞这么复杂了…统一时间逻辑」):
  // ONE gate for both buttons, opening the moment the reader leaves the follow band and
  // closing when they are back in it. ↓ = back to the bottom. ↑ = the answer right above
  // me, and because the jump lands that answer's first line at the top of the viewport,
  // the next press finds the answer above it — N presses walk back N of the AI's answers.
  // No lead-in distance for ↓, no full-screen separation for ↑ (that clause is what made
  // ↑ keep vanishing).
  // ↑ TARGET CHANGED (user, 2026-10-13: 「我的意图应该是要回到 AI 发的最后那段总结性的
  // 话之前…不想往上翻」): it used to land on the reader's own question row, which answered
  // "who asked", not "what was said". The session opens at the very end, so what the reader
  // is missing is the answer he just scrolled past; the anchor is now the nearest assistant
  // TEXT row above the fold. Turn-process fold cards are excluded twice over — a completed
  // card is a bare details outside .message, and a live one carries no answer text.
  // No anchor means "there is no answer above me": do NOT fall back to the question row.
    // <!--ship-strip-end-->
  function anchorVisibleState(dist,anchorAbove){const away=dist>SCROLL_FOLLOW_PX;return{latest:away,prompt:away&&!!anchorAbove}}
  // ↑ ＝ 把正在读的那段回答的顶放回视口顶；亮不亮只看上方还有没有正文回答，更早历史归下拉手势。
  function syncScrollAnchors(){const latest=$('jumpLatest'),prompt=$('jumpPrompt'),box=$('messages');if(!latest||!prompt||!box)return;const state=anchorVisibleState(transcriptDistance(box),!!answerAnchorEl(box));latest.classList.toggle('show',state.latest);prompt.classList.toggle('show',state.prompt)}
  // content-visibility tagging: everything but the last CV_TAIL_KEEP messages is
  // history the browser may skip rendering until scrolled to. The tail stays
  // untagged so the streaming edge (and the jump targets beside it) never
  // re-estimate its height mid-scroll.
  function markHistoryTail(messages){const count=Array.isArray(messages)?messages.length:0,keep=typeof CV_TAIL_KEEP==='number'?CV_TAIL_KEEP:8;for(let i=0;i<count;i+=1){const message=messages[i];if(message)message._history=i<count-keep}}
  // A fling that lands on the top edge is itself the request to read older
  // messages, so it loads a page without asking for a second, careful drag
  // (2026-10-10). Edge-triggered: the latch only re-arms after the reader has
  // actually left the top, so one arrival fetches one page — and the scroll
  // restore inside fetchOlderPage moves scrollTop off zero by itself, so the
  // page the reader was looking at never jumps under them.
  // 三道新门（卡 2026-10-14-feature-pocket-手机八问收敛 工序1，m00001⑥）：这条边缘触发只认
  // 「读者自己滑上来的」。贴底跟随中（followStream）的人根本没在看顶部；没有可滚范围
  // （scrollHeight<=clientHeight）时 scrollTop 恒为 0，那是布局事实不是滚动动作；
  // 以及 programmaticScroll 的 250ms 静默窗内——innerHTML 重建 + content-visibility 估算
  // 让 scrollHeight 回落、浏览器把 scrollTop 钳到底（甚至钳到 0）时派发的是真 scroll 事件，
  // 旧代码把它当成一次甩到顶的手势，于是「滑到底突然跳到最上面、显示正在加载更早消息」。
  // 被这三道门挡下时不消耗 latch：窗过去之后读者若真的停在顶上，照样能触发一次。
  function topEdgePull(box){probeMark('sc');if(box.scrollTop>0){topEdgeArmed=false;return}if(topEdgeArmed)return;if(followStream)return;if(box.scrollHeight<=box.clientHeight+8)return;if(Date.now()<followReArmAllowedAt)return;topEdgeArmed=true;if(!activeSession||olderBusy||olderRunBusy||earlierBusy)return;void requestMore()}
  // 视野锚点：转写本行没有身份属性，所以锚点是「第几行 + 距盒顶几像素」。深滚实测
  // （docs/HANDOFF-手机8问-EF追加取证-20261011.md §5）：整段重建时 112 行 msg-hist 全退回
  // 120px 估算，scrollHeight 6473 掉到 4576，人看的那一行从 index 61 窜到 113——不是被钳到底
  // （scrollTop 没触到 max），是位置丢了。拿「塌缩之前量的距底距离」去复原是错的（上一轮栽在
  // 这）：必须在写完 innerHTML 之后、用同一份量测复原。补页那条路自己管滚动，跳过一次。
  let transcriptAnchor=null,skipAnchorOnce=false;
  function readTranscriptAnchor(box){const rows=box.querySelectorAll(':scope > .message');const top=box.getBoundingClientRect().top;for(let index=0;index<rows.length;index+=1){const rect=rows[index].getBoundingClientRect();if(rect.bottom>top+2)return{index:index,offset:Math.round(rect.top-top)}}return null}
  // 重渲中间态的行数可能比锚点记录时少（实测 AI 推进来那刻 scrollHeight 2274、真实内容 3562+）。
  // 此时不取 Math.min 钳到的末行——那一行的位置和锚点毫无关系，照它写 scrollTop 等于把视图
  // 推到别处再拉回来（真机现象：抖一下就扯过去）。行数不够就跳过这次写入，交 120ms 重试。
  function restoreTranscriptAnchor(box,anchor,tries,turn){if(!anchor)return false;if(turn===undefined){turn=(box.__settleTurn||0)+1;box.__settleTurn=turn}const rows=box.querySelectorAll(':scope > .message');if(!rows.length)return false;let wrote=null;if(anchor.index<rows.length){const rect=rows[anchor.index].getBoundingClientRect();const delta=Math.round(rect.top-box.getBoundingClientRect().top-anchor.offset);if(Math.abs(delta)>2){box.scrollTop=Math.max(0,Math.round(box.scrollTop+delta));wrote=box.scrollTop;if(typeof probeMark==='function')probeMark('rs')}}transcriptAnchor=anchor;const left=tries===undefined?3:tries;if(left>0)setTimeout(()=>{const live=$('messages');if(live&&live.isConnected&&live.__settleTurn===turn&&!followStream){
    // R1：读者自己挪走且已离开跟随带 → 不再拽回（细节与真机取证见 test/pick-toggle-anchor-restore.test.js）。
    if(wrote!==null&&Math.abs(live.scrollTop-wrote)>2&&live.scrollHeight-live.scrollTop-live.clientHeight>SCROLL_FOLLOW_PX){if(typeof probeMark==='function')probeMark('rx');return}
    restoreTranscriptAnchor(live,anchor,left-1,turn)}},120);return true}
  // 补页对位要重瞄几轮，和上面那条重试不是一回事：这里量的是「补进来的旧行」。
  // 旧行是 content-visibility:auto（每行按 120px 估算），刚拼完量到的 scrollHeight
  // 是估的；继续上滑时行被真渲染、高度再变一次，视口跟着动（真机现象：加载历史时
  // 滑动会跳几下）。所以拼完当场对一次位不够，要在估高变真高的那几个时点各量一次，
  // 每次都拿当下重新读的锚点当基准，只认超过 2px 的偏差（抖动本身是几像素级）。
  function settleOlderShift(box,anchor,tries,turn){if(!anchor||tries<=0)return;if(turn===undefined){turn=(box.__settleTurn||0)+1;box.__settleTurn=turn}const live=$('messages');if(!live||!live.isConnected||live!==box||live.__settleTurn!==turn)return;if(typeof followStream!=='undefined'&&followStream)return;const rows=box.querySelectorAll(':scope > .message');if(anchor.index>=rows.length)return;const rect=rows[anchor.index].getBoundingClientRect();const delta=Math.round(rect.top-box.getBoundingClientRect().top-anchor.offset);if(Math.abs(delta)>2){if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=Math.max(0,Math.round(box.scrollTop+delta));if(typeof probeMark==='function')probeMark('ol');transcriptAnchor=readTranscriptAnchor(box)}setTimeout(()=>settleOlderShift(box,transcriptAnchor,tries-1,turn),120)}
    // <!--ship-strip-->
  // 「刚进去没滚到底」的另一半（卡 2026-10-14-feature-pocket-手机八问收敛 工序1，m00001⑥⑨）：
  // 贴底写入当场生效，但上面的行当时可能还没有真实高度（旧行曾是 content-visibility:auto 的
  // 120px 估算高，该声明已于 2026-10-15 撤除），随后几帧被真渲染，
  // scrollHeight 继续长（深会话实测 1785→3465→5138）。浏览器只钳「超出新最大值」的 scrollTop，
  // 增长方向不会把人带到底——于是 paint 之后仍然悬在半屏。settleOlderShift 是补页的对位，
  // 这里要的是对底：每 120ms 重新量一次距底，只要还跟着流就再钉一次，直到估算高度稳定。
  // programmaticScroll 每轮都上膛：这些写入派发的真 scroll 不许被当成读者的滚动而解除 follow。
  // 三条延时链必须认一个「最近上膛者赢」的令牌（手机八问收敛 返工③，m02164）。
  // 遥测实证（pocket.log 的 kbprobe，2026-10-14 本地 22:14:30 与 22:14:43 两段）：ts 与 ol 在同一毫秒
  // 交替出现、scrollTop 反复横跳 ±3071px（sh=12425 长会话）与 ±468px（sh=942 短会话）各 3 次——
  // 贴底链每轮把 scrollTop 写成 scrollHeight（底），补页链每轮把锚点行复位回去，两条 setTimeout 链
  // 无人互斥地争同一个 scrollTop，画面就是「到处乱飘」。所以令牌挂在盒元素上（box.__settleTurn）：
  // 入口调用（turn 未传）自增并上膛；重试带着自己那次的 turn 回来，令牌已被别人夺走就直接终止。
  // 另加一道范围门：scrollHeight<=clientHeight+8 时没有可钉的底部（遥测 ts→ts dSt=-1379 dSh=-2115
  // 后 st=0 sh=0 ch=0 出现两次＝盒整段塌成一屏或被隐藏），继续写只会在盒重新展开时把人甩到未知位置。
    // <!--ship-strip-end-->
  function settleTailStick(box,tries,turn,pinned){if(tries<=0)return;if(turn===undefined){turn=(box.__settleTurn||0)+1;box.__settleTurn=turn;if(pinned===undefined)pinned=box.scrollTop}setTimeout(()=>{const live=$('messages');if(!live||!live.isConnected||live!==box||typeof followStream!=='undefined'&&!followStream)return;if(live.__settleTurn!==turn)return;if(pinned!==undefined&&live.scrollTop<pinned-2&&live.scrollHeight-live.scrollTop-live.clientHeight>SCROLL_FOLLOW_PX){if(typeof followStream!=='undefined')followStream=false;if(typeof readTranscriptAnchor==='function')transcriptAnchor=readTranscriptAnchor(live);if(typeof probeMark==='function')probeMark('rl');return}if((typeof questionReserve==='function'?live.scrollHeight-questionReserve(live):live.scrollHeight)<=live.clientHeight+8)return;if(typeof programmaticScroll==='function')programmaticScroll();live.scrollTop=typeof tailScrollTop==='function'?tailScrollTop(live):live.scrollHeight;const written=live.scrollTop;if(typeof probeMark==='function')probeMark('ts');settleTailStick(live,tries-1,turn,written)},120)}
  // 返工③补：settleTailStick 的令牌与范围门（上面 8 行注释是理由）。三个函数的沙箱行为测试在
  // test/pick-toggle-anchor-restore.test.js（buildSettle/buildRestore 的 box 带 __settleTurn 初始值）。
  // 键盘收/放：布局视口一变高，可滚范围缩小，浏览器把 scrollTop 往新的最大值钳一次
  // （实测 260→10，整段当场下滑 250px；它不发 scroll 事件，数事件与看 JS 都测不到）。
  // 只能在视口变化的同一帧内按锚点还原——挂到那个 150ms 防抖上就是先跳一次再跳回来，多一个弹跳。
  // 贴着输入框阅读（followStream）的人不动，他要的就是跟着输入框走。
  (()=>{const box=$('messages');if(!box)return;box.addEventListener('scroll',(e)=>{box.__readerScroll=e.isTrusted;if(fx)return;fx=true;requestAnimationFrame(()=>{fx=false;const live=$('messages');if(!live)return;if(Date.now()>=followReArmAllowedAt){followStream=followStream?isNearBottom(live):canRearmFollow(live);if(!followStream)transcriptAnchor=readTranscriptAnchor(live);pendingFollowFrame=false}else{pendingFollowFrame=true}syncScrollAnchors();topEdgePull(live)})},{passive:true})})();
  // The landing row is usually a .msg-hist line whose height is still the 120px
  // content-visibility ESTIMATE at the moment scrollTop is written, so the first delta
  // reads 0. The retry is therefore scheduled UNCONDITIONALLY, outside the 2px branch:
  // keeping it inside made the whole chain dead code (measured 2026-10-13 — 0 queued
  // callbacks across three presses), and the real layout lands a few frames AFTER the jump.
  // Every pass re-measures against the materialized layout and corrects only past 2px,
  // exactly like restoreTranscriptAnchor does for repaints, until the tries run out.
  function settlePromptJump(box,anchor,tries){if(!anchor.isConnected||tries<=0)return;box.__settleTurn=(box.__settleTurn||0)+1;const turn=box.__settleTurn;const step=(node,a,left)=>{if(!a.isConnected||node.__settleTurn!==turn){if(typeof probeMark==='function')probeMark('pj');return}const delta=a.getBoundingClientRect().top-node.getBoundingClientRect().top-JUMP_PROMPT_PAD_PX;if(Math.abs(delta)>2){if(typeof programmaticScroll==='function')programmaticScroll();node.scrollTop=Math.max(0,Math.round(node.scrollTop+delta));if(typeof probeMark==='function')probeMark('pj')}if(left>0)setTimeout(()=>step(node,a,left-1),100)};step(box,anchor,tries-1)}
  // ↑ 只跳转、不再顺手拉历史：两者并进同一次按压就是真机 20:04 的「摁一下翻两次」。
  $('scrollAnchors').onclick=e=>{const btn=e.target.closest('.anchor-fab');if(!btn)return;const box=$('messages');if(!box)return;if(typeof probeMark==='function')probeMark(btn.id==='jumpPrompt'?'up':'latest');if(btn.id==='jumpLatest'){box.__settleTurn=(box.__settleTurn||0)+1;transcriptAnchor=null;followStream=true;if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=typeof tailScrollTop==='function'?tailScrollTop(box):box.scrollHeight;syncScrollAnchors();return}const anchor=answerAnchorEl(box);if(!anchor)return;followStream=false;if(typeof programmaticScroll==='function')programmaticScroll();box.scrollTop=Math.max(0,Math.round(anchorTopOf(box,anchor)-JUMP_PROMPT_PAD_PX));settlePromptJump(box,anchor,4);syncScrollAnchors()};
  // ---- Image/file capability, client half (2026-10-07-feat-pocket-image-file-capability).
  // Per-session memory of the local paths this conversation's own event stream
  // surfaced (deliverables/presented files and markdown images in assistant
  // text). Only these are rewritten to /api/session-file URLs — a path the
  // session never showed renders as the plain text it arrived as, and the
  // bridge re-checks the same rule server-side before serving any bytes. The
  // sets live in memory like the other client caches and are never logged.
  const SESSION_PATH_SETS_MAX=8,SESSION_PATH_ENTRIES_MAX=400,jh=200,hz=8,ATTACH_PREVIEW_LINE_CAP=200;
  const sessionFilePaths=new Map(),bw=new Set(),ao=new Map();
  function knownPathsOf(sessionId){return sessionFilePaths.get(sessionId)}
  function noteSessionPaths(events){const sessionId=activeSession;if(!sessionId||!Array.isArray(events)||!events.length)return;let set=sessionFilePaths.get(sessionId);if(!set){set=new Set();sessionFilePaths.set(sessionId,set);while(sessionFilePaths.size>SESSION_PATH_SETS_MAX)sessionFilePaths.delete(sessionFilePaths.keys().next().value)}for(const entry of events){const e=(entry&&(entry.event||entry))||{},d=e.data||{},t=String(e.type||'').toLowerCase();if(t==='deliverables/presented'){const files=Array.isArray(d.files)?d.files:[];for(const f of files){if(set.size>=SESSION_PATH_ENTRIES_MAX)return;if(f&&typeof f.path==='string'&&f.path)set.add(f.path)}continue}if(t!=='assistant/message')continue;const message=d.message||d,content=Array.isArray(message.content)?message.content:[];for(const block of content){if(!block||block.type!=='text'||typeof block.text!=='string')continue;const xg=/!\\[([^\\]]*)\\]\\((?:<([^>]*)>|([^)\\s]+))\\)/g;let match;while((match=xg.exec(block.text))){if(set.size>=SESSION_PATH_ENTRIES_MAX)return;const path=match[2]||match[3]||'';if(path)set.add(path)}}}}
  // The lightbox: one fixed overlay for full-screen images (tap the picture to
  // switch between fit and full-size; the two-level zoom replaces a gesture
  // library) and for full text previews. The 100dvh height keeps iOS Safari
  // honest inside position:fixed.
  const lightboxState={mode:null,blobUrl:null};
  function lightboxOpen(){return !$('lightbox').hidden}
  function lightboxResetBlob(){if(lightboxState.blobUrl){URL.revokeObjectURL(lightboxState.blobUrl);lightboxState.blobUrl=null}}
  function openLightboxImage(src,name){const box=$('lightbox'),img=$('lightboxImg');box.classList.remove('zoomed');lightboxState.mode='image';lightboxResetBlob();$('lightboxText').hidden=true;$('lightboxText').textContent='';$('lightboxCopy').hidden=true;img.hidden=false;img.removeAttribute('src');img.src=src;img.alt=name||'image';$('lightboxName').textContent=name||'';const save=$('lightboxSave');save.hidden=false;save.setAttribute('href',src);save.setAttribute('download',name||'image');box.hidden=false}
  function openLightboxText(text,name){const box=$('lightbox'),img=$('lightboxImg');box.classList.remove('zoomed');lightboxState.mode='text';img.hidden=true;img.removeAttribute('src');const pre=$('lightboxText');pre.hidden=false;pre.textContent=String(text??'');$('lightboxName').textContent=name||'';$('lightboxCopy').hidden=false;$('lightboxSave').hidden=false;lightboxResetBlob();lightboxState.blobUrl=URL.createObjectURL(new Blob([String(text??'')],{type:'text/plain'}));const save=$('lightboxSave');save.setAttribute('href',lightboxState.blobUrl);save.setAttribute('download',name||'file.txt');box.hidden=false}
  function closeLightbox(){const box=$('lightbox');if(box.hidden)return;box.hidden=true;box.classList.remove('zoomed');lightboxState.mode=null;lightboxResetBlob();$('lightboxImg').removeAttribute('src');$('lightboxText').textContent='';$('lightboxSave').removeAttribute('href')}
  async function hj(text){try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true}}catch{}try{const box=document.createElement('textarea');box.value=text;box.setAttribute('readonly','');box.style.position='fixed';box.style.left='-9999px';document.body.appendChild(box);box.select();const ok=document.execCommand('copy');box.remove();return ok}catch(e){return false}}
  // Inline preview of a textual attachment: the panel is DOM-local (tap the card
  // again to fold it), the fetched text is cached per attachment so a transcript
  // repaint re-renders it without a second download, and 200 lines is where the
  // inline copy stops — the lightbox carries the rest.
  function iy(attachmentId){return attachmentUrl({attachmentId:attachmentId})}
  function truncatePreviewLines(text){const lines=String(text??'').replace(/\\r\\n?/g,'\\n').split('\\n');if(lines.length<=ATTACH_PREVIEW_LINE_CAP)return{text:lines.join('\\n'),more:0};return{text:lines.slice(0,ATTACH_PREVIEW_LINE_CAP).join('\\n'),more:lines.length-ATTACH_PREVIEW_LINE_CAP}}
  function kq(button){const host=button.parentElement;if(!host)return;const existing=host.querySelector('.attach-preview');if(existing){existing.remove();return}const attachmentId=button.dataset.filePreview||'',name=button.dataset.fileName||L.fileChip;if(!attachmentId||!activeSession)return;const panel=document.createElement('div');panel.className='attach-preview';panel.innerHTML='<pre></pre><div class="attach-preview-bar"><button type="button" data-preview-copy="'+esc(attachmentId)+'">'+esc(L.copy)+'</button><a data-preview-save href="'+esc(iy(attachmentId))+'" download="'+esc(name)+'">'+esc(L.save)+'</a><button type="button" data-preview-all="'+esc(attachmentId)+'">'+esc(L.viewAll)+'</button><span class="attach-preview-state"></span></div>';host.appendChild(panel);const pre=panel.querySelector('pre'),state=panel.querySelector('.attach-preview-state');const fill=function(full){const cut=truncatePreviewLines(full);pre.textContent=cut.text;state.textContent=''};const cached=ao.get(attachmentId);if(cached!==undefined){fill(cached);return}state.textContent=L.previewLoading;fetch(iy(attachmentId)).then(r=>{if(!r.ok)throw new Error(String(r.status));return r.text()}).then(text=>{ao.set(attachmentId,text);while(ao.size>hz)ao.delete(ao.keys().next().value);if(panel.isConnected)fill(text)}).catch(()=>{if(panel.isConnected)state.textContent=L.previewFailed})}
  // A markdown/presented image the bridge still answers 404 to (LAN realtime
  // paints it before the next history poll reaches the bridge) falls back to the
  // literal path once, and nudges one history refetch so the allowlist catches
  // up and the next paint renders the picture for real.
  function mc(path){if(!activeSession)return;const key=activeSession+':'+path;if(bw.has(key))return;bw.add(key);while(bw.size>jh)bw.delete(bw.keys().next().value);lastHistoryKey='';schedulePoll()}
  $('lightbox').addEventListener('click',e=>{if(e.target.closest('.lightbar'))return;if(lightboxState.mode==='image'){if(e.target.tagName==='IMG'){$('lightbox').classList.toggle('zoomed');return}closeLightbox();return}if(e.target.closest('[data-lightbox-stage]'))return;closeLightbox()});
  $('lightboxClose').onclick=()=>closeLightbox();
  $('lightboxCopy').onclick=async()=>{const ok=await hj($('lightboxText').textContent);showToast(ok?L.copied:L.copyFailed)};
  $('messages').addEventListener('click',e=>{const rel=e.target.closest('[data-relay-peer]');if(rel){openSession(rel.dataset.relayPeer,rel.textContent||'',false,true);return}const img=e.target.closest('img[data-lightbox="image"]');if(img){openLightboxImage(img.getAttribute('src')||'',img.dataset.name||'image');return}const preview=e.target.closest('[data-file-preview]');if(preview){kq(preview);return}const all=e.target.closest('[data-preview-all]');if(all){const text=ao.get(all.dataset.previewAll);if(text!==undefined){const save=all.closest('.attach-preview')?.querySelector('[data-preview-save]');openLightboxText(text,(save&&save.getAttribute('download'))||'file.txt')}return}const uj=e.target.closest('[data-preview-copy]');if(uj){const text=ao.get(uj.dataset.previewCopy);void hj(text===undefined?'':text).then(ok=>showToast(ok?L.copied:L.copyFailed))}});
  document.addEventListener('error',e=>{const img=e.target;if(!img||img.tagName!=='IMG'||!img.dataset.path)return;const fallback=document.createElement('span');fallback.className='md-image-fallback';fallback.textContent=img.dataset.path;if(img.parentNode)img.parentNode.replaceChild(fallback,img);else img.remove();mc(img.dataset.path)},true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&lightboxOpen()){e.preventDefault();closeLightbox()}});
  $('settings').onclick=openSessionSettings;$('sessionSettings').onclick=e=>{const head=e.target.closest('[data-pick]'),row=e.target.closest('[data-value]');if(e.target.closest('[data-settings-close]')){closeSessionSettings();return}if(head){if(!head.disabled)togglePickField(head.dataset.pick);return}if(row)applyPick(row.parentElement.dataset.field,row.dataset.value)};$('todoDock').onclick=e=>{if(e.target.closest('.todo-header')){todoExpanded=!todoExpanded;renderTodoDock();lastHistoryKey='';paintMessages($('messages'), messagesWithOptimistic(lastDurableMessages), {sticky: false, sideEffects: true})}};$('queueDock').onclick=e=>{const btn=e.target.closest('[data-queue-action]');if(!btn)return;const action=btn.dataset.queueAction,id=btn.dataset.id;if(action==='edit')startQueueEdit(id);else if(action==='cancel')cancelQueueEdit();else if(action==='save')saveQueueEdit();else if(action==='remove')queueAction(id,{kind:'remove'},L.queueRemoveFailed);else if(action==='steer')queueAction(id,{kind:'steer'},L.queueSteerFailed)};$('queueDock').oninput=e=>{if(!e.target.matches('[data-queue-edit-text]'))return;queueEditText=e.target.value;const save=$('queueDock').querySelector('[data-queue-action=save]');if(save)save.disabled=!queueEditText.trim()};$('goalBar').onclick=e=>{const btn=e.target.closest('[data-goal-action]');if(!btn)return;const action=btn.dataset.goalAction;if(action==='edit')startGoalEdit();else if(action==='fold'){goalFolded=!goalFolded;renderGoalBar()}else if(action==='cancel'){bz=false;cancelGoalEdit()}else if(action==='save')saveGoalEdit();else if(action==='pause')goalAction('pause',L.goalPaused,L.goalActionFailed);else if(action==='resume')goalAction('resume',L.goalResumed,L.goalActionFailed);else if(action==='clear')goalAction('clear',L.goalCleared,L.goalActionFailed)};$('goalBar').oninput=e=>{if(e.target.matches('[data-goal-edit-text]')){goalEditText=e.target.value;goalEditGrow(e.target)}};$('goalBar').onkeydown=e=>{if(e.target.matches('[data-goal-edit-text]')&&e.key==='Escape'){e.preventDefault();cancelGoalEdit()}};$('goalBar').addEventListener('pointerdown',e=>{if(e.target.closest('[data-goal-action="cancel"]'))bz=true});$('goalBar').addEventListener('focusout',e=>{if(!e.target.matches('[data-goal-edit-text]'))return;if(bz){bz=false;return}saveGoalEdit()})
// 卡 2026-10-14-feature-pocket-手机八问收敛 工序6（m00001①②）：胶囊展开后，点框外任何地方都收起。
// 胶囊是 position:fixed 的浮窗（无遮罩），所以「框外」就是 pointerdown 不落在 #subagentBar 内。
// 用 pointerdown 而非 click：手指落下即收起，不等抬起，避免收起与随后那次点击的落点互相打架。
// 只在展开态生效——收起时只有一颗状态点，没有可关的东西。
// todo 胶囊与子代理胶囊同为「点外收起」浮窗，各挂一条 pointerdown 监听（不合并进下面那条——子代理那条被测试逐字钉住）。
document.addEventListener('pointerdown',e=>{if(!todoExpanded)return;const dock=$('todoDock');if(dock&&e.target instanceof Node&&dock.contains(e.target))return;todoExpanded=false;renderTodoDock()},true);
document.addEventListener('pointerdown',e=>{if(!subagentExpanded)return;const bar=$('subagentBar');if(bar&&e.target instanceof Node&&bar.contains(e.target))return;subagentExpanded=false;renderSubagentBar()},true);$('subagentBar').onclick=e=>{if(e.target.closest('[data-subagent-toggle]')){subagentExpanded=!subagentExpanded;renderSubagentBar();return}const rowEl=e.target.closest('[data-subagent-open]');if(!rowEl)return;const entry=(Array.isArray(subagentCatalog)?subagentCatalog:[]).find(item=>item&&item.id===rowEl.dataset.subagentOpen);if(entry)openSubagentSession(entry)};$('send').onclick=send;$('chatError').onclick=e=>dismissChatNotice(e.currentTarget,e);chatErrorTapZone=true;$('plus').onclick=()=>{if($('plusSheet').hidden)openPlus();else closePlus()};$('plusOverlay').onclick=closePlus;
// Esc closes the sheet only while it is actually open; a sheet on a
// non-root view (file/permission) falls back to the root list first.
document.addEventListener('keydown',e=>{if(e.key==='Tab'&&plusOpen()){trapSheetFocus(e);return}if(e.key!=='Escape'||!plusOpen())return;e.preventDefault();if(plusView==='root'||plusView==='closing')closePlus();else if(plusView==='permission'||plusView==='file'){plusView='root';plusSetSearch(false);renderPlusRoot()}});$('plusSearchOpen').onclick=()=>plusShowSearch();$('plusSearchCancel').onclick=()=>plusHideSearch();$('plusFilter').oninput=()=>{if(plusView==='root')renderPlusRoot()};$('plusBody').onclick=e=>{const back=e.target.closest('[data-plus-back]');if(back){plusView='root';plusSetSearch(false);renderPlusRoot();return}const row=e.target.closest('[data-plus-row]');if(row)void dispatchPlusRow(row.dataset.plusRow)};$('draftStrip').onclick=e=>{const rm=e.target.closest('[data-draft-remove]');if(rm){tj(rm.dataset.draftRemove);return}const retry=e.target.closest('[data-draft-retry]');if(retry)retryDraft(retry.dataset.draftRetry)};$('draftStrip').onkeydown=e=>{if(e.key!=='Enter'&&e.key!==' ')return;const retry=e.target.closest('[data-draft-retry]');if(!retry)return;e.preventDefault();retryDraft(retry.dataset.draftRetry)};$('filePickerImage').onchange=e=>{try{addImageDrafts(e.target.files)}catch(err){showError('chatError',err)}e.target.value=''};$('filePickerAny').onchange=e=>{qf(e.target.files);e.target.value=''};$('prompt').oninput=()=>{syncPromptUi();refreshSlashMenu()};$('prompt').onblur=()=>{setTimeout(()=>{if(!$('slashMenu').hidden)gk()},160)};$('slashMenu').onmousedown=e=>{e.preventDefault()};$('slashMenu').onclick=e=>{const row=e.target.closest('[data-slash-name]');if(row)pickSlashRow(row.dataset.slashName,row.dataset.slashKind)};$('prompt').onkeydown=e=>{if(slashMenuKeydown(e))return;if(e.key==='Enter'&&typeof probeMark==='function')probeMark('nl')};$('back').onclick=()=>{if(history.state?.view==='chat'&&history.length>1)history.back();else showSessionList()};$('cancel').onclick=async()=>{if(!activeSession||stopPending)return;stopPending=true;if(stopPendingTimer!==null)clearTimeout(stopPendingTimer);stopPendingTimer=setTimeout(()=>{stopPendingTimer=null;if(!agentRunning)return;stopPending=false;syncPromptUi();syncTurnStatus()},8000);syncPromptUi();syncTurnStatus();try{clearAwaitingTurn();await rpc('session.cancel',{sessionId:activeSession})}catch(e){stopPending=false;syncPromptUi();syncTurnStatus();showError('chatError',e)}finally{lastHistoryKey='';await loadHistory(false)}};$('subagentCancel').onclick=$('cancel').onclick;$('questionComposer').onclick=e=>{const option=e.target.closest('[data-option-index]');if(option&&pendingQuestion&&!questionBusy){const question=pendingQuestion.questions[questionIndex],draft=questionDraft(question),label=question.options[Number(option.dataset.optionIndex)]?.label;if(label){draft.skipped=false;if(question.multiSelect){draft.selected=draft.selected.includes(label)?draft.selected.filter(item=>item!==label):[...draft.selected,label];draft.pick='option'}else{draft.selected=[label];draft.pick='option'}renderQuestionComposer()}return}const action=e.target.closest('[data-question-action]')?.dataset.questionAction;if(action==='collapse'){questionCollapsed=!questionCollapsed;renderQuestionComposer();return}if(action==='continue')advanceQuestion(false);else if(action==='skip')advanceQuestion(true);else if(action==='take-time')takeQuestionTime();else if(action==='cancel')cancelQuestionRequest();else if(action==='previous'&&pendingQuestion){const question=pendingQuestion.questions[questionIndex],draft=questionDraft(question);draft.custom=String($('questionCustom')?.value||'').trim();questionIndex=Math.max(0,questionIndex-1);renderQuestionComposer()}};
// A finger on the card stops the reading where it is; leaving starts it again
// (unless 「慢慢回答」 said otherwise). Delegated, so it survives every repaint.
document.addEventListener('focusin',e=>{if(e.target&&e.target.closest&&e.target.closest('.question-shell'))holdQuestionFocus()});document.addEventListener('focusout',e=>{const to=e.relatedTarget;if(to&&to.closest&&to.closest('.question-shell'))return;releaseQuestionFocus()});$('questionComposer').oninput=e=>{engageQuestionCard();if(e.target.id==='questionCustom'&&pendingQuestion){const question=pendingQuestion.questions[questionIndex],draft=questionDraft(question);draft.custom=e.target.value;draft.pick=draft.custom.trim()?'custom':(draft.selected.length?'option':undefined)}};$('questionComposer').onkeydown=e=>{if(e.target.id==='questionCustom'&&e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing&&e.keyCode!==229){e.preventDefault();advanceQuestion(false)}};document.addEventListener('click',e=>{if(!$('sessionSettings').hidden&&!e.target.closest('#sessionSettings')&&!e.target.closest('#settings'))closeSessionSettings()});document.addEventListener('keydown',e=>{if(e.key==='Escape')closeSessionSettings()});
// A pointer on the answer surface is the same stop as focus, one event earlier, and
// the pointer staying there is what lets the page come back from a locked screen
// without restarting a clock the reader never walked away from. It is a third
// delegated listener rather than part of the block above because the countdown test
// lifts that block whole and may only see focus plus the two stop names there.
$('questionComposer').onpointerdown=holdQuestionFocus;
$('questionComposer').onpointerleave=releaseQuestionFocus;
// Desktop does this when the reader has started answering: the clock does not merely
// pause, it never returns to the foreground for this card. Not the deliberate
// 「慢慢回答」 stop — that one is a button.
function engageQuestionCard(){const cd=pendingQuestion&&pendingQuestion.countdown;if(!cd||cd.continued||questionHeldStop(cd))return;holdQuestionFocus();cd.held='engage';paintQuestionCountdown()}
// Coming back from a locked screen is the desktop refocus. Only the pointer stop is
// resumable — releaseQuestionFocus refuses the two permanent ones, so a card the
// reader has started answering stays stopped whatever the page did meanwhile.
function syncQuestionVisibility(){if(document.hidden)holdQuestionFocus();else releaseQuestionFocus()}
// 过渡卡 resettle 钩子（判据 1）：boot IIFE 里赋值；refreshList/resumeOnReturn 成功路径调用。
let bootResettle=null;
// 外层 catch 的收卡出口（判据 1 的 fail-closed 面）：ovFail 定义在 boot IIFE 的 try 块里，
// 块作用域出不了 try，catch 直接写 ovFail() 会抛 ReferenceError（HEAD 起就有这条哑路：
// 数据层失败既不收卡也不亮 #listError）。这里留一个出口给它，catch 只经出口调用。
let ovFailOut=null;
// The dot is eight pixels of colour; the reader beside it says the same thing in words,
// which is also what an 8px circle with only an aria-label cannot do on its own.
function setStatusCopy(text){const el=$('statusText');if(el)el.textContent=text||''}
// The status payload carries a tunnel expiry only while the desktop is actually
// reachable through one, which is how a dropped stream tells a dead link apart from a
// restarted desktop.
function renderTunnelWarning(expiresAt){tunnelLinkActive=typeof expiresAt==='number'&&expiresAt>Date.now();const host=$('tunnelWarn');if(!host)return;if(!expiresAt){host.hidden=true;document.body.classList.remove('tunnel-warn-open');return}const minutes=Math.max(0,Math.ceil((expiresAt-Date.now())/60000));host.textContent=L.tunnelWarn.replace('{n}',String(minutes));const show=minutes>0;host.hidden=!show;document.body.classList.toggle('tunnel-warn-open',show)}
function formatDeviceExpiryTime(expiresAt){const d=new Date(expiresAt);const p=(n)=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())}
function renderDeviceExpiry(body){const el=document.getElementById('deviceExpiry');if(!el)return;if(body&&typeof body.expiresAt==='number'){el.textContent=L.deviceExpiry.replace('{time}',formatDeviceExpiryTime(body.expiresAt));el.hidden=false}else{el.textContent='';el.hidden=true}}
async function checkConnection(){if(document.hidden)return;if(Date.now()-lastLiveStatusAt<8000)return;const status=$('status');try{const response=await fetch('/api/status',{cache:'no-store'});status.classList.remove('connecting','error-state');if(response.ok){let body={};try{body=await response.json()}catch{}
// Same three states as the stream frames: an ok answer whose payload says the
// desktop is not answering is yellow, everything else here stays green/red.
const degraded=body.hostReachable===false;noteHostClock(body.hostNow);status.classList.toggle('degraded',degraded);if(degraded){status.setAttribute('aria-label',L.statusDegraded);setStatusCopy(L.statusDegraded)}else{status.setAttribute('aria-label',L.statusConnected);setStatusCopy(streamDownNoticeShown?L.statusReconnecting:L.statusConnected)}if(typeof setConnectionMode==='function'&&typeof body.connectionMode==='string')setConnectionMode(body.connectionMode);applyInheritedSettings(body.settings);renderTunnelWarning(typeof body.tunnelExpiresAt==='number'?body.tunnelExpiresAt:undefined);renderDeviceExpiry(body)}else{if(response.status===401){location.replace('/disconnected');return}status.classList.remove('degraded');status.classList.add('error-state');clearTransientError('listError');clearTransientError('chatError');status.setAttribute('aria-label',L.statusDisconnected);setStatusCopy(L.statusDisconnected)}}catch{status.classList.remove('connecting','degraded');status.classList.add('error-state');clearTransientError('listError');clearTransientError('chatError');status.setAttribute('aria-label',L.statusDisconnected);setStatusCopy(L.statusDisconnected)}}
// The 60s landing-list chain reads status on each tick (and once at boot),
// so an idle landing no longer pays a second 5s clock of its own.
let handoffBoot=null,lastLiveStatusAt=0,gx=false;
// A browser that refused the shell worker once (the phone does: /sw.js 404s)
// must not pay a failed registration on every open — the shell is only ever a
// bonus here, never a requirement.
try{gx=sessionStorage.getItem('${POCKET_NO_SW_KEY}')==='1'}catch{}
checkConnection();
// Read (and consume) the payload the pairing page left in this tab. Consumed on
// purpose: a later reload must fetch its own, not repaint a stale one. What it
// still buys is a full first page of list rows — no focus, no jump.
function takeHandoffBoot(){try{const raw=sessionStorage.getItem('${POCKET_BOOT_KEY}');if(!raw)return null;sessionStorage.removeItem('${POCKET_BOOT_KEY}');const parsed=JSON.parse(raw);if(parsed&&parsed.ws&&parsed.sess){handoffBoot=parsed;return parsed}}catch{}return null}
// Connection state rides the live stream, so the poll is only a safety net.
// Three states: a frame that carries hostReachable:false says the tunnel is up
// but the desktop is not answering — yellow, not green and not red. Frames
// without the field (older payloads) keep painting green exactly as before.
function applyLiveStatus(body){lastLiveStatusAt=Date.now();noteHostClock(body.hostNow);const status=$('status');if(status){status.classList.remove('connecting','error-state');const degraded=body.hostReachable===false;status.classList.toggle('degraded',degraded);if(degraded){status.setAttribute('aria-label',L.statusDegraded);setStatusCopy(L.statusDegraded)}else{status.setAttribute('aria-label',L.statusConnected);setStatusCopy(L.statusConnected)}}if(typeof setConnectionMode==='function'&&typeof body.connectionMode==='string')setConnectionMode(body.connectionMode);applyInheritedSettings(body.settings);renderTunnelWarning(typeof body.tunnelExpiresAt==='number'?body.tunnelExpiresAt:undefined);renderDeviceExpiry(body)}
// The landing has exactly one answer now (user 2026-10-12: 「默认点链接就进主页面」):
// the document always lands on the workspace page, and entering a chat is only
// ever something the reader does — by tapping a row or by following a history
// entry. The three automatic paths this page used to have are all gone:
// the cold-open boot jump (0.4.32), the pairing-handoff jump (which REPLACEd the
// single history entry its location.replace left, so the edge swipe exited the
// app instead of returning to the list — the very "back quits the app" report
// that started this), and the resume auto-jump after two minutes in the
// background. The handoff payload ships the full session list, so the workspace
// page paints complete from the first byte.
(async()=>{
  try{if('serviceWorker'in navigator&&!gx){navigator.serviceWorker.register('/sw.js').catch(()=>{gx=true;try{sessionStorage.setItem('${POCKET_NO_SW_KEY}','1')}catch{}})}
  let cachedBoot=null;try{const tk=sessionStorage.getItem('dsh_pocket_boot_cache');if(tk)cachedBoot=JSON.parse(tk)}catch{}
  // 上一趟留下的列表指纹（见 setListFingerprint 处的账）。先认回来，下面无论走
  // handoff 还是 loadListData，首拉都带得上它：桥认得出「和上次一样」就只回一句
  // notModified，整份载荷留在它那边。读不到就是第一趟，照旧全量。
  try{const fp=sessionStorage.getItem('dsh_pocket_list_fp');if(fp)listFingerprint=fp}catch{}
  // ── 冷启动遮罩（判据第 7 条）────────────────────────────────────────────
  // 显示判据是会话级的，不是时间窗：这一趟会话还没露过这张卡就露一次，露的当场记账。
  // 关掉标签／PWA 会清空 sessionStorage ⇒ 下一次冷启动照旧露；同一个标签里刷新留着
  // 这条账 ⇒ 刷新不再重放。这里没有任何定时判据，也没有 visibilitychange 判据（回到
  // 前台不重放——那几条「过了 N 秒自动跳」的路径 0.4.32 已经全删，不往回长）。
  // 卡在标记里出生即显形（2026-11-19 fix-pocket-link-entry-frame-removal）：显形不再等这段
  // 异步脚本，列表行永远画在卡底下；无摘要那一趟由 firstFrameScript 同层同步收卡，一帧不闪。
  const bootOv=$('bootOverlay');
  // boot 载荷先取：takeHandoffBoot() 是一次性 stash，全篇只取一次；它既决定这一趟画不画卡，
  // 也决定卡上三格读哪份摘要。
  const inlineBoot=window.__POCKET_BOOT__;
  let boot=takeHandoffBoot()||inlineBoot||cachedBoot,handoff=!!(boot&&boot.ws&&boot.sess);
  // N2 fallback: the head already fetched /api/boot (4.5 s cap); use it before the RPC leg.
  const fb=await globalThis.__fB;if(fb&&fb.ws&&fb.sess)boot=fb,handoff=1
  // 只有文档直出的载荷是本趟产物：stash／__fB／cached 的来源都早于本次进页，
  // 一律剥掉 BOT 与三键并置 botPending，等 /api/boot?fast=1 用本趟读数补位。
  if(boot!==inlineBoot&&boot&&boot.botPending!==false){boot.team=null;if(boot.stageSummary&&typeof boot.stageSummary==='object')boot.stageSummary=Object.assign({},boot.stageSummary,{bots:null,botSessions:null,rooms:null});delete boot.bots;delete boot.botSessions;delete boot.rooms}
  const botPending=!!(boot&&boot.botPending===true);
  // 判据 R15-2.2(乙)：没有可用摘要（字段缺失或 ready:false）时不显示冷启动卡——宁可不显示，
  // 也不显示一张写假值的卡。重新进那趟（shell 形状、无 __POCKET_BOOT__）原先会露出 65ms、
  // 三格 0、末格被 ovFail 写成字符串 0，根因就是这里没有这一道门。
  const ovSummary=(function () {
    if(botPending)return null;const s=boot&&boot.stageSummary;if(!s)return null;
    const wm=function (v){return typeof v==='number'};
    // 显示门与数据门分离（壳重进回归修复）：六格 number 且本次尾巴已就绪（syncReady）才露卡，
    // messages 不豁免——统一形状后没有「messages 恒 null」的文档形状可豁免，桥侧 stageSummary.messages
    // 仍随文档下发并参与 ovFull 门，数不出来就不露卡。
    // syncReady=false 与 messages=null 都表示还在同步：首帧与这里都不再藏卡放行（本次同步闸修复），
    // 卡保持出生可见，只写「正在同步」等待文案，两行保持 — 不写假数。数据门不变：ovReady 仍要求六格 number，
    // -1 收 fail-closed。
    return s.ready===true&&s.syncReady===true&&wm(s.workspaces)&&wm(s.sessions)&&wm(s.bots)&&wm(s.botSessions)&&wm(s.rooms)&&wm(s.messages)?s:null
  })();
  // E3a/E3b: numbers gate paints cells; full gate alone permits entry.
  const ovNumbers=(function(){const wm=function(v){return typeof v==='number'};return function(s){return !!s&&s.ready===true&&wm(s.botSessions)&&wm(s.workspaces)&&wm(s.sessions)}})();
  const ovFull=(function(){const wm=function(v){return typeof v==='number'};return function(s){return ovNumbers(s)&&s.syncReady===true&&wm(s.bots)&&wm(s.rooms)&&wm(s.messages)}})();
  let qy=false,qp=false;
  const ovPendBlk=p=>{const s=p&&p.sess,ids=s&&Array.isArray(s.pendingIds)?s.pendingIds:ovPendIds;return !!ids.length&&ids.some(id=>!(s&&s.items||sessionSummaries).some(x=>x&&x.sessionId===id))};
  try{sessionStorage.removeItem('pocketBootedAt')}catch{}
  let oS=null;
  const oP=()=>{if(oS!==null){clearTimeout(oS);oS=null}};
  // 副标题只留一句中性文案：行内已有真实进度，bootNote 不再写第二个分母。
  const oM=()=>{oS=null;if((!qy&&!qp)||bootOv.hidden||tHold)return;const note=$('bootNote');if(note)note.textContent=L.slowSyncing};
  const oA=()=>oS=setTimeout(oM,RPC_TIMEOUT_MS);
  var bootPollTimer=null;
  var bootPollStop=()=>{if(bootPollTimer){clearTimeout(bootPollTimer);bootPollTimer=null}};
  const ovRowsKey=(s)=>((s&&s.sess&&s.sess.items)||[]).map(x=>(x.sessionId||'')+'@'+(x.updatedAt||0)).join(',');
  const ovInHand=(a,b)=>{const m=b&&b.stageSummary;if(!a||!m||!ovFull(m))return false;if(['workspaces','sessions','messages','bots','botSessions','rooms'].some(k=>(a.stageSummary||{})[k]!==m[k]))return false;const h=ovRowsKey(a);return h!==''&&h===ovRowsKey(b)};
  let ovTG='',ovBZ=false,ovRelT=0;const o0=Date.now();const zT=()=>{if(ovRelT){clearTimeout(ovRelT);ovRelT=0}if(tS.settleT){clearTimeout(tS.settleT);tS.settleT=0}};

  // 两行状态由 tSay() 写；bootNote 只放等待文案。
  const gR=()=>visibleRowsReady();
  const gK=(trigger,st)=>{try{const z=s=>s?{visible:s.v,fresh:s.f,terminal:s.e,missing:s.m}:null;navigator.sendBeacon('/__diag',JSON.stringify({tag:'bootRelease',detail:{trigger,visible:st.v,fresh:st.f,terminal:st.e,missing:st.m,ms:Date.now()-o0,bot:z(st.bot),ws:z(st.ws)}}))}catch{}};
  const gC=()=>{const fb=$('bootFail');if(fb){fb.hidden=true;fb.innerHTML=''}};
  // gD 只在当前真实门仍全成、且行2 已完成定稿时收卡；期间任何条件回退都不得提前隐藏。
  const gD=trigger=>{if(!bootOv||bootOv.hidden||!tS.row2Done||!visibleRowsReady())return;zT();oP();bootPollStop();tMode(false);gC();const st=tStat();for(const row of document.querySelectorAll('#workspaces .task-row[data-id]')){const id=row.getAttribute('data-id');syncRowClock(id);refreshUnreadBadges(id)}if(typeof tS!=='undefined')tS.on=0;bootOv.hidden=true;gK(trigger||'settle',st)};
  const gF=st=>{if(!bootOv)return;const fb=$('bootFail');if(!fb||!fb.hidden)return;zT();tS.confirm=0;tS.row2Done=false;tS.frozenN=null;tHold=true;oP();bootPollStop();if(tS.on)tSay();tS.on=0;const note=$('bootNote');if(note)note.textContent='';fb.innerHTML=(st.tunnel?L.tunnelGone:L.loadFailed)+'<button class="older-row" style="pointer-events:auto" data-boot-retry="1">'+L.retry+'</button>';fb.hidden=false};
  // 放行：两行都已真实完成（tS.row2Done 是稳定确认后的定稿）才停 350ms 再 gD；到点再复核当前门。
  const gP=()=>{if(!bootOv||bootOv.hidden||!tS.row2Done||!visibleRowsReady())return;if(ovRelT)return;ovRelT=setTimeout(()=>{ovRelT=0;if(!bootOv||bootOv.hidden)return;if(!tS.row2Done||!visibleRowsReady()){tSay();return}gD(ovTG||'settle')},350);tSay()};
  tSyncHook=()=>{if(!bootOv||bootOv.hidden)return;if(tS.row2Done&&visibleRowsReady())gP();else if(ovRelT){clearTimeout(ovRelT);ovRelT=0}};
  const gL=async()=>{
    if(ovBZ||!bootOv||bootOv.hidden||tHold||(!qy&&!qp))return;
    ovBZ=true;
    try{
      let idle=0;
      while(bootOv&&!bootOv.hidden&&!tHold){
        tMode(true);
        if(lr<0)ensureLandingRows();
        let blk=tStat();if(blk.x){gF(blk);return}
        tSay();
        if(gR()){gP();return}
        const s0=tSeq;await requestVisibleTails($('workspaces'));
        blk=tStat();if(blk.x){gF(blk);return}tSay();
        if(!bootOv||bootOv.hidden||tHold)return;
        if(gR()){gP();return}
        if(tSeq===s0){
          // 这一趟没有新尾巴请求：短拍等仍在飞的尾巴请求改变 gR；gR 一成立立刻放行。
          while(tJobs.size&&!gR()&&bootOv&&!bootOv.hidden&&!tHold)await Promise.race([tIdle(),new Promise(r=>setTimeout(r,120))]);
          blk=tStat();if(blk.x){gF(blk);return}tSay();
          if(!bootOv||bootOv.hidden||tHold)return;
          if(gR()){gP();return}
          if(++idle>1)return
        }else idle=0
      }
    }finally{ovBZ=false}
  };
  const gKick=trigger=>{if(!bootOv||bootOv.hidden||tHold||(!qy&&!qp))return;if(trigger&&!qy)ovTG=trigger;tMode(true);if(lr<0)ensureLandingRows();if(gR()){tSay();gP();return}void gL()};
  const ovFail=()=>{if(!qy&&!qp)return;zT();tS.confirm=0;oP();bootPollStop();tMode(false);gC();if(tS)tS.on=0;bootOv.hidden=true;gK('fail',tStat())};
  const ovEnter=()=>{if(ovPendBlk())return;gKick('enter')};
  ovFailOut=ovFail;
  const ovPendingSettle=()=>{if(ovPendBlk()||!qp||!bootOv||bootOv.hidden)return;gKick('pending')};
  if(bootOv&&bootOv.addEventListener)bootOv.addEventListener('click',e=>{if(!e.target.closest||!e.target.closest('[data-boot-retry]'))return;gC();tReset();latestKeys=new Map();tS.tK=0;tS.row2Done=false;tS.row1Done=false;tS.frozenN=null;tS.latestN=0;tS.hold1=1;tS.confirm=0;zT();for(const _id of bootVisibleIds()){tailCache.delete(_id);delete tailArmedAt[_id];delete tailReadyAt[_id];delete tailSettled[_id]}tS.on=1;tSay();const note=$('bootNote');if(note)note.textContent='';oA();Promise.resolve().then(()=>{try{gKick(ovTG||'settle')}catch(e){}})});
  let bootLater=!!(handoff&&boot===cachedBoot),bootMark=null;
  const bootDrawn=new Promise((r)=>{bootMark=r});
  const ovSettle=async()=>{await bootDrawn;gKick('settle')};
  bootResettle=()=>{if(!bootOv||bootOv.hidden)return;if(bootMark)bootMark();void ovSettle()};
  const p=ovPendBlk(boot);
  if(bootOv&&ovSummary&&!p){
    const warm=ovInHand(boot,cachedBoot);
    ovTG=warm?'inhand':'ladder';
    tS.on=1;tSay();
    qy=true;bootOv.hidden=false;oA();
    if(warm&&gR()){gP()}else{void gL()}
  }else if(bootOv){
    qp=true;
    bootOv.hidden=false;
    oA();tS.on=1;tSay();
    const note=$('bootNote');if(note)note.textContent=L.hostStarting;
    if(bootOv&&!bootOv.hidden){
      var bootPollTick=()=>{
        bootPollTimer=null;
        if(bootOv&&bootOv.hidden){bootPollStop();return}
        fetch('/api/boot?fast=1',{cache:'no-store'}).then(r=>r&&r.ok?r.json():null).catch(()=>null).then(b=>{
          bootPollStop();
          if(!b||!b.ws||!b.sess)return;
          const sm=b.stageSummary;
          const t=b.team instanceof Object;
          if(listFull&&!bwp&&(b.sess.partial||b.ws.idListsDeferred))return;
          // BOT 行与 bwp 只有 applyBootData 会落地；一份带 team、但尾巴还没齐
          // （syncReady=false / messages=null）的 fast boot 同样要先吸收，否则
          // bwp 永远停在 pending，收卡门永远不放行。完整摘要只决定能否直接 enter，
          // 不决定这份数据是否上屏。
          if(t||b.botPending==0){applyBootData(b);boot=b;if(typeof renderWorkspaces==='function'&&typeof workspaces!=='undefined'&&workspaces.length)renderWorkspaces();tSay()}
          if(t&&sm&&ovFull(sm)){ovEnter();return}
          if(typeof document!=='undefined'&&document.querySelectorAll)for(const row of document.querySelectorAll('#workspaces .task-row[data-id]')){const id=row.getAttribute('data-id');syncRowClock(id);refreshUnreadBadges(id)}
          ovPendingSettle();
        })
      };
      bootPollTimer=setTimeout(bootPollTick,0);
      if(typeof window.addEventListener==='function')window.addEventListener('pagehide',()=>{bootPollStop()});
    }
  }
  // The old "dsh_pocket_boot_cache" writes here were dead on arrival: they
  // referenced "sessions", a name this script never declared, so the ReferenceError
  // landed in the catch below and nothing was ever stored. They stay dead by
  // design — the only shape this cache could hold is the raw RPC answer, which
  // no page-scope variable carries (sessionSummaries is already projected, and
  // re-projecting it in applyBootData would drift), and since the document
  // always ships its own boot (2026-10-23) the cache's only payoff was a narrow
  // skip-embed window. Reintroducing it belongs in loadListData, where the raw
  // answer is in scope.
  // 判据 1／3c：轮询链必须先挂上，再走会抛的数据腿。反过来的话，弱网下数据腿一超时，
  // 整条尾巴（含这条链本身）都被跳过——卡片上「会自动继续」就成了空话。这一句只挂钟，
  // 不读数据、不收卡；真收卡仍要等数据到位后的 bootResettle。
  startListPoll();if(handoff){applyBootData(boot);openedAtLedgerReady=Object.keys(readOpenedMap()).length>0;await pt()}else{await loadListData()}
  // E1c: both legs cache the watermark with stageSummary for hot open.
  try{if(boot&&boot.ws&&boot.sess)sessionStorage.setItem('dsh_pocket_boot_cache',JSON.stringify({ws:boot.ws,sess:boot.sess,tails:boot.tails,stageSummary:boot.stageSummary,noSyncWsIds:boot.noSyncWsIds}))}catch{}openedAtLedgerReady=Object.keys(readOpenedMap()).length>0;await pt();if(!bootLater)bootMark();scheduleOpenedMapSync();void pullOpenedMapRemote();
  // 用户 2026-10-15 REQ3：「24 小时之内的所有会话都应该显示出来，至少刚刚我
  // 进来就没显示」。boot 只带可见行（partial 恒真），首帧之后由门控按来源
  // 决定补拉：stash 源不补，其余源补一次。
  // 两行读数由 tSay() 在状态变化时写；这一趟画完只影响「已就绪」——bootMark 解锁
  // bootDrawn，ovSettle 再触发一次 gKick。
  if(bootListPartial&&boot!==handoffBoot)void fillListFromServer().then(()=>{if((qy||qp)&&typeof visibleRowsReady==='function')void ovSettle()});else if(boot&&boot.ws&&boot.ws.idListsDeferred===true)void fillListFromServer().then(()=>{if((qy||qp)&&typeof visibleRowsReady==='function')void ovSettle()});if(qy||qp)void ovSettle();}catch(e){if(!(e&&(e.timeout||e.transport||e.disconnected))){if(ovFailOut)ovFailOut();showError('listError',e)}}})();
// Reached only if the whole script parsed and ran. The page's bootstrap uses it
// to notice a mangled cached copy of this file and fetch a fresh one.
window.__pocketAppReady=true;
</script></body></html>`
}
// Both guided pages run the same handoff, so its organs are written once here:
// one bounded fetch, one dwell floor, one verify round trip. A fix to any of them
// cannot land on one page and miss the other.
// 四页统一的三段版式（logo+Pocket / Curiouser and curiouser! / .card 内容区）：沿用 093e3567 的旧 UI 元素与 token。
const POCKET_STAGE_CSS = `:root{color-scheme:light;--bg:#fff;--card:#fff;--panel:#f7f8fa;--ink:#18191c;--muted:#6b7076;--line:#e5e7eb;--brand:#4d6bfe;--danger:#c62f3c}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#141416;--card:#1d1d20;--panel:#202023;--ink:#f5f5f6;--muted:#95979d;--line:#303034;--brand:#6f86ff;--danger:#ff9ba1}}*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.stage{width:100%;max-width:340px;display:flex;flex-direction:column;align-items:center;gap:18px}.brand{display:flex;align-items:center;gap:8px;justify-content:center;margin:0;font-size:13px;font-weight:600}.brand em{font-style:normal;font-weight:500;opacity:.75}.card{position:relative;width:100%;text-align:center}.card h1{margin:0 0 8px;font-size:24px;line-height:1.25;font-weight:600}.card p{margin:0;color:var(--muted);font-size:14px;line-height:1.65}@media(max-height:520px){body{align-items:flex-start;padding:12px}.stage{gap:12px}}html.pinKb{height:100%;overflow:hidden}html.pinKb body{position:absolute;left:0;right:0;top:var(--pinTop,0px);height:var(--pinH,100dvh);min-height:0;padding:6px 24px;overflow:hidden;align-items:center;justify-content:center}html.pinKb .stage{gap:10px}html.pinKb input{margin-top:14px}`
const POCKET_PIN_CSS = `.guidance{margin:13px auto 0;max-width:310px}.primary,#pinSubmit,#submit{display:flex;align-items:center;justify-content:center;width:100%;height:44px;margin-top:12px;border:1px solid var(--ink);border-radius:12px;background:var(--ink);color:var(--bg);font:inherit;font-weight:600;cursor:pointer;text-decoration:none}.primary{height:50px;margin-top:26px;border-radius:15px;font-weight:650}#retryBtn{margin-top:12px}.quiet{width:100%;height:44px;margin-top:10px;border:1px solid var(--line);border-radius:12px;background:transparent;color:var(--ink);font:inherit;cursor:pointer}.note{min-height:20px;margin-top:14px;padding:10px 12px;border-radius:10px;background:var(--panel);color:var(--danger);font-size:13px}input{width:100%;height:52px;margin-top:22px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink);text-align:center;font:28px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.28em}#pinBox[hidden],#retryBtn[hidden],#guidance[hidden],#lanRisk[hidden],#pairWaitHint[hidden]{display:none}@keyframes bspin{to{transform:rotate(360deg)}}#pinSubmit.is-waiting::after,#submit.is-waiting::after{content:'';display:inline-block;width:13px;height:13px;margin-left:9px;border:2px solid var(--line);border-top-color:var(--brand);border-radius:50%;animation:bspin .7s linear infinite;vertical-align:-1px}@media(prefers-reduced-motion:reduce){#pinSubmit.is-waiting::after,#submit.is-waiting::after{animation:none}}#pinSubmit:disabled,#submit:disabled{opacity:.55;cursor:default}#status{position:absolute;left:0;right:0;top:100%}`
function sharedStageScript() {
  return `const FETCH_TIMEOUT_MS=10000;
function withTimeout(promise,ms){let timer;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),ms)});return Promise.race([promise,timeout.finally(()=>clearTimeout(timer))])}
// A guided page crosses the tunnel several times before it can hand over, and one
// dropped round trip used to be terminal: on 2026-10-21 a single failed read left
// the phone on a card reading "cannot reach the desktop" while the desktop was
// running fine, with nothing left to tap. Reads retry in place with a growing
// backoff. Answers that cannot change are not retried — the consent gate and a
// revoked session would only repeat themselves.
async function withRetry(work,attempts){const n=attempts||3;let last=null;for(let i=0;i<n;i++){try{return await work()}catch(e){last=e;if(e&&(e.consentGate||e.unauthorized))throw e;if(i<n-1)await new Promise(r=>setTimeout(r,900*(i+1)))}}throw last}
// 失败现场上报（2026-10-21）：手机侧两次停在“四步卡住＋红字”，桌面日志却没有任何对应行，
// 分不清是请求没发出、被边缘 502 挡下、还是页面自己的异常。这里把 tag/detail 发给桥的
// /__diag，桥只写一行 warn（不回包、不入库）——下次复现就能当场定因，不再靠猜。
function diag(tag,detail){try{if(!navigator.sendBeacon)return;const d=detail&&(detail.stack||detail.message||detail);navigator.sendBeacon('/__diag',JSON.stringify({tag:tag,detail:String(d||'').slice(0,240),page:location.pathname,host:location.hostname}))}catch{}}
if(typeof window!=='undefined'){window.addEventListener('error',e=>diag('error',(e&&e.message||'')+' @'+(e&&e.lineno||0)+':'+(e&&e.colno||0)));window.addEventListener('unhandledrejection',e=>diag('reject',e&&e.reason))}
function pinError(message){const error=new Error(message);error.pinMessage=message;return error}
// 一次冷启动只露一张卡（判据 C3）：两个引导页走完阶梯、真跳转之前记下标记，落地页的
// 读门（lib/pages.js:3439）才不会在跳进 '/' 之后再露第二张卡。
function markBooted(){try{sessionStorage.setItem('pocketBootedAt',String(Date.now()))}catch{}}
let stagePinnedSessionIds=[];
let stageUngroupedIds=[];
let stageItems=[];
let stageWorkspaces=[];
let stageZones={main:[],other:[],room:[]};
let stageDone={ws:false,sess:false,team:false};
// 冷开首屏画多少条尾巴——与桥侧 BOOT_PRELOAD_TAILS 同口径（用户 m01424③：「置顶加 24
// 小时之内全部进首页显示，先只加载更新时间最新的 10 个，剩下的进去以后再开始慢慢
// 加载」）。它管的是首屏画多少；名额与桥侧同源，都读 BOOT_PRELOAD_CAP。
const BOOT_TAIL_PRELOAD=${BOOT_PRELOAD_CAP};
// 消息读数要真能成值，请求集合就是这一批预载名额（置顶＋24 小时窗＋三区，排除
// 子代理/隐藏/未归属），桥侧按同一集合计数（test/boot-landing.test.js:296-326）。
// 名额上限与桥侧同源 =10；旧口径「镜像 TAILS_MAX_SESSIONS=30、覆盖整份可见行」
// 已作废：超出名额的行由 requestVisibleTails 在落地后补齐（2026-11-24）。
const TAIL_COVER_MAX=${BOOT_PRELOAD_CAP};
// 预读选择只有一份实现（判据 §2 甲）：页侧与桥侧读同一个 bootPreloadIds，窗长读主页
// 同一份 RECENT_WINDOW_MS（判据 1）。这两行把那一份函数与它要的两个助手带进本页脚本。
const bootPreloadIds=${bootPreloadIds.toString()};
const botStage=${botStage.toString()};
const unclaimedSessionIds=${unclaimedSessionIds.toString()};
const EMPTY_LABELS={bot:'',rooms:'',tagMain:'',tagNoModel:''};
// 预读集合等三趟读（workspace.list／session.list／bot.team）都落地之后才算：抢跑时
// stageZones 还是空三区，页侧交出的集合与桥侧不同，判据 8 就失守。每趟读不论成败都
// 把门关掉（rpc 的 finally），bot.team 被拒时这条腿照样 resolve。
const afterStageReads=()=>stageDone.ws&&stageDone.sess&&stageDone.team;
// RPC bot.team 戳恒 0；只取 boot 现有字段，Map 不落盘。
const stampBoot=(typeof window!=='undefined'&&window.__POCKET_BOOT__)?window.__POCKET_BOOT__:(typeof cachedBoot!=='undefined'?cachedBoot:null);
const bootBotsForStamps=stampBoot&&stampBoot.team&&Array.isArray(stampBoot.team.bots)?stampBoot.team.bots:[];
const bootUpdatedAtById=new Map();
for(const bot of bootBotsForStamps)if(bot&&typeof bot.sessionId==='string'&&typeof bot.updatedAt==='number')bootUpdatedAtById.set(bot.sessionId,bot.updatedAt);
let bgTailsPromise=null;
const bgTails=(quiet)=>{if(!bgTailsPromise){bgTailsPromise=(async()=>{for(let i=0;i<160&&!afterStageReads();i+=1)await new Promise(r=>setTimeout(r,50));const ids=bootPreloadIds({rows:stageItems,pinnedIds:stagePinnedSessionIds,zones:stageZones,ungroupedIds:stageUngroupedIds,hiddenIds:unclaimedSessionIds(stageItems,stageWorkspaces).filter(id=>stageUngroupedIds.indexOf(id)<0).concat(typeof noSyncIds!=='undefined'?[...noSyncIds]:[]),now:Date.now(),windowMs:${RECENT_WINDOW_MS},cap:TAIL_COVER_MAX,teamSessionIds:[...stageZones.bot,...stageZones.room],botUpdatedAtById:bootUpdatedAtById});if(ids.length===0)return null;return rpc('session.tails',{sessions:ids,have:tailHave(ids)},quiet).catch(()=>null)})()}return bgTailsPromise};
const rpc=async(method,payload={},quiet)=>{try{const x=await withTimeout(fetch('/api/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({method,payload})}),FETCH_TIMEOUT_MS);if(new URL(x.url).pathname==='/consent'){const e=new Error('');e.consentGate=true;throw e}if(x.status===401){const e=new Error('unauthorized');e.unauthorized=true;throw e}const y=await x.json().catch(()=>null);if(!x.ok||!y||!y.ok){const er=new Error((y&&y.error)||('http '+(x&&x.status)));er.status=x&&x.status;throw er}const val=y.value;if(method==='workspace.list'){stagePinnedSessionIds=Array.isArray(val?.pinnedSessionIds)?val.pinnedSessionIds.slice():[];stageWorkspaces=Array.isArray(val?.items)?val.items:[];stageUngroupedIds=Array.isArray(val?.ungroupedSessionIds)?val.ungroupedSessionIds:stageUngroupedIds}else if(method==='session.list'){stageItems=Array.isArray(val?.items)?val.items:[]}else if(method==='bot.team'){stageZones=botStage(val,[],EMPTY_LABELS).reduce((zones,card)=>(zones[card.botSection]=card.sessionIds||[],zones),{bot:[],room:[]})}return val}finally{if(method==='workspace.list')stageDone.ws=true;else if(method==='session.list')stageDone.sess=true;else if(method==='bot.team')stageDone.team=true}};
// Monotone by design: the handoff builds its independent reads up front but walks
// them row by row, so each row lights the moment its own leg comes back and a late
// answer can never rewind the ladder. Nothing paces them either: a row lights the
// moment its own
// read comes back — the fixed per-step dwell this used to add was a made-up floor
// that could only postpone a ladder whose answers were already in hand
// (task card §2 A8: the ladder advances on results read back, never on a timer).
const stageRunner=(setStep)=>{let high=0;return async(index,work)=>{const value=await work();if(index+1>high){high=index+1;setStep(index+1)}return value}};
async function verifyPin(pin){const r=await withTimeout(fetch('/pair/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pin})}),FETCH_TIMEOUT_MS);const j=await r.json();if(r.status===429){const minutes=Math.max(1,Math.ceil(Number(j.retryAfter||r.headers.get('retry-after')||60)/60));throw pinError(T.rateLimited.replace('{n}',String(minutes)))}if(!j.ok)return{ok:false,rescan:Boolean(j.rescan||j.error==='expired')};return{ok:true,pending:j.pending===true,confirmId:j.confirmId,checkAfterMs:j.checkAfterMs}}
// #4a desktop confirmation: the desktop must approve the pairing before the
// phone may proceed. Polls /pair/pending until the entry is consumed; a
// transient fetch error keeps waiting (the server TTL answers expired on its
// own), the total wait is bounded. Both our own deadline and the server's
// expired mean "the desktop did not tap Allow", not a phone network fault, so
// they share T.confirmExpired; a denial has its own line. The budget is derived
// from the server TTL minus one poll, so the phone always gets the last legal
// answer before the bridge drops the entry.
const PAIR_CONFIRM_MAX_WAIT_MS=${PAIR_CONFIRM_TTL_MS - PAIR_POLL_AFTER_MS};
async function awaitPairConfirmation(verification){if(!verification||!verification.pending)return;const confirmId=String(verification.confirmId||'');let wait=Number(verification.checkAfterMs);wait=Number.isFinite(wait)&&wait>0?wait:2000;const deadline=Date.now()+PAIR_CONFIRM_MAX_WAIT_MS;for(;;){if(Date.now()>deadline)throw pinError(T.confirmExpired);await new Promise(resolve=>setTimeout(resolve,wait));let j=null;try{const r=await withTimeout(fetch('/pair/pending?confirmId='+encodeURIComponent(confirmId),{cache:'no-store'}),FETCH_TIMEOUT_MS);j=await r.json()}catch{j=null}if(!j)continue;if(j&&j.approved)return;if(j&&j.pending===true)continue;throw pinError(j&&j.reason==='denied'?T.confirmDenied:T.confirmExpired)}}
async function showPinOnDesktop(){try{await fetch('/pair/retry',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})}catch{}}
// The wait line is the only place that names the real unlock action; the lookup
// is by id because the PIN page does not define the $ helper.
function showPairWaitHint(on){const el=document.getElementById('pairWaitHint');if(el)el.hidden=!on}
// PIN 配对/重连页的键盘态：WeChat Android 键盘只缩 visualViewport（或平移），布局视口/100dvh 不变，
// 居中的 .stage 会被顶出可视区。只在输入框聚焦且视口真缩小时把 body 定位到可视窗口（offsetTop + height）；
// 键盘收起/失焦立即移除 class 与内联变量，恢复原居中版式。其他页面不含这段脚本，不受影响。
function pinKeyboard(){const root=document.documentElement,pin=document.getElementById('pin');if(!root||!pin)return;const vv0=window.visualViewport;let baseH=Math.max(Math.round(window.innerHeight||0),Math.round((vv0&&vv0.height)||0))||844,raf=0;function paint(){raf=0;const vv=window.visualViewport,ih=Math.round(window.innerHeight||0),vh=Math.round((vv&&vv.height)||ih||0),vt=Math.max(0,Math.round((vv&&vv.offsetTop)||0));const focused=document.activeElement===pin;if(!focused&&ih>baseH)baseH=ih;const shrunk=vh<baseH-80||ih<baseH-80;if(focused&&(shrunk||vt>4)){root.classList.add('pinKb');root.style.setProperty('--pinTop',vt+'px');root.style.setProperty('--pinH',Math.max(1,Math.min(vh,ih||vh))+'px')}else{root.classList.remove('pinKb');root.style.removeProperty('--pinTop');root.style.removeProperty('--pinH')}}const queue=()=>{if(!raf)raf=requestAnimationFrame(paint)};pin.addEventListener('focus',()=>{queue();setTimeout(queue,160);setTimeout(queue,360)});pin.addEventListener('blur',queue);window.visualViewport?.addEventListener('resize',queue);window.visualViewport?.addEventListener('scroll',queue);window.addEventListener('resize',queue);window.addEventListener('orientationchange',queue);document.addEventListener('visibilitychange',queue);paint()}
pinKeyboard();
`
}
export function renderMobileReconnectPage(
  locale,
  connectionMode = 'lan',
  options = {}
) {
  const zh = /^zh/i.test(String(locale || ''))
  const expired = options.expired === true
  const resumeUnavailable = options.resumeUnavailable === true
  // 首次访问没有"丢失"可言，这页不该报断线；配过对的再回来仍叫重连。
  const fresh = options.fresh === true
  const interactive = !expired && !resumeUnavailable
  // 2026-10-21（用户 m00008/m00170：「我多余页面的意思是指冷启动第一次输PIN码之前
  // 弹出来的那个页面」）：隧道档下这张落地卡是纯过渡。桥的 /pair/retry 在隧道档是写死
  // 的空转（lib/bridge.js:4735-4741 自注 "deliberate no-op"），只为了告诉手机去要密码；
  // 于是冷启动必然是「先看一张连接卡 → 再换成密码框」。既然密码框才是唯一要用的东西，
  // 首次访问就直奔它：标题直接说「输入连接密码」，省掉一次往返与一张多余页面。
  // 局域网档不照搬：那边 /pair/retry 才有真恢复语义（能续就续，续不了才要重新扫码）。
  const pinFirst = fresh && interactive && connectionMode === 'tunnel'
  const text = {
    title: fresh ? (zh ? '连接 Pocket' : 'Pairing Pocket') : zh ? '重新连接 Pocket' : 'Reconnect Pocket',
    heading: pinFirst
      ? (zh ? '输入连接密码' : 'Enter pairing password')
      : fresh
        ? (zh ? '连接 Pocket' : 'Connect to Pocket')
        : zh
          ? '连接已断开'
          : 'Connection lost',
    retry: zh ? '重新连接' : 'Reconnect',
    tunnelExit: zh ? '回电脑旁重新扫码' : 'Rescan at the computer',
    restoring: zh ? '正在恢复连接…' : 'Restoring connection…',
    pinHeading: zh ? '输入连接密码' : 'Enter pairing password',
    pinHint: zh ? '输入电脑端 Pocket 显示的连接密码。' : 'Enter the pairing password shown in Pocket on the computer.',
    pinSubmit: zh ? '连接' : 'Connect',
    showPin: zh ? '在电脑上查看密码' : 'Show password on the computer',
    invalid: zh ? '连接密码不正确。' : 'That pairing password is incorrect.',
    rateLimited: zh ? '尝试次数过多，请 {n} 分钟后再试。' : 'Too many attempts. Try again in {n} min.',
    connectWait: zh ? '正在连接…' : 'Connecting…',
    confirmWait: zh ? '等待电脑端确认…' : 'Waiting for approval on the computer…',
    confirmDenied: zh ? '电脑端拒绝了这次接入。请到电脑上打开 Pocket 配对页点「允许」，然后在手机上重新输入密码。' : 'The computer declined this pairing. Open the Pocket pairing page on the computer, tap "Allow", then enter the password again on the phone.',
    confirmExpired: zh ? '电脑端没有确认这次接入。请到电脑上打开 Pocket 配对页点「允许」，然后在手机上重新输入密码。' : 'The computer did not approve this pairing. Open the Pocket pairing page on the computer, tap "Allow", then enter the password again on the phone.',
    confirmWhere: zh ? '请到电脑上打开 Pocket 配对页，点「允许」；手机保持此页不要退出。' : 'Open the Pocket pairing page on the computer and tap "Allow"; keep this page open on the phone.',
    confirmRescanHint: zh ? '若电脑上的配对页已经关闭，请重新打开它；二维码失效时可回到电脑前重新扫码。' : 'If the pairing page on the computer was closed, open it again; if the QR code has expired, go back to the computer and scan a new one.',
    unavailable: zh ? '暂时无法连接桌面端，请确认 Pocket 正在运行。' : 'Cannot reach the desktop. Make sure Pocket is running.',
    timeout: zh ? '网络超时，请检查手机网络后重试。' : 'Network timed out. Check your connection and retry.',
    openFailed: zh ? '页面打开失败，请点重新连接重试。' : 'Failed to open the page. Tap Reconnect to retry.',
    stageFailed: zh ? '页面没打开成功，请点重试。' : 'The page did not finish opening. Tap retry.',
    // The stage script fails a confirmation with 'expired' (audit C-P1-3): without this
    // key the phone fell through to the generic "the network dropped" line below.
    expired: zh ? '连接已过期，请在电脑上重新扫码。' : 'This connection expired. Scan the new QR code on the computer.',
    netFailed: zh ? '网络不稳，请点重试。' : 'The network dropped. Tap retry.',
    superseded: zh ? '这条连接已被别的页面接管，请重新输入密码。' : 'Another page took over this connection. Enter the password again.',
    rescanHeading: zh ? '需要重新扫码' : 'Rescan required',
    rescanGuidance: zh ? '连接无法自动恢复。请回到电脑前，在 Pocket 里扫描新的二维码。' : 'The connection cannot be restored automatically. Go back to the computer and scan the new QR code in Pocket.',
    guidance: resumeUnavailable
      ? zh
        ? '这部手机没有可恢复的连接。请回到电脑前，扫描 Pocket 里的新二维码。'
        : 'This phone has no saved connection. Go back to the computer and scan the new QR code in Pocket.'
      : connectionMode === 'tunnel'
        ? expired
          ? zh
            ? '远程地址已失效，请在电脑上的 Pocket 扫描新二维码。'
            : 'This remote address is no longer valid. Scan the new QR code in Pocket on the computer.'
          : zh
            ? '输入电脑端 Pocket 显示的连接密码。'
            : 'Enter the pairing password shown in Pocket on the computer.'
        : zh
          ? '手机与电脑需在同一 Wi-Fi，正在自动重连…'
          : 'Stay on the same Wi-Fi; reconnecting automatically…',
    lanRisk: zh
      ? '局域网走明文传输，同一网络下可能被听到；要保密就切到公网。'
      : 'Traffic on the local network is unencrypted and can be overheard there. Switch to the public link when it needs to stay private.',
    brandLine: zh ? 'Curiouser and curiouser!' : 'Curiouser and curiouser!',
    brandReady: zh ? 'Pocket 一级准备' : 'Pocket stage-1 ready'
  }
  const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : ''
  const arrowSvg = '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  // Terminal variants (expired tunnel / no saved session) have no automatic
  // recovery — a /reconnect link would just re-render the same dead page.
  // Tunnel mode can never resume on its own: the tunnel hostname rotates on
  // every desktop start and the session cookie is host-scoped, so /pair/retry
  // only ever answers pinRequired. A retry button there is dead UI sitting
  // next to the PIN box the phone actually needs.
  // The two wordmark routes sit behind the pairing gate, and this page's whole audience
  // is a phone that has not paired yet: it used to get a 401 and an empty header slot.
  // The bridge hands over a data URI when it has one; with nothing in hand the brand row
  // stays plain text, so even the half-finished state reads correctly instead of showing
  // a broken image.
  const icon = typeof options.icon === 'string' ? escapeHtml(options.icon) : null
  const showRetry = interactive && connectionMode !== 'tunnel'
  const action = showRetry
    ? `<button id="retryBtn" class="primary" type="button" data-action="retry" hidden>${text.retry}${arrowSvg}</button>`
    : ''
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#141416" media="(prefers-color-scheme:dark)"><title>${text.title}</title><style>${POCKET_STAGE_CSS}${POCKET_PIN_CSS}</style></head><body><main class="stage">${transitionBrandRow(icon)}<div class="card" id="content"><h1 id="heading">${text.heading}</h1><p class="guidance" id="guidance">${text.guidance}</p>${connectionMode !== 'tunnel' ? `<p class="guidance" id="lanRisk" style="margin-top:10px;font-size:12.5px">${text.lanRisk}</p>` : ''}<div id="pinBox"${pinFirst ? '' : ' hidden'}><form data-form="pin"><input id="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="12" pattern="\\d{6,12}" required><button id="pinSubmit" type="submit">${text.pinSubmit}</button></form></div><p class="guidance" id="pairWaitHint" hidden>${text.confirmWhere}</p><div id="status" class="note" hidden></div>${action}</div></main>${interactive ? `<script${nonceAttr}>const T=${scriptJson(text)};const TUNNEL=${connectionMode === 'tunnel'};
const MODE='auto';
const ZH=${zh};
const PIN_FIRST=${pinFirst};
const SHELL_ASSETS=${scriptJson(options.assets ?? null)};
${sharedStageScript()}
const $=id=>document.getElementById(id);
// The network starts warming on the first byte of this page (2026-10-10): the shell
// assets are the same for every pairing, so they come down while the phone types the
// PIN. Nothing awaits this warm-up — D4 took the boot read off the PIN→jump path, so
// failure is silent and the landing document carries the boot payload itself.
(async()=>{if(!SHELL_ASSETS)return;const urls=[SHELL_ASSETS.cssUrl,SHELL_ASSETS.jsUrl].filter(Boolean);await Promise.all(urls.map(async(url)=>{try{const res=await withTimeout(fetch(url),FETCH_TIMEOUT_MS);if(res.ok)await withTimeout(res.text(),FETCH_TIMEOUT_MS)}catch{}}))})().catch(()=>{});
// 失败复原单点：连接按钮回输入态、转圈停、可用（看门狗报失败时共用同一份复原）。
function fail(msg,opts){const status=$('status'),btn=$('retryBtn'),pin=$('pinSubmit');if(pin){pin.textContent=T.pinSubmit;pin.classList.remove('is-waiting');pin.disabled=false}showPairWaitHint(false);status.textContent=msg;status.hidden=false;if(btn)btn.hidden=false;
  // Tunnel mode has no retry button (the tunnel hostname rotates on every desktop
  // start, so a retry can only answer pinRequired); what the phone needs instead is
  // the way back to a fresh QR code. Non-tunnel keeps the bare retry affordance.
  if(TUNNEL&&!$('tunnelExit')&&opts&&opts.allowRescan){const exit=document.createElement('a');exit.id='tunnelExit';exit.href='/disconnected';exit.textContent=T.tunnelExit;exit.style.cssText='display:inline-block;margin-top:14px;padding:11px 20px;border-radius:12px;background:var(--ink);color:var(--bg);text-decoration:none;font-weight:600';status.after(exit)}}
// Entry point: ask the bridge to restore the suspended session. The contract is
// {reconnected}|{pinRequired}|{rescan}|{redirectUrl}, one guided continuation
// per branch instead of dumping the user on a dead card.
async function startRetry(){const status=$('status'),btn=$('retryBtn');if(btn)btn.hidden=true;status.textContent=T.restoring;status.hidden=false;
  try{
    const r=await withTimeout(fetch('/pair/retry',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),FETCH_TIMEOUT_MS);
    const j=await r.json();
    if(!r.ok||!j.ok)throw new Error('http');
    if(j.redirectUrl){location.replace(j.redirectUrl);return}
    if(j.reconnected){connected();return}
    if(j.pinRequired){showPin();return}
    if(j.rescan){showRescan();return}
    throw new Error('payload');
  }catch(e){if(e&&e.consentGate){location.replace('/consent?next=/');return}fail(e&&e.message==='timeout'?T.timeout:T.unavailable)}}
function showPin(){$('heading').textContent=T.pinHeading;$('guidance').textContent=T.pinHint;const status=$('status');status.hidden=true;status.textContent='';$('pinBox').hidden=false;$('guidance').hidden=false;const btn=$('retryBtn');if(btn)btn.hidden=true;setTimeout(()=>{const el=$('pin');if(el&&document.activeElement!==el)el.focus()},60)}
// Static terminal branch: swap the interactive hosts for the rescan card.
function showRescan(){$('content').innerHTML='<h1>'+T.rescanHeading+'</h1><p class="guidance">'+T.rescanGuidance+'</p>'}
async function submitPin(event){event.preventDefault();const pin=$('pin').value.trim(),submit=$('pinSubmit'),status=$('status');submit.disabled=true;status.hidden=true;status.textContent='';
  // 失败复原单点：连接按钮回输入态、转圈停（catch 与 rescan 分支共用）。
  // 骨架（标题／说明／LAN 警告／密码框）全程不隐藏，等待期不动它，故无需复原。
  const restore=()=>{submit.textContent=T.pinSubmit;submit.classList.remove('is-waiting');showPairWaitHint(false)};
  // R1.1/R1.2：点下去的这一瞬就进等待态——按钮已禁用，标签当场换成中性连接文案，
  // 不等 verifyPin 回包。电脑端确认文案只在 pending 回包之后出现。
  submit.textContent=T.connectWait;
  // D2：等待期骨架不下塌——标题／说明／LAN 警告／密码框全程在屏上，进度只占连接按钮这一位。
  // R1.3：转圈是按钮内的 bspin，prefers-reduced-motion 下停转（本页内联样式有覆盖）。
  submit.classList.add('is-waiting');
  try{
    const verification=await verifyPin(pin);
    if(!verification.ok){if(verification.rescan){restore();showRescan();return}throw pinError(T.invalid)}
    // Same pending-pairing contract as the first-time PIN page: the desktop
    // must approve before the guided handoff may run.
    if(verification.pending){submit.textContent=T.confirmWait;showPairWaitHint(true);await awaitPairConfirmation(verification)}
    connected();
  }catch(e){if(e&&e.consentGate){location.replace('/consent?next=/');return false}if(e&&e.unauthorized){$('pin').value='';showPin();fail(T.superseded);restore();submit.disabled=false;return false}diag('submitPin',e);restore();const msg=e&&e.pinMessage?e.pinMessage:(e&&e.message==='timeout'?T.timeout:T.netFailed);fail(msg,{allowRescan:msg===T.unavailable||msg===T.netFailed});submit.disabled=false}
  return false}
// D3：验证成功直接进入主页：markBooted + location.replace('/') 同步执行，无成功告知页。
// 4 s 看门狗仅作导航失败兜底：fail() 先把连接按钮复原成可点的输入态，再报错（同一份失败复原单点）；
// 跳转前不摘按钮骨架（导航会把整页拆掉，提前摘会闪出一个能点的「连接」）。四腿预载与 12 s 竞速仍从 PIN→跳转路径移除（D4）。
function connected(){const status=$('status');status.hidden=true;status.textContent='';const btn=$('retryBtn');if(btn)btn.hidden=true;setTimeout(()=>{fail(T.openFailed)},4000);markBooted();location.replace('/')}
document.addEventListener('click',(event)=>{const el=event.target.closest('[data-action]');if(!el||el.disabled)return;if(el.dataset.action==='retry')startRetry();else if(el.dataset.action==='show-pin')showPinOnDesktop()});
document.addEventListener('submit',(event)=>{if(event.target.matches('form[data-form="pin"]')){event.preventDefault();submitPin(event)}});
// 首帧就是密码框时，不再去跑那一趟注定只回 pinRequired 的空转（隧道档的 /pair/retry
// 是桥写死的 no-op）；那一步只是把用户从一张多余页面推到密码框，这里直接把密码框
// 摆出来即可。局域网档保留自动重连——那边它有真恢复语义。
if(PIN_FIRST){setTimeout(()=>{const el=$('pin');if(el&&document.activeElement!==el)el.focus()},60)}else if(MODE==='auto')startRetry();
</script>` : ''}</body></html>`
}
/**
 * @param {DesktopPairingPageOptions} options
 * @returns {string}
 */
// 远程重启的告别页（0.4.34）：确认卡点下去手机页立即跳到这里。一张零 JS 的静态
// 纸——宿主死透后它也不吵不闹，把「回一句话拿地址」留在屏上。/bye 在 SW 的
// BYPASS 名单里，导航不会被缓存壳劫回应用（SW 对「/ 以外」的导航会优先回缓存壳，
// 不加 bypass 用户就会原地回到一个正在死掉的 pocket）。
export function renderByePage(locale, icon = null) {
  const zh = /^zh/i.test(String(locale || ''))
  const safeIcon = typeof icon === 'string' && icon ? escapeHtml(icon) : '/app-icon'
  // 四页统一三段版式，深底可读；两句冷态提示与首帧失败面共用 coldReturnLines。
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#141416"><title>Pocket</title><style>${POCKET_STAGE_CSS}:root{color-scheme:dark;--bg:#141416;--card:#1d1d20;--panel:#202023;--ink:#f5f5f6;--muted:#95979d;--line:#303034}.hint p{margin:8px 0 0;color:var(--muted);font-size:14px;line-height:1.7}.hint b{color:var(--ink);font-weight:650}</style></head><body><main class="stage">${transitionBrandRow(safeIcon)}<div class="card"><h1>${zh ? '正在重启' : 'Restarting'}</h1><div class="hint">${coldReturnHtml(zh)}</div></div></main></body></html>`
}
export function renderDesktopPairingPage(options) {
  const zh = /^zh/i.test(String(options.locale || ''))
  const text = {
    title: 'Pocket',
    lanHint: zh
      ? '扫一下就连上。手机和电脑要在同一个局域网里，速度最快。'
      : 'Scan to connect. Keep the phone and computer on the same local network — the fastest path.',
    tunnelHint: zh
      ? '走公网连接，手机在外面也能连回来，比局域网慢一点。'
      : 'Connects over the internet, so the phone can reach in from anywhere — a little slower than the local network.',
    tunnelLoading: zh ? '正在开通公网通道' : 'Opening the public link',
    lanLoading: zh ? '正在切回局域网' : 'Switching back to the local network',
    urlPendingTunnel: zh ? '公网地址生成中…' : 'Generating the public address…',
    urlPendingLan: zh ? '局域网地址生成中…' : 'Generating the local address…',
    modeLan: zh ? '局域网' : 'Local network',
    modeTunnel: zh ? '公网' : 'Public internet',
    manageHint: zh ? '这台手机已连上 Pocket。' : 'Your phone is connected to Pocket.',
    connected: zh ? '手机已连接' : 'Phone connected',
    closeHint: zh ? '连接会在后台保持，现在可以关闭此窗口。' : 'The connection stays active in the background. You can close this window now.',
    done: zh ? '完成' : 'Done',
    disconnect: zh ? '断开连接' : 'Disconnect',
    qrLabel: zh ? '配对二维码' : 'Pairing QR code',
    copy: zh ? '复制' : 'Copy',
    copied: zh ? '已复制' : 'Copied',
    pinLabel: zh ? '连接密码' : 'Pairing password',
    pinHintTemp: zh ? '5 分钟内有效，过期后需重新扫码。' : 'Valid for 5 minutes. Scan again after it expires.',
    pinHintDurable: zh ? '长效密码保存在本机，可随时重置或取消。' : 'Kept on this computer. Reset or cancel anytime.',
    pinConsent: zh ? '生成长期有效的连接密码' : 'Remember a durable pairing password',
    pinPrivacy: zh
      ? '长效密码只保存在本机，不上云、不写入二维码，可随时重置或取消。'
      : 'The durable password stays on this computer. It is not uploaded or added to the QR code.',
    pinReset: zh ? '重置密码' : 'Reset password',
    pinCancel: zh ? '取消长效密码' : 'Turn off durable password',
    pinClosed: zh ? '远程连接已断开，请重新开启。' : 'The remote connection dropped. Turn it back on.',
    expiresMinutes: zh ? '约 {n} 分钟后失效' : 'Expires in about {n} min',
    expiresSeconds: zh ? '{n} 秒后失效' : 'Expires in {n}s',
    expired: zh ? '二维码已过期，正在自动刷新…' : 'QR expired. Refreshing automatically…',
    qrRefresh: zh ? '刷新二维码' : 'Refresh QR code',
    tunnelError: zh ? '公网通道没打开：' : 'The public link did not open: ',
    
    lanRisk: zh
      ? '局域网走明文传输，同一网络下可能被听到；要保密就切到公网。'
      : 'Traffic on the local network is unencrypted and can be overheard there. Switch to the public link when it needs to stay private.',
    revoke: zh ? '吊销' : 'Revoke',
    revokeConfirm: zh ? '吊销后该手机需重新配对。确认吊销？' : 'This phone must pair again after revocation. Revoke?',
    revokeArmed: zh ? '确认吊销' : 'Confirm revoke',
    notifyHeading: zh ? '任务通知' : 'Task notifications',
    notifyChannelLabel: zh ? '通知渠道' : 'Channel',
    notifyChannelOff: zh ? '关' : 'Off',
    notifyKeyLabel: zh ? '推送密钥' : 'Push key',
    notifyEnabled: zh ? '启用通知' : 'Enable notifications',
    notifySave: zh ? '保存' : 'Save',
    notifyTest: zh ? '发送测试' : 'Send test',
    notifySaved: zh ? '已保存' : 'Saved',
    notifyTestSent: zh ? '测试已发送' : 'Test sent',
    notifyTestFailed: zh ? '测试发送失败' : 'Test failed',
    notifySaveFailed: zh ? '保存失败' : 'Save failed',
    clawbotLabel: zh ? '微信 ClawBot' : 'WeChat ClawBot',
    clawbotScanBtn: zh ? '扫码绑定微信' : 'Scan to bind WeChat',
    clawbotRebindBtn: zh ? '重新扫码绑定' : 'Re-scan to bind',
    clawbotResetBtn: zh ? '解除绑定' : 'Unbind',
    clawbotStatusBound: zh ? '已绑定微信：{u}' : 'Bound WeChat: {u}',
    clawbotStatusReady: zh ? '已接通' : 'Connected',
    clawbotStatusNeedMsg: zh ? '在微信回一句话即可接通' : 'Reply once in WeChat to connect',
    clawbotScanHint: zh ? '请用手机微信扫描二维码授权' : 'Please scan QR code in WeChat',
    clawbotScanned: zh ? '已扫码，请在微信中点击确认授权…' : 'Scanned, please confirm in WeChat…',
    clawbotActivated: zh ? '授权成功。在微信里随便回一句话，就接通了。' : 'Authorized. Reply anything in WeChat and it is connected.',
    clawbotQrFailed: zh ? '获取二维码失败，请重试' : 'Failed to get QR code, please retry',
    tunnelConfigHeading: zh ? '固定域名' : 'Fixed hostname',
    tunnelTokenLabel: zh ? '隧道 Token' : 'Tunnel token',
    tunnelHostnameLabel: zh ? '固定域名' : 'Hostname',
    // Inline HTML on purpose (2026-10-10): the operator needs to reach the
    // Cloudflare dashboard from this hint, and a bare URL they have to copy is
    // the whole friction. Rendered unescaped at the single site below.
    tunnelIngressHtml: zh
      ? '希望手机地址固定不变，就到 <a href="https://one.dash.cloudflare.com/" target="_blank" rel="noreferrer noopener">Cloudflare Zero Trust</a> 里加一条转发规则，指向本机 127.0.0.1 的桥端口（端口见桥启动日志 online 行），再把域名填到上面。'
      : 'To keep the address stable, add a route in <a href="https://one.dash.cloudflare.com/" target="_blank" rel="noreferrer noopener">Cloudflare Zero Trust</a> pointing at 127.0.0.1 on this machine&#39;s bridge port (see the online line in the bridge startup log), then fill the hostname in above.',
    tunnelConfigSaved: zh ? '已保存' : 'Saved',
    tunnelConfigFailed: zh ? '保存失败' : 'Save failed',
    // 诊断模式（0.4.27）。文案必须写代价，否则用户看到的是一个「开着似乎没坏处」的开关：
    // 开着时手机每滑动 1.5 s 回传一批滚动时序进 pocket.log；隧道每次重启换域名，
    // localStorage 按 origin 隔离 ⇒ 换域名后必须重新用带 ?probe=1 的链接进一次才会上报。
    // 2026-10-15 REQ4：用户问「开了调试模式以后你能不能看到所有信息？是不是只统计了滑动？」
    // ——答案是只看得到滚动几何，看不到任何内容（桥侧字符白名单 [0-9A-Za-z|/@.:-] 挡掉
    // 消息正文/DOM/网络）。旧文案只说「回传滚动数据」，不足以回答这个问题，补一句。
    diagHeading: zh ? '诊断' : 'Diagnostics',
    diagProbeLabel: zh ? '记录手机滚动时序' : 'Record phone scroll timings',
    diagProbeHint: zh
      ? '开启后，手机每滑动约 1.5 秒回传一批滚动数据，日志会持续增长。只记录滚动几何（位置与视口高度），不含消息内容。隧道每次重启都会换域名，换域名后需要用带 ?probe=1 的链接重新进一次手机页才会生效。排查完请关掉。'
      : 'While on, the phone sends a batch of scroll timings about every 1.5 seconds and the log keeps growing. Only scroll geometry (position and viewport height) is recorded - never message content. The tunnel gets a new domain on every restart, so after that you must re-enter the phone page through a link carrying ?probe=1. Turn it off when done.',
    diagPhoneUa: zh ? '手机浏览器 UA（最近一次）' : 'Phone browser UA (last seen)',
    diagSaved: zh ? '已保存' : 'Saved',
    diagSaveFailed: zh ? '保存失败' : 'Save failed',
    pairRequest: zh ? '待确认接入' : 'Pending pairings',
    pairAllow: zh ? '允许' : 'Allow',
    pairDeny: zh ? '拒绝' : 'Deny',
    modeDevices: zh ? '设备与通知' : 'Devices & alerts',
    modeDevicesFull: zh ? '设备与通知' : 'Devices & alerts',
    devFingerprint: zh ? '设备标识' : 'Device ID',
    devFirstPaired: zh ? '首次配对' : 'First paired',
    devCredExpiry: zh ? '连接有效期' : 'Connection expires',
    devLastSeen: zh ? '最后上线' : 'Last seen',
    devNeverSeen: zh ? '未记录' : 'never',
    devPermLan: zh ? '仅本地' : 'LAN only',
    devPermWan: zh ? '本地+公网' : 'LAN + public',
    devPermBadge: zh ? '访问范围：{v}' : 'Access: {v}',
    devMakeLan: zh ? '切为仅本地' : 'Restrict to LAN',
    devMakeWan: zh ? '开启公网' : 'Allow public',
    devExtend: zh ? '延长30天' : 'Extend 30 days',
    devExpirySoon: zh ? '还剩 {n} 天到期' : '{n} days left',
    expiryBannerText: zh ? '有设备将在 {n} 天后到期，到期后需要重新配对。' : 'A device expires in {n} days and needs pairing again after that.',
    expiryBannerAction: zh ? '去续期' : 'Extend',
    devExtendDone: zh ? '已延长 30 天' : 'Extended by 30 days',
    devPermDone: zh ? '权限已更新' : 'Access updated',
    devRevokeDone: zh ? '已吊销' : 'Revoked',
    devActionFailed: zh ? '操作失败' : 'Action failed',
    devOnline: zh ? '在线' : 'online',
    devOffline: zh ? '离线' : 'offline',
    devCredExpired: zh ? '{d}（已过期）' : '{d} (expired)',
    devEmpty: zh ? '还没有已配对的设备。' : 'No paired devices yet.',
    devLoading: zh ? '正在读取设备列表…' : 'Loading the device list…',
    devFailed: zh ? '设备列表读取失败。' : 'Failed to load the device list.',
    devRetry: zh ? '重试' : 'Retry',
    devicesHint: zh ? '管理已连接的手机，并配置任务通知的推送渠道。' : 'Manage connected phones and configure task notification channels.',
    wsPrefsHeading: zh ? '工作区同步与显示' : 'Workspace sync & display',
    wsPrefsHint: zh ? '先选「不同步」：不预载消息、不推送、不自动同步状态。只有勾选「不同步」后，才能勾选「不显示」；勾「不显示」会自动固定「不同步」，不能再取消。两项都不推送消息。' : 'Choose No sync first: messages are not preloaded or pushed, and its conversation state does not auto-sync. Only after No sync is checked can you check Hide; checking Hide pins No sync on, so it can no longer be unchecked. Neither option pushes messages.',
    wsPrefHide: zh ? '不显示' : 'Hide',
    wsPrefNoSync: zh ? '不同步' : 'No sync',
    wsPrefsSave: zh ? '保存' : 'Save',
    wsPrefsSaved: zh ? '已保存' : 'Saved',
    wsPrefsFailed: zh ? '保存失败' : 'Save failed',
    wsPrefsEmpty: zh ? '还没有工作区。' : 'No workspaces yet.'
  }
  const pinHintRemaining =
    !options.pinConsent && options.pinExpiresAt
      ? Math.max(0, Math.ceil((options.pinExpiresAt - Date.now()) / 1000))
      : 0
  const initialPinHint = options.pinConsent
    ? text.pinHintDurable
    : text.pinHintTemp + (pinHintRemaining ? ` (${pinHintRemaining}s)` : '')
  // Landing on 公网 (the middle tab) by default: the phone is reached over the
  // internet in every real session here, so the LAN tab was one click deep for a
  // mode nobody uses. When the tunnel has not started there is nothing to encode,
  // so the QR is withheld and the address line says so — the alternative is a LAN
  // URL sitting under a "公网" heading, which reads as a working public link.
  const modeView = options.connected ? 'devices' : 'tunnel'
  const publicPending = modeView === 'tunnel' && !options.tunnelActive
  const devicePanelHtml = `<div id="devicePanel" class="device-panel${modeView === 'devices' ? ' show' : ''}"><div id="deviceList" class="device-list"></div></div>`
  const notifyConfigOption = options.notifyConfig || {}
  const notifyChannel = typeof notifyConfigOption.channel === 'string' ? notifyConfigOption.channel : 'off'
  const tunnelConfigOption = options.tunnelConfig || {}
  const diagnosticsOption = options.diagnostics || {}
  const diagnosticsProbe = diagnosticsOption.probe === true
  // Which browser the phone runs. Header-derived and read-only: the bridge keeps
  // the last non-desktop User-Agent, so the phone sends nothing of its own.
  const diagnosticsPhoneUa = diagnosticsOption.phoneUa || null
  const diagnosticsPhoneUaLine = diagnosticsPhoneUa && diagnosticsPhoneUa.ua
    ? `${escapeHtml(String(diagnosticsPhoneUa.label || ''))} · ${escapeHtml(String(diagnosticsPhoneUa.ua))}`
    : '—'
  const pendingPairingItems = Array.isArray(options.pendingPairings) ? options.pendingPairings : []
  const pendingPairingCard = (item) => {
    const left = Math.max(0, Math.ceil(((Number(item.expiresAt) || 0) - Date.now()) / 1000))
    return `<div class="pair-request"><div class="pair-request-copy"><strong>${escapeHtml(item.label || '')}</strong><span>${escapeHtml(item.remoteAddress || '')} · ${left}s</span></div><div class="pin-actions"><button type="button" data-action="pair-approve" data-id="${escapeHtml(item.id || '')}">${text.pairAllow}</button><button type="button" data-action="pair-deny" data-id="${escapeHtml(item.id || '')}">${text.pairDeny}</button></div></div>`
  }
  // Neither panel may sit inside a container whose own visibility means "some other view".
  // #tunnelConfigPanel lived under #deviceExtras — which only ever opens in the devices view —
  // while its own .show asked for the tunnel view, so no state satisfied both and the fixed
  // hostname fields were unreachable (user report 2026-10-12: connected, wants to prefill the
  // Cloudflare hostname, cannot get there). #pendingPairings sat under .pairing-content, which
  // the connected state hid whole, so the 手机已连接 card covered the pairing requests it should
  // have shown. An empty list maps to an empty body, so the old length ternary is dropped.
  // It also sits at the page head, above #connection: at phone width all three tabs show
  // it without scrolling (2026-12-03).
  const tunnelConfigPanelHtml = `<div id="tunnelConfigPanel" class="pin-panel${modeView === 'tunnel' ? ' show' : ''}"><div class="pin-label">${text.tunnelConfigHeading}</div><label class="config-field"><span>${text.tunnelTokenLabel}</span><input id="tunnelToken" class="config-input" type="password" autocomplete="off" placeholder="${escapeHtml(tunnelConfigOption.tokenMasked || '')}"></label><label class="config-field"><span>${text.tunnelHostnameLabel}</span><input id="tunnelHostname" class="config-input" type="text" value="${escapeHtml(tunnelConfigOption.hostname || '')}" placeholder="name.example.com" spellcheck="false"></label><div class="pin-hint">${text.tunnelIngressHtml}</div><div class="pin-actions"><button type="button" data-action="tunnel-config-save">${text.notifySave}</button></div><div id="tunnelConfigStatus" class="pin-hint"></div></div>`
  const pendingPairingsHtml = `<div id="pendingPairings" class="pin-panel${pendingPairingItems.length ? ' show' : ''}" style="text-align:left">${pendingPairingItems.map(pendingPairingCard).join('')}</div>`
  // 工作区「不显示 / 不同步」两项并列、可独立多选。每个工作区一行两个 checkbox，
  // 「未分组」作为一个合成项一起列出（id 为桥侧约定的哨兵）。保存整份两个 id 列表。
  const workspacePrefsOption = options.workspacePrefs || {}
  const workspacePrefItems = Array.isArray(workspacePrefsOption.options) ? workspacePrefsOption.options : []
  const wsHiddenSet = new Set(Array.isArray(workspacePrefsOption.hidden) ? workspacePrefsOption.hidden : [])
  const wsNoSyncSet = new Set(Array.isArray(workspacePrefsOption.noSync) ? workspacePrefsOption.noSync : [])
  const workspacePrefRowsHtml = workspacePrefItems.length
    ? workspacePrefItems.map((item) => {
        const id = escapeHtml(String(item.id || ''))
        const hiddenChecked = wsHiddenSet.has(item.id)
        const noSyncChecked = wsNoSyncSet.has(item.id) || hiddenChecked
        return `<div class="ws-pref-row" data-ws-pref-id="${id}"><span class="ws-pref-name">${escapeHtml(String(item.title || item.id || ''))}</span><label class="ws-pref-box${hiddenChecked ? ' is-disabled' : ''}"><input type="checkbox" data-ws-pref="noSync"${noSyncChecked ? ' checked' : ''}${hiddenChecked ? ' disabled' : ''}><span>${text.wsPrefNoSync}</span></label><label class="ws-pref-box${noSyncChecked ? '' : ' is-disabled'}"><input type="checkbox" data-ws-pref="hidden"${hiddenChecked ? ' checked' : ''}${noSyncChecked ? '' : ' disabled'}><span>${text.wsPrefHide}</span></label></div>`
      }).join('')
    : `<div class="pin-hint">${text.wsPrefsEmpty}</div>`
  const workspacePanelHtml = `<div id="wsPrefsPanel" class="pin-panel${modeView === 'devices' ? ' show' : ''}"><div class="pin-label">${text.wsPrefsHeading}</div><div class="pin-hint" style="text-align:left;margin-top:6px">${text.wsPrefsHint}</div><div id="wsPrefsList" class="ws-pref-list">${workspacePrefRowsHtml}</div><div class="pin-actions"><button type="button" data-action="ws-prefs-save">${text.wsPrefsSave}</button></div><div id="wsPrefsStatus" class="pin-hint"></div></div>`
  const panelSectionsHtml = `<div id="deviceExtras" class="${modeView === 'devices' ? 'show' : ''}"><div id="notifyPanel" class="pin-panel show"><div class="pin-label">${text.notifyHeading}</div><label class="config-field"><span>${text.notifyChannelLabel}</span><select id="notifyChannel" class="config-input"><option value="off"${notifyChannel === 'off' ? ' selected' : ''}>${text.notifyChannelOff}</option><option value="serverchan"${notifyChannel === 'serverchan' ? ' selected' : ''}>Server酱</option><option value="bark"${notifyChannel === 'bark' ? ' selected' : ''}>Bark</option><option value="wxpusher"${notifyChannel === 'wxpusher' ? ' selected' : ''}>WxPusher</option><option value="clawbot"${notifyChannel === 'clawbot' ? ' selected' : ''}>${text.clawbotLabel}</option></select></label><div id="clawbotPanel" class="clawbot-panel"${notifyChannel === 'clawbot' ? '' : ' hidden'}><div id="clawbotBoundInfo" class="pin-hint"></div><div class="pin-actions"><button type="button" id="clawbotBindBtn" data-action="clawbot-bind">${text.clawbotScanBtn}</button><button type="button" id="clawbotResetBtn" data-action="clawbot-reset" class="is-danger" hidden>${text.clawbotResetBtn}</button></div><div id="clawbotQrWrap" class="clawbot-qr" hidden><div id="clawbotQrSvg"></div><div id="clawbotQrHint" class="pin-hint" style="margin-top:6px"></div></div></div><label id="notifyKeyRow" class="config-field"${notifyChannel === 'clawbot' ? ' hidden' : ''}><span>${text.notifyKeyLabel}</span><input id="notifyKey" class="config-input" type="password" autocomplete="off" placeholder="${escapeHtml(notifyConfigOption.keyMasked || '')}"></label><label class="pin-consent"><input id="notifyEnabled" type="checkbox"${notifyConfigOption.enabled ? ' checked' : ''}><span>${text.notifyEnabled}</span></label><div class="pin-actions"><button type="button" data-action="notify-save">${text.notifySave}</button><button type="button" data-action="notify-test">${text.notifyTest}</button></div><div id="notifyStatus" class="pin-hint"></div></div></div><div id="diagPanel" class="pin-panel${modeView === 'devices' ? ' show' : ''}"><div class="pin-label">${text.diagHeading}</div><label class="pin-consent"><input id="diagProbe" type="checkbox"${diagnosticsProbe ? ' checked' : ''}><span>${text.diagProbeLabel}</span></label><div class="pin-hint" style="margin-top:8px;text-align:left">${text.diagProbeHint}</div><div class="pin-hint" style="margin-top:8px;text-align:left;word-break:break-all">${text.diagPhoneUa}：${diagnosticsPhoneUaLine}</div><div class="pin-actions"><button type="button" data-action="diag-save">${text.notifySave}</button></div><div id="diagStatus" class="pin-hint"></div></div>`
  const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : ''
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${text.title}</title><style>
  :root{color-scheme:light;--bg:#fff;--surface:#fff;--panel:#f7f8fa;--ink:#18191c;--muted:#6b7076;--line:#e5e7eb;--brand:#4d6bfe;--danger:#c62f3c;--success-bg:#f2f8f4;--success-ink:#277347;--success-muted:#557565}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#141416;--surface:#1d1d20;--panel:#202023;--ink:#f5f5f6;--muted:#95979d;--line:#303034;--brand:#6f86ff;--danger:#ff9ba1;--success-bg:#17261d;--success-ink:#75c991;--success-muted:#8ab99a}}*{box-sizing:border-box}html,body{min-height:100%;background:var(--bg)}body{margin:0;color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.wrap{max-width:520px;margin:auto;padding:26px 32px 30px;text-align:center}.brand{display:flex;align-items:center;justify-content:center;gap:9px;font-weight:600;margin-bottom:14px}.brand img{width:39px;height:22px;object-fit:contain}.brand .dark-logo{display:none}@media(prefers-color-scheme:dark){.brand .light-logo{display:none}.brand .dark-logo{display:block}}h1{font-size:24px;line-height:1.25;font-weight:600;margin:0}p{margin:0;color:var(--muted)}
  .mode-panel{max-width:410px;margin:18px auto 0;padding:5px 8px 10px;border:1px solid var(--line);border-radius:15px;background:var(--panel)}
  .mode-switch{display:grid;grid-template-columns:1fr 1fr 1fr;width:100%;padding:3px;border-radius:11px;gap:3px}
  .mode-btn{min-width:0;height:34px;border:0;background:transparent;color:var(--muted);padding:0 10px;border-radius:9px;font-size:13px;font-weight:550;cursor:pointer;transition:background .15s,color .15s;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mode-btn.active{background:var(--surface);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.08)}
  .mode-btn:disabled{cursor:not-allowed;opacity:.5}.mode-btn.active:disabled{opacity:.72}
   .device-panel{display:none;margin-top:14px;max-width:410px;margin-left:auto;margin-right:auto}
   .device-panel.show{display:block}
   body.device-view .pairing-content{display:none}
   .device-card{border:1px solid var(--line);border-radius:12px;background:var(--surface);padding:12px;margin-top:10px;text-align:left}
   .device-card.is-offline{opacity:.78}
   .device-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
   .device-card-name{font-weight:600;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
   .device-badge{font-size:11px;padding:2px 7px;border-radius:99px;border:1px solid var(--line);color:var(--muted);flex:none}
   .device-badge.is-on{background:var(--success-bg);color:var(--success-ink);border-color:var(--success-ink)}
   .device-badge.is-warn{color:var(--brand);border-color:var(--brand)}
   .device-card-meta{margin:0 0 10px 0}
   .device-card-meta div{display:flex;gap:6px;font-size:12.5px;margin:3px 0}
   .device-card-meta dt{color:var(--muted);min-width:56px;flex:none}
   .device-card-meta dd{margin:0;color:var(--ink);word-break:break-all}
   .device-card-meta dd.is-expired{color:var(--danger)}
   .device-card-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
   .device-card-actions button{border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);padding:5px 10px;font-size:12px;cursor:pointer}
   .device-card-actions button:hover{background:var(--panel)}
   .device-card-actions button.is-danger{color:var(--danger);border-color:var(--danger)}
   .device-card-actions button.armed{background:var(--danger);color:var(--bg);border-color:var(--danger)}
   .device-card-actions button:disabled{opacity:.5;cursor:wait}
   .device-card .device-action-note{font-size:12px;color:var(--success-ink);margin-top:8px}
   .device-panel-empty,.device-panel-failed{display:none;align-items:center;justify-content:center;gap:8px;color:var(--muted);font-size:13px;margin-top:14px}
   .device-list.is-empty .device-panel-empty,.device-list.is-failed .device-panel-failed{display:flex}
   .device-panel-failed button{border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);padding:5px 12px;cursor:pointer}
  .connection{display:none;flex-direction:column;align-items:center;margin:24px auto 0;max-width:390px;padding:22px;border-radius:14px;background:var(--success-bg);color:var(--success-ink)}.connection.show{display:flex}.connection-title{font-size:16px;font-weight:600}.connection-title:before{content:'✓';display:inline-grid;place-items:center;width:24px;height:24px;margin-right:9px;border-radius:50%;background:#35a867;color:white}.connection-hint{max-width:310px;margin-top:8px;color:var(--success-muted);font-size:13px}.connection-actions{display:flex;gap:8px;margin-top:18px}.connection-actions button{min-width:94px;border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink);padding:8px 14px;cursor:pointer}.connection-actions .done{background:var(--ink);color:var(--bg);border-color:var(--ink)}.manage-connected .connection-hint,.manage-connected .done{display:none}.manage-connected .connection-actions{margin-top:16px}
  .pairing-content{margin-top:16px}.qr{display:inline-flex;background:#fff;padding:12px;border:1px solid var(--line);border-radius:16px;margin:0 0 10px;min-width:244px;min-height:244px;align-items:center;justify-content:center;position:relative}
  .qr svg{width:220px;height:220px;display:block}
  .qr-loading{position:absolute;inset:0;background:rgba(255,255,255,.94);border-radius:16px;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;font-size:13px;color:#18191c;font-weight:550}
  .qr-loading.show{display:flex}
  .loading-copy{display:flex;width:176px;align-items:center;justify-content:space-between;gap:12px}.loading-copy span:first-child{text-align:left}.loading-value{min-width:32px;text-align:right;color:#62666d;font-variant-numeric:tabular-nums}.tunnel-progress{width:176px;height:5px;overflow:hidden;border-radius:999px;background:#e5e7eb}.tunnel-progress span{display:block;width:0;height:100%;border-radius:inherit;background:var(--brand);transition:width .08s linear}@media(prefers-reduced-motion:reduce){.tunnel-progress span{transition:none}}
  .hint{min-height:38px;display:flex;align-items:center;justify-content:center;font-size:12.5px;line-height:1.55;max-width:370px;margin:7px auto 0;padding:0 5px}
  .url-row{display:flex;align-items:center;gap:8px;margin:10px auto 0;max-width:410px}.url{min-width:0;flex:1;font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--panel);border-radius:9px;padding:9px 11px;text-align:left;white-space:normal;word-break:break-all}.url.is-pending{color:var(--muted);word-break:normal}.copy{position:relative;display:grid;place-items:center;width:28px;height:28px;flex:none;border:0;background:transparent;color:var(--muted);padding:0;cursor:pointer}.copy:hover{color:var(--ink)}.copy-icon{display:block}.copy-done{display:none;place-items:center;width:16px;height:16px;border-radius:50%;background:#35a867;color:#fff}.copy.copied .copy-icon{display:none}.copy.copied .copy-done{display:grid}.copy-done svg{display:block}.copy-tip{position:absolute;left:50%;bottom:calc(100% + 8px);transform:translateX(-50%);background:#fff;color:#18191c;border-radius:6px;padding:5px 8px;font-size:12px;line-height:1.2;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.12);opacity:0;pointer-events:none}.copy-tip:after{content:'';position:absolute;left:50%;top:100%;transform:translateX(-50%);border:5px solid transparent;border-top-color:#fff}.copy:hover .copy-tip,.copy.copied .copy-tip{opacity:1}.lan-risk{max-width:340px;margin:10px auto 0;color:var(--muted);font-size:11.5px;line-height:1.6}
  .pin-panel{display:none;max-width:410px;margin:16px auto 0;padding:16px;border:1px solid var(--line);border-radius:14px;background:var(--panel)}.pin-panel.show{display:block}#deviceExtras{display:none}#deviceExtras.show{display:block}.pin-label{color:var(--muted);font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase}.pin-value{margin:8px 0 6px;font:40px/1.1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.18em}.pin-hint{color:var(--muted);font-size:12px}.pin-consent{display:flex;gap:8px;align-items:flex-start;margin-top:12px;text-align:left;font-size:13px}.pin-actions{display:flex;justify-content:center;gap:8px;margin-top:12px}.pin-actions[hidden]{display:none}.pin-actions button{border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink);padding:7px 12px;cursor:pointer}.ws-pref-list{margin-top:8px;text-align:left}.ws-pref-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid var(--line)}.ws-pref-row:first-child{border-top:0}.ws-pref-name{flex:1;min-width:0;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ws-pref-box{flex:none;display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted)}.ws-pref-box input{margin:0}.ws-pref-box input:disabled{cursor:not-allowed;filter:grayscale(1);opacity:.5}.ws-pref-box.is-disabled{opacity:.6}
  .tunnel-err{display:none;color:var(--danger);font-size:12px;margin:5px 7px 0}.tunnel-err.show{display:block}
  .expires{display:flex;align-items:center;justify-content:center;gap:5px;font-size:12px;margin-top:8px;color:var(--muted)}
  .expires-refresh{display:inline-grid;place-items:center;width:20px;height:20px;padding:0;border:0;background:transparent;color:var(--muted);cursor:pointer;border-radius:50%}
  .expires-refresh:hover{color:var(--ink)}
  .expires-refresh:disabled{opacity:.5;cursor:wait}
  .expires-refresh svg{width:13px;height:13px}
  .expires-refresh.spinning svg{animation:qrRefreshSpin .6s linear infinite}
  @keyframes qrRefreshSpin{to{transform:rotate(360deg)}}
  .config-field{display:block;margin-top:12px;text-align:left}
  .config-field>span{display:block;margin:0 2px 5px;color:var(--muted);font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase}
  .config-input{width:100%;height:38px;border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--ink);padding:0 11px;font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:normal}
  select.config-input{cursor:pointer}
  .pair-request{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;font-size:13px}
  .pair-request-copy{min-width:0;display:flex;flex-direction:column;text-align:left}
  .pair-request-copy span{color:var(--muted);font-size:12px}
  .clawbot-panel{margin-top:12px;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--surface);text-align:center}.clawbot-panel[hidden]{display:none}.clawbot-qr{display:flex;flex-direction:column;align-items:center;margin:10px auto 4px}.clawbot-qr[hidden]{display:none}.clawbot-qr svg{width:180px;height:180px;display:block}
  </style></head><body class="${options.connected ? 'manage-connected device-view' : ''}"><div class="wrap"><div class="brand"><img class="light-logo" src="/brand-logo/light" alt=""><img class="dark-logo" src="/brand-logo/dark" alt=""><span>DSH Pocket</span></div>
  <div class="mode-panel"><div class="mode-switch"><button id="btnLan" class="mode-btn${modeView === 'lan' ? ' active' : ''}" data-action="mode-lan"${options.connected ? ' disabled' : ''}>${text.modeLan}</button><button id="btnTunnel" class="mode-btn${modeView === 'tunnel' ? ' active' : ''}" data-action="mode-tunnel"${options.connected ? ' disabled' : ''}>${text.modeTunnel}</button><button id="btnDevices" class="mode-btn${modeView === 'devices' ? ' active' : ''}" data-action="mode-devices" title="${text.modeDevicesFull}">${text.modeDevices}</button></div><p class="hint" id="modeHint">${modeView === 'tunnel' ? text.tunnelHint : (modeView === 'devices' ? text.devicesHint : text.lanHint)}</p><div id="tunnelError" class="tunnel-err${options.tunnelActive && options.tunnelError ? ' show' : ''}">${options.tunnelActive && options.tunnelError ? text.tunnelError + escapeHtml(options.tunnelError) : ''}</div>${devicePanelHtml}</div>
  ${pendingPairingsHtml}
  <div id="expiryBanner" class="pin-panel" hidden></div>
  <div id="connection" class="connection${options.connected ? ' show' : ''}"><div class="connection-title">${text.connected}</div><p class="connection-hint">${text.closeHint}</p><div class="connection-actions"><button data-action="disconnect">${text.disconnect}</button><button class="done" data-action="done">${text.done}</button></div></div>
  <div class="pairing-content"><div id="qrContainer" class="qr"><div id="qrCode" role="img" aria-label="${text.qrLabel}">${publicPending ? '' : options.qrSvg}</div><div id="qrLoading" class="qr-loading${options.tunnelLoading ? ' show' : ''}"><div class="loading-copy"><span id="tunnelLoadingText">${text.tunnelLoading}</span><span id="tunnelProgressValue" class="loading-value">0%</span></div><div class="tunnel-progress" aria-hidden="true"><span id="tunnelProgressBar"></span></div></div></div><div class="url-row"><div class="url${publicPending ? ' is-pending' : ''}" id="url">${escapeHtml(publicPending ? text.urlPendingTunnel : options.pairingUrl)}</div><button type="button" id="copyBtn" class="copy" data-action="copy" aria-label="${text.copy}"><svg class="copy-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.25" y="5.25" width="7.5" height="7.5" rx="1.4" stroke="currentColor" stroke-width="1.3"/><path d="M3.75 10.25V3.75h6.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="copy-done" aria-hidden="true"><svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2.4 6.2 4.7 8.5 9.6 3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="copy-tip" id="copyTip">${text.copy}</span></button></div><p id="lanRisk" class="lan-risk"${options.tunnelActive ? ' hidden' : ''}>${text.lanRisk}</p><p class="expires"><span id="expiresText"></span><button type="button" id="qrRefreshBtn" class="expires-refresh" data-action="refresh" aria-label="${text.qrRefresh}" title="${text.qrRefresh}"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.6v3h-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button></p><div id="pinPanel" class="pin-panel${options.tunnelActive && options.pairingPin ? ' show' : ''}"><div class="pin-label">${text.pinLabel}</div><div id="pinValue" class="pin-value">${escapeHtml(options.pairingPin ?? '')}</div><p id="pinHint" class="pin-hint">${initialPinHint}</p><label class="pin-consent"><input id="pinConsent" type="checkbox" data-action="consent"${options.pinConsent ? ' checked' : ''}><span>${text.pinConsent}<br><small>${text.pinPrivacy}</small></span></label><div id="pinActions" class="pin-actions"${options.pinConsent ? '' : ' hidden'}><button type="button" data-action="reset">${text.pinReset}</button><button type="button" data-action="consent-off">${text.pinCancel}</button></div></div></div>${tunnelConfigPanelHtml}${panelSectionsHtml}${workspacePanelHtml}</div>
  <script${nonceAttr}>let end=${options.expiresAt},pairingUrl=${scriptJson(options.pairingUrl)},T=${scriptJson(text)},tunnelActive=${Boolean(options.tunnelActive)},selectedTunnelTab=${modeView === 'tunnel' ? true : Boolean(options.tunnelActive)},tunnelProvider=${scriptJson(options.tunnelProvider??null)},phoneConnected=${options.connected},modeView=sessionStorage.getItem('pocketModeView')||${JSON.stringify(modeView)},modeSwitching=false,tunnelProgressTimer=null,tunnelProgressStartedAt=0,copyFeedbackTimer=null,pinConsent=${Boolean(options.pinConsent)},pinExpiresAt=${options.pinExpiresAt ?? 'null'},expirySoonMs=7*86400000;
  // D2 contract: notifyConfig / tunnelConfig / pendingPairings arrive verbatim
  // from the bridge; a key or token never travels in the clear — only the
  // masked placeholder the bridge already sent does.
  const notifyConfig=${scriptJson({channel:notifyChannel,enabled:!!notifyConfigOption.enabled,keyMasked:notifyConfigOption.keyMasked||'',clawbot:notifyConfigOption.clawbot||{bound:false,hasContext:false,userIdMasked:''}})},tunnelConfig=${scriptJson({tokenMasked:tunnelConfigOption.tokenMasked||'',hostname:tunnelConfigOption.hostname||''})};
  let pendingPairings=${scriptJson(pendingPairingItems)};
  let clawbotState=notifyConfig.clawbot||{bound:false,hasContext:false,userIdMasked:''},clawbotQrPollTimer=null,clawbotContextPollTimer=null;
  function renderClawbotView(){const panel=document.getElementById('clawbotPanel'),keyRow=document.getElementById('notifyKeyRow'),ch=document.getElementById('notifyChannel').value;if(!panel)return;const isClaw=ch==='clawbot';panel.hidden=!isClaw;if(keyRow)keyRow.hidden=isClaw;if(!isClaw)return;const infoEl=document.getElementById('clawbotBoundInfo'),bindBtn=document.getElementById('clawbotBindBtn'),resetBtn=document.getElementById('clawbotResetBtn');if(clawbotState.bound){const userText=clawbotState.userIdMasked||T.devOnline,statusText=clawbotState.hasContext?T.clawbotStatusReady:T.clawbotStatusNeedMsg;infoEl.textContent=T.clawbotStatusBound.replace('{u}',userText)+' · '+statusText;infoEl.style.color=clawbotState.hasContext?'var(--success-ink)':'var(--brand)';bindBtn.textContent=T.clawbotRebindBtn;resetBtn.hidden=false}else{infoEl.textContent='';bindBtn.textContent=T.clawbotScanBtn;resetBtn.hidden=true}}
  async function bindClawbot(){const wrap=document.getElementById('clawbotQrWrap'),svgEl=document.getElementById('clawbotQrSvg'),hintEl=document.getElementById('clawbotQrHint'),bindBtn=document.getElementById('clawbotBindBtn');clearInterval(clawbotQrPollTimer);bindBtn.disabled=true;hintEl.textContent=T.clawbotScanHint;try{const r=await fetch('/desktop/notify/clawbot/qr');const j=await r.json();if(!j.ok){hintEl.textContent=T.clawbotQrFailed+(j.error?' ('+j.error+')':'');return}svgEl.innerHTML=j.qrSvg;wrap.hidden=false;const qrcode=j.qrcode;clawbotQrPollTimer=setInterval(async()=>{try{const sr=await fetch('/desktop/notify/clawbot/status?qrcode='+encodeURIComponent(qrcode));const sj=await sr.json();if(sj.status==='scaned'){hintEl.textContent=T.clawbotScanned}else if(sj.bound||sj.status==='confirmed'){clearInterval(clawbotQrPollTimer);wrap.hidden=true;clawbotState.bound=true;renderClawbotView();hintEl.textContent=T.clawbotActivated;pollClawbotContext()}}catch{}},1500)}catch{hintEl.textContent=T.clawbotQrFailed}finally{bindBtn.disabled=false}}
  function pollClawbotContext(){clearInterval(clawbotContextPollTimer);let attempts=0;clawbotContextPollTimer=setInterval(async()=>{attempts++;if(attempts>60){clearInterval(clawbotContextPollTimer);return}try{const r=await fetch('/desktop/notify');const j=await r.json();if(j.ok&&j.clawbot){clawbotState=j.clawbot;renderClawbotView();if(clawbotState.hasContext)clearInterval(clawbotContextPollTimer)}}catch{}},2000)}
  async function resetClawbot(){clearInterval(clawbotQrPollTimer);clearInterval(clawbotContextPollTimer);document.getElementById('clawbotQrWrap').hidden=true;try{const r=await fetch('/desktop/notify/clawbot/reset',{method:'POST'});const j=await r.json();if(j.ok){clawbotState=j.clawbot||{bound:false,hasContext:false,userIdMasked:''};document.getElementById('notifyChannel').value=j.channel||'off';document.getElementById('notifyEnabled').checked=!!j.enabled;renderClawbotView()}}catch{}}
  // In a standalone /desktop window (dataelement) this closes the window; in
  // the host iframe it asks the parent to close the in-app modal.
  function donePairing(){
    try{
      if(window.parent&&window.parent!==window){
        window.parent.postMessage({source:'dsh-pocket-glide',type:'done'},'*')
        return
      }
    }catch(e){}
    window.close()
  }
  async function copyUrl(){try{await navigator.clipboard.writeText(pairingUrl)}catch{return}const btn=document.getElementById('copyBtn'),tip=document.getElementById('copyTip');btn.classList.add('copied');tip.textContent=T.copied;clearTimeout(copyFeedbackTimer);copyFeedbackTimer=setTimeout(()=>{btn.classList.remove('copied');tip.textContent=T.copy},1800)}
  function escHtml(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
  function formatTimestamp(v){const d=new Date(v),p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes())}
  // #3a armed two-step revoke: the first tap only arms (3s bounce-back), the
  // second one within the window is what fires the POST.
  function disarmRevoke(button){clearTimeout(button._revokeTimer);button.dataset.armed='';button.classList.remove('armed');button.textContent=T.revoke;button.title=T.revokeConfirm;const note=button.parentElement&&button.parentElement.querySelector('[data-revoke-note]');if(note)note.remove()}
  async function revokeDevice(button){const id=button.dataset.id||'';if(button.dataset.armed!=='1'){button.dataset.armed='1';button.classList.add('armed');button.textContent=T.revokeArmed;clearTimeout(button._revokeTimer);button._revokeTimer=setTimeout(()=>disarmRevoke(button),3000);// The title alone is easy to hover past on a phone: say the consequence in
  // the row too while the button is armed, and take it back on disarm.
  if(button.parentElement&&!button.parentElement.querySelector('[data-revoke-note]')){const note=document.createElement('div');note.className='pin-hint';note.dataset.revokeNote='1';note.textContent=T.revokeConfirm;button.after(note)}return}
    button.disabled=true;try{const r=await fetch('/desktop/revoke',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:id})});if(r.ok){const card=button.closest('.device-card');deviceNote(card,T.devRevokeDone);await poll();loadDevicePanel()}}catch{}finally{button.disabled=false;if(button.isConnected)disarmRevoke(button)}}
  // #4a pending pairings: re-rendered by poll() and by the 1s tick (countdown).
  function renderPendingPairings(list){pendingPairings=Array.isArray(list)?list:[];const host=document.getElementById('pendingPairings');if(!host)return;host.classList.toggle('show',pendingPairings.length>0);if(!pendingPairings.length){host.innerHTML='';return}host.innerHTML='<div class="pin-label">'+T.pairRequest+'</div>'+pendingPairings.map((item)=>{const left=Math.max(0,Math.ceil(((Number(item.expiresAt)||0)-Date.now())/1000));return '<div class="pair-request"><div class="pair-request-copy"><strong>'+escHtml(item.label||'')+'</strong><span>'+escHtml(item.remoteAddress||'')+' · '+left+'s</span></div><div class="pin-actions"><button type="button" data-action="pair-approve" data-id="'+escHtml(item.id||'')+'">'+T.pairAllow+'</button><button type="button" data-action="pair-deny" data-id="'+escHtml(item.id||'')+'">'+T.pairDeny+'</button></div></div>'}).join('')}
  function renderExpiryBanner(devices){const host=document.getElementById('expiryBanner');if(!host)return;const now=Date.now();const due=(Array.isArray(devices)?devices:[]).filter((d)=>d&&Number(d.expiresAt)>now&&Number(d.expiresAt)-now<=expirySoonMs);if(!due.length){host.hidden=true;host.classList.remove('show');host.innerHTML='';return}const left=Math.min(...due.map((d)=>Number(d.expiresAt)-now));const days=Math.max(1,Math.ceil(left/86400000));host.innerHTML='<div class="pin-hint" style="text-align:left">'+escHtml(T.expiryBannerText.replace('{n}',String(days)))+'</div><div class="pin-actions"><button type="button" data-action="mode-devices">'+escHtml(T.expiryBannerAction)+'</button></div>';host.hidden=false;host.classList.add('show')}
  async function pairConfirm(id,approve){try{await fetch('/desktop/pair/confirm',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,approve})})}catch{}await poll()}
  // #2 notification config: the key field never carries the stored key back —
  // an empty submit keeps the stored key, the masked placeholder is the only
  // echo of what is on file.
  async function saveNotifyConfig(){const statusEl=document.getElementById('notifyStatus');const body={channel:document.getElementById('notifyChannel').value,enabled:document.getElementById('notifyEnabled').checked};const key=document.getElementById('notifyKey').value.trim();if(key)body.key=key;try{const r=await fetch('/desktop/notify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(j.ok){statusEl.textContent=T.notifySaved;const keyInput=document.getElementById('notifyKey');keyInput.value='';keyInput.placeholder=j.keyMasked||notifyConfig.keyMasked;if(j.clawbot){clawbotState=j.clawbot;renderClawbotView()}}else{statusEl.textContent=T.notifySaveFailed+(j.error?' ('+j.error+')':'')}}catch{statusEl.textContent=T.notifySaveFailed}}
  async function testNotifyConfig(){const statusEl=document.getElementById('notifyStatus');try{const r=await fetch('/desktop/notify/test',{method:'POST'});const j=await r.json();statusEl.textContent=j.ok&&j.delivered?T.notifyTestSent:T.notifyTestFailed}catch{statusEl.textContent=T.notifyTestFailed}}
  async function saveTunnelConfig(){const statusEl=document.getElementById('tunnelConfigStatus');const body={};const token=document.getElementById('tunnelToken').value.trim(),hostname=document.getElementById('tunnelHostname').value.trim();if(token)body.token=token;if(hostname)body.hostname=hostname;try{const r=await fetch('/desktop/tunnel/config',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(j.ok){statusEl.textContent=T.tunnelConfigSaved;const tokenInput=document.getElementById('tunnelToken');tokenInput.value='';tokenInput.placeholder=j.tokenMasked||tunnelConfig.tokenMasked;if(typeof j.hostname==='string')document.getElementById('tunnelHostname').value=j.hostname}else{statusEl.textContent=T.tunnelConfigFailed+(j.error?' ('+j.error+')':'')}}catch{statusEl.textContent=T.tunnelConfigFailed}}
  function syncLanRisk(){const el=document.getElementById('lanRisk');if(el)el.hidden=tunnelActive}
  async function saveDiagnostics(){const statusEl=document.getElementById('diagStatus');const box=document.getElementById('diagProbe');try{const r=await fetch('/desktop/diagnostics',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({probe:box.checked})});const j=await r.json();if(j.ok){statusEl.textContent=T.diagSaved;box.checked=j.probe===true}else{statusEl.textContent=T.diagSaveFailed+(j.error?' ('+j.error+')':'')}}catch{statusEl.textContent=T.diagSaveFailed}}
  function syncWorkspacePrefBox(input){const box=input.parentElement;if(box&&box.classList)box.classList.toggle('is-disabled',input.disabled)}
  // Dependency order: 「不显示」can only be picked after 「不同步」; picking it pins
  // 「不同步」on and locks it, dropping 「不显示」releases the lock but keeps it on,
  // and clearing 「不同步」clears the dependent 「不显示」.
  function syncWorkspacePrefRow(row){const n=row.querySelector('input[data-ws-pref="noSync"]'),h=row.querySelector('input[data-ws-pref="hidden"]');if(!n||!h)return;if(h.checked)n.checked=true;if(!n.checked)h.checked=false;n.disabled=h.checked;h.disabled=!n.checked;syncWorkspacePrefBox(n);syncWorkspacePrefBox(h)}
  async function saveWorkspacePrefs(){const statusEl=document.getElementById('wsPrefsStatus');const hidden=[],noSync=[];for(const row of document.querySelectorAll('#wsPrefsList .ws-pref-row')){const id=row.getAttribute('data-ws-pref-id');if(!id)continue;const h=row.querySelector('input[data-ws-pref="hidden"]'),n=row.querySelector('input[data-ws-pref="noSync"]');if(h&&h.checked)hidden.push(id);if(n&&n.checked)noSync.push(id)}try{const r=await fetch('/desktop/workspace-prefs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({hidden,noSync})});const j=await r.json();statusEl.textContent=j.ok?T.wsPrefsSaved:T.wsPrefsFailed+(j.error?' ('+j.error+')':'')}catch{statusEl.textContent=T.wsPrefsFailed}}
  function syncModeControls(connected){phoneConnected=connected;const disabled=connected||modeSwitching;document.getElementById('btnLan').disabled=disabled;document.getElementById('btnTunnel').disabled=disabled}
  function syncModeSelection(view){document.getElementById('btnLan').classList.toggle('active',view==='lan');document.getElementById('btnTunnel').classList.toggle('active',view==='tunnel');document.getElementById('btnDevices').classList.toggle('active',view==='devices')}
  function setModeView(view){modeView=view;syncModeSelection(view);syncModeControls(phoneConnected);document.getElementById('devicePanel').classList.toggle('show',view==='devices');document.getElementById('deviceExtras').classList.toggle('show',view==='devices');document.getElementById('diagPanel').classList.toggle('show',view==='devices');document.getElementById('wsPrefsPanel').classList.toggle('show',view==='devices');document.getElementById('tunnelConfigPanel').classList.toggle('show',view==='tunnel');document.body.classList.toggle('device-view',view==='devices');const hint=document.getElementById('modeHint');if(hint)hint.textContent=view==='tunnel'?T.tunnelHint:(view==='devices'?T.devicesHint:T.lanHint)}
  function showDevicePanel(){setModeView('devices');loadDevicePanel()}
  function deviceState(device){return device.online ? T.devOnline : T.devOffline}
  function devicePermBadge(device){const lan = device.permission === 'lan';return lan ? T.devPermLan : T.devPermWan}
  function devicePermLabel(device){const lan = device.permission === 'lan';return lan ? T.devMakeWan : T.devMakeLan}
  function deviceCredLabel(device){const expired = device.expiresAt && device.expiresAt <= Date.now();return expired ? T.devCredExpired.replace('{d}',formatTimestamp(device.expiresAt)) : formatTimestamp(device.expiresAt)}
  function deviceFirstSeen(device){return device.firstPairedAt ? formatTimestamp(device.firstPairedAt) : T.devNeverSeen}
  function deviceLastSeen(device){return device.lastSeenAt ? formatTimestamp(device.lastSeenAt) : T.devNeverSeen}
  function deviceNote(card,text){if(!card)return;let note=card.querySelector('.device-action-note');if(!note){note=document.createElement('div');note.className='device-action-note';card.appendChild(note)}note.textContent=text}
   function deviceCardHtml(device){const expired = device.expiresAt && device.expiresAt <= Date.now();const leftMs = device.expiresAt ? Number(device.expiresAt) - Date.now() : 0;const soon = !expired && leftMs > 0 && leftMs <= expirySoonMs;const soonBadge = soon ? '<span class="device-badge is-warn">'+escHtml(T.devExpirySoon.replace('{n}',String(Math.ceil(leftMs/86400000))))+'</span>' : '';const hasId = Boolean(device.id);const permTarget = device.permission === 'lan' ? 'lan+wan' : 'lan';const actions = hasId ? '<div class="device-card-actions"><span class="device-badge is-warn">'+T.devPermBadge.replace('{v}',devicePermBadge(device))+'</span><button type="button" data-action="device-perm" data-id="'+escHtml(device.id||'')+'" data-target-perm="'+permTarget+'">'+escHtml(devicePermLabel(device))+'</button><button type="button" data-action="device-extend" data-id="'+escHtml(device.id||'')+'">'+escHtml(T.devExtend)+'</button><button type="button" data-action="revoke-device" class="is-danger" data-id="'+escHtml(device.id||'')+'">'+escHtml(T.revoke)+'</button></div>' : '';return '<div class="device-card'+(device.online?'':' is-offline')+'" data-device-id="'+escHtml(device.id||'')+'"><div class="device-card-head"><span class="device-card-name">'+escHtml(device.label||device.fingerprint||'')+'</span>'+soonBadge+'<span class="device-badge'+(device.online?' is-on':'')+'">'+deviceState(device)+'</span></div><dl class="device-card-meta"><div><dt>'+T.devFingerprint+'</dt><dd>'+escHtml(device.fingerprint||'')+'</dd></div><div><dt>'+T.devFirstPaired+'</dt><dd>'+escHtml(deviceFirstSeen(device))+'</dd></div><div><dt>'+T.devCredExpiry+'</dt><dd class="'+(expired?'is-expired':'')+'">'+escHtml(deviceCredLabel(device))+'</dd></div><div><dt>'+T.devLastSeen+'</dt><dd>'+escHtml(deviceLastSeen(device))+'</dd></div></dl>'+actions+'</div>'}
  async function loadDevicePanel(){const host=document.getElementById('deviceList');if(!host)return;host.innerHTML='';host.classList.remove('is-empty','is-failed');const loading=document.createElement('div');loading.className='device-panel-empty';loading.textContent=T.devLoading;host.appendChild(loading);try{const r=await fetch('/desktop/devices');const j=await r.json();const devices=Array.isArray(j.devices)?j.devices:(Array.isArray(j)?j:[]);if(devices.length){host.innerHTML=devices.map(deviceCardHtml).join('');host.classList.remove('is-empty')}else{const empty=document.createElement('div');empty.className='device-panel-empty';empty.textContent=T.devEmpty;host.appendChild(empty);host.classList.add('is-empty')}}catch(e){const failed=document.createElement('div');failed.className='device-panel-failed';failed.textContent=T.devFailed;const retry=document.createElement('button');retry.textContent=T.devRetry;retry.dataset.action='device-retry';failed.appendChild(retry);host.innerHTML='';host.appendChild(failed);host.classList.add('is-failed')}}
  function retryLoadDevicePanel(){loadDevicePanel()}
  async function extendDevice(button){const id=button.dataset.id||'';button.disabled=true;try{const r=await fetch('/desktop/device/extend',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:id})});const j=await r.json();if(j.ok){const card=button.closest('.device-card');if(card){card.querySelector('[data-action="device-extend"]').textContent=T.devExtendDone}}else{button.textContent=T.devActionFailed}}catch{button.textContent=T.devActionFailed}finally{button.disabled=false}}
  async function togglePermission(button){const id=button.dataset.id||'';const card=button.closest('.device-card');const toLan = button.dataset.targetPerm === 'lan';button.disabled=true;try{const r=await fetch('/desktop/device/permission',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({deviceId:id,permission:toLan?'lan':'lan+wan'})});const j=await r.json();if(j.ok){if(card){const permBtn=card.querySelector('[data-action="device-perm"]');if(permBtn){permBtn.textContent=toLan?T.devMakeWan:T.devMakeLan;permBtn.dataset.targetPerm=toLan?'lan+wan':'lan'}const badge=card.querySelector('.device-badge.is-warn');if(badge)badge.textContent=T.devPermBadge.replace('{v}',toLan?T.devPermLan:T.devPermWan);deviceNote(card,T.devPermDone)}}else{button.textContent=T.devActionFailed}}catch{button.textContent=T.devActionFailed}finally{button.disabled=false}}
  function syncTunnelError(){const el=document.getElementById('tunnelError');el.classList.toggle('show',selectedTunnelTab&&!!el.textContent)}
  function setTunnelProgress(value){const progress=Math.max(0,Math.min(100,Math.round(value)));document.getElementById('tunnelProgressBar').style.width=progress+'%';document.getElementById('tunnelProgressValue').textContent=progress+'%'}
  function startTunnelProgress(enableTunnel){const loading=document.getElementById('qrLoading'),duration=enableTunnel?4500:800;clearInterval(tunnelProgressTimer);tunnelProgressStartedAt=Date.now();document.getElementById('tunnelLoadingText').textContent=enableTunnel?T.tunnelLoading:T.lanLoading;setTunnelProgress(0);loading.classList.add('show');tunnelProgressTimer=setInterval(()=>{setTunnelProgress(Math.min(99,(Date.now()-tunnelProgressStartedAt)/duration*100))},50);return duration}
  async function finishTunnelProgress(completed,duration){const loading=document.getElementById('qrLoading');if(completed){const remaining=Math.max(0,duration-(Date.now()-tunnelProgressStartedAt));if(remaining)await new Promise(resolve=>setTimeout(resolve,remaining));setTunnelProgress(100);await new Promise(resolve=>setTimeout(resolve,180))}clearInterval(tunnelProgressTimer);tunnelProgressTimer=null;loading.classList.remove('show');setTunnelProgress(0)}
  // A live phone blocks a MODE SWITCH — pulling the carrier out from under a
  // handset that is mid-answer. It must not block a forced rebuild: that request
  // is the desktop saying "this domain is dead, mint me another", and the bridge
  // parks the handset instead of failing it (server allows it ⇒ the page adds no
  // extra gate; user 2026-10-19 「改成强制重建」).
  async function switchMode(enableTunnel,force){if(modeSwitching||(!force&&phoneConnected))return;if(!force&&selectedTunnelTab===enableTunnel&&tunnelActive===enableTunnel)return;const previous=tunnelActive;const previousProvider=tunnelProvider;const previousUrl=pairingUrl;let completed=false;modeSwitching=true;selectedTunnelTab=enableTunnel;syncModeControls(phoneConnected);syncModeSelection(enableTunnel?'tunnel':'lan');document.getElementById('modeHint').textContent=enableTunnel?T.tunnelHint:T.lanHint;syncTunnelError();// The link outside the QR overlay still shows the old mode's URL until the
  // tunnel toggle resolves (~4.5s). Replace it immediately with a placeholder.
  pairingUrl='';document.getElementById('url').textContent=enableTunnel?T.urlPendingTunnel:T.urlPendingLan;document.getElementById('url').classList.add('is-pending');const progressDuration=startTunnelProgress(enableTunnel);try{const r=await fetch('/desktop/tunnel/toggle',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(force?{enable:enableTunnel,force:true}:{enable:enableTunnel})});const j=await r.json();if(j.ok){applyTunnelPayload(j);selectedTunnelTab=enableTunnel;if(modeView!=='devices'){syncModeSelection(enableTunnel?'tunnel':'lan');document.getElementById('modeHint').textContent=enableTunnel?T.tunnelHint:T.lanHint;if(j.active)document.getElementById('tunnelError').textContent='';syncTunnelError()}completed=true}else{throw new Error(j.error||'Tunnel failed')}}catch(e){tunnelActive=previous;tunnelProvider=previousProvider;pairingUrl=previousUrl;const urlEl=document.getElementById('url');urlEl.classList.remove('is-pending');urlEl.textContent=previousUrl;if(modeView!=='devices'){syncModeSelection(selectedTunnelTab?'tunnel':'lan');document.getElementById('modeHint').textContent=selectedTunnelTab?T.tunnelHint:T.lanHint;document.getElementById('tunnelError').textContent=T.tunnelError+(e.message||e);syncTunnelError()}}finally{await finishTunnelProgress(completed,progressDuration);modeSwitching=false;syncModeControls(phoneConnected)}}
  function applyTunnelPayload(j){tunnelActive=!!j.active;tunnelProvider=j.provider||null;const urlEl=document.getElementById('url');if(j.pairingUrl){pairingUrl=j.pairingUrl;urlEl.textContent=pairingUrl;urlEl.classList.remove('is-pending')}else if(!j.active&&!modeSwitching){pairingUrl='';urlEl.textContent='';urlEl.classList.remove('is-pending')}if(j.qrSvg)document.getElementById('qrCode').innerHTML=j.qrSvg;if(j.expiresAt)end=j.expiresAt;syncPin(j);syncLanRisk();if(j.unexpectedlyClosed&&!j.active){document.getElementById('tunnelError').textContent=T.pinClosed;syncTunnelError()}}
  function renderPinHint(){const hint=document.getElementById('pinHint');if(!hint)return;if(pinConsent){hint.textContent=T.pinHintDurable;return}if(!pinExpiresAt){hint.textContent=T.pinHintTemp;return}const left=Math.max(0,Math.ceil((pinExpiresAt-Date.now())/1000));hint.textContent=T.pinHintTemp+(left?' ('+left+'s)':'')}
  function syncPin(j){const panel=document.getElementById('pinPanel'),value=document.getElementById('pinValue'),box=document.getElementById('pinConsent'),actions=document.getElementById('pinActions');pinConsent=!!j.pinConsent;if('pinExpiresAt' in j)pinExpiresAt=j.pinExpiresAt||null;if(value)value.textContent=j.pairingPin||'';if(box)box.checked=pinConsent;renderPinHint();if(actions)actions.hidden=!pinConsent;if(panel)panel.classList.toggle('show',!!(tunnelActive&&j.pairingPin))}
  async function setPinConsent(consent){const r=await fetch('/desktop/pin/consent',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({consent})});const j=await r.json();if(j.ok)applyTunnelPayload(j);else{document.getElementById('pinConsent').checked=pinConsent;document.getElementById('tunnelError').textContent=j.error||T.tunnelError;syncTunnelError()}}
  async function resetPin(){const r=await fetch('/desktop/pin/reset',{method:'POST'});const j=await r.json();if(j.ok)applyTunnelPayload(j)}
  // Tunnel mode: "refresh" means rebuild the ephemeral tunnel, not re-draw the
  // same one. A Quick Tunnel URL is a random *.trycloudflare.com domain that the
  // phone may be holding a dead copy of, so a fresh domain + QR + link is the
  // only refresh that helps — rotating the pairing token alone cannot move the
  // URL, because in tunnel mode the URL comes from the tunnel instance (user
  // 2026-10-19: 「之前的刷新按钮，意思就是重新手动重建一次临时的通道，二维码和
  // 链接都会刷新」).
  async function refreshQr(){const btn=document.getElementById('qrRefreshBtn');if(!btn||btn.disabled||modeSwitching)return;btn.classList.add('spinning');if(selectedTunnelTab){btn.disabled=true;try{await switchMode(true,true)}finally{btn.classList.remove('spinning');btn.disabled=false}return}// LAN mode: there is no tunnel to rebuild, so force a new pairing token first —
  // a plain reload within the TTL redrew the identical QR, URL and countdown.
  // Rotation failures still fall through to a reload, which rotates on its own
  // once the token has expired.
  btn.disabled=true;try{await fetch('/desktop/pairing/rotate',{method:'POST',headers:{'content-type':'application/json'}})}catch{}setTimeout(()=>{sessionStorage.setItem('pocketModeView',modeView);location.reload()},250)}
  let pollBusy=false;
  // One request per tick, not two. /desktop/tunnel/status is a superset of
  // /desktop/status (connected / pendingPairings / connectedDevices ride it),
  // so the pairing page used to pay for a second round trip — with its own
  // desktop-cookie check and session sweep — just to read three booleans at the
  // same instant as the QR. The tick also moved 800ms -> 2000ms: this page is
  // open for the minutes it takes to scan, and nothing on it changes faster
  // than a human notices (a pending pairing waits for a click; the QR
  // countdown is drawn from the 'end' variable, not from the tick).
  async function poll(){if(pollBusy)return;if(document.hidden)return;pollBusy=true;try{const r=await fetch('/desktop/tunnel/status');if(r.ok){const j=await r.json();const connected=!!j.connected;document.getElementById('connection').classList.toggle('show',connected);syncModeControls(connected);if(Array.isArray(j.pendingPairings))renderPendingPairings(j.pendingPairings);renderExpiryBanner(Array.isArray(j.connectedDevices)?j.connectedDevices:[]);if(!modeSwitching)applyTunnelPayload(j)}}finally{pollBusy=false}}
  async function disconnectPhone(){await fetch('/desktop/disconnect',{method:'POST'});location.reload()}
  setInterval(()=>{if(document.hidden)return;const n=Math.max(0,Math.ceil((end-Date.now())/1000));const expiresText=document.getElementById('expiresText');const refreshBtn=document.getElementById('qrRefreshBtn');if(expiresText)expiresText.textContent=pairingUrl?(!n?T.expired:(n>90?T.expiresMinutes:T.expiresSeconds).replace('{n}',String(n>90?Math.ceil(n/60):n))):'';if(refreshBtn)refreshBtn.disabled=!pairingUrl;if(!n&&pairingUrl&&!phoneConnected&&!modeSwitching){sessionStorage.setItem('pocketModeView',modeView);location.reload()};renderPinHint();if(pendingPairings.length)renderPendingPairings(pendingPairings)},1000);
  // The CSP only authorizes the script element: inline onclick/onchange
  // attributes are blocked, so every control carries data-action instead.
  document.addEventListener('click',(event)=>{const el=event.target.closest('[data-action]');if(!el||el.disabled)return;switch(el.dataset.action){case 'mode-lan':setModeView('lan');switchMode(false);break;case 'mode-tunnel':setModeView('tunnel');switchMode(true);break;case 'mode-devices':showDevicePanel();break;case 'device-extend':extendDevice(el);break;case 'device-perm':togglePermission(el);break;case 'device-retry':retryLoadDevicePanel();break;case 'disconnect':disconnectPhone();break;case 'done':donePairing();break;case 'copy':copyUrl();break;case 'refresh':refreshQr();break;case 'reset':resetPin();break;case 'consent-off':setPinConsent(false);break;case 'revoke-device':revokeDevice(el);break;case 'notify-save':saveNotifyConfig();break;case 'notify-test':testNotifyConfig();break;case 'clawbot-bind':bindClawbot();break;case 'clawbot-reset':resetClawbot();break;case 'tunnel-config-save':saveTunnelConfig();break;case 'diag-save':saveDiagnostics();break;case 'ws-prefs-save':saveWorkspacePrefs();break;case 'pair-approve':case 'pair-deny':pairConfirm(el.dataset.id,el.dataset.action==='pair-approve');break}});
  document.addEventListener('change',(event)=>{const pref=event.target.closest('input[data-ws-pref]');if(pref){const row=pref.closest('.ws-pref-row');if(row)syncWorkspacePrefRow(row);return}const el=event.target.closest('input[data-action="consent"]');if(el)setPinConsent(el.checked);if(event.target.id==='notifyChannel')renderClawbotView()});
  for(const row of document.querySelectorAll('#wsPrefsList .ws-pref-row'))syncWorkspacePrefRow(row);
  renderPendingPairings(pendingPairings);
  if(modeView==='devices')loadDevicePanel();
  renderClawbotView();
  // Opening this page IS the intent to connect: the user decided (2026-10-10) that
// landing here should start the public link on its own — 「你都点进去了，肯定是要生成网络连接的呀」.
// Bounded on purpose: once, only while no phone is paired, the public tab is the one
// showing, and the tunnel really is down. Boot-time autostart was explicitly refused,
// so nothing here runs before this page is opened.
if(!phoneConnected&&selectedTunnelTab&&!tunnelActive)void switchMode(true);
setInterval(poll,2000);poll()</script></body></html>`
}
export function renderPairingPinPage(locale, icon = null, options = {}) {
  const zh = /^zh/i.test(String(locale || ''))
  // Same attribute sanitation as renderMobileDocument (audit C-P1-5): the icon
  // lands inside src="…", so a stray quote must not break the attribute.
  const safeIcon = icon ? escapeHtml(String(icon)) : null
  const text = {
    title: zh ? '连接 Pocket' : 'Pairing Pocket',
    heading: zh ? '输入连接密码' : 'Enter pairing password',
    hint: zh ? '输入电脑端 Pocket 显示的连接密码。' : 'Enter the pairing password shown in Pocket on the computer.',
    submit: zh ? '连接' : 'Connect',
    showPin: zh ? '在电脑上查看密码' : 'Show password on the computer',
    invalid: zh ? '连接密码不正确。' : 'That pairing password is incorrect.',
    expired: zh ? '密码已过期，请在电脑上扫描新二维码。' : 'This password expired. Scan the new QR code on the computer.',
    rateLimited: zh ? '尝试次数过多，请 {n} 分钟后再试。' : 'Too many attempts. Try again in {n} min.',
    unavailable: zh ? '暂时无法连接桌面端，请先启动 Pocket。' : 'Cannot reach the desktop. Start Pocket and try again.',
    timeout: zh ? '网络超时，请检查手机网络后重试。' : 'Network timed out. Check your connection and retry.',
    openFailed: zh ? '页面打开失败，请点连接重试。' : 'Failed to open the page. Please retry.',
    stageFailed: zh ? '连接中断，请点连接重试。' : 'The connection dropped. Tap Connect to retry.',
    connectWait: zh ? '正在连接…' : 'Connecting…',
    confirmWait: zh ? '等待电脑端确认…' : 'Waiting for approval on the computer…',
    confirmDenied: zh ? '电脑端拒绝了这次接入。请到电脑上打开 Pocket 配对页点「允许」，然后在手机上重新输入密码。' : 'The computer declined this pairing. Open the Pocket pairing page on the computer, tap "Allow", then enter the password again on the phone.',
    confirmExpired: zh ? '电脑端没有确认这次接入。请到电脑上打开 Pocket 配对页点「允许」，然后在手机上重新输入密码。' : 'The computer did not approve this pairing. Open the Pocket pairing page on the computer, tap "Allow", then enter the password again on the phone.',
    confirmWhere: zh ? '请到电脑上打开 Pocket 配对页，点「允许」；手机保持此页不要退出。' : 'Open the Pocket pairing page on the computer and tap "Allow"; keep this page open on the phone.',
    confirmRescanHint: zh ? '若电脑上的配对页已经关闭，请重新打开它；二维码失效时可回到电脑前重新扫码。' : 'If the pairing page on the computer was closed, open it again; if the QR code has expired, go back to the computer and scan a new one.',
    stepServer: zh ? '正在连接服务器' : 'Connecting to server',
    brandLine: zh ? 'Curiouser and curiouser!' : 'Curiouser and curiouser!',
    brandReady: zh ? 'Pocket 一级准备' : 'Pocket stage-1 ready'
  }
  const nonceAttr = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : ''
  // Same rule as the guided reconnect card this one duplicates: an unpaired phone reads
  // this page by definition, so an empty icon must not point it at a gated route and
  // leave a broken tile where the mark belongs.
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#141416" media="(prefers-color-scheme:dark)"><title>${text.title}</title><style>${POCKET_STAGE_CSS}${POCKET_PIN_CSS}</style></head><body><main class="stage">${transitionBrandRow(safeIcon)}<div class="card" id="content"><h1 id="heading">${text.heading}</h1><p id="pinHint">${text.hint}</p><form id="pinForm" data-form="pin"><input id="pin" inputmode="numeric" autocomplete="one-time-code" maxlength="12" pattern="\\d{6,12}" required><button id="submit" type="submit">${text.submit}</button></form><p class="guidance" id="pairWaitHint" hidden>${text.confirmWhere}</p><button class="quiet" type="button" data-action="show-pin" hidden>${text.showPin}</button><div id="status" class="note" hidden></div></div><script${nonceAttr}>const T=${scriptJson(text)};
${sharedStageScript()}
const ZH=${zh};
const SHELL_ASSETS=${scriptJson(options.assets ?? null)};
// Start pulling the shell the moment this page opens: the assets are the same
// for every pairing, and having them in the browser cache is what lets the app
// paint the instant the last step finishes. Failure is silent — the app then
// simply fetches them itself. Every fetch is bounded: a tunnel that swallows a
// request must not be able to freeze this page before the PIN is even entered.
// R1: this is page-open warming only — nothing awaits it, so it can never sit
// between verifyPin and the navigate below.
(async()=>{if(!SHELL_ASSETS)return;const urls=[SHELL_ASSETS.cssUrl,SHELL_ASSETS.jsUrl].filter(Boolean);await Promise.all(urls.map(async(url)=>{try{const res=await withTimeout(fetch(url),FETCH_TIMEOUT_MS);if(res.ok)await withTimeout(res.text(),FETCH_TIMEOUT_MS)}catch{}}))})().catch(()=>{});
  async function submitPin(event){event.preventDefault();const pin=document.getElementById('pin').value.trim(),status=document.getElementById('status'),submit=document.getElementById('submit');submit.disabled=true;status.hidden=true;status.textContent='';
  const fail=(msg)=>{submit.textContent=T.submit;submit.classList.remove('is-waiting');showPairWaitHint(false);status.textContent=msg;status.hidden=false;submit.disabled=false};
  // 失败复原单点：按钮文案 + 转圈 + 可用态（D6）。标题／说明／表单全程不隐藏，骨架无需复原。
  // Once the PIN is accepted the desktop is provably reachable; a later failure is a
  // dropped handoff, not "start Pocket" — the copy has to say which one it is.
  let verified=false;
  // R1.1/R1.2/D1：点下「连接」的这一瞬就进等待态——提交钮已经禁用，中性连接文案只写在按钮上，
  // 状态条不再同写；不等 verifyPin 回包。电脑端确认文案只在 pending 回包之后出现。
  submit.textContent=T.connectWait;
  // D2：等待期骨架不下塌——标题／说明／表单全程在屏上，进度只占提交钮这一位。
  // R1.3：转圈挂在按钮内（与重连页同构），prefers-reduced-motion 下停转。
  submit.classList.add('is-waiting');
  try{
  const verification=await verifyPin(pin);if(!verification.ok)throw pinError(verification.rescan?T.expired:T.invalid);if(verification.pending){submit.textContent=T.confirmWait;showPairWaitHint(true);await awaitPairConfirmation(verification)}
  verified=true;
  // D3：验证成功直接进入主页：markBooted + location.replace('/') 同步执行，无成功告知页；4 s 看门狗仅作导航失败兜底。
  const quiet=document.querySelector('[data-action="show-pin"]');if(quiet)quiet.hidden=true;
  // Navigation watchdog: location.replace() is not a promise, so if the browser
  // accepts it this page (and its timers) are torn down at once. If this page
  // is still alive 4 s later the navigation did not happen — surface an error
  // with a working retry instead of leaving the phone on a dead card.
  setTimeout(()=>{fail(T.openFailed)},4000);
  markBooted();try{location.replace('/')}catch{fail(T.openFailed)};
  return false}catch(e){if(e&&e.consentGate){location.replace('/consent?next=/');return false}diag('pinSubmit',e);
  const msg=e&&e.pinMessage?e.pinMessage:(e&&e.message==='timeout'?T.timeout:(verified?T.stageFailed:T.unavailable));return fail(msg)}}
document.addEventListener('click',(event)=>{const el=event.target.closest('[data-action="show-pin"]');if(el&&!el.disabled)showPinOnDesktop()});
document.addEventListener('submit',(event)=>{if(event.target.matches('form[data-form="pin"]')){event.preventDefault();submitPin(event)}});
</script></body></html>`
}
/**
 * #3c public-access consent card: the tunnel gate answers an unconsented
 * request with a 303 to this page. Same card vocabulary as the PIN page, kept
 * to the minimum: risk statement, one checkbox, one submit. The bridge owns the
 * open-redirect check on `next`; this page only carries it through.
 *
 * @param {string} locale
 * @param {{next?: string, nonce?: string}} [options]
 * @returns {string}
 */
export function renderConsentPage(locale, options = {}) {
  const zh = /^zh/i.test(String(locale || ''))
  const next = typeof options.next === 'string' && options.next ? options.next : '/'
  const text = {
    title: zh ? '公网访问确认' : 'Public Access Confirmation',
    heading: zh ? '公网访问确认' : 'Public Access Confirmation',
    risk: zh
      ? '这个页面走的是公网链接，任何拿到链接的人都能打开它。确认明白再继续。'
      : 'This page opens over a public link, and anyone who gets that link can open it. Continue only if you accept that.',
    agree: zh ? '我明白这条链接别人也能打开' : 'I understand anyone with this link can open it',
    submit: zh ? '继续' : 'Continue'
  }
  // Deliberately no inline script: a plain form POST has nothing for a CSP
  // nonce to authorize, so the tunnel gate cannot be broken by script policy.
  return `<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#ffffff" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#141416" media="(prefers-color-scheme:dark)"><title>${text.title}</title><style>:root{color-scheme:light;--bg:#fff;--card:#fff;--panel:#f7f8fa;--ink:#18191c;--muted:#6b7076;--line:#e5e7eb;--brand:#4d6bfe;--danger:#c62f3c}@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#141416;--card:#1d1d20;--panel:#202023;--ink:#f5f5f6;--muted:#95979d;--line:#303034;--brand:#6f86ff;--danger:#ff9ba1}}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px}.card{width:100%;max-width:340px;text-align:center}h1{font-size:22px;line-height:1.3;font-weight:600;margin:0 0 10px}p{margin:0;color:var(--muted);font-size:14px;line-height:1.65}.consent{display:flex;gap:9px;align-items:flex-start;margin-top:18px;text-align:left;font-size:13.5px;line-height:1.55}.consent input{margin-top:2px;width:16px;height:16px;flex:none}button{width:100%;height:44px;margin-top:16px;border:1px solid var(--ink);border-radius:12px;background:var(--ink);color:var(--bg);font:inherit;font-weight:600;cursor:pointer}button:disabled{opacity:.45;cursor:default}</style></head><body><div class="card"><h1>${text.heading}</h1><p>${text.risk}</p><form method="post" action="/consent/accept"><input type="hidden" name="next" value="${escapeHtml(next)}"><label class="consent"><input type="checkbox" name="consent" value="1" required><span>${text.agree}</span></label><button type="submit">${text.submit}</button></form></div></body></html>`
}
function formatLocalTimestamp(value) {
  const date = new Date(value)
  const pad = (n) => String(n).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}
function escapeHtml(value) {
  const text = value == null ? '' : String(value);
  return text.replace(/[&<>"']/g, (character) => {
    const replacements = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }
    return replacements[character]
  })
}
// ③e（2026-10-30，判据 ui-unify-pocket-bot-20261030.md Q2-③e）：BOT 行首要用 Pocket 会话行同一套
// 状态图标。这六个 svg 原本只活在下面客户端脚本的**模板字符串文本**里——那是文本不是模块函数，
// 既 import 不到页面上也没法加 export（照判据字面加 export，<script> 里就出现 export 关键字，
// 浏览器经典脚本直接 SyntaxError）。所以把函数挪到模块层做成唯一一份真源，模板里用
// ${taskGlyph.toString()} 把同一份源码注回客户端脚本：模块侧与浏览器侧用的是同一套 svg，
// 仓里只有这一处字面量。
/** Pocket 会话行与 BOT 行共用的状态图标；未知状态按 done 画（与页面内行为逐字一致）。 */
export function taskGlyph(state){if(state==='running')return'<svg class="spin" width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 2a7 7 0 1 1-6.06 3.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';if(state==='unknown')return'<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.2" fill="currentColor" opacity=".38"/><text x="9" y="12.4" text-anchor="middle" font-size="9.5" font-family="system-ui,sans-serif" font-weight="600" fill="#fff">?</text></svg>';if(state==='error')return'<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M9 5v4.4" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="9" cy="12.1" r=".95" fill="#fff"/></svg>';if(state==='awaiting')return'<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="M6.6 6.9c.2-1 1.2-1.7 2.4-1.7 1.4 0 2.5.8 2.5 2 0 1-.7 1.5-1.7 2-.9.4-1.2.8-1.2 1.5" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><circle cx="9.1" cy="12.8" r=".9" fill="#fff"/></svg>';if(state==='blank')return'<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.5 2.5"/></svg>';return'<svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="7.2" fill="currentColor"/><path d="m5.7 9.2 2.2 2.2 4.4-4.7" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>'}
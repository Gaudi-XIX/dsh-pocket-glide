/**
 * Persistent mobile-bridge settings (completion-notify channel, named-tunnel
 * credentials) — one JSON document under the plugin data directory.
 *
 * Persistence discipline follows lib/pin-store.js: same-directory temporary
 * file, atomic rename, `0600` on POSIX, directory created on demand. The file
 * holds secrets (the notify key, the Cloudflare tunnel token), so a corrupt or
 * half-written read falls back to the safe defaults rather than throwing —
 * a bridge that cannot read its settings simply runs with notifications off
 * and quick tunnels, which is the behaviour the document existed to change.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defaultDataDir } from './pin-store.js'
import { NOTIFY_CHANNELS, TUNNEL_HOSTNAME_MAX_LENGTH } from './constants.js'

/** Basename of the settings document inside the data directory. */
export const SETTINGS_FILE_NAME = 'mobile-bridge-settings.json'

/** Longest secret value (notify key / tunnel token) the store accepts. */
export const SETTINGS_SECRET_MAX = 256

/**
 * Workspaces the user asks the phone to treat differently. Two independent id
 * lists: `hidden` = never show the workspace's cards, `noSync` = keep its cards
 * but do not preload messages or follow its conversation-state events. Both
 * lists also silence push for their members (see lib/bridge.js notify gate).
 * `{workspaceId}` ids are the Host's stable workspace ids; the sentinel below
 * stands for the「未分组」bucket, which has no workspace id of its own.
 */
export const UNGROUPED_PREF_ID = '__ungrouped__'
const WORKSPACE_PREF_ID_MAX = 128
const WORKSPACE_PREF_LIST_MAX = 200

/** Keep only well-formed, de-duplicated ids; a bad entry never drops a good one. */
function sanitizeWorkspacePrefIds(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const id of value) {
    if (typeof id !== 'string' || id.length === 0 || id.length > WORKSPACE_PREF_ID_MAX || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= WORKSPACE_PREF_LIST_MAX) break
  }
  return out
}

/** @returns {string} absolute path of the settings document */
export function settingsStorePath(dataDir) {
  return join(dataDir, SETTINGS_FILE_NAME)
}

/**
 * The document a fresh (or corrupt) store reads as. Both sections exist so
 * callers can index `doc.notify.channel` / `doc.tunnel.token` without guards.
 * @returns {{ notify: { channel: string, key: string, enabled: boolean }, tunnel: { token: string, hostname: string, enabled: boolean } }}
 */
export function defaultSettingsDocument() {
  return {
    notify: {
      channel: 'off',
      key: '',
      enabled: false,
      clawbot: { botToken: '', userId: '', contextToken: '', quotaUsed: 0 }
    },
    // `enabled` is the user's switch, not a credential: true means the last
    // switch that completed left a tunnel up, so a restarted bridge may mint one
    // for itself (lib/bridge.js restoreTunnelOnBoot). token/hostname are the
    // named-tunnel credentials and move independently of the switch.
    tunnel: { token: '', hostname: '', enabled: false },
    workspacePrefs: { hidden: [], noSync: [] },
    // 诊断模式：开着时交给手机的公网入口带 ?probe=1（默认关）。
    diagnostics: { probe: false }
  }
}

/** A secret string is kept verbatim when within bounds, dropped otherwise. */
function sanitizeSecret(value) {
  if (typeof value !== 'string') return ''
  if (value.length === 0 || value.length > SETTINGS_SECRET_MAX) return ''
  return value
}

/**
 * Coerce anything a read (or a hand-edited file) produced into the documented
 * shape. Unknown values fall back to their defaults field by field, so one bad
 * key never discards a good tunnel hostname next to it.
 */
function sanitizeDocument(candidate) {
  const doc = defaultSettingsDocument()
  if (candidate === null || typeof candidate !== 'object') return doc
  if (candidate.diagnostics !== null && typeof candidate.diagnostics === 'object') {
    doc.diagnostics = { probe: candidate.diagnostics.probe === true }
  }
  const prefs = candidate.workspacePrefs
  if (prefs !== null && typeof prefs === 'object') {
    doc.workspacePrefs = {
      hidden: sanitizeWorkspacePrefIds(prefs.hidden),
      noSync: sanitizeWorkspacePrefIds(prefs.noSync)
    }
  }
  const notify = candidate.notify
  if (notify !== null && typeof notify === 'object') {
    if (typeof notify.channel === 'string' && NOTIFY_CHANNELS.includes(notify.channel)) {
      doc.notify.channel = notify.channel
    }
    doc.notify.key = sanitizeSecret(notify.key)
    doc.notify.enabled = notify.enabled === true
    if (notify.clawbot !== null && typeof notify.clawbot === 'object') {
      doc.notify.clawbot = {
        botToken: sanitizeSecret(notify.clawbot.botToken),
        userId: typeof notify.clawbot.userId === 'string' ? notify.clawbot.userId.slice(0, 128) : '',
        contextToken: typeof notify.clawbot.contextToken === 'string' ? notify.clawbot.contextToken.slice(0, 1024) : '',
        // 出站额度计数（clawbotQuotaTail 预占式 +1 的落盘点）：只认正整数，其余归零。
        quotaUsed:
          typeof notify.clawbot.quotaUsed === 'number' && Number.isSafeInteger(notify.clawbot.quotaUsed) && notify.clawbot.quotaUsed > 0
            ? notify.clawbot.quotaUsed
            : 0
      }
    }
    if (doc.notify.channel === 'clawbot') {
      if (doc.notify.key && !doc.notify.clawbot.botToken) {
        doc.notify.clawbot.botToken = doc.notify.key
      } else if (doc.notify.clawbot.botToken && !doc.notify.key) {
        doc.notify.key = doc.notify.clawbot.botToken
      }
    }
  }
  const tunnel = candidate.tunnel
  if (tunnel !== null && typeof tunnel === 'object') {
    doc.tunnel.token = sanitizeSecret(tunnel.token)
    if (typeof tunnel.hostname === 'string' && tunnel.hostname.length <= TUNNEL_HOSTNAME_MAX_LENGTH) {
      doc.tunnel.hostname = tunnel.hostname
    }
    // Strict boolean, like every other switch in this document: a hand-edited
    // `'true'` must read as off, because guessing here is how a bridge mints a
    // tunnel nobody asked for.
    doc.tunnel.enabled = tunnel.enabled === true
  }
  return doc
}

/**
 * Read and sanitize the stored document. A missing or corrupt file is the
 * default document, never a throw.
 * @param {string} filePath
 */
export function readSettingsDocument(filePath) {
  try {
    return sanitizeDocument(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return defaultSettingsDocument()
  }
}

/**
 * Atomically write the document: temporary file in the same directory, then
 * rename onto the final name. The original file survives a failed rename.
 * `0600` is enforced on POSIX; on Windows the mode bits are a no-op and the
 * data-root ACL is the protection (same trade as pin-store).
 * @param {string} filePath
 * @param {object} document
 * @returns {boolean} false when the write failed
 */
export function writeSettingsDocument(filePath, document) {
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify(document, undefined, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, filePath)
    return true
  } catch {
    try {
      if (existsSync(temporary)) unlinkSync(temporary)
    } catch {
      // The caller already treats a false return as a failed write.
    }
    return false
  }
}

/**
 * @typedef {object} SettingsStore
 * @property {() => ReturnType<typeof defaultSettingsDocument>} load
 * @property {(patch: { notify?: Partial<ReturnType<typeof defaultSettingsDocument>['notify']>, tunnel?: Partial<ReturnType<typeof defaultSettingsDocument>['tunnel']>, workspacePrefs?: Partial<ReturnType<typeof defaultSettingsDocument>['workspacePrefs']> }) => boolean} save
 */

/**
 * Create a file-backed store under an explicit data directory (tests pass a
 * temp dir; nothing then touches the machine's real data root).
 * @param {string} dataDir
 * @returns {SettingsStore}
 */
export function createSettingsStore(dataDir) {
  const filePath = settingsStorePath(dataDir)
  return {
    load: () => readSettingsDocument(filePath),
    save: (patch) => {
      if (patch === null || typeof patch !== 'object') return false
      const next = readSettingsDocument(filePath)
      if (patch.notify !== null && typeof patch.notify === 'object') {
        // Field-level merge on the stored section: a patch that names only some
        // fields (the quota persist writes {clawbot:{quotaUsed}} after every
        // push) must keep the fields it did not name at their stored values.
        // Sanitizing the bare patch instead reset them to the defaults — that
        // silently rewrote channel/enabled/key to off/false/'' on disk while
        // the in-memory config stayed correct, so the NEXT restart came up with
        // the channel dead (2026-10-13 incident: no WeChat push, no inbound).
        // Full-section writers (settings endpoints, QR bind, reset, inbound
        // binding) name every field and behave exactly as before. clawbot is
        // replaced whole when named, preserved otherwise — same rule as before.
        const mergedClawbot = patch.notify.clawbot !== undefined
          ? patch.notify.clawbot
          : next.notify?.clawbot
        next.notify = sanitizeDocument({
          notify: { ...next.notify, ...patch.notify, clawbot: mergedClawbot }
        }).notify
      }
      if (patch.diagnostics !== null && typeof patch.diagnostics === 'object') {
        // 与 tunnel 段同样的字段级合并：只有严格布尔才改，partial patch 抹不掉它。
        if (typeof patch.diagnostics.probe === 'boolean') {
          next.diagnostics = { ...next.diagnostics, probe: patch.diagnostics.probe }
        }
      }
      if (patch.tunnel !== null && typeof patch.tunnel === 'object') {
        // The tunnel section arrives partial ({token?, hostname?, enabled?}):
        // merge only the fields the caller named, so saving a token alone cannot
        // wipe a hostname that is still wanted, and saving the on/off switch
        // cannot wipe either. An empty string clears its field.
        if (typeof patch.tunnel.token === 'string') next.tunnel.token = sanitizeSecret(patch.tunnel.token)
        if (
          typeof patch.tunnel.hostname === 'string' &&
          patch.tunnel.hostname.length <= TUNNEL_HOSTNAME_MAX_LENGTH
        ) {
          next.tunnel.hostname = patch.tunnel.hostname
        }
        if (typeof patch.tunnel.enabled === 'boolean') next.tunnel.enabled = patch.tunnel.enabled
      }
      if (patch.workspacePrefs !== null && typeof patch.workspacePrefs === 'object') {
        // Field-level merge like tunnel: a patch that names only `hidden` keeps
        // the stored `noSync` list. Full-section writers name both and behave
        // exactly as before.
        next.workspacePrefs = sanitizeDocument({
          workspacePrefs: { ...next.workspacePrefs, ...patch.workspacePrefs }
        }).workspacePrefs
      }
      return writeSettingsDocument(filePath, next)
    }
  }
}

/**
 * The store the plugin actually runs with: the same data directory
 * `defaultDataDir()` already picked for the pairing password (R12/Q8 —
 * `DSH_HOME` override wins, the machine's own location is never moved).
 * @returns {SettingsStore}
 */
export function createDefaultSettingsStore() {
  return createSettingsStore(defaultDataDir())
}

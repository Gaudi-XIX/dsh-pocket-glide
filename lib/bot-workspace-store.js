/**
 * Durable keep-last-known DS Bot workspace id (`bot-workspace-cache.json`).
 *
 * The hidden-workspace id lives in memory only (`this.botWorkspaceCache`), so a
 * bridge restart forgot it exactly during the window when the Host's roster is
 * still cold and cannot answer a fresh one — the landing then unhid the Bot
 * team's workspace until the first successful probe. This file is that last
 * known id, written beside the in-memory update and read back once per process
 * on the first `refreshBotWorkspaceId()`.
 *
 * Shape on disk (same shape as the in-memory cache):
 *   { at: <epoch ms>, id: "<workspace id>" }
 *
 * `at` is when the id was last CONFIRMED, not an expiry: the id is a stable
 * UUID and carries no TTL. A corrupt or missing file degrades to「no cache」—
 * the bridge then behaves exactly as it does on a cold start today.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defaultDataDir } from './pin-store.js'

export const BOT_WORKSPACE_CACHE_FILE_NAME = 'bot-workspace-cache.json'

/** A hostile or buggy writer must not park an unbounded string in the file. */
const WORKSPACE_ID_MAX_LENGTH = 128

/**
 * @param {string} dataDir
 * @returns {string}
 */
export function botWorkspaceCachePath(dataDir) {
  return join(dataDir, BOT_WORKSPACE_CACHE_FILE_NAME)
}

/**
 * Keep only a well-formed cache entry: a finite non-negative timestamp and a
 * non-empty id of a sane length. Anything else is「no cache」— the roster gave
 * the id, so no shape beyond that is policed here.
 *
 * @param {unknown} value
 * @returns {{ at: number, id: string } | undefined}
 */
function sanitizeBotWorkspaceCache(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { at, id } = value
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return undefined
  if (typeof id !== 'string' || id.length === 0 || id.length > WORKSPACE_ID_MAX_LENGTH) return undefined
  return { at, id }
}

/**
 * Read and validate the stored cache. A missing or corrupt file is ignored
 * (returns undefined), never thrown — losing this cache only falls back to the
 * pre-persistence behaviour, and must never take the bridge down.
 *
 * @param {string} filePath
 * @returns {{ at: number, id: string } | undefined}
 */
export function readBotWorkspaceCache(filePath) {
  try {
    return sanitizeBotWorkspaceCache(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return undefined
  }
}

/**
 * Whether the destination of a write is a regular file we may replace. Same
 * rule, for the same reason, as the opened-at store: a directory (or a reparse
 * point resolving to one) is never a valid destination.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function isRegularDestination(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

/**
 * Land the temporary file on its final name, retrying once through the
 * read-only case. Windows keeps files open for AV / the indexer and a
 * transient rename then fails with EPERM; the opened-at store is written by
 * the same production lesson.
 *
 * @param {string} temporary
 * @param {string} filePath
 * @returns {void}
 */
function commitFile(temporary, filePath) {
  try {
    renameSync(temporary, filePath)
    return
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
    if (!isRegularDestination(filePath)) throw error
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
    chmodSync(filePath, 0o600)
    renameSync(temporary, filePath)
  }
}

/**
 * Atomically write the cache: temporary file in the same directory, then a
 * rename onto the final name. Returns false when the entry is not a
 * well-formed cache or the write failed — the caller keeps the in-memory value
 * and simply tries again after the next confirmed id.
 *
 * @param {string} filePath
 * @param {{ at: number, id: string }} cache
 * @returns {boolean}
 */
export function writeBotWorkspaceCache(filePath, cache) {
  const clean = sanitizeBotWorkspaceCache(cache)
  if (clean === undefined) return false
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify(clean, undefined, 2)}\n`, { mode: 0o600 })
    commitFile(temporary, filePath)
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
 * @typedef {object} BotWorkspaceStore
 * @property {() => { at: number, id: string } | undefined} load
 * @property {(cache: { at: number, id: string }) => boolean} save
 */

/**
 * Create the store at the machine's own data root (or an explicit one —
 * `DSH_HOME` overrides flow through `defaultDataDir()`, same as the pairing
 * PIN and the opened-at ledger).
 *
 * @param {string} [dataDir]
 * @returns {BotWorkspaceStore & { filePath: string }}
 */
export function createDefaultBotWorkspaceStore(dataDir) {
  const filePath = botWorkspaceCachePath(typeof dataDir === 'string' ? dataDir : defaultDataDir())
  return {
    filePath,
    load: () => readBotWorkspaceCache(filePath),
    save: (cache) => writeBotWorkspaceCache(filePath, cache),
  }
}

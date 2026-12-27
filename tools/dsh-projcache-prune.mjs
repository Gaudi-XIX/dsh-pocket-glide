// DSH 会话投影缓存（session_projcache）重启期分批清理。
//
// 背景（2026-12-01 实测）：官方 `@deepseek-ai/dsh-storage-json` 的 per-record
// `loadAll` 用 `Promise.all(files.map(readFile))` 一次性读入整个表目录，没有并发
// 上限。`storages/session_projcache/sessions` 攒到 10,513 个 JSON（10,517 个文件 ≈245MB）时，宿主
// 启动会同时打开 8,000+ 个文件，顶穿 Windows 单进程 8192 的 CRT fd 上限，表现为
// `EMFILE`（connection 插件写凭据锁失败）或 stdio 管道 `read EBADF` 直接崩溃。
//
// 这份缓存是派生数据：`dsh-session-projection-cache` 的注释写明它 “never an
// authority”、每个写路径 fail-soft，丢掉只让下一次冷读多回放一段日志，不丢会话消息。
// 因此重启链路可以在宿主停止后把「最近 keep 个会话之外」的缓存文档移到备份目录，
// 每 batch 个一批，既把启动期的并发读压到 keep 量级，又保留可回退副本。
//
// 约束：
//   - 只搬 `*.json`；目录里其它文件（`.deleting` 等残留）一律不碰。
//   - 备份目录固定为 `<root>/storages/session_projcache.bak-pruned`，同名覆盖
//     （同名件不重复占位）。但该目录是「历史上被搬走的文件名」的并集：每次重启搬走
//     的是当时最旧的一批会话，会话本体被删后备份也不回收 ⇒ 随活跃会话总量单调增长，
//     **不是磁盘上界**，需人工或定期清空。
//   - 只在宿主停止后调用（dsh-revive.ps1 在关闭成功且进程清零后调用）；失败只
//     告警，不阻止重启拉起。
//
// 用法：
//   node tools/dsh-projcache-prune.mjs [--data-root <dir>] [--keep 100] [--batch 100] [--dry-run]

import { mkdir, readdir, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 保留最近更新的缓存文档数。 */
export const DEFAULT_KEEP = 100
/** 每个批次搬动的文档数（每批之间让出事件循环并记一行日志）。 */
export const DEFAULT_BATCH = 100
/** 固定备份目录名（与 storages/ 同级，覆盖式，不按时间戳堆积）。 */
export const BACKUP_DIR_NAME = 'session_projcache.bak-pruned'
const CACHE_DIR_REL = join('storages', 'session_projcache', 'sessions')

/**
 * 数据根解析：显式参数 > `DSH_HOME` > `~/.dsh`，与 lib/constants.js 的
 * `defaultDataDir()` 同口径。计划任务（dsh-revive.ps1）继承用户环境变量，
 * 计划任务（dsh-revive.ps1）继承用户环境变量；环境里已有 DSH_HOME 时正常路径不需要传参。
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveDataRoot(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv || join(homedir(), '.dsh')
}

/**
 * 列出缓存目录里的文档及其 mtime。缺失目录返回空表（缓存本来就可以不存在）。
 * @param {string} cacheDir
 * @returns {Promise<Array<{ name: string, path: string, mtimeMs: number }>>}
 */
export async function listCacheEntries(cacheDir) {
  let dirents
  try {
    dirents = await readdir(cacheDir, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  const entries = []
  for (const dirent of dirents) {
    if (!dirent.isFile() || !dirent.name.endsWith('.json')) continue
    const path = join(cacheDir, dirent.name)
    let info
    try {
      info = await stat(path)
    } catch {
      continue
    }
    entries.push({ name: dirent.name, path, mtimeMs: info.mtimeMs })
  }
  return entries
}

/**
 * 按 mtime 倒序（同刻按文件名升序）分出保留集与待搬集。
 * @param {Array<{ name: string, mtimeMs: number }>} entries
 * @param {number} keep
 * @returns {{ kept: Array<{ name: string, mtimeMs: number }>, stale: Array<{ name: string, mtimeMs: number }> }}
 */
export function splitByRecency(entries, keep) {
  const ordered = [...entries].sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
  return { kept: ordered.slice(0, keep), stale: ordered.slice(keep) }
}

/**
 * 分批清理投影缓存。
 * @param {{
 *   dataRoot?: string,
 *   keep?: number,
 *   batch?: number,
 *   dryRun?: boolean,
 *   log?: (line: string) => void,
 * }} [options]
 * @returns {Promise<{ total: number, kept: number, moved: number, failed: number, batches: number, cacheDir: string, backupDir: string | null, dryRun: boolean, skipped?: string }>}
 *   `backupDir` 在 dry-run 下是**计划落点**，该目录不会被创建。
 */
export async function pruneProjectionCache(options = {}) {
  const {
    dataRoot = resolveDataRoot(),
    keep = DEFAULT_KEEP,
    batch = DEFAULT_BATCH,
    dryRun = false,
    log = () => {},
  } = options
  if (!Number.isInteger(keep) || keep < 1 || !Number.isInteger(batch) || batch < 1) {
    throw new TypeError('keep and batch must be positive integers')
  }
  const cacheDir = join(dataRoot, CACHE_DIR_REL)
  const entries = await listCacheEntries(cacheDir)
  const { kept, stale } = splitByRecency(entries, keep)
  const summary = {
    total: entries.length,
    kept: kept.length,
    moved: 0,
    failed: 0,
    batches: 0,
    cacheDir,
    backupDir: null,
    dryRun,
  }
  if (entries.length === 0) {
    log('[projcache-prune] 缓存目录为空或不存在，跳过：' + cacheDir)
    return { ...summary, skipped: 'empty' }
  }
  if (stale.length === 0) {
    log('[projcache-prune] 共 ' + String(entries.length) + ' 个文档，未超过保留数 ' + String(keep) + '，跳过')
    return { ...summary, skipped: 'within-keep' }
  }
  const backupDir = join(dataRoot, 'storages', BACKUP_DIR_NAME, 'sessions')
  if (!dryRun) await mkdir(backupDir, { recursive: true })
  summary.backupDir = backupDir
  log(
    '[projcache-prune] 共 ' + String(entries.length) + ' 个文档，保留最近 ' + String(keep) +
      ' 个，待搬 ' + String(stale.length) + ' 个（每批 ' + String(batch) + '），备份 ' + backupDir,
  )
  for (let offset = 0; offset < stale.length; offset += batch) {
    const chunk = stale.slice(offset, offset + batch)
    summary.batches += 1
    if (dryRun) {
      summary.moved += chunk.length
      log('[projcache-prune][dry-run] 批次 ' + String(summary.batches) + '：' + String(chunk.length) + ' 个')
      continue
    }
    let movedInBatch = 0
    for (const entry of chunk) {
      try {
        await rename(entry.path, join(backupDir, entry.name))
        movedInBatch += 1
      } catch (error) {
        summary.failed += 1
        log('[projcache-prune][warn] 搬动失败 ' + entry.name + '：' + (error instanceof Error ? error.message : String(error)))
      }
    }
    summary.moved += movedInBatch
    log(
      '[projcache-prune] 批次 ' + String(summary.batches) + '：搬走 ' + String(movedInBatch) +
        '，累计 ' + String(summary.moved) + '/' + String(stale.length),
    )
    // 每批让出一次事件循环：计划任务里没人看，但宿主若被意外提前拉起，
    // 这一步能让出 CPU 给系统，不至于和它抢同一块盘。
    await new Promise((resolve) => setImmediate(resolve))
  }
  log(
    '[projcache-prune] 完成：保留 ' + String(summary.kept) + '，搬走 ' + String(summary.moved) +
      '，失败 ' + String(summary.failed) + '，批次 ' + String(summary.batches),
  )
  return summary
}

/**
 * 参数用法错误：`exitCode = 2`，供 CLI 层映射退出码（区别于运行期异常 1）。
 */
export class UsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UsageError'
    this.exitCode = 2
  }
}

/**
 * 解析 `--key value` / `--flag` 形式的最小参数集。
 *
 * `--data-root` 缺值、空串、纯空白一律拒跑：缺值会静默回落 `DSH_HOME`（真实数据根），
 * 空串会按相对 CWD 解析——两者都是误动真实数据的入口。`--keep`/`--batch` 必须是正整数；
 * 未知参数（拼错的键名、`--data-root=x` 等号形态、`-data-root` 单横线）同样拒跑——
 * 静默忽略会让调用方以为换了根，实际仍打真实数据根。
 * @param {string[]} argv
 * @returns {{ dataRoot?: string, keep: number, batch: number, dryRun: boolean }}
 * @throws {UsageError} 参数缺值、取值为空或非正整数、出现未知参数
 */
export function parseArgs(argv) {
  const parsed = { keep: DEFAULT_KEEP, batch: DEFAULT_BATCH, dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') {
      parsed.dryRun = true
    } else if (arg === '--data-root') {
      const value = argv[index + 1]
      if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
        throw new UsageError('--data-root 需要非空目录；缺省请勿传参')
      }
      parsed.dataRoot = value
      index += 1
    } else if (arg === '--keep' || arg === '--batch') {
      const value = parsePositiveInt(argv[index + 1], arg)
      if (arg === '--keep') parsed.keep = value
      else parsed.batch = value
      index += 1
    } else {
      throw new UsageError('未知参数：' + arg + '（支持 --data-root/--keep/--batch/--dry-run）')
    }
  }
  return parsed
}

/**
 * `--keep`/`--batch` 取值：必须是正整数，缺值/非法一律 `UsageError`（exit 2），
 * 不让 `Number()` 产出的 NaN 拖到实现层抛 TypeError 变成 exit 1。
 * @param {string | undefined} raw
 * @param {string} flag
 * @returns {number}
 */
function parsePositiveInt(raw, flag) {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.startsWith('-')) {
    throw new UsageError(flag + ' 需要正整数')
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw new UsageError(flag + ' 需要正整数，收到：' + raw)
  return value
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error('[projcache-prune][usage] ' + (error instanceof Error ? error.message : String(error)))
    process.exit(error && error.exitCode === 2 ? 2 : 1)
  }
  pruneProjectionCache({
    dataRoot: args.dataRoot,
    keep: args.keep,
    batch: args.batch,
    dryRun: args.dryRun,
    log: (line) => console.log(line),
  }).then((summary) => {
    console.log(JSON.stringify({ kind: 'projcache-prune', ...summary }))
    process.exit(summary.failed > 0 && summary.moved === 0 ? 1 : 0)
  }).catch((error) => {
    console.error('[projcache-prune][error] ' + (error instanceof Error ? error.message : String(error)))
    process.exit(1)
  })
}

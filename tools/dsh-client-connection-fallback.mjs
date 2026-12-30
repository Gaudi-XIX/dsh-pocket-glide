// 重启/升级期补齐 profile 的 @deepseek-ai/dsh-client-connection。
//
// 背景（2026-12-02 定案）：profile 里这个包已退役——package.json 不留任何形式的
// 依赖条目。但它是**宿主启动必需**：解析不到就 `DesktopHostFatalError: dsh: startup failed:
// 1 required plugin did not activate`。退役之后 pnpm 每次 install/update 都把它当孤儿移进
// node_modules/.ignored，所以「脚本拉起宿主之前把它补回」是唯一能兜住的地方：这正是本工具的用途。
//
// 版本跟随 asar 内官方包：每次现读 asar 里的 package.json 版本，与已装副本
// 比对——相同不动、缺失则装、不同则整份替换，绝不把某个版本号写死成常量。
//
// 为什么自己解析 asar 而不是借宿主二进制：实测系统 node 直接读 app.asar 内的
// 成员会 ENOENT，只有 ELECTRON_RUN_AS_NODE=1 的宿主二进制能读；自解析让任何 node
// 都能跑，也让契约测试能在临时目录里拼一个合成 asar 来验。
//
// 失败语义：调用方（dsh-revive.ps1 / dsh-update-worker.ps1）一律只记日志、继续拉起
// 宿主——兜底失败不该把一次可修的小问题变成起不来。CLI 退出码 0=已就绪/已补齐，
// 1=未能保证（asar 不可读、包装不上、自检不过），2=参数用法错。
//
// 用法：
//   node tools/dsh-client-connection-fallback.mjs [--profile <dir>] [--asar <path>]
//        [--host-exe <path>] [--data-root <dir>] [--check] [--json] [--quiet]

import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 被补齐的包名（宿主 include:connection 插件要求它从 profile 解析得到）。 */
export const PACKAGE_NAME = '@deepseek-ai/dsh-client-connection'
/** asar 内包成员的路径前缀（官方安装布局：asar 根下的 dsh/ 子树）。 */
export const ASAR_PACKAGE_PREFIX = 'dsh/node_modules/'
/** 宿主可执行文件默认位置：所有候选都不存在时的最后兜底（不写死单一安装盘）。 */
export const DEFAULT_HOST_EXE = process.env.DSH_HOST_EXE?.trim() || join(process.env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness', 'DeepSeek Harness.exe')

/** 常见安装布局的宿主 exe 候选；只作候选，按实际存在与否选用。 */
function hostExeCandidates() {
  return [
    join(process.env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ]
}

/**
 * 从当前用户的卸载注册项读出宿主 exe（DisplayIcon 形如 `<安装目录>\DeepSeek Harness.exe,0`）。
 * 安装器只写 DisplayIcon/UninstallString，不写 InstallLocation；不沿用 %ProgramFiles%
 * 默认路径猜安装位置（2026-12-30 postkill 实测 exit=1）。
 * @returns {string} 读不到返回空串
 */
function hostExeFromRegistry() {
  if (process.platform !== 'win32') return ''
  try {
    const out = execFileSync('reg', [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      '/s',
      '/f',
      'DeepSeek Harness',
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
    const match = out.match(/DisplayIcon\s+REG_[A-Z_]\s+(.+)$/im)
    if (!match) return ''
    return match[1].trim().replace(/^"|"$/g, '').replace(/,\d+$/, '')
  } catch {
    return ''
  }
}
/** 整份替换时旧副本的固定落点（覆盖式，不按时间戳堆积）。 */
export const PREVIOUS_DIR_NAME = '.dsh-client-connection.previous'
/** 安装中使用的临时目录前缀（成功后改名到位，失败清理）。 */
export const TEMP_DIR_PREFIX = '.dsh-client-connection.tmp-'

/**
 * 数据根解析：显式参数 > `DSH_HOME` > `~/.dsh`，与 tools/dsh-projcache-prune.mjs
 * 同一份约定；本文件内自含实现，不引用别处导出的同名函数。
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveDataRoot(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return fromEnv || join(homedir(), '.dsh')
}

/**
 * asar 路径解析，按可信度依次尝试：
 * 1. 显式 `--asar`；2. `DSH_APP_ASAR`；3. 显式/环境宿主 exe 推出 `<exeDir>/resources/app.asar`；
 * 4. 卸载注册项里的 DisplayIcon 推出；5. 常见安装布局候选。
 * 每一步都以「文件真实存在」为准；全部落空才回落到 %ProgramFiles% 默认布局（由调用方降级 skipped）。
 * @param {{ asarPath?: string, hostExePath?: string, env?: Record<string, string | undefined> }} [options]
 * @returns {string}
 */
export function resolveAsarPath(options = {}) {
  if (options.asarPath) return options.asarPath
  const env = options.env || process.env
  const envAsar = typeof env.DSH_APP_ASAR === 'string' ? env.DSH_APP_ASAR.trim() : ''
  if (envAsar && existsSync(envAsar)) return envAsar
  const asarFromExe = (exePath) => (exePath ? join(dirname(exePath), 'resources', 'app.asar') : '')
  const explicitExe = options.hostExePath || (typeof env.DSH_HOST_EXE === 'string' ? env.DSH_HOST_EXE.trim() : '')
  const candidates = [
    asarFromExe(explicitExe),
    asarFromExe(hostExeFromRegistry()),
    ...hostExeCandidates().map(asarFromExe),
  ]
  const found = candidates.find((candidate) => candidate && existsSync(candidate))
  if (found) return found
  return asarFromExe(explicitExe || DEFAULT_HOST_EXE)
}

/**
 * 读 asar 的 pickle 头与 JSON 索引。
 *
 * Electron asar 布局（文件头 16 字节后接 JSON 索引，数据区按 4 字节对齐）：
 *   [0..3]  = 4（第一个 pickle 的 size 字段宽度）
 *   [4..7]  = pickleSize（= dataBase - 8）
 *   [8..11] = pickle 载荷长度（= 4 + jsonSize）
 *   [12..15]= jsonSize（JSON 字符串字节数）
 *   [16..16+jsonSize) = UTF-8 JSON
 *   文件字节起点 dataBase = 8 + pickleSize（JSON 之后按 4 字节对齐补齐）
 * @param {string} asarPath
 * @returns {Promise<{ dataBase: number, jsonSize: number, header: any }>}
 */
export async function readAsarHeader(asarPath) {
  const handle = await open(asarPath, 'r')
  try {
    const prefix = Buffer.alloc(16)
    const prefixRead = await handle.read(prefix, 0, 16, 0)
    if (prefixRead.bytesRead < 16) throw new Error('asar 头不完整：' + asarPath)
    if (prefix.readUInt32LE(0) !== 4) throw new Error('asar 头首字段不是 4：' + asarPath)
    const pickleSize = prefix.readUInt32LE(4)
    const jsonSize = prefix.readUInt32LE(12)
    if (!Number.isFinite(pickleSize) || !Number.isFinite(jsonSize) || jsonSize <= 0) {
      throw new Error('asar 头尺寸字段非法：' + asarPath)
    }
    const dataBase = 8 + pickleSize
    if (dataBase < 16 + jsonSize) throw new Error('asar 头尺寸自相矛盾：' + asarPath)
    const jsonBytes = Buffer.alloc(jsonSize)
    const jsonRead = await handle.read(jsonBytes, 0, jsonSize, 16)
    if (jsonRead.bytesRead !== jsonSize) throw new Error('asar JSON 索引读取不完整：' + asarPath)
    let header
    try {
      header = JSON.parse(jsonBytes.toString('utf8'))
    } catch (error) {
      throw new Error('asar JSON 索引解析失败：' + (error instanceof Error ? error.message : String(error)))
    }
    return { dataBase, jsonSize, header }
  } finally {
    await handle.close()
  }
}

/**
 * 在 asar JSON 索引里找成员的 entry（目录节点没有 offset/size）。
 * @param {any} header asar JSON 索引
 * @param {string} memberPath 形如 `dsh/node_modules/@scope/pkg/package.json`
 * @returns {{ size?: number, offset?: string, unpacked?: boolean, files?: Record<string, any> } | null}
 */
export function lookupAsarEntry(header, memberPath) {
  const parts = String(memberPath).split('/').filter((part) => part !== '')
  let node = header
  for (const part of parts) {
    if (!node || typeof node !== 'object' || !node.files || !node.files[part]) return null
    node = node.files[part]
  }
  return node && typeof node === 'object' ? node : null
}

/**
 * 读 asar 内一个成员的字节。`unpacked` 成员从 `<asar>.unpacked/<memberPath>` 取。
 * @param {string} asarPath
 * @param {string} memberPath
 * @param {{ dataBase?: number, header?: any }} [preloaded] 复用已读的头（批量读时省重复 IO）
 * @returns {Promise<Buffer>}
 */
export async function readAsarFile(asarPath, memberPath, preloaded = {}) {
  const { dataBase, header } = preloaded.header !== undefined && preloaded.dataBase !== undefined
    ? { dataBase: preloaded.dataBase, header: preloaded.header }
    : await readAsarHeader(asarPath)
  const entry = lookupAsarEntry(header, memberPath)
  if (!entry) throw new Error('asar 内没有成员：' + memberPath)
  if (entry.unpacked) {
    return readFile(join(asarPath + '.unpacked', memberPath))
  }
  const size = Number(entry.size)
  const offset = Number(entry.offset)
  if (!Number.isFinite(size) || !Number.isFinite(offset)) {
    throw new Error('asar 成员 entry 缺少 size/offset：' + memberPath)
  }
  const handle = await open(asarPath, 'r')
  try {
    const bytes = Buffer.alloc(size)
    const position = dataBase + offset
    let filled = 0
    while (filled < size) {
      const result = await handle.read(bytes, filled, size - filled, position + filled)
      if (result.bytesRead <= 0) throw new Error('asar 成员读取提前结束：' + memberPath)
      filled += result.bytesRead
    }
    return bytes
  } finally {
    await handle.close()
  }
}

/**
 * 枚举 asar 内某个包的成员文件（相对包根，按路径排序）。
 * @param {any} header asar JSON 索引
 * @param {string} pkgName
 * @returns {Array<{ relPath: string, size: number, unpacked: boolean }>}
 */
export function listAsarPackageFiles(header, pkgName) {
  const root = lookupAsarEntry(header, ASAR_PACKAGE_PREFIX + pkgName)
  if (!root || typeof root !== 'object') return []
  const files = []
  const walk = (node, relPath) => {
    const children = node && typeof node === 'object' ? node.files : null
    if (!children) return
    for (const name of Object.keys(children)) {
      const child = children[name]
      const childPath = relPath ? relPath + '/' + name : name
      if (child && typeof child === 'object' && child.files) {
        walk(child, childPath)
      } else if (child && typeof child === 'object' && child.size !== undefined) {
        files.push({ relPath: childPath, size: Number(child.size), unpacked: Boolean(child.unpacked) })
      }
    }
  }
  walk(root, '')
  return files.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

/**
 * 读 asar 内官方包的版本号（`package.json` 的 version）。
 * @param {string} asarPath
 * @returns {Promise<string>} 读不到就抛错（由调用方降级成 skipped）
 */
export async function readOfficialPackageVersion(asarPath) {
  const { dataBase, header } = await readAsarHeader(asarPath)
  const bytes = await readAsarFile(asarPath, ASAR_PACKAGE_PREFIX + PACKAGE_NAME + '/package.json', { dataBase, header })
  const parsed = JSON.parse(bytes.toString('utf8'))
  const version = typeof parsed.version === 'string' ? parsed.version.trim() : ''
  if (!version) throw new Error('asar 内 ' + PACKAGE_NAME + ' 的 package.json 没有 version 字段')
  return version
}

/**
 * 读已装副本的版本号；目录或 `package.json` 不存在返回 null。
 * @param {string} pkgDir
 * @returns {Promise<string | null>}
 */
export async function readInstalledVersion(pkgDir) {
  try {
    const parsed = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'))
    return typeof parsed.version === 'string' ? parsed.version.trim() : null
  } catch {
    return null
  }
}

/**
 * 把 asar 内官方包整份解出来写入 `destDir`（调用方保证 destDir 是干净临时目录）。
 * @param {string} asarPath
 * @param {string} destDir
 * @returns {Promise<number>} 写入的文件数
 */
export async function extractOfficialPackage(asarPath, destDir) {
  const { dataBase, header } = await readAsarHeader(asarPath)
  const files = listAsarPackageFiles(header, PACKAGE_NAME)
  if (files.length === 0) throw new Error('asar 内找不到 ' + PACKAGE_NAME + ' 的成员文件')
  await mkdir(destDir, { recursive: true })
  for (const file of files) {
    const bytes = await readAsarFile(asarPath, ASAR_PACKAGE_PREFIX + PACKAGE_NAME + '/' + file.relPath, { dataBase, header })
    const target = join(destDir, ...file.relPath.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
  return files.length
}

/**
 * 按宿主启动时那条解析路径自检：`createRequire(<profile>/package.json)` 能否解析到该包。
 * @param {string} profileDir
 * @param {string} [pkgName]
 * @returns {Promise<{ ok: boolean, resolved?: string, version?: string | null, error?: string }>}
 */
export async function verifyProfileResolution(profileDir, pkgName = PACKAGE_NAME) {
  try {
    const require = createRequire(join(profileDir, 'package.json'))
    const resolved = require.resolve(pkgName)
    let version = null
    try {
      version = JSON.parse(await readFile(join(dirname(resolved), '..', 'package.json'), 'utf8')).version || null
    } catch {
      version = null
    }
    return { ok: true, resolved, version }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 确保 profile 里的 @deepseek-ai/dsh-client-connection 与 asar 内官方包一致。
 *
 * 状态机：`current`（版本相同，零写入）→ `installed`（目标缺失）／`replaced`
 * （版本不同，旧副本改名到固定回退位）／`skipped`（asar 缺失、包不在 asar 里、
 * profile 缺失，或 `check` 干跑）／`failed`（写入或自检失败，已清理临时目录）。
 * @param {{
 *   profileDir?: string,
 *   asarPath?: string,
 *   hostExePath?: string,
 *   dataRoot?: string,
 *   check?: boolean,
 *   log?: (line: string) => void,
 * }} [options]
 * @returns {Promise<{
 *   kind: string, status: string, version: string | null, installedVersion: string | null,
 *   fileCount: number, pkgDir: string, backupDir: string | null, asarPath: string,
 *   check: boolean, reason?: string, resolved?: string,
 * }>}
 */
export async function ensureClientConnectionPackage(options = {}) {
  const {
    dataRoot = resolveDataRoot(),
    profileDir = join(dataRoot, 'profiles', 'desktop'),
    hostExePath = '',
    check = false,
    log = () => {},
  } = options
  const asarPath = options.asarPath || resolveAsarPath({ hostExePath })
  const scopeDir = join(profileDir, 'node_modules', '@deepseek-ai')
  const pkgDir = join(scopeDir, 'dsh-client-connection')
  const previousDir = join(scopeDir, PREVIOUS_DIR_NAME)
  const summary = {
    kind: 'client-connection-fallback',
    status: '',
    version: null,
    installedVersion: null,
    fileCount: 0,
    pkgDir,
    backupDir: null,
    asarPath,
    check,
  }
  if (!existsSync(profileDir)) {
    summary.status = 'skipped'
    summary.reason = 'profile-missing: ' + profileDir
    log('[client-connection][warn] profile 目录不存在，跳过：' + profileDir)
    return summary
  }
  let officialVersion
  try {
    officialVersion = await readOfficialPackageVersion(asarPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    summary.status = 'skipped'
    summary.reason = (message.includes('没有成员') ? 'package-not-in-asar: ' : 'asar-unreadable: ') + message
    log('[client-connection][warn] 读不到 asar 内的官方包，跳过：' + summary.reason)
    return summary
  }
  summary.version = officialVersion
  const installedVersion = await readInstalledVersion(pkgDir)
  summary.installedVersion = installedVersion
  summary.fileCount = existsSync(pkgDir) ? await countFiles(pkgDir) : 0
  if (installedVersion === officialVersion) {
    summary.status = 'current'
    log('[client-connection] 已装副本版本 ' + installedVersion + ' 与 asar 官方包一致，不动。')
    return summary
  }
  const targetStatus = installedVersion ? 'replaced' : 'installed'
  if (check) {
    summary.status = targetStatus
    summary.check = true
    log('[client-connection][check] 需要补齐：已装 ' + String(installedVersion) + ' → asar ' + officialVersion + '（干跑，不落盘）')
    return summary
  }
  const tempDir = join(scopeDir, TEMP_DIR_PREFIX + String(process.pid))
  try {
    await rm(tempDir, { recursive: true, force: true })
    summary.fileCount = await extractOfficialPackage(asarPath, tempDir)
    const tempVersion = await readInstalledVersion(tempDir)
    if (tempVersion !== officialVersion) {
      throw new Error('解出的副本版本 ' + String(tempVersion) + ' 与 asar 版本 ' + officialVersion + ' 不一致')
    }
    if (existsSync(pkgDir)) {
      await rm(previousDir, { recursive: true, force: true })
      await rename(pkgDir, previousDir)
      summary.backupDir = previousDir
    }
    await rename(tempDir, pkgDir)
    const verification = await verifyProfileResolution(profileDir)
    if (!verification.ok) throw new Error('装完仍解析不到：' + verification.error)
    summary.status = targetStatus
    summary.resolved = verification.resolved
    log('[client-connection] ' + (targetStatus === 'replaced' ? '整份替换' : '补齐安装') + '完成：' +
      String(installedVersion) + ' → ' + officialVersion + '（' + summary.fileCount + ' 个文件）')
    return summary
  } catch (error) {
    summary.status = 'failed'
    summary.reason = error instanceof Error ? error.message : String(error)
    log('[client-connection][error] 补齐失败：' + summary.reason)
    await rm(tempDir, { recursive: true, force: true })
    return summary
  }
}

/**
 * 数一个包目录里的文件数（只用于日志/结果回显，不参与判定）。
 * @param {string} dir
 * @returns {Promise<number>}
 */
async function countFiles(dir) {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) total += await countFiles(join(dir, entry.name))
    else total += 1
  }
  return total
}

/**
 * 参数用法错误：`exitCode = 2`（区别于运行期失败的 1）。
 */
export class UsageError extends Error {
  constructor(message) {
    super(message)
    this.name = 'UsageError'
    this.exitCode = 2
  }
}

/**
 * 解析 `--key value` / `--flag` 参数。未知参数、缺值、纯空白一律拒跑（exit 2）：
 * 静默忽略会让调用方以为换了 profile/asar，实际仍打真实数据。
 * @param {string[]} argv
 * @returns {{ profile?: string, asar?: string, hostExe?: string, dataRoot?: string, check: boolean, json: boolean, quiet: boolean }}
 */
export function parseArgs(argv) {
  const parsed = { check: false, json: false, quiet: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') {
      parsed.check = true
    } else if (arg === '--json') {
      parsed.json = true
    } else if (arg === '--quiet') {
      parsed.quiet = true
    } else if (arg === '--profile' || arg === '--asar' || arg === '--host-exe' || arg === '--data-root') {
      const value = argv[index + 1]
      if (typeof value !== 'string' || value.trim() === '' || value.startsWith('--')) {
        throw new UsageError(arg + ' 需要非空路径')
      }
      if (arg === '--profile') parsed.profile = value
      else if (arg === '--asar') parsed.asar = value
      else if (arg === '--host-exe') parsed.hostExe = value
      else parsed.dataRoot = value
      index += 1
    } else {
      throw new UsageError('未知参数：' + arg + '（支持 --profile/--asar/--host-exe/--data-root/--check/--json/--quiet）')
    }
  }
  return parsed
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error('[client-connection][usage] ' + (error instanceof Error ? error.message : String(error)))
    process.exit(error && error.exitCode === 2 ? 2 : 1)
  }
  const log = args.quiet ? () => {} : (line) => console.error(line)
  ensureClientConnectionPackage({
    profileDir: args.profile,
    asarPath: args.asar,
    hostExePath: args.hostExe,
    dataRoot: args.dataRoot,
    check: args.check,
    log,
  }).then((summary) => {
    console.log(JSON.stringify(summary))
    const ok = summary.status === 'current' || summary.status === 'installed' || summary.status === 'replaced'
    process.exit(ok ? 0 : 1)
  }).catch((error) => {
    console.error('[client-connection][error] ' + (error instanceof Error ? error.message : String(error)))
    process.exit(1)
  })
}

// 契约测试：dsh-client-connection-fallback.mjs 的 asar 读取与补齐安装。
//
// 全部用合成 asar：在临时目录里按 Electron asar 的 pickle 头布局拼一个
// （[0..3]=4，[4..7]=pickleSize，[8..11]=4+jsonSize，[12..15]=jsonSize，
// [16..)JSON，数据区自 8+pickleSize 起按 4 字节对齐），再把被读的普通文件字节
// 接在后面。这样契约可验、不依赖 DSH 装在哪。
// 真 asar 的两条用例是宿主环境推导的可选集成验证：POCKET_REAL_ASAR /
// POCKET_REAL_PROFILE 显式指定优先；未设置时从宿主环境（DSH_INSTALL_DIR /
// DSH_NODE_EXECUTABLE / DSH_PROFILE_DIR）推导默认候选，推导目标存在就实跑，
// 找不到才 skip；默认 npm test 只跑合成 asar 契约。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ASAR_PACKAGE_PREFIX,
  PACKAGE_NAME,
  ensureClientConnectionPackage,
  extractOfficialPackage,
  listAsarPackageFiles,
  lookupAsarEntry,
  parseArgs,
  readAsarFile,
  readAsarHeader,
  readInstalledVersion,
  readOfficialPackageVersion,
  verifyProfileResolution,
} from '../tools/dsh-client-connection-fallback.mjs'

const TOOL_PATH = fileURLToPath(new URL('../tools/dsh-client-connection-fallback.mjs', import.meta.url))
// 默认候选只从宿主给出的环境变量推导，绝不写本机绝对路径：DSH_INSTALL_DIR 指
// <安装>/resources/app.asar/dsh/... 下的包，回溯到第一个 app.asar 路径段即真实
// asar 文件；DSH_NODE_EXECUTABLE 指安装根下的可执行文件，旁边就是 resources/。
const asarFromHostEnv = () => {
  const installDir = (process.env.DSH_INSTALL_DIR || '').trim()
  if (installDir) {
    const parts = installDir.split(/[\\/]/)
    const at = parts.indexOf('app.asar')
    if (at > 0) return parts.slice(0, at + 1).join('/')
  }
  const exe = (process.env.DSH_NODE_EXECUTABLE || '').trim()
  if (exe) {
    const parts = exe.split(/[\\/]/)
    if (parts.length > 1) return [...parts.slice(0, -1), 'resources', 'app.asar'].join('/')
  }
  return ''
}
const REAL_ASAR = (process.env.POCKET_REAL_ASAR || '').trim() || asarFromHostEnv()
const REAL_PROFILE = (process.env.POCKET_REAL_PROFILE || '').trim() || (process.env.DSH_PROFILE_DIR || '').trim()
const PKG_MEMBER_ROOT = ASAR_PACKAGE_PREFIX + PACKAGE_NAME + '/'

/**
 * 按 asar pickle 头布局拼一个合成 asar。
 * @param {Record<string, string | Buffer>} members 成员路径 → 内容
 * @param {{ sizeOverrides?: Record<string, number> }} [options] sizeOverrides 故意写歪某成员的声明大小（造失败路径用）
 * @returns {Buffer}
 */
function buildAsar(members, options = {}) {
  const sizeOverrides = options.sizeOverrides || {}
  const tree = { files: {} }
  const blobs = []
  let dataOffset = 0
  for (const memberPath of Object.keys(members).sort()) {
    const bytes = Buffer.isBuffer(members[memberPath]) ? members[memberPath] : Buffer.from(members[memberPath], 'utf8')
    const parts = memberPath.split('/')
    let node = tree
    for (const part of parts.slice(0, -1)) {
      if (!node.files[part]) node.files[part] = { files: {} }
      node = node.files[part]
    }
    const declaredSize = sizeOverrides[memberPath] !== undefined ? sizeOverrides[memberPath] : bytes.length
    node.files[parts[parts.length - 1]] = { size: declaredSize, offset: String(dataOffset) }
    dataOffset += bytes.length
    blobs.push(bytes)
  }
  const json = Buffer.from(JSON.stringify(tree), 'utf8')
  const dataStart = 16 + Math.ceil(json.length / 4) * 4
  const header = Buffer.alloc(dataStart)
  header.writeUInt32LE(4, 0)
  header.writeUInt32LE(dataStart - 8, 4)
  header.writeUInt32LE(4 + json.length, 8)
  header.writeUInt32LE(json.length, 12)
  json.copy(header, 16)
  return Buffer.concat([header, ...blobs])
}

/** 合成 asar 里的包成员（版本可注入，用来驱动 current/replaced 两条分支）。 */
function packageMembers(version = '9.9.9-fixture') {
  return {
    [PKG_MEMBER_ROOT + 'package.json']: JSON.stringify({ name: PACKAGE_NAME, version, main: 'lib/index.js' }, null, 2),
    [PKG_MEMBER_ROOT + 'lib/index.js']: 'export const marker = "fixture-index"\n',
    [PKG_MEMBER_ROOT + 'lib/nested/deep.js']: 'export const deep = 1\n',
    'dsh/unrelated.txt': 'not part of the package\n',
    'dsh/node_modules/@deepseek-ai/other-pkg/package.json': '{"version":"1.0.0"}\n',
  }
}

/** 建一个临时 profile（含 package.json 文件，createRequire 需要它的路径）。 */
async function makeProfile(root) {
  const profileDir = join(root, 'profile')
  await mkdir(profileDir, { recursive: true })
  await writeFile(join(profileDir, 'package.json'), JSON.stringify({ name: 'fixture-profile', private: true }))
  return profileDir
}

async function writeAsar(path, members, options = {}) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, buildAsar(members, options))
  return path
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function listFilesRecursive(dir) {
  const found = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...(await listFilesRecursive(child)))
    else found.push(child)
  }
  return found.sort()
}

describe('asar 读取层', () => {
  let root
  let asarPath
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-cc-fallback-'))
    asarPath = await writeAsar(join(root, 'fixture.asar'), packageMembers())
  })
  after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('readAsarHeader 解出与书写侧一致的 dataBase/jsonSize', async () => {
    const { dataBase, jsonSize, header } = await readAsarHeader(asarPath)
    assert.equal(jsonSize, Buffer.byteLength(JSON.stringify(header)))
    assert.equal(dataBase % 4, 0)
    assert.ok(dataBase >= 16 + jsonSize)
    assert.ok(header.files.dsh.files)
  })

  test('readAsarFile 逐字节返回成员内容', async () => {
    const bytes = await readAsarFile(asarPath, PKG_MEMBER_ROOT + 'lib/index.js')
    assert.equal(bytes.toString('utf8'), 'export const marker = "fixture-index"\n')
    const nested = await readAsarFile(asarPath, PKG_MEMBER_ROOT + 'lib/nested/deep.js')
    assert.equal(nested.toString('utf8'), 'export const deep = 1\n')
  })

  test('readAsarFile 对不存在的成员报错并带成员路径', async () => {
    await assert.rejects(
      () => readAsarFile(asarPath, PKG_MEMBER_ROOT + 'lib/absent.js'),
      /没有成员.*lib\/absent\.js/,
    )
    assert.equal(lookupAsarEntry((await readAsarHeader(asarPath)).header, PKG_MEMBER_ROOT + 'lib/absent.js'), null)
  })

  test('listAsarPackageFiles 只列该包的文件，按路径排序', async () => {
    const files = listAsarPackageFiles((await readAsarHeader(asarPath)).header, PACKAGE_NAME)
    assert.deepEqual(files.map((file) => file.relPath), ['lib/index.js', 'lib/nested/deep.js', 'package.json'])
    assert.ok(files.every((file) => typeof file.size === 'number' && file.size > 0))
  })

  test('readOfficialPackageVersion 读的是包 package.json 的 version', async () => {
    assert.equal(await readOfficialPackageVersion(asarPath), '9.9.9-fixture')
  })
})

describe('补齐安装层', () => {
  let root
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-cc-fallback-install-'))
  })
  after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('目标缺失 → installed，文件与 asar 内容一致且可被 createRequire 解析', async () => {
    const profileDir = await makeProfile(join(root, 'install'))
    const asarPath = await writeAsar(join(root, 'install', 'app.asar'), packageMembers())
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath })
    assert.equal(summary.status, 'installed')
    assert.equal(summary.version, '9.9.9-fixture')
    assert.equal(summary.installedVersion, null)
    assert.equal(summary.fileCount, 3)
    assert.equal(summary.backupDir, null)
    const pkgDir = join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-client-connection')
    assert.equal(await readInstalledVersion(pkgDir), '9.9.9-fixture')
    assert.equal(await readFile(join(pkgDir, 'lib', 'index.js'), 'utf8'), 'export const marker = "fixture-index"\n')
    const verification = await verifyProfileResolution(profileDir)
    assert.equal(verification.ok, true)
    assert.match(verification.resolved, /dsh-client-connection[\\/]lib[\\/]index\.js$/)
    assert.equal(verification.version, '9.9.9-fixture')
  })

  test('版本一致 → current，零写入（不留临时目录、不产生回退位）', async () => {
    const profileDir = await makeProfile(join(root, 'current'))
    const asarPath = await writeAsar(join(root, 'current', 'app.asar'), packageMembers())
    assert.equal((await ensureClientConnectionPackage({ profileDir, asarPath })).status, 'installed')
    const pkgDir = join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-client-connection')
    const beforeStat = await stat(join(pkgDir, 'package.json'))
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath })
    assert.equal(summary.status, 'current')
    assert.equal(summary.backupDir, null)
    const afterStat = await stat(join(pkgDir, 'package.json'))
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs)
    const scope = await readdir(join(profileDir, 'node_modules', '@deepseek-ai'))
    assert.deepEqual(scope.sort(), ['dsh-client-connection'])
  })

  test('版本不同 → replaced，旧副本整份落到固定回退位', async () => {
    const profileDir = await makeProfile(join(root, 'replace'))
    const oldAsar = await writeAsar(join(root, 'replace', 'old.asar'), packageMembers('9.9.9-old'))
    const newAsar = await writeAsar(join(root, 'replace', 'new.asar'), packageMembers('9.9.9-new'))
    assert.equal((await ensureClientConnectionPackage({ profileDir, asarPath: oldAsar })).status, 'installed')
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath: newAsar })
    assert.equal(summary.status, 'replaced')
    assert.equal(summary.version, '9.9.9-new')
    assert.equal(summary.installedVersion, '9.9.9-old')
    assert.ok(summary.backupDir)
    assert.equal(await readInstalledVersion(summary.backupDir), '9.9.9-old')
    assert.equal(await readInstalledVersion(summary.pkgDir), '9.9.9-new')
    const scope = await readdir(join(profileDir, 'node_modules', '@deepseek-ai'))
    assert.deepEqual(scope.sort(), ['.dsh-client-connection.previous', 'dsh-client-connection'])
  })

  test('--check 干跑只报目标状态，不落盘', async () => {
    const profileDir = await makeProfile(join(root, 'check'))
    const asarPath = await writeAsar(join(root, 'check', 'app.asar'), packageMembers())
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath, check: true })
    assert.equal(summary.status, 'installed')
    assert.equal(summary.check, true)
    await assert.rejects(() => stat(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-client-connection')))
    await assert.rejects(() => stat(join(profileDir, 'node_modules', '@deepseek-ai')))
  })

  test('asar 不存在 → skipped（不抛）', async () => {
    const profileDir = await makeProfile(join(root, 'no-asar'))
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath: join(root, 'no-asar', 'absent.asar') })
    assert.equal(summary.status, 'skipped')
    assert.match(summary.reason, /^asar-unreadable: /)
    assert.equal(summary.version, null)
  })

  test('asar 里没有该包 → skipped package-not-in-asar', async () => {
    const profileDir = await makeProfile(join(root, 'no-pkg'))
    const asarPath = await writeAsar(join(root, 'no-pkg', 'app.asar'), { 'dsh/other.txt': 'x' })
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath })
    assert.equal(summary.status, 'skipped')
    assert.match(summary.reason, /^package-not-in-asar: /)
  })

  test('profile 目录不存在 → skipped profile-missing', async () => {
    const summary = await ensureClientConnectionPackage({
      profileDir: join(root, 'absent-profile'),
      asarPath: join(root, 'absent-profile', 'app.asar'),
    })
    assert.equal(summary.status, 'skipped')
    assert.match(summary.reason, /^profile-missing: /)
  })

  test('解包失败 → failed 且临时目录被清理', async () => {
    const profileDir = await makeProfile(join(root, 'failed'))
    // 版本可读（package.json 完好），但解包时一个成员声明大小越界 → 走 failed 分支
    const members = packageMembers()
    const asarPath = await writeAsar(join(root, 'failed', 'app.asar'), members, {
      sizeOverrides: { [PKG_MEMBER_ROOT + 'lib/nested/deep.js']: 999999 },
    })
    const summary = await ensureClientConnectionPackage({ profileDir, asarPath })
    assert.equal(summary.status, 'failed')
    const scope = join(profileDir, 'node_modules', '@deepseek-ai')
    const leftovers = (await readdir(scope).catch(() => [])).filter((name) => name.startsWith('.dsh-client-connection.tmp-'))
    assert.deepEqual(leftovers, [])
  })

  test('CLI：--json 输出单行 JSON，退出码按状态', async () => {
    const profileDir = await makeProfile(join(root, 'cli'))
    const asarPath = await writeAsar(join(root, 'cli', 'app.asar'), packageMembers())
    const run = (args) => new Promise((resolve) => {
      execFile(process.execPath, [TOOL_PATH, ...args], { encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
        resolve({ code: error ? error.code : 0, stdout, stderr })
      })
    })
    const ok = await run(['--profile', profileDir, '--asar', asarPath, '--json', '--quiet'])
    assert.equal(ok.code, 0)
    const parsed = JSON.parse(ok.stdout.trim())
    assert.equal(parsed.status, 'installed')
    assert.equal(parsed.version, '9.9.9-fixture')
    const usage = await run(['--bogus'])
    assert.equal(usage.code, 2)
    assert.match(usage.stderr, /未知参数/)
    assert.deepEqual(parseArgs(['--check', '--json']), { check: true, json: true, quiet: false })
    assert.throws(() => parseArgs(['--profile']), /需要非空路径/)
  })
})

describe('真 asar 与已装副本（宿主环境推导的可选集成验证）', () => {
  // 默认 npm test 只跑上面的合成 asar 契约，不依赖本机安装的 DSH。
  // POCKET_REAL_ASAR（真实 app.asar 文件）与 POCKET_REAL_PROFILE（已装 profile 目录）
  // 显式指定优先；未设置时按宿主环境变量推导候选，目标都存在才跑下面的严格校验，
  // 推导不出或目标不存在就显式 skip。
  const isFile = async (target) => {
    try {
      return (await stat(target)).isFile()
    } catch {
      return false
    }
  }
  const realAsarSkipReason = async () => {
    if (!REAL_ASAR || !REAL_PROFILE) return 'set POCKET_REAL_ASAR and POCKET_REAL_PROFILE to run the real-asar integration checks'
    if (!(await isFile(REAL_ASAR))) return 'POCKET_REAL_ASAR does not point to a readable file'
    const livePkg = join(REAL_PROFILE, 'node_modules', '@deepseek-ai', 'dsh-client-connection')
    if (!(await isFile(join(livePkg, 'package.json')))) return 'POCKET_REAL_PROFILE does not contain the installed dsh-client-connection package'
    return null
  }

  test('真 asar 内官方包可读，版本与现网 profile 已装副本同源', async (t) => {
    const skipReason = await realAsarSkipReason()
    if (skipReason) {
      t.skip(skipReason)
      return
    }
    const version = await readOfficialPackageVersion(REAL_ASAR)
    assert.match(version, /^\d+\.\d+\.\d+/)
    const files = listAsarPackageFiles((await readAsarHeader(REAL_ASAR)).header, PACKAGE_NAME)
    assert.ok(files.length >= 30, '官方包成员应至少 30 个，实际 ' + files.length)
    assert.ok(files.some((file) => file.relPath === 'package.json'))
    const liveVersion = await readInstalledVersion(join(REAL_PROFILE, 'node_modules', '@deepseek-ai', 'dsh-client-connection'))
    assert.ok(liveVersion, 'POCKET_REAL_PROFILE must expose a readable installed package version')
    assert.equal(version, liveVersion, 'asar 版本应等于现网已装副本版本')
  })

  test('真 asar 解出的 34 个文件与现网副本 sha256 全等', async (t) => {
    const skipReason = await realAsarSkipReason()
    if (skipReason) {
      t.skip(skipReason)
      return
    }
    const livePkg = join(REAL_PROFILE, 'node_modules', '@deepseek-ai', 'dsh-client-connection')
    const liveFiles = await listFilesRecursive(livePkg)
    const root = await mkdtemp(join(tmpdir(), 'dsh-cc-real-'))
    try {
      const count = await extractOfficialPackage(REAL_ASAR, join(root, 'pkg'))
      assert.equal(count, liveFiles.length)
      const extracted = await listFilesRecursive(join(root, 'pkg'))
      const rel = (base) => (path) => path.slice(base.length + 1).split('\\').join('/')
      const liveRel = liveFiles.map(rel(livePkg))
      const extractedRel = extracted.map(rel(join(root, 'pkg')))
      assert.deepEqual(extractedRel, liveRel)
      for (const relPath of liveRel) {
        const want = sha256(await readFile(join(livePkg, ...relPath.split('/'))))
        const got = sha256(await readFile(join(root, 'pkg', ...relPath.split('/'))))
        assert.equal(got, want, '文件内容不一致：' + relPath)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

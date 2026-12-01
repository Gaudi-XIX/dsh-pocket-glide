// 投影缓存重启期分批清理（tools/dsh-projcache-prune.mjs）的契约测试。
//
// 判据（2026-12-01 用户定）：宿主停止后按 mtime 保留最近 100 个会话的缓存，
// 其余每 100 个一批搬进备份目录；只搬 *.json、不动其它文件；失败不阻止重启。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BACKUP_DIR_NAME,
  parseArgs,
  pruneProjectionCache,
  resolveDataRoot,
  splitByRecency,
} from '../tools/dsh-projcache-prune.mjs'

const CLI_PATH = fileURLToPath(new URL('../tools/dsh-projcache-prune.mjs', import.meta.url))

async function makeDataRoot(count, { baseSeconds = 1_700_000_000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-'))
  const cacheDir = join(root, 'storages', 'session_projcache', 'sessions')
  await mkdir(cacheDir, { recursive: true })
  for (let index = 0; index < count; index += 1) {
    const name = `session-${String(index).padStart(3, '0')}.json`
    const path = join(cacheDir, name)
    await writeFile(path, '{"ok":true}')
    const at = baseSeconds + index
    await utimes(path, at, at)
  }
  return { root, cacheDir }
}

test('splitByRecency：mtime 倒序切分，同刻按文件名升序', () => {
  const { kept, stale } = splitByRecency(
    [
      { name: 'b.json', mtimeMs: 10 },
      { name: 'a.json', mtimeMs: 10 },
      { name: 'c.json', mtimeMs: 30 },
      { name: 'd.json', mtimeMs: 20 },
    ],
    2,
  )
  assert.deepEqual(kept.map((entry) => entry.name), ['c.json', 'd.json'])
  assert.deepEqual(stale.map((entry) => entry.name), ['a.json', 'b.json'])
})

test('pruneProjectionCache：保留最近 keep 个，其余按 batch 搬进固定备份目录', async () => {
  const { root, cacheDir } = await makeDataRoot(12)
  const summary = await pruneProjectionCache({ dataRoot: root, keep: 5, batch: 3 })

  assert.equal(summary.total, 12)
  assert.equal(summary.kept, 5)
  assert.equal(summary.moved, 7)
  assert.equal(summary.failed, 0)
  assert.equal(summary.batches, 3)
  assert.equal(summary.backupDir, join(root, 'storages', BACKUP_DIR_NAME, 'sessions'))

  const remaining = (await readdir(cacheDir)).sort()
  assert.deepEqual(remaining, ['session-007.json', 'session-008.json', 'session-009.json', 'session-010.json', 'session-011.json'])
  const backup = (await readdir(summary.backupDir)).sort()
  assert.deepEqual(backup, ['session-000.json', 'session-001.json', 'session-002.json', 'session-003.json', 'session-004.json', 'session-005.json', 'session-006.json'])
  await rm(root, { recursive: true, force: true })
})

test('pruneProjectionCache：未超过 keep 时不动任何文件', async () => {
  const { root, cacheDir } = await makeDataRoot(3)
  const summary = await pruneProjectionCache({ dataRoot: root, keep: 100, batch: 100 })
  assert.equal(summary.moved, 0)
  assert.equal(summary.skipped, 'within-keep')
  assert.equal((await readdir(cacheDir)).length, 3)
  await rm(root, { recursive: true, force: true })
})

test('pruneProjectionCache：缓存目录不存在时安全跳过', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-projcache-empty-'))
  const summary = await pruneProjectionCache({ dataRoot: root, keep: 100, batch: 100 })
  assert.equal(summary.total, 0)
  assert.equal(summary.moved, 0)
  assert.equal(summary.skipped, 'empty')
  assert.equal(existsSync(join(root, 'storages', 'session_projcache', 'sessions')), false)
  await rm(root, { recursive: true, force: true })
})

test('pruneProjectionCache：dry-run 只报数不搬文件', async () => {
  const { root, cacheDir } = await makeDataRoot(6)
  const summary = await pruneProjectionCache({ dataRoot: root, keep: 2, batch: 2, dryRun: true })
  assert.equal(summary.moved, 4)
  assert.equal(summary.dryRun, true)
  assert.equal(existsSync(join(cacheDir, 'session-000.json')), true)
  assert.equal((await readdir(cacheDir)).length, 6)
  assert.equal(existsSync(join(root, 'storages', BACKUP_DIR_NAME)), false)
  await rm(root, { recursive: true, force: true })
})

test('pruneProjectionCache：只搬 *.json，非 json 残留原样留下', async () => {
  const { root, cacheDir } = await makeDataRoot(2)
  const residue = join(cacheDir, 'session-000.json.deleting')
  await writeFile(residue, '')
  const summary = await pruneProjectionCache({ dataRoot: root, keep: 1, batch: 10 })
  assert.equal(summary.total, 2)
  assert.equal(summary.moved, 1)
  assert.equal(existsSync(residue), true)
  await rm(root, { recursive: true, force: true })
})

test('parseArgs：默认 keep/batch 为 100，支持 --dry-run', () => {
  assert.deepEqual(parseArgs([]), { keep: 100, batch: 100, dryRun: false })
  assert.deepEqual(parseArgs(['--keep', '200', '--batch', '50', '--dry-run']), { keep: 200, batch: 50, dryRun: true })
})

test('parseArgs：--data-root 缺值/空串/纯空白一律拒跑', () => {
  assert.throws(() => parseArgs(['--data-root']), /--data-root/)
  assert.throws(() => parseArgs(['--data-root', '']), /--data-root/)
  assert.throws(() => parseArgs(['--data-root', '   ']), /--data-root/)
  assert.throws(() => parseArgs(['--data-root', '--keep', '5']), /--data-root/)
})

test('CLI：--data-root 缺值时 exit 2 且不触数据根', async () => {
  const { root, cacheDir } = await makeDataRoot(120)
  const result = spawnSync(process.execPath, [CLI_PATH, '--data-root'], {
    env: { ...process.env, DSH_HOME: root },
    encoding: 'utf8',
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /--data-root/)
  assert.equal((await readdir(cacheDir)).length, 120)
  assert.equal(existsSync(join(root, 'storages', BACKUP_DIR_NAME)), false)
  await rm(root, { recursive: true, force: true })
})

test('CLI：--data-root 空串时 exit 2 且不触数据根', async () => {
  const { root, cacheDir } = await makeDataRoot(120)
  const result = spawnSync(process.execPath, [CLI_PATH, '--data-root', ''], {
    env: { ...process.env, DSH_HOME: root },
    encoding: 'utf8',
  })
  assert.equal(result.status, 2)
  assert.match(result.stderr, /--data-root/)
  assert.equal((await readdir(cacheDir)).length, 120)
  assert.equal(existsSync(join(root, 'storages', BACKUP_DIR_NAME)), false)
  await rm(root, { recursive: true, force: true })
})

test('parseArgs：未知参数（拼错键名/等号形态/单横线）一律 UsageError', () => {
  assert.throws(() => parseArgs(['--dat-root', 'F:/x']), /未知参数/)
  assert.throws(() => parseArgs(['--data-root=F:/x']), /未知参数/)
  assert.throws(() => parseArgs(['-data-root', 'F:/x']), /未知参数/)
  assert.throws(() => parseArgs(['--dryrun']), /未知参数/)
})

test('parseArgs：--keep/--batch 非正整数取值一律 UsageError（不退化成 exit 1）', () => {
  for (const argv of [['--keep'], ['--keep', 'abc'], ['--keep', '0'], ['--keep', '-5'], ['--keep', '1.5']]) {
    assert.throws(() => parseArgs(argv), /--keep 需要正整数/)
  }
  for (const argv of [['--batch'], ['--batch', 'abc'], ['--batch', '0'], ['--batch', '-1']]) {
    assert.throws(() => parseArgs(argv), /--batch 需要正整数/)
  }
  assert.equal(parseArgs(['--keep', '1', '--batch', '1']).keep, 1)
})

test('CLI：rename 全败（failed>0 且 moved===0）→ exit 1', async () => {
  const { root, cacheDir } = await makeDataRoot(4)
  const backupDir = join(root, 'storages', BACKUP_DIR_NAME, 'sessions')
  await mkdir(backupDir, { recursive: true })
  // 用同名目录占位：rename 落到已有目录上在 Windows 必失败（EPERM/EACCES）。
  await mkdir(join(backupDir, 'session-000.json'))
  await mkdir(join(backupDir, 'session-001.json'))
  const result = spawnSync(process.execPath, [CLI_PATH, '--data-root', root, '--keep', '2', '--batch', '10'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 1)
  assert.match(result.stdout, /"failed":2/)
  assert.match(result.stdout, /"moved":0/)
  assert.equal((await readdir(cacheDir)).length, 4)
  await rm(root, { recursive: true, force: true })
})

test('CLI：部分失败（failed>0 且 moved>0）仍 exit 0', async () => {
  const { root, cacheDir } = await makeDataRoot(4)
  const backupDir = join(root, 'storages', BACKUP_DIR_NAME, 'sessions')
  await mkdir(backupDir, { recursive: true })
  await mkdir(join(backupDir, 'session-000.json'))
  const result = spawnSync(process.execPath, [CLI_PATH, '--data-root', root, '--keep', '2', '--batch', '10'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /"failed":1/)
  assert.match(result.stdout, /"moved":1/)
  assert.equal((await readdir(cacheDir)).length, 3)
  await rm(root, { recursive: true, force: true })
})

test('resolveDataRoot：显式 env 优先，缺失/纯空白回落 homedir()/.dsh', () => {
  assert.equal(resolveDataRoot({}), join(homedir(), '.dsh'))
  assert.equal(resolveDataRoot({ DSH_HOME: '   ' }), join(homedir(), '.dsh'))
  assert.equal(resolveDataRoot({ DSH_HOME: ' F:/x ' }), 'F:/x')
})

// Portability and safety contract for tools/install-to-profile.mjs.
// Every case runs against isolated temp directories; no live profile or real
// machine path is ever written. The tool derives its `link:` target from its
// own location, so a clone (or worktree) at any path must target itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = realpathSync(resolve(fileURLToPath(new URL('..', import.meta.url))))
const TOOL = join(REPO_ROOT, 'tools', 'install-to-profile.mjs')
const REQUIRED_SOURCE_FILES = ['package.json', 'lib/index.js', 'client/client.js', 'cordis.patch.yml']

// Canonicalize the expectation the same way Node resolves the entry module: on hosts
// where tmpdir is a symlink (e.g. macOS /var -> /private/var) the raw mkdtemp path differs.
const toLink = (root) => `link:${realpathSync(root).replace(/\\/g, '/')}`

function makeTempDir(t, prefix = 'pocket-install-profile-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeProfile(t, home) {
  const profileDir = join(home, 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  const pkgPath = join(profileDir, 'package.json')
  const original = JSON.stringify({ name: 'isolated-test-profile', dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2) + '\n'
  writeFileSync(pkgPath, original, 'utf8')
  return { profileDir, pkgPath, original }
}

function runTool(toolPath, dshHome, args = [], cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [toolPath, ...args], {
    cwd,
    env: { ...process.env, DSH_HOME: dshHome },
    encoding: 'utf8',
    windowsHide: true,
  })
}

function makeClone(t, prefix) {
  const clone = makeTempDir(t, prefix)
  mkdirSync(join(clone, 'tools'), { recursive: true })
  copyFileSync(TOOL, join(clone, 'tools', 'install-to-profile.mjs'))
  for (const rel of REQUIRED_SOURCE_FILES) {
    mkdirSync(dirname(join(clone, rel)), { recursive: true })
    copyFileSync(join(REPO_ROOT, rel), join(clone, rel))
  }
  return clone
}

test('--dry-run derives link: from this clone and leaves an isolated profile untouched', (t) => {
  const home = makeTempDir(t)
  const { profileDir, pkgPath, original } = makeProfile(t, home)
  const res = runTool(TOOL, home, ['--dry-run'])
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const expected = toLink(REPO_ROOT)
  assert.equal(expected, `link:${realpathSync(REPO_ROOT).replace(/\\/g, '/')}`, 'expected link must use the canonical repo root')
  assert.ok(res.stdout.includes(`dependencies: would add dsh-pocket-glide = ${expected}`), 'dry-run must show the actual derived link: target')
  assert.ok(res.stdout.includes(`"dsh-pocket-glide": "${expected}"`), 'preview JSON must carry the same link: target')
  assert.match(res.stdout, /dry-run: would write/)
  assert.equal(readFileSync(pkgPath, 'utf8'), original, 'dry-run must not modify the profile')
  assert.deepEqual(readdirSync(profileDir), ['package.json'], 'dry-run must not create a backup')
})

test('a clone at another path targets itself, not the original checkout', (t) => {
  const clone = makeClone(t, 'pocket-install-portable-')
  const home = makeTempDir(t)
  const { pkgPath, original } = makeProfile(t, home)
  const res = runTool(join(clone, 'tools', 'install-to-profile.mjs'), home, ['--dry-run'], clone)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const expected = toLink(clone)
  assert.equal(expected, `link:${realpathSync(clone).replace(/\\/g, '/')}`, 'expected clone link must use the canonical clone root')
  assert.notEqual(expected, toLink(REPO_ROOT))
  assert.ok(res.stdout.includes(`dependencies: would add dsh-pocket-glide = ${expected}`), 'copied clone must target its own root')
  assert.ok(!res.stdout.includes(toLink(REPO_ROOT)), 'a different clone must not be pointed back at this checkout')
  assert.equal(readFileSync(pkgPath, 'utf8'), original)
})

test('refuses when the target profile does not exist', (t) => {
  const home = makeTempDir(t)
  const res = runTool(TOOL, home, ['--dry-run'])
  assert.equal(res.status, 1)
  assert.match(res.stderr, /preflight failed for profile "desktop"/)
  assert.match(res.stderr, /profile package\.json not found/)
  assert.deepEqual(readdirSync(home), [], 'nothing may be created when the profile is missing')
})

test('refuses a source tree that is missing plugin files and writes nothing', (t) => {
  const broken = makeTempDir(t, 'pocket-install-broken-')
  mkdirSync(join(broken, 'tools'), { recursive: true })
  copyFileSync(TOOL, join(broken, 'tools', 'install-to-profile.mjs'))
  const home = makeTempDir(t)
  const { pkgPath, original } = makeProfile(t, home)
  const res = runTool(join(broken, 'tools', 'install-to-profile.mjs'), home, ['--dry-run'], broken)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /is not this plugin \(missing: package\.json, lib\/index\.js, client\/client\.js, cordis\.patch\.yml\)/)
  assert.equal(readFileSync(pkgPath, 'utf8'), original, 'failed preflight must leave the profile byte-identical')
})

test('writes a backup before registering the isolated profile with its own link: path', (t) => {
  const clone = makeClone(t, 'pocket-install-write-')
  const home = makeTempDir(t)
  const { profileDir, pkgPath, original } = makeProfile(t, home)
  const res = runTool(join(clone, 'tools', 'install-to-profile.mjs'), home, [], clone)
  assert.equal(res.status, 0, res.stderr || res.stdout)
  const written = JSON.parse(readFileSync(pkgPath, 'utf8'))
  assert.equal(written.dependencies['dsh-pocket-glide'], toLink(clone))
  assert.ok(written.dsh.profile.bundles.includes('dsh-pocket-glide'))
  const backup = readdirSync(profileDir).find((name) => name.startsWith('package.json.bak-before-pocket-'))
  assert.ok(backup, 'the pre-change profile must be backed up')
  assert.equal(readFileSync(join(profileDir, backup), 'utf8'), original, 'backup must hold the original bytes')
  assert.match(res.stdout, /post-write check: dependency \+ bundle both present/)
  assert.match(res.stdout, /Registration written\..*NOT run/)
  assert.equal(existsSync(join(clone, 'node_modules')), false, 'without --install no pnpm install is run')
})

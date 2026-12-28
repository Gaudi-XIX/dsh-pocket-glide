// Cookie-jar input contract for tools/verify-entry-tunnel-priority.mjs.
//
// The probe ships inside the npm package, so it must never read a machine-specific
// cookie file on its own. Its jar path comes only from the caller: the second
// positional argument (after the optional host) wins over POCKET_COOKIE_JAR, and
// when neither is provided the probe prints usage to stderr and exits 2 before any
// CDP/network request. Failure paths must never print cookie contents. Every case
// below exercises an input error only; no browser or CDP endpoint is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const TOOL_PATH = join(REPO_ROOT, 'tools', 'verify-entry-tunnel-priority.mjs')
const SOURCE = readFileSync(TOOL_PATH, 'utf8')
// 旧版硬编码的本机路径。只在测试里作为「不得回潮」的禁串出现。
const LEGACY_DEFAULT = 'C:/tmp/pk_cookies.txt'

// 去掉宿主环境里可能存在的 POCKET_COOKIE_JAR，再由各用例显式注入，避免测试互相污染。
function envWith(overrides = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() === 'POCKET_COOKIE_JAR') continue
    env[key] = value
  }
  for (const [key, value] of Object.entries(overrides)) env[key] = value
  return env
}

function runProbe(args = [], envOverrides = {}) {
  return spawnSync(process.execPath, [TOOL_PATH, ...args], {
    cwd: REPO_ROOT,
    env: envWith(envOverrides),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pocket-verify-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('无 env 且无第二参数：退出码 2，stderr 给用法与 POCKET_COOKIE_JAR 提示，stdout 为空', () => {
  for (const args of [[], ['127.0.0.1:43128']]) {
    const res = runProbe(args)
    assert.equal(res.error, undefined, '输入缺失必须自己退出，不得超时或发起连接')
    assert.equal(res.signal, null)
    assert.equal(res.status, 2)
    assert.equal(res.stdout, '', 'stdout 不得有输出，更不得有 cookie 值')
    assert.match(res.stderr, /Usage:/)
    assert.ok(res.stderr.includes('node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>'), '用法必须给出 [host] <cookie-jar> 形式')
    assert.ok(res.stderr.includes('POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]'), '用法必须给出环境变量形式')
    assert.match(res.stderr, /missing cookie jar path/)
    assert.ok(!res.stderr.includes(LEGACY_DEFAULT), 'stderr 不得出现旧硬编码默认路径')
  }
})

test('空白 CLI 第二参数与空白 env 都视为未提供：同样给用法并退出 2', () => {
  const cases = [
    { args: ['127.0.0.1:43128', '   '], env: {} },
    { args: [], env: { POCKET_COOKIE_JAR: '   ' } },
    { args: ['127.0.0.1:43128', '\t'], env: { POCKET_COOKIE_JAR: '' } },
  ]
  for (const { args, env } of cases) {
    const res = runProbe(args, env)
    assert.equal(res.error, undefined)
    assert.equal(res.status, 2)
    assert.equal(res.stdout, '')
    assert.match(res.stderr, /Usage:/)
    assert.match(res.stderr, /POCKET_COOKIE_JAR/)
    assert.match(res.stderr, /missing cookie jar path/)
    assert.ok(!res.stderr.includes(LEGACY_DEFAULT))
  }
})

test('CLI 第二参数为空白时按未提供处理，回退到 env', (t) => {
  const dir = makeTempDir(t)
  const envPath = join(dir, 'env-fallback-missing.jar')
  const res = runProbe(['127.0.0.1:43128', '   '], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /environment variable POCKET_COOKIE_JAR/)
  assert.ok(res.stderr.includes(envPath), '回退到 env 后错误应指向 env 路径')
  assert.doesNotMatch(res.stderr, /CLI argument/)
  assert.ok(!res.stderr.includes(LEGACY_DEFAULT))
})

test('仅 env 指向不存在文件：非零退出，错误只提 env 路径，不出现旧默认', (t) => {
  const dir = makeTempDir(t)
  const envPath = join(dir, 'env-missing.jar')
  assert.equal(existsSync(envPath), false)
  const res = runProbe([], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.signal, null)
  assert.equal(res.stdout, '')
  assert.ok(res.stderr.includes(envPath), `错误应点名 env 路径：${res.stderr}`)
  assert.match(res.stderr, /environment variable POCKET_COOKIE_JAR/)
  assert.match(res.stderr, /cannot read cookie jar/)
  assert.ok(!res.stderr.includes(LEGACY_DEFAULT), '不得回退或提及旧硬编码路径')
  assert.doesNotMatch(res.stderr, /CLI argument/)
})

test('同时给 env 与 CLI 第二参数（都指向不同不存在路径）：只报 CLI 路径，不提 env 路径', (t) => {
  const dir = makeTempDir(t)
  const envPath = join(dir, 'env-loses.jar')
  const cliPath = join(dir, 'cli-wins.jar')
  const res = runProbe(['127.0.0.1:43128', cliPath], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /CLI argument/)
  assert.ok(res.stderr.includes(cliPath), `CLI 优先，错误应点名 CLI 路径：${res.stderr}`)
  assert.ok(!res.stderr.includes(envPath), '选择了 CLI 时不得提及 env 路径')
  assert.doesNotMatch(res.stderr, /POCKET_COOKIE_JAR/)
  assert.ok(!res.stderr.includes(LEGACY_DEFAULT))
})

test('env 指向存在且格式有效的 jar，而 CLI 第二参数不存在：仍按 CLI 路径报错，不读取也不泄露 env jar', (t) => {
  const dir = makeTempDir(t)
  const envPath = join(dir, 'valid-env.jar')
  const cliPath = join(dir, 'cli-missing.jar')
  const sentinel = `cookie-${randomUUID()}`
  writeFileSync(envPath, ['# Netscape HTTP Cookie File', `.example.test\tTRUE\t/\tFALSE\t0\tpocket_session\t${sentinel}`, ''].join('\n'), 'utf8')
  const res = runProbe(['127.0.0.1:43128', cliPath], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined, 'CLI 路径优先且不存在，必须直接退出而不是改用 env 去连 CDP')
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /CLI argument/)
  assert.ok(res.stderr.includes(cliPath))
  assert.ok(!res.stderr.includes(envPath), '不得提及被 CLI 压过的 env 路径')
  assert.ok(!res.stderr.includes(sentinel), '不得打印 env jar 里的 cookie 值')
  assert.ok(!res.stdout.includes(sentinel))
})

test('jar 无有效 Netscape 行：明确格式错误并退出，错误与输出都不含文件内容或哨兵值', (t) => {
  const dir = makeTempDir(t)
  const jarPath = join(dir, 'malformed.jar')
  const sentinel = `cookie-${randomUUID()}`
  writeFileSync(jarPath, [
    '# Netscape HTTP Cookie File',
    `# ${sentinel} in a comment`,
    `not-a-cookie-line ${sentinel}`,
    `only\tsix\tfields\t${sentinel}\tFALSE\t0`,
    `\tTRUE\t/\tFALSE\t0\t\t${sentinel}`,
    '',
  ].join('\n'), 'utf8')
  const res = runProbe(['127.0.0.1:43128', jarPath])
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.signal, null)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /no valid Netscape cookie line/)
  assert.ok(res.stderr.includes(jarPath))
  assert.ok(!res.stderr.includes(sentinel), '失败路径不得回显 jar 内容')
  assert.ok(!res.stdout.includes(sentinel))
  assert.ok(!res.stderr.includes(LEGACY_DEFAULT))
})

test('静态断言：工具不再硬编码 jar 路径，路径只来自 CLI 第二参数或 POCKET_COOKIE_JAR', () => {
  assert.ok(!SOURCE.includes(LEGACY_DEFAULT), '工具源码不得含旧硬编码路径')
  assert.doesNotMatch(SOURCE, /pk_cookies\.txt/i, '工具源码不得再出现旧 jar 文件名')
  assert.doesNotMatch(SOURCE, /readFileSync\(\s*['"`]/, 'readFileSync 只能接调用方给的路径变量，不得接字面量')
  assert.match(SOURCE, /process\.env\.POCKET_COOKIE_JAR/)
  assert.match(SOURCE, /process\.argv\[3\]/)
  assert.ok(SOURCE.includes('node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>'))
  assert.ok(SOURCE.includes('POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]'))
  assert.match(SOURCE, /CLI second positional argument wins over POCKET_COOKIE_JAR/)
  assert.match(SOURCE, /contents are never printed/)
})

test('静态断言：所有输出语句都不引用 cookie 名称或值', () => {
  const outputLines = SOURCE.split('\n').filter((line) => /\b(?:console\.\w+|fs\.writeSync)\s*\(/.test(line))
  assert.ok(outputLines.length > 0, '工具应有输出语句，扫描面不能为空')
  for (const line of outputLines) {
    assert.doesNotMatch(line, /\bcValue\b|\bcName\b/, `输出语句不得带 cookie 名称或值：${line}`)
  }
})

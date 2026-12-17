// 取样件（tools/dsh-restart-sample.ps1）夹具测试：11 例锁四档判定、T0 切片方向、
// 窗口完整性、日志缺失出口、DSH_HOME 解析链与「脚本本体不含重启动作」。夹具行与
// lib/file-log.js 的落地形态同形：一行一个 {"t","level","message"}，t 定宽 24 字符。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../tools/dsh-restart-sample.ps1', import.meta.url))
const WINDOWS = process.platform === 'win32'
const ANCHOR = '2026-12-17T06:00:00.000Z'
const NOW_FULL = '2026-12-17T07:30:00.000Z'
const READY = 'Pocket bridge ready on 0.0.0.0:43127 (pairing page: /pair)'
const line = (t, message, level = 'info') => ({ t, level, message })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'pocket-sample-'))
  const log = join(dir, 'pocket.log')
  return {
    dir, log,
    write: (lines) => writeFileSync(log, lines.map((l) => JSON.stringify(l) + '\n').join('')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function run(args, env = process.env) {
  const res = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
    { encoding: 'utf8', timeout: 120000, windowsHide: true, env })
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

function runJson(args, env) {
  const res = run([...args, '-Json'], env)
  let json
  try {
    json = JSON.parse(res.stdout)
  } catch {
    throw new Error(`no JSON on stdout (status ${res.status}): ${res.stdout} ${res.stderr}`)
  }
  return { ...res, json }
}

const windowsOnly = (t) => {
  if (WINDOWS) return true
  t.skip('powershell.exe is Windows-only')
  return false
}

test('C1 前置 401 落在 T0 之前：不计入窗口，PASS', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T05:50:00.000Z', 'harness answered 401 (pre)'), line('2026-12-17T05:55:00.000Z', 'harness answered 401 (pre)'),
      line('2026-12-17T05:59:59.000Z', 'harness answered 401 (pre)'), line('2026-12-17T06:05:00.000Z', READY),
      line('2026-12-17T06:10:00.000Z', 'info one'), line('2026-12-17T06:20:00.000Z', 'info two'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 0); assert.equal(json.verdict, 'PASS')
    assert.equal(json.count401, 0, 'the three 401 lines sit before T0 and must not be counted')
    assert.equal(json.windowLines, 3)
  } finally { f.cleanup() }
})

test('C2 窗口内两条 401：FAIL exit 1', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T06:05:00.000Z', READY), line('2026-12-17T06:10:00.000Z', 'harness answered 401 (session-a)'),
      line('2026-12-17T06:20:00.000Z', 'harness answered 401 (session-b)'), line('2026-12-17T06:25:00.000Z', 'info one'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 1); assert.equal(json.verdict, 'FAIL')
    assert.equal(json.reason, 'counts-nonzero'); assert.equal(json.count401, 2)
  } finally { f.cleanup() }
})

test('C3 窗口内一条 mux downlink lost：FAIL exit 1', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T06:05:00.000Z', READY), line('2026-12-17T06:30:00.000Z', 'mux downlink lost: uplink answered nothing'),
      line('2026-12-17T06:35:00.000Z', 'info one'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 1); assert.equal(json.verdict, 'FAIL')
    assert.equal(json.count401, 0); assert.equal(json.muxLost, 1)
  } finally { f.cleanup() }
})

test('C4 窗口未满：PENDING exit 2，已过多少分钟照着报', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T06:05:00.000Z', READY), line('2026-12-17T06:10:00.000Z', 'info one'),
      line('2026-12-17T06:20:00.000Z', 'info two'), line('2026-12-17T06:25:00.000Z', 'info three'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', '2026-12-17T06:30:00.000Z'])
    assert.equal(status, 2); assert.equal(json.verdict, 'PENDING')
    assert.equal(json.reason, 'window-incomplete'); assert.equal(json.windowFull, false)
    assert.equal(json.elapsedMin, 30)
  } finally { f.cleanup() }
})

test('C5 窗口内零行：NO-TRAFFIC exit 3，首末行留白为 null', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T05:00:00.000Z', 'info ancient'), line('2026-12-17T05:20:00.000Z', 'info older'),
      line('2026-12-17T05:59:00.000Z', 'info old'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 3); assert.equal(json.verdict, 'NO-TRAFFIC')
    assert.equal(json.reason, 'no-window-lines'); assert.equal(json.windowLines, 0)
    assert.equal(json.windowFirstT, null); assert.equal(json.windowLastT, null)
  } finally { f.cleanup() }
})

test('C6 窗口内有行但桥没起来：0/0 不得冒充 PASS', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T06:02:00.000Z', 'info one'), line('2026-12-17T06:10:00.000Z', 'info two'),
      line('2026-12-17T06:20:00.000Z', 'info three'),
    ])
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 3); assert.equal(json.verdict, 'NO-TRAFFIC')
    assert.equal(json.reason, 'no-bridge-ready'); assert.equal(json.bridgeReady, 0)
    assert.equal(json.windowLines, 3)
  } finally { f.cleanup() }
})

test('C7 满窗 0/0 且有桥活动：PASS；-OutFile 与 stdout 同对象且无 BOM', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write([
      line('2026-12-17T06:05:00.000Z', READY), line('2026-12-17T06:10:00.000Z', 'info one'),
      line('2026-12-17T06:20:00.000Z', 'info two'), line('2026-12-17T06:25:00.000Z', 'info three'),
    ])
    const outFile = join(f.dir, 'out.json')
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL, '-OutFile', outFile])
    assert.equal(status, 0); assert.equal(json.verdict, 'PASS')
    assert.equal(json.count401, 0); assert.equal(json.muxLost, 0)
    const bytes = readFileSync(outFile)
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'the JSON file must carry no BOM')
    assert.equal(bytes[bytes.length - 1], 0x0a, 'one trailing newline')
    assert.deepEqual(JSON.parse(bytes.toString('utf8')), json, '-OutFile is the same object as stdout')
  } finally { f.cleanup() }
})

test('C8 日志文件不存在：exit 4 log-missing，JSON 没有 verdict 键', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    const { status, json } = runJson(['-LogPath', join(f.dir, 'nope.log'), '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 4); assert.equal(json.reason, 'log-missing'); assert.equal(json.exitCode, 4)
    assert.ok(!Object.prototype.hasOwnProperty.call(json, 'verdict'), 'a missing log is not a verdict')
    assert.equal(Object.keys(json).length, 27)
  } finally { f.cleanup() }
})

test('C9 无 t 字段的行：披露 unparsableLines，判定仍走覆盖度门', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    f.write(Array.from({ length: 5 }, () => ({ level: 'info', message: 'x' })))
    const { status, json } = runJson(['-LogPath', f.log, '-Anchor', ANCHOR, '-Now', NOW_FULL])
    assert.equal(status, 3); assert.equal(json.verdict, 'NO-TRAFFIC')
    assert.equal(json.unparsableLines, 5); assert.equal(json.windowLines, 0)
  } finally { f.cleanup() }
})

test('C10 脚本本体：文件形态与重启动作闭集零命中', () => {
  const bytes = readFileSync(SCRIPT)
  const src = bytes.toString('utf8')
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], '5.1 reads a BOM-less UTF-8 script as ANSI')
  assert.equal(src.includes('\r'), false, 'line endings stay LF-only')
  for (const verb of ['Stop-Process', 'Unregister-ScheduledTask', 'Register-ScheduledTask', 'schtasks', 'taskkill']) {
    assert.equal(src.includes(verb), false, `the sampler must not restart anything: ${verb}`)
  }
})

test('C11 只给 DSH_HOME：解析链走 env，拼出 pocket/logs/pocket.log', (t) => {
  if (!windowsOnly(t)) return
  const f = fixture()
  try {
    const { status, json } = runJson(['-Anchor', ANCHOR, '-Now', NOW_FULL], { ...process.env, DSH_HOME: f.dir })
    assert.equal(status, 4); assert.equal(json.reason, 'log-missing')
    assert.equal(json.logPathSource, 'env')
    assert.ok(json.logPath.replaceAll('\\', '/').endsWith('pocket/logs/pocket.log'), json.logPath)
  } finally { f.cleanup() }
})

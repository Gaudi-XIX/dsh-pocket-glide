// 远程重启宿主（0.4.34）：手机主页头部电源钮调脚本——桥只负责「武装」圈外的
// 一次性计划任务（tools/dsh-restart-now.ps1 → DSH-ReviveOnce），杀/拉/推送
// 全是 revive 脚本现成的活；宿主进程树在同一 Job Object 里，从圈内既杀不死也
// 拉不起，这是按钮只能当「遥控器」的物理原因。端点 POST /api/host/restart 的
// 权限边界＝配对漏斗（同源＋在册手机会话，与 /api/opened-at 同门）。契约：
// 未配对 401；跨站 403；有会话推进 409 带名单且绝不武装；空闲 200 armed；
// 武装失败 502 带原因。有会话推进时 force=true 走强制结束路径（用户
// 2026-10-15 REQ5②③）：先 session.cancel 全部 busy 会话，全成功才武装；
// 部分 cancel 失败 502 不武装。2026-10-12 的「无强制口子」裁定由本条覆盖。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { execFileSync } from 'node:child_process'
import { startBridge, httpFetch } from './helpers.js'

const JSON_HEADERS = { 'content-type': 'application/json' }

test('the phone home document carries the header button and the confirm card says the ugly truths', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/', { headers: { cookie } })
    assert.equal(res.status, 200)
    const html = await res.text()
    assert.match(html, /id="hostRestart" class="head-icon"/, 'the power button sits in the home header')
    assert.match(html, /id="hostCard" class="host-card"/)
    assert.match(html, /id="hostGo" type="button" class="is-danger"/)
    // REQ5②③: 页面结构带强制结束按钮（默认 hidden）、转圈中间态（.host-spin）、
    // busy 名单改 <ul> 每名一行——这些都在壳 JS /app.js 里不在 HTML，但按钮和
    // 文案地标在 HTML 中，它们缺席说明结构没补上。
    assert.match(html, /id="hostForce" type="button" class="host-force"/, 'the force-stop button is in the confirm card')
    assert.match(html, /强制结束这些会话并重启/, 'the force button carries its own label')
    // 用户 2026-10-12 定的丑话，2026-10-17 追加「一行一行」的排法（原三条长句拆成
    // 八个 <li>，一条一个事实），要点必须写全，让用户自适应：
    assert.match(html, /所有会话中断/)
    assert.match(html, /唯一回执是微信推送/)
    assert.match(html, /任意回复/)
    assert.match(html, /隧道默认关着/)
    assert.match(html, /<li>点确认后约 8 秒，桌面端整体关闭。<\/li>/, 'each truth is its own line')
    // 页面 JS 在外链 /app.js（壳资产）里：退出调用要在那里验，不在文档里。
    const appJs = await httpFetch(t.base + '/app.js', { headers: { cookie } })
    assert.equal(appJs.status, 200)
    const app = await appJs.text()
    assert.match(app, /location\.replace\('\/bye'\)/, 'a confirmed restart exits the page to the goodbye')
    // 2026-10-18 用户追加：转圈圈直接在按钮上改 UI（btn 挂 .host-spin），不在下方新打一行。
    assert.match(app, /hostBusyRefuse\+'<ul>'/, 'the busy list is one line per session')
    assert.match(app, /btn\.innerHTML='<span class="host-spin"/, 'the restarting state is a spinner directly on the button')
    assert.match(app, /L\.hostRestarting/, 'the spinner still carries its accessible label')
    assert.match(app, /confirmHostRestart\(true\)/, 'the force button routes to the forced path')
  } finally { await t.stop() }
})

test('the english document carries the same bones', async () => {
  const t = await startBridge({ harness: 'fake', bridgeOptions: { locale: 'en' } })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/', { headers: { cookie } })
    const html = await res.text()
    assert.match(html, /aria-label="Restart host"/)
    assert.match(html, /the only receipt is the WeChat push/i)
  } finally { await t.stop() }
})

test('the goodbye page answers on /bye and the service worker lets it through', async () => {
  const t = await startBridge({ harness: 'fake' })
  try {
    const bye = await httpFetch(t.base + '/bye')
    assert.equal(bye.status, 200)
    const body = await bye.text()
    assert.match(body, /Curiouser and curiouser!/, 'the goodbye page uses the shared brand quote')
    assert.match(body, /正在重启/, 'the goodbye page title is the unified restarting heading')
    assert.match(body, /宿主重启成功后将推送消息。/, 'the goodbye page states the push notice')
    assert.match(body, /<b>任意回复<\/b>获得本轮公网地址。/, 'the goodbye page still points at the reply-for-address path')
    assert.doesNotMatch(body, /<br>/, 'the hints are separate lines, not one <br>-stacked paragraph')
    assert.doesNotMatch(body, /<script/, 'a page shown while the host dies must carry no script')
    const sw = await httpFetch(t.base + '/sw.js')
    // `bot` joined BYPASS with the Bot page (2026-10-24) — same reason `/bye`
    // is there: a navigation the worker answers with the cached shell would
    // never reach the route.
    assert.match(await sw.text(), /consent\|bye\|bot\)/, 'the SW must not hijack /bye or /bot back into the cached shell')
  } finally { await t.stop() }
})

test('unpaired restart is refused and nothing is armed', async () => {
  const armed = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => (pathname === '/api/session/list' ? { ok: true, value: { items: [] } } : undefined),
    },
    bridgeOptions: { hostRestartInvoker: async () => { armed.push(1) } },
  })
  try {
    const res = await httpFetch(t.base + '/api/host/restart', { method: 'POST', headers: { ...JSON_HEADERS, origin: t.base }, body: '{}' })
    assert.equal(res.status, 401)
    assert.equal(armed.length, 0)
  } finally { await t.stop() }
})

test('cross-site restart is refused at the same gate as every other POST', async () => {
  const armed = []
  const t = await startBridge({
    harness: 'fake',
    bridgeOptions: { hostRestartInvoker: async () => { armed.push(1) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: 'https://evil.example' },
      body: '{}',
    })
    assert.equal(res.status, 403)
    assert.equal(armed.length, 0)
  } finally { await t.stop() }
})

test('busy sessions refuse with the list and never arm', async () => {
  const armed = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => (pathname === '/api/session/list'
        ? { ok: true, value: { items: [{ sessionId: 's-run', running: true }, { sessionId: 's-idle', running: false }] } }
        : undefined),
    },
    bridgeOptions: { hostRestartInvoker: async () => { armed.push(1) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: t.base },
      body: '{}',
    })
    assert.equal(res.status, 409)
    const j = await res.json()
    assert.equal(j.ok, false)
    assert.deepEqual(j.busy.map((b) => b.sessionId), ['s-run'])
    assert.equal(armed.length, 0, 'a refused restart must not even start arming')
  } finally { await t.stop() }
})

test('idle sessions arm the restart script and answer with the fire delay', async () => {
  const scripts = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => (pathname === '/api/session/list' ? { ok: true, value: { items: [] } } : undefined),
    },
    bridgeOptions: { hostRestartInvoker: async (script) => { scripts.push(script) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: t.base },
      body: '{}',
    })
    assert.equal(res.status, 200)
    const j = await res.json()
    assert.equal(j.ok, true)
    assert.equal(j.delaySec, 8)
    const expectedScript = fileURLToPath(new URL('../tools/dsh-restart-now.ps1', import.meta.url))
    assert.deepEqual(scripts, [expectedScript],
      'the button calls the packaged script — no second restart mechanism')
  } finally { await t.stop() }
})

test('a failed arming answers 502 with a fixed sentence, and the reason stays in the desktop log', async () => {
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => (pathname === '/api/session/list' ? { ok: true, value: { items: [] } } : undefined),
    },
    bridgeOptions: {
      hostRestartInvoker: async () => { throw new Error('schtasks refused') },
    },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: t.base },
      body: '{}',
    })
    assert.equal(res.status, 502)
    const j = await res.json()
    // The phone is an untrusted endpoint, so the body carries a fixed sentence:
    // the invoker's raw failure can quote powershell output or a spawn ENOENT
    // path (lib/bridge.js:4925-4930). Asserting the absence is the point — a
    // positive match alone would pass again the day the detail leaks back.
    assert.match(j.error, /could not arm the restart/)
    assert.doesNotMatch(j.error, /schtasks refused/, 'the raw invoker failure must not ride the response body')
    assert.match(t.logs.map(({ message }) => message).join('\n'), /schtasks refused/,
      'the detail belongs to the desktop log line, and only there')
  } finally { await t.stop() }
})

test('force=true cancels every busy session then arms the restart', async () => {
  const armed = []
  const cancelled = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname, args) => {
        if (pathname === '/api/session/list')
          return { ok: true, value: { items: [{ sessionId: 's-run', running: true }, { sessionId: 's-idle', running: false }] } }
        if (pathname === '/api/session/cancel') {
          cancelled.push(args?.request?.sessionId)
          return { ok: true, value: { cancelled: true } }
        }
        return undefined
      },
    },
    bridgeOptions: { hostRestartInvoker: async () => { armed.push(1) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: t.base },
      body: JSON.stringify({ force: true }),
    })
    assert.equal(res.status, 200)
    const j = await res.json()
    assert.equal(j.ok, true)
    assert.deepEqual(cancelled, ['s-run'], 'only the running session is cancelled')
    assert.equal(armed.length, 1, 'restart is armed after all cancels succeed')
  } finally { await t.stop() }
})

test('force=true proceeds with restart even if session cancel fails or subagent is busy', async () => {
  const armed = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: {
      respond: (pathname) => {
        if (pathname === '/api/session/list')
          return { ok: true, value: { items: [{ sessionId: 's-run', running: true }] } }
        if (pathname === '/api/session/cancel')
          return { ok: false, error: { message: 'session is wedged' } }
        return undefined
      },
    },
    bridgeOptions: { hostRestartInvoker: async () => { armed.push(1) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie, origin: t.base },
      body: JSON.stringify({ force: true }),
    })
    assert.equal(res.status, 200)
    const j = await res.json()
    assert.equal(j.ok, true)
    assert.equal(armed.length, 1, 'force restart arms even when cancel is refused or agent is busy')
  } finally { await t.stop() }
})
// ── 脚本解耦（2026-11-19）：宿主 exe 与桥端口不再写死在 revive 里 ──────────────
// 桥在 arming 时刻（宿主必然活着）把 process.execPath 与真端口交给武装脚本，
// 武装脚本原样转发给计划任务里的 revive；人工直跑时两级都取不到才现场枚举。
// 下面六例守这条链的每一跳，外加「脚本必须进包」「源码里没有本机死编码」两条负向门。
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const REVIVE_PS1 = fileURLToPath(new URL('../tools/dsh-revive.ps1', import.meta.url))
const RESTART_NOW_PS1 = fileURLToPath(new URL('../tools/dsh-restart-now.ps1', import.meta.url))
const SESSION_LIST_HOOK_PS1 = fileURLToPath(new URL('../tools/dsh-session-list-window-patch/register-upgrade-hook.ps1', import.meta.url))
const idleHarness = {
  respond: (pathname) => (pathname === '/api/session/list' ? { ok: true, value: { items: [] } } : undefined),
}

// powershell.exe 5.1 的 stdout 按系统 ANSI(GBK) 落字节，node 按 utf8 解会成乱码，
// 中文断言就永远对不上。用 GBK 解回来（Node 自带 full-icu 的 TextDecoder 支持）。
function runPs(script, args) {
  const buf = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
    cwd: REPO_ROOT, encoding: 'buffer', timeout: 60000, windowsHide: true,
  })
  return new TextDecoder('gbk').decode(buf)
}

test('arming hands the invoker the host exe and the real bridge port, not just a script path', async () => {
  const calls = []
  const t = await startBridge({
    harness: 'fake',
    harnessOptions: idleHarness,
    bridgeOptions: { hostRestartInvoker: async (script, args) => { calls.push({ script, args }) } },
  })
  try {
    const cookie = await t.pairMobile()
    const res = await httpFetch(t.base + '/api/host/restart', {
      method: 'POST', headers: { ...JSON_HEADERS, cookie, origin: t.base }, body: '{}',
    })
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].script, RESTART_NOW_PS1)
    assert.deepEqual(calls[0].args, ['-HostExePath', process.execPath, '-BridgePort', String(new URL(t.base).port)],
      'the two values the executor cannot ask for later ride the command line')
  } finally { await t.stop() }
})

test('the arming script forwards both values into the scheduled task argument line', (t) => {
  if (process.platform !== 'win32') return t.skip('Task Scheduler arming is Windows-only')
  const out = runPs(RESTART_NOW_PS1, ['-DryRun', '-HostExePath', 'C:\\tmp\\a b.exe', '-BridgePort', '43210', '-PostKillScript', 'C:\\tmp\\hook.ps1'])
  assert.match(out, /-HostExePath "C:\\tmp\\a b\.exe"/, 'a path with spaces stays quoted through the task argument line')
  assert.match(out, /-BridgePort 43210/)
  assert.match(out, /dsh-revive\.ps1/, 'it still arms the one revive script')
  assert.match(out, /-TaskName "DSH-ReviveOnce-\d{14}"/, 'the timestamped task name rides the argument line')
  assert.match(out, /-PostKillScript "C:\\tmp\\hook\.ps1"/, 'the PostKill hook script is forwarded into the task argument line')
})

test('the PostKill hook gate sits outside any closing branch (AST guard on revive)', (t) => {
  if (process.platform !== 'win32') return t.skip('revive is Windows-only')
  const psProbe = `$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${REVIVE_PS1}', [ref]$tokens, [ref]$errs)
$ifs = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.IfStatementAst] }, $true)
$gates = @($ifs | Where-Object { $_.Clauses.Count -ge 1 -and $_.Clauses[0].Item1.Extent.Text -match 'Rehearse' -and $_.Clauses[0].Item1.Extent.Text -match 'PostKillScript' })
Write-Output "GATES=$($gates.Count)"
if ($gates.Count -ge 1) {
  $ancestorIfs = 0
  $node = $gates[0].Parent
  while ($node) {
    if ($node -is [System.Management.Automation.Language.IfStatementAst]) { $ancestorIfs++ }
    $node = $node.Parent
  }
  Write-Output "GATE_IF_ANCESTORS=$ancestorIfs"
} else {
  Write-Output "GATE_IF_ANCESTORS=NA"
}
Write-Output "PARSE_ERRORS=$($errs.Count)"`
  const buf = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psProbe], {
    encoding: 'buffer', timeout: 60000, windowsHide: true,
  })
  const out = new TextDecoder('gbk').decode(buf)
  assert.match(out, /GATES=1\b/, `exactly one PostKill hook gate: ${out}`)
  assert.match(out, /GATE_IF_ANCESTORS=0\b/, `the hook gate must sit outside any enclosing if branch: ${out}`)
  assert.match(out, /PARSE_ERRORS=0\b/, `the revive script must parse cleanly: ${out}`)
})

// 2026-12-30 回归（0.4.66 cd010b70）：嵌套 postkill 钩子丢了 UTF-8 BOM，旧断言只扫 tools/ 顶层，
// 子目录里的脚本逃过检查。递归扫 tools/**/*.ps1，并显式钉「嵌套钩子在扫描集里」。
test('every shipped powershell script keeps its utf-8 BOM', () => {
  const toolsDir = fileURLToPath(new URL('../tools', import.meta.url))
  const ps1 = readdirSync(toolsDir, { recursive: true })
    .filter((name) => name.toLowerCase().endsWith('.ps1'))
    .map((name) => join(toolsDir, name))
  const shipped = ps1.map((file) => relative(toolsDir, file))
  assert.ok(shipped.includes(join('dsh-session-list-window-patch', 'register-upgrade-hook.ps1')),
    `the nested postkill hook must be in the scanned set: ${shipped.join(', ')}`)
  assert.ok(ps1.length >= 5, `tools/ ships at least five .ps1 scripts: ${shipped.join(', ')}`)
  for (const file of ps1) {
    const name = relative(toolsDir, file)
    const head = readFileSync(file).subarray(0, 3)
    assert.deepEqual([...head], [0xef, 0xbb, 0xbf], `${name} must keep its UTF-8 BOM (PowerShell 5.1 reads code pages without it)`)
  }
})

// 上一条只管 BOM 字节，这条守「丢了 BOM 时 PS 5.1 Parser 必红」：无 BOM 时 5.1 按 ANSI/GBK 解 UTF-8，
// line 7 报 UnexpectedToken、line 77 报字符串缺终止符，postkill 只记最后 3 行、真因被吞（exit=1）。
// 解析 0 错误＝BOM 与语法双保险，BOM 一丢这条就红。
test('the postkill session-list hook parses with zero errors under Windows PowerShell 5.1', (t) => {
  if (process.platform !== 'win32') return t.skip('powershell.exe 5.1 exists only on Windows')
  const psProbe = `$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${SESSION_LIST_HOOK_PS1}', [ref]$tokens, [ref]$errs)
Write-Output "PARSE_ERRORS=$($errs.Count)"
foreach ($e in $errs) { Write-Output ("ERR@" + $e.Extent.StartLineNumber + ":" + $e.ErrorId) }`
  const buf = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psProbe], {
    encoding: 'buffer', timeout: 60000, windowsHide: true,
  })
  const out = new TextDecoder('gbk').decode(buf)
  assert.match(out, /PARSE_ERRORS=0\b/, `the postkill hook must parse with zero errors (BOM regression): ${out}`)
})

test('revive -DryRun recognises the host by exe path even when the process name differs', (t) => {
  if (process.platform !== 'win32') return t.skip('revive is Windows-only')
  const out = runPs(REVIVE_PS1, ['-DryRun', '-HostExePath', process.execPath])
  const m = out.match(/按宿主 exe 路径识别到的进程数：(\d+)/)
  assert.ok(m, `the dry-run reports how many processes match the host exe path: ${out}`)
  assert.ok(Number(m[1]) >= 1, `the running node process itself matches its own exe path: ${out}`)
})

test('revive -DryRun prefers the parameters it was handed and says where they came from', (t) => {
  if (process.platform !== 'win32') return t.skip('revive is Windows-only')
  const out = runPs(REVIVE_PS1, ['-DryRun', '-HostExePath', 'C:\\tmp\\a b.exe', '-BridgePort', '43210'])
  assert.match(out, /宿主 exe：C:\\tmp\\a b\.exe（来源：-HostExePath 参数）/)
  assert.match(out, /桥端口：43210（来源：-BridgePort 参数）/)
  assert.match(out, /不会关任何进程、不会注册任务、不会推送/)
})

test('revive -DryRun without -HostExePath resolves the exe from the running host', (t) => {
  if (process.platform !== 'win32') return t.skip('revive is Windows-only')
  const out = runPs(REVIVE_PS1, ['-DryRun'])
  const m = out.match(/宿主 exe：(.*)（来源：(运行时识别（.*? 进程）|未识别)）/)
  assert.ok(m, `the exe line reports its source: ${out}`)
  if (m[2] !== '未识别') {
    assert.ok(existsSync(m[1]), 'a resolved exe must exist on disk')
    const live = new TextDecoder('gbk').decode(execFileSync('powershell.exe',
      ['-NoProfile', '-Command', "Get-Process -Name 'DeepSeek Harness' | Select-Object -First 1 -ExpandProperty Path"],
      { encoding: 'buffer', windowsHide: true })).trim()
    assert.equal(m[1], live, 'it is the host that is actually running, not a remembered install path')
  }
})

test('revive -DryRun without -BridgePort falls back to recognising the bridge at runtime', (t) => {
  if (process.platform !== 'win32') return t.skip('revive is Windows-only')
  const out = runPs(REVIVE_PS1, ['-DryRun'])
  assert.match(out, /来源：运行时枚举（\/sw\.js 认桥）/, 'no port is invented; the bridge is recognised by its own route')
})

test('the revive script ships in the package and carries no machine-specific literals', () => {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
  assert.ok(pkg.files.includes('tools'), 'tools/ is published')
  assert.ok(!pkg.files.includes('!tools/dsh-revive.ps1'), 'the executor must not be excluded from the tarball')
  assert.ok(existsSync(REVIVE_PS1))
  const src = readFileSync(REVIVE_PS1, 'utf8')
  assert.doesNotMatch(src, /(?:^|[^A-Za-z])[A-Za-z]:[\\/]/, 'the install directory belongs to the caller, not the script')
  assert.ok(!src.includes('19387'), 'the GUI port is allocated by the host; there is no constant to pin')
  assert.ok(!src.includes('43127'), 'the bridge port comes from the bridge')
})
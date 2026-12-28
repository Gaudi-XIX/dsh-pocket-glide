// Drive a local headless-Edge CDP session as a paired phone and measure entry latency.
//
// Usage:
//   node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>
//   POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]
//
// host is optional and defaults to 127.0.0.1:43128. The cookie jar path is required:
// the second positional argument wins over the POCKET_COOKIE_JAR environment variable,
// and blank values count as not provided. The jar must be a Netscape cookie jar file;
// its path comes only from the caller and its contents are never printed.
import fs from 'node:fs'

const USAGE = [
  'Usage:',
  '  node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>',
  '  POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]',
  '',
  'host is optional and defaults to 127.0.0.1:43128. The cookie jar path is required:',
  'the CLI second positional argument wins over POCKET_COOKIE_JAR. The jar must be in',
  'Netscape cookie jar format; its contents are never printed.',
].join('\n')

function exitWithError(message, code = 2) {
  fs.writeSync(2, message.endsWith('\n') ? message : message + '\n')
  process.exit(code)
}

const cliJar = (process.argv[3] || '').trim()
const envJar = (process.env.POCKET_COOKIE_JAR || '').trim()
if (!cliJar && !envJar) {
  exitWithError(USAGE + '\nerror: missing cookie jar path; pass it as the second positional argument or set POCKET_COOKIE_JAR.')
}
const jarPath = cliJar || envJar
const jarSource = cliJar ? 'CLI argument' : 'environment variable POCKET_COOKIE_JAR'

let rawJar
try {
  rawJar = fs.readFileSync(jarPath, 'utf8').replace(/\r/g, '')
} catch (err) {
  exitWithError(`error: cannot read cookie jar from ${jarSource} at "${jarPath}": ${err.code || err.message}`)
}
const cookieLine = rawJar.split('\n').find((line) => {
  if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) return false
  const cols = line.split('\t')
  return cols.length >= 7 && cols[0].length > 0 && cols[5].length > 0
})
if (!cookieLine) {
  exitWithError(`error: cookie jar from ${jarSource} at "${jarPath}" has no valid Netscape cookie line (need at least 7 tab-separated fields with a cookie name); contents are not shown.`)
}
const parts = cookieLine.split('\t')
const cName = parts[5], cValue = parts[6]

const CDP = 'http://127.0.0.1:9224'
const HOST = process.argv[2] || '127.0.0.1:43128'
const isLocal = HOST.startsWith('127.0.0.1')
const URL = (isLocal ? 'http://' : 'https://') + HOST
const DOMAIN = HOST.split(':')[0]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.reqs = []
    this.ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.method === 'Network.requestWillBeSent') {
        const q = m.params.request
        this.reqs.push({ t: Date.now(), url: q.url, method: q.method, post: (q.postData || '').slice(0, 1200) })
      }
      const q = this.pending.get(m.id); if (q) { this.pending.delete(m.id); q(m) }
    }
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej }) }
  cmd(m, p = {}) { const i = ++this.id; return new Promise((res) => { this.pending.set(i, res); this.ws.send(JSON.stringify({ id: i, method: m, params: p })) }) }
  async eval(x) { const r = await this.cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); return r?.result?.result?.value }
}

const tab = await (await fetch(CDP + '/json/new?about:blank', { method: 'PUT' })).json()
const c = new Cdp(tab.webSocketDebuggerUrl)
await c.open()
await c.cmd('Page.enable'); await c.cmd('Runtime.enable'); await c.cmd('Network.enable')
await c.cmd('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true })
await c.cmd('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 12; NOH-AN00) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36 MicroMessenger/8.0.49' })
await c.cmd('Network.setCookie', { name: cName, value: cValue, domain: DOMAIN, path: '/', secure: !isLocal, httpOnly: true, sameSite: 'Strict' })
const t0 = Date.now()
await c.cmd('Page.navigate', { url: URL + '/' })
for (let i = 0; i < 50; i += 1) { await sleep(400); if (await c.eval("document.querySelectorAll('#workspaces .task-row').length") > 0) { console.log('list ready t+', Date.now() - t0); break } }

const measure = "JSON.stringify({msgs:document.querySelectorAll('#messages .message').length,gap:(function(){var b=document.getElementById('messages');return b?Math.round(b.scrollHeight-b.clientHeight):-1})(),more:(function(){return [...document.querySelectorAll('#messages button,#messages a')].filter(function(e){return /加载更多/.test(e.textContent)}).length})(),sync:(function(){var o=document.getElementById('syncOverlay');return o&&!o.hidden?'shown':'hidden'})()})"

const histReq = (r) => /history|older|api\/rpc/i.test(r.url) || /session\.history/i.test(r.post)
const sidOf = (r) => {
  const src = r.post + ' ' + r.url
  const m = src.match(/sessionId["'=:\s]+([0-9a-zA-Z-]{10,})/)
  return m ? m[1].slice(0, 20) : '(none)'
}

for (const word of ['知识', '开发', '网关']) {
  c.reqs = []
  const tClick = Date.now()
  const tap = await c.eval(`(function(){var rows=[...document.querySelectorAll('#workspaces .task-row')];for(var i=0;i<rows.length;i++){if(rows[i].textContent.indexOf(${JSON.stringify(word)})>=0){rows[i].click();return i}}return -1})()`)
  let firstMsg = -1, firstFull = -1
  for (let i = 0; i < 26; i += 1) {
    await sleep(500)
    const v = JSON.parse(await c.eval(measure))
    const el = Date.now() - tClick
    if (firstMsg < 0 && v.msgs > 0) firstMsg = el
    if (firstFull < 0 && v.msgs > 0 && v.gap > 0) firstFull = el
    if (firstFull >= 0 && i > 2) break
  }
  const tEnd = Date.now()
  const inWin = c.reqs.filter((r) => histReq(r) && r.t >= tClick && r.t <= (firstFull >= 0 ? tClick + firstFull : tEnd))
  const bySid = {}
  for (const r of inWin) { const k = sidOf(r); bySid[k] = (bySid[k] || 0) + 1 }
  console.log(`OPEN ${word} idx=${tap} firstMsg=${firstMsg}ms firstFull=${firstFull}ms histInWin=${inWin.length}`, JSON.stringify(bySid))
  for (const r of inWin) {
    const m = r.post.match(/"method":"([^"]+)"/)
    console.log(`  +${r.t - tClick}ms ${m ? m[1] : '?'} sid=${sidOf(r)}`)
  }
  await c.eval("(function(){var b=[...document.querySelectorAll('button')].filter(function(x){return /返回|Back/.test(x.textContent)})[0];if(b){b.click();return}history.back()})()")
  for (let i = 0; i < 14; i += 1) { await sleep(300); if (await c.eval("document.querySelectorAll('#workspaces .task-row').length") > 0) break }
}
process.exit(0)

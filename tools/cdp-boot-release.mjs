// CDP 逐帧验收：后台无头 Edge、390×844、微讯 UA、出货壳（renderMobilePage 真产物）。
// 夹具：84 可见行，10 行预载；3 条 fill 任务永不返回（tS.fill 仍有在飞条目、tJobs 挂永不 resolve），
// 另 7 条已补（fillDoneN=7/fillTotal=10）——visibleRowsReady 成立时必须立刻放行收卡。
// 探针从出货页面脚本原样切出：真 tS/tSay/tStat/visibleRowsReady + 真冷启动卡段（gP/gL/gD/ladderRun）+
// 真 .boot-step DOM；只替换网络/RPC 与计时外的存储。严禁 PIN 配对（不连本地桥）。
// 用法：node tools/cdp-boot-release.mjs [--rev <sha>] [--shot] [--expect-hang] [--out <file>]；未给 --out 时 JSON 与 --shot 截图都落系统临时目录 os.tmpdir()/pocket-cdp-boot-out/（不写仓内 tmp/）
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 产物（截图 / probe / JSON）落系统临时目录 os.tmpdir()/pocket-cdp-boot-out/，不再写仓内 tmp/。
const OUT_DIR = path.join(os.tmpdir(), 'pocket-cdp-boot-out')
const outPath = (name) => { fs.mkdirSync(OUT_DIR, { recursive: true }); return path.join(OUT_DIR, name) }
const argv = process.argv.slice(2)
let rev = null, shot = false, expectHang = false, outFile = null
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--rev') { rev = argv[++i] }
  else if (argv[i] === '--shot') shot = true
  else if (argv[i] === '--expect-hang') expectHang = true
  else if (argv[i] === '--out') outFile = argv[++i]
  else throw new Error('unknown argument: ' + argv[i])
}
const LABEL = rev || 'worktree'
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const UA = 'Mozilla/5.0 (Linux; Android 12; NOH-AN00; Build/HUAWEINOH-AN00; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.122 Mobile Safari/537.36 XWEB/1260117 MMWEBSDK/20240501 MMWEBID/1234 MicroMessenger/8.0.50.2700(0x2800325B) UnifiedIPCode/2 Process/toolsmp WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64'
const PORT = 9451 + (rev ? 1 : 0)
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-cdp-boot-'))
const revDir = rev ? fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-cdp-rev-')) : null

async function loadPages() {
  if (!rev) return import(pathToFileURL(path.join(REPO, 'lib', 'pages.js')).href)
  for (const rel of ['lib/pages.js', 'lib/constants.js', 'lib/projections.js']) {
    const r = spawnSync('git', ['show', rev + ':' + rel], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 })
    if (r.status !== 0) throw new Error('git show failed: ' + rel + ' ' + String(r.stderr || ''))
    const dest = path.join(revDir, ...rel.split('/'))
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, r.stdout)
  }
  return import(pathToFileURL(path.join(revDir, 'lib', 'pages.js')).href)
}
function extractFunction(source, name) {
  const at = source.indexOf('function ' + name + '(')
  if (at < 0) throw new Error(name + ' not found in shipped script')
  let d = 0
  for (let i = at; i < source.length; i += 1) {
    if (source[i] === '{') d += 1
    else if (source[i] === '}') { d -= 1; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error('unbalanced ' + name)
}
function buildProbe(pages) {
  const SHIPPED = pages.renderMobilePage({ locale: 'zh', boot: null })
  const js = pages.mobilePageAssets({ locale: 'zh' }).js
  const blocks = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const block = blocks.find((s) => s.indexOf("const bootOv=$('bootOverlay')") >= 0)
  if (!block) throw new Error('boot card slice missing')
  const a = block.indexOf("const bootOv=$('bootOverlay')")
  const b = block.indexOf('if(handoff){applyBootData(boot)', a)
  if (!(a >= 0 && b > a)) throw new Error('boot card anchors missing')
  const card = block.slice(a, b).replace(/const fb=await globalThis\.__fB;[^\n]*\n/, '')
  const tailAt = js.indexOf('const tailCache=new Map()')
  const tailEnd = js.indexOf('const TAIL_BASE_KEY=')
  if (!(tailAt >= 0 && tailEnd > tailAt)) throw new Error('tail gate block missing')
  const tailBlock = js.slice(tailAt, tailEnd)
  const lMatch = js.match(/^const L=(\{.*\});/m)
  if (!lMatch) throw new Error('label table missing')
  const rowStamp = extractFunction(SHIPPED, 'rowStampOf')
  const ladderSrc = pages.ladderScript()
  const probe = [
    '(function(){window.onerror=function(m,s,l,c,e){window.__probeErr=String(m)+" @"+l+":"+c};try{',
    'var $=function(id){return document.getElementById(id)};',
    'var beacons=[];try{Object.defineProperty(navigator,"sendBeacon",{value:function(u,b){try{beacons.push(JSON.parse(String(b)))}catch(e){};return true},configurable:true})}catch(e){}',
    'var ROWS=[];for(var i=0;i<84;i++)ROWS.push({sessionId:"s"+i,updatedAt:1000+i,projections:{asOfSeq:100+i}});',
    'var sessionSummaries=ROWS,noSyncIds=new Set(),connectionMode="lan",TAIL_RETRY_MAX=3,RPC_TIMEOUT_MS=12000;',
    'function qj(){return false}',
    'function titleRowsOnScreen(bot){return bot?[]:sessionSummaries}',
    rowStamp + ';',
    tailBlock,
    'const L=' + lMatch[1] + ';',
    'var bootEl=document.getElementById("bootOverlay");',
    'function activeIdx(){var a=[];[].forEach.call(document.querySelectorAll("#bootOverlay .boot-step"),function(r,i){if(r.classList.contains("is-active"))a.push(i)});return a}',
    'function snap(){var rs=[].slice.call(document.querySelectorAll("#bootOverlay .boot-step"));return {t:Math.round(performance.now()-t0),hidden:bootEl.hidden,active:activeIdx(),rows:rs.map(function(r){var c=r.querySelector(".bsc");return c?c.textContent:""}),rowHidden:rs.map(function(r){return r.hidden||getComputedStyle(r).display==="none"})}}',
    'var t0=performance.now(),frames=[],release=null;',
    'function seedRow(r){var st=rowStampOf(r);tailCache.set(r.sessionId,{text:"m",time:r.updatedAt,pack:[],filled:true,full:st,lmAt:r.updatedAt});tailArmedAt[r.sessionId]=st;tailReadyAt[r.sessionId]=st}',
    'for(var k=0;k<10;k++)seedRow(ROWS[k]);',
    'lr=ROWS.length;tS.list=1;tS.fillTotal=10;tS.fillDoneN=7;tS.fillStarted=true;tS.fillActive=true;for(var f=0;f<3;f++)tS.fill.set("hang"+f,0);',
    'var firstFrame=snap();frames.push(firstFrame);',
    'new MutationObserver(function(){if(bootEl.hidden&&!release){var s=snap();s.release=true;release=s}}).observe(bootEl,{attributes:true,attributeFilter:["hidden"]});',
    'var sampler=setInterval(function(){frames.push(snap())},40);',
    'var rr=0,delays=[160,700,120];',
    'function requestVisibleTails(host){var d=delays[Math.min(rr,delays.length-1)];rr++;return new Promise(function(res){setTimeout(function(){var added=0;for(var i=0;i<ROWS.length;i++){var r=ROWS[i],st=rowStampOf(r),c=tailCache.get(r.sessionId);if(c&&c.full===st)continue;seedRow(r);added++;if(added>=30)break}tSeq++;res()},d)})}',
    'var bootResettle=null,ovFailOut=null,ovPendIds=[];',
    'function applyBootData(){}function startListPoll(){}function showError(){}function ensureLandingRows(){return false}function syncRowClock(){}function refreshUnreadBadges(){}function takeHandoffBoot(){return null}var cachedBoot=null;',
    'window.__POCKET_BOOT__={ws:{items:[]},sess:{items:ROWS,partial:false,pendingIds:[]},team:{bots:[],rooms:[],mainBotIds:[]},stageSummary:{ready:true,syncReady:true,workspaces:1,sessions:84,messages:10,bots:0,botSessions:0,rooms:0}};',
    ladderSrc,
    card,
    'window.__frames=frames;window.__firstFrame=firstFrame;window.__beacons=beacons;window.__state=function(){return {hidden:bootEl.hidden,fillSize:tS.fill.size,fillDone:tS.fillDone,fillDoneN:tS.fillDoneN,fillTotal:tS.fillTotal,ready:tS.ready,readyGate:visibleRowsReady(),tailsDone:tS.tailsDone,listDone:tS.listDone}};',
    'Object.defineProperty(window,"__release",{get:function(){return release}});',
    'setTimeout(function(){bootMark();void ovSettle()},0);',
    'setTimeout(function(){clearInterval(sampler)},3400);',
    '}catch(e){window.__probeErr=String(e&&e.stack||e)}})();',
  ].join('\n')
  if (probe.indexOf('</script') >= 0) throw new Error('probe contains script close tag')
  const stripped = SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')
  const html = stripped.replace('</body></html>', '<script>' + probe + '</script></body></html>')
  if (html === stripped) throw new Error('fixture anchor missing')
  return { html, probe }
}

function waitForTarget() {
  return new Promise((resolve, reject) => {
    let tries = 0
    const poll = async () => {
      tries += 1
      try {
        const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json()
        const page = list.find((t) => t.type === 'page')
        if (page) return resolve(page.webSocketDebuggerUrl)
      } catch {}
      if (tries > 80) return reject(new Error('Edge CDP target not ready'))
      setTimeout(poll, 250)
    }
    poll()
  })
}
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result) } }) }
  send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })) }) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pairs = (text) => { const m = /(\d+)\/(\d+)/.exec(String(text)); return m ? [Number(m[1]), Number(m[2])] : null }
const full = (text) => { const p = pairs(text); return !!p && p[0] === p[1] }

let edge = null, ws = null, cleanupDirs = [PROFILE]
if (revDir) cleanupDirs.push(revDir)
try {
  const pages = await loadPages()
  const { html, probe } = buildProbe(pages)
  try { new Function(probe) } catch (e) { fs.writeFileSync(outPath('cdp-boot-probe-debug.js'), probe); throw new Error('probe syntax: ' + e.message) }
  edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--window-size=390,900', 'about:blank'], { stdio: 'ignore' })
  const wsUrl = await waitForTarget()
  ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
  const cdp = new CDP(ws)
  await cdp.send('Page.enable')
  const frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: UA })
  await cdp.send('Page.setDocumentContent', { frameId, html })
  if (shot) {
    await sleep(480)
    const img = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    fs.writeFileSync(outPath('cdp-boot-release-' + LABEL + '-mid.png'), Buffer.from(img.data, 'base64'))
    await sleep(3200)
  } else {
    await sleep(3700)
  }
  const raw = await cdp.send('Runtime.evaluate', { returnByValue: true, expression: 'JSON.stringify({innerWidth,innerHeight,ua:navigator.userAgent,probeErr:window.__probeErr||null,scripts:document.scripts.length,firstFrame:window.__firstFrame,frames:window.__frames,release:window.__release,state:window.__state&&window.__state(),beacons:window.__beacons})' })
  if (raw.exceptionDetails || !raw.result || typeof raw.result.value !== 'string') {
    console.error('probe evaluate failed', JSON.stringify(raw.exceptionDetails || raw.result || raw).slice(0, 3000))
    throw new Error('probe evaluate failed')
  }
  const data = JSON.parse(raw.result.value)
  data.label = LABEL
  data.rev = rev
  if (!data.firstFrame || !data.state) {
    console.error('PROBE_DIAG', JSON.stringify({ probeErr: data.probeErr, scripts: data.scripts, firstFrame: data.firstFrame, state: data.state, frames: (data.frames || []).length }))
    throw new Error('probe did not produce frames')
  }
  const frames = data.frames || []
  const last = frames[frames.length - 1] || null
  const checks = []
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail) })
  if (expectHang) {
    check('修前夹具卡住：3.7s 后卡仍未收起（hidden=false）', data.state && data.state.hidden === false, JSON.stringify(data.state))
    check('修前夹具卡住：无放行帧（release=null）', data.release === null, JSON.stringify(data.release))
    check('修前就绪门已真（visibleRowsReady=true）却仍停在补齐行（active row 2）', data.state && data.state.readyGate === true && !!last && last.active.indexOf(2) >= 0, JSON.stringify({ state: data.state, last }))
    check('修前补齐行是旧「已补/待补」格式、首帧补齐行 hidden（先三行后跳四行）', /已补/.test((last && last.rows[2]) || '') && data.firstFrame.rowHidden[2] === true, JSON.stringify({ firstHidden: data.firstFrame.rowHidden, lastRows: last && last.rows }))
  } else {
    check('首帧四行固定都在（4 行、无 hidden）', data.firstFrame.rows.length === 4 && data.firstFrame.rowHidden.every((v) => !v), JSON.stringify(data.firstFrame))
    check('首帧四行同格式占位：—/— ×3 + 0/1', JSON.stringify(data.firstFrame.rows) === JSON.stringify(['—/—', '—/—', '—/—', '0/1']), JSON.stringify(data.firstFrame.rows))
    check('逐帧四行都在（无 hidden/display:none）', frames.every((f) => f.rows.length === 4 && f.rowHidden.every((v) => !v)), 'frames=' + frames.length)
    check('同一时刻最多一行 is-active', frames.every((f) => f.active.length <= 1), frames.filter((f) => f.active.length > 1).length + ' violates')
    const lit = frames.map((f) => (f.active.length ? f.active[0] : -1)).filter((i) => i >= 0)
    check('点灯只往前不回跳（0→1）', lit.length > 0 && lit.every((v, i) => i === 0 || v >= lit[i - 1]), JSON.stringify(lit))
    const series = [0, 1, 2, 3].map((idx) => frames.map((f) => pairs(f.rows[idx])).filter(Boolean))
    const mono = series.every((seq) => seq.length > 0 && seq.every((p, i) => i === 0 || (p[0] >= seq[i - 1][0] && p[1] >= seq[i - 1][1])))
    check('四行进度各自只增（分子、分母都不回退）', mono, JSON.stringify(series.map((s) => s.map((p) => p.join('/')))))
    check('行内读数覆盖：清单 84/84、最新内容 10→84、对话内容 7/10→10/10、主页 0/1→1/1', series[0].length > 0 && series[1][0][0] === 10 && series[1][series[1].length - 1][0] === 84 && series[2][0].join('/') === '7/10' && series[2][series[2].length - 1].join('/') === '10/10' && series[3][0].join('/') === '0/1' && series[3][series[3].length - 1].join('/') === '1/1', JSON.stringify([series[0][0], series[1][0], series[1][series[1].length - 1], series[2][0], series[2][series[2].length - 1], series[3][0], series[3][series[3].length - 1]]))
    check('卡不再挂起：3.7s 内 hidden=true 且记到放行帧', data.state && data.state.hidden === true && data.release !== null, 'release=' + JSON.stringify(data.release && { t: data.release.t }))
    check('放行帧进度已满（四行同格式满格，第四行 1/1）', !!data.release && data.release.rows.every(full) && data.release.rows[3] === '1/1', JSON.stringify(data.release && data.release.rows))
    check('放行帧无 is-active（阶梯已 halt）', !!data.release && data.release.active.length === 0, JSON.stringify(data.release && data.release.active))
    check('放行时 fill 仍有 3 条永不返回的在飞任务（真机形状）', data.state && data.state.fillSize === 3 && data.state.fillDone === true && data.state.fillTotal === 10 && data.state.fillDoneN === 10, JSON.stringify(data.state))
    check('放行时 visibleRowsReady=true、tS.ready=1', data.state && data.state.readyGate === true && data.state.ready === 1, JSON.stringify(data.state))
    const rel = (data.beacons || []).find((b) => b && b.tag === 'bootRelease')
    check('bootRelease 诊断上报 trigger=ladder', !!rel && rel.detail && rel.detail.trigger === 'ladder', JSON.stringify(rel || null))
    check('放行后帧保持满格不回退', frames.filter((f) => f.hidden).every((f) => f.rows.every(full)), 'hiddenFrames=' + frames.filter((f) => f.hidden).length)
  }
  const out = { ...data, checks }
  const target = outFile || outPath('cdp-boot-release-' + LABEL + '.json')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify(out, null, 2))
  console.log('CDP boot-release [' + LABEL + '] frames=' + frames.length + ' release=' + (data.release ? data.release.t + 'ms' : 'null') + ' hidden=' + (data.state ? data.state.hidden : '?'))
  for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + (c.ok ? '' : ' :: ' + c.detail))
  console.log('firstFrame ' + JSON.stringify(data.firstFrame))
  console.log('lastFrame  ' + JSON.stringify(last))
  if (data.release) console.log('release    ' + JSON.stringify(data.release))
  console.log('state      ' + JSON.stringify(data.state))
  console.log('beacons    ' + JSON.stringify(data.beacons))
  console.log('rows       ' + JSON.stringify(target))
  if (checks.some((c) => !c.ok)) process.exitCode = 1
} finally {
  try { if (ws) ws.close() } catch {}
  try { if (edge) edge.kill('SIGKILL') } catch {}
  await sleep(150)
  for (const d of cleanupDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
}

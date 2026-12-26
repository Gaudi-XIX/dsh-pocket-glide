// WP-1 pages-panel-ux pins (change 2026-10-05-feat-pocket-mobile-ux-batch):
// the new render surfaces of lib/pages.js at source/render level — the PWA
// manifest, the consent page and the desktop panel's three new sections.
// pages.js is plain ESM and importable under Node without a DOM: renderers
// return strings.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  renderConsentPage,
  renderDesktopPairingPage,
  renderManifestJson,
  renderPairingPinPage,
  renderMobileReconnectPage,
} from '../lib/pages.js'

// ---------------------------------------------------------------------------
// #1a PWA manifest — parseable, and the icon sizes literal matches what the
// /app-icon route serves (the raw appIconPath file, measured 1024x1024 on the
// real machine at apply time). The assertion follows the value: change both
// together if the bundled icon ever changes.
// ---------------------------------------------------------------------------

test('renderManifestJson returns a parseable manifest with the pinned fields', () => {
  const manifest = JSON.parse(renderManifestJson())
  assert.equal(manifest.name, 'DSH Pocket')
  assert.equal(manifest.short_name, 'Pocket')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.display, 'standalone')
  assert.ok(Array.isArray(manifest.icons), 'icons must be an array')
  assert.ok(manifest.icons.length > 0, 'icons must not be empty')
  const icon = manifest.icons[0]
  assert.equal(icon.src, '/app-icon')
  assert.equal(icon.type, 'image/png')
  assert.equal(icon.purpose, 'any')
  assert.match(icon.sizes, /^\d+x\d+$/, 'sizes must be a concrete WxH declaration')
  assert.equal(icon.sizes, '1024x1024', 'sizes must match the measured app-icon; re-measure and change both together')
})

// ---------------------------------------------------------------------------
// #3c consent page — the tunnel-gate card.
// ---------------------------------------------------------------------------

test('renderConsentPage renders the risk checkbox, the submit form and passes next through', () => {
  const zh = renderConsentPage('zh', { next: '/?x=1' })
  assert.match(zh, /公网访问确认/)
  assert.match(zh, /我明白这条链接别人也能打开/)
  assert.match(zh, /<form[^>]*action="\/consent\/accept"/)
  assert.match(zh, /<input type="hidden" name="next" value="\/\?x=1">/)
  assert.match(zh, /type="checkbox"[^>]*required/)
  const en = renderConsentPage('en', { next: '/sessions' })
  assert.match(en, /Public Access Confirmation/)
  assert.match(en, /anyone with this link can open it/)
  assert.match(en, /<input type="hidden" name="next" value="\/sessions">/)
})

test('renderConsentPage escapes the next parameter and ships no inline script', () => {
  const html = renderConsentPage('zh', { next: '/"><script>' })
  assert.ok(!html.includes('"><script>'), 'a hostile next must not survive unescaped')
  assert.match(html, /value="\/&quot;&gt;&lt;script&gt;"/)
  // A plain form POST needs no script, so no CSP nonce carrier exists — script
  // policy on the tunnel gate cannot break this page.
  assert.ok(!html.includes('<script'), 'the consent page is script-free')
})

test('renderConsentPage defaults next to / when omitted', () => {
  const html = renderConsentPage('en')
  assert.match(html, /<input type="hidden" name="next" value="\/">/)
})

// ---------------------------------------------------------------------------
// #4a PIN page — the desktop-confirmation wait (pending pairing state machine).
// ---------------------------------------------------------------------------

test('the PIN page knows the pending-pairing wait: copy keys and the polling organ', () => {
  for (const locale of ['zh', 'en']) {
    const html = renderPairingPinPage(locale, null, {})
    assert.match(html, /"confirmWait":/)
    assert.match(html, /"confirmDenied":/)
    assert.match(html, /\/pair\/pending\?confirmId=/, 'the polling endpoint must be fetched')
    assert.match(html, /awaitPairConfirmation/, 'the shared wait organ must be in the page')
  }
  const zh = renderPairingPinPage('zh', null, {})
  assert.match(zh, /等待电脑端确认…/)
  assert.match(zh, /电脑端拒绝了这次接入/)
})

test('the reconnect page shares the pending-pairing wait organ (same /pair/verify contract)', () => {
  for (const locale of ['zh', 'en']) {
    const html = renderMobileReconnectPage(locale, 'tunnel', {})
    assert.match(html, /"confirmWait":/)
    assert.match(html, /"confirmDenied":/)
    assert.match(html, /awaitPairConfirmation/)
  }
})

// ---------------------------------------------------------------------------
// Desktop panel: #2 notification section, #3b named-tunnel section, #4a pending
// pairing cards — all fed by the D2 options contract (notifyConfig /
// tunnelConfig / pendingPairings, verbatim names).
// ---------------------------------------------------------------------------

const baseDesktopOptions = {
  locale: 'zh',
  qrSvg: '<svg></svg>',
  pairingUrl: 'http://127.0.0.1/pair?token=x',
  expiresAt: Date.now() + 60_000,
}

test('the desktop page renders the notification section from the notifyConfig contract', () => {
  const html = renderDesktopPairingPage({
    ...baseDesktopOptions,
    notifyConfig: { channel: 'serverchan', enabled: true, keyMasked: 'SC…a1b2' },
  })
  assert.match(html, /data-action="notify-save"/)
  assert.match(html, /data-action="notify-test"/)
  assert.match(html, /任务通知/)
  assert.match(html, /<option value="serverchan"/, 'the saved channel is one of the options')
  assert.match(html, /<option value="off"/)
  assert.match(html, /<option value="bark"/)
  assert.match(html, /<option value="wxpusher"/)
  assert.match(html, /placeholder="SC…a1b2"/, 'the key is injected as a masked placeholder only')
  assert.match(html, /id="notifyEnabled"[^>]*checked/, 'the enabled flag is pre-checked')
})

test('the desktop page renders the named-tunnel section from the tunnelConfig contract', () => {
  const html = renderDesktopPairingPage({
    ...baseDesktopOptions,
    tunnelConfig: { tokenMasked: 'cf…token', hostname: 'pocket.example.com' },
  })
  assert.match(html, /data-action="tunnel-config-save"/)
  assert.match(html, /固定域名/)
  assert.match(html, /placeholder="cf…token"/, 'the token is injected as a masked placeholder only')
  assert.match(html, /id="tunnelHostname"[^>]*value="pocket\.example\.com"/)
})

test('the desktop page renders pending pairing cards with allow/deny handles', () => {
  const html = renderDesktopPairingPage({
    ...baseDesktopOptions,
    pendingPairings: [
      { id: 'p1', label: 'Pixel 9', remoteAddress: '203.0.113.7', expiresAt: Date.now() + 30_000 },
    ],
  })
  assert.match(html, /待确认接入/)
  assert.match(html, /data-action="pair-approve" data-id="p1"/)
  assert.match(html, /data-action="pair-deny" data-id="p1"/)
  assert.match(html, /Pixel 9/)
  assert.match(html, /203\.0\.113\.7/)
})

test('pending pairing fields are HTML-escaped in the desktop page', () => {
  const html = renderDesktopPairingPage({
    ...baseDesktopOptions,
    pendingPairings: [
      { id: 'x" onmouseover="alert(1)', label: '<b>evil</b>', remoteAddress: '1.2.3.4', expiresAt: Date.now() + 30_000 },
    ],
  })
  assert.ok(!html.includes('<b>evil</b>'), 'the label must be escaped')
  assert.ok(!html.includes('onmouseover="alert(1)"'), 'the id must be escaped')
})

test('the desktop page degrades gracefully without the new options fields', () => {
  // Existing callers (and existing tests) pass none of the three new fields.
  const html = renderDesktopPairingPage({ ...baseDesktopOptions })
  assert.match(html, /data-action="notify-save"/)
  assert.match(html, /data-action="tunnel-config-save"/)
  // The handler source lives in the page script regardless; only the rendered
  // markup before the script must stay card-free.
  const markup = html.slice(0, html.indexOf('<script'))
  assert.ok(!markup.includes('data-action="pair-approve"'), 'no pending card without pendingPairings')
  assert.ok(!markup.includes('id="notifyKey" value='), 'the key input never carries a value')
  assert.ok(!markup.includes('id="tunnelToken" value='), 'the token input never carries a value')
})

test('the new panel i18n keys exist in both locales side by side', () => {
  const zh = renderDesktopPairingPage({ ...baseDesktopOptions, locale: 'zh' })
  const en = renderDesktopPairingPage({ ...baseDesktopOptions, locale: 'en' })
  for (const key of [
    'notifyHeading',
    'notifyChannelLabel',
    'notifyChannelOff',
    'notifyKeyLabel',
    'notifyEnabled',
    'notifySave',
    'notifyTest',
    'notifySaved',
    'notifyTestSent',
    'notifyTestFailed',
    'notifySaveFailed',
    'tunnelConfigHeading',
    'tunnelTokenLabel',
    'tunnelHostnameLabel',
    'tunnelConfigSaved',
    'tunnelConfigFailed',
    'pairRequest',
    'pairAllow',
    'pairDeny',
    'revoke',
    'revokeConfirm',
    'revokeArmed',
  ]) {
    assert.match(zh, new RegExp(`"${key}":`), `${key} must exist in the zh text table`)
    assert.match(en, new RegExp(`"${key}":`), `${key} must exist in the en text table`)
  }
  assert.match(zh, /允许/)
  assert.match(en, /Allow/)
  assert.match(zh, /吊销/)
  assert.match(en, /Revoke/)
})

// ---------------------------------------------------------------------------
// 「进页面就把内容预先加载好」 (2026-10-10). The phone lands on a connection page
// (PIN or reconnect) and then waits. Everything that can start without the
// PIN must start at page load instead, and the reads that cannot must go out
// together rather than one tunnel round trip at a time.
// ---------------------------------------------------------------------------

test('both connection pages warm the shell the moment they load, and neither waits on it', () => {
  const reconnect = renderMobileReconnectPage('zh', 'tunnel')
  // D4（2026-11-19）：重连页与配对页同形——页载即启、匿名 IIFE、无人 await。
  assert.match(reconnect, /\(async\(\)=>\{if\(!SHELL_ASSETS\)return;/, 'reconnect starts the shell download at page level')
  assert.equal(reconnect.includes('const shellReady='), false, 'reconnect keeps the warm-up anonymous and unawaited (D4)')
  assert.equal(reconnect.includes('Promise.all([shellReady'), false, 'reconnect never waits on the warm-up before navigating (D4)')
  assert.ok(!reconnect.includes('const prefetch='), 'reconnect no longer defers the warm-up into the handoff')
  // R1：配对页也在页载即启温（匿名 IIFE，不赋名、不被等），但已被明确为「跳转前置不得 await」。
  const pin = renderPairingPinPage('zh', null)
  assert.match(pin, /\(async\(\)=>\{if\(!SHELL_ASSETS\)return;/, 'pairing still starts the shell download at page load')
  assert.equal(pin.includes('const shellReady='), false, 'pairing keeps the warm-up anonymous and unawaited (R1)')
  assert.equal(pin.includes('Promise.all([shellReady'), false, 'pairing never waits on the warm-up before navigating (R1)')
  assert.ok(!pin.includes('const prefetch='), 'pairing no longer defers the warm-up into the handoff')
})

// 2026-10-29 卡二 §2 A9（保留项守卫）：过渡卡改成按数据推进之后，删掉了 70ms 节拍与
// 1200ms 到点放行，「等不到就永远等」的风险必须由别处兜住。这里钉住两页原有的兜底不被
// 顺手改掉：① 两页都不再等壳预热（匿名 IIFE、无 await），12s race 随之消失；② 仍然报一次
// 「打不开」，不是静默继续。
// 2026-11-21-fix-pocket-watchdog-regex：4 s「打不开」看门狗此前按语句逐字钉死
// （可选 settleAll(); + fail(T.openFailed) 单语句），闭包里多一句等价改写就会红。
// 现在只钉三件承重事实：箭头闭包、4000 ms、闭包体内部报 fail(T.openFailed)；
// 语句条数与嵌套形状不限。闭包体按花括号配对截取——页面上另有 60 ms 聚焦定时器，
// 用「到下一个 },4000) 为止」的懒匹配会把前一个定时器的体一并吞进来，等于漏检。
function watchdogBodies(page) {
  const bodies = []
  const open = /setTimeout\(\(\)\s*=>\s*\{/g
  let m
  while ((m = open.exec(page))) {
    let depth = 1
    let i = open.lastIndex
    while (i < page.length && depth > 0) {
      if (page[i] === '{') depth += 1
      else if (page[i] === '}') depth -= 1
      i += 1
    }
    if (depth === 0 && /^\s*,\s*4000\s*\)/.test(page.slice(i))) {
      bodies.push(page.slice(open.lastIndex, i - 1))
    }
  }
  return bodies
}

function assertOpenFailedWatchdog(page, message) {
  const bodies = watchdogBodies(page)
  assert.ok(bodies.length > 0, `${message} (no setTimeout(()=>{…},4000) watchdog found)`)
  assert.ok(
    bodies.some((body) => /fail\(T\.openFailed\)/.test(body)),
    `${message} (the 4000ms watchdog must report fail(T.openFailed))`
  )
}
test('a stalled shell warm-up is no longer awaited, but a failed open is still reported', () => {
  // D4：重连页不再等壳预热，所以没有「永远停在第四行」可守，12s race 随等待一起删。
  const reconnect = renderMobileReconnectPage('zh', 'tunnel')
  assert.equal(/new Promise\((?:r|resolve)=>setTimeout\((?:r|resolve),12000\)\)/.test(reconnect), false,
    'reconnect has no warm-up race to bound (D4: nothing awaits the warm-up)')
  assertOpenFailedWatchdog(reconnect, 'reconnect still reports a failed open when the app never comes up')
  // R1：配对页不再等壳预热（匿名 IIFE，无 await），就没有「永远停在第四行」可守，
  // 12s race 随等待一起删；「打不开」的 4000 看门狗保留。
  const pin = renderPairingPinPage('zh', null)
  assert.equal(/new Promise\((?:r|resolve)=>setTimeout\((?:r|resolve),12000\)\)/.test(pin), false,
    'pairing has no warm-up race to bound (R1: nothing awaits the warm-up)')
  assertOpenFailedWatchdog(pin, 'pairing still reports a failed open via the 4000 watchdog')
  // D4：重连页的 #stageRetry 按钮与 diag('stage3') 吞错都属被删的四腿路径，一并不再出货。
  assert.equal(reconnect.includes("again.id='stageRetry'"), false, 'reconnect ships no stage retry after the preload legs left (D4)')
  assert.equal(reconnect.includes("catch(e){diag('stage3',e)}"), false, 'reconnect no longer swallows a row-4 warm-up failure (D4)')
})

// 证明放宽落点精确：多语句 / 嵌套块的等价闭包必须过；缺 fail 必须拒；
// 且不能拿 60 ms 定时器里的 fail 冒充 4000 ms 看门狗（防懒匹配跨定时器吞体）。
test('watchdog assertion tolerates multi-statement closures but still requires fail(T.openFailed)', () => {
  const multi = '<script>setTimeout(()=>{settleAll();diag(1);if(x){y()}fail(T.openFailed)},4000)</script>'
  assert.doesNotThrow(() => assertOpenFailedWatchdog(multi, 'multi-statement closure must pass'))
  const missing = '<script>setTimeout(()=>{settleAll();diag(1)},4000)</script>'
  assert.throws(() => assertOpenFailedWatchdog(missing, 'closure without fail must be rejected'))
  const otherTimer = '<script>setTimeout(()=>{fail(T.openFailed);focus()},60);setTimeout(()=>{diag(1)},4000)</script>'
  assert.throws(
    () => assertOpenFailedWatchdog(otherTimer, 'fail in the 60ms timer must not satisfy the 4000ms watchdog'),
    /4000ms watchdog must report fail/
  )
})

test('neither guide page preloads a read batch; neither walks a ladder', () => {
  // D4：重连页的四腿一次性落定随 PIN→跳转路径一起删；两页都只验 PIN 再跳转。
  const reconnect = renderMobileReconnectPage('zh', 'tunnel')
  assert.equal(reconnect.includes('const reads=['), false, 'reconnect builds no read batch (D4: no preload before the jump)')
  assert.equal(reconnect.includes('reads.forEach(p=>p.catch(()=>{}))'), false, 'reconnect disarms no unawaited legs (D4)')
  assert.equal(reconnect.includes('await Promise.all(reads)'), false, 'reconnect settles no read batch (D4)')
  assert.ok(reconnect.includes('markBooted();'), 'reconnect still marks the boot before handing off')
  const pin = renderPairingPinPage('zh', null)
  assert.equal(pin.includes('const reads=['), false, 'pairing builds no read batch (R1: no preload before the jump)')
  assert.equal(pin.includes('await Promise.all(reads)'), false, 'pairing waits on no read batch before navigating (R1)')
  assert.ok(pin.includes('markBooted();'), 'pairing still marks the boot before handing off')
  assert.ok(pin.includes("location.replace('/')"), 'pairing still hands off to the landing page (R1)')
  for (const [name, html] of [['pairing', pin], ['reconnect', reconnect]]) {
    assert.equal(html.includes('class="boot-step'), false, `${name} paints no ladder row（共享样式表可由默认隐藏的主页壳复用）`)
    assert.equal(html.includes('STAGE_ROWS'), false, `${name} carries no row table`)
    assert.equal(html.includes('stageRunner(openRow)'), false, `${name} has no row runner`)
    assert.equal(html.includes('gateLadder()'), false, `${name} has no ladder gate call`)
  }
  const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
  assert.equal(source.split('const stageRunner=(setStep)=>{').length - 1, 1, 'the shared runner organ is kept once')
})
// ---------------------------------------------------------------------------
// 「点进去就要生成网络连接」（用户 2026-10-10）：开机自启被明确否决，但打开配对页这个
// 动作本身就是意图——所以页面加载即自己起公网隧道，不必再点第二次。
// ---------------------------------------------------------------------------

test('opening the pairing page generates the public link by itself', () => {
  const fresh = renderDesktopPairingPage({ locale: 'zh', pairingUrl: 'http://127.0.0.1:1/pair?token=x', pairingPin: '12345678' })
  const taken = renderDesktopPairingPage({ locale: 'zh', pairingUrl: 'https://x', pairingPin: '12345678', tunnelActive: true, connected: true })
  const guard = 'if(!phoneConnected&&selectedTunnelTab&&!tunnelActive)void switchMode(true);'
  assert.ok(fresh.includes(guard), 'the page starts the tunnel on load')
  assert.ok(fresh.indexOf(guard) < fresh.indexOf('setInterval(poll,2000)'), 'it fires before the first status poll, not after it')
  assert.match(fresh, /tunnelActive=false/, 'a fresh pairing page renders with the tunnel down…')
  // phoneConnected is interpolated raw, so "no phone yet" is `undefined` — falsy, which
  // is what the guard reads; a real pairing pins it to true (the `taken` render below).
  assert.match(fresh, /phoneConnected=(undefined|false)/, '…and with no phone on it, which is exactly when it must fire')
  assert.ok(taken.includes(guard), 'the same guard ships in every render — the runtime flags decide')
  assert.match(taken, /tunnelActive=true/, 'with the tunnel up there is nothing to start…')
  assert.match(taken, /phoneConnected=true/, '…and a paired phone stops it dead either way')
})

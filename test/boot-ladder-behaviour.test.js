// APPLY 2026-11-19-fix-pocket-pin-submit-state: neither guide page paints a stage
// ladder, and neither preloads anything before it navigates — the reconnect page's
// four reads and 12 s race were removed with the PIN→jump path (D4), and the PIN page
// never had them after R1. Both pages verify the PIN, show one wait line, and hand off.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const PAGES = [
  ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
  ['pairing', renderPairingPinPage('zh', null, {})],
]
const pageScripts = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
const count = (s, needle) => s.split(needle).length - 1
// 剥 // 注释后再匹配：sharedStageScript 的函数定义与注释里会出现四腿方法名，
// 但它们不在 PIN→跳转路径里发出调用。
const cleanScript = (s) => s.replace(/\/\/[^\n]*/g, '')

test('neither guide page paints a ladder: no rows, no cells, no row table', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.equal(html.includes('class="boot-step'), false, `${name}: no ladder row markup（统一设计的样式只在主页卡）`)
    assert.equal(html.includes('class="bsc"'), false, `${name}: no numbered cell`)
    assert.equal(script.includes('STAGE_ROWS'), false, `${name}: no row table`)
    assert.equal(script.includes('stepsHost.innerHTML='), false, `${name}: no row painter`)
    assert.equal(count(script, 'gateLadder();'), 0, `${name}: no ladder gate call`)
    assert.equal(script.includes('stageRunner(openRow)'), false, `${name}: no row runner`)
    assert.equal(script.includes('await stage('), false, `${name}: no row-by-row staging`)
  }
})

test('neither PIN page builds or fires a four-read boot preload', () => {
  for (const [name, html] of PAGES) {
    const script = cleanScript(pageScripts(html))
    assert.equal(script.includes('const reads=['), false, `${name}: no four-read batch`)
    // 只钉调用点：sharedStageScript 的 rpc 函数体与注释里本来就有这几个方法名。
    for (const call of ["rpc('workspace.list'", "rpc('session.list'", "rpc('bot.team'", "fetch('/api/boot'"]) {
      assert.equal(script.includes(call), false, `${name}: no ${call}) preload`)
    }
    assert.equal(script.includes('reads.forEach(p=>p.catch(()=>{}))'), false, `${name}: no unawaited legs to disarm`)
    assert.equal(script.includes('await Promise.all(reads)'), false, `${name}: no batch to await before navigating`)
  }
})

test('neither PIN page stashes the boot payload in sessionStorage', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.equal(script.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), false,
      `${name}: the landing page reads the bridge-embedded boot instead`)
    assert.equal(cleanScript(script).includes('stageSummary'), false, `${name}: the boot summary is no longer carried through this page`)
  }
})

test('the PIN page navigates without awaiting the four-read preload (R1)', () => {
  const script = pageScripts(renderPairingPinPage('zh', null, {}))
  // The four reads and their batch await must be gone from the navigation path.
  assert.equal(script.includes('const reads=['), false, 'PIN page no longer builds the four-read batch')
  assert.equal(script.includes('await Promise.all(reads)'), false, 'PIN page no longer awaits the batch before navigating')
  assert.equal(script.includes('reads.forEach(p=>p.catch'), false, 'PIN page no longer disarms unawaited legs')
  // The /api/boot preload and its sessionStorage stash belong to the reconnect page now.
  assert.equal(script.includes("'/api/boot'"), false, 'PIN page no longer preloads /api/boot')
  assert.equal(script.includes("sessionStorage.setItem('dsh-pocket-glide-boot'"), false, 'PIN page no longer stashes the boot payload')
  assert.equal(script.includes('bgTails(true)'), false, 'PIN page no longer asks for the tail pack up front')
  // It still hands off home — the landing card is where the wait now happens.
  assert.ok(script.includes("location.replace('/')"), 'PIN page still navigates to the landing document')
})

test('both pages still show waiting feedback and hand off once', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.ok(html.includes('is-waiting'), `${name}: the waiting state still has visible feedback`)
    assert.ok(script.includes('4000'), `${name}: the 4s watchdog is still armed`)
    assert.equal(count(script, 'markBooted();'), 1, `${name}: exactly one hand-off mark`)
    assert.ok(script.includes("location.replace('/')"), `${name}: the page still navigates home`)
    assert.ok(script.lastIndexOf("location.replace('/')") > script.lastIndexOf('markBooted();'),
      `${name}: the mark is written before the hand-off`)
  }
})

test('neither PIN page ships a stage retry; both keep pin verification', () => {
  const reconnect = renderMobileReconnectPage('zh', 'lan', {})
  assert.equal(reconnect.includes("id='stageRetry'"), false, 'no stage retry after the preload legs left (D4)')
  assert.ok(pageScripts(reconnect).includes('verifyPin('), 'the reconnect page still verifies the pin')
  const pin = pageScripts(renderPairingPinPage('zh', null, {}))
  assert.ok(pin.includes('verifyPin('), 'the PIN page still verifies the pin')
  assert.ok(pin.includes('awaitPairConfirmation('), 'and still waits for desktop confirmation when pending')
})

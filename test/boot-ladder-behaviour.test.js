// APPLY 2026-11-18-fix-pocket-ladder-wait-per-row: the two guide pages no longer
// paint a stage ladder. The reconnect page still fires its four reads together and
// stashes the boot payload; the PIN page no longer preloads or awaits any of them
// before it navigates (R1) — the landing card waits for real data in place. This
// file locks that split with the pages' own output.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const PAGES = [
  ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
  ['pairing', renderPairingPinPage('zh', null, {})],
]
const pageScripts = (html) => [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
const count = (s, needle) => s.split(needle).length - 1

test('neither guide page paints a ladder: no rows, no cells, no row table', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.equal(html.includes('boot-step'), false, `${name}: no ladder CSS or row markup`)
    assert.equal(html.includes('class="bsc"'), false, `${name}: no numbered cell`)
    assert.equal(script.includes('STAGE_ROWS'), false, `${name}: no row table`)
    assert.equal(script.includes('stepsHost.innerHTML='), false, `${name}: no row painter`)
    assert.equal(count(script, 'gateLadder();'), 0, `${name}: no ladder gate call`)
    assert.equal(script.includes('stageRunner(openRow)'), false, `${name}: no row runner`)
    assert.equal(script.includes('await stage('), false, `${name}: no row-by-row staging`)
  }
})

test('the reconnect page still builds and fires its four boot reads together', () => {
  const script = pageScripts(renderMobileReconnectPage('zh', 'lan', {}))
  assert.ok(script.includes('const reads=['), 'the reads are built before they are awaited')
  for (const method of ['workspace.list', 'session.list', 'bot.team', '/api/boot']) {
    assert.ok(script.includes(method), `${method} is still read`)
  }
  assert.ok(script.includes('reads.forEach(p=>p.catch(()=>{}))'), 'unawaited legs are disarmed')
  assert.ok(script.includes('await Promise.all(reads)'), 'they settle as one batch')
})

test('the reconnect page still lands the boot payload in sessionStorage under the real key', () => {
  const script = pageScripts(renderMobileReconnectPage('zh', 'lan', {}))
  assert.equal(script.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), true,
    'the merged payload still lands in sessionStorage')
  assert.ok(script.includes('stageSummary'), 'the boot summary is still carried through')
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

test('the reconnect page keeps its retry button; the PIN page keeps pin verification', () => {
  const reconnect = renderMobileReconnectPage('zh', 'lan', {})
  assert.ok(reconnect.includes("id='stageRetry'"), 'reconnect still offers a retry after a failed run')
  assert.ok(pageScripts(reconnect).includes("addEventListener('click'"), 'the retry button is still wired')
  const pin = pageScripts(renderPairingPinPage('zh', null, {}))
  assert.ok(pin.includes('verifyPin('), 'the PIN page still verifies the pin')
  assert.ok(pin.includes('awaitPairConfirmation('), 'and still waits for desktop confirmation when pending')
})

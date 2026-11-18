// APPLY 2026-11-18-fix-pocket-transition-page-single-ladder: the two guide
// pages no longer paint a stage ladder. What stays is the connection itself —
// four reads launched together, the boot payload in sessionStorage, and the
// hand-off to '/'. This file locks that split with the pages' own output.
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

test('the four boot reads are still built up front and fired together', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.ok(script.includes('const reads=['), `${name}: the reads are built before they are awaited`)
    for (const method of ['workspace.list', 'session.list', 'bot.team', '/api/boot']) {
      assert.ok(script.includes(method), `${name}: ${method} is still read`)
    }
    assert.ok(script.includes('reads.forEach(p=>p.catch(()=>{}))'), `${name}: unawaited legs are disarmed`)
    assert.ok(script.includes('await Promise.all(reads)'), `${name}: they settle as one batch`)
  }
})

test('the boot payload still lands in sessionStorage under the real key', () => {
  for (const [name, html] of PAGES) {
    const script = pageScripts(html)
    assert.equal(script.includes("sessionStorage.setItem('dsh-pocket-glide-boot',JSON.stringify(parsed))"), true,
      `${name}: the merged payload still lands in sessionStorage`)
    assert.ok(script.includes('stageSummary'), `${name}: the boot summary is still carried through`)
  }
})

test('both pages still show waiting feedback, bound the warm-up and hand off once', () => {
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
  assert.ok(pin.includes('bgTails(true)'), 'the PIN boot still asks for the tail pack quietly')
})

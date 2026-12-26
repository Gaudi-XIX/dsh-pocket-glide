import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
test('no odometer: the shipped block carries no countCrawl anywhere', () => {
  // The in-flight odometer is gone for good (user 2026-10-21: "数字都是一样的，
  // 并且数字明显是错的"). It counted frames, not records, and three of them started
  // in the same tick, so all three rows showed the same number. Re-adding it would
  // put the same lie back on the ladder.
  // 2026-10-25 修订：行打开时若真值未到，行右侧按该步**已确定的真实下界**（probe，
  // 由 countUp 记录在行元素上）爬数字，真值到达后收口——这是真读数下界，不是按时间
  // 自增的假里程表（用户 2026-10-23 m00001③：「到每一步开始的时候，右边就开始跳
  // 数字」）。禁的仍是 countCrawl 那种无下界的时间驱动计数；CRAWL_TICK_MS 只是
  // 爬升的节拍间隔，不是计数来源。
  assert.equal(source.includes('countCrawl'), false, 'countCrawl must not exist in lib/pages.js')
})


test('neither bootstrap page ships a ladder rail, but both still connect and hand off', () => {
  const count = (s, needle) => s.split(needle).length - 1
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
    ['pairing', renderPairingPinPage('zh', null, {})],
  ]) {
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
    assert.equal(html.includes('class="boot-step'), false, `${name}: no ladder row markup（统一设计的两行样式只在主页卡，由默认隐藏的壳复用）`)
    assert.equal(scripts.includes('STAGE_ROWS'), false, `${name}: no row table`)
    assert.equal(count(scripts, 'gateLadder();'), 0, `${name}: no ladder gate call`)
    assert.equal(scripts.includes('stageRunner(openRow)'), false, `${name}: no row runner`)
    assert.equal(count(scripts, 'countCrawl('), 0, `${name}: no in-flight odometer`)
    // R1/D4: 两个 PIN 页都不再预取四腿——workspace.list 等预载读不再出现，只留验 PIN 与跳转。
    assert.equal(scripts.includes("withRetry(()=>rpc('workspace.list'))"), false,
      `${name}: no four-read preload on the PIN page`)
    assert.ok(scripts.includes('verifyPin('), `${name}: the PIN is still verified`)
    assert.equal(count(scripts, 'markBooted();'), 1, `${name}: the boot is still recorded once`)
  }
})

test('no guide page counts messages itself any more', () => {
  // 本卡把消息条数的口径收到桥侧一处（lib/bridge.js 的 preloadMessageCount）：页侧不再
  // 有计数格、不再念旧量词、也不再从 RPC 回包里读 messages。countTailMessages 本身仍由
  // test/boot-handoff-stream.test.js 钉住，这里只钉「页面脚本里再没有第二条计数口径」。
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
    ['pairing', renderPairingPinPage('zh', null, {})],
  ]) {
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
    assert.equal(scripts.includes('countTailMessages'), false, `${name}: the page does not count messages itself (v7 §3)`)
    assert.equal(scripts.includes('value.messages'), false, `${name}: the page reads no message count off the RPC answers`)
    assert.equal(scripts.includes(' 组消息'), false, `${name}: the pack wording is gone`)
    assert.equal(scripts.includes(' 条消息'), false, `${name}: the old message unit is gone`)
    assert.equal(scripts.includes(' 条'), false, `${name}: no message cell ships at all — the count lives in the bridge`)
  }
})

test('the two guide pages ship no ladder rows at all', () => {
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
    ['pairing', renderPairingPinPage('zh', null, {})],
  ]) {
    assert.equal(html.includes('class="boot-step'), false, `${name}: no row markup`)
    assert.equal(html.includes('class="bsc"'), false, `${name}: no count cell`)
    assert.equal(html.includes('准备中'), false, `${name}: no preparing-row label`)
    assert.equal(html.includes('preparing'), false, `${name}: no english preparing-row label`)
  }
})
// 2026-10-25 真机回归：量词工厂里写了页面变量 `zh`，而工厂是在
// **Node 侧**（生成页面时）求值的——`zh` 只活在生成的页面脚本里。于是点「连接」
// 的瞬间就抛 ReferenceError: zh is not defined（栈在 Array.workspace），阶梯一行都
// 出不来。上面那些用 stub DOM 拼器官的测试全绿，因为它们自己注入了变量；能抓住这
// 一类的只有「把页面真正出厂的脚本跑一遍」。这条守卫就把两页的脚本真跑一次。
test('the shipped page scripts run as-is: no reference to a variable that only exists later', () => {
  const pages = [
    ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
    ['reconnect-en', renderMobileReconnectPage('en', 'lan', {})],
    ['pairing', renderPairingPinPage('zh', null, {})],
    ['pairing-en', renderPairingPinPage('en', null, {})],
  ]
  for (const [name, html] of pages) {
    const script = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
    // 页面脚本是整体执行的（历史上的「停在 splash」就是脚本没跑起来）。这里只求
    // 求值到底：DOM 靠一个宽嘴 stub 顶着，任何 ReferenceError 都会在这里炸出来。
    const stub = new Proxy(function () {}, {
      get: (t, key) => {
        if (key === Symbol.toPrimitive || key === 'toString') return () => ''
        if (key === 'then') return undefined
        return stub
      },
      set: () => true,
      apply: () => stub,
      construct: () => stub,
    })
    const document = stub
    assert.doesNotThrow(
      () => new Function('document', 'window', 'navigator', 'location', 'fetch', 'requestAnimationFrame', 'matchMedia', 'setTimeout', script)(document, stub, stub, stub, stub, () => 0, () => ({ matches: true }), () => 0),
      `${name}: the page script must evaluate without a ReferenceError`,
    )
    // 量词工厂必须靠运行时的 ZH 判断，不能直接引用 `zh`。
    assert.equal(/:\(\)=>zh\?/.test(script), false, `${name}: the unit factories must not close over the page variable zh`)
  }
})

test('each guide page records the boot before it hands over, exactly once', () => {
  // 判据 C3（用户 m00236①(b)：PIN 之后又插一张卡 ⇒ 一次冷启动两张卡）：两个引导页都在
  // 那次 location.replace('/') 紧前方写一次 pocketBootedAt，而且只在阶梯真正走完的路径上。
  for (const [name, html] of [
    ['reconnect', renderMobileReconnectPage('zh', 'lan', {})],
    ['pairing', renderPairingPinPage('zh', null, {})],
  ]) {
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n')
    assert.equal(scripts.split('markBooted()').length - 1, 2, `${name}: the shared block defines it and the hand-off calls it`)
    assert.equal(scripts.split('function markBooted()').length - 1, 1, `${name}: one definition only`)
    assert.equal(scripts.split('markBooted();').length - 1, 1, `${name}: exactly one hand-off calls it`)
    assert.ok(scripts.lastIndexOf("location.replace('/')") > scripts.lastIndexOf('markBooted()'), `${name}: the mark is written before the hand-off, never after it`)
  }
})

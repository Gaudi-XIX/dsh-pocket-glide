// JSON embedded in an inline <script> must not be able to close the tag.
//
// Live bug 2026-10-01: a session summary quoted this plugin's own source, so the
// boot payload contained `</script>`, the HTML parser closed the tag early and
// the rest of the payload was rendered onto the phone screen as a wall of text.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import {
  mobilePageAssets,
  renderConsentPage,
  renderDesktopPairingPage,
  renderMobilePage,
  renderMobileReconnectPage,
  renderPairingPinPage
} from '../lib/pages.js'

// The reconnect handoff and the pairing page used to carry their own copy of the
// same five stage functions. They now pull one block from `sharedStageScript()`,
// so every organ below must exist exactly once in the source and once per page.
const SHARED_ORGANS = [
  // 2026-10-29：首行的 STEP_DWELL_MS=200 已删（阶梯不再有固定节拍，改由各腿读回结果
  // 驱动推进，见 lib/pages.js 里 stageRunner 的注释）。锚跟着改成剩下的那条常量——
  // 改锚不改结构：仍然要求这段共享源码只存在一份、每页各内联一次。
  'const FETCH_TIMEOUT_MS=10000;',
  'function withTimeout(promise,ms){',
  'function pinError(message){',
  'const rpc=async(method,payload={},quiet)=>{',
  'const stageRunner=(setStep)=>{',
  'async function verifyPin(pin){',
  'async function showPinOnDesktop(){'
]

function occurrences(haystack, needle) {
  let seen = 0
  let at = 0
  for (;;) {
    const found = haystack.indexOf(needle, at)
    if (found < 0) return seen
    seen += 1
    at = found + needle.length
  }
}

function scriptBodies(html) {
  return [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1])
}

const nastyBoot = JSON.stringify({
  ws: { items: [] },
  sess: { items: [{ sessionId: 's1', prompt: '看这段 </script><b>x</b> 和 \u2028 分隔符', response: '收到' }] },
  settings: null
})

test('the boot payload cannot close its own script tag', () => {
  const html = renderMobilePage({ locale: 'zh', boot: nastyBoot, icon: null, initialChat: true })

  assert(html.includes('\\u003c/script'), 'the payload must escape its angle brackets')
  assert.doesNotMatch(html, /"prompt":"[^"]*<\/script>/, 'no raw closing tag inside the payload')
  assert.equal((html.match(/<script/g) ?? []).length, (html.match(/<\/script>/g) ?? []).length)

  const payload = html.match(/<script>window\.__POCKET_BOOT__=([\s\S]*?)<\/script>/)
  assert(payload, 'the payload must still be one intact script block')
  const parsed = JSON.parse(payload[1])
  assert.equal(parsed.sess.items[0].prompt, '看这段 </script><b>x</b> 和 \u2028 分隔符', 'escaping must round-trip exactly')
})

test('the split document escapes it too', () => {
  const html = renderMobilePage({
    locale: 'zh',
    boot: nastyBoot,
    icon: null,
    initialChat: true,
    assets: { cssUrl: '/app.css?h=x', jsUrl: '/app.js?l=zh&h=x' }
  })

  assert(html.includes('\\u003c/script'))
  // 六段：boot + 外链 asset + 文档级提问卡 markup（head）+ 首帧裁决 + bootstrap
  // + boot 错误监听（带 nonce，必须在 <script src> 之前，2026-11-07 A3① 插桩）。
  // 首帧裁决（2026-11-06）必须走文档：壳资产预算只剩两百多字节，它进不去 app.js。
  assert.equal((html.match(/<script/g) ?? []).length, 6, 'boot + asset + card markup + first frame + bootstrap + boot-error watch, nothing more')
  assert.equal((html.match(/<\/script>/g) ?? []).length, 6)
})

test('the pairing page escapes the locale payload the same way', () => {
  const html = renderPairingPinPage('zh', null)

  assert.match(html, /const T=\{\{?/)
  assert.doesNotMatch(html, /\$\{JSON\.stringify/)
})

test('the two bootstrap pages share one copy of the stage script', () => {
  const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')

  assert.equal(occurrences(source, 'function sharedStageScript()'), 1, 'one definition, module scope')
  assert.equal(occurrences(source, '${sharedStageScript()}'), 2, 'both bootstrap pages pull it')
  for (const organ of SHARED_ORGANS) {
    assert.equal(occurrences(source, organ), 1, `${organ} must not be written twice`)
  }
  assert.equal(occurrences(source, 'const stage=stageRunner(openRow);'), 0, 'no page walks a ladder any more')
})

test('the shared block obeys the page template rules', () => {
  const source = readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8')
  const start = source.indexOf('function sharedStageScript(')
  const block = source.slice(start, source.indexOf('export function renderMobileReconnectPage('))

  assert.ok(block.length > 400, 'the block must still hold the whole stage script')
  assert.equal(occurrences(block, '`'), 2, 'the block itself is one template literal')
  assert.doesNotMatch(block, /<script/i, 'no opening tag inside the page template')
  assert.doesNotMatch(block, /nonce/i, 'the nonce is the renderer own business')
  assert.doesNotMatch(block, /\son(click|error|load|input|change|submit|keydown|keyup|focus|blur|touchstart|touchend)=/, 'no inline handler')
})

test('both bootstrap pages carry the shared block exactly once', () => {
  const reconnect = scriptBodies(renderMobileReconnectPage('zh', 'lan', {})).join('\n')
  const pairing = scriptBodies(renderPairingPinPage('zh', null, {})).join('\n')

  for (const organ of SHARED_ORGANS) {
    assert.equal(occurrences(reconnect, organ), 1, `the reconnect page must carry ${organ} once`)
    assert.equal(occurrences(pairing, organ), 1, `the pairing page must carry ${organ} once`)
  }
  assert.equal(occurrences(reconnect, 'const stage=stageRunner(openRow);'), 0)
  assert.equal(occurrences(pairing, 'const stage=stageRunner(openRow);'), 0)
})

// Every page script here is a JS template literal that EMITS JavaScript, so an edit
// can leave lib/pages.js itself perfectly valid while the phone gets a page that
// parses to nothing — and no byte-level or string-level assertion notices. Caught
// live 2026-10-10: a `Promise.all([...])` batch of handoff stages shipped one
// unbalanced paren on the PIN page only, with the whole suite green.
test('PARSE: every inline script of every phone page actually parses', () => {
  const pages = {
    'app document': renderMobilePage({ locale: 'zh', boot: JSON.stringify({ ws: { items: [] }, sess: { items: [] } }), initialChat: true }),
    'app document (en)': renderMobilePage({ locale: 'en', boot: null, initialChat: false }),
    'pairing pin page': renderPairingPinPage('zh', null, {}),
    'pairing pin page (en)': renderPairingPinPage('en', null, {}),
    'reconnect (tunnel)': renderMobileReconnectPage('zh', 'tunnel', {}),
    'reconnect (lan)': renderMobileReconnectPage('en', 'lan', {}),
    'desktop pairing': renderDesktopPairingPage({ locale: 'zh', pairingUrl: 'https://x', pairingPin: '12345678' }),
    'consent': renderConsentPage('zh', { next: '/?x=1' })
  }
  let blocks = 0
  for (const [name, html] of Object.entries(pages)) {
    for (const body of scriptBodies(html)) {
      if (!body.trim()) continue
      blocks += 1
      try {
        new vm.Script(body, { filename: `${name} block ${blocks}` })
      } catch (error) {
        assert.fail(`${name} ships a script the browser cannot parse: ${error.message}`)
      }
    }
  }
  assert.ok(blocks >= 8, `the guard must cover the real page set, saw ${blocks} blocks`)

  // The cached shell is the same hazard one layer down: it is a template too.
  for (const locale of ['zh', 'en']) {
    const { js } = mobilePageAssets({ locale })
    try {
      new vm.Script(js, { filename: `app.js ${locale}` })
    } catch (error) {
      assert.fail(`the ${locale} shell asset does not parse: ${error.message}`)
    }
  }

  // The bot page used to ship its own script on a separate route, so it never
  // reached the inline-block walk above and got its own parse gate here.
  // That separate gate is now retired: /bot answers a 302 to the landing (Task 1)
  // and the old BOT page module is gone (Task 3), so there is no standalone bot script to
  // parse any more. The shell the phone actually runs — the zh/en app.js asset —
  // is gated by the loop directly above, so "every shipped JS parses" stays intact.
})


// 2026-12-26 交底：冷启动 #bootOverlay 收成两行（同步对话列表 / 同步最新消息），旧的
// 四行阶梯（ladderRun）不再是冷启动的出入口——外链 app.js 顶层不再调用 ladderRun。
// 原测试钉的是「阶梯定义必须排在外链 app.js 之前」：因为 app.js 顶层会调它。调用方已退役
// （两行卡没有阶梯），该时序前提随之消失。只留一条退役守卫：外链 app.js 里不许再出现
// ladderRun 的调用，防旧链路复活。
test('the retired ladder is no longer called by the external app.js', () => {
  for (const locale of ['zh', 'en']) {
    const assets = mobilePageAssets({ locale })
    assert.equal(occurrences(assets.js, 'ladderRun'), 0, `${locale}: the two-row boot card no longer drives ladderRun from app.js`)
  }
})

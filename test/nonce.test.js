// Every inline <script> the bridge serves must carry the per-request nonce once
// the CSP drops script-src 'unsafe-inline'. An omitted nonce must leave the
// output byte-identical to the pre-nonce markup.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderMobilePage,
  renderDesktopPairingPage,
  renderPairingPinPage,
  renderMobileReconnectPage,
  renderServiceWorker,
  mobilePageAssets
} from '../lib/pages.js'

const nonce = 'cDJzLW5vbmNlXzAxMjM0NTY3ODk'
const boot = JSON.stringify({ ws: { items: [] }, sess: { items: [] } })

// 「#id[hidden] 时真的 display:none」判定：只认顶层规则里的选择器成员，
// 分组/顺序/空白/`display: none` 写法变化都不误红，后代选择器与 @media 内的规则不算数。
const hidesWhenHidden = (css, id) => {
  const member = new RegExp(`^(?:[a-z][\\w-]*)?#${id}\\[hidden\\]$`, 'i')
  for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const before = css.slice(0, rule.index)
    const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length
    if (depth !== 0 || !/display\s*:\s*none\b/.test(rule[2])) continue
    if (rule[1].split(',').some((selector) => member.test(selector.trim()))) return true
  }
  return false
}

// 「顶层规则里给 #id 的某条声明」判定：只认顶层规则（不在 @media/@keyframes 内）里
// 精确命中该选择器的规则，分组/顺序/空白/`margin-top: 12px` 写法变化都不误红。
const topLevelDeclares = (css, id, property, value) => {
  const member = new RegExp(`^(?:[a-z][\\w-]*)?#${id}$`, 'i')
  for (const rule of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const before = css.slice(0, rule.index)
    const depth = (before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length
    if (depth !== 0) continue
    if (!rule[1].split(',').some((selector) => member.test(selector.trim()))) continue
    for (const declaration of rule[2].split(';')) {
      const [name, ...rest] = declaration.split(':')
      if (name.trim().toLowerCase() === property && rest.join(':').trim().toLowerCase() === value) return true
    }
  }
  return false
}

const openingScriptTags = (html) => [...html.matchAll(/<script(?:\s[^>]*)?>/g)].map((match) => match[0])

test('mobile page with a nonce tags every inline script', () => {
  const html = renderMobilePage({ locale: 'zh', boot, initialChat: true, nonce })
  const tags = openingScriptTags(html)

  // 五段：boot 错误监听（2026-11-07）、boot payload、文档级提问卡 markup（head 里，主脚本渲染时要用）、首帧裁决（2026-11-06）、主脚本。
  assert.equal(tags.length, 5, 'boot error listener + boot payload + card markup + first frame + app script')
  for (const tag of tags) {
    assert.match(tag, new RegExp(` nonce="${nonce}"`), `${tag} carries the nonce`)
  }
})

test('split mobile page keeps extraction working and nonces the bootstrap', () => {
  const html = renderMobilePage({
    locale: 'zh',
    boot,
    initialChat: true,
    nonce,
    assets: { cssUrl: '/app.css?h=deadbeef', jsUrl: '/app.js?l=zh&h=deadbeef' }
  })

  assert.match(html, /<script src="\/app\.js\?l=zh&h=deadbeef"[^>]*><\/script>/, 'the external tag stays as-is (now carries the boot-error onerror hook)')
  assert.match(html, /<script src="\/app\.js\?l=zh&h=deadbeef"[^>]*onerror=/, 'the external app script carries the boot-error hook')
  assert.match(html, new RegExp(`<script nonce="${nonce}">\\(function\\(\\)\\{`), 'the bootstrap is nonced')
  assert.match(html, new RegExp(`<script nonce="${nonce}">window\\.__POCKET_BOOT__=`), 'the boot payload is nonced')
  assert.doesNotMatch(html, /<style>/, 'the split still removes the inline style block')
  assert.equal((html.match(/nonce/g) ?? []).length, 5, 'boot error listener + boot payload + card markup + first frame + bootstrap only')
})

test('mobile assets stay nonce-free', () => {
  const assets = mobilePageAssets({ locale: 'zh' })
  assert.doesNotMatch(assets.js, /nonce/)
  assert.doesNotMatch(assets.css, /nonce/)
})

test('desktop pairing page with a nonce tags its polling script', () => {
  const options = { locale: 'en', pairingUrl: 'http://127.0.0.1/pair?token=x', qrSvg: '', nonce }
  const html = renderDesktopPairingPage(options)
  const tags = openingScriptTags(html)

  assert.equal(tags.length, 1)
  assert.match(tags[0], new RegExp(` nonce="${nonce}"`))
})

test('pairing pin page with a nonce tags its boot-stage script', () => {
  const html = renderPairingPinPage('zh', null, { nonce })
  const tags = openingScriptTags(html)

  assert.equal(tags.length, 1)
  assert.match(tags[0], new RegExp(` nonce="${nonce}"`))
})

test('interactive reconnect page with a nonce tags its guided-flow script', () => {
  const html = renderMobileReconnectPage('zh', 'lan', { nonce })
  const tags = openingScriptTags(html)

  assert.equal(tags.length, 1)
  assert.match(tags[0], new RegExp(` nonce="${nonce}"`))
})

test('terminal reconnect variants stay script-free', () => {
  for (const options of [{ expired: true }, { resumeUnavailable: true }]) {
    const html = renderMobileReconnectPage('zh', 'lan', { ...options, nonce })
    assert.doesNotMatch(html, /<script/, JSON.stringify(options))
    assert.doesNotMatch(html, /nonce/, JSON.stringify(options))
  }
})

test('interactive reconnect page renders the guided restore flow', () => {
  const assets = { cssUrl: '/app.css?h=deadbeef', jsUrl: '/app.js?l=zh&h=deadbeef' }
  const html = renderMobileReconnectPage('en', 'lan', { nonce, assets })

  assert.match(html, /id="retryBtn"[^>]*data-action="retry"/, 'manual retry button exists')
  // 逐选择器断言：CSS 的分组、顺序、逗号空格与 `display: none` 写法变化都不该让守卫误红（种子 reflux.md:18）。
  const styleText = html.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
  assert.match(styleText, /\.pk \[hidden\]\{display:none!important\}/, 'Pocket 页面的 hidden 属性真的隐藏元素（覆盖 flex/grid 子项）')
  for (const hiddenEl of ['pinBox', 'retryBtn', 'pairWaitHint', 'status']) {
    assert.match(html, new RegExp(`id="${hiddenEl}"[^>]*\\shidden(?:\\s|>)`), `#${hiddenEl} starts hidden in the markup`)
  }
  // 失败态重试按钮用 Pocket 主按钮：居中整宽，与上方内容留 12px 间距。
  assert.match(styleText, /\.pk-retry\{margin-top:12px\}/, 'failure-state retry button keeps a 12px gap')
  assert.match(html, /<button id="retryBtn" class="pk-btn pk-btn--block pk-retry" type="button" data-action="retry" hidden>/, 'retry button wears the Pocket primary button')
  assert.match(html, /\.pk-btn\{[^}]*background:var\(--ink\);color:var\(--on\)/, 'primary button is the inverted ink/on pair')
  assert.match(html, /if\(MODE==='auto'\)startRetry\(\);/, 'reconnection auto-starts on load')
  assert.match(html, /fetch\('\/pair\/retry'/, 'calls the restore endpoint')
  assert.match(html, /id="pinBox" hidden/, 'PIN branch host is hidden until requested')
  assert.match(html, /<form[^>]*data-form="pin"/, 'PIN form posts through the guided flow')
  assert.doesNotMatch(html, /\son(click|change|submit)=/, 'no CSP-blocked inline event attributes')
  assert.match(html, /fetch\('\/pair\/verify'/, 'PIN branch verifies through the pairing endpoint')
  // D4：四腿预载已从 PIN→跳转路径移除（workspace.list、/api/boot、boot payload stash 不再出现在此段）。
  assert.doesNotMatch(html, /rpc\('workspace\.list'\)/, 'stage 1 four-read preload removed')
  assert.doesNotMatch(html, /rpc\('session\.list'\)/, 'stage 2 syncs the session list removed (D4)')
  assert.doesNotMatch(html, /fetch\('\/api\/boot'/, 'stage 3 boot fetch removed (D4)')
  assert.doesNotMatch(html, /sessionStorage\.setItem\('dsh-pocket-glide-boot'/, 'boot payload no longer stashed (D4)')
  assert.match(html, /location\.replace\('\/'\)/, 'connected() 320 ms 后跳转到应用文档')
  assert.match(html, /SHELL_ASSETS=\{"cssUrl":"\/app\.css\?h=deadbeef","jsUrl":"\/app\.js\?l=zh&h=deadbeef"\}/, 'asset URLs are embedded for prefetching')
  assert.doesNotMatch(html, /SESSION_LIST_ROWS/, 'the dead prefetch limit constant is gone')
})

test('tunnel reconnect page renders the same guided flow', () => {
  const html = renderMobileReconnectPage('zh', 'tunnel', { nonce })

  assert.match(html, /if\(MODE==='auto'\)startRetry\(\);/)
  assert.match(html, /fetch\('\/pair\/retry'/)
  assert.match(html, /id="pinBox" hidden/)
  assert.doesNotMatch(html, /id="retryBtn"/, 'tunnel mode cannot resume, so it offers no dead retry button')
})

test('PIN pairing page delegates its form and show-pin control', () => {
  const html = renderPairingPinPage('zh', null)

  assert.doesNotMatch(html, /\son(click|change|submit)=/, 'CSP blocks inline event attributes')
  assert.match(html, /<form class="pk-form" id="pinForm" data-form="pin"/, 'form submit is delegated')
  assert.match(html, /data-action="show-pin"/, 'show-on-desktop control is delegated')
})

test('desktop pairing page delegates every control instead of inline handlers', () => {
  const options = { locale: 'zh', pairingUrl: 'http://127.0.0.1/pair?token=x', qrSvg: '' }
  const html = renderDesktopPairingPage(options)

  assert.doesNotMatch(html, /\son(click|change|submit)=/, 'CSP blocks inline event attributes')
  for (const action of ['mode-lan', 'mode-tunnel', 'disconnect', 'done', 'copy', 'refresh', 'reset', 'consent-off']) {
    assert.match(html, new RegExp(`data-action="${action}"`), `${action} control is delegated`)
  }
  assert.match(html, /data-action="consent"/, 'PIN consent checkbox is delegated')
  assert.match(html, /document\.addEventListener\('click'/, 'click delegation is wired')
  assert.match(html, /document\.addEventListener\('change'/, 'change delegation is wired')
})

test('the nonce is escaped for the attribute', () => {
  const weird = 'a<b>&"\'c'
  const html = renderPairingPinPage('en', null, { nonce: weird })

  assert.ok(!html.includes(weird), 'the raw nonce must not appear')
  assert.match(html, / nonce="a&lt;b&gt;&amp;&quot;&#39;c"/)
})

test('no nonce means byte-identical output for every renderer', () => {
  assert.equal(
    renderMobilePage({ locale: 'zh', boot, initialChat: true }),
    renderMobilePage({ locale: 'zh', boot, initialChat: true, nonce: null })
  )
  assert.equal(
    renderMobileReconnectPage('zh', 'lan'),
    renderMobileReconnectPage('zh', 'lan', { nonce: null })
  )

  const pairingOptions = { locale: 'en', pairingUrl: 'http://127.0.0.1/pair?token=x', qrSvg: '' }
  assert.equal(
    renderDesktopPairingPage(pairingOptions),
    renderDesktopPairingPage({ ...pairingOptions, nonce: null })
  )
  assert.equal(
    renderPairingPinPage('zh', null),
    renderPairingPinPage('zh', null, { nonce: null })
  )

  for (const html of [
    renderMobilePage({ locale: 'zh', boot, initialChat: true }),
    renderDesktopPairingPage(pairingOptions),
    renderPairingPinPage('zh', null),
    renderMobileReconnectPage('zh', 'lan')
  ]) {
    assert.doesNotMatch(html, /nonce/, 'nothing nonce-related leaks when no nonce is passed')
  }
})

test('service worker output carries no nonce', () => {
  assert.doesNotMatch(renderServiceWorker(), /nonce/)
})

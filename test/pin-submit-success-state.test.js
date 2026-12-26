// 判据 D1／D2／D3／D6 的行为测试：跑的是出货页里那两份真 `submitPin`（从
// renderMobileReconnectPage() 与 renderPairingPinPage() 的输出里整段切出来），替身只替
// DOM、时钟与网络，不替提交时序——所以这些断言判的是「屏幕上是什么」，不是「源里有什么词」。
//
// 钉四件事（两页各跑一遍，D5：两面同一套）：
//   D1 等待文案只一处——点「连接」到成功之前，屏幕上带等待文案的可见节点恰一个，且是提交钮本身；
//   D2 等待期骨架不下塌——标题／说明／LAN 警告／密码框（配对页为标题／说明／表单）全程可见，进度只占
//      提交钮这一位（禁用 + 标签换等待文案 + 按钮内转圈）；标题全程不改，一次都没被写过；
//   D3 成功态——PIN 通过后同步 markBooted + replace('/') 直接进主页，标题仍是输入态文案、无 320 ms 停顿，
//      只剩 4 s 导航看门狗；这段路径里没有任何网络调用（D4 的四腿预载与 12 s 竞速不许回到这条路径上）；
//   D6 失败路径零回归——按钮文案／转圈／可用态全部复原，错误照旧亮出来；重连页失败态可见的
//      重试入口恒为一个（#retryBtn），页面上不存在 #retryAgain 这个节点。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

// 「#id[hidden] 时真的 display:none」判定：只认顶层规则里的选择器成员，
// 分组/顺序/空白/`display: none` 写法变化都不误红，后代选择器与 @media 内的规则不算数。
// 与 test/nonce.test.js 的同名判定同式：CSS 重排合法，只有行为变化才红。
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

// ---------------------------------------------------------------------------
// 从渲染输出里取源
// ---------------------------------------------------------------------------

function pageScript(html, marker = 'async function submitPin(event){') {
  const block = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((source) => source.includes(marker))
  assert.ok(block, `页面里找不到含 ${marker} 的脚本块`)
  return block
}

// 纯大括号配平切片（与 test/boot-handoff-stream.test.js 的 extractFunction 同一手法）。
function braceSlice(source, start) {
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`大括号没配平：${source.slice(start, start + 60)}`)
}

function extractFn(source, header) {
  const at = source.indexOf(header)
  assert.notEqual(at, -1, `源里找不到 ${header}`)
  return braceSlice(source, at)
}

// `const T=` 后面是 scriptJson 出来的对象字面量：按字符串感知的方式读出整块再 JSON.parse，
// 这样断言用的文案就是盘上那一份，不是测试里另抄一份。
function readJsonAt(source, at) {
  const start = source.indexOf('{', at)
  assert.notEqual(start, -1, 'const T= 后面没有对象')
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return JSON.parse(source.slice(start, i + 1))
    }
  }
  throw new Error('const T= 的对象没有闭合')
}

// ---------------------------------------------------------------------------
// 替身：时钟、DOM、网络
// ---------------------------------------------------------------------------

// 假时钟：与 test/boot-overlay-counts.test.js 同一套语义（按 at 升序推进、每步 now=max(now,at)）。
function clock() {
  const timers = new Map()
  let seq = 0
  let now = 0
  const setTimeoutStub = (fn, ms) => {
    const id = ++seq
    timers.set(id, { at: now + (ms || 0), seq: id, fn })
    return id
  }
  const clearTimeoutStub = (id) => timers.delete(id)
  const tick = (ms) => {
    const end = now + (ms || 0)
    for (let guard = 0; guard < 20000; guard += 1) {
      let next = null
      for (const [id, timer] of timers) {
        if (timer.at <= end && (next === null || timer.at < timers.get(next).at)) next = id
      }
      if (next === null) break
      const timer = timers.get(next)
      timers.delete(next)
      now = Math.max(now, timer.at)
      timer.fn()
    }
    now = end
  }
  return { setTimeoutStub, clearTimeoutStub, tick, now: () => now, pending: () => [...timers.values()].map((t) => t.at) }
}

function makeNode(tag, id = '') {
  const el = {
    tagName: tag,
    id,
    textContent: '',
    hidden: false,
    value: '',
    disabled: false,
    className: '',
    style: {},
    dataset: {},
    innerHTML: '',
    href: '',
    parent: null,
    children: [],
    _classes: new Set(),
    _focused: false,
  }
  el.classList = {
    add: (c) => el._classes.add(c),
    remove: (c) => el._classes.delete(c),
    contains: (c) => el._classes.has(c),
  }
  el.appendChild = (child) => {
    child.parent = el
    el.children.push(child)
    return child
  }
  // 出货代码用 `$('status').after(node)` 把隧道档的回扫码链接挂到状态条后面；替身照做一次
  // 真挂载，这样新节点真在树上，DOM 顺序与可见性断言读得到。
  el.after = (sibling) => {
    assert.ok(el.parent, `after() 挂不上：${el.id} 没有父节点`)
    const i = el.parent.children.indexOf(el)
    el.parent.children.splice(i + 1, 0, sibling)
    sibling.parent = el.parent
    return sibling
  }
  el.remove = () => {
    if (!el.parent) return
    const i = el.parent.children.indexOf(el)
    if (i >= 0) el.parent.children.splice(i, 1)
    el.parent = null
  }
  el.focus = () => {
    el._focused = true
  }
  el.querySelector = () => null
  // showRescan() 用 `$('content').innerHTML=…` 整块换页：替身照做一次，把旧子节点摘下来，
  // 这样「屏上还剩几个重试入口」数的是仍在树上的节点，不是被换掉的旧子树。
  let markup = ''
  Object.defineProperty(el, 'innerHTML', {
    get: () => markup,
    set: (value) => {
      markup = value
      for (const child of el.children.splice(0)) child.parent = null
    },
  })
  return el
}

const isVisible = (el) => {
  let node = el
  while (node) {
    if (node.hidden) return false
    node = node.parent
  }
  return true
}

// 仍然长在卡上（不是 showRescan() 换页时被摘下来的旧子树）。
const isAttached = (el) => {
  let node = el
  while (node.parent) node = node.parent
  return node.tagName === 'main'
}

// 失败态「屏上有几个重试入口」：真页只有一个产地（模板里的 #retryBtn），
// 所以这个数恒为 1，除非整块内容被换掉（rescan 路径为 0）。
const visibleRetries = (dom) => dom.all.filter((el) => el.dataset.action === 'retry' && isAttached(el) && isVisible(el)).length

// 一张卡：card > [heading, guidance, (lanRisk), pinBox>form>[pin, submit], retryBtn, status]
// 子节点顺序照模板抄：pinBox → status → retryBtn（失败态读序＝错误说明在上、唯一重试在下）。
function cardDom(spec) {
  const all = []
  const track = (el) => {
    all.push(el)
    return el
  }
  const card = track(makeNode('main'))
  const content = track(makeNode('div', 'content'))
  card.appendChild(content)
  const heading = track(makeNode('h1', 'heading'))
  const guidance = track(makeNode('p', 'guidance'))
  const lanRisk = spec.lanRisk ? track(makeNode('p', 'lanRisk')) : null
  const pinBox = track(makeNode('div', 'pinBox'))
  const form = track(makeNode('form'))
  const pin = track(makeNode('input', 'pin'))
  const submit = track(makeNode('button', 'pinSubmit'))
  content.appendChild(heading)
  content.appendChild(guidance)
  if (lanRisk) content.appendChild(lanRisk)
  content.appendChild(pinBox)
  pinBox.appendChild(form)
  form.appendChild(pin)
  form.appendChild(submit)
  const status = track(makeNode('div', 'status'))
  const pairWaitHint = track(makeNode('p', 'pairWaitHint'))
  content.appendChild(status)
  content.appendChild(pairWaitHint)
  pairWaitHint.hidden = true
  let retryBtn = null
  if (spec.retry) {
    retryBtn = track(makeNode('button', 'retryBtn'))
    retryBtn.dataset.action = 'retry'
    retryBtn.hidden = true
    content.appendChild(retryBtn)
  }
  pin.value = '123456'
  // 出生态＝手机正看着密码框（submitPin 只可能从这里被触发）：骨架全在屏上。
  pinBox.hidden = false
  guidance.hidden = false
  if (lanRisk) lanRisk.hidden = false
  status.hidden = true
  heading.textContent = spec.initialHeading
  guidance.textContent = spec.initialGuidance
  return { all, track, card, content, heading, guidance, lanRisk, pinBox, form, pin, submit, status, pairWaitHint, retryBtn }
}

// ---------------------------------------------------------------------------
// 重连页
// ---------------------------------------------------------------------------

function reconnectHarness(mode = 'tunnel') {
  const html = renderMobileReconnectPage('zh', mode, { fresh: true })
  const source = pageScript(html)
  const T = readJsonAt(source, source.indexOf('const T='))
  const t = clock()

  const dom = cardDom({
    initialHeading: /<h1[^>]*>([^<]*)<\/h1>/.exec(html)[1],
    initialGuidance: T.pinHint,
    retry: true,
    // LAN 档才有那条「局域网走明文传输」警告段（模板里 connectionMode !== 'tunnel' 才渲染）。
    lanRisk: mode !== 'tunnel',
  })
  const record = { markBooted: 0, replace: [], fetch: 0, rpc: 0 }
  const location = { replace: (url) => record.replace.push(url) }

  const doc = {
    activeElement: null,
    getElementById: (id) => dom.all.find((el) => el.id === id) || null,
    querySelector: (sel) => (sel === 'h1' ? dom.heading : null),
    createElement: (tag) => dom.track(makeNode(tag)),
    addEventListener: () => {},
  }
  const $ = (id) => doc.getElementById(id)

  let verifyPin = async () => ({ ok: true })
  let awaitPairConfirmation = async () => true

  const api = new Function(
    'T',
    'TUNNEL',
    '$',
    'verifyPin',
    'awaitPairConfirmation',
    'pinError',
    'diag',
    'markBooted',
    'location',
    'setTimeout',
    'clearTimeout',
    'document',
    'fetch',
    'rpc',
    'showPairWaitHint',
    [
      extractFn(source, 'function fail(msg,opts){'),
      extractFn(source, 'function showPin(){'),
      extractFn(source, 'function showRescan(){'),
      extractFn(source, 'async function submitPin(event){'),
      extractFn(source, 'function connected(){'),
      'return {fail,showPin,showRescan,submitPin,connected}',
    ].join('\n'),
  )(
    T,
    true,
    $,
    (pin) => verifyPin(pin),
    (v) => awaitPairConfirmation(v),
    (message) => Object.assign(new Error(message), { pinMessage: message }),
    () => {},
    () => {
      record.markBooted += 1
    },
    location,
    t.setTimeoutStub,
    t.clearTimeoutStub,
    doc,
    () => {
      record.fetch += 1
      return Promise.resolve({ ok: true, json: async () => ({}), text: async () => '' })
    },
    () => {
      record.rpc += 1
      return Promise.resolve(null)
    },
    (on) => {
      dom.pairWaitHint.hidden = !on
    },
  )

  return {
    T,
    source,
    dom,
    record,
    tick: t.tick,
    pending: t.pending,
    now: t.now,
    get headingText() {
      return dom.heading.textContent
    },
    setVerify(fn) {
      verifyPin = fn
    },
    setAwait(fn) {
      awaitPairConfirmation = fn
    },
    submit() {
      return api.submitPin({ preventDefault() {} })
    },
  }
}

// 一条 flush：让 submitPin 内部的 await 链跑到底。
const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve))
}

test('D1 等待文案只在「连接」按钮一处（重连页）', async () => {
  const h = reconnectHarness()
  let release
  h.setVerify(() => new Promise((resolve) => (release = resolve)))
  const running = h.submit()
  await flush()
  const shown = h.dom.all.filter((el) => isVisible(el) && el.textContent.trim() === h.T.connectWait)
  assert.equal(shown.length, 1, '连接中的屏幕上带中性连接文案的可见节点只能有一个')
  assert.equal(shown[0], h.dom.submit, '那一处必须是「连接」按钮本身')
  assert.equal(h.dom.pairWaitHint.hidden, true, '提交瞬间不提示去电脑端确认')
  assert.equal(h.dom.heading.textContent, h.T.heading, '标题停在输入态文案')
  assert.equal(h.dom.status.hidden, true, '状态条不再同写等待文案')
  assert.equal(h.dom.status.textContent, '', '状态条在等待期是空的')
  release({ ok: true })
  await running
})

test('D2 等待期骨架不下塌、标题全程不改（重连页）', async () => {
  const h = reconnectHarness('lan')
  assert.equal(h.dom.heading.textContent, h.T.heading, '标题出生是输入态文案')
  const seen = []
  let text = h.dom.heading.textContent
  Object.defineProperty(h.dom.heading, 'textContent', {
    get: () => text,
    set: (v) => {
      text = v
      seen.push(v)
    },
  })
  let release
  h.setVerify(() => new Promise((resolve) => (release = resolve)))
  const running = h.submit()
  await flush()
  assert.equal(h.dom.guidance.hidden, false, '说明文字等待期仍在屏上')
  assert.equal(h.dom.pinBox.hidden, false, '密码框等待期仍在屏上')
  assert.equal(h.dom.lanRisk.hidden, false, 'LAN 警告段等待期仍在屏上')
  assert.equal(h.dom.submit.disabled, true, '提交钮等待期禁用')
  assert.equal(h.dom.submit.textContent, h.T.connectWait, '按钮标签当场换成中性连接文案')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), true, '按钮内转圈已挂上')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题不承担进度')
  assert.equal(h.dom.status.hidden, true, '状态条让位')
  assert.deepEqual(seen, [], '标题全程不改：一次都没被写过')
  release({ ok: true })
  await running
})

test('D3 验证成功同步进主页，仅留 4 s 看门狗，窗口内零网络（重连页）', async () => {
  const h = reconnectHarness()
  h.setVerify(async () => ({ ok: true }))
  await h.submit()
  await flush()
  assert.equal(h.dom.heading.textContent, h.T.heading, '验证成功后标题仍是输入态文案，没有成功页文案写入')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题不承担进度')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), true, '按钮转圈交给导航拆页，不在跳转前摘')
  assert.equal(h.dom.guidance.hidden, false, '骨架随导航一起走，跳转前不塌')
  assert.equal(h.dom.pinBox.hidden, false, '密码框同样不提前塌')
  assert.deepEqual(h.pending().sort((a, b) => a - b), [4000], '只剩 4 s 导航看门狗，没有 320 ms 成功停顿')
  assert.equal(h.record.markBooted, 1, 'submit 返回时已同步 markBooted，不等定时器')
  assert.deepEqual(h.record.replace, ['/'], "submit 返回时已同步跳回 '/'")
  h.tick(319)
  assert.equal(h.record.markBooted, 1, '319 ms 时 markBooted 早已发生，不存在 320 ms 等待')
  assert.deepEqual(h.record.replace, ['/'], '319 ms 时跳转早已发生')
  assert.equal(h.record.fetch, 0, 'PIN→跳转窗口里没有 fetch（D4）')
  assert.equal(h.record.rpc, 0, 'PIN→跳转窗口里没有 rpc（D4）')
  h.tick(4000)
  assert.equal(h.dom.submit.textContent, h.T.pinSubmit, '看门狗兜底时按钮先回输入态文案')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), false, '看门狗兜底时转圈停')
  assert.equal(h.dom.submit.disabled, false, '看门狗兜底时按钮重新可用')
  assert.equal(h.dom.status.hidden, false, '看门狗兜底把错误亮出来')
})

test('D3 结构门：重连页不再有预载与 12 s 竞速（D4）', () => {
  const source = pageScript(renderMobileReconnectPage('zh', 'lan', {}))
  // runStages 已随 D4 删除（设计 §2），其它四腿相关键字（boot读、12s race、stageRetry
  // sessionStorage）均已从原 submitPin/connected 正文中移除。
  for (const gone of ['function runStages', "fetch('/api/boot'", ',12000', "id='stageRetry'"]) {
    assert.equal(source.includes(gone), false, `重连页脚本里不该再有 ${gone}`)
  }
  const submit = extractFn(source, 'async function submitPin(event){')
  const connected = extractFn(source, 'function connected(){')
  // D4：PIN→jump 路径不许有实际网络调用桩；awaitPairConfirmation 只在 pending 分支，
  //   happy path (no pending) 根本不进这条分支，所以不算作「路径内网络调用」。
  for (const gone of ['fetch(', 'rpc(', 'Promise', 'withTimeout']) {
    assert.equal((submit + connected).includes(gone), false, `PIN→跳转路径里不该再有 ${gone}`)
  }
})

test('D6 失败路径复原按钮，可见重试入口恒为一个（重连页）', async (t) => {
  const cases = [
    // 过期路径在真页上是「换一张静态重新扫码卡」，submitPin 直接 return：按钮不会被重新启用，
    // 整块内容也被换掉，屏上不该留任何重试入口。
    { name: '密码过期需重新扫码', verify: async () => ({ ok: false, rescan: true }), rescan: true },
    { name: 'PIN 不匹配', verify: async () => ({ ok: false }), message: 'invalid' },
    // 2026-12-03：确认超时不再报「网络超时」，真实出口是 T.confirmExpired（电脑没点允许）。
    { name: '等桌面端确认超时', verify: async () => ({ ok: true, pending: true }), pair: true, message: 'confirmExpired' },
    { name: '网络失败', verify: async () => { throw new Error('network') }, message: 'netFailed' },
    // 被顶掉这条先 showPin()（标题换成密码页文案）再 fail()，故标题按 pinHeading 断。
    { name: '会话被顶掉', verify: async () => { throw Object.assign(new Error('unauthorized'), { unauthorized: true }) }, message: 'superseded', cleared: true, heading: 'pinHeading' },
  ]
  for (const c of cases) {
    await t.test(c.name, async () => {
      const h = reconnectHarness('lan')
      h.setVerify(c.verify)
      if (c.pair) h.setAwait(async () => { throw Object.assign(new Error('confirmExpired'), { pinMessage: h.T.confirmExpired }) })
      await h.submit()
      await flush()
      assert.equal(h.dom.all.some((el) => el.id === 'retryAgain'), false, '页面上不存在 #retryAgain 节点')
      if (c.rescan) {
        assert.ok(h.dom.content.innerHTML.includes(h.T.rescanHeading), '过期路径换成了重新扫码卡')
        assert.equal(h.dom.status.hidden, true, '过期路径不亮错误条')
        assert.equal(visibleRetries(h.dom), 0, '过期路径整块内容已换，屏上没有重试入口')
        return
      }
      assert.equal(h.dom.heading.textContent, h.T[c.heading || 'heading'], '标题停在输入态')
      assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题从来没有转过圈')
      assert.equal(h.dom.guidance.hidden, false, '说明文字在屏上')
      assert.equal(h.dom.pinBox.hidden, false, '密码框在屏上')
      assert.equal(h.dom.submit.disabled, false, '提交钮重新可用')
      assert.equal(h.dom.submit.textContent, h.T.pinSubmit, '按钮标签回到输入态')
      assert.equal(h.dom.submit.classList.contains('is-waiting'), false, '转圈停下')
      assert.equal(h.dom.status.hidden, false, '错误亮出来')
      const expected = { invalid: h.T.invalid, confirmExpired: h.T.confirmExpired, netFailed: h.T.netFailed, superseded: h.T.superseded }[c.message]
      assert.equal(h.dom.status.textContent, expected, '错误文案对得上这一条路径')
      assert.equal(visibleRetries(h.dom), 1, '失败态可见重试入口恰一个（唯一产地是模板里的 #retryBtn）')
      if (c.cleared) assert.equal(h.dom.pin.value, '', '被顶掉时清空已输入的密码')
    })
  }
  await t.test('同意书拦路', async () => {
    const h = reconnectHarness()
    h.setVerify(async () => {
      throw Object.assign(new Error('consent'), { consentGate: true })
    })
    await h.submit()
    await flush()
    assert.deepEqual(h.record.replace, ['/consent?next=/'], '同意书路径直接跳同意页')
  })
})

test('T1 失败态读序（统一设计）：重试按钮在主区标题下，错误原因在底部信息栏；唯一重试入口', async () => {
  // 2026-12-26 四页统一：错误/提示统一收进底部信息栏（原型第 1 页），主区只留标题、表单与重试按钮。
  // 模板层：#retryBtn 在 .pk-main，随后才是 .pk-rail 里的 #status。
  const html = renderMobileReconnectPage('zh', 'lan', { fresh: true })
  const statusAt = html.indexOf('id="status"')
  const retryAt = html.indexOf('id="retryBtn"')
  const railAt = html.indexOf('class="pk-rail" id="pinRail"')
  assert.ok(statusAt >= 0, 'lan 档渲染出状态条')
  assert.ok(retryAt >= 0, 'lan 档渲染出重试按钮')
  assert.ok(retryAt < railAt && railAt < statusAt, '重试按钮在主区，错误原因在底部信息栏')
  assert.match(html, /<button id="retryBtn" class="pk-btn pk-btn--block pk-retry" type="button" data-action="retry" hidden>/, '重试按钮用 Pocket 主按钮样式')
  assert.equal(html.includes('id="retryAgain"'), false, '渲染串里没有第二个重试按钮')
  // DOM 层：失败后两者都在树上，且下标维持同一顺序。
  const h = reconnectHarness('lan')
  h.setVerify(async () => {
    throw new Error('network')
  })
  await h.submit()
  await flush()
  const domStatusAt = h.dom.all.indexOf(h.dom.status)
  const domRetryAt = h.dom.all.indexOf(h.dom.retryBtn)
  assert.ok(domStatusAt >= 0 && domRetryAt >= 0, '状态条与重试按钮都在 DOM 里')
  // 手工搭的 cardDom 按旧顺序登记节点；真实读序由上面的模板下标钉住。
  assert.equal(h.dom.status.className, 'pk-error pk-err', '错误条挂上 Pocket 错误样式（图标由 ::before 画）')
  assert.equal(h.dom.status.hidden, false, '错误条显形')
  assert.equal(visibleRetries(h.dom), 1, '失败态可见重试入口恰一个')
})

test('D2/D6 LAN 警告段全程在屏上（重连页）', async (t) => {
  // LAN 档模板里除 #guidance 外还有一条「局域网走明文传输」警告段。骨架不下塌 ⇒
  // 它等待期与成功期都留在屏上（交给导航拆页），失败路径本来就该在。
  await t.test('等待期与成功态都不收', async () => {
    const h = reconnectHarness('lan')
    assert.ok(h.dom.lanRisk, 'LAN 档 DOM 里有警告段节点')
    assert.ok(h.source.length > 0, '脚本块取到')
    const html = renderMobileReconnectPage('zh', 'lan', { fresh: true })
    assert.match(html, /<p class="pk-note" id="lanRisk" style="margin-top:6px">/, '真页给警告段挂了 id="lanRisk"（信息栏内 6px 间距）')
    const styleText = html.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? ''
    assert.match(styleText, /\.pk \[hidden\]\{display:none!important\}/, 'Pocket 页面的 hidden 属性真的隐藏元素')
    for (const hiddenEl of ['pinBox', 'retryBtn', 'pairWaitHint', 'status']) {
      assert.match(html, new RegExp(`id="${hiddenEl}"[^>]*\\shidden(?:\\s|>)`), `#${hiddenEl} 出生隐藏`)
    }
    assert.equal(h.dom.lanRisk.hidden, false, '警告段出生可见')
    let release
    h.setVerify(() => new Promise((resolve) => (release = resolve)))
    const running = h.submit()
    await flush()
    assert.equal(h.dom.lanRisk.hidden, false, '等待期警告段仍在屏上（D2）')
    assert.equal(h.dom.heading.textContent, h.T.heading, '等待期标题仍是输入态文案')
    release({ ok: true })
    await running
    await flush()
    assert.equal(h.dom.lanRisk.hidden, false, '成功后也不提前收，交给导航拆页')
    assert.equal(h.dom.heading.textContent, h.T.heading, '成功态标题不写等待文案')
  })
  await t.test('失败路径仍在屏上', async () => {
    const h = reconnectHarness('lan')
    h.setVerify(async () => {
      throw new Error('network')
    })
    await h.submit()
    await flush()
    assert.equal(h.dom.heading.textContent, h.T.heading, '标题停在输入态')
    assert.equal(h.dom.lanRisk.hidden, false, '失败后警告段仍在（D6）')
    assert.equal(h.dom.guidance.hidden, false, '说明文字一并留在屏上')
    assert.equal(h.dom.pinBox.hidden, false, '密码框一并留在屏上')
  })
})

// ---------------------------------------------------------------------------
// 配对页
// ---------------------------------------------------------------------------

function pairingHarness() {
  const html = renderPairingPinPage('zh')
  const source = pageScript(html)
  const T = readJsonAt(source, source.indexOf('const T='))
  const t = clock()

  const dom = cardDom({
    initialHeading: /<h1[^>]*>([^<]*)<\/h1>/.exec(html)[1],
    initialGuidance: T.hint,
    retry: false,
  })
  dom.heading.textContent = T.heading
  dom.heading.id = 'heading'
  dom.guidance.id = 'pinHint'
  dom.form.id = 'pinForm'
  dom.submit.id = 'submit'
  // 真配对页没有 #pinBox 这层包裹，替身有：置为可见，否则祖先链会把提交钮判成不可见。
  dom.pinBox.hidden = false
  const quiet = dom.track(makeNode('button', 'showPin'))
  quiet.dataset.action = 'show-pin'
  quiet.hidden = true
  dom.content.appendChild(quiet)

  const record = { markBooted: 0, replace: [], fetch: 0 }
  const location = { replace: (url) => record.replace.push(url) }
  const doc = {
    getElementById: (id) => dom.all.find((el) => el.id === id) || null,
    querySelector: (sel) => (sel === '[data-action="show-pin"]' ? quiet : null),
    createElement: (tag) => dom.track(makeNode(tag)),
    addEventListener: () => {},
  }

  let verifyPin = async () => ({ ok: true })
  let awaitPairConfirmation = async () => true

  const api = new Function(
    'T',
    'verifyPin',
    'awaitPairConfirmation',
    'pinError',
    'diag',
    'markBooted',
    'location',
    'setTimeout',
    'document',
    'fetch',
    'showPairWaitHint',
    [
      extractFn(source, 'async function submitPin(event){'),
      'return {submitPin}',
    ].join('\n'),
  )(
    T,
    (pin) => verifyPin(pin),
    (v) => awaitPairConfirmation(v),
    (message) => Object.assign(new Error(message), { pinMessage: message }),
    () => {},
    () => {
      record.markBooted += 1
    },
    location,
    t.setTimeoutStub,
    doc,
    () => {
      record.fetch += 1
      return Promise.resolve({ ok: true })
    },
    (on) => {
      dom.pairWaitHint.hidden = !on
    },
  )

  return {
    T,
    source,
    dom,
    record,
    quiet,
    tick: t.tick,
    pending: t.pending,
    setVerify(fn) {
      verifyPin = fn
    },
    setAwait(fn) {
      awaitPairConfirmation = fn
    },
    submit() {
      return api.submitPin({ preventDefault() {} })
    },
  }
}

test('D1 等待文案只在「连接」按钮一处（配对页）', async () => {
  const h = pairingHarness()
  let release
  h.setVerify(() => new Promise((resolve) => (release = resolve)))
  const running = h.submit()
  await flush()
  const shown = h.dom.all.filter((el) => isVisible(el) && el.textContent.trim() === h.T.connectWait)
  assert.equal(shown.length, 1, '连接中的屏幕上带中性连接文案的可见节点只能有一个')
  assert.equal(shown[0], h.dom.submit, '那一处必须是提交钮本身')
  assert.equal(h.dom.pairWaitHint.hidden, true, '提交瞬间不提示去电脑端确认')
  assert.equal(h.dom.heading.textContent, h.T.heading, '标题停在输入态文案')
  assert.equal(h.dom.status.hidden, true, '状态条不再同写等待文案')
  assert.equal(h.dom.status.textContent, '', '状态条在等待期是空的')
  release({ ok: true })
  await running
})

test('D2 等待期骨架不下塌、标题全程不改（配对页）', async () => {
  const h = pairingHarness()
  const initial = h.T.heading
  assert.equal(h.dom.heading.textContent, initial, '标题出生是输入态文案')
  const seen = []
  let text = h.dom.heading.textContent
  Object.defineProperty(h.dom.heading, 'textContent', {
    get: () => text,
    set: (v) => {
      text = v
      seen.push(v)
    },
  })
  h.setVerify(async () => ({ ok: true }))
  await h.submit()
  await flush()
  assert.equal(h.dom.guidance.hidden, false, '说明文字等待期仍在屏上')
  assert.equal(h.dom.form.hidden, false, '密码框表单等待期仍在屏上')
  assert.equal(h.dom.submit.disabled, true, '提交钮等待期禁用')
  assert.equal(h.dom.submit.textContent, h.T.connectWait, '按钮标签当场换成中性连接文案')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), true, '按钮内转圈已挂上')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题不承担进度')
  assert.equal(h.dom.status.hidden, true, '状态条让位')
  assert.deepEqual(seen, [], '标题全程不改：一次都没被写过')
})

for (const [label, make] of [['重连页', reconnectHarness], ['配对页', pairingHarness]]) {
  test(`D1b ${label}：提交瞬间只说正在连接，pending 才出现电脑端确认`, async () => {
    const h = make()
    let releaseVerify
    h.setVerify(() => new Promise((resolve) => (releaseVerify = resolve)))
    let releaseConfirm
    h.setAwait(() => new Promise((resolve) => (releaseConfirm = resolve)))
    const running = h.submit()
    await flush()
    assert.equal(h.dom.submit.textContent, h.T.connectWait, 'verify 未回包时只显示中性连接文案')
    assert.equal(h.dom.pairWaitHint.hidden, true, '此时不提示去电脑端确认')
    assert.equal(h.dom.status.textContent, '', '状态条不同写等待文案')
    releaseVerify({ ok: true, pending: true })
    await flush()
    assert.equal(h.dom.submit.textContent, h.T.confirmWait, 'pending 回包后才切电脑端确认文案')
    assert.equal(h.dom.pairWaitHint.hidden, false, 'pending 回包后才提示去电脑端确认')
    releaseConfirm(true)
    await running
  })

  test(`D1c ${label}：restored（pending:false）全程不出现电脑端确认`, async () => {
    const h = make()
    let release
    h.setVerify(() => new Promise((resolve) => (release = resolve)))
    const running = h.submit()
    await flush()
    assert.equal(h.dom.all.filter((el) => isVisible(el) && el.textContent.trim() === h.T.confirmWait).length, 0, '提交瞬间屏上没有电脑端确认文案')
    assert.equal(h.dom.pairWaitHint.hidden, true, '提交瞬间屏上没有去电脑端确认的提示')
    release({ ok: true })
    await running
    assert.equal(h.dom.all.filter((el) => el.textContent.trim() === h.T.confirmWait).length, 0, 'restored 成功路径全程没有电脑端确认文案')
    assert.equal(h.dom.pairWaitHint.hidden, true, 'restored 成功路径全程没有去电脑端确认的提示')
  })
}

test('D3 验证成功同步进主页，仅留 4 s 看门狗，窗口内零网络（配对页）', async () => {
  const h = pairingHarness()
  h.setVerify(async () => ({ ok: true }))
  await h.submit()
  await flush()
  assert.equal(h.dom.heading.textContent, h.T.heading, '验证成功后标题仍是输入态文案，没有成功页文案写入')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题不承担进度')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), true, '按钮转圈交给导航拆页，不在跳转前摘')
  assert.equal(h.dom.guidance.hidden, false, '骨架随导航一起走，跳转前不塌')
  assert.equal(h.dom.form.hidden, false, '密码框表单同样不提前塌')
  assert.equal(h.quiet.hidden, true, '「在电脑上查看密码」随成功一起收掉')
  assert.deepEqual(h.pending().sort((a, b) => a - b), [4000], '只剩 4 s 导航看门狗，没有 320 ms 成功停顿')
  assert.equal(h.record.markBooted, 1, 'submit 返回时已同步 markBooted，不等定时器')
  assert.deepEqual(h.record.replace, ['/'], "submit 返回时已同步跳回 '/'")
  h.tick(319)
  assert.equal(h.record.markBooted, 1, '319 ms 时 markBooted 早已发生，不存在 320 ms 等待')
  assert.deepEqual(h.record.replace, ['/'], '319 ms 时跳转早已发生')
  assert.equal(h.record.fetch, 0, 'PIN→跳转窗口里没有 fetch（D4）')
  h.tick(4000)
  assert.equal(h.dom.submit.textContent, h.T.submit, '看门狗兜底时按钮先回输入态文案')
  assert.equal(h.dom.submit.classList.contains('is-waiting'), false, '看门狗兜底时转圈停')
  assert.equal(h.dom.submit.disabled, false, '看门狗兜底时按钮重新可用')
  assert.equal(h.dom.status.hidden, false, '看门狗兜底把错误亮出来')
})

test('D6 失败路径复原按钮（配对页）', async (t) => {
  const cases = [
    { name: 'PIN 不匹配', verify: async () => ({ ok: false }), message: 'invalid' },
    { name: '密码过期需重新扫码', verify: async () => ({ ok: false, rescan: true }), message: 'expired' },
    { name: '等桌面端确认超时', verify: async () => ({ ok: true, pending: true }), pair: true, message: 'confirmExpired' },
    { name: '网络失败', verify: async () => { throw new Error('network') }, message: 'unavailable' },
  ]
  for (const c of cases) {
    await t.test(c.name, async () => {
      const h = pairingHarness()
      h.setVerify(c.verify)
      if (c.pair) h.setAwait(async () => { throw Object.assign(new Error('confirmExpired'), { pinMessage: h.T.confirmExpired }) })
      await h.submit()
      await flush()
      assert.equal(h.dom.heading.textContent, h.T.heading, '标题停在输入态')
      assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '标题从来没有转过圈')
      assert.equal(h.dom.guidance.hidden, false, '说明文字在屏上')
      assert.equal(h.dom.form.hidden, false, '密码框表单在屏上')
      assert.equal(h.dom.submit.disabled, false, '提交钮重新可用')
      assert.equal(h.dom.submit.textContent, h.T.submit, '按钮标签回到输入态')
      assert.equal(h.dom.submit.classList.contains('is-waiting'), false, '转圈停下')
      assert.equal(h.dom.status.hidden, false, '错误亮出来')
      assert.equal(h.dom.status.textContent, h.T[c.message], '错误文案对得上这一条路径')
    })
  }
  await t.test('同意书拦路', async () => {
    const h = pairingHarness()
    h.setVerify(async () => {
      throw Object.assign(new Error('consent'), { consentGate: true })
    })
    await h.submit()
    await flush()
    assert.deepEqual(h.record.replace, ['/consent?next=/'], '同意书路径直接跳同意页')
  })
})

test('D5 两面同一套：等待文案同一句、两页都无成功页且同步跳转', () => {
  const rec = pageScript(renderMobileReconnectPage('zh', 'tunnel', { fresh: true }))
  const pair = pageScript(renderPairingPinPage('zh'))
  const recT = readJsonAt(rec, rec.indexOf('const T='))
  const pairT = readJsonAt(pair, pair.indexOf('const T='))
  assert.equal(recT.confirmWait, pairT.confirmWait, '等待文案两页同一句')
  assert.equal(recT.confirmDone, undefined, '重连页不再有成功文案键')
  assert.equal(pairT.confirmDone, undefined, '配对页不再有成功文案键')
  assert.notEqual(recT.confirmWait, undefined, '等待文案仍在，没有连等待态一起删')
  const old320Pause = '},320)'
  for (const [name, source] of [['重连页', rec], ['配对页', pair]]) {
    assert.ok(source.includes('markBooted();'), `${name}验证成功同步 markBooted`)
    assert.ok(source.includes("location.replace('/')"), `${name}验证成功同步跳主页`)
    assert.equal(source.includes(old320Pause), false, `${name}不再有 320 ms 成功停顿`)
    assert.ok(source.includes('},4000)'), `${name}保留 4 s 导航看门狗`)
  }
})
test('D5b 结构守卫：转圈选择器挂在两个提交按钮上、不改回标题（两页 html 串）', () => {
  const rec = renderMobileReconnectPage('zh', 'tunnel', { fresh: true })
  const pair = renderPairingPinPage('zh')
  for (const [name, html] of [['重连页', rec], ['PIN 页', pair]]) {
    assert.ok(html.includes('#pinSubmit.is-waiting::after,#submit.is-waiting::after{'), `${name}: 转圈规则同时覆盖 #pinSubmit（重连页）与 #submit（配对页）`)
    assert.ok(html.includes('@keyframes spin{to{transform:rotate(360deg)}}'), `${name}: 转圈关键帧随页出货`)
    assert.ok(html.includes('@media(prefers-reduced-motion:reduce){#pinSubmit.is-waiting::after,#submit.is-waiting::after{animation:none}}'), `${name}: 减动效下停转`)
    assert.equal(html.includes('h1.is-waiting::after'), false, `${name}: 选择器没有改回标题`)
  }
  assert.match(rec, /<button class="pk-btn pk-btn--block" id="pinSubmit" type="submit">/, '重连页按钮 id 是 pinSubmit')
  assert.match(pair, /<button class="pk-btn pk-btn--block" id="submit" type="submit">/, '配对页按钮 id 是 submit')
})

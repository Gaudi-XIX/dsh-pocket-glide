// 判据 D1／D2／D3／D6 的行为测试：跑的是出货页里那两份真 `submitPin`（从
// renderMobileReconnectPage() 与 renderPairingPinPage() 的输出里整段切出来），替身只替
// DOM、时钟与网络，不替提交时序——所以这些断言判的是「屏幕上是什么」，不是「源里有什么词」。
//
// 钉四件事（两页各跑一遍，D5：两面同一套）：
//   D1 等待文案只一处——点「连接」到成功之前，屏幕上带等待文案的可见节点恰一个，且是主标题；
//   D2 提交后不残留输入态——说明与密码框当场收掉、提交钮禁用，成功路径的标题从不写回输入文案；
//   D3 成功态——PIN 通过后同步 markBooted + replace('/') 直接进主页，标题不再写成功文案、无 320 ms 停顿，
//      只剩 4 s 导航看门狗；这段路径里没有任何网络调用（D4 的四腿预载与 12 s 竞速不许回到这条路径上）；
//   D6 失败路径零回归——标题／说明／表单／按钮全部复原，错误照旧亮出来，重连页给重试按钮。
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMobileReconnectPage, renderPairingPinPage } from '../lib/pages.js'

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
  // 出货代码用 `$('status').after(node)` 把新按钮挂到状态条后面；替身照做一次真挂载，
  // 这样后面 `$('retryAgain')` 查得到、DOM 里也真有这个节点。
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

// 一张卡：card > [heading, guidance, pinBox>form>[pin, submit], retryBtn, status]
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
  if (spec.retry) {
    const retryBtn = track(makeNode('button', 'retryBtn'))
    content.appendChild(retryBtn)
  }
  const status = track(makeNode('div', 'status'))
  content.appendChild(status)
  pin.value = '123456'
  pinBox.hidden = true
  guidance.hidden = true
  status.hidden = true
  heading.textContent = spec.initialHeading
  guidance.textContent = spec.initialGuidance
  return { all, track, card, content, heading, guidance, lanRisk, pinBox, form, pin, submit, status }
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
    [
      extractFn(source, 'function fail(msg){'),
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

test('D1 等待文案只在主标题一处（重连页）', async () => {
  const h = reconnectHarness()
  h.dom.guidance.textContent = h.T.pinHint
  let release
  h.setVerify(() => new Promise((resolve) => (release = resolve)))
  const running = h.submit()
  await flush()
  const shown = h.dom.all.filter((el) => isVisible(el) && el.textContent.trim() === h.T.confirmWait)
  assert.equal(shown.length, 1, '等待期屏幕上带等待文案的可见节点只能有一个')
  assert.equal(shown[0], h.dom.heading, '那一处必须是主标题')
  assert.equal(h.dom.status.hidden, true, '状态条不再同写等待文案')
  assert.equal(h.dom.status.textContent, '', '状态条在等待期是空的')
  release({ ok: true })
  await running
})

test('D2 提交后输入态让位，成功路径不写回输入文案（重连页）', async () => {
  const h = reconnectHarness()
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
  assert.equal(h.dom.guidance.hidden, true, '说明文字提交后让位')
  assert.equal(h.dom.pinBox.hidden, true, '密码框提交后让位')
  assert.equal(h.dom.submit.disabled, true, '提交钮提交后禁用')
  assert.equal(h.dom.status.hidden, true, '状态条让位')
  assert.deepEqual(seen, [h.T.confirmWait], '标题只写等待态一句，验证成功后不写成功页文案、也没写回输入态')
})

test('D3 验证成功同步进主页，仅留 4 s 看门狗，窗口内零网络（重连页）', async () => {
  const h = reconnectHarness()
  h.setVerify(async () => ({ ok: true }))
  await h.submit()
  await flush()
  assert.equal(h.dom.heading.textContent, h.T.confirmWait, '验证成功后标题停在等待态，没有成功页文案写入')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '成功态不再转圈')
  assert.deepEqual(h.pending().sort((a, b) => a - b), [4000], '只剩 4 s 导航看门狗，没有 320 ms 成功停顿')
  assert.equal(h.record.markBooted, 1, 'submit 返回时已同步 markBooted，不等定时器')
  assert.deepEqual(h.record.replace, ['/'], "submit 返回时已同步跳回 '/'")
  h.tick(319)
  assert.equal(h.record.markBooted, 1, '319 ms 时 markBooted 早已发生，不存在 320 ms 等待')
  assert.deepEqual(h.record.replace, ['/'], '319 ms 时跳转早已发生')
  assert.equal(h.record.fetch, 0, 'PIN→跳转窗口里没有 fetch（D4）')
  assert.equal(h.record.rpc, 0, 'PIN→跳转窗口里没有 rpc（D4）')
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

test('D6 六条失败路径复原输入态（重连页）', async (t) => {
  const cases = [
    // 过期路径在真页上是「换一张静态重新扫码卡」，submitPin 直接 return：按钮不会被重新启用、
    // 也不生成重试按钮（改动前后一致，本卡不动它）——故只断言卡面内容。
    { name: '密码过期需重新扫码', verify: async () => ({ ok: false, rescan: true }), rescan: true },
    { name: 'PIN 不匹配', verify: async () => ({ ok: false }), message: 'invalid' },
    { name: '等桌面端确认超时', verify: async () => ({ ok: true, pending: true }), pair: async () => { throw new Error('timeout') }, message: 'timeout' },
    { name: '网络失败', verify: async () => { throw new Error('network') }, message: 'netFailed' },
    { name: '会话被顶掉', verify: async () => { throw Object.assign(new Error('unauthorized'), { unauthorized: true }) }, message: 'superseded', cleared: true, noRetry: true },
  ]
  for (const c of cases) {
    await t.test(c.name, async () => {
      const h = reconnectHarness()
      h.setVerify(c.verify)
      if (c.pair) h.setAwait(c.pair)
      await h.submit()
      await flush()
      if (c.rescan) {
        assert.ok(h.dom.content.innerHTML.includes(h.T.rescanHeading), '过期路径换成了重新扫码卡')
        assert.equal(h.dom.status.hidden, true, '过期路径不亮错误条')
        assert.equal(h.dom.all.some((el) => el.id === 'retryAgain'), false, '过期路径不生成重试按钮')
        return
      }
      assert.equal(h.dom.heading.textContent, h.T.heading, '标题回到输入态')
      assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '转圈停下')
      assert.equal(h.dom.guidance.hidden, false, '说明文字回来')
      assert.equal(h.dom.pinBox.hidden, false, '密码框回来')
      assert.equal(h.dom.submit.disabled, false, '提交钮重新可用')
      assert.equal(h.dom.status.hidden, false, '错误亮出来')
      const expected = { invalid: h.T.invalid, timeout: h.T.timeout, netFailed: h.T.netFailed, superseded: h.T.superseded }[c.message]
      assert.equal(h.dom.status.textContent, expected, '错误文案对得上这一条路径')
      // 被顶掉这条在真页上先 return：不生成重试按钮（showPin 已经把密码框递回手上，
      // 改动前后一致）；其余四条失败路径都会生成一次 retryAgain。
      if (!c.noRetry) assert.ok(h.dom.all.some((el) => el.id === 'retryAgain'), '重连页给出重试按钮')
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

test('D2/D6 LAN 警告段随 PIN 提交让位，失败后复原（重连页）', async (t) => {
  // LAN 档模板里除 #guidance 外还有一条「局域网走明文传输」警告段（design §2 之外的第二条
  // 说明文字）。D2 要求等待期与成功期屏幕上只剩标题一句，所以它也必须一并收掉，失败时再复原。
  await t.test('提交瞬间收掉，成功态不回来', async () => {
    const h = reconnectHarness('lan')
    assert.ok(h.dom.lanRisk, 'LAN 档 DOM 里有警告段节点')
    assert.ok(h.source.length > 0, '脚本块取到')
    const html = renderMobileReconnectPage('zh', 'lan', { fresh: true })
    assert.match(html, /<p class="guidance" id="lanRisk" style="margin-top:10px;font-size:12\.5px">/, '真页给警告段挂了 id="lanRisk"')
    assert.ok(html.includes('#pinBox[hidden],#retryBtn[hidden],#guidance[hidden],#lanRisk[hidden]{display:none}'), '真页 CSS 让 #lanRisk[hidden] 真的不显示')
    assert.equal(h.dom.lanRisk.hidden, false, '警告段出生可见')
    h.setVerify(async () => ({ ok: true }))
    await h.submit()
    await flush()
    assert.equal(h.dom.lanRisk.hidden, true, '提交瞬间警告段让位（D2）')
    assert.equal(h.dom.heading.textContent, h.T.confirmWait, '成功态标题停在等待文案，不再写成功页文案')
    const shown = h.dom.all.filter((el) => isVisible(el) && (el === h.dom.guidance || el === h.dom.lanRisk || el.textContent.trim() === h.T.lanRisk))
    assert.deepEqual(shown, [], '成功态屏上不留任何说明文字（含 LAN 警告）')
  })
  await t.test('失败路径复原，警告段回到屏上', async () => {
    const h = reconnectHarness('lan')
    h.setVerify(async () => {
      throw new Error('network')
    })
    await h.submit()
    await flush()
    assert.equal(h.dom.heading.textContent, h.T.pinHeading, '标题回到输入态')
    assert.equal(h.dom.lanRisk.hidden, false, '失败后警告段复原（D6）')
    assert.equal(h.dom.guidance.hidden, false, '说明文字一并复原')
    assert.equal(h.dom.pinBox.hidden, false, '密码框一并复原')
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

test('D1 等待文案只在主标题一处（配对页）', async () => {
  const h = pairingHarness()
  let release
  h.setVerify(() => new Promise((resolve) => (release = resolve)))
  const running = h.submit()
  await flush()
  const shown = h.dom.all.filter((el) => isVisible(el) && el.textContent.trim() === h.T.confirmWait)
  assert.equal(shown.length, 1, '等待期屏幕上带等待文案的可见节点只能有一个')
  assert.equal(shown[0], h.dom.heading, '那一处必须是主标题')
  assert.equal(h.dom.status.hidden, true, '状态条不再同写等待文案')
  assert.equal(h.dom.status.textContent, '', '状态条在等待期是空的')
  release({ ok: true })
  await running
})

test('D2 提交后输入态让位，成功路径不写回输入文案（配对页）', async () => {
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
  assert.equal(h.dom.guidance.hidden, true, '说明文字提交后让位')
  assert.equal(h.dom.form.hidden, true, '密码框表单提交后让位')
  assert.equal(h.dom.submit.disabled, true, '提交钮提交后禁用')
  assert.equal(h.dom.status.hidden, true, '状态条让位')
  assert.deepEqual(seen, [h.T.confirmWait], '标题只写等待态一句，验证成功后不写成功页文案、也没写回输入态')
})

test('D3 验证成功同步进主页，仅留 4 s 看门狗，窗口内零网络（配对页）', async () => {
  const h = pairingHarness()
  h.setVerify(async () => ({ ok: true }))
  await h.submit()
  await flush()
  assert.equal(h.dom.heading.textContent, h.T.confirmWait, '验证成功后标题停在等待态，没有成功页文案写入')
  assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '成功态不再转圈')
  assert.equal(h.quiet.hidden, true, '「在电脑上查看密码」随成功一起收掉')
  assert.deepEqual(h.pending().sort((a, b) => a - b), [4000], '只剩 4 s 导航看门狗，没有 320 ms 成功停顿')
  assert.equal(h.record.markBooted, 1, 'submit 返回时已同步 markBooted，不等定时器')
  assert.deepEqual(h.record.replace, ['/'], "submit 返回时已同步跳回 '/'")
  h.tick(319)
  assert.equal(h.record.markBooted, 1, '319 ms 时 markBooted 早已发生，不存在 320 ms 等待')
  assert.deepEqual(h.record.replace, ['/'], '319 ms 时跳转早已发生')
  assert.equal(h.record.fetch, 0, 'PIN→跳转窗口里没有 fetch（D4）')
})

test('D6 五条失败路径复原输入态（配对页）', async (t) => {
  const cases = [
    { name: 'PIN 不匹配', verify: async () => ({ ok: false }), message: 'invalid' },
    { name: '密码过期需重新扫码', verify: async () => ({ ok: false, rescan: true }), message: 'expired' },
    { name: '等桌面端确认超时', verify: async () => ({ ok: true, pending: true }), pair: async () => { throw new Error('timeout') }, message: 'timeout' },
    { name: '网络失败', verify: async () => { throw new Error('network') }, message: 'unavailable' },
  ]
  for (const c of cases) {
    await t.test(c.name, async () => {
      const h = pairingHarness()
      h.setVerify(c.verify)
      if (c.pair) h.setAwait(c.pair)
      await h.submit()
      await flush()
      assert.equal(h.dom.heading.textContent, h.T.heading, '标题回到输入态')
      assert.equal(h.dom.heading.classList.contains('is-waiting'), false, '转圈停下')
      assert.equal(h.dom.guidance.hidden, false, '说明文字回来')
      assert.equal(h.dom.form.hidden, false, '密码框表单回来')
      assert.equal(h.dom.submit.disabled, false, '提交钮重新可用')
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
// fix-pocket-question-composer-rerender: the question composer must keep the
// custom-answer textarea alive across repaints of the SAME card. The page is one
// big template literal, so (house pattern, test/pages-state-reset.test.js) the
// REAL functions are lifted out of the rendered asset and run against a mini DOM
// whose innerHTML parses the REAL questionCardHtml() markup — the node-identity
// assertions below are only as good as that markup, and the countdown test owns
// the markup itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets, questionCardScript } from '../lib/pages.js'

const page = mobilePageAssets({ locale: 'zh' }).js
// questionCardHtml ships to the page via questionCardScript() (toString), not
// inside the js asset — take it from the same source the phone gets.
const CARD = questionCardScript()

function extractFunction(text, name) {
  const start = text.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

function assertSpliceable(text, label) {
  assert.ok(!text.includes('`'), `${label} must not carry a backtick`)
  assert.ok(!text.includes('${'), `${label} must not carry a template hole`)
}

const RQ = extractFunction(page, 'renderQuestionComposer')
const KEY = extractFunction(page, 'questionMountKey')
const MOUNT = extractFunction(page, 'mountQuestionCard')
const APPLY = extractFunction(page, 'applyQuestionDraft')
const PAINT = extractFunction(page, 'paintQuestionCardState')
const CLOCK = extractFunction(page, 'countdownText')
const ADVANCE = extractFunction(page, 'advanceQuestion')
const SUBMIT = 'async ' + extractFunction(page, 'submitQuestionAnswers')
const oninputStart = page.indexOf("$('questionComposer').oninput=")
const oninputEnd = page.indexOf("$('questionComposer').onkeydown=")
assert.ok(oninputStart >= 0 && oninputEnd > oninputStart, 'the oninput wiring must exist')
const ONINPUT = page.slice(oninputStart, oninputEnd)
// CARD ships with the page's own comments (toString), so it may carry backticks —
// it is interpolated as a VALUE here, not grabbed from inside a template literal.
;[RQ, KEY, MOUNT, APPLY, PAINT, CLOCK, ADVANCE, SUBMIT, ONINPUT].forEach((body, at) =>
  assertSpliceable(body, `question sandbox piece #${at}`),
)

// ---------------------------------------------------------------- mini DOM

function decode(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function parseInto(parent, html) {
  const stack = [parent]
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)(\/?)\s*>|([^<]+)/g
  let m
  while ((m = re.exec(html))) {
    if (m[5] !== undefined) {
      stack[stack.length - 1].children.push({ text: true, textContent: decode(m[5]) })
      continue
    }
    if (m[1]) {
      stack.pop()
      continue
    }
    const node = makeNode(m[2].toLowerCase())
    const attrRe = /([a-zA-Z-]+)(?:="([^"]*)")?/g
    let am
    while ((am = attrRe.exec(m[3] || ''))) node.attrs[am[1]] = decode(am[2] ?? '')
    if (node.attrs.class) node.attrs.class.split(/\s+/).filter(Boolean).forEach((c) => node._classes.add(c))
    const top = stack[stack.length - 1]
    top.children.push(node)
    node.parentNode = top
    if (!m[4]) stack.push(node)
  }
}

function makeNode(tag) {
  const node = {
    tag,
    attrs: {},
    children: [],
    textContent: '',
    value: '',
    disabled: false,
    hidden: false,
    parentNode: null,
    _classes: new Set(),
  }
  Object.defineProperty(node, 'className', {
    get: () => [...node._classes].join(' '),
    set: (v) => {
      node._classes = new Set(String(v).split(' ').filter(Boolean))
    },
  })
  Object.defineProperty(node, 'innerHTML', {
    get: () => '',
    set: (v) => {
      node.children = []
      parseInto(node, String(v))
    },
  })
  node.classList = {
    add: (...cs) => cs.forEach((c) => node._classes.add(c)),
    remove: (...cs) => cs.forEach((c) => node._classes.delete(c)),
    toggle: (c, force) => {
      const on = force === undefined ? !node._classes.has(c) : !!force
      if (on) node._classes.add(c)
      else node._classes.delete(c)
      return on
    },
    contains: (c) => node._classes.has(c),
  }
  node.setAttribute = (k, v) => {
    node.attrs[k] = v
  }
  node.appendChild = (child) => {
    node.children.push(child)
    child.parentNode = node
    return child
  }
  node.insertBefore = (child, ref) => {
    const at = node.children.indexOf(ref)
    node.children.splice(at < 0 ? node.children.length : at, 0, child)
    child.parentNode = node
    return child
  }
  node.removeChild = (child) => {
    const at = node.children.indexOf(child)
    if (at >= 0) node.children.splice(at, 1)
    child.parentNode = null
    return child
  }
  node.querySelectorAll = (sel) =>
    walk(node).filter((el) => String(sel).split(',').some((s) => matches(el, s.trim())))
  node.querySelector = (sel) => node.querySelectorAll(sel)[0] || null
  node.remove = () => node.parentNode && node.parentNode.removeChild(node)
  const camel = (k) => k.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())
  node.dataset = new Proxy(
    {},
    {
      get: (t, k) =>
        node.attrs['data-' + String(k).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())],
      set: (t, k, v) => {
        node.attrs[camel('data-' + String(k))] = String(v)
        return true
      },
    },
  )
  return node
}

function matches(el, sel) {
  if (sel === 'button') return el.tag === 'button'
  if (sel[0] === '#') return el.attrs.id === sel.slice(1)
  if (sel[0] === '.') return el._classes.has(sel.slice(1))
  if (sel[0] === '[') {
    const m = sel.slice(1, -1).match(/^([a-zA-Z-]+)(?:="([^"]*)")?$/)
    if (!m) return false
    return m[2] === undefined ? m[1] in el.attrs : el.attrs[m[1]] === m[2]
  }
  return el.tag === sel
}

function walk(node) {
  const out = []
  for (const child of node.children) {
    if (child.text) continue
    out.push(child, ...walk(child))
  }
  return out
}

// ---------------------------------------------------------------- world

const LABELS = {
  questionNeeded: '需要你决定',
  questionProgress: '题',
  questionCollapse: '收起',
  cancelQuestions: '取消',
  customAnswer: '其他回答',
  customPlaceholder: '说说你的想法',
  previous: '上一题',
  skip: '跳过',
  submitAnswer: '提交',
  next: '下一题',
  answering: '提交中',
  takeTime: '慢慢回答',
  recommended: '推荐',
  chooseAnswer: '选一个',
  chooseAnswerMulti: '至少选一个',
  questionContinued: '已继续',
  questionTimeKept: '不催',
  questionEngaged: '已停表',
  questionTimeLeft: '剩余 {m}:{s}',
}

function buildWorld() {
  const host = makeNode('div')
  const errors = []
  const rpcCalls = []
  const findId = (id) => walk(host).find((el) => el.attrs.id === id) || null
  const build = new Function(
    '$', 'document', 'L', 'esc', 'markdown', 'activityIcon', 'syncQuestionTicker', 'rpcCalls', 'errors',
    `${RQ}\n${KEY}\n${MOUNT}\n${APPLY}\n${PAINT}\n${CLOCK}\n${CARD}\n${ADVANCE}\n${SUBMIT}\n${ONINPUT}
     let pendingQuestion=null,questionIndex=0,questionDrafts={},questionBusy=false,questionCollapsed=false,questionMounted=null
     let composer={hidden:false},lastHistoryKey=''
     function questionDraft(q){return questionDrafts[q.id]||(questionDrafts[q.id]={selected:[],custom:'',skipped:false,pick:undefined})}
     async function rpc(method,payload){rpcCalls.push({method,payload});return {}}
     async function loadHistory(){}
     function showError(id,e){errors.push({id,e})}
     function engageQuestionCard(){}
     return {
       render:renderQuestionComposer, advance:advanceQuestion, submit:submitQuestionAnswers,
       oninput:$('questionComposer').oninput,
       setCard:(c)=>{pendingQuestion=c},
       get idx(){return questionIndex}, set idx(v){questionIndex=v},
       get busy(){return questionBusy},
       get collapsed(){return questionCollapsed}, set collapsed(v){questionCollapsed=v},
       drafts:()=>questionDrafts, mounted:()=>questionMounted,
     }`,
  )
  const api = build(
    (name) =>
      name === 'questionComposer' ? host : name === 'composer' ? { hidden: false } : findId(name),
    {
      createElement: (tag) => makeNode(tag.toLowerCase()),
      body: { classList: { add() {}, remove() {} }, style: { setProperty() {} } },
    },
    LABELS,
    (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    (v) => String(v),
    () => 'icon',
    () => {},
    rpcCalls,
    errors,
  )
  // the Function body cannot close over the outer host directly; patch the two
  // placeholder tokens the same way the page wires the real handlers.
  return { api, host, errors, rpcCalls, custom: () => findId('questionCustom') }
}

function liveCard() {
  return {
    rpcId: 'r1',
    sessionId: 's1',
    questions: [
      { id: 'q1', question: 'Proceed?', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: 'And then?', options: [{ label: 'A' }, { label: 'B' }] },
    ],
  }
}

function optionOf(host, index) {
  return host.querySelectorAll('[data-option-index]').find((el) => Number(el.attrs['data-option-index']) === index)
}

// ---------------------------------------------------------------- T4.2 identity

test('same-card repaint keeps the custom textarea node, its value and its draft', () => {
  const w = buildWorld()
  w.api.setCard(liveCard())
  w.api.render()
  const first = w.custom()
  assert.ok(first, 'the mount path builds the card')
  first.value = 'typed by hand'
  w.api.render()
  assert.equal(w.custom(), first, 'a second render on the same card never replaces the textarea')
  assert.equal(first.value, 'typed by hand', 'and the typed text is not written back over')
  const key = w.api.mounted() && w.api.mounted().key
  assert.equal(key, 's1|rpc:r1|0', 'the mount key is session + card identity + question index')
})

test('a whole-card rebuild happens exactly once per card identity', () => {
  const w = buildWorld()
  w.api.setCard(liveCard())
  w.api.render()
  w.api.render()
  w.api.render()
  assert.equal(w.host.querySelectorAll('#questionCustom').length, 1, 'no duplicate custom boxes')
})

// ---------------------------------------------------------------- T4.4 identity of bot cards

test('two bot cards in one session each mount on their own identity', () => {
  const w = buildWorld()
  w.api.setCard({ bot: true, questionId: 'b1', sessionId: 's1', questions: [{ id: 'q1', question: 'One?', options: [] }] })
  w.api.render()
  const first = w.custom()
  first.value = 'draft for one'
  w.api.setCard({ bot: true, questionId: 'b2', sessionId: 's1', questions: [{ id: 'q2', question: 'Two?', options: [] }] })
  w.api.render()
  const second = w.custom()
  assert.notEqual(second, first, 'a different questionId must mount, not repaint')
  assert.equal(second.value, '', 'the new card does not inherit the previous draft')
  assert.equal(w.api.mounted().key, 's1|bot:b2|0')
})

// ---------------------------------------------------------------- T4.3 defect mirrors

test('typing then picking keeps both: highlight and custom text coexist', () => {
  const w = buildWorld()
  const card = liveCard()
  w.api.setCard(card)
  w.api.render()
  const box = w.custom()
  w.api.oninput({ target: { id: 'questionCustom', value: 'typed' } })
  w.custom().value = 'typed'
  assert.equal(w.api.drafts().q1.custom, 'typed')
  assert.equal(w.api.drafts().q1.pick, 'custom', 'the last action was typing')
  assert.equal(w.api.drafts().q1.selected.length, 0, 'typing no longer clears the picked options')
  // now pick option A: the click path records the pick without clearing custom
  const draft = w.api.drafts().q1
  draft.selected = ['A']
  draft.pick = 'option'
  w.api.render()
  assert.equal(w.custom(), box, 'picking an option never replaces the textarea')
  assert.equal(box.value, 'typed', 'and its text survives the repaint')
  assert.ok(optionOf(w.host, 0).classList.contains('selected'), 'the picked option is highlighted')
  assert.ok(!optionOf(w.host, 1).classList.contains('selected'))
})

test('picking then typing keeps the highlight on screen', () => {
  const w = buildWorld()
  w.api.setCard(liveCard())
  w.api.render()
  const draft = w.api.drafts().q1
  draft.selected = ['A']
  draft.pick = 'option'
  w.api.render()
  w.api.oninput({ target: { id: 'questionCustom', value: 'typed over' } })
  assert.equal(draft.pick, 'custom')
  w.api.render()
  assert.ok(optionOf(w.host, 0).classList.contains('selected'), 'typing no longer strips the highlight')
  assert.equal(optionOf(w.host, 0).querySelector('.option-control').textContent, '✓')
})

// ---------------------------------------------------------------- T4.5 page turn

test('turning to the next question mounts the new draft, not the old one', () => {
  const w = buildWorld()
  const card = liveCard()
  w.api.setCard(card)
  w.api.render()
  w.custom().value = 'first answer'
  const first = w.custom()
  w.api.advance(false)
  assert.equal(w.api.idx, 1)
  const second = w.custom()
  assert.notEqual(second, first, 'the page turn mounts a fresh textarea')
  assert.equal(second.value, '', 'the new question starts from its own (empty) draft')
  assert.equal(w.api.drafts().q1.custom, 'first answer', 'the old draft kept its text for the way back')
  assert.equal(w.api.mounted().key, 's1|rpc:r1|1')
})

// ---------------------------------------------------------------- T3.2 submit normalization

async function submitWith(pick) {
  const w = buildWorld()
  w.api.setCard(liveCard())
  w.api.drafts().q1 = { selected: ['A'], custom: ' typed ', skipped: false, pick }
  await w.api.submit()
  assert.equal(w.rpcCalls.length, 1)
  assert.equal(w.rpcCalls[0].method, 'interaction.answer')
  return w.rpcCalls[0].payload.answers[0]
}

test('single-select submit follows the last action', async () => {
  assert.deepEqual(await submitWith('option'), { id: 'q1', selected: ['A'], custom: ' typed ' })
  assert.deepEqual(await submitWith('custom'), { id: 'q1', selected: ['typed'], custom: ' typed ' })
  assert.deepEqual(await submitWith(undefined), { id: 'q1', selected: [], custom: ' typed ' })
})

test('multi-select submit keeps the picked options and appends custom', async () => {
  const w = buildWorld()
  w.api.setCard({
    rpcId: 'r1',
    sessionId: 's1',
    questions: [{ id: 'q1', question: 'Which?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }],
  })
  w.api.drafts().q1 = { selected: ['A', 'B'], custom: 'also this', skipped: false, pick: 'option' }
  await w.api.submit()
  assert.deepEqual(w.rpcCalls[0].payload.answers[0], { id: 'q1', selected: ['A', 'B'], custom: 'also this' })
})

// ---------------------------------------------------------------- T1.3 paint bits

test('the paint path syncs collapse, countdown and take-time in place', () => {
  const w = buildWorld()
  const card = liveCard()
  w.api.setCard(card)
  w.api.render()
  const shell = w.host.querySelector('.question-shell')
  const before = w.custom()
  w.api.collapsed = true
  w.api.render()
  assert.equal(w.custom(), before, 'collapse repaints in place')
  assert.ok(shell.classList.contains('is-collapsed'), 'the shell carries the collapsed class')
  assert.equal(w.host.querySelector('.question-countdown'), null, 'no clock, no countdown node')
  assert.equal(w.host.querySelector('[data-question-action="take-time"]'), null)
  card.countdown = { running: true, paused: false, continued: false, fired: false, remainingMs: 60000, deadline: 1 }
  w.api.render()
  const cd = w.host.querySelector('.question-countdown')
  assert.ok(cd, 'a running clock inserts its node')
  assert.ok(w.host.querySelector('[data-question-action="take-time"]'), 'and the take-time button')
  assert.equal(cd.textContent, '剩余 1:00')
  card.countdown = null
  w.api.render()
  assert.equal(w.host.querySelector('.question-countdown'), null, 'and it is removed without a rebuild')
})

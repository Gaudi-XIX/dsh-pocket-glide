// R2 probe for change 2026-11-18-fix-pocket-reentry-flicker-repaint (apply task T5).
// Artifact: the shipped page js (`mobilePageAssets({locale:'zh'}).js`). The real
// paintMessages / paintDiff / renderOlderButton / syncTurnStatus bodies are spliced out of
// that artifact and run against a minimal DOM stub, so the assertions measure the shipped
// logic and nothing here re-implements it.
// R2 criterion (ui-pocket-glide-reentry-sync-criteria-20261115.md:35-38): between the
// snapshot frame and the catch-up frame the transcript must not be repainted whole —
// the rendered .message node identity is kept and the covering innerHTML= assignment
// count does not move. The catch-up frame in this probe deliberately grows the head
// (the "older" button appears), because that is what the real re-entry window looks
// like: a head change must not be a reason to throw the rows away.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const NL = String.fromCharCode(10)
const js = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(hay, name) {
  let start = hay.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, 'function ' + name + ' not found in the shipped js')
  if (hay.slice(start - 6, start) === 'async ') start -= 6
  // Walk the parameter list first: paintMessages has a default parameter
  // (`opts={}`), so the first brace in the signature is not the body opener.
  let j = hay.indexOf('(', start)
  let paren = 0
  for (; j < hay.length; j += 1) {
    if (hay[j] === '(') paren += 1
    else if (hay[j] === ')') { paren -= 1; if (paren === 0) break }
  }
  j = hay.indexOf('{', j)
  assert.notEqual(j, -1, 'body opener missing for ' + name)
  let depth = 0
  for (; j < hay.length; j += 1) {
    if (hay[j] === '{') depth += 1
    else if (hay[j] === '}') { depth -= 1; if (depth === 0) return hay.slice(start, j + 1) }
  }
  throw new Error('unbalanced braces extracting ' + name)
}

// --- minimal DOM stub ------------------------------------------------------
// Only the shapes the paint path touches: dataset, outerHTML get/set, direct-child
// selectors (:scope > .cls), insertAdjacentHTML, remove(), innerHTML set (counted).

function parseMeta(attrs) {
  const className = (/class="([^"]*)"/.exec(attrs) || [, ''])[1]
  const dataset = {}
  const re = /data-([a-z0-9-]+)="([^"]*)"/g
  let m
  while ((m = re.exec(attrs))) dataset[m[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = m[2]
  return { className, dataset }
}

function makeNode(tag, attrs, raw) {
  const meta = parseMeta(attrs)
  const node = {
    tag, className: meta.className, dataset: meta.dataset,
    children: [], parent: null, rawHtml: raw, htmlSets: 0, htmlWrites: 0,
    textContent: '', scrollTop: 0, scrollHeight: 1000, clientHeight: 400,
  }
  node.getBoundingClientRect = () => ({ top: 0, bottom: 10 })
  Object.defineProperty(node, 'outerHTML', {
    get() { return this.rawHtml },
    set(v) {
      this.htmlWrites += 1
      this.rawHtml = String(v)
      const next = parseMeta((/^<[^>]*>/.exec(this.rawHtml) || [''])[0])
      this.className = next.className
      this.dataset = next.dataset
    },
  })
  Object.defineProperty(node, 'innerHTML', {
    get() { return this.rawHtml },
    set(v) {
      this.htmlSets += 1
      this.rawHtml = String(v)
      this.children = parseList(this.rawHtml)
      for (const child of this.children) child.parent = this
    },
  })
  node.insertAdjacentHTML = (pos, html) => {
    const fresh = parseList(String(html))
    if (pos === 'afterbegin' || pos === 'beforeend') {
      if (pos === 'afterbegin') node.children.unshift(...fresh)
      else node.children.push(...fresh)
      for (const child of fresh) child.parent = node
      return fresh
    }
    if (pos === 'beforebegin' || pos === 'afterend') {
      const parent = node.parent
      assert.ok(parent, 'insertAdjacentHTML(' + pos + ') on a detached node')
      const at = parent.children.indexOf(node)
      assert.notEqual(at, -1, 'insertAdjacentHTML(' + pos + ') on a node the parent does not own')
      parent.children.splice(pos === 'beforebegin' ? at : at + 1, 0, ...fresh)
      for (const child of fresh) child.parent = parent
      return fresh
    }
    throw new Error('unsupported position ' + pos)
  }
  node.insertAdjacentElement = (pos, el) => {
    assert.equal(pos, 'afterbegin', 'probe stub only supports insertAdjacentElement(afterbegin)')
    node.children.unshift(el)
    el.parent = node
    return el
  }
  node.remove = () => {
    const parent = node.parent
    if (!parent) return
    const at = parent.children.indexOf(node)
    if (at !== -1) parent.children.splice(at, 1)
    node.parent = null
  }
  node.querySelectorAll = (sel) => selectChildren(node, sel)
  node.querySelector = (sel) => selectChildren(node, sel)[0] || null
  return node
}

function hasClass(node, cls) {
  return (' ' + String(node.className || '') + ' ').indexOf(' ' + cls + ' ') !== -1
}

function selectChildren(node, sel) {
  const scoped = /^:scope\s*>\s*\.([\w-]+)$/.exec(String(sel).trim())
  const bare = /^\.([\w-]+)$/.exec(String(sel).trim())
  const cls = scoped ? scoped[1] : bare ? bare[1] : null
  assert.ok(cls, 'probe stub only supports class selectors, got: ' + sel)
  return node.children.filter((child) => hasClass(child, cls))
}

function parseList(html) {
  const out = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    const open = /^<([a-zA-Z][\w-]*)([^>]*)>/.exec(html.slice(lt))
    if (!open) { i = lt + 1; continue }
    const tag = open[1].toLowerCase()
    const tagEnd = lt + open[0].length
    if (/\/\s*$/.test(open[2])) {
      out.push(makeNode(tag, open[2], html.slice(lt, tagEnd)))
      i = tagEnd
      continue
    }
    const re = new RegExp('<(/?)' + tag + '\\b([^>]*)>', 'g')
    re.lastIndex = tagEnd
    let depth = 1
    let closed = false
    let m
    while ((m = re.exec(html))) {
      if (m[1] === '/') {
        depth -= 1
        if (depth === 0) {
          const closeEnd = m.index + m[0].length
          out.push(makeNode(tag, open[2], html.slice(lt, closeEnd)))
          i = closeEnd
          closed = true
          break
        }
      } else if (!/\/\s*$/.test(m[2])) depth += 1
    }
    assert.ok(closed, 'probe stub could not balance <' + tag + '> in ' + html.slice(lt, lt + 60))
  }
  return out
}

// --- sandbox: real paint bodies + stubbed neighbours ------------------------

const sigDecl = (() => {
  const decl = 'let pr=null;'
  assert.notEqual(js.indexOf(decl), -1, 'paint signature declaration (' + decl + ') not found in the shipped js')
  return decl
})()

function buildPaint(box, state) {
  const body = [
    extractFunction(js, 'paintMessages'),
    extractFunction(js, 'paintDiff'),
    extractFunction(js, 'renderOlderButton'),
    extractFunction(js, 'syncTurnStatus'),
    sigDecl,
    NL + 'return {paintMessages:paintMessages,paintDiff:paintDiff}',
  ].join(NL)
  const stubs = {
    $: (id) => (id === 'messages' ? box : null),
    renderMessage: (m) => '<div class="message ' + m.role + '">' + m.text + '</div>',
    earlierPartsHtml: () => state.earlierHtml || '',
    olderButtonHtml: () => state.olderButtonHtml || '',
    statusLineHtml: () => '',
    statusLabel: () => 'working',
    syncTurnStatusLabel: () => {},
    startTurnStatusTimer: () => {},
    stopTurnStatusTimer: () => {},
    bindOpenState: () => {},
    paintProbe: () => {},
    markHistoryTail: () => {},
    noteSessionMessageAt: () => {},
    lastMessageTimeOf: () => 0,
    isNearBottom: () => true,
    readTranscriptAnchor: () => null,
    restoreTranscriptAnchor: () => false,
    syncScrollAnchors: () => {},
    programmaticScroll: () => {},
    probeMark: () => {},
    settleTailStick: () => {},
    agentRunning: false,
    pendingQuestion: null,
    followStream: true,
    skipAnchorOnce: false,
    activeSession: 's1',
  }
  const names = Object.keys(stubs)
  const fn = new Function(...names, body)
  return fn(...names.map((name) => stubs[name]))
}

function newBox() {
  const box = makeNode('div', 'class="messages"', '')
  return box
}

function rows(box) {
  return box.querySelectorAll(':scope > .message')
}

const msg = (seq, role, text) => ({ role, text: text || 'm' + seq, _seq: seq })
const SNAPSHOT = [msg(1, 'user'), msg(2, 'assistant'), msg(3, 'user')]
const CATCHUP = SNAPSHOT.concat([msg(4, 'assistant'), msg(5, 'user')])
const OLDER_BUTTON = '<button class="older-row" data-older="1"><span class="older-spin" aria-hidden="true"></span>older</button>'
const EARLIER_PAGE = '<div class="message msg-hist user">e1</div><div class="message msg-hist user">e2</div>'

// --- R2 probes -------------------------------------------------------------

test('R2 probe: snapshot -> catch-up keeps every rendered row node and never re-assigns innerHTML', () => {
  const box = newBox()
  const state = { olderButtonHtml: '' }
  const paint = buildPaint(box, state)

  // Frame 1 — the cached snapshot frame: three rows, no older button yet.
  paint.paintMessages(box, SNAPSHOT, { sticky: false, sideEffects: true })
  const first = rows(box)
  assert.equal(first.length, 3, 'snapshot frame paints three .message rows')
  assert.equal(box.htmlSets, 1, 'the first paint is the one covering assignment (nothing to keep yet)')
  const refs = first.slice()

  // Frame 2 — the catch-up frame: two more rows at the tail AND the older button
  // appearing at the head (the real re-entry shape).
  state.olderButtonHtml = OLDER_BUTTON
  paint.paintMessages(box, CATCHUP, { sticky: false, sideEffects: true })
  const second = rows(box)

  // The two R2 criteria are collected together so a mutated implementation fails
  // both here in one run, instead of stopping at the first assertion.
  const problems = []
  if (box.htmlSets !== 1) problems.push('the catch-up frame made ' + box.htmlSets + ' covering innerHTML= assignment(s), expected 1')
  if (second.length !== 5) problems.push('expected two rows appended at the tail, got ' + second.length)
  for (let i = 0; i < refs.length; i += 1) {
    if (second[i] !== refs[i]) problems.push('row ' + i + ' lost its rendered node (identity, not just equal html)')
    if (refs[i].htmlWrites !== 0) problems.push('row ' + i + ' was rewritten through outerHTML ' + refs[i].htmlWrites + ' time(s)')
  }
  assert.deepEqual(problems, [], 'R2 criteria for the snapshot -> catch-up window')
  if (second.length === 5) {
    assert.equal(second[3].rawHtml, '<div class="message assistant">m4</div>', 'the new tail row carries the catch-up html')
    assert.equal(second[4].rawHtml, '<div class="message user">m5</div>', 'the second new tail row carries the catch-up html')
  }
  assert.equal(box.querySelectorAll(':scope > .older-row').length, 1, 'the appearing head button was inserted surgically')
})

test('R2 probe: repainting the same catch-up frame is a no-op (idempotent diff)', () => {
  const box = newBox()
  const state = { olderButtonHtml: '' }
  const paint = buildPaint(box, state)
  paint.paintMessages(box, SNAPSHOT, { sticky: false, sideEffects: true })
  state.olderButtonHtml = OLDER_BUTTON
  paint.paintMessages(box, CATCHUP, { sticky: false, sideEffects: true })
  const afterCatchup = rows(box).slice()

  paint.paintMessages(box, CATCHUP, { sticky: false, sideEffects: true })
  const again = rows(box)
  assert.equal(box.htmlSets, 1, 'still no covering assignment')
  assert.equal(again.length, 5)
  for (let i = 0; i < afterCatchup.length; i += 1) assert.equal(again[i], afterCatchup[i], 'row ' + i + ' untouched on the repeat')
  assert.equal(box.querySelectorAll(':scope > .older-row').length, 1, 'the head button is not duplicated')
})

test('R2 probe: only the changed row is rewritten; its neighbours keep identity', () => {
  const box = newBox()
  const state = { olderButtonHtml: '' }
  const paint = buildPaint(box, state)
  paint.paintMessages(box, SNAPSHOT, { sticky: false, sideEffects: true })
  const before = rows(box).slice()

  const edited = [msg(1, 'user'), msg(2, 'assistant', 'edited'), msg(3, 'user')]
  paint.paintMessages(box, edited, { sticky: false, sideEffects: true })
  const after = rows(box)
  assert.equal(box.htmlSets, 1, 'a same-shape content edit does not fall back to a covering assignment')
  assert.equal(after[0], before[0], 'row 0 kept its node')
  assert.equal(after[1].htmlWrites, 1, 'row 1 was the only row rewritten')
  assert.equal(after[2], before[2], 'row 2 kept its node')
  assert.equal(after[1].rawHtml, '<div class="message assistant">edited</div>', 'row 1 carries the edited html')
})

test('R2 probe: a box without real DOM takes the covering assignment every time (D2 fallback intact)', () => {
  // A legacy/measure box: no rows to read back. The diff gate must refuse it and the
  // original whole-repaint path must run.
  const plain = { scrollHeight: 1000, scrollTop: 0, clientHeight: 400, querySelectorAll: () => [] }
  let sets = 0
  Object.defineProperty(plain, 'innerHTML', {
    get() { return '' },
    set() { sets += 1 },
  })
  const paint = buildPaint(plain, {})
  paint.paintMessages(plain, SNAPSHOT, { sticky: false })
  paint.paintMessages(plain, CATCHUP, { sticky: false })
  assert.equal(sets, 2, 'no rows to compare -> the original whole-repaint path runs on every paint')
})

test('R2 probe: a row-count change against the stored signature falls back instead of mis-diffing', () => {
  // paintOlder prepends older messages without going through paintMessages, so the
  // stored signature is stale in count. Positional diffing would rewrite the wrong
  // rows there; the count gate must refuse and let the covering path run.
  const box = newBox()
  const state = { olderButtonHtml: '' }
  const paint = buildPaint(box, state)
  paint.paintMessages(box, SNAPSHOT, { sticky: false, sideEffects: true })
  const before = rows(box).slice()

  // Simulate the prepend paintOlder does: a new older row at the head, painted outside
  // paintMessages so the signature still describes three rows.
  rows(box)[0].insertAdjacentHTML('beforebegin', '<div class="message user">older</div>')
  assert.equal(rows(box).length, 4, 'the prepend really grew the transcript')

  paint.paintMessages(box, CATCHUP, { sticky: false, sideEffects: true })
  assert.equal(box.htmlSets, 2, 'a stale-count signature forces the covering assignment rather than editing by position')
  assert.equal(rows(box).length, 5, 'the covering assignment leaves exactly the catch-up rows')
  assert.notEqual(rows(box)[0], before[0], 'the covering assignment rebuilt the rows (this is the fallback, not the diff)')
  assert.equal(rows(box)[0].rawHtml, '<div class="message user">m1</div>', 'the rebuilt transcript starts at the catch-up head, not the stale prepend')
})

// --- the earlier-page leg --------------------------------------------------
// openSession paints the snapshot, then startEarlierParts() -> fetchEarlierPage() ->
// paintEarlierFeed() writes the .earlier-feed host, and only then applyHistory() paints
// the catch-up frame. applyHistory builds its rows from visibleMessages() (lib/pages.js:3057),
// so the landing changes the earlier region and earlierPartsHtml(), not the row list.
// This probe runs that order with the shipped paintEarlierFeed and the shipped paintMessages.

const EARLIER_PAGE_ITEMS = [
  { kind: 'user', text: 'e1', seq: 101 },
  { kind: 'text', text: 'e2', seq: 102 },
]

function buildPaintWithEarlier(box) {
  const body = [
    extractFunction(js, 'paintMessages'),
    extractFunction(js, 'paintDiff'),
    extractFunction(js, 'renderOlderButton'),
    extractFunction(js, 'syncTurnStatus'),
    extractFunction(js, 'earlierItemHtml'),
    extractFunction(js, 'earlierRowsHtml'),
    extractFunction(js, 'earlierMoreRowHtml'),
    extractFunction(js, 'earlierPartsHtml'),
    extractFunction(js, 'paintEarlierFeed'),
    extractFunction(js, 'earlierEntryReady'),
    extractFunction(js, 'transcriptHasContent'),
    sigDecl,
    'let earlierPages=[],earlierCursor=null,earlierDone=false,earlierBusy=false,transcriptAnchor=null;',
    'let olderHasMore=false,olderBusy=false,olderRunBusy=false,olderExhausted=true,streamEvents=[],olderEvents=[];',
    NL + 'return {paintMessages:paintMessages,paintEarlierFeed:paintEarlierFeed,land:function(items){earlierPages=earlierPages.concat([items]);earlierCursor="c1";return items.length}}',
  ].join(NL)
  const stubs = {
    $: (id) => (id === 'messages' ? box : null),
    document: { createElement: (tag) => makeNode(tag, '', '') },
    renderMessage: (m) => '<div class="message ' + m.role + '">' + m.text + '</div>',
    olderButtonHtml: () => '',
    statusLineHtml: () => '',
    statusLabel: () => 'working',
    syncTurnStatusLabel: () => {},
    startTurnStatusTimer: () => {},
    stopTurnStatusTimer: () => {},
    bindOpenState: () => {},
    paintProbe: () => {},
    markHistoryTail: () => {},
    noteSessionMessageAt: () => {},
    lastMessageTimeOf: () => 0,
    isNearBottom: () => true,
    readTranscriptAnchor: () => null,
    restoreTranscriptAnchor: () => false,
    syncScrollAnchors: () => {},
    programmaticScroll: () => {},
    probeMark: () => {},
    settleTailStick: () => {},
    esc: (v) => String(v ?? ''),
    formatMessageClock: () => '',
    L: { earlierParts: 'earlier parts', eImg: 'img', earlierPartsLoading: 'loading', earlierMore: 'more' },
    agentRunning: false,
    pendingQuestion: null,
    followStream: true,
    skipAnchorOnce: false,
    activeSession: 's1',
  }
  const names = Object.keys(stubs)
  return new Function(...names, body)(...names.map((name) => stubs[name]))
}

test('R2 probe: an earlier page landing inside the window does not force a covering repaint', () => {
  const box = newBox()
  const paint = buildPaintWithEarlier(box)

  // Frame 1 — the cached snapshot frame.
  paint.paintMessages(box, SNAPSHOT, { sticky: false, sideEffects: true })
  const first = rows(box).slice()
  assert.equal(box.htmlSets, 1, 'the snapshot frame is the one covering assignment')
  // C（2026-11-25）：feed 宿主从打开那一刻就在（带点击入口），页没到之前没有较早行。
  const earlyHost = box.querySelectorAll(':scope > .earlier-feed')[0]
  assert.ok(earlyHost, 'the feed host (with the click entry) exists from the open frame')
  assert.equal(earlyHost.querySelectorAll('.earlier-msg').length, 0, 'no earlier rows before the page lands')

  // The earlier page lands exactly as fetchEarlierPage's finally does it: the host is
  // created at the head and filled, nothing about the row list changes.
  assert.equal(paint.land(EARLIER_PAGE_ITEMS), 2, 'the page really carried two items')
  paint.paintEarlierFeed()
  const host = box.querySelectorAll(':scope > .earlier-feed')[0]
  assert.ok(host, 'paintEarlierFeed created the earlier feed host')
  const hostHtml = host.rawHtml

  // Frame 2 — the catch-up frame (two new rows at the tail).
  paint.paintMessages(box, CATCHUP, { sticky: false, sideEffects: true })
  const after = rows(box)

  const problems = []
  if (box.htmlSets !== 1) problems.push('the earlier-page landing forced a covering innerHTML= assignment (' + box.htmlSets + ', expected 1)')
  if (after.length !== 5) problems.push('expected five rows after the catch-up, got ' + after.length)
  for (let i = 0; i < first.length; i += 1) {
    if (after[i] !== first[i]) problems.push('row ' + i + ' lost its node across the earlier-page landing')
    if (first[i].htmlWrites !== 0) problems.push('row ' + i + ' was rewritten across the earlier-page landing')
  }
  const feeds = box.querySelectorAll(':scope > .earlier-feed')
  if (feeds.length !== 1) problems.push('the earlier feed appears ' + feeds.length + ' time(s), expected once')
  else if (feeds[0] !== host) problems.push('the diff paint replaced the earlier feed host paintEarlierFeed created')
  else if (feeds[0].rawHtml !== hostHtml) problems.push('the earlier feed content was rewritten by the diff paint')
  assert.deepEqual(problems, [], 'R2 criteria across the earlier-page landing')
  if (after.length === 5 && feeds.length === 1) {
    assert.equal(after[3].rawHtml, '<div class="message assistant">m4</div>', 'the catch-up row still lands at the tail')
    assert.equal(after[4].rawHtml, '<div class="message user">m5</div>', 'the second catch-up row still lands at the tail')
    assert.ok(box.children.indexOf(feeds[0]) < box.children.indexOf(after[0]), 'the earlier feed stays above the rows')
    assert.equal(feeds[0].children.length, 3, 'the earlier feed keeps its more-button plus the two page rows (not duplicated)')
  }
})

// --- detached-insert shape probe (change fix-pocket-paintdiff-detached-insert) ---
// A faithful outerHTML stub: replacing the last row unlinks it from its parent, so an
// append on that stale row (old statement order) throws. The shared stub above does not
// detach; this variant is confined to this probe. Both helpers are derived from the
// shipped parseList/makeNode source, so every regex/escape stays byte-identical.
function makeDetachingNode(tag, attrs, raw) {
  const meta = parseMeta(attrs)
  const node = {
    tag, className: meta.className, dataset: meta.dataset,
    children: [], parent: null, rawHtml: raw, htmlSets: 0, htmlWrites: 0,
    textContent: '', scrollTop: 0, scrollHeight: 1000, clientHeight: 400,
  }
  node.getBoundingClientRect = () => ({ top: 0, bottom: 10 })
  Object.defineProperty(node, 'outerHTML', {
    configurable: true,
    get() { return this.rawHtml },
    set(v) {
      this.htmlWrites += 1
      this.rawHtml = String(v)
      const next = parseMeta((/^<[^>]*>/.exec(this.rawHtml) || [''])[0])
      this.className = next.className
      this.dataset = next.dataset
      // browser-faithful: splice the parsed replacement into this slot, then detach self.
      const fresh = parseListDetaching(String(v))
      const parent = this.parent
      if (parent) {
        const at = parent.children.indexOf(this)
        if (at !== -1) {
          parent.children.splice(at, 1, ...fresh)
          for (const child of fresh) child.parent = parent
        }
        this.parent = null
      }
    },
  })
  Object.defineProperty(node, 'innerHTML', {
    get() { return this.rawHtml },
    set(v) {
      this.htmlSets += 1
      this.rawHtml = String(v)
      this.children = parseListDetaching(this.rawHtml)
      for (const child of this.children) child.parent = this
    },
  })
  node.insertAdjacentHTML = (pos, html) => {
    const fresh = parseListDetaching(String(html))
    if (pos === 'afterbegin' || pos === 'beforeend') {
      if (pos === 'afterbegin') node.children.unshift(...fresh)
      else node.children.push(...fresh)
      for (const child of fresh) child.parent = node
      return fresh
    }
    if (pos === 'beforebegin' || pos === 'afterend') {
      const parent = node.parent
      assert.ok(parent, 'insertAdjacentHTML(' + pos + ') on a detached node')
      const at = parent.children.indexOf(node)
      assert.notEqual(at, -1, 'insertAdjacentHTML(' + pos + ') on a node the parent does not own')
      parent.children.splice(pos === 'beforebegin' ? at : at + 1, 0, ...fresh)
      for (const child of fresh) child.parent = parent
      return fresh
    }
    throw new Error('unsupported position ' + pos)
  }
  node.insertAdjacentElement = (pos, el) => {
    assert.equal(pos, 'afterbegin', 'probe stub only supports insertAdjacentElement(afterbegin)')
    node.children.unshift(el)
    el.parent = node
    return el
  }
  node.remove = () => {
    const parent = node.parent
    if (!parent) return
    const at = parent.children.indexOf(node)
    if (at !== -1) parent.children.splice(at, 1)
    node.parent = null
  }
  node.querySelectorAll = (sel) => selectChildren(node, sel)
  node.querySelector = (sel) => selectChildren(node, sel)[0] || null
  return node
}

function parseListDetaching(html) {
  const out = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    const open = /^<([a-zA-Z][\w-]*)([^>]*)>/.exec(html.slice(lt))
    if (!open) { i = lt + 1; continue }
    const tag = open[1].toLowerCase()
    const tagEnd = lt + open[0].length
    if (/\/\s*$/.test(open[2])) {
      out.push(makeDetachingNode(tag, open[2], html.slice(lt, tagEnd)))
      i = tagEnd
      continue
    }
    const re = new RegExp('<(/?)' + tag + '\\b([^>]*)>', 'g')
    re.lastIndex = tagEnd
    let depth = 1
    let closed = false
    let m
    while ((m = re.exec(html))) {
      if (m[1] === '/') {
        depth -= 1
        if (depth === 0) {
          const closeEnd = m.index + m[0].length
          out.push(makeDetachingNode(tag, open[2], html.slice(lt, closeEnd)))
          i = closeEnd
          closed = true
          break
        }
      } else if (!/\/\s*$/.test(m[2])) depth += 1
    }
    assert.ok(closed, 'probe stub could not balance <' + tag + '> in ' + html.slice(lt, lt + 60))
  }
  return out
}

test('detached insert: last-row edit plus same-frame append never appends to a detached row', () => {
  const box = makeDetachingNode('div', 'class="messages"', '')
  const paint = buildPaint(box, {})
  const frame1 = [msg(1, 'user', 'a'), msg(2, 'assistant', 'b')]
  const frame2 = [
    msg(1, 'user', 'a'), msg(2, 'assistant', 'b2'),
    msg(3, 'user', 'c'), msg(4, 'assistant', 'd'),
  ]

  paint.paintMessages(box, frame1, { sticky: false, sideEffects: true })
  const firstRows = rows(box).slice()
  assert.equal(firstRows.length, 2, 'snapshot frame paints two rows')
  assert.equal(box.htmlSets, 1, 'snapshot frame is the covering assignment')

  // Frame 2: last row html changes (b -> b2) AND two rows are appended in the same
  // frame. Old order detaches rows[1] before appending to it -> "no parent" throw.
  assert.doesNotThrow(
    () => paint.paintMessages(box, frame2, { sticky: false, sideEffects: true }),
    'last-row edit + same-frame append must not append to a detached row'
  )
  const second = rows(box)
  const text = (n) => (n.rawHtml.match(/>([^<]*)</) || [, ''])[1]
  assert.deepEqual(second.map(text), ['a', 'b2', 'c', 'd'], 'row order stays a,b2,c,d')
  assert.equal(second[0], firstRows[0], 'the unchanged row keeps its DOM node identity')
  assert.equal(box.htmlSets, 1, 'the catch-up frame added no whole-screen innerHTML= assignment')
})

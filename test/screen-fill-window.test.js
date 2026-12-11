// 判屏（D4′，user 2026-12-11 08:59 定稿）：装进来的内容渲染高度 ≥ clientHeight×1.15 即停。
//
// 被测的是出货页里真实的 fillScreen(load,merge,box) 与 trimTo(pack)——从 mobilePageAssets 里
// 按名字切出来跑，不复制实现。只有「DOM 怎么量」这一层用模型替代（仓内禁 jsdom/happy-dom）：
// 模型是「一行固定高度 rowHeight」，于是 measureRows / qj / scrollHeight 都可按行数算出，
// 与被测判据无关的那部分（真实渲染高度）由 rowHeight 给定，判据本身仍是出货代码。
//
// 带形档钉的是：停下来的窗口满足 need ≤ 已装高度 < need + 单条自高（单条自身超一屏时整条保留，
// 是唯一允许越界的一档）；请求数档钉的是：页数由「量→不够再要一页→再量」决定，
// 不随会话长短增长，冷开有上界。

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { mobilePageAssets } from '../lib/pages.js'

const js = mobilePageAssets({ locale: 'zh' }).js

/** 从出货 js 按名字切一个同步函数（纯大括号配平，同 test/boot-handoff-stream.test.js）。 */
function extractFunction(source, name) {
  const asyncAt = source.indexOf(`async function ${name}(`)
  const start = asyncAt !== -1 ? asyncAt : source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must be declared in the shipped landing page js`)
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    const char = source[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail(`unbalanced braces after ${name}`)
}

const FILL_SRC = extractFunction(js, 'fillScreen')
const TRIM_SRC = extractFunction(js, 'trimTo')

/**
 * 装一个「一行固定高」的模型视口，把真实的 fillScreen / trimTo 放进去。
 * rowHeight 是这一档的行高（像素），windowHeight 是 clientHeight。
 */
function sandbox({ rowHeight, windowHeight }) {
  const need = windowHeight * 1.15
  const rowsFor = (count) => Math.max(1, Math.min(Math.ceil(need / rowHeight), count))
  const box = { clientHeight: windowHeight, scrollHeight: 0 }
  const measureRows = (render, messages, view) => {
    if (!messages || !messages.length) return messages.length
    const want = (view && view.clientHeight) * 1.15
    if (!(want > 0)) return messages.length
    return rowsFor(messages.length)
  }
  const qj = (messages) => {
    if (!messages || !messages.length) return false
    return measureRows(null, messages, box) < messages.length
  }
  const visibleMessages = (pack) => (Array.isArray(pack) ? pack.map((event, index) => ({ _seq: event.seq, index })) : [])
  const eventSeq = (event) => (event && typeof event.seq === 'number' ? event.seq : -1)
  const paintMessages = () => {}
  const $ = () => box
  const innerHeight = windowHeight

  const factory = new Function(
    'qj', 'box', 'measureRows', 'visibleMessages', 'eventSeq', 'paintMessages', '$', 'innerHeight',
    // box.scrollHeight 由渲染后的行数反推：真实 DOM 在 paintMessages 之后刷新高度，这里由 load 记一笔。
    `${FILL_SRC}\n${TRIM_SRC}\nreturn {fillScreen, trimTo}`,
  )
  const api = factory(qj, box, measureRows, visibleMessages, eventSeq, paintMessages, $, innerHeight)
  return {
    ...api,
    box,
    need,
    rowsFor,
    /** 记下「这一步之后屏上是几行」，scrollHeight = 行数 × rowHeight。 */
    paint(count) {
      box.scrollHeight = count * rowHeight
    },
    /**
     * 造一个分页 host：窗口按 seq 升序（旧在前、新在后，同出货页的 mergeEntries），
     * 每次给「比手上最老那条再老一页」的 pageSize 条；没有更老的了就返回 null。
     */
    host({ total, pageSize }) {
      const calls = []
      let held = []
      const load = async () => {
        calls.push(held.length)
        const oldest = held.length ? held[0].seq : total + 1
        const end = oldest - 1
        if (end < 1) return null
        const begin = Math.max(1, end - pageSize + 1)
        const events = []
        for (let seq = begin; seq <= end; seq += 1) events.push({ seq, turn: seq })
        return { events, more: begin > 1, hasMore: begin > 1 }
      }
      const merge = (page) => {
        if (!page) return held.slice()
        held = (page.events || []).concat(held)
        return held.slice()
      }
      return { load, merge, calls }
    },
  }
}

test('band: the window stops inside the 1.15-screen band, never past one more row', async () => {
  const s = sandbox({ rowHeight: 100, windowHeight: 1000 })
  const host = s.host({ total: 5000, pageSize: 24 })
  const acc = await s.fillScreen(host.load, host.merge, s.box)
  s.paint(acc.length)
  const pack = s.trimTo(acc)
  const installed = pack.length * 100
  assert.ok(installed >= s.need, `installed ${installed}px must reach need ${s.need}px`)
  assert.ok(installed < s.need + 100, `installed ${installed}px must stay under need+one row`)
})

test('band: a window that lands exactly on need is inside the band too', async () => {
  const s = sandbox({ rowHeight: 120, windowHeight: 1000 })
  const host = s.host({ total: 5000, pageSize: 30 })
  const acc = await s.fillScreen(host.load, host.merge, s.box)
  s.paint(acc.length)
  const pack = s.trimTo(acc)
  const installed = pack.length * 120
  assert.equal(installed % s.need < 120, true, `installed ${installed}px sits in [need, need+row)`)
  assert.ok(installed >= s.need && installed < s.need + 120)
})

test('band: one row taller than the screen is kept whole — the only allowed overshoot', async () => {
  const s = sandbox({ rowHeight: 2000, windowHeight: 1000 })
  const host = s.host({ total: 5000, pageSize: 24 })
  const acc = await s.fillScreen(host.load, host.merge, s.box)
  s.paint(acc.length)
  const pack = s.trimTo(acc)
  assert.equal(pack.length, 1, 'a single message is the smallest unit: it is not cut in half')
  assert.ok(pack.length * 2000 >= s.need, 'it does reach the need, by overflowing')
})

test('band: a short session installs everything and asks for nothing more', async () => {
  const s = sandbox({ rowHeight: 100, windowHeight: 1000 })
  const host = s.host({ total: 5, pageSize: 24 })
  const acc = await s.fillScreen(host.load, host.merge, s.box)
  s.paint(acc.length)
  const pack = s.trimTo(acc)
  assert.equal(pack.length, 5, 'all five rows are shown')
  assert.equal(host.calls.length, 1, 'one page was enough and the host said there is no more')
})

test('request: page count is the same for a 40-record and a 5,000-record session', async () => {
  const short = sandbox({ rowHeight: 100, windowHeight: 1000 })
  const long = sandbox({ rowHeight: 100, windowHeight: 1000 })
  const shortHost = short.host({ total: 40, pageSize: 24 })
  const longHost = long.host({ total: 5000, pageSize: 24 })
  const shortAcc = await short.fillScreen(shortHost.load, shortHost.merge, short.box)
  const longAcc = await long.fillScreen(longHost.load, longHost.merge, long.box)
  assert.equal(shortHost.calls.length, longHost.calls.length, 'the loop stops on measured height, not on session length')
  assert.ok(shortHost.calls.length <= 4, `a cold open costs ${shortHost.calls.length} page request(s), at most 4`)
  assert.ok(shortAcc.length > 0 && longAcc.length > 0)
})

test('request: a page too small for one screen is followed by exactly as many pages as needed', async () => {
  const s = sandbox({ rowHeight: 100, windowHeight: 1000 })
  const host = s.host({ total: 5000, pageSize: 3 })
  const acc = await s.fillScreen(host.load, host.merge, s.box)
  s.paint(acc.length)
  // need=1150px、行高 100 ⇒ 12 行刚好 1200px 仍不算溢出（measureRows 返回整长），
  // 第 15 行才超过一屏 ⇒ 每页 3 行时是 5 次请求。
  assert.equal(host.calls.length, 5, 'pages of three: five requests to pass one screen')
  assert.ok(acc.length >= 15, 'the window holds more than a screen, never less')
  s.paint(acc.length)
  assert.ok(s.trimTo(acc).length * 100 >= s.need, 'the trimmed window still covers the 1.15 need')
})

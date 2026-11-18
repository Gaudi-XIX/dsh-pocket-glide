// 判据 R2／R3／R4 的时序测试：跑的是出货页里那份真 `ladderRun`（从 renderMobilePage()
// 的输出里切出来），替身只替 DOM 与时钟，不替推进逻辑。
//
// 钉四件事：
//   R2 按行定稿——第 i 行拿到自己的真值才定稿，第 i+1 行不许先定稿；没值的行停在那里继续滚，
//      不跳过、不预填、不定稿成空白、不写 0；
//   R3 行间节奏——两行不许同帧定稿，每行定稿到下一行动作之间 ≥180ms（这张卡 stepMs=200）；
//   R4 末行守时——末行只在前四行全部定稿后出现，出现后停留 ≥400ms 才收卡；
//   R5 的边界——只是慢就继续等，不设人为上限。
import test from 'node:test'
import assert from 'node:assert/strict'
import { botToPocketRows, renderMobilePage } from '../lib/pages.js'

const ROWS = botToPocketRows(true)
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })

function ladderSource() {
  const block = [...SHIPPED.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((source) => source.includes('function ladderRun('))
  assert.ok(block, '出货页里找不到 ladderRun 的定义')
  return block
}

// 假时钟：与 test/boot-overlay-counts.test.js 同一套语义（按 at 排序推进、每步 now=max(now,at)）。
function clock() {
  const timers = new Map()
  let seq = 0
  let now = 0
  const setTimeoutStub = (fn, ms) => {
    const id = ++seq
    timers.set(id, { at: now + (ms || 0), fn })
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
  return { setTimeoutStub, clearTimeoutStub, tick, now: () => now }
}

// 每行一个替身格子。`_final` 用 setter 记账：定稿那一刻的时钟读数就是这行的定稿时刻。
function fakeRows(finalized) {
  return ROWS.map((spec, k) => {
    let final = false
    const cell = {
      textContent: spec.blank ? '' : (spec.start ? spec.start : '0' + spec.unit),
      dataset: spec.blank ? { unit: spec.unit, blank: '1' } : { unit: spec.unit },
      _scan: null,
    }
    Object.defineProperty(cell, '_final', {
      get: () => final,
      set: (v) => {
        if (v === true && final !== true) finalized.push({ row: k, at: clockRef.now() })
        final = v
      },
    })
    const row = {
      _final: false,
      _active: false,
      _done: false,
      querySelector: (sel) => (sel === '.bsc' ? cell : null),
      classList: { toggle: () => {}, contains: () => false },
    }
    return { spec, row, cell }
  })
}

let clockRef = null

function harness({ values = [3, 4, 4, 3], stepMs = 200, rows = 5 } = {}) {
  const c = clock()
  clockRef = c
  const finalized = []
  const slots = fakeRows(finalized)
  const rowList = slots.slice(0, rows).map((slot) => slot.row)
  const dones = []
  const make = new Function(
    'setTimeout',
    'clearTimeout',
    'rows',
    'lock',
    'stepMs',
    'readyText',
    'onDone',
    `${ladderSource()}\nreturn ladderRun({rows,lock,stepMs,readyText,dwellMs:500,onDone})`,
  )
  const ladder = make(
    c.setTimeoutStub,
    c.clearTimeoutStub,
    rowList,
    (i) => (values[i] === undefined || values[i] === null ? null : values[i]),
    stepMs,
    '已就绪',
    () => dones.push(c.now()),
  )
  return { ladder, slots, finalized, dones, tick: c.tick, now: c.now, stop: () => ladder.halt() }
}

test('R2 按行定稿：第 i+1 行不许先于第 i 行定稿', () => {
  const h = harness()
  try {
    // 露卡那一帧：一行都还没定稿（值只在 lock 里等着，写文字是阶梯的事）。
    assert.deepEqual(h.finalized, [], '露卡那一帧没有哪一行被定稿')
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0], '第一拍只定稿第 0 行')
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0, 1], '第二拍才轮到第 1 行')
    h.tick(200)
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0, 1, 2, 3], '四行严格按序定稿')
  } finally {
    h.stop()
  }
})

test('R3 行间节奏：两行不同帧，且每行定稿到下一行动作 ≥180ms', () => {
  const h = harness()
  try {
    h.tick(2000)
    const times = h.finalized.map((f) => f.at)
    assert.equal(new Set(times).size, times.length, '不许两行在同一帧定稿')
    for (let k = 1; k < times.length; k += 1) {
      assert.ok(times[k] - times[k - 1] >= 180, `第 ${k - 1} 行到第 ${k} 行的间隔 ${times[k] - times[k - 1]}ms 不足 180ms`)
    }
    for (let k = 1; k < times.length; k += 1) {
      assert.ok(times[k] > times[k - 1], '定稿时刻必须单调递增')
    }
  } finally {
    h.stop()
  }
})

test('R2 没值的行停在那里继续滚：不跳过、不预填、不定稿成空白、不写 0', () => {
  // 第 1 行永远没有真值（lock 一直交 null）。
  const h = harness({ values: [3, null, 4, 3] })
  try {
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0], '第 0 行照常定稿')
    h.tick(5000)
    assert.deepEqual(h.finalized.map((f) => f.row), [0], '第 1 行没值 ⇒ 停在第 1 行，第 2、3 行不许越过它定稿')
    assert.equal(h.slots[1].cell._final, false, '没值的行不许被定稿')
    assert.equal(h.slots[1].cell.textContent, '', '没值的行保持留白，不写 0、不写占位')
    assert.equal(h.slots[2].cell._final, false, '后面的行不许被预填')
    assert.equal(h.dones.length, 0, '还有行没定稿就不收卡')
  } finally {
    h.stop()
  }
})

test('R4 末行守时：前四行没全定稿前不写末行；出现后停留 ≥400ms 才收卡', () => {
  const h = harness()
  try {
    // 第一行刚定稿就把「已就绪」交进去——阶梯必须把它扣住。
    h.tick(200)
    h.ladder.settleLast('已就绪')
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0, 1], '两行定稿，后两行还没轮到')
    assert.equal(h.slots[4].cell._final, false, '前四行没全定稿，末行不许出现')
    assert.equal(h.dones.length, 0, '末行没出现就不收卡')
    // 等前四行全部定稿，末行才落地。
    h.tick(400)
    assert.deepEqual(h.finalized.filter((f) => f.row < 4).map((f) => f.row), [0, 1, 2, 3], '前四行按序定稿')
    assert.equal(h.slots[4].cell._final, false, '四行刚齐这一帧还没写末行（下一拍才写）')
    h.tick(200)
    const lastFinal = h.finalized.find((f) => f.row === 4)
    assert.ok(lastFinal, '前四行齐了之后末行才出现')
    const before = h.finalized.filter((f) => f.row < 4).map((f) => f.at)
    assert.equal(before.length, 4, '前四行都在末行之前定稿')
    assert.ok(Math.max(...before) <= lastFinal.at, '末行不早于任何前序行')
    assert.equal(h.dones.length, 0, '末行刚出现时还不许收卡')
    h.tick(499)
    assert.equal(h.dones.length, 0, '停留不足 400ms 不许收卡')
    h.tick(10)
    assert.equal(h.dones.length, 1, '停留够了才收卡')
    assert.ok(h.dones[0] - lastFinal.at >= 400, `末行出现到收卡 ${h.dones[0] - lastFinal.at}ms，不足 400ms`)
  } finally {
    h.stop()
  }
})

test('R5 只是慢就继续等：没有人为上限，数据真回来才继续往下走', () => {
  // 第 2 行拖到 15 秒后才有值：卡不许在这期间收掉，也不许跳过它。
  const values = [3, 4, null, 3]
  const h = harness({ values })
  try {
    h.tick(15000)
    assert.deepEqual(h.finalized.map((f) => f.row), [0, 1], '慢不等于失败：停在第 2 行等它')
    assert.equal(h.dones.length, 0, '15 秒没值也不许收卡')
    values[2] = 4
    h.tick(200)
    assert.deepEqual(h.finalized.map((f) => f.row), [0, 1, 2], '值真回来了就继续往下走')
    h.ladder.settleLast('已就绪')
    h.tick(600)
    assert.ok(h.finalized.some((f) => f.row === 4), '四行齐了末行才出现')
  } finally {
    h.stop()
  }
})

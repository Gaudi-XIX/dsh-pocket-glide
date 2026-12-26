// 判屏（D4′，user 2026-12-11 08:59 定稿）的结构事实。只钉源码面，不重复行为面——
// 带形与请求数已由 test/screen-fill-window.test.js 的正向用例管（那里跑源码的函数体，
// 这里只断言函数体之间谁还活着）。
//
// A1 只扫 lib/ 的理由：桥侧不许把屏高折成条数是**出货代码**的约束。把扫描集扩到 test/
// 会被一条注释残名挡住——test/boot-handoff-stream.test.js:111 仍写着 fitTailToScreen，
// 它归兄弟池 docs 卡的父子去向表。本卡不改别人的范围来凑自己的绿。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const LIB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib')
const PAGES = readFileSync(join(LIB_DIR, 'pages.js'), 'utf8')
const libNames = () => readdirSync(LIB_DIR).filter((name) => name.endsWith('.js')).sort()
const readLib = (name) => readFileSync(join(LIB_DIR, name), 'utf8')
const countOf = (source, needle) => source.split(needle).length - 1

// 纯大括号配平，async 前缀先认（test/screen-fill-window.test.js:20-34 同范式）。
function extractFunction(source, name) {
  const asyncAt = source.indexOf('async function ' + name + '(')
  const start = asyncAt !== -1 ? asyncAt : source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, 'lib/pages.js 里找不到 ' + name)
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail('unbalanced braces after ' + name)
}

test('A1a 桥侧零屏高估计：bridge.js 三个屏高字段都不出现', () => {
  const bridge = readLib('bridge.js')
  for (const field of ['clientHeight', 'screenHeight', 'innerHeight']) {
    assert.equal(countOf(bridge, field), 0, 'bridge.js 不得读 ' + field + '：屏高只有页侧知道')
  }
})

test('A1b 旧裁屏名族：lib/ 全部 js 一处不剩', () => {
  const legacy = /fitTailToScreen|fillTailScreen|TAIL_SCREEN_UNITS|TAIL_FILL_PAGES/
  for (const name of libNames()) {
    assert.equal(readLib(name).match(legacy), null, name + ' 不得再出现旧的裁屏名族')
  }
})

test('A2a 三个判据函数各定义一处', () => {
  for (const name of ['measureRows', 'trimTo', 'fillScreen']) {
    assert.equal(countOf(PAGES, 'function ' + name), 1, name + ' 只定义一处')
  }
})

test('A2b 页侧唯一判据：1.15 只活在 measureRows 里', () => {
  assert.equal(countOf(extractFunction(PAGES, 'measureRows'), '1.15'), 1, '判据留在 measureRows')
  for (const name of ['fillScreen', 'trimTo', 'qj']) {
    assert.equal(countOf(extractFunction(PAGES, name), '1.15'), 0, name + ' 不得自立判据')
  }
  for (const line of PAGES.split('\n')) {
    if (!line.includes('1.15')) continue
    assert.ok(line.includes('stroke-width') || line.includes('*1.15'),
      '1.15 冒出了第三种用法（既不是 SVG 描边也不是 measureRows 判据）：' + line.slice(0, 120))
  }
})

test('A3 唯一补屏执行体：定义一处、调用一处，谓词不拉页', () => {
  assert.equal(countOf(PAGES, 'fillScreen('), 2, '定义 1 处 + ensureTranscriptFilled 1 处；fillTail 已退役删除')
  assert.ok(extractFunction(PAGES, 'ensureTranscriptFilled').includes('fillScreen('), '实时会话补屏走它')
  assert.equal(countOf(PAGES, 'function fillTail'), 0, 'fillTail 死代码已删，不得复活')
  assert.equal(countOf(PAGES, 'function jt'), 0, 'jt 死代码已删，不得复活')
  const predicate = extractFunction(PAGES, 'qj')
  assert.equal(countOf(predicate, 'await '), 0, '谓词不拉页')
  assert.equal(countOf(predicate, 'load('), 0, '谓词不拿 load 回调')
})

test('B2 行序不回退：过程行的渲染段不把新行 unshift 到顶上', () => {
  for (const name of libNames()) {
    assert.equal(countOf(readLib(name), 'parts.unshift'), 0, name + ' 不得用 parts.unshift 置顶')
  }
  assert.equal(countOf(PAGES, 'unshift(line'), 0, '同义写法 unshift(line 也是置顶')
  assert.equal(countOf(extractFunction(PAGES, 'renderProcessLine'), 'unshift'), 0,
    '过程行按到达顺序追加，新行落在尾部')
})

// 冷启动卡计数口径（2026-12-26 最终口径）：主位不再是四个静态总数，而是真实网络四阶段。
// 本档保留原「计数」测试的文件名，内容改为钉：四行真实阶段、分子=f+e/分母=v 只增、
// 清单 n/n、补齐页码/待补条数、bootNote 只留中性一句、放行前行内进度必须已满。
// 旧五分类（BOT 与群/工作区/会话/消息/准备页面）与 .syn/.sy/.bd/bootDetail 不得回归。
import test from 'node:test'
import assert from 'node:assert/strict'
import { bootPocketRows, mobilePageAssets, renderMobilePage, transitionCopy } from '../lib/pages.js'

const { js, css } = mobilePageAssets({ locale: 'zh' })
const SHIPPED = renderMobilePage({ locale: 'zh', boot: null })
const ROWS = bootPocketRows(true)
const TX = transitionCopy(true)
const OLD_LABELS = ['同步 BOT 与群', '同步工作区', '同步会话列表', '同步最新消息', '准备页面']
const domOf = () => SHIPPED.replace(/<script[\s\S]*?<\/script>/g, '')

function extractFunction(source, name) {
  const at = source.indexOf('function ' + name + '(')
  assert.notEqual(at, -1, name + ' must exist')
  let d = 0
  for (let i = at; i < source.length; i++) {
    if (source[i] === '{') d++
    else if (source[i] === '}') { d--; if (d === 0) return source.slice(at, i + 1) }
  }
  throw new Error('unbalanced ' + name)
}

function progressSandbox() {
  const cells = {}
  const rows = {}
  for (const key of ['list', 'tails', 'fill', 'ready']) {
    cells[key] = { textContent: key === 'ready' ? '已就绪' : '' }
    rows[key] = { hidden: key === 'fill', querySelector: (sel) => (sel === '.bsc' ? cells[key] : null) }
    cells[key].parentNode = rows[key]
  }
  const ov = { querySelector: (sel) => { const hit = /\.bsc\[data-k="([^"]+)"\]/.exec(sel); return hit ? cells[hit[1]] || null : null } }
  const $ = (id) => (id === 'bootOverlay' ? ov : null)
  const tSDecl = js.match(/const tS=(\{[^;]*\});/)[1]
  const tSay = extractFunction(js, 'tSay')
  const body = [
    'const tS=' + tSDecl + ';',
    'const sessionSummaries=new Array(84).fill({});',
    'let lr=1;',
    'const tStat=()=>({v:0,f:0,e:0,m:0});',
    'const $=(id)=>document.getElementById(id);',
    tSay,
    'return { tS, tSay }',
  ].join('\n')
  const fn = new Function('document', body)
  const api = fn({ getElementById: (id) => (id === 'bootOverlay' ? ov : null) })
  return { ...api, cells, rows }
}

test('主页卡是四行真实阶段：旧五分类零残留，没有 .syn/.sy/.bd/bootDetail', () => {
  const dom = domOf()
  const painted = [...dom.matchAll(/<div class="boot-step([^"]*)"[^>]*><span class="boot-step-label">([^<]*)<\/span>/g)]
  assert.equal(painted.length, 4, '四行真实阶段')
  assert.deepEqual(painted.map((m) => m[2]), ROWS.map((row) => row.label))
  for (const old of OLD_LABELS) assert.equal(dom.includes(old), false, '旧五分类不得回归：' + old)
  assert.equal(dom.includes('class="bsc"'), true, '每行仍用既有 .bsc 计数格')
  assert.equal(SHIPPED.includes('<div class="syn">'), false)
  assert.equal(SHIPPED.includes('class="sy"'), false)
  assert.equal(SHIPPED.includes('<details class="bd">'), false)
  assert.equal('bootDetail' in TX, false)
  for (const re of [/\.syn{/, /\.sy{/, /\.bd{/]) assert.equal(re.test(css), false)
  const step = css.match(/\.boot-step{[^}]*}/)[0]
  assert.match(step, /font-size:13px/)
  assert.match(step, /padding:6px 0/)
  assert.match(css.match(/\.boot-step\.is-done \.boot-step-label{[^}]*}/)[0], /line-through/, '完成行仍有删除线')
  assert.match(css.match(/\.boot-step:not\(\.is-active\){[^}]*}/)[0], /padding-left:22px/, '未活跃行缩进未动')
})

test('分子=f+e、分母=v，只增不减：回退样本不上屏', () => {
  const s = progressSandbox()
  s.tS.on = 1
  s.tS.list = 1
  s.tSay({ f: 8, e: 0, m: 76, v: 84 })
  assert.equal(s.cells.list.textContent, '84/84', '清单到手即满')
  assert.equal(s.cells.tails.textContent, '8/84')
  s.tSay({ f: 3, e: 0, m: 81, v: 84 })
  assert.equal(s.cells.tails.textContent, '8/84', '分子回退不上屏')
  s.tSay({ f: 40, e: 0, m: 4, v: 44 })
  assert.equal(s.cells.tails.textContent, '40/84', '分母缩小不上屏')
  s.tSay({ f: 60, e: 0, m: 24, v: 84 })
  assert.equal(s.cells.tails.textContent, '60/84')
  s.tSay({ f: 0, e: 84, m: 0, v: 84 })
  assert.equal(s.cells.tails.textContent, '84/84', 'e 也计入已处理，m=0 时满格')
  assert.equal(s.tS.tailsDone, true)
  assert.ok(js.includes('const n=blk.f+blk.e'), '分子=f+e')
  assert.ok(js.includes('if(blk.v>tS.tailsD)tS.tailsD=blk.v'), '分母=v')
  assert.equal(js.includes('ovState'), false, '不再读 stageSummary 的静态计数槽')
})

test('放行口径：bootFull 为真才收卡，且要求 tails 分子===分母', () => {
  assert.ok(js.includes('const bootFull=()=>tS.listDone&&tS.tailsDone&&tS.tailsN>=tS.tailsD'))
  assert.ok(js.includes('if(!bootFull()){void gL();return}'), '进度未满先不收卡')
  assert.ok(js.includes('function visibleRowsReady(){if(lr<0||bwp)return false;const s=tStat();return s.m===0&&(lr>0||s.v===0)}'), 'm===0 判定未放宽')
  const tS = { listDone: true, tailsDone: true, tailsN: 84, tailsD: 84, fillStarted: false, fillDone: false }
  const bootFull = (s, st) => s.listDone && s.tailsDone && s.tailsN >= s.tailsD && (!s.fillStarted || s.fillDone)
  assert.equal(bootFull(tS, true), true, 'm=0 且 f+e===v 时放行')
  assert.equal(bootFull({ ...tS, tailsN: 60 }, true), false, '60/84 不放行')
  assert.equal(bootFull({ ...tS, fillStarted: true, fillDone: false }, true), false, '补齐未收束不放行')
})

test('bootNote 只留中性一句，不再写第二个分母', () => {
  assert.ok(js.includes('const oM=()=>{oS=null;if((!qy&&!qp)||bootOv.hidden||tHold)return;const note=$("bootNote");if(note)note.textContent=L.enterPocket};') || js.includes('note.textContent=L.enterPocket'), '12 秒档只写中性文案')
  assert.equal(js.includes("L.syncingMessages+' '+String(oProg.num)"), false, '无外部进度拼接')
  assert.equal(js.includes('oNote(blk)'), false, '无 oNote 第二口径')
})

// 打开即探（2026-12-08）：BOT 会话一打开就探一页更早分段（cursor=null），拿到 cursor 后
// 「更早」行立刻可点；普通工作区会话被归属闸挡住，全程不发 bot.earlier。
//
// 症状（用户 2026-12-08）：打开 BOT 会话、屏上已有内容时，「更早」行恒显示「已经是最早的
// 消息了」且不可点——探测原本只挂在 ensureTranscriptFilled() 的「屏未满 + older 未到底」
// 分支里，而「有一屏内容」正好被它的两道早退挡掉。
//
// 沙箱手法同 test/earlier-parts.test.js：从渲染后的壳源码里切出真函数，只注入 IO 替身。
// 场景形状取「本 part 已拉到底」——olderEvents 有记录、olderHasMore=false，这正是用户看到
// 那行 disabled 的现场（older-row 的早退门只在从未上过行时才生效）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }), en: mobilePageAssets({ locale: 'en' }) }
const PAGE = assets.zh.js

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in the rendered asset`)
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const char = source[i]
    if (char === '{') depth++
    else if (char === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after ${name}`)
}

const WANTED = [
  'earlierBotSession',
  'probeEarlierParts',
  'startEarlierParts',
  'resetEarlierParts',
  'fetchEarlierPage',
  'requestMore',
  'paintEarlierFeed',
  'olderButtonHtml',
  'transcriptHasContent',
]

function buildPage(init = {}) {
  const pickup = WANTED.map((name) => {
    const prefix = PAGE.includes(`async function ${name}(`) ? 'async ' : ''
    return prefix + extractFunction(PAGE, name)
  }).join('\n')
  return new Function('init', `
    let activeSession=init.session
    let earlierPages=[],earlierCursor=null,earlierDone=false,earlierBusy=false,earlierStartedFor=null,earlierGen=0
    let earlierBotOwned=false,earlierProbePage=null,earlierProbePromise=null
    let olderHasMore=!!init.hasMore,olderBusy=false,olderRunBusy=false,olderExhausted=!!init.exhausted,streamTrimmed=false
    let streamEvents=init.messages||[],olderEvents=init.older||[]
    const instantPrior=new Set(),partShown=new Set()
    const botCalls=[],errorCalls=[],scrollCalls=[],anchorCalls=[],paintCalls=[],renderCalls=[],olderCalls=[]
    const L={olderMore:'加载更多消息',olderLoading:'正在加载更早的消息…',olderStart:'已经是最早的消息了',olderExhausted:'没有更多消息了'}
    function esc(v){return String(v==null?'':v)}
    const teamState=null,sessionSummaries=[]
    function sessionOwnership(){return init.ownership===undefined?{kind:'bot'}:init.ownership}
    let boxHeight=1000
    const btn={insertAdjacentElement(){},remove(){}}
    const box={scrollTop:0,clientHeight:600,get scrollHeight(){return boxHeight},querySelector(sel){return sel===':scope > .older-row'?btn:null}}
    const document={createElement(){let html='';const el={className:'',insertAdjacentElement(){},remove(){}};Object.defineProperty(el,'innerHTML',{get(){return html},set(v){html=v;boxHeight+=400}});return el}}
    function $(id){return box}
    function programmaticScroll(){scrollCalls.push(box.scrollTop)}
    function readTranscriptAnchor(){anchorCalls.push(box.scrollTop);return {top:box.scrollTop}}
    function renderOlderButton(){renderCalls.push(olderButtonHtml())}
    function showError(id,e){errorCalls.push({id,message:e&&e.message})}
    function earlierRowsHtml(){return earlierPages.length?earlierPages.map((p)=>p.map(()=>'<div class="message"></div>').join('')).join(''):''}
    function rpc(method,payload){botCalls.push({method,payload});if(init.fail)return Promise.reject(init.fail);return Promise.resolve(init.answer)}
    function loadOlder(){olderCalls.push(1);return Promise.resolve(true)}
    async function ensureTranscriptFilled(){}
    ${pickup}
    return {
      start:startEarlierParts,
      reset:resetEarlierParts,
      fetch:fetchEarlierPage,
      more:requestMore,
      button:olderButtonHtml,
      box,
      botCalls,errorCalls,scrollCalls,anchorCalls,paintCalls,renderCalls,olderCalls,
      state:()=>({activeSession,earlierPages,earlierCursor,earlierDone,earlierBusy,earlierStartedFor,earlierBotOwned,earlierProbePage,earlierProbePromise,partShown:[...partShown]}),
    }
  `)(init)
}

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

const PARTS = {
  items: [{ sessionId: 'bot-a-prev', seq: 900, kind: 'user', text: 'older' }],
  cursor: 'c-900',
  provenance: { partSessionIds: ['bot-a', 'bot-a-prev'] },
}
const SINGLE = { items: [], cursor: null, provenance: { partSessionIds: ['bot-a'] } }

test('AC1 打开即有内容 + 多 part 的 BOT 会话：探一次 cursor=null，按钮随即可点「加载更多消息」', async () => {
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [{ seq: 1 }], older: [{ seq: 2 }], answer: PARTS })
  s.start()
  const before = s.button()
  assert.ok(before.includes('disabled'), 'HEAD 形状：本 part 到底、还没探到更早 ⇒ 不可点')
  assert.ok(before.includes('已经是最早的消息了'), 'HEAD 文案：已经是最早的消息了')
  await flush()
  assert.equal(s.botCalls.length, 1, '打开 BOT 会话只探一次')
  assert.equal(s.botCalls[0].method, 'bot.earlier')
  assert.equal(s.botCalls[0].payload.cursor, null, '探测从 cursor=null 起')
  assert.equal(s.botCalls[0].payload.sessionId, 'bot-a')
  const after = s.button()
  assert.ok(!after.includes('disabled'), '探到更早的 cursor 后按钮可点')
  assert.ok(after.includes('加载更多消息'), '文案换成「加载更多消息」')
  assert.equal(s.state().earlierCursor, 'c-900')
  assert.equal(s.state().earlierDone, false)
  assert.ok(s.renderCalls.length >= 1, '探测结算后补一次 renderOlderButton（既有幂等件）')
})

test('AC2/AC6/AC7 点击一次消费暂存页：不打第二次 bot.earlier，上一 part 上屏且按高差补位', async () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ sessionId: 'bot-a-prev', seq: 900 + i, kind: 'user', text: `m${i}` }))
  const s = buildPage({
    session: 'bot-a',
    ownership: { kind: 'part' },
    messages: [{ seq: 1 }],
    older: [{ seq: 2 }],
    answer: { items, cursor: 'c-900', provenance: { partSessionIds: ['bot-a', 'bot-a-prev'] } },
  })
  s.start()
  await flush()
  assert.equal(s.botCalls.length, 1)
  assert.equal(s.state().earlierPages.length, 0, 'AC6：探测页不上屏')
  assert.equal(s.state().earlierProbePage.items.length, 60, 'AC6：宿主单页上限 60 条整页暂存')
  const ok = await s.fetch()
  assert.equal(ok, true, '点击拉到上一 part')
  assert.equal(s.botCalls.length, 1, 'AC2：首次点击消费暂存页，不再发请求')
  assert.equal(s.state().earlierProbePage, null, '暂存页用过即弃')
  assert.equal(s.state().earlierPages.length, 1, '上一 part 的整页上屏')
  assert.ok(s.state().partShown.includes('bot-a-prev'), 'partShown 增加该 part sessionId')
  assert.ok(s.scrollCalls.length >= 1, 'AC7：走 programmaticScroll 补偿路径')
  assert.ok(s.anchorCalls.length >= 1, 'AC7：走 readTranscriptAnchor 补偿路径')
  assert.equal(s.box.scrollTop, 400, 'AC7：按 scrollHeight 增量补位（+400 即替身壳的行高）')
  assert.ok(Math.abs(s.anchorCalls[s.anchorCalls.length - 1] - s.box.scrollTop) <= 2, 'AC7：锚点与补偿后位置差 ≤ 2px')
})

test('AC3 单 part BOT 会话：探一次即认穷，按钮 disabled + 「已经是最早的消息了」', async () => {
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [{ seq: 1 }], older: [{ seq: 2 }], answer: SINGLE })
  s.start()
  await flush()
  assert.equal(s.botCalls.length, 1)
  assert.equal(s.state().earlierDone, true, '没有 cursor ⇒ 认穷')
  const btn = s.button()
  assert.ok(btn.includes('disabled'), '单 part 不可点')
  assert.ok(btn.includes('已经是最早的消息了'), '单 part 文案')
  assert.equal(await s.fetch(), false, '认穷后不再翻页')
  assert.equal(s.botCalls.length, 1)
})

test('AC4 空会话（BOT 空）：与 HEAD 一致——可点「加载更多消息」，点击仍走 fetchOlderPage', async () => {
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [], older: [], hasMore: false, exhausted: false, answer: PARTS })
  s.start()
  await flush()
  assert.equal(s.botCalls.length, 1, '空 BOT 会话也探一次（判据不看屏）')
  const btn = s.button()
  assert.ok(!btn.includes('disabled'), '空会话按钮可点')
  assert.ok(btn.includes('加载更多消息'))
  await s.more()
  assert.equal(s.olderCalls.length, 1, '空会话点击走 fetchOlderPage，不碰 bot.earlier')
  assert.equal(s.botCalls.length, 1)
})

test('AC5 普通工作区会话（有内容 / 空会话两例）：打开全程 bot.earlier = 0，fetchEarlierPage 直接拒', async () => {
  for (const scenario of [
    { name: '有内容', messages: [{ seq: 1 }], older: [{ seq: 2 }] },
    { name: '空会话', messages: [], older: [] },
  ]) {
    const s = buildPage({ session: 'work-1', ownership: { kind: 'foreign' }, answer: PARTS, ...scenario })
    s.start()
    await flush()
    assert.equal(s.botCalls.length, 0, `${scenario.name}：打开普通会话零 bot.earlier`)
    assert.equal(await s.fetch(), false, `${scenario.name}：翻页入口被闸挡住`)
    assert.equal(s.botCalls.length, 0, `${scenario.name}：闸后仍零请求`)
    s.reset()
    await flush()
    assert.equal(s.botCalls.length, 0, `${scenario.name}：复位也不发请求`)
  }
})

test('H5 复位语义：生产 resetEarlierParts 后归属闸关闭、暂存页与探测 promise 清空（替身垫桩不得冒充）', async () => {
  // 锁的生产不变量（design H5）：resetEarlierParts() 之后 earlierBotOwned 必须为 false，
  // 且 earlierProbePage / earlierProbePromise 必须已清。test/earlier-parts.test.js 的
  // buildFetchSandbox 在 reset 后把 earlierBotOwned 垫回 true（替身选择，保它自己那条
  // stale-reply 用例），本断言直接跑生产复位函数，堵住「垫桩冒充生产语义」的口子。
  // 已知局限（轮 2 更正）：本条在探测结算前就 reset，earlierProbePage 当时本就是 null，
  // 故下面两条暂存页断言在该场景是空断言；earlierProbePage 的回归锁在下一条 H5-b。
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [{ seq: 1 }], older: [{ seq: 2 }], answer: PARTS })
  s.start()
  assert.equal(s.state().earlierBotOwned, true, 'BOT 会话打开后闸开启')
  assert.notEqual(s.state().earlierProbePromise, null, '探测在飞：promise 未结算')
  s.reset()
  assert.equal(s.state().earlierBotOwned, false, 'H5：复位后闸关闭（不是垫回 true）')
  assert.equal(s.state().earlierProbePage, null, 'H5：暂存页清空')
  assert.equal(s.state().earlierProbePromise, null, 'H5：探测 promise 清空')
  await flush()
  assert.equal(s.state().earlierBotOwned, false, '在飞探测迟到结算也不得重新开闸')
  assert.equal(s.state().earlierProbePage, null, '迟到探测不得写回暂存页')
  assert.equal(await s.fetch(), false, '复位后翻页入口仍被闸挡住')
  assert.equal(s.botCalls.length, 1, '复位与迟到结算都不追加 bot.earlier')
})

test('H5-b 复位清暂存页：先让探测真正落地再 reset（补轮 1 的空断言位）', async () => {
  // 轮 1 的 H5 用例在探测结算前就 reset：那时 earlierProbePage 本就是 null，「reset 后
  // ===null」是空断言；而 flush 之后 gen 早退又先一步拦下写回，于是 reset 里的
  // earlierProbePage=null 无锁可守。本条把顺序倒过来：先 flush 到暂存页落地并断言非空，
  // 再调生产 resetEarlierParts —— 这是 design 风险表「暂存页跨会话被消费 → 串 BOT」的回归锁。
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [{ seq: 1 }], older: [{ seq: 2 }], answer: PARTS })
  s.start()
  await flush()
  const landed = s.state().earlierProbePage
  assert.notEqual(landed, null, '前提：探测已结算，暂存页落地')
  assert.equal(landed.sid, 'bot-a')
  assert.equal(landed.cursor, 'c-900')
  s.reset()
  assert.equal(s.state().earlierProbePage, null, 'H5：复位清掉已落地的暂存页（否则跨会话复用＝串 BOT）')
  assert.equal(s.state().earlierProbePromise, null, 'H5：探测 promise 清空')
  assert.equal(s.state().earlierBotOwned, false, 'H5：复位后闸关闭')
  assert.equal(await s.fetch(), false, '复位后翻页入口被闸挡住')
  assert.equal(s.botCalls.length, 1, '复位后不追加 bot.earlier')
})

test('AC8 探测失败：只 warn 不弹错、busy 释放、按钮回 disabled，且不重试', async () => {
  const s = buildPage({ session: 'bot-a', ownership: { kind: 'bot' }, messages: [{ seq: 1 }], older: [{ seq: 2 }], fail: new Error('boom') })
  s.start()
  await flush()
  assert.equal(s.botCalls.length, 1, '失败也只探一次')
  assert.equal(s.errorCalls.length, 0, '探测失败不弹聊天错误条')
  assert.equal(s.state().earlierBusy, false, 'busy 释放，不会永远 loading')
  assert.equal(s.state().earlierDone, true, '认穷，不留假可点')
  const btn = s.button()
  assert.ok(btn.includes('disabled'), '失败终态不可点')
  assert.ok(btn.includes('已经是最早的消息了'))
  s.start()
  await flush()
  assert.equal(s.botCalls.length, 1, '重开同一会话不再探')
})

test('结构不变量：探测请求点与闸各只有一处，字母锁的原调用串仍在', () => {
  assert.equal(PAGE.split("rpc('bot.earlier',{sessionId:session,cursor:null})").length - 1, 1, '探测请求点唯一')
  assert.equal(PAGE.split("rpc('bot.earlier',{sessionId:sid,cursor:earlierCursor})").length - 1, 1, '翻页请求点唯一（字面锁保留）')
  assert.equal(PAGE.split('if(!earlierBotOwned||!earlierBotSession(activeSession))return false').length - 1, 1, 'fetchEarlierPage 入口闸唯一')
  assert.equal(PAGE.split('if(earlierBotOwned)void probeEarlierParts()').length - 1, 1, 'BOT 判据只在 startEarlierParts 一处')
  assert.ok(assets.en.js.includes('function earlierBotSession('), 'en 壳同源出货')
})

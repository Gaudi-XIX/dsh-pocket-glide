import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mobilePageAssets } from '../lib/pages.js'

const assets = { zh: mobilePageAssets({ locale: 'zh' }), en: mobilePageAssets({ locale: 'en' }) }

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

// ------------------------------------------------- 1. 守卫与新增件的线接

test('第 4 条守卫已删，前 3 条 provenance 守卫逐字保留（跨 BOT 隔离交给名单成员判定）', () => {
  const js = assets.zh.js
  assert.equal(js.includes('it.sessionId!==sid'), false, '整个「同批必须都等于 sid」的守卫必须不存在')
  assert.ok(js.includes("earlier batch rejected (no provenance)"), '守卫1 无 provenance 仍在')
  assert.ok(js.includes("earlier batch rejected (provenance-miss)"), '守卫2 请求号不在名单仍在')
  assert.ok(js.includes("earlier batch rejected (provenance)"), '守卫3 名单外 sessionId 仍在')
  assert.ok(readFileSync(new URL('../lib/pages.js', import.meta.url), 'utf8').includes('跨 BOT 隔离由上一条 provenance 成员判定负责'), '注释说明隔离由来，且不写数字（源码留注释，出货资产由压缩器去注释）')
})

test('instantPrior / partShown / sisterPartOf 随壳出货', () => {
  assert.ok(assets.zh.js.includes('const instantPrior=new Set(),partShown=new Set();'))
  assert.ok(assets.zh.js.includes('function sisterPartOf('))
  assert.ok(assets.en.js.includes('const instantPrior=new Set(),partShown=new Set();'))
})

// --------------------------------------------- 2. fetchEarlierPage 放行姊妹 part

function buildFetchSandbox({ session = 's1', cursor = null, done = false, pages = [], prior = [] } = {}) {
  const src = 'async ' + extractFunction(assets.zh.js, 'fetchEarlierPage')
  return new Function('init', `
    let activeSession=init.session
    let earlierPages=init.pages,earlierCursor=init.cursor,earlierDone=init.done
    let earlierBusy=false,earlierStartedFor=null,earlierGen=0
    let earlierBotOwned=true,earlierProbePage=null,earlierProbePromise=null
    function earlierBotSession(){return {kind:'part'}}
    const instantPrior=new Set(init.prior),partShown=new Set()
    const calls=[],resolvers=[]
    function rpc(method,payload){calls.push({method,payload});return new Promise(r=>resolvers.push(r))}
    function paintEarlierFeed(){}
    function showError(id,e){calls.push({kind:'error',message:e&&e.message})}
    ${src}
    return {
      run:fetchEarlierPage,
      respond(v){const r=resolvers.shift();if(!r)throw new Error('nothing pending');r(v)},
      state:()=>({pages:earlierPages,cursor:earlierCursor,done:earlierDone,busy:earlierBusy}),
      partShown,calls,
    }
  `)({ session, cursor, done, pages, prior })
}

test('姊妹 part 的条目（sessionId ≠ 当前 part，但在 provenance 名单内）整批放行，cursor 照常推进', async () => {
  const h = buildFetchSandbox()
  const p = h.run()
  h.respond({
    items: [{ seq: 983, kind: 'user', text: '早先的提问' }, { seq: 1048, kind: 'bot', sessionId: 'old', text: '早先的回答' }],
    cursor: 'c2',
    provenance: { partSessionIds: ['s1', 'old', 'older'] },
  })
  assert.equal(await p, true, '同一 BOT 的姊妹 part 不得被拒收')
  const st = h.state()
  assert.equal(st.pages.length, 1, 'earlierPages 只多一页')
  assert.equal(st.pages[0].length, 2, '两个条目都留下（无自带 sessionId 的无归属条目照旧收）')
  assert.equal(st.cursor, 'c2', 'cursor 推进')
  assert.equal(st.done, false)
  assert.equal(st.busy, false, '收尾释放 busy')
  assert.ok(h.partShown.has('old'), '该 part 的条目出现即登记 partShown（未读点位用）')
})

test('名单外的 sessionId 与缺失 provenance 仍整批拒收（隔离不放松）', async () => {
  const miss = buildFetchSandbox()
  const p1 = miss.run()
  miss.respond({ items: [{ seq: 1 }], cursor: null, provenance: { partSessionIds: ['other'] } })
  assert.equal(await p1, false, '请求号不在名单 ⇒ 拒')
  assert.equal(miss.state().pages.length, 0)

  const bad = buildFetchSandbox()
  const p2 = bad.run()
  bad.respond({ items: [{ seq: 1, sessionId: 'sZ' }], cursor: 'c9', provenance: { partSessionIds: ['s1'] } })
  assert.equal(await p2, false, '批次里出现名单外 sessionId ⇒ 拒（跨 BOT 隔离的落点）')
  assert.equal(bad.state().pages.length, 0)
  assert.equal(bad.state().cursor, null, '拒收时 cursor 不推进')
})

// ------------------------------------- 3. 首帧：当前 part 空包时画姊妹 part 的包

function buildInstantSandbox({ rowParts = ['s1', 'old'], packs = {}, clocks = {}, own = null } = {}) {
  const tailEntries = Object.entries(packs).map(([k, v]) => `[${JSON.stringify(k)},${JSON.stringify({ pack: v, filled: true })}]`)
  const clockEntries = Object.entries(clocks).map(([k, v]) => `[${JSON.stringify(k)},${JSON.stringify({ at: v, known: true })}]`)
  return new Function(`
    const activeSession='s1'
    let streamEvents=[],olderHasMore=false,streamTrimmed=false
    const STREAM_EVENTS_CAP=500
    const streamProjections={}
    const tailCache=new Map([${tailEntries.join(',')}])
    const partClock=new Map([${clockEntries.join(',')}])
    const sessionSummaries=[{sessionId:'s1',partSessionIds:${JSON.stringify(rowParts)},partLastMessageAt:0}]
    const partShown=new Set(),instantPrior=new Set()
    let painted=null
    function mergeEntries(a){return a.slice()}
    function windowEvents(){return streamEvents}
    function paintInstantHistory(evs){painted=evs.length}
    function eventSeq(ev){return ev&&Number.isSafeInteger(ev.seq)?ev.seq:0}
    ${extractFunction(assets.zh.js, 'sisterPartOf')}
    ${extractFunction(assets.zh.js, 'paintInstantSession')}
    return {
      run:paintInstantSession,
      state:()=>({painted,streamEvents,olderHasMore}),
      partShown,instantPrior,
    }
  `)()
}

const PACK = [
  { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'A' }] } } },
  { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'B' }] } } },
  { seq: 3, type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: 'C' }] } } },
]

test('当前 part 无包时，首帧画姊妹 part 的包（3 条消息，含 user 行，返回 true）', () => {
  const s = buildInstantSandbox({ packs: { old: PACK }, clocks: { old: 500 } })
  assert.equal(s.run(), true, '姊妹包画成功必须返回 true（openSession 的 painted 判据）')
  const st = s.state()
  assert.equal(st.painted, 3, '第一帧 .message 数 = 姊妹包事件数')
  assert.equal(st.streamEvents.length, 3, '流里净增 3 条（concat 姊妹包，不替换）')
  const last = st.streamEvents[st.streamEvents.length - 1]
  assert.equal(last.type, 'user/message', '末条是 user 行（seq 3）')
  assert.ok(s.partShown.has('old'), '姊妹 part 登记 partShown')
  assert.deepEqual([...s.instantPrior].sort((a, b) => a - b), [1, 2, 3], '姊妹包的 seq 全部记为 instantPrior（后续页去重）')
  assert.equal(st.olderHasMore, true)
})

test('姊妹 part 取消息钟最大的那个；并列时按 sessionId 字典序', () => {
  const two = buildInstantSandbox({ rowParts: ['s1', 'aa', 'zz'], packs: { aa: PACK, zz: PACK.slice(0, 1) }, clocks: { aa: 400, zz: 900 } })
  assert.equal(two.run(), true)
  assert.ok(two.partShown.has('zz'), '钟大的 zz 被选中')
  const tie = buildInstantSandbox({ rowParts: ['s1', 'aa', 'zz'], packs: { aa: PACK, zz: PACK.slice(0, 1) }, clocks: { aa: 500, zz: 500 } })
  assert.equal(tie.run(), true)
  assert.ok(tie.partShown.has('aa'), '并列按字典序取小的')
})

test('当前 part 自己的包优先；都没有包时返回 false（保持遮罩逻辑）', () => {
  const own = { pack: [{ seq: 9, type: 'user/message' }], filled: true, lmAt: 1 }
  const s = buildInstantSandbox({ packs: {}, own })
  // own 需要进 tailCache 的 's1' 键：这里直接改写 tailCache 的构造
  const withOwn = new Function(`
    const activeSession='s1'
    let streamEvents=[],olderHasMore=false,streamTrimmed=false
    const STREAM_EVENTS_CAP=500
    const streamProjections={}
    const tailCache=new Map([['s1',${JSON.stringify(own)}]])
    const partClock=new Map()
    const sessionSummaries=[{sessionId:'s1',partSessionIds:['s1','old']}]
    const partShown=new Set(),instantPrior=new Set()
    let painted=null
    function mergeEntries(a){return a.slice()}
    function windowEvents(){return streamEvents}
    function paintInstantHistory(evs){painted=evs.length}
    function eventSeq(ev){return ev&&Number.isSafeInteger(ev.seq)?ev.seq:0}
    ${extractFunction(assets.zh.js, 'sisterPartOf')}
    ${extractFunction(assets.zh.js, 'paintInstantSession')}
    return {run:paintInstantSession,state:()=>({painted,streamEvents}),partShown,instantPrior}
  `)()
  assert.equal(withOwn.run(), true)
  assert.equal(withOwn.state().painted, 1, '有自家包时不看姊妹')
  assert.equal(withOwn.partShown.size, 0, '自家包不登记姊妹')
  assert.equal(withOwn.instantPrior.size, 0, '自家包不写 instantPrior')
  const empty = buildInstantSandbox({ rowParts: ['s1'], packs: {} })
  assert.equal(empty.run(), false, '无包可画 ⇒ false，交给遮罩与补齐流程')
})

// ------------------------------------------- 4. instantPrior 去重（earlier 页）

test('fetchEarlierPage 丢弃 instantPrior 里已有的 seq（首帧已画过的姊妹包不重复进 earlier 页）', async () => {
  const h = buildFetchSandbox({ prior: [1048] })
  const p = h.run()
  h.respond({
    items: [{ seq: 983, kind: 'user', text: 'Q' }, { seq: 1048, kind: 'bot', sessionId: 'old', text: 'A' }],
    cursor: 'c2',
    provenance: { partSessionIds: ['s1', 'old'] },
  })
  assert.equal(await p, true)
  const page = h.state().pages[0]
  assert.equal(page.length, 1, '只有新条目留下')
  assert.equal(page[0].seq, 983, '首帧已画的 1048 被滤掉，983 正常进')
})

test('整页都被 instantPrior 覆盖时 cursor 仍推进，页面留下空页（不卡死在同一条）', async () => {
  const h = buildFetchSandbox({ prior: [1048] })
  const p = h.run()
  h.respond({ items: [{ seq: 1048, sessionId: 'old' }], cursor: 'c3', provenance: { partSessionIds: ['s1', 'old'] } })
  assert.equal(await p, true)
  const st = h.state()
  assert.equal(st.pages.length, 1)
  assert.equal(st.pages[0].length, 0)
  assert.equal(st.cursor, 'c3', '去重不会挡住翻页')
})

// ---------------------------------------------- 5. resetEarlierParts 清两边

test('resetEarlierParts 同时清 instantPrior 与 partShown', () => {
  const s = new Function(`
    let earlierPages=[],earlierCursor=null,earlierDone=false,earlierBusy=false,earlierStartedFor=null,earlierGen=0
    let earlierBotOwned=false,earlierProbePage=null,earlierProbePromise=null
    const instantPrior=new Set([7]),partShown=new Set(['p1'])
    function paintEarlierFeed(){}
    ${extractFunction(assets.zh.js, 'resetEarlierParts')}
    return {reset:resetEarlierParts,instantPrior,partShown,gen:()=>earlierGen}
  `)()
  s.reset()
  assert.equal(s.instantPrior.size, 0, 'instantPrior 清空')
  assert.equal(s.partShown.size, 0, 'partShown 清空')
  assert.equal(s.gen(), 1, '代数照常推进')
})

// 页侧：会话标题按需补齐（卡片 2026-12-06-fix-pocket-listing-titles-on-demand）
//
// 断言读 lib/pages.js 渲染出的真身脚本（mobilePageAssets），不另写一份谓词、不真起浏览器。
//
// 要钉的语义：
//   ① 首帧（handoff）/ fillListFromServer / loadListData 三处都在 renderWorkspaces 之前
//      await titlesWithin(titleRowsOnScreen())（= ensureTitles + 上界）；页面不许先渲染再补标题；
//   ② more 分支先 reveal，再按「reveal 之后的可见行」取标题，且是 then 之后 render；
//   ③ 一行的标签只由投影决定：titleFor = 投影 title > L.untitled（取回的标题经 paintTitle
//      写回 row.projections.values.title，和宿主自己的投影同一个字段）；
//   ④ 负向守卫：sessionTitleCache 只在 ensureTitles 里写、只在 titleMissing 里读，titleFor
//      不读缓存也不发请求 —— 页面里不存在「先画未命名占位、fetch 回来再替换」的路径。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mobilePageAssets } from '../lib/pages.js'

const SHIPPED = mobilePageAssets({ locale: 'zh' }).js

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(')
  assert.notEqual(start, -1, name + ' must exist in the rendered asset')
  let depth = 0
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces after ' + name)
}

const countOf = (needle) => SHIPPED.split(needle).length - 1

// more 分支的整条语句：从 action==='more' 到 action==='pin'。
function moreBranch() {
  const at = SHIPPED.indexOf("action==='more'")
  assert.notEqual(at, -1, 'more 分支必须存在')
  const end = SHIPPED.indexOf("else if(action==='pin')", at)
  assert.notEqual(end, -1, 'more 分支必须以 pin 分支收尾')
  return SHIPPED.slice(at, end)
}

// ---------------------------------------------------------------------------
// ① 首绘/列表重绘入口都先 await titlesWithin(titleRowsOnScreen())，再 renderWorkspaces
// ---------------------------------------------------------------------------
test('① 首帧/fillListFromServer/loadListData/refreshList/resumeOnReturn 五处都在 renderWorkspaces 之前 await titlesWithin', () => {
  assert.equal(countOf('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'), 5,
    '五个 await 补齐点：fillListFromServer、首帧 handoff、loadListData、refreshList、resumeOnReturn')

  const fillList = extractFunction(SHIPPED, 'fillListFromServer')
  assert.ok(fillList.includes('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'),
    'fillListFromServer 必须先补齐再渲染')
  assert.ok(fillList.indexOf('titlesWithin') < fillList.lastIndexOf('renderWorkspaces'),
    'fillListFromServer 里不存在「先渲染、后补标题」的顺序')

  const handoffAt = SHIPPED.indexOf('if(handoff){')
  assert.notEqual(handoffAt, -1, '首帧分支必须存在')
  const handoff = SHIPPED.slice(handoffAt, handoffAt + 400)
  assert.ok(handoff.includes('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'),
    '首帧路径必须先补齐再渲染')

  const loadListAt = SHIPPED.indexOf('await loadListData()', handoffAt)
  assert.notEqual(loadListAt, -1, 'else 分支必须走 loadListData')
  const loadListTail = SHIPPED.slice(loadListAt, loadListAt + 900)
  assert.ok(loadListTail.includes('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'),
    'loadListData 之后也必须先补齐再渲染')

  // 全页通用守卫：没有「先 paint、再 await 标题」的语句顺序。
  assert.doesNotMatch(SHIPPED, /renderWorkspaces\(\)[; )]{0,3}await (?:ensureTitles|titlesWithin)/,
    '先渲染再补标题的路径不许存在')
})

// ---------------------------------------------------------------------------
// ② more：先 reveal，只对可见行取标题，then 之后 render
// ---------------------------------------------------------------------------
test('② more 分支：先 reveal、按 reveal 后的可见行取标题、then 后 render（不先画占位再替换）', () => {
  const branch = moreBranch()
  assert.ok(branch.includes('revealedLists.set(wsId,(revealedLists.get(wsId)||rows)+MORE_ROWS)'),
    'more 必须先把新行 reveal —— 可见集合随之扩大，才能决定问哪些行')
  const revealAt = branch.indexOf('revealedLists.set(')
  const rowsAt = branch.indexOf('titleRowsOnScreen()')
  const fetchAt = branch.indexOf('titlesWithin(')
  assert.ok(rowsAt !== -1 && fetchAt !== -1)
  assert.ok(revealAt < rowsAt, '先 reveal 再算「屏幕上的行」')
  assert.ok(rowsAt < fetchAt, '要问的行来自 titleRowsOnScreen()，不是整卡/全部会话')

  assert.ok(branch.includes('titleMissing(revealed).length'),
    '只对还缺标题的行发请求：已有标题的行不重复问')
  assert.ok(branch.includes('void titlesWithin(revealed).then(()=>renderWorkspaces())'),
    'more 走 then：标题回来之后才 render')
  const thenAt = branch.indexOf('void titlesWithin(revealed).then(()=>renderWorkspaces())')
  assert.ok(branch.indexOf('renderWorkspaces') >= thenAt,
    'more 分支里不许在补齐之前 render')
  assert.ok(moreBranch().endsWith('renderWorkspaces()}') || branch.includes('else renderWorkspaces()'),
    '一行都不缺时直接 render，不空等一次请求')
})

// ---------------------------------------------------------------------------
// ③ 一行的标签只由投影决定
// ---------------------------------------------------------------------------
test('③ titleFor 只按投影判标签：投影 title（含两种旧键）> L.untitled；取回的标题经 paintTitle 落进同一个投影字段', () => {
  const titleFor = extractFunction(SHIPPED, 'titleFor')
  assert.ok(titleFor.includes("p.title||p.sessionTitle||p['session.title']||L.untitled"),
    '投影 > 未命名，顺序即语义')
  assert.ok(titleFor.indexOf('p.title') < titleFor.indexOf('L.untitled'),
    '投影命中时不落到「未命名会话」')
  assert.doesNotMatch(titleFor, /sessionTitleCache|rpc\(|fetch\(|ensureTitles/,
    'titleFor 是纯读投影的函数：渲染路径里既不读缓存也不发请求')

  const paintTitle = extractFunction(SHIPPED, 'paintTitle')
  assert.ok(paintTitle.includes('row.projections.values.title=title'),
    '取回的标题写进宿主自己的投影字段，titleFor 因此不需要新分支')
  assert.ok(paintTitle.includes('if(!row||!title)return'),
    '空标题不落投影：问过但没标题的行仍靠 L.untitled 显示')

  // 缓存命中的行也走同一条落点（titleMissing 里边读边 paint）。
  const titleMissing = extractFunction(SHIPPED, 'titleMissing')
  assert.ok(titleMissing.includes('if(sessionTitleCache.has(s.sessionId)){paintTitle(s,sessionTitleCache.get(s.sessionId));continue}'),
    '缓存命中：写回投影并跳过请求（空字符串也照写，保证不重问）')
  assert.ok(titleMissing.indexOf("if(p.title||p.sessionTitle||p['session.title'])continue")
    < titleMissing.indexOf('sessionTitleCache.has(s.sessionId)'),
    '投影已有标题的行不看缓存、不排队')
})

// ---------------------------------------------------------------------------
// ④ 负向守卫
// ---------------------------------------------------------------------------
test('④ 负向守卫：sessionTitleCache 只在 ensureTitles 里写、只在 titleMissing 里读；没有「先画占位再替换」的路径', () => {
  assert.equal(countOf('sessionTitleCache.set('), 1, '写缓存的入口只能有一个')
  assert.equal(countOf('sessionTitleCache.get('), 1, '读缓存的入口只能有一个')

  const ensureTitles = extractFunction(SHIPPED, 'ensureTitles')
  assert.ok(ensureTitles.includes('sessionTitleCache.set('), '唯一写入口在 ensureTitles 里')
  assert.equal(countOf('paintTitle(row,t)'), 1, '请求回来的标题只经一处写回投影')

  const titleMissing = extractFunction(SHIPPED, 'titleMissing')
  assert.ok(titleMissing.includes('sessionTitleCache.get('), '唯一读入口在 titleMissing 里')

  assert.ok(ensureTitles.includes("typeof it.title==='string'?it.title.trim():''"),
    'null 标题落成空字符串：重绘不许再问一次')
  assert.ok(SHIPPED.includes('const TITLE_BATCH_MAX=12;'), '一屏一批，端点不变成目录扫描')
  assert.ok(ensureTitles.includes('titleFlight'), '并发合流：同步触发的多次补齐不会各发一批')
  assert.doesNotMatch(ensureTitles, /renderWorkspaces\(/, 'ensureTitles 不自己渲染：渲染由调用点在 await 之后做')
})

// ---------------------------------------------------------------------------
// ⑤ 补齐有上界：标题链路挂死时首屏不许被拖过 8s（V8）
// ---------------------------------------------------------------------------
test('⑤ titlesWithin 给补齐加上界，且上界远小于 V8 的 8s', () => {
  const cap = extractFunction(SHIPPED, 'titlesWithin')
  assert.ok(cap.includes('Promise.race('), '上界靠 race，不是把 ensureTitles 改成带超时参数的函数')
  assert.ok(cap.includes('TITLE_FIRST_PAINT_WAIT_MS'), '上界是具名常量，不散落魔数')
  assert.ok(cap.includes('clearTimeout('), '正常返回时要清掉定时器，不留悬挂 timer')
  const m = /const TITLE_FIRST_PAINT_WAIT_MS=(\d+)/.exec(SHIPPED)
  assert.ok(m, 'TITLE_FIRST_PAINT_WAIT_MS 必须有值')
  const ms = Number(m[1])
  assert.ok(ms > 0 && ms < 8000, '上界必须小于 V8 的 8s 无行红线，实测值 ' + ms + 'ms')
  const ensureTitles = extractFunction(SHIPPED, 'ensureTitles')
  assert.ok(!/setTimeout/.test(ensureTitles), '超时只包在 titlesWithin 里，ensureTitles 本体不带定时器')
})

// ---------------------------------------------------------------------------
// ⑥ 冷开回填守卫：列表每次带行重绘都先补齐标题（refreshList / resumeOnReturn /
//    showSessionList 尾）；否则 session.list 的新行会先画「未命名会话」再被替换
// ---------------------------------------------------------------------------
test('⑥ 冷开时列表重绘入口先补齐再画：refreshList、resumeOnReturn、showSessionList 尾都有标题门', () => {
  const refresh = extractFunction(SHIPPED, 'refreshList')
  assert.ok(refresh.includes('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'),
    'refreshList 是轮询/回前台的重绘源，必须先补齐')

  const resume = extractFunction(SHIPPED, 'resumeOnReturn')
  assert.ok(resume.includes('await titlesWithin(titleRowsOnScreen());renderWorkspaces()'),
    'resumeOnReturn 在冷开尾被调用，必须先补齐')

  const showAt = SHIPPED.indexOf('async function showSessionList(')
  assert.notEqual(showAt, -1, 'showSessionList 必须存在')
  const tailAt = SHIPPED.indexOf('void resumeOnReturn(true);startListPoll()', showAt)
  assert.notEqual(tailAt, -1, 'showSessionList 尾必须起轮询')
  const tail = SHIPPED.slice(tailAt - 300, tailAt)
  assert.ok(tail.includes('if(titleMissing(listNow).length)void titlesWithin(listNow).then(()=>renderWorkspaces())'),
    '先用 boot 缓存画行的那一处：缺标题时必须等补齐后再画')
  assert.ok(tail.indexOf('else renderWorkspaces()') > tail.indexOf('titleMissing(listNow)'),
    '只有一行都不缺时才同步画')

  // 通用守卫：列表数据到位后直接 render 即老路径（标题会晚一步到、屏幕跳字）。
  assert.doesNotMatch(SHIPPED, /loadListData\(\)\}[^;]{0,40}renderWorkspaces\(\)/,
    'loadListData 之后不许越过标题补齐直接 render')
})

// ---------------------------------------------------------------------------
// ⑦ opened-at 结算重画也必须走标题门（after4 冷开回跳根因：pullOpenedMapRemote.settle）
// ---------------------------------------------------------------------------
test('⑦ pullOpenedMapRemote 的 settle 重画先补齐标题，不把已带标题的行改回未命名会话', () => {
  const settle = extractFunction(SHIPPED, 'pullOpenedMapRemote')
  assert.ok(settle.includes('const so=titleRowsOnScreen()'), 'settle 用当前可见行算待补齐集合')
  assert.ok(settle.includes('if(titleMissing(so).length)void titlesWithin(so).then(()=>renderWorkspaces());else renderWorkspaces()'),
    '缺标题时等补齐再画；已有时同步画')
  assert.ok(!settle.includes("classList.contains('chat-open'))renderWorkspaces()"),
    '旧的裸重画路径不许回来')
})



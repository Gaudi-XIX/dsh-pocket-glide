// 审计 P0-1（bundle E 第六节）：桥把真宿主的 state 应答裁剪成手机视图，但所有替身测试喂的都是
// 测试自造的对象 —— 真宿主改字段名/改形状时，`rows()` 会静默回空数组、`working` 会恒 false
// （2026-10-27 那轮 working 恒 false 就是这条：从 Bot 记录上取，而 live 只在 work.bots 里）。
//
// 本文件把两件事钉在一起：
//   ① 「桥消费的每个键」↔「ds-bot 真源里的字面量」（读真源，不读替身）；
//   ② 一份按真源形状构造的 state 应答喂给真的 botTeamView，断言手机视图取到了活态。
// ds-bot 是第三方装载包，位置随机器变：探不到源码就 skip（本机契约只能在本机校验）。
//
// 钉语义，不钉字面串（2026-12-13 改造的唯一判据）：ds-bot 0.4.9 把三处语义等价的地方改了形状
// （publicCards 加装饰器尾参 channel.js:288、doingOf 加 redact 第二参 turns.js:1318、rt.callDetail
// 加第三参并裹 sanitize approvals.js:395），19 条 assert.match 里 4 条因此假红：publicCards 的单参
// 调用、publicCards 的定义签名、doingOf 的调用与展开点、callDetail 的尾参形态 —— 桥依赖的字段一个都没变。
// 所以能与容器/键语义一一对应的断言，改成「从真源抽出函数、在 vm 里执行」的探针（D1–D4）；
// 只有调用点留在有界模式（函数名 + 首参精确、尾参可增）。升级不再以四条看不懂的字面串红开场，
// 而是由第四段漂移门一条消息点名 pinned vs installed，并附 re-pin 的恢复动作。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRecord } from '../lib/projections.js'

const BRIDGE_SOURCE = readFileSync(new URL('../lib/bridge.js', import.meta.url), 'utf8')

function dsBotRoot() {
  const candidates = [
    process.env.DSH_BOT_SRC,
    process.env.DSH_HOME && join(process.env.DSH_HOME, 'profiles', 'desktop', 'node_modules', 'ds-bot'),
    'F:/data/profiles/desktop/node_modules/ds-bot',
  ].filter(Boolean)
  return candidates.find((dir) => existsSync(join(dir, 'src', 'host', 'channel.js')))
}

const DS_BOT = dsBotRoot()
const hostSource = (rel) => readFileSync(join(DS_BOT, 'src', 'host', rel), 'utf8')

// The snapshot and the probes must agree on the same five sources; a key forgotten at re-pin
// would leave the drift gate looping over nothing and stay green.
const HOST_FILES = ['src/host/channel.js', 'src/host/turns.js', 'src/host/approvals.js', 'src/host/parts.js', 'src/host/store.js']

// The host side of the same discipline: "const name = <expr>" is pulled out of the installed
// source by bracket balance and executed in a fresh context. Only the functions the probes
// below need are read this way; a missing name or a missing sandbox binding throws (fast,
// never a silent skip).
function extractBinding(source, name) {
  const head = 'const ' + name + ' = '
  const at = source.indexOf(head)
  assert.notEqual(at, -1, 'const ' + name + ' must exist in the ds-bot source')
  const start = at + head.length
  let depth = 0
  let end = -1
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (ch === '\n' && depth === 0) return source.slice(start, end + 1)
    if (depth === 0) end = i
  }
  assert.fail('unbalanced brackets after ' + name)
}
const bind = (source, name, sandbox = {}) => vm.runInNewContext('(' + extractBinding(source, name) + ')', sandbox)

// The real function out of lib/bridge.js — a renamed key or a dropped branch can never
// leave these assertions green by accident (same splice discipline as
// test/device-panel-exec.test.js).
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `${name} must exist in lib/bridge.js`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  assert.fail(`unbalanced braces after ${name}`)
}

const botQuestions = vm.runInNewContext(`(${extractFunction(BRIDGE_SOURCE, 'botQuestions')})`, { isRecord })
const botTeamView = vm.runInNewContext(`(${extractFunction(BRIDGE_SOURCE, 'botTeamView')})`, { isRecord, botQuestions, Set })
// Objects built inside that context carry another realm's prototypes, so deepStrictEqual
// would fail on identity alone. The phone only ever sees JSON, so compare JSON.
const plain = (value) => JSON.parse(JSON.stringify(value))

// A state answer laid out exactly like the 0.5.0-alpha.2 state route: the view() fields
// with the live work domain spread onto the answer's top level. Arrays for bots and
// rooms, a Record for questions. Field names are the ones the contract test below pins
// to the ds-bot source.
const stateAnswer = () => ({
  revision: 7,
  mainBotIds: ['b1'],
  bots: [{ id: 'b1', name: 'Ops', role: 'editor', model: 'deepseek/x', sessionId: 's1', parts: ['s0'] }],
  rooms: [{ id: 'r1', name: 'Review', preview: 'Ops：看这里', members: [{ id: 'b1', name: 'Ops' }] }],
  // questions is a Record keyed by agent id (channel.js passes state.questions through
  // whole); the bridge hands the phone both the count and the cards, because a Bot card
  // never reaches the Host's user-questions event the landing page answers.
  questions: {
    b1: {
      id: 'q1',
      callId: 'c1',
      question: '要走哪条路？',
      options: [{ label: '甲' }, { label: '乙', description: '备选' }],
      multiSelect: false,
    },
  },
  work: {
    bots: { b1: { since: 1, tool: 'bash', target: 'bridge.js' } },
    rooms: { r1: [{ botId: 'b1', since: 2, tool: 'grep', speaking: true }] },
    approvals: [
      {
        id: 'a1',
        sessionId: 's1',
        botId: 'b1',
        roomId: 'r1',
        tool: 'bash',
        reason: 'needs to write',
        detail: { text: 'rm -rf build', code: 'x' },
        at: 5,
        answerable: true,
      },
    ],
  },
})

test('the Bot page view keeps reading the fields ds-bot actually sends', (t) => {
  if (!DS_BOT) {
    t.diagnostic('ds-bot host source not found; probed candidates: DSH_BOT_SRC, $DSH_HOME/profiles/desktop/node_modules/ds-bot, F:/data/profiles/desktop/node_modules/ds-bot; set DSH_BOT_SRC or DSH_HOME to the installed ds-bot')
    assert.fail('ds-bot host source is not installed beside this host — the contract gate cannot verify anything; set DSH_BOT_SRC or DSH_HOME')
  }
  const channel = hostSource('channel.js')
  const turns = hostSource('turns.js')
  const approvals = hostSource('approvals.js')
  const parts = hostSource('parts.js')
  const store = hostSource('store.js')

  // view().bots must stay an ARRAY: botTeamView's rows() only maps arrays, so a Record
  // here would answer [] and the phone would list no Bots at all.
  assert.match(channel, /bots: Object\.values\(state\.bots\)\.map\(/,
    'bots must be an array — a Record would make the phone list no Bots')
  // ...and every row must carry a string sessionId, which is botTeamView's filter.
  // The sessionId must be resolved through chatOf(bot.id) and carried via partId:
  // the phone opens the chat by this key, so deriving it from bot.id directly
  // would point the row at a chat the user cannot open.
  assert.match(channel, /const partId = rt\.chatOf\(bot\.id\)/,
    'bots rows must derive partId from chatOf(bot.id)')
  assert.match(channel, /sessionId: partId/,
    'bots[].sessionId is the key the phone opens the chat by')
  assert.match(channel, /mainBotIds: state\.mainBotIds/, 'mainBotIds is what marks a Bot as Main')

  // questions is a Record keyed by bot id; only its count crosses the tunnel. Bounded on
  // purpose: the function and its first argument must stay, a trailing decorator may be added.
  assert.match(channel, /questions:\s*publicCards\(\s*state\.questions\s*[,)]/, 'questions is built by publicCards from state.questions')
  assert.match(store, /questions: \{\}/, 'the store must still initialise questions as a Record')

  // The live half: work.bots[botId] / work.rooms[roomId] / work.approvals.
  // ds-bot 0.5.0-alpha.2 turned the live sub-views into a live domain: buildWorkBase()
  // (channel.js) builds work from rt.workView() / rt.roomWorkView() / the approvals
  // rows, and the state route spreads that domain onto the TOP LEVEL of the state
  // answer — the view()-embedded `work: {...}` literal is gone. The bridge reads
  // value.work.* off wherever the state answer carries it, so what must stay is the
  // builder's key set; the D5 probe below executes the real builder and feeds the
  // real botTeamView with its output.
  const WORK_KEYS = /const buildWorkBase = \(approvals\) => \(\{(?=(?:[^{}]|\{\})*bots: rt\.workView\(\))(?=(?:[^{}]|\{\})*rooms: rt\.roomWorkView\(\))(?=(?:[^{}]|\{\})*approvals\b)/
  assert.match(channel, WORK_KEYS,
    'buildWorkBase must keep the three keys the bridge trims (bots/rooms/approvals)')
  assert.doesNotMatch('const buildWorkBase = (approvals) => ({ bots: rt.workView(), rooms: rt.roomWorkView(), waiting: 1 })', WORK_KEYS, 'dropping the approvals key must fail')
  assert.doesNotMatch('const buildWorkBase = (approvals) => ({ bots: rt.workView(), approvals, waiting: 1 })', WORK_KEYS, 'dropping the rooms key must fail')
  assert.doesNotMatch('const buildWorkBase = (approvals) => ({ rooms: rt.roomWorkView(), approvals, waiting: 1 })', WORK_KEYS, 'dropping the bots key must fail')
  // working comes from work.bots[botId].tool — the D2 probe below pins that doingOf still emits
  // tool, so only the call site is kept here.
  assert.match(turns, /bots\[botId\] = \{ since: entry\.since, \.\.\.doingOf\(entry\b/,
    'work.bots is keyed by botId and carries doingOf output')
  // work.rooms[roomId] must stay an ARRAY of members: the bridge tests it with Array.isArray
  // and marks the group as running when it is non-empty.
  assert.match(turns, /rooms\[roomId\] = \[\.\.\.\(rooms\[roomId\] \?\? \[\]\), \{ botId, \.\.\.work/,
    'roomWorkView must stay an array per room')

  // approvals: the bridge reads exactly id/sessionId/botId/roomId/tool/reason/detail/at/answerable.
  // The "...entry" spread and answerable are pinned by the D3 probe; the call site stays bounded so an
  // extra trailing argument (ownerSessionId, wrapped in sanitize) does not read as a broken contract.
  assert.match(approvals, /detail:[\s\S]{0,120}?rt\.callDetail\?\.\(\s*owner\.sessionId,\s*request\.callId\b/, 'approval detail is the callDetail text the phone shows')
  assert.match(approvals, /at: Date\.now\(\)/, 'approval at is the age the phone prints')

  // bot.earlier cursor: {part, beforeSeq} — a malformed cursor silently restarts the feed.
  assert.match(parts, /Number\.isInteger\(cursor\?\.part\)/, 'earlierPage reads cursor.part')
  assert.match(parts, /Number\.isInteger\(cursor\?\.beforeSeq\)/, 'earlierPage reads cursor.beforeSeq')

  // —— 执行态探针（D1–D4）：上面删掉的字面串断言由这里接手。每条断言的是值与容器，
  // 不用「函数存在」充数；抽出或执行失败会抛，不会静默变绿。——
  const publicCards = bind(channel, 'publicCards')
  // D1：容器是 Record、键不丢、imOrigin 剥离、装饰器合并且可缺省。只断桥真读的叶子
  // （botQuestions 读 card.id / card.question / card.detail / card.options[].label+description /
  //  card.multiSelect / card.allowCustom / card.askedAt）；宿主多发一个桥不读的键（expiresAt）不再算红。
  assert.deepEqual(Object.keys(plain(publicCards())), [], 'publicCards of a missing Record is an empty Record')
  assert.deepEqual(Object.keys(plain(publicCards({}))), [], 'publicCards of an empty Record is an empty Record')
  const cards = {
    b1: {
      id: 'q1',
      question: '哪条路？',
      detail: '甲是默认路线',
      options: [{ label: '甲' }],
      multiSelect: false,
      allowCustom: true,
      askedAt: 5,
      imOrigin: 'im',
      expiresAt: 7,
    },
  }
  const shown = plain(publicCards(cards))
  assert.deepEqual(Object.keys(shown), ['b1'],
    'publicCards keeps every key — a container change would zero the count the bridge reads')
  assert.equal(shown.b1.id, 'q1', 'publicCards keeps card.id — the questionId the phone answers by')
  assert.equal(shown.b1.question, '哪条路？', 'publicCards keeps card.question')
  assert.equal(shown.b1.detail, '甲是默认路线', 'publicCards keeps a string card.detail')
  assert.deepEqual(shown.b1.options.map((option) => option.label), ['甲'], 'publicCards keeps options[].label')
  assert.equal(shown.b1.options[0].description, undefined, 'publicCards invents no description for an option without one')
  assert.equal(shown.b1.multiSelect, false, 'publicCards keeps card.multiSelect')
  assert.equal(shown.b1.allowCustom, true, 'publicCards keeps card.allowCustom')
  assert.equal(shown.b1.askedAt, 5, 'publicCards keeps a number card.askedAt')
  assert.equal('imOrigin' in shown.b1, false, 'publicCards strips imOrigin')
  const decorated = plain(publicCards(cards, (sessionId, raw) => (sessionId === 'b1' && raw.imOrigin === 'im' ? { imWithheld: true } : undefined)))
  assert.equal(decorated.b1.imWithheld, true, 'publicCards merges a decorator result onto the card')
  assert.equal(decorated.b1.id, 'q1', 'a decorator result does not replace card.id')
  assert.equal(decorated.b1.question, '哪条路？', 'a decorator result does not replace card.question')
  const undecorated = plain(publicCards(cards, () => undefined))
  assert.deepEqual(Object.keys(undecorated), Object.keys(shown),
    'a decorator that returns undefined leaves the key set untouched')
  assert.equal(undecorated.b1.id, shown.b1.id, 'a decorator that returns undefined leaves card.id untouched')
  assert.equal(undecorated.b1.imWithheld, undefined, 'a decorator that returns undefined adds nothing')
  // 串联：宿主真产出的 questions Record 直接喂桥的 botQuestions —— 键、id、question 都得数得出来。
  const answered = botQuestions(publicCards(stateAnswer().questions), stateAnswer().bots)
  assert.equal(answered.count, 1, 'the bridge counts the questions the Host actually produces')
  assert.equal(answered.items[0].sessionId, 's1', 'the card is keyed by botId and opens that bot chat')

  // D2：doingOf 必带 tool（手机画的就是它），空白折叠与 basename 抽取不退化。只断值，不 pin 键集。
  const doingOf = bind(turns, 'doingOf', { rt: {}, VAULT_SHELL_TOOL: 'vault_shell' })
  const calls = new Map([[0, { name: 'bash', args: JSON.stringify({ file_path: 'lib/bridge.js', description: 'read the bridge' }) }]])
  const doing = plain(doingOf({ calls, step: 'reading  bridge.js  now' }))
  assert.equal(doing.tool, 'bash', 'doingOf carries the tool the phone draws')
  assert.equal(doing.said, 'reading bridge.js now', 'said collapses whitespace')
  assert.equal(doing.note, 'read the bridge', 'note carries the call description')
  assert.equal(doing.target, 'bridge.js', 'target takes the basename')
  assert.equal(plain(doingOf({ calls: new Map(), localDoing: { tool: 'thinking' } })).tool, 'thinking',
    'a Bot with no call falls back to localDoing')

  // D3：view() 返回 ...entry（fixture 里那 8 个键全在），detail 只比桥读的 text/code 两个叶子，answerable 由 answer 决定；不 pin 键集。
  const approvalView = bind(approvals, 'view', { rt: {} })
  const approval = { id: 'a1', sessionId: 's1', botId: 'b1', roomId: 'r1', tool: 'bash', reason: 'needs to write', detail: { text: 'rm -rf build', code: 'x' }, at: 5 }
  const answeredView = plain(approvalView({ ...approval, answer: () => {} }))
  for (const [key, value] of Object.entries(approval)) if (key !== 'detail') assert.deepEqual(answeredView[key], value, 'view keeps ' + key)
  assert.equal(answeredView.detail.text, approval.detail.text, 'view keeps detail.text')
  assert.equal(answeredView.detail.code, approval.detail.code, 'view keeps detail.code')
  assert.equal(answeredView.answerable, true, 'an approval with an answer is answerable')
  const unanswered = plain(approvalView(approval))
  for (const [key, value] of Object.entries(approval)) if (key !== 'detail') assert.deepEqual(unanswered[key], value, 'view keeps ' + key)
  assert.equal(unanswered.detail.text, approval.detail.text, 'view keeps detail.text')
  assert.equal(unanswered.detail.code, approval.detail.code, 'view keeps detail.code')
  assert.equal(unanswered.answerable, false, 'an approval without an answer is not answerable')

  // D4：没有自己 chat part 的 Bot 回退 botId，否则它会从列表里消失。
  const botChats = { b1: { sessionId: 's1' }, b2: { sessionId: '' }, b3: {} }
  const chatOf = bind(store, 'chatOf', {
    botOf: (id) => botChats[id],
    sessionIdOf: (id) => (typeof id === 'string' && id !== '' ? id : undefined),
  })
  assert.equal(chatOf('b1'), 's1', 'a Bot with its own chat part opens that chat')
  assert.equal(chatOf('b2'), 'b2', 'an empty sessionId falls back to the bot id')
  assert.equal(chatOf('b3'), 'b3', 'a Bot without sessionId falls back to the bot id')
  assert.equal(chatOf('unknown'), 'unknown', 'an unknown bot id falls back to itself')

  // D5（2026-12-30，ds-bot 0.5.0-alpha.2）：live 域化后，state 应答顶层的 work 由
  // buildWorkBase() 构造。抽出真源里的 buildWorkBase、在 vm 里喂 rt 桩执行，产物
  // （真实的 work 域形状）直接喂真的 botTeamView——桥消费的三键在真宿主形状上必须全活。
  const buildWorkBase = bind(channel, 'buildWorkBase', {
    rt: {
      workView: () => ({ b1: { since: 1, tool: 'bash', target: 'lib/bridge.js' } }),
      agentWorkView: () => ({}),
      roomWorkView: () => ({ r1: [{ botId: 'b1', since: 2, tool: 'grep', speaking: true }] }),
      roomDelegationsView: () => ({}),
      roomActive: () => false,
      waitingView: () => ({}),
      pausedWorksView: () => [],
      turnsView: () => ({}),
      steeredView: () => ({}),
      canBackgroundView: () => ({}),
    },
    state: { rooms: {} },
  })
  const liveWork = plain(buildWorkBase([{
    id: 'a1', sessionId: 's1', botId: 'b1', roomId: 'r1', tool: 'bash',
    reason: 'needs to write', detail: { text: 'rm -rf build', code: 'x' }, at: 5, answerable: true,
  }]))
  assert.deepEqual(Object.keys(liveWork.bots), ['b1'], 'the live work domain still keys bots by botId')
  assert.deepEqual(Object.keys(liveWork.rooms), ['r1'], 'the live work domain still keys rooms by roomId')
  assert.equal(Array.isArray(liveWork.approvals) && liveWork.approvals.length, 1, 'the live work domain still carries the approvals array')
  const liveView = botTeamView({
    mainBotIds: ['b1'],
    bots: [{ id: 'b1', name: 'Ops', sessionId: 's1' }],
    rooms: [{ id: 'r1', name: 'Review', members: [{ id: 'b1', name: 'Ops' }] }],
    questions: {},
    work: liveWork,
  })
  assert.deepEqual(plain(liveView.bots[0].working), { tool: 'bash' }, 'botTeamView reads working off the real buildWorkBase output')
  assert.equal(liveView.rooms[0].running, true, 'botTeamView reads room running off the real buildWorkBase output')
  assert.equal(plain(liveView.work.approvals[0]).id, 'a1', 'botTeamView passes the real approvals rows through')
})

test('botTeamView turns a ds-bot shaped state answer into the phone view', () => {
  const view = botTeamView(stateAnswer())
  assert.equal(view.mainBotIds.length, 1)
  assert.deepEqual(plain(view.bots[0]), {
    id: 'b1',
    name: 'Ops',
    role: 'editor',
    model: 'deepseek/x',
    sessionId: 's1',
    waiting: false,
    // Q2-②：hidden 是宿主 bot 记录里的标记，桥必须下发（「其他 BOT」卡按它折叠）。
    // 缺省落成 false 而不是 undefined——前端只认严格的 true。
    hidden: false,
    working: { tool: 'bash' },
  })
  // Paired with a prefetch context the row gains exactly two fields (task card
  // 2026-10-29 §3 B3): the clock comes from the bridge's own session.list rows
  // (the Host's state view has no updatedAt), the pin from the UNFILTERED
  // workspace snapshot. Without ctx neither field is added — the older call path
  // stays byte-identical, which is why the assertion above still holds.
  const withCtx = botTeamView(stateAnswer(), {
    pinnedIds: new Set(['s1']),
    updatedAtOf: (id) => (id === 's1' ? 1730000000000 : 0),
  })
  assert.deepEqual(plain(withCtx.bots[0]), {
    id: 'b1',
    name: 'Ops',
    role: 'editor',
    model: 'deepseek/x',
    sessionId: 's1',
    waiting: false,
    hidden: false,
    updatedAt: 1730000000000,
    pinned: true,
    working: { tool: 'bash' },
  })
  // Q2-② 的另一半：宿主标了 hidden 的 bot 必须原样过桥，否则「其他 BOT」卡无从折叠。
  const marked = stateAnswer()
  marked.bots[0].hidden = true
  assert.equal(botTeamView(marked).bots[0].hidden, true,
    'a bot the Host marked hidden travels as hidden')
  assert.equal(botTeamView(marked).bots[0].hidden === true, true,
    'only a strict true marks a bot hidden — a truthy leftover must not')
  assert.equal(botTeamView(stateAnswer()).bots[0].hidden, false,
    'an unmarked bot is hidden:false, never undefined')
  assert.deepEqual(plain(view.rooms[0]), {
    id: 'r1',
    name: 'Review',
    preview: 'Ops：看这里',
    running: true,
    members: [{ id: 'b1', name: 'Ops' }],
  })
  // The card travels with the roster: the key is the agent id (botId), the session id is
  // resolved from that roster (that is what the answer route wants), and the card's own
  // fields are copied verbatim — label text included, because ds-bot matches answers by it.
  assert.deepEqual(plain(view.questions), {
    count: 1,
    items: [
      {
        botId: 'b1',
        sessionId: 's1',
        questionId: 'q1',
        question: '要走哪条路？',
        options: [{ label: '甲' }, { label: '乙', description: '备选' }],
        multiSelect: false,
        allowCustom: false,
      },
    ],
  })
  assert.deepEqual(plain(view.work.approvals[0]), {
    id: 'a1',
    sessionId: 's1',
    botId: 'b1',
    roomId: 'r1',
    tool: 'bash',
    reason: 'needs to write',
    detail: { text: 'rm -rf build', code: 'x' },
    at: 5,
    answerable: true,
  })
})

test('a working flag on the Bot record itself is not what the phone reads', () => {
  // The 2026-10-27 defect: work looked like it could be read off the Bot record, and it
  // answered false for ever. work.bots is the only live source (bundle E P0-1).
  const view = botTeamView({
    mainBotIds: [],
    bots: [{ id: 'b1', name: 'Ops', sessionId: 's1', working: true }],
    rooms: [],
    questions: {},
    work: { bots: {}, rooms: {}, approvals: [] },
  })
  assert.equal(view.bots[0].working, false, 'work.bots is the only live source of working')
})

// 漂移归因门（第四段）：快照与安装态不一致时失败并点名 pinned vs installed，而不是让上面的探针
// 用一串看不懂的差集失败。恢复动作写进消息里：先跑语义探针确认桥没坏，再重新钉 fixture。
// DSH_BOT_HOST_SHAPE 只覆盖 fixture 路径（AC2 用它注入一次漂移），安装目录永远从 ds-bot 真源读。
test('the pinned contract snapshot matches the installed ds-bot', (t) => {
  if (!DS_BOT) {
    t.diagnostic('ds-bot host source not found; probed candidates: DSH_BOT_SRC, $DSH_HOME/profiles/desktop/node_modules/ds-bot, F:/data/profiles/desktop/node_modules/ds-bot; set DSH_BOT_SRC or DSH_HOME to the installed ds-bot')
    assert.fail('ds-bot host source is not installed beside this host — the contract gate cannot verify anything; set DSH_BOT_SRC or DSH_HOME')
  }
  const fixture = process.env.DSH_BOT_HOST_SHAPE ?? fileURLToPath(new URL('./fixtures/ds-bot-host-shape.json', import.meta.url))
  assert.ok(existsSync(fixture), 'the contract snapshot is missing at ' + fixture + ' — regenerate it from the installed ds-bot')
  const pinned = JSON.parse(readFileSync(fixture, 'utf8'))
  const installed = JSON.parse(readFileSync(join(DS_BOT, 'package.json'), 'utf8')).version
  const drift = []
  if (pinned.version !== installed) drift.push('version pinned ' + pinned.version + ' vs installed ' + installed)
  const pinnedRels = Object.keys(pinned.sources ?? {}).sort()
  const missingRels = HOST_FILES.filter((rel) => !pinnedRels.includes(rel))
  assert.deepEqual(pinnedRels, [...HOST_FILES].sort(),
    'the snapshot must pin every host source the probes read — missing: ' + (missingRels.join(', ') || 'none') + '; re-pin test/fixtures/ds-bot-host-shape.json')
  for (const [rel, sha] of Object.entries(pinned.sources)) {
    const actual = createHash('sha256').update(readFileSync(join(DS_BOT, rel))).digest('hex')
    if (actual !== sha) drift.push(rel + ' pinned ' + sha.slice(0, 12) + '… vs installed ' + actual.slice(0, 12) + '…')
  }
  assert.deepEqual(drift, [], 'ds-bot drifted from the pinned contract snapshot — run the semantic probes, then re-pin test/fixtures/ds-bot-host-shape.json:\n  ' + drift.join('\n  '))
})
// WP-REPO-B — 仓库面卫生钉（change 2026-10-02-fix-pocket-audit-remediation）
//
// 面：只读源码文本 / JSON。不起服务、不开 socket、不触网、不碰真机 profile、
// 不读写任何真机数据根（`%LOCALAPPDATA%\dsh-pocket`、`~\.dsh` 都不在本文件的面上）。
// 本文件 spawn 的子进程有两类：① ⑧ 的 `tools/fetch-cloudflared.mjs --print`，那条分支
// （脚本里的 `printOnly`）只打印契约、`process.exit(0)`，不下载、不落盘；本文件另外
// 钉了「跑完 `vendor/` 的存在性与跑前一致」，所以它连目录都不会建。② 文件末尾 ⑭ 的
// cookie jar 输入契约用例只以缺参/坏路径/坏格式调用 `tools/verify-entry-tunnel-priority.mjs`，
// 这些分支在输入校验阶段同步退出，不起浏览器、不连 CDP、不发网络请求；临时目录只落 os.tmpdir 并回收。
//
// 每条 test 头上都有一行「钉的是哪句语义」，那是这条断言的**存在理由**。
// 本仓已有教训：一条只写数字的源级计数断言，下一个 worker 的第一反应是删断言。
// 所以要动这里之前，先改被钉的那句话（README / package.json / 工具头注），再随动本文件；
// 反过来做（删断言保字面）就是让同一句谎话重新上岗。
//
// 这份文件**故意不钉**的东西（不是漏了，别顺手补上）：
//   · `package.json version` 的**数值** —— 提位属发布决策，钉住现值等于替那个决策投票。
//     从 0.2.0 起本仓维护 `CHANGELOG.md`（README「打包与许可」已改写成引它为准），
//     所以 ⑨ 钉的是「CHANGELOG 在场 + 其中最新一节就是当前版本 + README 不再声称不维护它」，
//     仍然不钉版本号本身、也不钉任何条目的正文。
//   · `pnpm-workspace.yaml` 是否存在 —— LEAD（K-3）裁的是「删，或缩成真实需要的最小声明」
//     两条都可，而且 `pnpm approve-builds` 这类正常操作本来就会把它再生成一遍；
//     钉存在性会把合法的工具行为读成红。WP-REPO-B 已经把它删了，账在 handoff 里。
//   · `lib/**` 的实现细节与 `lib/constants.js` 的导出数值（连接密码位数、cookie TTL……）
//     —— 这些符号此刻由 bridge 域工人独占写，钉它的现值就是跨包假红。本文件只在 ⑧ 读
//     `lib/tunnel.js` 的**契约字面**（pin / 资产名 / 摘要 / vendor 档名），因为那条关系是
//     「工具 ↔ 运行时」，红的时候两边都归仓库面读者管，且 tunnel 侧当前无人改写。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const pkg = JSON.parse(read('package.json'))

// ①（tasks.md AC-R 第①条）
// 钉的是哪句语义：README「打包与许可」第一行——「`package.json files` = lib/**/*.js、
// client/**/*.js、`test`、`tools`、`cordis.patch.yml`、`README.md`、`LICENSE`、`CHANGELOG.md`」，加上同节
// 那句「列全 `test`/`tools` 的意义是：发布件里 `npm test` 与 README 承诺的工具面真能跑」。
// `test` 不在 files 里 ⇒ `npm pack` 出来的包跑不出 README 承诺的验证；`tools` 不在 ⇒ README
// 「测试与工具」整节对发布态用户是空头话。同时钉「每一项都真在盘上」：`files` 里的幽灵项
// 是下一次「声明了一个已经不存在的东西」的起点，而这正是本卡整族错误的形状。
test('① files 收编了 README 承诺的每一项，且每一项都在盘上', () => {
  for (const promised of ['test', 'tools', 'LICENSE', 'cordis.patch.yml', 'README.md', 'CHANGELOG.md']) {
    assert(pkg.files.includes(promised), `package.json files 必须含 '${promised}'（README 正在承诺它）`)
    assert(existsSync(join(root, promised)), `files 里的 '${promised}' 必须真在仓里，不能只是声明`)
  }
  assert.match(
    pkg.scripts.test,
    /test\/\*\.test\.js/,
    '默认测试命令必须跑 test/ 套件；改了它就同时改 files 与 README，别只改一处',
  )
})

// ②（tasks.md AC-R 第②条）
// 钉的是哪句语义：`package.json` 的 `"license": "MIT"` 这一**声明**。
// 声明一个许可证而没有正文 = 把许可义务推给读者去猜；正文里留着模板占位
// （`{yyyy}` / `{name of copyright owner}`）= 有正文但没署名，法律上仍然没落地。
// 权利人名字本身不钉死（WP-REPO 记档：LEAD 若换正式权利人名称，只改那一行）——钉的是
// 「填过年份的版权声明行存在」这个不随人名漂移的形状。
test('② 声明 MIT ⇒ LICENSE 正文在场、随包发布、不是未填模板', () => {
  assert.equal(pkg.license, 'MIT', 'README 与 LICENSE 都以这个 SPDX id 为准')
  assert(pkg.files.includes('LICENSE'), '许可证正文必须随包发布，否则声明到用户手里是空的')
  const license = read('LICENSE')
  assert.match(
    license.split('\n').slice(0, 4).join('\n'),
    /MIT License/,
    '首屏必须是 MIT License 标题（不是自写摘要顶上去的）',
  )
  assert.doesNotMatch(license, /\{yyyy\}|\{name of copyright owner\}/, '附录占位不得原样留着')
  assert.match(license, /Copyright\s+(?:\(c\)\s+)?\d{4}/i, '必须有一行填了年份的版权声明')
})

// ③（tasks.md AC-R 第③条）
// 钉的是：install-to-profile 只可能装本仓；退役包名不作为身份；包名 == package.json name；
// `link:` 目标必须由脚本自身位置（import.meta.url）推导并规范化为正斜杠，不写死某台机器或某个目录；
// preflight 的源树缺件拒写、profile 缺失拒写与「备份先于改动」保留。
// 行为面（任意克隆路径的 --dry-run、拒写、备份与写入）由 test/install-to-profile.test.js 在隔离临时目录验证。
test('③ install-to-profile 只可能装现役包，且不合格拒写', () => {
  const src = read(join('tools', 'install-to-profile.mjs'))
  assert.doesNotMatch(src, new RegExp(['@def', 'ws'].join('') + '/dsh-phone-native'), '退役包名不得再作为身份出现在脚本里')
  const declared = /const PACKAGE_NAME = '([^']+)'/.exec(src)?.[1]
  assert.equal(declared, pkg.name, '脚本里的包名必须等于 package.json name（一致性钉，不是现值钉）')
  assert.ok(!pkg.files.includes('!tools/install-to-profile.mjs'), '该工具必须随包出货：随包测试会读取并复制它')
  // 不变量：link 目标由脚本自身位置推导，不写死盘符或某个目录；具体写法由隔离行为测试覆盖。
  assert.match(src, /import\.meta\.url/, 'link 目标必须从脚本自身位置推导')
  const linkLine = src.split(/\r?\n/).find((line) => /^\s*const\s+LINK_PATH\s*=/.test(line))
  assert.ok(linkLine, 'LINK_PATH 必须声明（junction 桥接是本仓的装机方式）')
  assert.match(linkLine, /\blink:/, 'LINK_PATH 必须是 link: 形态')
  assert.match(linkLine, /\bsourceRoot\b/, 'LINK_PATH 必须引用 sourceRoot，不得写死目录')
  assert.doesNotMatch(linkLine, /link:[A-Za-z]:/, 'LINK_PATH 声明不得写死盘符')
  assert.doesNotMatch(linkLine, /link:\//, 'LINK_PATH 声明不得写死绝对目录')
  // preflight 只做源树/目标体检，不再拿硬编码 LINK_PATH 比较；行为由隔离测试覆盖。
  const preflightStart = src.indexOf('function preflight()')
  const preflightEnd = src.indexOf('function runPnpm', preflightStart)
  assert.ok(preflightStart > 0 && preflightEnd > preflightStart, 'preflight 与 runPnpm 必须存在')
  const preflight = src.slice(preflightStart, preflightEnd)
  assert.doesNotMatch(preflight, /\bLINK_PATH\b/, 'preflight 不得拿硬编码 LINK_PATH 与自身位置比较')
  assert.match(preflight, /REQUIRED_SOURCE_FILES/, 'preflight 必须核对源树必需文件（缺件即拒写）')
  assert.match(preflight, /PROFILE_PKG/, 'preflight 必须核对目标 profile')
  assert.match(src, /--no-backup is not supported/, '备份是回滚路径，不许提供「不备份」的出口')
  const backupAt = src.indexOf('copyFileSync(PROFILE_PKG, backupPath)')
  const writeAt = src.indexOf("writeFileSync(PROFILE_PKG, out, 'utf8')")
  assert.ok(backupAt > 0 && writeAt > backupAt, '必须先备份再改 profile')
  assert.match(src, /const withInstall = argv\.includes\('--install'\)/, "pnpm install 必须保持显式 opt-in：登记了却没装成就是半改态")
})

// ④（tasks.md AC-R 第④条）
// 钉的是哪句语义：README「测试与工具」节里**不再有**「闭环测试」这一承诺。原根级
// `test-closed-loop.mjs` 的三条断言都与现码相反（`Max-Age=31536000` vs 现值 30 天、
// 「必须把连接密码打到日志」vs bridge 域禁令「日志不落 PIN」、打的还是已退役的 `/phone*`
// 路由族），而它 import 的目录已不存在 ⇒ 它连跑都跑不起来。不可复验的承诺比没承诺更危险：
// 它会让人以为闭环已经验过。删文件 + 同步 README 是同一笔动作，这里钉后半句。
test('④ 退役的闭环脚本没有尸体，也没有残留承诺', () => {
  assert.equal(existsSync(join(root, 'test-closed-loop.mjs')), false, '根级闭环脚本必须不在')
  assert.doesNotMatch(read('README.md'), /closed-loop/i, 'README 不得再承诺闭环测试')
})

// ⑤（tasks.md AC-R 第⑤条）
// 钉的是哪句语义：README 节标题「形态：插件，不是独立进程」及其正文那句「**没有 main 守卫**
// ⇒ `node lib/index.js` 不是运行方式，装载只由宿主完成」。原 README 写「独立桥进程
// （`node lib/index.js`，插件内无构建）」⇒ 照它运维得到的是「命令静默什么都不发生」，
// 并且把「改 `lib/**` 必须重启 DeepSeek Harness」这个关键前提整个藏掉了。
// 负向 + 正向成对钉：只删错话不写对话，措辞下一轮就会漂回去。
test('⑤ README 不再卖「独立桥进程」，且正向说法在位', () => {
  const readme = read('README.md')
  assert.doesNotMatch(readme, /独立桥进程/, '「独立桥进程」是本卡 R6 明确改掉的事实错误')
  assert.match(readme, /不是独立进程/, '与上一句成对：对话必须留在文档里')
  assert.match(readme, /重启/, '「改源码/新增 bundle 须重启宿主」这句前提不许被顺手删掉')
})

// ⑥
// 钉的是哪句语义：旧归档不散落插件仓根目录，且已从插件仓迁出。它原来躺在宿主 `link:` 的
// 目标目录里 ⇒ 死码位于可加载树内，宿主重启就可能把它当插件内容读。这里钉的是边界
// 「插件仓内不放归档」，不是那几个旧归档文件名；旧目录名拆开构造，不在发布件里留字面量。
test('⑥ 插件仓内不放归档（死码不得躺在可加载树里）', () => {
  const oldArchiveDir = ['_', 'archive'].join('')
  const oldArchiveName = ['pre-pocket', '20260929'].join('-')
  assert.equal(existsSync(join(root, oldArchiveDir)), false, '插件仓顶层不应再留有旧归档目录')
  assert.equal(existsSync(join(root, oldArchiveDir, oldArchiveName)), false, '旧归档目录必须已迁出')
  assert.doesNotMatch(read('README.md'), new RegExp(oldArchiveName), '文档也不得再指回仓内旧归档路径')
})

// ⑦ — `package.json description`（WP-REPO-B 唯一被允许改动的字段）
// 钉的是哪句语义：本仓的实际形态（README 形态节 + `dsh.bundle.patch` 装载链）。旧值
// 「Independent lightweight bridge」在 npm 页与宿主插件列表里会被读成「独立进程的桥」，
// 而 README 已经用整节压住这个误读；「phone-native」是退役身份（AGENTS.md 硬约束 1/6：
// `dsh-phone-native` 目录已不存在，pocket 由它更名演进）。钉的是**类别词**（plugin／插件）与两个
// 会撒谎的字面，不钉整句措辞——句子可以润色，撒谎不许。
test('⑦ 包描述自述为插件，不暗示独立服务，不带退役身份', () => {
  assert.match(pkg.description, /\bplugin\b|插件/i, '元数据必须把这东西说成插件')
  assert.doesNotMatch(pkg.description, /independent/i, '旧措辞的「Independent」= 独立进程暗示，与 README 形态节相反')
  assert.doesNotMatch(pkg.description, /standalone/i, '同上：不许换皮回「可单独起」')
  assert.doesNotMatch(pkg.description, /phone-native/i, '退役包身份不得回到元数据')
  assert.doesNotMatch(pkg.description, /\bnode lib\/index\.js\b/, '描述里不许出现「运行方式」——它不是这么跑的')
})

// ⑧（前棒 handoff 建议的可选第⑦条，本包落成第⑧条）
// 钉的是哪句语义：README「隧道」节那句「它写出的文件名就是解析链要查的
// `vendor/cloudflared(.exe)`（不是发布件原名），版本与摘要都从 `lib/tunnel.js` 里读，
// 不自己另抄一份」。旧状态是**写侧与读侧永不相交**：工具写 `cloudflared-windows-amd64.exe`
// （GitHub 发布件原名），`resolveCloudflared()` 只查 `<plugin root>/vendor/cloudflared(.exe)`
// ⇒ 下载成功、隧道照旧回落 PATH，而脚本尾语承诺「lib/tunnel.js will pick this up from
// vendor/ automatically」为假；同时脚本默认 `'latest'` 且不校 sha256 ⇒ 它产出的二进制绕过
// 运行时钉版与校验。这一条是「工具跑成功但永远不被取用」这类漂移的唯一防线。
test('⑧ fetch-cloudflared 与 tunnel.js 的 vendor 契约同源（--print 不联网、不落盘）', (t) => {
  const tunnelSrc = read('lib/tunnel.js')
  const toolSrc = read(join('tools', 'fetch-cloudflared.mjs'))

  // (a) 文件名：两侧必须是同一对平台字面量，且落在同一个目录。
  const NAME_TERNARY = /process\.platform === 'win32' \? '([^']+)'\s*:\s*'([^']+)'/
  const inTool = toolSrc.match(NAME_TERNARY)
  const inTunnel = tunnelSrc.match(NAME_TERNARY)
  assert(inTool && inTunnel, '任一侧不再用「win32 三元挑文件名」这个形状时，改两侧并保住本条，别删断言')
  assert.deepEqual(
    [inTool[1], inTool[2]],
    [inTunnel[1], inTunnel[2]],
    '工具写出的文件名必须就是 resolveCloudflared() 探测的文件名（永不相交就是原事故）',
  )
  assert.match(tunnelSrc, /\.\.\/vendor\/\$\{exe\}/, '解析链的 vendor 档 = <plugin root>/vendor/（lib/ -> ../vendor）')
  assert.match(toolSrc, /path\.join\(\s*pluginRoot,\s*'vendor'\s*\)/, '工具写的必须是同一个 vendor/ 目录')

  // (b) 单一真源：工具里不许另抄版本或摘要。
  assert.doesNotMatch(toolSrc, /'2026\.8\.2'|c29eee/, '工具自己抄一份 pin/摘要 = 把下一次漂移排进日程；它现在读 lib/tunnel.js')
  assert.doesNotMatch(toolSrc, /CLOUDFLARED_VERSION \|\| 'latest'/, "默认版本回到 'latest' 就等于产出运行时不肯收的二进制")

  // (c) 运行时侧的契约字面（本机平台那一项）。
  const pin = /const CLOUDFLARED_VERSION = '([^']+)'/.exec(tunnelSrc)?.[1]
  assert(pin, 'lib/tunnel.js 不再声明这个 const 时：此处与工具的 readPinnedContract() 一起随动')
  const key = `${process.platform}-${process.arch}`
  const table = /const ASSETS = \{([\s\S]*?)\n\}/.exec(tunnelSrc)?.[1] ?? ''
  const entry = new RegExp(`'${key}':\\s*\\{([^}]*)\\}`).exec(table)
  if (entry === null) {
    t.skip(`lib/tunnel.js 的 ASSETS 未钉 ${key}，本条只在钉了本平台时验`)
    return
  }
  const assetFile = /file:\s*'([^']+)'/.exec(entry[1])?.[1]
  const assetSha = /sha256:\s*'([0-9a-f]+)'/.exec(entry[1])?.[1]
  assert(assetFile && assetSha, `ASSETS['${key}'] 必须同时给出 file 与 sha256`)

  // (d) 跑 `--print`：printOnly 分支只打印契约。显式清掉 CLOUDFLARED_VERSION 覆盖，
  // 因为这条钉的是「默认取的就是运行时 pin」。
  const env = { ...process.env }
  delete env.CLOUDFLARED_VERSION
  const vendorBefore = existsSync(join(root, 'vendor'))
  const run = spawnSync(process.execPath, [join(root, 'tools', 'fetch-cloudflared.mjs'), '--print'], {
    cwd: root,
    encoding: 'utf8',
    env,
  })
  assert.equal(existsSync(join(root, 'vendor')), vendorBefore, '--print 不许建目录或落件（它只报契约）')
  const out = run.stdout ?? ''
  const pinMatch = /runtime pin\s*: (\S+) \(([^)]+)\)/.exec(out)
  const printedPin = pinMatch?.[1]
  const printedAsset = pinMatch?.[2]
  const printedSha = /expected sha\s*: ([0-9a-f]+)/.exec(out)?.[1]
  const printedTarget = /vendor target:\s*(.+)$/m.exec(out)?.[1]?.trim()
  assert(printedPin && printedAsset && printedSha && printedTarget, `--print 的输出形状变了，解析跟着改：\n${out}`)
  assert.equal(printedPin, pin, '打印的 pin 必须等于 lib/tunnel.js 的 CLOUDFLARED_VERSION')
  assert.equal(printedAsset, assetFile, '取件用的发布件原名必须等于 ASSETS 里本平台那一项')
  assert.equal(printedSha, assetSha, '打印并用于校验的摘要必须来自 ASSETS，不另存一份')
  assert.equal(
    basename(printedTarget),
    process.platform === 'win32' ? inTunnel[1] : inTunnel[2],
    'vendor 目标文件名必须就是解析链探测的那个名字',
  )
  if (/\.tgz$/.test(assetFile)) {
    // macOS 的发布件是 .tgz，与「vendor/ 只当裸可执行件探测」冲突：README 已写明这条走
    // 运行时懒下载。工具在打印完契约之后 fail-loud，是**设计如此**，不是本条的红。
    assert.match(run.stderr ?? '', /is an archive/, 'darwin 应当指名道姓地拒绝 .tgz 进 vendor，而不是默默放个解包件')
  } else {
    assert.equal(run.status, 0, `--print 应零退出：${run.stderr?.trim()}`)
  }
})

// ⑨（ship 随发布，2026-10-03 起）
// 钉的是哪句语义：README「打包与许可」的版本策略句。0.1.0 那会儿它写的是「本仓**不维护
// CHANGELOG**（变更账在 git log 与 flow change 卡里）」——那是一句**事实陈述**，不是愿望清单；
// 既然 0.2.0 起建了 CHANGELOG，就必须同时把那句改成指向它，否则 README 就在撒谎（本卡纪律：
// 删掉一句错话必须配一句对话，见 ⑤ 的负正成对）。
// 仍然**不钉**：版本号的数值（提位是发布决策，钉住现值等于替那个决策投票）、任何条目的正文。
test('⑨ CHANGELOG.md 在场、最新一节跟着 version 走，且 README 不再声称不维护它', () => {
  const changelogPath = join(root, 'CHANGELOG.md')
  assert(existsSync(changelogPath), 'CHANGELOG.md 必须在仓里（README「打包与许可」正在承诺它）')
  assert(pkg.files.includes('CHANGELOG.md'), 'package.json files 必须把 CHANGELOG.md 收进去（README 已列它）')
  const changelog = read('CHANGELOG.md')
  const headings = [...changelog.matchAll(/^##\s+(\S+)/gm)].map((m) => m[1])
  assert(headings.length >= 2, `CHANGELOG 至少要有「本版」与「上一版」两节，实际：${headings.join(', ')}`)
  // 2026-10-16：未发布的工作树**不建版本节、也不提 version**（改 package.json 的 version
  // 是发布决策，工作树单方面提位会让「最新一节＝当前 version」这条在发布前就撒谎）。
  // 未发布改动写成 `## <version> — 未发布（工作树）`，发布时再把它改成真日期节。
  // 于是这里只在没有未发布节时才要求首节等于 version。
  const unreleased = /^##\s+未发布/m.test(changelog)
  if (!unreleased) {
    assert.equal(
      headings[0],
      pkg.version,
      `CHANGELOG 最新一节必须就是当前 package.json version（${pkg.version}），实际最新是 ${headings[0]}`,
    )
  }
  const readme = read('README.md')
  assert.match(readme, /CHANGELOG\.md/, 'README 必须指向 CHANGELOG.md')
  assert.doesNotMatch(readme, /不维护\s*CHANGELOG/i, 'README 不得再声称本仓不维护 CHANGELOG —— 它现在维护')
})

// ⑩（2026-10-05-fix-pocket-r2-batch，项 1）
// 钉的是哪句语义：本仓的文本资产必须**字节级干净**——每个 git 追踪的 `.md` 严格 UTF-8 解码
// 且零杂散控制字节。事故形状（change 2026-10-04-feat-pocket-message-time-and-token-usage
// verify 轮实录）：latin1 拼接为保 CRLF 把 CHANGELOG.md 的 CJK 码点截断到低字节，随 d4f2960
// 发布并跨三个 commit 存活，唯一探测器是一条偶然的 grep「line is not valid UTF-8」；一次补救
// 还把真 CJK 再过一遍 latin1 让损伤翻倍。配套编辑纪律：UTF-8 文本**不做 latin1 往返**来保
// 行尾——要动字节就用 Buffer 切拼（本仓 lib/tools/test 现无任何 latin1/binary 编辑路径，grep
// 实证；谁引入谁同时改这条的钉注释）。白名单只放 \t(09) \n(0A) \r(0D)：markdown 正文里
// 合法的控制字节仅此三个；误伤更宽的字节（如 \f）时按红名放宽，放宽须本注释与断言成对改。
// 枚举走 `git ls-files`：tracked 面才是会随 commit 发布的面，工作区杂散文件不读进来。
test('⑩ 追踪的每个 .md 都严格 UTF-8 且零杂散控制字节', (t) => {
  // `-c core.quotepath=off` 是必需的，不是风格：默认 quotepath=on 会把带非 ASCII 的路径
  // 原样加引号转义输出（`"docs\HANDOFF-\346\211\213…"`），这一档就照着那个带引号的字符串
  // 去 readFileSync ⇒ ENOENT。本仓第一份**被追踪**的中文名 .md 出现时（2026-10-11
  // `docs/HANDOFF-手机8问取证与修法-20261010.md`）正是它把这条潜伏的枚举 bug 打红的——
  // 在此之前追踪面全是 ASCII 名，这条测试从未真正覆盖过非 ASCII 文件名。
  // Repository-only check: tracked-markdown hygiene may run only when this package
  // root is itself the git checkout top-level. A packed/installed copy has no .git,
  // but can still sit inside another git repo (e.g. an ignored tmp/ subdirectory):
  // there plain `git ls-files` succeeds against the parent repo and returns an empty
  // set. Ask git for its actual toplevel and compare normalized paths (Windows is
  // case-insensitive; realpath resolves junctions/symlinks) before enumerating.
  const normPath = (p) => {
    let full = p
    try { full = realpathSync(p) } catch { full = resolve(p) }
    full = full.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? full.toLowerCase() : full
  }
  const showPath = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', windowsHide: true })
  const topPath = (top.stdout || '').trim()
  let notRepo = ''
  if (top.error) notRepo = `git unavailable (${top.error.code || top.error.message})`
  else if (top.status !== 0) notRepo = 'git rev-parse --show-toplevel failed (not inside a git work tree)'
  else if (!topPath) notRepo = 'git rev-parse --show-toplevel returned empty'
  else if (normPath(topPath) !== normPath(root)) notRepo = `git toplevel ${showPath(topPath)} is not this package root ${showPath(root)}`
  if (notRepo) {
    t.skip(`repository-only: ${notRepo}; tracked-markdown hygiene runs only when the package root is itself the git checkout top-level`)
    return
  }
  const ls = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '--', '*.md'], { cwd: root, encoding: 'utf8', windowsHide: true })
  assert.equal(ls.status, 0, `git ls-files 失败：${ls.stderr?.trim()}`)
  const files = (ls.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)
  assert(files.length >= 2, `追踪 .md 至少应有 README 与 CHANGELOG 两件，实际 ${files.length}`)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (const rel of files) {
    const buf = readFileSync(join(root, rel))
    let text
    try {
      text = decoder.decode(buf)
    } catch (e) {
      assert.fail(`${rel} 不是合法 UTF-8：${e.message}（latin1 拼接截断的典型形状，见 ⑩ 钉注释）`)
    }
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i]
      if (b === 0x09 || b === 0x0a || b === 0x0d) continue
      assert(!(b < 0x20 || b === 0x7f), `${rel} 含杂散控制字节 0x${b.toString(16).padStart(2, '0')}（偏移 ${i}）`)
    }
    assert(typeof text === 'string', `${rel} 解码结果异常`)
  }
})

// ⑪（2026-10-07-fix-pocket-contract-minis，F-1）
// 钉的是哪句语义：pin-store「默认仓落在哪」的注释必须描述真实裁定——读走
// `pairingPinReadPaths()`（机器自己的文件优先、unified 根兜底，:66-76 的函数 doc），
// 写落 `pairingPinWritePath()`（机器自己的位置，:84-88 的函数 doc）。旧注释写
// 「读走 unified 根、写落 unified 根」是被否决的「统一迁移」旧设计的残留指纹；
// 照它修代码就是搬家事故（真机凭据在 legacy 原位，R12/Q8 红线）。两条指纹串全仓
// 仅 pin-store.js 此一处（本卡 propose 期 grep 实证），钉死不让它们回潮。
// 正锚钉在 doc 块内（`*/` 之前）：函数体 :253 本来就调用 pairingPinWritePath()，
// 锚到块内才能区分「注释写了」与「只有函数体在调」。
test('⑪ pin-store 默认仓注释与真实读写裁定一致，被否旧设计指纹零残留', () => {
  const source = read('lib/pin-store.js')
  assert(!source.includes('unified per-user data directory'), '旧设计指纹「unified per-user data directory」不得回潮（F-1）')
  assert(!source.includes('write lands in the unified root'), '旧设计指纹「write lands in the unified root」不得回潮（F-1）')
  const docStart = source.indexOf('Create the default store')
  assert(docStart !== -1, 'createDefaultPairingPinStore 的 doc 块开场句必须在场')
  const docEnd = source.indexOf('*/', docStart)
  assert(docEnd !== -1, 'doc 块必须闭合')
  const fnAt = source.indexOf('export function createDefaultPairingPinStore', docEnd)
  assert(fnAt !== -1, 'doc 块之后必须紧跟 createDefaultPairingPinStore 声明')
  assert(
    source.slice(docStart, docEnd).includes('`pairingPinWritePath()`'),
    'doc 块内必须引用 `pairingPinWritePath()`（写=readPaths[0] 裁定的正锚，F-1）'
  )
})

// ⑫（2026-10-11，泄漏归零那一轮）
//
// 钉的是哪句语义：**每一处 `mkdtempSync` 都必须有一条能走到它的回收路径**。
//
// 存在理由：临时目录删不掉在 Windows 上是**静默**的 —— `rmSync(..., { force: true })`
// 只吞 ENOENT，EBUSY/EPERM 会抛；抛在 `finally` 里就把已经通过的断言整档带红，
// 抛在别处则被 `catch` 吃掉、只剩目录。于是这类漏能一直不被发现：实测 %TEMP%
// 积到上千个临时目录（0.4.31 前那批带 `mailbag` 前缀的档案已随该模块删除，
// 存量目录不追溯），以及每跑一轮全量稳定新增 7 个
// （`-test-bin-` ×3、`-s5-` ×4、`-pinstore-` ×1）。
//
// 这条断言只做机械核对（有没有回收调用），**不跑测试、不碰 %TEMP%**：
// 真正判「漏没漏」的权威手段是跑全量前后各来一次 `node tools/temp-leak-check.mjs`
// 比总数（工具头注写了用法）。这里钉的是「别把回收那行删掉」。
test('⑫ 每个 mkdtempSync 都有回收路径，别让临时目录静默留在 %TEMP%', () => {
  const files = readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.js'))
  const offenders = []
  for (const name of files) {
    const source = readFileSync(join(root, 'test', name), 'utf8')
    if (!source.includes('mkdtempSync')) continue
    // 回收的任一形态：直接 rmSync、经本文件自定的 removeTempDir、或注册进数组后统一收。
    const recycles = /rmSync\(|removeTempDir\(|tempDirs\.push\(/
    if (!recycles.test(source)) offenders.push(name)
  }
  assert.deepEqual(offenders, [], `这些测试建了临时目录却没有回收路径：${offenders.join(', ')}`)
})

// ⑬（2026-11-29-test-pocket-ref-relative-base-guard，WP-1）
//
// 钉的是哪句语义：仓 AGENTS.md「一、测试面房规」——先红后绿的基线断言只能钉不可变
// 提交 sha；禁钉 HEAD 相对引用（HEAD 后面紧跟波浪号或尖号的那种，形态见下方谓词）与
// 分支名，机械判据 `git grep -nE 'HEAD[~^]' -- 'test/*' 'lib/*' 'tools/*'` 须归零。
// 只扫这三棵树、不扫本文件自身：本测试的钉注释、自检样串、谓词源码本身就合法携带该
// 形态，不自排除则守卫自红——故按相对路径把 test/repo-hygiene.test.js 摘出。
// 谓词正反自检内嵌于下（正：HEAD 加波浪号/尖号再带序号应命中；反：裸 HEAD、HEADER、
// DETACHED_HEAD 不应命中），防谓词被改宽或改窄后静默假绿。
test('⑬ test/lib/tools 三树禁钉 HEAD 相对引用（只准钉不可变 sha）', () => {
  const headRef = /HEAD[~^]/
  // 谓词正反自检：样串用拼接构造，源码里不留 HEAD 与 ~/^ 相邻的字面（否则本仓 AGENTS.md
  // 那条 git grep 散文判据会命中本文件自身，与 ⑬ 自排除口径打架）；运行时喂的仍是
  // 'HEAD' 接 '~1'、'HEAD' 接 '^2' 以及裸 'HEAD' / 'HEADER' / 'DETACHED_HEAD' 这几个真样串。
  const hits = ['HEAD' + '~1', 'HEAD' + '^2']
  const misses = ['HEAD', 'HEADER', 'DETACHED_HEAD']
  for (const s of hits) assert(headRef.test(s), `谓词必须命中「${s}」（HEAD 相对引用）`)
  for (const s of misses) assert(!headRef.test(s), `谓词不得命中「${s}」（同名变体陪跑，证明不是宽匹配一切）`)

  const guardRel = 'test/repo-hygiene.test.js'
  const walk = (dir, relDir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = join(dir, ent.name)
      const rel = `${relDir}/${ent.name}`
      return ent.isDirectory() ? walk(full, rel) : [{ full, rel }]
    })

  const scanned = []
  const offenders = []
  for (const tree of ['test', 'lib', 'tools']) {
    for (const { full, rel } of walk(join(root, tree), tree)) {
      if (rel === guardRel) continue
      scanned.push(rel)
      const lines = readFileSync(full, 'utf8').split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (headRef.test(lines[i])) offenders.push(`${rel}:${i + 1}: ${lines[i].trim()}`)
      }
    }
  }
  // 扫描面非空断言：walk 坏掉而返回空集时，本条会静默假绿（本仓三树常驻上百档）。
  assert(scanned.length >= 10, `扫描面异常：三树合计仅 ${scanned.length} 档，疑似 walk 未走到树上`)
  assert.deepEqual(offenders, [], `这三处源码钉了会随提交漂移的 HEAD 相对引用：\n${offenders.join('\n')}`)
})

// ⑭（2026-12-28）cookie jar 输入契约：tools/verify-entry-tunnel-priority.mjs 随 tools/ 进入 npm 包，
// 不得再内置本机 cookie 文件位置。路径只由调用方提供：CLI 第二位置参数 > POCKET_COOKIE_JAR；
// 两者都缺失/空白 ⇒ stderr 给用法并退出 2，不读默认路径、不发 CDP/网络请求；读不到文件或无有效
// Netscape 行 ⇒ 明确报错退出；失败路径与输出语句都不打印 cookie 值或文件内容。
// 以下用例只走输入错误分支：不启动浏览器、不连 CDP；临时目录只落 os.tmpdir 并回收。
const PROBE_TOOL = join(root, 'tools', 'verify-entry-tunnel-priority.mjs')
const PROBE_SOURCE = read('tools/verify-entry-tunnel-priority.mjs')
// 旧版默认 cookie 文件名只作禁串；拆开构造，避免它本身以字面量随包发布。
const LEGACY_COOKIE_NAME = ['pk', 'cookies'].join('_')
const LEGACY_COOKIE_RE = new RegExp(LEGACY_COOKIE_NAME, 'i')

// 去掉宿主环境里可能存在的 POCKET_COOKIE_JAR，再由各用例显式注入，避免测试互相污染。
function probeEnv(overrides = {}) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase() === 'POCKET_COOKIE_JAR') continue
    env[key] = value
  }
  for (const [key, value] of Object.entries(overrides)) env[key] = value
  return env
}

function runProbe(args = [], envOverrides = {}) {
  return spawnSync(process.execPath, [PROBE_TOOL, ...args], {
    cwd: root,
    env: probeEnv(envOverrides),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  })
}

function makeProbeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pocket-verify-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('⑭a 无 env 且无第二参数：退出码 2，stderr 给用法与 POCKET_COOKIE_JAR 提示，stdout 为空', () => {
  for (const args of [[], ['127.0.0.1:43128']]) {
    const res = runProbe(args)
    assert.equal(res.error, undefined, '输入缺失必须自己退出，不得超时或发起连接')
    assert.equal(res.signal, null)
    assert.equal(res.status, 2)
    assert.equal(res.stdout, '', 'stdout 不得有输出，更不得有 cookie 值')
    assert.match(res.stderr, /Usage:/)
    assert.ok(res.stderr.includes('node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>'), '用法必须给出 [host] <cookie-jar> 形式')
    assert.ok(res.stderr.includes('POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]'), '用法必须给出环境变量形式')
    assert.match(res.stderr, /missing cookie jar path/)
    assert.ok(!LEGACY_COOKIE_RE.test(res.stderr), 'stderr 不得出现旧版默认 cookie 文件或旧硬编码路径')
  }
})

test('⑭b 空白 CLI 第二参数与空白 env 都视为未提供：同样给用法并退出 2', () => {
  const cases = [
    { args: ['127.0.0.1:43128', '   '], env: {} },
    { args: [], env: { POCKET_COOKIE_JAR: '   ' } },
    { args: ['127.0.0.1:43128', '\t'], env: { POCKET_COOKIE_JAR: '' } },
  ]
  for (const { args, env } of cases) {
    const res = runProbe(args, env)
    assert.equal(res.error, undefined)
    assert.equal(res.status, 2)
    assert.equal(res.stdout, '')
    assert.match(res.stderr, /Usage:/)
    assert.match(res.stderr, /POCKET_COOKIE_JAR/)
    assert.match(res.stderr, /missing cookie jar path/)
    assert.ok(!LEGACY_COOKIE_RE.test(res.stderr))
  }
})

test('⑭c CLI 第二参数为空白时按未提供处理，回退到 env', (t) => {
  const dir = makeProbeTempDir(t)
  const envPath = join(dir, 'env-fallback-missing.jar')
  const res = runProbe(['127.0.0.1:43128', '   '], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /environment variable POCKET_COOKIE_JAR/)
  assert.ok(res.stderr.includes(envPath), '回退到 env 后错误应指向 env 路径')
  assert.doesNotMatch(res.stderr, /CLI argument/)
  assert.ok(!LEGACY_COOKIE_RE.test(res.stderr))
})

test('⑭d 仅 env 指向不存在文件：非零退出，错误只提 env 路径，不出现旧默认', (t) => {
  const dir = makeProbeTempDir(t)
  const envPath = join(dir, 'env-missing.jar')
  assert.equal(existsSync(envPath), false)
  const res = runProbe([], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.signal, null)
  assert.equal(res.stdout, '')
  assert.ok(res.stderr.includes(envPath), `错误应点名 env 路径：${res.stderr}`)
  assert.match(res.stderr, /environment variable POCKET_COOKIE_JAR/)
  assert.match(res.stderr, /cannot read cookie jar/)
  assert.ok(!LEGACY_COOKIE_RE.test(res.stderr), '不得回退或提及旧硬编码 cookie 文件/路径')
  assert.doesNotMatch(res.stderr, /CLI argument/)
})

test('⑭e 同时给 env 与 CLI 第二参数（都指向不同不存在路径）：只报 CLI 路径，不提 env 路径', (t) => {
  const dir = makeProbeTempDir(t)
  const envPath = join(dir, 'env-loses.jar')
  const cliPath = join(dir, 'cli-wins.jar')
  const res = runProbe(['127.0.0.1:43128', cliPath], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /CLI argument/)
  assert.ok(res.stderr.includes(cliPath), `CLI 优先，错误应点名 CLI 路径：${res.stderr}`)
  assert.ok(!res.stderr.includes(envPath), '选择了 CLI 时不得提及 env 路径')
  assert.doesNotMatch(res.stderr, /POCKET_COOKIE_JAR/)
  assert.ok(!LEGACY_COOKIE_RE.test(res.stderr))
})

test('⑭f env 指向存在且格式有效的 jar，而 CLI 第二参数不存在：仍按 CLI 路径报错，不读取也不泄露 env jar', (t) => {
  const dir = makeProbeTempDir(t)
  const envPath = join(dir, 'valid-env.jar')
  const cliPath = join(dir, 'cli-missing.jar')
  const sentinel = `cookie-${randomUUID()}`
  writeFileSync(envPath, ['# Netscape HTTP Cookie File', `.example.test\tTRUE\t/\tFALSE\t0\tpocket_session\t${sentinel}`, ''].join('\n'), 'utf8')
  const res = runProbe(['127.0.0.1:43128', cliPath], { POCKET_COOKIE_JAR: envPath })
  assert.equal(res.error, undefined, 'CLI 路径优先且不存在，必须直接退出而不是改用 env 去连 CDP')
  assert.equal(res.status, 2)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /CLI argument/)
  assert.ok(res.stderr.includes(cliPath))
  assert.ok(!res.stderr.includes(envPath), '不得提及被 CLI 压过的 env 路径')
  assert.ok(!res.stderr.includes(sentinel), '不得打印 env jar 里的 cookie 值')
  assert.ok(!res.stdout.includes(sentinel))
})

test('⑭g jar 无有效 Netscape 行：明确格式错误并退出，错误与输出都不含文件内容或哨兵值', (t) => {
  const dir = makeProbeTempDir(t)
  const jarPath = join(dir, 'malformed.jar')
  const sentinel = `cookie-${randomUUID()}`
  writeFileSync(jarPath, [
    '# Netscape HTTP Cookie File',
    `# ${sentinel} in a comment`,
    `not-a-cookie-line ${sentinel}`,
    `only\tsix\tfields\t${sentinel}\tFALSE\t0`,
    `\tTRUE\t/\tFALSE\t0\t\t${sentinel}`,
    '',
  ].join('\n'), 'utf8')
  const res = runProbe(['127.0.0.1:43128', jarPath])
  assert.equal(res.error, undefined)
  assert.equal(res.status, 2)
  assert.equal(res.signal, null)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /no valid Netscape cookie line/)
  assert.ok(res.stderr.includes(jarPath))
  assert.ok(!res.stderr.includes(sentinel), '失败路径不得回显 jar 内容')
  assert.ok(!res.stdout.includes(sentinel))
  assert.ok(!LEGACY_COOKIE_RE.test(res.stderr))
})

test('⑭h 静态断言：工具不再内置本机 cookie 路径，路径只来自 CLI 第二参数或 POCKET_COOKIE_JAR', () => {
  assert.ok(!LEGACY_COOKIE_RE.test(PROBE_SOURCE), '工具源码不得含旧 cookie 文件名或旧硬编码路径')
  assert.doesNotMatch(PROBE_SOURCE, /\b[A-Za-z]:[\\/]/, '工具源码不得含盘符绝对路径（如 Windows 本机路径）')
  assert.doesNotMatch(PROBE_SOURCE, /readFileSync\(\s*['"`]/, 'readFileSync 只能接调用方给的路径变量，不得接字面量')
  assert.match(PROBE_SOURCE, /process\.env\.POCKET_COOKIE_JAR/)
  assert.match(PROBE_SOURCE, /process\.argv\[3\]/)
  assert.ok(PROBE_SOURCE.includes('node tools/verify-entry-tunnel-priority.mjs [host] <cookie-jar>'))
  assert.ok(PROBE_SOURCE.includes('POCKET_COOKIE_JAR=<path> node tools/verify-entry-tunnel-priority.mjs [host]'))
  assert.match(PROBE_SOURCE, /CLI second positional argument wins over POCKET_COOKIE_JAR/)
  assert.match(PROBE_SOURCE, /contents are never printed/)
})

test('⑭i 静态断言：工具的所有输出语句都不引用 cookie 名称或值', () => {
  const outputLines = PROBE_SOURCE.split('\n').filter((line) => /\b(?:console\.\w+|fs\.writeSync)\s*\(/.test(line))
  assert.ok(outputLines.length > 0, '工具应有输出语句，扫描面不能为空')
  for (const line of outputLines) {
    assert.doesNotMatch(line, /\bcValue\b|\bcName\b/, `输出语句不得带 cookie 名称或值：${line}`)
  }
})

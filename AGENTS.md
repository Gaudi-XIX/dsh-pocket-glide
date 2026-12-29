# AGENTS.md — dsh-pocket 开发约定

本仓此前**无任何规则文档**（`docs/` 全为 HANDOFF/调查/交付报告），规则的实际载体是
`test/repo-hygiene.test.js`（13 条 ①–⑫ 机械断言）。本文件只补**无法写成断言的纪律**：
测试面房规（基线怎么钉）与提交纪律（混合树怎么判）。凡能写成测试断言的规则，
仍落 `test/repo-hygiene.test.js`，不堆在本文件。

`files` 白名单不含本文件 ⇒ 不进 npm pack，不影响发布面。

---

## 一、测试面房规：基线断言只能钉不可变 sha

**规则**：先红后绿类断言（red-first）钉基线时，**只准钉不可变提交 sha，禁钉会漂移的引用**
（`HEAD`、`HEAD~1`、`HEAD^`、分支名）。

**为什么**：修复一落进 HEAD，钉 `HEAD~1` 的基线就随每次新提交漂移——「先红」的因果证据
会自行腐烂成假绿或假红。本仓已有两处注释明写此理（`test/pages-render-fixes.test.js:773`、
`test/question-no-gesture-no-submit.test.js:348`），但**它是注释不是入口**：新人无从检索，
grep 全树会撞 12 处 `HEAD:` 散文与注释，可执行面与散文面混在一起看不出纪律。

**机械判据**（改测试后自检）：

```bash
git grep -nE 'HEAD[~^]' -- 'test/*' 'lib/*' 'tools/*'   # 须归零
```

- 只扫 `test/lib/tools`（可执行面），**不要**用 `git grep 'HEAD:'` 全树扫——
  `docs/` 散文与注释里 12 处命中是正常文本，扫全树会让判据永远为假。
- 钉基线读不到时：**显式记未取证，绝不回退读当前文件**——「读不到基线 ≠ 基线成立」。
  该语义已固化在 `test/helpers/pre-fix-baseline.mjs:11-14`（`git show <ref>:<file>` 失败
  → `null` → `t.skip`，不 fallback 到工作树）。

**可用基线 sha（不可变，已核 `git cat-file -t` = commit）**：

| sha | 日期 | 用途 |
|---|---|---|
| `f8e1669` | 2026-10-19 04:37:45 | 六 bug 调查/复核报告落盘前的一棵；父卡实证用它替换 `HEAD:` 后归零 |

需要新基线时：取当时的提交 sha 落表，并在测试注释里写清「钉的是什么语义、为什么是这个 sha」。

### 并发禁令：全量与单文件测试禁并发，判红先怀疑并发

**规则**：同一棵树上，全量 `npm test` 与任何单文件 `node --test test/<file>.test.js` 不得同时起两个测试进程。看到红先停掉另起的测试命令再串行复跑，复跑绿即按并发假红记账，不按代码红改。

**为什么**：本仓测试大量起真桥，端口是真单例。实测一次，形态为「总数少 7 + 恰一条 400 ms 红」：并发首跑 `tests 2473 / pass 2470 / fail 1`，唯一红 `test/slash-menu.test.js`（400 ms）；同树串行复跑 `tests 2480 / pass 2478 / fail 0`（2026-12-21，出处父卡 `2026-12-21-bugfix-pocket-webroute-admission/reflux.md`；绝对值随套件增长会漂，认形态不认死数）。并发也会给 `session-titles` 这类重档叠加假红。

**判红第一步**：只数命令行含本仓测试文件的 node 进程（显式单文件，区别于 §二 警告的仓根裸 `node --test`）：`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'test[\\/].*\.test\.js' }`。该计数 >1 说明另有一个测试文件进程在同树并发，先停掉另起的测试命令，再串行复跑；不要按全系统 node 进程数判并发。

---

## 二、提交纪律：判树脏先看真 diff，禁 `-A`

**规则（三条）**：

1. **判「树脏不脏」只准 `git diff --name-only`，禁 `git status`**。
   本机实测 `git config --get core.autocrlf` = `false`（2026-11-27 ship/reflux 两期实测，
   worktree 与主仓同值）。`core.autocrlf` 是本地 `.git/config` 项、不随仓共享，判脏口径
   不依赖该值。`git status` 把纯换行翻转报成 `M` 的情形在 `core.autocrlf=true` 这类配置下出现——
   旧记录里曾一次报 125 条 M 而真 diff 只有 1 个文件（`lib/bridge.js` +11，他线在途）；按 status
   判脏会得出「仓里改了 125 个文件」的错误结论，并直接导致下一条事故。
2. **逐文件显式 `git add`，禁 `git add -A` / `-a`**。
   上条的假 M 若被 `-A` 扫进暂存区，等于一次提交翻搅 123 个文件的行尾
   （并会把仓根 333KB 的 `tmp-shell-check.js` 这类 untracked 卷进来，`.gitignore`
   的 `tmp/` 只抓目录、抓不到仓根那个文件）。
   本仓 `.git/hooks` 非 sample 钩子 **0 个**、无 husky/commitlint、无 devDependencies ⇒
   **零机械拦截**，唯一的拦截点就是这条纪律本身。
3. **真改动与假 M 分开处理**：真改动按任务逐文件 add；假 M 不动（行尾在编辑时自然归一，
   不做全库 renormalize）。

**混合树整文件提交**（目标文件含单物理行巨行、无法按行切时）：走被迫整文件提交，
披露四要素见 flow 侧 `workflows/stages/stages-ship.md` Step 3c「单物理行巨行与整文件提交」条；
本仓的披露范式正源见 `CHANGELOG.md:778-782` / `:814-816`（0.4.32 大合并）。

**测试基线**：本仓测试**必须在 PowerShell / cmd 下跑**（走下面的 `npm test` 入口）。
Git-bash 下 `test/tunnel.test.js` 会出 2 条假红（MSYS 把 `C:\...` 当远端 host 解析）。

**入口＝`npm test`，裸 `node --test` 不作数**：`npm test`（`package.json:13`）＝
`node --test --test-concurrency=1 test/*.test.js`，作用域锁死在 `test/`。仓根裸 `node --test` 会递归
扫进仓内副本的 `test/`（当前是 `_wt/` 下的 worktree 副本，另加 `tmp/r14base` 里还留着的仓副本；2026-12-12 首轮时是 `tmp/r14base`、
`tmp/w2a`、`tmp/base` 三份）——那次首轮实测过 **89 条**与本仓无关的假红（该数非现值，副本一变条数
就漂；出处 `<workspace>/.agents/flow/changes/archive/2026-12-12-merge-code-pocket-first-frame-cache/reflux.md:88`）；
判「本仓测试绿」只认 `npm test` 的 `ℹ tests` / `ℹ pass` / `ℹ fail` 三行。

---

## 三、UI 批房规：必配渲染页截图走查

**规则**：凡改动**画面本身**（页面结构、CSS 显隐、文案位置、控件状态）的批，除测试锚之外，
必须**真的把页面打开看一眼并留一张截图**；只看测试通过不算交付。

**为什么**：替身能表达「结构引用」与「状态机」，表达不了「渲染结果」。本轮五个真机 bug 里有三个
（id 错位、`#bpMsgs` 移进 `#bpList` 后父子连坐隐藏、`disabled` 键点得动）正是从这个盲区溜进手机的——
补完四道机械化门（壳 id 白名单、`click` 查 disabled＋壳出生初值、祖先链 `visible` 级联、
`querySelectorAll`＋可推进定时器）之后，**剩下的恰恰是只有肉眼能判的那批**：
`[hidden]{display:none}` 是否真在样式里、`.view.active` 互斥是否成立、长文案在小视口会不会挤成两行、
动画结束后有没有残留半透明遮罩。历史上已经吃过一次同款亏（2026-10-10 的「观感类改动字符层全绿
但真机反了」，见工作区 `docs/AGENTS存档-pocket旧快照0.4.7-0.4.14-20261011.md`）。

**最小可执行（三步，别扩成流程）**：

1. 改完直接开页面：桌面端 `http://127.0.0.1:<桥端口>/bot`（配对页 `/desktop`），手机上走隧道同一个路由；
   顺手打开 DevTools 的移动视口模拟（或真机）——**按手机的宽度看，不按桌面宽度看**。
2. 照三条硬清单走查（本仓所有 UI bug 都落在这三条里）：
   - **该隐的确实不可见**（不是「有 hidden 属性」，是屏幕上没有）；
   - **互斥视图不同时出现**（列表/聊天/过渡卡三者不叠）；
   - **点下去的状态与文案一致**（禁用就是点不动、转圈会停、错误说得清是什么错）。
3. 截图存工作区外的系统临时目录（`os.tmpdir()`／`%LOCALAPPDATA%\Temp`，按批建 `<临时目录>/<yyyymmdd>-ui-walk/`；一次性，不进仓；用完当场删并打印绝对路径清单），**结论一句话写进提交信息**
   （哪一屏、看到什么、与预期是否一致）。截图不替代断言，断言也不替代截图——两者管的面不相交。

---

## 四、本文件的边界

- 只记**无法写成断言**的纪律；能机械执行的规则一律落 `test/repo-hygiene.test.js`
  （本仓传统＝「规则写成测试」）。
- 本文件**不进 npm pack**（`files` 白名单不含它），改它无需顾虑发布面。

---

## 五、验收实测记录的项目落点

全局正本：`~/.agents/AGENTS.md`「信息与排查纪律」的「实测落盘」条（何时必须当轮落盘以它为准）。本节只写本仓的落点细则：

- 存档三层分工：回归用例落 `test/`、判据落 `.agents/docs/ui-*.md`、实测记录落 `.agents/docs/verify-<主题>-<YYYYMMDD>.md`（格式范式见 `.agents/docs/verify-pocket-entry-public-20261225.md`）。
- 实测驱动脚本收进仓内 `tools/`，或在实测记录文档内附完整可复现命令。

# DSH 宿主编会话列表窗口补丁工具

> **归属**：本工具随 `dsh-pocket-glide`（Pocket）仓库维护与发布，位于本仓 `tools/dsh-session-list-window-patch/`。它是临时兼容层：DSH 升级后应自动重打（`--check` + `--apply`），直到开发者实机确认该补丁不再需要再撤掉。

适用版本：DeepSeek Harness **0.3.0-rc.2**、**0.4.0-rc.2**（按 `app.asar` 内 `dsh/package.json` 的 `version` 字段判定；两版都已实测）。白名单按版本分档，`--check` 会打印识别到的 `version=...`；未登记版本一律 `version-drift`（exit 2）并拒绝写盘，不会误打。`0.4.0-rc.1` 本机无留档，未登记——现役是 rc.1 时会 fail-loud，需要先按下面「新增版本」补档。

目标为 `app.asar` 内两个成员：

| 成员 | 版本 | 原始 size / SHA256 | 补丁后 size / SHA256 |
|---|---|---|---|
| `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | 0.3.0-rc.2 | 149,559 / `b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28` | 150,410 / `1a4235cfbd59d3a011d4356918e4bf4b7e09ff43bd5874026920e54a5e571f76` |
| `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js` | 0.3.0-rc.2 | 342,677 / `e43cec9764bd7dd2a0e38be6e6fc342d06b1ecc39981f115f9c45d3abe5dafce` | 343,255 / `9aab9c5c89e6853b79ee66d475cb903685c8b4c91a8aa8ff5b51822f102b09d3` |
| `…/lib/index.js` | 0.4.0-rc.2 | 155,565 / `9641023b758beb5c2953a5d097bd849facbd3b8fa0519a53a165053fcdfc5ada` | 156,416 / `c90c4b58d1a6c4d8f8cbb60e8465d598edbe960d68bd5f41d1df989e9f4ce735` |
| `…/lib/typert.host.js` | 0.4.0-rc.2 | 352,471 / `b12ad304a964438e026a68ceb28a4862f0fc355a7333ae2cefe79cf5abd7ff0f` | 352,819 / `ce08f3ddbb2032305441fc0bc63e53a0fabb9d3259e26bfa3db26dd9a3bba1b7` |

两档白名单（每个版本各自的原始 + 补丁后）都写死在脚本里。其他版本先 `--check`：出现 `version-drift` 表示锚点/白名单对不上新 asar，工具会 fail-loud 拒绝误打；此时按「新增版本」补白名单后继续重打，不要因为版本号变了就放弃补丁。

## 这个补丁做什么

DSH 宿主 `session/list` 目前对全部会话逐条做投影。桥侧（Pocket）早就按窗口发 `sessionIds` / `updatedSince` / `limit`，但两处 schema 只声明了 `cursor`，zod 默认 strip 未知键，三个参数在解码阶段就丢了。本补丁：

- `index.js`：`ListState.list(signal, request)` 接收 request；`sessionIds` 在取到 records 后、投影循环前前置过滤；`updatedSince` 在每条 summary 算出 `updatedAt` 后过滤；`Remote.list` 把 request 转发下去，并在 `remoteAccess.allows` 鉴权之后按 `limit` 截断。
- `typert.host.js`：loose / strict 两个 zod schema 放行 `sessionIds` / `updatedSince` / `limit`。
- **两处 `jsonSchema` 字面量（P7A/P7B）故意不打**，原因见下节。

不新增 RPC 方法、不改查询层、不改桥侧代码。

## P7A/P7B（jsonSchema 字面量）为什么不打

- 两处字面量各约 +113 B，两处共 +226 B。现役 0.4.0-rc.2 asar 的头部 JSON 余量只有 **2 B**（`dataBase - 16 - jsonSize = 6,167,248 - 16 - 6,167,230 = 2`），本补丁把两个成员 offset 从 8 位抬到 9 位刚好用掉这 2 B。再塞 +226 B 只能重建 asar 头（把全部绝对偏移整体移位），风险与收益不成比例。
- 宿主实际解码走 zod（P5/P6）；`jsonSchema` 只是对外公布的声明式 schema。0.3.0 时代旧行为已证明多余字段是被 zod strip，而不是被 `jsonSchema` 拒绝，所以这两行保持原样不改变运行时行为。
- 脚本里的 `P7A_*` / `P7B_*` 常量作为**死代码**保留，供将来若决定重建 asar 头时再启用；`transformTypertHost` 只断言它们出现次数不变、不参与替换。

## CLI 契约

```text
Usage:
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --check [--asar <path>]
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --plan [--asar <path>]
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --apply [--asar <path>]
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --status [--asar <path>]

Options:
  --check       Read-only state check (missing/applied => exit 0, version-drift/error => exit 2)
  --plan        Read-only dry-run: print patched member size/sha256 and header JSON headroom; no write
  --apply       Apply patch when state is missing (idempotent when applied). Refuses version-drift.
  --status      Print current member offset/size/sha256 + marker count + state
  --asar <p>    Target asar path (default: $DSH_APP_ASAR, else first existing of D:/DSH, C:/DSH,
                %ProgramFiles%\DeepSeek Harness, %LOCALAPPDATA%\Programs\..., all under resources/app.asar)
  -h, --help    Show this help
```

`--check` / `--status` / `--plan` 都不写盘、不建备份、不建 tmp。

## 三态判读

| 状态 | 含义 | exit |
|---|---|---|
| `missing` | 两成员都命中**同一版本**的原始白名单、marker 计数 0；可打补丁 | 0 |
| `applied` | 两成员都命中同一版本的补丁后白名单、marker 计数各 1；已是补丁态 | 0 |
| `version-drift` | 命中不了任何一档，或一原始一补丁混合，或两成员命中不同版本，或 marker 数量异常 | 2 |
| `error` | 头结构、成员缺失/重复、integrity 不符等硬错误 | 2 |

输出形如（0.4.0-rc.2 副本）：

```text
missing: <asar> version=0.4.0-rc.2
index.js offset=17905604 size=155565 sha256=9641023b... marker=0 match=original version=0.4.0-rc.2
typert.host.js offset=18061169 size=352471 sha256=b12ad304... marker=0 match=original version=0.4.0-rc.2
```

`--status` 与 `--check` 同样打印两成员当前实测值 + 识别到的版本；漂移时多一行 `reason=...`。

`--plan` 额外打印补丁后的成员 size/sha256（以及 `whitelist=match|mismatch`）和头部 JSON 余量：

```text
plan: <asar> state=missing version=0.4.0-rc.2
plan index.js size=156416 sha256=c90c4b58... whitelist=match
plan typert.host.js size=352819 sha256=ce08f3dd... whitelist=match
header json before=6167230 after=6167232 capacity=6167232 headroom=0
```

## 打补丁

**打前必读**：先退出 DeepSeek Harness（asar 被占用会 EPERM/EBUSY）。打补丁会在同目录创建备份，apply 后需重启 DSH 才生效；本工具不代跑重启（重启由升级流程/owner 处理）。**不要对现役 asar 直接试打**：先在临时副本上跑 `--plan`/`--apply` 验证，确认无误再在宿主停机时对现役 asar 打。

```bash
node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --check
node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --apply
```

`--apply` 的顺序：

1. 打开 asar 只读，解析头 JSON，按路径定位两成员，校验 size / SHA256 / `integrity.hash` / `integrity.blocks[0]`；用实测 hash 匹配版本分档。
2. 两成员都命中**同一版本**的原始白名单、marker 0 才继续；否则 `version-drift` fail-loud，不写盘。
3. 内存里按 6 个锚点逐字替换（P1–P4 在 index.js，P5–P6 在 typert.host.js）；每次替换前后断言旧串计数 1→0、新串 0→1；P7A/P7B 断言出现次数不变；最终 marker 各 1。
4. 补丁后两份源码各跑 `node --check`，并断言结果等于该版本白名单里的 patched size/sha256。
5. 构造新头：两成员 `size`/`offset`/`integrity.hash`/`integrity.blocks[0]` 更新为新值；两份新成员追加到物理尾部。
6. 头容量判据：`JSON.stringify(nextHeader)` 字节长度必须 `<= dataBase - 16`。超了报 `header JSON capacity exceeded` 并 fail-loud，不写盘。0.4.0-rc.2 的余量只有 2 B，两个 offset 从 8 位变 9 位刚好用满，`pickleSize` / `dataBase` 都不变。
7. 写盘：复制原件到 tmp → 写 tmp（回写 bytes 12–15 的 `jsonSize`、写新 JSON、清 `[16+jsonSize, dataBase)` 的 padding、尾部追加两成员）→ 复制原件到备份 `<asar>.bak-<YYYYMMDD-HHMMSS>-<pid>` → `rename` tmp 覆盖原件。
8. 写完再 `--check` 一遍，必须是 `applied`；否则报错（此时备份已在，按下面回滚）。

重复 `--apply`：`applied` 态直接打印 `already-applied: no write, no backup`，不写盘、不建备份。

## 备份与回滚

- 备份只在真正写盘前创建：`<asar>.bak-<YYYYMMDD-HHMMSS>-<pid>`，与 asar 同目录。
- 每次 apply 新建一个备份，不自动清理旧备份；定期清理由用户自己决定。
- 回滚（Windows PowerShell）：

```powershell
Copy-Item -Force "<asar>.bak-<时间戳>-<pid>" "<asar>"
```

回滚后同样必须重启 DSH 才生效。

- 失败清理：只删本次自建的 `<asar>.tmp-<pid>-<ts>`，不扫目录、不按 glob 匹配、不删目标 asar。若备份已创建而 `rename` 失败，**保留备份**并在报错里打印路径。

## 必须重启才生效

补丁落盘 ≠ 生效。宿主进程用的是启动时装载的 bundle，改完 asar 必须退出 DeepSeek Harness 再启动。本工具不代跑重启。

## 升级会冲掉，需要重打

DSH 升级会整包替换 `app.asar`，补丁随之消失。升级后自动重打：`--check` 报 `missing` 就 `--apply`；报 `applied` 说明已在。报 `version-drift` 说明新版本锚点已变，工具会 fail-loud 拒绝误打，此时需要更新本工具白名单/锚点后继续重打（不要因为版本号变了就默认放弃）。只有开发者实机确认该补丁已不再需要时，才停止重打并撤掉本工具/接线。

## 新增版本（白名单分档）

1. 从新安装的 `D:/DSH/resources/app.asar` 复制一份临时副本（**不要动现役**）：`cp <asar> <临时目录>/app-pristine.asar`。
2. 对副本跑 `--plan --asar <副本>`：
   - 报 `version=...` 且 `whitelist=match` → 该版本已登记，直接 `--check`/`--apply`。
   - 报 `version-drift` 或 `plan` 里没有 `version=` → 锚点或白名单对不上，需要先核对新成员源码里的 P1–P6 锚点、按实际串更新常量，再把 `--plan` 打印的 patched `size=`/`sha256=` 填进 `PRODUCTION_MEMBERS` 的新分档（`--plan` 的 `whitelist=mismatch` 行会同时打印期望值）。
3. 填完后再跑 `--plan` 应显示 `whitelist=match`、`headroom >= 0`；最后跑测试（见「验证」）。

## 文件锁与头容量提醒

- asar 被宿主占用时 Windows 会报 `EPERM` / `EBUSY`。**先退出 DeepSeek Harness 再操作**，不要边跑宿主边打补丁。
- 头容量判据是硬闸：0.4.0-rc.2 现役 asar 的 `dataBase - 16 = 6,167,232`，本次补丁后的 JSON 正好 6,167,232 B（余量 0）；0.3.0-rc.2 当时是 `dataBase - 16 = 6,059,640`，补丁后同为恰好用满。将来 DSH 版本若让 offset/size 位数再涨一位（或想同时打 P7），本工具会 fail-loud；届时需要重开 change 决定重建 asar 头还是换打包策略，不能硬写。

## 重打钩子

`register-upgrade-hook.ps1` 在升级后对现役 asar 跑一遍 `--check` + `--apply` + 复 `--check`（供升级后置流程自动调用；也可手动跑）：

```powershell
# 在 Pocket 仓库（dsh-pocket-glide）根目录下执行（目标可用 -AsarPath 或 DSH_APP_ASAR 指定；
# 默认按 卸载注册项 DisplayIcon > %ProgramFiles%/%LOCALAPPDATA% 常见布局 > D:/DSH 候选解析，取第一个存在的）
pwsh -NoProfile -File tools/dsh-session-list-window-patch/register-upgrade-hook.ps1
# 或指定 asar
pwsh -NoProfile -File tools/dsh-session-list-window-patch/register-upgrade-hook.ps1 -AsarPath "<asar>"
```

脚本行为：先 `--check`；stdout 含 `missing` 才 `--apply`；最后再 `--check` 确认 `applied`。任一步 exit != 0 写错误并返回非零。它只操作本工具与目标 asar。

接线说明：应接入 DSH 升级后置流程，在升级完成后自动调用本仓内的脚本（按实际仓库路径调整）：

```powershell
& "<Pocket仓库路径>\tools\dsh-session-list-window-patch\register-upgrade-hook.ps1" -AsarPath "<asar>"
```

两个补丁工具（本工具与 `dsh-loadall-patch`）互不依赖，注册顺序无语义依赖。只有开发者实机确认该补丁已不再需要时，才移除该接线并撤掉本工具。

## 验证

```bash
node --test tools/dsh-session-list-window-patch/test/patch.test.mjs
# 加上真实 asar 只读用例（指向未打补丁的副本，测试前后 asar sha256 必须不变）
POCKET_REAL_ASAR="<临时副本绝对路径>" node --test tools/dsh-session-list-window-patch/test/patch.test.mjs
```

测试用 `fixtures/index.fixture.js` / `fixtures/typert.host.fixture.js` 合成最小 asar，通过 `createPatcher(members)` 注入 fixture 自己的分档常量；覆盖：P1–P6 各改坏/重复、P7A/P7B 不被改写、SHA256 漂移、未知版本、多版本分档选档与混合版本拒绝、applied 幂等、补丁后 `node --check`、头容量超限、写入失败 tmp 自清、三段离线语义断言。真实 asar 相关用例是显式环境门控的可选集成验证：设置 `POCKET_REAL_ASAR` 指向真实 `app.asar`（建议未打补丁的副本）才运行，未设置或文件不存在时 skip；默认只跑合成 asar（26 用例），带真实副本时 28 用例。

## 实测记录（0.4.0-rc.2，2026-12-30）

- 现役 `D:/DSH/resources/app.asar`：248,415,934 B，sha256 `d2be2659c803b0e228b45b58b3cfd4db1bf015e3885ac298a288ec99a401f5d4`；实测前后各算一次，一致。
- 现役头部：`dataBase=6,167,248`、`jsonSize=6,167,230`，余量 2 B；补丁后 `jsonSize=6,167,232`（= `dataBase-16`，余量 0）。
- 在临时副本 `app-copy.asar` 上 `--check`(missing) → `--apply` → `--check`(applied)：副本 248,415,934 → 248,925,169 B（+156,416 +352,819）；补丁后成员与上表 patched 常量一致，两成员各自 `node --check` 通过。现役 asar 未被写入。
- 对未打补丁原件副本 `app-pristine.asar` 以 `POCKET_REAL_ASAR` 跑真实只读用例：28/28 通过，副本与现役 sha256 前后不变。

## 待办（下次宿主停机时）

1. 退出 DeepSeek Harness（确认进程全停）。
2. 记录现役 asar sha256 → 跑 `pwsh -NoProfile -File tools/dsh-session-list-window-patch/register-upgrade-hook.ps1`（或先手动 `--check` 确认 `missing version=0.4.0-rc.2`）。
3. 钩子应三步全 exit 0；再手动 `--status` 确认 `applied` 且两成员 size/sha 等于上表 0.4.0-rc.2 patched 常量。
4. 重启 DSH，确认 `session/list` 窗口参数生效；清理临时副本与备份。
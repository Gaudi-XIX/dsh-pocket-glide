# DSH 宿主编会话列表窗口补丁工具

> **归属**：本工具随 `dsh-pocket-glide`（Pocket）仓库维护与发布，位于本仓 `tools/dsh-session-list-window-patch/`。它是临时兼容层：DSH 升级后应自动重打（`--check` + `--apply`），直到开发者实机确认该补丁不再需要再撤掉。

适用版本：DeepSeek Harness **0.3.0-rc.2**（2026-12-22 现役安装，`app.asar` 内 `dsh/package.json` 的 `@deepseek-ai/dsh-desktop-runtime` 版本）。**仅适用该版本**：升级后自动跑 `--check`/`--apply` 重打；若出现 `version-drift`（锚点/白名单对不上新 asar），说明 DSH 版本变了，工具会 fail-loud 拒绝误打——这时要更新本工具的白名单/锚点并重打，不是放弃补丁；只有开发者实机确认补丁已不再需要时才停打并撤掉。

目标为 `app.asar` 内两个成员：

| 成员 | 原始 size / SHA256 | 补丁后 size / SHA256 |
|---|---|---|
| `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js` | 149,559 / `b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28` | 150,410 / `1a4235cfbd59d3a011d4356918e4bf4b7e09ff43bd5874026920e54a5e571f76` |
| `dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/typert.host.js` | 342,677 / `e43cec9764bd7dd2a0e38be6e6fc342d06b1ecc39981f115f9c45d3abe5dafce` | 343,255 / `9aab9c5c89e6853b79ee66d475cb903685c8b4c91a8aa8ff5b51822f102b09d3` |

两档白名单（原始 + 补丁后）都写死在脚本里。其他版本先 `--check`：出现 `version-drift` 表示锚点/白名单对不上新 asar，工具会 fail-loud 拒绝误打；此时更新本工具白名单/锚点后继续重打，不要因为版本号变了就放弃补丁。

## 这个补丁做什么

DSH 宿主 `session/list` 目前对全部会话逐条做投影。桥侧（Pocket）早就按窗口发 `sessionIds` / `updatedSince` / `limit`，但两处 schema 只声明了 `cursor`，zod 默认 strip 未知键，三个参数在解码阶段就丢了。本补丁：

- `index.js`：`ListState.list(signal, request)` 接收 request；`sessionIds` 在取到 records 后、投影循环前前置过滤；`updatedSince` 在每条 summary 算出 `updatedAt` 后过滤；`Remote.list` 把 request 转发下去，并在 `remoteAccess.allows` 鉴权之后按 `limit` 截断。
- `typert.host.js`：loose / strict 两个 zod schema 放行 `sessionIds` / `updatedSince` / `limit`；两处 jsonSchema 字面量同步。

不新增 RPC 方法、不改查询层、不改桥侧代码。

## CLI 契约

```text
Usage:
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --check [--asar <path>]
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --apply [--asar <path>]
  node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --status [--asar <path>]

Options:
  --check       Read-only state check (missing/applied => exit 0, version-drift/error => exit 2)
  --apply       Apply patch when state is missing (idempotent when applied). Refuses version-drift.
  --status      Print current member offset/size/sha256 + marker count + state
  --asar <p>    Target asar path (default: $DSH_APP_ASAR or %ProgramFiles%/DeepSeek Harness/resources/app.asar)
  -h, --help    Show this help
```

`--check` / `--status` 不写盘、不建备份、不建 tmp。

## 三态判读

| 状态 | 含义 | exit |
|---|---|---|
| `missing` | 两成员都命中原始白名单、marker 计数 0；可打补丁 | 0 |
| `applied` | 两成员都命中补丁后白名单、marker 计数各 1；已是补丁态 | 0 |
| `version-drift` | 命中不了任何一档，或一原始一补丁混合，或 marker 数量异常 | 2 |
| `error` | 头结构、成员缺失/重复、integrity 不符等硬错误 | 2 |

输出形如：

```text
missing: <asar>
index.js offset=17676232 size=149559 sha256=b01d403a... marker=0 match=original
typert.host.js offset=17825791 size=342677 sha256=e43cec97... marker=0 match=original
```

`--status` 与 `--check` 同样打印两成员当前实测值；漂移时多一行 `reason=...`。

## 打补丁

**打前必读**：先退出 DeepSeek Harness（asar 被占用会 EPERM/EBUSY）。打补丁会在同目录创建备份，apply 后需重启 DSH 才生效；本工具不代跑重启（重启由升级流程/owner 处理）。

```bash
node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --check
node tools/dsh-session-list-window-patch/patch-session-list-window.mjs --apply
```

`--apply` 的顺序：

1. 打开 asar 只读，解析头 JSON，按路径定位两成员，校验 size / SHA256 / `integrity.hash` / `integrity.blocks[0]`。
2. 两成员都命中原始白名单、marker 0 才继续；否则 `version-drift` fail-loud，不写盘。
3. 内存里按 7 个锚点逐字替换（P1–P4 在 index.js，P5–P7b 在 typert.host.js）；每次替换前后断言旧串计数 1→0、新串 0→1；最终 marker 各 1。
4. 两份新源码各跑 `node --check`。
5. 构造新头：两成员 `size`/`offset`/`integrity.hash`/`integrity.blocks[0]` 更新为新值；两份新成员追加到物理尾部。
6. 头容量判据：`JSON.stringify(nextHeader)` 字节长度必须 `<= dataBase - 16`。超了报 `header JSON capacity exceeded` 并 fail-loud，不写盘。现役 asar 的 slack 只有 2 B，两个 offset 从 8 位变 9 位刚好用满，`pickleSize` / `dataBase` 都不变。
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

## 文件锁与头容量提醒

- asar 被宿主占用时 Windows 会报 `EPERM` / `EBUSY`。**先退出 DeepSeek Harness 再操作**，不要边跑宿主边打补丁。
- 头容量判据是硬闸：现役 asar 的 `dataBase - 16 = 6,059,640`，本次补丁后的 JSON 正好 6,059,640 B。将来 DSH 版本若让 offset/size 位数再涨一位，本工具会 fail-loud；届时需要重开 change 决定重建 asar 头还是换打包策略，不能硬写。

## 重打钩子

`register-upgrade-hook.ps1` 在升级后对现役 asar 跑一遍 `--check` + `--apply` + 复 `--check`（供升级后置流程自动调用；也可手动跑）：

```powershell
# 在 Pocket 仓库（dsh-pocket-glide）根目录下执行（目标可用 DSH_APP_ASAR 指定，或显式传 -AsarPath；默认取 %ProgramFiles%/DeepSeek Harness/resources/app.asar）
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
```

测试用 `fixtures/index.fixture.js` / `fixtures/typert.host.fixture.js` 合成最小 asar，通过 `createPatcher(members)` 注入 fixture 自己的双档常量；覆盖 7 锚点各改坏/重复、SHA256 漂移、未知版本、applied 幂等、补丁后 `node --check`、头容量超限、写入失败 tmp 自清、三段离线语义断言，以及真实 asar 只读用例（变换结果对白名单常量、跑测试前后 asar SHA256 全等）。真实 asar 相关用例是显式环境门控的可选集成验证：设置 `POCKET_REAL_ASAR` 指向真实 `app.asar` 才运行，未设置或文件不存在时 skip；默认只跑合成 asar。
